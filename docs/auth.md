# Auth, `currentUser`, and permissions

Loom systems declare a strongly-typed JWT claim shape at system scope
(`user { … }`) and opt deployables in to JWT-decode middleware per request
(`auth: required`).  Subdomains declare a typed permission catalogue
(`permissions { … }`) and the system a role catalogue (`roles { … }`);
`requires <expr>` gates a command or read with HTTP 403, distinct from
`precondition` (which maps to 422 — RS-15), and `currentUser` may appear in
criterion and row-rule predicates to scope query results to the requester.

**Default-deny enforcement is the language default**: an
`auth { … }` block that writes no `enforcement:` is in
`enforcement: denyByDefault`.  The opt-in posture, `enforcement: opt`
(only the members that declare a `requires` are gated; everything else serves
any authenticated caller), is written explicitly on the `auth` block.
A system with **no** `auth { … }` block (a `user { … }` claim shape served by
the stub verifier) has no enforcement posture — nothing is checked there.  Under `denyByDefault`, every **client-reachable
command AND read** on an `auth: required` deployable must declare a
`requires` gate — `requires true` is the explicit "intentionally public"
escape — else `loom.default-deny-ungated` fires.  Covered:

- public aggregate **operations, creates, and destroys** (each carries
  `requires` in its body);
- **workflows** — every command-triggered `create … {}` starter, named
  (`create approve(…)`) or not (event-triggered creates and `on(...)`
  reactors are not client-reachable, so they are excluded);
