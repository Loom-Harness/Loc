# The target language

This page describes the language Loom is heading to, section by section: what a model can say once the decided changes have landed. It is a description of the destination, not of today's compiler. The reference for what works today is [`language.md`](language.md) and [`language-reference/`](language-reference/README.md). The rules that decide between the options below are on [`principles.md`](principles.md).

The destination is `version 1`: the whole language surface with its validators, the generated documentation of the generated system, and skeleton generation. Every construct on this page is in `version 1`. The runtime and tooling that change no `.ddd` (the runtime image with blue/green, `generate --merge` / `--check` / `eject`, runtime extras) may arrive after it, and so may `decimal(p, s)`, the one construct deliberately left out of `version 1`. From `version 1` on, a breaking change to the surface needs a version bump; until then every model lives in this repository and a change rewrites them all in the same step.

How to read it:

- **The "When" column.** `today` means it works on today's compiler. `today, changing` means it works today and its spelling or behaviour will change. `coming` means the direction is decided and it is not built, or only partly. `after v1` means it is decided, additive and not part of `version 1`. `not planned` means it is deliberately left out.
- **Where it runs.** A `coming` construct is decided once for the language (grammar, validators, the compiler's facts and reference outputs) and rendered on the reference pair, node (Hono) with React and the `shadcn` pack. A frozen target refuses it with an error until it returns through the conformance gate. A macro prints one form on every host and never reads the target; a frozen host refuses what it does not render.
- **Code fences.** A fence marked `ddd` parses on today's compiler. A plain-text fence shows syntax that is coming and does not parse yet; its spelling is the decided one.
- **This page is the authority.** Every settled decision about the language is on this page: the tables say what each construct is, and each section ends with a **Decided** list of the rules and their reasons that the tables do not spell out. A later decision edits the matching section. A construct of [`language.md`](language.md) that this page does not mention stays as it is there. What is still open with the owner, and in what order things are built, is kept on GitHub issues, not here.

Related pages: [`how-do-i.md`](how-do-i.md) for what to use today, [`boundaries.md`](boundaries.md) for what Loom leaves to other systems.

## 1. System shape

A model is one `system`: contexts hold the domain, an `api` says what is served, a `deployable` says where it runs. The context, never the deployable, is the boundary.

```text
system Shop {
  subdomain Sales {
    context Ordering has handlers { aggregate Order has crud { code: string } }
  }
  api SalesApi has routes(of: Sales) { }
  storage st { type: postgres }
  deployable api { platform: node  contexts: [Ordering]  dataSources: [st]  serves: SalesApi }
  ui Web has pages(of: [SalesApi]), home { }
  deployable web { platform: web  targets: api  ui: Web { SalesApi: api }  design: shadcn }
}
```

| Construct | What it is | When |
| --- | --- | --- |
| `system`, `subdomain`, `context` (`module`) | Grouping. A subdomain groups contexts and holds the permissions and sensitivity catalogues; the one rule that depends on it is which contexts may join each other's data (section 6). | today |
| `published` | A context's event, enum, value object or record is internal to it unless declared `published` (`published event OrderPlaced { … }`, `published enum Priority { … }`); every aggregate's id is published without a word. Another context uses only ids and published declarations, and a published declaration carries only built-ins, ids, root-level types and published types. Operations, handlers, workflows, repositories, projections and criteria are never reachable from another context. `published` on a root-level declaration is accepted with a warning that the mark is redundant. | today |
| `Context.Name` qualification | Inside a context, a declaration of another context is written qualified (`Directory.Customer id`); its own declarations are bare. At system level (ui types, migration steps, `covers`/`entitles`, timers) a name stays bare, and an ambiguous bare name is an error. | today |
| Root-level declarations | The ambient shared kernel: bare names everywhere. | today |
| `api X { route … }` | An api is exactly its lines: `route` lines and `httpStatus <Record> -> <code>` lines. `has routes(of: …)` writes them; unfold and delete a line to stop serving it. A route path that does not start with `/` or is one the deployable serves itself (`/health`, `/auth/…`, `/files`, `/realtime/…`) is refused. The form `api X from <Subdomain>` is removed (`loom.api-from-removed`); every model writes the macro form, on every backend. A ui binds an api by its name on the deployable that hosts it (`ui: Web { SalesApi: api }`). | today |
| `deployable` | `platform:`, `contexts:`, `dataSources:`, `serves:` (required; `serves: none` allowed), `channels:`, `adapters:`, `auth:`, `origins:` and, with tenancy, `tenant:`. `origins: ["https://…"]` lists the redirect targets beyond the deployable's own origin, which is always allowed; a route's redirect is checked against them when it answers. `tenant:` says how a request names its tenant (section 8). A deployable serves exactly one tenancy: hosting contexts of two is an error. A deployable mounts the routes of the api it serves and nothing else, so one that serves no api answers no domain routes; serving an api whose context it does not host is an error. `dataSources:` is required: the deployable's explicit list of the resource bindings it wires, and it may list several `kind: state` databases. A context belongs to exactly one deployable: hosting it from two is an error, and a deployable that needs another's data calls its api or receives its events. | today, changing |
| `storage`, `resource` | Infrastructure a context uses: state, objectStore, queue, api, email. There are no `snapshot` or `replica` kinds and no `every` or `retain` knobs; `ttl` is a duration (`ttl: 5m`). | today |
| `storage keys { type: vault }` | The key store that holds each data subject's encryption key (OpenBao in the generated compose stack; cloud KMS storages follow), listed in the deployable's `dataSources:` like any binding. A deployable that hosts a `shreddable` aggregate without one is refused, and one that lists a `vault` with nothing to serve is refused. Keys stay out of the data backups, so erasing a key makes every backup copy of the data unreadable. `vault`, `shreddable` and `encrypted by` come with crypto-shredding, which is after `version 1`. Owner: "yes, move shredding after v1". | after v1 |
| `platform: gateway`, `gathers: [a at "/", b at "/ops"]` | One front door over several web deployables; one login; full page load between parts. A hand-written `apps { app <part> label "…" }` block lists them; `/_gateway/…` is reserved. A ui may sit over several backends, on different platforms, behind a gateway that owns the session and forwards the same token. The gateway is not in `version 1`; a `version 1` model has one front door per web deployable. | after v1 |
| `import` | Plain file loading into one global scope. | today |
| Generated layout | One project per deployable, one folder per context beside the shared units (`host/`, `platform/`, `kernel/`, `orders/`, `products/`); on node `platform/` holds the runtime kits as real, unit-tested TypeScript source copied into the project, with no `loom` in a name, and the React project has the same `platform/` folder for its model-independent runtime pieces (API client, logger, i18n, `ErrorBoundary`): new browser runtime code starts there as kit source and the existing string-emitted pieces move over as maintenance, under the same rules (ejectable, no `loom` in a name; emitters keep only the model-specific parts; owner: "Both yes"); the subdomain is not part of the path, and a context whose name clashes with a shared unit is refused. Each api has its own unit next to `host/` (a project on .NET) holding all of that api's routes; a context folder holds no HTTP code, and `host/` keeps boot, wiring, mounting and OpenAPI assembly. Another context imports from a context only its ids and published declarations; an api unit imports only the command and query handlers and the request and response records of the contexts its api covers, nothing deeper. Generated code imports only what the model names plus the producer's read port (for a read across two databases of one deployable), and `domain` imports nothing from `db` or `handlers`. A census over the generated code of all five backends fails on an import that crosses a context boundary outside those, and holds the rules above. Inside a context folder each target has its own idiomatic shape: node flat feature files with a public part (`orders/public.ts`); .NET a project per context (`Domain`, `Application`, `Infrastructure`, and a `Contracts` project for the published part, shared by contexts whose published types name each other); Java Spring Modulith packages, the context's top-level package being its API; Python the FastAPI module set per context with `contracts.py`; Elixir a Phoenix context (context module and flat schemas), its published part events and ids only. .NET runs one runtime `DbContext` per context, enlisted in one shared connection and transaction, so a workflow over several contexts of one deployable commits atomically. All five backends move to this layout in one change before `version 1`, as a declared exception to the freeze, each proven by its existing test legs. | today |
| Migration history | A deployable binds one or several `kind: state` databases, and a context is a schema in exactly one of them, always (`shop.orders.order_lines`), bound to a storage or not. A context's database is the `resource … kind: state` whose `for:` names it, and a context with no such resource goes to the first `kind: state` binding in `dataSources:`. Moving a context between two databases of one deployable is refused, and the error names the safe path: add the context to the target database, copy, drop the old one later. The deployable's own schema (`__outbox`, `__inbox`, the dedupe table, `__migrations`) exists in every database it binds, with one relay per database, and an outbox row lives in the database of the change that raised it. A read across two databases is two queries merged through the producer's generated read port, and a transaction never spans two databases. Each context has its own chain, committed under `migrations/contexts/<Context>/`; each deployable has one chain for its runtime tables (outbox, inbox, timers, migration history), committed under `migrations/deployables/<deployable>/`. A deployable's system tables and its migration ledger live in a schema named after the deployable, so several deployables share one database without colliding; system tables carry no product or library name, only the `__` prefix (`<deployable>.__migrations`, `<deployable>.__outbox`, `<deployable>.__inbox`; a dead letter is a parked `__outbox` row), and a context ledger is `"<schema>".__migrations`. Audit records live in the context's schema and chain. The harness and compose create each deployable's databases. | today |

**Targets.** The reference pair is node (Hono) with React and the `shadcn` design pack: every construct is rendered there. Bun is a runtime option of the Hono backend, with the same generated code and npm libraries: there is no `platform: bun`, nothing takes over from node and node is not frozen. The other backends (.NET, Elixir/Phoenix, Python/FastAPI, Java/Spring) and UI targets (Vue, Svelte, Angular, Feliz, Flutter, LiveView) and the other design packs are frozen and marked experimental, with their known isolation leaks listed. A frozen target changes only by a refactor with byte-identical output, by a shared change that flows into it and still passes its existing wire goldens, by an honest refusal, or by a security or dependency version bump declared in the frozen-emitter ledger and proved by its existing legs. A bug fix that would change a frozen target's output lands on node and the shared layer only; the frozen bug is filed and waits, or is listed as a known difference. It returns by passing the conformance gate on the corpus, and from then on it is again an independent check on the design. A frozen UI target returns the same way, by passing its legs.

**What is not here.** No package manager for models (a monorepo is the expected shape). No multi-project build per deployable.

### Decided

- Generated output names no tool: Loom's own tables take the reserved `__` prefix, generated types and components take role names, CSS classes take the `app-` prefix, and the Java package comes from the system name. A user declaration that clashes with a reserved name is refused.
- A deployable that hosts a context whose reads are cached lists the cache resource, or it is refused; an `inMemory` cache is listed by one deployable only. An in-memory store is size-bounded and uses no timers.
- Translating another context's published type into one's own is ordinary model source; there is no `translate` construct. A context may store a foreign published value object.
- After `version 1`, with the gateway: a gateway's `apps { }` block names the gathered parts with translatable labels, and the block on any other deployable is refused. A ui shows the list with the `Apps {}` primitive, which reads it from the gateway at run time; no ui names another ui.
- A web deployable's `targets:` may list several backends only behind the gateway (after `version 1`); each api the ui uses is served by exactly one of them, else the deployable is refused naming the api.
- After `version 1`: a gateway passes one live stream per backend through, unbuffered, over HTTP/2.
- After `version 1`: the gateway forwards the caller's token unchanged: each backend accepts its own audience plus the gateway's, `x-tenant-context` and the stream's `tenant` parameter pass untouched, the gateway owns `returnTo`, and the stream is authenticated by the forwarded bearer token.

## 2. Domain model

The aggregate is the unit of consistency: its invariants hold after every operation. Everything else in this section hangs off that.

```text
aggregate Stock is timestamped, attributed {
  sku: string
  available: int
  status: StockStatus = Open
  unique (sku)
  invariant available >= 0
  operation reserve(qty: int) when status == Open {
    precondition enough: available >= qty
    available := available - qty
    emit StockReserved { stock: id, qty: qty }
  }
}
```

### Declarations

| Construct | Notes | When |
| --- | --- | --- |
| `aggregate`, entity parts, `valueObject`, `enum`, `event` | Parts are contained and saved with their aggregate. Cross-aggregate links are `X id` (and `X id[]` for a join table). The keyword is `valueObject`, with a capital. | today, changing |
| `invariant [name:] expr [when …]` | Checked after every operation. On a value object it is input validation (422); on an aggregate a violation is a bug (500). | today |
| `operation`, `when` gate, `precondition [name:] expr`, `emit` | `requires` 403, then `when` 409, then `precondition` 422. | today |
| `precondition onUpdate \| onDelete <expr> else <Error>` | A save-time guard compared against the stored row (`persisted.<field>`). The `else` names a field-less error. It may list several join points (`precondition onUpdate, onDelete … else E`), as `stamp` and `observe` do. On a `persistedAs: eventLog` aggregate it is an error. | today |
| `unique (a, b)` | A database unique index; 409 on conflict. The one cross-row guarantee in the language. On tenant-owned data it is unique inside the tenant (`tenant_id` leads the index); the rare global case is written `unique (sku) ignoring tenantOwned`. | today |
| `derived` fields, defaults, `managed`, `immutable`, `internal`, `private`, `token` | Field modifiers. `token` round-trips as an optimistic-concurrency value (`If-Match` / `ETag`). | today |
| `stamp onCreate { … }`, `stamp onUpdate { … }`, `stamp onCreate, onUpdate { … }` | `onUpdate` fires on update only; a stamp meant for insert too lists both join points. | today |
| `function`, `domainService` | Pure calculators; a domain service may read. Their bodies are never hand-written; only a UI `function` may be `extern` (section 10). | today |
| `criterion Name(params) of T = predicate` | A reusable, queryable predicate. | today |
| Abstract aggregates, `extends`, TPC / TPH | Polymorphic `find all <Base>`. A base and its subtypes live in one context, and `is tenantOwned` on one subtype only is an error. | today, changing |
| Deleting a referenced row | In one context, deleting a row that another aggregate still references through an `X id` answers 409 with the built-in error `Referenced`. A cross-context `X id` whose holder and target contexts share one database gets a real foreign key with `ON DELETE RESTRICT`, so deleting a referenced row answers 409 `Referenced` there too, and the save still runs the admission probe as the caller; under multitenancy the key is tenant-aware (composite). Owner: "FK for v1". Conditional vetoes and cascades built on command contributions come after `version 1`. | today |
| Built-in aggregates (`DeadLetter`, …) | Ambient and opaque: no source an author can see, and `unfold` does not apply. Their operations are supplied by the runtime and documented in the stdlib reference. The model-side read is `DeadLetter.all()`; the admin routes (list, retry, discard) are runtime infrastructure and automatic (section 3). Access is gated like any aggregate: `policy { read X requires … }`, `policy { write X requires … }`, and default-deny. | today |
| `language <Name> { term <T> { plural: <P>  description: "…" } }` | The ubiquitous-language dictionary, a block like `requirement`: properties are `key: value` inside `{}`; `plural` and `description` are the properties of `version 1`. A generated identifier or route path uses the term's declared plural, and an aggregate with no declared plural uses its name exactly as written. There is no rule-based inflection, so no name a model exposes depends on a pluralisation rule. | today |

```text
language Sales {
  term Person { plural: People  description: "Someone who places or receives orders." }
  term Order  { plural: Orders }
}
aggregate Person has crud   // listPeople, GET /people
aggregate Box    has crud   // no plural declared: listBox, GET /box
```

### Capabilities and macros

| Construct | Notes | When |
| --- | --- | --- |
| `is timestamped`, `is attributed`, `is softDeletable`, `is optimisticallyConcurrent`, `is tenantOwned` | Capabilities, applied with `is` in the declaration header: fields plus a stamp and a filter. The registry marker `tenantRegistry` is the one capability an author never applies: the `tenancy using` block writes it. The header takes a comma-separated list of `is` and `has` items in any order, either word may repeat, and a bare name after a comma continues the previous word (`aggregate Note is tenantOwned, timestamped has crud { … }`); the formatter prints one canonical form, the `is` items first, then the `has` items, each word once. `implements <Capability>` is not part of the language. Optimistic concurrency is one capability, `optimisticallyConcurrent`. `auditable` is not a name in the language: `timestamped` carries the times and `attributed` who created and changed the row. | today |
| `observe onCreate \| onUpdate \| onDelete [when <expr>] { … }` | The third lifecycle verb beside `stamp` and `precondition`, on the write join points. Order at the save step is stamp, then precondition, then the write, then observe, then the outbox record, in one transaction: a write the precondition refuses never reaches an observer, and a failing observer fails the command and rolls its write back. The body may `emit`, `let`, `if` and `match`; it never assigns, reads a repository or sends, so the order among observers does not matter. Inside it `this` is the row after the write and `persisted` the row before it (none on `onCreate`). An `ignoring X` never drops an observer. On a `persistedAs: eventLog` aggregate an observer is an error (`loom.observe-event-log`), and the frozen targets refuse one (`loom.target-frozen-unsupported`). | today |
| `observe onRead \| onDisclose[(<tag>, …)]` | The read join points run after filtering and masks. Their body reads `served` (the shape, the row's id, the fields, and in `onDisclose` the data subject) in place of `this`. A read observer fails closed: when it fails the read answers 500, and there is no per-observer flag. A realtime push may not carry a tagged field (a compile error); the listener refetches through an audited read. `snapshot(x)` and `changes(a, b)` are its expression-side companions. | coming |
| `is changeAudited`, `is readAudited`, `is disclosureAudited` | Audit is a property of the data, built on `observe`: `changeAudited` records every row change of its aggregate, whichever operation, handler or workflow wrote it; `readAudited` records reads and `disclosureAudited` records a value disclosed through a mask or a share. A disclosure names the data subject per field, as its author wrote it: `of <reference>` or `of this` (indexed). A read audit entry is written inline before the response is sent: inside a by-id read's own transaction, as one atomic statement for a list; nothing is written on a 304 or when no tagged field was served, and a failed write answers 500. Every record goes to the one built-in `AuditEntry` store (`kind: change \| read \| disclosure \| override`; an `override` entry is the run-time audit line of a `with` override, a cross-tenant emit or an `ignoring` read). `AuditEntry` is one generic record, and access is decided on its generic fields only: `kind`, the target (shape and id), the action, the actor, the operating tenant and the time. `read AuditEntry`, row rules and masks work on those; the values inside the trail (`before`, `after`) are shown as recorded and are not re-masked by the source field's `mask unless`, so `read AuditEntry` is a strong grant and a narrower audience is set with row rules on the generic fields (by target shape, actor or tenant). `secret` and `internal` fields never enter a snapshot. In `version 1` a sensitive value is stored in clear in the entry, and the scaffold writes `policy { read AuditEntry requires currentUser.permissions.contains(auditor) }` so only an auditor reads the trail; the only removal is the retention purge, a deployment job run by the migration role, and each disclosure entry records its data subject so a later sealing or a targeted purge can find a person's rows. Sealing sensitive values under the subject's key (crypto-shredding) comes after `version 1`. There is no `audited` on an operation, handler or domain-service operation, and no `audited read`. A frozen target records a `changeAudited` aggregate's public operations, creates and destroys only, and says so with a warning; a row written any other way is not recorded there. | coming |
| `is appendOnly` | A prelude capability written as `precondition onUpdate, onDelete false else Immutable`: an update or delete is refused at compile time where it can be seen, answers 409 at run time, and the schema revokes UPDATE and DELETE on the table. On node the revoke binds the runtime role (docs/generators.md, `migrations/runtime-grants.json`). | today |
| `is optimisticallyConcurrent` | Optimistic concurrency is opt-in: a row-version `token` field, its stamp, and a token precondition folded into the guarded write, so no other write slips between the check and the save; a mismatch answers `ConcurrencyConflict` (409). It is written in source on each row-stored aggregate, as the last capability of its `is` list (or once by hand on a context); `ddd new` writes it and no macro adds it. An aggregate without it is last-write-wins, with no diagnostic. | today |
| A capability applied to a context | Reaches every aggregate of the context. An aggregate shape one of its members cannot work on (such as an event-log aggregate) is an error naming the capability, the member and the aggregate. Two capabilities or features that do not compose are refused by a `loom.*` code, never accepted silently. | today, changing |
| `has crud`, `has softDelete`, `has handlers`, `has routes`, `has pages(of: …)`, `has home`, `has dashboard`, … | Macros, applied with `has` in the declaration header; they expand to plain `.ddd` and `unfold` prints the source. A macro is named for what it produces: `handlers`, `getHandler`, `pagedHandler`, `routes`, `getRoute`, `pagedRoute`, `dashboard`, `sharing`; `crud` and `softDelete` keep their names. `pages(of: [...])` takes apis on the live target (`ui Web has pages(of: [SalesApi, CatalogApi]), home { }`) and builds pages from every routed operation, and no landing page; it takes no subdomain, context, aggregate or workflow ref. `unfold` narrows the list one level at a time; `home` emits Home, which links the list pages the ui has, and WorkflowsIndex once per ui. A macro is looked up by name and host kind: `context Notes has softDelete(requires: P) { … }` covers every aggregate in it. A `has` item writes into its host and may add declarations named after the host to its context; it never changes a declaration outside its host (a context's aggregates are inside it). A macro may add the capabilities it needs (`is X`) to its host, and `unfold` shows them: `has softDelete` applies `softDeletable` when missing, `has sharing` writes `is shareable`, `context C has multitenancy` writes `is tenantOwned` on each aggregate and `has multitenancy(Lab)` names the tenancy it joins, by its registry (section 8). A hand-written record whose name a scaffold would generate is an error naming both. | today, changing |
| `has sharing`, `has sharing(partners: Partner)` | An ordinary macro: writes `is shareable` on its host, and emits a sibling `<Agg>Share` aggregate and its policy functions, every generated name prefixed with the host (`DocGranteeIsMe`). A plain `has sharing` shares with the users of the row's own tenant: its `<Agg>Share` has no `tenant` field and the Share dialog offers no tenant choice. `has sharing(partners: Partner)` also allows tenant grantees that the tenancy's partnership links (section 8). A person grantee must be an active member of the sharing tenant. `ShareGranteeKind` is an ambient stdlib built-in. | today |
| `membership using Member(…)`, `partnership using Partner(…)` | Entries of the tenancy block (section 8), not `has` items: `has membership` and `has partnership` are not part of the language. An entry writes its capability on the aggregate it names (`is tenantMembership`, the per-tenant person record and its lifecycle: `leave()`, `erase()`, the erase-everywhere workflow and the pending membership addressed by e-mail that the first verified sign-in activates; for partnership the link record and its operations), as ordinary unfoldable source. Writing the capability by hand is an error that points to the block.  | today |
| `partnership using Partner(manage: P)` | A partnership between two tenants is two plain tenant-owned `Partner` rows, one in each tenant, each naming the other (`other: <Registry> id`, added by the entry with the gated create and destroy, `PartnerLinked` / `PartnerUnlinked`, and the admin's `LinkPartner` / `UnlinkPartner`), and the tenants are partners only while both rows exist. The admin's link writes both rows in one transaction and the unlink deletes both, each inside `with currentTenant = … { }`; the gate on `Partner`'s own create and destroy reads the token permission `P` only, so partnerships come from a system admin or a seed (both rows as ordinary rows). The author may add fields of their own, optional or defaulted (a link writes `other` only). Each tenant reads its partners through the tenant floor. Writing one row and letting a reaction write the other is ordinary authored code, the path toward offer and accept after v1. | today |
| `with <provider> = <value> { … }` | A block statement that reconfigures a provider for its scope (section 8). Beside the declaration forms `is` and `has`, `with` has no other use. | today |

### Persistence kinds

| Construct | Notes | When |
| --- | --- | --- |
| State-stored (default) | One row per aggregate, parts in child tables. | today |
| Event-sourced (`persistedAs: eventLog`, `apply`) | The append-only kind. Stored events are compatibility-checked: a field removal is refused; the fix is a new event name. | today |
| `X.create(…)` on an event-sourced aggregate | Always runs the create action; there is no field-setting factory, and tests build state through the action. | today |
| Document persistence, `persistence:` adapters per backend | The one realization axis; each backend has one directory layout. | today |
| `shape:` and `inheritanceUsing:` | Written on the `resource` binding only, as a per-aggregate map (`resource shop { for: Shopping, kind: state, use: pg, shape: { Cart: document, Wishlist: embedded } }`); the aggregate header forms are removed. An entry naming a `persistedAs: eventLog` aggregate is a compile error: event sourcing stays on the aggregate header and `shape:` applies to state-stored aggregates only. A layout refusal points at the binding, and a binding's `shape:` may change the API (a `document` list returns a bare array, not the paged envelope). | today |
| Effective-dated (bitemporal) aggregates | `Order.asOf(id, date)`. | not planned |

### Types and values

| Construct | Notes | When |
| --- | --- | --- |
| Scalars (`string`, `int`, `long`, `decimal`, `bool`, `date`, `datetime`, `guid`, `json`, `money`), `File`, `T?`, `T[]` | `money` is a permanent alias of `decimal(19, 4)`; it is not the built-in `Money`, which differs by its capital letter. One absence model: `T?`. Presence is not a type; an update is a JSON Merge Patch. | today, changing |
| `decimal` on the wire | A JSON number, and the stored value equals what the wire carries: a value is narrowed when it is written. | today, changing |
| `decimal(p, s)` | Opt-in declared precision (`rate: decimal(28, 10)`), column `DECIMAL(p, s)`. The wire is a decimal string when `p > 15` (the codec and client-side decimal type of `Money`) and a JSON number otherwise. Input beyond the declared scale or precision is refused with 422, never rounded. Bare `decimal` stays the loose number. `money` behaves as `decimal(19, 4)` will. | after v1 |
| Type arguments | Written like call arguments, positional or named, with fixed parameter names: `bytes(max: 65536)`, `decimal(28, 10)` or `decimal(precision: 28, scale: 10)`. | today; `decimal(p, s)` comes after `version 1` |
| `A or E`, `payload Foo = A or B` | Unions, spelled `or` everywhere (the `\|` spelling is removed), with a tagged `type` on the wire. A result of `A or E` must be matched, and a non-exhaustive `return match` in an operation that returns a union is an error; an error arm answers with `fail`, and a returned `E` rolls the unit of work back. | today |
| `Money { amount, currency }`, `Currency` | `Currency` is a built-in enum of ISO 4217 codes, written bare (`currency: USD`, never `"USD"`); the wire carries the code as a string and the column is stored like any enum. `==` and `!=` across currencies never throw: different currencies are not equal, and amounts compare by value (`10 == 10.00`). Ordering, arithmetic and ratio on mixed currencies answer `problem.currency-mismatch` (422). Rounding is half-even everywhere on node (SQL `round`, the store-time quantize and display). There is no built-in sign rule: a model that needs one writes `invariant total.amount >= 0`. `Money.zero(EUR)` and `.sum` are in the standard library. A page shows one with `Money(m)`, which reads `m.amount` and `m.currency`. `sum(b.amount)` over a `Money` column in a SQL projection stays refused (`loom.projection-columnless-source`, its message names the workaround); `sum(b.amount.amount)` is allowed, with a warning when it is not grouped by the currency leaf. `sort: [total desc]` on a whole `Money` orders by amount across currencies and warns the author (`loom.money-sort-mixed-currency`) unless a `total.currency` term comes first (`sort: [total.currency asc, total.amount desc]`), the same warning rule as `sum`; the 422 `problem.currency-mismatch` stays for in-memory ordering and arithmetic in bodies. | today |
| `s.toInt()` etc. returning `T or ParseError` | Parsing must be matched. | today |
| Date arithmetic (`addDays`, `addMonths`, `startOfMonth`, `toDays()`), `.format(pattern)`, `padStart` | UTC; time zones come after `version 1`. | today |
| One sort order: text by code point, enums alphabetical by name, empty last | Database and in-memory agree. Enum order is not declaration order. | today |
| Structural assignability for payload-family records | A record fits another with exactly the same field names; a union slot stays nominal. | today |
| `bytes(max: N)` | `bytea`, base64 on the wire. The size limit is a required part of the type. An over-size value answers 413 for a raw body (reading stops at the limit) and 422 for a base64 field in JSON. | today on a request record; a stored field is coming |
| Reserved names | One list of names the language owns: the built-in types (`File`, `AuditEntry`, `Money`, `Currency`, `bytes`, `ParseError`), the retired capability names `auditable` and `audited` (the error points to `timestamped`, `attributed`, `changeAudited`, `readAudited` and `disclosureAudited`), the retired macro name `crudish` (the error points to `crud`), the built-in aggregates (`DeadLetter`, …), the contract verbs of the read model (`get`, `find`, `getBy`, `findBy`, `all`, `remove`, `history`, `events`, which no `create` or other static member of an aggregate may name; an instance `operation` may, as `operation find()`), and the event union `<Aggregate>Event` of each event-sourced aggregate. The names of built-ins planned after `version 1` are reserved now, so a `version 1` model cannot take one: UI primitives (`Calendar`, `Markdown`, `Steps`, `Tooltip`, `TreeView`, `Board`, `FilterBar`), stdlib macros and capabilities, and built-in types (`map`, `text`, `markdown`, `Recurrence`, the geo types). An authored declaration with a listed name is an error in every context, and a built-in added later that clashes with a model is a compile error that names the clash. | today |
| `==` on value objects and lists | Value objects compare by value and are absence-safe; lists compare element by element, in order. | today |
| User generics, function-typed parameters, refinement types, a `?` operator |  | not planned |

### Surface rules

| Rule | Notes | When |
| --- | --- | --- |
| Separators | In a block (`{ }` that declares fields, settings, rules, enum values or arms) the comma between members is optional everywhere, and a warning is raised when one block mixes commas and none. In a value (`( )`, `[ ]`, argument lists, object and record literals, `emit` and `send` bodies, UI primitive bodies) the comma is required and a trailing comma is allowed, parameters and call and macro arguments included. Every block is order-free (the validator reports missing and duplicate keys), and a list of two or more is bracketed (`serves: [A, B]`, `carries: [E, F]`) and a one-item list may be written bare (`carries: OrderFounded`). Every time-valued setting takes a duration literal (`ttl: 60s`), and a count setting has a name that says it is a count. Named arguments work in statement calls (`this.bump(by: 1)`) as in expression calls. | today; the mixed-comma warning is coming |
| One name rule | Every declared name follows the same rule; a short, published list of hard keywords is the only exception (`aggregate Doc { filter: string }` and `operation find()` are both legal). | today |
| One declaration per name | Two declarations of one kind and name in one scope are refused, and so is one name given two values in a record, a call or a page element. | today |
| Query filter | `where` without a colon everywhere (`retrieval ByAct() of Project { where Act() }`); `sort:` and `loads:` keep their colons. | today |
| Event sourcing | `persistedAs: eventLog` on aggregates and workflows alike; `eventSourced` is removed. | today |

### Decided

- On a partial update an omitted `provenanced` field keeps its value and its lineage; only the fields the update writes get new lineage.
- A value object is stored as columns on every backend and adapter, one schema for all; `json` storage is used only where the model asks for it.
- Loading trusts the store: value-object and part invariants are not re-run when a row is read.
- An optional value object stored as columns is absent when all of its required columns are empty, on every backend; a value object with no required field gets a hint, since it can never read as absent.
- Plain `decimal` arithmetic and `Money` round half-even on node; the frozen backends keep their half-away SQL `round`, a listed known difference.
- Date methods are `addDays`, `addMonths`, `addYears`, `startOfMonth`, `endOfMonth` and `monthsUntil`; January 31 plus one month is the last day of February. `date + duration` is refused. A duration becomes a number with `toDays()`, `toHours()` or `toMinutes()`, cutting toward zero.
- Parsing is strict: `toInt()`, `toLong()`, `toDecimal()` and `toDate()` accept the plain format only, dates in ISO form.
- `ParseError` is a built-in record with `input`, `expected` and `reason`; `expected` (`int`, `long`, `decimal`, `date`) and `reason` (`empty`, `malformed`, `outOfRange`) are built-in enums, so a `match` on them is checked for completeness.
- Formatting methods are `padStart`, `padEnd`, `date.format(pattern)` and `decimal.format(places)`. A translation format code (a backtick string) in domain code is refused.
- `money` travels as a decimal string, and a `long` beyond ±2^53 is refused where a JSON number would lose it.
- Time zones come after `version 1`; a pre-filled `date` is the browser's local date.
- The `bytes(max: N)` limit applies wherever the value persists: stored fields and outbox rows.
- The reserved-names list holds only names the generated code binds: one curated table, refused by one `loom.*` code identically on every target. Names of the ambient platform (`Entity`, `Table`, `Query`, `Sort`, .NET's `File`, `Timer`, `Action`) stay legal; the generators import only what they use and qualify the rest. `aggregate User` is legal.
- A slot that can point at only one declaration kind is a real reference, resolved and checked by the linker (`channelSource { for: OrderFeed }`), not a free name.

## 3. Commands, queries, routes and the wire

Every entry into a context is one declared record handled by exactly one handler, and a route only says which record an HTTP call sends. This is the command model.

```text
command ShipOrder { id: Order id  carrier: string }
query   GetOrderById { id: Order id }
commandHandler ShipOrder(cmd: ShipOrder) { let o = Order.get(cmd.id)  o.ship(cmd.carrier) }
queryHandler   GetOrderById(q: GetOrderById): OrderResponse { return Order.get(q.id) }
api SalesApi {
  httpStatus PlaceOrder -> 201
  route POST "/orders"           send Ordering.PlaceOrder
  route POST "/orders/{id}/ship" send Ordering.ShipOrder
  route GET  "/orders/{id}"      send Ordering.GetOrderById
  route POST "/hooks/stripe" send Billing.StripeEvent { payload: raw body, signature: header "Stripe-Signature" }
}
```

| Construct | Rule | When |
| --- | --- | --- |
| `command X { }` + `commandHandler X(cmd: X)` | At most one handler per record: a second one is an error. A record with no handler is a contract only; sending it is an error. A handler changes one aggregate type and does not send commands. | today |
| `query Q { }` + `queryHandler` | Reads only; runs now. A `paged` query is never a bus entry: sending one is an error. | today |
| `route METHOD "path" send Ctx.Record` | Path placeholders, body and query string bind to record fields by name. The request sources are `raw body`, `header "…"`, `query "…"`, `path "…"`, `form "…"` and `part "…"`, each under its own wire name (`text: query "q"`); a path, query or form value is one scalar, id or enum, and a `part` is `bytes(max: N)` (413 past it) or `string`; runtime headers (`Authorization`, `Cookie`, `Idempotency-Key`, `x-tenant-context`, `x-access-reason`, …) are refused on both sides and there is no `cookie` source. A raw body carries a `string` (UTF-8) or `bytes` field of a declared record, never a bare result. `part` and `raw body` are for wire formats a foreign client dictates (webhooks, legacy form posts); an app stores and serves its own files with `File` and `/files`. An operation with no parameters accepts a request with no body. | today |
| `route … reply { … }` | The wire form of the answer: a block mapping result-record fields to the body, headers and attachment, mirroring the request block (`route GET "/orders.csv" send Sales.ExportOrders reply { content: raw body "text/csv", name: attachment }`). HTTP stays on the api and a handler returns a typed record. A raw body is a `string` (UTF-8) or `bytes` field with a `type/subtype` media type, and every other field is then bound; a header carries a scalar, and the runtime's own headers are refused. A redirect is `httpStatus <Record> -> 3xx`, keyed by the record the route sends like every route status, with a `header "Location"` binding and no body; the route checks the Location at run time (same-origin, or in the deployable's `origins:`; otherwise 500 `problem.redirect-not-allowed`), and the conformance gate probes it too. The success status is fixed per result record; variance goes through error variants and caching is left to the runtime ETag. A foreign OpenAPI document is brought in by a one-shot import and pinned for the diff and conformance checks, not by a language construct; server-sent streams belong to the eventing design. There is no hatch kind for routes or apis. A page reaches an explicit GET route by its handler's name and the route's path and query slots, under their wire names: as a link, `Anchor { href: SalesApi.exportOrders(since: d) }`, or as a read, `QueryView { of: SalesApi.getOrderHistory(id: id) }` (also `use` and `match await`), which answers the handler's declared return type. A read is refused for a route that is not a GET, one that answers a raw body or a redirect (those stay link-only), and one that binds a header. On React a read is one `use<OperationId>` hook in `src/api/routes.ts`, parsed with the response schema the aggregate modules already export. The link carries the tab's tenant as the `tenant` query parameter, which a link-only GET route reads in place of `x-tenant-context`; membership still decides entry. Rendered on node and React only. | today |
| `httpStatus <Record> -> <code>` | Keyed by the record the route sends. A route answers 200 unless its api says otherwise: `-> 201` (`routes` writes it for creates) or a redirect `-> 301 | 302 | 303 | 307 | 308` with a `header "Location"` reply. An error record takes a status from 400 to 599, and a second line for one record is refused. A result of type `X id` is always sent as `{"id": …}`. | today |
| `response <Agg>Response`, `payload`, `error E`, `paged T` | The wire shape is the declared response record; nothing is derived implicitly. | today, changing |
| Statically typed in-process command bus on node | Real dispatch, not inlining. A frozen backend keeps what it generates. | today |
| A workflow's start route | A positional `create(orderId: Order id)` implicitly catches a `StartShip` record built from its parameters; `routes` writes `route POST "/workflows/ship" send C.StartShip`, with the start record as a flat body. A named `create` gets its own start record `<Name><Workflow>` at `POST /workflows/<workflow>/<name>`: `workflow Escalation { create raise(order: Order id) { … } }` is started by `RaiseEscalation` at `POST /workflows/escalation/raise`, and an unnamed `create` keeps `Start<Workflow>` at `POST /workflows/<workflow>`. The start answers `create`'s result: 200, or 201 where the api says so with `httpStatus`; there is no `202`, no `Location` and no run to read. A handler that returns a workflow instance maps it into a scaffolded record (`response ShipInstance { … }` mirroring the workflow's state fields); the workflow name is not a type. | today |
| A projection read in a handler | `let r = Cheap.all()` in a `queryHandler`; the scaffold writes the handler and its route. A scalar parameter of a parameterised projection becomes a field of a GET query record; an array or value-object parameter takes a POST body or is refused. A frozen backend refuses the handler read. | today |
| No built-in domain endpoints | The toolchain derives no model route. History, the event stream, permission queries, workflow instances and projection reads are handlers and routes a scaffold macro writes as ordinary source, visible when unfolded; an api serves only the routes it lists (see "The api surface" below). Every `crud` aggregate gets its handlers and routes from the scaffold macros (no repository declaration, no derived CRUD); `has handlers` serves only `has crud` aggregates, its warning for any other names `has crud`, and an aggregate with only hand-written operations gets its handlers by hand; an event-log or `shape: document` aggregate gets an unpaged List handler and route, where the bare read is allowed; the scaffolded handlers answer any inline `or` union, with or without an `error` variant (`classify(): int or string`, `int or Unsettled or string`), on the tagged `type` wire of unions, and gates that read a repository (`requires !exists …`); a history or event-stream scaffold (`Account.events(id)`) prints on every host, and a frozen backend does not serve the scaffolded `GET /…/{id}/events` read, a listed known difference like the scaffolded query-time projection reads it already drops; an `events(id)` the author writes is still refused on a frozen host. | today, changing |
| The api surface | An api's callable surface is exactly the routes written in it, by hand or by the macros (`routes(of:)`, `handlers`), and `unfold` prints them; the compiler derives no second list. A page, a service client, a test and the OpenAPI document read the same routes, each named by the handler it reaches (`createOrder`, `listOrders`, `getOrderById`, `shipOrder`, `canShipOrder`, `destroyOrder`), and what a route does is read off its handler, never its name or path. One rule on every platform: an api serves only the routes it lists, and a hand-written route into a subdomain mounts nothing else. A page reads an explicit GET route that answers JSON by its handler name. | today, changing |
| Permission queries (`can SalesApi.shipOrder(id: o.id)`) | The scaffolded `can<Op><Agg>` handler returns a declared record (`response CanResult { allowed: bool }`) and the api routes it. A `can` probe names the api write and passes arguments by name, any subset (`can SalesApi.shipOrder(id: o.id, carrier: c)`): an argument a gate reads must be present (the error names the missing one), and one no gate reads may be given or left out. An operation whose gate reads a parameter gets no scaffolded query: its button stays enabled and the server decides on submit. | today |
| `requires true` on a handler | Admits an anonymous caller on an authenticated deployable: the per-route allowlist, and how a public webhook is served. An anonymous caller has no tenant and reads tenant-less data only (section 8). | today |
| Failure model | Absence `T?`; validation 422; `precondition` 422; expected failure `A or E` with `httpStatus`; aggregate invariant 500; version or gate conflict 409. No exceptions in the language. | today |
| `fail <Error>`, `fail v` | Answers a declared error, in handlers and workflows alike, and may sit inside a `match` arm; `fail v` re-raises an error value already bound. `return` is success only, so an error never leaves through `return`. `notFound` stays the statement for the standard 404. | today |
| `rateLimited(n, per: …, by: …)` | A header clause on a command or query handler, a workflow command `create` or an aggregate `operation`, after its gates, or on an aggregate for all its operations: `n` calls per `days` / `hours` / `minutes` window for one value of `by:`, which is required. Counted once, where the request enters, after every gate, so a refused caller uses no quota; 429 with `Retry-After`. | today |
| Request dedupe (`Idempotency-Key`) | Every command goes through one table that stores the key, the caller, a hash of the body, the status and the result record. A repeat gets the same status and the stored result; 409 only while the first is still running. The same key with a different body answers 422, and another caller presenting that key gets 403. A caller is the whole signed-in principal, its tenant and roles included; callers who are not signed in are one caller, so an identical request with the same key from another of them gets the first one's stored result. A command whose result carries a sensitive field is refused; it returns an id instead. | today |
| Updating a row partially | `patch(title, body)` in `operation update` is what makes it a JSON Merge Patch: a field the request carries is written, an absent one keeps its value, an explicit `null` clears an optional field. `has crud` writes that `update`, and the scaffolded handler loads the row and passes the command whole (`n.update(cmd)`); a call with values may name only some of them. Only `patch(…)` means partial: an `update` operation that merely assigns each parameter to the field of the same name is plain assignment. | today |
| Updating in a hand-written handler | `n.patch(cmd)` writes the command's fields to the row as a JSON Merge Patch, without going through `update`: the gates written on `update` do not apply, invariants and mask write gates do. A field the command does not carry is untouched. It is served by no route of its own. | today |
| A handler that returns a value | Must declare its result type (`loom.handler-return-untyped`). | today |
| The reference OpenAPI document | Rendered by the compiler from the same facts the backends render their routes from. The tag of an operation is its `api` block; its status codes are exactly what the handler and its gates can answer, the 403 of a gate inside an operation included (a frozen backend that does not yet answer it is a listed difference); its rules (gates, tenancy, invariants) are carried in the `x-rules` extension; `x-tenant-context` is declared only on a claim-sourced deployable whose model reads `currentTenant`, and a header- or path-sourced deployable declares its own tenant parameter. Each backend serves its own document, and the parity gate compares it with the reference. `ddd diff` reads it: a removed operation is breaking. There is no separate `wire-spec.json`. | today, changing |
| Infrastructure routes | `/metrics`, `/info` and `/openapi.json` answer only with the scrape token. `/info` reports the build (a hash of the generated project, written at image build), the schema (the last migration each migration chain applied) and the toolchain version. `/health` and `/ready` stay anonymous through a declared infrastructure role. `/realtime/events` (under the tenant prefix, `/{tenant}/realtime/events`, with a path tenant source) and `/files` are infrastructure too, and so are the dead-letter admin routes (list, retry, discard): like the probes and the auth handshake they belong to the deployable's runtime, stay automatic and appear in the OpenAPI document. The dead-letter routes are gated by the ordinary `policy { read DeadLetter … }` and `write DeadLetter` rules; a tenant sees only its own dead letters. | today, changing |

```text
api SalesApi {
  route GET    "/orders"            send Ordering.ListOrders
  route GET    "/orders/{id}"       send Ordering.GetOrderById
  route POST   "/orders"            send Ordering.CreateOrder
  route POST   "/orders/{id}/ship"  send Ordering.ShipOrder
  route DELETE "/orders/{id}"       send Ordering.DestroyOrder
}
// a page: rows: SalesApi.listOrders(page: p, pageSize: 10)
```

### Decided

- A record is named for its operation, with no `Command` or `Query` suffix, scaffolded or hand-written: `command CancelOrder` with `commandHandler CancelOrder(cmd: CancelOrder)`, `query GetOrderById` with `queryHandler GetOrderById(q: GetOrderById)`. A handler takes its record's name with no suffix in the model; each target adds its own suffix in generated code through the symbol plan. The OpenAPI operationId is the record name with a lower-case first letter (`getOrderById`).
- One verb, `send`, issues a command or a query, in routes and in bodies; the record's kind says whether it writes or reads.
- `id` is an ordinary record field name; a route's `{id}` placeholder binds to it by name.
- Any body may `send` a query to any context of its own deployable: it runs now, reads through the open transaction and commits nothing. A query to another deployable is refused, and a cycle of queries is a compile error.
- A route's success status is keyed by the record the route sends, one status per result record.
- A hand-written paged query handler gets the paging fields in its record and builds the page with the paged read.
- An `effect` in a query handler is an error, whether it is a resource verb or a port operation; a port `effect` in a workflow is an outside call, in a block or in a reaction.
- A route whose `send` is queued answers `202 Accepted`.
- Runtime problem codes are one family, `problem.*` (`problem.upstream-failed`, `problem.currency-mismatch`); `loom.*` is the family of compile diagnostics.
- A union result must be matched: `let r = o.close()  return r` is refused, and each arm says `return` or `fail`.
- A webhook's raw body is `application/octet-stream` in the OpenAPI document.
- Request and response records come from the context's `handlers` scaffold or are written by hand; nothing adds them to a hosted context out of sight, and the diagnostic for a missing one names the context.
- `published` governs only what one context may use of another: an api routes any record of a context it serves, published or not, provided the record uses only types the wire can carry.
- The scaffolded create record carries every client-writable field, defaulted ones optional; managed, internal, token, derived and capability-stamped fields stay out. The create form follows the record, and the author narrows both by hand after `unfold`.
- Every backend applies create defaults when the create runs; there is no `prepare` route, and form pre-fill is the ui's job (section 9).
- The request-dedupe table's rows are kept for a retention period and then purged.
- A frozen target refuses a union result it cannot render.

## 4. Workflows

A workflow is state plus entry blocks, and every block is one transaction: `create`, `on(e) by key` and `on(cmd) by key`. It is the only thing that changes more than one aggregate: it sends commands, and the sends of a block commit together. A workflow body that changes an aggregate itself is refused (`loom.workflow-changes-aggregate`). Steps, with their own undo, belong to a later language version; in `version 1` the sequence of a long process is written as reactions to events.

```text
command StartFulfilment { id: Order id }
event FulfilmentPaid { order: Order id }
published event ShipmentFailed { order: Order id }
workflow Fulfilment {
  order: Order id   stock: Stock id   account: Account id   qty: int   total: money
  create(cmd: StartFulfilment) {                       // the workflow handles its own start command; one transaction
    let h = send OrderHistory { id: cmd.id }           // a query: runs now
    order := cmd.id   stock := h.stock   account := h.account   qty := h.qty   total := h.total
    send ReserveStock  { id: h.stock, qty: h.qty }     // same database: all-or-nothing with the state write
    send ChargeAccount { id: h.account, amount: h.total }
    emit FulfilmentPaid { order: cmd.id }              // through the outbox, after commit
  }
  on(e: FulfilmentPaid) by e.order { send ShipOrder { id: order, carrier: "dhl" } }
  on(e: ShipmentFailed) by e.order {                   // compensation is an explicit reaction
    send ReleaseStock  { id: stock, qty: qty }
    send RefundAccount { id: account, amount: total }
  }
}
workflow Transfer transactional(serializable) { create(cmd: MoveFunds) { send Debit {…}  send Credit {…} } }
```

### Transactions

| Unit | Transaction | A failure leaves |
| --- | --- | --- |
| Command handler | One; joins an open one | Nothing |
| Workflow block (`create`, `on(e) by key`, `on(cmd) by key`) | One: the state write, every `send` into the same database and the outbox rows of its `emit`s commit together; `emit`s go out through the outbox after the commit. A routed or event-started block is serialized per instance and has its inbox claim in the same transaction | Nothing of the block; a reaction's trigger stays and is retried |
| `send Cmd`, target in the same deployable and database | Joins the block's transaction; returns the handler's result now | Nothing of its own |
| `send Cmd`, target in another `kind: state` database of the same deployable | Runs now as its own transaction in the target's database and commits there by itself; returns the handler's result. It carries a generated effect key (the message's id, else the request's `Idempotency-Key` with its caller, else a fresh id; then the workflow and the send's position), and the result is stored under that key in the target database, so a re-run of the block returns the stored result instead of running the command twice. The `loom.effect-in-transaction` hint marks the line, and a `transactional` workflow or a `step` block refuses it (`loom.workflow-step-cross-storage`) | The send's commit: it stays when the block fails for good, and a client retry without `Idempotency-Key` is a new request |
| `send Cmd`, target in another deployable | Refused: a command never crosses a deployable. One asks through the target's api (a `resource … kind: api` call) and tells through events | — |
| Call through `resource … kind: api`, or a port `effect` | Allowed in a workflow `create` and `on` block as in a command handler, and the `loom.effect-in-transaction` hint fires in both. In a `create` the key is made of the request's `Idempotency-Key`, its caller and the workflow, plus the call's position; in an `on` of the message id and the reaction, plus the position. Inside a reaction, which is a durable listener, the call carries that generated idempotency key, retries with backoff under the one retry policy (network errors, 5xx and 429 are retried with the same key; any other 4xx is final), then the dead letters. The called route keeps an idempotency-key store | The effect: an outside call is never rolled back |
| `transactional[(level)]` workflow | One, held from the first read, at the declared level. This is the isolation for check-then-act across rows. A send that cannot join its transaction is refused (`loom.workflow-step-cross-storage`). Every transaction the workflow opens, handlers and reactions included, runs at the declared level | Nothing |

### Rules

| Rule | When |
| --- | --- |
| A workflow changes aggregates only through commands: no load-and-mutate, no `Agg.create(…)` in a body (`loom.workflow-changes-aggregate`). | today |
| A workflow is started by its start command over HTTP, by an event (`create(e: X) by e.key`), or by another workflow sending its start command (`let w = send StartX { … }`, which binds `create`'s result or a `<Workflow> id`). Command handlers and reactions start one only by event. | today |
| A start event for a key that already has an instance is skipped and logged. A workflow that should start or continue writes an `on` for the same event beside its `create`. | coming |
| A `send` targets a context of its own deployable and runs now: in the block's transaction when the target is in the block's database, by itself when it is in another `kind: state` database. Queued work is an `emit` plus a reaction. Another deployable is reached through an api call or an event, never a `send`. There are no outcome arms: a failing `send` fails the block, and `let o = send …` binds the handler's result. | today |
| Compensation is an explicit reaction. A failure is an event, and an `on(e: <Failure>) by key` reaction sends the commands that undo what earlier blocks did. Nothing is undone automatically, and a block that fails leaves only what other transactions already committed. | today |
| Work in another deployable is an `emit` that the other side reacts to; an outside API call or a port `effect` may sit in a block, as in a command handler, and is retried and dead-lettered when it sits inside a reaction. Waiting for a webhook or an approval is an `on(e) by key` reaction that updates state. | today |
| A workflow start answers `create`'s result: 200, or 201 where its api says so (`httpStatus StartShip -> 201`). The start route and the reply are visible source (section 3). There is no `202`, no `Location` and no run. The client follows progress by reading the instance's state fields: `W.instance(id)` is a scaffolded query an api must route, and the page primitive `InstanceView` shows those fields. | today |
| No automatic retry of a lost version race or a refused serializable commit inside a request: 409 or 503, the client decides. No lock construct; row-version checks only. | today; the 503 is coming (it answers 500) |
| `step`, `undo` and `final` are not part of `version 1`: the grammar refuses them, and the diagnostic says workflow steps come in a later language version and points at the reaction pattern. | today |
| Stateless reaction: a workflow with no fields and only keyless `on` entries. No state table, sends are fire-and-forget to the dead letters. `persistedAs: eventLog`, `apply` and a header `requires` are each refused in one. | today |
| Stateful workflow: fields, an instance row per key, `by` on every event entry. | today |
| Test statements: one `settle` (it waits until every listener has finished or parked as a dead letter), `expect(settle).toPark()`, `fail send X`. | today |

The delivery core runs on node before `version 1`.

### Decided

- A read inside a workflow body sees the rows as the body has already changed them.
- In the block's single write a newly created aggregate is written before any row that references it.
- The `loom.effect-in-transaction` hint fires for an outside call inside a command handler, a `transactional` workflow or an `on` body; it is never an error, and reads are never flagged. A port `read` is a read and a port `effect` an effect; an api resource `get` is a read and every other verb an effect.
- A frozen backend commits each `send` of a workflow block on its own, a listed known difference.
- A workflow's instance key is the pair (tenant, key).
- A workflow instance carries the starter's operating tenant, or the starting event's tenant. An instance started by a tenant-less event has no tenant, and a gate on it reads token permissions only (section 8). Instances are read through the tenant floor plus the workflow's header gate; a workflow has no policy levels of its own.

## 5. Events, channels and time

Every server-side listener is durable: an event's commit writes one outbox row per listener, and each listener runs afterwards in its own transaction until it succeeds or parks. The one exception is an event carried only by `retention: ephemeral` channels, whose listeners, server-side ones included, are at-most-once. When one event is carried by a durable channel and an ephemeral one, its server-side listeners stay durable while any carrying channel is durable, and only the readers of the ephemeral channel itself (browsers, other deployables on that channel) are at-most-once. Owner: "Durable stays durable". `retention:` is required on every channel and has no default: a bare channel would otherwise turn an event's durable listeners at-most-once without anyone writing so. A `channel` is a topic: transport only, never a recipient, carrying events and never commands, and it keeps its two validated knobs, `delivery:` and `retention:`. It is needed only between deployables or pods; it names no tenant.

```text
context Sales has multitenancy {
  event OrderPlaced { … }                  // only Sales may listen
  published event OrderAccepted { … }      // other contexts may listen
  channel OrderFeed { carries: OrderAccepted  delivery: queue  retention: log }
}
workflow ReserveOnAccept { on(e: Sales.OrderAccepted) { send ReserveStock { … } } }   // stateless reaction
workflow Invoicing { … create(e: Sales.OrderAccepted) by e.order { … } }             // stateful, keyed
storage bus { type: redis }
channelSource orderBus { for: OrderFeed, use: bus }
deployable api { … channels: [orderBus] }
policy { read DeadLetter requires currentUser.permissions.contains(ops)  write DeadLetter requires currentUser.permissions.contains(ops) }
context Platform { event NightTick { at: datetime } }                                  // no multitenancy: the event has no tenant
ui Web { on Sales.OrderAccepted(e) { toast(…) }   on OrderBoard.updated(k) { refetch(OrderBoard) } }
```

| Construct | Rule | When |
| --- | --- | --- |
| `event`, `published event` | Internal by default; a cross-context listener on an internal event is a compile error. No `emits` clause, no context map. | today |
| Durable listeners | Projection fold, workflow `on`, event-started `create`, reaction. Retried with backoff under the one retry policy (decided once, overridable per deployment, never written in the model), then that listener's row parks. The HTTP reply does not wait. | today, changing |
| At-most-once listeners | An event carried only by `retention: ephemeral` channels: each listener, server-side ones included, runs once after the commit as the system principal, in the tenant the event was raised in; a failure is logged and not retried, and nothing parks. While any channel carrying the event is `work` or `log`, its listeners stay durable. | today |
| Ordering | Per listener and per key (`by`); a parked row holds back later rows of that key. Keyless listeners are unordered. Order among listeners is undefined. | today |
| One `__outbox` for events; `__inbox` for claims | Columns include `order_key`, `tenant`, `correlation_id`, `causation_id`, `origin`. `__inbox` stays a separate table. | today, changing |
| Delivery inside a deployable | A deployable's own listeners are delivered locally at commit, never through the broker. A listener added in a new version sees events from its deployment on. | coming |
| `channel X { carries: … delivery: … retention: … }`, `channelSource`, deployable `channels:` | A named route for events: `delivery:` is `broadcast` or `queue`, `retention:` is `ephemeral`, `log` or `work` and is required (a channel without it is the error `loom.channel-retention-missing`, which names the three values and says `ephemeral` can lose events), and the compiler validates the pair. `channelSource` binds the channel to a `storage` (Redis, RabbitMQ, Kafka). On Redis, `delivery: queue` and `log` or `work` retention use Streams with consumer groups, and `delivery: broadcast` with `retention: ephemeral` uses pub/sub. Four compile errors keep listings honest. A channel no deployable reads publishes to the outside. A new broker listener starts at the earliest retained event; the inbox drops duplicates. Another deployable is told through such a channel, and asked through an api resource (section 4). | today |
| Browser backplane across pods | An event reaches browsers on every pod when a `delivery: broadcast` channel carries it and the deployable lists that channel's `channelSource`, bound to a broker `storage` such as Redis (`channel Live { carries: OrderAccepted  delivery: broadcast  retention: ephemeral }`); a tenant's event reaches that tenant's browsers. With no such channel a browser listener is in-process only, and a warning is raised when a ui listens to an event no broadcast channel carries. A ui may listen to a tenant-less event on a `delivery: broadcast` channel: one message reaches every signed-in browser, and a masked field on such an event is an error. | today |
| Listener inputs | A listener sees only the event's declared fields; there is no `EventMeta` in `version 1`. The runtime still records origin, causation, correlation and time for logs, audit and dead letters. | today |
| Masks on event fields | `mask unless` on an event field is allowed, written on the field, and applied wherever a stored payload is shown (dead letters, outbox views). A masked state field folded from an unmasked event field is an error unless the applier writes the value as `exposed(…)`: a caller could rebuild the value from the event stream. A masked event field on a channel a broker carries is an error unless every `emit` of the event writes it as `exposed(…)`: it would be published in clear, and the receiving deployable applies its own rules; delivery inside one deployable is unaffected. `exposed(…)` accepts the one exit it is written at, and warns on every build. | today, changing |
| Dead letters | The built-in aggregate `DeadLetter`, read model-side with `DeadLetter.all()`, with automatic list, retry and discard routes (runtime infrastructure, section 3), all gated by ordinary `policy` (`read DeadLetter requires …`, `write DeadLetter requires …`). `d.retry()` re-runs the message as its original origin; `d.discard()` drops it. A tenant's dead letters are its own; those of a tenant-less event belong to no tenant. | today |
| Browser listeners | The ui listens to published events directly; no ui channel. A listener may only `toast` and `refetch`. A payload-free notice per read model drives `on <ReadModel>.updated`. When the source aggregate has an `own` or `local` row rule, browsers get only that payload-free notice: a refetch works, and reading `e.<field>` in the listener is an error. The source of an event a workflow raises is the workflow itself, so its gates decide. A tenant-less event whose source data is gated or row-ruled reaches browsers as that payload-free notice (name and id), and the browser refetches through the authorised read. A folded projection over such a source must carry its own row rule, written as the same `policy` line (`allow local on QuoteBoard as b when … where …`; a projection is accepted there), or is refused. On reconnect, one refetch; no replay. In a system with a tenant registry a ui listens to a tenant-less event only through a `delivery: broadcast` channel; a system with no tenancy keeps the single-replica warning. | today |
| Event tenancy | An event declared in a `has multitenancy` context has a tenant, taken as per-message envelope metadata from the emitting frame (`unfold` prints the tenancy word on each of its aggregates and events); an event in any other context has none, and a tenant-less event with a field that names tenant data is an error. A timer's event is tenant-less. Listeners run in the event's tenant, including a listener in a tenant-less context of a tenant's event; `requires` on an `on` listener is refused and folds are allowed. A tenant write from a frame with no tenant is an error outside a `with` block. A projection folding both tenant-owned and tenant-less producers is tenant-scoped, and a tenant-less event is stored once in a shared side table that tenant rows read at query time. | today |
| Events between tenants | The only way to emit into another tenant is `with currentTenant = partner { emit ProductChanged { … } }`; a channel never names a target. The emit passes while the two tenants are linked, as the partnership rows look inside the emitting transaction (section 8), and answers 403, the same as for an unknown tenant, when they are not. There are no exceptions and no emit-specific construct. The caller is gated by the operation's own `requires`; no policy rule is written for emits. A `with` block whose body is only authorised cross-tenant emits is ordinary business: no warning, and each emit is audited as a cross-tenant delivery. A frame that has no tenant (a timer, a tenant-less listener, the founding listener) enters a tenant with the block audited and not warned, and its emits need no link check. The link check reads the partnership rows of the emitting deployable's tenancy: a cross-tenant emit from a deployable whose tenancy has no `partnership` entry is a compile error, unless it comes from a tenant-less frame. Fan-out is a listener looping over its partner rows and emitting inside the block. A failing emit fails the listener's delivery like any failure (retry, then the dead letters); a target tenant deleted before delivery drops it with a log line and a metric, no dead letter. Only the system and the sending tenant cross, as the CloudEvents extension `fromtenant` into the delivery row and the audit, never into handler code, and `causedBy` keeps the user who caused the work. | today |
| Stored-event compatibility | Only event-sourced events are checked: a new field is optional or has a constant default, and any other shape change is refused (`loom.migration-stored-event`). Published events: a documented rule, no check, no versions, no upcasters. | today |
| `timerSource` / `cron:` | A tick is an ordinary event carrying `at`. One tick per scheduled time across replicas, UTC, one catch-up tick after downtime. There is no `in:` or `overlap:` clause. | today |
| Test clock | Tests move time: `advance <duration>` in a `test e2e` body sets the one clock provider of the generated runtime (timers, `now()`, expiry) through a hook the harness contract names. Timer period maths does not read the database clock, and there is no production route that moves time. | today |

A cross-tenant emit, gated by the operation's own `requires`:

```text
operation tell(partner: Org id) requires currentUser.role == manager {
  with currentTenant = partner { emit ProductChanged { category: id, name: name } }
}
```

### Decided

- The consumer inbox is one table, `__inbox`, keyed by one text consumer key per listener; every in-process consumer claims in the same transaction as its effects, event-sourced workflows included.
- Events and locally sent commands share one `__outbox`, one relay and one retry-and-park rule; the receiver claims a command in the same `__inbox`. An outbox row in an old event shape fails to decode, is retried, parks and shows among the dead letters; a deploy does not drain the outbox first.
- No work is silently lost: something that fails is answered as a failure, or the work is kept, retried and visible (parked); it is never answered as a success and dropped.
- An event-started `create(e: X)` without `by` is a compile error: its start would be a forgeable public entry.
- An internal event may ride a channel only when every deployable reading it hosts its context; an event that leaves the system must be `published`.
- A timer's tick is listened to keylessly.
- Broker topology names and the event `source` carry the system's own name.
- A storage or timer knob that does nothing is refused with an error until it is wired.
- The four channel compile errors: a listener whose event reaches it on no listed channel; two listed channels carrying an event the deployable listens to (except a durable channel beside a `broadcast` + `ephemeral` one: the durable one feeds server listeners, the other browsers); raising an event on a carrying channel the deployable does not list; a listed channel the deployable neither reads nor publishes. One event may travel on several channels.

## 6. Reads

Reads are typed predicates the compiler turns into SQL; whatever cannot be pushed to the database is refused with a diagnostic, never run in memory silently.

```text
retrieval ByCustomer(c: Customer id) of Order { where customer == c  sort: [placedAt desc] }
criterion Overdue(asOf: date) of Invoice = dueOn < asOf && status == Open
projection OrderBoard { order: Order id  customer: string
  from Order as o  join Customer as c on o.customer
  select order = o.id, customer = c.name }
```

| Construct | Rule | When |
| --- | --- | --- |
| `retrieval`, auto `findAll`, `paged`, `sort` | Filters are typed expressions. Reads go through the aggregate's own name; there is no `repository` declaration (`repository X for Y` is an error). | today |
| Read verbs `Order.get(id)` (404) / `Order.find(id)` (`T?`) / `Order.getBy(sku: s)` / `Order.findBy(…)` / `Order.all(C, sort:, page:)`, and the write `Order.remove(x)` | Replaces declared finds. The receiver is the aggregate's name, like `Order.create(…)`, `P.all()` and `W.instances()`; this is not active record: there is no `order.save()` and no instance-side load, the unit of work still saves at exit and `remove` is the only explicit write. Zero-argument `Order.all()` only in a handler returning `paged`. | today |
| `criterion` | Named, reusable, pushable. | today |
| Following `X id` in a read | The compiler plans a bulk load or a join; a hand-written by-ids read is two queries, not N+1. | today |
| Query-time `projection` (`from / join / select`), incl. the dashboard aggregates | Aggregated in SQL. | today |
| Folded `projection` | A read model updated by events, after commit. A folded projection added in a generation, over events already stored, must state its initial fill or the generation is refused: a migration step `OrderBoard := select o.id, o.total from Order as o` over the current rows, or `OrderBoard empty`, and `migrate add` refuses without one. | today |
| Projection reads `P.all()`, `P.get(key)`; workflow reads `W.instances()`, `W.instance(key)`; `Order.history(id)`, `Account.events(id)`, `DeadLetter.all()` | Stdlib read verbs their owner contributes; a scaffold macro writes the handler and route as source. `Account.events(id)` returns a typed union per event-sourced aggregate (`AccountEvent`, here `Deposited or Withdrawn`), flat on the wire like every union: each element carries the event's declared fields plus `occurredAt` and `version`, so an event such an aggregate folds may not declare a field of either name. All list reads are paged: history returns `paged AuditEntry`, and `W.instances()` and `P.all()` are legal only in a handler returning `paged`. A page reads a projection only through an api operation and a `use` handle. | today, changing |
| Masks on every read path | One fact decides where a mask applies, projections included. For a caller a mask hides a field from, selecting the field answers it masked, and filtering or ordering by it is refused with 403. | today, changing |

### Reading another context's data

| Route | Rule | When |
| --- | --- | --- |
| `send Catalog.GetProduct { … }` | From any body, to any context in the same deployable, under the caller's principal. To another deployable: refused. Query cycles between contexts: refused. | today |
| A local copy folded from published events | The cross-deployable answer. | today |
| An `api` resource or a port | For another deployable or an outside system. | today, changing |
| A projection that joins a sibling context's aggregate | Contexts of one subdomain may join each other's aggregates in a projection's `from` / `join`, with no declaration. Every field is readable; the producer's policy, masks, row rules and tenant scope apply inside the join, and a caller without the producer's read permission gets the rows with the joined fields empty. One storage: one SQL join over the producer's table, with no database view. Two storages in one deployable: two queries and a merge through the producer's generated read port. The model does not change when the deployment does. A join between a multitenant and a tenant-less context takes its floor from the tenant side, and a tenant-less read model joining tenant rows is an error. | today |
| A projection that joins a context of another subdomain, or across deployables | Refused (`loom.projection-foreign-source`). Across deployables the read goes through the owner's api, even on a shared database. | today |
| Holding another context's id (`Catalog.Product id`) | Allowed with no marker, and a guarantee only inside one database: a save runs the producer's ordinary by-id read as the caller (gate, row rules, tenant floor), a row the caller could not read is refused like a missing id, and where holder and target share one database the id also has a foreign key (section 2). Across databases or deployables the field says `unchecked` (`product: Catalog.Product id unchecked`, a modifier on `X id`, `X id?` and `X id[]`), and a cross-context id there without it is a compile error naming `unchecked` and co-location as the fixes. An `unchecked` id is stored as given, with no probe and no key, and may dangle; following it types as `X?`. On a same-context id it is a warning on every build, and assigning from it into a checked `X id` is checked when the row is saved, like any other value. A holder that is `shape: document`, embedded or event-sourced has no probe, so its cross-context id is `unchecked` too. Switching a field to or from `unchecked` is a recorded migration step (drop or add the constraint). A frozen target refuses `unchecked`. A foreign id opens no data. | today |
| `exists` over another context's aggregate | Allowed where the two contexts share one database: every deployable hosting the enclosing context also hosts the other on the same storage. The subquery and the in-app gate read the other context's rows inside its read scope (tenant floor, row rules). Anywhere else it is a compile error naming the storage. This is how `has sharing(partners: Partner)` reads the partnership rows from another context. A frozen target refuses it. | today |

### Decided

- A query may test membership and substrings in the database: `ids.contains(col)` (an array parameter against a column) becomes SQL `IN` / `= ANY`, and `this.name.contains(q)` is allowed, case-sensitive like `startsWith`, with the missing-index hint. `toLower()` is queryable, so a case-insensitive search is written out (`this.name.toLower().contains(q.toLower())`).
- A joined row the caller may not read leaves the joined fields empty; the row itself is still returned.
- On an optional column a query answers as the same expression does in memory: a row with an empty value matches `!=` and `!contains`. The SQL is null-safe, so a criterion gives the same rows in the database and in memory.

## 7. Concurrency, transactions and idempotency

There is no lock construct and no automatic retry inside a request. An aggregate that opts into optimistic concurrency separates its writers by row version; one that does not is last-write-wins. The cost of contention lands on the client as a 409.

| Mechanism | Rule | When |
| --- | --- | --- |
| Row version | Opt-in through `is optimisticallyConcurrent`: a write checks the version it read, a client `If-Match` is honoured, and a mismatch answers `ConcurrencyConflict` (409). An aggregate without it is last-write-wins, with no diagnostic. | today |
| Lost race with no `If-Match` | Answers 409; the client decides. | today |
| Save-time preconditions | `precondition onUpdate persisted.status == Draft else AlreadySubmitted` makes a transition hold under concurrent edits. | today |
| Unit of work | A command handler is one transaction and reads inside it. A workflow block (`create`, `on`) writes its own state row, the commands it sends into its database and its outbox rows once, at its end, in one short transaction; a non-`transactional` block holds none while it reads. A save of a row loaded earlier only updates it: when another request deleted the row in between, it stays deleted and the save answers 404, or 409 where the aggregate is `optimisticallyConcurrent`. | today |
| `transactional[(level)]` on a body | Holds the transaction from the first read. `transactional(serializable)` is the documented answer for check-then-act across rows. A refused serializable commit is not retried (503). A command handler states its level with `isolation(<level>)`; the default is the data source's `isolationLevel:`. | today; the 503 is coming (it answers 500) |
| Multi-aggregate atomic change | A workflow block whose sends all target the same database commits them together; `transactional` adds the isolation level for check-then-act. | today |
| `unique (…)` | The only declarative cross-row guarantee. | today |
| `loom.effect-in-transaction` | A hint when an outside call precedes the commit. | today |
| Idempotency of requests | See request dedupe in section 3: the outcome and a body hash are stored, not the body. | today |
| Idempotency of effects | Every port `effect` receives a generated key: the message id, else the request's `Idempotency-Key` with its caller, else a fresh id; then the handler and the call's position; it is sent as `Idempotency-Key` on api resources. | today for ports; the key on api resources is coming |
| Idempotency of listeners | An inbox mark per listener and message. | today |
| Semantic lock | A `Pending` status plus a `precondition`: the documented countermeasure in place of isolation between the reactions of a saga. | today |

### The stock answers to contention

Each of these is written by hand today.

| Need | Answer | When |
| --- | --- | --- |
| An invariant across rows that share a key (bookings of one practitioner on one day) | A registration aggregate per key that holds the entries as parts, so the invariant is inside one aggregate and its version serialises writers. | today |
| A hot counter (stock, seats) | A reservation aggregate that spreads the counter. | today |
| A gapless number series | A counter aggregate per series; correct and contended. | today |

**Not planned.** A posting engine for truly hot accounts, such as a bank's ledger core. Such engines are hand-built for one use; a Loom app reaches one through a port.

### Decided

- On an `optimisticallyConcurrent` aggregate every routed operation bumps the row version, including one that changes no field.
- A body that holds a transaction states its isolation level; a workflow without `transactional` holds none. Inside a `transactional` workflow a handler that names a different level is refused; a handler's own level applies when it commits alone.
- `ctx.idempotencyKey` hands the effect key to a hand-written body. Mail is at-least-once.

## 8. Authorization, identity and tenancy

**One word: tenant.** Every keyword, runtime name, test form, generated name, diagnostic and doc says "tenant", with no aliases: `currentTenant` (the tenant a request operates in, mirroring `currentUser`; `with currentTenant = x { … }` enters another), `in { tenant: acme }` in an e2e test, the `x-tenant-context` header, `tenantId` on rows. The registry aggregate keeps its author's domain name (`Org`, `Workspace`). The old spellings (`organizationContext.org`, `in { org: … }`) are errors that name the new one (`loom.removed-organization-context`). `scripts/rename-tenant.mjs` applies the rename to a tree and is safe to re-run. <!-- rename-tenant:keep -->

A read is admitted by one formula, compiled into the query on every backend:

```
read(p, X) = Base(X) ∧ Reach(p, X) ∧ (Floor(p, X) ∨ Across(p, X)) ∧ ¬Deny(p, X)
```

Base is the aggregate's own filters, Reach the caller's permissions, Floor the tenant, Across a share record or the registry rung, Deny always wins. Writes follow the same shape.

```text
deployable portal { … auth: required  tenant: user.tenantId }
subdomain Platform {
  tenancy using Organization {
    membership using Member(manage: membersManage, founderRole: owner)
    partnership using Partner(manage: tenantsLink)
  }
  context Directory { aggregate Organization { name: string } }
  context People has multitenancy { aggregate Member { title: string }  aggregate Partner { note: string } }
}
subdomain Sales {
  permissions { ordersRead  ordersCancel implies ordersRead  ops  support  membersManage  tenantsLink }
  roles { sales grants [ordersRead]  customer grants [ordersRead]  ops grants [ordersRead]  owner grants [membersManage] }
  sensitivity { pii }
  context Quoting has multitenancy {
    aggregate Quote { customer: Customer id  margin: money mask unless currentUser.role == sales }
  }
}
policy {
  allow local on Quote as q when currentUser.role == customer where q.customer == currentUser.customerId
  allow on Organization when currentUser.permissions.contains(support)
  allow write on Category as c where exists CategoryShare as s where s.category == c.id && s.grantee == currentTenant && s.write
  write DeadLetter requires currentUser.permissions.contains(ops)
}
```

### Authorization

| Construct | Rule | When |
| --- | --- | --- |
| `roles { admin grants [ordersCancel]  clerk grants [ordersRead] }` | The catalogue of per-tenant roles beside `permissions { }`: one catalogue per system, merged across subdomains: any tenancy may use any role, and a role means the same grants everywhere. A role is written as a bare catalogue name, typed by it (`currentUser.role == clerk`), and a string is an error, as for `Currency`. Inside a tenant where the caller is a member, the role's grants apply, not the token's `permissions`; the token's permissions apply where no membership does (rule-admitted entry, systems without membership, the rung `when` of a cross-tenant admission, which accepts `permissions.contains`). Three tiers: a member gets their membership role and its grants; someone who is not a member of the tenant (an entry by registry rung or share record) gets no role, role gates refuse and only the token's permissions apply; a system whose tenancy has no `membership` entry uses the token's `role` claim, compared as a catalogue name (a value outside the catalogue counts as absent), with that role's catalogue grants beside the token's permissions. Inside `with currentTenant = x { … }` in a request, the tier is read for `x`: the caller's membership role in `x` with that role's grants, looked up, or no role when they are not a member of `x`. A role outside the catalogue grants nothing. The session probe reports the effective permissions, and an operation's client gate that reads `currentUser.isSystem` is not shipped to the client (the system principal never drives one). | today |
| `permissions { }` with `implies`, `requires` gates, `policy { }` read ladders, named policy functions | Policy functions are inlined into SQL; must be queryable and non-recursive. | today |
| `policy { read X requires … }`, `policy { write X requires … }` | A gate on every read, or every write, of an aggregate, built-ins included. A delete is a write: a destroy is admitted by its own `requires` or the write gate, and, like every write on an existing row, first passes the row's read gate; under `denyByDefault` it needs one. Row scope still decides which rows a write reaches. | today |
| Row rules `allow own`, `allow … when` | `when` reads the caller only and runs before the query. A caller matching no `when` of an `own` or `local` rule reads nothing; a registry rung only adds, and a caller it does not admit keeps the default, their own tenant's rows. Without a tenant the floor is every row: `own` is every row the caller created and `local` every row. | today |
| `allow local on X as x when … where …` | Narrows a role to some rows inside the tenant. A plain row rule only narrows: reaching other tenants takes a share record or the registry rung. | today |
| Share rules `allow [write] on X as x where exists S as s where …` | Written with no level and no marker. The rule is legal only when the compiler proves from it that `s` is a share record: it belongs to the shared row's own tenant (`s.tenantId == x.tenantId`), it is addressed to the caller, and only its own tenant can write it. Anything else is an error. When a rule grants write through a share record, the record's `create` carries a `requires` proving its creator may write the shared row. | today |
| `allow [write] on X when …` (the registry rung), share records | Only a share record (which leaves its tenant only through `has sharing(partners: …)` and a live partnership) and the registry rung widen access across tenants; a field-based row rule such as `allow read on Invoice as i where i.sharedWith == currentTenant` is refused, and there is no `crossTenant` word. The rung only adds access. Its `when` may read the caller's token permissions (`currentUser.permissions.contains(support)`), so a support rung needs no stored record to be admitted; entering a foreign tenant still writes the access record below. The rung form (`allow on Org when …` reads, `allow write on Org when …` writes) reads the caller only. Entering a foreign tenant writes the built-in `AccessRecord`, the rung and the share rule alike; there is nothing to declare, and like `DeadLetter` it is refused (403) until a `policy` line gates it. | today |
| Gates on tenant-less data | A gate on tenant-less (shared) data, including tenant-less dead letters, may read token `permissions` only; `currentUser.role` and `currentTenant` there are errors, because the role is the one in the caller's operating tenant. | today |
| Writing a registry row | Renaming or deleting a tenant is admitted by the caller's role in that tenant (`allow write on Org when currentUser.role == owner`), and a registry row's own filter keeps it visible to its own tenant only. | today |
| Creating a registry root | Creating a new organization must be gated: a `write <Registry> requires` gate counts, and so does a `requires` on the create itself; a model with neither is an error. Tenants are created by seed data or by a system admin, so the registry create is gated by a token permission only (a role gate cannot pass, because the new row has no tenant), and there is no self-service tenant sign-up in `version 1`. | today |
| Absent claim | Unknown in every authorization predicate; a grant admits only on true. | today |
| `is shareable` | Row sharing to one person of the row's tenant: the share has no tenant grantee and counts only while the grantee operates in the row's tenant, so a plain share never takes a row out of its tenant; with membership, a person grantee must be an active member of the sharing tenant (403 otherwise); masks still apply. A share always shows the row, even to a role limited to its own rows; a write share allows the edit; deny still wins. A shared row is read from the grantee's own tenant: it needs no tenant switch and no access record. | today |
| `has sharing(partners: Partner)` | `Partner` is the aggregate the tenancy block's `partnership using` entry binds. A tenant grantee must be a partner of the sharing tenant, or the share answers 403. A tenant share counts only while the two tenants are partners: reads, write shares, the share's own visibility and cross-tenant emits stop on an unlink, the share row stays on record, and it counts again on a re-link. Each side checks its own `Partner` row through the tenant floor. `partners:` naming an aggregate no `partnership using` entry binds is an error naming the fix. | today |
| `mask unless <caller predicate>` | Redacts a field to `null`. | today |
| `enforcement: denyByDefault \| opt` | `denyByDefault` is the default: an ungated aggregate is refused (403), built-in aggregates included. | today |
| `sensitive(<tag>)`, `sensitivity { … }` | A model that tags fields declares its tags in a subdomain's `sensitivity { pii, phi }` block, merged across files like `permissions`; an uncatalogued tag is an error. Generated machinery never copies a tagged value into logs or traces. Every clause says whose data the field is: `of <reference>` (`sensitive(phi) of patient`), or `of this` for the row itself. Owner (24 Dec 2026): "The author must write whose data a sensitive field is … Leaving it out is a compile error; Loom does not guess." It holds audited or not, so adding `readAudited` later breaks no field. In `version 1` audit entries store a sensitive value in clear and the trail is read only through `read AuditEntry`, gated by an auditor permission. `shreddable`, `encrypted by` and sealing audit copies under the subject's key come after `version 1`. | coming |
| The caller on every copy | Audit, logs, event origin and traces carry `{id, role, permissions, homeTenant, operatingTenant, isSystem, causedBy}`; a delivery between tenants carries only the system and the sending tenant. | today |

### Identity

**Loom is not an identity provider.** It uses one as infrastructure (Keycloak in the generated stack) through the OIDC code flow with PKCE and refresh rotation. That works today. Signing out ends the session at the identity provider too, through its `end_session_endpoint`; where a provider has none, the next sign-in asks for the password again (`prompt=login`). There is no setting for it in `version 1`.

| Item | Rule | When |
| --- | --- | --- |
| Users, credentials, MFA, password reset, social login | The identity provider's job. | not planned |
| Identity is global; everything about a person is tenant-owned | `is tenantMembership` (written by the tenancy block's `membership using` entry) gives `user`, `role`, `name`, `email`, `status`. `name` and `email` are `internal`: never on the wire, resolved at read time for callers allowed to see them, and a model with the capability catalogues the `pii` tag. No system-wide profile. `currentUser.role` is the membership role in the operating tenant. Membership rows are the only source of entry and role: the login token decides identity (`sub`), the home tenant (the deployable's `tenant:` source) and `permissions` (token-global; inside a tenant where the caller is a member, the role's grants apply instead), and membership decides entry into the operating tenant and `currentUser.role` inside it. A declared service principal is a member of every tenant by its declaration (below). | today |
| Joining a tenant | Membership and per-tenant roles live in the application: the identity provider only signs people in, and a membership the provider writes is an adapter after `version 1`. A member joins through a pending membership row addressed by e-mail: a holder of the member-management permission enters e-mail and role, and the first sign-in with that verified e-mail (case-insensitive) activates it. There is no accept step, no `Invite` record and no invite link, and a pending row expires after 14 days (a row with no invite time, such as a seed row, does not). The bind needs `currentUser.emailVerified` true, so the `membership using` entry requires `email`, `emailVerified` and `permissions` in `user { }`. Inviting, changing a role and revoking are gated by `currentUser.isSystem || currentUser.permissions.contains(<manage>)`; the revoke operation is `revoke()` (status `revoked`), since `remove` is the repository's read name. With `founderRole:`, only a caller who holds that role in the tenant, or the system principal (`isSystem`), may give it or take it away: the permission alone does not admit inviting with it, changing a role to or from it, or revoking or erasing a member who holds it (`leave()` and the founding listener are unchanged). An invite takes a role of the `roles { }` catalogue and a value with the shape of an e-mail address, and a role change a role of the catalogue; anything else is refused (422) naming the field. A tenant holds one membership of a person: an invite to an address it already holds an active row for, or a pending unexpired one (compared case-insensitively), answers 409 and changes nothing; a sign-in binds at most one pending row per tenant and none where the person is already active. No invite mail is built in: creating the row raises a `MemberInvited` event the author may send mail from, and `notify:` comes after `version 1`. The member's name is copied from the token at first sign-in. | today |
| Managing members | Gated by a named permission (`manage: membersManage`, granted by roles in the catalogue). Member names and e-mails are visible to nobody until a policy names readers (`profileReaders:`). The last owner may leave, be removed or be demoted: the tenant is then reachable only through the system admin's rung. | today |
| The founder's membership | Founding is an ordinary listener that names the new tenant. The registry lives in a context without `has multitenancy`, so the `tenancy using` block declares `published event <Registry>Founded { tenant, owner }` (`OrgFounded` for `Org`) and its `create` raises it with no tenant. The registry's `create` takes an input-only `owner` parameter, the first owner's e-mail: it is not stored on the registry row, and the event carries it as `owner`, tagged `sensitive(pii)`; the `membership using` entry writes the listener that enters the new tenant with `with currentTenant = e.tenant { … }` and sends the owner's pending membership row, which `unfold` shows. The listener skips when the event has no owner (a seeded or admin-created tenant). `founderRole:` takes a catalogue name, and the `membership using` entry requires a `roles { }` catalogue: without one it is an error. | today |
| A caller with no membership | A request into a tenant answers 403 for a caller who has neither an active membership there nor a share record or registry rung admitting them, in the home tenant too and whether or not the handler reads `currentUser.role`. The session probe (`GET /api/auth/me`, which reports `role: null` without a membership) and the caller's own memberships read are exempt, and so is the registry create. An anonymous caller passes `requires true` routes and has no tenant. Self-service sign-up therefore goes through the identity provider and a platform place that creates the membership. A declared service principal (`user Janitor { role: janitor }`) is a member of every tenant by its declaration, with the role the declaration names, typed by `roles { }`: no `Member` row is stored and nothing is backfilled, the role's grants hold unchanged, and history names the actor from the declaration. A tenant cannot change or remove it. | today |
| Erasing a person | A gated `erase` on the membership row; audit rows are never rewritten, and their sensitive values stay until the retention purge removes them. | today |
| Callers in tests and the conformance gate | Presented as ordinary signed tokens from a mock OIDC issuer the server trusts; there is no bypass header. | today |

### Tenancy

| Construct | Rule | When |
| --- | --- | --- |
| `tenancy using Org { … }`, `has multitenancy`, `is tenantOwned`, deployable `tenant:` | A system's tenancy is one block in the subdomain that owns the registry: `tenancy using Org { membership using Member(…)  partnership using Partner(…) }`. The block is the one place the registry is named, and every binding of a runtime concept to an author's aggregate is a `using` entry in it. There is no system-level block and no nesting or override. The registry is flat (no `parent`); the block writes `is tenantRegistry` on it, `unfold` prints it, and an author never writes it (an authored `is tenantRegistry` is an error that points to the block). The registry name is bare (`Org`) and qualified (`Directory.Org`) only when it is ambiguous, never by subdomain. A context joins a tenancy with `has multitenancy`: with one tenancy in the system that is all it says; with several it names one by its registry (`has multitenancy(Lab)`), and leaving the name off then is an error that lists them. A context belongs to the tenancy it joins, else to the tenancy of its own subdomain, else to none, and one that belongs to none is shared. With several tenancies, contexts of two of them never refer to each other, and a shared context doesn't refer into a tenancy or read `currentTenant`: each refusal names both tenancies and the way out (move the declaration to a subdomain without a tenancy, or use an event or an api call). An event a shared context publishes may be listened to from every tenancy. Two registries never share a name. A deployable, a gateway, a ui and an api serve one tenancy each (two is an error), a deployable that hosts only shared contexts serves none and takes no `tenant:`, and generated projects are single-tenancy. Two tenancies that read one claim warn. The spellings `tenancy of <Registry>` and `tenancy by user.<claim> of <Registry>` are removed and refused with an error that points to the block (the claim half of the latter is `tenant: user.<claim>`). A context `has multitenancy` (a macro) gives every declaration in it a tenant: `unfold` prints `is tenantOwned` on the context, which applies to every aggregate and event in it, and a hand-written `is tenantOwned` outside such a context stays legal, so a mixed context can be written by hand. The erasure records the `membership using` entry writes beside the member aggregate (`MemberErasure` and its `MemberUserErased` event) stay shared even there: an erasure request spans every tenant the person belongs to. A context without the word is shared data by design, with no marker: a tenant-less aggregate or event holding a reference to tenant data is an error, and `ddd parse` and the contract list the shared contexts. A registry in a `has multitenancy` context is an error that says to move it to its own context. A registry row keeps its own filter (visible to its own tenant only, plus the registry rule and an active membership in that tenant) and its events are tenant-less. With membership a claim source stays allowed as the default tenant: `tenant: user.<claim>` names the tenant a request lands in by default, membership still decides entry, and a path or header may name another tenant the caller is a member of. On a deployable with `tenant: path "tenant"` the page URL carries the tenant too (`/0192f1c4/orders`), so the shell and links keep it. A deployable hosting both kinds with `tenant: path "tenant"` serves tenant-less routes outside the `/{tenant}` prefix; they need sign-in and their own gate and are exempt from the no-membership 403. The value of a header or path source is the tenant id only. A frozen target takes the respellings that flow through (the tenancy block, `tenant: user.x`, `has multitenancy`) and refuses `tenant: header` and `tenant: path`. How a request names its tenant is chosen per deployable, and a deployable serving tenant data without `tenant:` is an error: `tenant: user.tenantId`, `tenant: header "x-tenant"` or `tenant: path "tenant"` (`GET /0192f1c4/api/invoices`, the tenant id in the path); a listener-only deployable needs none and takes the tenant from the event. The chain: `tenant:` reads a tenant id from the request, the registry resolves it (exists, not deleted, the switch gate: membership, share record, registry rung), the result is `currentTenant`, which stamps, filters and emits read, and only `with currentTenant = x` changes it. A header or path value only names the tenant and passes the same switch gate as `x-tenant-context` (membership, share record, registry rung), so it needs `auth: required`. Only a claim-sourced deployable has a home tenant: on a header- or path-sourced deployable entry is admitted by membership, a share record or the rung, and policy reads `currentTenant`, never the claim. Data visibility is flat: my tenant's rows. Rules only add to it. | today |
| Flat registry, `currentTenant` | The registry has no hierarchy and no `parent`; a registry row is visible to its own tenant only, and to a caller with an active membership in it (a derived addition to the registry's read filter when the tenancy has a `membership` entry). An app that wants a hierarchy keeps an ordinary field with no access meaning. | today |
| Partnership: links between tenants | `partnership using Partner(manage: tenantsLink)` in the tenancy block names an aggregate that holds the link. A link is two tenant-owned rows, `Partner { tenant: acme, other: globex }` in Acme and `Partner { tenant: globex, other: acme }` in Globex; the tenants are linked only while both rows exist, and each tenant reads its partners through the ordinary tenant filter. The author may add fields of their own (`note`, `since`). Only an admin holding the `manage:` permission, or the seed, links or unlinks: the admin's `link` writes both rows in one transaction, `unlink` removes both, and there is never a half-link; a seed writes both rows (`seed default { Partner { tenant: acme, other: globex }  Partner { tenant: globex, other: acme } }`). While two tenants are unlinked, no share between them counts and no cross-tenant emit passes; the share rows stay and count again on re-link. Which links let a row leave its tenant is decided by the aggregate a `has sharing(partners: Partner)` names, and a plain `has sharing` stays in the tenant. Membership is not a link: it relates a person to one tenant. Self-service linking with an offer and an accept comes after `version 1`. | today |
| Built-in records | Rows only the runtime writes are built in under a fixed name, with nothing to bind: `DeadLetter`, `AuditEntry` and `AccessRecord` (written when a caller enters a foreign tenant, by the registry rung or a share rule: one row per actor, reason and UTC day, with `actor`, `reason`, `firstSeen`, `lastSeen` and `count`, in the operating tenant). The author declares nothing: the only line written is the gate (`policy { read AccessRecord requires currentUser.role == admin }`), and row rules go on it like on any built-in. Each is refused (403) until a `policy` line gates it, and writing `is accessRecord` by hand is an error that points to the built-in. Rows a person writes are the author's aggregate: the registry, membership and partnership aggregates bound in the tenancy block, and each `<Agg>Share` that `has sharing` writes. | today |
| Org switch (`x-tenant-context`, `OrgSwitch {}`) | Support acts under its own identity in a tenant it can read. An active membership in a tenant admits the switch into it, in addition to the registry rule; `OrgSwitch { mine: DeskApi.myMemberships, others: DeskApi.searchOrgs }` names its two sources (`mine` answers `{ tenant, name, role }` per membership, `projection My<Registry>` in the membership's context): the scaffold writes the two operations, their tenant-less routes (`GET /me/memberships`, `GET /tenants/search`) and the switcher call as visible source the author can change, and the tenancy block writes `query SearchOrgs { q: string? } -> paged Org`, so the support section is a search box over it, never the full list. The switcher has two sections: "Your tenants" (role, no reason) and "Support access" (no role, reason asked, access recorded), the second shown only when `others` returns a tenant outside `mine`. The reason is asked on entry and held per tab until the tab leaves the tenant: the generated API client sends `x-access-reason` on every request in that tenant from that tab, the frame shows the current reason, and nothing is sent after leaving. A member entering a tenant they belong to gives no access reason and leaves no access record, and history shows them as a member, even when a rule would also admit them. A switch admitted by a rung or a share record needs no membership, needs `x-access-reason` outside your home tenant, writes an `AccessRecord`, and shows the caller as a pseudonym; inside, `currentUser.role` is empty, so role-gated operations refuse and the caller acts through permissions. Writes are stamped with the operating tenant. On a deployable whose `tenant:` source is a header or a path, that source is the switch and `x-tenant-context` stays only where the source is a claim; `in { tenant }` in tests and `ddd conform` read each deployable's source from its contract. The registry lives in one deployable, and in `version 1` `tenant:` resolves the tenant only on the deployable that hosts it: another deployable that serves tenant data without hosting the registry is refused (`loom.tenancy-registry-remote-unsupported`), and a remote resolve comes after `version 1`. | today, changing |
| `with <provider> = <value> { … }` | The one construct that reconfigures a provider for a scope: `with currentTenant = o.tenantId { send CreateReminder { … } }` does system work in a named tenant, `with currentUser = Janitor { send PurgeJobs { } }` acts as a declared service principal. Only `currentTenant` and `currentUser` can be overridden (not the clock, locale, event origin, config or transactions). `currentTenant` takes any tenant id in any body; `currentUser` takes only `cause` or a declared `user X`, never a raw user id. Inside the block filters, stamps, gates, masks, nested calls and local emits and sends read the new value; nothing can become the system principal, and a reaction that enters a tenant keeps `causedBy` only when that person worked in it. An explicit, named escape hatch warns and is audited: a block raises a compile warning (in the manner of `loom.tenancy-filter-bypass`) and writes an audit line at run time (provider, value, site, `causedBy`), except a block whose body is only authorised cross-tenant emits, and a block that enters a tenant from a frame that has none (a timer, a tenant-less listener, the founding listener), which is audited and not warned (section 5). `as tenant o { … }` is not part of the language. | today |
| Run as cause | `create(e: PublishDue) by e.post { with currentUser = cause { send PublishPost { post: e.post } } }`: at delivery, role and entry are re-read from live membership (a removed member's delivery fails into the dead letters) and permissions come from the raise-time snapshot. A cause that entered the tenant through a registry rule rather than a membership has that rule re-evaluated at delivery: if it still admits the cause, the delivery runs with no role and the cause's token permissions only; if not, it fails into the dead letters like a removed member. Opt-in per reactor and allowed only for events raised from a request frame; a permission revoked in the identity provider still acts until the event is delivered. | today |
| Service principals | A named `user Janitor { role: janitor }`, a member of every tenant by its declaration (see "A caller with no membership"), bound through `with currentUser = Janitor { … }` at entry points: a timer's reaction, a listener, an inbound deployable's verifier, outbound client credentials. `isSystem` is false: inside a tenant it passes only the gates its role's grants meet, and audit and `createdBy` show `service:Janitor`. | today |
| `ignoring X`, `ignoring *` | One meaning at two scopes: capability X does not apply to this statement. On a read it drops X's filter for that one read (`Invoice.all() ignoring tenantOwned` drops the floor only, never reach, deny or author filters; it warns and is audited). On a create or save it skips X's stamp for that row only, and every field X stamps must then be set (a compile error otherwise; `timestamped, attributed` stamp `createdAt`, `createdBy`, `updatedAt` and `updatedBy`, and an import sets all four); `let r = Reminder.create(note: cmd.note, createdAt: cmd.at, createdBy: cmd.by, updatedAt: cmd.at, updatedBy: cmd.by) ignoring timestamped, attributed` inside the handler serves imports and backfills that keep their original authorship and times. A `send` does not take it (it reaches another unit's handler): carry the values on the command and write `ignoring` on that handler's create. A create does not take `ignoring tenantOwned`: its tenant goes through the `with currentTenant` block. There is no `aggregate X ignoring tenantOwned`. | today; the run-time audit line is coming |

Deliberately not part of the design: a `crossTenant` word, a tenant tree (a `parent` field, an ancestors walk, subtree shares, a home-tree switch), `deep` / `global` / `inherited` visibility, a Zanzibar-style relation graph, a platform principal or root-tenant flag, a system-wide user profile, application-level shard routing.

### Decided

**Authorization**

- A write on an existing row first passes the row's read gate and read row rules, then its own gates: the by-id read's 403 (`Forbidden: find byId`) answers an operation, the generic update, a destroy and a command handler's by-id write before any `requires` runs, and a row outside the caller's read rules is 404. The frozen backends keep the write gate before the read gate, a listed known difference.
- A merge-patch update runs its parameter gates and `mask unless` gates after the load, on the merged value.
- A handler's `requires` gate is checked against the caller of the workflow that reaches it. A `send` of a query runs under the caller's principal (the system principal for event-started work): the target's `requires`, row rules and masks apply.
- There is one system principal, with an optional tenant: it carries its event's tenant, or none for a listener of a tenant-less event, and `isSystem` is true. Its reach is everything and its tenant lives only in the floor: it reads across tenants only under `ignoring tenantOwned`. A rule may name it with `when currentUser.isSystem`.
- The system principal fails closed: a gate or `mask unless` admits it only when `isSystem` alone satisfies the predicate.
- A caller who has no level whose `when` is true reads nothing. A level whose `when` is unknown (an absent claim) grants nothing while the caller's other levels still grant; two roles give the union of their reaches.
- Only `== null` and `!= null` ask whether a claim is absent. Everywhere else an absent claim is unknown: a grant, reach, gate or mask admits only on true, and a deny removes rows unless it is false.
- There is no `filter write`: the write law below (`allow write on …`) and the save-time `precondition onUpdate | onDelete … else E` cover which rows a write reaches and when it is refused.
- The write law mirrors the read law: `write(p, X) = Base(X) ∧ Reach_w(p, X) ∧ (Floor(p, X) ∨ Across_w(p, X)) ∧ ¬DenyWrite(p, X)`. A deny beats shares and the registry rung, and `ignoring` drops only the floor, never reach or deny.
- A query-time projection reads each source under that source's full row scope (floor, reach, shares, deny), not only the floor.
- A membership holds one role. In tests, `as { role: … }` seeds a membership with that role through the harness.
- A file is read only through a row that holds it, which the caller can read with the `File` field visible under its mask. An upload no row holds yet is readable only by its uploader, in the uploader's tenant, can be put on a row for 24 hours, and is deleted once it is 48 hours old. A row that takes it later is refused with a field error that asks for a new upload. "Holds" counts every place in every database of the deployable: fields, parts, documents, recorded events, soft-deleted rows, workflow state, folded projections and undelivered events. When one database cannot be read, nothing is deleted. The file key is not a bearer secret.
- An outbox row stores the short caller copy; gates re-check against it when the delivery runs, and any other claim is unknown there and refuses. A gate naming a claim outside the copy gets a warning.
- Outbox rows are stored data under masks: the dead-letter screens apply each field's mask to the viewer. The no-copy rule for `sensitive` values covers logs and traces; audit holds them under the subject's key (see `sensitive`).
- A served `sensitive` field declares `mask unless`, `internal` or `secret`; anything else is an error. Audit of a sensitive field stores the value in clear, behind the auditor gate on `read AuditEntry`, never as a bare name-only record.
- With no signed-in user, the `attributed` fields carry the user that caused the work, else the all-zero system id.
- A permission is written as a bare catalogue name and checked against the catalogue (`contains(closeNotes)`), and a string is an error, as for `Currency` and roles; a permission of another subdomain is written qualified, `Sales.permissions.ordersRead`; `Sales.X` resolves by what follows the name, and a context may not be named `permissions`.

**Identity**

- A command an outbox delivers runs as the system principal of the sender's operating tenant, and the target's gate must admit `isSystem`; the outbox row carries the user who caused it.
- An event-started workflow or `on` reaction runs as the system principal of the event's tenant; a `send` whose gate needs a signed-in user is refused at compile time where that is visible, and fails at run time otherwise.
- Between deployables, the callee sees the system principal of the message's tenant; trust comes from the model's api bindings, with one identity-provider client per deployable and no syntax.
- `user {}` is the token's claims and its `id` is `sub`. Data is never keyed by e-mail or name, and Loom keeps no person data beyond the claims and the membership row.
- A pending membership is addressed by e-mail address, written by the `membership using` entry and activated by the first sign-in with that verified e-mail; there is no accept step. The bind requires the identity provider's `email_verified` claim to be true; a provider that sends none is mapped through the claim map, and there is no switch that trusts an unverified e-mail in `version 1`.
- There is no `forget` construct: erasing a person is the gated `erase` on the membership row, and the retention of outbox rows, dead letters and logs is deployment configuration.
- An anonymous caller on a `requires true` route has no tenant and reads tenant-less data only: reading or writing tenant-owned rows from such a route is refused, at compile time where visible and at run time otherwise. The public part of a tenant is published by a listener into a tenant-less context (`PublicProduct` rows written on `ProductPublished`; a booking request is a tenant-less row a listener takes into the tenant inside `with currentTenant = r.business { … }`), which [`how-do-i.md`](how-do-i.md) shows. An opt-in tenant-from-path for `requires true` routes may be added after `version 1`, additively.

**Tenancy**

- One word, tenant, names the concept in the language, the wire and the runtime: `currentTenant`, `with currentTenant = x { … }`, `x-tenant-context`, `operatingTenant`, `in { tenant: acme }`. The author's registry aggregate keeps its domain name. The old spellings (`currentTenant`, `in { tenant: … }`) are refused with an error that names the new one.
- Runtime-written rows are built in and person-written rows are the author's: a concept whose rows only the runtime writes (`DeadLetter`, `AuditEntry`, `AccessRecord`) has a fixed name and the author writes its gate, because an author's extra field on such a row is never filled. A concept whose rows a person writes (registry, membership, partnership) is the author's aggregate, because the author names its fields and its permission.
- A link from a runtime-owned concept to an author's aggregate is a `using` entry of the tenancy block; capabilities and macros (`is` / `has`) change only the declaration they are applied to.
- A test names a tenant by the label of a row of a `seed` block: `Org acme { name: "Acme" }` is written in the seed, and `in { tenant: acme }` names it in `as`, `in` and `ddd conform` alike. A test that names a tenant with no seed row is an error.
- The chosen tenant is per browser tab: it travels as the `x-tenant-context` header, and on the live stream as a query parameter, or, with a path source, as the tenant prefix: `/{tenant}/realtime/events` carries that tenant's events and the tenant-less broadcasts, and `/realtime/events` serves pages outside a tenant, so a tab holds one live connection. The stream reconnects on a switch and closes after 15 minutes, and the landing page remembers the last-used tenant in the browser. With membership, the scaffold places `OrgSwitch { mine: …, others: … }` in the frame as source; it shows nothing for a one-tenant user, refetches live views on a switch and asks for the reason when one is required.
- A `unique (…)` key on tenant-owned data is unique inside the tenant ("Per tenant + global form"): its index leads with `tenant_id`, and `unique (…) ignoring tenantOwned` is the global form, an error on data that is not tenant-owned.
- Access records are grouped per actor, reason and UTC day.
- A per-tenant job is one timer listener that reads the registry as the system principal and enters each tenant with `with currentTenant = o.id { … }`; the system principal reads the registry.
- Offboarding a tenant is a soft delete of its registry row: the tenant closes and the registry refuses entry to it. Purging its rows and purging audit entries past a retention period are two generated operator jobs, run as the owner role and not as routes; the retention of outbox rows, dead letters and logs is deployment configuration.

## 9. UI language

Pages are written in a closed library of primitives and rendered by one shared walker; a design pack decides how each primitive looks. The UI never runs domain logic: it consumes the wire. React with the `shadcn` pack is the rendered frontend; the frozen UI targets refuse what they do not render.

```text
ui Web has pages(of: [SalesApi]), home {
  store Draft persist: local { state { lines: Line[] = [] } }
  action leave() { signOut() }
  frame: Frame { banner: { start: Brand {}, end: Dropdown { Button { "Sign out", onClick: leave } } },
                 nav: Nav { NavLink { Orders(), label: "Orders" } } }
  page Orders { route: "/orders"
    state { status: OrderStatus? }
    action cancel(o: Order) { match await SalesApi.cancelOrder(id: o.id) { Ok => toast("Cancelled")  Conflict c => … } }
    body: Stack { SelectField { "Status", value: status },
                  Table { rows: SalesApi.ordersByStatus(status), Column { … } } } }
  page Detail(id: Order id) { route: "/orders/:id"  body: … }
}
```

| Construct | Notes | When |
| --- | --- | --- |
| `ui`, `area`, `page` | A page is a route, a title and one `body:` expression. A route that does not start with `/` or writes a parameter other than as `:id` is refused, and so is one whose parameters are not the page's. An `area` groups pages, and `Area.Page` is the page's identity. | today |
| `state { … }`, `derived x: T = …` | Local reactive fields of a page or a component. A write (`:=`, `+=`, `-=`) stands only in an `action`; a `derived` value is read-only and recomputes from params, state, stores and other derived values. | today |
| `component X(…) { … }` with values, aggregates and `slot` params | A reusable piece of a page with its own `state`, `derived` and `action`s. A `slot` is markup the caller passes, walked in the caller's scope; `slot?` is optional. A component never declares a route. | today |
| `action` and `action(T)` params of a component | The caller hands over a named action and the component fires it (`onClick: onDone`). | today |
| Primitives | A closed library, listed under *The primitives* below. | today |
| Lambdas, `match`, `cond ? a : b`, `For { each: … }` | A lambda in a body is a pure projection: it reads anything and writes nothing (`loom.effect-in-lambda`). | today |
| `design: <pack>` | Every ui names its pack on the deployable that renders it; there is no default pack, and a deployable that omits it is `loom.design-required`. | today |
| `store X persist: memory \| local \| session \| url { … }` | Client state shared by every page and component of the ui, read by dotted name (`Cart.count`) with no import. `memory` is the default; `local` survives a restart, `session` the tab, and `url` keeps scalar fields in the query string, so a filter is a link. A page changes a store only through the store's own actions, and a store action runs no view effect. | today |
| `action`, `navigate`, `toast`, `match await` | A named handler is the only home of an effect: a state write, a store action, a view effect or an API call. `match await` runs a write inside an action and matches its result. | today |
| `signOut()` | A view effect like `navigate()` and `toast()`, legal only in an action body, under `auth: ui`. Sign-out is the author's own action calling it. | today |
| `action` declared on the `ui` itself | Shared by the frame's regions and the pages. The scaffold writes the sign-out action there, into the frame it writes as visible source. | coming |
| Scaffolded pages (`has pages(of: …)`, `has home`): list, details, new, workflow forms, home with dashboard tiles, and the ui's `frame:` | Full bodies as plain source; `unfold` ejects them. A payload-typed `create` parameter shows as a nested field group in a scaffolded `WorkflowForm`. | today, changing |
| Design packs (`designs/<family>/<vNN>`) | `shadcn` is the reference pack; the other packs are frozen. A `theme {}` token a pack cannot honour is an error. | today, changing |
| Data cache | TanStack Query v5 on the web targets (stale after 5 s, one retry). | today |
| `component X(…) extern`, `function f(x: int): string extern from "./f"` | Hand-written UI units; `extern` follows the whole signature. | today, changing |
| i18n: `t()`, catalog, `ddd i18n sync` | "Could not reach the server. Try again." is the chrome message when a request never reaches the server. | today |
| Frontend Contract (`ddd emit-frontend-contract`) | The resolved UI plus the wire surface a frontend emits from; the "OpenAPI for the UI". | today |
| API-shaped pages: `SalesApi.shipOrder(…)`, `use order = SalesApi.getOrderById(id)`, `can SalesApi.shipOrder(id: o.id)` | A page calls an operation through the api declaration; a ui has no `api X: Y` parameters, and the deployable binds by api name (`ui: Web { SalesApi: api }`). `use` stands in pages and components; a component with a handle may sit in a frame region, and the reach check follows component call sites. `can` names the api write, uses the routed `can<Op><Agg>` probe, and is refused when the api does not route it. A button is gated with `disabled: !can …` (there is no `enabled:`). A form matches its write result in `onResult:` (`OperationForm { SalesApi.shipOrder, onResult: r => match r { … } }`), the form attribute for the simple navigate-or-toast case. An arm runs in the form and has form-level effects only: `toast`, `close` and `navigate(Page)`, plus one form-level message for transport failures; an arm that names page state is a `loom.*` error. A write on a row is an `action` with declared parameters bound from the row (`action ship(id: Order id) { match await SalesApi.shipOrder(id: id) { … } }`, then `Table { Orders, row => Button { "Ship", onClick: ship(row.id) } }`); the scaffold writes the arms and leaving it off is `loom.unhandled-result`. `match await` is for logic inside an `action`. `pages(of: …)` takes the apis, and pages come from every routed operation. Aggregate-shaped page calls are not part of the language; a frozen ui refuses the api-shaped form. | today, changing |
| `Money(m)` | Shows a `Money` value: reads `m.amount` and `m.currency` (the code prefix; `format: "locale"` uses `m.currency`), and a dash for an absent one. Scaffolded tables, detail pages and dashboard tiles show a `Money` through it. Frozen packs refuse it. | today |
| `frame: Frame { banner, nav, aside, footer, loading, notFound }`, `subframe:`, `frame: none`, `frame: extern from "…"` | Replaces `layout`, `menu {}` and the hidden per-target shells, which are not part of the language; `layout:` on a page is an error. The routed page fills the main region. A frame stays mounted across navigation. Local state in a frame region is an error (`loom.frame-local-state`): state that outlives navigation is a `store`. A crashing page shows the generated crash panel inside the frame, the same on every live target, with a reload action and the correlation id; it cannot be restyled or removed, and the frame has no `error:` region. Sign-in stays outside the frame. A `notFound:` on an area's frame is an error: each ui has one not-found page, on the ui's frame. A frozen ui refuses `frame:`. | today, changing |
| `Nav`, `NavSection`, `NavLink`, `Dropdown` | `NavLink { Orders(), label: "Orders" }`: the label defaults to the page's constant `title:`, and the link hides when the page's `requires` refuses the user. `Nav` takes no `collapse:` argument; the pack collapses it on narrow screens. `Dropdown`'s `empty:` is allowed only with a single `For` child. | today |
| Typed page references `Area.Page(args)` | `Anchor { to: Board() }` for a top-level page, `Anchor { to: Admin.Users() }` for a page in an area. A page with route placeholders declares its parameters (`page Detail(id: Customer id) { route: "/customers/:id" … }`) and links are checked against them. A `to:` string is legal only for an in-page anchor (`#…`) or an absolute URL. A component receives a link as a slot (`CtaRow { action: Anchor { "Open", to: Orders.List() } }`). A page nothing links to builds with a warning; for that check a string `to:` or `navigate("…")` whose path matches a page's route counts as a link. | today |
| Three-layer rule: primitive only for a new capability; else a Loom `component`; else a macro | New primitives are rendered on React; frozen targets refuse them. | today |
| Create forms and server-filled defaults | Every default is pre-filled and editable: `now()` is computed in the browser and `currentUser.*` comes from the session. An unchanged pre-filled value is sent and stored as shown. | coming |
| Refused deletes and actions | A refused `DestroyForm` or action shows a toast with the server's message; the page stays as it was. | today |
| Table search | A client-side table's search box searches every field of the row, with no override. A server-paged table has no search box (`loom.table-filter-server-paged`); the pattern is a declared query with a text parameter. | today |

State, a store, a derived value, actions and a component with a slot:

```ddd
ui Web {
  store Cart persist: local {
    state { lines: string[]  count: int = 0 }
    action add(sku: string) { lines += sku  count += 1 }
    action clear() { lines := [ ]  count := 0 }
  }
  component Panel(title: string, footer: slot) {
    state { open: bool = true }
    action toggle() { open := !open }
    body: Stack {
      Heading { title, level: 3 },
      Button { "Show or hide", onClick: toggle },
      open ? Stack { footer } : Text { "Hidden" }
    }
  }
  page CartPage {
    route: "/cart"
    state { sku: string = "" }
    derived isEmpty: bool = Cart.count == 0
    action addLine() { Cart.add(sku)  sku := "" }
    action checkout() { Cart.clear()  toast("Order sent")  navigate("/") }
    body: Stack {
      Field { "SKU", bind: sku },
      Button { "Add", onClick: addLine },
      For { each: Cart.lines, line => Card { line } },
      Panel { title: "Your cart", footer: Button { "Check out", onClick: checkout, disabled: isEmpty } }
    }
  }
}
```

On React the store is a Zustand module:

```tsx
export const useCart = create<CartState>()(persist((set) => ({
  lines: [],
  count: 0,
  add: (sku) => { set((s) => ({ lines: [...s.lines, sku] })); set((s) => ({ count: s.count + 1 })); },
  …
}), { name: "shop.store.Cart", storage: createJSONStorage(() => localStorage) }));
```

### The primitives

The reference with every argument is [`language-reference/16-ui-walker-primitives.md`](language-reference/16-ui-walker-primitives.md).

| Group | Primitives |
| --- | --- |
| Arguments | An argument of the wrong type, or a value the primitive cannot show (`Heading { level: 9 }`, `Table { rows: 3 }`), is refused. |
| Layout | `Stack`, `Group`, `Grid`, `Container`, `Card`, `Paper`, `Section`, `Sticky`, `Tabs` with `Tab`, `Toolbar`, `Divider`, `Modal`, `Slot` |
| Text and display | `Heading`, `Text`, `Bold`, `Italic`, `InlineCode`, `CodeBlock`, `Badge`, `Stat`, `KeyValueRow`, `Alert`, `Icon`, `Image`, `Avatar`, `Empty`, `Loader`, `Skeleton` |
| Values | `Money`, `DateDisplay`, `EnumBadge`, `IdLink`, `FileLink`, `ProvenanceInfo`, `Timeline` |
| Data | `QueryView` (loading, error, optional forbidden, empty and data arms; a read the server refuses with 403 shows `forbidden:` in place of `error:`), `InstanceView`, `Table` and `DataGrid` with `Column`, `Chart`, `For` |
| Inputs bound to `state` | `Field`, `NumberField`, `PasswordField`, `MultilineField`, `Toggle`, `SelectField`, `FileUpload` |
| Forms and commands | `CreateForm`, `OperationForm`, `WorkflowForm`, `DestroyForm`, `Button`, `Action` |
| Navigation and frame | `Frame`, `Subframe`, `Nav`, `NavSection`, `NavLink`, `Anchor`, `Breadcrumbs`, `Dropdown`, `LocaleSwitcher` |

**Limits to know.** One `ui` renders in one framework. A ui over several backends needs the gateway, which comes after `version 1`. Whole pages are never hand-written; components, functions and the frame are.

### Decided

- One page is one framework; several frameworks inside one page are not part of the language.
- A required form field left blank is a value, not a client refusal: a number field starts at 0 and the server decides validity. A required reference picker with nothing selected blocks the submit. Client-side rule checks run on a blank field too.
- A typed value is sent exactly as typed or refused visibly in its own field; one parse rule per field kind lives in the shared form model. An optional field left blank on a create form is sent absent, never `0` or `""`; clearing it on an update form sends `null`, which clears the stored value.
- One submit is at most one command: each attempt carries a generated `Idempotency-Key`, and the submit control is disabled while the request is pending.
- A hand-written UI component uses only its props and the ui's generated typed API client. Its scaffolded stub is a visible placeholder that lists its props.
- Transport failures (403, 409, 5xx) of a form go to one shared form-level message, never an app-wide banner.
- Built-in primitives may reach listed infrastructure routes; a call the author writes in a page targets only declared api operations.
- After a workflow form is sent and the server answers, the user goes to that instance's page. The scaffold writes one instance page per stateful workflow, with its own URL that survives a reload; it shows the instance's state fields, which are how a client follows progress. A parked reaction shows as "waiting for an operator", and retry and discard stay on the dead-letter routes. A stateless workflow has no instance: the form shows the answer.
- A route that matches no page, or a page whose `requires` refuses the user, renders a Not found or Forbidden page inside the frame, the same on every live target.
- Signed out under `auth: ui`, the frame renders and public pages show; a page that needs sign-in starts the redirect and returns the user to that page afterwards.
- After `version 1`, with the gateway: `Apps {}` sits in the frame as visible source the scaffold writes and the author may move; outside a gateway it renders nothing. `LocaleSwitcher {}` and `OrgSwitch {}` are built-in primitives, and the app root stays generated with no provider surface.
- One pack mechanism serves every target: a registered name, a token mapping and primitive renderers in the target's language. An unknown or mismatched `design:` is an error everywhere. Default fonts are system fonts; a named `fontFamily` is bundled or refused.

## 10. Integration: hand-written code, ports, resources

Anything Loom does not model is reached through a typed seam, and the generated wrapper keeps the guarantees around it. `extern` has one place in every signature: after the whole signature (parameters, then return type), before the gates and the body or `from` — `operation pay(x: int): Receipt extern requires canPay { … }`. Gates are header clauses on every callable; an `extern` callable has no braces, or braces for `precondition` only.

```text
context Billing {
  error CardDeclined { reason: string }
  port PaymentGateway {
    effect charge(token: string, amount: money): ChargeRef or CardDeclined or GatewayUnavailable
    read   quote(amount: money): money
    read   verify(payload: string, signature: string): bool
  }
  commandHandler ChargeInvoice(cmd: ChargeInvoice): string or CardDeclined extern requires currentUser.role == billing
  aggregate Invoice { operation ship() extern { precondition status == Paid } }
}
function fmt(x: int): string extern from "./fmt"
adapter StripeGateway(apiKey: string secret, region: string) for Billing.PaymentGateway { use: stripeApi }
deployable api { … adapters: [StripeGateway] }
```

| Construct | Rule | When |
| --- | --- | --- |
| Hand-writable units | Command handler body, query handler body, aggregate operation body, port adapter, UI function, UI component, the frame. Never: domain services, workflow blocks, reactions, projection folds, raw SQL reads, whole pages. | today |
| `… extern requires g` after the signature | The wrapper enforces `requires`, preconditions, invariants, parsing, the unit of work, tenant-scoped repositories, audit, and answers 501 for an unfilled stub. | today |
| One context object passed in | Own repositories (the generated property name is each target's choice), typed `emit`, `queries` to any context in the deployable, `user`, `tenant`, `log`, `idempotencyKey`, declared ports. Not reachable: a raw connection, other contexts' repositories, sending commands, the HTTP response, the DI container, workflow state. | today |
| `port` + `adapter` + deployable `adapters:` | A context may declare many ports; each port belongs to one context. Each operation is `read` or `effect`; results are `T or E` and must be matched; one adapter per port per deployable. A body calls a port with the port as receiver (`Payments.charge(amount: x)`), and the ports a body uses are derived. An adapter's settings are header parameters (`StripeGateway(apiKey: string secret, …)`), read from environment variables with derived names (`STRIPE_GATEWAY_API_KEY`), listed in compose and k8s and checked at boot; there is no `config` block. `use: <storage>` is optional: when given, the adapter receives that storage's client and base URL. Fakes are hand-written files, never Loom source, and a fixture with a port needs one; there are no test-only deployables, and the harness contract states how a test drives a hand-written fake: a fake numbers its results (`ch_1`, `ch_2`), so a retried effect with the same key must answer `ch_1`. An app's `test e2e` reaches a fake provider through the environment: the `use:` storage's base URL points at the emulated `restApi` mock and the adapter's settings come from environment variables, and there is no adapter-swap switch. An adapter is always hand-written, so it carries no `extern` word. | today |
| `resource` kinds: objectStore, queue, api, email | A call sends and receives JSON, as its signature says. The call path is appended to the base path. An empty environment variable counts as unset. A read is absent only when the thing is not there; any other failure answers 502. The untyped `restApi` verbs stay; an `api` call answers opaque `json`. In a workflow an `api` call sits inside a reaction, a durable listener (section 4). | today |
| Inbound webhooks | A signed webhook always goes through a hand-written handler (`commandHandler OnStripe(cmd: StripeEvent) extern`) that verifies the signature and emits one event, declared in a context without `has multitenancy`, so it has no tenant. The signing secret lives in an adapter: the handler calls a port `read verify(payload, signature)`, then emits, and those are all it may do. A Loom `on(e: …)` reaction picks the tenant and does the work inside `with currentTenant = o.tenantId { … }`. A Loom-written handler that `requires true` behind an anonymous route, with `raw body` and `header` bindings, looking the tenant up from the payload and writing inside the same block, is only for a route that needs no signature. | today |
| Built-in resource verbs (`jobs.stats()` returns `{ depth, consumers }`) | Callable in handlers only, never in a page body. Gated by a rule on the resource: `policy { read jobs requires … }`. `peek` is left out until a queue source can serve it. | today |
| Outbound webhooks, foreign message formats | A hand-written adapter behind a port. | today |
| `File` + objectStore, `FileUpload` | A file is readable only through the row that holds it. | today, changing |
| Regeneration over edits: `.loomignore`, `scaffold --print` | Git is the record of what was generated; no ledger. Loom never edits a user's file. | today |
| Regeneration over edits: `generate --merge`, `--check`, `eject` | Git is the record of what was generated; no ledger. Loom never edits a user's file. Packages a user adds go in the real manifest and native sidecars; a `renovate.json` is scaffolded once. | after v1 |

What the wrapper cannot enforce is documented only: a hand-written body that filters wrongly inside its own tenant, or returns wrong data.

### Decided

- The generated wrapper calls a hand-written body with the shape `(record, ctx)` on every live backend, the context passed as a parameter; a Loom body and a hand-written body differ only in who builds `ctx`.
- A hand-written query handler's `ctx` has no `emit`: a query raises no event. On node a hand-written handler's file is `<context>/<name>-handler-impl.ts`, a name already ending in `Handler` keeping one, and its types are generated in `<context>/<name>-handler-contract.ts`.
- Hand-written code may raise any declared event of its own context through typed `ctx.emit`; the generated views list the unit as able to raise any event of its context. It reads across tenants only through a read written `ignoring tenantOwned`; there is no raw SQL.
- Drift between the model and a hand-written file is caught by a generated contract the file implements: a signature change is a compile error, and `scaffold --print` shows the new skeleton.
- An operation's `extern` is for in-aggregate logic Loom cannot express; a body that needs an outside call uses a port.
- Unit tests of hand-written code build a fake context by hand; the reference gives one worked example per backend.
- Only own-context records, enums, ids and `bytes` cross a port; an aggregate does not.
- A port operation is `read` (no outside effect) or `effect`, and answers `T`, `T?`, `T or E` or nothing; only an `or E` must be matched (`loom.unhandled-result`). `read` and `effect` are not keywords: any other word there is `loom.port-op-kind`.
- A port is called only from a command handler, a query handler or a workflow block, where its adapter is in scope (`loom.port-call-placement`); a body names only its own context's ports. A stored row (an aggregate, entity part, workflow instance or projection) never crosses a port (`loom.port-type-not-allowed`).
- Whether a call reaches outside the system, and whether it is a read or an effect, is one plan fact over resource verbs, typed api calls and port operations (`outsideCallClass`, `src/ir/plan/ports.ts`); the effect-in-query error, the effect-in-transaction hint and the effect key read it.
- A deployable binds exactly one adapter to each port of the contexts it hosts (`loom.port-unbound`, `loom.port-ambiguous`); an adapter it lists must implement a port it hosts (`loom.adapter-port-not-hosted`). An adapter setting is a `string`, `int` or `bool`, optional with `?` (`loom.adapter-setting-type`); its variable is the adapter's name then the setting's, in upper snake case (`STRIPE_GATEWAY_API_KEY`), passed through in compose and, for a `secret` setting, held in the chart's Secret. A required setting left unset stops the service at boot with `config_missing`, naming it.
- `use: <storage>` names a `restApi` storage (`loom.adapter-use-not-rest`), and the adapter receives its base URL: `<STORAGE>_URL` when set, else the storage's `baseUrl`. That is how a test points a real adapter at the emulated `restApi` mock; there is no adapter-swap switch.
- On node an adapter is a scaffold-once file (`adapters/<adapter>.ts`, `ddd scaffold`) exporting a factory that takes its settings and returns the port's generated interface; `generate system` refuses while it is missing. An effect method receives `{ idempotencyKey }` as its trailing argument.
- A port effect's key is `<base>:<Port>.<op>:<position>`, the base being a digest of the message's id and the handler it started, else of the request's `Idempotency-Key`, its caller and the handler, else a fresh id for the execution (`EFFECT_KEY_PARTS`); the position counts the body's port effects from 0. A port `read` takes no key. A redelivered reaction therefore sends the same keys in the same order: an effect that ran before the failure reaches the provider again under its first key, and the provider answers it without repeating it. A port operation may also stand alone as a statement.
- A hand-written body whose context declares a port finds it on `ctx.ports`, each operation called without the trailing options; the call goes through the same path as a Loom body's, so it is keyed, timed, traced and answers 502 alike. Its `ctx.idempotencyKey` is the base of the execution's effect keys, so `ctx.idempotencyKey` and the keys the adapter receives agree.
- A port call runs under the 10-second limit in a span named `<Port>.<op>`; a throw or a timeout is logged (`port_call_failed`) and answers 502 `problem.upstream-failed`. A declared `E` is a value the body matches. Loom stores no port result: the provider dedupes by key.
- A port or adapter failure the operation does not declare answers 502 `problem.upstream-failed`, like a failing resource call.
- A resource call has one 10-second timeout. Only repeat-safe object-store calls (get or put of one key, delete, list) are retried automatically; `api` POSTs, queues and mail never are.
- `port Payments { … }` declares a port; `port: 3000` on a deployable is a different position and does not clash.
- `ddd eject <file> <unit>` writes the hand-written file from the generated body in the `(record, ctx)` form, rewrites the unit to `extern`, and refuses when the file exists; it arrives with `generate --merge`, after `version 1`.
- Regeneration tooling needs no per-language work: plain git and explicit commands, no hidden state.

## 11. Evolution: schema, contracts, compatibility

Schema change is tooling, not language: the model says what the data is now, and `ddd migrate add` records the difference as the next entry of a committed chain. There are no versions on events, records or workflows; a changed shape gets a new name.

| Topic | Rule | When |
| --- | --- | --- |
| Migration chain | `migrate add / status / remove / rebase`; `generate` renders the chain and refuses unrecorded changes. One derived `MigrationsIR`, rendered per backend. | today |
| Migration history per context | Each context's chain lives in its own schema with its ledger (`"<schema>".__migrations`), plus one platform chain per deployable for the runtime tables, which live with that chain's ledger in a schema named after the deployable (`"<deployable>".__migrations`, `__outbox`, `__inbox`, …), so several deployables share one database. A context that moves to another deployable is stated in a `migration` block, reviewed with the model: `billing.Orders -> shop.Orders`, the existing move arrow with both ends qualified by deployable, the left side being the host the chain last recorded. `migrate add` takes no flag and refuses an unstated change of host. Moving a table between contexts of different deployables is refused with the safe path (add to the target and copy, drop from the source in a later release); inside one deployable it is one step. Loom copies and drops nothing. Splitting a mixed context uses the move step; a move that drops or adds `tenant_id` is classed breaking-for-data, and adding it needs the backfill block per aggregate. An operation that was one transaction over two contexts becomes a `send`. | today; the stated change of host is coming |
| Destructive changes | Refused without `--allow-destructive` (the breaking-for-data gate); removing a context with recorded migrations derives `DROP TABLE` per table behind the same gate, and the drop is rendered by the host its chain last recorded, after which the chain closes. A rename is classed compatible. A migration block is history: a rename target (`Person.homeRoad -> residenceRoad`) is not checked against the model, and `ddd migrate` checks the chain against the model. A backfill is spelled `:=`. | today, changing |
| Adding a required column | A column added with a model default keeps that default in the database permanently (owner, 13 Dec: "Keep it (Recommended)"); an add with no constant default goes in optional first. | today |
| `ddd diff` | Classifies compatible / breaking-for-clients / breaking-for-data against the chain, a baseline file or a git ref. The wire side reads the reference OpenAPI document: a removed operation is breaking. | today, changing |
| Changed event or workflow shape | A new name; the old one stays declared. No `v2`, no upcasters. | today |
| Published records and events across deployables | No check: a separately deployed consumer breaking is reported by no tool. An accepted, stated downside. | today |
| The language surface | Every model root carries `version 1` (`version 0` until the cut, when one scripted sweep sets it); the line is an error to omit wherever a model is a root (CLI, LSP, playground, API), stands only in the root file (a file no other file imports), first, before every import, and is read by a token pre-scan, so a mismatch is the only diagnostic. Each way to get the line wrong has its own code: `loom.version-mismatch`, `loom.version-missing`, `loom.version-misplaced`, `loom.version-repeated`, `loom.version-not-root`; `version` stays a soft keyword, so `x.version` and a `version` field still parse. The language version is the toolchain's semver major: toolchain 1.x.y compiles `version 1`. A breaking change is a model that stops validating, or a reference contract `ddd diff` classes `breaking-for-clients` or a schema it classes `breaking-for-data`; a runtime change that aligns with the reference document is a bug fix. From `version 1` a breaking change is a clean break: every shipped model is rewritten in the same change, the major is bumped and a change list is published; there is no deprecation registry and no `ddd upgrade`. A new validator check that refuses a model the reference already calls invalid (a dangling name, an unsafe shape) is a bug fix, shipped in a minor; only a refusal of something the reference allows bumps the major. The census of silently accepted slots at zero gaps and the exposure and validator sweep are done before the cut. Within a major, `loom.*` codes are stable (a rename keeps the old code as an alias; message text is free), and on node a minor never changes an extern, adapter or fake signature. `ddd diff` against a baseline of an older language version refuses with `loom.version-mismatch`; `/info` reports the language version; the migration chain does not record it; the skeleton's `model/` sources carry it. A frozen corpus of the shipped models plus one surface fixture set reaches every grammar rule, keyword and stdlib name, and holds no construct outside `version 1`. Each cut snapshots it with every model's reference contracts and schema (`test/language-corpus/v<N>/`, immutable); from then on a change under which a frozen model stops validating, or under which `ddd diff` classes its contract `breaking-for-clients` or its schema `breaking-for-data`, fails the build unless the major moves and `docs/versions/<N>.md` names every frozen model the change reaches. Before a version's cut, every corpus model must validate and the surface the corpus does not reach is a ratcheted register, empty at the cut. `docs/language-reference/` is the one canonical reference. | today, changing |

## 12. Testing, tooling and artifacts

Tests are part of the model, and where a test runs is derived from its target: against a backend it becomes HTTP calls, against a web deployable it becomes Playwright through page objects.

| Item | Notes | When |
| --- | --- | --- |
| `test "…" for Agg { … expect(…) }`, `test e2e "…" against <deployable> [as { role: clerk }] [in { tenant: o, reason: "ticket 4711" }]`, `verifies TC-…` | The `as { … }` clause declares the claims of the test's caller, and a new `as` line resets the request context to that principal's home tenant. The `in { … }` line sets the operating context: its keys are a closed set the model admits (`tenant` where the model reads `currentTenant`, `reason` in a system with a tenancy), rendered to `x-tenant-context` where the deployable's tenant source is a claim, to its header or path otherwise, and to `x-access-reason`; nothing is minted. An e2e call goes through the api declaration (`SalesApi.placeOrder(…)`), like a page. Unit tests run in each backend's language; `expect(call).toThrow()` accepts any thrown refusal (invariant, precondition, state gate, `requires`) and `toThrow(precondition \| invariant)` pins which rule refused. A `verifies` test with no `expect` is an error. Its stub is written by one shared operation, offered as the agent tool `loom_scaffold_tests` (which returns the patched source) and as `ddd scaffold` (which writes the stubs into the `.ddd`; `--dry-run` prints them); an existing test is never touched. | today, changing |
| `requirement`, `testCase`, `solution … entitles` | A requirement or test case may point at any named declaration; local bindings (`let`, parameters), unnamed invariants, masks and gates, and tests (named by a string) are not addressable. A requirement body takes `rationale`, `tags`, `owner`, `description` and `source`; `Quality` and `Constraint` are requirement types. Gaps are reported per requirement, and a test on a child requirement counts for its parent; the per-requirement table replaces any global list of referenced code without a covering test. There is no `scenario` construct. | today |
| `settle`, fault injection (`fail send`), `toPark` | For durable listeners. | today |
| Test clock | `advance <duration>` in a `test e2e` body (section 5). | today |
| `ddd verify` | Joins test results onto requirements for Definition-of-Done verdicts. It trusts the current requirements and tests (git history shows who changed what; there are no approval stamps and no review evidence): a passing test verifies its test case. Given the conform gate's report, `ddd verify` marks the user requirement a failing probe covers FAILING; a passing probe never makes a requirement VERIFIED, only its tests do. | today, changing |
| CLI: `new`, `parse`, `generate system`, `generate skeleton`, `conform`, `scaffold`, `migrate`, `diff`, `snapshot`, `verify`, `trace`, `breakpoints`, `patch`, `i18n`, `emit-frontend-contract` |  | today |
| Source maps, `ddd trace`, the DAP remap layer | Map a runtime stack or a breakpoint back to `.ddd`. | today |
| Documentation of the generated system: mermaid views and workflow diagrams, LikeC4, traceability, coverage and gaps, verification, the contract, provenance snapshots | Generated by the compiler and kept complete for the whole language surface. No `.loom/` folder and no read-back. | today, changing |
| Skeletons | Form A, `ddd generate skeleton` (one per backend deployable; naming the deployable is required when there is more than one), for any stack and with no generated code: the contract, briefs per handler, operation and workflow, the tests (run with `E2E_BEARER_TOKEN`) and the harness contract, the traceability matrix and the Mermaid and LikeC4 diagrams, AsyncAPI when the backend publishes events, the `.ddd` sources under `model/`, and the schema as one plain Postgres file per step per chain plus one order manifest; the agent tool is `loom_skeleton`. Form C, the typed shell on node: a project that starts and answers `/ready`, the form A bundle, types and request validation for every request and response record, every route mounted and answering 501 with its brief as a comment, sign-in (token check, current user from the token's claims), and the database tables created at start-up by running the bundle's `schema/` SQL in order. The agent writes database access, tenant filters, `requires` checks, invariants, masks and every body, judged by the conform gate's suite mode; the model's unit `test` blocks do not ship in it. Form C renders from the shared plan facts (entry surface, route scope, wire and route facts) under a census, not from a second emitter of its own, and its acceptance is that `ddd conform --suite` fails on the untouched shell with 501s only and passes on a reference fill. | today |
| The conformance gate | A standalone runner that checks a server against the model: the contract with its `x-rules`, the tenant and authorization probes, optimistic concurrency (for aggregates that opt into it) and merge-patch updates. It presents callers through its own mock OIDC issuer, and refuses a model with `auth: required` and no `oidc` block, naming the missing block; fixtures declare `oidc`. It is how a frozen target returns. The conform gate's suite mode pre-mints one token per declared test user: the claims come from the test's `as { … }`, the gate's own mock issuer mints exactly those, and the claim list is printed in the report and documented in the harness contract; a test block with no token fails loudly at run time. A failure names only the broken promise ("FAIL P-2 Gates hold"); the promise register proves P-1 to P-5 and P-9 with today's probes, and the rest enter as unproved behind expiring fences that never fail `ddd verify`. The harness contract states how the gate names the tenant for each deployable's tenant source and how its two probe tenants and their members come to exist: through the model's own routes. As the platform admin the gate creates the tenant with a mock owner, the owner sends the invite, and the member's first signed request binds; a model that exposes no invite route leaves the check "not probed". | today, changing |
| MCP server and the `loom_*` tool catalog, LSP with unfold, the browser playground | One transport-neutral toolkit under all of them. | today |
| Observability: a neutral log-event catalog, traces, metrics, correlation ids | Per-deployable; joining across services is done in the log stack. `/metrics` needs the scrape token. | today, changing |
| Runtime image: a signed release tarball, blue/green gated by `ddd diff` | Node backends only. | after v1 |

### Decided

- A unit `test` without `as` runs as one actor derived from the `user {}` shape, with full access; `requires` gates are enforced in the unit tier.
- A returned error arm is asserted as a value, tag only (`expect(close(o)).toBe(Closed)`); `toThrow` on a call that can only return an error arm is a validation error. Not-found is asserted with `find` and `toBeNull()`.
- `generate` leaves every file it did not emit and logs a one-line summary; `--prune` removes them. A hand-written file exists or it does not: `generate` refuses while one is missing, and `ddd scaffold` writes the missing ones.
- Regeneration is one journey: generated commits are found in the branch's own history by a commit trailer, `generate --merge` runs an ordinary git merge, hatch stubs are part of each generation, `.loomignore` forks a file, and the merge removes untouched stale files.
- Generated artefacts live beside the model by purpose: diagrams, the architecture model and traceability in `docs/`; the contract, AsyncAPI and message catalogues in `contracts/`; the source map (with `--sourcemap`) in `debug/`; `ddd verify` output in `verification/`; snapshots in `provenance/`; translation sync records in `locales/.sync/`. The frontend contract goes to stdout. `generate` reads none of it back.
- Compiler output, diagrams and traceability name the frontend platform `web`.
- No commit-points view and no per-context listing of the published surface are generated; the source shows both.
- A command's reply carries the ids of the events it raised in a header; `settle` waits for every listener's done mark and fails at once on a parked row.
- Every hand-written body and port call is wrapped in a generated log event and trace span.
- Shell parity is checked by a landmark snapshot (regions, sign-in and sign-out, tenant and locale switch) on every live frontend target.
- A promise of the conformance gate enters its register only citing an owner decision, with a probe and planted leaks that prove the probe fails: one switch on the shared fact (every backend goes red) and one edit per backend to the generated code that renders it.
- Probes derive from one entry-surface plan per deployable (every route, listener, timer, broker consumer, outbox command and live stream, with its principal, tenancy stance and gates). Probe principals derive from the `user {}` block (the owner, a differing, lacking and matching variant per claim, each tenant's system principal, anonymous), and every read is also checked metamorphically: another tenant's writes never change what a tenant sees.
- `ddd verify` lists every promise whose constructs a model uses as a built-in requirement, its verdict joined from the probe results; a missing result fails like any declared test.
