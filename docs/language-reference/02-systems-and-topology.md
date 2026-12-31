# 2. Systems & deployment topology

The outermost shells: a `system` groups `subdomain`s and `context`s (the pure domain) and then describes how to *ship* that domain as one or more `deployable`s — each pinned to a backend or frontend platform, bound to its contexts and data sources, and composed into a single `docker compose` stack. Reach for this chapter when you're deciding what runs where, on which stack, behind which UI, and how the pieces wire together.

> **Grammar:** `System`, `SystemMember`, `Subdomain`, `BoundedContext`, `Deployable`, `UiSugarBinding` / `UiComposeBinding`, `Platform`, `Framework`, `DesignPack`, `ThemeBlock`, `I18nBlock`, `TenancyBlock` · **Validators:** `checkDeployable` / `checkDeployablePlatform` / `checkDeployableRealizationAxes` (`src/language/validators/deployable.ts`) — `loom.ui-binding-unmountable-platform`, `loom.ui-framework-unhostable`, `loom.<framework>-deployable-missing-ui`, `loom.platform-knob-out-of-menu`; `loom.top-level-domain-needs-single-system`, `loom.duplicate-theme-block` (`composition.ts`); `checkTheme` + `loom.a11y-theme-contrast` (`ui.ts`, `a11y.ts`); `checkI18nBlock` — `loom.i18n-source-invalid`, `loom.i18n-duplicate` (`ui.ts`, `ddd-validator.ts`); `loom.duplicate-host-port`, `loom.duplicate-service-slug`, `loom.channelsource-unbound`, `loom.deployable-channel-unrelated`, `loom.file-field-needs-object-storage` (`src/ir/validate/checks/system-checks.ts`); `loom.tenancy-*` (`tenancy.ts`) · **Docs:** [`../architecture.md`](../architecture.md), [`../platforms.md`](../platforms.md), [`../design-packs.md`](../design-packs.md), [`../tenancy.md`](../tenancy.md), [`../channels.md`](../channels.md)

The compose stanzas and directory trees below are excerpts of real `node bin/cli.js generate system shop.ddd -o out` output for a `system Shop` with one `Orders` context, generated per backend platform, with React, Feliz and Flutter frontends.

## `system`

`'system' name=ID '{' members* '}'` — the top-level deployment grouping. Its member vocabulary (`SystemMember`) is: `subdomain`, `context`, `deployable`, `storage`, `resource`, `channelSource`, `timerSource`, `api`, `ui`, `theme`, `i18n`, `user`, a service principal `user Name { role: … }`, `roles`, `auth`, `capability`, a top-level `function`, and `test e2e`. Most of these are *also* admissible at file top level and fold into the project's single `system`; `timerSource`, `roles`, `i18n` and a service principal parse only **inside** `system { … }`. Tenancy is declared in a subdomain (see [Tenancy](#tenancy-using-registry)).

```ddd
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { reference: string, total: money }
    }
  }
  // … apis, storage, deployables …
}
```

**One `system` per project.** The composition validator (`src/language/validators/composition.ts`) folds every top-level `subdomain` / `context` / `deployable` / `ui` / … into the project's single system. An import graph with two or more `system { … }` blocks is `loom.multiple-systems`; a top-level `subdomain` or deployment member in a project with no `system` is `loom.top-level-domain-needs-single-system`. This is what lets you split one-file-per-subdomain with the deployment in its own file (see [implicit-system-composition](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/implicit-system-composition.md)). The system may be *just* a name plus deployment declarations.

A project with **no** `system` block still parses and validates, but generates nothing: code is emitted per deployable, so `generate system` fails on it with a hint showing the `system` + `deployable` lines to add.

