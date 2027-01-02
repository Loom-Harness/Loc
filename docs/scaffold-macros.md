# Macros — `scaffold`, `crud`, `softDelete`, `sharing`

Macros are compile-time `has <name>(...)` header items that splice
declarations into the host AST before lowering.  They expand to
ordinary DSL constructs you could have written by hand — every macro
documents its **source-equivalent**.

The stdlib ships three families:

- **Scaffolding** — `scaffold`, `scaffoldSubdomain`, `scaffoldContext`,
  `scaffoldAggregate`, `scaffoldWorkflow`.
  Synthesise UI pages from a domain.
- **CRUDish** — `crud`.  Adds a generated `create(...)` factory,
  `update(...)` operation, and `destroy {}` terminator to an aggregate.
- **Cross-cutting capabilities** — `softDelete` /
  the context form of `softDelete`.  Add soft-delete behaviour via
  the [capability surface](capabilities.md).  (Audit is the builtin
  `capability timestamped` / `attributed`, not a macro; see below.)

Macros are applied with `has <macro>(<args>)` on the host
declaration:

```ddd
aggregate Note is timestamped, attributed has crud {   // `is`: builtin capability; `has`: macro
  subject: string
}

context Sales has softDelete {
  aggregate Order { subject: string }
}

ui WebApp has pages(of: [SalesApi]), home { }
```

The full grammar of `with` is in [`language.md`](language.md).
The expansion happens in AST phase ② (see
[`technical.md`](technical.md)); the macros' implementations live
under `src/macros/stdlib/`.

## The page macros: `pages(of: [Api])` and `home`

A ui builds its pages from the apis it calls. They render on React with `shadcn`. A frozen ui
(Vue, Svelte, Angular, Feliz, Flutter, LiveView, and React with Mantine, MUI or Chakra) renders no api
call, so it takes neither macro (`loom.target-frozen-unsupported`): it holds the pages you write that
need no data.

`has scaffold(…)`, the macro these two replace, is `loom.removed-scaffold`; the message prints the line to
write, and its quick fix writes it. `node scripts/codemod-scaffold-pages.mjs` rewrites a whole model:

```ddd
ui Web has pages(of: [SalesApi]), home { framework: react }
```

`dashboard` is their context half: one singleton query-time `projection` per aggregate, a row count plus a
sum per numeric/money field, aggregated in SQL. `home` shows it as a row of totals.

### The scaffolded frame

