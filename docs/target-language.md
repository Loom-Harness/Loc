# The target language

This page describes the language Loom is heading to, section by section: what a model can say once the decided changes have landed. It is a description of the destination, not of today's compiler. The reference for what works today is [`language.md`](language.md) and [`language-reference/`](language-reference/README.md). The rules that decide between the options below are on [`principles.md`](principles.md).

The destination is `version 1`: the full language surface with its validators, the generated documentation of the generated system, and skeleton generation. From `version 1` on, a breaking change to the surface needs a version bump; until then every model lives in this repository and a change rewrites them all in the same step.

How to read it:

- **The "When" column.** `today` means it works on today's compiler. `today, changing` means it works today and its spelling or behaviour will change. `coming` means the direction is decided and it is not built, or only partly. `not planned` means it is deliberately left out.
- **Where it runs.** A `coming` construct is decided once for the language (grammar, validators, the compiler's facts and reference outputs) and rendered on the reference pair, node (Hono) with React and the `shadcn` pack. A frozen target refuses it with an error until it returns through the conformance gate.
- **Code fences.** A fence marked `ddd` parses on today's compiler. A plain-text fence shows syntax that is coming and does not parse yet; its spelling is the decided one.
- **Decisions live elsewhere.** What is decided, what is still open and in what order things are built is kept on the project's tracking issue. Where this page and that record disagree, the record wins.

Related pages: [`how-do-i.md`](how-do-i.md) for what to use today, [`boundaries.md`](boundaries.md) for what Loom leaves to other systems.

## 1. System shape

A model is one `system`: contexts hold the domain, an `api` says what is served, a `deployable` says where it runs. The context, never the deployable, is the boundary.

```text
system Shop {
  subdomain Sales {
    context Ordering has handlers { aggregate Order has crudish { code: string } }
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
| `Context.Name` qualification | Inside a context, a declaration of another context is written qualified (`Directory.Customer id`); its own declarations are bare. At system level (tenancy `of X`, ui types, migration steps, `covers`/`entitles`, timers) a name stays bare, and an ambiguous bare name is an error. | coming |
| Root-level declarations | The ambient shared kernel: bare names everywhere. | today |
| `api X { route … }` | An api is exactly its lines: `route` lines and `httpStatus <Record> -> <code>` lines. `has routes(of: …)` writes them; unfold and delete a line to stop serving it. The form `api X from <Subdomain>`, which derives its routes out of sight, goes away; every model writes the macro form, on every backend. A ui binds an api by its name on the deployable that hosts it (`ui: Web { SalesApi: api }`). | coming |
| `deployable` | `platform:`, `contexts:`, `dataSources:`, `serves:` (required; `serves: none` allowed), `channels:`, `adapters:`, `auth:`. A deployable mounts the routes of the api it serves and nothing else, so one that serves no api answers no domain routes; serving an api whose context it does not host is an error. `dataSources:` is required: the deployable's explicit list of the resource bindings it wires. A context belongs to exactly one deployable: hosting it from two is an error, and a deployable that needs another's data calls its api or receives its events. | today, changing |
| `storage`, `resource` | Infrastructure a context uses: state, objectStore, queue, api, email. | today |
| `platform: gateway`, `gathers: [a at "/", b at "/ops"]` | One front door over several web deployables; one login; full page load between parts. A hand-written `apps { app <part> label "…" }` block lists them; `/_gateway/…` is reserved. A ui may sit over several backends, on different platforms, behind a gateway that owns the session and forwards the same token. | coming |
| `import` | Plain file loading into one global scope. | today |
| Generated layout | One project per deployable, one folder per context beside the shared units (`host/`, `platform/`, `kernel/`, `orders/`, `products/`); the subdomain is not part of the path, and a context whose name clashes with a shared unit is refused. Each api has its own unit next to `host/` (a project on .NET) holding all of that api's routes; a context folder holds no HTTP code, and `host/` keeps boot, wiring, mounting and OpenAPI assembly. Another context imports from a context only its ids and published declarations; an api unit imports only the command and query handlers and the request and response records of the contexts its api covers, nothing deeper. Generated code imports only what the model names plus the producer's read port, and `domain` imports nothing from `db` or `handlers`. A census over the generated code of all five backends fails on an import that crosses a context boundary outside those, and holds the rules above. Inside a context folder each target has its own idiomatic shape: node flat feature files with a public part (`orders/public.ts`); .NET a project per context (`Domain`, `Application`, `Infrastructure`, and a `Contracts` project for the published part, shared by contexts whose published types name each other); Java Spring Modulith packages, the context's top-level package being its API; Python the FastAPI module set per context with `contracts.py`; Elixir a Phoenix context (context module and flat schemas), its published part events and ids only. .NET runs one runtime `DbContext` per context, enlisted in one shared connection and transaction, so a workflow over several contexts of one deployable commits atomically. All five backends move to this layout in one change before `version 1`, as a declared exception to the freeze, each proven by its existing test legs. | coming |
| Migration history | A deployable is a database and a context is a schema in it, always (`shop.orders.order_lines`), bound to a storage or not. Each context has its own chain, committed under `migrations/contexts/<Context>/`; each deployable has one chain for its runtime tables (outbox, inbox, timers, run rows, migration history), committed under `migrations/deployables/<deployable>/` and kept outside the context schemas. Audit records live in the context's schema and chain. The harness and compose create one database per deployable. | coming |

**Targets.** The reference pair is node (Hono) with React and the `shadcn` design pack: every construct is rendered there. Bun is a runtime option of the Hono backend, with the same generated code and npm libraries: there is no `platform: bun`, nothing takes over from node and node is not frozen. The other backends (.NET, Elixir/Phoenix, Python/FastAPI, Java/Spring) and UI targets (Vue, Svelte, Angular, Feliz, Flutter, LiveView) and the other design packs are frozen and marked experimental, with their known isolation leaks listed. A frozen backend that fails partway through a workflow loop keeps the rows it already saved, where node commits once at the end; that is a listed difference, not a refusal. A frozen target changes only by a refactor with byte-identical output, by a shared change that flows into it and still passes its existing wire goldens, or by an honest refusal. It returns by passing the conformance gate on the corpus, and from then on it is again an independent check on the design.

**What is not here.** No package manager for models (a monorepo is the expected shape). No multi-project build per deployable.

## 2. Domain model

The aggregate is the unit of consistency: its invariants hold after every operation. Everything else in this section hangs off that.

```text
aggregate Stock is auditable {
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
| `precondition onUpdate \| onDelete <expr> else <Error>` | A save-time guard compared against the stored row (`persisted.<field>`). The `else` names a field-less error. On a `persistedAs: eventLog` aggregate it is an error. | today |
| `unique (a, b)` | A database unique index; 409 on conflict. The one cross-row guarantee in the language. | today |
| `derived` fields, defaults, `managed`, `immutable`, `internal`, `private`, `token` | Field modifiers. `token` round-trips as an optimistic-concurrency value (`If-Match` / `ETag`). | today |
| `stamp onCreate { … }`, `stamp onUpdate { … }` | `onUpdate` fires on update only; a stamp meant for insert too is written under both events. | today |
| `function`, `domainService` | Pure calculators; a domain service may read. Never hand-written. | today |
| `criterion Name(params) of T = predicate` | A reusable, queryable predicate. | today |
| Abstract aggregates, `extends`, TPC / TPH | Polymorphic `find all <Base>`. | today |
| Built-in aggregates (`DeadLetter`, …) | Ambient and opaque: no source an author can see, and `unfold` does not apply. Their operations are supplied by the runtime and documented in the stdlib reference. They are read through ordinary queries and pages, and gated like any aggregate: `policy { read X requires … }`, `policy { write X requires … }`, and default-deny. | coming |

### Capabilities and macros

| Construct | Notes | When |
| --- | --- | --- |
| `is auditable`, `is softDeletable`, `is versioned`, `is tenantOwned`, `is tenantRegistry` | Capabilities, applied with `is` in the declaration header: fields plus a stamp and a filter. The header takes a comma-separated list of `is` and `has` items in any order, either word may repeat, and a bare name after a comma continues the previous word (`aggregate Note is tenantOwned, auditable, has crudish { … }`). `implements <Capability>` is not part of the language. Optimistic concurrency is one capability, named `optimisticallyConcurrent` below; today's compiler spells it `versioned`. | today, changing |
| `is optimisticallyConcurrent` | Optimistic concurrency is opt-in: a row-version `token` field, its stamp, and save-time preconditions that answer `ConcurrencyConflict` (409). It is written in source on each row-stored aggregate, as the last capability of its `is` list (or once by hand on a context); `ddd new` writes it and no macro adds it. An aggregate without it is last-write-wins, with no diagnostic. | coming |
| A capability applied to a context | Reaches every aggregate of the context. An aggregate shape one of its members cannot work on (such as an event-log aggregate) is an error naming the capability, the member and the aggregate. | coming |
| `has crudish`, `has softDelete`, `has handlers`, `has routes`, `has pages(of: …)`, `has home`, `has dashboard`, … | Macros, applied with `has` in the declaration header; they expand to plain `.ddd` and `unfold` prints the source. A macro is named for what it produces: `handlers`, `getHandler`, `pagedHandler`, `routes`, `getRoute`, `pagedRoute`, `dashboard`, `sharing`, `membership`; `crudish` and `softDelete` keep their names. `pages(of: [...])` takes apis on the live target (`ui Web has pages(of: [SalesApi, CatalogApi]), home { }`) and builds pages from every routed operation; refs of subdomain, context, aggregate and workflow remain only for frozen uis, each sent to its own builder. `unfold` narrows the list one level at a time; `home` emits Home and WorkflowsIndex once per ui. A macro is looked up by name and host kind: `context Notes has softDelete(requires: P) { … }` covers every aggregate in it. A `has` item writes into its host and may add declarations named after the host to its context; it never changes another existing declaration, and `has softDelete` applies `softDeletable` to its host when missing. A hand-written record whose name a scaffold would generate is an error naming both. | today, changing |
| `has sharing` | An ordinary macro: writes `is shareable` on its host, and emits a sibling `<Agg>Share` aggregate and its policy functions, every generated name prefixed with the host (`DocGranteeIsMe`). `ShareGranteeKind` is an ambient stdlib built-in. | today, changing |
| `has membership(profileReaders: P, founderRole: "admin")`, `is accessRecord` | `membership` writes `is tenantMembership`: the per-tenant person record and its lifecycle (`leave()`, `erase()` and the erase-everywhere workflow, as ordinary unfoldable source). `accessRecord` is the access log for org switches. | coming |
| `with <provider> = <value> { … }` | A block statement that reconfigures a provider for its scope (section 8). Beside the declaration forms `is` and `has`, `with` has no other use. | coming |

### Persistence kinds

| Construct | Notes | When |
| --- | --- | --- |
| State-stored (default) | One row per aggregate, parts in child tables. | today |
| Event-sourced (`persistedAs: eventLog`, `apply`) | The append-only kind. Stored events are compatibility-checked: a field removal is refused; the fix is a new event name. | today |
| `X.create(…)` on an event-sourced aggregate | Always runs the create action; there is no field-setting factory, and tests build state through the action. | coming |
| Document persistence, `persistence:` adapters per backend | The one realization axis; each backend has one directory layout. | today |
| Effective-dated (bitemporal) aggregates | `Order.asOf(id, date)`. | not planned |

### Types and values

| Construct | Notes | When |
| --- | --- | --- |
| Scalars (`string`, `int`, `long`, `decimal`, `bool`, `date`, `datetime`, `guid`, `json`, `money`), `File`, `T?`, `T[]` | `money` is a permanent alias of `decimal(19, 4)`; it is not the built-in `Money`, which differs by its capital letter. One absence model: `T?`. Presence is not a type; an update is a JSON Merge Patch. | today, changing |
| `decimal` on the wire | A JSON number, and the stored value equals what the wire carries: a value is narrowed when it is written. | today, changing |
| `decimal(p, s)` | Opt-in declared precision (`rate: decimal(28, 10)`), column `DECIMAL(p, s)`. The wire is a decimal string when `p > 15` (the codec and client-side decimal type of `Money`) and a JSON number otherwise. Input beyond the declared scale or precision is refused with 422, never rounded. Bare `decimal` stays the loose number. | coming |
| Type arguments | Written like call arguments, positional or named, with fixed parameter names: `bytes(max: 65536)`, `decimal(28, 10)` or `decimal(precision: 28, scale: 10)`. | coming |
| `A or E`, `payload Foo = A or B` | Unions, spelled `or` everywhere (the `\|` spelling is removed), with a tagged `type` on the wire. A result of `A or E` must be matched; an error arm answers with `fail`, and a returned `E` rolls the unit of work back. | today, changing |
| `Money { amount, currency }`, `Currency` | `Currency` is a built-in enum of ISO 4217 codes, written bare (`currency: USD`, never `"USD"`); the wire carries the code as a string and the column is stored like any enum. `==` and `!=` across currencies never throw: different currencies are not equal, and amounts compare by value (`10 == 10.00`). Ordering, arithmetic and ratio on mixed currencies answer `loom.currency-mismatch` (422). Rounding is half-even everywhere on node (SQL `round`, the store-time quantize and display). There is no built-in sign rule: a model that needs one writes `invariant total.amount >= 0`. `Money.zero(EUR)` and `.sum` are in the standard library. A page shows one with `Money(m)`, which reads `m.amount` and `m.currency`. `sum(b.amount)` over a `Money` column in a SQL projection stays refused (`loom.projection-columnless-source`, its message names the workaround); `sum(b.amount.amount)` is allowed, with a warning when it is not grouped by the currency leaf. | coming |
| `s.toInt()` etc. returning `T or ParseError` | Parsing must be matched. | coming |
| Date arithmetic (`addDays`, `addMonths`, `startOfMonth`, `toDays()`), `.format(pattern)`, `padStart` | UTC until time zones are designed. | coming |
| One sort order: text by code point, enums alphabetical by name, empty last | Database and in-memory agree. Enum order is not declaration order. | coming |
| Structural assignability for payload-family records | Same field names fit; anything else goes through `mapsFrom`. | coming |
| `bytes(max: N)` | `bytea`, base64 on the wire. The size limit is a required part of the type. An over-size value answers 413 for a raw body (reading stops at the limit) and 422 for a base64 field in JSON. | coming |
| Reserved names | One list of names the language owns: the built-in types (`File`, `AuditEntry`, `Money`, `Currency`, `bytes`, `ParseError`), the built-in aggregates (`DeadLetter`, …), the contract verbs of the read model (`get`, `find`, `getBy`, `findBy`, `all`, `remove`, `history`, `events`, which no `create` or other static member of an aggregate may name), and the event union `<Aggregate>Event` of each event-sourced aggregate. An authored declaration with a listed name is an error in every context. | coming |
| `==` on value objects and lists | Value objects compare by value and are absence-safe; lists compare element by element, in order. | coming |
| User generics, function-typed parameters, refinement types, a `?` operator |  | not planned |

### Surface rules

| Rule | Notes | When |
| --- | --- | --- |
| Separators | In a block (`{ }` that declares fields, settings, rules, enum values or arms) the comma between members is optional everywhere, and a warning is raised when one block mixes commas and none. In a value (`( )`, `[ ]`, argument lists, object and record literals, `emit` and `send` bodies, UI primitive bodies) the comma is required and a trailing comma is allowed, parameters and call and macro arguments included. Every block is order-free (the validator reports missing and duplicate keys), and every list is bracketed (`serves: [A, B]`, `carries: [E, F]`). Named arguments work in statement calls (`this.bump(by: 1)`) as in expression calls. | coming |
| One name rule | Every declared name follows the same rule; a short, published list of hard keywords is the only exception (`aggregate Doc { filter: string }` and `operation find()` are both legal). | coming |
| Query filter | `where` without a colon everywhere (`retrieval ByAct() of Project { where Act() }`); `sort:` and `loads:` keep their colons. | coming |
| Event sourcing | `persistedAs: eventLog` on aggregates and workflows alike; `eventSourced` is removed. | coming |

## 3. Commands, queries, routes and the wire

Every entry into a context is one declared record handled by exactly one handler, and a route only says which record an HTTP call sends. This is the command model.

```text
command ShipOrder { id: Order id  carrier: string }
query   GetOrderById { id: Order id }
commandHandler ShipOrderHandler(cmd: ShipOrder) { let o = Order.get(cmd.id)  o.ship(cmd.carrier) }
queryHandler   GetOrderByIdHandler(q: GetOrderById): OrderResponse { return Order.get(q.id) }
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
| `command X { }` + `commandHandler XHandler(cmd: X)` | At most one handler per record: a second one is an error. A record with no handler is a contract only; sending it is an error. A handler changes one aggregate type and does not send commands. | today, changing |
| `query Q { }` + `queryHandler` | Reads only; runs now. A `paged` query is never a bus entry: sending one is an error. | today, changing |
| `route METHOD "path" send Ctx.Record` | Path placeholders, body and query string bind to record fields by name. The request sources are `raw body`, `header "…"`, `query "…"`, `path "…"`, `form "…"` and `part "…"`; runtime headers (`Authorization`, `Cookie`, `Idempotency-Key`, `x-org-context`, `x-access-reason`, …) are refused on both sides and there is no `cookie` source. A raw body carries a `string` (UTF-8) or `bytes` field of a declared record, never a bare result. An operation with no parameters accepts a request with no body. | today, changing |
| `route … reply { … }` | The wire form of the answer: a block mapping result-record fields to the body, headers and attachment, mirroring the request block (`route GET "/orders.csv" send Sales.ExportOrders reply { content: raw body "text/csv", name: attachment }`). HTTP stays on the api and a handler returns a typed record. A redirect is `httpStatus R -> 3xx` with a `header "Location"` binding only, and the conformance gate checks the Location is same-origin or a declared origin. The success status is fixed per result record; variance goes through error variants and caching is left to the runtime ETag. A foreign OpenAPI document is brought in by a one-shot import and pinned for the diff and conformance checks, not by a language construct; server-sent streams belong to the eventing design. There is no hatch kind for routes or apis. Rendered on node and React only. | coming |
| `httpStatus <Record> -> <code>` | A route answers 200 unless its api says otherwise; `routes` writes `-> 201` for creates. A result of type `X id` is always sent as `{"id": …}`. | today |
| `response <Agg>Response`, `payload`, `error E`, `paged T` | The wire shape is the declared response record; nothing is derived implicitly. | today, changing |
| Statically typed in-process command bus on every backend | Real dispatch, not inlining. | coming |
| A workflow's start route | A positional `create(orderId: Order id)` implicitly catches a `StartShip` record built from its parameters; `routes` writes `route POST "/workflows/ship" send C.StartShip`. A handler that returns a workflow instance maps it into a scaffolded record (`response ShipInstance { … }` mirroring the workflow's state fields); the workflow name is not a type. | coming |
| A projection read in a handler | `let r = Cheap.all()` in a `queryHandler`; the scaffold writes the handler and its route. Frozen backends refuse the handler read and keep their derived projection and workflow-start routes. | coming |
| No built-in domain endpoints | The toolchain derives no model route. History, the event stream, permission queries, workflow instances and projection reads are handlers and routes a scaffold macro writes as ordinary source, visible when unfolded; an api serves only the routes it lists. | coming |
| Permission queries (`can SalesApi.shipOrder(id: o.id)`) | The scaffolded `can<Op><Agg>` handler returns a declared record (`response CanResult { allowed: bool }`) and the api routes it. A `can` probe names the api write and passes arguments by name, any subset (`can SalesApi.shipOrder(id: o.id, carrier: c)`): an argument a gate reads must be present (the error names the missing one), and one no gate reads may be given or left out. An operation whose gate reads a parameter gets no scaffolded query: its button stays enabled and the server decides on submit. | coming |
| `requires true` on a handler | Admits an anonymous caller on an authenticated deployable: the per-route allowlist, and how a public webhook is served. | coming |
| Failure model | Absence `T?`; validation 422; `precondition` 422; expected failure `A or E` with `httpStatus`; aggregate invariant 500; version or gate conflict 409. No exceptions in the language. | today |
| `fail <Error>`, `fail v` | Answers a declared error, in handlers and workflows alike, and may sit inside a `match` arm; `fail v` re-raises an error value already bound. `return` is success only, so an error never leaves through `return`. `notFound` stays the statement for the standard 404. | coming |
| A failure inside a named `step` | The problem+json keeps the failure's status, title, detail and code and adds `"step": "<name>"`. A lone `send` adds nothing. | coming |
| `rateLimited(n, per: …, by: …)` | A gate marker on a handler or workflow; 429. | coming |
| Request dedupe (`Idempotency-Key`) | Every command goes through one table that stores the key, the caller, a hash of the body, the status and where the result lives, not the response body. A repeat gets the same status and re-reads the result through the normal authorised read; 409 only while the first is still running. The same key with a different body answers 422. A durable start repeated with its key answers from the run already started; another caller presenting that key gets 403. | coming |
| A handler that returns a value | Must declare its result type (`loom.handler-return-untyped`). | today |
| The reference OpenAPI document | Rendered by the compiler from the same facts the backends render their routes from. The tag of an operation is its `api` block; its status codes are exactly what the handler and its gates can answer, the 403 of a gate inside an operation included (a frozen backend that does not yet answer it is a listed difference); its rules (gates, tenancy stance, invariants) are carried in the `x-rules` extension; `x-org-context` is declared only where the model reads `organizationContext`. Each backend serves its own document, and the parity gate compares it with the reference. `ddd diff` reads it: a removed operation is breaking. There is no separate `wire-spec.json`. | today, changing |
| Infrastructure routes | `/metrics`, `/info` and `/openapi.json` answer only with the scrape token. `/info` reports the build (a hash of the generated project, written at image build), the schema (the last migration each migration chain applied) and the toolchain version. `/health` and `/ready` stay anonymous through a declared infrastructure role. `/realtime/events` and `/files` are infrastructure too: like the probes and the auth handshake they belong to the deployable's runtime, stay automatic and appear in the OpenAPI document. | today |

## 4. Workflows

A workflow is the only thing that changes more than one aggregate: it sends commands, and its shape decides whether they commit together or one by one with undo. Today's workflows load and mutate aggregates directly; that form goes away.

```text
command StartFulfilment { id: Order id }
workflow Fulfilment {
  create(cmd: StartFulfilment) {                       // the workflow handles its own start command
    let h = send OrderHistory { id: cmd.id }           // a query: runs now
    step pay {
      send ReserveStock  { id: h.stock, qty: h.qty }
      send ChargeAccount { id: h.account, amount: h.total }
    } undo {
      send ReleaseStock  { id: h.stock, qty: h.qty }
      send RefundAccount { id: h.account, amount: h.total }
    }
    step ship { send ShipOrder { id: cmd.id, carrier: "dhl" } } final
  }
}
workflow Transfer transactional(serializable) { create(cmd: MoveFunds) { send Debit {…}  send Credit {…} } }
```

### What commits when

| Unit | Transaction | A failure leaves |
| --- | --- | --- |
| Command handler | One; joins an open one | Nothing |
| Workflow body, plain | Its own state, aggregate changes and outbox rows, written once at the end | Nothing of its own; committed steps and lone sends stay |
| `send Cmd`, target in the same deployable | Joins the open transaction, else its own commit; returns the handler's result now | Nothing of its own |
| `send Cmd`, target in another deployable | Refused: a command never crosses a deployable. One asks through the target's api (a `resource … kind: api` call) and tells through events | — |
| Call through `resource … kind: api` in a workflow | A durable step: a generated idempotency key, retries, a recorded result. Network errors, 5xx and 429 are retried with the same key under the one retry policy; any other 4xx is final. A call that fails for good fails the step like any step: committed steps are undone newest first, the run ends `failed`, and the run page names the step and the status. There are no outcome arms. The called route keeps an idempotency-key store; a callee that is down blocks the run until its retries are spent | The step |
| `step name { … }` | One transaction; every send joins | Nothing of the block |
| `transactional[(level)]` workflow | One, held from the first read. This is the multi-aggregate atomic unit. A send that cannot join is a compile error. Every transaction the workflow opens, handlers and reactions included, runs at the declared level. | Nothing |
| `on` reaction, event-started `create` | One, with its inbox claim | Nothing; the trigger stays and is retried |
| Outside call (port, resource) | Never rolled back; it is a step and needs `undo` or `final` | The effect |

### Rules

| Rule | When |
| --- | --- |
| A workflow changes aggregates only through commands: no load-and-mutate, no `Agg.create(…)` in a body. | coming |
| A workflow is started by its start command over HTTP, by an event (`create(e: X) by e.key`), or by another workflow sending its start command (`let w = send StartX { … }`, which binds `create`'s result or a `<Workflow> id`). Command handlers and reactions start one only by event. | coming |
| A start event for a key that already has an instance is skipped and logged. A workflow that should start or continue writes an `on` for the same event beside its `create`. | coming |
| A `send` targets a context of its own deployable and runs now, in the open transaction or its own commit. Another deployable is reached through an api call or an event, never a `send`. | coming |
| A step followed by anything that can fail carries `undo { }` or is marked `final`; the workflow's own state write counts as able to fail, so the last step of a stateful workflow carries one too. `undo` and `final` attach only to a named `step`. Undos run newest first; a failing undo parks the run. | coming |
| A lone `send` outside a `step` needs no `undo` or `final`: it commits on its own and is never undone. | coming |
| Step names are unique within a workflow. | coming |
| Every run has a `_workflow_run` row: position (a step name, with the branch and iteration it was reached through), direction, saved values, lease, status `done / failed / failed-to-undo / waiting`. A resume jumps to the recorded position without re-running conditions. A crashed `create` is undone in the background; a later `on(e)` run continues forward. There is no replay and no determinism rule. | coming |
| In a durable workflow, state and aggregates change only inside a step; a change between steps is an error. | coming |
| A workflow's `create` runs fully inside the request. Until durable runs exist a start answers 200 or 201 with `create`'s result; after that, `202 Accepted` with the `Location` of the instance read. A stateless durable workflow's run id is its instance id. The read is `W.instance(id)`, a scaffolded query an api must route; the page primitive is `InstanceView`, and it polls while a run is pending. | coming |
| No automatic retry of a lost version race or a refused serializable commit inside a request: 409 or 503, the client decides. No lock construct; row-version checks only. | coming |
| Removing or renaming a step that has runs is refused by the breaking-for-data gate; the fix is a new workflow name. | coming |
| Stateless reaction: a workflow with no fields and only keyless `on` entries. No state table, no run, sends are fire-and-forget to the dead letters. `persistedAs: eventLog`, `apply` and a header `requires` are each refused in one. | coming |
| Stateful workflow: fields, an instance row per key, `by` on every event entry. | today, changing |
| Test statements: one `settle` (it waits until every listener has finished or parked as a dead letter and every durable run is at rest), `expect(settle).toPark(W.step)`, `crash after step s`, `fail step s with E {…}`, `fail send X`. | coming |

Durable compensation and the delivery core run on node before `version 1`.

## 5. Events, channels and time

Every server-side listener is durable, with no knob: an event's commit writes one outbox row per listener, and each listener runs afterwards in its own transaction until it succeeds or parks. A `channel` carries events only, never commands, and keeps its two validated knobs, `delivery:` and `retention:`.

```text
context Sales {
  event OrderPlaced { … }                  // only Sales may listen
  published event OrderAccepted { … }      // other contexts may listen
}
workflow ReserveOnAccept { on(e: Sales.OrderAccepted) { send ReserveStock { … } } }   // stateless reaction
workflow Invoicing { … create(e: Sales.OrderAccepted) by e.order { … } }             // stateful, keyed
channel OrderFeed { carries: OrderAccepted  delivery: queue  retention: log }          // a context member
storage bus { type: redis }
channelSource orderBus { for: OrderFeed, use: bus }
deployable api { … channels: [orderBus] }
policy { read DeadLetter requires currentUser.role == "ops"  write DeadLetter requires currentUser.role == "ops" }
event NightTick crossTenant { at: datetime }
ui Web { on Sales.OrderAccepted(e) { toast(…) }   on OrderBoard.updated(k) { refetch(OrderBoard) } }
```

| Construct | Rule | When |
| --- | --- | --- |
| `event`, `published event` | Internal by default; a cross-context listener on an internal event is a compile error. No `emits` clause, no context map. | today |
| Durable listeners | Projection fold, workflow `on`, event-started `create`, reaction. Retried with backoff (5 attempts, to 30 s), then that listener's row parks. The HTTP reply does not wait. | coming |
| Ordering | Per listener and per key (`by`); a parked row holds back later rows of that key. Keyless listeners are unordered. Order among listeners is undefined. | coming |
| One `_outbox` for events; `_inbox` for claims | Columns include `order_key`, `tenant`, `correlation_id`, `causation_id`, `origin`. An existing `_outbox` reaches this shape by added nullable or defaulted columns. `_inbox` stays a separate table. | coming |
| Delivery inside a deployable | A deployable's own listeners are delivered locally at commit, never through the broker. A listener added in a new version sees events from its deployment on. | coming |
| `channel X { carries: … delivery: … retention: … }`, `channelSource`, deployable `channels:` | A named route for events: `delivery:` is `broadcast` or `queue`, `retention:` is `ephemeral`, `log` or `work`, and the compiler validates the pair. `channelSource` binds the channel to a `storage` (Redis Streams or pub/sub, RabbitMQ, Kafka). Four compile errors keep listings honest. A channel no deployable reads publishes to the outside. A new broker listener starts at the earliest retained event; the inbox drops duplicates. Another deployable is told through such a channel, and asked through an api resource (section 4). | today, changing |
| Browser backplane across pods | An event reaches browsers on every pod when a `delivery: broadcast` channel carries it and the deployable lists that channel's `channelSource`, bound to a broker `storage` such as Redis (`channel Live { carries: OrderAccepted  delivery: broadcast  retention: ephemeral }`). With no such channel a browser listener is in-process only, and a warning is raised when a ui listens to an event no broadcast channel carries. | coming |
| Listener inputs | A listener sees only the event's declared fields; there is no `EventMeta` in `version 1`. The runtime still records origin, causation, correlation and time for logs, audit and dead letters. | coming |
| Masks on event fields | `mask unless` on an event field is allowed, written on the field, and applied wherever a stored payload is shown (dead letters, runs, outbox views). A masked state field folded from an unmasked event field is a warning: a caller could rebuild the value from the event stream. A masked event field on a channel a broker carries is a warning: it is published in clear and the receiving deployable applies its own rules; delivery inside one deployable is unaffected. | coming |
| Dead letters | The built-in aggregate `DeadLetter`, read through ordinary queries and pages and gated by ordinary `policy` (`read DeadLetter requires …`, `write DeadLetter requires …`). `d.retry()` re-runs the message as its original origin; `d.discard()` drops it. A tenant's dead letters are its own; a `crossTenant` event's are reachable only through the cross-tenant rung. | coming |
| Browser listeners | The ui listens to published events directly; no ui channel. A listener may only `toast` and `refetch`. A payload-free notice per read model drives `on <ReadModel>.updated`. On reconnect, one refetch; no replay. No ui may listen to a `crossTenant` event. | coming |
| Event tenancy | A tenant event by default; `event X crossTenant` is raised only in platform places; a timer's event must be `crossTenant`. | coming |
| Events between tenants | Every event that crosses a tenant is carried by a `tenant:` channel, whatever the database topology. A forwarder workflow raises an ordinary event with the target org in its payload, and a channel declaring `tenant: target` (and optionally `key: target`; the order key is `(tenant, key)` or `tenant`) carries it; that clause decides the event's tenant on every path. A share qualifies a target when any live share of any `shareable` aggregate relates the two orgs; an `Org` share admits only the grantee org, a `Subtree` share the grantee org and its descendants. The raise checks it, in the sender's frame, from a request as well as a system body: an unshared target answers the same 403 as an unknown org. One stale target fails the whole forwarder delivery (retry, then the sender's dead letters); a target org deleted before delivery drops it with a log line and a metric, no dead letter. The receiver gate follows the raise sites: when any raise site is a tenant frame the channel is shared, its `on` and `create(e) by` listeners need `requires` (checked in the receiving tenant on each delivery, and again on a retry from the dead-letter screen) and folds are refused; a channel raised only by system bodies or by a registry row about itself is a system channel, every listener ungated. The membership 403 does not apply to a system delivery. Only "system, sending org" crosses, as the CloudEvents extension `fromorg` into the delivery row and the audit, never into handler code, and `causedBy` keeps the user who caused the work. | coming |
| Stored-event compatibility | Only event-sourced events are checked. Published events: a documented rule, no check, no versions, no upcasters. | coming |
| `timerSource` / `cron:` | A tick is an ordinary event carrying `at`. One tick per scheduled time across replicas, UTC, one catch-up tick after downtime. There is no `in:` or `overlap:` clause. | today, changing |
| Test clock | Tests move time. | coming |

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
| `retrieval`, auto `findAll`, `paged`, `sort` | Filters are typed expressions. Reads go through the aggregate's own name; there is no `repository` declaration (`repository X for Y` is an error). | today, changing |
| Read verbs `Order.get(id)` (404) / `Order.find(id)` (`T?`) / `Order.getBy(sku: s)` / `Order.findBy(…)` / `Order.all(C, sort:, page:)`, and the write `Order.remove(x)` | Replaces declared finds. The receiver is the aggregate's name, like `Order.create(…)`, `P.all()` and `W.instances()`; this is not active record: there is no `order.save()` and no instance-side load, the unit of work still saves at exit and `remove` is the only explicit write. Zero-argument `Order.all()` only in a handler returning `paged`. | coming |
| `criterion` | Named, reusable, pushable. | today |
| Following `X id` in a read | The compiler plans a bulk load or a join; a hand-written by-ids read is two queries, not N+1. | today |
| Query-time `projection` (`from / join / select`), incl. the dashboard aggregates | Aggregated in SQL. | today |
| Folded `projection` | A read model updated by events, after commit. | today |
| Projection reads `P.all()`, `P.get(key)`; workflow reads `W.instances()`, `W.instance(key)`; `Order.history(id)`, `Account.events(id)`, `DeadLetter.all()` | Stdlib read verbs their owner contributes; a scaffold macro writes the handler and route as source. `Account.events(id)` returns a typed union per event-sourced aggregate (`AccountEvent`, here `Deposited or Withdrawn`), flat on the wire like every union: each element carries the event's declared fields plus `occurredAt` and `version`, so an event such an aggregate folds may not declare a field of either name. All list reads are paged: history returns `paged AuditEntry`, and `W.instances()` and `P.all()` are legal only in a handler returning `paged`. A page reads a projection only through an api operation and a `use` handle. | coming |
| Masks on every read path | One fact decides where a mask applies, projections included. For a caller a mask hides a field from, every use of that field in the query, `where` and `order by` included, sees NULL. | coming |

### Reading another context's data

| Route | Rule | When |
| --- | --- | --- |
| `send Catalog.GetProduct { … }` | From any body, to any context in the same deployable, under the caller's principal. To another deployable: refused. Query cycles between contexts: refused. | coming |
| A local copy folded from published events | The cross-deployable answer. | coming |
| An `api` resource or a port | For another deployable or an outside system. | today, changing |
| A projection that joins a sibling context's aggregate | Contexts of one subdomain may join each other's aggregates in a projection's `from` / `join`, with no declaration. Every field is readable; the producer's policy, masks, row rules and tenant scope apply inside the join, and a caller without the producer's read permission gets the rows with the joined fields empty. One storage: one SQL join over the producer's table, with no database view. Two storages in one deployable: two queries and a merge through the producer's generated read port. The model does not change when the deployment does. | today, changing |
| A projection that joins a context of another subdomain, or across deployables | Refused (`loom.projection-foreign-source`). Across deployables the read goes through the owner's api, even on a shared database. | today |
| Holding another context's id (`Catalog.Product id`) | Allowed with no marker, and checked wherever it can be: in one deployable a save runs the producer's ordinary by-id read as the caller (gate, row rules, tenant floor), and a row the caller could not read is refused like a missing id. An id into another deployable cannot be checked; a strict model refuses it. A foreign id opens no data. | coming |

## 7. Concurrency, transactions and idempotency

There is no lock construct and no automatic retry inside a request. An aggregate that opts into optimistic concurrency separates its writers by row version; one that does not is last-write-wins. The cost of contention lands on the client as a 409.

| Mechanism | Rule | When |
| --- | --- | --- |
| Row version | Opt-in through `is optimisticallyConcurrent`: a write checks the version it read, a client `If-Match` is honoured, and a mismatch answers `ConcurrencyConflict` (409). An aggregate without it is last-write-wins, with no diagnostic. | today, changing |
| Lost race with no `If-Match` | Answers 409; the client decides. | today |
| Save-time preconditions | `precondition onUpdate persisted.status == Draft else AlreadySubmitted` makes a transition hold under concurrent edits. | today |
| Unit of work | A command handler is one transaction and reads inside it. A non-`transactional` workflow writes its own state row, its aggregate changes and its outbox rows once, at its end, in one short transaction. | today |
| `transactional[(level)]` on a body | Holds the transaction from the first read. `transactional(serializable)` is the documented answer for check-then-act across rows. A refused serializable commit is not retried (503). | coming |
| Multi-aggregate atomic change | A `transactional` workflow whose sends all target the same database commits them together. | coming |
| `unique (…)` | The only declarative cross-row guarantee. | today |
| `loom.effect-in-transaction` | A hint when an outside call precedes the commit. | today |
| Idempotency of requests | See request dedupe in section 3: the outcome and a body hash are stored, not the body. | coming |
| Idempotency of effects | Every port `effect` receives a generated key `(run, step, position)`, sent as `Idempotency-Key` on api resources. | coming |
| Idempotency of listeners | An inbox mark per listener and message. | today |
| Semantic lock | A `Pending` status plus a `precondition`: the documented countermeasure in place of isolation between saga steps. | coming |

### The stock answers to contention

Each of these is written by hand today.

| Need | Answer | When |
| --- | --- | --- |
| An invariant across rows that share a key (bookings of one practitioner on one day) | A registration aggregate per key that holds the entries as parts, so the invariant is inside one aggregate and its version serialises writers. | today |
| A hot counter (stock, seats) | A reservation aggregate that spreads the counter. | today |
| A gapless number series | A counter aggregate per series; correct and contended. | today |

**Not planned.** A posting engine for truly hot accounts, such as a bank's ledger core. Such engines are hand-built for one use; a Loom app reaches one through a port.

## 8. Authorization, identity and tenancy

A read is admitted by one formula, compiled into the query on every backend:

```
read(p, X) = Base(X) ∧ Reach(p, X) ∧ (Floor(p, X) ∨ Across(p, X)) ∧ ¬Deny(p, X)
```

Base is the aggregate's own filters, Reach the caller's permissions, Floor the tenant, Across an explicit cross-tenant grant or a share, Deny always wins. Writes follow the same shape.

```text
tenancy by user.tenantId of Organization
subdomain Sales {
  permissions { ordersRead  ordersCancel implies ordersRead }
  sensitivity { pii }
}
aggregate Quote is tenantOwned { customer: Customer id  margin: money mask unless currentUser.role == "sales" }
policy {
  allow local on Quote as q when currentUser.role == "customer" where q.customer == currentUser.customerId
  allow crossTenant on Organization when currentUser.permissions.contains("support")
  allow crossTenant read on Organization as o where organizationContext.org in o.ancestors
  allow write on Category as c where exists CategoryShare as s where s.category == c.id && s.grantee == currentUser.tenantId && s.write
  write DeadLetter requires currentUser.role == "ops"
}
```

### Authorization

| Construct | Rule | When |
| --- | --- | --- |
| `roles { admin grants [ordersCancel]  clerk grants [ordersRead] }` | The catalogue of per-org roles beside `permissions { }`; a membership's role is typed by it. Inside an org where the caller is a member, the role's grants apply, not the token's `permissions`; the token's permissions apply where no membership does (rule-admitted entry, systems without membership, the `crossTenant` admission test, whose rung `when` accepts `permissions.contains`). | coming |
| `permissions { }` with `implies`, `requires` gates, `policy { }` read ladders, named policy functions | Policy functions are inlined into SQL; must be queryable and non-recursive. | today |
| `policy { read X requires … }`, `policy { write X requires … }` | A gate on every read, or every write, of an aggregate, built-ins included. A delete is a write: a destroy is admitted by its own `requires` or the write gate, never by the read gate; under `denyByDefault` it needs one. Row scope still decides which rows a write reaches. | today |
| Row rules `allow own`, `allow … when` | `when` reads the caller only and runs before the query. A caller matching no `when` of an `own` or `local` rule reads nothing; a `crossTenant` rule only adds, and a caller it does not admit keeps the default, their own tenant's rows. | today |
| `allow local on X as x when … where …` | Narrows a role to some rows inside the tenant. A plain row rule only narrows: reaching other tenants takes a share or the word `crossTenant`. | today |
| Share rules `allow [write] on X as x where exists S as s where …` | Written with no level and no marker. The rule is legal only when the compiler proves from it that `s` is a share record: it belongs to the shared row's own org (`s.tenantId == x.tenantId`), it is addressed to the caller, and only its own org can write it. Anything else is an error. When a rule grants write through a share record, the record's `create` carries a `requires` proving its creator may write the shared row. | today |
| `allow crossTenant [read\|write] on X as x where …`, `allow crossTenant [write] on X when …` | The row rule must be anchored on something the application stores; an identity-provider claim alone can never grant cross-tenant reach. The rung form (`allow crossTenant on Org when …` reads, `allow crossTenant write on Org when …` writes) reads the caller only. Any rule that lets a caller operate in a foreign org requires an access record (`loom.access-record-required`), the rung and the row rule alike. | today |
| Creating a registry root | Creating a new organization must be gated: a `write <Registry> requires` gate counts, and so does a `requires` on the create itself; a model with neither is an error. | coming |
| Absent claim | Unknown in every authorization predicate; a grant admits only on true. | coming |
| `is shareable` | Row sharing to an org, a subtree or a user, in any tenant; no re-sharing; masks still apply. A share always shows the row, even to a role limited to its own rows; a write share allows the edit; deny still wins. | today |
| `mask unless <caller predicate>` | Redacts a field to `null`. | today |
| `enforcement: denyByDefault \| opt` | `denyByDefault` is the default: an ungated aggregate is refused (403), built-in aggregates included. | today |
| `sensitive(<tag>)`, `sensitivity { … }` | A model that tags fields declares its tags in a subdomain's `sensitivity { pii, phi }` block, merged across files like `permissions`; an uncatalogued tag is an error. Generated machinery never copies a tagged value into logs, audit or traces. A field `encrypted by <subject>` (or inside a `shreddable` aggregate) may be copied into audit, outbox and run rows as the same ciphertext, so erasing the subject's key erases every copy. | coming |
| The caller on every copy | Audit, logs, event origin and traces carry `{id, role, permissions, homeOrg, operatingOrg, isSystem, causedBy}`; a delivery between tenants carries only the system and the sending org. | coming |

### Identity

**Loom is not an identity provider.** It uses one as infrastructure (Keycloak in the generated stack) through the OIDC code flow with PKCE and refresh rotation. That works today.

| Item | Rule | When |
| --- | --- | --- |
| Users, credentials, MFA, password reset, social login | The identity provider's job. | not planned |
| Identity is global; everything about a person is tenant-owned | `is tenantMembership` (written by `has membership(…)`) gives `user`, `role`, `name`, `email`, `status`. `name` and `email` are `internal`: never on the wire, resolved at read time for callers allowed to see them, and a model with the capability catalogues the `pii` tag. No system-wide profile. `currentUser.role` is the membership role in the operating org. Membership rows are the only source of entry and role: the login token decides identity (`sub`), the home org (`tenancy by user.<claim> of <Registry>`) and `permissions` (token-global), and membership decides entry into the operating org and `currentUser.role` inside it. | coming |
| The founder's membership | The registry's `create` raises its own founding event (`emit OrgFounded { org: id, founder: currentUser.id }`), carried by a `tenant:` channel (`channel Founding { carries: OrgFounded  key: org  tenant: org }`): a system channel with no share check, so the `membership` macro's plain `on` listener writes the founder's membership inside the new org, role `"owner"` unless the model says `founderRole: "admin"`. The founder is refused in the new org until the listener commits. A model whose registry `create` raises no founding event is an error. | coming |
| A caller with no membership | A request into an org answers 403 for a caller who has neither an active membership there nor a cross-tenant rule admitting them, in the home org too and whether or not the handler reads `currentUser.role`. The session probe (`GET /api/auth/me`, which reports `role: null` without a membership) and the caller's own memberships read are exempt, and so is the registry create. An anonymous caller passes `requires true` routes and has no tenant. Self-service sign-up therefore goes through the identity provider and a platform place that creates the membership. | coming |
| Erasing a person | A gated `erase` on the membership row; audit rows are never rewritten and carry ids only. | coming |
| Callers in tests and the conformance gate | Presented as ordinary signed tokens from a mock OIDC issuer the server trusts; there is no bypass header. | coming |

### Tenancy

| Construct | Rule | When |
| --- | --- | --- |
| `tenancy by user.<claim> of <Registry>`, `tenantOwned`, `crossTenant`, the explicit-stance rule | Data visibility is flat: my org's rows. Rules only add to it. | today |
| Registry tree (`parent: Self id?`), `organizationContext` | The tree manages sub-tenants; it plays no part in reads except subtree shares. | today |
| Org switch (`x-org-context`, `OrgSwitch {}`) | Support acts under its own identity in an org it can read. An active membership in an org admits the switch into it, in addition to the home org's tree and explicit cross-tenant rules; `OrgSwitch {}` lists the caller's memberships plus the orgs a rule admits. A member entering an org they belong to gives no access reason and leaves no access record, and history shows them as a member, even when a rule would also admit them. A switch admitted by a cross-tenant rule needs no membership, needs `x-access-reason` outside your own top org, writes an `AccessRecord`, and shows the caller as a pseudonym; inside, `currentUser.role` is empty, so role-gated operations refuse and the caller acts through permissions. Writes are stamped with the operating org. The registry is one global directory with read-only copies in each deployment, fed over a channel; the org switch, `ancestors` and `Subtree` shares read the local copy, and a short wait after founding until the copy arrives is accepted. | coming |
| `with <provider> = <value> { … }` | The one construct that reconfigures a provider for a scope: `with organizationContext.org = o.tenantId { Reminder.create(…) }` does system work in a named org, `with currentUser = Janitor { Jobs.purge() }` acts as a named service principal. Only `organizationContext.org` and `currentUser` can be overridden (not the clock, locale, event origin, config or transactions). Inside the block filters, stamps, gates, masks, nested calls and local emits and sends read the new value; `causedBy` never changes and nothing can become the system principal. The block is allowed in any body with any value; every use raises a compile warning (in the manner of `loom.tenancy-filter-bypass`) and writes an audit line at run time (provider, value, site, `causedBy`). `as tenant o { … }` is not part of the language. | coming |
| Run as cause | `create(e: PublishDue) by e.post { with currentUser = cause { Posts.get(e.post).publish() } }`: at delivery, role and entry are re-read from live membership (a removed member's delivery fails into the dead letters) and permissions come from the raise-time snapshot. Opt-in per reactor and allowed only for events raised from a request frame; a permission revoked in the identity provider still acts until the event is delivered. | coming |
| Service principals | A named `user Janitor { role: "janitor"  permissions: [permissions.purge] }`, bound only at entry points through the block above (a timer's reaction, a listener, an inbound deployable's verifier, outbound client credentials). `isSystem` is false: it passes only the gates its declared permissions meet, and audit and `createdBy` show `service:Janitor`. | coming |
| `ignoring tenantOwned`, `ignoring *` | Drops the floor only; never reach, deny or author filters. On a create or save, `ignoring X` skips X's stamp for that row only and every field X stamps must then be set (a compile error otherwise); it is not available for `tenantOwned`, whose tenant goes through the `with organizationContext.org` block. It serves imports and backfills that keep their original authorship and times. | coming |

Deliberately not part of the design: a materialised path or closure table for the org tree, `deep` / `global` / `inherited` visibility, a Zanzibar-style relation graph, a platform principal or root-org flag, a system-wide user profile, application-level shard routing.

## 9. UI language

Pages are written in a closed library of primitives and rendered by one shared walker; a design pack decides how each primitive looks. The UI never runs domain logic: it consumes the wire. React with the `shadcn` pack is the rendered frontend; the frozen UI targets refuse what they do not render.

```text
ui Web has pages(of: [SalesApi]), home {
  store Draft persist: local { state { lines: Line[] = [] } }
  action leave() { signOut() }
  frame: Frame { banner: { start: Brand {}, end: Dropdown { Button { "Sign out", onClick: leave } } },
                 nav: Nav { NavLink { "Orders", to: Orders() } } }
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
| `ui`, `area`, `page`, `component` (with `slot` and `action` params), `state`, `derived`, lambdas, `match`, `match await` | A closed library of primitives: layout, forms, display. | today |
| `design: <pack>` | Every ui names its pack on the deployable that renders it; there is no default pack, and a deployable that omits it is `loom.design-required`. | today |
| `store` with `persist: local` | Shared client state that survives a reload. | today |
| `action`, calls to the API, `navigate`, `toast` | Named handlers. | today |
| `signOut()` | A view effect like `navigate()` and `toast()`, legal only in an action body. Sign-out is the author's own action calling it; the scaffold writes that action into the frame as visible source. | coming |
| Scaffolded pages (`has pages(of: …)`, `has home`): list, details, new, workflow forms, home with dashboard tiles | Full bodies as plain source; `unfold` ejects them. A payload-typed `create` parameter shows as a nested field group in a scaffolded `WorkflowForm`. | today, changing |
| Design packs (`designs/<family>/<vNN>`) | `shadcn` is the reference pack; the other packs are frozen. A `theme {}` token a pack cannot honour is an error. | today, changing |
| Data cache | TanStack Query v5 on the web targets (stale after 5 s, one retry). | today |
| `component X(…) extern`, `function f(x: int): string extern from "./f"` | Hand-written UI units; `extern` follows the whole signature. | today, changing |
| i18n: `t()`, catalog, `ddd i18n sync` | "Could not reach the server. Try again." is the chrome message when a request never reaches the server. | today |
| Frontend Contract (`ddd emit-frontend-contract`) | The resolved UI plus the wire surface a frontend emits from; the "OpenAPI for the UI". | today |
| API-shaped pages: `SalesApi.shipOrder(…)`, `use order = SalesApi.getOrderById(id)`, `can SalesApi.shipOrder(id: o.id)` | A page calls an operation through the api declaration; a ui has no `api X: Y` parameters, and the deployable binds by api name (`ui: Web { SalesApi: api }`). `use` stands in pages and components; a component with a handle may sit in a frame region, and the reach check follows component call sites. `can` names the api write, uses the routed `can<Op><Agg>` probe, and is refused when the api does not route it. A button is gated with `disabled: !can …` (there is no `enabled:`). A form matches its write result in `onResult:` (`OperationForm { SalesApi.shipOrder, onResult: r => match r { … } }`); the scaffold writes the arms and leaving it off is `loom.unhandled-result`. `pages(of: …)` takes the apis, and pages come from every routed operation. Rendered on React/shadcn; frozen uis keep aggregate-shaped calls until each unfreezes. | coming |
| `Money(m)` | Shows a `Money` value: reads `m.amount` and `m.currency` (the code prefix; `format: "locale"` uses `m.currency`). Frozen packs refuse it. | coming |
| `frame: Frame { banner, nav, footer, notFound }`, `subframe:`, `frame: none`, `frame: extern from "…"` | Replaces `layout`, `menu {}` and the hidden per-target shells; `layout:` on a page of a ui with `frame:` is an error. The routed page fills the main region. A frame stays mounted across navigation. Local state in a frame region is an error (`loom.frame-local-state`): state that outlives navigation is a `store`. A crashing page shows the generated crash panel inside the frame. Sign-in stays outside the frame. A `notFound:` on an area's frame is an error: each ui has one not-found page, on the ui's frame. The scaffold writes `frame:` only for a ui mounted on React/shadcn; a frozen mount keeps its generated shell, and `layout` and `menu {}` stay legal there until it unfreezes. | coming |
| `Nav`, `NavLink`, `Dropdown` | `Nav` takes no `collapse:` argument; the pack collapses it on narrow screens. `Dropdown`'s `empty:` is allowed only with a single `For` child. | coming |
| Typed page references `Area.Page(args)` | `Anchor { to: Board() }` for a top-level page, `Anchor { to: Admin.Users() }` for a page in an area. A page with route placeholders declares its parameters (`page Detail(id: Customer id) { route: "/customers/:id" … }`) and links are checked against them. A `to:` string is legal only for an in-page anchor (`#…`) or an absolute URL. A component receives a link as a slot (`CtaRow { action: Anchor { "Open", to: Orders.List() } }`). A page nothing links to builds with a warning. | coming |
| Three-layer rule: primitive only for a new capability; else a Loom `component`; else a macro | New primitives are rendered on React; frozen targets refuse them. | coming |
| Create forms and server-filled defaults | Every default is pre-filled and editable: `now()` is computed in the browser and `currentUser.*` comes from the session. An unchanged pre-filled value is sent and stored as shown. | coming |
| Refused deletes and actions | A refused `DestroyForm` or action shows a toast with the server's message; the page stays as it was. | coming |
| Table search | A client-side table's search box searches every field of the row, with no override. A server-paged table has no search box (`loom.table-filter-server-paged`); the pattern is a declared query with a text parameter. | today, changing |

**Limits to know.** One `ui` renders in one framework. A ui over several backends must sit behind a gateway. Whole pages are never hand-written; components, functions and the frame are.

## 10. Integration: hand-written code, ports, resources

Anything Loom does not model is reached through a typed seam, and the generated wrapper keeps the guarantees around it. `extern` has one place in every signature: after the whole signature (parameters, then return type), together with `audited`, before the gates and the body or `from` — `operation pay(x: int): Receipt extern audited requires canPay { … }`.

```text
context Billing {
  error CardDeclined { reason: string }
  port PaymentGateway {
    effect charge(token: string, amount: money): ChargeRef or CardDeclined or GatewayUnavailable
    read   quote(amount: money): money
    read   verify(payload: string, signature: string): bool
  }
  commandHandler ChargeInvoiceHandler(cmd: ChargeInvoice): string or CardDeclined extern { requires currentUser.role == "billing" }
  aggregate Invoice { operation ship() extern { precondition status == Paid } }
}
function fmt(x: int): string extern from "./fmt"
adapter StripeGateway(apiKey: string secret, region: string) for Billing.PaymentGateway extern { use: stripeApi }
deployable api { … adapters: [StripeGateway] }
```

| Construct | Rule | When |
| --- | --- | --- |
| Hand-writable units | Command handler body, query handler body, aggregate operation body, port adapter, UI function, UI component, the frame. Never: domain services, workflow steps, reactions, projection folds, raw SQL reads, whole pages. | coming |
| `… extern { gates }` after the signature | The wrapper enforces `requires`, preconditions, invariants, parsing, the unit of work, tenant-scoped repositories, audit, and answers 501 for an unfilled stub. | coming |
| One context object passed in | Own repositories (the generated property name is each target's choice), typed `emit`, `queries` to any context in the deployable, `user`, `tenant`, `log`, `idempotencyKey`, declared ports. Not reachable: a raw connection, other contexts' repositories, sending commands. | coming |
| `port` + `adapter` + deployable `adapters:` | A context may declare many ports; each port belongs to one context. Each operation is `read` or `effect`; results are `T or E` and must be matched; one adapter per port per deployable. A body calls a port with the port as receiver (`Payments.charge(amount: x)`), and the ports a body uses are derived. An adapter's settings are header parameters (`StripeGateway(apiKey: string secret, …)`), read from environment variables with derived names (`STRIPE_GATEWAY_API_KEY`), listed in compose and k8s and checked at boot; there is no `config` block. `use: <storage>` is optional: when given, the adapter receives that storage's client and base URL. Fakes are hand-written files, never Loom source, and a fixture with a port needs one. | coming |
| `resource` kinds: objectStore, queue, api, email | A call sends and receives JSON, as its signature says. The call path is appended to the base path. An empty environment variable counts as unset. A read is absent only when the thing is not there; any other failure answers 502. The untyped `restApi` verbs stay; an `api` call answers opaque `json`. In a workflow an `api` call is a durable step (section 4). | today |
| Inbound webhooks | A signed webhook always goes through a hand-written handler (`commandHandler OnStripe(cmd: StripeEvent) extern`) that verifies the signature and emits one `crossTenant` event. The signing secret lives in an adapter: the handler calls a port `read verify(payload, signature)`, then emits, and those are all it may do. A Loom `on(e: …)` reaction picks the tenant and does the work inside `with organizationContext.org = o.tenantId { … }`. A Loom-written handler that `requires true` behind an anonymous route, with `raw body` and `header` bindings, looking the tenant up from the payload and writing inside the same block, is only for a route that needs no signature. | coming |
| Built-in resource verbs (`jobs.stats()` returns `{ depth, consumers }`) | Callable in handlers only, never in a page body. Gated by a rule on the resource: `policy { read jobs requires … }`. `peek` is left out until a queue source can serve it. | coming |
| Outbound webhooks, foreign message formats | A hand-written adapter behind a port. | coming |
| `File` + objectStore, `FileUpload` | A file is readable only through the row that holds it. | today, changing |
| Regeneration over edits: `generate --merge`, `--check`, `.loomignore`, `eject`, `scaffold --print` | Git is the record of what was generated; no ledger. Loom never edits a user's file. Packages a user adds go in the real manifest and native sidecars; a `renovate.json` is scaffolded once. | coming |

What the wrapper cannot enforce is documented only: a hand-written body that filters wrongly inside its own tenant, or returns wrong data.

## 11. Evolution: schema, contracts, compatibility

Schema change is tooling, not language: the model says what the data is now, and `ddd migrate add` records the difference as the next entry of a committed chain. There are no versions on events, records or workflows; a changed shape gets a new name.

| Topic | Rule | When |
| --- | --- | --- |
| Migration chain | `migrate add / status / remove / rebase`; `generate` renders the chain and refuses unrecorded changes. One derived `MigrationsIR`, rendered per backend. | today |
| Migration history per context | Each context's chain lives in its own schema, plus one platform chain per deployable for the runtime tables. A context that moves to another deployable is stated in a `migration` block, reviewed with the model: `billing.Orders -> shop.Orders`, the existing move arrow with both ends qualified by deployable, the left side being the host the chain last recorded. `migrate add` takes no flag and refuses an unstated change of host. Moving a table between contexts of different deployables is refused with the safe path (add to the target and copy, drop from the source in a later release); inside one deployable it is one step. Loom copies and drops nothing. | coming |
| Destructive changes | Refused without `--allow-destructive` (the breaking-for-data gate). A rename is classed compatible. | today |
| Adding a required column | Added with a default, and the default is dropped in the same migration. | today |
| `ddd diff` | Classifies compatible / breaking-for-clients / breaking-for-data against the chain, a baseline file or a git ref. The wire side reads the reference OpenAPI document: a removed operation is breaking. | today, changing |
| Changed event or workflow shape | A new name; the old one stays declared. No `v2`, no upcasters. | coming |
| Published records and events across deployables | No check: a separately deployed consumer breaking is reported by no tool. An accepted, stated downside. | coming |
| The language surface | Every model root carries `version 1` (`version 0` until the cut, when one scripted sweep sets it); the line is an error to omit wherever a model is a root (CLI, LSP, playground, API), stands only in the root file (a file no other file imports) and is read by a token pre-scan, so a mismatch is the only diagnostic. The language version is the toolchain's semver major: toolchain 1.x.y compiles `version 1`. A breaking change is a model that stops validating, or a reference contract `ddd diff` classes `breaking-for-clients` or a schema it classes `breaking-for-data`; a runtime change that aligns with the reference document is a bug fix. From `version 1` a breaking change is a clean break: every shipped model is rewritten in the same change, the major is bumped and a change list is published; there is no deprecation registry and no `ddd upgrade`. A new validator check that refuses a model valid under the current version lands as an error with a major bump. Within a major, `loom.*` codes are stable (a rename keeps the old code as an alias; message text is free), and on node a minor never changes an extern, adapter or fake signature. `ddd diff` against a baseline of an older language version refuses with `loom.version-mismatch`; `/info` reports the language version; the migration chain does not record it; the skeleton's `model/` sources carry it. A frozen corpus of the shipped models plus one surface fixture set reaches every grammar rule, keyword and stdlib name. `docs/language-reference/` is the one canonical reference. | coming |

## 12. Testing, tooling and artifacts

Tests are part of the model, and where a test runs is derived from its target: against a backend it becomes HTTP calls, against a web deployable it becomes Playwright through page objects.

| Item | Notes | When |
| --- | --- | --- |
| `test "…" for Agg { … expect(…) }`, `test e2e "…" against <deployable> [as { role: "clerk" }] [in { org: o, reason: "ticket 4711" }]`, `verifies TC-…` | The `as { … }` clause declares the claims of the test's caller, and a new `as` line resets the request context to that principal's home org. The `in { … }` line sets the operating context: its keys are a closed set the model admits (`org` where the model reads `organizationContext`, `reason` where an `accessRecord` exists), rendered to `x-org-context` and `x-access-reason`; nothing is minted. Unit tests run in each backend's language; `expect(call).toThrow(precondition \| invariant)` pins which rule refused. A `verifies` test with no `expect` is an error. Its stub is written by one shared operation, offered as the agent tool `loom_scaffold_tests` (which returns the patched source) and as `ddd scaffold` (which writes the stubs into the `.ddd`; `--dry-run` prints them); an existing test is never touched. | today, changing |
| `requirement`, `testCase`, `solution … entitles` | A requirement or test case may point at any named declaration; local bindings (`let`, parameters), unnamed invariants, masks and gates, and tests (named by a string) are not addressable. A requirement body takes `rationale`, `tags`, `owner`, `description` and `source`; `Quality` and `Constraint` are requirement types. Gaps are reported per requirement, and a test on a child requirement counts for its parent; the per-requirement table replaces any global list of referenced code without a covering test. There is no `scenario` construct. | today, changing |
| `settle`, fault injection (`crash after step`, `fail step … with`, `fail send`), `toPark` | For durable listeners and runs. | coming |
| Test clock |  | coming |
| `ddd verify` | Joins test results onto requirements for Definition-of-Done verdicts. It trusts the current requirements and tests (git history shows who changed what; there are no approval stamps and no review evidence): a passing test verifies its test case. Given the conform gate's report, `ddd verify` marks the user requirement a failing probe covers FAILING; a passing probe never makes a requirement VERIFIED, only its tests do. | today, changing |
| CLI: `new`, `parse`, `generate system`, `generate skeleton`, `conform`, `scaffold`, `migrate`, `diff`, `snapshot`, `verify`, `trace`, `breakpoints`, `patch`, `i18n`, `emit-frontend-contract` |  | today |
| Source maps, `ddd trace`, the DAP remap layer | Map a runtime stack or a breakpoint back to `.ddd`. | today |
| Documentation of the generated system: mermaid views and workflow diagrams, LikeC4, traceability, coverage and gaps, verification, the contract, provenance snapshots | Generated by the compiler and kept complete for the whole language surface. No `.loom/` folder and no read-back. | today, changing |
| Skeletons | Form A, `ddd generate skeleton` (one per backend deployable; naming the deployable is required when there is more than one), for any stack and with no generated code: the contract, briefs per handler, operation and workflow, the tests (run with `E2E_BEARER_TOKEN`) and the harness contract, the traceability matrix and the Mermaid and LikeC4 diagrams, AsyncAPI when the backend publishes events, the `.ddd` sources under `model/`, and the schema as one plain Postgres file per step per chain plus one order manifest; the agent tool is `loom_skeleton`. Form C, the typed shell on node: a project that starts and answers `/ready`, the form A bundle, types and request validation for every request and response record, every route mounted and answering 501 with its brief as a comment, sign-in (token check, current user from the token's claims), and the database tables created at start-up by running the bundle's `schema/` SQL in order. The agent writes database access, tenant filters, `requires` checks, invariants, masks and every body, judged by the conform gate's suite mode; the model's unit `test` blocks do not ship in it. | today (form A), coming (form C) |
| The conformance gate | A standalone runner that checks a server against the model: the contract with its `x-rules`, the tenant and authorization probes, optimistic concurrency (for aggregates that opt into it) and merge-patch updates. It presents callers through its own mock OIDC issuer, and refuses a model with `auth: required` and no `oidc` block, naming the missing block; fixtures declare `oidc`. It is how a frozen target returns. The conform gate's suite mode pre-mints one token per declared test user: the claims come from the test's `as { … }`, the gate's own mock issuer mints exactly those, and the claim list is printed in the report and documented in the harness contract; a test block with no token fails loudly at run time. A failure names only the broken promise ("FAIL P-2 Gates hold"); the promise register proves P-1 to P-5 and P-9 with today's probes, and the rest enter as unproved behind expiring fences that never fail `ddd verify`. | today, changing |
| MCP server and the `loom_*` tool catalog, LSP with unfold, the browser playground | One transport-neutral toolkit under all of them. | today |
| Observability: a neutral log-event catalog, traces, metrics, correlation ids | Per-deployable; joining across services is done in the log stack. `/metrics` needs the scrape token. | today, changing |
| Runtime image: a signed release tarball, blue/green gated by `ddd diff` | Node backends only. | coming |
