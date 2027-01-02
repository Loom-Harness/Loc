# 10. Repositories, queries & projections

Reading data: the aggregate's read contract (`Order.get(id)`), the natural-key reads `getBy` / `findBy` over a declared `unique (…)` key, the restricted "queryable subset" a `where` clause admits, reusable `criterion` predicate specifications, `Agg.find(<Criterion>)` / `Agg.all(<Criterion>, sort:)` and `retrieval` query bundles with `sort`/`loads`, the `paged` read shape, the `ignoring` capability-filter bypass, and — the read-model surface that replaced the removed `view` — `projection` in its two flavours: **query-time** (`from … where … join … group by … select …`, computed on every read) and **folded** (`key:` + `on(e: Event) { … }`, a materialized read-model table). Reach for it when you need to know exactly what SQL a read lowers to on each backend, why a `where` is rejected, or which read shape (contract verb / criterion / retrieval / projection) to pick.

> **Grammar:** `IgnoringClause` (fragment), `Criterion`, `Retrieval`, `SortItem` (also the `sort:` slot of a member call), `LoadPath`, `Projection`, `ProjectionMember`, `ProjectionOn`, `ProjectionJoin`, `ProjectionSelect`, `QueryHandler` · **Validators:** `loom.repo-get-criterion`, `loom.repo-find-retrieval`, `loom.repo-all-arg`, `loom.repo-sort-placement`, `loom.repo-key-not-unique`, `loom.repo-key-incomplete`, `loom.policy-read-gate-not-current-user`, `loom.index-suggestion`, `loom.findall-*`, `loom.criterion-*` (incl. `loom.criterion-retrieval-name-clash`), `loom.retrieval-*`, `loom.filter-bypass-*`, `loom.ignoring-clause-placement`, `loom.projection-*` (30 codes), `loom.mask-flow`, `loom.read-context-repo-write`, `loom.paged-query-handler-shape`, `loom.paged-param-reserved` (queryable oracle: `firstNonQueryableNode` + `firstNonQueryablePredicate` in `src/ir/validate/checks/shared.ts`) · **Docs:** [`../criterion.md`](../criterion.md), [`../scaffold-macros.md`](../scaffold-macros.md) (`getHandler`, `pagedHandler`, `dashboard`)

All multi-backend examples below are generated from one scratch `system` (`Catalog` context: `Product`, `Customer`, `Order is softDeletable`) once per backend pin; output is excerpted.

## Reads go through the aggregate

An aggregate is read through its own name: `Order.get(id)`, `Order.all()`, `Order.getBy(code: c)`. There is no `repository` declaration to write; a `repository … for …` is refused (`loom.removed-repository`). Every concrete aggregate has the read contract, and the contract verbs (`get`, `find`, `getBy`, `findBy`, `all`, `remove`, `history`, `events`) are reserved as static names on it, so a `create` cannot take one (`loom.reserved-aggregate-verb`); an instance `operation` may, as `operation find()` (node only; a frozen backend refuses it). An abstract base is read through its subtypes, and a built-in aggregate reads the same way (`DeadLetter.all()`). Every read is one of the contract verbs (`src/util/repository-contract.ts`):

| Call | Reads | Yields |
|---|---|---|
| `Agg.get(id)` | the row with that id | `T` — a miss answers the standard ProblemDetails 404 |
| `Agg.find(id)` | the row with that id | `T?` |
| `Agg.getBy(<col>: v, …)` | the row with a declared `unique (…)` key | `T` — a miss answers 404 |
| `Agg.findBy(<col>: v, …)` | the row with a declared `unique (…)` key | `T?` |
| `Agg.find(<Criterion>(args))` | the first row a criterion matches, in id order | `T?` |
| `Agg.all(<Criterion>(args), sort: […], page: {…})` | every row a criterion matches, in `sort:` order (paged with `page:` / by a paged `queryHandler`) | `T[]` |
| `Agg.all(<Retrieval>(args), page: {…})` | every row a retrieval selects, in its declared order | `T[]` |
| `Agg.all()` | every row — the paged list route and a `test e2e` read; a `let` over it in a body is refused (`loom.workflow-load-array-unsupported`), read the rows with `Agg.all(<Criterion>(args))` | `T[]` |
| `Agg.remove(x)` | — deletes `x` (a write; it yields nothing), behind the aggregate's `destroy` gate; `x.destroy()` on a loaded row is the same delete | — |