`pages(of: …)` also writes the ui's `frame:`, so `unfold` ejects
it with the pages. The menu has a section per context, headed with its name, holding its aggregates' lists and its
workflows (the index of workflows from several contexts sits under "Workflows"), then every page you wrote
that has a route and no parameters. The banner holds the system's name, `OrgSwitch` when the ui's apis route
the two reads of one tenancy that binds a `membership`, `LocaleSwitcher`, and under `auth: ui` a
`SessionMenu` component that signs out. With a [public page](auth.md#public-pages) in the ui it
offers `signIn()` to a visitor instead.

```ddd
ui Web has pages(of: [SalesApi]), home {
  page About { route: "/about" title: "About us" body: Text { "…" } }
}
```

```ddd
component SessionMenu() {
  action leave() { signOut() }
  body: Button { "Sign out", onClick: leave, variant: "secondary", testid: "sign-out" }
}
frame: Frame {
  banner: { start: Anchor { "Pet Shop", to: Home() }, end: Group { LocaleSwitcher {}, SessionMenu {} } },
  nav: Nav { menu(), testid: "nav-sidebar" }
}
```

```tsx
// src/App.tsx
<Frame hasBanner={ true } bannerEnd={<><LocaleSwitcher /><SessionMenu /></>} nav={<><nav data-testid="nav-sidebar" …>
  <NavSection label={<>Ordering</>}><NavLink to="/orders" data-testid="nav-orders">{ "Orders" }</NavLink></NavSection>
  …
```

[`menu()`](language-reference/22-macros.md#menu--inside-a-frames-nav) writes the sections and links, so a page added
after the unfold is linked too; it unfolds in turn.

A `frame:` or a `component SessionMenu` you write yourself stands, and the macro writes none; `menu()` works in
your frame as well. A link to a
page that declares `requires` is shown to a caller who passes it, as every `NavLink` is. `OrgSwitch` is
left out when the backend reads the tenant from the path. A page whose name a primitive or component
already has is linked by its route; when it is gated it gets no link and `loom.page-unlinked` names it.

### Which pages they write

`pages(of: [...])` takes apis. Every aggregate an api routes (the contexts of the
subdomain its `has routes(of: S)` names, plus the context of each explicit route) gets its `area` with
List, New and Detail. A workflow gets the form that starts it, and the list and detail of its instances
when it keeps any; an api with explicit routes gives only the ones it lists. `home` writes the landing page at `/`: a card per list page of the ui, a row of
totals per aggregate whose context `has dashboard`, and the workflows index when the ui has a page that
starts a workflow. It reads the pages the ui has, so it stays the same after `pages` is unfolded, and a
ui that routes its own page at `/` keeps that page. Without `home` and without such a page, `/` shows the
"not found" page. The reads are the api's operations, so `unfold` prints
them as calls the reach check sees:

```ddd
ui Web has pages(of: [SalesApi]), home { framework: react }
```

```ddd
QueryView { of: SalesApi.listOrders(page: pageNum, pageSize: 10, sortKey: sortKey, sortDir: sortDir), … }
QueryView { of: SalesApi.getOrderById(id: id), single: true, … }
```

Each operation form on the Detail page names the api's write and the page's record, and a `when`-gated write's trigger states
its gate as the api's probe:

```ddd
Modal {
  OperationForm { SalesApi.shipOrder(id: id), testid: "orders-op-ship" },
  title: label(Order.ship),
  trigger: Button { label(Order.ship), emphasis: "primary", testid: "orders-op-ship", disabled: not can SalesApi.shipOrder(id: id) }
}
```

```tsx
const orderCanShip = useCanShipOrder(id);
<ShipOrderDialog mutation={ ship } disabled={ (!orderCanShip.data?.allowed) } disabledReason={ … } />
```

A write that answers `T or E` gets its result arms written out, a toast per variant:

```ddd
OperationForm { SalesApi.shipOrder(id: id), onResult: r => match r {
  Order => toast("Ship succeeded"),
  Rejected => toast("Ship failed: Rejected")
}, testid: "orders-op-ship" }
```

A command of the author's own stands on the Detail page too, when its record has the `id: X id` of the page's
aggregate and its route fills that from `{id}`. Its record and its route decide it, never its handler's body:

```ddd
command AddOrderLine { id: Order id, product: Product id, qty: int }
route POST "/orders/{id}/add_line" send Orders.AddOrderLine
```

```ddd
Modal {
  OperationForm { SalesApi.addOrderLine(id: id), testid: "orders-op-addOrderLine" },
  title: "Add Order Line",
  trigger: Button { "Add Order Line", emphasis: "secondary", testid: "orders-op-addOrderLine" }
}
```

A command you wrote at the route of the create or the destroy stands in that write's place, whatever its handler
does, so unfolding `has handlers` and changing a handler leaves the pages as they were:

- `POST /orders`: the New page's form sends it (`CreateForm { SalesApi.placeOrder }`) and opens the new record when
  the command answers its id, alone or as `Order id or E`; else the list. A refusal (`E`) shows at the form, which
  keeps what was typed.
- `DELETE /orders/{id}`: the record's page has it. `DestroyOrder` with only an `id` keeps the delete button
  (`DestroyForm`); any other command opens its form, which then returns to the list
  (`then: navigate(Orders.List())`).

These get no form; write a page for them where one can send them:

- a command whose route reads a field from a header, a form part or a raw body, or answers a raw body or a redirect.
  At the create's route that leaves no page that creates the record, and the ui says so
  (`loom.pages-no-new-page`);
- a create at another path than `POST /orders`;
- a command that names its record by another field than `id`, such as `POST /orders/{order}/hold` with
  `order: Order id`;
- a command a workflow takes: the workflow's own page starts it, where it has one;
- a command only an api outside `pages(of: …)` routes.

Inside the record's `QueryView`, the form acts on that record and opens on its current values, as
`OperationForm { data.ship }` does. The trigger stays disabled until the probe answers.

### What the aggregate pages show by default

Every choice below is derived from the aggregate and its repository — nothing
is configured, and `unfold` shows the result as ordinary page source.

```ddd
aggregate Ticket is timestamped, attributed {
  number: string
  subject: string
  status: TicketStatus = Open
  customer: Customer id
  derived display: string = number + " " + subject
  derived isOpen: bool = status != Resolved and status != Closed
  operation assign(agent: Agent id) requires currentUser.role == agent when (isOpen) { … }
  operation close() requires currentUser.role == agent or currentUser.customerId == customer when (isOpen) { … }
}
policy { read Ticket requires currentUser.role == agent }
```

- **List columns.** The row's label — `derived display: string`, the name
  every `X id` picker already shows — is the first column and the link to
  Detail, so there is no raw-id column (an aggregate with no `display` keeps
  one).  The fields `display` reads (`number`, `subject`) and `timestamped` / `attributed`'s
  `updatedAt` / `createdBy` / `updatedBy` get no column, and at most six data
  columns follow in declaration order.  Detail still shows every field: a list
  has its own card, a list or a part inside a part its own cell, and an absent
  optional one reads "—".

  ```ddd
  Column { "Ticket", o => Anchor { o.display, to: Tickets.Detail(o.id) } },
  Column { "Status", o => EnumBadge { o.status }, sortable: true, field: "status" },
  Column { "Customer", o => IdLink { o.customer, of: Customer }, sortable: true, field: "customer" },
  Column { "Created At", o => DateDisplay { o.createdAt }, sortable: true, field: "createdAt" }
  ```
  ```tsx
  <Table.Td><Anchor component={RouterLink} to={("/tickets/" + row.id)}>{row.display}</Anchor></Table.Td>
  ```
  The label is not a stored column, so its header does not sort (the server
  has no `?sort=` key for it, and a LiveView row has no field to sort by).

- **Derived values on Detail.** Each scalar `derived` renders read-only after
  the stored fields (`KeyValueRow { "Is Open", Text { data.isOpen ? "Yes" : "No" } }`).

- **Home cards.** Home links only to List pages with no `requires`.  A gated
  List stays reachable from the sidebar, which hides it per principal; Home is
  a static body and cannot.

- **Operation buttons.** A `when` gate disables a Detail button while the
  state forbids the op.  On an `auth: ui` frontend, a `requires` that reads
  only `currentUser` also hides it for a principal it refuses: `assign` above
  is hidden from customers, while `close` (its gate reads the record's
  `customer`) stays visible and the backend decides.

  ```tsx
  {(currentUser.role === "agent") ? (<Button … data-testid="tickets-op-assign">Assign</Button>) : null}
  ```
  ```heex
  <%= if ((@current_user.role == "agent")) do %><.button phx-click={show_modal("ticket-op-assign-modal")} …>Assign</.button> … <% end %>
  ```

- **Delete.** The Detail page of an aggregate with an
  unnamed `destroy` (written, or added by `has crud`) ends with a `DestroyForm`:
  it confirms, deletes and returns to the list, and a refused delete (a row
  still referenced) shows the refusal.  It follows the delete's `requires` like
  the operation buttons.  A soft-deletable aggregate has its delete as an
  operation instead.

  ```ddd
  DestroyForm { SalesApi.destroyOrder(id: id), testid: "orders-destroy" }
  ```
  ```tsx
  <Button onClick={() => { if (window.confirm(…)) void deleteOrder.mutateAsync(id ?? "")…; }} data-testid="orders-destroy">Delete Order</Button>
  ```

### `dashboard` — KPIs computed by the database

```ddd
context Orders has dashboard {
  aggregate Order { code: string  total: money  lineCount: int  … }
}
```
```ddd
// Orders gains
projection OrderTotals {
  rowCount: int   totalSum: money   lineCountSum: int
  from Order as o
  select rowCount = count(), totalSum = sum(o.total), lineCountSum = sum(o.lineCount)
}
```

A `ui` whose `home` covers the same context then grows its `Home`
page a row of `Stat` tiles bound to that projection, written by
[`stats(of: OrderTotals, from: t)`](language-reference/22-macros.md#stats--inside-a-group) — a money tile through
`Money`, since a `money` is a decimal.js `Decimal` client-side.  A built-in
`Money` field gets no sum of its own, because its rows may hold different
currencies; a hand-written `<Agg>Totals` projection's money fields are tiles too.

**Why a projection rather than a count in the page.** `.all` is paged by
default, so counting rows in the browser counts *one page*; and the aggregation
belongs in the database anyway — this emits one `SELECT` with
`COUNT(*)`/`SUM(...)` and materialises no rows.

**Why two macros.** A macro attaches to exactly one host, so the projection
(`context`) and the page (`ui`) can't come from one — the same split as
`pagedHandler` / `pagedRoute`. Both halves derive the projection name in
`_dashboard-shared.ts`, so a tile can't bind a projection the other didn't emit.

Notes:

- **One projection per aggregate**, not per context: a query-time projection has
  a single `from` source.
- **It carries the aggregate's read gate.** A totals row discloses the
  aggregate's data, so each emitted projection (totals and per-day series)
  copies the context's `policy { read <Agg> requires … }` gate onto its header
  — `projection OrderTotals requires currentUser.role == clerk { … }` — and
  every backend answers 403 before the query.  With no such rule the projection
  is ungated; under `enforcement: denyByDefault` that is refused
  (`loom.default-deny-ungated`, naming the policy rule to add).
- **A hand-written `<Agg>Totals` wins** — the macro skips a name the context
  already declares, and the ui side binds whatever fields that projection
  declares. So the dashboard works without the macro too.
- **Nullable columns are excluded.** SQL `SUM` skips NULLs, so the tile would
  describe a different row set than the `rowCount` beside it.
- **Masked columns are excluded.** A projection row is served unredacted, so a
  `mask unless` field gets no sum and is never the day the series groups on; the
  `rowCount` tile and the other sums stay. An aggregate whose contained part has
  a masked field gets no dashboard, because it cannot be a projection source
  (`loom.field-mask-projection-source`).
- **The source has to have columns.** Every tile is a direct-table aggregation
  computed in SQL, so it can only name real columns
  (`loom.projection-columnless-source`). Three aggregate shapes get **no
  dashboard at all**: an `abstract` base and a `persistedAs: eventLog`
  aggregate (neither has a state table, so not even `COUNT(*)` has anything to
  count), and a `shape: document` aggregate. The document case is the
  interesting one — its table *is* `(id, data, version)`, so a bare `rowCount`
  tile is a real query on every backend, yet the macro skips it, because that
  lone tile costs more than it is worth:
  - the moment the aggregate carries a read-filtering capability
    (`tenantOwned`, `softDeletable`, any `filter`) the tile is refused by
    `loom.projection-document-source-capability-filtered` — the filter
    predicates name `tenant_id` / `is_deleted`, which the triple has not (on
    .NET/EF, which registers no `HasQueryFilter` for a document aggregate, it
    would be a **silent cross-tenant count**).

  A scaffold whose default output fails `ddd parse` is worse than one tile
  short, so the skip lives in the macro. A row count over a document aggregate
  is still writable **by hand**, on every backend. Both halves
  read the same predicate in `_dashboard-shared.ts` (`hasDashboardTable`, which
  folds in `fieldsAreColumns`), so a tile can't survive a projection the macro
  skipped. (The macro reads the binding's `shape:` map across the project's import
  closure, the same way the IR does.)
- Additive: a system that doesn't opt in keeps its welcome page unchanged.

### `pagedHandler` / `pagedRoute` — a named read on the wire

A `criterion` or `retrieval` is a domain declaration with no route of its own.
This pair is how one reaches a client: `pagedHandler` (target `context`) emits
a paged `queryHandler` over `<Agg>.all(<read>)`, and `pagedRoute` (target
`api`) emits the `GET /<plural>/projections/<read>` route bound to it. `of:` takes
either kind, and the macro reads the argument's kind. Over a retrieval, the
`sort:` is the page's default order. The handler takes one query record,
named like the handler, whose fields are the read's params; they ride the query
string beside `page` / `pageSize` / `sort` / `dir`, which a field may not
shadow (`loom.paged-param-reserved`). `requires: <Policy>` (a parameterless
function-form policy) gates the handler, the same rule as `crud(requires:)`:

```ddd
context Projects has pagedHandler(of: TasksInProject, requires: Members) { … }
api TasksApi has routes(of: Core), pagedRoute(of: TasksInProject) { }
```

expands to (unfold ejects exactly this):

```ddd
query ListTaskByTasksInProject { p: Project id }
queryHandler ListTaskByTasksInProject(query: ListTaskByTasksInProject): Task paged requires Members() {
  let result = Task.all(TasksInProject(query.p))
  return result
}
route GET "/tasks/projections/tasks_in_project" send Projects.ListTaskByTasksInProject
```

The generated route and backend are in
[language reference §22](language-reference/22-macros.md). The
`ddd new --template crud` starter uses this pair for `TasksInProject`.

### `getHandler` / `getRoute` — one row on the wire

The single-row twin of the pair above ([D-FINDDECL-REMOVED](decisions/D-FINDDECL-REMOVED.md)).  `getHandler` (target `context`) emits a
`queryHandler` that answers one row or 404; `getRoute` (target `api`)
mounts it on the URL a find of the same name had — `GET /<aggs>/<read>`, its
params on the query string — so a client of the find keeps its URL, query
parameters, 200 body and 404.  `of:` is a `criterion` (its first match), or an
aggregate with `key:` naming the columns of one of its `unique (…)` keys.
The aggregate's read gate (`policy { read Order requires … }`), which a find's
route enforced, guards the handler the same way it guards every handler that
reads the aggregate (it is not spliced into the expansion — enrichment puts it
ahead of the body), and `requires: <Policy>` adds a gate after it, as it does on
`pagedHandler`:

```ddd
context Shop has getHandler(of: ByCode, requires: Clerks),
                  getHandler(of: Item, key: "sku") {
  criterion ByCode(code: string) of Order = this.code == code
  …
}
api ShopApi has routes(of: Sales), getRoute(of: ByCode), getRoute(of: Item, key: "sku") { }
```

expands to (unfold ejects exactly this):

```ddd
query GetOrderByCode { code: string }
queryHandler GetOrderByCode(query: GetOrderByCode): Order requires Clerks() {
  if let order = Order.find(ByCode(query.code)) {
    return order
  } else {
    notFound "not_found"
  }
}
query GetItemBySku { sku: string }
queryHandler GetItemBySku(query: GetItemBySku): Item {
  let item = Item.getBy(sku: query.sku)
  return item
}
route GET "/orders/by_code" send Shop.GetOrderByCode   // GET /api/orders/by_code?code=…
route GET "/items/by_sku" send Shop.GetItemBySku       // GET /api/items/by_sku?sku=…
```

The path is the aggregate's collection route plus the read's snake-cased name
(`ByCode` → `by_code`; a key `(sku)` reads `by_sku`).  The miss answers the
`detail` `"not_found"`.  The
`scaffold-get` / `scaffold-get-find` corpus pair runs the same requests through
both on every backend (`scaffold-get-find` is the
find original rewritten as a criterion; its golden was recorded from the finds), and
`test/behavioral/scaffold-get-wire.test.ts` holds their wire goldens equal.

A read `getHandler` cannot express — one that widens the capability filters
(`ignoring …`), or one over a `shape: document` / `persistedAs: eventLog`
aggregate, which has no generated single-row handler read on every backend —
is a hand-written routed `queryHandler`: `if let order = Order.find(C(c)) ignoring
tenantOwned { return x } else { notFound "not_found" }` plus
`route GET "/orders/any_tenant" send Shop.GetOrderByAnyTenant` keeps the URL
(`test/fixtures/corpus/find-bypass.ddd`).

Generated (node, `http/shopApi-routes.ts`):

```ts
createRoute({
  method: "get",
  path: "/orders/by_code",
  operationId: "shopGetOrderByCode",
  request: { query: z.object({ code: z.string() }) },
  …
}),
async (c) => {
  const queryParams = c.req.valid("query");
  const code = queryParams.code;
  const orders = new OrderRepository(work);
  const x = (await orders.findByCode(code, { limit: 1 }))[0] ?? null;
  if (x === null) {
    throw new AggregateNotFoundError("not_found");
  }
  return answer(c, orderWire(x), 200);
},
```

### Handler names

An operation's handler and request record, and so its `operationId` and the name
a workflow `send`s, come from the operation:

- a multi-word operation goes by its own name (`addLine` → `AddLine`) when
  nothing else in the project has that name;
- a one-word operation, an operation whose name is taken, and one a built-in
  macro writes (`softDelete`) take the aggregate too (`confirm` on `Order` →
  `ConfirmOrder`).

A create is `Create<Agg>` and a destroy `Destroy<Agg>`.

### Contract records on every exposed context

A context that ships an API carries the declared contract of that API as
`response` / `command` / `query` records. This applies whether the context is
exposed by a deployable's `contexts: [...]` or by `has handlers`. The records are the same ones
`handlers` splices, and they are real source you can read with `unfold`
or print:

```ddd
subdomain Sales {
  context Ordering has handlers {
    aggregate Order { code: string  status: string  create(code: string, status: string) { … } }
  }
}
api SalesApi has routes(of: Sales)
```

The `Ordering` context gains:

```ddd
response OrderResponse { code: string, status: string, rowVersion: int }
query GetOrderById { }
command CreateOrder { code: string, status: string }
```

For a context a deployable hosts directly the routes and handlers stay derived,
so generated code is unchanged. Every backend's response DTO / schema emitter renders
`OrderResponse` through `declaredResponseFor` (`src/ir/util/declared-response.ts`):

```ts
export const OrderResponse = z.object({
  id: z.string(),
  code: z.string(),
  status: z.string(),
  rowVersion: z.number().int().openapi({ format: "int32" }),
}).openapi("OrderResponse");
```

A record field cannot declare `mask unless`; a masked aggregate's record field
takes the aggregate's mask when it is read (`declaredResponseFor`), so the
masked field stays nullable on the response. A hand-declared record of the
same name wins over the spliced one.

### Search and filters

`has handlers(search: searchFields(), filters: filterFields())`, or `handlers(of: Task,
search: [title], filters: [status, due])` for one aggregate, gives the list a `q` and one
parameter, or two ends of a range, per field ([Search and filters on a
list](language-reference/22-macros.md#search-and-filters-on-a-list)).

### What an operation handler answers

`handlers` writes one handler per public operation (`handlers(of: Order)` those of one
aggregate), and the handler answers what the operation answers, so the route reads like
the derived one:

| the operation returns | the handler |
|---|---|
| nothing | calls it (`o.cancel()`), `204` |
| a value (`int`, `string`, `this`, …) | `let result = o.bump(…)  return result`, declared with the operation's own type: `200 <value>` |
| one success variant and its `error`s (`T or E`) | `let result = o.settle()  match result { … }`, each variant answered from its own arm: `return v` for the success, `fail v` for an error |
| any other union | `let result = o.…()  match result { … }`, each variant answered from its own arm |

A name an authored declaration already holds (a `command ShipOrder` beside the scaffolded
`ShipOrder` handler, an `OrderResponse` record) is refused with
**`loom.scaffold-name-taken`**, which names both declarations: the scaffold emits
nothing under that name and `routes` no route to it, so rename the authored
one. A route the api's author wrote owns its slot — the scaffold leaves the slot
alone and mounts no second route on it.

### On a frozen backend

The macros print the same source on every host. A frozen backend takes no new
rendering, so it emits neither the routes `routes(of: S)` writes nor the
handlers `handlers` writes: it serves subdomain `S` through its derived
surface (`src/ir/plan/frozen-scaffold.ts`, read by
`src/system/deployable-view.ts`). Two things stay: a route the api's author
wrote, and a scaffolded handler whose record an authored body `send`s. The
derived surface has no event-stream read, so a frozen backend serves no
scaffolded `GET /<coll>/{id}/events` (a listed known difference). Phase ⑦
judges a frozen backend on the same view, so a handler it never emits is never
refused there.

### The history and projection reads

`handlers` also writes the history and folded-projection reads as
ordinary query handlers, and `routes` routes them at the paths the derived
surface serves them on, so the explicit route owns the slot:

```ddd
// a change-audited aggregate `Order`
query GetOrderHistory { id: Order id }
queryHandler GetOrderHistory(query: GetOrderHistory): AuditEntry paged {
  let h = Order.history(query.id)
  return h
}
// a folded projection `Totals keyed by order`
query GetTotals { key: Order id }
query ListTotals { }
queryHandler ListTotals(q: ListTotals): Totals paged { let result = Totals.all()  return result }
queryHandler GetTotals(query: GetTotals): Totals { let result = Totals.get(query.key)  return result }

// on the api
route GET "/orders/{id}/history" send Ordering.GetOrderHistory
route GET "/projections/totals" send Ordering.ListTotals
route GET "/projections/totals/{key}" send Ordering.GetTotals
```

The history handler answers a page of the trail (`?page=2&pageSize=20`; 404 when
the row is unreachable). In a context that a frozen backend hosts, it returns `AuditEntry[]`, the whole trail, instead. The projection reads
answer on the derived routes' wire: a page of the rows, each as `TotalsResponse`
(the whole list, `Totals[]`, where a frozen backend serves the context), and 404
for an absent key. A workflow's `List<W>Instances` is paged the same way. The key is typed as its declared id, so a malformed key answers
422.

A query-time projection is read the same way, at its derived path: a
projection answering rows, `key:` or not, by `List<P>` (`P.all()`; a keyed
query-time projection has no read by key), one answering a single
aggregate row by `Get<P>` (`P.get()`), and a parameterised one through a
record named like the handler, carrying its parameters (`P(query.max).all()`).  Its
parameters must be `string`, `int`, `long`, `bool` or `X id`; a projection with
another parameter type keeps its derived route.  A frozen backend omits these
handlers and routes and answers the slot through its derived route.

```ts
// node — <api>/routes.ts, the route's handler
const query = { id: Ids.OrderId(params.id) };
const result = await readOrderHistoryPage(db, query.id, __query.page, __query.pageSize);
if (!result) throw new AggregateNotFoundError(`Order ${query.id} not found`);
return answer(c, result, 200);
```

### The event-stream read

For every event-sourced aggregate (`persistedAs: eventLog`) that folds an
event, `handlers` writes the stream read and `routes` routes it at
`/<collection>/{id}/events`:

```ddd
// an event-sourced aggregate `Account`
query AccountEvents { id: Account id }
queryHandler AccountEvents(q: AccountEvents): AccountEvent paged {
  let e = Account.events(q.id)
  return e
}

// on the api
route GET "/accounts/{id}/events" send Ledger.AccountEvents
```

The macros print the pair on every host; a frozen backend refuses the read with
`loom.target-frozen-unsupported`.  A declaration already named `AccountEvents`
in the context (a `channel`, an `event`, a hand-written handler) is refused
with `loom.scaffold-name-taken`; a route the api's author wrote on the path
owns the slot.

### Composability

Unfolding `has pages(of: [SalesApi])` writes every page out as source. A single page can be unfolded on
its own: the macro stays, and its other pages with it.

The pages come from `pagesForAggregate` / `pageForWorkflow` in
`src/macros/stdlib/scaffold/_pages.ts`.

### Overriding a scaffolded page

You don't have to choose between "scaffold everything" and "hand-write
everything".  A page you write **explicitly** replaces the scaffolded
one of the same name, and every sibling stays scaffolded — the scaffold
grows a hole exactly where you want custom UI.

Scaffolded pages live under a per-aggregate `area <Plural>` at the
role-scoped names `List` / `New` / `Detail`.  To override one, open the
matching `area` next to the `has pages(...)` clause and write the
page there:

```ddd
ui WebApp has pages(of: [CoreApi]), home {
  area Tasks {
    page Detail(id: Task id) {
      route: "/tasks/:id"
      title: "Custom task"
      body: Stack {
        Heading { "My bespoke task console", level: 1 },
        testid: "custom-detail"
      }
    }
  }
}
```

One `generate system` later, `pages/tasks/detail.tsx` is *your* page,
`list.tsx` / `new.tsx` are the untouched scaffold, and the router wires
`/tasks/:id` to the custom component exactly once:

```tsx
// pages/tasks/detail.tsx — the explicit page wins
export default function TaskDetail() {
  return (
    <Stack data-testid="custom-detail">
      <Title order={1}>My bespoke task console</Title>
    </Stack>
  );
}
```

The mechanism is scope-local override-by-name in the macro splicer
(`mergeScopedMembers`, `src/macros/expander.ts`): a synthesised member
whose name collides with one already present at that scope is dropped,
and same-named `area` blocks merge recursively.  The singleton dashboard
pages (`Home`, the workflows index) override the same way — write
your own `page Home { … }` and the scaffolded one steps aside.

**Override vs. unfold.**  Override-by-name *replaces* a page wholesale
without seeing its generated body — reach for it when you're writing
something bespoke anyway.  [Unfolding](#composability) instead
materialises the scaffolded body as real `.ddd` source so you can *edit*
it — reach for it when the default is 90% right and you want to tweak,
not rewrite.  An unfolded page still follows the model: its columns, lines and
cards are the macros `columns(of: Order)`, `fields(of: Order, from: data)` and
`cards(of: Order, from: data)`, and its buttons are
`actions(of: Order, via: [SalesApi], id: id, from: data)`, and its frame links the pages
through `menu()`, so a field, an operation or a page added later appears by itself
([22-macros.md](language-reference/22-macros.md#columns-fields-and-cards--inside-a-page-body)).
Its forms read their operation's parameters the same way.  Both rungs, and where they sit on the path from all-scaffold
to all-custom, are walked in
[`customization-gradient.md`](customization-gradient.md).

## `crud`

`has crud` on an aggregate adds a generated `create(...)` factory,
an `update(...)` operation, and a `destroy {}` destructor — each with
one parameter per writable user field, and a body that assigns each
parameter to the matching field.

### When to use it

`has crud` is for a simple record. It is not the usual way to write an aggregate:
its `update` changes every plain field, so it goes around any rule an operation keeps.

| The aggregate | Write |
|---|---|
| A simple record: plain fields, nothing to protect (a product, a category) | `has crud` |
| A simple record with one field that only an operation changes | `has crud`, and `protected` on that field |
| It has a lifecycle (`confirm()`, `debit()`) | no `has crud`: its own `create` and operations |

```ddd
enum OrderStatus { Draft, Confirmed }

aggregate Product is optimisticallyConcurrent, has crud {
  sku: string
  price: money
  protected discontinued: bool = false
  operation discontinue() { discontinued := true }
}

aggregate Order is optimisticallyConcurrent {
  customer: Customer id
  protected status: OrderStatus = Draft
  create(customer: Customer id) { }
  operation confirm() when status == Draft { status := Confirmed }
}
```

The generated requests carry only what a client may send:

```ts
// generated (Hono): no `discontinued`, no `status`, and Order has no update route
export const UpdateProductRequest = z.object({
  sku: z.string().refine((s: string) => !s.includes("\u0000")).optional(),
  price: moneySchema.optional(),
}).openapi("UpdateProductRequest");

export const CreateOrderRequest = z.object({
  customer: UuidString,
}).openapi("CreateOrderRequest");
```

### What it writes

```ddd
aggregate Product is optimisticallyConcurrent, has crud {
  sku: string
  price: money
}
```

Source-equivalent:

```ddd
aggregate Product is optimisticallyConcurrent {
  sku: string
  price: money

  create(sku: string, price: money) {
    sku := sku
    price := price
  }

  operation update(sku: string, price: money) {
    patch(sku, price)
  }

  destroy {}
}
```

These surface on a backend as the `POST` (create), `POST /{id}/update`,
and `DELETE` routes — alongside the `GET /{id}` and list reads every
aggregate has.  An aggregate without `crud` has those reads and the writes you
declare on it.

Which fields become parameters is decided per-surface (see the access
modifier matrix in [`language.md`](language.md)):

- `protected` / `stamped` / `token` / `internal` are dropped from both — they're not
  client-supplied.
- `immutable` is **kept by `create`** (set once, at creation) but
  **dropped from `update`**; no operation may assign it either
  (`loom.assign-to-immutable`).
- `secret` **stays on both** — write-only fields still belong in the
  create/update input.
- Fields contributed by another capability or macro (`createdAt` from
  `timestamped`, `isDeleted` from `softDeletable`, …) are excluded
  regardless of access modifier.

`update` mass-assigns **every** field left after those rules, so a `requires`-gated
`approve()` that writes a plain `status` guards only `POST /{id}/approve`, while
`POST /{id}/update {"status":…}` reaches the same column at whatever gate the
*update* carries.  Declare such a field `protected` and give it a default: then
only an operation that assigns it changes it (see [`auth.md`](auth.md) →
"Guarded state transitions").  Where most fields move by operations, write the
`create` and the operations yourself, without `has crud`.
The same holds for a `when`-gated transition (`operation close() when status ==
Resolved { status := Closed }`) and for a `precondition` that reads the field it
assigns (and no operation parameter), directly or through a `function` or
`derived` of the aggregate.  Loom raises the warning
`loom.update-gate-suggestion` when it sees any of these shapes (a counted
warning, never an error).

### The `update` body is a merge patch

`POST /{id}/update` takes a JSON Merge Patch (RFC 7396,
[RS-47](conformance-semantics.md#rs-47--the-generated-update-body-is-a-json-merge-patch-an-absent-key-keeps-the-stored-value-null-clears-a-t-field)),
not a full replacement: a key the body leaves out keeps the stored value,
`null` clears an optional (`T?`) field and is refused on a required one, and a
value sets the field.

```ddd
aggregate Memo is optimisticallyConcurrent, has crud {
  title: string
  note: string?
}
```

```http
POST /api/memos/{id}/update   {"title": "Renamed"}   → 204, note unchanged
POST /api/memos/{id}/update   {"note": null}         → 204, note cleared
POST /api/memos/{id}/update   {"title": null}        → 422 [{ "pointer": "/title", "message": "title is required" }]
POST /api/memos/{id}/update   {}                     → 204, nothing changed
```

The route loads the row and passes the stored value for each absent key, so the
operation, its gates, its invariants and the `If-Match` check run as before:

```ts
// generated (Hono) — <api>/memo.schemas.ts
export const UpdateMemoRequest = z.object({
  title: z.string().refine((s: string) => !s.includes("\u0000")).optional(),
  note: z.string().nullish(),
}).openapi("UpdateMemoRequest");
// …
aggregate.update((body.title === undefined ? aggregate.title : body.title), (body.note === undefined ? aggregate.note : (body.note == null ? null : body.note)));
```

```csharp
// generated (.NET) — the request records which keys it carried; the handler merges
aggregate.Update((command.PatchedKeys.Contains("title") ? command.Title : aggregate.Title), (command.PatchedKeys.Contains("note") ? command.Note : aggregate.Note));
```

`patch(…)` in the body is what makes an `update` partial, so `has crud`
prints it, and it stays partial after `unfold`:

```ddd
// written by `has crud`
operation update(title: string, note: string?) {
  patch(title, note)
}
// written by `has handlers`: load and call
commandHandler UpdateMemo(cmd: UpdateMemo) {
  let memo = Memo.get(cmd.id)
  memo.update(cmd)
}
```

Gates, events and masks written on `update` therefore hold for every caller, the
route included. An `update` that assigns the parameters itself (`title := title`)
is a plain command: every required parameter is required.

A `commandHandler` passes a `command` to the update **whole** (`memo.update(cmd)`):
its fields go to the same-named parameters, the row's id aside, and which of
them the request carried goes with them. A parameter the record has no field for
keeps the row's value. Passing an optional field on its own
(`o.update(cmd.note)`) is refused, because it reads `null` both when the request
left it out and when it sent `null`. A call with values passes them, and a named
call may leave parameters out to keep them: `o.update(title: "x")`.

A rule the request validates (an `invariant` over the update's fields) is checked
there only when the patch carries every field it reads; otherwise the operation
judges the merged state.

A route that reaches a handler (`api X has routes(of: S)` with
`context … has handlers`) takes the request record the handler takes: its field
rules and its NUL-byte refusal, and a field passed on to the update through the
whole record may be left out.

Pass `has crud(updateOnly: true)` to emit only `update` — no
canonical `create`/`destroy`.  Use it when another macro owns the
create/delete lifecycle, e.g. `has crud(updateOnly: true),
softDeletable` leaves the soft-delete terminator uncontested.

`crud`'s `update` takes every writable field, containments included, and no
public operation can take an entity part (`loom.entity-part-param-unsupported`).
On an aggregate with parts, declare `update` yourself over the other fields:
a declared member replaces the macro's one of the same name, and `crud` still
adds `create` and `destroy`.

```ddd
aggregate Recipe is optimisticallyConcurrent, has crud {
  name: string
  steps: Step[]
  entity Step { text: string  minutes: int }
  operation update(name: string) { this.name := name }
  operation addStep(text: string, minutes: int) { steps += Step { text: text, minutes: minutes } }
}
```

### `crud` delete under `softDeletable` — `loom.crud-hard-delete`

`softDeletable` is a pure mixin: it adds `isDeleted`/`deletedAt` and the
`not this.isDeleted` read filter, and **no operation**. It does not change what
`crud`'s `destroy` does, so on a `is softDeletable has crud` aggregate
`DELETE /{id}` is still a **hard delete** on every backend: the row is gone,
not flagged. This is deliberate. A capability never rewrites another macro's
operation, and a physical delete (an admin purge, an erasure request) is a
legitimate thing to keep. Loom raises the advisory `loom.crud-hard-delete`
(a `Suggestions:` hint, never an error) so the shape is not a surprise:

```ddd
aggregate Account is softDeletable, optimisticallyConcurrent has crud { number: string }
// DELETE /accounts/{id}  →  DELETE FROM accounts WHERE id = $1   (row removed)
```

To make soft delete the only way out, drop the canonical destroy and add the
operations:

```ddd
aggregate Account is softDeletable, optimisticallyConcurrent has crud(updateOnly: true), softDelete {
  number: string
  create(number: string) { number := number }
}
// POST /accounts/{id}/soft_delete  →  UPDATE accounts SET is_deleted = true, deleted_at = now() …
// no DELETE /accounts/{id} route (no destroy)
```

### `requires:` — gating the emitted members

An aggregate `create` / `destroy` has **no header `requires` clause**:
its gate is a body STATEMENT, and under `has crud` the body belongs
to the macro.  So under `auth { enforcement: denyByDefault }` a bare
`has crud` cannot validate — three `loom.default-deny-ungated`
errors on members you have no surface to edit.

Name the gate once as a function-form [`policy`](auth.md) and hand it to
the macro:

```ddd
policy CatalogManager(): bool =
  currentUser.permissions.contains(permissions.catalogManage)

aggregate Product is optimisticallyConcurrent, has crud(requires: CatalogManager) {
  sku: string

  // A hand-written member still carries its own gate, as always.
  operation view() requires true { }
}
```

Source-equivalent — the macro splices exactly the statement you would
have hand-written, first in each body:

```ddd
create(sku: string) requires CatalogManager() {
  sku := sku
}

operation update(sku: string) requires CatalogManager() {
  patch(sku)
}

destroy requires CatalogManager() {
}
```

Generated (Hono; each of the three routes opens with it):

```ts
if (!((currentUser.permissions).includes("sales.catalogManage")))
  throw new ForbiddenError("Forbidden: CatalogManager()");
```

Nothing is **inherited** — there is no aggregate- or context-level
default gate — so the rule stays visible at the `with` call site, right
where the members it guards come from.  The policy must be
parameterless (the macro has no arguments to pass it); a parameterised
one is refused at the call site.  `softDelete` takes the same
`requires:` parameter, and a context `softDelete` forwards it to every
aggregate in the context.

When the gate is missing, `loom.default-deny-ungated` names the macro
and this parameter rather than a member you cannot edit:

```
denyByDefault: 'Product.create' is reachable on an 'auth: required'
deployable but declares no `requires` gate.  Its body comes from
`has crud(...)`, so there is no member here to add one to — name the
gate as a `policy` and hand it to the macro
(`has crud(requires: <Policy>)`), or drop `has crud` and
hand-write the member with its own `requires`.
```

## Audit columns — the builtin `timestamped` / `attributed`

> **Not macros.** The audit columns ship as **builtin capabilities** declared in
> `src/macros/prelude.ts`; apply them with `is timestamped, attributed`. See [`capabilities.md`](capabilities.md).

The capabilities contribute the four canonical audit fields (`createdAt`,
`updatedAt`, `createdBy`, `updatedBy` — the last two name the principal) and the
stamping rules that fill them, so there is nothing to declare by hand:

```ddd
context Sales {
  aggregate Order is timestamped, attributed, optimisticallyConcurrent {
    subject: string
  }
}
```

## `softDelete`

Capability group: `"softDeletable"`.  The **state + filter** ship as
the builtin `capability softDeletable` (`isDeleted` + `deletedAt?` +
`filter not this.isDeleted`, co-located in `src/macros/prelude.ts`); the
`softDelete` **macro** adds the two **operations**, and applies the
capability when the aggregate, its context or its base does not have it.
`is softDeletable has softDelete` writes the pair out and generates the same.

| Macro / capability | Target | What it adds |
|---|---|---|
| `softDeletable` (builtin **capability**) | aggregate | `isDeleted: bool`, `deletedAt: datetime?`, and the `not this.isDeleted` read filter. **No operations.** |
| `softDelete` (**macro**) | aggregate | The `softDelete()` and `restore()` mutations, and `is softDeletable` when it is missing. |
| `softDelete` (**macro**) | context | Applies `is softDeletable` to the context and `has softDelete` to every aggregate in it. |

The filter is a *context-level* concern carried by the builtin
capability; the operations are *per-aggregate* (added by `softDelete`).

### Source-equivalent

```ddd
context Sales {
  aggregate Order is optimisticallyConcurrent has softDelete { subject: string }
  aggregate Public is optimisticallyConcurrent { name: string }            // not soft-deletable
}
```

↓

```ddd
context Sales {
  // filter not this.isDeleted  — carried by the builtin capability

  aggregate Order is softDeletable, optimisticallyConcurrent {
    subject: string
    isDeleted: bool
    deletedAt: datetime?

    operation softDelete() {
      this.isDeleted := true
      this.deletedAt := now()
    }
    operation restore() {
      this.isDeleted := false
      this.deletedAt := null
    }

  }

  aggregate Public is optimisticallyConcurrent { name: string }
}
```

The handler `has handlers` writes for `restore` loads the row past the filter
(`Order.get(cmd.id) ignoring softDeletable`), and no generated page offers it: none
shows a deleted row.

`Public` is not `softDeletable` and therefore the
capability-scoped filter doesn't apply — reads of `Public` are
unfiltered.

Both emitted operations are public commands with macro-owned bodies, so
they carry the same [`requires:`](#requires--gating-the-emitted-members)
parameter `crud` does — without it, `softDelete` cannot validate
under `enforcement: denyByDefault`:

```ddd
aggregate Order has softDelete(requires: RecordsManager) { … }

// or once for the whole context:
context Sales has softDelete(requires: RecordsManager) { … }
```

## `sharing` — row sharing, emitted beside the aggregate

`has sharing` on a `tenantOwned` aggregate X emits its share surface as
**siblings** of X, into X's context, and writes `is shareable` on X (what
`allow share on X` names). Every emitted name carries X. A plain share names
one person of the row's tenant; `sharing(partners: P)` adds a tenant grantee,
typed by the stdlib's grantee-kind enum `ShareGranteeKind`
([`stdlib.md`](stdlib.md#reserved-built-in-names)), so no expansion emits it:

```ddd
context Catalog {
  aggregate Category is tenantOwned, optimisticallyConcurrent has sharing { name: string }
}
```
The unfold adds, beside `Category` (abridged — the share aggregate's `create`
and `revoke()` and the `CategorySharing` rules are elided):

```ddd
aggregate CategoryShare is tenantOwned, optimisticallyConcurrent {
  category: Category id
  user: string
  write: bool
  revoked: bool = false
}
event CategoryShared { share: CategoryShare id  category: Category id }
event CategoryUnshared { share: CategoryShare id  category: Category id }
policy CategoryGranteeIsMe(s: CategoryShare): bool =
  not s.revoked and (s.user == currentUser.id and s.tenant == currentTenant)
policy CategorySharedWithMe(x: Category): bool =
  exists CategoryShare as s where s.category == x.id and CategoryGranteeIsMe(s)
```

`unfold` replaces the `has sharing` with `is shareable`
(`aggregate Category is tenantOwned, optimisticallyConcurrent, shareable`) and
prints only what the context does not already declare. The semantics are in
[`auth.md`](auth.md#sharing--shareable).

## Authoring a macro

Macros are TS modules under `src/macros/stdlib/<name>/` that default-export
a `defineMacro({...})` call.  Each macro declares:

```ts
defineMacro({
  name: "<macro-name>",
  target: "ui" | "context" | "aggregate" | …,
  apiVersion: 1,
  description: "<one-line>",
  expand({ target, args, invokeMacro, /* helpers */ }) {
    // Inspect `target` (the host AST node) and return AST fragments
    // to splice in.  Use `invokeMacro` to delegate to other macros.
  },
});
```

The `macro-api` (`src/macros/api/`) exposes typed AST factory helpers
(`operation`, `param`, `primType`, `boolLit`, `callExpr`, …) and
inspection utilities (`writableUpdateFields`,
`workflowsIn`, `aggregatesIn`).  Anything you can write by hand in
`.ddd` source, a macro can produce.

## What unfold writes back

Unfold prints the expanded AST through `src/language/print/`, so the text
that lands in the user's file is held to the same shape as hand-written
`.ddd`:

- **2-space indentation throughout**, including nested statement blocks
  (`for` / `if let` / `match`) and lambda block bodies
  (`onClick: e => { … }`) — each is indented as a block, not by a
  first-line prefix.
- **No line past 100 columns.**  The wrap budget is measured at the column
  the text will actually occupy: `print-expr.ts` tracks an ambient print
  column (`withIndent` / `atColumn`), and the code action seeds it with the
  indent the splice adds.
- **Blank lines between declarations, tight field runs.**  A member is
  separated from its neighbour when either spans multiple lines
  (`joinDecls`), and only declaration *containers* opt in — so a page's
  `route:`/`body:` props and an aggregate's field list stay glued.
- **No trailing whitespace**, including when unfolding into an empty
  `{ }` body.

These are gated by `test/language/print/print-block-layout.test.ts` (printer
shape) and `test/macro/unfold-layout.test.ts` (the code action's output, over
every offered unfold).  A macro that produces a construct the printer renders
badly is a printer bug — fix it there, not in the macro.

## Cross-references

- [`capabilities.md`](capabilities.md) — the `filter` / `stamp` /
  `is` surface the builtin `timestamped` capability and the
  `softDelete` macro target.
- [`page-metamodel.md`](page-metamodel.md) — the page DSL the
  scaffold macros emit.
- [`language.md`](language.md) — the `has <macro>(...)` header item and
  access modifiers consulted by `crud`.
- [`technical.md`](technical.md) — phase ② macro expansion and how
  it sits relative to scope/link and lowering.
