# Architecture — system-level composition

> Companion to [`page-metamodel.md`](./page-metamodel.md).  That doc
> covers the page DSL surface (pages, components, scaffolding,
> state, match, lambdas).  This doc covers the **system-level
> layered composition model**: how domain, api contracts, storage
> instances, UIs, and deployables fit together.

The system DSL has five composable layers, each declared
independently.  Deployables are the explicit composition root.

```text
context     →   domain primitives (aggregates / workflows / views)
subdomain   →   group of contexts                                  [domain]

api         →   contract derived from a subdomain                  [contract]
storage     →   typed physical store / service                     [infra]
resource    →   (context, kind) → storage binding + config         [infra]
ui          →   declares api dependencies, renders pages           [consumer]

deployable  →   composes platform + contexts + api + UI + resources  [composition]
```

Read any single declaration and you see its full picture; no
implicit cross-references between layers.

**File organisation is independent of this layering.** A project is
*one* `system`, but its members need not live in one file: any
`subdomain` and every deployment declaration (`storage` / `resource` /
`channelSource` / `ui` / `deployable` / `theme` / `user` / `test e2e`)
may be written at the top level of any `.ddd` file in the import graph
and composes into the project's single `system` — so a project can be
split one-file-per-subdomain with the deployment in its own file. See
[`proposals/implicit-system-composition.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/implicit-system-composition.md).


## Domain layer

`subdomain` and `context` define pure domain — aggregates,
repositories, workflows, views.  Persistence-agnostic; same
domain runs against Postgres in prod, in-memory in tests.

```ddd
subdomain Sales {
  context Orders has handlers {
    aggregate Customer is optimisticallyConcurrent { name: string, email: string }
    criterion CustomersByEmail(email: string) of Customer = this.email == email
    aggregate Order is optimisticallyConcurrent { customerId: Customer id, total: decimal }
    payload Checkout { customerId: Customer id, items: int[] }
    workflow checkout { create(c: Checkout) { } }
  }
}
```


## API contracts

`api X has routes(of: <Subdomain>)` declares a contract over a
subdomain's domain.  The api exposes:

| Domain entity | Api operations |
|---|---|
| Aggregate `<X>` | `all`, `byId`, `create`, `update`, `delete` |
| Repository `<R> for X { find <name>(args): T }` | `<name>` (named query) |
| Workflow `<w>` | `<w>` (mutation) |
| View `<v>` | `<v>` (query) |

```ddd
api SalesApi has routes(of: Sales)
```

UIs reference apis via UI parameters (next section); backend
deployables `serves:` apis.


## Storage instances

`storage X { type: T }` declares a typed physical store or service —
reusable across deployables, contexts, and bindings.  `type:` names the
built-in **sourceType** that realizes it (see [`resources.md`](resources.md)).
The name is checked against the sourceType registry, not the grammar; an
unknown one is `loom.storage-type-unknown`. The registered types:

| Category | Types | Bound to a `resource kind:`? |
|---|---|---|
| Transactional | `postgres`, `mysql`, `sqlite`, `inMemory` | yes — `state` / `eventLog` / `snapshot` / `replica` / `cache` |
| Cache | `redis` | yes — `cache` |
| Events | `kafka` | yes — `eventLog` |
| Object store | `s3`, `localDisk` | yes — `objectStore` |
| Queue | `rabbitmq` | yes — `queue` |
| External API | `restApi` | yes — `api` |
| Mailer | `smtp`, `ses`, `sendgrid` | yes — `mailer` |

Every registered type binds at least one kind; a sourceType registered by a
plugin is accepted the same way. See [`resources.md`](resources.md#unknown-storage-types).

```ddd
storage primarySql   { type: postgres }
storage hotCache     { type: redis    }
storage files        { type: s3, config: { region: "eu-central-1", bucket: "app-files" } }
storage jobBus       { type: rabbitmq }
```

`postgres` has full persistence support; `s3` / `rabbitmq` / `restApi`
activate dev-compose sidecars + per-backend client emission (consumed
from workflows — see [`resources.md`](resources.md)).  The remaining
types parse + validate but don't yet activate generator output.  A
`config { k: v }` map carries vendor parameters, validated per sourceType.

### A database per backend deployable and storage

Every backend deployable owns a database, named after itself, and one more
for each further Postgres storage its state resources bind (named after the
deployable and the storage).  A postgres `storage` names the server the
databases live on: the generated compose file runs one `db` service, creates
every database (`db-init/00-create-databases.sql`) and gives each deployable
its `DATABASE_URL`, plus a `DATABASE_URL_<STORAGE>` for each further
database.  A context lives in one database, and a transaction never spans
two.  A context is hosted by exactly one backend deployable, so no
two deployables share a table; one reaches another's data through its api.

```ddd
storage primary { type: postgres }
resource catalogState { for: Catalog, kind: state, use: primary }
resource ordersState  { for: Orders,  kind: state, use: primary }
deployable admin      { platform: node contexts: [Catalog] dataSources: [catalogState] port: 3000   serves: none
}
deployable storefront { platform: node contexts: [Orders]  dataSources: [ordersState]  port: 3002   serves: none
}
```

```sql
-- db-init/00-create-databases.sql
SELECT 'CREATE DATABASE "admin"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'admin')\gexec
SELECT 'CREATE DATABASE "storefront"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'storefront')\gexec
```

```yaml
  admin:
    environment:
      DATABASE_URL: "postgres://postgres:postgres@db:5432/admin"
  storefront:
    environment:
      DATABASE_URL: "postgres://postgres:postgres@db:5432/storefront"
```

Each deployable migrates its own database at boot: its own runtime tables and
the tables of every context it hosts.  The playground boots the same topology.
The migration side is
[`migrations.md`](migrations.md#databases-and-who-migrates-them).


## Resource bindings

`storage` says *what physical store exists*; `resource` (renamed from
`dataSource`) says *which context's data of which kind lands where*.
The split (D-STORAGE-SPLIT) means a single `storage` instance can back
multiple contexts (each in its own Postgres schema), and a single
context can route different data kinds (state vs eventLog vs cache)
to different stores.  The full model — sourceType registry, capabilities,
interfaces, and workflow-level consumption — is in [`resources.md`](resources.md);
this section covers the persistence-routing essentials.

`use:` binds one of two things, and the distinction is about **who knows the
address**.  A `storage` is infrastructure Loom does not own, so its location is
a fact only the author has (`config: { baseUrl: … }`).  An `api` is
infrastructure Loom *does* own — a sibling deployable in this system `serves:`
it — so both the address and the operation set are derivable from the model.
Binding the api (`resource orders { for: Shipping, kind: api, use: OrdersApi }`)
is therefore how one Loom service calls another: compose injects the address
and each backend emits a typed client against the callee's real operation set.
See [`resources.md` → Calling another Loom service](resources.md#calling-another-loom-service--use-api).

```ddd
resource ordersState {
  for: Orders, kind: state, use: primarySql
  // optional: schema, tablePrefix, isolationLevel, ttl, shape, config, …
}
resource ordersCache {
  for: Orders, kind: cache, use: hotCache, ttl: 1m
}
```

The surface `kind:` matches the storage's sourceType via an enforced
compatibility matrix:

| Kind | Compatible storage types | Aggregate predicate |
|---|---|---|
| `state` | postgres, mysql, sqlite, inMemory | at least one `persistedAs: state` aggregate (the default) |
| `eventLog` | postgres, mysql, sqlite, inMemory, kafka | at least one `persistedAs: eventLog` aggregate |
| `snapshot` | postgres, mysql, sqlite, inMemory | at least one `persistedAs: eventLog` aggregate (snapshot policy) |
| `cache` | redis, inMemory | any aggregate (its by-id read — [`resources.md`](resources.md#the-by-id-read-cache--kind-cache)) |
| `replica` | postgres, mysql, sqlite | any aggregate |
| `objectStore` | s3 | consumed from a workflow (`files.put(…)` etc.) |
| `queue` | rabbitmq | consumed from a workflow (`jobs.enqueue(…)`) |
| `api` | restApi | consumed from a workflow (`rates.get(…)`) |

Defaults applied at emit time:

- `schema:` omitted → defaults to `snake(contextName)` on relational stores; non-relational stores have no schema concept.
- `normalised:` omitted → defaults to `true` (relational tables).  `normalised: false` marks the `state` / `snapshot` data as one JSON document (D-DOCUMENT-AXIS); the document persistence *emission* is a later slice, so today the knob is parsed and carried but does not yet change generated output.

Backend deployables list which resources they wire up via the
`dataSources:` clause (see "Backend deployables" below).  The
validators enforce that every
hosted `(context, persistence-kind)` pair has a matching binding,
that every listed binding actually routes data, and that knob/kind/
storage triples are coherent.

A derived view of the resolved routing is emitted to
`docs/datasources.md` — see [`loom-artifacts.md`](loom-artifacts.md).


## UI consumer

`ui X` declares pages, components, and **api parameters** —
local handles for the api contracts the UI needs.

```ddd
ui WebApp {
  api Sales: SalesApi             // local handle `Sales` of contract `SalesApi`

  page CustomerList {
    route: "/customers"
    body: For { Sales.Customer.all.data, c => Card { c.name } }
  }

  page CustomerNew {
    route: "/customers/new"
    state { name: string = "" }
    body: Stack {
      Field { "Name", bind: name },
      Button {"Save",
        disabled: Sales.Customer.create.isPending,
        onClick: e => { Sales.Customer.create.mutate({ name: name }) }}
    }
  }
}
```

The `<param>.<aggregate>.<op>` body refs (e.g. `Sales.Customer.all`)
are validated at parse-validate time:

- `Sales` resolves to a declared UI api parameter.
- `Customer` resolves to an aggregate in the api's source subdomain.
- `all` is a known operation (the aggregate's implicit list read).

The walker auto-injects React Query hooks at page top following
a published naming rule (a local the page already uses is numbered, `orders2`):

| DSL body ref | Generated hook | Local var |
|---|---|---|
| `<agg>.all` | `useAll<Plural>()` | `<plural>` |
| `<agg>.byId(x)` | `use<Single>ById(x)` | `<agg>` |
| `<agg>.create` | `useCreate<Single>()` | `create<Single>` |
| `<agg>.<finder>` | `use<Finder><Single>(args)` | `<finder><Single>` (`orderByStatus` for a `by…` finder) |

So `Sales.Customer.all.data` becomes:

```tsx
import { useCustomerList } from "../api/customer";

const customers = useCustomerList();
// ... customers.data ...
```

User can read the generated file and trace any DSL ref to its
runtime artifact.  No magic.


## Deployable composition

The deployable is the **only** place layers compose.  Each
declaration is self-contained.

### Backend deployables

```ddd
deployable salesApi {
  platform: node                       // runtime
  contexts: [Orders, Customers]        // domain contexts hosted
  dataSources: [ordersState, customersState, ordersCache]  // routing
  serves: SalesApi                     // contract this deployable implements
  port: 3000
}
```

The `serves:` field lists api contracts implemented by this
backend, and a deployable mounts an api's routes **only** if it serves
that api.  The `contexts:` field names which bounded contexts this
deployable hosts: hosting a context gives the deployable its domain code
and persistence, and puts nothing of it on the wire.  The derived
`/api/<plural>` surface of a hosted context is mounted only when a served
api says `routes(of: S)` of the context's subdomain.  An api with hand-written
routes alone serves exactly those, and a page or client that calls anything else
is refused; a hosted context no served api covers mounts no route of that
surface — its history, projection and workflow routes included.  The
infrastructure routes (`/realtime/events`, `/files`, health, auth) stay
automatic.  Every route of an api is tagged with the api's name in the
OpenAPI document, and declares exactly the statuses its handler can answer.  The `dataSources:` field lists the
system-scope `resource` decls that route those contexts'
persistence — see "Resource bindings" above.

Validators enforce:

- Every hosted `(context, aggregate.persistedAs)` pair (the
  `persistedAs: …` value *is* the resource kind) must have a matching
  resource listed (no under-binding).
- Every listed resource must cover at least one aggregate in the
  hosted contexts (no dead binding — warning, not error).
- Every resource's `for: <ctx>` must be in this deployable's
  `contexts:`.

Multiple contexts hosted by one deployable is the common case:

```ddd
deployable monolithApi {
  platform: dotnet
  contexts: [Orders, Marketing]
  dataSources: [ordersState, marketingState, ordersAuditLog]
  serves: [SalesApi, MarketingApi]
  port: 8080
}
```

### Frontend deployables

```ddd
deployable webApp {
  platform: web
  design: mantine
  targets: salesApi               // the backend this frontend talks to
  ui: WebApp {                    // bind UI params to the backend
    Sales: salesApi               //   `Sales` ← salesApi (which serves SalesApi)
  }
  port: 3002
}
```

The `ui: WebApp { Sales: salesApi }` block is the explicit
composition: each UI api parameter (declared in
`ui WebApp { api Sales: SalesApi }`) is bound by name to a
backend deployable that supplies its contract.  Multiple bindings
are comma-separated.

**One frontend deployable, one backend.**  A frontend is generated
against the single backend named in `targets:`.  Binding the handles of
one `ui` to two different backends is refused
(`loom.ui-multi-backend-unsupported`); declare one `ui` per backend
and mount each on its own frontend deployable.

**Validator obligations:**

- Every UI api parameter must have a binding in the deployable's
  ui-compose block.
- The bound backend must `serves:` the parameter's declared api.
- Misalignments produce parse-validate-time errors with
  source-location ranges.

Sugar form `ui: WebApp` (no compose-block) is only admissible
when the UI declares no api parameters.

### Gateway deployables (`platform: gateway`)

```ddd
deployable site {
  platform: gateway
  port: 8080
  gathers: [ backoffice at "/", ops at "/ops" ]
}
```

A gateway is one front door over several frontend deployables, each served
under its base path.  It hosts no context, ui, api or database.  Its parts
are frontends (`web`, `feliz` or `flutter`) that all target the same backend, each
sits behind at most one gateway, and every path is distinct
([rules](language-reference/02-systems-and-topology.md#gateway-platform--gathers)).
Each part is built and served under its path.  Compose runs the gateway as an
nginx service that routes `/api` to the parts' backend and each path to its
part on one origin; a cluster gets the same routes as one Ingress, with no
gateway workload.

### Fullstack deployables (`platform: elixir`)

An `elixir` deployable collapses backend + frontend into one
project.  It both `serves:` a context-derived API AND mounts a `ui:`,
without a peer `targets:` link.

```ddd
deployable phoenixApp {
  platform: elixir
  design: coreComponents
  contexts: [Orders]
  dataSources: [ordersState]
  serves:   SalesApi
  ui:       SalesAdmin
  port:     4000
}
```

Validator obligations specific to fullstack platforms:

- `targets:` is rejected — the deployable IS the backend.
- `framework:` (when explicit) must equal `phoenixLiveView`; pairing
  `platform: elixir` with `framework: react` is rejected.
- `ui:` may be sugar (`ui: SalesAdmin`) or compose-block, same
  semantics as for frontend deployables.
- `design:` is required (`loom.design-required`); `coreComponents` is the
  baseline built-in HEEx pack, and custom packs that declare `format: "heex"` are admissible.

The platform contract knob `mountsUi: boolean` on `PlatformSurface`
(src/platform/surface.ts) decides UI-mount admissibility — adding a
new fullstack platform extends that field plus the `Platform` enum,
nothing else.


## End-to-end example

```ddd
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent { name: string  email: string  unique (email) }
    }
  }

  api SalesApi has routes(of: Sales)
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }

  ui WebApp {
    api Sales: SalesApi
    page Home {
      route: "/"
      body: Sales.Customer.all.isLoading
        ? Loader {}
        : For { Sales.Customer.all.data, c => Card { c.name } }
    }
  }

  deployable salesApi {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    serves: SalesApi
    port: 3000
  }

  deployable webApp {
    platform: web
    design: mantine
    targets: salesApi
    ui: WebApp { Sales: salesApi }
    port: 3001
  }
}
```

What the reader gets from any single declaration:

| Read this... | ...and you know |
|---|---|
| `subdomain Sales { ... }` | a logical grouping; the domain lives in its `context` children |
| `context Orders { aggregate Customer { ... } }` | the domain — pure, persistence-agnostic |
| `api SalesApi has routes(of: a), routes(of: Sales)` | the contract — derived subdomain |
| `storage primarySql { type: postgres }` | a typed physical store |
| `resource ordersState { for: Orders, kind: state, use: primarySql }` | which context's data of which kind lands where |
| `ui WebApp { api Sales: SalesApi, ... }` | the UI takes Sales of contract SalesApi |
| `deployable salesApi` | what's served, which contexts hosted, which resources wire them up |
| `deployable webApp` | what UI runs, which backend fills each api param |


## Scaffold expands to walker stdlib

The `scaffold subdomains: [M]` directive (page-metamodel §10) is
**compile-time sugar** expanded entirely in phase ②.  The scaffold macros
build each synthesised page with its full walker-stdlib body
(`src/macros/stdlib/scaffold/_body-builders.ts`), so the lowerer sees
ordinary pages; a page's kind is derived on demand from its role-scoped name
and area via `classifyPage`.  See
[`technical.md` → Scaffold expansion](./technical.md#scaffold-expansion-compile-time-sugar-not-a-codegen-path)
for the expansion and an example body.

There is **one** codegen path: the walker.


## What the validator catches

| Misalignment | Error |
|---|---|
| `api X has routes(of: MissingSub)` | "api 'X' references undeclared subdomain 'MissingSub'" |
| Two `api X` declarations | "Duplicate api 'X'" |
| `api X: NoSuchApi` in UI | "ui '<U>' references undeclared api 'NoSuchApi'" |
| Body ref `Sales.NoAggregate.all` | "Aggregate 'NoAggregate' not found in api 'SalesApi'" |
| Body ref `Sales.Customer.allll` | "Operation 'allll' is not declared on aggregate 'Customer'.  Available: all, byId, create, ..." |
| `serves:` on a frontend platform | "'serves:' is only valid on a backend deployable" |
| Backend doesn't serve a bound api | "Deployable 'X' does not 'serves: Y'" |
| Missing UI param binding | "Deployable 'D' is missing a binding for ui parameter 'X: Y'" |
| Duplicate storage names | "Duplicate storage 'X'" |
| Duplicate resource names | "Duplicate resource 'X'" |
| Backend hosts an aggregate with no matching resource | "Deployable 'X' hosts aggregate 'C.A' (persistedAs: state, needs resource kind: state) but lists no matching resource." |
| resource kind ↔ storage type mismatch | "resource 'X' kind 'cache' is incompatible with storage 'pg' of type 'postgres'.  kind 'cache' requires a storage of type inMemory or redis." |
| resource listed but covers no aggregate (warning) | "Deployable 'X' lists resource 'Y' (kind: eventLog) for context 'C', but no aggregate is eventSourced — this binding routes no data." |
| Knob incompatible with kind | "resource 'X': 'ttl' is only meaningful on kind: cache.  Got kind: state." |


## Generator wiring (today)

| Layer | Generator-side |
|---|---|
| `subdomain`, `context`, aggregate fields | Drizzle schema, Hono routes, .NET commands (existing) |
| `api X has routes(of: <Subdomain>)` | Per-aggregate `api/<name>.ts` with React Query hooks (existing scaffold output) |
| `storage X { type: postgres }` | Drizzle config + Phoenix/Hono/.NET Postgres migrations via the platform-neutral MigrationsIR (`src/ir/types/migrations-ir.ts` + `src/system/migrations-builder.ts`); per-backend emitters in `src/generator/<backend>/emit/migrations*.ts` (one per backend — `elixir`, `typescript`, `dotnet`, `python`, `java`) |
| `resource X { for: C, kind: state, use: Y, schema: "...", tablePrefix: "..." }` | EF Core `ToTable("name", "schema")`, Drizzle `pgSchema("...").table(...)`, Ecto `@schema_prefix "..." + schema "prefix_..."`.  Schema defaults to `snake(contextName)` when omitted on a relational store. |
| `resource X { ..., isolationLevel: <level> }` | Default isolation for transactional workflows in the bound context, overridden by per-workflow `transactional(<level>)`. |
| `resource X { for: C, kind: cache, use: Y, keyPrefix: "...", ttl: 5m }` | The by-id read cache: `src/ir/plan/cache.ts` decides the cached reads, the scope-keyed entry, the ttl and the evicting writes; every backend renders it (a redis client or an in-process store, evicting on the repository's writes).  See [`resources.md`](resources.md#the-by-id-read-cache--kind-cache). |
| `resource X { ..., every/retain/readonly: ... }` | Validated for shape and compatibility; no emitter consumes them, so the IR validator refuses each as `loom.target-unsupported#resource-knob-unrealized` on every backend. |
| `resource X { for: C, kind: objectStore\|queue\|api, use: Y }` | Per-backend client module + dev-compose sidecar; consumed from workflows via the verb vocabulary.  See [`resources.md`](resources.md). |
| UI `api X: Y` parameter + body refs | Walker hook injection (slices 11.24–11.25) |
| Deployable `serves:` / `ui: X { ... }` | Validator + composition checks (slice 11.26) |
| Deployable `contexts:` / `dataSources:` | IR-level coverage validator (every hosted (context, kind) pair must have a matching binding; every listed binding must cover at least one aggregate).  Each backend runs on a database of its own, on the server its `state` bindings' storage names. |


## Slice trail

The shipped architecture is the result of slices 11.24–11.27
+ housekeeping (11.28–11.29).  Each slice ships an isolated,
testable piece:

- **11.24** — `api X has routes(of: M)` declaration + UI `api X: Y` parameter + walker hook injection
- **11.25** — Validator for api refs (cross-ref resolution, op existence, suggestions)
- **11.26** — Backend `serves:` + frontend `ui: WebApp { Param: backend }` compose-block
- **11.27** — `storage X { type: T }` + per-module storage map on backend deployable
- **11.28** — Architecture integration test + acme.ddd migration
- **11.29** — Button `disabled:` / `loading:` + object literal expressions
- **D-STORAGE-SPLIT** — replaced 11.27's `modules: M { primary: storage }` block with system-scope `dataSource Name { for: C, kind: K, use: storage, … }` decls + `deployable.contexts: [...] dataSources: [...]`.  Adds the kind/storage compatibility matrix, the (context, kind) coverage validator, and the per-decl knob validator (PRs #698, #699, #701, #702).