A `T?` read is an `if let` source, and a plain `let` binds it as `T?`. A trailing `ignoring …` widens one call past the capability filters (see [`ignoring`](#ignoring--capability-filter-bypass)). A name no verb spells — `Orders.byCode(c)` — is refused (`loom.workflow-unknown-repository-method` in a workflow, an unresolved member elsewhere).

```ddd
aggregate Product has crud { sku: string  name: string  price: money  unique (sku) }

criterion Pricey(floor: money) of Product = this.price >= floor

let p = Product.getBy(sku: s)                       // Product
if let q = Product.find(Pricey(floor)) { … }        // Product? — the first match
let xs = Product.all(Pricey(floor))                  // Product[]
```

On a `tenantOwned` aggregate a key is unique per tenant — `unique (tenant, number)` — and a natural-key read names it **without** `tenant`: the tenant floor already pins that column to the operating tenant (and `tenant` is `internal`, so the author has no value to pass). A read that drops the floor with `ignoring tenantOwned` or `ignoring *` spans tenants, so it names the whole tuple.

```ddd
aggregate Invoice is tenantOwned has crud { number: string  amountDue: int  unique (tenant, number) }

let i = Invoice.getBy(number: n)        // this tenant's invoice `n`
```

```ts
// node — the key read filters on `number`; `invoiceScope` is the tenant floor every read ANDs in
async getByNumber(number: string): Promise<Invoice> {
  const invoiceRows = await conn.select().from(schema.invoices)
    .where(and(eq(schema.invoices.number, number), invoiceScope({ by: this.#work.caller }))).orderBy(asc(schema.invoices.id)).limit(1);
```

## The repository verbs

The verbs are `get`, `find`, `getBy`, `findBy`, `all` and `remove` ([D-REPO-VERBS](../decisions/D-REPO-VERBS.md)). `get` answers the row or a 404; `find` answers the row or nothing; `all` answers a list. Two of them are decided by their argument:

- **`find` is overloaded on its argument.** A reference to a declared `criterion` (`Active`, `ByRef(r)`) is the criterion read — the first match. Any other argument is an id, and the call is the by-id read. A `retrieval` is a list, so `find(<Retrieval>)` is refused (`loom.repo-find-retrieval`) — run it with `all`.
- **`get` takes an id only.** `get(<Criterion>)` is refused (`loom.repo-get-criterion`), and the message points at `find`.
- **`all` runs a criterion or a retrieval**, or with no argument reads the whole collection. An inline predicate is not an argument: declare it as a `criterion` and pass the name (`loom.repo-all-arg`). `page: { offset?, limit? }` bounds the read. A workflow that answers the list of an `all(<Criterion>)` without `page:` is warned about (`loom.findall-no-page`); a body that works through the rows itself needs them all.
- **`remove` is the one write.** It deletes the aggregate and yields no value.
- **`history(id)` reads a row's audit trail**: one entry per recorded change, oldest first. It binds with `let` in a `queryHandler` body; anywhere else it is `loom.history-read-placement`, and on an aggregate that keeps no trail (it is not `is changeAudited`, or its response record has no diffable field) it is `loom.history-not-audited`. It answers what the `GET /<aggs>/{id}/history` route `routes` prints answers, through the same reader on each backend: the trail's gate and the aggregate's read gate run first (`policy { read AuditEntry requires … }`; with no such line the read answers 403), the row is resolved through the entity read (so an absent or out-of-scope row is the same 404), and every value is shown [as recorded](../audit.md#values-are-shown-as-recorded).

Every verb reads the same in a workflow, a handler, a domain service and a context `test`: `Order.get(id)`, `Order.find(id)`, `Order.all()`. In a context `test`, `Order.all()` is the whole collection as `Order[]`; an argument there is refused (`loom.repo-all-arg`). A verb called on a name that is no aggregate of the context is `loom.repository-unknown`, which names the aggregates it can read:

```ddd
query Owners { p: Pokemon id }
queryHandler Owners(q: Owners): Trainer[] { let x = Trainer.all(HasPoke(q.p))  return x }
```

```
error  loom.repository-unknown
'Trainers.all(…)' reads an aggregate, but no aggregate named 'Trainers' is declared in context 'C'. Its aggregates are: 'Pokemon', 'Trainer'.  Read an aggregate by its own name — `Trainer.all(…)`.
```

```ddd
query OrderChangeCount { orderId: Order id }
queryHandler OrderChangeCount(q: OrderChangeCount): int {
  let h = Order.history(q.orderId)
  return h.count
}
```

::: tabs backend
== node
```ts
// <context>/order.history.query.ts — the reader the history route and the handler share
export async function readOrderHistory(work: Work<StoreCaller>, id: string) {
  const row = await new OrderRepository(work).findById(Ids.OrderId(id));
  if (row === null) return null;
  const entries = await work.run((db) => openOrderHistory(db).trail(row));
  return wireList(entries.map((e) => orderHistoryWire(e)));
}
// the handler
const h = await readOrderHistory(work, orderId);
if (!h) throw new AggregateNotFoundError(`Order ${orderId} not found`);
```
== dotnet
```csharp
// <Context>/Application/Orders/Queries/OrderChangeCountHandler.cs — sends the history route's query
var h = new List<AuditEntry>(await _mediator.Send(new global::Shop.Application.Orders.Queries.GetOrderHistoryQuery(command.OrderId), cancellationToken));
```
== java
```java
// <context>/application/OrderChangeCountHandler.java — the history route's service read
var h = orderHistoryService.historyOrder(orderId);
```
== python
```python
# app/<context>/service.py — the reader the history route calls
h = await read_order_history(orders, order_id)
```
== elixir
```elixir
# lib/shop/ordering/handlers/order_change_count.ex — the context's history reader
with {:ok, h} <- Ordering.order_history(order_id) do
  {:ok, Enum.count(h)}
end
```
::: end

A `queryHandler` returns the trail itself as `AuditEntry paged`, a page of the built-in record of one entry; its route takes `page` and `pageSize` and answers the same page as `GET /<aggs>/{id}/history`. Where a frozen target serves or shows the context, it returns the whole trail as `AuditEntry[]` instead; on the live targets alone that spelling is `loom.history-read-unpaged`. A `test e2e` reads it by its operation, `SalesApi.getOrderHistory(id: o.id)`. `AuditEntry` stands only there: in a field, a parameter, a payload or an event it is `loom.audit-entry-position`, as it is for a single `AuditEntry`, an optional or another carrier, and for a context with no audited aggregate.

```ddd
query OrderTrail { orderId: Order id }
queryHandler OrderTrail(q: OrderTrail): AuditEntry paged {   // `AuditEntry[]` on a frozen backend
  let h = Order.history(q.orderId)
  return h
}
api OrderingApi has routes(of: Ordering) { route GET "/orders/{orderId}/trail" send Ordering.OrderTrail }
```

::: tabs backend
== node
```ts
// <api>/routes.ts
const h = await readOrderHistoryPage(db, orderId, page, pageSize);
if (!h) throw new AggregateNotFoundError(`Order ${orderId} not found`);
return answer(c, h, 200);
```
== dotnet
```csharp
// <Context>/Application/Orders/Queries/OrderTrailHandler.cs — AuditEntry is a global alias of Application.Common.AuditEntry
public async ValueTask<List<AuditEntry>> Handle(OrderTrailQuery command, CancellationToken cancellationToken)
{
    var h = new List<AuditEntry>(await _mediator.Send(new global::Shop.Application.Orders.Queries.GetOrderHistoryQuery(command.OrderId), cancellationToken));
    return h;
}
```
== java
```java
// <context>/application/OrderTrailHandler.java — imports api.AuditEntry
public List<AuditEntry> handle(OrderId orderId) {
    var h = orderHistoryService.historyOrder(orderId);
    return h;
}
```
== python
```python
# app/<context>/service.py — each entry is the wire dict the history route serves
async def order_trail(session: AsyncSession, order_id: OrderId) -> list[dict[str, object]]:
    orders = OrderRepository(session, NoopDomainEventDispatcher())
    h = await read_order_history(orders, order_id)
    return h
```
== elixir
```elixir
# lib/shop/ordering/handlers/order_trail.ex
with {:ok, h} <- (case Ordering.order_history(order_id) do
       {:error, :not_found} -> {:error, {:not_found, "Order #{order_id} not found"}}
       found -> found
     end) do
  {:ok, h}
end
```
::: end

The emitted repository methods keep their own names (`getById`, `findById`, `findAll`, `findByOwner` for a retrieval on node and `run<Retrieval>` elsewhere, `findAllBy<Criterion>`). Those are generated code, never `.ddd` spellings.

#### The built-in `DeadLetter`

`DeadLetter` is a built-in aggregate of a context that declares a durable channel (`retention: log` or `work`), or that has a listener and a `policy` line on it: one row per delivery the relay gave up on, of an event of the context or to a listener of it ([channels](../channels.md#outbox-retention-and-dead-letters)). It has no source in the model, so `unfold` does not apply to it. A handler reads it like any aggregate (`DeadLetter.all()`), `routes(of:)` writes its list, get, `retry` and `discard` routes, and it is refused (403) until a `policy` line gates it, whatever the system's `enforcement:`:

```ddd
policy {
  read  DeadLetter requires currentUser.role == admin
  write DeadLetter requires currentUser.role == admin
}
```

See [Workflows](13-workflows.md#one-event--the-event-reactor) for what parks a delivery and what `retry` / `discard` do. In a system with a `user`, a context that has a listener, no durable channel and no `policy` line on `DeadLetter` is warned about (`loom.listener-letters-unlisted`): its letters park and no route lists them. A frozen backend does not render `DeadLetter`, and refuses a model that uses it (`loom.target-frozen-unsupported`).

### `events(id)` — an event-sourced row's stream

`events(id)` reads the stored events of one row of an event-sourced aggregate (`persistedAs: eventLog`), one page at a time, oldest first. It stands only as the whole body of a paged `queryHandler` — its `requires` gates, the read, returned (`loom.event-stream-read-placement` anywhere else) — and only over an event-sourced aggregate (`loom.event-stream-not-event-sourced`). No route is derived for it: the stream is reachable through the handler's own `route`, which `handlers` and `routes` print for every event-sourced aggregate ([The event-stream read](../scaffold-macros.md#the-event-stream-read)). The page window is the route's `page` / `pageSize`; the read takes no `page:` argument and no sort.

Each element is one arm of the built-in union `<Aggregate>Event`, whose arms are the events the aggregate's appliers fold. The name is reserved for an event-sourced aggregate's stream (`loom.event-stream-name-reserved`) and stands only as the element of that paged return (`loom.event-stream-position`). On the wire an element is flat, like every union: `type` names the event, the event's own fields sit beside it, then `occurredAt` (when the event was stored) and `version` (its place in the row's stream, from 1). An event the aggregate folds may not declare a field named `occurredAt` or `version` (`loom.event-stream-field-reserved`).

The read is gated like every read of the row: the aggregate's `policy { read … }` gate runs first, then the row is resolved through the entity read, so an absent or out-of-scope row answers the by-id 404 — after the gate, never before it. An event field's `mask unless` answers `null` to a caller who fails it. A masked state field is masked only in the aggregate's own reads: when an applier fills it from an event field that does not carry every mask of the state field, the stream answers that event field to readers the state field hides it from, so it is refused (`loom.mask-flow`) — give the event field the same `mask unless`, or accept it in the applier (`pin := exposed(e.pin)`). A stored event whose type the aggregate no longer folds (its applier was removed) fails the read with a 500, as the fold of that row does.

```ddd
query AccountEvents { id: Account id }
queryHandler AccountEvents(q: AccountEvents): AccountEvent paged {
  let e = Account.events(q.id)
  return e
}
```

```ts
// <ctx>/account.repository.ts
async readEventStream(id: Ids.AccountId, page: number, pageSize: number) {
  if (!(await this.findById(id))) return null;
  // count, then one page ordered by version; each row → eventStreamElement(…)
}
// GET /api/accounts/{id}/events?page=2&pageSize=2
// { "items": [{ "type": "Deposited", "account": "…", "amount": 3, "occurredAt": "…", "version": 3 }],
//   "page": 2, "pageSize": 2, "total": 3, "totalPages": 2 }
```

The frozen backends refuse the read with `loom.target-frozen-unsupported` (`read:eventStream@queryHandler`).

<!-- gate: `test/fixtures/corpus/event-stream.ddd` -->

### Sorting an `all` over a criterion

`sort:` orders an `all` over a criterion. It takes the same `SortItem`s a declared `retrieval` does: a structural path over the candidate (columnar only), each with an optional `asc` / `desc`. The order is completed by `id`, so it is total:

```ddd
let recent = Order.all(Active, sort: [placedAt desc, code], page: { limit: 20 })
```

The read lowers to a synthetic retrieval named after its shape (`findAllByActiveByPlacedAtDescThenCodeAsc`). `sort:` anywhere else is refused (`loom.repo-sort-placement`): a retrieval declares its own `sort:`, and no other call reads one.

## Natural-key reads — `getBy` / `findBy`

When the aggregate declares the key `unique (…)`, the repository answers it through two contract verbs ([D-REPO-KEY-LOOKUP](../decisions/D-REPO-KEY-LOOKUP.md)):

```ddd
aggregate Product is softDeletable has crud {
  sku: string  region: string  name: string
  unique (sku)
  unique (region, name)
}

let p = Product.getBy(sku: s)                        // Product — a miss answers the standard 404
if let q = Product.findBy(name: n, region: r) { … }  // Product? — any argument order
let a = Product.getBy(sku: s) ignoring *             // past the softDeletable filter
let b = Product.findBy(name: n)    // loom.repo-key-incomplete: (region, name) misses 'region'
let c = Product.findBy(price: x)   // loom.repo-key-not-unique, with a did-you-mean over the declared keys
```

The rules:

- The **named** arguments must equal one declared `unique (…)` tuple of the aggregate (inherited tuples count), in any order — every column present. A subset of a tuple is `loom.repo-key-incomplete` (so is a positional argument); a set no tuple covers is `loom.repo-key-not-unique`, which lists the declared keys and suggests the closest one.
- `getBy` yields the row: a miss raises not-found, answered as the standard ProblemDetails 404 (`"not_found"`). `findBy` yields `T?`: it is an `if let` source, and a plain `let` binds it as `T?` (read through a null test or narrowed by `if let`, like any `T?` read).
- Capability filters (soft-delete, tenancy) apply as on every read; a trailing `ignoring …` widens one call, on a `let` or an `if let` source.

Each backend emits **one repository method per used (verb, tuple, `ignoring` stance)**, named from the tuple's columns in declared order — `getBySku`, `findByRegionAndName`, `getBySkuIgnoringAll` — with a `WHERE` on exactly those columns. The method is derived from the calls in enrichment (phase ⑥), not declared, and has no HTTP route of its own; expose it with a routed `queryHandler`. Each backend renders the name through its own escaping (`GetBySku` on .NET, `get_by_sku` on Python and Elixir):

::: tabs backend
== node
```ts
// <context>/product.repository.ts
async getBySku(sku: string): Promise<Product> {
  const productRows = await conn.select().from(schema.products).where(and(eq(schema.products.sku, sku), not(eq(schema.products.isDeleted, true)))).orderBy(asc(schema.products.id)).limit(1);
  if (productRows.length === 0) throw new AggregateNotFoundError("not_found");
  // …rehydrate
}
async findByRegionAndName(region: string, name: string): Promise<Product | null> { /* …returns null on a miss */ }
async getBySkuIgnoringAll(sku: string): Promise<Product> {
  const productRows = await conn.select().from(schema.products).where(eq(schema.products.sku, sku)).orderBy(asc(schema.products.id)).limit(1);
  // …
}
// <context>/<workflow>.workflow.ts — the call site
const p = await products.getBySku(sku);
```
== dotnet
```csharp
// Infrastructure/Repositories/ProductRepository.cs — the soft-delete filter is EF's HasQueryFilter
public async Task<Product> GetBySku(string sku, CancellationToken cancellationToken = default)
{
    var result = await _db.Products.Where(x => x.Sku == sku).FirstOrDefaultAsync(cancellationToken) ?? throw new AggregateNotFoundException("not_found");
    return result;
}
public async Task<Product> GetBySkuIgnoringAll(string sku, CancellationToken cancellationToken = default)
{
    var result = await _db.Products.IgnoreQueryFilters().Where(x => x.Sku == sku).FirstOrDefaultAsync(cancellationToken) ?? throw new AggregateNotFoundException("not_found");
    return result;
}
```
== java
```java
// ProductJpaRepository.java
@Query("select e from Product e where e.sku = :sku")
Product getBySku(@Param("sku") String sku);
// ProductRepositoryImpl.java
public Product getBySku(String sku) {
    var result = jpa.getBySku(sku);
    if (result == null) throw new AggregateNotFoundException("not_found");
    return result;
}
```
== python
```python
# app/<context>/repository.py
async def get_by_sku(self, sku: str) -> Product:
    row = (await self._session.execute(select(ProductRow).where(and_((ProductRow.sku == sku), not_(ProductRow.is_deleted))))).scalars().first()
    if row is None:
        raise AggregateNotFoundError("not_found")
    return await self._hydrate(row)
```
== elixir
```elixir
# lib/elixir_api/catalog/product_repository.ex
def get_by_sku(sku) do
  query = from(product in ElixirApi.Catalog.Product, where: (product.sku == ^sku) and (not product.is_deleted))

  case Repo.one(query) do
    nil -> {:error, :not_found}
    found -> {:ok, found}
  end
end
```
::: end

## The queryable subset

A `criterion` body (and a `retrieval` `where`, a `projection` `where`, a capability `filter`) is **not** a general expression — it must lower to SQL. The oracle `firstNonQueryableNode` admits exactly: comparisons (`== != < <= > >=`), `and` / `or` / `not`, parenthesised groups, `this.<column>` (or the projection alias `o.<column>`) and one-level `this.<vo>.<sub>` flattened value-object refs (a whole value object — `this.<vo> == v`, `this.<vo> == null`, or one nested in a value object, `this.<vo>.<inner> == v` — is refused: it is stored as its fields, not one column), `currentUser.<field>`, parameter refs, literals and enum values, a named `criterion` reference, membership over a reference collection (`this.<refColl>.contains(x)` — a subquery on the join table), membership in a list parameter (`ids.contains(this.<column>)` — `<column> IN (…)`, node only), a word search over the row's text fields ([`matches`](#word-search--matches), node only), and the bool-returning queryable intrinsics with the **column as receiver** (`this.path.startsWith(p)` → a prefix filter). On an optional column these text tests need no null guard: a row with an empty value does not match `this.nick.contains(q)` and matches `not this.nick.contains(q)`. Everything richer is rejected — lambdas, collection projections (`.count` / `.first`), arithmetic, value-object construction, calls, ternaries, `match`, conversions, and column-vs-column comparisons.

```ddd
// rejected: `.count` on a list is a projection needing a subquery
criterion Busy of Order = this.lines.count > 0
// … if let o = Order.find(Busy) { … }
```

```
error  loom.retrieval-where-not-queryable
retrieval 'findAllByBusy': where-clause is not queryable (collection projection '.count' on a
list). Allowed: comparisons, and/or/not, parens, 'this.<column>' / 'this.<vo>.<sub>' refs,
parameter refs, literals.
```

Sibling codes: `loom.criterion-not-selectable`, the `loom.retrieval-where-*` twins and `loom.projection-where-not-queryable` for the other positions. There is no per-backend escape hatch: rejecting at the IR layer means no backend silently emits broken SQL, and every relational adapter lowers the same subset.

The oracle comes in two halves, because a predicate and a value are different questions. `firstNonQueryableNode` asks "could this node reach SQL at all", which is right for a comparison OPERAND. `firstNonQueryablePredicate` (same file) asks the PREDICATE question: every leaf must TEST a column — a comparison with a column-rooted operand, a bare boolean column (`this.active`, `this.flags.active`), a `.contains(<value>)` membership, a bool-returning queryable intrinsic (`this.path.startsWith(p)`), or an authorization sentinel — combined with `and` / `or` / `not`. So `where true`, `where f` (a `bool` parameter), `where currentUser.isAdmin` and `where 1 == 1` are refused: every relational lowerer's output vocabulary is `<fn>(<column>, <value>)`, with no bare-value position for them to land in.

A column the queries filter on with no covering index is listed under `Suggestions:` (`loom.index-suggestion`); it never affects the exit code.

### Word search — `matches`

`matches(q, title, author, note)` holds where every word of `q` starts a word in one of the fields. It stands in a `criterion`, or in the `where` of a `retrieval` or a `projection`, next to any other condition; row rules, tenancy, soft delete, paging and the total count apply to it as to every condition.

```ddd
criterion BookWords(q: string?) of Book = matches(q, title, author, note)

resource shelf { for: Library, kind: state, use: primary, index: [Book.search(title, author, note)] }
```

```ts
// library/book.repository.ts
const bookWordsCriterion = (q: string | null) =>
  wordMatch(q, schema.books.title, schema.books.author, schema.books.note);
```

- **Words.** Upper and lower case are equal. A word is a run of letters and digits, so `4711` and `inv-4711` both find `INV-4711`, and `ann example` finds `ann@example.com`. `inv` finds `Invoice`; `voice` does not.
- **Every word, any field.** `tolk ring` finds a book whose title holds "Rings" and whose author is "Tolkien". The order of the words does not matter, and there is no stemming.
- **Nothing asked.** An empty `q`, one without a letter or digit, and an absent one match every row. An empty field holds no words.
- **Limits.** A word counts by its first 255 characters, and the fields of a row by their first 250,000 characters together.
- **Storage.** The database searches columns. Rows kept as a JSON document or as an event stream are searched in the app, by the same rule, after they are read.
- **Letters outside ASCII** are lowered by the database, so a database created with the locale `C` finds only those that are stored in lower case.

The fields are string fields of the row, or of the row an `exists` binds, read directly. A field with a `mask unless`, its own or one a subtype declares, is refused (`loom.word-search-masked`): a hit would tell a caller who may not read it a word of its value. `loom.word-search-position` refuses `matches` outside a query condition, `loom.word-search-args` the wrong arguments.

The index is optional, as every index: without it the query is right and slow, and `loom.index-suggestion` names the one to add. It serves a search over the same fields in the same order. Node only: a frozen target refuses both the search and its index (`loom.target-frozen-unsupported`).
<!-- gate: `test/fixtures/corpus/word-search.ddd`, `test/ir/word-search.test.ts`, `test/kit/node-words.test.ts` -->

### Comparing against a nullable value

A comparison against a nullable value (a `currentUser` claim declared `T?`, or a criterion parameter typed `T?`) is null-aware on every backend. With `v` null, `this.col == v` matches the rows whose `col` is `NULL`, `!=` matches the rows where it is not, and an ordering (`<`, `>`, …) matches no row. An absent principal stays fail-closed.

```ddd
// matches the unassigned orders for a principal with no technicianId
criterion Mine of WorkOrder = this.technicianId == currentUser.technicianId
```

::: tabs backend
== node
```ts
const mineCriterion = (__caller) => (userOf(__caller).technicianId == null ? isNull(schema.orders.technicianId) : eq(schema.orders.technicianId, userOf(__caller).technicianId!));
```
== elixir
```elixir
where: ((^(not is_nil(current_user) and is_nil(current_user.technician_id)) and is_nil(record.technician_id)) or record.technician_id == type(^(current_user && current_user.technician_id), record.technician_id))
```
::: end

On an optional column the generated SQL is null-safe, so a query answers as the same expression does in memory: a row with an empty value matches `!=`.

```ts
// node — criterion Other(v: string) of Order = this.note != v, with `note: string?`
const otherCriterion = (v: string) => or(isNull(schema.orders.note), ne(schema.orders.note, v));
```

A method call on an optional column needs a null guard (`this.note == null or …`, `this.note != null and …`), as anywhere else.

## `exists` — quantifying over another aggregate

`exists <Aggregate> as <row> where <predicate>` is true when at least one row of `<Aggregate>` satisfies `<predicate>`. Inside the predicate, `<row>` names that row (`s.category`), while `this` and bare field names still name the row being filtered. Parameters and `currentUser` stay in scope. Every backend compiles it to a correlated SQL `EXISTS (SELECT 1 …)` subquery.

```ddd
aggregate CategoryShare is optimisticallyConcurrent, has crud {
  category: Category id
  grantee: guid
  revoked: bool
  filter not this.revoked
}
aggregate Product is optimisticallyConcurrent, has crud {
  name: string
  category: Category id
  // the policy position: a product is readable while a live share grants its category to the caller
  filter exists CategoryShare as s where s.category == this.category and s.grantee == currentUser.id
}
criterion SharedWith(g: guid) of Product = exists CategoryShare as s where s.category == this.category and s.grantee == g
```

```sql
SELECT … FROM products
WHERE EXISTS (SELECT 1 FROM category_shares q_s
              WHERE q_s.category_id = products.category_id AND q_s.grantee = $1
                AND NOT q_s.revoked)
```

**The quantified aggregate's own read scope applies inside the subquery.** Its tenant floor, its capability filters and any `policy` deny are ANDed into the `EXISTS`, so an `exists` never sees a row its caller could not read. Above, a revoked share grants nothing, because `CategoryShare`'s own `filter not this.revoked` is part of the subquery.

`where` takes a whole expression, so the predicate runs to the end of the enclosing expression. Parenthesise the quantifier to combine it: `(exists S as s where s.a == this.b) or this.public`.

### `for write` — the rows the caller may write

`exists <Aggregate> for write as <row> where <predicate>` quantifies over the rows the caller may **write**: the aggregate's write scope (its `allow write` rules, write levels and `deny write`) is ANDed on top of its read scope, exactly as an instance mutation's command load applies both. An aggregate with no write scope is writable wherever it is readable, so there `for write` reads the same rows as plain `exists`. It is valid in every position plain `exists` is.

### In a gate

A `requires` statement of a create, a public operation or a destroy, and an operation's `when`, are evaluated by the handler before any query runs. An `exists` there is a read of its own: a single-row read on the quantified aggregate's repository, under that aggregate's read scope, so a gate sees exactly the rows the same `exists` sees in a query. Every value the predicate takes from the gate — a field of the loaded row, an argument, a claim of `currentUser` — is passed to that read as a parameter.

```ddd
aggregate Rack is optimisticallyConcurrent {
  label: string
  category: Category id
  // 403 unless the category is shared with the caller
  create(label: string, category: Category id) requires exists CategoryShare as s where s.category == category and s.grantee == currentUser.id {
  }
  // 409 while no live share of the rack's category exists; 403 when another rack has the label
  operation relabel(to: string) requires not exists Rack as o where o.label == to and o.category == this.category and o.id != this.id when exists CategoryShare as s where s.category == this.category {
    label := to
  }
}
```

```ts
// generated (node): the create handler
if (!(((await new CategoryShareRepository(work).findForRackCreate(Ids.CategoryId(body.category), currentUser.id)) !== null))) throw new ForbiddenError("Forbidden: …");
// …and the synthesized read on CategoryShare's repository
async findForRackCreate(category: Ids.CategoryId, grantee: string): Promise<CategoryShare | null> {
  const categoryShareRows = await conn.select().from(schema.categoryShares)
    .where(and(and(eq(schema.categoryShares.category, category), eq(schema.categoryShares.grantee, grantee)), categoryShareScope({ by: this.#work.caller })))
    .orderBy(asc(schema.categoryShares.id)).limit(1);
  …
}
```

**A gate does not keep a key free.** `create(…) requires not exists Loan as o where o.tool == tool` sees only the loans its caller may read, so with a row rule on `Loan` it passes for everybody who cannot see the other loan; and two creates at once both find none. Declare [`unique (…)`](03-domain-modeling.md#unique---the-set-level-invariant), which the database holds over every row. A row whose key has a `null` field never collides, so one open loan per tool is `unique (tool, open)` with `open: bool?`, `true` while the loan runs and `null` when it ends. A create gate that asks `not exists` of its own aggregate without such a key gets the warning `loom.exists-create-gate-own-rows`.

The read is not an HTTP route. In a gate the quantified aggregate may be the gated row's own (`Rack` above): the read is a separate query, so it needs no second alias. A create gate reads the create's arguments that name a create-input field.

The rules:

- **Where it can read the database.** `exists` is admitted where a predicate is compiled into a query — a `criterion` read through `Agg.all` / `Agg.find`, a `retrieval` `where`, a row `filter` — and in the gates above. Anywhere else (a `precondition`, an operation body, a private operation's gate, a `derived`, a page, a policy `read … requires` gate, a projection `where`) it is refused with `loom.exists-outside-query`.
- **The gate belongs to the handler.** An operation whose `requires` or `when` holds an `exists` is gated by its own HTTP handler; the aggregate method has no repository. Calling it from a command handler or a workflow is refused (`loom.exists-outside-query`), because the call would run ungated.
- **Same database.** The subquery reads the same database as the filtered row, so the quantified aggregate is declared in the same context, or in another context that every deployable hosting the enclosing context also hosts, on the same storage (`loom.exists-cross-context` otherwise). The other context's rows are read inside their own read scope, in a query and in an in-app gate alike: its tenant floor and row rules apply. A frozen target and a context no deployable hosts keep the quantifier inside its own context.
- **Stored as plain rows.** In a query position, quantifying over the filtered row's own aggregate is refused (`loom.exists-unsupported`). In any position, so is either side being event-sourced, stored with `shape: document` / `embedded`, or part of an inheritance hierarchy.
- **The row's fields are columns.** `s.<field>` and `s.<vo>.<sub>` read the quantified row's columns. The bare row (`s == x`), an intrinsic over its column (`s.name.trim()`) and date arithmetic over its column are refused by the queryable subset.

## Return shapes

A single-row read is `T` (`getById`, `getBy` — a miss answers the standard ProblemDetails 404) or `T?` (`findById`, `findBy`, `find(C)`). A list read is `T[]` (`findAll`, `run`) or the `paged` envelope `{ items, page, pageSize, total, totalPages }` — the implicit `all` of a plain relational aggregate, `run` with `page:`, and a paged `queryHandler`.

`routes(of:)` prints a `GET /<slug>` list route over the implicit `all` for every concrete aggregate; an api that lists no such route serves none. It answers a bare array instead of the envelope for an event-sourced aggregate, and a `shape: document` or `shape: embedded` aggregate, whose rows do not page in SQL. A subtype pages, except an `ownTable` (TPC) one in a context a frozen backend hosts. A `policy { read T requires … }` line [gates it](#gating-a-read--policy--read-x-requires--) like every other read of `T`.

A paged read auto-gains `page`/`pageSize`/`sort`/`dir` parameters and a `total`/`totalPages` count query (the same shape the auto-`findAll` and a paged `queryHandler` use).  A model names the last two `sortKey` and `sortDir`, on a call (`SalesApi.listOrders(sortKey: "code", sortDir: "desc")`) and in a `query` record; `sort` and `dir` are only what the request carries, and a model that writes them is told the name to use. All six names are **reserved** on a paged read: a parameter of a criterion that a paged `queryHandler` runs may not be spelled `page`, `pageSize`, `sortKey`, `sortDir`, `sort` or `dir` — compared in snake form, so `page_size` and `Dir` too — since it would be a second value for the same query key and a duplicate parameter in every generated signature (`loom.paged-param-reserved`). Rename it (`pageNo`, `ordering`, …). In the handler's query record, `page: int`, `pageSize: int`, `sortKey: string` and `sortDir: string` declare the paging parameters themselves; a field that only spells like one (`page_size`), has another type or a default, or is read in the body is refused with the same code:

```ddd
criterion OrdersForCustomer(c: string) of Order = this.customer == c
query ListForCustomer { c: string }
queryHandler ListForCustomer(q: ListForCustomer): Order paged {
  let r = Order.all(OrdersForCustomer(q.c))
  return r
}
```

The paged `run` reads the repository's synthesised `findAllBy<Criterion>` page method.  `Order` carries `softDeletable`, so every read below also ANDs the capability filter `not is_deleted` ([chapter 11](11-capabilities-filters-stamps.md)):

::: tabs backend
== node
```ts
async findAllByOrdersForCustomer(c: string, page: number, pageSize: number, sort: string, dir: string):
    Promise<{ items: Order[]; page: number; pageSize: number; total: number; totalPages: number }> {
  const offset = (page - 1) * pageSize;
  const sortColumn = sortColumns[sort] ?? schema.orders.id;
  const orderBy = dir === "desc" ? desc(sortColumn) : asc(sortColumn);
  const countRows = await conn.select({ value: count() }).from(schema.orders).where(and(eq(schema.orders.customer, c), not(eq(schema.orders.isDeleted, true))));
  const total = Number(countRows[0]?.value ?? 0);
  const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;
  const orderRows = await conn.select().from(schema.orders).where(and(eq(schema.orders.customer, c), not(eq(schema.orders.isDeleted, true)))).orderBy(orderBy).limit(pageSize).offset(offset);
  // …
  return { items, page, pageSize, total, totalPages };
}
```
== dotnet
```csharp
public async Task<Paged<Order>> FindAllByOrdersForCustomer(string c, int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default)
{
    var offset = (page - 1) * pageSize;
    var sortColumn = sort switch { "customer" => "Customer", "ref" => "Ref", "total" => "Total", "status" => "Status", "placedAt" => "PlacedAt", _ => "Id" };
    var total = await _db.Orders.Where(x => x.Customer == c).CountAsync(cancellationToken);   // IsDeletedFilter applied by EF
    var totalPages = pageSize > 0 ? (int)System.Math.Ceiling((double)total / pageSize) : 0;
    var ordered = dir == "desc" ? _db.Orders.Where(x => x.Customer == c).OrderByDescending(e => EF.Property<object>(e, sortColumn)) : /* …OrderBy */;
    var items = await ordered.Skip(offset).Take(pageSize).ToListAsync(cancellationToken);
    return new Paged<Order>(items, page, pageSize, total, totalPages);
}
```
== java
```java
// OrderJpaRepository:  @Query("select e from Order e where e.customer = :c") Page<Order> findAllByOrdersForCustomer(@Param("c") String c, Pageable pageable);
public Paged<Order> findAllByOrdersForCustomer(String c, int page, int pageSize, String sort, String dir) {
    String sortField = java.util.List.of("id", "customer", "ref", "total", "status", "placedAt").contains(sort) ? sort : "id";
    Sort sortOrder = Sort.by("desc".equals(dir) ? Sort.Direction.DESC : Sort.Direction.ASC, sortField);
    var result = jpa.findAllByOrdersForCustomer(c, PageRequest.of(page - 1, pageSize, sortOrder));
    return new Paged<>(result.getContent(), page, pageSize, (int) result.getTotalElements(), result.getTotalPages());
}
```
== python
```python
async def find_all_by_orders_for_customer(self, c: str, page: int, page_size: int, sort: str, dir: str) -> PagedResult[Order]:
    offset = (page - 1) * page_size
    _sort_attr = getattr(OrderRow, _sort_columns.get(sort, "id"))
    _order = _sort_attr.desc() if dir == "desc" else _sort_attr.asc()
    total = (await self._session.execute(
        select(func.count()).select_from(OrderRow).where(and_((OrderRow.customer == c), not_(OrderRow.is_deleted))))).scalar_one()
    total_pages = (total + page_size - 1) // page_size if page_size > 0 else 0
    # …select(OrderRow).where(…).order_by(_order).limit(page_size).offset(offset)
```
== elixir
```elixir
def page_orders_for_customer(c, page \\ 1, page_size \\ 20, sort \\ "id", dir \\ "asc") do
  query = from(order in D.Catalog.Order, where: (order.customer == ^c) and (not order.is_deleted))
  total = Repo.aggregate(query, :count, :id)
  offset = (page - 1) * page_size
  sort_col = case sort do "customer" -> :customer  "ref" -> :ref  "total" -> :total  "status" -> :status  "placedAt" -> :placed_at  _ -> :id end
  dir_atom = if dir == "desc", do: :desc, else: :asc
  items = query |> order_by([order], [{^dir_atom, field(order, ^sort_col)}]) |> limit(^page_size) |> offset(^offset) |> Repo.all()
  {:ok, %{items: items, page: page, pageSize: page_size, total: total, totalPages: if(page_size > 0, do: ceil(total / page_size), else: 0)}}
end
```
::: end

### Gating a read — `policy { read X requires … }`

Who may read an aggregate is one line in its context's `policy` block, and it gates **every** read of the aggregate — the list and by-id routes, a `getHandler` route, any hand-written `queryHandler` / `commandHandler` that reads the aggregate through its repository, the audit history read. It runs **before** the query, so it may only read `currentUser` (and constants) — `this.<field>` there is `loom.policy-read-gate-not-current-user`; use a criterion to scope rows and the read gate to allow/deny the caller. The enforcement story (403, `denyByDefault`, the scaffolded List page inheriting the gate) is in [chapter 17](17-auth.md#read--who-may-read-an-aggregate) and [`../auth.md`](../auth.md).

```ddd
policy { read Order requires currentUser.role == agent }
```

```ts
// node — <api>/routes.ts, GET /orders
if (!(currentUser.role === "agent")) throw new ForbiddenError("Forbidden: list orders");
```

A line on an abstract base holds for every subtype, added to the subtype's own ([inheritance](../inheritance.md#a-policy-line-on-a-base)).

A projection keeps its own header gate (`projection P requires <expr> { … }`).

A read of another aggregate that asks whether a row of this one `exists` takes the gate too: see [What an `exists` tells](../auth.md#what-an-exists-tells).

## `criterion`

A `criterion` is a named, parameterised, **pure boolean predicate** over a candidate type (the Specification pattern). `of <Agg>` names the candidate; inside the body, bare field names (and `this`) resolve against it — the same convention as `invariant`/`derived`. `of <Agg> as <alias>` binds an explicit candidate name instead (an alias that shadows a parameter is `loom.criterion-alias-collision`); `of bool` is an ambient predicate with no candidate — those two are the only admitted targets (`loom.criterion-unsupported-target`), and a criterion may only filter the aggregate it is declared `of` (`loom.criterion-target-mismatch` when a `find`/`retrieval`/`filter` on another aggregate names it). Criteria compose with `and` / `or` / `not` (the boolean operators *are* the composition), must be pure (`loom.criterion-impure`), acyclic (`loom.criterion-cycle`), and called with the right arity (`loom.criterion-arity`).

```ddd
criterion ActiveOrder of Order = status != OrderStatus.Closed
criterion HighValue(min: money) of Order = total >= min
criterion Confirmed of Order as o = o.status == OrderStatus.Confirmed
```

A criterion reference is **inlined** wherever a boolean expression is expected (a `projection where`, an `invariant`, a criterion body composed with other terms) — it produces exactly the same lowered SQL as the hand-written filter. But when a `retrieval`'s or `filter`'s predicate is *exactly* one named criterion, it **reifies**: the backend emits a named predicate object the query consumes. The rule is simply "if it has a name." See [`../criterion.md`](../criterion.md) for the full validation table.

The reification target differs per backend — this is `HighValue` reified:

::: tabs backend
== node
```ts
// <context>/order.repository.ts — module-level predicate function
const highValueCriterion = (min: Decimal) => gte(schema.orders.total, min);
// …consumed by runBigActive / findAllByHighValue below
```
== dotnet
```csharp
// <Context>/Domain/Criteria/HighValueCriterion.cs — Criterion<T> with both a runtime
// check and a query-side expression tree
public sealed class HighValueCriterion : Criterion<Order>
{
    private readonly decimal min;
    public HighValueCriterion(decimal min) { this.min = min; }
    public override bool IsSatisfiedBy(Order candidate) => candidate.Total >= min;
    public Expression<Func<Order, bool>> ToExpression() => candidate => candidate.Total >= min;
}
```
== java
```java
// <context>/domain/OrderCriteria.java — a Specification<T> factory per criterion
public static Specification<Order> HighValue(BigDecimal min) {
    return (root, query, cb) -> cb.greaterThanOrEqualTo(root.<BigDecimal>get("total"), min);
}
```
== python
```python
# SQLAlchemy is non-reifying: the predicate inlines at each call site
# select(OrderRow).where(and_((OrderRow.total >= min), not_(OrderRow.is_deleted)))
```
== elixir
```elixir
# Ecto is non-reifying too: the predicate inlines into each query module
# from(record in D.Catalog.Order, where: record.total >= ^min)
```
::: end

## `retrieval`

A `retrieval` is a named query *bundle* — a `where` predicate plus the shaping a real query carries: `sort` ordering and (reserved) `loads` fetch paths. Its `where` is a selection position with the same queryable-subset contract as a find — a bare predicate, a criterion, or a composition of both (`loom.retrieval-where-not-queryable` / `-unknown-field` / `-column-column`; a `sort` on a non-field is `loom.retrieval-sort-unknown-field`). The block form carries `where` / `sort:` / `loads:` slots; the single-line form `retrieval Name of Agg = <expr>` is the bare-predicate shorthand. A retrieval may not share its name with a `criterion` in the same context (`loom.criterion-retrieval-name-clash`, an error): `Agg.all(<Name>)`, `pagedHandler(of: <Name>)` and a `where <Name>` each resolve the bare name, so a name that meant both would have to pick one silently.

```ddd
retrieval BigActive(min: money) of Order {
  where HighValue(min)
  sort:  [total desc, ref asc]
}
```

A retrieval is a domain declaration: it has no route and no `requires` of its own. To put one on the wire, expose it with [`pagedHandler(of: <Retrieval>, requires?: <Policy>)`](22-macros.md) + `pagedRoute(of: <Retrieval>)` — a paged route whose default order is the retrieval's `sort:` (§[paged `queryHandler`](#orderall--the-paged-queryhandler)).

A retrieval lowers to one repository method (on node and java a phrase with its repository, `orders.findBigActive`; elsewhere `run<Name>`) that consumes the reified criterion and applies the sort. Paging is a **call-site** argument (`Agg.all(BigActive(m), page: { offset: 0, limit: 100 })`), never part of the declaration:

::: tabs backend
== node
```ts
async findBigActive(min: Decimal, page?: { offset?: number; limit?: number }): Promise<Order[]> {
  let query = conn.select().from(schema.orders)
    .where(and(highValueCriterion(min), not(eq(schema.orders.isDeleted, true))))
    .orderBy(desc(schema.orders.total), asc(schema.orders.ref)).$dynamic();
  // if (page?.limit !== undefined) query = query.limit(page.limit); …offset
}
```
== dotnet
```csharp
// <Context>/Domain/Orders/OrdersBigActiveSpec.cs — an Ardalis Specification bundling the criterion + sort
public sealed class OrdersBigActiveSpec : Specification<Order>
{
    public OrdersBigActiveSpec(decimal min)
    {
        Query.Where(new HighValueCriterion(min).ToExpression()).OrderByDescending(x => x.Total).ThenBy(x => x.Ref);
    }
}
// OrderRepository.FindBigActiveAsync(decimal min, (int? offset, int? limit)? page = null, FilterBypass bypass = default, …)
//   var __q = _db.Orders.AsQueryable();  if (bypass.All) __q = __q.IgnoreQueryFilters(); …
```
== java
```java
public List<Order> findBigActive(BigDecimal min, Integer offset, Integer limit) {
    return jpa.findAll(OrderCriteria.highValue(min),
        new OffsetLimitPageRequest(offset, limit, Sort.by(Sort.Order.desc("total"), Sort.Order.asc("ref")))).getContent();
}
```
== python
```python
async def big_active(self, min: Decimal, offset: int | None = None, limit: int | None = None) -> list[Order]:
    query = select(OrderRow).where(and_((OrderRow.total >= min), not_(OrderRow.is_deleted))).order_by(OrderRow.total.desc(), OrderRow.ref.asc())
    if offset is not None:
        query = query.offset(offset)
    if limit is not None:
        query = query.limit(limit)
```
== elixir
```elixir
# lib/d/catalog/retrievals/big_active.ex
def run(min, opts \\ []) do
  query = from(record in D.Catalog.Order, where: record.total >= ^min)
  query = if opts[:ignore_all_filters] || "softDeletable" in (opts[:ignore_filters] || []), do: query, else: where(query, [record], not record.is_deleted)
  query = if opts[:limit], do: limit(query, ^opts[:limit]), else: query
  query = if opts[:offset], do: offset(query, ^opts[:offset]), else: query
  query = order_by(query, [record], [desc: record.total, asc: record.ref])
  {:ok, Repo.all(query)}
end
```
::: end

`Agg.all(<Criterion>, sort: […], page?)` is the call-site twin accepted from workflow / handler bodies — a criterion with an order, without declaring a retrieval (§[Sorting an `all` over a criterion](#sorting-an-all-over-a-criterion)). See [`../workflow.md`](../workflow.md) and [`../criterion.md`](../criterion.md).

### `loads:` shaping

`loads:` declares structural fetch paths through the candidate — e.g. `loads: [this.lines[].product]`, a flat dotted `LoadPath` with `[]` marking "across the collection" (mirrors `contains`). A leading `this.` is admitted and stripped.

**Honest gap:** explicit `loads:` is **not shipped** — a retrieval with one is rejected (`loom.retrieval-loads-unsupported`: "explicit 'loads:' is not supported yet — retrievals load the whole aggregate. (Per-operation autoload is planned.)"). Retrievals load the whole aggregate; treat `loads:` as reserved surface.

## `Order.all` & the paged `queryHandler`

`Agg.all(<Criterion | Retrieval>(args))` is the read-only port a handler body reads through — the criterion-driven replacement for a list find. A `queryHandler` that returns `<Agg> paged` over it is the ergonomic paged list read (what [`pagedHandler`](22-macros.md) expands to): enrichment synthesises a paged find on the aggregate's repository — `findAllBy<Criterion>` for a criterion, `page<Retrieval>` for a retrieval — which is not auto-exposed (the handler's `route` is the exposure). The handler's return is auto-projected to `<Agg>Response paged`, and `page`/`pageSize`/`sort`/`dir` are the route's own. A handler taking a `query` record (the shape `pagedHandler` emits) has the record's fields ride the query string beside them, field by field, as the flat params do. The record may declare the paging controls (`query ListBig { min: money  page: int  pageSize: int  sortKey: string?  sortDir: string? }`): such a field is the control itself, sent once and taken by the paged read, and a request that leaves it off gets the first page. A read that answers in its own order (`P.all()`, `W.instances()`, a row's history) has `page` and `pageSize` only. The body does not read these fields, and they take no default. A flat param of such a name, or a field of another spelling or type, is `loom.paged-param-reserved`. Node only for a declared control: a frozen backend refuses it. Over a retrieval, its `where` filters and its `sort:` is the default order: the route's `sort` defaults to `""`, which the paged find reads as "the declared terms, then `id`" (a whitelisted `sort` column still wins). Emitted on all five backends. The body is the handler's `requires` gates (each a 403 before the read) followed by `let r = Repo.all(<read>(args))` at the top level, then `return r`; anything else is refused with `loom.paged-query-handler-shape`. A sorted retrieval over an aggregate that pages in memory — event-log, `shape: document`/embedded, an inheritance subtype — is refused under the same code (`#sorted-retrieval-shape`) rather than silently left unordered.

A paged handler may also page **every row** with the bare `Agg.all()`. It pages through the aggregate's own list read, the one the scaffolded `GET /<aggs>` handler runs, so it never loads the table and its page envelope is that route's. This is the only place a bare `Agg.all()` is admitted; in any other body it is still `loom.workflow-load-array-unsupported`. The aggregate must be single-table relational, because only there is the list read paged in SQL; an event-log, document, embedded, inheritance or abstract aggregate is refused (`loom.paged-list-unsupported`). `has handlers` writes this handler as `List<Aggs>` for every such aggregate, unrouted while the derived list route serves the list.

```ddd
query ListOrders { }
queryHandler ListOrders(q: ListOrders): Order paged {
  let r = Order.all()
  return r
}
api SalesApi has routes(of: Sales) { route GET "/reports/orders" send Ordering.ListOrders }
```

::: tabs backend
== node
```ts
const result = await orders.all(query.page, query.pageSize, query.sort, query.dir);
```
== dotnet
```csharp
var domain = await _orders.All(query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
```
== java
```java
return orderRepository.findAllPaged(page, pageSize, sort, dir);
```
== python
```python
result = await orders.all(page, page_size, sort, dir)
```
== elixir
```elixir
{:ok, result} <-
  D.Ordering.list_orders(page_arg, page_size_arg, Map.get(params, "sort", "id"), Map.get(params, "dir", "asc")) do
```
::: end

```ddd
query ListBig { min: money }
queryHandler ListBig(q: ListBig): Order paged {
  let r = Order.all(HighValue(q.min))
  return r
}
api CatalogApi has routes(of: Sales) { route GET "/big" send Catalog.ListBig }
```

::: tabs backend
== node
```ts
// http/catalogApi-routes.ts
request: { query: z.object({ min: moneySchema, page: z.coerce.number().int().min(1).max(1000000).default(1), pageSize: z.coerce.number().int().min(1).max(500).default(20), sort: z.string().default("id"), dir: z.string().default("asc") }) },
// …
const result = await orders.findAllByHighValue(min, query.page, query.pageSize, query.sort, query.dir);
return answer(c, wirePage(result, (item) => orderWire(item)), 200);
```
== dotnet
```csharp
// <Context>/Application/Orders/Queries/ListBigHandler.cs
public async ValueTask<Paged<OrderResponse>> Handle(ListBigQuery query, CancellationToken cancellationToken)
{
    var domain = await _orders.FindAllByHighValue(query.Min, query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
    return new Paged<OrderResponse>(domain.Items.Select(d => new OrderResponse(/* … */)).ToList(), domain.Page, domain.PageSize, domain.Total, domain.TotalPages);
}
```
== java
```java
// <context>/application/ListBigHandler.java
public Paged<Order> handle(BigDecimal min, int page, int pageSize, String sort, String dir) {
    return orderRepository.findAllByHighValue(min, page, pageSize, sort, dir);
}
```
== python
```python
# app/<context>/service.py
async def list_big(session: AsyncSession, min: Decimal, page: int, page_size: int, sort: str, dir: str) -> dict[str, object]:
    orders = OrderRepository(session, make_dispatcher(session))
    result = await orders.find_all_by_high_value(min, page, page_size, sort, dir)
    return {"items": [orders.to_wire(__e) for __e in result.items], "page": result.page, "pageSize": result.page_size, "total": result.total, "totalPages": result.total_pages}
```
== elixir
```elixir
# lib/d_web/<api>/catalog_api_routes_controller.ex
def list_big(conn, params) do
  with {:ok, page} <- page_param(params, "page", 1, 1000000),
       {:ok, page_size} <- page_param(params, "pageSize", 20, 500),
       {:ok, result} <- Catalog.page_orders_high_value(params["min"], page, page_size, Map.get(params, "sort", "id"), Map.get(params, "dir", "asc")) do
    json(conn, %{result | items: Enum.map(result.items, &serialize/1)})
  end
end
```
::: end

The inline twin inside a handler / workflow body is `Agg.all(<Criterion>(args), page: { offset: 0, limit: N })` (optionally `… ignoring …`, see below): the criterion must exist on that aggregate with the right arity (`loom.findall-criterion-mismatch` / `-criterion-arity`; an undeclared name is `loom.workflow-run-unknown-retrieval`), and a workflow that answers the list bounds it with `page:` (`loom.findall-no-page`).

A read position (an api `GET`/`HEAD` route, a `queryHandler`, a `reading` service) may not reach the mutating repository face — a read-method route bound to a mutating `commandHandler` is `loom.read-context-repo-write`. Domain-service reads have their own rules (`loom.domain-service-read-unsupported`, `-cross-context-read` — [chapter 23](23-domain-services-and-seeds.md)), and a repository read inside a test `expect(...)` must be `let`-bound first (`loom.integration-find-must-bind` — [chapter 18](18-testing.md)).

## `ignoring` — capability-filter bypass

A trailing `ignoring` clause on a read skips the query-filters a capability contributed (soft-delete row hiding, tenancy scoping, a `filter` capability), keyed on the **capability** name. `ignoring *` bypasses every capability filter on the aggregate; `ignoring A, B` bypasses exactly those. `ignoring` is a soft keyword (fields/params named `ignoring` keep parsing). All five backends honour it:

```ddd
criterion Big of Order = this.total > 1000
// … let xs = Order.all(Big()) ignoring softDeletable   — no `not is_deleted` term
```

The per-backend output of a widened read is under [Widened single-row reads](#widened-single-row-reads) below; each backend drops exactly the named capabilities' filters (`IgnoreQueryFilters(["IsDeletedFilter"])` on .NET, a disabled Hibernate filter on Java, the term left out of the `where` on node / Python / Elixir).

`ignoring` is read back only in these positions; anywhere else it parses, binds to the wrong expression, is never read back — and is an error (`loom.ignoring-clause-placement`):

| Position | Spelling |
|---|---|
| a query-time projection's `where` slot — **before** `join` / `group by` / `select` | `from Order as o ignoring softDeletable  group by …` |
| an inline list read bound by a `let` (`all(<Criterion | Retrieval>)`), or a natural-key `getBy` / `findBy` | `let xs = Order.all(Big()) ignoring *` |
| in a workflow, reactor or handler body: a `let` or an `if let` over `find(<Criterion>)`, `find(id)` or `findBy` | `let o = Order.find(ByRef(r)) ignoring softDeletable` · `if let o = Order.find(id) ignoring * { … }` |
| in a workflow, reactor or handler body: a `let` over `get(id)` | `let o = Order.get(id) ignoring softDeletable` (404 when there is no such row) |
| an `if let` source over `findBy`, anywhere | `if let p = Product.findBy(sku: s) ignoring * { … }` |
| a read in a `domainService` operation, in any expression position (`find(<Criterion>)`, `find(id)`, `getBy`, `findBy`, `all(<Criterion | Retrieval>)`) | `return Order.find(id) ignoring * != null` · `return (Order.all(Big()) ignoring *).count` |
| a context integration `test`: a `let` over `find(id)` | `let o = Order.find(id) ignoring softDeletable` |

A widened list read runs a retrieval of its own, named for its stance (`findAllBy<C>Ignoring<Caps>`, or `<Retrieval>Ignoring<Caps>` for a declared one), derived in enrichment with the stance on it, so the shared retrieval every other caller runs keeps its filters:

```ts
// node — let xs = Order.all(Big()) ignoring softDeletable
async findBigIgnoringSoftDeletable(page?: { offset?: number; limit?: number }): Promise<Order[]> {
  let query = conn.select().from(schema.orders).where(bigCriterion()).orderBy(asc(schema.orders.id)).$dynamic();
```

```python
# python — the same read
async def find_big_ignoring_soft_deletable(self, offset: int | None = None, limit: int | None = None) -> list[Order]:
    query = select(OrderRow).where((OrderRow.total > 10)).execution_options(ignoring=frozenset({"softDeletable"}))
```

### Widened single-row reads

`find(<Criterion>)` and `findById` normally run against methods every other caller shares — the criterion's `findAllBy<C>` retrieval and the by-id load — so a widened read gets a repository method of its own, named for the read and its stance: `findFirst<Criterion>Ignoring<Caps>` / `findByIdIgnoring<Caps>` (`…IgnoringAll` for `ignoring *`). Like the natural-key methods it is derived from the calls in enrichment and has no HTTP route. A criterion read keeps `find(C)`'s meaning — the first match, in id order — even where the predicate matches many rows.

```ddd
criterion ProductsInRegion(region: string) of Product = this.region == region

command ArchiveFirstInRegion { region: string }
commandHandler ArchiveFirstInRegion(cmd: ArchiveFirstInRegion): int {
  if let p = Product.find(ProductsInRegion(cmd.region)) ignoring softDeletable { p.archive() }
  return 0
}

domainService ProductQueries {
  operation everExisted(id: Product id): bool {
    return Product.find(id) ignoring softDeletable != null
  }
}
```

::: tabs backend
== node
```ts
async findFirstProductsInRegionIgnoringSoftDeletable(region: string): Promise<Product | null> {
  const productRows = await conn.select().from(schema.products)
    .where(productsInRegionCriterion(region)).orderBy(asc(schema.products.id)).limit(1);
  …
}
// the plain read still filters: findInRegion … where(and(productsInRegionCriterion(region), not(eq(schema.products.isDeleted, true))))
```
== dotnet
```csharp
public async Task<Product?> FindByIdIgnoringSoftDeletable(ProductId id, CancellationToken cancellationToken = default)
{
    var result = await _db.Products.IgnoreQueryFilters(["IsDeletedFilter"]).Where(x => x.Id == id).FirstOrDefaultAsync(cancellationToken);
    …
}
```
== java
```java
@Query("select e from Product e where e.region = :region order by e.id")
java.util.List<Product> findFirstProductsInRegionIgnoringSoftDeletable(@Param("region") String region, Pageable pageable);

// ProductRepositoryImpl: the promoted softDeletable @Filter is disabled around the read
session.disableFilter("softDeletable");
try {
    var result = jpa.findFirstProductsInRegionIgnoringSoftDeletable(region, PageRequest.of(0, 1)).stream().findFirst().orElse(null);
    …
} finally {
    session.enableFilter("softDeletable");
}
```
== python
```python
async def find_by_id_ignoring_soft_deletable(self, id: ProductId) -> Product | None:
    row = (await self._session.execute(select(ProductRow).where((ProductRow.id == id)).execution_options(ignoring=frozenset({"softDeletable"})))).scalars().first()
    …
```
== elixir
```elixir
def find_first_products_in_region_ignoring_soft_deletable(region) do
  query = from(product in ElixirApi.Catalog.Product, where: product.region == ^region)
  {:ok, Repo.one(from(product in query, order_by: [asc: product.id], limit: 1))}
end
```
::: end

Naming a capability the aggregate does not implement is `loom.filter-bypass-unknown-capability`; naming one that contributes no filter (`ignoring timestamped`) is `loom.filter-bypass-no-filter`; an `ignoring` over a workflow or projection source has nothing to bypass (`loom.projection-workflow-source-ignoring-no-effect` / `loom.projection-source-ignoring-no-effect`). See [chapter 11](11-capabilities-filters-stamps.md) for the `filter` capability that produces these predicates.

## `projection` — the read model

A `projection` is a named read model served at `GET /projections/<snake_name>` (and `/{key}` for a folded one; a `key:` query-time projection answers its rows only, read in a handler with `P.all()`). It comes in two flavours, decided by which clauses the body carries — never both (`loom.projection-query-and-fold-invalid`):

| Flavour | Body | Storage | Serves |
|---|---|---|---|
| **query-time** | `from <Source> [as <alias>] [where …] [ignoring …] [join …]* [group by …] [select …]` | none — computed on every read | a list of rows (or one object for the whole-table aggregation) |
| **folded** | `key: <field>` + `on(e: <Event>) [by <expr>] { … }` folds | a materialized `<proj>` table, one row per key | the row list + `/{key}` |

Both may declare row fields (`name: type`), take parameters (`projection OrdersInRegion(region: string) { … }`), and carry a `requires` gate (`currentUser`-only — `loom.projection-gate-not-current-user`). The wire row is the declared fields (`wireShape`), so every backend serves the same JSON.

### Query-time — `from … select …`

The per-row read: `from` names the source, `where` is a criterion position over it (the queryable subset), each `join <Agg> as <c> on <idRef>` is a **by-id follow** (the key is an `<Agg> id`, on the source row or on an earlier join's row, as in `join Region as r on c.region`; anything else is refused with `loom.projection-join-key-mismatch`; two joins may load the same aggregate under two aliases), and `select` fills each declared field from the source alias and join aliases, with a value of the field's type (`loom.projection-select-type`). The query itself is the source aggregate's repository (a synthesised source find carrying the `where` and the capability filters); the joins are an app-level bulk load by id after it.

```ddd
projection OrderWithCustomer {
  orderId: Order id  ref: string  customerName: string
  from Order as o
  join Customer as c on o.customerId
  select orderId = o.id, ref = o.ref, customerName = c.name
}
```

::: tabs backend
== node
```ts
// http/query-projections.ts — GET /projections/order_with_customer
const OrderWithCustomerRow = z.object({ orderId: z.string(), ref: z.string(), customerName: z.string() }).openapi("OrderWithCustomerRow");
// …
const repo = new OrderRepository(work);
const rows = await repo.orderWithCustomer();                       // synthesised source find (+ capability filters)
const customerRepo = new CustomerRepository(work);
const customerById = new Map((await customerRepo.findManyByIds(rows.map((r) => r.customerId))).map((a) => [a.id as string, a]));
const projected = rows.map((r) => {
  const customer = customerById.get(r.customerId as string);
  return { orderId: r.id as string, ref: r.ref, customerName: customer === undefined ? null : customer.name };
});
```
== dotnet
```csharp
// <Context>/Application/Projections/OrderWithCustomerQpHandler.cs
var domain = await _repo.OrderWithCustomer(cancellationToken);
var customerById = (await _customerRepo.FindManyByIdsAsync(domain.Select(d => d.CustomerId).ToList(), cancellationToken)).ToDictionary(item => item.Id);
return domain.Select(d => new OrderWithCustomerRow(d.Id.Value, d.Ref, customerById.TryGetValue(d.CustomerId, out var joined) ? (string?)(joined.Name) : null)).ToList();
```
== java
```java
// application/views/CatalogQueryProjections.java
public List<OrderWithCustomerRow> orderWithCustomer() {
    var customerById = customerRepository.findAll().stream()
        .collect(Collectors.toMap(loaded -> loaded.id().value(), loaded -> loaded));
    return orderRepository.orderWithCustomer().stream()
        .map(a -> new OrderWithCustomerRow(a.id().value(), a.ref(), customerById.get(a.customerId().value()) == null ? null : customerById.get(a.customerId().value()).name()))
        .toList();
}
```
== python
```python
# app/host/query_projection_routes.py
rows = await repo.order_with_customer()
customer_by_id = {str(customer.id): customer for customer in await customer_repo.find_many_by_ids([order.customer_id for order in rows])}
return [{"orderId": order.id, "ref": order.ref, "customerName": (joined.name if (joined := customer_by_id.get(str(order.customer_id))) is not None else None)} for order in rows]
```
== elixir
```elixir
# lib/d/catalog/query_projections/order_with_customer.ex
rows = from(record in D.Catalog.Order, where: not record.is_deleted) |> Repo.all()
customer_by_id = from(row in D.Catalog.Customer, where: row.id in ^Enum.map(rows, fn record -> record.customer_id end)) |> Repo.all() |> Map.new(&{&1.id, &1})
Enum.map(rows, fn record -> %{orderId: record.id, ref: record.ref, customerName: joined(Map.get(customer_by_id, record.customer_id), :name)} end)
```
::: end

A join target that is absent (gone, or filtered out, including by the caller's read scope) leaves the row in the result and answers `null` for every field read from it, on every backend and for every field type ([RS-34](../conformance-semantics.md)).

A `select` may call a domain service that only calculates. One that reads a repository is refused (`loom.projection-select-reads`): `join` the aggregate it reads instead.

A `select` that may be absent cannot fill a required field: declare the field `T?` or give the value a fallback, `nick = e.nick ?? ""` (`loom.projection-select-optional`). A grouping key takes no fallback, so its field is declared `T?`. A `min` / `max` of a column that is not a number has no value over no rows, or over a group whose every value is absent, and no zero to answer instead: its field is declared `T?` in both cases. A field read through a `join` is published nullable either way.

A `select` that names nothing resolvable is `loom.projection-select-unresolved`; a `where` outside the queryable subset is `loom.projection-where-not-queryable`.

### Shorthand — the `select`-less form

Omit **both** the row fields and the `select`, and the row is the **source aggregate's own full wire shape** — each filtered row serialized through the aggregate's own domain→wire mapper, exactly as its list route does. This is the replacement for the removed `view X = A where P`:

```ddd
projection ActiveOrders {
  from Order as o where ActiveOrder
}
```

```ts
// http/query-projections.ts (node) — GET /projections/active_orders
const ActiveOrdersRow = z.object({ id: z.string(), customer: z.string(), ref: z.string(), total: z.string(), status: z.enum([…]), placedAt: z.string(), customerId: z.string(), isDeleted: z.boolean(), deletedAt: z.string().nullish(), version: z.number().int() }).openapi("ActiveOrdersRow");
const rows = await repo.activeOrders();                 // where: status != "Closed" AND not isDeleted
const projected = wireList(rows.map((r) => activeOrdersWire(r)));   // the aggregate's own mapper
```

Every backend does the same through its own serializer — .NET `domain.Select(d => new ActiveOrdersRow(d.Id.Value, d.Customer, …))`, Java `.map(a -> new ActiveOrdersRow(a.id().value(), …))`, Python `[repo.to_wire(r) for r in rows]`, Elixir `Enum.map(rows, &serialize/1)`. **Aggregate source only** — a `select`-less projection over a workflow or projection source is `loom.projection-shorthand-nonaggregate`; row fields with no `select` to fill them is the different error `loom.projection-fields-without-select`.

### Whole-table aggregation — the singleton

A `select` made only of aggregations (`count()` / `sum(col)` / `avg(col)` / `min(col)` / `max(col)`) is a **whole-table aggregation**: one SQL query, no rows rehydrated, and the read returns **one object** rather than a list. Aggregation arguments must be bare source columns (`sum(o.total)`, never `sum(o.total + o.tax)` — `loom.projection-aggregate-arg-not-columnar`).  `count` takes no argument — it counts rows, never a column's values — and the others take exactly one column; any other argument count is `loom.projection-aggregate-arity` (to count only the rows where a condition holds, narrow them with a `where` in a projection of their own).  `sum` / `avg` need a number column (`int`, `long`, `decimal`, `money`); over any other column, such as a `string`, `bool`, enum, `X id` or `datetime`, they are `loom.projection-aggregate-not-numeric`.  `min` / `max` need a column whose values have an order: a number, a text, an enum, a `date` or a `datetime`; over an `X id`, `bool`, `guid`, `json` or `File` column they are `loom.projection-aggregate-unordered`.  A `join` does not compose with it: the joined rows are loaded by id after the query (`loom.projection-groupby-join-invalid`).

```ddd
projection OrderVolume {
  total: int  revenue: money
  from Order as o
  where Confirmed
  select total = count(), revenue = sum(o.total)
}
```

::: tabs backend
== node
```ts
const OrderVolumeResponse = OrderVolumeRow.openapi("OrderVolumeResponse");   // one object, not an array
const [row] = await db.select({ total: count(), revenue: sum(schema.orders.total) }).from(schema.orders).where(and(eq(schema.orders.status, "Confirmed"), not(eq(schema.orders.isDeleted, true))));
const projected = { total: Number(row?.total ?? 0), revenue: new Decimal(row?.revenue ?? 0).toFixed(4, Decimal.ROUND_HALF_EVEN) };
```
== dotnet
```csharp
var agg = await _db.Orders.AsNoTracking().Where(o => o.Status == OrderStatus.Confirmed)
    .GroupBy(_ => 1)
    .Select(g => new { Total = g.Count(), Revenue = g.Sum(o => o.Total) })
    .FirstOrDefaultAsync(cancellationToken);
return new OrderVolumeRow(agg?.Total ?? 0, global::System.Math.Round((agg?.Revenue ?? 0m), 4, global::System.MidpointRounding.ToEven).ToString("F4", CultureInfo.InvariantCulture));
```
== java
```java
Object[] r = (Object[]) entityManager.createQuery("select count(e), sum(e.total) from Order e where e.status = com.loom.d.domain.enums.OrderStatus.Confirmed").getSingleResult();
return new OrderVolumeRow(((Number) r[0]).intValue(), r[1] == null ? "0.0000" : new java.math.BigDecimal(r[1].toString()).setScale(4, java.math.RoundingMode.HALF_EVEN).toPlainString());
```
== python
```python
row = (await session.execute(select(func.count(), func.sum(OrderRow.total)).select_from(OrderRow).where(and_((OrderRow.status == OrderStatus.Confirmed), not_(OrderRow.is_deleted))))).one()
return {"total": int(row[0] or 0), "revenue": money_str(Decimal(row[1] or 0))}
```
== elixir
```elixir
row = from(order in D.Catalog.Order, where: (order.status == ^"Confirmed") and (not order.is_deleted), select: %{total: count(order.id), revenue: sum(order.total)}) |> Repo.one()
%{total: row.total || 0, revenue: money_to_wire(row.revenue || 0)}
```
::: end

Note the per-field wire coercions every backend applies identically: a `money` aggregate rides the wire as a 4-decimal string, `count` zero-defaults over an empty table.

### Grouped — `group by`

Mixing an aggregate `select` with a per-row `select` is a **GROUP BY** — one row per distinct value of the per-row column. Declare the grouping explicitly with `group by <col>, …` (between `where`/`join` and `select`); the mix without the clause is `loom.projection-groupby-missing`.

A retrieval `sort: [total desc]` on a whole `Money` orders by amount across currencies and warns (`loom.money-sort-mixed-currency`) unless a `total.currency` term comes first; `total.amount` and `total.currency` order by that leaf.

A built-in `Money` column aggregates through its leaf: `sum(b.amount.amount)` with `group by b.amount.currency`. `sum(b.amount)` is refused (`loom.projection-columnless-source`), and a sum of the `amount` leaf that no `group by` key splits by `currency` warns (`loom.projection-money-sum-mixed-currency`).

```ddd
projection SalesByStatus {
  status: OrderStatus  orders: int  revenue: money
  from Order as o
  group by o.status
  select status = o.status, orders = count(), revenue = sum(o.total)
}
```

The read happens **in SQL** and returns the list shape, **ordered by the grouping
columns, ascending, by their stored column value** — so it is deterministic across
backends.  For an ENUM key that means the **lexicographic order of the member name**,
not the order the members are declared in: an enum column is stored as `TEXT` on every
backend, so `enum OrderStatus { Draft Confirmed Cancelled }` grouped on comes back
`Cancelled`, `Confirmed`, `Draft`.  (A projection has no `order by` clause yet; a read
that wants declaration order selects an explicit rank column.)

::: tabs backend
== node
```ts
const rows = await db.select({ status: schema.orders.status, orders: count(), revenue: sum(schema.orders.total) }).from(schema.orders).where(not(eq(schema.orders.isDeleted, true))).groupBy(schema.orders.status).orderBy(schema.orders.status);
const projected = rows.map((r) => ({ status: r.status, orders: Number(r.orders ?? 0), revenue: new Decimal(r.revenue ?? 0).toFixed(4, Decimal.ROUND_HALF_EVEN) }));
```
== dotnet
```csharp
var groups = await _db.Orders.AsNoTracking()
    .GroupBy(o => new { o.Status })
    .Select(g => new { g.Key.Status, Orders = g.Count(), Revenue = g.Sum(o => o.Total) })
    .OrderBy(x => x.Status)
    .ToListAsync(cancellationToken);
```
== java
```java
List<Object[]> rows = entityManager.createQuery("select e.status, count(e), sum(e.total) from Order e group by e.status order by e.status").getResultList();
```
== python
```python
select(OrderRow.status, func.count(), func.sum(OrderRow.total)).select_from(OrderRow).where(not_(OrderRow.is_deleted)).group_by(OrderRow.status).order_by(OrderRow.status)
```
== elixir
```elixir
from(order in D.Catalog.Order, where: not order.is_deleted, group_by: order.status, order_by: order.status, select: %{status: order.status, orders: count(order.id), revenue: sum(order.total)})
```
::: end

The shape discipline (each its own diagnostic):

- **Aggregate `from` source required** — a grouping with no source, or over a workflow or projection, is `loom.projection-groupby-source-invalid`; on a folded projection it is `loom.projection-query-and-fold-invalid`.
- **At least one aggregate `select`** — a `group by` with only per-row selects is just DISTINCT (`loom.projection-groupby-no-aggregate`).
- **Per-row selects must be grouping columns** (`loom.projection-groupby-select-not-grouped`).
- **Grouping keys are source columns** — optionally bucketed by the one supported transform, `startOfDay()` on a `datetime` (`GroupKeyTransform` in `src/ir/util/projection-aggregate.ts`); any other computed key (arithmetic, another intrinsic) is `loom.projection-groupby-key-not-columnar`, and a key `select` must repeat the grouping expression exactly (`select day = o.placedAt` against `group by o.placedAt.startOfDay()` is per-row, not per-group).
- **No `join`, no `key:`** — a join is an app-level by-id load after the query (`loom.projection-groupby-join-invalid`), and grouped rows are the groups, not id-keyed entities (`loom.projection-groupby-keyed-invalid`).

The transform renders as the same `date_trunc('day', …)` in SELECT, GROUP BY and ORDER BY on every backend — a daily series:

```ddd
projection DailyRevenue {
  day: datetime  revenue: money
  from Order as o
  group by o.placedAt.startOfDay()
  select day = o.placedAt.startOfDay(), revenue = sum(o.total)
}
```

::: tabs backend
== node
```ts
const rows = await db.select({ day: sql`date_trunc('day', ${schema.orders.placedAt})`.mapWith(schema.orders.placedAt), revenue: sum(schema.orders.total) })
  .from(schema.orders).where(not(eq(schema.orders.isDeleted, true)))
  .groupBy(sql`date_trunc('day', ${schema.orders.placedAt})`).orderBy(sql`date_trunc('day', ${schema.orders.placedAt})`);
```
== elixir
```elixir
from(order in D.Catalog.Order, where: not order.is_deleted,
  group_by: fragment("date_trunc('day', ?)", order.placed_at),
  order_by: fragment("date_trunc('day', ?)", order.placed_at),
  select: %{day: fragment("date_trunc('day', ?)", order.placed_at), revenue: sum(order.total)})
```
::: end

**No paging, no `order by`.** A projection read returns the whole row list — there is no `paged` carrier or sort clause on a projection (the grammar reserves `order by` for a later slice; no `loom.projection-paged-*` code exists). Grouped reads are ordered by their grouping columns; for a paged list, use a paged `queryHandler` ([above](#orderall--the-paged-queryhandler)).

### Parameters — the only filter input

A query-time projection's declared parameters are its read route's only filter input (D-PROJECTION-PARAMS). The route binds exactly those names off the query string, under their declared spelling, on every arm — grouped, singleton, repository, workflow- and projection-sourced. Each value is checked like an operation input before the gate or the query runs: a malformed `X id` answers the 422 `field-invalid` envelope with `field.malformed-id` at `/<name>`, an integer outside `int` with `field.integer-range` and its bounds, a missing required parameter with `field.missing`. A parameter declared `T?` is optional. The plan is `projectionQueryParams` (`src/ir/plan/projection-params.ts`); a `test e2e` reads a parameterised projection by its operation, the parameters named: `SalesApi.listSalesByMonth(from: …, to: …)`.

```ddd
projection TopRanked(maxRank: int) {
  providers: int
  from MatchResult as m
  where m.rank <= maxRank
  select providers = count()
}
```

::: tabs backend
== node
```ts
// http/query-projections.ts — GET /projections/top_ranked?maxRank=…
const TopRankedQuery = z.object({
  maxRank: z.coerce.number().int().min(-2147483648, "Integer out of range").max(2147483647, "Integer out of range").openapi({ format: "int32" }),
}).openapi("TopRankedQuery");
// …
      const { maxRank } = c.req.valid("query");
      const [row] = await db.select({ providers: count() }).from(schema.matchResults).where(lte(schema.matchResults.rank, maxRank));
```
== python
```python
# app/host/query_projection_routes.py
async def top_ranked_projection(max_rank: Annotated[Int32Param, Query(alias="maxRank")], session: SessionDep) -> dict[str, object]:
    row = (await session.execute(select(func.count()).select_from(MatchResultRow).where((MatchResultRow.rank <= max_rank)))).one()
```
== dotnet
```csharp
// <Api>/Controllers/RunsQueryProjectionsController.cs + <Context>/Application/Projections/TopRankedQpHandler.cs
public async Task<ActionResult<TopRankedRow>> TopRanked([FromQuery] int maxRank) { … }
// …
        var maxRank = query.maxRank;
        var agg = await _db.MatchResults.AsNoTracking().Where(o => o.Rank <= maxRank)
```
== java
```java
// application/views/RunsQueryProjections.java
public TopRankedRow topRanked(int maxRank) {
    Object r = entityManager.createQuery("select count(e) from MatchResult e where e.rank <= :maxRank").setParameter("maxRank", maxRank).getSingleResult();
```
== elixir
```elixir
# lib/d_web/<api>/query_projections_controller.ex
case check_params(params, [{"maxRank", {:integer, -2147483648, 2147483647}, true}]) do
  {:error, param_errors} ->
    DWeb.Platform.ProblemDetails.validation_errors_response(conn, param_errors)

  :ok ->
    data = D.Runs.QueryProjections.TopRanked.run(parse_int(params["maxRank"]), current_user)
    json(conn, data)
end
```
::: end

### Sources — aggregate, workflow, projection

`from` may name an **aggregate** (read through its repository — the default and only source that supports `join`, `ignoring`, the shorthand, and the direct-table arms), a **workflow** (read through its persisted instance rows — it must be state-backed and observable, i.e. have a single id-shaped correlation field: `loom.projection-workflow-source-not-observable`, `-eventsourced-invalid`; no `join`: `-join-invalid`), or another **materialized projection** (a folded one with a table — a query-time source has nothing to read `from`: `loom.projection-source-not-materialized`; never itself: `-source-self`; no `join`: `-source-join-invalid`).

```ddd
workflow Fulfil {
  orderId: Order id
  attempts: int
  create(p: OrderConfirmed) by p.orderRef { attempts := 1 }
}
projection ActiveFulfils {
  orderId: Order id  attempts: int
  from Fulfil as f where f.attempts > 0
  select orderId = f.orderId, attempts = f.attempts
}
```

The read goes straight to the workflow's instance-state table (no repository, no capability filters):

::: tabs backend
== node
```ts
// http/query-projections.ts — GET /projections/active_fulfils
const rows = await db.select().from(schema.fulfils).where(gt(schema.fulfils.attempts, 0));
const projected = rows.map((r) => ({ orderId: r.orderId, attempts: r.attempts }));
```
== elixir
```elixir
# lib/d/catalog/query_projections/active_fulfils.ex — "Source workflow: Fulfil (saga instance state)"
rows = from(record in D.Catalog.Workflows.FulfilState, where: record.attempts > 0) |> Repo.all()
Enum.map(rows, fn record -> %{orderId: record.order_id, attempts: record.attempts} end)
```
::: end

### A source in another context

`from` may name an aggregate declared in another context of the subdomain, written with its context (`context Reports { projection Volume { … from Orders.Order as o … } }`). The read applies that aggregate's own read scope — its tenant floor, its capability filters, its TPH discriminator — exactly as a projection declared beside it would, and `ignoring` names the capabilities the aggregate declares there. The per-row arm reads through a find synthesised on the source's repository; python and .NET synthesise it only for projections in the aggregate's own context, so on those backends a cross-context per-row read is refused (`loom.projection-cross-context-source-unsupported`). The direct-table arms (whole-table aggregation, `group by`) read the table themselves and work on all five. The producer's read gate (`policy { read X requires … }`) applies on node: a caller it refuses gets no rows.

A projection reads only its own subdomain. A `from` or `join` naming a context of **another** subdomain is refused (`loom.projection-foreign-source`): other subdomains never join in the database, so the reader folds a local copy from the producer's published events, sends one of its queries, or reads its API. A sibling the projection's deployable does not host is refused too, with the same code: a read across deployables would go through the producer's API, which no target generates. The fix is to host both contexts in one deployable.

```ddd
subdomain Sales { context Customers has handlers { aggregate Customer is optimisticallyConcurrent, has crud { name: string } } }
subdomain Ops {
  context Reports {
    projection Names { n: int  from Customers.Customer as c  select n = count() }
  }
}
```
```
error loom.projection-foreign-source: Projection 'Reports.Names' reads 'Customers.Customer', which belongs to subdomain 'Sales', not 'Ops'. A projection reads only the contexts of its own subdomain; other subdomains never join in the database. Fold a local copy from the published events of 'Customers', send one of its queries, or read it through its API.
```

### The source has to have columns

The two **direct-table** arms — the whole-table aggregation and the grouped read — name columns on the source aggregate's own table, because the arithmetic happens in SQL. Three source shapes have no such columns, and the read is refused on **every** backend (`loom.projection-columnless-source`): `persistedAs: eventLog` (no state table), `shape: document` (the table is `(id, data, version)`; refused per column named — `count()` alone is fine), and a TPC abstract base (no table of its own). The way out is a different *read* — the per-row arm, or a folded projection.

One more condition bites the surviving document `count()`: a capability-filtered document source (`loom.projection-document-source-capability-filtered` — the filter predicates name `tenant_id` / `is_deleted`, columns the jsonb triple lacks; waive them with `ignoring` or store relationally). **Java used to be a second one** — its aggregation ran JPQL through the `EntityManager` and a document aggregate has no JPA entity to name — but since M-T4.2 it runs the same query natively against the `(id, data, version)` table, so all five backends aggregate a document source alike. `dashboard` still skips document aggregates, on every backend, because only `id` is nameable there ([`../scaffold-macros.md`](../scaffold-macros.md)).

**An abstract base as a source.** A projection `from <Base>`, or a `join` onto one, reads through the base's polymorphic read ([`../inheritance.md`](../inheritance.md)), so each concrete's own restrictions (tenancy, soft delete, its `filter`) apply to its rows. The select-less form answers the base's own fields. Only the root of a `sharedTable` hierarchy, or an `ownTable` base, with at least one concrete has such a read; any other abstract source is refused (`loom.projection-abstract-source-unsupported`). The frozen dotnet, java and python backends refuse the per-row read and the `join` under the same code.

### Folded — `key:` + `on(e: Event)`

A projection with no query clauses and one or more `on(e: <Event>) { … }` handlers is a **materialized read model**: a table with one row per `key:` key, updated by a pure fold on each event. `key:` must name a declared id-shaped field (`loom.projection-key-unknown` / `-key-not-id`); the routing key is `e.<key>` unless `by <expr>` says otherwise (an event without the key field and no `by` is `loom.projection-event-unkeyed`, and one whose key may be absent is `loom.event-key-optional`). The grammar makes `key:` optional — but a *fold* without it has no key to route by and is refused by that same `loom.projection-event-unkeyed`; the keyless ("singleton") projection is the query-time whole-table aggregation above, not a fold. Each event type folds in exactly one handler (`loom.projection-duplicate-on`), and the body is a **pure fold** — `:=` assignments, `+=` / `-=` and `let` only; an `emit`, a call, a guard or a `return` is `loom.projection-fold-impure` (use a workflow `on(e)` reactor instead). The statements apply in order, each reading the row as the ones before it left it; a collection `+=` appends one element and a collection `-=` removes every equal element. The key field is never assigned (`loom.projection-key-assign`): the row is created with the key the fold routes by (**D-PROJECTION-FOLD**). A fresh row starts each column at its declared default, else a required column at its type's neutral zero (`0`, `false`, `""`, the empty list), else (an optional column) null; a required column whose type has no zero (a datetime, an enum, an id, a value object) must declare a default (`loom.projection-field-no-start`) (**D-PROJECTION-ROW-SEED**). A default is a value that stands alone: one that reads another column is `loom.field-default-not-constant`, one of another type is `loom.property-default-type-mismatch`, and one that reads the caller is `loom.projection-field-no-start` on an optional column too, because an event has no caller; a `+=` / `-=` on an optional field with no default has nothing to start from and is refused (`loom.projection-accumulate-optional`). A fold runs after the command that raised its event commits, isolated per handler: a failing fold is logged `reactor_failed` and never fails the command (**D-PROJECTION-FOLD-AFTER-COMMIT**). A durably delivered event folds once: the fold claims the event in the consumer inbox in the transaction that saves the row, so a redelivery changes nothing (**D-CONSUMER-INBOX**). An `on(e: E)` handler IS the subscription (**D-PROJECTION-IMPLICIT-SUB**): a fold whose event no `channel` carries still dispatches in-process on all five backends, so no carrying channel is required. The warning that once demanded one, `loom.projection-event-uncarried`, was retired with the decision; folding an event that carries a `mask unless` field would launder the masked value into an unredacted row, so it is refused too (`loom.field-mask-projection-source` — see [chapter 17](17-auth.md)). In a tenant system a fold over `tenantOwned` producers' events is tenant-scoped: each row is stamped with the event's tenant (read from the event metadata), keyed by `(tenant_id, <key>)`, and every read applies the tenant floor; a fold over only shared (tenant-less) events is exempt. In a fold over both, what the shared events write is stored once for every tenant and read beside each tenant's row by key; a field both sides write, or a handler that reads the other side's field, is refused (`loom.projection-shared-field`), and the frozen backends refuse the fold — see [`../tenancy.md`](../tenancy.md#folded-projections--rows-carry-the-events-tenant).

```ddd
event OrderConfirmed { orderRef: Order id, at: datetime }
channel Lifecycle { carries: OrderConfirmed  delivery: broadcast  retention: ephemeral }

projection OrderBoard key: orderRef {
  orderRef: Order id
  confirmedAt: datetime?
  on(e: OrderConfirmed) { confirmedAt := e.at }
}
```

::: tabs backend
== node
```ts
// host/projections.ts — load-or-allocate the row by key, fold, upsert
export async function foldOrderConfirmedIntoOrderBoard(db, e: Events.OrderConfirmed): Promise<void> {
  const key = e.orderRef;
  const state = (await loadOrderBoard(db, key)) ?? { orderRef: key };
  state.confirmedAt = e.at;
  await saveOrderBoard(db, state);   // insert … onConflictDoUpdate({ target: schema.orderBoards.orderRef, set: state })
}
// GET /projections/order_board  →  OrderBoardListResponse;  GET /projections/order_board/{key}  →  OrderBoardResponse (404 on miss)
```
== dotnet
```csharp
// <Context>/Application/Workflows/OrderBoardOnOrderConfirmedHandler.cs folds into
// Infrastructure/Persistence/Projections/OrderBoardRow.cs; served by <Api>/Controllers/CatalogProjectionsController.cs
```
== java
```java
// <context>/persistence/OrderBoardRowRepository.java + <api>/CatalogProjectionsController.java
```
== python
```python
# app/host/projection_routes.py — the fold + GET /projections/order_board[/{key}]
```
== elixir
```elixir
# lib/d/catalog/projections/order_board/on_order_confirmed.ex
def handle(%D.Catalog.Events.OrderConfirmed{} = event) do
  key = event.order_ref
  state = case D.Repo.get(D.Catalog.Projections.OrderBoardRow, key) do
    nil -> %D.Catalog.Projections.OrderBoardRow{order_ref: key}
    existing -> existing
  end
  {:ok, _} = D.Repo.insert_or_update(Ecto.Changeset.change(state, %{confirmed_at: event.at |> then(&(&1 && DateTime.truncate(&1, :second)))}))
  :ok
end
```
::: end

The projection tracks **events, not rows**: an aggregate `update` that emits nothing leaves the read model untouched, and deleting the aggregate does not delete the fold row.

A folded projection added over events that are already stored states what it starts with, as a `migration` step: `OrderBoard := from Order as o select …` over the current rows, or `OrderBoard empty`. `ddd migrate add` refuses without one (`loom.migration-projection-fill`); see [`../migrations.md`](../migrations.md#a-new-folded-projection-states-its-initial-fill--loommigration-projection-fill).

### Backend gates

Every projection shape above emits on all five backends, so none carries a per-backend support gate. There is no per-feature `docs/projections.md`; this chapter and [`../scaffold-macros.md`](../scaffold-macros.md) (`dashboard`) are the reference.
