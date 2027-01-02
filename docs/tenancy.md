# Multi-tenancy — `tenancy using`, `has multitenancy`, `tenantOwned`

First-class B2B tenant isolation. One `tenancy using <Registry>` block names
the tenant registry and each backend deployable's `tenant:` clause names how a
request carries its tenant; a context that `has multitenancy`
holds tenant data, every other context holds data every tenant shares, and the
toolchain applies the read scope to every generated tenant query — the "forgot the filter on one query" cross-tenant leak
becomes a compile error instead of an incident.

One clause opts a read out of it, and it is the only one: `ignoring
tenantOwned` / `ignoring *` (the deliberate platform-admin cross-tenant
report — see [`ignoring` and the tenant filter](#ignoring-and-the-tenant-filter)
below).  It is not silent: every read that drops a tenancy filter raises
`loom.tenancy-filter-bypass`, in every `auth { enforcement: }` mode.

PostgreSQL can check the tenant a second time, under these filters, for a context that
says so: [row-level security](#row-level-security--rowsecurity-on).

Design record: [`proposals/multi-tenancy-design-note.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/multi-tenancy-design-note.md)
(R1–R5); data visibility is flat by
[D-TENANCY-FLAT](decisions/D-TENANCY-FLAT.md).

## Surface

```ddd
system Billder {
  user { id: guid  email: string  tenantId: Organization id  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }

  subdomain Billing {
    tenancy using Organization                  // the registry
    permissions { orgFound }
    context Catalog has handlers {                              // shared data: no marker
      aggregate Plan is optimisticallyConcurrent { code: string  monthlyPrice: decimal }
    }
    context Invoicing has multitenancy, handlers {           // tenant data
      aggregate Invoice is optimisticallyConcurrent { number: string  amountDue: decimal }
    }
    context Accounts has handlers {
      // The registry — named by `tenancy using`, no tenancy marker.  `has crud` is not
      // decoration: the founding bootstrap two sections down turns on `POST
      // /tenants` existing, and an aggregate with no `create` emits a
      // read-only API.  `tenancy-owned.ddd` — the fixture that pins the
      // bootstrap end-to-end — declares it the same way.
      aggregate Organization is optimisticallyConcurrent, has crud { name: string }
      // Founding a tenant is gated by a token permission: the new row has no tenant to hold a role in.
      policy { write Organization requires currentUser.permissions.contains(permissions.orgFound) }
    }
  }
  storage primary { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primary }
  resource invoicingState { for: Invoicing, kind: state, use: primary }
  resource accountsState { for: Accounts, kind: state, use: primary }
  deployable api {
    platform: node  contexts: [Catalog, Invoicing, Accounts]  port: 3000
    resources: [catalogState, invoicingState, accountsState]
    auth: required                // the filter/stamp read the principal
    tenant: user.tenantId         // the claim that carries the caller's tenant
    serves: none
  }
}
```

- **`tenancy using <Registry>`** — a block in the subdomain that declares the
  registry aggregate (see [The tenancy block](#the-tenancy-block)). Its
  presence makes the system a tenant system.
- **`tenant:`** — a `deployable` clause saying how a request names its tenant:
  `tenant: user.tenantId` (the token claim), `tenant: header
  "x-tenant"` or `tenant: path "tenant"` (`GET /<tenant id>/api/notes`; the value is
  the tenant id). A header or path value only names the tenant and admits nobody by
  itself: it passes the same switch gate as `x-tenant-context` (membership,
  registry rung), so with no membership only a registry rung admits a caller,
  and such an entry carries `x-access-reason`.  The deployable needs
  `auth: required` and hosts the registry
  (`loom.tenancy-registry-remote-unsupported` otherwise, which holds for a claim on a
  deployable that serves tenant data too: a tenant is looked up in the registry). A
  deployable that names its tenant by header or path has
  no home tenant and `x-tenant-context` is not used on it; a path source serves
  tenant-less routes outside the `/<tenant id>` prefix. The contract records the
  source as `x-tenant-source`, and `in { tenant: acme }` in a `test e2e` (`acme`
  is the label of a registry `seed` row, `Org acme { id: …, name: "Acme" }`) sends the tenant the way the target
  deployable's source says; `in { tenant: o }` also takes a `let` bound earlier in
  the test (the record a create returned, or an id), so a test can act in a tenant
  it founded. Header and path sources render on the reference
  pair (node) and are refused on frozen targets
  (`loom.target-frozen-unsupported`). A backend deployable that serves
  tenant data (hosts a `tenantOwned` aggregate or the registry) and declares
  no `tenant:` is refused (`loom.tenancy-tenant-missing`). The system's **tenant claim** is the one
  its deployables' `tenant: user.<claim>` clauses name — it must exist on
  `user {}`, and two deployables naming different claims is
  `loom.tenancy-claim-disagreement`. A system whose deployables all use a
  header or path source has no claim; `tenantOwned` then stamps
  `currentTenant`.
- **`has multitenancy(<Registry>)`** — names the tenancy the context joins, bare (`Org`) or qualified by its subdomain (`Core.Org`); with one tenancy it says what `has multitenancy` says. A name that is no tenancy's registry is `loom.tenancy-join-unknown`.
- **`context X has multitenancy`** — makes the context tenant data: it applies
  `is tenantOwned` to every aggregate and every event the context declares, so
  each aggregate gains the `tenant` field, its stamp and the tenant floor, and
  each event carries a tenant. A context without it is **shared data**: every tenant
  reads its aggregates, and its events carry no tenant. One aggregate or event of a
  shared context can still be written `is tenantOwned` by hand (a mixed
  context). The registry is not tenant data, so it lives in a context without
  `has multitenancy` (`loom.tenancy-registry-marked` otherwise). The erasure
  records the `membership using` entry writes beside the member aggregate — the
  `<Member>Erasure` aggregate and its `<Member>UserErased` event — stay shared
  in a `has multitenancy` context: a person's erasure request spans every
  tenant they belong to, so it has no tenant of its own.
- **`is tenantOwned`** — a built-in prelude capability
  (`src/macros/prelude.ts`, next to `timestamped` / `softDeletable`). Unfold it
  and you get exactly:

  ```ddd
  aggregate Invoice {
    number: string
    amountDue: decimal
    // — what `is tenantOwned` expands to —
    internal tenant: Organization id unchecked
    stamp onCreate { tenant := currentTenant }
    filter this.tenant == currentTenant
  }
  ```

  The field is a reference to the registry, stored in the column `tenant_id` with
  the type of the registry's id. It is `unchecked`, so no save looks the tenant
  up. The migrations carry the column with a derived unique
  `(tenant_id, id)` index, `<table>_tenant_id_id_idx`: every tenant read starts
  with `tenant_id` and a list orders by `id`, so the index serves the page in
  order. `internal` keeps the field out of create inputs, so a client can never
  send it. The filter is part of every generated read, and the stamp writes the
  operating tenant at create.

  The field is always called `tenant`; the claim has the name the deployable's
  `tenant: user.<claim>` gives it. An aggregate that declares a member called `tenant`
  of its own is refused (`loom.tenant-field-collision`).

  **What makes a row tenant data is the capability, not the name.** A field you
  write by hand, `tenant: Organization id` with a filter of your own, is an
  ordinary field: reads apply the filter you wrote, and nothing else of this page
  (the index, per-tenant unique keys, the purge, the audit trail's tenant) follows
  from it.

  The node stamp, for the `Invoice` above:

  ```ts
  // audit-stamp.ts (generated)
  export function stampInsertInvoice<T extends Record<string, unknown>>(row: T, by: StampedBy): T {
    // … no user and no tenant on the row: ForbiddenError
    const currentUser = by.currentUser as User | null;
    if (!currentUser) return { ...row };
    if (currentUser.operatingTenant == null) {
      throw new ForbiddenError("Forbidden: this request has no operating tenant, which this system stamps into tenant on every write. Obtain a token that carries the tenancy claim.");
    }
    return { ...row, tenant: currentUser.operatingTenant };
  }
  ```

  ```sql
  -- migrations/…_invoicing_initial.sql (generated)
  CREATE TABLE "invoicing"."invoices" (
    …
    "tenant_id" UUID NOT NULL,
    …
  );
  CREATE UNIQUE INDEX "invoices_tenant_id_id_idx" ON "invoicing"."invoices" ("tenant_id", "id");
  ```

  `tenant` is the only field tenancy adds to a row. The registry is
  flat: a row is visible to its own tenant only.

  A frozen backend keeps the field as text under the name `tenantId`: its model is
  rewritten once, before the emitter runs (`src/system/frozen-tenant-view.ts`).
- **Shared data** takes no marker — reference data such as `Plan` or
  `Country` is any aggregate that does not carry `tenantOwned`. Nothing is
  attached and nothing is generated; every tenant reads its rows. A header takes
  no shared-data word (`loom.removed-cross-tenant`): shared data is simply data
  outside a `has multitenancy` context.
- **The registry** gets no marker — it is self-keyed (its "tenant" IS its own
  id), so it is neither tenant data nor shared data. It does get generated read behavior: the
  **derived self-scope filter** (below). Who may read or edit
  tenants beyond that is authorization's job.

## The tenancy block

The subdomain that owns the registry declares the system's tenancy in one
block. Each tenancy-wide binding of a runtime concept to an author's aggregate
is a `using` entry in it:

```ddd
subdomain Core {
  tenancy using Org {
    membership using Member(manage: membersManage, profileReaders: MemberProfileReader)
    partnership using Partner(manage: orgsLink)
  }
  context People {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Member is tenantOwned, optimisticallyConcurrent { }
  }
}
```

- The registry is stored as state.  A `persistedAs: eventLog` registry is
  refused (`loom.tenancy-registry-event-sourced-unsupported`): an event-stream
  read is not scoped to the caller's tenant.  An `abstract` one is refused too
  (`loom.tenancy-registry-abstract`): its subtypes are no registry, so their
  reads would answer every tenant's row.  A concrete registry may extend a base.
- An entry applies its kind's macro to the aggregate it names, with the
  entry's arguments: `membership using Member(…)` is the membership surface
  (`tenantMembership`) on `Member`, and `partnership using Partner(…)` the
  partnership surface on `Partner`. `unfold` shows what each one adds.
- The block lives in the subdomain that declares the registry
  (`loom.tenancy-block-registry-elsewhere`), at most once per subdomain
  (`loom.tenancy-block-duplicate`); the aggregate it names is the system's
  tenant registry.
- Another context may declare an aggregate of the same name, which plays no part
  in the tenancy. The registry is the one of the block's own subdomain; a
  membership or a partnership is the one of the tenancy. Where the bare name
  still means two, it is refused (`loom.ambiguous-name`), and the context says
  which: `tenancy using Directory.Org`, `membership using People.Member(…)`. So is
  the bare type of a claim, `user { tenantId: Org id }`: write `Directory.Org id`.
- The claim is not part of the block: each backend deployable names it with
  `tenant: user.<claim>` (see [Surface](#surface)). The system-level line
  `tenancy by user.<claim> of <Registry>` is refused with
  `loom.removed-tenancy-by`, whose message spells the block and the
  `tenant:` clause it stands for.
- Each kind appears at most once (`loom.tenancy-entry-duplicate`), the kinds
  are `membership` and `partnership` (`loom.tenancy-entry-kind`), and an entry
  binds a declared aggregate (`loom.tenancy-entry-unknown-aggregate`).

## The registry: derived self-scope + claim-less bootstrap

A tenant is a row of the registry, so
from the `tenancy using` block alone, every read of the registry is scoped
to the caller's own tenant. You never write this filter — enrichment appends it
to the registry's capability filters, so it rides the exact pipeline
`tenantOwned`'s predicate uses:

```ddd
aggregate Organization is optimisticallyConcurrent { name: string }   // you write only this
// derived by the toolchain (never in source):
//   filter this.id == currentUser.tenantId   (the deployable's tenant claim)
```

```ts
// node — <context>/organization.repository.ts (generated)
async all(): Promise<Organization[]> {
  const tenantRows = await conn.select().from(schema.tenants)
    .where(eq(schema.organizations.id, userOf(this.#work.caller).tenantId));
  ...
}
```

So `GET /tenants/<own id>` → 200, `GET /tenants/<other id>` →
404 (existence hidden), and the list contains exactly your own tenant.

**Founding needs no tenant claim.** Filters never gate creates and the registry
carries no stamp, so `POST /tenants` admits any principal who passes the
create's gate — including one whose token has **no (or a foreign) tenant claim**.
Tenants are created by seed data or by a system admin; there is no self-service
sign-up.
The created tenant's `id` is then a valid `tenantId` claim value (that's the
identity), closing the loop: create tenant → issue token with
`tenantId = <tenant id>` → read it back. Pinned end-to-end by
`test/e2e/tenancy-isolation.test.ts` (`LOOM_TENANCY_E2E=1`).

**The claim is typed by the registry.** The claim that names the tenant is
declared `<claim>: <Registry> id` (or `<Registry> id?`); any other type is
`loom.tenancy-claim-type-mismatch`, and the message spells the declaration to
write. Comparing the claim, `currentTenant` or a row's `tenant` with another
`<Registry> id` needs no conversion, and comparing one with a text that is not an
id is an error (`loom.compare-type-mismatch`):

```ddd
user { id: guid  tenantId: Organization id?  permissions: string[] }

filter this.tenant != null            // ok
filter this.tenant != ""              // error: "" is not an id
```

On node a token whose claim is not a well-formed id describes no principal, so
the request answers 401. A token that carries no value for an optional claim has no
tenant: its reads match no row and its creates answer 403. A frozen backend parses
the claim where it reads the registry, and a value that is no id matches no row.
<!-- gate: `test/fixtures/corpus/tenancy-owned.ddd`, `test/e2e/tenancy-isolation.test.ts` -->

Pinned on every behavioural leg by `corpus/tenancy-owned` (the harness
principal's tenant has no registry row, so the registry reads 404 / empty),
by the remaining .NET and Java `tenancy-registry-self-scope` generator suites
for the guid-claim and Criteria arms, and end-to-end by
`assertCrossTenantIsolation` (the `tenancy-e2e` matrix: node, .NET, Java,
Python, Elixir).

Per-backend registry read scope (each row compile-gated by the corpus legs over
`tenancy-owned` and runtime-gated by the isolation e2e):

| Backend | Registry read scope | Malformed claim |
|---|---|---|
| node (Hono/Drizzle) | `eq(schema.organizations.id, userOf(this.#work.caller).tenantId)` AND-ed into every root read | 401: the token describes no principal |
| .NET (EF Core) | `HasQueryFilter("IdFilter", x => x.Id == __SelfScopeId_Organization_0)`, a hoisted `OrganizationId?` member | `Guid.TryParse(…) ? new OrganizationId(g) : null` → `= NULL` |
| elixir (Ecto) | `fragment("? = ?", record.id, ^…)` — cast in Elixir, compared on the uuid column so the PK index still serves it | `Ecto.UUID.cast/1` → `nil` → `= NULL` |
| python (SQLAlchemy) | `OrganizationRow.id == user.guid_claim("tenant_id")`, a `with_loader_criteria` the read-scope hook (`app/host/read_scope.py`) builds from the request principal on every ORM read (`false()` with no principal) | `guid_claim` → `None` → `IS NULL` |
| java (Spring/JPA) | an auto-enabled, by-key `@Filter(name = "Organization_tenancy", condition = "id = :currentUserTenantIdAsUuid")` on the entity, the claim a `@ParamDef` whose resolver reads the request principal per query — so every query of the entity carries it, `@Query` finds, Criteria and Spring Data's own `findAll`/`existsById` alike | `<claim>AsUuid()` → `null` → `= NULL` |

The derived filter is provenance-tagged `tenancy` in
`contextFilterOrigins`. `tenancy` is not a capability, so a named
`ignoring tenancy` is rejected (`loom.filter-bypass-unknown-capability`);
only an explicit `ignoring *` read — the same authored escape hatch that
drops `tenantOwned`'s filter — bypasses it.

### The bundled dev Keycloak's demo tenant

Because the self-scope matches only a uuid claim, the demo user of the bundled
dev Keycloak (bundled for any `auth { oidc … }` block, whatever the provider) is seeded
with a **uuid** tenancy claim, `00000000-0000-4000-8000-00000000de40`
(`DEMO_TENANT_ID`, `src/ir/util/demo-tenant.ts`) — not `demo-<claim>`, which
matches no registry row. A matching first-boot registry
row ships through the ordinary seed path: enrichment appends a `raw` seed row
(`id` = that uuid, a synthetic value for every other required scalar
column) in its own dataset, `demoTenant`, and the generated dev compose
sets `SEED_DATA: "demoTenant"` on the backend hosting the registry. Like
every non-`default` dataset it runs only when `SEED_DATA` names it, so a
production boot never inserts a demo tenant. A registry whose required columns
have no obvious synthetic value (a value object, an `X id` reference, a list),
or that is inherited, event-sourced, non-relational or not on Postgres, gets no
row — the realm claim is still the uuid. The demo user's `permissions` are
deliberately not seeded, so denial stays demonstrable. The allow path is a
second seeded user, `demo-admin` / `demo-admin`, emitted whenever the system
declares a `permissions { }` block: it carries every declared permission (the
`<subdomain>.<name>` runtime strings) through whichever claim `permissions`
reads — the flat user attribute, or realm roles when it is mapped onto
`realm_access.roles`. Every other id-typed claim (`agentId: Agent id?`) is
seeded with the all-zero uuid, and the realm's user profile
sets `unmanagedAttributePolicy: ENABLED`, so a claim attribute granted later
through the admin console survives into the token.

An `exists` over a tenant-owned aggregate sees the caller's tenant alone. Where there is no
tenant, as in a reaction to an event without one, `filter exists …` admits no row and
`filter not (exists …)` admits every row.

## `ignoring` and the tenant filter

`ignoring tenantOwned` (and `ignoring *` on a tenant-scoped aggregate, which
subsumes it and the registry self-scope above) is the ONE way to read across
tenants, and it is a real, supported shape: the platform-admin report that has
to total every tenant's rows. What it is not is a quiet one — it removes the
boundary the whole feature exists to provide, and the emitted query then
carries no tenant predicate at all. It drops the tenant and nothing else: the
`allow … on` rules of the context's `policy`, its `deny` lines and every
`filter` of the aggregate still apply, so a caller no rule admits still reads
nothing (see [the policy block](#the-policy--block--levels-row-rules-and-deny)):

```ddd
projection PlatformRevenue {          // every tenant's revenue, to any caller
  revenue: money
  from WorkOrder as w ignoring tenantOwned
  select revenue = sum(w.amount)
}
```

```ts
// the emitted read — no `where`, where the un-bypassed sibling carries
// `.where(eq(schema.workOrders.tenant, userOf(this.#work.caller).orgId))`
const [row] = await db.select({ revenue: sum(schema.workOrders.amount) }).from(schema.workOrders);
```

So every such read raises **`loom.tenancy-filter-bypass`** (a warning, naming
the read, the aggregate and the claim that no longer applies), in whatever body it
stands: a handler, a workflow, a domain service. A read of an abstract base
answers the rows of its subtypes, so it warns when a subtype carries `tenantOwned`
and the base does not, and names the subtype. Three
properties of that gate are deliberate:

- **It does not consult `auth { enforcement: }`.** The language default is
  `enforcement: opt`, which gates nothing at all; and under `denyByDefault`,
  `requires true` satisfies the ungated-read check while leaking exactly as
  hard. The question this gate asks is "does this read drop the tenant
  filter", not "does this read have some gate".
- **It is a warning, never an error.** The escape hatch keeps working — the
  model still compiles and the cross-tenant read is still emitted.
- **It fires only on a TENANCY bypass.** `ignoring softDeletable` widens a
  read to rows the caller's own tenant already owns and stays silent, as does
  `ignoring *` on an aggregate with no tenancy filter in scope.

**Read first, then write.** Such a read sees committed rows only, so in a command
handler or a workflow it comes before the body's first write: a create, an operation
call, a `remove`, or a `send` whose handler does one of these. After a write it is
refused, through the services and handlers the body calls and in the second round of a
loop too:

```ddd
commandHandler AddCounted(cmd: AddCounted): int {
  let j = Job.create(code: cmd.c)
  let js = Job.all(ByCode(cmd.c), page: { offset: 0, limit: 100 }) ignoring tenantOwned
  return js.count                                  // loom.ignoring-read-after-write
}
```

Read first, and it passes:

```ddd
commandHandler AddCounted(cmd: AddCounted): int {
  let js = Job.all(ByCode(cmd.c), page: { offset: 0, limit: 100 }) ignoring tenantOwned
  let j = Job.create(code: cmd.c)
  return js.count                                        // without the row just created
}
```

```ts
const js = await jobs.findByCodeIgnoringTenantOwned(cmd.c, { offset: 0, limit: 100 });
const j = await newJob(work, { code: cmd.c });
await jobs.insert(j);
return js.length;
```

An `emit` is no write. Whatever reacts to an event (a workflow, a timer's listener, a
projection) runs in a transaction of its own, after the one that raised it has
committed, so its reads see committed rows. The rule reads the model. In a
[hand-written handler](extern.md) the same read throws at run time when its transaction
has already stored a row.

If the cross-tenant read is deliberate, gate it behind an explicit
platform-admin `requires` and keep it off tenant-facing APIs; the warning
stays, as the standing record that this read crosses the boundary.

## A row stays with its tenant

The create stamps `tenant`, and nothing changes it afterwards: the rows below the
row and the references to it carry the same tenant. A body that assigns another one is
refused, `loom.tenant-moved`: an operation, a `destroy`, an `apply`, and a `stamp`,
whether `onCreate` or `onUpdate`, of the aggregate, its context or a capability. That
includes `tenant := currentTenant`, which only a `stamp onCreate` may say: whoever writes a
shared row later may work in another tenant.

```ddd
operation move(to: Org id) { tenant := to }   // error: loom.tenant-moved
stamp onUpdate { tenant := owner }            // error: loom.tenant-moved
```

To hand data to another tenant, a handler creates a new row there
([`with currentTenant = …`](#the-with-statement)). The assignment in a `create` is refused too
(`loom.create-param-overwritten`), since the stamp replaces it.

On node, a [hand-written operation](extern.md) that sets the row's `_tenant` is refused when the
row is saved: the transaction rolls back and the request answers 500.

## Unique keys are per tenant

A `unique (…)` on a `tenantOwned` aggregate is unique inside each tenant: its
index leads with `tenant_id`, so two tenants may hold the same value, and a 409
never tells one tenant that another holds it. The rare key no two tenants may share
is written `unique (…) ignoring tenantOwned`, which keeps the index global; the
clause is an error on an aggregate that is not tenant-owned
(`loom.unique-ignoring-invalid`). A key that already names `tenant` renders
once, with no second `tenant_id`.

```ddd
aggregate Item is tenantOwned, optimisticallyConcurrent has crud {
  sku: string
  serial: string
  unique (sku)                            // per tenant
  unique (serial) ignoring tenantOwned    // across every tenant
}
```

```sql
CREATE UNIQUE INDEX "items_tenant_id_sku_uq" ON "items" ("tenant_id", "sku");
CREATE UNIQUE INDEX "items_serial_uq" ON "items" ("serial");
```

The fields an index covers are `uniqueKeyFields` (`src/ir/plan/unique-key.ts`);
the migration chain and the ORM schemas read them there
(`test/system/unique-key-census.test.ts`). Turning an existing key per-tenant is a
schema change `ddd migrate add` records: the old index is dropped and the
tenant-led one created.

## Tenant data and shared data (the safety story)

In a tenant system (one with a `tenancy using` block), each aggregate is one of three things:

- **tenant data** — it carries `tenantOwned`, written `is tenantOwned` or
  applied by its context's `has multitenancy`. Every read is scoped to the
  caller's tenant and every create stamps it;
- **the registry** — the aggregate the `tenancy using` block names; each row is a tenant;
- **shared data** — every other aggregate. Every tenant reads it.

The tenant fields only ever come from a capability the model names: a context's
`has multitenancy`, which unfolds to `is tenantOwned`, or an aggregate's own
`is tenantOwned`: the `tenant` field, its stamp and its filter. `is tenantOwned`
itself does not unfold, because Loom knows tenant data by that name. The diagnostics:

| Code | Fires when | Severity |
|---|---|---|
| linking error (`Could not resolve reference …`) | `tenant: user.<claim>` names a field not on the `user {}` shape, or `tenancy using` names a non-existent aggregate — both bindings are real cross-references (navigation / rename / find-refs work) | error |
| `loom.tenancy-claim-disagreement` | two deployables name different claims in `tenant: user.<claim>` | error |
| `loom.tenancy-nobody-enters` | a deployable takes its tenant from a header or path, and neither a membership nor an `allow on <Registry> when …` rule lets any caller into one | error |
| `loom.tenancy-tenant-missing` | a backend deployable serves tenant data (a `tenantOwned` aggregate or the registry) but declares no `tenant:`. A deployable that serves no api and no ui needs none: its listeners take the tenant from the event. A frozen one still needs another deployable to read its tenant from a claim | error |
| `loom.removed-tenancy-by` | the system-level line `tenancy by user.<claim> of <Registry>` — write the `tenancy using` block and `tenant: user.<claim>` | error |
| `loom.tenancy-claim-shared` | two tenancies read their tenant from one claim (see [Several tenancies](#several-tenancies)) | error |
| `loom.tenant-field-collision` | a `tenantOwned` aggregate declares a member called `tenant` of its own | error |
| `loom.tenant-owned-without-tenancy` | `is tenantOwned` but no `tenancy using` block | error |
| `loom.tenancy-registry-marked` | the registry carries `tenantOwned` — written on it, or applied by a `has multitenancy` context; move it to a context of its own | error |
| `loom.removed-cross-tenant` | an aggregate or event header, or a policy rule, carries the word `crossTenant`; drop it — data outside a `has multitenancy` context is shared, and a policy rule widens across tenants only through a share record or the registry rung | error |
| `loom.tenancy-claim-type-mismatch` | the claim is not typed `<Registry> id` or `<Registry> id?` (see the claim rule above) | error |
| `loom.tenancy-filter-bypass` | a read (a query-time `projection`, or a `find` / `all` / `getBy` in any body) whose `ignoring` clause drops the tenant floor or the registry self-scope — see [`ignoring` and the tenant filter](#ignoring-and-the-tenant-filter). Independent of `auth { enforcement: }` | warning |
| `loom.ignoring-read-after-write` | a read with `ignoring tenantOwned` / `*` after the body's transaction has written — see [`ignoring` and the tenant filter](#ignoring-and-the-tenant-filter) | error |
| `loom.projection-shared-field` | a folded projection over shared and tenant events where both write one field, or a handler reads a field the other side fills — see [Folded projections](#folded-projections--rows-carry-the-events-tenant) | error |
| `loom.tenancy-tenantless-gate` | a gate on tenant-less rows (a shared aggregate's policy gates, row rules and `requires`; a tenant-less workflow's instance read gate; the dead letters once some can have no tenant; the registry's create) reading `currentUser.role` or `currentTenant` — see [An event's tenant and shared data](#an-events-tenant-and-shared-data) | error |
| `loom.tenancy-tenantless-ref` | a shared aggregate or event holding an `X id` (in a list, an optional or a value object) of a `tenantOwned` aggregate, or of an abstract base with `tenantOwned` subtypes — see [An event's tenant and shared data](#an-events-tenant-and-shared-data) | error |
| `loom.tenancy-projection-over-scoped-workflow` | a query-time projection `from <Workflow>` whose instance rows carry a tenant — see [Workflow instances](#workflow-instances--rows-carry-the-starters-tenant) | error |
| `loom.tenancy-projection-over-scoped-fold` | a query-time projection `from <P>` over a tenant-scoped folded projection `P`: the query path reads its rows without the fold's tenant scope | error |

### Inheritance: a subtype inherits its base's `tenantOwned`

A base's capabilities reach every subtype (D-INHERITED-CAPABILITIES).
`abstract aggregate Vehicle is tenantOwned` makes each `… extends Vehicle`
tenant-owned — the column, the stamp that fills it and the filter that scopes
reads by it — with no marker of its own. A subtype of a shared base is shared
unless it carries `tenantOwned` itself.

Nothing is ever injected by the distant `tenancy using` block: the capability the
context or the aggregate *wrote* carries the fields.

## What each backend emits

The filter and stamp ride the standard capability-filter/stamp pipeline —
tenancy adds **no bespoke backend code**:

The principal-side spellings below assume the common `tenant:
user.tenantId` claim; under any other claim name the `currentUser.…`
half follows the declaration while the row column stays `tenant_id`. The frozen
rows hold the tenant as text.

| Backend | Read scope | Create stamp |
|---|---|---|
| node (Hono/Drizzle) | `.where(and(…, eq(t.tenant, whose(use).operatingTenant)))` on every repository read | `stampInsert<Agg>` copies the tenant of the `work`'s caller (no-op for system/seed saves) |
| .NET (EF Core) | `HasQueryFilter(x => x.TenantId == RequestContext.Current!.CurrentUser!.TenantId)` | the `AuditableInterceptor` (a `SaveChangesInterceptor`) sets `Property(x => x.TenantId).CurrentValue = RequestContext.Current!.CurrentUser!.TenantId` on `Added` |
| elixir (Ecto) | a `Repo.prepare_query/3` clause on the schema, fail-closed `^(current_user && current_user.tenant_id)` against the read's `current_user:` or the ambient principal; raises when neither is set (`Repo.async/1` carries it into a task) | `Ecto.Changeset.put_change(:tenant_id, current_user && current_user.tenant_id)` |
| python (FastAPI/SQLAlchemy) | one `do_orm_execute` hook (`app/host/read_scope.py`) adds `with_loader_criteria(<Row>, <Row>.tenant_id == user.tenant_id)` to every ORM read; `false()` with no principal | `self._tenant_id = current_user.tenant_id` in the create factory |
| java (Spring/JPA) | an auto-enabled `@Filter(condition = "tenant_id = :currentUserTenantId")` on the entity (a TPH hierarchy's on its root), the claim a per-query `@ParamDef` resolver; `ignoring tenantOwned` disables it for that read | `@PrePersist` hook reading `CurrentUserAccessor.currentOrNull()`, setting `this.tenantId = currentUser.tenantId()` |

Every stamp refuses a create whose principal carries an empty claim with a 403
(`ForbiddenError` / `ForbiddenException`), so a row never lands with no tenant.

Frontends need nothing: enforcement is server-side, and `tenant` never
appears in create forms. `tenant` (like `softDeletable`'s `isDeleted`) is
wire-visible on reads — internals aren't hidden from read DTOs by default.

Cross-tenant reads of another tenant's row return **404** (existence hidden),
falling out of the filter semantics: the row simply isn't found.

The isolation is assertable from the model: a context integration test switches
tenant mid-body with an `as { … }` line, and the read comes back empty.

```ddd
test "beta cannot read acme's note" as { tenantId: "00000000-0000-4000-8000-0000000000a1" } {
  let n = Note.create(text: "acme only")
  as { tenantId: "00000000-0000-4000-8000-0000000000b1" }
  let r = Note.find(n.id)
  expect(r).toBeNull()
}
```

Each backend runs it under the principal its auth middleware would bind
(`principalOf` / `current_user_var` / a `RequestContext` frame /
`CurrentUserAccessor.actAs` / the threaded actor) — see the
[testing reference](language-reference/18-testing.md#running-as-a-principal).

## Reference admission

A row that stores an `X id` stores it from a request: a create or update body,
an operation parameter, a workflow or handler parameter.  When `X` is
`tenantOwned`, the id must name a row the caller can read; an id naming another
tenant's row is refused **exactly as an id naming no row at all** — same status,
same problem body — so the refusal reveals nothing about other tenants' rows.

Only a reference the save **changes** is checked. A value the stored aggregate
already holds in the same field stays, so a row remains editable for a caller
who cannot (or can no longer) read what it points at. A create checks every
reference. The frozen backends check every reference on every save.

```ddd
aggregate AgentRun is tenantOwned {
  immutable agent: Agent id
  operation settle(cost: decimal) { … }
}
```

```ts
// node: agentRun.repository.ts, inside save()'s transaction
const admit0 = [aggregate.agent].filter((v) => v != null).map((v) => v as string);
if (admit0.length > 0) {
  const held0 = new Set((await tx.select({ ref: schema.agentRun.agent }).from(schema.agentRun)
    .where(eq(schema.agentRun.id, aggregate.id as string))).map((row) => row.ref as string));
  const fresh0 = admit0.filter((v) => !held0.has(v));
  if (fresh0.length > 0) { /* probe `fresh0` under Agent's read scope */ }
}
```

```ddd
aggregate Invoice is tenantOwned, optimisticallyConcurrent has crud { number: string }
aggregate Plan is optimisticallyConcurrent, has crud { code: string }
aggregate Payment is tenantOwned, optimisticallyConcurrent has crud {
  invoice: Invoice id      // probed: must be readable by the caller
  plan: Plan id?           // shared: any existing plan (the FK decides)
  operation relink(to: Invoice id) { invoice := to }
}
```

```
POST /api/payments {"invoice": "<another tenant's invoice>", "amount": 1}
422 {"title": "Unprocessable Entity", "code": "problem.dangling-reference",
     "detail": "The request references a record that does not exist."}
```

The decision is one fact on the enriched IR (`src/ir/plan/ref-scope.ts`), read
off the referenced aggregate (D-REF-ADMISSION):

| Target | Scope | At write time |
|---|---|---|
| `tenantOwned`, table beside the row | `row-tenant` | probed under the target's read scope |
| shared data, or no tenancy | `global` | the foreign key alone |
| a base type | its subtypes' | a row of any subtype, each under that subtype's own scope; a base in the middle admits only what is below it |
| the registry | `global` | the foreign key alone — a row may name another tenant (a share's grantee) |
| `tenantOwned` in another context the deployable cannot reach | `unresolvable` | no check is possible: `loom.tenancy-ref-unresolvable` is an error under `enforcement: denyByDefault`, a warning under `opt` |

A reference to a base type is checked like one to its subtypes, since it names one of
their rows. The frozen backends refuse it (`loom.target-frozen-unsupported`) where a
subtype adds the scope.

```ddd
abstract aggregate Party { name: string }
aggregate Person extends Party is tenantOwned { nick: string }
aggregate Firm extends Party is tenantOwned { vat: string }
aggregate Deal is tenantOwned { party: Party id }   // probed: a Person or a Firm the caller may read
```

```ts
// node: deal.repository.ts, inside save()'s transaction
const found = await tx.select({ id: schema.party.id }).from(schema.party).where(and(
  inArray(schema.party.id, fresh),
  or(personScope({ by: this.#work.caller }), firmScope({ by: this.#work.caller })),
));
```

A reference inside a **value object** is a reference of the row that stores the value
object, at any depth: a field, an optional one, a value object in another, a list, on an
aggregate, a part, a workflow's state, a stored event or a fold's row. It is checked by
the same rules, and one the row holds already in the same place stays. The child table of
a list of value objects has no foreign key to the rows its elements name, so the save
asks for a shared row too. The frozen backends refuse a reference inside a value object
(`loom.target-frozen-unsupported`) where it is probed.

```ddd
valueObject Terms { party: Party id  note: string }
aggregate Deal is tenantOwned {
  terms: Terms        // probed: Party's read scope
  earlier: Terms[]    // each element probed
}
```

```ts
// node: deal.repository.ts, inside save()'s transaction
const earlierPartyIds = [deal].flatMap((o) => o.earlier).map((o) => o.party)…;
const held = new Set((await tx.select({ ref: schema.dealEarlier.party }).from(schema.dealEarlier)
  .where(eq(schema.dealEarlier.parentId, deal.id))).map((row) => row.ref as string));
```
<!-- gate: `test/fixtures/corpus/value-object-reference.ddd` -->

A reference into **another context** is checked on save wherever the
deployable hosts the producer's context (`foreignReferences`).  The check is the producer's
ordinary by-id read as the caller: its read gate (`policy { read X requires
… }`, or the deny literal under `denyByDefault`), then a lookup under its read
scope.  For a base that gate is the one of every subtype, as on the base's own route; a
projection `from` or `join` of a base in another context asks the same.  A row the caller could not read — another tenant's, one the gate
refuses, one that does not exist — is refused alike, with the same 422.  This
holds for any target, shared and untenanted ones included (existence is
checked too; where the two contexts share one database the id also gets a
foreign key with `ON DELETE RESTRICT`, see
[`target-language.md`](target-language.md) section 6).  A reference to the registry is global from any context, as from beside it:
the probe asks only whether the tenant exists, so a share or a partnership row can
name another tenant.

```ddd
context Orders {
  aggregate Order is tenantOwned, optimisticallyConcurrent has crud {
    customer: Customers.Customer id   // probed: Customer's gate, then its scope
  }
}
```

When the two contexts keep their state in **different databases** of the
deployable, no query spans them, so the save asks the producer's **read port**
before its transaction opens.  The port is generated in the producer's folder
(`src/ir/plan/read-port.ts`), runs on the producer's database and applies the
producer's gate and read scope inside itself:

```ts
// customers/read-port.store.ts
async admitsVault(work: Work<StoreCaller>, ids: readonly string[]): Promise<boolean> {
  const wanted = new Set(ids);
  if (wanted.size === 0) return true;
  if (stampedBy(work.caller).currentUser === null) return false;
  if (!(userOf(work.caller).role === "manager")) return false;
  return work.on("d_crm").run(async (handle) => {
    const db = sqlOf<NodePgDatabase<typeof schema>>(handle);
    const found = await db.select({ id: schema.vaults.id })
      .from(schema.vaults).where(and(inArray(schema.vaults.id, [...wanted]), vaultScope({ by: work.caller })));
    return found.length === wanted.size;
  });
}

// orders/order.repository.ts
if (!(await customersReadPort.admitsVault([aggregate.vault].filter((v) => v != null))))
  throw danglingReferenceError();   // 422, as for a missing row
```

A reference to the registry asks the port only whether the tenant exists
(`existsOrg`), under no gate and no read scope.

A context that keeps only an event log lives in the deployable's first database, so
the references its events name, and those others hold to its aggregates, are checked
from there (`sharesDatabase`).

There is no foreign key between two databases, so nothing stops a later delete
of the referenced row; the next save of the referencing row is then refused.
A context's code names another database's context only through its port
(`test/system/read-port-census.test.ts`).
<!-- gate: `test/fixtures/corpus/foreign-id-two-databases.ddd` -->

A target another deployable hosts cannot be checked; the field says `unchecked`
([`target-language.md`](target-language.md) section 6).  Under `enforcement: denyByDefault` the model does not
compile (`loom.tenancy-ref-unresolvable`, naming the fixes: host the producer
beside the writer, move the reference into the producer's
context, or carry a value instead of the id); under `opt` a tenant-scoped
target is reported as a warning.  The reference backend renders the foreign
check; a frozen backend keeps the context-local reach above.
<!-- gate: `test/fixtures/corpus/foreign-id-check.ddd` -->

A **workflow's state** and a **folded projection's row** hold references too, and
their save checks them the same way (`stateReferences`): a state row's fields, the
key and the events of an `eventLog` workflow, a fold's row in a tenant.  A start a
request makes is refused as an aggregate's save is, with the 422.  A save for an
event refuses a row of another tenant, so the delivery fails, and admits a row that
no longer exists: an event may be about one that was just deleted.  A reference to
shared data is stored as given, and `unchecked` opts a field out.  A reference to an
aggregate the deployable does not host cannot be checked and is
`loom.tenancy-ref-unresolvable`, as on an aggregate.  The reference backend renders
this check; a frozen one refuses a model that needs it (`loom.target-frozen-unsupported`),
but for a key that is always the id of the row that raised the event.

```ddd
workflow Review {
  note: Note id                                   // tenantOwned: checked on save
  create(note: Note id) { }
}
```

```ts
// node: host/workflows.store.ts, inside save()
await admitsNote(work, added([state.note], [held?.note]));
```
<!-- gate: `test/fixtures/corpus/workflow-state-references.ddd` -->

The probe is decided once in `src/ir/plan/ref-scope.ts` (`admittedReferences`)
and rendered in each backend's repository **save**, before the row is written
(`test/system/ref-admission-census.test.ts` pins it per backend and adapter), so it
covers every path that
persists the reference — the routes, workflows, handlers and reactors alike.
It reads the target the way any read of it does, through the target's read
scope (the `tenantOwned` floor on the operating tenant, plus any row rules,
shares or `deny`), and a miss raises the backend's existing dangling-reference
refusal:

| Backend | Probe | Refusal |
|---|---|---|
| node (Drizzle / MikroORM) | `tx.select(…).where(and(inArray(t.id, ids), <target>Scope({ by: work.caller })))` / `em.count(<Target>Row, { id: { $in: ids } })` under the Row's schema filters | an error carrying SQLSTATE 23503, answered by the 23503 arm of every router |
| .NET (EF Core / Dapper) | `_db.<Targets>.CountAsync(x => keys.Contains(x.Id))` under the named query filters / the target's `<Target>Scope.Where` | `Npgsql.PostgresException` 23503, answered by `DomainExceptionFilter` |
| java (JPA) | JPQL `select count(e) from <Target> e where e.id in :ids` with the entity's auto-enabled `@Filter`s | `DataIntegrityViolationException` caused by 23503, answered by the integrity advice |
| python (SQLAlchemy) | `select(<Target>Row.id).where(id.in_(…))`, narrowed by the read-scope hook | `IntegrityError` with SQLSTATE 23503, answered by the integrity handler |
| elixir (Ecto) | `Repo.aggregate(where id in ^ids)` through `Repo.prepare_query/3` | the changeset's `foreign_key_constraint` error: 422 `problem.field-invalid`, its field entry `problem.dangling-reference` |

An **event-sourced aggregate** stores its references in its events, so its save checks
the ones each new event names, whether or not a state field keeps them. A reference an
event of the stream holds already is not asked for again, and neither is the aggregate's
own id. In a reaction the rule is the one for a workflow's stream: another tenant's row
is refused, one that no longer exists is admitted.

```ddd
event Opened is tenantOwned { deal: Deal id  party: Party id }
aggregate Deal persistedAs: eventLog is tenantOwned {
  n: int
  create open(party: Party id) { emit Opened { deal: id, party: party } }  // probed: party
  apply(e: Opened) { n := 1 }
}
```

```ts
// node: deal.repository.ts, inside save()'s transaction
const prior = deal._streamVersion === 0 ? [] : (await tx.select(…)…).map(rowToEvent);
const named = (evs) => evs.flatMap((ev) => ev.type === "Opened" ? [ev.party] : []);
await admitsParty(work, added(named(pending), named(prior)));
```
<!-- gate: `test/fixtures/corpus/stream-references.ddd` -->

A reference persisted by a `shape: document` or `shape: embedded` aggregate, or on a
frozen backend by an event-sourced one, has no probe: the model
is refused with `loom.target-unsupported#reference-admission-unrealized`
unless the field is `unchecked`.

## Event-sourced aggregates — the tenant lives on the stream

An event-sourced aggregate (`persistedAs: eventLog`) has no state row to carry
a tenant column, so `is tenantOwned` puts the tenant **on its stream**,
as metadata of every stored event. Event payloads stay pure domain data.

```ddd
event Opened is tenantOwned { ledger: Ledger id }
aggregate Ledger persistedAs: eventLog is tenantOwned {
  opened: bool
  create open() { emit Opened { ledger: id } }
  apply(e: Opened) { opened := true }
}
```

- **Storage.** The context's event log (`<ctx>_events`) gains one nullable
  metadata column, `tenant_id`, through the ordinary migration chain. A log
  holding no tenant-scoped stream is unchanged; the rows of its other streams
  (a shared aggregate, an `persistedAs: eventLog` workflow) leave it null.
- **Stamp.** The creation command stamps the new stream from the principal —
  the capability's own `onCreate` stamp (`tenant := currentTenant`).
  Every later append copies the loaded stream's tenant forward, never the
  caller's.
- **Scope.** Every stream load — by id, the list, and the load an operation
  (append) runs first — applies the tenant floor over the metadata column
  (`tenant_id = currentUser.<claim>`). A foreign tenant's
  `GET /api/ledgers/<id>` is a 404, its list never shows the stream, and it
  cannot append to a stream it cannot load. `ignoring tenantOwned` drops the
  floor for that read only, as on a table (and raises
  `loom.tenancy-filter-bypass`).
  On node every other part of the read scope (a `filter`, a `deny`, the
  `allow … on` rules) is decided on the folded aggregate, since the log has no
  column for the state it reads.
- **Events.** A folded event's tenant is its stream's: the stored-event row
  carries it, and so does the CloudEvents channel envelope (`tenantid`), so a
  reactor or a cross-deployable consumer runs in the stream's tenant.
- **Fold.** A load adopts the metadata onto the aggregate's `tenantOwned`
  field, so the folded instance answers exactly like a `tenantOwned` row.

The fact is `streamTenancyFor` / `eventTenantMetadataFor`
(`src/ir/enrich/stream-tenancy.ts`). On node (context `Invoicing`) it renders
as:

```ts
// <ctx>/read-scopes.ts
export function ledgerStreamScope(use: ReadBy): SQL | undefined {
  return and(
    drops(use, "tenantOwned") ? undefined : eq(schema.invoicingEvents.tenant, whose(use).operatingTenant),
  );
}

// <context>/ledger.repository.ts — findById
.where(and(eq(schema.invoicingEvents.streamType, "Ledger"), eq(schema.invoicingEvents.streamId, id as string), ledgerStreamScope({ by: this.#work.caller })))

// save — a new stream is stamped, an append carries the stream's tenant
const meta = aggregate._streamVersion === 0
  ? stampInsertLedger({ tenant: aggregate.tenant })
  : { tenant: aggregate.tenant };
```

`loom.stamp-on-event-sourced-invalid` still refuses a genuine lifecycle stamp
(`stamp onCreate { openedAt := now() }`) on an event-sourced aggregate; the
tenancy capability's stamp is not one.

**Backend coverage.** The stream tenant is carried by node (its default
Drizzle persistence), `dotnet` (EF and Dapper), `java`, `python` (through the
repository's `_stream_scope`) and `elixir` (the scope lives on the aggregate's
event-log schema, where `Repo.prepare_query/3` applies it).  node's
`persistence: mikroorm` event store does not carry it, so there a
`tenantOwned` event-sourced aggregate is refused with `loom.target-unsupported`
(`#tenant-owned-event-sourced`) rather than emitted as an unscoped stream.
On `dotnet` a criterion read (`Repo.all(…)`, a `retrieval`) over such an
aggregate applies no tenant filter, so it is refused with
`loom.target-unsupported` (`#tenant-event-retrieval-unscoped`) unless it says
`ignoring tenantOwned`; a declared `find`, the list and the by-id read are
scoped.

## Comparing tenants

An id is one text however a caller spells it: a claim, a requested tenant, a path, a query
and a body are read in lower case, the spelling the database answers.

A caller can work without a tenant (a token without the claim, a request that names none,
a timer), and a row can name none. They share nothing: a compare with the caller's tenant
is false without a tenant. One rule covers every place: **A missing claim never grants anything.**

```ddd
// a filter: the caller without a tenant sees no row, whichever way it is written
filter this.org == currentTenant
criterion Foreign of Card = this.org != currentTenant

// a gate: refused, 403
operation close(owner: Org id?) requires owner != currentTenant { }

// a body: `==` is false, so the grant is not given; `!=` is its opposite and true,
// so the refusal still refuses
if card.org == currentTenant { card.open() }
if card.org != currentTenant { return Refused { } }
```

| Written | Holds |
|---|---|
| `row.org == currentTenant` | the caller has a tenant and the row names it |
| `row.org != currentTenant` in a body | wherever `==` does not |
| `this.org != currentTenant` in a filter, a criterion, a gate or a mask | both have a tenant and they differ |

The rule reads the types of the two sides: a compare of two references to the registry is
false when either names no tenant, wherever the reference came from. So it holds for the
tenancy's claim (`currentUser.tenantId`), a local, a branch, a parameter, an element of a
list and a domain service alike:

```ddd
criterion Of(org: Org id?) of Card = this.org == org          // Of(currentTenant): no row without one
domainService Tenants { operation same(a: Org id?, b: Org id?): bool { return a == b } }
aggregate Card {
  org: Org id?
  own: bool = false
  operation check(flag: bool) {
    let mine = flag ? currentTenant : currentUser.tenantId
    own := org == mine                                         // false without a tenant
    own := [mine].contains(org)                                // false when the card names none
  }
}
```

```ts
const ofCriterion = (org: Ids.OrgId | null) =>
  and(isNotNull(schema.cards.org), (org == null ? isNull(schema.cards.org) : eq(schema.cards.org, org)));
same(a: Ids.OrgId | null, b: Ids.OrgId | null): boolean { return ((a !== null) && (a === b)); }
```

What the rule cannot be written into is refused (`loom.tenant-compare-unfollowed`):

| Refused | Write |
|---|---|
| `Pick.of(a) == Pick.of(b)`: both sides call something | `let x = Pick.of(a)`, then `x == Pick.of(b)` |
| `requires orgs.where(x => x != o).count() > 0`: inside a value a condition computes | `orgs.any(x => x != o)`, or `o != null and …` beside it |
| `card.place == at`: value objects that hold a tenant | compare their fields |

The rule is part of the model a live backend is emitted from, so a table, a document and a
stream answer the same rows on both adapters. The first filter:

```ts
and((user.operatingTenant != null ? sql`true` : sql`false`), eq(schema.papers.org, user.operatingTenant))
```

Two references that both name no tenant are not equal either, so `if org != o { … }` counts
null to null as a change. To ask whether a reference changed, test for null beside it:

```ddd
operation assign(o: Org id?) {
  let same = org == o or (org == null and o == null)
  if not same { moves := moves + 1 }
  org := o
}
```

A compare with `null` asks whether there is a tenant and is left as written. So is the
tenant filter of a `tenantOwned` aggregate stored in a table, whose column is never null.

## Which tables name a tenant

Every table of a `node` deployable is in one of three classes. The model decides
it, never a column's name (`src/ir/plan/tenant-tables.ts`).

| Class | `tenant_id` | Tables |
|---|---|---|
| tenant | `uuid NOT NULL` | tenant-owned aggregates, documents included; folds of tenant events; an event log whose every stream is a tenant's |
| mixed | `uuid`, null for no tenant | workflow instances; an event log that also holds other streams; audit entries, access records, lineage records; the outbox, uploads and idempotency keys |
| none | none | shared aggregates, the registry, folds of shared events, the runtime's other tables |

A document's tenant stands beside its `data`, which doesn't repeat it.

The tables of an aggregate's parts, value lists and references take its class. A
save writes the root's tenant on each of their rows, and their key to the owner
includes it, so the database refuses a row in another tenant than its owner's:

```ddd
aggregate Invoice is tenantOwned {
  number: string
  entity Line { text: string }
  contains lines: Line[]
}
```
```sql
CREATE UNIQUE INDEX "invoices_tenant_id_id_idx" ON "billing"."invoices" ("tenant_id", "id");
CREATE TABLE "billing"."lines" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "invoice_id" UUID NOT NULL,
  "text" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "billing"."invoices" ("tenant_id", "id") ON DELETE CASCADE
);
```

The WHERE of every save and remove names the tenant beside the id. The frozen
backends keep child tables without the column.

A read of a `shape: document` aggregate asks for the tenant in its query, on the row's own
`tenant_id`; the rest of its filter runs over the loaded documents. A read with `ignoring
tenantOwned` asks for none.

## Row-level security — `rowSecurity: on`

A context can have PostgreSQL check the tenant as well:

```ddd
resource billingState { for: Billing, kind: state, use: primary, rowSecurity: on }   // default: off
```

- **The filters are the guarantee**, with the switch on or off. The policies are a second
  layer: they stop a query that forgot its filter, in generated code or in a hand-written
  handler.
- **They do not stop hostile SQL.** Whoever can run any statement on the app's login can
  also name another tenant, or take the platform role. Row-level security is no answer to
  an SQL injection.
- **The switch covers the whole context**: its aggregates and their parts, workflow
  instances, folded projections and event log. The generated `docs/tables.md` lists every
  table, whose rows it holds and whether it is under policies.

It is refused on another kind of resource (`loom.resource-knob-kind-mismatch`), on a storage
other than postgres (`loom.resource-knob-storage-mismatch`), on a context that stores no
tenant's row (`loom.tenancy-row-security-no-tenant`), and on a frozen backend
(`loom.target-frozen-unsupported`).

**Rows beyond the tenant.** A policy also lets through what the model opens to a caller of
another tenant:

| Row | Open to | For |
|---|---|---|
| one a share rule opens (`allow [write] on X as x where …`), with its parts and lists | whom its share record names | reading; changing only with an `allow write` rule |
| the share record | whom it is addressed to, where a rule on the record says so | reading |
| a membership | its user | reading |

```sql
CREATE POLICY "row_security_shared" ON "work"."docs" FOR SELECT TO "api_runtime"
  USING (exists (select from "work"."doc_shares" "row_1" where "row_1"."doc_id" = "docs"."id"
    and "row_1"."tenant_id" = "docs"."tenant_id"
    and "row_1"."grantee_id" = nullif(current_setting('app.tenant', true), '')::uuid));
```

Such a policy can be wider than its rule, and is never narrower: it asks for the tie to the
row's tenant, for the caller named and for plain `bool` fields, and leaves the rest of the
rule to the filter. It also cannot compare a row with what it was before, so it does not stop
a statement that moves a row of a write share into the caller's own tenant. No generated
statement changes the tenant of a stored row.

**What the migrator does.** After each migrate the owner of the tables brings them in line
with `migrations/row-security.json`: it makes its own `row_security_*` policies and removes the ones
that are no longer wanted. It leaves a policy of another name alone, and the app logs
`row_policy_foreign` for it. `/ready` answers 503 while a table lacks its policies. Where a
migration drops a column a policy reads, or changes its type, the policy goes in the
migration's own transaction, so a migration that fails leaves the policies as they were.

**Turning it on, and changing it, in a running system.** Stop the old version first. An app
without the switch sets no tenant, so from the moment the policies stand it reads no rows of a
tenant and its writes fail, while its `/ready` still answers 200. This holds from the migrate
of the new version on, until the last old instance is gone. `ddd migrate add` warns of it when
it records the switch (`loom.migration-row-security-on`), and the migrator logs
`row_security_turned_on` with the tables. A rolling deploy is safe only when both versions have
the switch on; the old one then finds the shared rows as the new version's share rules open
them.

**What the policies let through**, beside the rows of the caller's tenant:

- **Rows of no tenant.** A table that also holds such rows (the audit entries, workflow
  instances, the outbox) shows them to every caller, and takes new ones.
- **Any new row of the outbox, and any new lineage record** (`provenance_records`). An event
  for another tenant is stored by whoever raises it, and a save through a share records the
  lineage in the row's tenant. So the app's login may add a row there for any tenant. It reads
  back only its own.

**The logins.** The app needs a login that owns nothing (`DATABASE_URL`) beside the owner's
(`MIGRATOR_DATABASE_URL`), on either persistence; the compose stack has both. The migrator
makes the role `<login>_platform`, which sees the rows of every tenant. Nobody signs in as
it: the app's login may take it for the length of a transaction, and has none of its rights
until then. An owner without `CREATEROLE` cannot make it, and the start says which statements
an administrator has to run. Before PostgreSQL 16 the login also needs
`ALTER ROLE … NOINHERIT`. The app refuses to start on a login the policies do not hold: a
superuser, one with `BYPASSRLS`, one that owns such a table or has its owner's rights, and one
that has the platform role's rights without taking it.

**What a statement runs as.** Each statement runs for the caller of its `work`: a request or a
listener with its tenant set (and the claims a share rule or a membership compares), the app's own work (the relay, the tenant gate) on the platform
role. Inside `with currentTenant = x { … }` that is `x`. An `ignoring tenantOwned` read takes
the platform role for that read alone, and so does the history of a row the caller was
answered, which may be another tenant's. All of it ends with the transaction, so nothing stays on
a pooled connection. A statement the policies refuse answers 500 and is logged as
`row_security_refused`. The cost is a round trip whenever the caller of a transaction changes.
Store calls that a hand-written handler makes at once may share one transaction then, and a
statement that fails ends it for the others, also where the handler catches the error.

**In another stack.** The [skeleton](skeleton.md#row-level-security) of a deployable carries
the policies as `schema/row-security.sql`. They hold a server that opens each request's
transaction with the tenant set.

**What proves it.** The conformance gate and the attack sweep run with the switch on against
servers whose tenant filter was taken out, and must find nothing
([conformance.md](conformance.md#the-attack-sweep)). It is the second proof of
[promise P-1](promises.md).

**In `ddd test`** the policies hold as well. The app's database runs inside its process, and
once the app has started it goes on as a login that owns nothing. A read that forgot its tenant
filter answers the rows of the caller's tenant alone there too. **In the playground** the login
is a superuser, which no policy holds: the row filters are at work there, the policies are not.

**Turning it off** is written, not deleted: `rowSecurity: off` takes the policies away. The
migration chain records the switch, so `ddd migrate add` follows every change of it, and a
model that stops saying it is refused (`loom.migration-row-security-dropped`): the policies
would stay in the database, and an app that sets no tenant would read no rows. The same holds
for a context that takes over a table of such a context.

## Workflow instances — rows carry the starter's tenant

Under a tenancy a workflow instance is keyed by `(tenant, correlation key)`
and belongs to the tenant that started it: the caller's for a command `create`,
the triggering event's for an event trigger. Two tenants whose events carry the
same key drive two instances, and an event continues only its own tenant's. The
`node` backend stores the tenant in `tenant_id`, which leads the state table's
key; a `persistedAs: eventLog` workflow stores it on every event and
prefixes the stream id with it.

The instance routes and `W.instances()` / `W.instance(k)` apply the tenant
floor, so another tenant lists none and reads 404. An instance a tenant-less
frame started (a shared event, a timer tick) has no tenant: its `tenant_id` is
null. The key is therefore a unique index, `(tenant_id, plan_id) NULLS NOT
DISTINCT`, and the table has no primary key. A caller the
workflow's header gate admits reads it only when that gate reads token
permissions alone: `currentUser.permissions.contains(…)` of permissions no
`roles { }` entry grants, joined by `and` / `or`. With no gate, or a gate that
reads anything else, nobody reads it: a role belongs to one tenant.

```ddd
// Read by a holder of `ops` in any tenant; `Plan` and `Published` are shared.
workflow Listing requires currentUser.permissions.contains(permissions.ops) {
  planId: Plan id
  create(p: Published) by p.plan { }
}
```

```ts
const tenants = caller.tenant === null ? [] : [caller.tenant];
const rows = await conn.select().from(schema.listings)
  .where(or(inArray(schema.listings.tenantId, tenants), isNull(schema.listings.tenantId)));
```

A model that takes a tenancy while instances are stored can't say whose they are,
so the migration that adds the column fails until none is left (see
[migrations.md](migrations.md#workflow-instances-under-a-tenancy)). A query-time
projection `from <Workflow>` is refused
(`loom.tenancy-projection-over-scoped-workflow`): that read applies no floor.

A frozen backend keeps unscoped instance rows. A context with stored instances
that a frozen backend and `node` both host is refused
(`loom.tenancy-workflow-mixed-hosts`).

## Folded projections — rows carry the event's tenant

A folded projection (`projection P key: k { on(e: Ev) { … } }`) writes
rows no tenant command owns. In a tenant system, a fold over tenant events
(see [An event's tenant and shared data](#an-events-tenant-and-shared-data)) is
**tenant-scoped**:

- **Stamp.** The fold reads the event's tenant from its metadata — the event
  origin it carries: the tenant of the raising request, of the stream for an
  event-sourced append, of the row for a state `tenantOwned` row a principal of
  another tenant wrote through a write share, or the envelope's `tenantid` — and stamps the row's
  `tenant_id`, the column a `tenantOwned` table carries. An event with no
  tenant (raised outside any principal) folds into no row.
- **Key.** The row is keyed by `(tenant_id, <key>)`, so two tenants folding
  the same business key get two rows. The migration chain adds the column
  and the composite primary key.
- **Scope.** Every read — `GET /api/projections/<p>`, the by-key read, and so
  any page `QueryView` over it — applies the fold row's read scope
  (`foldRowReadScope` in `read-scope.ts`): the tenant floor
  `tenant_id = currentUser.<claim>`.

```ddd
aggregate Acct is tenantOwned, optimisticallyConcurrent has crud {
  owner: string
  operation pay(amount: int) { emit Paid { acct: id, amount: amount } }
}
projection Totals key: acct {
  acct: Acct id
  paid: int
  on(e: Paid) { paid := e.amount }
}
```

```ts
// node — host/projections.ts
const tenant = work.caller.tenant; // the event's
if (tenant == null) return;
await foldIntoTotals(work, e.acct, …, (state) => { state.paid = e.amount; });
// GET /projections/totals
openTotals(work).all(); // the rows of `work.caller.tenant`
```

```sql
-- the fold table: one row per (tenant, key)
"tenant_id" UUID NOT NULL,
PRIMARY KEY ("tenant_id", "acct_id")
```

A fold whose events are all shared (tenant-less) is **exempt**: no tenant column,
unscoped reads. Every other fold
is scoped, whoever raises its events: a tenant event raised by a shared
aggregate folds under the raiser's tenant. A query-time projection over a scoped fold
(`from Totals`) is refused (`loom.tenancy-projection-over-scoped-fold`).

A scoped fold may also take **shared events**. What they write is stored once for
every tenant, in a table of its own, and each read lays it beside the tenant's row
by key:

```ddd
projection StockBoard key: product {
  product: Catalogue.Product id
  units: int
  price: money
  on(e: Stocked) { units += e.units }              // a tenant event
  on(e: Catalogue.Priced) { price := e.price }     // a shared event
}
```

```sql
-- per tenant                               -- once
"stock_boards" (product, units, tenant_id)   "stock_board_shared" (product, price)
```

```ts
// node — host/projections.store.ts
const rows = await conn.select().from(schema.stockBoards).where(visible);
const found = await conn.select().from(schema.stockBoardShared).where(inArray(schema.stockBoardShared.product, rows.map((row) => row.product)));
return rows.map((row) => ({ ...start, ...shared.get(row.product), ...row }));
```

- A shared event is one write however many tenants there are, and a tenant whose row
  comes later sees the shared events raised before it.
- A key only a shared event has touched is no tenant's row, so no read shows it.
- A field is filled by tenant events or by shared ones, not both, and a handler
  reads only the fields of its own side (`loom.projection-shared-field`). Combine
  the two where you read the row.
- The two sides meet on the projection's key, so both events must name it.
- The frozen backends refuse such a fold (`loom.target-frozen-unsupported`).

The fact is `foldTenancyVerdict` / `foldTenancyFor`
(`src/ir/enrich/fold-tenancy.ts`); node (Drizzle and MikroORM), `dotnet` (EF
and Dapper), `python`, `java` and `elixir` render it.

## An event's tenant and shared data

In a tenant system an event carries a tenant — the tenant of the row it is raised
on, else the raiser's — when it carries `tenantOwned`: written
`event X is tenantOwned { … }`, or applied to every event of a
`has multitenancy` context. Every other event is **shared** (tenant-less): it
carries no tenant. The one fact is
`eventOrg` (`src/ir/util/tenant-stance.ts`): the fold's tenant column and the
realtime room an event is routed to both read it, and
`test/system/event-tenant-census.test.ts` refuses a reader that decides it again.

A shared aggregate or event — one that does not carry `tenantOwned` — is read
by every tenant. It holds no reference into tenant data
(`loom.tenancy-tenantless-ref`), since every tenant would see another tenant's row ids;
it may reference the registry and other shared data. A gate on shared data — a
`policy` read or write gate, a row rule, an operation's `requires` — reads the
token's `permissions`, never `currentUser.role` or `currentTenant`
(`loom.tenancy-tenantless-gate`): no tenant frames a request on a shared row, so the
caller's role in a tenant would admit or refuse them by whichever tenant the request
arrived in. The registry is exempt: each of its rows is a tenant, and the role
there is the caller's role in that row's tenant. Its create is not: it founds a
tenant, so no tenant exists yet to operate in, and where a membership aggregate makes
`currentUser.role` the caller's role in a tenant, none exists yet to hold a role
in. The create's gates, including a `write <Registry>` rule, read the token
(`currentUser.permissions`, and the role where it is a token claim). The same holds
for two other kinds of row that can have no tenant: the instances of a workflow
that some `create` starts from a tick or a shared event (its header read gate),
and the dead letters, once a durable channel carries a shared event or a
reaction runs tenant-less (`read DeadLetter` / `write DeadLetter`).

```ddd
policy { write Plan requires currentUser.permissions.contains(permissions.manage) }   // ok
policy { write Plan requires currentUser.role == admin }   // error: loom.tenancy-tenantless-gate
```

A context whose aggregates are all shared or the registry, and whose events are
all shared, is a shared context: `ddd parse` lists
the shared contexts after `OK`, and the reference OpenAPI document of a
deployable hosting one lists them under `x-shared-contexts`.

```ddd
aggregate Plan is optimisticallyConcurrent, has crud {                // shared: no tenantOwned
  code: string
  owner: Invoice id            // error: loom.tenancy-tenantless-ref
  operation note() { emit PlanNoted { plan: this.id } }
}
event PlanNoted is tenantOwned { plan: Plan id }   // a tenant event: the raiser's tenant
```

```json
{ "openapi": "3.1.0", "info": { … }, "x-shared-contexts": ["Catalog"], "paths": { … } }
```

### A tenant that cannot be entered

Two rules decide what becomes of an event's delivery when a tenant is closed:

- **An event raised in a closed tenant is dropped.** It is logged (`delivery_dropped`) and no listener gets it.
- **A delivery that is refused entry to a tenant parks.** A reaction's `with currentTenant = x` block refuses a tenant that is closed or has no registry row. The delivery to a closed tenant parks at once, one to a tenant with no registry row after its retries, and it is logged (`delivery_tenant_blocked`: tenant id, delivery id, event name).

A parked delivery that had a tenant keeps it. One that had none (its event is shared) becomes a tenant's dead letter only when `x` is **closed** and the reaction is that tenant's alone: its whole body is one `with currentTenant = <field of the event> { … }` block, and the tenant refused is the one that field names (not one a block or a command inside it entered). Otherwise it stays without a tenant, so a payload reaches only a tenant it was meant for.

### Erasing a person across tenants

`membership using` erases a person tenant by tenant: one shared event for each of the person's tenants, so each tenant's part succeeds or parks on its own. The request answers as soon as it is stored, so it says the erasure was accepted, not done: the erasure is complete only when no delivery of it is parked.

A closed tenant keeps its part parked as its dead letter, which nobody can see while it is closed. The part of a tenant with no registry row parks without a tenant and is listed to nobody in the app: it shows only in the log line, so that is where an operator looks. When the tenant is reopened its admins see the parked erasure in their dead-letter list and retry it; when it is purged, the purge job removes the person's rows with the rest. Plan the purge when you close a tenant, and before answering the person look for `delivery_tenant_blocked` with the erasure's event name (`<Member>EraseDue`).

### Parked deliveries with no tenant

A tenant's admins see their tenant's dead letters. A parked delivery with no tenant is in nobody's list, so a node app under a tenancy (drizzle) ships an operator job for them, run by whoever operates the deployment:

```bash
docker compose run --rm api node dist/dead-letters.js list
docker compose run --rm api node dist/dead-letters.js retry <id> --confirm
docker compose run --rm api node dist/dead-letters.js discard <id> --confirm
```

`list` prints one line per delivery: id, database, event, listener, attempts, age and the reason (a refused tenant is named there), never the payload. `retry` puts the delivery back for the relay; `discard` deletes it for good. Each change is logged (`parked_delivery_retried`, `parked_delivery_discarded`). The metric `outbox_parked_deliveries` counts every parked delivery, these included, so an alert on it tells an operator there is something to list.

## Reactors and timers — the system principal's tenant

An event reactor runs as the **system principal** ([D-REACTOR-SYSTEM-PRINCIPAL](decisions/D-REACTOR-SYSTEM-PRINCIPAL.md)), and filters and
stamps inside it use the **triggering event's tenant**: the system principal
takes the operating tenant of the request that raised the event (its home tenant, or
the tenant an admitted `x-tenant-context` switch named), so a reactor reads and
writes in exactly the tenant its event came from.
A `timerSource` tick has no originating request and therefore **no
tenant** — a tenant-owned read in a timer-driven reactor would match nothing —
so it must be explicitly cross-tenant: widen the read with `ignoring
tenantOwned` (`<Agg>.all(C) ignoring tenantOwned`, `<Agg>.getBy(…) ignoring
tenantOwned`), or `loom.timer-tenant-read` (error) refuses it.  Every read the body makes is judged: a
`let`, an `if let` source, a read in a called domain service. A read inside
`with currentTenant = … { … }` has that tenant as its tenant.

```ddd
criterion ByCode(c: string) of Job = this.code == c
workflow sweepRun {
  sweep: Sweep id
  create(t: SweepTick) by t.sweep {
    let js = Job.all(ByCode("x")) ignoring tenantOwned   // without `ignoring`: loom.timer-tenant-read
    for j in js { with currentTenant = j.tenant { send CloseJob { id: j.id } } }
  }
}
```

### Writing to a row inside a tenant block

A block writes the rows of the tenant it enters. Its gates ask the caller's role in
that tenant, so a tenant-owned row the block did not read or create itself must be of
that tenant too, whether it was read in the caller's own tenant, created there, or
read with `ignoring`. Otherwise the request answers 403, and nothing the body wrote is
kept (node). The block saves what it changes at its own end, in its tenant.

```ddd
let note = Note.get(cmd.note)                               // a note of the caller's tenant
with currentTenant = cmd.org { note.stamp(cmd.text) }       // 403 when `cmd.org` is another tenant
```

`ignoring tenantOwned` (and `ignoring *`) widens a read. It admits no write: a
row it answered is changed or removed only inside such a block, in any workflow or
handler body — timers and tenant-less listeners included (`loom.cross-tenant-write`).

Both rules follow the row, not the name of the read: through another `let`, an
`if let` or `match` over a local, a loop, and what a domain service reads or
gives back. Inside a block, a row from outside it that no name holds
(`Jobs.remove(js.first)`) is refused with the same code, since its tenant cannot be
checked; bind it first. A name bound in a block does not outlive it.

A block enters a tenant the registry holds and that is open. An id with no registry
row, and a [closed](#closing-a-tenant) tenant, answer 403 and nothing the body wrote is
kept, for every caller, the system included (node). The answer says only that the tenant
cannot be entered; the log says which it was (`org_unknown_denied`,
`org_closed_denied`). A row the same transaction has just written or removed counts. A
listener that names no tenant of the registry is retried and parked like any other that
fails. Only block entry asks this: a token may name a tenant the registry never held, and
such a caller works in their own empty tenant.

```ddd
with currentTenant = cmd.org { let note = Note.create(text: cmd.text) }   // 403 when `cmd.org` is no `Org`
```

```ts
// node, in inTenant, before the body runs
const state = await lookups().stateOf(work, target);
if (state !== "open") throw new ForbiddenError("Forbidden: the tenant cannot be entered");
```

A deployable that does not host the registry cannot ask it, so a block there is refused
(`loom.tenancy-registry-remote-unsupported`). Put its context in the deployable that hosts
the registry, or make the event `tenantOwned`: the listener then runs in the event's
tenant and needs no block.

The caller's membership role is read once when the request is admitted, and once at
each block; a change to the membership counts from the next request or block.

```ddd
let js = Job.all(ByCode("x")) ignoring tenantOwned
for j in js { j.close() }                                                     // refused
for j in js { with currentTenant = j.tenant { j.close() } }       // ok
```

```ts
// node, for a block that names a tenant other than `j.tenant`
if (String(j.tenant) !== String(cmd.tenant)) throw new ForbiddenError("Forbidden: …");
j.close();
await jobs.save(j);
```

An event that crosses the transactional outbox or a broker carries its
**origin** — `{tenant, causedBy}` — on the outbox row and as the envelope's
`tenantid` / `causedby` attributes, and the relay / consumer delivers it as
the system principal of that tenant, so a relay- or broker-fed reactor reads
and writes in the event's tenant too
([`channels.md` § Event origin](channels.md#event-origin--the-reactors-tenant-across-the-outbox-and-the-broker)).

```ts
// node — a listener starts from the origin the event carries
await reacting(on, raised, "Paid starts Bill", origin, (work) => billStartPaid(work, event));
```

## The registry — `is tenantRegistry`

The tenant registry is flat: a list of tenants with no hierarchy. The
`tenancy using <Registry>` block writes `is tenantRegistry` on the aggregate it
names — a built-in prelude capability (`src/macros/prelude.ts`, next to
`tenantOwned`) that adds no field. The block is the one way to mark the
registry: `is tenantRegistry` written by hand, on the registry or any other
aggregate, is refused (`loom.tenant-registry-authored`), and `unfold` leaves the
marker to the block. A registry
row is visible to its own tenant only, plus a registry rule an author writes (see
[the access reason](#the-access-reason-and-the-access-record)). Where the
tenancy binds a membership, a caller also reads (never writes) the row of every
tenant they hold an active membership in, from any operating tenant: the registry's read filter is
`this.id == <operating tenant> || exists Member as m where m.user ==
currentUser.id && m.tenant == this.id && m.status == active`, and that
`exists` looks past the membership's own tenant floor. The system principal
in a frame with no tenant (a timer tick, a reaction to a shared event) reads every
registry row: the self-scope also admits `currentUser.isSystem` with an empty
tenant. An app that
wants a hierarchy of tenants keeps an ordinary field on the registry; it has no
access meaning, and a parent tenant does not see its child tenants' rows.

```ddd
subdomain Accounts {
  tenancy using Organization
  context Tenants {
    aggregate Organization is optimisticallyConcurrent, has crud {     // the block marks it the registry
      name: string
    }
  }
}
```

Structural verification: a marker written by hand is refused
(`loom.tenant-registry-authored`).

## Several tenancies

A system may declare several tenancies, one per subdomain, each with a registry
of its own name (`loom.tenancy-registry-duplicate`). A context joins one by its
registry: `has multitenancy(Lab)`. The name may be left off only while the system
has one tenancy (`loom.tenancy-join-missing`).

```ddd
subdomain Clinics {
  tenancy using Clinic
  context ClinicDirectory has handlers { aggregate Clinic has crud { name: string } }
  context Visits has multitenancy(Clinic), handlers { aggregate Visit { patient: string } }
}
subdomain Labs {
  tenancy using Lab
  context LabDirectory has handlers { aggregate Lab has crud { name: string } }
  context Samples has multitenancy(Lab), handlers { aggregate Sample { code: string } }
}
subdomain Reference {                              // no tenancy: shared by both
  context Geo { aggregate Country { code: string } }
}
deployable clinics { … contexts: [ClinicDirectory, Visits]  tenant: user.clinicId }
deployable labs    { … contexts: [LabDirectory, Samples]    tenant: user.labId }
```

**Which tenancy a context belongs to.** The one it joins, else the one its own
subdomain declares, else none. A context that belongs to none is shared.

**What may not cross.** Each rule names both tenancies and the way out:

| Rule | Code |
| --- | --- |
| Contexts of two tenancies never refer to each other, and a shared context doesn't refer into a tenancy, not even to its registry. Move the declaration to a subdomain without a tenancy, or exchange it through an event or an api call of a shared context | `loom.tenancy-crossing` |
| A shared context doesn't read or set `currentTenant`: the id could name a row of either registry | `loom.tenancy-shared-tenant-context` |
| `is tenantOwned` needs a context that belongs to a tenancy | `loom.tenancy-owned-unjoined` |
| A tenancy's registry, membership and partnership live in that tenancy | `loom.tenancy-binding-elsewhere` |
| One deployable, gateway, ui or api serves one tenancy | `loom.tenancy-deployable-several` |
| A deployable that hosts only shared contexts serves no tenancy and takes no `tenant:` | `loom.tenancy-source-no-tenancy` |

An event published by a shared context may be listened to from every tenancy. Two
tenancies that read their tenant from one claim are refused
(`loom.tenancy-claim-shared`): a claim is typed by one registry, and a token of one
tenancy would name a tenant that the other's registry doesn't hold. Give each
tenancy a claim of its own, optional where a token may carry only one of them.

**Generated output.** Each deployable is generated from the system as its
tenancy sees it, so its project is the one a model with only that tenancy gives:

```ts
// clinics/platform/auth/middleware.ts
const homeTenant = String(claims.clinicId ?? "");
// labs/platform/auth/middleware.ts
const homeTenant = String(claims.labId ?? "");
```

The IR keeps the two apart by type: the declared system (`DeclaredSystemIR`) has
`tenancies` and no `tenancy`, and every reader of a tenant fact takes a view
(`SystemIR`, built by `src/ir/util/tenancy-view.ts`). Reading `tenancy` off the
declared system throws, for a caller the types don't reach. A frozen target refuses
several tenancies (`loom.target-frozen-unsupported`).

**Tests.** A `test e2e` block runs in the tenancy of the deployable it names, so
`in { tenant: … }` names a seed row of that tenancy's registry. A row of the other
one is an unknown tenant (`loom.tenancy-test-tenant-unknown`), and a block against a
deployable of shared contexts takes no tenant line
(`loom.tenancy-test-tenant-no-tenancy`):

```ddd
subdomain Clinics {
  tenancy using Clinic
  context ClinicDirectory has handlers {
    aggregate Clinic has crud { name: string }
    seed default raw { Clinic north { id: "00000000-0000-4000-8000-00000000c001", name: "North" } }
  }
}
subdomain Labs {
  tenancy using Lab
  context LabDirectory has handlers {
    aggregate Lab has crud { name: string }
    seed default raw { Lab delta { id: "00000000-0000-4000-8000-00000000ab01", name: "Delta" } }
  }
}
test e2e "a visit" against clinics { in { tenant: north }  let v = ClinicApi.createVisit(patient: "Eve") }
test e2e "a sample" against labs { in { tenant: delta }  let s = LabApi.createSample(code: "S-9") }
```
```ts
// e2e/Health.e2e.test.ts
it("a visit against clinics", async () => {
  const base = ENDPOINTS.clinics;
  __orgHeaders = { "x-tenant-context": "…c001" };
it("a sample against labs", async () => {
  const base = ENDPOINTS.labs;
  __orgHeaders = { "x-tenant-context": "…ab01" };
```

`advance` and `settle` act on every backend of the system, whichever one a block
names. `ddd conform` judges one deployable by its own tenancy's rules, and
`--suite` runs only the blocks against that deployable.
<!-- gate: `test/ir/several-tenancies.test.ts` -->

## Founding a tenant — `<Registry>Founded`

Where the tenancy binds a membership, the `tenancy using <Registry>` block
writes the founding beside the registry: `published event <Registry>Founded
{ tenant: <Registry> id, owner: string? }` (`owner` is `sensitive(pii)` when the
subdomain's catalogue declares `pii`), and an input-only `owner` parameter on
the registry's canonical create, which raises the event. The registry's context
holds no tenant data, so the event carries no tenant. `owner` is the founder's
e-mail: the create request takes it, the event carries it, and the registry row
does not store it. A blank `owner` is refused (422 on `owner`) and founds nothing; any other value is invited as written, an admin's later invites needing the shape of an e-mail address. A tenant created with no owner, such as a seeded one, raises
the event with none. `unfold` shows the event and the parameter. A declared
event of that name, or a create that already takes `owner`, is the author's and
is kept.

```ddd
subdomain Core {
  tenancy using Org { membership using Member(manage: membersManage, profileReaders: Readers) }
  sensitivity { pii }
  context People has handlers {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    // unfold:
    //   aggregate Org has crud {
    //     name: string
    //     create(name: string, owner: string?) { emit OrgFounded { tenant: id, owner: owner } }
    //   }
    //   published event OrgFounded { tenant: Org id, owner: string? sensitive(pii) }
  }
}
```

```ts
// node: people/tenant.ts
static create(input: { name: string; owner?: string | null }): Org {
  const inst = new Org({ id: Ids.newOrgId(), name: input.name, rowVersion: 1 });
  inst._createBody(input.owner ?? null);
  return inst;
}
// people-api/tenant.schemas.ts
export const CreateOrgRequest = z.object({ name: z.string()…, owner: z.string().nullish() });
```

A create parameter that names no field is input only whenever the create's body
reads it ([`06-behavior-and-statements.md`](language-reference/06-behavior-and-statements.md));
the frozen targets refuse it (`loom.target-frozen-unsupported`).

## Closing a tenant

A registry that is `softDeletable` can be closed: soft-deleting a tenant's registry
row closes the tenant. It is the capability's `isDeleted` flag and its filter that
count, so a registry declaring the same two by hand can be closed too. Without
them a tenant has no closed state, and nothing is checked.

```ddd
subdomain Core {
  tenancy using Organization
  context Accounts has handlers {
    aggregate Organization is softDeletable, optimisticallyConcurrent has crud(updateOnly: true), softDelete {
      name: string
      create(name: string) { name := name }
    }
  }
}
```

- **Entry.** Every entry into a closed tenant answers 403 from the next request on,
  whichever way the tenant is named: the token claim, `x-tenant-context` (by a member or
  through the registry rung), a header or path source, the live stream, or a
  `with currentTenant = x` block. The request is refused before its
  handler runs and leaves no access record; `org_closed_denied` is logged. An event
  raised in a closed tenant from another one is refused too, as it is when the two
  tenants are not partners.
- **Routes that enter no tenant** stay open to a caller whose own tenant is closed: the
  session probe `GET /api/auth/me`, founding a tenant, and the caller's own
  memberships. That caller may still switch into another tenant that admits them.
- **Delivery.** An event raised in the tenant and not yet delivered is dropped: no
  listener, fold, live stream or channel gets it. The outbox row is settled, not
  retried or parked, `delivery_dropped` is logged and `deliveries_dropped_total`
  counts it. This includes a tenant event raised by the closing operation itself. To
  react to a closing, raise a shared event (one that is not `tenantOwned`): it
  carries no tenant and is delivered.
- **Reopening.** `restore` opens the tenant again, for a caller who may write its
  registry row: one the registry's write rung admits
  (`allow write crossTenant on Org when …`). A caller of the closed tenant is
  refused with 403 like on every route, and one of another tenant gets 404. Without
  such a rung an operator clears `is_deleted` in the database. The tenant admits its
  callers again at once.
- **A hard delete does not close a tenant.** `has crud` emits a `DELETE` that removes
  the registry row, and a tenant with no row is not closed. Declare the registry
  `has crud(updateOnly: true)`.
- **Where.** The deployable that hosts the registry answers whether a tenant is
  closed. A listener-only deployable that hosts tenant data without a `softDeletable`
  registry is refused too (`loom.tenancy-registry-remote-unsupported`): it could not see
  the closing. Closing renders on `platform: node` and is refused on frozen targets
  (`loom.target-frozen-unsupported`).

```ts
// platform/orgs.store.ts (generated): the one read of the fact
async stateOf(org: string): Promise<"open" | "closed" | "unknown"> {
  if (!ORG_ID.test(org)) return "unknown";
  const [row] = (await conn.execute(sql`select "is_deleted" as "closed" from "accounts"."tenants" where "id" = ${org} limit 1`)).rows as unknown as { closed: boolean }[];
  if (row === undefined) return "unknown";
  return row.closed ? "closed" : "open";
}

// platform/auth/middleware.ts: asked once the request's tenant is known
if (!ORGLESS_ENTRY_ROUTES.has(route) && (await orgIsClosed(operatingTenant))) {
  return orgClosedForbidden(c, operatingTenant);
}
```

### Purging a closed tenant

Closing keeps the tenant's data. Removing it for good is an operator job in the
deployable's image, not a route:

```bash
# counts what would go, and deletes nothing
docker compose run --rm api node dist/purge-tenant.js <tenant id>
# deletes it
docker compose run --rm api node dist/purge-tenant.js <tenant id> --confirm
```

```sql
-- platform/purge.store.ts (generated), the statement it runs, shortened: one per database
WITH d0 AS (DELETE FROM "billing"."invoices" WHERE "tenant_id" = $1::uuid RETURNING 1),
d1 AS (DELETE FROM "billing"."line" WHERE "tenant_id" = $1::uuid RETURNING 1)
SELECT …
```

It refuses a tenant that is not closed, and runs as the role that owns the tables
(`MIGRATOR_DATABASE_URL`). There is no waiting period: closing and purging are
two decisions, and the time between them is the operator's.

| Data | What the purge does |
| --- | --- |
| Tenant-owned rows and their parts, event streams, the tenant's folds and workflow instances, memberships, partner links and shares the tenant holds | Deleted, in every database of the deployable |
| The tenant's delivery rows, dead letters included | Deleted |
| The lineage of its `provenanced` fields ([`provenance.md`](provenance.md#how-long-lineage-is-kept)) | Deleted |
| Uploaded files those rows hold, and the tenant's uploads no row holds | Deleted, unless a row that stays holds the file too |
| By-id answers in a [cache](resources.md#the-by-id-read-cache--kind-cache) | Not touched: nobody is admitted to the closed tenant to read one, and each goes at its ttl |
| Audit entries and access records | Kept: only the [audit retention](boundaries.md#retention-and-offboarding) removes them, by age |
| The registry row | Kept: it says the tenant is closed |
| Another tenant's rows and shared data, also where they name the tenant (a partner link, a share that points to it, the address of a file it uploaded) | Kept, and counted in the output |
| An entry of another tenant's list (`peers: Doc id[]`) that names a row of the tenant | Deleted with that row, and counted under its table |
| A row of another tenant, or of shared data, whose field refers to a row of the tenant (`doc: Doc id`) | Kept, and it stops the purge |

The job logs one `tenant_purged` line per database (`tenant_purge_planned`
without `--confirm`):

```json
{"event":"tenant_purged","tenant_context":"…","database":"d",
 "rows":[{"table":"billing.invoices","rows":12}],"files":3,"files_kept":0,
 "kept":[{"table":"billing.audit_entries","rows":40},{"table":"orgs.orgs","rows":1}],
 "unattributed":[{"table":"billing.provenance_records","rows":2}],
 "not_covered":["queue 'jobs': messages not yet read","database backups, database logs and application logs"]}
```

- `kept` counts, by table, the rows that are left and still name the tenant's id.
- `unattributed` counts lineage rows, of any tenant, from before they named one.
- `not_covered` names the places this deployable has that the job does not reach:
  uploads from before they were recorded, queues, brokers, sent mail, a redis cache, request-key
  answers, the databases of other deployables, and backups and logs.
- In each database the rows go in one statement, all or none.
- A row outside the tenant whose field refers to one of its rows stops the purge before a
  row goes from any database. The job names the tables, how many rows there are and whose;
  the plan lists the same under `blocked_by`:

  ```text
  tenant b0… cannot be purged: rows outside it refer to its rows.  Nothing was deleted.
    work.pins.doc_id -> work.docs: 1 row(s) of tenant a0…
  ```
- A run that stops halfway is finished by running it again. The files go last,
  before the commit, so until then the rows still name every one of them.
- A request that was already running when the tenant was closed may still write a
  row. Running the job a second time shows whether anything is left.

## Searching the registry — `Search<Registries>`

Where the tenancy binds a membership, the block also writes the registry's
search: a `query` record, a criterion and a paged query handler. A tenant
switcher ([`OrgSwitch`](language-reference/15-ui-pages-structure.md#the-tenant-switcher))
reads it beside the caller's memberships, so its support section is a
search box rather than the whole list. `q` matches a substring of any of the
registry's own required `string` fields, ignoring case, and an absent `q`
matches every row. The read runs under the registry's read rules, so a caller
pages only through the tenants it may read. `has routes` mounts it at
`GET /<registries>/search`, ahead of the registry's `/{id}` read, unless the
api routes that slot or the handler itself. A registry with no required `string` field gets no search. A
context member already named `Search<Registries>` or `Search<Registries>Match`
is the author's, and nothing is written.

```ddd
context People has handlers {
  aggregate Org is optimisticallyConcurrent, has crud { name: string }
  // unfold:
  //   query SearchOrgs { q: string? }
  //   criterion SearchOrgsMatch(q: string) of Org = this.name.toLower().contains(q.toLower())
  //   queryHandler SearchOrgs(query: SearchOrgs): Org paged requires not currentUser.isSystem {
  //     let result = Org.all(SearchOrgsMatch(query.q ?? ""))
  //     return result
  //   }
}
api PeopleApi has routes(of: Core)
// unfold: route GET "/tenants/search" send People.SearchOrgs
```

```ts
// node: people/tenant.repository.ts — the match ANDs with the registry's read scope
const searchOrgsMatchCriterion = (q: string) => sql`strpos(${sql`lower(${schema.tenants.name})`}, ${q.toLowerCase()}) > 0`;
const tenantRows = await conn.select().from(schema.tenants)
  .where(and(searchOrgsMatchCriterion(q), tenantScope({ by: this.#work.caller }))).orderBy(orderBy, asc(schema.tenants.id)).limit(pageSize).offset(offset);
```

## Partnership between tenants

Two tenants are partners when each holds a row of the partnership aggregate
naming the other: acme's row `{ other: globex }` and globex's row
`{ other: acme }`. The author declares the aggregate, tenant-owned, and binds
it with a `partnership using` entry in the tenancy block; the entry adds the
link field, the gated create and destroy, the events and the admin's link and
unlink ([`17-auth.md`](language-reference/17-auth.md#partnership-between-tenants--partnership-using)).
The rows are plain tenant-owned rows, so each tenant reads its own partners
through the ordinary tenant floor. The tenants are partners only while both rows
exist.

```ddd
subdomain Ops {
  permissions { orgsLink }
  tenancy using Org { partnership using Partner(manage: orgsLink) }
  context Directory {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Partner is tenantOwned, optimisticallyConcurrent { note: string? }
    seed default raw {
      Org { id: "…acme", name: "Acme" }
      Org { id: "…initech", name: "Initech" }
      Partner { tenant: "…acme", other: "…initech" }
      Partner { tenant: "…initech", other: "…acme" }
    }
  }
}
```

- **Linking.** `LinkPartner { a, b }` writes both rows in one transaction,
  each inside `with currentTenant = … { }`, so there is never half
  a partnership. Each row's create raises `PartnerLinked`. A seed writes both
  rows as `raw` rows.
- **Unlinking.** `UnlinkPartner { a, b }` deletes both rows in one
  transaction and raises `PartnerUnlinked` for each.
- **Who.** Only a caller whose token holds `P` writes or deletes a partner
  row; the gate is on `Partner`'s own `create` and `destroy`, so every path
  that writes one is gated (403). A partnership is made by a system admin or a
  seed; a tenant cannot make itself another's partner.
- **The author's fields.** The author may add fields to `Partner`; they are
  optional or defaulted, because a link writes `other` only.
- The entry is the only way to apply the partnership surface: a hand-written
  `partnership(…)` is `loom.partnership-not-bound`, the bound aggregate is
  `tenantOwned` (`loom.partnership-not-tenant-owned`), and the system declares
  a tenancy (`loom.partnership-no-tenancy`).

### Events between partner tenants

An `emit` inside `with currentTenant = x { … }` raises its event in tenant `x` on behalf
of the tenant the acting person belongs to. For a request or a reaction that is the tenant
it began in, however many blocks lie between; inside `with currentUser = cause { … }` it is
the tenant the cause worked in, when the cause is known. An aggregate operation's own
block follows the same rule. When that tenant is not `x`, the emit crosses tenants, and it
passes only while the two are partners: `x` holds a partner row naming the sending tenant,
as the rows stand inside the emitting transaction. Otherwise it is refused (403) and the
body's work rolls back. An entry that began in no tenant (a timer tick, a reaction to a
shared event) sends from no tenant, so no partner row is asked for, also as a service principal; no
person goes along then, except into the tenant they worked in. A tenant that is
closed, or has no registry row, takes no event from another tenant or from
none, whoever sends it. A tenancy with no
`partnership using` entry has no partner rows, so there such an emit is an error
(`loom.cross-tenant-emit-unpartnered`).

The event keeps the tenant it was raised in: its delivery row, its reactions and
its channel envelope run in `x`, although the block has closed by the time the
body's events are recorded and dispatched.

A delivery between tenants carries only the system and the sending tenant. The
sending user stays behind: the event reaches `x` with no `causedBy` and no copy
of the raiser, so its reaction's save is stamped by the system id, the copy of
the reaction's principal names the sending tenant as `homeTenant` with `causedBy`
null, and `with currentUser = cause { … }` there has no cause, as on a timer
tick. The sending side's `cross_org_emit` audit line keeps `causedBy`. An event
raised on a row of another tenant (a write through a share) is delivered the same
way.

```ddd
event Pinged { text: string }
command Ping { to: Org id, text: string }
commandHandler PingHandler(cmd: Ping): int {
  with currentTenant = cmd.to {
    emit Pinged { text: cmd.text }     // 403 unless `cmd.to` is a partner of the caller's tenant
  }
  return 1
}
workflow Notify {
  on(e: Pinged) { send CreateNotice { text: e.text } }   // runs in `cmd.to`
}
```

The partnership's own `PartnerLinked` and `PartnerUnlinked` events are exempt:
they record the link itself, raised by an admin who holds the link
permission, and an unlink raises its notice after the rows that related the
tenants are gone.

An aggregate `operation` raises an event in another tenant the same way. There
the block holds only `emit` statements (`loom.with-operation`): an operation
reads and writes its own row, so raising events in the named tenant is all the
block does. Each event carries the tenant it is raised in and the tenant it
is sent from, and the operation's save makes the partner check on its own
transaction: between tenants that are not partners the save is refused (403) and
writes nothing, the operation's own change included. The save dispatches each
admitted event in the tenant it was raised in.

```ddd
aggregate Bulletin is tenantOwned, optimisticallyConcurrent has crud {
  text: string
  operation tell(partner: Org id) {
    with currentTenant = partner {
      emit Told { text: text }        // the save refuses it unless `partner` is a partner tenant
    }
  }
}
```

```ts
// directory/bulletin.ts
public tell(partner: Ids.OrgId): void {
  this._events.push(raisedInto<Events.DomainEvent>(partner, { type: "Told", text: this._text }));
  this._assertInvariants();
}

// directory/bulletin.repository.ts, inside save()'s transaction
for (const event of pendingEvents) if (!(await maySend(work, event as { type: string }))) throw new ForbiddenError(`Forbidden: ${(event as { type: string }).type} crosses to a tenant that is not a partner of the sending tenant`);
// … then each is stored or dispatched with the origin it was raised with
await work.raise(raisedBy(work.caller, pendingEvents, aggregate.tenant));
```

The save is the relational one: an operation on an event-sourced aggregate
(its events are its own stream's), on an aggregate saved as a document or as
embedded rows, or behind `persistence: mikroorm` does not raise events in
another tenant (`loom.with-operation`); raise the event from a workflow or
handler there.

Every admitted event between two tenants writes a `cross_org_emit` audit line
naming the event type and the two tenants, beside the `tenant-override` line the
block's entry writes:

```json
{ "event": "cross_org_emit", "event_type": "Told", "from": "<acme>", "to": "<initech>", "causedBy": "ann" }
```

A block whose body is only emits that cross tenants does not warn as an override
(`loom.with-tenant-override`): it reads and writes nothing in the named tenant, and
the partner check governs each emit. A block that does anything else, or
nothing, still warns.

### Sharing between partner tenants

`has sharing(partners: Partner)` lets a row be shared with a tenant that is a
partner of the sharer's tenant, where `Partner` is the aggregate the tenancy
block's `partnership using` entry binds. A plain `has sharing` shares with people
of the row's tenant only: its share has no grantee kind and no tenant, and a person
share counts only while the grantee operates in the row's tenant.
With `tenantMembership`, a person grantee must be an active member of the
sharing tenant, or the share is refused (403).

```ddd
subdomain Ops {
  permissions { orgsLink }
  tenancy using Org { partnership using Partner(manage: orgsLink) }
  context Directory {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Partner is tenantOwned, optimisticallyConcurrent { }
    aggregate Doc is tenantOwned, optimisticallyConcurrent, has sharing(partners: Partner), crud { title: string }
    policy { allow share on Doc when currentUser.role == manager }
  }
}
```

- **A tenant grantee must be a partner.** The share's `create` requires
  `granteeKind != ShareGranteeKind.Partner or exists Partner as l where l.other == partner`:
  the sharer's tenant holds a partner row naming the grantee, or the share is
  refused (403).
- **A tenant share counts only while the tenants are partners.** `DocGranteeIsMe`
  adds `exists Partner as l where l.other == s.tenant` to its tenant arm: the
  reader's tenant holds a partner row naming the sharer's tenant. After an unlink,
  the grantee no longer reads or writes the row. The share row stays on
  record, and it counts again once the tenants are partners again.
- Each check reads the operating tenant's own partner row through the tenant
  floor. A link and an unlink always write both rows, so the two sides agree.
- `partners:` naming an aggregate no `partnership using` entry binds is
  `loom.share-partners-not-partnership`.

## The `policy {}` block — levels, row rules and `deny`

A `policy {}` context member sets, per tenant-owned aggregate, what the caller
may read and write. Visibility composes per aggregate and per access (D-SHARING):

```text
scope = Base ∧ ((Reach ∧ Floor) ∨ Rungs ∨ Shares ∨ (Reach ∧ CrossTenantRules)) ∧ ¬Deny
Reach = the union of the levels whose `when` admits the caller, else `local`
```

- **`local`** — the caller's operating tenant, `tenant_id = currentTenant`:
  the reach of an aggregate no level rule names.
- **`own`** — the rows of the caller's tenant the caller created: `local` AND
  `createdBy = currentUser.id`. It needs a creator column — `is attributed`.
- **`allow <level> on X [as x] [when <cond>] [where <predicate>]`** gives the
  callers `<cond>` admits that level, narrowed to the rows `<predicate>`
  admits. `<cond>` is decided per caller before the query: it compares
  `currentUser` claims with each other, literals or enum values. Once an
  aggregate has level rules, a caller no `when` admits reaches nothing.
- **`allow [read|write] on X as x where <predicate>`** — a **share** — shows the
  rows its predicate admits whatever the caller's reach. The predicate is
  compiled into the query and must go through a share record (below).
- **`allow [write] on <Registry> when <cond>`** — the **registry rung** — lets
  the callers `<cond>` admits read (with `write`, change) every tenant's
  registry row, and so switch into any tenant. `<cond>` may also ask for a
  permission (`currentUser.permissions.contains(support)`), which only a rung
  takes: a caller has no role in a tenant they are no member of, so a support rule
  in a system with a `membership` entry asks what their token permits. Their arm of the registry's reach
  stands without its self-scope. `when` is required
  (`loom.cross-tenant-rung-ungated`): the rung names its callers. It only
  widens — every other caller keeps its own tenant's row. It is valid on the
  `is tenantRegistry` aggregate only: on tenant data or a projection it is
  `loom.policy-rung-not-registry`.
- **`deny`** removes access and always wins.

Across tenants, access widens in two ways only: a share record, and the registry
rung. There is no rule that opens another tenant's tenant data by a field of the
row or by the caller's role (`allow read on Invoice as i where i.sharedWith ==
…` is `loom.policy-cross-tenant-unanchored`), and the word `crossTenant` after
`allow` is `loom.removed-cross-tenant`. A caller admitted by the rung enters
the other tenant (the switch below) and acts there under that tenant's floor; a
handler that must read every tenant's rows at once says so in code, behind a
permission:

```ddd
aggregate Org is optimisticallyConcurrent, has crud { name: string }

criterion Any of Customer = this.name != ""
query EveryOrgCustomers { }
queryHandler EveryOrgCustomers(q: EveryOrgCustomers): Customer[] requires currentUser.permissions.contains(support) {
  let xs = Customer.all(Any()) ignoring tenantOwned
  return xs
}

policy {
  allow on Org when currentUser.permissions.contains(support)         // support reads every tenant's row
  allow write on Org when currentUser.permissions.contains(support)   // …and renames one
}
```

Generated (node, the registry's read scope):

```ts
or(eq(schema.tenants.id, userOf(this.#work.caller).tenantId),
   ((userOf(this.#work.caller).permissions ?? []).includes("ops.support") ? sql`true` : sql`false`))
```

The rung is rendered on `platform: node`; the frozen backends refuse it
(`loom.target-frozen-unsupported`).

```ddd
context Books {
  aggregate Memo is tenantOwned, optimisticallyConcurrent has crud { label: string }
  aggregate Note is tenantOwned, optimisticallyConcurrent has crud { label: string  hits: int }
  // …
  policy {
    allow local on Memo       // the floor, spelled out
    deny write on Note        // readable, never mutated
  }
}
```

| Rule | Effect |
|---|---|
| no rule / `allow local on X` | the tenant floor: `X` rows of the caller's own tenant, read and write. |
| `allow own on X [when …]` | the callers `when` admits read only the `X` rows they created in their tenant. |
| `allow local on X as x when … where …` | the callers `when` admits read the tenant's `X` rows the predicate admits. |
| `allow write own on X [when …]` | the same for mutations. |
| `allow [read] on X as x where …` | a share: the rows the predicate admits are readable too. |
| `allow write on X as x where …` | a write share: the rows the predicate admits are writable too, when they are also readable. |
| `allow [write] on <Registry> when …` | the callers `when` admits read (write) every tenant's registry row, and may switch into any tenant; every other caller keeps its own tenant's row. |
| `deny write on X` | `X` stays readable; every mutation (update, delete, operation) answers the op route's 404. |
| `deny on X` | no read and no write of `X` at all. |

`own` and `local` rules work on an aggregate with no tenant too, where the floor
is every row: see [rules without a tenant](auth.md#rules-without-a-tenant).

A read rule never widens the write scope: every mutation loads its row through
the read scope AND the write scope, so a shared row stays read-only until a
write rule admits it.

**Row rules.** `x` binds the candidate row. Relations are predicates: a field
of the row, an `exists <Aggregate> as s where …` over another aggregate of the
context (its own read scope applies inside the subquery), or a named policy
function called on the row or on an `X id`, inlined into the predicate.

**Share records.** A share opens rows of other tenants, so its predicate must
prove, from the rule itself, that each row it opens was granted by that row's
own tenant to this caller. Each alternative holds an `exists S as s where …`
whose `S` is a share record:

- **tied to the row's tenant** — `s.tenant == x.tenant` is a conjunct, so a
  grant written in another tenant (a grantee's own re-share included) opens nothing;
- **addressed to the caller** — a conjunct compares a column of `s` with
  `currentUser` or `currentTenant`;
- **written only by its tenant** — `S` is `tenantOwned` and no rule widens who may
  write it.

A rule on `S` itself that names the caller lets a grantee read its grants. When a
share grants write, every `create` of its record requires write access to the
shared row, so a read grantee cannot write itself a write share:

```ddd
context Catalog has handlers {
  aggregate Category is tenantOwned, optimisticallyConcurrent has crud { name: string }
  aggregate CategoryShare is tenantOwned, optimisticallyConcurrent has crud(updateOnly: true) {
    category: Category id
    grantee: string
    write: bool
    create(category: Category id, grantee: string, write: bool) requires exists Category for write as c where c.id == category {
      category := category
      grantee := grantee
      write := write
    }
    destroy { }
  }
  aggregate Product is tenantOwned, optimisticallyConcurrent has crud { name: string  category: Category id }
  aggregate Note is tenantOwned, timestamped, attributed, optimisticallyConcurrent has crud { body: string }

  policy GranteeIsMe(s: CategoryShare): bool = s.grantee == currentUser.tenantId
  policy SharedWithMe(p: Product): bool =
    exists CategoryShare as s where s.category == p.category and s.tenant == p.tenant and GranteeIsMe(s)

  policy {
    allow read on CategoryShare as s where GranteeIsMe(s)
    allow on Category as c where exists CategoryShare as s where s.category == c.id and s.tenant == c.tenant and s.grantee == currentUser.tenantId
    allow write on Category as c where exists CategoryShare as s where s.category == c.id and s.tenant == c.tenant and s.grantee == currentUser.tenantId and s.write
    allow on Product as p where SharedWithMe(p)   // products follow their category
    allow local on Note when currentUser.role == manager
    allow own on Note when currentUser.role == clerk
    allow local on Note as n when currentUser.role == reviewer where n.body != "draft"
  }
}
```

On node the read scope has two parts. The first is the tenant floor, with the
row rules that open rows of another tenant beside it; `ignoring tenantOwned`
drops this part. The second is the caller's reach, the `allow … on` rules that
name levels and roles; no `ignoring` drops it, `ignoring *` included. So a
`clerk` who reads across tenants gets the notes they created, in every tenant,
and a caller no rule admits gets none. The system principal (a listener, a
timer) has no role: its reach is every row, and only the floor bounds it, to
the tenant of the event it handles. The frozen backends keep both parts in one
filter, which `ignoring tenantOwned` drops whole.

```ts
// <ctx>/read-scopes.ts
export function productScope(use: ReadBy): SQL | undefined {
  return and(
    drops(use, "tenantOwned") ? undefined : or(eq(schema.products.tenant, whose(use).operatingTenant), sql`exists (select 1 from ${schema.categoryShares} where ${and(and(and(eq(schema.categoryShares.category, schema.products.category), eq(schema.categoryShares.tenant, schema.products.tenant)), eq(schema.categoryShares.grantee, whose(use).tenantId)), or(eq(schema.categoryShares.tenant, whose(use).operatingTenant), eq(schema.categoryShares.grantee, whose(use).tenantId)))})`),
  );
}

export function noteScope(use: ReadBy): SQL | undefined {
  return and(
    drops(use, "tenantOwned") ? undefined : eq(schema.notes.tenant, whose(use).operatingTenant),
    or((whose(use).isSystem === true ? sql`true` : sql`false`), or(or(or((whose(use).role === "manager" ? sql`true` : sql`false`), (whose(use).role === "agent" ? sql`true` : sql`false`)), and((whose(use).role === "clerk" ? sql`true` : sql`false`), eq(schema.notes.createdBy, whose(use).id))), and((whose(use).role === "reviewer" ? sql`true` : sql`false`), ne(schema.notes.body, "draft")))),
  );
}
```

The `CategoryShare` arm inside the `EXISTS` is that aggregate's own read scope —
its floor OR its `GranteeIsMe` row rule — so a grantee in another tenant finds the
share rows addressed to it, and nothing else.

The read scope rides the same per-backend query seam as the floor (Drizzle
`.where`, EF `HasQueryFilter`, the SQLAlchemy `with_loader_criteria` hook, the
JPA `@Filter`, Ecto `prepare_query`). On node, `deny write on Note` keeps the
floor on reads and makes the mutation load find nothing:

```ts
// <ctx>/read-scopes.ts — reads: the floor
export function noteScope(use: ReadBy): SQL | undefined {
  return and(
    drops(use, "tenantOwned") ? undefined : eq(schema.notes.tenant, whose(use).operatingTenant),
  );
}

// <context>/note.repository.ts — the load every mutation runs first
async getById(id: Ids.NoteId): Promise<Note> {
  const inScope = await conn.select({ id: schema.notes.id }).from(schema.notes).where(and(eq(schema.notes.id, id), and(isNull(schema.notes.id), isNotNull(schema.notes.id)))).limit(1);
  if (inScope.length === 0) throw new AggregateNotFoundError(`Note ${id} not found`);
  …
}
```

A workflow that mutates every row a criterion read returns fails whole when one
row lies outside the caller's write scope: the op route's 404, and the
transaction rolls back.

**Reach beyond the own tenant is an explicit act**: a share or the registry rung
(D-SHARING).
The ladder's levels are `local` and `own`.

**Validation (fail closed).** The target must be a tenant-owned aggregate in
the same context (`loom.policy-unknown-aggregate`,
`loom.policy-target-not-tenant-owned`) outside an inheritance hierarchy
(`loom.policy-scope-inheritance-unsupported`); one level rule per aggregate and
`when` condition (`loom.policy-duplicate-target`). A row predicate must be
queryable and read the row (`loom.policy-row-not-queryable`); a share goes
through a share record (`loom.policy-cross-tenant-unanchored`); a rung names
the registry (`loom.policy-rung-not-registry`); a write share's
record requires write on the shared row to be created
(`loom.share-create-ungated`); a `when` reads the
caller only (`loom.policy-when-not-caller-only`); `own` needs a `createdBy`
column (`loom.policy-own-no-creator`); read scopes that reach each other
through `exists` are refused (`loom.policy-row-cycle`); and a policy function
that calls itself is `loom.policy-fn-cycle`.

## Tenant-less bodies

An event that carries `tenantOwned` (written `event X is tenantOwned`, or
applied by its context's `has multitenancy`) is a **tenant event**: it carries
the tenant of the row it is raised on, else the raiser's. Every other event is
**shared** (tenant-less): it carries no tenant, and is raised only by its timer, a
shared aggregate (an operation, or an observer of it), or a reaction to another
shared event, a timer's tick included. Every other body is refused, and so is an `emit`
inside a `with currentTenant` block, which works for one tenant
(`loom.cross-tenant-event-raised`). A context that belongs to no tenancy, in a system with
[several](#several-tenancies), has shared events only: a handler there calls an operation of a
shared aggregate, which raises the event. On node a hand-written (`extern`) body follows the
same rule: the events its handler or operation may not raise are left out of the type of
`ctx.emit` and `_raiseEvent`, and one that got past the types is refused when it is raised or, at
the latest, when the save takes it off the aggregate
([Externs](extern.md#extern-application-layer-handlers-commandhandler--queryhandler)). A timer fires with no tenant, so its tick is
always shared (`loom.timer-event-tenant`). A ui may listen to a shared event: its
channel is `delivery: broadcast`, so one message reaches every signed-in
browser, whichever tenant it operates in. The event must be `published` and carry
no masked field, since no caller's mask applies to a broadcast
(`loom.cross-tenant-event-ui`).

**What a shared event carries is the author's to judge.** A listener with no tenant
reads every row of the tenant registry with no `ignoring` and no warning, and tenant
rows with `ignoring tenantOwned` (a warning, `loom.tenancy-filter-bypass`). The
compiler does not check whether a value read there goes into the shared event it
raises. The check looks at where the event is raised; what you put into shared
state or a shared aggregate is yours to decide. Every listener of that event gets it, and with a ui listening every signed-in
browser of every tenant. So put in a shared event only what every tenant may know: a
time, a count over all tenants, the id of a shared row. The name of a tenant, or any
other field of its registry row, is not such a value. Work for one tenant belongs in
`with currentTenant = o.id { … }`, with a tenant event.

A reaction to a timer tick or a shared event is **tenant-less**: it runs
as the system principal with no tenant, whichever tenant raised the event (its
frame, the outbox row and the channel envelope all carry no tenant). It reads
every registry row, and every tenant's rows under `ignoring tenantOwned`, and does
tenant work — creates a tenant-owned row,
raises a tenant event, sends a command — only inside a tenant scope block
(`loom.tenantless-tenant-work`). A command whose handler touches shared data
only, and raises shared events only, does no tenant work, so it may be sent
without one:

```ddd
event PlanRepriced { plan: Plan id }            // shared: carries no tenant
workflow remind {
  plan: Plan id
  create(e: PlanRepriced) by e.plan {
    let owing = Invoice.all(Owing) ignoring tenantOwned
    for o in owing {
      with currentTenant = o.tenant { send CreateReminder { invoice: o.number, note: "repriced" } }
    }
  }
}
```

Inside `with currentTenant = o.tenant { … }` the body runs in `o`'s tenant — `o.id` for a registry row, `o.tenant` for a tenant-owned row — and what it creates or changes is saved at the block's end, in that tenant. A tenant-less body already runs as the system principal, so the block gives it a tenant and audits the entry. On node:

```ts
await inTenant(work, o.tenant, { site: "Billing:1584" }, async (work) => {
  await dispatchCreateReminder(work, { invoice: o.number, note: "repriced" });
});
```

### A job for every tenant

A tenant-less body loops over the tenants themselves with `for o in <Registry>.all()`
and enters each one:

```ddd
workflow Nightly {
  on(t: NightTick) {
    for o in Org.all() {
      with currentTenant = o.id { send Ledger.CloseDay { day: t.at } }
    }
  }
}
```

On node:

```ts
for await (const o of everyTenant(work)) {
  await inTenant(work, o.id, { site: "Directory:2000" }, async (work) => {
    await dispatchCloseDay(work, { day: t.at });
  });
}
```

- The platform reads the ids, page by page, and skips a [closed
  tenant](#closing-a-tenant). No repository answers the loop, so no policy on the
  registry applies to it, and the registry may sit in another context of the same
  deployable.
- `o` has its `id` and nothing else (`loom.tenant-loop-field`). Load the row
  inside the block when the job needs more.
- The loop runs only in a body that has no tenant (`loom.tenant-loop-placement`).
  A request works in its caller's tenant, so it cannot list the others.
- The reaction is one transaction: when one tenant's work fails, no tenant's
  work is kept.

To let each tenant succeed or fail on its own, raise an event in the block and do
the work in its listener, which runs once per tenant, in that tenant and in a
transaction of its own:

```ddd
event DayOver is tenantOwned { day: datetime }
channel Days { carries: DayOver  delivery: queue  retention: work }

workflow nightly {
  on(t: NightTick) {
    for o in Org.all() {
      with currentTenant = o.id { emit DayOver { day: t.at } }
    }
  }
}
workflow closeOne {
  on(d: DayOver) { send Ledger.CloseDay { day: d.day } }
}
```

```ts
// night/nightly.workflow.ts
for await (const o of everyTenant(work)) {
  await inTenant(work, o.id, { site: "Night:1406" }, async (work) => {
    …
    workflowEvents.push(raisedIn<Events.DomainEvent>(work, { type: "DayOver", day: t.at }));
  });
}
```

The event is `is tenantOwned`: it carries the tenant of the block it was raised in,
and the listener needs no `with`. A tenant whose work fails is retried and then parked
by itself. The channel makes that parked delivery a dead letter the api can retry,
and the retry runs that tenant alone. For rows instead of tenants, see [One transaction
per row](language-reference/13-workflows.md#one-transaction-per-row).

### The `with` statement

`with currentTenant = <tenant id> { … }` runs its body in the named tenant in any workflow or handler body, a request frame included, and wraps the emits of an aggregate operation (see "Events between partner tenants"). The caller stays the caller. A block a reaction enters runs as the system and keeps `causedBy` only when that person worked in the tenant entered; otherwise it is null there, as after a delivery between two tenants. An event the block raises in another tenant reaches it without the user, and inside the block filters, stamps, gates, masks and sends read the named tenant. Each entry writes a `tenant-override` log line; replacing a tenant the frame already has warns (`loom.with-tenant-override`) unless the block only raises events across tenants, entering one from a tenant-less body (a timer tick, a reaction to a shared event) does not. Reference: [`language-reference/17-auth.md`](language-reference/17-auth.md#the-with-statement).

A block enters any open tenant its value names. When the value comes from the request,
the caller names it, and a gate outside the block does not hold them to their own
tenants: it is judged with their role and permissions where the request works. The warning says so
(`loom.with-tenant-override`). With `membership using`, a gate on the role or a
permission inside the block is judged by the caller's membership in the tenant entered,
and refuses who has none:

```ddd
commandHandler PostInHandler(cmd: PostIn): int {
  with currentTenant = cmd.org {
    requires currentUser.role == editor      // the role held in `cmd.org`
    let n = Note.create(text: cmd.text)
  }
  return 1
}
```

```ts
// board/dispatch.ts
await inTenant(work, cmd.org, { site: "Board:805" }, async (work) => {
  const currentUser = work.caller.user;       // role: that of the active membership in `cmd.org`, else null
  if (!((!currentUser.isSystem) && (currentUser.role === "editor"))) throw new ForbiddenError("Forbidden: currentUser.role == editor");
```

Without a membership the caller has one role everywhere, so check the value against the
tenants they may name before the block.

A refusal raised inside a `with currentTenant` block, by whatever rule, answers its
status, code and text without `params` (node): the values its rule read may be those of the
tenant entered, and the caller may be nobody there. A client that fills a message from
`params` shows it unfilled. A `fail` with a declared error answers the fields the model
gives it (`fail TooDear { price: p.price }`), so a field filled from a row of the tenant
entered is the author's disclosure.

```ddd
with currentTenant = cmd.org { let p = Product.get(cmd.product)  p.raise(cmd.to) }   // precondition above: to > price
```

```json
{ "status": 422, "detail": "Above", "code": "Shop.Product.rule.above" }
```

## `currentTenant` — the operating scope and its switch gate

`currentUser` is the **principal**: who is calling, their permissions, and —
through the tenancy claim — their home tenant. `currentTenant` is the
**operating scope**: the tenant this request acts *in*. It has one member:

- `currentTenant` — the operating tenant's **id**: the home tenant, unless
  the request sends an `x-tenant-context` header naming a tenant the gate admits.
Reads, writes and the tenant stamp **anchor on the operating tenant**: the
prelude `tenantOwned` filters and stamps on `currentTenant`.
`currentUser` is never rewritten by a switch — `currentUser.tenantId` still
names the home tenant.

```ddd
system TenantContext {
  user { id: guid  tenantId: Org id  permissions: string[] }
  subdomain Core {
    tenancy using Org
    permissions { orgFound }
    context Books {
      aggregate Account is tenantOwned, optimisticallyConcurrent has crud {   // filter + stamp: currentTenant
        label: string
      }
      aggregate Org is optimisticallyConcurrent, has crud {
        name: string
      }
      policy { write Org requires currentUser.permissions.contains(permissions.orgFound) }
    }
  }
  // … an `auth: required`, `tenant: user.tenantId` deployable hosting Books
}
```

`currentTenant` lowers to the principal member
`currentUser.operatingTenant`, set once per request by the auth middleware:

```ts
// node — auth/middleware.ts (generated)
async function tenantContextFor(homeTenant: string | null, header: string | undefined, principal: User): Promise<string | null | undefined> {
  if (header === undefined || header === "") return homeTenant;
  if (homeTenant === null) return undefined;
  const requested = readUuid(header);
  if (requested === null) return undefined;
  if (requested === homeTenant) return requested;
  return orgRegistry !== null && (await orgRegistry.canRead(principal, requested)) ? requested : undefined;
}
// …
const homeUser: User = { ...claims, operatingTenant: homeTenant };   // the admission read runs as the caller
const operatingTenant = await tenantContextFor(homeTenant, requestedTenantContext, homeUser);
if (operatingTenant === undefined) return tenantContextForbidden(c, requestedTenantContext ?? "", homeTenant);
const user: User = { ...homeUser, operatingTenant };

// <ctx>/read-scopes.ts — the floor anchors on the operating tenant
eq(schema.accounts.tenant, userOf(this.#work.caller).operatingTenant)
// db/audit-stamp.ts — so does the stamp
return { ...row, tenant: currentUser.operatingTenant };
```

**The gate.** A switch re-roots every read and the write stamp onto a value the
caller *submits*, so it is fail-closed and runs **once per request, before any
handler**. A requested tenant is admitted when the caller can **read that registry
row through the registry's own read rules** — the same read scope a `GET` of
the row applies, evaluated for the caller's home principal. The registry's
derived self-scope admits the home tenant; the registry's read rules decide what
else a caller may switch into. In a system with a `tenantMembership` aggregate
([`17-auth.md`](language-reference/17-auth.md)), a tenant in which the caller
holds an **active membership** is admitted too, whatever the caller's home tenant;
node admits it on the deployable that hosts both the registry and the
membership's context (`membershipAdmitsSwitch`, `src/ir/plan/membership-role.ts`),
and the frozen backends refuse `tenantMembership`.

| `x-tenant-context` | Caller's tenancy claim | Result |
|---|---|---|
| absent or empty | any | the home tenant (the claim) |
| equal to the claim | non-empty | admitted: the home tenant |
| a tenant id whose registry row the caller can read | non-empty | admitted: that tenant |
| a tenant in which the caller holds an active membership (`tenantMembership`) | non-empty | admitted: that tenant |
| any other value (unreadable, unknown, not a uuid) | non-empty | **403**, `tenant_context_denied` logged with `reason: "outside_scope"` |
| any value | empty (no tenancy claim) | **403**, `reason: "no_principal_scope"` |

A refused request never reaches a handler: nothing is written, and the 403 is
an RFC 7807 problem (`"title": "Forbidden"`). The deny is logged through the
neutral catalog (`tenant_context_denied`, `warn`, fields `tenant_context` / `reason`
/ `status`), rendered by the node, .NET, Java, Python and Elixir auth emitters.

| Backend | Where the gate runs | Admission read | Where the operating tenant lives |
|---|---|---|---|
| node (Hono) | `authMiddleware` | `registerOrgRegistry` in `host/boot.ts` (drizzle `orgScope()` / MikroORM filters) | `User.operatingTenant` |
| .NET | `UserMiddleware` | `I<Registry>Repository.GetByIdAsync` (EF query filters / Dapper scope) | `User.OperatingTenant` |
| Java (Spring) | `UserFilter` | `TenantAccess.canRead` → `<Registry>Repository.findById` (Hibernate filters) | record component `operatingTenant()`, set via `User.inTenant(…)` |
| Python (FastAPI) | `AuthMiddleware` | an ORM `select` under the home principal (the `do_orm_execute` read scope) | `user.operating_tenant` (off `asdict()` / `/auth/me`) |
| Elixir (Phoenix) | the `Auth` plug, `tenant_context_gate/2` | `<Registry>Repository.find_by_id/2` with the home principal | `current_user.operating_tenant` (seeded on every principal the plug builds) |

**A deployable that does not host the registry** has no registry table: its
gate admits the home tenant only — any other `x-tenant-context` is a runtime 403.
No registry copy is generated for it.

**Reactors.** An event reactor runs as the system principal, whose operating
tenant is the triggering event's tenant — the operating tenant of the request that
raised the event.

**Validation (fail closed).** `loom.tenant-context-surface` — a bare
`currentTenant`, any member but `tenant`, or any read inside a
`ui` (a frontend has no switch gate).
`loom.tenant-context-gate-unmet` — a read in a context hosted by a backend
deployable without `auth: required`. A `tenantOwned` write whose request has no
operating tenant (a token without the tenancy claim) is a 403 naming the operating
organization, not a 500. The runtime proof is the `current-tenant` leg of
`tenancy-e2e` on node, .NET, Java, Python and Elixir (`npm run test:tenancy-tenant-context*`): an
admitted and a refused switch, and the stamp and reads on the operating tenant.

## The access reason and the access record

A switch of the operating tenant to **a tenant other than the caller's home tenant**
needs a reason and leaves a record. Which switches can reach another tenant is the
registry's read scope: the switch admits a tenant the caller can read there, and
the registry rung (`allow on <Registry> when …`) lets the callers its `when`
admits read, and so switch into, every tenant. Where the rung exists, the
registry's context carries the built-in `AccessRecord`, like `DeadLetter`. It
sits there even when that context is shared, because the switch gate that writes
it runs on the deployable hosting the registry; each row still belongs to the
tenant that was entered, so reads see the operating tenant's rows only:
nothing is declared, and the author writes only its read gate.

```ddd
aggregate Org is optimisticallyConcurrent, has crud { name: string }
policy {
  allow on Org when currentUser.role == support
  read AccessRecord requires currentUser.role == admin or currentUser.role == support
}
query Accesses { }
queryHandler Accesses(q: Accesses): AccessRecordResponse paged {
  let r = AccessRecord.all()
  return r
}
```

`AccessRecord` has `actor` (the caller's id), `reason`, `firstSeen`,
`lastSeen` and `count`; the operating tenant is the row's tenant. Its rows are
the switch gate's: Loom code never writes one (`loom.builtin-readonly`). Until
a `policy { read AccessRecord requires … }` line names who reads them, every
read of them answers 403, whatever the `enforcement:`. It is read like any
aggregate: its derived list and by-id routes (`GET /api/access_records`), or
`AccessRecord.all()` in a handler, as above. Writing `is accessRecord` on an
aggregate is `loom.access-record-builtin`.

On node the auth middleware, after it admits the switch and before any handler
runs:

- no switch, or a switch to the caller's home tenant, needs no reason and writes
  nothing;
- a switch into a tenant in which the caller holds an active membership
  (`tenantMembership`) needs no reason and writes nothing either: a member
  enters their own tenant, and only an entry by the registry rung is
  access. Such an entry needs no membership: the caller's `currentUser.role`
  reads null there, so a role gate refuses them, and their
  `currentUser.permissions` are the token's (a member's are their role's
  catalogue grants; [`auth.md` § Effective permissions](auth.md#effective-permissions--which-grants-apply-in-a-frame));
- otherwise `x-access-reason` must be non-empty after trimming and at most 200
  characters, else the request answers 400 (`application/problem+json`, code
  `problem.malformed-body`) and nothing is written;
- the gate then writes the record: one row per actor, reason and UTC day in the
  operating tenant. A repeat switch the same day with the same reason sets
  `lastSeen` and adds one to `count`.

```http
GET /api/access_records  (x-tenant-context: <another tenant>)   → 400, no reason
GET /api/access_records  (x-tenant-context: …, x-access-reason: audit)     → 200, one row, count 1
the same request again, the same day                                     → one row, count 2
x-access-reason: billing                                                 → a second row
```

```ts
// auth/middleware.ts (generated)
if (operatingTenant !== homeTenant) {
  const reason = (c.req.header("x-access-reason") ?? "").trim();
  if (reason === "" || reason.length > ACCESS_REASON_MAX_LENGTH) return accessReasonRefused(c);
  await recordAccess(String(claims.id), operatingTenant, reason);
}
```

On node with the default Drizzle persistence the database keeps the record too: the
app's role may insert one, and may neither change who, why, when first and in which
tenant, nor delete it. `lastSeen` and `count` stay writable, because every further entry
of the day moves them, so read those two as the app's own word. The app therefore
[refuses to start](kubernetes.md#the-two-database-roles) as the owner of the table.
Only the retention purge, which runs as the owner, removes records, once both
`firstSeen` and `lastSeen` are past the cutoff.

The write is one transaction: an advisory lock on the (tenant, actor, reason, UTC
day) key, an `UPDATE` of the day's row, and an `INSERT` only when the `UPDATE`
found none. The row has no unique index to arbitrate on, so the lock is what
keeps two concurrent first switches from making two rows. An in-system call
forwards `x-access-reason` with `x-tenant-context`. The frozen backends refuse the
registry rung that writes it (`loom.target-frozen-unsupported`). The
`access-record` and `access-record-ungated` corpus fixtures switch with
`in { tenant: …, reason: … }` in their `test e2e` blocks; the refused-reason arms,
the home-tenant switch and concurrency are the `accessRecord` case of the node
`tenant-context` leg of `tenancy-e2e` (`npm run test:tenancy-tenant-context`).

| Code | When |
|---|---|
| `loom.access-record-builtin` | an aggregate is written `is accessRecord`: the access record is the built-in `AccessRecord` |

## Who acted, in a tenant's history

A change-audited row's history (`GET /<aggregates>/{id}/history`,
[`audit.md`](audit.md)) names each entry's actor. The audit row keeps only the
copy of the principal (`id`, `homeTenant`, `operatingTenant`, …), never a name. In a
system whose tenancy block binds `membership using Member(…)` the name is
looked up when the history is **read**, from the membership rows of the tenant
that owns the viewed row, and is never written back: renaming a member renames
them in every past entry. In a tenancy that binds no membership, or on a
deployable that does not host its context, nobody can be named and only the
`pseudonym` arm below applies: another tenant's actor is hidden all the same,
and every other entry keeps the stored copy, with no `kind` and no `name`.
The reads of the audit store (`GET /audit_entries/<context>`, `AuditEntry.all(…)`) show
their `actor` by the same rule, for the tenant each entry belongs to.

```ddd
subdomain People {
  tenancy using Org { membership using Member(manage: membersManage, profileReaders: MemberProfileReader) }
  context People {
    aggregate Org is optimisticallyConcurrent { name: string }
    aggregate Member is tenantOwned, optimisticallyConcurrent { }
    aggregate Account is changeAudited, tenantOwned, optimisticallyConcurrent has crud { label: string }
  }
}
```

Each actor resolves to one of four kinds, tried in this order:

| `kind` | When | Shown |
|---|---|---|
| `service` | the actor is a declared service principal (`user Janitor { role: janitor }`, [auth.md](auth.md#service-principals--user-x--role-r-)) | the stored copy plus `name: "service:Janitor"` and its declared `role` |
| `member` | the actor holds a membership in the viewed tenant, active or left, whatever their home tenant | the stored copy plus `name`, masked as the membership's own read masks it for this caller (`mask unless <profileReaders>()`) |
| `pseudonym` | no membership, and the actor's home tenant is not the viewed tenant (a support engineer admitted by the registry rung) | `id` (opaque), `name: null`, `role: null`, `reason` (their access record for that UTC day, else null) |
| `unknown` | anything else, an erased membership included | the stored copy plus `name: null` |

```json
[
  { "action": "create", "actor": { "id": "carol", "homeTenant": "A1", "operatingTenant": "A1", "kind": "member", "name": "Carol Member", … } },
  { "action": "update", "actor": { "kind": "pseudonym", "id": "actor_ab01a1e662c59349c4572827", "name": null, "role": null, "reason": "ticket-42" } },
  { "action": "update", "actor": { "id": "erin", "kind": "unknown", "name": null, … } }
]
```

Inside `with currentTenant = x { … }` and `with currentUser = cause { … }` the
actor's home tenant stays the one their token names, so an actor who enters
another tenant that way is a pseudonym there too.

A pseudonym entry replaces the stored copy: the actor's name, email, raw id and
home tenant never enter the tenant's response. Its `id` is the first 24 hex digits
of HMAC-SHA256 over `<viewed tenant> NUL <user id>`, prefixed `actor_`, keyed by
the server secret `HISTORY_PSEUDONYM_KEY`: the
same user is the same id for one tenant and a different one for another, and the
id says nothing about the user without the key. While the key is unset the actor
is hidden outright: the entry is the same with `id: null`, the read still
answers, and the app logs `history_pseudonyms_off` once when it starts. The reason is the one on the
actor's access record for the entry's UTC day in force at the entry's time (the
day's latest record first seen by then, else the day's earliest).

The viewed tenant is the tenant that owns the viewed row (the registry row's own
id, or a tenant-owned row's `tenant`); a change-audited aggregate outside tenancy
keeps the stored copy. One membership read covers the distinct actors of a
response, however many entries it holds. The frozen backends refuse an audited
aggregate in a system with a membership (`loom.target-frozen-unsupported`) and
keep the stored copy in one without. The runtime proof
is `test/behavioral/history-actors.mjs`, which asserts each arm against the
generated node app, and that the pseudonym's name, email, raw id and home tenant are
nowhere in the raw response body.