| System member | What it declares | Reference |
|---|---|---|
| `subdomain`, `context` | the domain | [below](#subdomain--context) |
| `deployable` | a shippable backend or frontend project | [below](#deployable) |
| `storage`, `resource`, `channelSource` | physical stores and the bindings of contexts and channels to them | [14 · APIs, storage, resources & channels](14-apis-storage-resources-channels.md) |
| `timerSource` | a cron or cadence tick that raises an event | [13 · Workflows](13-workflows.md) |
| `api` | an API contract over a subdomain | [14 · APIs](14-apis-storage-resources-channels.md) |
| `ui` | pages, components, stores, areas and the frame | [15 · UI](15-ui-pages-structure.md) |
| `theme`, `i18n` | design tokens, source language | [`theme`](#theme), [`i18n`](#i18n) |
| `user`, `auth`, `roles`, `user Name { role: … }` | JWT claim shape, OIDC configuration, role catalogue, service principal | [17 · Auth](17-auth.md) |
| `capability` | a mixin applied with `is` | [11 · Capabilities](11-capabilities-filters-stamps.md) |
| `function` | an ambient expression-form helper | [7 · Functions](07-invariants-derived-functions.md) |
| `test e2e` | an end-to-end test against a deployable | [18 · Testing](18-testing.md) |

No generated tab: `system` is a container; its members emit, it does not.

## `subdomain` & `context`

```
Subdomain:      'subdomain' name=ID '{' (contexts | permissions | sensitivity | tenancies)* '}'
BoundedContext: 'context' name=ID header=DeclHeader? '{' members* '}'
```

A `subdomain` is a **logical grouping** with no code of its own — it clusters `context`s (and optional `permissions { … }` and `sensitivity { … }` catalogues, [Auth](17-auth.md), and the `tenancy using` block, [below](#tenancy-using-registry)). A `context` is the **bounded context**: it owns the domain declarations and is the unit a deployable hosts and an api derives from.

| Lives in `subdomain` | Lives in `context` (`ContextMember`) |
|---|---|
| `context` children, `permissions { … }`, `sensitivity { … }`, `tenancy using …` | `enum`, `valueObject`, `aggregate`, `event`, `payload`/`command`/`query`/`response`/`error`, `workflow`, `projection`, `criterion`, `retrieval`, `seed`, `channel`, `domainService`, `policy`, `commandHandler` / `queryHandler`, `filter` / `stamp`, a hoisted `test … for <Aggregate>` |

```ddd
subdomain Sales {
  context Orders has handlers {
    enum Status { Pending, Shipped }
    aggregate Order is optimisticallyConcurrent {
      reference: string
      total: money
      status: Status
    }
  }
}
```

A `context` may also stand directly in a `system`, or at the file root; it then belongs to an implicit `_default` subdomain.

```ddd
system Shop {
  context Notes { aggregate Note is optimisticallyConcurrent, has crud { text: string } }   // no subdomain
}
```

The split matters for the deployment layer: deployables reference **contexts** (`contexts: [Orders]`), and an `api … has routes(of: Sales)` derives its contract from a **subdomain**. A `context` name must be unique across the whole project; cross-context aggregate references must spell out `X id` (a bare type ref only resolves within the same context), and a declaration of another context is named with its context ([Foreign names](#foreign-names)).

### What a context holds

Declarations may appear in any order.

| Declaration | Reference |
|---|---|
| `enum`, `valueObject`, `aggregate` (with `entity` parts), `event`, `unique (…)` | [3 · Domain modeling](03-domain-modeling.md) |
| `abstract aggregate`, `extends` | [8 · Inheritance](08-inheritance-and-polymorphism.md) |
| `payload`, `command`, `query`, `response`, `error`, named unions | [9 · Payloads & unions](09-payloads-and-unions.md) |
| `commandHandler`, `queryHandler` | [3 · Domain modeling](03-domain-modeling.md#commandhandler--queryhandler), [6 · Behavior](06-behavior-and-statements.md) |
| `criterion`, `retrieval`, `projection` | [10 · Repositories & queries](10-repositories-and-queries.md) |
| `capability`, `filter`, `stamp` | [11 · Capabilities, filters & stamps](11-capabilities-filters-stamps.md) |
| `workflow` | [13 · Workflows](13-workflows.md) |
| `channel` | [14 · Channels](14-apis-storage-resources-channels.md#channel--channelsource) |
| `policy` (rules, read gates, named policy functions) | [17 · Auth](17-auth.md) |
| `test … for <Subject>` | [18 · Testing](18-testing.md) |
| `domainService`, `seed` | [23 · Domain services & seeds](23-domain-services-and-seeds.md) |

No generated tab on its own — what this chapter shows is how a context is *shipped*.

### Foreign names

Inside a context, a declaration of **another** context is written with its context: `Context.Name`. That holds in a type (`box: Directory.Addr`), an `X id` (`customer: Customers.Customer id`), a projection's `from` and `join`, and an event subscription (`on(e: Orders.OrderPlaced)`); `send Billing.ChargeAccount { … }` already spells its context. A bare name names a declaration of the enclosing context, a root-level declaration (the shared kernel, visible everywhere), or a built-in library declaration. The enclosing context's declaration comes first, whatever its kind: a local `event Thing` is what `Thing` means there even where a sibling context declares a `valueObject Thing` (an `X id` is the exception: it takes a local aggregate or entity part, and otherwise refuses the foreign one with the qualified spelling to write). A bare name that resolves to another context's declaration is refused (`loom.foreign-name-unqualified`). A foreign enum, value object, id or event may share its name with one the context has itself ([Two declarations of one name](#two-declarations-of-one-name)). The aggregate an `exists` quantifies takes either spelling: bare, it is the enclosing context's own or the one context's that declares it, and two in other contexts are refused (`loom.ambiguous-name`). So do the aggregate or criterion a macro argument names (`getRoute(of: Sales.Item)`), the event a `timerSource` fires (`for: Jobs.SweepTick`), the aggregate or enum of a migration's column step (`Sales.Kind.offer -> deal`) and the `X id` of a page or a component. At system level, outside every context (a `ui`'s types, `covers` / `entitles`), a bare name stays legal and an ambiguous one is refused as before.

```ddd
subdomain Sales {
  context Customers {
    aggregate Customer is optimisticallyConcurrent, has crud { name: string }
    published event CustomerJoined { customer: Customer id }
  }
  context Orders has handlers {
    aggregate Order is optimisticallyConcurrent, has crud { customer: Customers.Customer id  total: int }
    projection OrdersWithName {
      total: int
      name: string
      from Order as o
      join Customers.Customer as c on o.customer
      select total = o.total, name = c.name
    }
    workflow welcome { on(e: Customers.CustomerJoined) { } }
  }
}
```

The qualifier is spelling only: the generated code is the same as for the declaration's own context.

```ts
// node — d/<context>/order.ts
  private _customer: Ids.CustomerId;
```

Writing `customer: Customer id` inside `Orders` is refused:

```
error loom.foreign-name-unqualified: 'Customer' is declared in context 'Customers', not in 'Orders'. Name it 'Customers.Customer'.
```

#### Two declarations of one name

A context may use `Billing.Kind` beside a `Kind` of its own, or beside `Archive.Kind`, and a deployable may host two contexts that each declare a `Kind`. That holds for enums, value objects, ids and events. Each reference keeps its own declaration, and the generated code gives the two different names:

| Declaration | The generated name | In what is stored or sent |
|---|---|---|
| enum, value object | the first one is `Kind`, every other one `<Context>Kind` | the name is on the wire nowhere: only the OpenAPI component has it |
| the id of an aggregate the deployable does not host | `<Context>OrderId`, beside a hosted aggregate `Order` | nowhere |
| event | every one of them is `<Context>.<Event>` (the type `BillingPlaced`) | `Billing.Placed`, as the type of a live frame; an outbox row, a dead letter and a broker envelope have it always |

The first one is a declaration at the root of a file, then the hosted contexts in the order `contexts:` lists them, then what those reach in other contexts. So the order of `contexts:` decides a generated type name and an OpenAPI component name, and nothing else: [`ddd diff`](../tools.md#diff--is-this-change-compatible) reports such a rename as compatible.

```ddd
context Billing has handlers {
  published enum Kind { draft, paid }
  published event Placed { bill: Bill id, kind: Kind }
}
context Sales has handlers {
  published enum Kind { quote, offer }
  published event Placed { deal: Deal id, kind: Kind }
  aggregate Deal has crud, is optimisticallyConcurrent { kind: Kind  billKind: Billing.Kind }
}
deployable api { platform: node  contexts: [Billing, Sales]  … }
```

```ts
// api/sales/deal.ts
  private _kind: SalesKind;
  private _billKind: Kind;
```

- **A union's tag is the declared name.** `Billing.Total or string` answers `{ "type": "Total", … }` whatever the type is called in the code, and an event-sourced stream stores `Placed`. A union that would hold two members of one declared name is refused, naming both (`loom.union-duplicate-variant`).
- **The prefixed name must be free.** Where `SalesKind` is declared too, the model is refused (`loom.foreign-name-clash`).
- **An aggregate, workflow, projection, handler, domain service or payload record keeps its bare name**, so two hosted ones of one name stay refused (`loom.hosted-type-name-collision`).
- **Only node and React tell them apart.** A frozen target refuses the model (`loom.target-frozen-unsupported`).

**A durable event is always stored as `<Context>.<Event>`**, with or without a second one of its name: that is the `type` of its outbox row and of its dead letter, and a listener's `destination` and its claim name the event the same way (`Sales/fold/Deals.Sales.Placed`). So no stored row changes its meaning when a context, an event or a listener is added or removed, and two versions of the app may run side by side during a deploy.

```ddd
criterion Stuck of DeadLetter = this.type == "Sales.Placed"
```

```ts
// host/outbox.ts
const STORED_AS: Readonly<Record<string, string>> = {
  Placed: "Sales.Placed",
};
```

A `ui` is in no context. It names a context's value object by its bare name, in a type and in a builder, and with its context when two contexts declare the name:

```ddd
page Seat {
  route: "/seat"
  state { place: Place = Place { row: "A", number: 1 } }     // or Seats.Place { … }
  body: Text { place.row }
}
```

```tsx
const [place, setPlace] = useState<{ row: string; number: number }>(({ row: "A", number: 1 }));
```

A frontend is generated against one backend and knows the types of the contexts that backend hosts. So a `ui` may name such a type, and a type declared at the root of the file:

| The ui names | Answer |
|---|---|
| a type of a context its backend does not host | `loom.ui-type-not-served`. Host the context on that backend, or declare the type at the root |
| a bare name two contexts declare | `loom.ambiguous-ui-type` in a type, `loom.ambiguous-value-object` in a builder; the message lists the spellings |
| two enums or value objects of one name, `Seats.Place` and `Shelves.Place` | legal; the frontend gives them the names of its backend |
| two records, aggregates or projections of one name | `loom.foreign-name-clash`. Both would have that name in the frontend, so rename one |

A claim of `user { }`, and an aggregate a `tenancy using` block names, stand outside every context too. A bare name two contexts declare is refused there (`loom.ambiguous-name`), and the message lists the spellings: `user { tenantId: Directory.Org id }`.

A component declared at the root is generated into every frontend, so its types are checked against each of them. An `X id` is a string in a frontend and may name any context's aggregate.

### Published declarations

A declaration inside a context is internal to it. Another context may use only the context's **published part**: every aggregate's id, without a word, and the events, enums, value objects and records (`command`, `query`, `response`, `payload`, `error`) declared with `published` in front. Operations, handlers, workflows, repositories, projections and criteria are never published. A root-level declaration is the shared kernel: every context uses it without a word, so `published` on it is redundant and draws a warning (`loom.published-root-level`).

```ddd
subdomain Sales {
  context Orders has handlers {
    published enum Priority { Low, High }
    enum Stage { Draft, Placed }                       // internal
    published event OrderPlaced { order: Order id  priority: Priority }
    aggregate Order is optimisticallyConcurrent, has crud { priority: Priority  stage: Stage }
  }
  context Shipping {
    projection Queue key: order {
      order: Orders.Order id                           // an id: always usable
      priority: Orders.Priority?                       // published
      on(e: Orders.OrderPlaced) { priority := e.priority }
    }
  }
}
```

`published` decides what another context may use; the generated code of the declaration is the same with or without it.

```ts
// node — api/<context>/events.ts
export interface OrderPlaced {
  readonly type: "OrderPlaced";
  readonly order: Ids.OrderId;
  readonly priority: Priority;
}
```

A deployable need not host the context that declares a type. When something it hosts (a field, a parameter, a hosted value object's or event's field, …) names another context's `published` value object or enum, or the id of another context's aggregate, every backend declares that type itself, only the ones the hosted surface reaches:

```ddd
context Shared { published enum Priority { Low, High } }
context Orders { aggregate Order is optimisticallyConcurrent, has crud { priority: Shared.Priority } }
// deployable a { platform: node, contexts: [Orders], … }   — Shared is not hosted
```

```ts
// node — kernel/value-objects.ts
export type Priority = "Low" | "High";
```

A *stored* `X id` whose aggregate the deployable does not host is a different matter: the save cannot check it, and it is `loom.tenancy-ref-unresolvable` ([Reference admission](#reference-admission)). Host `X`'s context beside it, or declare the field `unchecked` (`customer: Customers.Customer id unchecked`).

A published declaration carries only built-ins, ids, root-level types and published types. A field, a list or optional element, or a union arm naming a type its context keeps internal is refused:

```
error loom.published-carries-internal: Published event 'Orders.OrderPlaced' carries 'Stage', which is internal to Orders. Mark it `published enum Stage`, move it to root level, or leave it out of 'Orders.OrderPlaced'.
```

Using another context's internal declaration — in a type, an `on(e: …)` subscription or a `send` — is refused:

```
error loom.foreign-internal-declaration: Shipping uses 'Orders.Stage', which is internal to Orders. Another context may use only Orders's aggregate ids and its published declarations: mark it `published enum Stage`, or move it to root level.
```

## `deployable`

```
Deployable:
  'deployable' name=LooseName '{'
    'platform' ':' Platform ('{' realization-axes '}')?
    ( contexts: [...] | resources: [...] | channels: [...] | gathers: [...] | targets: Deployable
    | serves: Api | serves: [Api, ...] | serves: none | ui: Ui | ui: Ui { Param: Deployable, ... } | hosts: [Ui...]
    | port: INT | auth: required|ui | design: DesignPack | favicon: STRING )*
  '}'
```

A `deployable` is one shippable project. `platform:` is the lead clause; every other clause is **order-independent**. A backend deployable lists the `contexts:` it hosts, the `resources:` binding those contexts to physical storage (plus `channels:` for broker-transported events — [Channels](14-apis-storage-resources-channels.md#channel--channelsource)), and the `serves:` api contracts it exposes. `serves:` is required on a backend deployable (`loom.serves-required`); one that serves no api (a consumer or listener) writes `serves: none`. A frontend deployable `targets:` a backend (inheriting its module set), mounts a `ui:`, and names its `design:` pack (required on every deployable that renders a ui except `flutter`, `loom.design-required`). One frontend or fullstack deployable may serve several uis with `hosts: [Web, Admin]`, and a subdomain's contexts may be inherited by any number of frontends. `port:` is the *host* port published in compose, from 1 to 65535 (`loom.deployable-port-range`); the container's internal port is the platform default. A project run natively — `npm run dev`, `dotnet run`, `gradle bootRun`, `mix phx.server`, `ng serve` — listens on its `port:` too (a `PORT` env overrides it on the node, vite and Phoenix projects), and a frontend's dev server proxies `/api` to its target backend's `port:`. `auth: required` (backend) / `auth: ui` (frontend) opts into the OIDC layer ([Auth](17-auth.md)); `favicon:` names the icon the app's page links to.  A clause on a deployable that has no use for it is `loom.deployable-clause-misplaced`: `design:` and `favicon:` where no ui is rendered, and `contexts:`, `origins:` and `auth: required` on a frontend.

A context belongs to exactly one backend deployable: its tables, its migrations and its rows live in that deployable's database. A second backend listing the same context in `contexts:` is refused (`loom.deployable-shares-context`); another deployable reads the context through its api or receives its events.

`resources:` is the explicit list of resource bindings the deployable wires: a hosted aggregate with no listed binding of the kind it needs is `loom.resource-binding-missing`. A deployable serves one tenancy: hosting contexts of two is `loom.tenancy-deployable-several`, while a context of a subdomain without a tenancy may be hosted by any. In the generated project each context is one folder beside the shared `host/`, `platform/` and `kernel/`, so a context with one of those names is refused (`loom.reserved-context-name`).

```ddd
deployable apiNode {
  platform: node
  contexts: [Orders]
  resources: [ordersState]
  serves: OrdersApi
  port: 3001
}

deployable webReact {
  platform: web
  targets: apiNode
  ui: Web { OrdersApi: apiNode }
  design: mantine
  port: 3000
}
```

> Deployable names are `LooseName` — identifiers, **not** kebab-case. `api-node` parses as `api` then `-node` and fails; write `apiNode`.

Each deployable becomes one directory under `<outdir>/` (the name slugified — `apiNode` → `api_node`) plus one `docker compose` service. Two deployables whose names slugify identically (`apiNode` + `ApiNode`) are rejected with `loom.duplicate-service-slug`; two publishing the same host `port:` with `loom.duplicate-host-port`. The orchestrator wires the database, dependency ordering, ports, CORS origins (every frontend's host URL), OTLP tracing, and (for frontends) the in-network API proxy target. Here is the compose service each platform's deployable produces in the same stack:

::: tabs backend
== node
```yaml
  api_node:
    build: ./api_node
    depends_on:
      db:
        condition: service_healthy
    environment:
      DATABASE_URL: "postgres://postgres:postgres@db:5432/api_node"
      LOG_LEVEL: "info"
      SECURE_TRANSPORT: "false"   # local http stack — no HSTS, no Secure cookies
      CORS_ORIGIN: "http://localhost:3000,http://localhost:3006,http://localhost:3007"
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318"
      OTEL_SERVICE_NAME: "api_node"
    ports:
      - "3001:3000"          # host 3001 → container 3000 (node default)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:3000/ready || exit 1"]
      interval: 5s
      timeout: 3s
      retries: 10
```
== dotnet
```yaml
  api_dotnet:
    build: ./api_dotnet
    depends_on:
      db:
        condition: service_healthy
    environment:
      ConnectionStrings__Default: "Host=db;Port=5432;Database=api_dotnet;Username=postgres;Password=postgres"
      LOG_LEVEL: "info"
      SECURE_TRANSPORT: "false"   # local http stack — no HSTS, no Secure cookies
      CORS_ORIGIN: "http://localhost:3000,http://localhost:3006,http://localhost:3007"
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318"
      OTEL_SERVICE_NAME: "api_dotnet"
    ports:
      - "3002:8080"          # container 8080 (dotnet default)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:8080/ready || exit 1"]
      # …
```
== java
```yaml
  api_java:
    build: ./api_java
    depends_on:
      db:
        condition: service_healthy
    environment:
      SPRING_DATASOURCE_URL: "jdbc:postgresql://db:5432/api_java"
      SPRING_DATASOURCE_USERNAME: "postgres"
      SPRING_DATASOURCE_PASSWORD: "postgres"
      SECURE_TRANSPORT: "false"   # local http stack — no HSTS, no Secure cookies
      CORS_ORIGIN: "http://localhost:3000,http://localhost:3006,http://localhost:3007"
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318"
      OTEL_SERVICE_NAME: "api_java"
    ports:
      - "3003:8080"          # container 8080 (Spring default; the host-side default is 8081)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:8080/ready || exit 1"]
      # …
```
== python
```yaml
  api_python:
    build: ./api_python
    depends_on:
      db:
        condition: service_healthy
    environment:
      DATABASE_URL: "postgresql+asyncpg://postgres:postgres@db:5432/api_python"
      LOG_LEVEL: "info"
      SECURE_TRANSPORT: "false"   # local http stack — no HSTS, no Secure cookies
      CORS_ORIGIN: "http://localhost:3000,http://localhost:3006,http://localhost:3007"
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318"
      OTEL_SERVICE_NAME: "api_python"
    ports:
      - "3004:8000"          # container 8000 (python default)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:8000/ready || exit 1"]
      # …
```
== elixir
```yaml
  api_elixir:
    build: ./api_elixir
    depends_on:
      db:
        condition: service_healthy
    environment:
      DATABASE_URL: "ecto://postgres:postgres@db:5432/api_elixir"
      SECRET_KEY_BASE: "6f3454…"
      PHX_HOST: "localhost"
      PHX_SERVER: "true"
      PORT: "4000"
      LOG_LEVEL: "info"
      SECURE_TRANSPORT: "false"   # local http stack — no HSTS, no Secure cookies
      CORS_ORIGIN: "http://localhost:3000,http://localhost:3006,http://localhost:3007"
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://jaeger:4318"
      OTEL_SERVICE_NAME: "api_elixir"
    ports:
      - "3005:4000"          # container 4000 (elixir/phoenix default)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:4000/health || exit 1"]
      # …
```
::: end

The divergence is the content: each backend speaks its own connection-string dialect (libpq URL / EF `ConnectionStrings__Default` / Spring `SPRING_DATASOURCE_*` / SQLAlchemy `+asyncpg` / Ecto URL), binds a different internal port, and Phoenix carries the extra `SECRET_KEY_BASE` / `PHX_*` runtime env. The host port is always your `port:`; the container port is the platform's listener (`src/platform/<name>.ts`). All five `depends_on: db` with a healthcheck wait because every backend `needsDb`. The stack also carries `prometheus` + `jaeger` sidecars for the [observability](20-observability-provenance.md) wire.

The frontend deployables are the exception — no DB, no `depends_on`, and they get the API proxy wiring instead:

::: tabs frontend
== react
```yaml
  web_react:
    build: ./web_react
    environment:
      VITE_API_BASE_URL: "http://localhost:3001/api"
      VITE_API_PROXY_TARGET: "http://api_node:3000"   # in-network → targets: apiNode
    ports:
      - "3000:3000"
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:3000/ || exit 1"]
      # …
```
== feliz
```yaml
  web_feliz:
    build: ./web_feliz
    environment:
      VITE_API_BASE_URL: "http://localhost:3001/api"
      VITE_API_PROXY_TARGET: "http://api_node:3000"
    ports:
      - "3006:3000"          # dotnet fable + vite build, served by nginx on :3000
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:3000/ || exit 1"]
      # …
```
== flutter
```yaml
  web_flutter:
    build: ./web_flutter
    environment:
      API_BASE_URL: "http://localhost:3001/api"          # Dart --dart-define, not a Vite var
      VITE_API_PROXY_TARGET: "http://api_node:3000"
    ports:
      - "3007:3000"          # flutter build web, served by nginx on :3000
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://localhost:3000/ || exit 1"]
      # …
```
::: end

`VITE_API_PROXY_TARGET` points at the *compose service name* of the deployable named in `targets:` — inside the compose network the backend is `api_node`, not `localhost` — so the bundle stays same-origin (the `injectsApiProxyTarget` flag on the surface drives this). A `web` deployable produces the same stanza shape whatever its ui framework.

The on-disk shape is idiomatic per ecosystem — each backend lays its project out the way its build tool expects:

::: tabs backend
== node
```
api_node/
  package.json  tsconfig.json  drizzle.config.ts  tsup.config.ts  Dockerfile  certs/
  migrations/        # drizzle SQL + meta, one chain per context
  host/              # index.ts (entry), boot.ts, app.ts (mounts every api unit), pooled runtime
  platform/          # problem details, migrate, obs/, auth/, lib/
  kernel/            # errors, root-level value objects
  orders/            # one folder per context: aggregates, ids, events, schema, repositories
  sales-api/         # one folder per served api: its Hono routes
```
== dotnet
```
api_dotnet/
  ApiDotnet.csproj  Program.cs  Dockerfile
  Api/                              # controllers, filters
  Application/Orders/{Commands,Queries,Requests,Responses}/
  Domain/{Common,Enums,Events,Ids,Orders,ValueObjects}/
  Infrastructure/{Events,Persistence,Persistence/Configurations,Repositories}/
  Middleware/  Migrations/  Observability/  Serialization/  certs/
```
== java
```
api_java/
  build.gradle.kts  settings.gradle.kts  Dockerfile
  src/main/java/com/loom/apijava/
    platform/{auth,config,persistence,web}/  kernel/  host/
    orders/{domain,application,persistence}/   # entity, repository port, service, DTOs, JPA impl
    ordersapi/                          # controllers for the served api
  src/main/resources/db/migration/      # Flyway SQL
```
== python
```
api_python/
  pyproject.toml  Dockerfile
  app/
    main.py  settings.py
    domain/
    db/repositories/
    http/
    obs/
  migrations/  certs/
```
== elixir
```
api_elixir/
  mix.exs  config/  rel/  Dockerfile
  lib/
    api_elixir/orders/                  # Ecto schemas / changesets / repositories
    api_elixir_web/{api,api/schemas,controllers}/
      components/ live/                 # only when the deployable mounts a `ui:`
  priv/repo/migrations/  priv/static/  certs/
```
::: end

The frontend trees are UI-shaped — pages, an API client, e2e page objects — and carry no domain or DB layer:

::: tabs frontend
== react
```
web_react/
  index.html  vite.config.ts  package.json  tsconfig.json  Dockerfile
  src/
    api/         # generated React-Query client
    pages/orders/
    lib/  locales/  theme.ts  i18n.ts
  e2e/pages/     # Playwright page objects + smoke spec
  certs/
```
== feliz
```
web_feliz/
  App.fsproj  index.html  vite.config.js  tailwind.config.js  package.json  Dockerfile
  .config/dotnet-tools.json   # fable
  src/App.fs                  # one Elmish MVU program: wire types, pages, views
  e2e/pages/
```
== flutter
```
web_flutter/
  pubspec.yaml  Makefile  Dockerfile     # make apk / ipa build the native targets
  lib/
    main.dart  config.dart  models.dart  providers.dart  i18n.dart
    pages/
  web/  test/
```
::: end

### The composed stack

`generate system` emits one `docker-compose.yml` at the output root that ties the deployables together with a **single shared `db`** postgres service. Each postgres `storage` is one database inside that instance (a backend that binds no storage gets its own) — created by a generated `db-init/` script the `db` service runs on first boot:

```sql
-- db-init/00-create-databases.sql (auto-generated, excerpt)
SELECT 'CREATE DATABASE "primary"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'primary')\gexec
```

```yaml
# docker-compose.yml — the shared db service the backends depend_on
  db:
    image: postgres:18-alpine
    environment:
      POSTGRES_DB: postgres
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      PGDATA: /var/lib/postgresql/data
    volumes:
      - pgdata:/var/lib/postgresql
      - ./db-init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres"]
```

Each backend's connection string targets its storage's database (`…/primary`) on the shared `db` host, so backends bound to one storage share their rows. The whole stack comes up with `docker compose up` from the output root. The first backend on a database applies the migrations of every module the database's backends host; the others start after it and apply none ([`migrations.md`](../migrations.md#databases-and-who-migrates-them)). Every backend and persistence adapter maps every shared table column for column, a value object as its leaf columns, so any of them shares a database with any other.

## Backend platforms

The reference pair is `platform: node` with the React `shadcn` pack. Every other platform, ui framework and design pack is frozen: a construct it does not render is refused with `loom.target-frozen-unsupported`, and a macro prints the same source on every host without reading the target. The frozen ones are experimental: `version 1` supports the reference pair, and each deployable that generates for another target gets one warning that says so (`loom.target-experimental`).

`platform:` admits five backend families, three frontend platforms, the `gateway` ([below](#gateway-platform--gathers)) and the contract-class `mock`. The full `Platform` rule:

```
Platform: 'dotnet' | 'node' | 'web' | 'feliz' | 'flutter' | 'elixir' | 'python' | 'java' | 'gateway' | 'mock' | STRING;
```

A `mock` deployable takes `contexts:` and `serves:` like a backend and a frontend may `targets:` it, but it runs no domain logic and owns no database: its generated app serves the `node` backend's routes and schemas from an in-memory store of generated rows ([`platforms.md`](../platforms.md#registered-platforms)).

The backend families and what they generate (registered in `src/platform/registry.ts`, each implementing `PlatformSurface`; the client-safe facts live in `src/platform/metadata.ts`):

| `platform:` | Stack | Container port | DB | Mounts a `ui:` |
|---|---|---|---|---|
| `node` | Hono + Drizzle + Zod (TypeScript) | 3000 | postgres | no |
| `dotnet` | ASP.NET + EF Core + Mediator (CQRS) | 8080 | postgres | embeds a SPA |
| `java` | Spring Boot + Spring Data JPA | 8080 (host default 8081) | postgres | embeds a SPA |
| `python` | FastAPI + SQLAlchemy 2 (async) | 8000 | postgres | embeds a SPA |
| `elixir` | Phoenix + Ecto, LiveView when a `ui:` is mounted — fullstack | 4000 | postgres | LiveView or a SPA |

The host `port:` has a default per platform: `node` 3000, `dotnet` 8080, `python` 8000, `java` 8081, `elixir` 4000; `web` by the framework it renders (`react` 3001, `svelte` 3002, `vue` 3003, `angular` 3004); `feliz` 3005; `flutter` 3006.

These are the only spellings — the legacy aliases (`hono` → `node`, `fastapi` → `python`, `phoenix`/`phoenixLiveView` → `elixir`) were **retired**; writing them is a parse error (`Unexpected 'phoenix'. Expected one of: 'dotnet', 'node', …`). A backend may pin a `family@version` via the `STRING` alternative — `platform: "node@v5"` selects the zod-4 / TS-6 Hono package, which is also what bareword `platform: node` resolves to. `elixir` is dual-natured: it owns a database **and** mounts a `ui:` (Phoenix LiveView), so it is the one *fullstack* platform; `dotnet`, `java` and `python` are backend-only until the deployable declares `ui:`, at which point they embed the referenced SPA bundle under their served static root.

Per-platform output for the same `aggregate Order` is the subject of [Aggregates & domain model](03-domain-modeling.md); here the platform choice is what selects the *whole project shape* shown above.

## Frontend platforms & `targets:`

```
Framework: 'react' | 'svelte' | 'vue' | 'angular' | 'feliz' | 'flutter' | 'phoenixLiveView';
```

The frontend-only platforms are `web`, `feliz` and `flutter`. `web` is the static-bundle SPA: it renders the framework its bound ui names — `react` (the default when the ui states none), `vue`, `svelte` or `angular` — so the framework is chosen once, on the `ui`, never on the deployable. Frontends own no server logic or database; a frontend deployable **`targets:` a backend** and renders pages against that backend's wire shape. Every frontend deployable must mount a `ui:` (or `hosts:`) — one without is rejected with `loom.web-deployable-missing-ui` / `loom.feliz-deployable-missing-ui` / `loom.flutter-deployable-missing-ui`.

```ddd
ui Admin {
  framework: vue            // the ui picks the framework
  page Home { route: "/" body: Heading { "Admin", level: 1 } }
}

deployable webVue {
  platform: web
  targets: apiNode
  ui: Admin
  design: vuetify
}

deployable webReact {
  platform: web
  targets: apiNode          // inherit apiNode's module set + proxy its /api
  ui: Web { OrdersApi: apiNode } // the backend that serves the api the pages call
  design: mantine
  port: 3000
}

deployable webFeliz {
  platform: feliz design: "corporate"       // F#/Fable/Elmish — no design pack menu, daisyUI theme
  targets: apiNode
  ui: Web { OrdersApi: apiNode }
  port: 3006
}

deployable webFlutter {
  platform: flutter         // Dart/Riverpod — web bundle in compose, apk/ipa via Makefile
  targets: apiNode
  ui: Web { OrdersApi: apiNode }
  port: 3007
}
```

`targets:` is **module inheritance** — a frontend has no domain code of its own, so the enrichment pass copies the target backend's `moduleNames` onto it (`src/ir/enrich/enrichments.ts` → `enrichDeployables`). `ui: Web { OrdersApi: apiNode }` binds each api the ui names to the backend that serves it, which is the `targets:` deployable. Two frontend families build outside the shared Vite static pipeline: **Feliz** (`dotnet fable` → JS → `vite build`) and **Flutter** (`flutter build web`, plus native `make apk` / `make ipa` from the same Dart source, which compose does not serve).

### Which host can serve which framework

A `ui` declaration owns its framework (`ui Web { framework: vue … }`; omitted → its host platform's default: `react` on `web` and on the SPA-embedding backends, `phoenixLiveView` on `elixir`, the platform's own framework on `feliz` / `flutter`). The hosting deployable's platform must be able to serve it — `PlatformSurface.hostableFrameworks`:

| Host platform | Hosts |
|---|---|
| `web` | any static bundle: `react`, `vue`, `svelte`, `angular` |
| `dotnet`, `java`, `python` | the static bundles **plus** `feliz` (the backend Dockerfile runs the Fable stage) |
| `elixir` | `phoenixLiveView` (its own runtime) plus every static bundle and `feliz`, all served under `/app` |
| `feliz` | `feliz` only |
| `flutter` | `flutter` only |
| `node` | nothing — `mountsUi: false`; a `ui:`/`hosts:` on it is `loom.ui-binding-unmountable-platform` |

A mismatch (a `framework: phoenixLiveView` ui on a `web` host, say) is rejected with `loom.ui-framework-unhostable`. `phoenixLiveView` is a *framework*, not a platform — it is what an `elixir` deployable's `ui:` renders (HEEx, not a separate SPA deployable). A backend can mount several UIs at once with `hosts: [Web, Admin]`.

## Gateway platform & `gathers:`

> The gateway is not part of version 1: `platform: gateway` is refused (`loom.gateway-after-v1`), and each web deployable has a port of its own. This section describes the construct as it comes after version 1.

```
GatheredPart: deployable=[Deployable] 'at' path=STRING;
GatewayApp:   'app' part=[Deployable] 'label' label=STRING;
```

A `gateway` deployable is one front door over several web deployables: its `gathers:` clause lists each one with the base path it is served under. Its optional `apps { … }` block is the list of apps it offers, written by hand: each entry names a gathered part and its label, in the order shown.

```text
deployable site {
  platform: gateway
  port: 8080
  gathers: [ backoffice at "/", ops at "/ops" ]
  apps {
    app ops label "Operations"
    app backoffice label "Back office"
  }
}
```

A gateway hosts nothing of its own — no context, ui, api or database. The validator holds the clause to these rules:

| Rule | Code |
|---|---|
| `gathers:` appears only on a `gateway` deployable | `loom.gateway-gathers-misplaced` |
| a gateway gathers at least one deployable | `loom.gateway-gathers-missing` |
| a gateway declares no `contexts:`, `resources:`, `channels:`, `serves:`, `ui:` or `hosts:` | `loom.gateway-clause-invalid` |
| a path starts with `/`, ends in `/` only when it is the root `/`, is made of plain segments (letters, digits, `-`, `_`, `.`, `~`; never empty, `.` or `..`), and stays out of `/api` and `/_gateway`, which the gateway keeps for the backend and for itself | `loom.gateway-path-invalid` |
| no two parts share a path (`/` and `/ops` coexist: only an exact duplicate is refused) | `loom.gateway-path-duplicate` |
| no part is listed twice | `loom.gateway-part-duplicate` |
| every part is a frontend (`web`, `feliz` or `flutter`) | `loom.gateway-part-not-web` |
| `apps { … }` appears only on a `gateway` deployable | `loom.gateway-apps-misplaced` |
| every listed app is a part the gateway gathers (a gathered part may go unlisted) | `loom.gateway-app-not-gathered` |
| no app is listed twice | `loom.gateway-app-duplicate` |
| every part `targets:` the same backend, so one session and one `/api` serve them all | `loom.gateway-targets-mixed` |
| no deployable sits behind two gateways | `loom.gateway-part-shared` |

A part with no `targets:` is the frontend's own `loom.frontend-targets-missing`.

What it generates:

- **Each part is built under its path.** A part at `/ops` builds with that base (vite's `base`, the router basename, Angular's `baseHref`, SvelteKit's `paths.base`, Flutter's `--base-href`; Feliz's router matches and navigates beneath it), and its own server answers beneath it, so it also works on its own port at `http://localhost:<port>/ops/`. A part at `/` builds as it would without a gateway. Its compose healthcheck and chart probes reach it under the path.
- **Compose:** a `<gateway>/` project (an nginx `Dockerfile` and `nginx.conf`, plus `apps.json` when it lists apps) and a service on the gateway's port. It routes `/api` to the backend the parts target (unbuffered, so the realtime stream flows) and each path to its part, unchanged. Everything under `/_gateway/` is its own: its probe at `/_gateway/health`, its list of apps at `/_gateway/apps` when it declares `apps { … }`, and a 404 for any other path there. It starts once the parts and the backend are healthy.
- **The apps list:** `/_gateway/apps` answers `[{ "path", "label", "labels"? }]` in the block's order. `label` is the source-language text; the labels are catalog entries (`<gateway>.apps.<part>.<hash>`, filed under the gateway's name by `ddd i18n`), and `labels` carries each locale a translation exists for. A ui shows the list only where it renders the `Apps {}` primitive, which fetches it at run time and picks the label for the page's language. No ui names another, so changing the list or the parts regenerates the gateway and nothing else; without the block there is no list, and `Apps {}` renders nothing.
- **Kubernetes:** the Ingress is the front door: `/api` to the backend's Service, each path to its part's Service, the longer paths first; with an apps list, `/_gateway` to the gateway's own small workload (stock nginx serving its probe and the list from a ConfigMap). The chart renders it on by default (`<gateway>.ingress.enabled`, with `ingress.host` and `ingress.className` as for any Ingress); the raw `k8s/` manifests carry it host-less.

## Design packs

```
DesignPack: ID | STRING;
```

`design:` picks the template pack the UI generator renders pages against. It is **required** on every deployable that renders a ui — there is no default pack — and is `loom.design-required` when absent; it is only meaningful on a deployable that mounts a UI (ignored otherwise). Each pack is keyed to a frontend *format*; the validator cross-checks the pack against the framework the deployable renders (Rule 14 in `deployable.ts`), so `platform: web … design: vuetify` is an error ("Design pack 'vuetify' is a vue pack but framework 'react' renders tsx. Use one of: mantine, chakra, mui, shadcn."). A bare name is a built-in pack family, checked by the validator against pack discovery (`BUILTIN_PACK_LATEST` in `src/util/builtin-formats.ts`, which mirrors `designs/`) rather than the grammar, so adding a pack needs no grammar edit; any other bare name is `loom.design-pack-unknown`, which suggests the nearest family and lists them all. Bare names resolve to the current major; pin one explicitly with `family@version` (`design: "mantine@v9"`).

| Framework (format) | Packs (bareword → version) |
|---|---|
| `react` (tsx) | `mantine` (v9), `shadcn` (v4), `mui` (v7), `chakra` (v3) |
| `vue` | `vuetify` (v3), `shadcnVue` (v1) |
| `svelte` | `shadcnSvelte` (v1), `flowbite` (v1) |
| `angular` | `angularMaterial` (v1), `primeng` (v1), `spartanNg` (v1) |
| `phoenixLiveView` (heex) | `coreComponents` (v3), `daisyui` (v1) |
| `feliz` | no pack menu — `design:` names a daisyUI *theme* (`design: dracula`) |
| `flutter` | no pack — Material widgets rendered procedurally; `design:` is not required |

A `STRING` value points at a **custom pack** — a directory with a `pack.json`, resolved relative to the `.ddd` file that declares the deployable. `ddd parse` / `ddd generate` load it and refuse a malformed one with `loom.design-pack-invalid` (or `loom.design-pack-format-mismatch` for the wrong format); the editor cannot read the directory and only warns (`loom.design-pack-custom-unchecked`). The body walker dispatches each page primitive through the active pack's templates under `designs/`; see [`../design-packs.md`](../design-packs.md) for the authoring contract.

## Realization axes

`platform:` can carry an optional `{ … }` block holding **one realization axis**, `persistence:` — which data layer a backend renders, without changing the platform:

```ddd
deployable apiDotnet {
  platform: dotnet {
    persistence: dapper   // data layer
  }
  contexts: [Orders]
  // …
  serves: none
}
```

The bare `platform: dotnet` form is unchanged — the block is optional, and an absent `persistence:` takes the platform's default. Its *value* is validated against a per-platform menu (`src/platform/adapter-metadata.ts`, read by `src/language/validators/data/platform-rules.ts`), not the grammar. Every backend has one emission style and one directory layout; neither is selectable:

| Backend | `persistence:` | Directory layout |
|---|---|---|
| `node` | `drizzle` (default), `mikroorm` | by context — `<context>/`, `kernel/`, `platform/`, `host/`, and one folder per api |
| `dotnet` | `efcore` (default), `dapper` | by context — `<Context>/Domain/`, `Application/`, `Infrastructure/`, beside `Kernel/`, `Platform/`, `Host/` |
| `java` | `jpa` | by context — `<context>/domain/`, `application/`, `persistence/` |
| `elixir` | `ecto` | by Phoenix context — `lib/<app>/<context>/` |
| `python` | no adapter menu — the clause is rejected | by context — `app/<context>/`, `app/kernel/`, `app/platform/`, `app/host/` |

An out-of-menu value is `loom.platform-knob-out-of-menu` (`'persistence: efcore' on deployable 'apiNode' is not available on platform 'node'. Available: 'drizzle', 'mikroorm'.`). Frontends carry **no** axis — `platform: web { persistence: drizzle }` is rejected with the same out-of-menu code (`Platform 'web' exposes no 'persistence:'`). Any other clause in the block — `directoryLayout:`, `application:`, `foundation:`, `transport:`, `runtime:` — does not parse (`Expecting token of type '}' but found 'directoryLayout'`).

No generated tab here — `persistence:` selects *which* emitter subtree renders the data layer; the divergence is structural across whole projects, not a single excerptable line.

## `theme`

```
ThemeBlock: 'theme' '{' (name=LooseName ':' value=STRING)* '}'
```

A system-level design-token block — framework-agnostic visual identity consumed by every frontend deployable in the system. At most one `theme { … }` per project (`loom.duplicate-theme-block`). Token names and value rules are pinned by `checkTheme`:

| Token | Validation |
|---|---|
| `primary` `secondary` `accent` `success` `warning` `error` `neutral` | CSS hex (`#RGB` / `#RRGGBB` / `#RRGGBBAA`) — named colours / `rgb()` / CSS vars rejected; a colour no text colour clears WCAG-AA on warns `loom.a11y-theme-contrast` |
| `radius` | `none` \| `sm` \| `md` \| `lg` \| `xl` |
| `colorScheme` | `light` \| `dark` \| `auto` |
| `fontFamily` `fontFamilyMono` | a CSS font stack; its first family is a [Fontsource](https://fontsource.org) family or a generic one (see [Fonts](#fonts)) |

```ddd
theme {
  primary: "#2563eb"
  neutral: "#64748b"
  radius: "md"
  fontFamily: "Inter, system-ui, sans-serif"
}
```

The tokens are intentionally framework-neutral: one shared preparer (`src/generator/_frontend/theme-preparer.ts`) fills defaults and derives 10-shade ramps, and each pack renders them its own way — Mantine's `createTheme` (React), `src/theme.ts` (Vue), a CSS-custom-property sheet (Svelte, Angular `src/styles.css`, Phoenix `priv/static/assets/theme.css`). Feliz and Flutter do not read `theme` (Feliz takes a daisyUI theme name from `design:`; Flutter seeds Material 3 from a fixed colour).

::: tabs frontend
== react
```ts
// src/theme.ts — generated, do not edit by hand
const brand: MantineColorsTuple = [
  "#eef2fc", "#cfdbf7", "#b0c4f1", "#89aaf4", "#6793f1",
  "#467bee", "#2563eb", "#1144b6", "#0a2b72", "#07132c",   // #2563eb at shade 6
];
const neutral: MantineColorsTuple = [ "#f3f5f6", /* … */ "#16191d" ];

export const theme = createTheme({
  primaryColor: "brand",
  primaryShade: { light: 6, dark: 5 },
  colors: { brand, gray: neutral },
  defaultRadius: "md",
  fontFamily: "Inter, system-ui, sans-serif",
  fontFamilyMonospace: "ui-monospace, SFMono-Regular, \"SF Mono\", Menlo, Consolas, monospace",
  // headings + per-component defaultProps (radius: "md") follow …
});
```
== angular
```css
/* src/styles.css — base resets + the tokens projected from `theme { … }` */
body {
  margin: 0;
  font-family: Inter, system-ui, sans-serif;
}
:root {
  --app-primary: #2563eb;
  --app-accent: #ffb98a;
}
```
::: end

The Phoenix `theme.css` carries the same ramp as CSS custom properties (`--color-brand-0 … --color-brand-9`, `--color-primary: var(--color-brand-6)`, a `--color-neutral-*` ramp). The shade ramp is *derived* from the single `primary` hex — your colour lands at shade 6 (the `primaryShade.light` index), with lighter tints above and darker shades below. Omit `theme` entirely and the built-in defaults apply (indigo `#4f46e5`, `md`, and the platform's own UI font: `system-ui, -apple-system, …, sans-serif`, so no web font is loaded unless the theme names one).

Every design honours a token or refuses it, never drops it: a token the deployable's design does not honour is refused: `loom.theme-token-unsupported` is an error naming the deployable, the design and the tokens.  Which tokens each built-in design honours is the table in `src/util/theme-tokens.ts`, held to the generated output by a census.

### Fonts

A font stack names a web font when its first family is not a generic family (`system-ui`, `sans-serif`, `serif`, `monospace`, `ui-monospace`, …) or a system-font alias (`-apple-system`, `BlinkMacSystemFont`).  The generator bundles that family with the app from its Fontsource package, so the page never depends on a font CDN or on what the viewer has installed; the later families are fallbacks and are never bundled.  A stack that starts with a generic family names no web font and loads none, which is the default.

The family must be one Fontsource publishes (matched case-insensitively; the list is `src/util/fontsource-families.ts`, regenerated by `node scripts/gen-fontsource-families.mjs`).  Any other first family is refused: `loom.theme-font-unbundleable` is an error naming the token, the family and the deployables whose design honours it.  Body text loads weights 400, 500, 600 and 700, monospace 400 and 700, of those the family ships.

```ddd
theme {
  fontFamily: "Inter, system-ui, sans-serif"
  fontFamilyMono: "JetBrains Mono, ui-monospace, monospace"
}
```

::: tabs frontend
== react
```ts
// package.json — dependencies
"@fontsource/inter": "5.3.0",
"@fontsource/jetbrains-mono": "5.3.0",

// src/main.tsx
// Auto-generated.
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
```
== phoenix
```css
/* assets/css/app.css — the Tailwind CLI inlines each stylesheet */
@import "@fontsource/inter/400.css";
/* … one per weight … */
@tailwind base;
```
```json
// assets/package.json — `build:fonts` copies the files the stylesheets name
// beside the built app.css, and the Dockerfile copies them into the image
"build": "npm run build:fonts && npm run build:css && npm run build:js",
"build:fonts": "mkdir -p ../priv/static/assets/files && cp node_modules/@fontsource/inter/files/*-400-normal.woff* … ../priv/static/assets/files/",
```
::: end

Svelte loads the stylesheets from the root `+layout.svelte`, Angular `@import`s them at the top of `src/styles.css`.

## `i18n`

```
I18nBlock: 'i18n' '{' ('source' ':' source=STRING ','?)? '}'
```

Declares the language the `.ddd` text is written in, as a BCP-47 tag. At most one per system (`loom.i18n-duplicate`); a tag `Intl.getCanonicalLocales` rejects is `loom.i18n-source-invalid`. Absent, the source language is `en` and the generated output is unchanged.

```ddd
system Shop {
  i18n { source: "de" }
  …
}
```

The source language names the source catalog (`contracts/messages.de.json`, each frontend's `src/locales/de.json`), the runtime fallback every `t()` lookup lands on, the `<html lang>` of the generated shells, and — on Phoenix — the `.po` tree (`priv/gettext/de/`), gettext's default locale and the CLDR backend's locale. The translator tree's `locales/de/<ns>.json` files then hold *overrides* of the source text rather than translations (see [`../tools.md`](../tools.md#i18n-translator-workflow-ddd-i18n)).

On Phoenix, a ui with an interpolated message or a `DateDisplay` also formats numbers and dates through CLDR in the locale the request negotiated (the `<time datetime>` attribute stays ISO):

```ddd
body: Stack { Text { `You have {n, number} items` }, DateDisplay { now() } }
```

```heex
<%= icu(pgettext("Web.page.Stats.text.qvaet7", "You have \x7Bn, number\x7D items"), [n: @n]) %>
<time datetime={to_string(DateTime.utc_now())}><%= format_date(DateTime.utc_now()) %></time>
```

### Model text: `label(…)` and `plural(…)`

```
ModelText: kind=('label' | 'plural') '(' path+=NameRefIdent ('.' path+=MemberName)* ')';
```

Text a user sees about a MODEL element is keyed by the element, not by the page that shows it, so a word on six pages is one catalog entry. The path is `[Ctx.]Type[.member]`; the context qualifier is needed only when two contexts declare the type.

| Call | Catalog key | English default |
|---|---|---|
| `label(Task)` | `Projects.Task.name.one` | `Task` |
| `plural(Task)` | `Projects.Task.name.other` | `Tasks` |
| `label(Task.title)` | `Projects.Task.field.title` | `Title` |
| `label(Task.complete)` | `Projects.Task.op.complete` | `Complete` |
| `label(Status.Draft)` | `Projects.Status.value.Draft` (a root-level enum: `_system.Status.value.Draft`) | `Draft` |

```ddd
Heading { plural(Task) }    // React: {t("Projects.Task.name.other", "Tasks")}
```

The calls are admitted only in page and component bodies (`loom.model-text-outside-ui`) and never inside a backtick template or a `+` chain (`loom.model-text-in-template`) — a placeholder carries data, never words. `plural()` takes a type, not a member, an enum or an error (`loom.model-text-plural-member`); a path naming nothing, or a type two contexts declare left unqualified, is `loom.model-text-unresolved`. The implicit sites (a form field's label, an enum option, a submit button) follow the same rule: a context that references a value object or enum it does not declare, while two other contexts each declare that name, is `loom.model-text-implicit-ambiguous` — declare the type in the referencing context or at the system level. `label` and `plural` are soft keywords: a field, parameter or containment may still be called `label`, but a `function` or `operation` may not.

## `tenancy using <Registry>`

```
TenancyBlock: 'tenancy' 'using' registry=[Aggregate] ('{' entries+=TenancyEntry* '}')?;
TenancyEntry: kind=ID 'using' binding=MacroCall;
TenantSource: 'user' '.' claim=[UserField] | ('header' | 'path') name=STRING;   // deployable `tenant:` clause
```

A subdomain member naming the tenant registry: the block lives in the subdomain that declares the registry (`loom.tenancy-block-registry-elsewhere`), a subdomain holds at most one (`loom.tenancy-block-duplicate`), two registries of one system differ in name (`loom.tenancy-registry-duplicate`), and with several tenancies a context names the one it joins, `has multitenancy(Lab)` ([Several tenancies](../tenancy.md#several-tenancies)). The block marks its registry `is tenantRegistry`, so the author never writes that. Its entries bind an author's aggregate to a runtime concept: `membership using Member(…)` and `partnership using Partner(…)` (`loom.tenancy-entry-kind`, `loom.tenancy-entry-duplicate`, `loom.tenancy-entry-unknown-aggregate`). How a request names its tenant is the backend deployable's `tenant:` clause — `tenant: user.<claim>` (the token claim, typed `<Registry> id` or `<Registry> id?`: `loom.tenancy-claim-type-mismatch`), `tenant: header "<name>"` or `tenant: path "<param>"`; a deployable that serves tenant data without one is `loom.tenancy-tenant-missing`, and every claim the deployables name must agree (`loom.tenancy-claim-disagreement`). A context that `has multitenancy` holds tenant data: every aggregate in it is `tenantOwned` (stamped + filtered) and every event carries a tenant. `is tenantOwned` marks one aggregate or event of another context the same way. The registry lives outside a `has multitenancy` context (`loom.tenancy-registry-marked`). Every other aggregate is shared reference data, read by every tenant, with no marker.

```ddd
system Shop {
  user { id: guid  tenantId: Org id }
  subdomain Sales {
    tenancy using Org
    context Accounts {
      aggregate Org is optimisticallyConcurrent { name: string }               // the registry
    }
    context Orders has multitenancy, handlers {
      aggregate Order is optimisticallyConcurrent { reference: string }        // tenant data
    }
    context Catalog {
      aggregate Plan is optimisticallyConcurrent { name: string }              // shared data
    }
  }
  // storage / resource / an `auth: required`, `tenant: user.tenantId` deployable …
}
```

Data visibility is flat: a `tenantOwned` row is visible to its own tenant only (`tenant_id = <operating tenant>`), and `tenant` (the column `tenant_id`) is the only field tenancy adds. The registry is flat: it carries no hierarchy, and a registry row is visible to its own tenant only. The generated filters, stamps, and the `loom.tenancy-*` / `loom.policy-*` gate catalogue are covered in [`../tenancy.md`](../tenancy.md) and [Capabilities, filters & stamps](11-capabilities-filters-stamps.md).

A create of the registry founds a new tenant, so it must be gated, by its own `requires` or by a `policy { write <Registry> requires … }` rule (`loom.tenancy-root-create-ungated`).

### Reference admission

An `X id` a row stores from a request, in a field of its own or inside a value
object, resolves in the target's scope: an id of
another tenant's `tenantOwned` row is refused exactly like an id of no row
(422 — the backend's answer to a dangling reference); shared and registry targets are
checked by the foreign key alone.  An id of another context's aggregate is
checked through the producer's by-id read as the caller (its read gate, then
its scope) when the deployable hosts the producer on the writer's storage; one
it cannot reach is `loom.tenancy-ref-unresolvable` — an error under
`enforcement: denyByDefault`, and a warning under `opt` for a tenant-scoped
target.  See
[`../tenancy.md` → "Reference admission"](../tenancy.md#reference-admission).

A save probes only the references it sets or changes (a create probes all of them), so a row stays editable for a caller who cannot read what it already points at. A frozen backend probes every reference on every save.

### `currentTenant` — the operating scope

Backend code may read one member:

- `currentTenant` — the id of the tenant the request operates *in*: the caller's home tenant (the tenancy claim) unless the request carries an `x-tenant-context: <tenant id>` header naming a registry row the caller can read through the registry's read rules. Every backend's auth middleware resolves the header once, before any handler runs; anything it does not admit — or any header on a token with no tenancy claim — is a 403.
The `tenantOwned` filter and stamp anchor on `currentTenant`; `currentUser` is never rewritten by a switch.

```ddd
aggregate Account is tenantOwned, optimisticallyConcurrent has crud {     // filter + stamp: currentTenant
  label: string
}
```

`.tenant` lowers to the principal member `currentUser.operatingTenant`, which the gate sets:

```ts
// node — auth/middleware.ts (generated)
const operatingTenant = await tenantContextFor(homeTenant, requestedTenantContext);   // registry read under the home principal
if (operatingTenant === null) return tenantContextForbidden(c, requestedTenantContext ?? "", homeTenant);
const user: User = { ...homeUser, operatingTenant };

// db/audit-stamp.ts (generated)
return { ...row, tenant: currentUser.operatingTenant };
```

`tenant` is the only member, and it is backend-only (`loom.tenant-context-surface`); a read needs `auth: required` on every backend deployable hosting it (`loom.tenant-context-gate-unmet`). The gate table and the per-backend seams are in [`../tenancy.md`](../tenancy.md#currenttenant--the-operating-scope-and-its-switch-gate).

### The access reason and the access record

A switch to a tenant other than the caller's home tenant, in which the caller holds no active membership, needs an `x-access-reason` header (400 without one) and writes a row of the built-in `AccessRecord`, per actor, reason and UTC day, in the operating tenant. A member switching into their tenant sends no reason and leaves no record. The registry's context carries `AccessRecord` wherever the registry has a read rung (`allow on <Registry> when …`); nothing is declared, every read of it answers 403 until a `policy` line gates it, and writing `is accessRecord` on an aggregate is `loom.access-record-builtin`. The rules, the generated middleware and the write are in [`../tenancy.md`](../tenancy.md#the-access-reason-and-the-access-record).

```ddd
policy {
  allow on Org when currentUser.role == support
  read AccessRecord requires currentUser.role == admin
}
```

```ts
// boot.ts (generated): the switch gate's write
registerAccessRecorder({ async record(actor, tenant, reason) { /* lock, UPDATE the day's row, else INSERT */ } });
```

## `migration` — recording data changes

A `migration "name" { … }` block says what the schema diff cannot: a rename, a value for a new required column, or raw SQL. It stands at the file root or in `system { }`, and `ddd migrate add` records its steps into the migration chain.

| Step | Means |
| --- | --- |
| `Order.qty -> quantity` | rename a column, keeping its data |
| `Order -> PurchaseOrder`, `A.Note -> B.Memo` | rename or move a table |
| `Status.Draft -> Pending`, `Sales.Status.Draft -> Pending` | rename a stored enum value |
| `Order.rank := quantity + 1` | backfill a new or newly required column |
| `sql "…"` / `sql before "…"` | raw Postgres, run once after / before the schema steps |
| `OrderBoard empty`, `OrderBoard := from … select …` | the initial rows of a new folded projection |

```ddd
migration "rank" {
  Order.qty -> quantity
  Order.rank := quantity + 1
}
```

```sql
-- node — migrations/contexts/Orders/…_orders_rank.sql, then …_rank_concurrent.sql for the backfill
ALTER TABLE "orders"."order" RENAME COLUMN "qty" TO "quantity";
ALTER TABLE "orders"."order" ADD COLUMN "rank" INTEGER NULL;
UPDATE "orders"."order" SET "rank" = ("quantity" + 1) WHERE "rank" IS NULL;
-- … a NOT VALID check, VALIDATE, then
ALTER TABLE "orders"."order" ALTER COLUMN "rank" SET NOT NULL;
```

A step on a field or an enum value names its owner with the context where several contexts declare the name; the bare name is refused there (`loom.ambiguous-name`):

```ddd
migration "deal" {
  Sales.Kind.offer -> deal
  Sales.Order.total := 0
}
```

```sql
UPDATE "sales"."orders" SET "kind" = 'deal' WHERE "kind" = 'offer'
```

**Loom generates no down migration**: you roll forward, and recover from a bad migration with a backup and the next migration. The `.sql` backends are forward-only and EF's `Down()` is empty. Ecto migrations are written as `change/0`, so Ecto itself can reverse the plain DDL in them (not a raw `sql` step), and the Phoenix timer migration carries a `down`. Gates, the chain and every step's rules are in [`../migrations.md`](../migrations.md).

A step that destroys data is recorded only under `ddd migrate add --allow-destructive`. Each context has its own migration chain and ledger (`"<schema>".__migrations`), and each deployable one more chain for its runtime tables. A move between contexts of two deployables is refused (`loom.migration-move-across-databases`).