- **every read of an aggregate** — the list read `GET /api/<plural>`, the
  single-record read `GET /api/<plural>/{id}`, each criterion read's route,
  the audit history read, and every routed `queryHandler` / `commandHandler`
  whose body reads the aggregate through its own name (`get` / `find` /
  `getBy` / `findBy` / `all`) — gated by ONE line in the context's `policy`
  block (see [Read gates](#read-gates)):

  ```ddd
  policy { read Secret requires currentUser.role == admin }
  ```

  The gate runs **before** the load, so a refused caller
  gets 403 (on `/{id}`, for an existing and a missing id alike — no existence
  oracle); the routes' OpenAPI responses gain 403.  The list and by-id reads
  take their gate from one derivation (`src/ir/util/read-gates.ts`) that each
  backend's route emitter consults.  `requires true` is the explicit public
  escape; the tenancy filter and `mask unless` still apply on top of the gate.
  Spell the list return type the way the diagnostic does: the injected read is
  `T paged` (the `Paged<T>` envelope) on every aggregate whose rows page, and a
  declared `all` answers exactly the type it names — `T[]` is a bare JSON array,
  so writing it to add a gate changes the response shape every client parses.
  Role separation within a tenant can also be written as a row `filter` that
  tests the principal (`filter currentUser.role == agent or this.customer ==
  currentUser.customerId`); a filtered-out row reads 404 on the by-id route, like
  a foreign tenant's.  See [capabilities.md § Principal terms](capabilities.md#principal-terms).
  A row `filter` may also follow a relation held by another aggregate with
  `exists <Agg> as s where …` (`filter exists CategoryShare as s where s.category
  == this.category and s.grantee == currentUser.id`), compiled into the query as a
  correlated `EXISTS` that carries the quantified aggregate's own read scope; see
  [the `exists` quantifier](language-reference/10-repositories-and-queries.md#exists--quantifying-over-another-aggregate).
  A `requires` gate of a create, public operation or destroy may test another
  row the same way — `requires exists Doc for write as d where d.id == target`
  admits the caller only while they may write that `Doc` (its read scope AND its
  write scope); the handler runs it as a single-row read on `Doc`'s repository
  before the 403/409 decision.  A policy `read X requires` gate stays
  `currentUser`-only: use a row rule to make visibility depend on another row.
  See [Migration: the synthesised reads fail closed](#migration-the-synthesised-reads-fail-closed)
  for what changes for an existing model.
  <!-- tracked: #6018 — a ladder arm reading a MISSING id through the gated by-id read and expecting 403 (read-gates.ddd denies existing rows only) -->
- **an event-sourced `create` is the one remaining exception — on the four backends that
  cannot gate it.**  A `persistedAs: eventLog` aggregate's create body renders
  into the domain `_init`, which has no principal in scope, so a `requires` there
  is refused (`loom.target-unsupported#lifecycle-guard-event-sourced`, below) on `node` / `dotnet` /
  `python` / `java`.  **`elixir` is not affected** — Phoenix hoists the gate to
  its context function and binds a principal, so there the gate is accepted and
  the missing-gate case stays a hard error.  Demanding one
  under `denyByDefault` was therefore an instruction with no satisfying answer —
  gate present, one error; gate absent, one error — which made
  `enforcement: denyByDefault` and `persistedAs: eventLog` **mutually exclusive**
  for any event-sourced aggregate with a creation endpoint.  It now raises
  `loom.default-deny-es-create-ungateable` (a **warning**: there is nothing the
  author can write to satisfy it), and
  the model builds.  To close the hole today, issue the create from a gated
  `operation` / `workflow` and keep the canonical `create` off the client, or
  host the aggregate on a deployable whose whole api is restricted.  Gating the
  event-sourced create route *in place* means hoisting the gate out of `_init`
  to each backend's own chokepoint.
- **`projection`s — both kinds** — the same optional `requires` gate, declared
  on the projection HEADER (`projection X key: k requires <expr> { … }`,
  after `key:`, like every other gate in the language), evaluated against
  `currentUser` before the read; failure → 403.  It is the projection twin of
  the policy read gate, currentUser-only (a source-row reference is rejected by
  `loom.projection-gate-not-current-user`), and it enforces on all five
  backends:
  - a **query-time** projection gates its comprehension route
    (`GET /projections/<p>`), 403 before the query runs;
  - a **folded** (materialized) projection gates BOTH read-model routes
    (`GET /projections/<p>` and `GET /projections/<p>/{key}`), 403 before the
    lookup — so a denied caller cannot distinguish "forbidden" from "no such
    key".
  <!-- gate: `test/fixtures/corpus/read-gates.ddd` -->

  A projection reading an aggregate of a **sibling** context (same subdomain)
  applies the producer's read contract on top of its own gate: the producer's
  read gate (`policy { read X requires … }`, or the deny literal under
  `denyByDefault`), its row scope (tenant floor, row rules, capability
  filters) and its masks.  A caller the producer's gate refuses reads none of
  its rows: every field read through a `join` of it is `null`, and a `from`
  source of it has no rows.  A row outside the producer's scope joins as
  absent.  The decision is `producerReadContract`
  (`src/ir/plan/gathered-read.ts`); the reference backend renders it, and a
  frozen backend refuses it (`loom.target-frozen-unsupported`).
  When the sibling keeps its state in another database of the deployable, the
  read is two queries and a merge: the sibling's generated **read port**
  (`src/ir/plan/read-port.ts`) applies the producer's gate and row scope inside
  its own folder and hands over only the members the projection reads.  What a
  mask hides is nulled in the projection's row, as in the one-database read, and
  the answers equal it:

  ```ts
  // orders' projection reader
  const rows = await repo.orderCard();                                         // Orders' database
  const customerById = await customersReadPort.customerByIds(rows.map((r) => r.customer));
  ```
  <!-- gate: `test/fixtures/corpus/sibling-read-policy.ddd`, `test/fixtures/corpus/sibling-read-two-databases.ddd` -->

  The projections `dashboard` emits carry the source aggregate's
  `policy { read X requires … }` gate on their header, so a dashboard total is
  guarded exactly like the rows it summarises.  Without that rule, under
  `denyByDefault`, the scaffolded projection is refused
  (`loom.default-deny-ungated`) with a hint to write it.

- **workflow INSTANCE reads** — `GET /workflows/<wf>/instances` and
  `.../instances/{id}` publish every instance's correlation id and state, so an
  observable workflow (one with a correlation field) carries the same optional
  gate on its declaration header:

  ```ddd
  workflow Fulfilment requires currentUser.role == supervisor {
    orderId: Order id
    stage: string
    create start(order: Order id) requires currentUser.role == clerk {
      …
    }
  }
  ```

  The header gate guards the **reads only** — command entries keep their own
  body gates, because "who may start this workflow" and "who may read its
  state" are different questions (this example authorizes them to different
  roles deliberately).  It is `currentUser`-only for the same reason the find
  and projection gates are: it runs before any instance is loaded, so there is
  no instance to reference (`loom.workflow-gate-not-current-user`).  Node,
  .NET, Java, Python and Elixir emit it on both routes, ahead of the store read — so a denied
  caller cannot tell an existing correlation id from an absent one.

  Like the folded projection before it, this read was previously **ungateable**
  rather than merely ungated: the routes are compiler-derived and a workflow had
  no surface to declare a gate on.

**These gates are proven to DENY, not just to compile.** A guard emitted as a
no-op passes every compile tier and every single-principal e2e identically —
that is how each of the read gates above shipped open on some subset of
backends.  `test/fixtures/corpus/read-gates.ddd` closes that with two halves
that only mean something together: its `test e2e` drives all three read
surfaces with the principal the gate *names* (so an always-deny guard fails),
and the authorization ladder (the fixture sidecar's `authzLadder`, collected as `AUTHZ_LADDERS` in
`test/behavioral/registers.mjs`)
drives the same surfaces with an authenticated-but-**un**authorized principal
and demands 403 (so a no-op guard fails).  Both run per-PR on **all five**
backend legs — which is the point, since the list-read drop was a
java/python/elixir defect that a node-only probe could not have seen.  See
`test/behavioral/README.md` § "Principals — and the authorization ladder".
<!-- gate: `test/fixtures/corpus/read-gates.ddd`, `test/ir/authz-gate-census.test.ts` -->

### A handler without its own `requires`

Under `denyByDefault` a routed `commandHandler` / `queryHandler` needs no
`requires` of its own when **everything it calls and reads is protected** where it
is declared:

```ddd
policy { read Note requires currentUser.role == agent }

query CountNotes { text: string }
queryHandler CountNotes(q: CountNotes): int {   // no `requires`: the read is gated
  let found = Note.all(Texted(q.text))
  return found.count
}
```

```ts
// node: the read's gate opens the handler, so the route refuses whom the policy refuses
export async function dispatchCountNotes(work: Work<StoreCaller>, q: CountNotes) {
  const currentUser = work.caller.user;
  const notes: HandedNoteRepository = new NoteRepository(work);
  if (currentUser.isSystem || currentUser.role !== "agent") throw new ForbiddenError("Forbidden: read Note requires currentUser.role == \"agent\"");
  const found = await notes.findTexted(q.text);
  return found.length;
}
```

| In the body | Protected when |
|---|---|
| an operation, a create, a `remove` | that operation, `create` or `destroy` declares a `requires`, or a `policy { write X requires … }` line covers it |
| a read of an aggregate: by id, by key, a criterion, a retrieval, its history or its events | a `policy { read X requires … }` line names it; so for each aggregate a criterion looks at with `exists`, and for each one a domain service reads |
| a projection, a workflow's instances | its header declares a `requires` (read in a `queryHandler`) |
| a read of a resource (`files.get`, `files.list`) | a `policy { read files requires … }` line names it |
| a `send` | the handler it reaches declares a `requires`, or is itself protected by this rule |

The `requires` of a called thing counts only where it **asks who is calling**
(`currentUser`).  One that reads only the call's own values or the row's state does not:
the handler picks both.  The error then says so, and the handler needs its own `requires`:

```ddd
aggregate Door {
  code: string
  operation unlock(code: string) requires code == this.code { … }
}
commandHandler Open(cmd: Open) {       // refused: `unlock` does not ask who is calling
  let d = Door.get(cmd.door)
  d.unlock(d.code)
}
```

A gate that compares the caller with a value of the call (`requires by == currentUser.id`)
counts where the handler hands on a field of its own record unchanged (`cmd.by`), and not
where it fills the value in.

If one thing is not, `loom.default-deny-ungated` stays and names it.  It also stays
where no gate stands before what the body does: an `emit`, a change of a resource, a
call of a port or another system's api, an `extern` handler, a read or create with
`ignoring`, a block `with currentUser = <service principal>` or `with currentTenant`,
a loop over every tenant, and a body that calls and reads nothing gated at all.  Write
a `requires` on the handler there.

An open gate counts, `requires true` on what is called as well: `policy { read Note requires true }` is the author's explicit word
that anyone may read `Note`, so a handler that only reads `Note` is open too, without
sign-in.  It does not count on an `internal` operation, `create` or `destroy`, or on a
handler no api routes: nobody outside reaches those, so `requires true` there says nothing
about who may call the handler.  A workflow's `create` always declares its own `requires`.
<!-- gate: `test/ir/default-deny-handler-protection.test.ts`, `test/fixtures/corpus/handler-without-gate.ddd` -->

### Migration: the synthesised reads fail closed

Under `denyByDefault`, the two compiler-derived reads of every aggregate — the
list `GET /api/<plural>` and the by-id `GET /api/<plural>/{id}` — are **refused
at runtime with 403** on all five backends (evaluated before the load — no
existence oracle) unless the aggregate has a read gate.  To keep serving them,
write the gate (`requires true` for intentionally public):
<!-- tracked: #6018 — a booted leg per backend reading an ungated derived list and by-id under denyByDefault and expecting 403 -->

```ddd
policy { read Order requires currentUser.role == clerk }
```

…or set `enforcement: opt` on the `auth` block (nothing is denied by
default, so the reads serve every authenticated caller).

Each ungated read is an **error** that names the policy line to write —
`loom.default-deny-list-ungated` for the list read and
`loom.default-deny-by-id-ungated` for the by-id read.  `requires false` keeps a
read closed on purpose.  The reads of a built-in (`AccessRecord`, `AuditEntry`)
raise the same codes as **warnings**: a built-in is refused until a `policy`
line gates it, under every enforcement.

### Read gates live in the policy block

A repository declares no reads of its own, so there is no per-read `requires`:
who may read an aggregate is an access fact, not a property of one query, so it
lives beside the `allow` / `deny` rules and covers every read made through the
aggregate at once: its list, by-id, find and history reads, and each handler
that reads it
([D-READ-GATE-IN-POLICY](decisions/D-READ-GATE-IN-POLICY.md)):

```ddd
policy { read Order requires currentUser.role == clerk }
```

A projection is served under a gate of its own, so the policy line does not
reach a query-time projection over an aggregate of its own context. One that
declares none is refused under every `enforcement`
(`loom.projection-skips-read-gate`): repeat the gate on its header, or write
`requires true` to publish it on purpose. The same holds for a projection over
a projection, or over a workflow's instances, that carries a gate. A source of
a sibling context brings its producer's gate along (see `projection`s above).
A folded projection reads no aggregate: it keeps the fields its events carry,
which the author chose. One whose events come only from read-gated aggregates,
and that declares no `requires`, gets a warning
(`loom.projection-folds-gated-events`).

```ddd
projection OrderBook requires currentUser.role == clerk { … from Order as o … }
```

Two reads of one aggregate that must answer to different principals
belong on different aggregates (or behind an exposure gate:
`pagedHandler(requires:)`, a route / handler `requires`).

A natural-key read (`Order.getBy(code: c)` / `Order.findBy(…)`,
[D-REPO-KEY-LOOKUP](decisions/D-REPO-KEY-LOOKUP.md)) has no route of its own, so the policy read
gate never sits on it: it runs inside a body, and that body's exposure gate (a
routed handler's `requires`, a workflow `create`'s `requires`) decides who
reaches it.

## Surface

```ddd
system Acme {
  roles { manager }
  user {
    id: string
    role: string
    permissions: string[]          // populated by the verifier hook from JWT claims
    customerId: Customer id?
    tenantId: Org id
  }
  auth { provider: keycloak  enforcement: opt }

  subdomain Sales {
    permissions {
      ordersConfirm,
      ordersCancel,
      ordersRead
    }

    context Orders has handlers {
      enum OrderStatus { Draft, Confirmed, Cancelled }

      aggregate Customer is optimisticallyConcurrent { name: string }

      aggregate Order is optimisticallyConcurrent {
        customerId: Customer id
        status: OrderStatus

        // currentUser is in scope inside operation bodies.  The
        // precondition runs per request; failure throws
        // DomainException → 422 from the framework filter.
        // permissions.ordersCancel lowers to the literal
        // "sales.ordersCancel" so the runtime check reduces to
        // a plain string-array .includes(...) on the verified
        // claim payload.
        operation cancel() {
          precondition currentUser.role == manager
                    or (currentUser.customerId == this.customerId
                        and currentUser.permissions.contains(permissions.ordersCancel))
          status := Cancelled
        }
      }

    }
  }

  // Per-deployable opt-in.  Without `auth: required` the deployable
  // stays open (existing behaviour).
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }

  deployable api {
    platform: dotnet
    contexts: [Orders]
    resources: [ordersState]
    port: 8080
    auth: required
    serves: none
}
}
```

### The principal under tenancy

In a tenant system (a `tenancy using <Registry>` block, with each backend
deployable naming its claim by `tenant: user.<claim>`) the principal is
exactly its declared `user { … }` claims; the tenancy claim is the caller's
home tenant. There is no computed tenant-path member: the tenant the request acts in is
`currentTenant`. In a system that
reads the operating scope — every `tenantOwned` floor does — each backend's
auth middleware also sets a server-side member through the `x-tenant-context`
switch gate: `currentUser.operatingTenant`, what `currentTenant` lowers
to. It is not on the `/auth/me` wire.
The stamp, the tenant floor and the gate live in [tenancy.md](tenancy.md).

### The system principal — `currentUser.isSystem`

An event reactor (a workflow's event-triggered `create(e) by …` starter or
`on(e)` subscription — including one a `timerSource` tick or a broker
consumer drives) has no request principal. It runs as the **system
principal** ([D-REACTOR-SYSTEM-PRINCIPAL](decisions/D-REACTOR-SYSTEM-PRINCIPAL.md)): `currentUser.isSystem` is `true` (it is `false` on every
request principal), every declared claim is absent, the tenancy claim is the
triggering event's, and a runtime-only `causedBy` records the
originating user's id for audit and logs. A `requires` gate admits it only
through `currentUser.isSystem`: every claim the gate reads is absent, so
`not currentUser.permissions.contains(…)` or `currentUser.role != …` refuse it
like any other claim test. A gate that should admit a reactor says so —
`requires currentUser.isSystem or currentUser.permissions.contains(…)` — and a
reactor reaching a gate that reads `currentUser` and that no data lets the
system principal pass is warned at compile time (`loom.reactor-gate-unsatisfiable`,
an error on a command the reactor sends). Under `with currentUser = cause` a gate
reading a claim the stored caller lacks is warned (`loom.reactor-cause-claim`).
`isSystem` / `causedBy` are reserved claim names (`loom.user-reserved-field`), and
so is `operatingTenant` in a system with tenancy.
A first-boot [`seed`](language-reference/23-domain-services-and-seeds.md) row that
goes through a `create` runs as the same principal, with no tenant and no
`causedBy`; one whose gate can never admit it does not compile
(`loom.seed-gate-unsatisfiable`).
A row an
[observer](language-reference/11-capabilities-filters-stamps.md#observe--a-post-write-observer)
appends is created by the same principal, with the user whose write it follows as
`causedBy`; the row's stamps name that user. A gate that can never admit it does not
compile (`loom.observe-gate-unsatisfiable`).
The request principal's wire shape (`/auth/me`) is unchanged. Per-backend
emission: [`language-reference/17-auth.md` § Reactors](language-reference/17-auth.md#reactors--the-system-principal-currentuserissystem).

### The copy of the caller — `principalCopy`

Every record that names who acted — an audit row's `actor`, the
`audit_recorded` log line, the event origin an outbox row keeps — holds the
same fixed copy of the caller:

```text
{ id, role, permissions, homeTenant, operatingTenant, isSystem, causedBy }
```

`id` is the principal id; `role` and `permissions` are those claims when the
`user { … }` block declares them; `homeTenant` is the tenancy claim (the token's
tenant) and `operatingTenant` the tenant the request operated in; `isSystem` and
`causedBy` are the system principal's. A slot the model does not declare is
`null`, so the shape never varies. No other claim is copied: a custom claim
(`email`, `nickname`) never reaches a record. The system principal's copy
carries the all-zero system id, its operating tenant, and `causedBy`. A delivery
between tenants carries only the system and the sending tenant: there `causedBy` is
null and `homeTenant` names the tenant the event was sent from.

```ddd
user { id: string  tenantId: Org id  role: string  permissions: string[]  nickname: string? }
```

```ts
// auth/principal-copy.ts (node)
export function principalCopy(user: Record<string, unknown>): Record<string, unknown> {
  if (user.isSystem === true) {
    return { id: "00000000-0000-0000-0000-000000000000", role: null, permissions: null,
      homeTenant: user.sentFrom ?? null, operatingTenant: user.operatingTenant ?? null, isSystem: true, causedBy: user.causedBy ?? null };
  }
  return { id: user.id ?? null, role: user.role ?? null, permissions: user.permissions ?? null,
    homeTenant: user.tenantId ?? null, operatingTenant: user.operatingTenant ?? null, isSystem: false, causedBy: null };
}
```

Each audit row also records `tenant_id` — the changed row's owner (a registry
row is its own, a `tenantOwned` row its `tenant`; a row of shared data takes the
tenant the command ran in, null when it had none) —
and `operating_tenant`, the tenant the command ran in. A `sensitive(…)` field's value
enters the row in clear; the trail is refused (403) until a `policy { read
AuditEntry requires … }` line names an auditor permission, and only the retention purge removes it. `secret` and
`internal` fields never enter the row.

A save with no user behind it is still stamped: `createdBy` / `updatedBy`
take the user whose request caused it (`causedBy`), else the all-zero system
id, and `updatedAt` moves on every save. The copy and these stamps are
rendered on `platform: node`; the frozen backends keep their earlier actor
(their declared claims) as a listed difference.

### Roles surface

A system declares the roles a principal's `role` claim may hold in one `roles { }` block, and a role is named **bare** wherever it is compared:

```ddd
roles {
  admin grants [ordersCancel]
  clerk grants [ordersRead]
}
// …
policy { read Order requires currentUser.role == clerk or currentUser.role == admin }
```

A bare name is checked against the catalogues: `currentUser.role == clerk` and `currentUser.roles.contains(clerk)` against `roles { }`, `currentUser.permissions.contains(ordersRead)` against the enclosing subdomain's `permissions { }` (`Sales.permissions.ordersRead` from another subdomain). A role lowers to the string of its name and a permission to `<lowercase-subdomain>.<name>`, so the server runs a plain string comparison. An unknown name is `loom.role-unknown` / `loom.permission-unknown`; a string role or permission (`currentUser.role == "clerk"`) is `loom.removed-string-role` / `loom.removed-string-permission`; a duplicate role, a second `roles { }` block, and a `grants` entry that names no permission (or a name more than one subdomain declares) are `loom.role-duplicate`, `loom.roles-duplicate-block`, `loom.role-grant-unknown`, `loom.role-grant-ambiguous`. The reference is [`language-reference/17-auth.md`](language-reference/17-auth.md#roles--the-role-catalogue).

### Effective permissions — which grants apply in a frame

A role's `grants` are permissions. Which permissions `currentUser.permissions` holds depends on the frame the code runs in; the rule is one plan fact (`src/ir/plan/effective-permissions.ts`), rendered by each backend where it builds the principal:

| Frame | `currentUser.role` | `currentUser.permissions` |
| --- | --- | --- |
| Request, the caller is a member of the operating tenant | the membership row's role | that role's grants |
| Request admitted without a membership (registry rung, tenant-less route such as the registry create, the own-memberships feed or `/api/auth/me` when the caller holds none) | none | the token's `permissions` |
| `with currentTenant = x { … }`, member of `x` | the role in `x` | that role's grants |
| `with currentTenant = x { … }`, not a member of `x` | none | the token's `permissions` |
| System without a membership aggregate | the token's `role` claim | the token's `permissions` plus that role's grants |
| System principal (listener, timer) | none; `isSystem` is true | unchanged: only gates that admit `isSystem` pass |
| `with currentUser = Janitor { … }` (a service principal) | its declared role | that role's grants |
| `with currentUser = cause { … }` | the causing user's membership role in the frame's tenant | that role's grants |
| `with currentUser = cause { … }`, the cause no member there but still admitted by the registry rule | none | the cause's token permissions (a cause the rule no longer admits fails the block) |

Inside a tenant, a member's role grants **replace** the token's permissions: an ordinary user's token carries none, and a platform operator's token permissions do not follow them into a tenant where they hold a membership. A role outside the catalogue grants nothing. The session probe reports the same effective set, so a client gate (`clientGates` in the Frontend Contract) reads what the server checks; a gate that reads `currentUser.isSystem` is never shipped to a client.

```ddd
roles {
  admin   grants [membersAdd]
  manager grants [ordersClose, ordersRead]
  clerk   grants [ordersRead]
}
user { id: string  tenantId: Org id  permissions: string[] }
// …
operation close() requires currentUser.permissions.contains(ordersClose) { open := false }
```

```ts
// node, auth/middleware.ts (membership system)
const ROLE_GRANTS: Readonly<Record<string, readonly string[]>> = {"admin":["shop.membersAdd"],"manager":["shop.ordersClose","shop.ordersRead"],"clerk":["shop.ordersRead"]};
// after the membership lookup:
const member = withRole(user, role); // role's grants, or the token's when role is null
```

A clerk whose token carries `shop.ordersClose` is refused `close` (403); a manager whose token carries nothing is admitted (corpus `effective-permissions`, and `role-grants-token` for the system without membership). Rendered on `platform: node`; the frozen backends refuse the fixtures.

### Service principals — `user X { role: r }`

A service principal is a named non-human actor. `user Janitor { role: janitor }` declares one beside the `user { … }` block; its role comes from the `roles { }` catalogue. It is a member of every tenant with that role, implied by the declaration: no membership row is written and no tenant admin can remove it. `with currentUser = Janitor { … }` runs a workflow or handler block as it, so the block holds the role's grants in the frame's tenant; `with currentUser = cause { … }` runs it as the user whose request raised the event. Its id is a stable uuid derived from the system and principal names (`src/ir/plan/service-principals.ts`), so every record that keeps a copy of the actor names the same id, and a history entry shows it as `service:Janitor` with its role.

```ddd
roles { janitor grants [ordersArchive] }
user Janitor { role: janitor }
// …
commandHandler SweepAsJanitor(cmd: SweepJanitor): int {
  with currentUser = Janitor { let o = Order.get(cmd.order)  o.archive() }
  return 1
}
```

```ts
// node, sales/dispatch.ts
await asPrincipal(work, { service: "Janitor" }, { site: "Sales:1663" }, async (work) => {
  const orders = new OrderRepository(work);
  const o = await orders.getById(cmd.order);
  await orders.save(await archiveOrder(work, o)); // its gate reads the janitor role's grants
});
```

A gate in the block is judged for the block's principal. It does not close the route that runs the block, so a public handler (`requires true`) can do gated work as a service principal; a gate the principal can never pass is `loom.service-gate-unsatisfiable`.

A `with` block, of `currentUser` or `currentTenant`, saves the rows it changes at its own end, and a row the body changed ahead of it is saved just before it. Each change is recorded, stamped and written as the principal and in the tenant that made it.

An unknown role is `loom.role-unknown`; a setting other than `role`, a missing role or a duplicate principal is `loom.role-service-principal`. Rendered on `platform: node`; the frozen backends refuse the `with` block. The reference is [`language-reference/17-auth.md`](language-reference/17-auth.md#service-principals).

### Permissions surface

`permissions { ... }` lives at subdomain scope; each declared name
becomes a typed identifier (`permissions.<name>`) usable in any
expression body that resolves through the enclosing subdomain.  The
identifier lowers to a plain string literal of the form
`<lowercase-subdomain>.<name>` — `permissions.ordersCancel` inside
`subdomain Sales` becomes `"sales.ordersCancel"` everywhere it
appears.  Backends never see a separate `Permission` type; the
runtime is `string[].includes(string)` either side of the wire.

Multiple `permissions { ... }` blocks in the same subdomain merge
their declarations.  A permission of another subdomain is named
qualified (`Sales.permissions.ordersRead`); an undeclared name is the
"no permission named 'X'" diagnostic.

#### `implies` — permission grant hierarchy (authorization.md §6)

A permission may declare that holding it transitively **grants** one or more
others.  Single target omits the brackets; multiple targets require them:

```ddd
permissions {
  read,
  edit   implies read,        // holding `edit` grants `read`
  approve implies edit,       // … and `approve` grants `edit` (so also `read`)
  admin  implies [read, edit] // fan-out
}
```

The transitive closure is **precomputed at lowering**; the runtime check stays a
flat membership test.  A gate `currentUser.permissions.contains(permissions.read)`
expands to an OR over `read` plus every permission that (transitively) implies
it, so a caller holding `approve` or `edit` satisfies the `read` gate without the
token carrying `read`:

```ts
// generated (Hono) — `read` gate on the `edit implies read`, `approve implies edit` catalogue
if (!((currentUser.permissions).includes("m.read")
   || (currentUser.permissions).includes("m.approve")
   || (currentUser.permissions).includes("m.edit"))) throw new ForbiddenError("Forbidden: …");
```

| Diagnostic | When |
| --- | --- |
| `loom.permission-implies-unknown` | an `implies` target names no permission declared in the subdomain |
| `loom.permission-implies-self` | a permission `implies` itself (a no-op) |

A mutual-implication cycle (`a implies b`, `b implies a`) is **allowed** — the
two simply grant each other; the closure computation is cycle-safe.

#### Policy decision-id (audit seam)

Every authorization gate has a stable, deterministic **decision-id**
(`policyDecisionId(qualifiedTarget, gateSource)` → `pd_<8-hex>`), derived purely
from the gate's identity so an audit entry can reference *which* decision
authorised an action and still resolve after a regeneration.  Gates are already
IR-inspectable (each `requires` lowers to a `requires` StmtIR carrying its
`source`), so the id is **derived on demand**, not stamped.  Its consumer — the
strict-tier `AuditRecord.policyDecisionId` — lands with the audit-promotion
mission; the stable formula is the seam that mission plugs into.

### `.contains(x)` on arrays

`.contains(x)` is a collection op (beside
`count`, `sum`, `all`, `any`, `where`, `first`, `firstOrNull`):

| Backend | Renders to |
| --- | --- |
| TypeScript | `array.includes(value)` |
| C# / .NET | `array.Contains(value)` (LINQ) |
| Python | `value in array` |
| Java | `array.contains(value)` |
| Elixir | `value in array` |

It's available on any array — not just `currentUser.permissions`
— so the same vocabulary covers any membership check the domain
needs.

### Row-level visibility

`currentUser` is admissible inside a `criterion` body; the renderer
reads the resolved User inside the generated read:

```ddd
criterion OrdersMine of Order = customerId == currentUser.customerId
```

What gets emitted:

A `queryHandler` runs it with `Order.all(OrdersMine())`:

```ts
// <context>/order.repository.ts (Hono)
const ordersMineCriterion = (__caller) => eq(schema.orders.customerId, userOf(__caller).customerId);

async findMine(page?: { offset?: number; limit?: number }): Promise<Order[]> {
  let query = conn.select().from(schema.orders).where(ordersMineCriterion()).orderBy(asc(schema.orders.id)).$dynamic();
  // …
}
```

The Drizzle / EF predicate translates `currentUser.customerId`
into a closure-captured value — Drizzle parametrises it into the
SQL bind, EF lifts it via Linq-to-Entities — so no string
interpolation hits the SQL surface.


### `requires` clauses

`requires <expr>` is a declarative authorization gate at the top
of an operation or workflow body.  Failure surfaces as HTTP 403,
distinct from `precondition`'s 422 — the two are deliberately
separate so domain validity (state) and authorization (caller)
don't share an error class:

```ddd
operation cancel() requires currentUser.role == manager
        or currentUser.permissions.contains(permissions.ordersCancel) {
  precondition status != "cancelled"
  status := Cancelled
}
```

| Statement | Maps to | Failure means |
| --- | --- | --- |
| `precondition` | HTTP 422 (`DomainException` / `DomainError`) | The request is well-formed but the aggregate state is invalid for this op (RFC 9110 §15.5.21; see RS-15 in `conformance-semantics.md`).  400 is reserved for a genuinely malformed body. |
| `requires`     | HTTP 403 (`ForbiddenException` / `ForbiddenError`) | The caller isn't authorized to invoke this op. |

Both type-check to `bool` and may reference `currentUser`,
`permissions.<name>`, parameters, `this.<field>`, and any
declared `function`.  `requires` is admissible in workflow
bodies too; the workflow handler / route handler maps it to 403
the same way as the operation route does.

#### Gate order

A request on an aggregate row is refused in one order, decided once in
`src/ir/plan/gate-ladder.ts` (D-GATE-LADDER) and rendered per backend:

| # | Step | Status |
|---|---|---|
| 1 | authentication | 401 |
| 2 | request shape (framework binding) | 422 |
| 3 | leading `requires` that reads no row (the principal, the parameters) | 403 |
| 4 | load through the read scope (`policy { read }`, tenancy, shares) | 404 |
| 5 | leading `requires` that reads the row (a field, a derived, a call to the aggregate's own function); the write scope | 403 / 404 |
| 6 | version (`If-Match`) | 409 |
| 7 | `when` | 409 |
| 8 | preconditions, invariants | 422; 500 for an invariant an operation body breaks |

On a merge-patch `update` (RS-47 in `conformance-semantics.md`) a `requires`
that reads a parameter reads the merged value — the stored one when the body
omits the key — so it runs at step 5, as does a `mask unless` write gate (for
what `patch(…)` alone writes, only when the body carries the masked key).

A caller refused at step 3 gets 403 for an existing id, a missing id, a stale
`If-Match` and a row in the wrong state alike, so the refusal reveals nothing
about the row.  A row outside the read scope answers 404, never 403.

```ddd
// requires: step 3, before the load; when: step 6, after it
operation reopen() requires currentUser.role == agent when not open {
  open := true
}
```
```
POST /api/tickets/<missing id>/reopen   (role: "clerk")  → 403
POST /api/tickets/<missing id>/reopen   (role: "agent")  → 404
```

The canonical `DELETE /{id}` and the generic `update` follow the same order:
their `requires` that read no row refuse before the load.

**A write on an existing row reads first (node).**  An operation, the generic
update, a destroy and a command handler's by-id load that a call then changes
first pass the row's read gate, then the load, and only then their own gates.
The read gate is the aggregate's `policy { read X requires … }` gate, or the
deny gate when its reads are default-denied (`enforcement: denyByDefault` with
no read policy), so a write on an aggregate with no read policy is 403 there
too.  The order is:

| # | Step | Status |
|---|---|---|
| 1 | authentication | 401 |
| 2 | request shape (framework binding) | 422 |
| 3 | the row's read gate (`Forbidden: find byId`, as `GET /{id}` refuses) | 403 |
| 4 | load through the read scope and the write scope | 404 |
| 5 | leading `requires` that reads no row | 403 |
| 6 | leading `requires` that reads the row | 403 |
| 7 | version (`If-Match`) | 409 |
| 8 | `when` | 409 |
| 9 | preconditions, invariants | 422; 500 for an invariant an operation body breaks |

```ddd
policy { read Item requires currentUser.role == manager }
aggregate Item { operation bump() requires (currentUser.role == clerk or currentUser.role == manager) { … } }
```
```
POST /api/items/<id>/bump   (role: "clerk")    → 403   the read gate refuses; bump's gate never runs
POST /api/items/<id>/bump   (role: "manager")  → 204   (404 for a row its read rules hide)
```

A caller the read gate refuses gets the same 403 for an existing id, a missing
id and every write of the row, and the row is unchanged.  A body that already
opens with the read gate (a handler that reads the aggregate more than once)
does not run it twice.  An aggregate with no read gate has no step 3, and its
ladder is the one above.  The frozen backends keep the order of the first
table (their writes run the write gate before the read gate), a listed known
difference (`target-language.md`).

`GET /{id}/can_<op>`, the permission query of a `when`-gated operation, runs
the same ladder without a body.  The by-id read's gate refuses it (403) and a
row the caller cannot read is 404, exactly as `GET /{id}` answers.  The
operation's own `requires` and `when` answer `{ "allowed": false }`.  An
operation with a `requires` that reads a parameter has no permission query: it
cannot be decided without the body, so its button stays enabled and its submit
answers 403 or 409.

##### An operation that calls another

The checks of a called operation must pass, whoever calls it: a route, a handler,
a workflow, or an operation or `create` of the same aggregate, a `private operation`
included.  A refused `requires` is 403, and nothing of the request is stored.

```ddd
aggregate Order {
  total: int
  operation lift(to: int) requires currentUser.role == chief { total := to }
  operation always(to: int) { lift(to) }
  operation maybe(to: int) { if to > 10 { lift(to) } }
}
```

```ts
// generated (Hono): `always` leads with the gate of `lift`, as it does with its own
export function alwaysOrder<Row extends AnyOrder>(work: …, order: Row, to: number, …) {
  return gatedAsync(work, order, "alwaysOrder", async () => {
    if (!(work.caller.user.role === "chief")) throw new ForbiddenError("Forbidden: currentUser.role == \"chief\"");
    …
// `maybe` judges it at the call
public maybe(to: number, currentUser: User): void {
  if (to > 10) {
    this.lift$called(to, currentUser);   // the gate, then lift(to)
  }
}
```

The gate stands ahead of the caller's body where the call always happens and the gate
reads nothing the body has changed by then.  `GET /{id}/can_<op>` of the caller answers
it too.  Elsewhere it is judged at the call, against the arguments of the call and the
row as the body has left it: in a branch, a loop or a lambda, after a write the gate
reads, and in a `create`.  `can` does not know such a gate, and Loom says so where the
caller has a `can` query (`loom.called-operation-gate-not-in-can`, a suggestion).

An [operation of a part](language-reference/06-behavior-and-statements.md#operations-of-a-part)
is called under the same rule, and its gate reads the part:

```ddd
entity Bill { city: string  locked: bool  operation move(to: string) requires not locked { city := to } }
entity Line { qty: int  open: bool
  operation change(q: int) requires currentUser.role == clerk { qty := q }
  operation reset() requires open { qty := 1 } }
operation moveBill(to: string) { bill.move(to) }
operation changeQty(line: Line id, q: int) { let l = lines.get(line)  l.change(q) }
operation resetLine(line: Line id) { let l = lines.get(line)  l.reset() }
```

```ts
// generated (Hono), order.gates.ts: ahead of `moveBill` and of `changeQty`
if (!(!order.bill.locked)) throw new ForbiddenError("Forbidden: not locked");
if (!(work.caller.user.role === "clerk")) throw new ForbiddenError("Forbidden: currentUser.role == \"clerk\"");
// order.ts, `resetLine`: the line may not be there, which answers 404 first
const l = partOf(this._lines, "Line", line);
l[reset$called]();   // the gate, then reset()
```

A gate over the caller or an argument leads.  One over the part leads where the row
always has it (`contains bill: Bill`), and is judged at the call for a line taken by its
id, a line of a loop, and an optional part.

Hand-written code of an `extern` operation is the exception: `this.lift(to)` there runs
`lift` without its `requires`.  Call `this.lift$called(to, currentUser)`, which asks first
([extern.md](extern.md#hono-typescript)).

A gate that never admits a listener, a seed row or a service principal is reported where the
call always happens, as the gate of the operation itself is; where it may happen,
`loom.called-operation-gate-refuses` is a suggestion.

Two shapes are refused (`loom.called-operation-gate-invalid`): a gate judged at the
call, or a called operation's `when`, that asks for a row (`exists`), since a body of a
row reads no database; and the `create` of an event-sourced aggregate that calls an
operation which asks about the caller.  A frozen backend refuses a call of an operation
that has a `requires` or reads the caller (`loom.target-frozen-unsupported`).
<!-- gate: `test/fixtures/corpus/called-operation-gates.ddd`, `test/ir/called-gates.test.ts`, `test/fixtures/corpus/part-operations.ddd`, `test/ir/part-operations.test.ts` -->

`test/system/gate-ladder-census.test.ts` refuses a backend that classifies a
gate itself instead of rendering the plan's rungs.
<!-- gate: `test/system/gate-ladder-census.test.ts`, `test/fixtures/corpus/auth-simple.ddd` -->

#### Guarded state transitions — close the generic-update side door

A `requires` gate guards **its own route**.  It does not make the field the
operation writes unwritable through some *other* route — and on an aggregate
carrying `crud`, there is another route: the synthesised generic
`update(...)`, which assigns every writable update field.

```ddd
aggregate Claim is optimisticallyConcurrent, has crud {
  status: ClaimStatus                    // ← editable by default
  operation approve() requires currentUser.permissions.contains(permissions.claimsApprove) {
    precondition status == UnderReview
    status := Approved
  }
}
```

`POST /claims/{id}/approve` is gated.  `POST /claims/{id}/update
{"status":"Approved"}` reaches the same column at whatever gate the *update*
carries, skipping the `requires` **and** the `precondition` — a state-machine
bypass, not only an authorization one.  `has crud(requires: <Policy>)` does
not close it either: that gate is per-member and identical across
create/update/destroy, while the update still writes every field.

**The fix is one word: `protected`.**  Clients still read the field, no `create` or `update` takes
it, and only an operation that assigns it by name changes it:

```ddd
aggregate Claim is optimisticallyConcurrent, has crud {
  protected status: ClaimStatus = UnderReview
  description: string
  operation approve() requires currentUser.permissions.contains(permissions.claimsApprove) {
    precondition status == UnderReview
    status := Approved
  }
}
```

Where most fields move by operations, leave `has crud` off and write the `create` and the
operations ([when to use it](scaffold-macros.md#when-to-use-it)).

See [Domain modeling § `protected` and `stamped`](language-reference/03-domain-modeling.md#protected-and-stamped--who-changes-a-field).
Loom flags the shape for you: a field that a gated operation assigns AND
`crud`'s update mass-assigns raises the warning `loom.update-gate-suggestion`
(counted among `ddd parse`'s warnings; never an error). "Gated" is any of three
shapes, because the bypass is the same for each:

| Operation carries | Example | Bypass via `update` |
|---|---|---|
| `requires` | `operation approve() { requires … ; status := Approved }` | skips the 403 gate (and any `precondition`) |
| `when` | `operation close() when status == Resolved { status := Closed }` | skips the 409 state gate — no auth involved |
| `precondition` reading the field (and no parameter) | `operation resolve() { precondition status == Open; status := Resolved }` | skips the 422 transition check |

#### Header `requires` clause (authorization.md §11.3)

The gate rides the **declaration header** — the write-side twin of the policy
`read X requires` gate — on an `operation`, `create`, `destroy`,
`commandHandler`, `queryHandler` and workflow `create`.  One clause per gate, in
the order they run (`requires a requires b`); an `extern` handler writes them
after `extern` (`commandHandler H(cmd: C) extern requires g;`):

```ddd
// header form — reads as part of the signature
operation cancel() requires currentUser.role == manager {
  precondition status != "cancelled"
  status := Cancelled
}

// a workflow starter carries it too
workflow Fulfil {
  create open(ref: string) requires currentUser.role == ops { … }
}
```

On an operation it sits after the return type and before `when`; it may reference
the resource, the operation params, and `currentUser`.  Lowering prepends each
clause to the body as a `requires` statement, so a backend sees a leading run of
gates.

#### Where the guard lands

The gate is **not** domain logic, and it is not emitted into the aggregate.  A
`precondition` (→ 422) says the aggregate is in an invalid state; a `requires`
(→ 403) says the *caller* may not issue the command.  The second is an
application-layer decision, so the header gates (the leading run of `requires` statements) are
hoisted out of the entity and evaluated by whatever calls it — the HTTP handler,
or a workflow's / explicit handler's inline op-call:

```ddd
operation cancel(reason: string) requires currentUser.role == manager and reason != "" {
  status := Cancelled
}
```

```ts
// generated (Hono) — <api>/routes.ts, post-load and pre-call
const aggregate = await repo.getById(Ids.OrderId(id));
if (!(currentUser.role === "manager" && body.reason !== "")) throw new ForbiddenError("Forbidden: currentUser.role == \"manager\" and reason != \"\"");
aggregate.cancel(body.reason);

// <context>/order.ts — no gate, no principal parameter
public cancel(reason: string): void {
  this._status = "cancelled";
  this._assertInvariants();
}
```

**What the 403 says.** The thrown message names
the failed gate, and the server logs it as the `forbidden` event
(`src/generator/_obs/log-events.ts`). The
RFC 7807 **body** never repeats it: DSL source does not appear in a response,
under any verifier.

| Verifier | 403 `detail` | `code` | Server log `forbidden` line |
|---|---|---|---|
| any, or none | `Forbidden` | `problem.forbidden` | `Forbidden: currentUser.role == manager and reason != ""` |

So a caller learns that it was forbidden, not which predicate it failed; the
developer wiring claims reads the predicate from the server log. The constant
is carried by Node's `ForbiddenError.detail` (read by every `onError` arm),
.NET's `DomainExceptionFilter`, Python's `install_error_handlers`, Java's
`ApiExceptionAdvice` and Phoenix's `ProblemDetails.problem_response/4` — plus
the LiveView forms' flash.

Consequences worth knowing:

- The aggregate method **drops its `currentUser: User` parameter** when the gate
  was its only use, so the entity stays callable from a saga, a seed, or a timer
  without fabricating a principal.
- A gate that references operation **parameters** resolves them to whatever the
  call site passes (`body.<name>` on a route, the caller's own expression at an
  inline op-call) — the parameters are not locals outside the method.
- `requires` is evaluated **before** `when`, so an unauthorized caller gets 403
  and never learns whether the operation would have been allowed in the row's
  current state.
- A gate is written only in the header.  A `requires` statement in an
  operation, `create` or `destroy` body is an error (`loom.requires-in-body`),
  and so is one before the first binding of a handler or workflow `create`
  body; the quick fix moves it into the header.  After a binding (`let`,
  `if let`, `for`) a handler or workflow body may still say `requires`: it gates
  on what the body loaded, and runs where it is written.

The gate reaches the caller by one of two routes. **Node, .NET, Java, and
Python** hoist it out of the aggregate method to the caller — the route handler / command
handler / service, plus the inline op-call inside a workflow or explicit
handler, because a gate that only the HTTP path evaluates is a gate a saga can
walk around.

**Phoenix/Elixir** gets there by a different factoring. Its guards
(`requires`, `precondition`, and the `when` gate alike) lift into a leading
`with :ok <- ensure(…)` chain on the **context function** — Phoenix's
application layer — leaving the Ecto schema a plain data struct. Because every
caller goes *through* the context function, enforcement is inherited rather than
re-emitted per call site:

```elixir
# lib/<app>/<context>.ex — the context function owns the gate
def close_ticket(%App.C.Ticket{} = record, params, current_user \\ nil) do
  with :ok <- ensure(current_user.role == "agent", {:forbidden, "Forbidden: currentUser.role == agent"}) do
    ...
  end
end
```

A workflow `create` gate scopes to `currentUser` + the starter's command params
(a saga has no aggregate `this`) and renders identically.

`currentUser` types against the system's `user { … }` claim block, so a gate
that is a **bare boolean claim expression** — the simplest permission check —
type-checks on its own:

```ddd
operation close() requires currentUser.permissions.contains(permissions.ticketsClose) { … }
```

No surrounding `== …` / `and …` is needed to satisfy the `bool` requirement:
`currentUser.permissions` types as the claim's declared `string[]`, so the
`.contains(…)` membership types as `bool`.

Default-deny is the language default for an `auth { … }` block
(see the note at the top).  Under an explicit `enforcement: opt` a
deployable on `auth: required` still serves any operation that
doesn't declare a `requires` gate.

#### The canonical `create` / `destroy` gate

`requires` is legal inside the canonical lifecycle actions too, and it is
enforced the same way — 403, at the caller.  The two halves differ in one respect
only, and it is the receiver:

```ddd
aggregate Shipment is optimisticallyConcurrent {
  reference: string
  quantity: int = 0

  create(reference: string) requires currentUser.permissions.contains(permissions.manage) {
  }

  destroy requires currentUser.permissions.contains(permissions.manage) and quantity == 0 {
  }
}
```

```ts
// generated (Hono) — the create route: gate, THEN the factory
const currentUser = (c as unknown as { get(k: "currentUser"): User }).get("currentUser");
if (!((currentUser.permissions).includes("ops.manage"))) throw new ForbiddenError("Forbidden: currentUser.permissions.contains(permissions.manage)");
const created = Shipment.create({ reference: body.reference, quantity: body.quantity });

// …and the destroy route: load (the 404 probe), gate, THEN delete
const existing = await repo.getById(Ids.ShipmentId(id));
if (!((currentUser.permissions).includes("ops.manage") && existing.quantity === 0)) throw new ForbiddenError("Forbidden: …");
await repo.delete(Ids.ShipmentId(id));
```

- A **`create`** guard may read `currentUser` and nothing else.  There is no
  instance until the factory runs, and the emitted `POST /<aggs>` takes the
  field-derived create input rather than the declared parameter list, so a
  parameter has no wire slot either.  Both are refused by
  `loom.lifecycle-guard-unreadable`, which names the offending refs.
- A **`destroy`** guard may also read `this`.  It follows the
  [gate order](#gate-order), like an operation's: a guard that reads only the
  principal refuses before the load, so a refused caller gets **403** for a
  missing id too; a guard that reads the row (the `quantity == 0` above) runs
  against the load, after the 404.  A parameter is still out (a DELETE carries
  no body).
- The gate precedes the write **and** any audit staging, so a denied create
  constructs nothing and a denied destroy records nothing.
- `errorStatuses("create" | "destroy", guarded)` declares the 403, so a generated
  client types the denial instead of treating it as an unexpected throw.
- **A delete is a write.**  A destroy is admitted by its own `requires` or by
  the context's `policy { write X requires … }`, which leads every create,
  operation and destroy of X; under `enforcement: denyByDefault` it needs one
  of them.  Like every write on an existing row it first passes the row's read
  gate (`read X requires …`, see "Gate order"), so a caller the read gate
  refuses gets the by-id read's 403 before any write gate runs.  Row scope
  still decides which rows the delete reaches: a row the caller cannot read is
  a 404.

**When the body comes from a macro**, that gate statement is not yours to write
— and neither `create` nor `destroy` has a header `requires` clause to fall back
on.  Hand the macro a named policy instead:
`has crud(requires: <Policy>)` splices `requires <Policy>()` first in each
emitted `create` / `update` / `destroy` body, and `softDelete` (on an
aggregate or a context) takes the same parameter.  Nothing is inherited — the rule
stays visible at the `with` call site.  See
[`scaffold-macros.md`](scaffold-macros.md#requires--gating-the-emitted-members).

Placement per backend is each one's own chokepoint: the route (Hono, FastAPI),
the Mediator command handler (.NET — its controller is a thin dispatch), the
service (Java), and the **context function** (Phoenix).  Phoenix's placement is
load-bearing rather than stylistic: it is the only backend whose frontend runs
in-process, and its scaffolded LiveView calls `<Ctx>.create_<agg>` and
`<Ctx>.destroy_<agg>!` **directly**, so a controller-level gate would have a
second front door.  The principal is threaded as an explicit argument (a LiveView
is a separate process from the HTTP request, so the plug's `conn.assigns` is not
reachable from it), and a nil principal denies rather than raising:

```elixir
# lib/<app>/<context>.ex — every REQUEST-side caller passes through this
def create_shipment(attrs, current_user \\ nil) do
  with :ok <- ensure(not is_nil(current_user) and (Enum.member?(current_user.permissions, "ops.manage")),
                     {:forbidden, "Forbidden: currentUser.permissions.contains(permissions.manage)"}) do
    create_shipment_unguarded(attrs)
  end
end

@doc "Create a Shipment with NO authorization gate — the in-process entry."
defdelegate create_shipment_unguarded(attrs), to: App.Warehouse.ShipmentRepository, as: :insert
```

**The seam splits, because not every caller is a request.**  A workflow
`factory-let` step, an event dispatcher, and the emitted integration tests all
create aggregates IN-PROCESS, with no request and no principal — and on the other
four backends a workflow body calls the domain factory directly, so the
aggregate's create gate never applies there at all.  Routing those through the
guarded seam denied (nil principal) a workflow whose own caller *did* hold the
permission: the same `.ddd` answering 200 on four backends and 403 on one.

So there are two entries, and the naming is the safety property:

| function | who calls it |
|---|---|
| `create_<agg>/2` (the plain name) | the request-side doors — controller, LiveView form, `DestroyForm` |
| `create_<agg>_unguarded/1` | the in-process callers — workflow block, event dispatch, emitted integration test |

The guarded one keeps the obvious name and delegates *through* the unguarded one,
so a caller that guesses `create_<agg>` gets the gate and there is exactly one
write path; bypassing authorization is something a call site has to say in a word
that shows up in review.  `delete_<agg>` splits the same way for a workflow
`destroy` step.

**A create or destroy reached from a workflow.**  A workflow changes aggregates
through the commands it sends, so the gate is the handler's: a handler that runs
`Agg.create(…)` or `Agg.remove(x)` evaluates the aggregate's `requires` and
`policy { write X }` for whoever sent the command, 403 before anything is stored
(`callGates`).  A command-started workflow sends as its caller; a reaction, an
event start and a timer send as the system principal, so a gate they must pass
names `currentUser.isSystem`.  The workflow's own `requires` authorizes who
starts it and does not stand in for a handler's.  `remove` on an aggregate with
no `destroy` is `loom.workflow-remove-without-destroy`.  A command-started
workflow `create` also refuses whoever `policy { read X requires … }` refuses
before it loads an `X`: a leading `requires` that enrichment adds
(`src/ir/enrich/policy-read-gates.ts`).

The frozen backends run no lifecycle gate in a sent handler, so a workflow that
sends a command whose handler creates or removes a row behind a `requires` is
refused there (`loom.target-frozen-unsupported`, `gate:lifecycle@sentHandler`).

**An event-sourced lifecycle guard: supported on `elixir`, refused on the other
four.**  Placement decides it, so this is a per-backend fact rather than a
property of event sourcing.  Phoenix hoists a lifecycle gate to the **context
function** — `create_<agg>(attrs, current_user \\ nil)`, with the controller
passing the real principal — so an `eventLog` aggregate's `create ... { requires
... }` binds and enforces there like any other gate.  The other four render the
ES create body into the domain `_init`, which has no principal in scope:
`currentUser` is a free identifier, so the guard does not deny, it does not
compile.  `loom.target-unsupported#lifecycle-guard-event-sourced` refuses it **naming the hosting
backends that cannot enforce it**, and points at the caller (the named
`operation` / `workflow` that issues the create) instead.

Two details worth knowing:

- The refusal covers **every** create on an event-sourced aggregate, not just
  the canonical one.  The create the backends render is `creates[0]` *by index*,
  so a named `create open(...)` on an event stream is the emitted one — and while
  the refusal read `canonicalCreate` alone, its guard reached `_init` untouched:
  `ddd parse` said `0 error(s)` and the generated project then failed to compile
  on a free `currentUser`.
- Under `denyByDefault` the absence of a gate is an **error on `elixir`** (the
  gate is both required and accepted there) and a **warning** on a host that
  cannot enforce one (`loom.default-deny-es-create-ungateable` — see the
  exception list above).  The rule is recourse, not persistence shape.

Beside its gate, a state-based `create` runs its whole body on the new row
([`06-behavior-and-statements.md`](language-reference/06-behavior-and-statements.md)).
A `destroy` renders its gate and nothing else: any other statement in its body is
`loom.lifecycle-body-dropped`, not a silent drop.

### Named policy functions

A **named policy function** names a reusable `requires` predicate once so a
non-trivial gate isn't re-typed at every operation it guards.  It is a
context-level declaration —

```
policy <Name>(<params>): bool ( = <expr> | { <expr> } )
```

— an **ambient** boolean predicate (it sees `currentUser`, its own parameters,
`permissions.<name>`, enum values, and sibling policy functions / criteria; it
has **no candidate row** — pass row fields in as arguments).  Parentheses are
**required** (even for zero parameters) so the parser distinguishes the
function form from the `policy {}` block ([tenancy](tenancy.md)).

```ddd
subdomain Sales {
  // `permissions { … }` is a SUBDOMAIN member — the catalogue is the
  // permission namespace, and `sales.approve` below is its qualified name.
  permissions { approve, manage }

  context Orders has handlers {
    enum OrderStatus { Draft, Approved }

    policy CanApprove(cap: money): bool =
      currentUser.permissions.contains(permissions.approve) and cap <= 10000
    policy IsManager(): bool { currentUser.permissions.contains(permissions.manage) }

    aggregate Order is optimisticallyConcurrent {
      amount: money
      status: OrderStatus
      // `CanApprove(amount)`: the argument is bound to the policy's parameter
      operation approve() requires CanApprove(amount) requires IsManager() {
        status := OrderStatus.Approved
      }
    }
  }
}
```

A `requires PolicyName(args)` reference is **inlined** at the gate (the
argument substituted for the parameter), exactly like a `criterion … of bool`
reference (see [`docs/criterion.md`](criterion.md)).  Lowering does the
inlining (`src/ir/lower/lower-expr.ts`), so no backend sees a policy call: the
result is an ordinary boolean gate expression, **enforced through the ordinary
`requires` → 403 path** — no new render code.  The generated `approve` body:

```ts
// node / Hono
if (!((currentUser.permissions).includes("sales.approve") && this._amount.lte(new Decimal("10000"))))
  throw new ForbiddenError("Forbidden: CanApprove(amount)");
if (!((currentUser.permissions).includes("sales.manage")))
  throw new ForbiddenError("Forbidden: IsManager()");
```

```csharp
// .NET / EF
if (!((currentUser.Permissions).Contains("sales.approve") && this.Amount <= 10000m))
    throw new ForbiddenException("Forbidden: CanApprove(amount)");
```

Composition falls out of the ordinary boolean operators
(`requires IsManager() and CanApprove(amount)`), like criteria.

| Diagnostic | When |
| --- | --- |
| `loom.policy-fn-return-type` | the return annotation is not `bool` |
| `loom.policy-fn-arity` | a `PolicyName(args)` call supplies the wrong argument count |
| `loom.policy-fn-cycle` | a policy function (transitively) references itself |
| `loom.policy-out-of-scope` | a policy reached from a context other than its declaring one, in any file of the project — a `PolicyName(args)` call, a `Ctx.PolicyName(args)` call, a bare `PolicyName` reference, or a call to a top-level function whose body names the policy (the function is inlined at the call site) — policies are context-local; redeclare it there |

### Row rules, `when` and `own`

Beside `local` and `deny`, the `policy {}` block takes three kinds of rule, and
per aggregate and per access they compose by one law (D-SHARING):

```text
read  = Base ∧ ((Reach ∧ Floor) ∨ Shares ∨ (Reach ∧ CrossTenantRules)) ∧ ¬Deny
write = the same, over the write rules
```

- **Level rules** set the caller's **Reach**:
  `allow [write] <level> on X [as x] [when <caller>] [where <row>]`. A caller
  reaches the union of the levels whose `when` admits it. `own` narrows `local`
  to the rows the caller created; `where` narrows a level to the rows its
  predicate admits. With no level rule the reach is `local`. Once level rules
  exist, a caller that no `when` admits reaches nothing.
- **Shares** — `allow [write] on X as x where …` — show a row whatever the
  caller's reach. Each share goes through a **share record**: an
  `exists S as s where …` that is tied to the shared row's own tenant
  (`s.tenant == x.tenant`), names the caller (a column of `s` compared with
  `currentUser` or `currentTenant`), and whose `S` only its own tenant may
  write (`tenantOwned`, no rule widening who writes it). A rule on `S` itself,
  addressed to the caller, lets a grantee read its grants. Anything else is
  `loom.policy-cross-tenant-unanchored`. When a share grants **write**, every
  `create` of its record must require write access to the shared row
  (`requires exists X for write as x where x.id == …`), or it is
  `loom.share-create-ungated`. Otherwise a read grantee could write itself a
  write share.
- **The registry rung** — `allow [write] on <Registry> when <cond>` — lets the
  callers `<cond>` admits read (with `write`, change) every tenant's registry row,
  and so switch into any tenant. `<cond>` may also ask for a permission
  (`currentUser.permissions.contains(support)`). It is valid on the `is tenantRegistry` aggregate
  only (`loom.policy-rung-not-registry`); the `when` is required
  (`loom.cross-tenant-rung-ungated`), and the rung only widens. A share record
  and the rung are the only ways a rule widens access across tenants: a row rule
  that opens another tenant's rows by a field of the row is
  `loom.policy-cross-tenant-unanchored`, and the word `crossTenant` after
  `allow` is `loom.removed-cross-tenant`. A handler that must read every tenant's
  rows says so in code, `X.all(C) ignoring tenantOwned`, behind a permission.
  See [`tenancy.md`](tenancy.md#the-policy--block--levels-row-rules-and-deny).

#### Rules without a tenant

The level rules do not need a tenancy. On an aggregate with no tenant the floor
is every row, so `local` is every row, `own` the rows the caller created, and a
caller no `when` admits reads nothing. "Each user sees their own orders" is one
rule:

```ddd
context Sales has handlers {                       // no `tenancy` in the system
  aggregate Order is attributed has crud { note: string  open: bool }
  policy {
    allow own on Order when currentUser.role == buyer
    allow local on Order when currentUser.role == admin
    allow local on Order as o when currentUser.role == clerk where o.open
    allow write own on Order when currentUser.role == buyer
  }
}
```

```ts
// sales/read-scopes.ts, node
export function orderScope(use: ReadBy): SQL | undefined {
  return and(
    or((whose(use).isSystem === true ? sql`true` : sql`false`), or(or(and((whose(use).role === "buyer" ? sql`true` : sql`false`), eq(schema.orders.createdBy, whose(use).id)), (whose(use).role === "admin" ? sql`true` : sql`false`)), and((whose(use).role === "clerk" ? sql`true` : sql`false`), eq(schema.orders.open, true)))),
  );
}
```

- **Every read and write follows it**: the list and its total, by id (404), a
  criterion read, a projection's count, the change history, an update and a
  delete. No `ignoring` drops it.
- **The system principal** (a listener, a timer) reads every row, so it can load
  what another user wrote.
- **A reference** to such a row resolves among the rows its writer may read, so a
  refusal (422) does not tell a hidden row from a missing one.
- **Live events** of the aggregate reach a browser as a name and an id, and the
  page reads the row again as its caller.
- **Not without a tenant**: a share (`allow on X as x where …`), whose proof needs
  the row's tenant. Write a level with a `where` instead.
- In a system **with** a tenancy such an aggregate is shared data: a rule on it
  reads the token's `permissions` or the caller's id, not `currentUser.role`,
  which is a role inside one tenant (`loom.tenancy-tenantless-gate`).
- Node only: a frozen backend refuses the rule (`loom.target-frozen-unsupported`).

A named policy function called inside a `where` (on the row, or on an `X id` it
dereferences with `exists`) is inlined into the query predicate:

```ddd
policy SharedWithMe(p: Product): bool =
  exists CategoryShare as s where s.category == p.category and s.tenant == p.tenant
    and s.grantee == currentUser.tenantId

policy {
  allow on Product as p where SharedWithMe(p)
  allow local on Note when currentUser.role == manager
  allow own on Note when currentUser.role == clerk
  allow local on Note as n when currentUser.role == reviewer where n.body != "draft"
}
```

```sql
-- Product read: the predicate the read query carries
WHERE p.tenant_id = $tenant
   OR EXISTS (SELECT 1 FROM category_shares s
              WHERE s.category_id = p.category_id AND s.tenant_id = p.tenant_id
                AND s.grantee = $tenant
                AND <CategoryShare's own read scope>)
-- Note read: one arm per level; a caller in none of the roles reads nothing
WHERE ($role = 'manager' AND n.tenant_id = $tenant)
   OR ($role = 'clerk' AND n.tenant_id = $tenant AND n.created_by = $user)
   OR ($role = 'reviewer' AND n.tenant_id = $tenant AND n.body <> 'draft')
```

The composition rules, the generated output and the diagnostics are in
[tenancy.md](tenancy.md#the-policy--block--levels-row-rules-and-deny) and the
language reference ([§17](language-reference/17-auth.md#row-rules-when-and-own)).

### Sharing — `shareable`

`has sharing` on a `tenantOwned` aggregate shares individual rows with people
of their tenant. `sharing` is a marker macro that emits plain Loom beside X
([capability vs macro](capabilities.md#relationship-to-macros)) — a `<X>Share` aggregate (one person
grantee; a `write` flag; `revoke()`),
its `<X>Shared` / `<X>Unshared` events, the `<X>GranteeIsMe` / `<X>SharedWithMe`
policy functions and the row rules that open X to its grantees — and
`allow share on X [when …]` decides who may create or revoke a share:

```ddd
aggregate Category is tenantOwned, optimisticallyConcurrent has sharing, crud { name: string }
policy { allow share on Category when currentUser.role == manager }
```

```sql
-- Category read for a grantee: the floor OR a live share addressed to it that
-- sits in the category's own tenant, read while the grantee operates in that tenant
WHERE c.tenant_id = $tenant
   OR EXISTS (SELECT 1 FROM category_shares s
              WHERE s.category_id = c.id AND s.tenant_id = c.tenant_id AND NOT s.revoked
                AND s.user = $user AND s.tenant_id = $tenant
                AND <CategoryShare's own read scope>)
```

A plain share never takes a row out of its tenant: a share naming a person of
another tenant opens nothing there, and with `tenantMembership` a person grantee
must be an active member of the sharing tenant (403). Sharing with another tenant is
`sharing(partners: P)` ([tenancy.md](tenancy.md#sharing-between-partner-tenants)).

A grant opens the row, not its fields: `mask unless` still redacts by the
grantee's own principal. The full surface, the routes and the diagnostics are
in the language reference
([§17](language-reference/17-auth.md#sharing--shareable)); the design record is
[D-SHARING](decisions/D-SHARING.md).


A reference written to a `tenantOwned` row is admitted under the target's read
scope, so a row shared with the caller can be referenced like one of its own;
see [`tenancy.md` → "Reference admission"](tenancy.md#reference-admission).

### Deny carve-outs

A **`deny` rule** is the negative twin of `allow`: a **deny-wins** carve-out that
removes access to an aggregate. It sits in the same `policy {}` block as the
`allow local` floor, and — like the bare `allow` form — omits the `read` word
(bare = read); the `write` verb selects the write access:

```ddd
policy {
  allow local on Invoice  // the own-tenant floor (the default, spelled out) …
  deny on Secret          // … but Secret is invisible (total READ carve-out)
  deny write on Invoice   // … and Invoice is read-only (WRITE carve-out)
}
```

- **`deny on X`** denies **read**: `X` becomes invisible — `findAll` returns `[]`
  and `findById` 404s. The write command-load reuses the read filter, so writes
  fail too.
- **`deny write on X`** denies **write** only: reads still work, but every instance
  mutation (update-style ops, `destroy`, applier dispatch) 404s.
<!-- gate: `test/fixtures/corpus/policy-deny.ddd` -->

**A body that only reads a row loads it under the read scope.** `let b = Badge.get(id)`
in a workflow or handler answers every row the caller may read, as `GET` does. It
takes the write scope only when that body changes, deletes or saves the row. A
workflow's loads are therefore always reads: the handler of a command it sends
loads the row for itself.

**Every mutation re-checks the write scope, whatever loaded the row.** A workflow
command or `commandHandler` can hold a row no write-scope load produced — one
`<Agg>.all(<criterion>)` returned, a `find`, a loop variable. Before such a body
mutates (an operation call) or removes a row it
holds, it re-loads that row through the same write-scope load the op route uses.
A row outside the caller's write scope — `deny write` — fails the **whole** body with the op route's 404, and the body runs
in one transaction, so the rows it already changed roll back. Rows are never
filtered out silently. A row the body itself created is exempt (it is not stored
yet). The requirement is derived from the body's `mutate` / `delete` effects
(`src/ir/util/write-scope-guards.ts`).

**Event reactors are not re-checked.** A reactor runs as the
[system principal](#the-system-principal--currentuserissystem), not as the user
whose command raised the event, so a held-row mutation in a reactor body skips
this re-check. That command already passed the caller's write scope, and a
reaction may legitimately update rows outside that caller's write scope — a
counter another tenant owns. A reaction that must stay inside
the originating user's scope says so with an explicit gate on `causedBy` or the
event's own fields.

```ddd
workflow touchLedgers {
  create() {
    let rows = Ledger.all(AnyLedger, page: { offset: 0, limit: 50 })
    for l in rows { send TouchLedger { id: l.id } }  // under `deny write on Ledger` → 404, nothing changes
  }
}
```
```ts
// node / Hono — the body's changes run in one transaction; each handler
// loads its row through `getById` (the write-scope load) before the mutation
await work.join(async (work) => {
  for (const l of rows) {
    await dispatchTouchLedger(work, { id: l.id });
  }
});
```

Deny is **all-or-nothing at the aggregate** — there is no level word. It composes as an
**always-false predicate** through the *existing* filter seams — the read
`contextFilters` (deny read) and the `writeScopeFilter` command load (deny write)
— so no backend grows new render architecture; each just renders the deny sentinel
to its native always-false fragment:

```ts
// node / Hono — deny read ANDs an always-false term into every Secret read
.where(and(eq(schema.secrets.id, id), and(isNull(schema.secrets.id), isNotNull(schema.secrets.id))))
```
```java
// Java / Spring — deny read is a Hibernate @SQLRestriction on the entity;
// deny write is `and 1 = 0` in the for-write @Query
@SQLRestriction("1 = 0")
@Query("select e from Invoice e where e.id = :id and 1 = 0")
Optional<Invoice> findByIdForWrite(@Param("id") InvoiceId id);
```

Deny wins: it is applied **after** the `allow` pass, so an always-false
carve-out dominates any allow on the same target. Unlike `allow`, deny is **not** restricted to `tenantOwned` aggregates —
`contextFilters` / `writeScopeFilter` exist on every aggregate.

| Diagnostic | When |
| --- | --- |
| `loom.policy-deny-unknown-aggregate` | the deny target names no aggregate in the context |
| `loom.policy-deny-duplicate` | the same `(aggregate, access)` is denied twice |
| `loom.policy-deny-shadows-allow` | *(warning)* an `allow` on the same target+access is shadowed by a `deny` — the allow is dead (deny wins) |

A lone `deny` with no matching `allow` is **not** flagged — aggregates are readable
by default, so a carve-out with no prior grant is meaningful.

### Field masking — `mask unless` (read redaction)

The **aggregate-field baseline** read mask (authorization.md §5) marks a field
"sensitive everywhere, shown only to the authorised": it is REDACTED (null on the
wire) UNLESS a `currentUser`-only predicate holds.

```ddd
aggregate Person is optimisticallyConcurrent {
  name: string
  salary: money mask unless currentUser.permissions.contains(permissions.salaryUnmask)
}
```

The predicate is a **bool** and, like a `requires` gate, references only
`currentUser` (+ constants) — it is evaluated at read projection as a param-free
caller check, never against the row.

The redaction lands at the **response boundary**: every read route (GET `/:id`,
each `find` shape) and explicit query-handler routes a masked aggregate through a
masked serializer that redacts each masked field to `null` unless the caller
satisfies its predicate — **fail-closed** (an unauthenticated request always
redacts). The masked field is nullable in the response schema. Internal
audit/provenance snapshots stay unmasked (they record the real value). A
mask-free aggregate is byte-identical.

**A mask does not cover the audit trail.** An audited aggregate's trail
(`changeAudited`) stores the values a mask hides, and a read of `AuditEntry`
returns `before` and `after` unmasked: who may read the trail is its own
decision, made by `policy { read AuditEntry requires … }`, and without that
policy every read of it answers 403. A `secret` or `internal` field never enters
a snapshot. The row's history (`GET /<agg>/{id}/history`, `history(id)`) reads
the same trail under the same gate and shows the same values. See
[Who may read the trail](audit.md#who-may-read-the-trail). A frozen backend
still drops a masked field's change from the history for a caller who fails the
predicate.
<!-- gate: `test/fixtures/corpus/field-mask.ddd`, `test/fixtures/corpus/projection-source-mask.ddd` -->

On **node** the redaction is in the aggregate's serializer,
`<context>/<aggregate>.wire.ts`: each masked field is one expression, and a
second function gives the full copy the audit trail stores
([D-TYPED-EXITS](decisions/D-TYPED-EXITS.md)).

```ts
// generated (Hono) — people/person.wire.ts
export function personWire(person: Person, currentUser: User | null) {
  return wire({ id: person.id as string, name: person.name, salary: currentUser !== null && ((currentUser.permissions).includes("hr.salaryUnmask")) ? person.salary.toFixed(4, Decimal.ROUND_HALF_EVEN) : null, rowVersion: person.rowVersion });
}
```

```py
# generated (FastAPI) — reads the ambient principal, no caller-passed arg
def to_wire_masked(self, root: Person) -> dict[str, object]:
    d = self.to_wire(root)
    _mask_user = current_user()
    if not (_mask_user is not None and ("hr.salaryUnmask" in _mask_user.permissions)):
        d["salary"] = None
    return d
```

On **Java** the aggregate's `<Agg>Response` record gains a second static mapper,
`fromMasked`, that binds the ambient principal off the static
`CurrentUserAccessor.currentOrNull()` and redacts each masked component; the read
services + explicit handlers project through it, while audit before/after
snapshots keep the unmasked `from`.

```java
// generated (Spring) — audit keeps `from`; reads use `fromMasked`
public static PersonResponse fromMasked(Person value) {
    User viewer = CurrentUserAccessor.currentOrNull();
    return new PersonResponse(value.id().value(), value.name(),
        (viewer != null && (viewer.permissions().contains("hr.salaryUnmask"))) ? value.salary() : null);
}
```

On **.NET** the redaction is inlined into the wire projection itself, guarded by
a C# pattern match on the ambient `RequestContext.Current` — no separate masked
mapper.

```csharp
// generated (.NET) — the read handler's projection, two masked fields
return found is null ? null : new PersonResponse(found.Id.Value, found.Name,
    (RequestContext.Current?.CurrentUser is { } viewer && ((viewer.Permissions).Contains("hr.salaryUnmask"))) ? (decimal?)(found.Salary) : null,
    (RequestContext.Current?.CurrentUser is { } viewer2 && ((viewer2.Permissions).Contains("hr.salaryUnmask"))) ? (string?)(found.NationalId) : null);
```

The pattern variable is **numbered** from the second one on (`viewer`, `viewer2`, …) rather
than fixed. `x is { } n` declares `n` in the enclosing BLOCK, not in the
conditional expression that tests it, so a second wrap in the same C# scope
would redeclare the same local — `CS0128`. Two masked fields on one aggregate
(above) hit that inside a single projection; a command on a `changeAudited` aggregate hits it across
two, because its handler renders the projection once per before/after snapshot.
Names are allocated per C# scope in field order (`MaskNamer`,
`generator/dotnet/dto-mapping.ts`), so an emitter that renders more than one
projection into one method body threads a single allocator through all of them.

On **Elixir** (vanilla Phoenix) the aggregate REST/ES controller's `serialize/1`
becomes the redacting serializer — it delegates to `serialize_unmasked/1` (the
raw map, which audit before/after snapshots project through) and nils each masked
key unless the ambient principal satisfies the predicate. The controller has no
`conn` in scope, so it reads the principal from the process dictionary the Auth
plug stashes (`Process.put(:current_principal, user)`).

```elixir
# generated (Phoenix) — reads the principal off the process dictionary
defp serialize(record) do
  current_user = Process.get(:current_principal)
  wire = serialize_unmasked(record)
  wire = if current_user != nil and (Enum.member?(current_user.permissions, "hr.salaryUnmask")), do: wire, else: Map.put(wire, "salary", nil)
  wire
end
```

#### Masks on a contained part's field

A field of a contained `entity` part takes the same clause, and redacts on every
element under the same principal read the root uses:

```ddd
aggregate Ticket is optimisticallyConcurrent {
  subject: string
  contains comments: Comment[]
  entity Comment {
    body: string
    internal: bool mask unless currentUser.role == agent
  }
}
```

The root's response serializer is then the redacting one, even when no root field
is masked, and it descends into the containment:

```ts
// generated (Hono) — people/ticket.wire.ts
export function ticketWire(ticket: Ticket, currentUser: User | null) {
  return wire({ id: ticket.id as string, subject: ticket.subject, rowVersion: ticket.rowVersion, comments: ticket.comments.map((e: Comment) => ({ id: e.id as string, body: e.body, internal: currentUser !== null && (currentUser.role === "agent") ? e.internal : null })) });
}
```

```elixir
# generated (Phoenix) — `serialize/1`
wire =
  Map.replace_lazy(wire, "comments", fn items ->
    Enum.map(items || [], fn masked_0 ->
      masked_0 = if current_user != nil and (current_user.role == "agent"), do: masked_0, else: Map.put(masked_0, "internal", nil)
      masked_0
    end)
  end)
```

Node writes the part's masked member inside the root's serializer, as above;
Python walks the same plan in `to_wire_masked`; .NET wraps the part's argument
inside the inlined `new CommentResponse(...)` projection; Java gives
`CommentResponse` its own `fromMasked`, which the root's `fromMasked` maps the
collection through.  The part's member is nullable in every response schema.

The taint reaches part members too: a root `derived` that reads one
(`comments.count(c => c.internal)`) and a part `derived` computed from its own
masked field carry the mask; a read predicate over one gates the read; a write
through a part-typed `let` (`let c = comments.first()  c.internal := v`) is
gated; an event payload reading one is a laundering source; and the
containment's audit-history change entry is dropped for a caller who fails any
mask inside the part.  Two shapes are refused: a part `derived` reading ANOTHER
part's masked member (`loom.field-mask-on-part` — the part's projection redacts
only its own members; compute it on the root), and a mask on a value-object
field (`loom.field-mask-on-value-object` — a value has no read boundary of its
own; mask the field that holds it).

A declared `response <Agg>Response` (or `<Part>Response`) record — the read
contract `handlers` splices, or one written
by hand — takes its masks from the aggregate: each record field the aggregate
masks (a `mask unless` field, or a `derived` the taint marks) renders nullable
and redacts under the same predicate, so a record can never drop a mask.  A
payload field cannot declare `mask unless` itself (`loom.field-mask-on-payload`):
no serializer would apply it.

#### Where a masked value flows — the visibility taint

A mask protects the field only if every place its value reaches applies it.
One pass (`src/ir/enrich/mask-flow.ts`) says which masked fields a value was
computed from, and each sink either **inherits** the predicate or is **refused**
in phase ⑦:

| Sink | What happens |
| --- | --- |
| a `derived` that reads a masked field (directly, through another derived, or through a `function` or a domain service it calls) | redacts under the conjunction of the masks it reads — it is on the wire with `maskUnless`, so the masked serializer nulls it |
| the `params` of a broken invariant or `precondition` that reads a masked field or derived | on node, the key is left out for a caller the mask refuses (and when there is no caller), whatever the value; the refusal itself is unchanged.  A refusal raised inside `with currentTenant = x { … }` or inside a block that runs as a service principal (`with currentUser = Janitor { … }`) carries no `params` at all, masked or not and whoever asks: the block may read what its caller may not.  A `fail` with a declared error answers the fields the model gives it there too, so a field filled from such a row is the author's disclosure |
| a read whose predicate or `sort:` reads a masked field — a `criterion` behind `getHandler` / a `queryHandler`'s, `commandHandler`'s or workflow `create`'s `<Agg>.find(C)` / `<Agg>.all(C)` / a retrieval, the same reads inside a `reading` domain service the body calls or answers with, or an `exists` over the masked aggregate in any of these (from another aggregate or another context) | inherits the mask as a leading `requires` (403), evaluated before the query: a 200-or-404 on a guessed value would be an existence oracle, and row order discloses an ordering key the same way.  Several masked fields in one read require all their masks (AND); a gate the body already leads with is not repeated |
| a handler, workflow or operation result computed from a masked field: the value, a comparison or sum of it, a record field that holds it, a value chosen by a branch on it, a declared error's field | refused (`loom.mask-flow`), since no serializer redacts it.  Return the aggregate's response, hold the caller to the mask with `requires` or a branch on it (`match { currentUser.role == hr => e.pay else => null }`), or accept the one answer with `exposed(…)`.  The value is followed through `let`, functions, domain services and called operations.  What a query answers this caller is redacted already; what one answers inside `with currentUser = …` was redacted for that principal, so it is refused here |
| an argument computed from a masked field, passed to an operation, or to the constructor of a value object, whose named rule reads it | refused (`loom.mask-flow`): the rule's refusal would answer it in `params` |
| an operation that writes a caller-supplied value into a masked field (the generic `update` among them), or anything it chose on such a value, a write past a `return` it decided included | inherits the mask as a hoisted `requires` (403); for what the `patch(…)` of an update alone writes it runs only when the body carries the masked key.  The value is followed through `let`, functions, another field written first, private operations, operations of a part, a domain service that takes the row, a `stamp onUpdate`, every turn of a loop and the events an event-sourced operation raises, and into the parts the body builds: a part put in the place of another (`main := Line { … }`, a part inside it, a whole list) writes its masked fields, the first time too.  A stored part the caller chose to put there (`main := x > 0 ? spare : main`) writes all of its masked fields.  A part added to a list, or left where it is stored, writes over nothing and is not gated, nor is a constant, which is the author's own write.  In a part the caller picked (`let l = lines.get(line)`) every write of a masked field is gated, a constant too: the caller chose which value it replaces.  A handler or a workflow is one body with the operations and commands it runs, and takes the gate for what only they together write |
| a predicate that picks the rows of every read: a capability `filter`, and a policy rule's `when` and `where`, an `exists` in one included (`allow local on Memo as m where m.desk == currentUser.desk`) | refused (`loom.mask-flow`), on every target, unless the field is read through `exposed(…)`: `where exposed(m.desk) == currentUser.desk`.  The rows a caller gets tell the value, also when they are compared with the caller's own claim, and a gate would refuse the callers the rule is for.  A rule that holds only for callers the mask admits (`when currentUser.role == hr`, or that test before the field in the `where`) needs none.  A field the compiler picks rows by, the tenant field or the `createdBy` of `allow own`, cannot carry a mask |
| the `requires` or `when` of an operation, `create` or `destroy` that looks a row up by a masked field: `requires exists Badge as b where b.code == guess` | inherits the mask as a leading `requires` (403): the mask runs first, before the lookup, so a right guess and a wrong one get the same answer.  `exposed(…)` around the lookup, or around the comparison in it, accepts it.  It applies to the whole gate, also where another arm of an "or" would admit the caller.  A rule on the row itself (`requires this.code == guess`) is a refusal, which [may depend on the value](#accepting-that-a-masked-value-leaves--exposed) |
| a `create` | not a sink: a new row has no stored value to overwrite |
| the synthesized `inspect` — what `toString()` / `Inspect`, and so every log line and exception, print | redacts the field as `<redacted>`, like a `sensitive` one |
| a value written where somebody else reads it later: an assignment, a `create`, a new part, a stamp, an `observe` body and that its `when` let it run, workflow state, a folded projection's column, an event field, and what a `migration` block copies into a new field or a folded projection | refused (`loom.mask-flow`) unless the field that takes it carries at least the same masks.  The caller's own `requires` does not help: it judges this caller, not the next reader.  A value read off an event or a row of another context keeps its mask, a dead letter's `payload` keeps those of every event it can hold, and so does what a sent query or command answers (`let p = send Catalog.Info { … }  note := p.cost`): a row, a `<X>Response` record, or a value or record its handler computed, whatever gate that handler has |
| a value that leaves the model: a mailer or another `resource`, a port, a call to another deployable's api, a `send` | refused (`loom.mask-flow`): nothing there can carry a mask |
| a hand-written `inspect` that reads a masked field | refused (`loom.mask-flow`): every log line and exception prints it |
| a masked or `secret` state or part field of an event-sourced aggregate that a fold fills from an event field that does not carry every mask of the field (the stream answers whoever the event's mask admits): copied, computed, passed through a `let`, a function, another field (in the same fold or another one), a value object or a part built there, or chosen by a branch on it (`if e.pay > 3 { pay := 1 }` too) | refused (`loom.mask-flow`): the event stream answers the event as declared.  `exposed(…)` around the read accepts it |
| a masked or `secret` column of a folded projection, filled in any of those ways from such an event field, where a route answers the event: an event-sourced aggregate's stream (the events it folds), the browser stream (a `delivery: broadcast` channel; it leaves a masked event field out) or the dead letters (a `log` or `work` channel, once a `policy` line opens `read DeadLetter`) | refused (`loom.mask-flow`), for the same reason |
| an event that declares its own `mask unless` field, carried by a channel bound to a broker (`channelSource`) | refused (`loom.field-mask-event-broker`): it would be published in clear, and the deployable that reads the channel applies its own rules.  It is accepted when every `emit` of the event writes the field as `exposed(…)`; an event raised only by hand-written `extern` code has no `emit` to mark and stays refused.  Delivery inside one deployable is unaffected |
| a predicate or a `sort:` over a dead letter's `payload`, when an event of the context has a hidden field | refused (`loom.mask-flow`): the field is `null` in the answer, and the database compares the event as stored.  `payload` is no `?sort=` key either |
| a `unique (…)` key over a masked field | refused unless the create, and every operation that writes a member of the key (masked or not), requires the mask predicate or writes it inside an `if` on it — `loom.field-mask-unique-oracle` (a 409 answers whether another row holds the same values).  A call in a `with currentUser = …` block needs the predicate of its caller too: that principal's rights do not help |
| a query-time projection's `join` | a `select` computed from a masked field of the joined row, or of a part of it, is `null` for a caller the predicate refuses, as for one of the source.  `exposed(…)` around the value answers it to everyone |
| a query-time projection's `from` source, an aggregate or a folded projection | a `select` computed from a masked field — the field, an expression, a `derived` or `function` that reads one, an aggregation, or a value read through a join keyed by one — is `null` for a caller the predicate refuses.  A `where` or a `group by` that reads one is a leading `requires` (403), as on any read.  A query handler that reads the rows gets the same nulls and the same 403; rows it reads inside `with currentUser = …` are computed for that principal, so answering a masked field of one is refused (`loom.mask-flow`).  A field it takes off a row must be declared optional (`loom.projection-select-optional`).  A projection with no `select`, and a source whose capability `filter` compares a masked field, are refused (`loom.mask-flow`).  The frozen backends refuse a masked source |
<!-- gate: `test/fixtures/corpus/field-mask.ddd` -->

A `secret` field is followed by the same pass, as a mask that nobody satisfies:
no `requires` admits it, a `derived` over it is refused rather than redacted,
and a read that filters by it is refused rather than gated.  What `internal` and
`secret` each promise is in
[Domain modeling](language-reference/03-domain-modeling.md#what-internal-and-secret-promise).

A value is followed through every body the operation reaches: a `private operation` or
a `function` called as a statement or inside an expression, a `derived` member of the
root, a part, a base or a value object, a lambda, and a body that calls itself.  So is
what decided that a body runs: an arm of a ternary or a `match`, the second operand of
`and`, `or` and `??`, a turn of a loop, and what stands after an early `return`.  Taking a
part out of its list counts as a refusal decided by the references to that part, since a
part that is referred to stays.

Every inherited gate is the mask predicate alone.  It reads only `currentUser`
(`loom.field-mask-not-current-user`), never the row or the value the caller
sent, so a right guess at the hidden value and a wrong one get the same answer.

```ddd
aggregate Driver is optimisticallyConcurrent, has crud {
  name: string
  ssn: string mask unless currentUser.role == hr
}
criterion BySsn(s: string) of Driver = this.ssn == s
query GetDriverBySsn { s: string }
queryHandler GetDriverBySsn(q: GetDriverBySsn): Driver {
  if let d = Driver.find(BySsn(q.s)) { return d } else { notFound }
}
workflow CheckSsn {
  create(s: string) { let d = Driver.find(BySsn(s)) }
}
```

```ts
// generated (Hono) — the handler route and the workflow's create route each lead
// with the inherited gate: a non-hr caller gets 403 before the query runs,
// never a 200-or-404.
if (!(currentUser.role === "hr")) throw new ForbiddenError("Forbidden: mask unless — the read filters Driver on a masked field");
const d = (await drivers.findBySsn(s, { limit: 1 }))[0] ?? null;
```

```ddd
aggregate Employee is optimisticallyConcurrent, has crud {
  name: string
  salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
  derived band: string = name + " / " + string(salary)   // redacts with salary
}
```

```ts
// generated (Hono) — the serializer's `band` member redacts too
band: currentUser !== null && ((currentUser.permissions).includes("hr.unmask")) ? employee.band : null
```

**A branch that compares an optional claim.** A mask is not true for a caller
without the claim ([a missing claim never grants anything](#hono)). A gate refuses a missing
claim; a branch means what it says. A `requires`, and a `precondition` that reads
`currentUser`, are gates: `precondition currentUser.desk != "north"` refuses a caller without
a desk, and holds the mask by the same text. In a ternary, a `match` or an `if`,
`!= "north"` is true without a claim, so a branch holds the mask only when it rules out a
missing claim too. Write the test right beside the comparison:
`(currentUser.desk != null and currentUser.desk != "north") or currentUser.role == hr`. A
`precondition` over a parameter that was given the claim is a condition on that value, not a
gate: `precondition d != "north"` in a called body passes for a null `d`. Otherwise the model is refused (`loom.mask-flow`), and the error names the claim.
A role outside `roles { }` is ruled out by naming the roles.

```ddd
limit: int mask unless currentUser.desk != "north"
```

```ddd
return Card { limit: currentUser.desk != "north" ? c.limit : null }                                  // refused
return Card { limit: (currentUser.desk != null and currentUser.desk != "north") ? c.limit : null }   // accepted
```

```ts
// generated (node): the condition as written
limit: (currentUser.desk !== null && currentUser.desk !== "north") ? c.limit : null,
```
<!-- gate: `test/fixtures/corpus/mask-branch-claims.ddd`, `test/ir/mask-branch-claims.test.ts` -->

**Who may change a masked field.** Choosing the stored value counts as sending
it, so a branch on what the caller sent is gated like the value itself. What the
author writes regardless of the caller is not:

```ddd
pay: int mask unless currentUser.role == hr
operation setLevel(high: bool) { if high { pay := 100 } else { pay := 50 } }   // 403 without the mask
operation reset() { pay := 0 }                                                  // open: the author's own write
```

**Spelling makes no difference.** A field counts as read wherever its row is: behind
parentheses, off one of two rows a condition picks, in a list, or in a domain
service that is given the row.

```ddd
projection SeatPay {
  from Seat as s
  join Emp as e on s.emp
  select pay   = (e).pay,                  // null for a caller the mask refuses
         level = Grades.level(e),          // so is this: the service reads `of.pay`
         title = Grades.title(e),          // it reads `of.name`: answered
         shown = exposed(e.pay)            // accepted: answered to everyone
}
```
```ts
// generated (Hono)
const seesPay = currentUser !== null && (currentUser.role === "hr");
return wire({
  pay: seesPay ? (emp === undefined ? null : (emp).pay) : null,
  level: seesPay ? (emp === undefined ? null : Grades.level(emp)) : null,
  title: emp === undefined ? null : Grades.title(emp),
  shown: emp === undefined ? null : (emp.pay),
});
```
<!-- gate: `test/fixtures/corpus/projection-source-mask.ddd` -->

A [named policy function](#named-policy-functions) called on a masked field is
read as if its body stood there: its result is refused, hidden or gated like the
comparison it makes.

Why one analysis and not a check per position, and why `exposed(…)` is the only
way out: [D-MASK-FLOW](decisions/D-MASK-FLOW.md).

#### What an `exists` tells

A read whose predicate asks whether a row of another aggregate `exists` answers
with that aggregate's rows without showing one: the desks that come back are the
booked ones.  So the read inherits the `policy { read X requires … }` gate of
every aggregate its `criterion` or `retrieval` asks about, as a leading
`requires` (403).

```ddd
policy { read Booking requires currentUser.role == clerk }
criterion Taken() of Desk = exists Booking as b where b.room == this.label
query TakenDesks { }
queryHandler TakenDesks(q: TakenDesks): Desk[] { let t = Desk.all(Taken())  return t }   // 403 for who is no clerk
```
```ts
// generated (Hono) — ahead of the read
if (!(currentUser.role === Role.clerk)) throw new ForbiddenError("Forbidden: read Booking requires currentUser.role == clerk");
```

It holds for a query handler, for a domain service it calls, and for a command
whose result is computed from such a read.  Three things take no gate:

- a command that answers something else, a `precondition` and a `requires`: the
  caller learns only that he was refused;
- a capability `filter` or a row rule (`allow on Desk as d where exists …`): it
  decides which rows the caller has, whoever may read the rows it asks about;
- an `exists` written `exposed(…)`: the author says that this much may be seen,
  and the build warns (`loom.mask-exposed`), naming the aggregate.

```ddd
criterion Occupied() of Desk = exposed(exists Booking as b where b.room == this.label)
```

The rows an `exists` looks through are always the ones the caller's tenant and
the aggregate's row rules leave him.
<!-- gate: `test/fixtures/corpus/exists-read-gate.ddd` -->

#### Accepting that a masked value leaves — `exposed(…)`

Sometimes the value is meant to go out: a receipt goes to a masked address.
`exposed(…)` around the value accepts that one exit, and warns on every build
(`loom.mask-exposed`), naming the field.  Every other use of the field stays
checked.  It changes nothing at run time.

```ddd
email: string mask unless currentUser.role == manager

mail.send(exposed(c.email), "Receipt", body)     // accepted here
note := c.email                                  // still refused
```
```ts
// generated (Hono) — a grouping, nothing else
(await mail$send((c.email), "Receipt", body));
```

Around a value that carries no mask, or where nobody reads it, it accepts
nothing and is refused (`loom.mask-exposed-nothing`), unless it asks whether a
read-gated row exists: see [What an `exists` tells](#what-an-exists-tells), or
lets the caller [choose between calls](#letting-the-caller-choose-between-calls).

It accepts the value the expression computes, never what it was computed from.
A `provenanced` field is served with its lineage, which lists each input, so a
write into one is refused (`loom.mask-flow`) even under `exposed(…)`: see
[who can read a lineage](provenance.md#generated-runtime-hono).

**A refusal a masked value decides.**  A caller who sees whether a call is
refused can find the value by trying: with `precondition to > cost`, the lowest
`to` that passes is one above the cost.  So a refusal whose outcome a masked value
decides, for a caller the mask refuses, is an error (`loom.mask-flow`):

- a `precondition`, a `requires` or a `when` that reads it, directly or through a
  `derived`, a `function` or a called operation;
- a declared error, a `fail` or a not-found that a branch on it leads to;
- the rule of a value object, a new part or a new row built from it, and what the
  row's `create` checks (`requires`, `precondition`);
- a rule that stands after a `return` it decided, in a branch or in a loop;
- `.first` of rows it selected, a load by a masked id, and a part found by one
  (`lines.get(pick.line)`);
- the same in a body that runs for this caller: a called operation, a sent
  command, a `with currentUser = …` block, whose principal's rights do not help;
- an `invariant` that compares it, for every operation that writes something the
  invariant reads, a stamped field included, and for every operation where it
  reads the clock or the caller.  One over the masked field alone (`invariant cost > 0`) needs
  nothing: writing that field takes the mask already.

Hold the caller to the mask, or accept the refusal with `exposed(…)`:

```ddd
price: int
cost: int mask unless currentUser.role == hr
invariant aboveCost: price >= exposed(cost)        // accepted: whoever sets `price` can find `cost`
operation reprice(to: int) requires currentUser.role == hr {
  precondition to > cost                           // held: only hr gets here
  price := to
}
```

```ts
// generated (node) — `exposed` leaves parentheses; the refusal's `params` still name no cost to a caller the mask refuses
if (!(this._price >= (this._cost))) throw new DomainError("Above cost", /* … */);
```

A `secret` may decide a refusal without `exposed(…)`: checking a guess against it
is what it is for.  Finding a row or a part by one with `get` is no such check, and
is refused (`loom.mask-flow`) for every caller unless the key is written
`exposed(…)`.

**What a mask does not promise.**  A masked value can still be inferred from:

- *which declared error a handler took*, once the sender stores it.  Recording
  "rejected" after a limit check is an ordinary thing to do, and a refusal has no
  `exposed(…)` to mark it with.  The same fact computed as a value has one, and so is
  refused without it (`p.cost < 5 ? 0 : 1`):

  ```ddd
  match r {
    Low l => { send MakeMemo { text: "cheap" } }      // accepted: tells that cost is low
    int n => { send MakeMemo { text: "dear" } }
  }
  ```

- *what a read found by it*.  The read is gated for the present caller; which rows it
  found, or how many, is not followed into what the body does with them:

  ```ddd
  criterion Dear(n: int) of Product = this.cost > n
  let found = Product.all(Dear(100))                  // 403 for a caller the mask refuses
  let m = Memo.create(count: found.count)             // accepted: the count is stored in clear
  ```

- *whether a row can be deleted*: a row that another one refers to stays, and the
  delete is refused (409), whether the reference is masked or not;
- *hand-written code*: an `extern` operation, a port or a hatch that reads the
  row can answer or refuse as it likes;
- *a rule tightened after rows were stored*: a stored row that breaks the new
  rule refuses every change until it is repaired;
- *a computation that fails*, such as `10 / (cost - by)` or a number out of
  range.

Where that matters, gate the operation on the mask.

**Nor that a value stored in one call is held back in the next.**  The write
gate follows what the caller sent through one call, which is one request: an
operation, or a handler or a workflow with every operation, domain service and
sent command it runs.  A value kept in a clear
field and copied into the masked one by a later call is the author's own write
of clear data, so the copying operation gets no gate:

```ddd
operation propose(to: int) { proposed := to }   // `proposed` is clear: open to every caller
operation accept() { pay := proposed }          // no gate: anyone who may call it sets `pay`
```

Put the gate on the operation that copies:
`operation accept() requires currentUser.role == hr { … }`.  Done in one call,
`proposed := to` followed by `pay := proposed` is gated, and so is a handler that
calls both operations.  There the gate leads the handler, or the
`with currentUser = …` block the write stands in:

```ddd
command Settle { emp: Emp id  to: int }
commandHandler Settle(cmd: Settle) {
  let e = Emp.get(cmd.emp)
  e.propose(cmd.to)
  e.accept()
}
```

```ts
// generated (Hono) — ahead of the handler's first read
if (!((!currentUser.isSystem) && (currentUser.role === "hr"))) throw new ForbiddenError("Forbidden: mask unless — only a caller who can read Emp.pay may change it");
```

What the caller sent also decides which operation runs, so
`if cmd.high { e.raise() }`, where `raise` writes a constant into `pay`, takes the
gate.  So does a call on rows, or on a count, that a query finds by a field the same
request wrote earlier, and one on the row a criterion finds
(`if let e = Emp.find(Highest(cmd.limit)) { e.raise() }`).  Which row the handler loads by its id does not: a caller names the row of
an operation's own route too.  That holds for what a later query in the same request reads of
that row as well: naming one row rather than another can decide what the query finds, and takes no gate.  A row the request itself creates has no value to
protect from it.

##### Letting the caller choose between calls

A caller who may run each operation by its own route may be meant to choose between
them in a handler too.  `exposed(…)` around what the caller sent, in the condition of
a handler's or a workflow's `if`, accepts that choice: the gate is not added, and every
build warns (`loom.mask-exposed`), naming the field.  It accepts the choice alone.  A
value the caller sends into the field still takes the gate, and so does another choice
that has no `exposed(…)`:

```ddd
commandHandler Review(cmd: Review) {
  let e = Emp.get(cmd.emp)
  if exposed(cmd.high) { e.raise() } else { e.lower() }   // accepted here
}
```
```ts
// generated (Hono): no gate leads the handler
if ((cmd.high)) {
```

Around anything but what the caller sent (a field of a row, a `let`), or where the
request would take no gate, it does not accept a choice.

**A gate is judged when the call is reached.**  An operation called without a condition
has its gate ahead of the handler's body.  Inside an `if` or a loop, or behind a `send`,
the gate runs with the call, after whatever the body did before it: a mail sent by then
stays sent.  Where that matters, put the handler's or the workflow's own `requires` in
front.

#### Masked fields and the generated `update`

A caller who cannot read a masked field cannot change it either.  The generated
`update` (`has crud`) is a JSON Merge Patch
([RS-47](conformance-semantics.md#rs-47--the-generated-update-body-is-a-json-merge-patch-an-absent-key-keeps-the-stored-value-null-clears-a-t-field)),
so a caller who reads the field as `null` leaves it out of the patch and the
stored value stays.  A body that **carries** the masked key — any value,
including the one already stored — is refused with 403 unless the caller
satisfies the mask predicate, and nothing is written.  Any other operation that
writes a parameter into a masked field requires the predicate outright.  So does an
`update` that writes the field another way beside its `patch(…)`, by an assignment, an
operation it calls or a stamp: that write happens whatever the body leaves out.

In such an `update`, a parameter the body leaves out holds the stored value, so it is as
hidden as the field.  Reading it anywhere but in `patch(…)` follows the rules for the field
itself: copied into a clear field or an event it is refused (`loom.mask-flow`), and a
`requires` or a `precondition` that compares it needs the caller held to the mask first:

```ddd
operation update(name: string, salary: decimal) requires currentUser.role == hr {
  patch(name, salary)
  precondition salary > 0          // held: only hr gets here
}
```

```ts
// generated (Hono): what `salary` holds where the body leaves it out
aggregate.update((body.name === undefined ? aggregate.name : body.name), (body.salary === undefined ? aggregate.salary : body.salary));
```

```ddd
aggregate Employee is optimisticallyConcurrent, has crud {
  name: string
  salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
}
```

```ts
// generated (Hono) — <api>/routes.ts: gated on the KEY, not its value
if (body.salary !== undefined && !((currentUser.permissions).includes("hr.unmask"))) throw new ForbiddenError("Forbidden: mask unless — only a caller who can read Employee.salary may change it");
aggregate.update((body.name === undefined ? aggregate.name : body.name), (body.salary === undefined ? aggregate.salary : body.salary));
```

The gate is a hoisted `requires`, so it runs wherever the operation's gates run
(the route, a workflow block, and on Phoenix the context seam the LiveView edit
form also calls).  A client that echoes a whole read body back sends the masked
key as `null`, so it is refused: send only the keys you mean to change.

The write side inherits the mask as a hoisted gate (above); a gate of your own
on another field has the same shape:
`operation update(…) requires <field> == this.<field> or <caller-check>`.

| Diagnostic | When |
| --- | --- |
| `loom.field-mask-not-current-user` | the predicate references the row / a param, not just `currentUser` |
| `loom.mask-flow` | a value computed from a masked field reaches an answer the caller is not held to, a projection row that does not redact it, or a place its mask does not follow; or a `filter` or policy rule picks rows by one |
| `loom.mask-exposed` (warning) | an `exposed(…)` accepts that a masked value leaves there, or that a read tells whether a read-gated row exists |
| `loom.mask-exposed-nothing` | an `exposed(…)` accepts nothing |
| `loom.field-mask-principal-without-auth` | the predicate reads `currentUser` but the hosting deployable has no auth (no `auth: required` + `user {}`) — there is no principal to evaluate it against, so the field could only ever read as null; the mask-side sibling of `loom.guard-principal-without-auth` |
| `loom.field-mask-unsupported` | no backend deployable hosts the context, so no read projection emits the redaction |
| `loom.field-mask-event-broker` | a broker-bound channel carries an event that declares its own `mask unless` field, and not every `emit` accepts it with `exposed(…)` |
| `loom.field-mask-unique-oracle` | a `unique` key includes a masked field, and the create or an operation that writes a member of the key does not hold its caller to the mask predicate |
| *(AST)* `'mask unless' … must be of type 'bool'` | the predicate is not a bool |

### Read gates

Who may read an aggregate is one line in its context's `policy` block, beside
the `allow` / `deny` rules:

```ddd
policy {
  read Ticket requires currentUser.role == agent
  read Product requires true          // intentionally public
}
```

The gate covers **every read** of the aggregate: the list `GET /<plural>`, the
by-id `GET /<plural>/{id}`, each declared find's route, the audit history read
(`GET /<plural>/{id}/history`), and the scaffolded List page (client-side, so
its nav entry hides for a refused principal).  It also covers a hand-written
routed `queryHandler` / `commandHandler` whose body reads the aggregate through
its own name (`get` / `find` / `getBy` / `findBy` / `all`, at any nesting
depth): enrichment prepends the gate to the handler body as a leading
`requires` — one per distinct gated aggregate the body reads, in first-read
order (`applyHandlerReadGates`, `src/ir/enrich/policy-read-gates.ts`), so it
renders as an ordinary leading-`requires` 403 (`Forbidden: read Order requires …`),
ahead of the first repository call.  Because the gate is
`currentUser`-only it never depends on a handler parameter, so it is hoisted
unconditionally; a leading `requires` that already spells the same predicate is
not repeated, and `getHandler` relies on this instead of splicing the gate
itself.  An `extern` handler's body holds only its own gates and reads
nothing, so no read gate is prepended to it.  An
exposure-level gate — a
`pagedHandler(requires:)`, a route / handler `requires` — still ANDs on top.

It emits an in-handler **403** at the top of each of those routes, evaluated
against the request's `currentUser` before the query runs.  It is
**`currentUser`-only** (plus constants) — no source row exists yet, so
referencing an aggregate field is a compile error
(`loom.policy-read-gate-not-current-user`).  Like every `requires` clause it
must **type to `bool`** (a non-bool gate — `requires 42` — is rejected, so it
can't lower to an always-truthy no-op).  Use a `where` / capability `filter` to
scope *which rows* come back, the read gate to decide *who* may read at all.
`requires true` is the intentionally-public escape that also satisfies
default-deny.  One rule per aggregate (`loom.policy-duplicate-target`), and the
aggregate must be declared in the same context (`loom.policy-unknown-aggregate`).
`read` is not a keyword: it heads a rule only inside `policy { }` and stays an
ordinary identifier (a permission, an operation, `let read = …`) everywhere
else; any other word there is `loom.policy-unknown-rule`.

On Hono, for example, the generated handler throws `ForbiddenError` (→ RFC-7807
403) before touching the repository:

```ts
// generated Hono route for `GET /orders/{id}` under
// `policy { read Order requires currentUser.role == agent }`
const currentUser = c.get("currentUser");
if (!(currentUser.role === "agent")) throw new ForbiddenError("Forbidden: find byId");
```

The thrown message names the read the gate refused (`Forbidden: find all`,
`find byId`, `find history`, `find <name>`); it reaches the server's
`forbidden` log line, while the 403 body carries the constant `Forbidden`
(see [What the 403 says](#where-the-guard-lands)).

### UI gate — `page { requires <expr> }`

A `page` carries the same `requires <expr>` clause (page-metamodel §4).  On a
**React / Vue / Svelte** frontend with `auth: ui` (whose target backend is
`auth: required`), the generated page evaluates the gate client-side against
the verified session claims and renders a `<Forbidden/>` fallback instead of
its body when it fails — the read-side mirror of the backend 403:

```ddd
page Secret {
  route: "/secret"
  requires currentUser.role == agent
  body: Heading { "Top secret" }
}
```

```tsx
const currentUser = useSession().user as Record<string, any>;
if (!(currentUser.role === "agent")) {
  return ( <div style={{ padding: 24 }}><h2>Forbidden</h2>…</div> );
}
```

It is **`currentUser`-only** (it has no row to scope), so it
and the backend stay decidable from the same claims.  The gate guard lands after
every hook (keeping rules-of-hooks intact).  A page without `auth: ui`, or
without a gate, is byte-identical to before.  The page `requires` gate ships on
React, Vue, and Svelte; menu-link hiding ships on React + Svelte, and
action-button gating on React / Vue / Svelte — only Angular still lacks an auth
UI gate.  The client guard is **defence-in-depth** — the authoritative check is
always the backend 403.

**Scaffolded pages inherit the gate their route is guarded by.**  A
`policy { read X requires … }` puts its gate on the scaffolded List page, and a `workflow … requires`
header gate puts its gate on both instance pages — so the no-code path guards
itself instead of firing a read that 403s.  Sound because both are
`currentUser`-only by validation, which is exactly what a page gate can evaluate
client-side.

**Caveat — link hiding in the default sidebar is not automatic.**  The DEFAULT
sidebar is built from the aggregate/workflow lists rather than from the pages,
so it stays visible even when the page behind it is gated: a denied principal
sees the link, clicks it, and gets `<Forbidden/>`.  A `NavLink` in the frame's
`nav:` is hidden from the linked page's OWN `requires`.

`currentUser` is in scope wherever an expression evaluates **per
request**:

| Context | `currentUser` allowed? |
| --- | --- |
| Operation body (preconditions, assignments, calls, emits) | ✅ |
| Workflow body | ✅ |
| Aggregate-level `test` body | ✅ |
| Repository `find` `where` clause | ✅ |
| `policy { read X requires … }` gate | ✅ (`currentUser` + constants only) |
| Aggregate / part / value-object invariant | ❌ |
| Derived property | ❌ |
| `function` body | ❌ |

The validator surfaces a friendly diagnostic for any disallowed use.

> **Node, .NET, Python, Java and Elixir/Phoenix each emit auth files.** The
> two file layouts documented below (.NET and Hono) are representative — Python,
> Java, and Elixir/Phoenix emit the same surface (a strongly-typed `User`, a verifier
> hook, and request middleware that stashes the resolved principal), plus
> the OIDC authorization-code handshake when an `auth { oidc { … } }` block
> is present.

## Public pages

A page with `requires true` on a ui with `auth: ui` shows without sign-in. Every
other page needs it: one with another gate, one with no gate, and an address no
page has. React with the `shadcn` pack renders public pages; a frozen target
refuses them (`loom.target-frozen-unsupported`).

```ddd
ui Site {
  frame: Frame { banner: { end: Account {} } }
  component Account() {
    action enter() { signIn() }
    action leave() { signOut() }
    body: currentUser == null ? Button { "Sign in", onClick: enter }
                              : Button { "Sign out", onClick: leave }
  }
  page Home { route: "/" requires true body: Stack {
    currentUser != null ? Text { currentUser.name } : Text { "Guest" },
    QueryView { of: BoardApi.listNotices(),                     // read Notice requires true
                data: rows => For { rows, n => Text { n.title } } }
  } }
  page Desk { route: "/desk" body: Text { "desk" } }            // needs sign-in
}
deployable web { platform: web  design: shadcn  targets: api  ui: Site  port: 3001  auth: ui }
```

```tsx
// src/pages/home.tsx — nobody may be signed in
const currentUser = (useOptionalSession()?.user ?? null) as Record<string, any> | null;
…
{(currentUser !== null) ? (<p>{currentUser.name}</p>) : (<p>{t("…", "Guest")}</p>)}

// src/auth/AuthGate.tsx — sign-in stands before the closed pages only
if (state.kind === "anon" && !isOpen(pathname)) { return ( … Sign in … ); }
```

**`currentUser` may be null** on a public page, and in every component it renders
and every frame or sub-frame around it, also where a page behind sign-in uses them
too. A read that nothing tested is a compile error that names the public page
(`loom.current-user-may-be-absent`). The test and the read stand in one expression:
`currentUser != null ? … : …`, `currentUser != null and …`, or a `match` arm. A menu
link and an operation's button that a gate hides are hidden from a visitor.

**A closed page asks for sign-in on its own address**, in place of the page and its
frame, and signing in comes back to it. A visitor who follows a link from a public
page to a closed one gets the same.

**When the server cannot say who is signed in** (it is down, or answers 5xx), a public
page shows as for a visitor. A closed one says what went wrong and offers to ask again.

**When the session ends** under a public page, the page stays. `currentUser` becomes
null, the data read for the user is dropped, and what is on screen is read again as
a visitor. A write the ended session refused is not sent again: it was meant as the
signed-in user, so the page shows the error.

**A scaffolded list can be public.** The scaffold copies the gate of
`policy { read Notice requires true }` onto the aggregate's list page, so that page
shows without sign-in, as its read does. The new, edit and detail pages have no gate
and need it. To keep the list behind sign-in, declare the page yourself without
`requires`.

The data is the api's to protect: a public page that reads a route behind sign-in
gets a 401 there and shows the read's `error:` arm to a visitor. A `requires true`
route may not reach tenant-owned rows
([Routes answered without sign-in](#routes-answered-without-sign-in)).

## Row rules leaving the aggregate

An aggregate with an `own` rule, or a `local` rule narrowed by `when` or
`where`, has rows some users of the same tenant may not read. Two paths would
carry such a row past its rule:

```ddd
policy { allow local on Quote as q when currentUser.role == customer where q.customer == currentUser.customerId }
ui Web {
  on Sales.QuoteAccepted(e) { toast("A quote was accepted")  refetch(Quote) }  // allowed
}
```

- **A browser push** of an event such an aggregate raises carries the event's
  name and the source's id only; a ui listener reading a field of it is
  `loom.ui-listener-row-ruled-field`. A frozen backend refuses a broadcast
  channel carrying such an event.
- **A folded projection** over such an event is
  `loom.projection-row-ruled-source`. A query-time projection reads under the
  source's rules.

A workflow's events are its own: its gates decide.

## Read gates on the event stream

A read gate (`policy { read X requires … }`) reads the caller alone, so the node
stream decides it for each subscriber:

```ddd
policy { read Order requires currentUser.role == agent }
event OrderPlaced { order: Order id  code: string }
```
```ts
// http/realtime.ts
const REALTIME_ADMITS = { OrderPlaced: (user) => (user.role === "agent") };
```

- A caller the gate admits receives the frame; a caller it refuses receives
  nothing, not even the name and id.
- A workflow's event is decided by the workflow's instance read gate.
- An event several gated sources raise needs all of their gates.
- A tenant-less event of a gated source, in a system with tenants, is the
  name-and-id notice for the callers the gate admits, and a ui listener reading
  a field of it is `loom.ui-listener-row-ruled-field`.

## .NET (ASP.NET Core + Mediator)

When a deployable opts in via `auth: required`, the .NET generator
emits these files under `Auth/`:

| File | Role |
| --- | --- |
| `Auth/User.cs` | Strongly-typed `User` record matching the system's user block |
| `Auth/IUserVerifier.cs` | The verifier seam: decode a request's credentials into a `User` |
| `Auth/ICurrentUserAccessor.cs` | Scoped accessor exposed to handlers |
| `Auth/HttpContextCurrentUserAccessor.cs` | Default implementation backed by `IHttpContextAccessor` |
| `Auth/UserMiddleware.cs` | Middleware that calls the verifier and stashes the resolved user |
| `Auth/OidcUserVerifier.cs` + `Auth/AuthHandshake.cs` | The generated OIDC verifier and the `/api/auth/*` handshake |

`Program.cs` is extended to mount `UseMiddleware<UserMiddleware>()`
between `UseSwagger()` and `MapControllers()`, register the
accessor + `IHttpContextAccessor`, and register **exactly one**
`IUserVerifier`, the generated `OidcUserVerifier`.

To verify something else than an OIDC token, write your own verifier:

```csharp
using Acme.Auth;

public sealed class JwtUserVerifier : IUserVerifier
{
    public async Task<User?> VerifyAsync(HttpContext ctx, CancellationToken ct)
    {
        // Parse Authorization header, validate signature, project
        // claims into User.  Return null to reject with 401.
        // ...
    }
}
```

Register it in place of `OidcUserVerifier` in `Program.cs` (pin the file in
`.loomignore`), or in a DI extension registered after it (the last
registration wins for new scope resolutions):

```csharp
builder.Services.AddScoped<IUserVerifier, JwtUserVerifier>();
```

When an aggregate operation references `currentUser`, the generated
C# method picks up a trailing `User currentUser` parameter and the
Mediator handler injects `ICurrentUserAccessor`, passing
`_currentUser.User` into the call.  Operations that don't reference
`currentUser` stay untouched — no DI surface widening, no parameter
noise.

## Hono

When a Hono deployable opts in, the generator emits these files
under `auth/`:

| File | Role |
| --- | --- |
| `auth/user-types.ts` | `User` interface matching the user block |
| `auth/verifier.ts` | `registerUserVerifier(...)` registry + `verifyUserOrThrow(req)` helper |
| `platform/auth/middleware.ts` | Hono middleware mounted in `host/app.ts` |
| `platform/auth/oidc.ts` + `platform/auth/handshake.ts` | The generated OIDC verifier and the `/api/auth/*` handshake |

`host/app.ts` mounts `app.use("*", authMiddleware)` after
`cors()`.  `host/boot.ts` registers the generated OIDC verifier.

To verify something else than an OIDC token, register your own after `bootApp`
has run
(a later registration overwrites the earlier one):

```ts
import { registerUserVerifier } from "./auth/verifier.js";

registerUserVerifier(async (req) => {
  const auth = req.headers.get("authorization");
  // ... parse Bearer token, validate, project to User shape ...
  return { id: "u-1", role: "manager", customerId: "c-1", tenantId: "t-1" };
});
```

When an aggregate operation references `currentUser`, the route
handler reads `c.get("currentUser") as User` at the top and passes
it as the trailing argument to the aggregate method.

### A caller without an optional claim

**A missing claim never grants anything.** A caller may lack an optional claim, and a role outside the `roles { }`
catalogue counts as absent too. What an authorization predicate asks of a claim
that is not there is **unknown**, and a grant admits only on **true**: the test
refuses the caller however it is written. Only `== null` and `!= null` ask
whether the claim is there. `currentUser.role == clerk` shows a known role; `currentUser.role == r`, for a
parameter, a field or another value, does not, so it asks for one of the catalogue too. It holds in a body `precondition` that reads `currentUser`, and in every gate (`requires` on an
operation, a create, a destroy, a handler, a workflow start or a page), in
`policy { read X requires … }`, in a rule's `when` and `where`, in
`mask unless`, and through a policy function, a criterion or a local that is
given the claim. A permission query (`can o.op()`, and the `can_<op>` route) answers what the
operation's gates do. The row condition of a read (a find's or a criterion's `where`) follows it
too: a row the condition cannot decide is not answered.

In a body the caller's tenant is held to the same sentence: `==` with it is false without
a tenant, and `!=` is true, so `if row.org != currentTenant { … }` still refuses. The rule
goes by the type, so a parameter, a branch, a local, a list and a domain service follow it,
and a compare that cannot is refused ([tenancy.md](tenancy.md#comparing-tenants)). Any other optional claim is an ordinary
optional value in a body, but not as the argument of a read, where it would find the rows that
hold no value either. That is refused (`loom.current-user-claim-argument`), through a local and a
domain service too. Read the claim in the criterion, or ask for it first:

```ddd
criterion AtDesk(d: string?) of Visit = this.desk == d
criterion Mine of Visit = this.desk == currentUser.desk

queryHandler Here(q: Here): int { return Visit.all(AtDesk(currentUser.desk)).count() }   // refused
queryHandler Here(q: Here): int { return Visit.all(Mine).count() }
queryHandler Here(q: Here): int requires currentUser.desk != null {
  return Visit.all(AtDesk(currentUser.desk)).count()
}
```

The rest of the rule on one model:

```ddd
user { id: string  tenantId: Org id  desk: string? }
// …
operation close() requires currentUser.desk != "north" { }
policy { allow local on Visit as v where v.desk != currentUser.desk }
criterion Elsewhere of Visit = this.desk != currentUser.desk      // no row without a desk
operation tag(row: Org id?) { own := row == currentTenant }       // a body: false without a tenant
```

```ts
// node — the gate, and the filter of the read
if (!((currentUser.desk !== null) && (currentUser.desk !== "north"))) throw new ForbiddenError(…);
and((currentUser.desk != null ? sql`true` : sql`false`), ne(schema.visits.desk, currentUser.desk))
```

| Written | A caller without `desk` |
|---|---|
| `currentUser.desk != "north"`, `not (currentUser.desk == "north")`, `currentUser.desk < "z"` | refused |
| `currentUser.desk != "north" \|\| currentUser.id == "una"` | the second test decides |
| `currentUser.desk == null` | admitted |

To admit a caller without the claim, say so:
`currentUser.desk == null or currentUser.desk != "north"`.
The rule is written into the predicates once, before any renderer reads them
(`claimAwareView`, `src/ir/plan/absent-claims.ts`). The frozen backends compare
with null instead.
<!-- gate: `test/fixtures/corpus/absent-claim-rules.ddd`, `test/fixtures/corpus/absent-claim-stream.ddd`, `test/ir/absent-claims.test.ts` -->

### Absent claims (generated OIDC verifier)

A claim the verified token does not carry becomes the field's **null**, never
`undefined` or a stub default. A `currentUser.x != null` gate renders as a
plain null test, so the value an absent claim maps to decides the gate.

```ddd
user { id: string  role: string  permissions: string[]  agentId: string? }
// …
operation take() requires currentUser.agentId != null { }
```

```ts
// node — auth/oidc.ts
const CLAIMS = [
  ["sub", "string", "required"],
  ["role", "string", "required"],
  ["permissions", "string", "list"],
  ["agentId", "string", "optional"],
];
function toUser(payload: JWTPayload): UserClaims | null {
  if (!describesPrincipal(payload)) return null; // → 401: a required claim is absent, or one has another type
  return {
    id: claimAs(claim(payload, "sub"), "string") as string,
    // …
    agentId: (claimAs(claim(payload, "agentId"), "string") ?? null) as string | null, // absent → null → 403
  };
}
```

- **Optional claim, absent** → `null` / `None` / `nil`. A
  `!= null` gate denies (403). The token still verifies.
- **Identifier claim, malformed, on a frozen backend** → treated as absent. A
  `guid` or `X id` claim that is present but not a UUID (`"demo-agent"`) would
  otherwise be non-null and pass a `!= null` gate. A list claim drops its
  malformed elements.
- **A claim of another type than the declared, node** → the token is rejected
  (401), whether or not the claim is optional and also for one element of a list.
  This includes an identifier that is no UUID. Read as absent, it would pass a gate such as
  `currentUser.suspendedUntil == null`. An empty text counts as absent for a claim
  that is not a `string`.
- **Required scalar claim, absent or malformed** → the token is rejected (401)
  on node, Python and Elixir, and for typed claims on .NET and Java. A required
  **string** claim that is absent still maps to `""` on .NET and Java.
- **Required array claim, absent** → the empty list. An IdP routinely omits an
  empty `permissions`, so this is not a reason to reject.
<!-- gate: `test/fixtures/corpus/auth-oidc.ddd` -->

```ddd
user { id: string  role: string  permissions: string[]  assignee: Ticket id? }
// …
operation assign() requires currentUser.assignee != null { }
```

```ts
// node — auth/oidc.ts: `assignee: "not-a-uuid"` → the token is rejected (401), absent → null → 403
assignee: (claimAs(claim(payload, "assignee"), "uuid") ?? null) as Ids.TicketId | null,
```

```python
# python — app/platform/auth/oidc.py: `"not-a-uuid"` → None → 403
assignee=cast(TicketId | None, _claim_as(_claim(payload, "assignee"), "uuid")),
```

## Local dev IdP (bundled Keycloak)

The backends verify real tokens only. So `generate system` bundles
a dev Keycloak into the compose stack for **every** provider — hosted presets
(`auth0`, `entra`, …) included — and repoints the backends at it by
env. The declared issuer is what a deployment uses; compose is the local stack.

```ddd
auth {
  provider: auth0
  oidc { issuer: "https://shop.eu.auth0.com/"  clientId: env("OIDC_CLIENT_ID") }
}
```

```yaml
# generated — docker-compose.yml
keycloak:
  image: quay.io/keycloak/keycloak:26.0
  command: ["start-dev", "--import-realm"]   # imports ./keycloak/realm.json
api:
  environment:
    OIDC_ISSUER: "http://keycloak.localhost:8081/realms/shop"
    OIDC_CLIENT_ID: "shop-app"
```

The browser and the backends reach the bundled Keycloak by one name, so both
see the same issuer. On a node stack that name is `keycloak.localhost`: a
browser resolves `*.localhost` to loopback itself, and inside the compose
network it is an alias of the service. Where yours does not resolve it
(Safari), add `127.0.0.1 keycloak.localhost` to `/etc/hosts`. A stack with a
frozen backend uses `host.docker.internal`, which a Linux browser resolves only
with a `/etc/hosts` line.

```ts
// generated (node) — auth/oidc.ts: the env wins, the declared issuer is the fallback
const ISSUER = process.env.OIDC_ISSUER ?? "https://shop.eu.auth0.com/";
```

The realm seeds a `demo` / `demo` user carrying one value per declared `user`
claim. To sign in to the real provider locally instead, set `OIDC_ISSUER` (and
`OIDC_CLIENT_ID`) on the backend service.

A system with a role catalogue (`roles { … }`) also gets one verified user per
role, `demo-role-<role>` (password the same), so every role-gated operation is
callable out of the box, and lets a new person register. A registered user
takes the claims the verifier requires (the demo tenant, a `role` outside the
catalogue) from the realm's default group. `emailVerified` is
then read from the realm's own verified flag, so a registered user binds an
invite only once an admin marks the e-mail verified. Under a tenancy with a
`membership using` entry, the demo tenant also holds a pending invite per role
for that user's e-mail; the first sign-in binds it. `demo` and `demo-admin` get the
first role of the catalogue there, and `demo-other` gets it in the second tenant.

```ddd
roles { admin grants [membersManage]  clerk }
subdomain Core { tenancy using Org { membership using Member(manage: membersManage) } … }
```

```json
// keycloak/realm.json (users), and the matching seed row in `demoTenant`
{ "username": "demo-role-clerk", "email": "demo-role-clerk@example.com", "emailVerified": true }
```

**A second tenant.** With `tenancy using`, a stack whose backends are all node
also seeds a second organization and its user `demo-other` (no permission), so
one tenant's isolation from another can be tried and tested. Like the first demo
tenant it exists only in the dev stack: the row is in the `demoTenant` seed
dataset, which only the generated compose names.

**A `test e2e … as { … }` principal signs in as the dev-realm user that carries
those claims** (the first one, `demo` before the others), by password grant.
`E2E_PRINCIPAL_TOKENS` wins when set; claims no user carries fail the test with
the claims and the realm's users.

```ddd
as { tenantId: "00000000-0000-4000-8000-00000000de41" }   // demo-other
```

**The generated e2e suite mints its own token.** When a backend is
`auth: required`, every test first asks the bundled realm for a token by
password grant (the `demo` user) and sends it as the bearer, so
`docker compose up -d` then `npx vitest run` in `e2e/` needs nothing exported:

```ts
// generated — e2e/Shop.e2e.test.ts
const DEV_IDP_TOKEN_URL = process.env.E2E_OIDC_TOKEN_URL ?? "http://localhost:8081/realms/shop/protocol/openid-connect/token";
it("creates an order against api", async () => {
  const base = ENDPOINTS.api;
  await ensureBearer();
  // …
});
```

It stands aside when you pick the principal yourself: `E2E_BEARER_TOKEN=<jwt>`
wins, and `E2E_DEV_IDP=off` disables it. `E2E_OIDC_USERNAME` / `E2E_OIDC_PASSWORD` select another realm user.

## OIDC or no auth

A deployable signs its callers in with an identity provider, or it serves every
caller. There is no development login beside them: no header, switch or built-in
identity lets a request in without a token, on any backend and in any
environment.

`auth: required` with no `auth` block in the system is therefore an error,
`loom.auth-block-required`. It carries three fixes: add
`auth { provider: keycloak }`, add it with `enforcement: opt`, or drop
`auth: required`.
<!-- gate: `test/system/no-development-login.test.ts` -->

```ddd
// inside `system Desk { … }`
user { id: string  role: string  permissions: string[] }
auth { provider: keycloak }   // issuer, client and audience from OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_AUDIENCE
deployable api { platform: node  contexts: [Tickets]  resources: [ticketState]  serves: DeskApi  port: 3000  auth: required }
```

```yaml
# docker-compose.yml (generated): the three variables point at the bundled Keycloak
  api:
    environment:
      OIDC_ISSUER: "http://keycloak.localhost:8081/realms/desk"
```

The plain line checks every client-reachable command and read for a gate
([`enforcement: denyByDefault`](#requires-clauses)). `enforcement: opt` signs
callers in the same way and leaves out that check, for a model whose reads and
writes have no gates yet.

**Local development signs in too.**

- `docker compose up` starts a Keycloak with a demo realm
  ([Local dev IdP](#local-dev-idp-bundled-keycloak)).
- `ddd test` and the playground run an identity provider inside the process and
  sign real tokens with it.
- A single deployable outside compose needs an issuer: `docker compose up -d
  keycloak` starts the bundled one.

### The caller a test runs as

A model's tests run as one **default principal**: every field of the
`user { … }` block at its declared type (its own name for a `string`, a fixed
uuid for an id, zero for a number, `null` for an optional field) and every
declared permission. A context integration `test` binds it in process; a
`test e2e` sends a token minted for it. An `as { … }` clause replaces the claims
it names, so a `requires` 403 or a `mask unless` redaction is testable from the
model: a caller without permissions is `as { permissions: [] }`
([testing reference](language-reference/18-testing.md#running-as-a-principal)).
<!-- gate: `test/fixtures/corpus/field-mask.ddd`, `test/fixtures/corpus/auth-oidc.ddd`, `test/fixtures/corpus/lifecycle-guard.ddd` -->

**Typed claims on the OIDC path.** A verified token's non-string claims —
`X id`, `guid`, `int`, `long`, `bool`, `datetime`, `decimal`, and lists of
them — reach `currentUser`. .NET and Java decode each into the
declared type (an `X id` claim is built through the generated `XId` type; a
number may arrive as a JSON number or a numeric string; a `datetime` as
ISO-8601 or epoch seconds). Node does the same for every type, `money`, `date` and
enum claims included, and leaves only `json` and value-object claims as the token
sent them. A `bool` may arrive as `"true"` or `"false"`, a list sent as one bare
value is a list of one, and `scope` and `scp` are split on their spaces. On node a
`string` claim is read only from text: map a claim that holds a list, such as
`realm_access.roles`, onto a `string[]` field (a field of a single value is refused
there, `loom.auth-claim-is-list`). Python and Elixir carry the JSON
value, except that an identifier claim (`guid`, or an `X id`) must be a UUID. An optional
claim that is absent is `null`, and a **required** one rejects the token with 401. One
that can't be decoded rejects the token on node; .NET and Java count it as absent.
Value-object, enum, `money` and `json` claims are not decoded on .NET/Java; they keep
the type default.

Node logs `auth_claim_mismatch` at `warn` the first time a claim arrives in another type,
or a required one is missing. It names the claim, the declared type and the type that
arrived, never the value:

```json
{ "event": "auth_claim_mismatch", "claim": "department", "declared": "string", "arrived": "list" }
```

If callers get 401 although they can sign in, look for this event, then declare the
field as the type the provider sends (here `department: string[]`, tested with
`currentUser.department.contains("sales")`) or map it to another claim.

## Playground: the in-browser identity provider

The playground preview runs the generated **OIDC verifier** of an
`auth { oidc }` system unchanged — discovery, JWKS, signature, `iss`, `aud`,
`exp` and the claim projection — against an identity provider that runs in the
browser's infra worker — the emulation core's provider (`src/emulation/oidc.ts`),
wrapped by `web/src/runtime/infra/oidc.ts`:

- **Realm.** The provider answers under the `OIDC_ISSUER` the backend's compose
  service names, with Keycloak's endpoint paths
  (`/.well-known/openid-configuration`, `/protocol/openid-connect/certs`,
  `…/token`, `…/userinfo`, `…/logout`). Tokens are RS256, signed with a WebCrypto key whose
  public half is the JWKS. `aud` (or the model's `audienceClaim:`) is `OIDC_AUDIENCE` when compose sets it,
  otherwise what the dev realm's audience mapper mints (the declared
  `audience:`), otherwise the client id.
- **Personas.** The users of the generated dev realm (`keycloak/realm.json`),
  with the claims Keycloak's mappers put in their access token: a UUID `sub`,
  the profile claims, `realm_access.roles` (so a permission held as a realm
  role satisfies `permissions.contains(…)`), and one claim per user-attribute
  mapper (`role`, `tenantId`, …). A token minted in the playground carries what
  the docker compose stack's Keycloak mints for the same user.
- **Tokens.** The Auth tab mints one for the persona you pick, with its claims
  editable (another tenant, another permission set); the API console and the
  preview send it as `Authorization: Bearer …`. The token endpoint answers the
  `authorization_code` grant (PKCE `S256` checked against the challenge) and
the `password` grant, and rotates refresh tokens (each redeems once).

```ddd
system Desk {
  user { id: guid  role: string  permissions: string[]  tenantId: Org id }
  auth {
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: "desk-api" }
    claims: { permissions: "realm_access.roles" }
  }
  // … `tenancy using Org` in the subdomain that declares Org
  // … deployable api { … auth: required  tenant: user.tenantId }
  // … operation close() { requires currentUser.permissions.contains(permissions.closeNotes) … }
}
```

```ts
// generated — api/auth/oidc.ts, booted unchanged in the preview
const ISSUER = process.env.OIDC_ISSUER ?? "";           // http://keycloak.localhost:8081/realms/desk
const AUDIENCE = process.env.OIDC_AUDIENCE ?? "desk-api";
// …
const { payload } = await jwtVerify(token, await getJwks(), VERIFY_OPTIONS);
```

An expired token, one signed with another key and one minted for another
audience are each refused with 401 by that code; `demo` is refused `close()`
with 403 and `demo-admin`, who holds `support.closeNotes`, is not; a token
whose `tenantId` names another tenant reads only that tenant's rows.

The generated frontend's own login (`auth: ui`) runs too. Its **Sign in**
navigates to `/api/auth/login`; the preview cancels that navigation and follows
the redirect chain itself: the backend's `/login` (state + PKCE cookies) → the
provider's login page, rendered inside the preview (one button per persona) →
the backend's `/callback`, which exchanges the code with its PKCE verifier and
sets the HttpOnly `session` and `refresh` cookies → the app. The preview keeps
those cookies for the app's requests, so `/api/auth/refresh` rotates the
refresh token when the access token expires and **Sign out** clears both.

## Required auth settings at boot

An `oidc { … }` value bound to `env("…")` (the issuer, the audience) has no
fallback, so a service that starts without it could only answer 401s while
reporting ready. The required settings are listed once
(`src/generator/_auth/boot-required.ts`) and each backend checks them at boot:
when none of the names that supply a setting is set (the canonical `OIDC_ISSUER` /
`OIDC_AUDIENCE` override, or the variable the model names), the service logs
one `config_missing` event (`setting`, `vars`) and exits non-zero. The env
contract classes those variables as `boot`, so compose and the k8s chart must
wire them.
<!-- gate: `test/e2e/lifecycle-e2e.test.ts` -->

The one-line block binds all three to their canonical variables:

```ddd
user { id: string  role: string }
auth { provider: keycloak }
```

| Variable | What it is |
| -------- | ---------- |
| `OIDC_ISSUER` | the provider's issuer URL, as it stands in a token's `iss` |
| `OIDC_CLIENT_ID` | the client this system signs in as |
| `OIDC_AUDIENCE` | the audience a token must name (`aud`) |

The generated `docker-compose.yml` sets them for the bundled dev Keycloak.
Without one the server does not start:

```json
{"ts":"2026-11-13T05:30:00.000Z","level":"error","event":"config_missing","setting":"issuer","vars":"OIDC_ISSUER"}
```

A literal value needs no check: it is its own fallback.

The node backend also runs the browser sign-in, so it checks two more settings
the same way: an `env("…")`-bound `clientId`, and `OIDC_REDIRECT_URI`. The
latter falls back to `http://localhost:3000/api/auth/callback`, so an unset one
stops the start only under `NODE_ENV=production`, which the generated image
sets; an empty one always does. It logs every missing setting before it exits.
<!-- gate: `test/generator/typescript/auth-oidc-boot-settings.test.ts` -->

## Token audience (`aud`)

`oidc { audience: … }` is the token's intended recipient. The verifier always
requires the token's `aud` claim (or the one `audienceClaim:` names, below) to
carry it, so a token the same issuer minted
for a *different* client is refused with 401. There is one rule
(`src/generator/_auth/audience.ts`), which each backend's verifier renders, and
no way to switch the check off.

A model that names no `audience:` reads it from `OIDC_AUDIENCE`, whichever form
its `auth` block takes, and a service without that value does not start
([Required auth settings at boot](#required-auth-settings-at-boot)).

**The value is always env-overridable.** The verifier reads `OIDC_AUDIENCE`,
falling back to the declared value:

| declared | resolves to | resolves EMPTY |
| --- | --- | --- |
| *(nothing)* or `audience: env("OIDC_AUDIENCE")` | `OIDC_AUDIENCE` | the service does not start |
| `audience: env("API_AUD")` | `OIDC_AUDIENCE` if set, else `API_AUD` | the service does not start |
| `audience: "loom-api"` | `OIDC_AUDIENCE` if set, else `"loom-api"` | only via `OIDC_AUDIENCE=""` → **every token rejected** |

<!-- gate: `test/language/auth-block.test.ts`, `test/generator/auth-audience-empty-parity.test.ts`, `test/conformance/probes.test.ts` -->
<!-- tracked: #6018 — the Elixir OIDC leg runs the audience probe (`test/e2e/support/audience-probe.ts`) the node, .NET, Java and Python legs already run -->

> **The provider has to put the audience in a signed access token.** The sign-in
> hands the provider's access token to the server, so each provider needs the
> setting that makes it a JWT for your api:
>
> | `provider:` | What to set there | `OIDC_AUDIENCE` |
> | --- | --- | --- |
> | `keycloak` | an audience mapper on the client (the bundled dev realm has one) | what the mapper adds |
> | `okta` | a custom authorization server, named by `OIDC_ISSUER` | that server's audience |
> | `auth0` | an API, made the tenant's default audience: without one the access token is opaque | the API's identifier |
> | `zitadel` | the application's access token type: JWT (the default is opaque) | an id the token lists in `aud` |
> | `cognito` | an app client; the server reads the audience from `client_id` | the app client's id |
> | `entra`, `microsoft` | an app registration that exposes a scope, asked for with `oidc { scopes: ["openid", "api://…/…"] }`; `OIDC_ISSUER` names your tenant, not `common` | the api's client id |
>
> These follow each provider's documentation; only Keycloak is run in this
> repository's tests. `google` is refused: its access tokens are opaque and no
> setting changes that (`loom.auth-provider-unsupported`). Keycloak can offer it
> as a login of its own.
>
> **An audience that resolves empty fails closed.** Every verifier rejects every
> token (401) and logs `auth_token_rejected` with the reason
> `oidc audience is declared but resolved empty: set OIDC_AUDIENCE`.
>
> **A rejected token is logged.** Every verifier still answers a failed
> verification with 401 (never 500), and now also logs the catalog event
> `auth_token_rejected` at `debug` with a `reason` field (`unexpected "aud"
> claim value`, `Audience doesn't match`, …; on the frozen backends also a
> discovery failure). Set
> `LOG_LEVEL=debug` to see why a token was refused.
>
> **An ID token is not a credential.** The node verifier refuses a token whose
> `typ` claim is `ID`, which is how Keycloak marks one, even when its audience
> matches. An IdP that marks ID tokens another way, or not at all, is not covered:
> give the api an audience of its own there.
>
> **The bundled dev realm mints the audience.** A literal `audience: "x"` gets an
> audience mapper for `x`; an `env(…)` audience gets one for the realm's own
> client id (`<realm>-app`), and the generated `docker-compose.yml` sets
> `OIDC_AUDIENCE: "<realm>-app"` on each token-verifying service, so the dev stack
> enforces the check out of the box. Point a deployment at a real IdP and set
> `OIDC_AUDIENCE` to the value that IdP puts in `aud`.

### The audience in another claim (`audienceClaim:`)

A provider that names the client elsewhere gets the claim's name. The value
checked there is the same required one, and there is still no way to switch the
check off:

```ddd
auth { oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audienceClaim: "client_id" } }
```

```ts
// node — platform/auth/oidc.ts, after the signature, `iss` and `exp`
if (![payload["client_id"]].flat().includes(AUDIENCE)) {
  throw new Error("unexpected \"client_id\" claim value");
}
```

Name a claim that only an access token carries: an ID token usually has an `azp`
too, so `azp` would let one through at a provider that does not mark it.

**`provider: cognito`** sets this up for an AWS Cognito user pool. The audience is
read from `client_id`, and `token_use` has to be `access`, so the pool's ID token
is refused. The sign-in does not ask for `offline_access`, which Cognito does not
have (it grants a refresh token without it), and its sign-out also sends
`logout_uri`. Set there: `OIDC_ISSUER` to
`https://cognito-idp.<region>.amazonaws.com/<user pool id>`, `OIDC_CLIENT_ID` and
`OIDC_AUDIENCE` to the app client's id, the callback and sign-out URLs of the app
client to the app's, and the scopes `openid`, `email` and `profile` on it. A
Cognito access token carries no e-mail and no custom attribute: a `user` field that
needs one takes a pre token generation trigger that adds the claim, and
`claims: { groups: "cognito:groups" }` maps its groups onto a `groups: string[]`.

This follows AWS's documentation. It has **not been tried against a real user
pool**: the tests use tokens of the documented shape, and the bundled dev realm
mints the same claims. A frozen backend refuses `audienceClaim:` and
`provider: cognito` (`loom.target-frozen-unsupported`).
<!-- gate: `test/generator/typescript/auth-audience-claim.test.ts` -->

```ddd
auth {
  provider: keycloak
  oidc {
    issuer: env("OIDC_ISSUER")
    clientId: env("OIDC_CLIENT_ID")
    audience: env("OIDC_AUDIENCE")
  }
}
```

```yaml
# generated — docker-compose.yml (each token-verifying service)
OIDC_AUDIENCE: "shop-app"
```

```ts
// generated (node) — auth/oidc.ts
const ISSUER = process.env.OIDC_ISSUER ?? "";
const AUDIENCE = process.env.OIDC_AUDIENCE ?? "";
const VERIFY_OPTIONS = { issuer: ISSUER, audience: AUDIENCE };
// …
if (!AUDIENCE) {
  requestLog().debug({ event: "auth_token_rejected", reason: "oidc audience is declared but resolved empty: set OIDC_AUDIENCE" });
  return null;
}
const { payload } = await jwtVerify(token, await getJwks(), VERIFY_OPTIONS);
```

```python
# generated (FastAPI) — app/platform/auth/oidc.py
_AUDIENCE: str | None = (os.environ.get("OIDC_AUDIENCE", "")) or None
# …
if _AUDIENCE is None:
    log("debug", "auth_token_rejected", reason="oidc audience is declared but resolved empty: set OIDC_AUDIENCE")
    return None
```

```elixir
# generated (Phoenix) — lib/<app>_web/platform/auth.ex
with :ok <- audience_configured(),
     {:ok, claims} <- MyAppWeb.Platform.Auth.Token.verify_and_validate(token),
     :ok <- require_claims(claims) do
```

.NET (`if (string.IsNullOrEmpty(Audience)) return Rejected(…)`) and Java
(`if (AUDIENCE == null || AUDIENCE.isEmpty()) { …; return null; }`) put the same
guard ahead of token validation.

## Calling an api that requires auth

A typed call to an api served by another deployable carries the **caller's own
credential**. When the callee declares `auth: required`, the request that made
the call forwards its bearer token, so the callee authenticates the same
principal. The token comes from the `Authorization` header, or else the HttpOnly
`session` cookie. An `x-tenant-context` tenant switch on the request is forwarded beside
the credential, so the callee answers in the same operating tenant. A callee
without `auth: required` gets no credential.

```ddd
resource tenants { for: Sales, kind: api, use: NetApi }
deployable netSvc  { platform: python contexts: [Tenants]  serves: NetApi  auth: required }
deployable shopSvc { platform: node   contexts: [Sales] resources: [saleState, tenants] serves: ShopApi auth: required }
```

```ts
// generated (node) — resources/api-clients.ts
export const forwardCallerCredential = createMiddleware(async (c, next) => {
  const headers: Record<string, string> = {};
  const authorization = c.req.header("authorization");
  const session = authorization ? null : sessionCookie(c.req.header("cookie"));
  if (authorization) headers.authorization = authorization;
  else if (session) headers.authorization = `Bearer ${session}`;
  const tenantContext = c.req.header("x-tenant-context");
  if (tenantContext) headers["x-tenant-context"] = tenantContext;
  await callerCredential.run(headers, next);
});
// …
const res = await fetch(url, {
  method: "POST",
  headers: { ...callerCredentialHeaders(), "content-type": "application/json" },
  body: JSON.stringify(body),
});
```

Each backend keeps the credential in its request-scoped carrier and copies it
onto the call:

| backend | carrier |
|---|---|
| node | `AsyncLocalStorage`, set by a Hono middleware |
| python | a `ContextVar`, set by an ASGI middleware |
| .NET | `IHttpContextAccessor` |
| java | Spring `RequestContextHolder` |
| elixir | the process dictionary, set by the auth plug; a LiveView reads it from the Phoenix session |

**The token must pass the callee's `aud` check.** It does in compose, because
compose gives each token-verifying service the same `OIDC_AUDIENCE` (see
[Token audience](#token-audience-aud)). If a deploy gives each service its own
audience, a forwarded token is rejected with 401.

**Forwarding is the only principal for now.** A call that has no request
principal to forward is refused at compile time with
`loom.api-call-principal-unsupported`:

- a reactor (a workflow `on` an event, a timer tick) calling an auth-required api;
- a deployable without `auth: required` binding an api whose server requires it.

```text
loom.api-call-principal-unsupported S/shopSvc: 'onPoke.create(p: Poked)' on deployable 'shopSvc'
calls 'tenants', which 'netSvc' serves with 'auth: required'.  A typed call forwards the
caller's own credential, and an event reactor (…) has none, so the call would answer 401.
Make the call from a command workflow or handler, or drop 'auth: required' on 'netSvc'.
A service credential for reactor callers is not supported yet.
```

## Auth routes

The auth routes mount under the shared API base (`AUTH_BASE_PATH`,
`src/util/api-base.ts`), i.e. `/api/auth`, alongside the domain routes (`/api/...`):

- `/api/auth/me` — the session probe the `auth: ui` frontend guard reads;
  always present under `auth: required`, and **not** bypassed (the
  middleware verifies the principal or returns 401 first). The body is the
  declared `user { … }` shape, **by declared name** — and nothing else: the
  per-request operating tenant (`currentUser.operatingTenant`) is server-side
  scoping state, so it stays off the wire. All five backends
  answer byte-identically here (frozen by the `/api/auth/me` entry in the
  behavioural wire goldens).
- `/api/auth/login`, `/api/auth/callback`, `/api/auth/logout` — the OIDC
  authorization-code redirect handshake, emitted only under an
  `auth { oidc { … } }` block.  The block's fields are documented in
  [`language-reference/17-auth.md`](language-reference/17-auth.md#auth-----oidc-config);
  the one worth reading before you ship is **`audience:`**: `OIDC_AUDIENCE` must
  name what your provider puts in the access token's `aud`, or every caller is
  refused ([Token audience](#token-audience-aud)).
- `POST /api/auth/refresh` — silent renewal: exchanges the stored refresh
  token for a fresh access token (no IdP round-trip) and **rotates** it, so a
  SPA can extend a session on a 401 without bouncing the user back to login.
  Emitted with the handshake; bypassed by the middleware (the caller has no
  valid access token yet). On a spent/revoked token it clears both cookies
  (→ full `/login`).
<!-- gate: `test/fixtures/corpus/auth-simple.ddd` -->

### Session depth (PKCE + refresh rotation)

The handshake is hardened by default (no knobs):

- **PKCE (RFC 7636), unconditional** — `/login` mints a per-login code
  verifier, sends only its `S256` challenge to the IdP, and stashes the
  verifier in an HttpOnly `oidc_verifier` cookie the `/callback` exchange
  proves possession with. OAuth 2.1 makes PKCE mandatory; it costs nothing for
  confidential clients and closes the code-interception hole for public ones.
- **Refresh rotation** — the handshake requests the `offline_access` scope,
  stores the granted refresh token in its own HttpOnly `refresh` cookie, and
  `POST /api/auth/refresh` rotates it (the cookie is overwritten with the new
  token the IdP hands back — single-use). All access/refresh tokens ride
  HttpOnly cookies; the SPA never sees the raw tokens.
  On node, tabs that renew at the same moment share one exchange, because they
  present the same cookie and the token is good for one. The bundled dev realm
  of an all-node system refuses a spent token; a real IdP decides that itself.
- **A token larger than one cookie** (node) — a browser silently drops a cookie
  over 4096 bytes, so a longer access token is split over `session`, `session.1`
  and `session.2` (12,000 bytes together). A larger one fails the sign-in and
  logs `auth_sign_in_failed`. A proxy may allow less: nginx refuses a `Cookie`
  header over 8 KB unless `large_client_header_buffers` says otherwise.
- **An identity provider that can't be reached is a 503** (node), never a 401 or
  a sign-out: no answer within 5 seconds, a 5xx, or a discovery or key document
  that can't be read. It holds for `/api/auth/login`, `/api/auth/refresh`, which
  keeps the cookies, and any request whose token can't be checked because the
  signing keys were never read. Keys already read keep working. The answer is
  `problem.unavailable` with `Retry-After`; `/api/auth/callback` sends the
  browser back to the app instead. The log names the host and the innermost
  cause:

  ```json
  {"level":"error","event":"identity_provider_unavailable","host":"id.example.com","path":"/realms/shop/.well-known/openid-configuration","reason":"getaddrinfo ENOTFOUND id.example.com"}
  ```
  <!-- gate: `test/generator/typescript/auth-oidc-keys-outage.test.ts` -->
- **Sign-out ends the session everywhere it can** (node) — `/api/auth/logout`
  clears the cookies, sends the refresh token to the IdP's revocation endpoint
  (RFC 7009) when discovery names one, and then sends the browser on to the IdP's
  `end_session_endpoint` (OpenID Connect RP-Initiated Logout), which ends the
  IdP's own session and returns to the app. Without that, the next person at the
  browser would be signed straight back in. When the IdP offers no such endpoint,
  or doesn't say so in time, the next sign-in from this browser sends
  `prompt=login`, so the IdP asks for the password. There is no setting for this.
  - The request carries the ID token as `id_token_hint`, so the IdP doesn't ask
    whether to sign out. It is kept in an HttpOnly cookie that only
    `/api/auth/logout` receives.
  - `post_logout_redirect_uri` is `OIDC_POST_LOGIN_REDIRECT`, read against the
    origin of `OIDC_REDIRECT_URI`. **Register it with the IdP**; Keycloak uses the
    client's valid redirect URIs unless you list others.
  - Other apps that share the IdP's session are signed out of it as well.
  - Sign-out waits 2 seconds at most for the IdP; a failed revocation is logged
    as `auth_revoke_failed`. The access token stays valid until it expires.
  <!-- gate: `test/e2e/auth-oidc-e2e.test.ts` -->
- **`Secure` cookies, gated on the deploy flag** — the session, refresh and
  PKCE cookies carry `Secure` (and `SameSite=Lax`, so the IdP's redirect back
  to `/callback` still carries them) unless `SECURE_TRANSPORT` is
  `false` / `0` / `off` / `no`. Unset means on: a deployment is assumed to be
  reached over TLS, directly or through a TLS-terminating proxy. The generated
  `docker-compose.yml` serves plain http on localhost and sets it `false`; the
  k8s chart keeps the default. The same flag gates the
  `Strict-Transport-Security` header (see
  [Security headers](tools.md#security-response-headers)).

Hono, .NET, Java/Spring, Python/FastAPI and Phoenix each emit the handshake
with these three properties.
<!-- gate: `test/harness/fake-oidc.test.ts` (the code-flow driver every backend's behavioural leg runs, proven against hand-written handshakes) -->

### When a sign-in fails, and when a session ends

On node the cookies of a sign-in carry its `state` in their name, so two tabs can
sign in at once; they last 30 minutes. A sign-in that cannot be finished (an
unknown `state`, a refusal by the IdP, a failed code exchange) goes back to the
page it started from, or to `OIDC_POST_LOGIN_REDIRECT`, with `signInFailed=1` in
the query, and logs `auth_sign_in_failed` with the reason:

```http
GET /api/auth/callback?error=access_denied&state=…
302 Location: https://app.example.com/orders?signInFailed=1
```

The React app shows "Signing in did not work. Please try again." above the
Sign in button and takes the mark off the address. It also goes to the Sign in
screen when a request answers 401 and the session cannot be renewed, for example
after a sign-out in another tab; a tab notices at its next request. With the
`shadcn` pack, a session probe that gets no answer or a 5xx is no sign-out: the
app says that it could not reach the server and offers to try again. A tenant
chosen in the [tenant switcher](language-reference/15-ui-pages-structure.md#the-tenant-switcher)
is dropped when a different user signs in on the tab.

Every tab of a browser shares the session cookie, so each page says whose it is.
A node backend with an `auth { oidc }` block names the session's user, and their
home tenant, on `/auth/me`; the React app sends that back with every request, and
the backend refuses one whose session is now another user's:

```http
POST /api/customers                      # the page was opened by Ann,
X-Session-User: ann                      # Bob has signed in in another tab
401 Unauthorized
X-Session-User: bob
```

The page then starts over as the user who is signed in. It also asks when another
tab signs in, when it gets the focus and when the back button restores it. The
same user signing in again changes nothing. The header grants nothing, and a
caller that sends none is judged by its token alone.

A live event stream names the user in its address (`?sessionUser=`), so it is
refused when it reconnects under another session. A stream that is already open
runs until the page starts over. A link the browser follows itself, such as a
file download, carries no such name and answers as the user who is signed in.
<!-- gate: `test/harness/fake-oidc.test.ts` -->

### Requests from another origin's page

A browser sends the session cookie whichever page started the request.
`SameSite=Lax` keeps it off a POST from another site, but a sibling subdomain or
another port is the same site, and CORS only decides who may read the answer. So
a node backend with an `auth { oidc }` block answers 403 to a request that can
change something (anything but `GET`, `HEAD` and `OPTIONS`), carries the
`session` or `refresh` cookie, and comes from another origin's page.

```bash
# a page on https://blog.example.com, posting with the visitor's cookie
curl -X POST https://api.example.com/api/orders/$ID/confirm \
  -H 'Cookie: session=…' -H 'Origin: https://blog.example.com'   # 403
```

```ts
// generated (node) — host/app.ts, ahead of the auth middleware
app.use("*", cookieOriginGuard());
```

A request is accepted when one of these holds:

- the browser says it comes from the same origin (`Sec-Fetch-Site: same-origin`);
- its `Origin` is listed in `CORS_ORIGIN`, is the origin of `OIDC_REDIRECT_URI`,
  or is the address the request was sent to;
- it has neither header, so no browser sent it (`curl`, another service);
- it carries an `Authorization: Bearer` token, which only the caller's own code
  can add.

`X-Forwarded-*` headers are not read, because a client can write them. A frontend
on an origin of its own has to be in `CORS_ORIGIN`; the generated compose file
lists it. `GET /api/auth/logout` stays a plain link, so another site can sign a
visitor out.
<!-- gate: `test/kit/node-cookie-origin.test.ts` -->

### Where a sign-in returns to

The **Sign in** of the React, Vue, Svelte, Angular, Feliz and Flutter
frontends sends the page it left: `/api/auth/login?returnTo=<the page's URL>`.
`/login` keeps the `returnTo` in an HttpOnly `oidc_return_to` cookie beside the
state and PKCE cookies, and `/callback` redirects there after the code
exchange. The callback reads the cookie, never its own query, and checks the
value again. One rule decides what is acceptable, read by the Hono, .NET,
Java/Spring, Python/FastAPI and Phoenix handshakes and by those six frontends
(`src/util/return-to.ts`):

- a same-origin path: one leading `/`, never `//host` or `/\host`; or
- an absolute `http`/`https` URL whose origin is, character for character, one
  of the comma-separated `OIDC_RETURN_ORIGINS`. No prefix, case or default-port
  matching: `http://app.example:3101.evil.com`, `http://user@evil.example`,
  `http://APP.example:3101` and `http://app.example` are all refused when only
  `http://app.example:3101` is allowed.

Only URL characters that are also valid cookie octets are accepted, so a quote,
comma, semicolon, space or control character is refused. Anything refused
returns to `OIDC_POST_LOGIN_REDIRECT`, then `/`.

The generated `docker-compose.yml` sets `OIDC_RETURN_ORIGINS` on each backend
to the frontends that `targets:` it, plus any gateway gathering one of them.
It is not `CORS_ORIGIN`: CORS lists every frontend in the system, and a
redirect target is an open-redirect surface, so it never inherits a widened
CORS list. Unset, only same-origin paths are followed.
<!-- gate: `test/system/return-to-census.test.ts`, `test/harness/fake-oidc.test.ts` -->
<!-- tracked: #6018 — an OIDC leg per backend asserting the S256 challenge on /login, refresh-token rotation on /refresh, and the Secure flag following SECURE_TRANSPORT -->

### The generated Playwright suite signs in

A frontend with `auth: ui` whose system has an `auth { oidc }` block renders
only its Sign in screen until a session exists, so its emitted `e2e/` suite
signs in once before any test runs. `e2e/global-setup.ts` opens the app, reads
the API origin off the app's own `/auth/me` probe, starts that backend's
`/auth/login` with the app as its `returnTo` (several frontends can share one
backend), fills the IdP's login form (`#username`, `#password`,
`#kc-login` — the generated dev Keycloak realm's form, which the playground's
emulated provider serves too) and saves the session to `e2e/.auth/state.json`
(git-ignored). Every test starts from that session (`use.storageState`), and
each smoke case asserts the app's `/auth/me` probe answered a principal, so a
smoke case cannot pass on the Sign in screen.

```ddd
deployable web { platform: web design: shadcn  targets: api  ui: Shop  port: 3001  auth: ui }
test e2e "a signed-in user creates a customer" against web {
  let c = ui.customers.create({ name: "Eve" })
}
```

```ts
// generated — web/e2e/playwright.config.ts (excerpt)
  globalSetup: "./global-setup.ts",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3001",
    storageState: process.env.E2E_STORAGE_STATE ?? ".auth/state.json",
```

The user is `E2E_OIDC_USERNAME` / `E2E_OIDC_PASSWORD` — the same variables the
api suite's password grant reads — defaulting to the dev realm's `demo` /
`demo`. `E2E_STORAGE_STATE` points the suite at a session saved elsewhere, and
`E2E_SIGN_IN=off` skips the login (an empty session) for a run that supplies
the session itself, such as a spec that mocks `/auth/me` with no backend. A
frontend without `auth: ui`, or a system without `auth { oidc }`, emits the
suite unchanged.

**Boundary (D-AUTH-OIDC):** Loom owns "validate a token + run the redirect
handshake". **The IdP owns credentials, password reset, MFA, and consent** —
there is deliberately no Loom-hosted login form or password-reset flow. Point
users at your IdP's account pages for those; Loom will not generate them.

**Phoenix-LiveView `auth: ui` guard.** A `phoenixLiveView` deployable that
serves a HEEx `ui:` gates its LiveViews server-side: `LiveAuth.on_mount` runs
first in the `live_session`, assigns `@current_user`, and redirects an
unauthenticated connection to the login handshake. Under OIDC a `BrowserAuth`
plug (in the `:browser` pipeline) seeds the Phoenix session's `current_user`
from the verified session cookie so the on_mount hook sees a signed-in user.

Auth is browser-facing traffic, the same class as the domain routes, so it
lives under `/api` — one reverse-proxy / k8s-ingress rule (`/api → backend`)
covers it, and the generated frontends (which fetch `${API_BASE_URL}/auth/…`
with `API_BASE_URL` already `/api`) line up. The infra probes (`/health`,
`/ready`) stay at the root: they're hit directly by Docker/k8s, never through
the public proxy. Set `OIDC_REDIRECT_URI` to a `…/api/auth/callback` URL when
overriding the default.

## Routes answered without sign-in

On `platform: node` the auth middleware lets a request through without a token
exactly when it reaches one of the routes the entry surface marks anonymous
(`anonymousRoutes`, `src/ir/plan/entry-surface.ts`):

- `/health` and `/ready`;
- `/metrics`, `/openapi.json` and `/info`, which check the scrape token instead
  (`SCRAPE_TOKEN`, [observability](observability.md));
- the dev-only test reset, and the OIDC sign-in handshake under `auth { oidc }`;
- every route whose only gate is `requires true`, not counting the gates inside a
  `with currentUser = <service principal>` block, which are judged for that principal
  ([how to write one](language-reference/17-auth.md#work-a-visitor-may-not-do-themselves);
  an anonymous caller has no
  tenant, so such a route reaches no tenant-owned rows and starts no workflow
  that keeps an instance: `loom.anonymous-route-tenant-data`).

The match is on the route that answers the request (method and path pattern), in
the path's canonical spelling, and the served OpenAPI document marks no
security on those operations. Another route whose pattern also fits the path does
not count.

**A `requires true` route knows a signed-in caller.** The infrastructure routes in
the list above never look at a token; on a `requires true` route the request decides:

| The request | The caller |
| --- | --- |
| no token and no session cookie | nobody |
| a valid token | bound, as on any other route |
| a valid token of someone who is no member of the tenant they name, or whose tenant is closed | nobody: no role, no tenant, no access record |
| a token that is expired, forged or for another audience | 401 |
| a token, while the identity provider cannot be reached | 503 |

So a handler there may read `currentUser` once it has tested it. A read nothing
tested is refused, and so is any read in a row filter, an operation body, an
`observe` block or a server default (`loom.currentuser-not-in-request-scope`).
The key of `rateLimited(…, by: …)` is read ahead of the body, so it needs a test of
its own (`by: currentUser != null ? currentUser.id : q.name`); what nobody sends
is counted apart from the members:

```ddd
queryHandler SayHello(q: Hello): HelloAnswer requires true {
  return HelloAnswer { text: currentUser != null ? currentUser.name : q.greeting }
}
```

```ts
// board/dispatch.ts
const currentUser = (__work.caller.user ?? null) as User | null;
return helloAnswerWire({ text: currentUser !== null ? currentUser.name : q.greeting });
```

A `mask unless` field is redacted for nobody and judged for a known caller, a stamp
records them, and an event they raise belongs to their tenant. For nobody the
event belongs to none. The answer varies by credential (`Vary: Authorization,
Cookie`), and a known caller's is `Cache-Control: private, no-store`.

A `send` route that binds the raw body (a webhook) judges its sender itself, so no
token is read there and `currentUser` is refused. A verifier of your own names
what it reads a credential from as the second argument of `registerUserVerifier`; without
it, that is the `Authorization` header or the session cookie.

The frozen backends keep their fixed list of
infrastructure paths (`/health`, `/ready`, `/openapi.json`, `/swagger`) and
sign the caller in on a `requires true` route too: a known difference that
fails closed (an anonymous caller gets 401 there).

## Errors

| Situation | Diagnostic |
| --- | --- |
| `auth: required` on a deployable but no `user { ... }` block | Validation error: "deployable 'X' has 'auth: required' but system 'Y' declares no 'user { ... }' block." |
| Two user fields with the same name | Validation error: "user block declares field 'X' more than once." |
| `currentUser` in an invariant / derived / function body | Validation error: "currentUser is only available in per-request handlers." |
| Two permissions with the same name in one subdomain | Validation error: "subdomain 'S': permission 'X' is declared more than once." |
| `permissions.X` referencing an undeclared name (or used outside any subdomain) | Validation error: "permissions.X: no permission named 'X' is declared in this subdomain's 'permissions { ... }' block." |
| `auth: required` + a `user { … }` block but no `auth` block | `loom.auth-block-required`: "`auth: required` needs an `auth` block" ([OIDC or no auth](#oidc-or-no-auth)). |

The generated verifier registers itself.  A server whose issuer or audience
resolves empty stops at boot and names the variable
([Required auth settings at boot](#required-auth-settings-at-boot)).
