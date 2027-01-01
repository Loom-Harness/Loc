# 3. Domain modeling

The core building blocks of a bounded context: `aggregate` roots (and their header modifiers), `valueObject`s, nested `entity` parts joined via `contains`, `event`s, `enum`s, the field grammar — defaults, inline `check`s, access modifiers, and sensitivity tags — the set-level `unique (…)` invariant, and the application-layer `commandHandler` / `queryHandler` pair. Reach for this chapter when you need to know exactly what a declaration emits: which table, which DTO, which fields cross the wire.

> **Grammar:** `Aggregate`, `ValueObject`, `EntityPart`, `EventDecl`, `EnumDecl`, `Property`, `Containment`, `FieldAccess`, `SensitivityClause`, `Unique`, `CommandHandler`, `QueryHandler` · **Validators:** `loom.bare-aggregate-in-type`, `loom.cross-aggregate-entity-part`, `loom.entity-field-modifier`, `loom.entity-field-optional-collection`, `loom.token-nullable`, `loom.field-default-not-constant`, `loom.version-field-collision`, `loom.unique-unknown-field` / `-duplicate-column` / `-collection-field` / `-valueobject-field` / `-on-event-sourced` / `-missing-tenant-scope`, `loom.resource-layout-on-event-sourced`, `loom.duplicate-field`, `loom.duplicate-enum-value`, `loom.valueobject-shadows-root`, `loom.enum-shadows-root`, `loom.query-handler-saves`, `loom.command-handler-multi-aggregate`, `loom.handler-one-record`, `loom.handler-missing-body` / `loom.extern-handler-has-body`, `loom.route-send-record` · scope provider in [`src/language/ddd-scope.ts`](../../src/language/ddd-scope.ts) · **See also:** [Members](#members-of-an-aggregate-a-part-and-a-value-object) · **Docs:** [`../capabilities.md`](../capabilities.md)

Every backend reads the same fully-resolved IR, so the table layout is structurally identical across platforms — only the host-language member casing and idiom differ. The tabs below are **real generated output**; one system fixture with a `node`, `dotnet`, `java`, `python`, and `elixir` deployable over the same context (the `Order` aggregate carries `has crud` so the create/update wire exists) produces every tab. The fixture declares its plurals in a top-level [`language`](24-language-dictionary.md) block (`language Shop { term Order { plural: Orders } }`, one `term` per aggregate and part), which is why tables and paths read `orders`; nothing is pluralised by rule, so without one they are spelled as the name is written (`"orders"."order"`, `/api/order`).

## `aggregate`

An `aggregate` is a consistency root. It owns a table, gets a synthetic `Name id` primary key automatically (you never declare `id`), and gets a repository. The id type is always `guid` (UUIDv7-minted) and is not configurable. There is no `ids` clause: `aggregate Order ids guid { … }` is a parse error. The header has three regions:

```
(abstract)? aggregate Name (extends Base)?
    ( persistedAs: eventLog|state )*            // before any `is` / `has`
    ( is Cap, …  |  has macro(...), … )* { members }
```

- **prefix** — `abstract` (what the declaration *is*; see [Inheritance](08-inheritance-and-polymorphism.md), together with `extends` and the binding's `inheritanceUsing:` map).
- **header region**, after the name, any order — `persistedAs:` the truth kind (default `state`). A setting in any declaration's header is written `key: value`: `persistedAs: eventLog` on an aggregate or a workflow, `transactional: serializable` on a workflow, `isolationLevel: serializable` on a command handler, `key: order` on a projection, `persist: local` on a store. Conditions (`requires`, `when`, `rateLimited(…)`) and flags (`abstract`, `extern`) are not settings.
- **physical layout** is not on the header: `shape: { Cart: document }` (default `relational`; `embedded` folds contained parts into JSONB columns, `document` stores the whole aggregate as one `(id, data, version)` JSONB row) and `inheritanceUsing:` are per-aggregate maps on the context's `resource` binding ([Per-aggregate layout](14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing)). An entry naming a `persistedAs: eventLog` aggregate is rejected, `loom.resource-layout-on-event-sourced`.
- **`is` / `has`** — capabilities after `is` ([Capabilities](11-capabilities-filters-stamps.md)), macros after `has` ([Macros](22-macros.md)). Either word may repeat, in any order, and a bare name after a comma continues the word before it (`aggregate Note is tenantOwned, timestamped has crud`). There is no `with`.

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    reference: string
  }
}
```

The implicit `id` is a branded/strongly-typed key (`guid` → UUID), the root gets a private constructor + a public `create(...)` factory + a `_rehydrate(state)` the repository loads with, and a table is emitted with `id` as the primary key.

**A public `create(...)` factory is not a public `POST` route.** Declaring an aggregate gets you a table, and `routes(of:)` prints its read routes; it does not get you a way to put a row in one. Unless something in the model actually constructs it — a declared `create`, `has crud`, an `Agg.create(…)` in a workflow or `commandHandler`, a `seed` row, or an `apply` fold — `POST /api/<plural>` answers `405` and the table can only ever be empty. That is legal (a table fed by a migration or an out-of-band importer is a real design), so it is reported as advice rather than a warning: `loom.aggregate-not-constructible`, under the `Suggestions:` heading, never affecting the exit code. Creating a SUBTYPE writes its base's row, so a base with a constructible subtype is not flagged.

::: tabs backend
== node
```ts
// <context>/schema.ts — every context is its own Postgres schema
export const ordersSchema = pgSchema("orders");
export const orders = ordersSchema.table("orders", {
  id: uuid("id").primaryKey(),
  reference: text("reference").notNull(),
  rowVersion: integer("row_version").notNull(),   // from `is optimisticallyConcurrent`, below
});
```
```ts
// <context>/ids.ts — id is a branded string, minted by newOrderId()
export type OrderId = string & { readonly __brand: "OrderId" };
export const newOrderId = (): OrderId => uuidv7() as OrderId;
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs
public sealed class Order
{
    public OrderId Id { get; private set; }
    public string Reference { get; private set; } = default!;
    // private ctor + State rehydrator + Create factory …
    public static Order Create(string reference)
    {
        var e = new Order();
        e.Id = new OrderId(Guid.CreateVersion7());
        // …
    }
}
```
== java
```java
// <context>/OrderId.java — an @Embeddable record; the table key is a UUID
public record OrderId(UUID value) implements Serializable {
    public static OrderId newId() {
        return new OrderId(Generators.timeBasedEpochGenerator().generate());
    }
}
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex
@primary_key {:id, UUIDv7, autogenerate: true}
@schema_prefix "orders"
schema "orders" do
  field :reference, :string
  field :row_version, :integer, default: 1
end
```
::: end

### Concurrent saves

Two requests can load the same record, change it, and save it at the same time. What happens then is the model's choice, per aggregate, by one capability: `is optimisticallyConcurrent`. It stands on an aggregate, or on a context for every aggregate in it. Nothing else guards against lost changes, and an aggregate without it gets no hidden column and no check.

```ddd
context Shop has handlers {
  aggregate Product has crud {                             // the last save wins
    name: string
    stock: int
    operation sell() { stock := stock - 1 }
  }
  aggregate Ticket is optimisticallyConcurrent, has crud { // no change is lost
    name: string
    stock: int
    operation sell() { stock := stock - 1 }
  }
}
```
```ts
// node — shop/product.repository.ts
const updated = await tx.update(schema.products).set(productRow).where(eq(schema.products.id, product.id)).returning({ id: schema.products.id });
// node — shop/ticket.repository.ts
const updated = await tx.update(schema.tickets).set({ ...ticketToRow(ticket), rowVersion: expected + 1 }).where(and(eq(schema.tickets.id, ticket.id), eq(schema.tickets.rowVersion, expected))).returning({ id: schema.tickets.id });
if (updated.length === 0) throw new ConcurrencyError("Ticket", ticket.id as string);   // 409 problem.version-conflict
```

Ten are in stock, and two people press *sell* in the same moment. Both requests load 10 and both compute 9:

| | `Product` | `Ticket` |
|---|---|---|
| first request | saved, `stock` is 9 | saved, `stock` is 9 |
| second request | saved, `stock` is 9 | refused with 409, and nothing of it is stored |
| afterwards | two sold, one counted | the second person tries again and gets 8 |

**Without the capability, the last save wins.** Nobody is refused, and a save writes every plain field of the record as its request had it, also the ones it did not change. What a request did to the *parts* of the record is kept more finely where they have tables of their own (`shape: relational`, the default):

- Parts that several requests add at once are all stored, as are references added to an `X id[]`. A save writes only the parts its request added, changed or removed.
- A list of value objects or plain values, and a part the aggregate holds only one of, is as the last save that changed it left it.
- With `shape: embedded` or `shape: document` the parts are inside the record, so the last save replaces them all.
- Each request's removal and addition are kept apart. Two requests that move the same line from `open` to `done` at once both answer success, and `done` then holds it twice, because each added a new part. A double click is enough for that. With the capability the second request is refused, and the line moves once.
- Rules over several values are not safe: an invariant such as `lines.count <= 3`, or a total kept beside the parts, is checked against what the request loaded, and can be false once two requests have saved.
- A delete is the exception. A record deleted since it was loaded stays deleted, and the save answers **404**. So does a save that changes a part, or adds something to a part, that another request deleted.

**With the capability, no change is lost.** The record carries a version, `token rowVersion: int = 1` (column `row_version INTEGER NOT NULL DEFAULT 1`), and every operation that runs on it raises that by one, also one that changes no field or only a part. A save and a delete ask for the version the record was loaded at. If somebody saved it since, they answer **409** `problem.version-conflict`, store nothing, and the client decides what to do.

- It holds for the whole record with its parts, on every path: a route, a command handler, a workflow, a listener, and a record found by a query. A rule over the parts that an operation, a `destroy` or a handler judged is still true when it is stored.
- The client sees the version as `rowVersion` and as the `ETag` of a by-id read. It can send it back as `If-Match`, and then a save is also refused when the record changed while a person was looking at it.
- A save-time `precondition` is asked as well. It neither replaces the version nor switches off `If-Match`; where both fail, the answer is the version's 409.
- A listener that is refused is delivered again. Nothing else is retried by the server.

Use it where a new value is computed from the old one, where a rule spans several values, or where people edit the same record. `version` is an ordinary field name. A non-`int` `rowVersion`, or another spelling that snake-cases to `row_version`, collides (`loom.version-field-collision`); a plain `rowVersion: int`, which is what `unfold` ejects, is the counter itself. SQL written by hand has to raise `row_version` itself. See [`../capabilities.md`](../capabilities.md).

A `shape: document` aggregate keeps the same repository surface over a blob table:

```sql
CREATE TABLE "orders"."docs" (
  "id" UUID NOT NULL,
  "data" JSONB NOT NULL,
  "version" INTEGER NOT NULL,
  PRIMARY KEY ("id")
);
```

### Members of an aggregate, a part and a value object

| Member of an `aggregate` | Where |
|---|---|
| `name: Type …` property | [Fields](#fields-property) |
| `contains name: Part[]` (or `Part`, `Part?`), `entity Name { … }` | [`entity` parts](#entity-parts--contains) |
| `derived`, `[private] invariant`, `function` | [Invariants, derived & functions](07-invariants-derived-functions.md) |
| `unique (a, b)` | [`unique`](#unique---the-set-level-invariant) |
| `[private] operation`, `create`, `destroy`, `apply` | [Behavior & statements](06-behavior-and-statements.md) |
| `filter`, `stamp` (and `is Cap` in the header) | [Capabilities](11-capabilities-filters-stamps.md) |
| `test "…" { }` (or `test "…" for Order` beside the aggregate) | [Testing](18-testing.md) |

An `entity` part holds only properties, `contains`, `derived`, `invariant`, `function` and `operation`; `create`, `destroy`, `apply`, `unique` and `test` belong to the root and do not parse inside a part. A part's `operation` is called by its aggregate alone ([operations of a part](06-behavior-and-statements.md#operations-of-a-part)). A `valueObject` holds properties, `derived`, `invariant`, `function` and `test`. `operation`, `create` and `destroy` declared directly in a `context` are a parse error too: they belong inside an aggregate.

## `valueObject`

A `valueObject` is an immutable record with no identity, no table, and no repository of its own. It persists *inside* its owning aggregate — relationally as flattened, prefixed columns (`total: Money` → `total_amount`, `total_currency`), and on the wire as a nested object. Members are `Property` / `derived` / `invariant` / `function` / a nested `test` — never operations (a VO has no lifecycle). A VO may not share a name with an aggregate in the same context (`loom.valueobject-shadows-root`). A response carries its declared fields and not its `derived` ones, so a page cannot read one (`loom.unknown-member`): declare a `derived` field on the aggregate that takes the value (`derived fullName: string = name.full`) and read that.

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    total: Money            // built-in: { amount: money, currency: Currency }
  }
}
```

`total: Money` flattens into prefixed root columns; the type emits as an immutable record / embeddable.

An optional value object stored as columns (`addr: Addr?`) reads back as absent when all its required columns are empty, or all its columns when it has no required field; `loom.valueobject-no-required-field` suggests making one required. On node, reading a row trusts the store: value-object and part invariants are not re-run.

::: tabs backend
== node
```ts
// <context>/value-objects.ts — readonly fields, no setters
export class Money {
  readonly amount: number;
  readonly currency: Currency;
  constructor(amount: number, currency: Currency) {
    this.amount = amount;
    this.currency = currency;
  }
}
```
```ts
// <context>/schema.ts — flattened, prefixed onto the owner's table
total_amount: numeric("total_amount").notNull(),
total_currency: currencyEnum("total_currency").notNull(),
```
== dotnet
```csharp
// <Context>/Domain/ValueObjects/Money.cs — record with init-only props
public sealed record Money
{
    public decimal Amount { get; init; }
    public Currency Currency { get; init; }
    public Money(decimal amount, Currency currency) { Amount = amount; Currency = currency; }
    private Money() { Amount = default!; Currency = default!; }  // EF/serializer ctor
}
```
== java
```java
// <context>/domain/Money.java — JPA-embeddable record
@Embeddable
@ValueObject
public record Money(BigDecimal amount, Currency currency) {}
```
```java
// orders/domain/Order.java — the owner remaps the embeddable's columns
@AttributeOverride(name = "amount",   column = @Column(name = "total_amount"))
@AttributeOverride(name = "currency", column = @Column(name = "total_currency"))
Money total;
```
== python
```python
# app/<context>/contracts.py — frozen dataclass
@dataclass(frozen=True)
class Money:
    amount: float
    currency: Currency
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex — a VO is its leaf columns plus a virtual field
field :total, App.ValueObject, fields: [...], virtual: true
field :total_amount, :decimal
field :total_currency, Ecto.Enum, values: [:USD, :EUR]

# lib/api_elixir_web/<api>/schemas/money.ex — the wire shape is an OpenApiSpex schema
OpenApiSpex.schema(%{
  title: "Money", type: :object,
  properties: %{amount: %OpenApiSpex.Schema{type: :number, format: :double},
                currency: ApiElixirWeb.<Api>.Schemas.Currency},
  required: [:amount, :currency]
})
```
::: end

> **Elixir.** The Ecto schema maps the same flattened columns as the other four backends (`total_amount` / `total_currency`, D-ONE-SCHEMA) and carries the value object as a virtual field, filled from those columns on every read and written back to them on every write by the generated `<App>.Platform.RepoRecords` module. A value object inside an `embedded_schema` part or a `shape: document` aggregate is part of that json value. Saga-state and projection rows map their value objects the same way ([D-ONE-SCHEMA](../decisions/D-ONE-SCHEMA.md)). The *wire* (a nested `{ amount, currency }` object) is the same on every backend.
>
> There is no `embedded_schema` for a composite VO; a VO carrying a `check` gets a *schemaless-changeset validator module* beside the owner (a `@types` map + `cast/3` + the invariant validators + `new/1`), and an unconstrained VO gets no module at all.

### Comparing value objects

Two value objects are equal when their fields are. `a == b` and `a.equals(b)` are the same comparison; `equals` is an intrinsic every value object has ([`../stdlib.md`](../stdlib.md#value-object-equality)).

```ddd
valueObject Berth { pier: string  position: int }
aggregate Ship is optimisticallyConcurrent, has crud {
  berth: Berth
  function isAt(pier: string, position: int): bool = berth.equals(Berth { pier: pier, position: position })
}
```

::: tabs backend
== node
```ts
public isAt(pier: string, position: number): boolean { return (this._berth.equals(new Berth(pier, position))); }
```
== dotnet
```csharp
public bool IsAt(string pier, int position) => (this.Berth == new Berth(pier, position));   // record equality
```
== java
```java
public boolean isAt(String pier, int position) {
    return (Objects.equals(this.berth, new Berth(pier, position)));
}
```
== python
```python
def is_at(self, pier: str, position: int) -> bool:
    return (self._berth == Berth(pier, position))
```
== elixir
```elixir
def is_at(%Api.C.Ship{} = ship, pier, position) do
  Api.ValueObject.equal?(ship.berth, %{pier: pier, position: position})
end
```
::: end

A `ui` expression compares by fields too. On the JavaScript frontends a value object is the plain JSON the wire delivered, so `===` would compare references; the comparison renders through a `valueEquals` helper emitted into the file that uses it (Flutter: `lib/value_equals.dart`). Feliz renders F# structural `=` and HEEx Elixir's `==`. A comparison with `null` is a presence test on every frontend.

```ddd
component Split(a: Berth, b: Berth) { body: Text { a == b ? "same" : "split" } }
```

```tsx
// web/src/components/Split.tsx
<p className="text-sm leading-relaxed">{(valueEquals(a, b) ? "same" : "split")}</p>
```

## `entity` parts & `contains`

An `entity` part is a child entity with its own identity that has no independent existence — it lives only as a member of its aggregate. You declare the part inline, then bind it with `contains <name>: <Part>[]` (collection), `<Part>` (single), or `<Part>?` (optional); a plain field typed with the part (`lines: Line[]`) is the same containment with the keyword inferred. Each part has an implicit `id: <Part> id` and a reference to its parent; you declare neither. The reference back is `parentId`, so a part declares no field, derived field or containment of that name (`loom.member-name-collision`). A containment carries only a name, `[]` and `?` — the value-property modifiers (`provenanced`, an access modifier, `= default`, `sensitive(...)`, `check`) are rejected on it (`loom.entity-field-modifier`), and `[]?` is rejected because an empty collection already encodes absence (`loom.entity-field-optional-collection`). The part gets its own child table keyed back to the parent via a `<parent>_id` foreign key with `ON DELETE CASCADE` and an index. A part may carry its own `Property` / `check` / `invariant` / `derived` / `function` / nested `contains`; a part declared in one aggregate cannot be contained by another (`loom.cross-aggregate-entity-part`). Nesting must form a TREE: two parts that contain each other (directly or through a longer chain) describe a graph with no bottom, which can be neither hydrated nor persisted, so the cycle is refused at the `contains` clause that closes it and the loop is named (`loom.containment-cycle`, `X → Y → X`). Use `<Aggregate> id` for a reference where ownership is not what you mean.

One part type may be contained more than once, in the root, inside other parts, or both (`contains quote: Quote?  contains spare: Quote?`), and each clause holds its own parts. The part still has one table: a row has a key column for each entity that contains the part, of which one is set, and where one entity contains it twice a column `contained_as` with the clause's name. Renaming such a clause is therefore a change of stored data ([migrations](../migrations.md#a-contains-clause-that-changes--loommigration-contained-rows)). A frozen backend refuses it in an aggregate stored as tables, and in every shape where the part is both in the root and inside another part (`loom.target-frozen-unsupported`).

A part list has an order: it reads in the order its parts were added, on node and however the aggregate is stored, nested lists included. No position is stored: a part table is read by the parts' ids, and the app makes every one of them, as a UUIDv7 that increases within one process, also within a millisecond. Across several instances of an app the order follows their clocks.

A body that writes a sorted list back is therefore refused (`loom.containment-order-lost`): `lines := lines.sortBy(l => l.sku)`, also with a filter around it, and `lines := [b, a]`, where a part the list already holds stands behind another element. Not checked: new parts bound by `let` and listed in another order than they were made in, and an order that comes out of a function. Tables lose such an order, while the `embedded` and `document` shapes keep it. Sort the list where it is read. For an order the user picks, give the part a field such as `rank` and sort by that.

A single containment without `?` holds a part from the moment the object exists, so every create of the aggregate, and every literal of a part, must set it. One that something sets later, such as `shipment` set by an operation `ship`, is written `Shipment?` (`loom.containment-required-unset`).

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    reference: string

    entity Line {
      sku: string
      qty: int check qty > 0
    }

    contains lines: Line[]
  }
}
```

`Line` becomes its own table; `qty > 0` becomes a domain invariant on the `Line`'s constructor; the collection is owned (cascade-deleted with the parent).

::: tabs backend
== node
```ts
// <context>/schema.ts — child table, FK to parent, cascade + index
export const lines = ordersSchema.table("lines", {
  id: uuid("id").primaryKey(),
  parentId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  sku: text("sku").notNull(),
  qty: integer("qty").notNull(),
}, (table) => ({
  lineOrderIdIdx: index("lines_order_id_idx").on(table.parentId),
}));
```
```ts
// <context>/order.ts — the check lowers to an invariant on Line's ctor
private _assertInvariants(): void {
  if (!(this._qty > 0)) throw new DomainError("Invalid value");
}
// Order keeps an owned, read-only collection:
get lines(): readonly Line[] { return this._lines; }
```
== dotnet
```csharp
// <Context>/Domain/Orders/Line.cs — own entity, parent id, check → AssertInvariants
public sealed class Line
{
    public LineId Id { get; private set; }
    public OrderId ParentId { get; private set; }
    public string Sku { get; private set; } = default!;
    public int Qty { get; private set; } = default!;
    private void AssertInvariants()
    {
        if (!(this.Qty > 0)) throw new DomainException("Invalid value");
    }
}
```
```csharp
// <Context>/Domain/Orders/Order.cs — owned collection, exposed read-only
private readonly List<Line> _lines = new();
public IReadOnlyList<Line> Lines => _lines.AsReadOnly();
```
== java
```java
// orders/domain/Order.java — owned, eagerly-loaded, orphan-removed
@OneToMany(cascade = CascadeType.ALL, orphanRemoval = true, fetch = FetchType.EAGER)
@JoinColumn(name = "order_id", nullable = false)
List<Line> lines = new ArrayList<>();
```
== python
```python
# app/<context>/domain.py — the check on Line's constructor
def _assert_invariants(self) -> None:
    if not (self._qty > 0):
        raise DomainError("Invalid value")
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex
has_many :lines, ApiElixir.Orders.Line, foreign_key: :order_id, on_replace: :delete

# lib/api_elixir/orders/line.ex
@derive {Jason.Encoder, only: [:id, :sku, :qty]}
schema "lines" do
  field :sku, :string
  field :qty, :integer
  belongs_to :order, ApiElixir.Orders.Order, foreign_key: :order_id, type: :binary_id
end
```
::: end

On Elixir the part's `Line.changeset/2` casts `[:sku, :qty]` and adds a `validate_change(:qty, …)` for the check (`field.min`, 1), so the part-level rule is enforced on every backend.

The generated SQL makes the parent/child shape explicit (node migration shown; the same DDL is rendered for every backend):

```sql
CREATE TABLE "orders"."lines" (
  "id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "sku" TEXT NOT NULL,
  "qty" INTEGER NOT NULL,
  PRIMARY KEY ("id"),
  FOREIGN KEY ("order_id") REFERENCES "orders"."orders" ON DELETE CASCADE
);
CREATE INDEX "lines_order_id_idx" ON "orders"."lines" ("order_id");
```

> Cross-*aggregate* links are **not** containment — they are `X id` reference fields (`productId: Product id`), enforced by `loom.bare-aggregate-in-type` (*References across aggregate boundaries need an id link — write 'Customer id' (or 'Customer id[]' for many-to-many)*). See [Type system](04-type-system.md) for `X id` and `X id[]` reference collections. A reference does not own its target: a part lives and dies with its aggregate, the target of an `X id[]` outlives it.

## Constructing values and aggregates

| You declared a… | Construct it with |
|---|---|
| `valueObject` or `entity` part | a brace literal, `Price { amount: 1, currency: "USD" }` — the braces are the whole value |
| `aggregate` | the `create` factory, `Order.create(…)` — an aggregate has identity and invariants, so construction runs `create` |

`Order { … }` on an aggregate in an expression is an error that points at `Order.create(…)`. A `seed` row is the exception: it is data, written as a record literal ([Seeds](23-domain-services-and-seeds.md)).

`create` takes named arguments, or positional ones against a declared `create(a, b)` signature ([`create` / `destroy`](06-behavior-and-statements.md#create--destroy--lifecycle-actions)). Its arguments are the create input, so a server-owned field such as a `protected` one is refused (`loom.create-server-field`), and a list that fits no input record is `loom.create-args`.

```ddd
valueObject Price { amount: int  currency: string }
aggregate Order is optimisticallyConcurrent {
  customer: string
  total: Price
  create(customer: string, total: Price) { }
  test "build them" {
    let m = Price { amount: 5, currency: "USD" }        // brace literal
    let o = Order.create(customer: "c1", total: m)      // by name
    let p = Order.create("c1", m)                       // by position
    expect(o.customer).toBe(p.customer)
  }
}
```

```ts
// <context>/order.test.ts — both spellings build the factory's one input record
const m = new Price(5, "USD");
const o = Order.create({ customer: "c1", total: m });
const p = Order.create({ customer: "c1", total: m });
```

## `event`

An `event` is a flat record of named fields (`Property` only — no body, no methods) that an aggregate raises with `emit` inside an operation. It emits as a typed event record; the per-context union (`DomainEvent` / `IDomainEvent`) collects every event so the repository can drain and dispatch them.

```ddd
context Orders {
  event OrderPlaced {
    orderId: string
    total: decimal
  }
}
```

::: tabs backend
== node
```ts
// <context>/events.ts — interface + a "type" tag + the context union
export interface OrderPlaced {
  readonly type: "OrderPlaced";
  readonly orderId: string;
  readonly total: number;
}
export type DomainEvent = OrderPlaced;
```
== dotnet
```csharp
// <Context>/Domain/Events/OrderPlaced.cs — record implementing the marker interface
public sealed record OrderPlaced(string OrderId, decimal Total) : IDomainEvent;
```
== java
```java
// <context>/domain/OrderPlaced.java
@org.jmolecules.event.annotation.DomainEvent
public record OrderPlaced(String orderId, BigDecimal total) implements DomainEvent {}
```
== python
```python
# app/kernel/events.py — frozen dataclass with a class-level type tag
class OrderPlaced:
    type: ClassVar[str] = "OrderPlaced"
    order_id: str
    total: float

DomainEvent = OrderPlaced
```
== elixir
```elixir
# lib/api_elixir/orders/events/order_placed.ex
defmodule ApiElixir.Orders.Events.OrderPlaced do
  defstruct [:order_id, :total]
  @type t :: %__MODULE__{order_id: String.t(), total: Decimal.t()}
end
```
::: end

Raising one (`emit OrderPlaced { … }`) and the `apply(e: OrderPlaced) { … }` folding pass are covered in [Behavior & statements](06-behavior-and-statements.md); transporting one across deployables is [`channel`](14-apis-storage-resources-channels.md#channel--channelsource).

On an event a log holds (one an event-sourced aggregate or workflow applies), a field may declare a constant default: `channel: string = "legacy"`. A stored payload lacking the field reads it. Changes to such an event are checked by the migration chain — [A stored event changes only compatibly](../migrations.md#a-stored-event-changes-only-compatibly--loommigration-stored-event).

Events have no versions and no upcasters. For an incompatible change to a logged event, declare a new event name and keep the old one declared while the log holds it.

An event header takes `is` items only (a macro there is `loom.macro-word-mismatch`). In a tenant system an event carries a tenant only when it is `tenantOwned` (`event OrderPlaced is tenantOwned { … }`, or any event of a `has multitenancy` context); every other event is shared ([`../tenancy.md`](../tenancy.md#an-events-tenant-and-shared-data)).

## Event-sourced aggregates — `persistedAs: eventLog`

An aggregate with `persistedAs: eventLog` in its header keeps an append-only event stream, and its state is a fold of that stream. It is bound through a `resource` of `kind: eventLog` (`loom.resource-binding-missing` otherwise). Every backend implements it.

- **Command bodies decide and emit.** `operation`, `create` and `destroy` bodies run `precondition`s and `emit` events, and do not assign to `this`.
- **Appliers fold.** Each `apply(e: <Event>) { … }` puts one event type into state: assignments, collection mutations, `let` and `if` only. Every emitted event needs an applier ([`apply`](06-behavior-and-statements.md#applye-event--the-event-sourcing-fold)).
- **`emit` records and folds**, so the in-memory aggregate is consistent for the command's response.
- **Construction is a creation event.** The `create` body runs against an empty instance and emits; the POST body is the `create` parameters. There is at most one `create`. An aggregate with none has no create route.

```ddd
context Banking {
  event Opened { account: Account id, owner: string }
  event Deposited { account: Account id, amount: int }

  aggregate Account persistedAs: eventLog {
    owner: string
    balance: int
    create open(owner: string) { emit Opened { account: id, owner: owner } }
    operation deposit(amount: int) {
      precondition amount > 0
      emit Deposited { account: id, amount: amount }
    }
    apply(e: Opened) { owner := e.owner  balance := 0 }
    apply(e: Deposited) { balance := balance + e.amount }
  }
}
```

The stream is also the concurrency control. A loaded handle remembers the version it was folded to, and its save appends the versions after that one. If another append landed in between, the save collides on the `(stream_type, stream_id, version)` key and answers **409**, so a decision taken on a stale fold is never kept ([RS-41](../conformance-semantics.md)). `is optimisticallyConcurrent` is therefore refused on an event-sourced aggregate (`loom.target-unsupported`). One handle changed twice does not conflict with itself; two handles on one row do:

```ddd
command WithdrawTwice { a: Account id, amount: int }
commandHandler WithdrawTwice(cmd: WithdrawTwice) {
  let first = Account.get(cmd.a)
  let second = Account.get(cmd.a)
  first.deposit(cmd.amount)
  second.deposit(cmd.amount)     // stale fold → 409, neither deposit kept
}
```

```ts
// node — AccountRepository.save (excerpt); each context has one <context>_events table
let version = account._streamVersion;                 // the version this handle folded
const rows = pending.map((event) => ({ streamType: "Account", streamId: account.id as string,
  version: ++version, type: event.type, data: eventToData(event) }));
try { await this.db.insert(schema.bankingEvents).values(rows); }
catch (err) { if (/* 23505 */) throw new ConcurrencyError("Account", account.id as string); throw err; }
account._streamVersion = version;
```

## `enum`

An `enum` is a closed set of bare-identifier values, referenced bare in expressions and defaults (`status := Confirmed`). It emits as a native enum on every backend and as a **`TEXT` column** for the DB layer on every backend (`mapTypeToColumn` maps `enum → text`; node keeps the literal union via `text(col, { enum: … })`, .NET via `HasConversion<string>()`, java via `@Enumerated(STRING)`, Ecto via `Ecto.Enum`) — members re-quoted into string literals (the source `US` arrives at the compiler as the 2-char string `US`; see [Lexical structure](01-lexical-structure.md) §Literals). Duplicate members are `loom.duplicate-enum-value`; an enum may not share a name with another type of its context (`loom.duplicate-context-type`) or with a root-level enum (`loom.enum-shadows-root`).

```ddd
context Orders {
  enum Region { EU, US, UK }
  aggregate Order is optimisticallyConcurrent {
    region: Region
  }
}
```

::: tabs backend
== node
```ts
// <context>/value-objects.ts — const object + literal-union type
export const Region = { EU: "EU", US: "US", UK: "UK" } as const;
export type Region = "EU" | "US" | "UK";
```
```ts
// <context>/schema.ts — bare members re-quoted into the column's value tuple
export const regionValues = ["EU", "US", "UK"] as const;
// …and the column itself, TEXT with the literal union kept on the TS side:
//   region: text("region", { enum: regionValues }).notNull(),
```
== dotnet
```csharp
// <Context>/Domain/Enums/Region.cs — a real CLR enum
public enum Region { EU, US, UK }
```
```csharp
// <Context>/Infrastructure/Configurations/OrderConfiguration.cs — stored as its string name
builder.Property(x => x.Region).HasConversion<string>().HasColumnName("region");
```
== java
```java
// <context>/domain/Region.java
public enum Region { EU, US, UK }
```
```java
// orders/domain/Order.java
@Enumerated(EnumType.STRING)
@Column(name = "region")
Region region;
```
== python
```python
# app/<context>/contracts.py
class Region(StrEnum):
    EU = "EU"
    US = "US"
    UK = "UK"
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex — an inline Ecto.Enum; members keep their case
field :region, Ecto.Enum, values: [:EU, :US, :UK]

# lib/api_elixir_web/<api>/schemas/region.ex
OpenApiSpex.schema(%{title: "Region", type: :string, enum: ["EU", "US", "UK"]})
```
::: end

Member names are kept verbatim on every backend (`US` on the wire everywhere; the shared DDL stores the column as `TEXT`).

A value that nothing can ever give a field is a warning, `loom.enum-value-never-set`: either an
operation is missing or the value is left over.

```ddd
enum OrderStatus { Draft, Placed, Cancelled }
aggregate Order is optimisticallyConcurrent {
  customer: string
  status: OrderStatus = Draft
  create(customer: string) { customer := customer }
  operation place() when status == Draft { status := Placed }
}
// loom.enum-value-never-set: No operation sets 'Order.status' to 'Cancelled', and callers cannot
// write the field. Add the operation, or remove the value.
```

It fires only where every write to the field is a literal value. A field on the create input or on
crud's `update`, one that a parameter or an `extern` body may write, one a macro wrote, and one of an
aggregate in an inheritance stay silent. So does a value that a default, a seed row, a migration
backfill, an emitted event or another field of the same enum uses.

### Bare values across two enums

A bare value is resolved from the **site's** expected type — a field or parameter default, a `:=` target, or either side of a comparison. Two enums may therefore share a member name, and each use picks the enum its site asks for. Where no site supplies a type, Loom refuses rather than guessing: `loom.ambiguous-enum-value`. Write the value qualified, or rename one member.

```ddd
context Billing {
  enum OrderStatus   { Draft, Confirmed }
  enum InvoiceStatus { Draft, Issued, Paid }
  aggregate Invoice is optimisticallyConcurrent, has crud {
    status: InvoiceStatus = Draft                       // OK — the field's type picks InvoiceStatus
    derived isDraft: bool = status == Draft             // OK — the comparison's left side picks it
    operation touch() { let x = Draft  label := "x" }   // refused — an untyped `let` supplies nothing
  }
}
```

```
error  loom.ambiguous-enum-value
bare enum value 'Draft' is declared by more than one enum in scope
('OrderStatus', 'InvoiceStatus'), and this use has no expected type to choose
between them. Write it qualified — 'OrderStatus.Draft' or 'InvoiceStatus.Draft'
— or rename one of the values.
```

Guessing here is not a cosmetic difference: a first-wins pick lowers to a comparison between two *different* enums, which `tsc` accepts (string-literal unions), `mypy` flags as a non-overlapping equality check, and `javac`/`csc` refuse to build — four answers from one mis-resolved IR node.

## Fields (`Property`)

A field is `name: Type [provenanced | sensitive(...) | access]* [= default] [check [name:] Expr] [mask unless Expr]` — the three flag-like modifiers parse in any order; the default, the check, and the mask stay after them, in that order. A `= default` value seeds the field when the client omits it; `check Expr` is a per-field validation predicate lowered to an invariant. (`provenanced` is covered in [`../provenance.md`](../provenance.md); `mask unless` — the read-side redaction gate — in [Auth](17-auth.md).)

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent, has crud {
    note: string = "pending"   // default
    reference: string          // required, no default
  }
}
```

The default surfaces in the input DTO (the field becomes optional, defaulting server-side) and as the value seeded when absent.

A constant default is also the column's database default, and it stays there permanently. A required field added to a table that has rows needs that default or a `migration` backfill ([Destructive changes](../migrations.md#destructive-changes--the---allow-destructive-gate)).

::: tabs backend
== node
```ts
// <api>/order.schemas.ts — default lands on the zod input schema
const CreateOrderRequest = z.object({
  reference: z.string(),
  note: z.string().default("pending"),
  // …
});
```
```ts
// <context>/order.ts — and the factory coalesces it
static create(input: { reference: string; note?: string; /* … */ }): Order {
  return new Order({ id: Ids.newOrderId(), reference: input.reference, note: input.note ?? "pending", /* … */ });
}
```
== dotnet
```csharp
// <Context>/Application/Orders/Requests/OrderRequests.cs — default on the record param
public sealed record CreateOrderRequest(
    [Required(AllowEmptyStrings = true)] string Reference,
    /* … */
    string Note = "pending");
// <Context>/Domain/Orders/Order.cs — Create(…, string? note = null) { e.Note = note ?? "pending"; }
```
== python
```python
# app/<api>/<segment>.py — pydantic default
class CreateOrderRequest(BaseModel):
    reference: str
    note: str = "pending"
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex — default on the Ecto field …
field :note, :string, default: "pending"
# lib/api_elixir/orders/order_changeset.ex — … and on the create changeset
|> put_default(:note, "pending")
```
::: end

The example above is a **constant** default, so it lands on the wire as a
serializer default (zod `.default(...)`, a C# record `= …`, a pydantic default, an
Ecto `default:`). An **ambient** default the client can't precompute — `now()` or
`currentUser.<claim>` — is instead applied **per-request in the create path**:
the field is wire-**optional** and the create handler coalesces the value
(`body.createdAt ?? now()`), because a serializer default is evaluated once at
module load and would freeze every row to the server's boot time. See
[Server-sourced defaults](../actions.md#server-sourced-defaults--applied-per-request-in-the-create-path).
A default that reads a **sibling field** (`total: int = qty * 2`) is rejected —
`loom.field-default-not-constant` (*a field default is evaluated where no instance
exists yet — notably the create-request wire schema*); write a `derived` instead.

A `check` on a field is exactly the inline form of a member `invariant` — both lower to the constructor guard shown under `contains` above (`qty: int check qty > 0` → `if (!(this._qty > 0)) throw …`). See [Invariants, derived & functions](07-invariants-derived-functions.md) for the full invariant surface.

### Field names a generated runtime reserves

A field name is any identifier, but a few collide with names a generated runtime
owns:

- **`__name__`-shaped names** (`__meta__`, `__struct__`, …) are refused on every
  backend — `loom.dunder-field-name`. Elixir refuses `__struct__` in a struct
  definition, Ecto defines `__meta__` on every schema, and pydantic does not treat
  a dunder annotation as a field at all.

Elixir reserved words (`end`, `after`, `fn`, `do`, …) are fine as field and
parameter names. The Elixir backend binds the local as `end_` and keeps the wire
key and column as `end`.

## Access modifiers

Every field carries an access modifier governing its role across three shapes: the **create** input, the **update** wire, and the **read** projection. It is one word in front of the field, on the field's own line (`internal note: string`; `loom.field-access-line`), as `private` stands in front of an operation. What says how the value is handled stays behind the type: `provenanced`, `unchecked`, `sensitive(…)`, the default, `check` and `mask unless`. `editable` (the default, no keyword) is full client read+write. The six explicit modifiers:

| Modifier | Read (response) | Create input | Update wire | Stored |
|---|---|---|---|---|
| `editable` *(default)* | ✓ | ✓ | ✓ | ✓ |
| `immutable` | ✓ | ✓ | ✗ (nothing changes it) | ✓ |
| `protected` | ✓ | ✗ | ✗ (an operation changes it) | ✓ |
| `stamped` | ✓ | ✗ | ✗ (a `stamp` rule sets it) | ✓ |
| `token` | ✓ | ✗ | ✗ (never a value the client sets) | ✓ |
| `internal` | ✗ (never via API) | ✗ | ✗ | ✓ (projections may read) |
| `secret` | ✗ (never disclosed) | ✓ | ✓ (write-only) | ✓ |

The synthetic `id` and the `rowVersion` of `is optimisticallyConcurrent` are `token`; a client echoes `rowVersion` back as the `If-Match` header of a write. A `token` field must be non-nullable (`loom.token-nullable`). An `X id` field is `editable` by default whatever the target's `id` is, and so is a `T id[]` reference collection. A `protected` or `internal` field gets its first value in the `create` factory ([below](#a-server-owned-field-must-have-a-value)); `secret` and `internal` are dropped from the read projection. The built-in capabilities use these modifiers: `timestamped` declares `createdAt` / `updatedAt` as `stamped`, `softDeletable` declares `isDeleted` as `internal` and `deletedAt` as `protected` ([Capabilities](11-capabilities-filters-stamps.md)). The three columns of the matrix are shared functions every backend reads: `forApiRead`, `forCreateInput` and `forUpdateInput` in `src/ir/enrich/wire-projection.ts`.

A `protected` or `stamped` field passed to `create` is refused (`loom.create-server-field`). A page that reads an `internal` or `secret` field of an api row validates, but the generated frontend does not type-check: the response type omits the field.

A value object's `secret` or `internal` field is left off the wire wherever the value object is served — responses, operation and query answers, payload records, history, projections and the published contract, where a `secret` member is `writeOnly`. `secret` stays part of create and update input. Where the field cannot be left off, the model is refused (`loom.mask-value-object-field`): an event that carries the value object, a workflow state field holding it, a call into another deployable's api that sends it, and an `internal` field on a value object a client supplies (a value object is replaced whole, so the client could neither send the field nor keep it). A frozen target serializes every field and refuses the model (`loom.target-frozen-unsupported`).

```ddd
valueObject Contact { city: string  secret phone: string }
aggregate Account is optimisticallyConcurrent, has crud { label: string  contact: Contact }
```

```ts
// account.wire.ts
contact: { city: root.contact.city }
```

### What `internal` and `secret` promise

| | `internal` | `secret` |
|---|---|---|
| The field itself | in no response | in no response |
| A value computed from it (a `derived`, a projection column, a handler's answer) | served like any other value, unless the field is `sensitive(…)` ([below](#a-value-computed-from-a-sensitive-field)) | refused (`loom.mask-flow`) unless it is written `exposed(…)` |
| A copy in another field, an event, a `resource`, a port or a `send` | allowed; a field that takes a `sensitive(…)` value declares [the same tag](#the-tag-follows-a-copied-value) | only into another `secret` field; otherwise `exposed(…)` |
| A read that filters by it | allowed | refused unless the predicate is written `exposed(…)`, since the answer tells whether a guess is right; a sort by it is always refused |
| `unique (…)` over it | allowed | allowed: a create that is refused for a taken value answers a guess, the one place a secret does so without `exposed(…)` |
| The lineage of a served `provenanced` field | refused | refused |
| `inspect`, and so log lines and exception text | shown | `<redacted>` |

`internal` says "not under its own name". `secret` says "never disclosed", so a comparison counts as well: `hash == guess` answers a guess, and so does comparing two value objects whole when one of their fields is `secret`. A rule may still compare one. Whether a call is refused, and with which declared error, may depend on a secret; the `params` of the refusal leave the value out.

```ddd
aggregate Invite is optimisticallyConcurrent, has crud {
  email: string
  secret tokenHash: string
  operation redeem(hash: string) { precondition tokenHash == hash }
  unique (tokenHash)
}
criterion Holding(hash: string) of Invite = exposed(tokenHash == hash)
query ByToken { hash: string }
queryHandler ByToken(q: ByToken): string {
  let found = Invite.find(Holding(q.hash))
  return found == null ? "none" : found.email
}
```

```ts
// invite.ts, invite.repository.ts
get inspect(): string { return "Invite(" + /* … */ "tokenHash: " + "<redacted>" + /* … */ ")"; }
const holdingCriterion = (hash: string) => eq(schema.invites.tokenHash, hash);
```

The two modifiers hold on every field that is stored, wherever it is declared:

| Declared on | What leaves the field out |
|---|---|
| an aggregate, an entity part, a value object | every response |
| an event | the event stream, a dead letter's `payload`, a pushed frame. The stored event, the outbox row and the parked row keep it, so a fold, a reaction, a replay and a `retry` still read it |
| a folded projection | its list and by-key reads, and a handler that answers its rows |
| a workflow's state | its instance reads, and a handler that answers an instance |

A channel bound to a broker may carry an `internal` event field to the system's other deployables, which do not serve it either. A `secret` one is refused there, unless every `emit` writes it as `exposed(…)` (`loom.field-mask-event-broker`): the message is published in clear.

Where the modifier could not hold it is refused (`loom.mask-row-field`): on the key a projection or a workflow is read by, on a column a query-time projection computes, and on a field of a `payload`, `command`, `query`, `response` or `error` record. The frozen backends serve every field of an event, a projection and a workflow, and refuse a model that hides one (`loom.target-frozen-unsupported`).

Accept a filter only where a guess is hopeless: the hash of a long random token, never a four-digit code. For the same reason, a short secret must not be `unique`. For a read by key, `exposed(…)` goes around the key's value: `Invite.findBy(tokenHash: exposed(hash))`. Each `exposed(…)` warns on every build (`loom.mask-exposed`). A served `derived` over a secret is refused where a masked one would be redacted, because no caller could ever see it; make it a `function` when only the model needs it.

### `unchecked` — a reference stored as given

`X id unchecked` (also `X id? unchecked`, `X id[] unchecked`) on a field of an
aggregate, an entity part or a value object opts the reference out of the guarantees a checked `X id`
carries: the save runs no existence probe and the database holds no foreign
key, so the row it names may be missing or deleted afterwards. The wire type is
unchanged.

```ddd
aggregate Order is optimisticallyConcurrent, has crud {
  product: Catalog.Product id            // checked: 422 if missing, blocks the delete (409)
  legacy:  Catalog.Product id unchecked  // stored as given: no probe, no FK
}
```

On a value object's field it holds wherever the value object is stored:

```ddd
valueObject Origin { order: Legacy.Order id unchecked  line: int }
```

```sql
"origin_order_id" UUID NOT NULL,   -- on each table that stores an Origin: no FOREIGN KEY
```

The word belongs to the field, not to its type: a declared
`create(legacy: Catalog.Product id)` names the field without it.

A same-context `unchecked` is a warning (`loom.unchecked-same-context`);
`unchecked` on anything but an `X id` field is an error
(`loom.unchecked-position`); a frozen target refuses it
(`loom.target-frozen-unsupported`).

### `immutable` — given once

An `immutable` field gets its value when the aggregate or the part is made, and nothing changes it
afterwards. Its `create` may set it, by a parameter or in the body.
Every later assignment is an error (`loom.assign-to-immutable`): in an operation, `internal` and
`private` ones included, in an operation of a part, through a path (`line.sku := s`), by `+=` or
`-=`, and in an `apply` of an event an operation raises. An `immutable`
field without a value stays without one. A `stamp` sets a `stamped` field, never this one.

```ddd
aggregate Order {
  immutable number: string
  status: OrderStatus = Draft
  create(number: string) { number := number }
  operation submit() when status == Draft { status := Submitted }
  operation renumber(n: string) { number := n }     // error: loom.assign-to-immutable
}
```

```ts
// generated (node), order.ts: only the factory writes `number`
public submit(): void {
  if (!(this._status === OrderStatus.Draft)) throw new DisallowedError(/* … */);
  this._status = OrderStatus.Submitted;
}
```

An `extern` body is hand-written code, which the compiler does not read: keep the rule there
yourself.

In a workflow the word means the same: its `create` sets the field, and an `on` that assigns it is
an error. A projection has no `create`, and any event may be the first one it folds, so the word is
refused there (`loom.projection-immutable-field`).

```ddd
workflow Shipping {
  order: Order id
  immutable code: string
  create(e: Opened) by e.order { order := e.order  code := e.code }
  on(e: Recoded) by e.order { code := e.code }      // error: loom.assign-to-immutable
}
projection OrderCodes key: order {
  order: Order id
  immutable code: string                            // error: loom.projection-immutable-field
  on(e: Opened) { code := e.code }
}
```

### `protected` and `stamped` — who changes a field

Clients read both and send neither. The word says who changes the field instead:

| Word | Who changes it |
|---|---|
| `protected` | an operation or a `create` that assigns it by name |
| `stamped` | a [`stamp` rule](11-capabilities-filters-stamps.md#stamp-oncreateonupdate-----lifecycle-assignments), and nothing else |

```ddd
aggregate Claim is optimisticallyConcurrent, has crud {
  description: string
  protected status: ClaimStatus = UnderReview
  stamped filedAt: datetime
  stamp onCreate { filedAt := now() }
  operation approve() requires currentUser.permissions.contains(permissions.claimsApprove) when status == UnderReview {
    status := Approved
  }
}
```

```ts
// generated (node), claim.ts: `status` and `filedAt` are on no request
public approve(): void {
  if (!(this._status === ClaimStatus.UnderReview)) throw new DisallowedError(/* … */);
  this._status = ClaimStatus.Approved;
}
public update(description: string): void {
  this._description = description;
}
static create(input: { description: string }): Claim { /* status: ClaimStatus.UnderReview, filedAt: now */ }
```

`has crud` leaves both out of `create` and `update`. A `create` parameter of that name
(`loom.create-param-not-a-field`), `patch(status)` (`loom.operation-patch`) and
`Claim.create(status: …)` (`loom.create-server-field`) are errors. A history lists a change of a
`protected` field and leaves a `stamped` one out, since every save moves it.

The word and the rule go together:

- A `stamp` sets a `stamped` or an `internal` field, or a `token`. Any other target is
  `loom.stamp-target-not-stamped`, judged on each aggregate a context's or a capability's stamp
  lands on. A stamp that names no stored field is `loom.stamp-field-missing`.
- An operation, a `create` or another body that assigns a `stamped` field is
  `loom.assign-to-stamped`. A deadline set at creation and moved by an operation is `protected`:
  set it in the body of the `create`.
- A `stamped` field that no rule sets at creation is `loom.stamped-without-stamp`; one stamped
  `onUpdate` only may be optional instead. The first value is not computed from the field itself: a
  counter is `stamp onCreate { edits := 0 }  stamp onUpdate { edits := edits + 1 }`.
- A `protected` field stands on an aggregate, a part of one or a capability
  (`loom.protected-field-place`). A value object or a command is built whole, also by a client.
- A seed row names neither (`loom.seed-server-field`); a `raw` row may.
- A `stamped` field takes no default (`loom.stamped-field-default`), and stands on an aggregate or a
  capability only (`loom.stamped-field-place`). On an event-sourced aggregate `apply` sets every
  field.

A plain field that a gated operation moves stays on the generic `update`:

```ddd
aggregate Claim has crud {
  status: ClaimStatus = UnderReview
  operation approve() requires currentUser.permissions.contains(permissions.claimsApprove) { status := Approved }
}
```

`POST /claims/{id}/update {"status":"Approved"}` then sets the field at whatever gate the *update*
carries, skipping the one on `approve()`. The warning `loom.update-gate-suggestion` names the field
and the operation, and `protected status` is the answer. It fires for any gate on the operation —
`requires`, a `when` state gate, or a `precondition` reading the field and no parameter, also through
a `function` or a `derived` of the aggregate. A field that only the generic update writes never fires
it, nor does a `precondition` over other fields or one that compares the field with a parameter.
`has crud(requires: <Policy>)` does not close the bypass: that gate is the same on create, update and
destroy, and the update still writes every field.

```ddd
context Orders {
  enum Status { Open, Closed }
  aggregate Order is optimisticallyConcurrent has crud {
    reference: string                  // editable (default)
    immutable slug: string             // set once at creation
    protected reviews: int = 0         // an operation changes it; clients only read
    stamped createdAt: datetime        // the stamp below sets it; clients only read
    token revision: int = 0            // server-owned; on reads only
    secret couponCode: string          // accepted on write; never sent back
    internal internalScore: int = 0    // hidden from clients
    status: Status = Open
    stamp onCreate { createdAt := now() }
    operation review() { reviews += 1 }
  }
}
```

The **create input** drops `protected` / `stamped` / `token` / `internal` (`reviews`, `createdAt`, `revision`, `internalScore`) but keeps `secret` and `immutable` (`couponCode`, `slug`):

::: tabs backend
== node
```ts
// <context>/order.ts — the server gives the rest their first value
static create(input: { reference: string; slug: string; couponCode: string; status?: Status }): Order {
  return new Order({
    id: Ids.newOrderId(),
    reference: input.reference,
    slug: input.slug,
    reviews: 0,                   // protected int → 0
    createdAt: new Date(),        // the stamp
    revision: 0,                  // token int → 0
    couponCode: input.couponCode,
    internalScore: 0,             // internal int → 0
    status: input.status ?? Status.Open,
    rowVersion: 1,
  });
}
```
== dotnet
```csharp
public static Order Create(string reference, string slug, string couponCode, Status? status = null)
// CreateOrderRequest carries Reference, Slug, CouponCode, Status
```
== java
```java
public record CreateOrderRequest(@NotNull @NoNulChar String reference, @NotNull @NoNulChar String slug,
    @NotNull @NoNulChar String couponCode, Status status) { }
```
== python
```python
class CreateOrderRequest(BaseModel):
    reference: WireStr
    slug: WireStr          # immutable: set on create
    couponCode: WireStr    # secret: accepted on input
    status: Status = Status.Open
```
== elixir
```elixir
# lib/api/orders/order_changeset.ex — the update casts only the editable set
@update_fields [:reference, :coupon_code, :status]
```
::: end

The **read projection** drops `secret` and `internal` (`couponCode`, `internalScore`) and keeps `protected` / `stamped` / `token` / `immutable`:

::: tabs backend
== node
```ts
// <context>/order.wire.ts
return wire({ id: order.id as string, reference: order.reference, slug: order.slug,
  reviews: order.reviews, createdAt: (order.createdAt as Date).toISOString().replace(/\.000Z$/, "Z"),
  revision: order.revision, status: order.status as string, rowVersion: order.rowVersion });
```
== dotnet
```csharp
public sealed record OrderResponse([property: Required] Guid Id, /* Reference, Slug, Reviews, CreatedAt, */
    [property: Required] int Revision, [property: Required] Status Status, [property: Required] int RowVersion);
```
== java
```java
public record OrderResponse(UUID id, String reference, String slug, int reviews, String createdAt, int revision, Status status, int rowVersion) { /* from(Order) */ }
```
== python
```python
class OrderResponse(BaseModel):
    id: str
    reference: str
    slug: str
    reviews: Int32
    createdAt: str
    revision: Int32
    status: Status
    rowVersion: Int32
```
== elixir
```elixir
# lib/api_web/a/order_controller.ex — serialize/1 lists the wire fields
%{"id" => record.id, "reference" => record.reference, "slug" => record.slug,
  "reviews" => record.reviews, "createdAt" => record.created_at, "revision" => record.revision, # … status, rowVersion
}
```
::: end

### A server-owned field must have a value

`protected` / `internal` / `token` take a field off the create input, so the model has to say its first value. (A `stamped` field has its rule. The built-in token `rowVersion` starts at 1; a `token` you declare is a field like any other, and nothing counts it up by itself.) There are three ways:

| Write | A new row holds |
|---|---|
| a default: `protected hits: int = 0` | the default |
| the body of the `create`: `create(title: string) { hits := 0 }` | the assigned value |
| an optional type: `protected closedAt: datetime?` | `null` |

An `internal` field may also take a `stamp onCreate`. A list needs none of these: it starts empty.

```ddd
aggregate Ticket is optimisticallyConcurrent {
  title: string
  protected openedAt: datetime = now()
  protected hits: int = 0
  protected labels: string[]         // a list starts empty
  create(title: string) { }
}
```

```java
// Java — Ticket.create(...)
ticket.openedAt = java.time.Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
ticket.hits = 0;
```

A field with no first value is refused as `loom.unconstructible-server-field`, whatever its type:

```ddd
context Billing {
  aggregate Invoice is optimisticallyConcurrent, has crud {
    reference: string
    protected total: money    // refused — nothing says its first value
  }
}
```

```
loom.unconstructible-server-field: aggregate 'Invoice' cannot be created: field 'total' is 'protected',
so it is not on the create input, and nothing in the model says its first value. Give it a default
('protected total: … = <expr>'), set it in the body of the 'create' ('total := …'), or make it optional
('protected total: …?'). If a rule sets it, declare it 'stamped' with its 'stamp onCreate'.
```

How a record is stored does not change this rule. It holds for [the state of a workflow](13-workflows.md#a-state-field-must-have-a-first-value) and for every field of [an event-sourced aggregate](06-behavior-and-statements.md#applye-event--the-event-sourcing-fold), which have no create input at all. A folded projection has its own rule: a fresh row starts at [its type's zero](10-repositories-and-queries.md#folded--key--one-event).

## `unique (…)` — the set-level invariant

`unique (a, b)` declares a natural key: no two rows may share the listed tuple. It cannot run in the per-instance `_assertInvariants` floor, so the compiler **derives** its enforcement — a DB unique index (partial under `softDeletable`; led by `tenant_id` under `tenantOwned`, so the key is unique inside each tenant, unless it says `ignoring tenantOwned` — `loom.unique-ignoring-invalid` elsewhere) plus a per-backend `23505 unique_violation → 409 Conflict` mapping. Columns are bare field names resolved against the aggregate (`loom.unique-unknown-field`, with a did-you-mean list; `loom.unique-duplicate-column`; a collection or value-object column is rejected — `loom.unique-collection-field` / `loom.unique-valueobject-field`); an event-sourced aggregate has no single table to constrain (`loom.unique-on-event-sourced`).

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    reference: string
    unique (reference)
  }
}
```

```sql
CREATE UNIQUE INDEX "orders_reference_uq" ON "orders"."orders" ("reference");
```

::: tabs backend
== node
```ts
// host/app.ts — the app-level error boundary
if (err && typeof err === "object" && (((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "23505")) {
  recordDomainFault("disallowed");
  return problem(409, "Conflict", "A record with these values already exists.");
}
```
== dotnet
```csharp
// Api/DomainExceptionFilter.cs
if (context.Exception is Npgsql.PostgresException { SqlState: "23505" }
    || (context.Exception is Microsoft.EntityFrameworkCore.DbUpdateException due
        && due.InnerException is Npgsql.PostgresException { SqlState: "23505" }))
{
    context.Result = Problem(context, 409, "Conflict", "A resource with these values already exists.", traceId);
    context.ExceptionHandled = true;
    return;
}
```
== java
```java
// api/ApiExceptionAdvice.java — DataIntegrityViolationException, discriminated by SQLState
if ("23503".equals(sqlState(e))) { /* still referenced → 409 */ }
return respond(problem(409, "Conflict", "A resource with these values already exists.", request), 409);
```
== python
```python
# app/platform/http/problem.py
@app.exception_handler(IntegrityError)
async def _integrity(request: Request, err: IntegrityError) -> JSONResponse:
    sqlstate = getattr(getattr(err, "orig", None), "sqlstate", None)
    if sqlstate == "23505":
        return problem(request, 409, "Conflict", "A resource with these values already exists.")
```
== elixir
```elixir
# lib/api_elixir/orders/order_changeset.ex — Ecto names the index so the
# constraint error lands on the changeset (→ 409 via ProblemDetails)
|> unique_constraint(:reference, name: "orders_reference_uq")
```
::: end

A **performance** index (non-unique) is not a domain fact — it lives on the storage binding as `resource … { index: [Order.reference, Line.(sku, qty)] }` ([APIs, storage & resources](14-apis-storage-resources-channels.md#resource)); the compiler suggests one when a `find … where` filters on an un-indexed column (`loom.index-suggestion`).

## `sensitive(...)`

`sensitive(tag1, tag2, …)` tags a field with one or more data-category classifications. Tags are bare identifiers, opaque to the compiler — `pii`, `phi`, `cred`, `audit` are conventional but any identifier that is not a Loom keyword is accepted. The downstream effect today: the field is **redacted in the aggregate's `inspect` / `ToString()` debug form** (so it never lands in logs, exceptions, or debugger watches). A `mask unless` and a `secret` field are redacted there too. On node, a `--trace` line that reports a written value prints `<redacted>` for each of the three, and for a value object or part that holds one. It is orthogonal to access — combine it with `secret` for a field that is both write-only and log-redacted.

The clause does not say whose data the field is. A disclosure entry names the row, the fields served and the reader ([`observe onDisclose`](11-capabilities-filters-stamps.md#observe-onread--ondisclose--what-an-answer-serves)); on a contained part the row is its aggregate's, on an event the aggregate that raised it. `of` after the tags is a syntax error (`loom.removed-sensitive-of`).

Each tag is a category the field's subdomain declares in its `sensitivity { … }` catalogue (`loom.sensitive-tag-unknown`), and a tagged field a read serves also says who reads it — `mask unless`, `internal` or `secret` (`loom.sensitive-served-unmasked`; [Auth](17-auth.md#sensitive--field-tagging)). The tags belong to the field, not to its type: an expression that reads the field has the field's plain type, and a field that stores the value [declares the tag again](#the-tag-follows-a-copied-value).

```ddd
subdomain Sales {
  sensitivity { pii }
  context Orders {
    aggregate Order is optimisticallyConcurrent {
      reference: string
      secret email: string sensitive(pii)
    }
  }
}
```

The generated `inspect` renders `email` as `<redacted>` while other fields show their value:

::: tabs backend
== node
```ts
// <context>/order.ts (excerpt of the inspect getter)
get inspect(): string {
  return `Order(id: ${this._id}, reference: '${this._reference}', email: <redacted>, …)`;
}
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs (excerpt of the Inspect string)
public string Inspect => "Order(" + "id: " + this.Id.ToString() + ", "
    + "reference: " + "'" + this.Reference + "'" + ", "
    + "email: " + "<redacted>" + ", " + /* … */ + ")";
public override string ToString() => Inspect;
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex — an Inspect protocol impl on the schema struct
defimpl Inspect, for: ApiElixir.Orders.Order do
  def inspect(record, _opts) do
    string("Order(" <> "id: " <> to_string(record.id) <> ", "
      <> "reference: " <> "'" <> record.reference <> "'" <> ", "
      <> "email: " <> "<redacted>" <> ", " <> # …
  end
end
```
::: end

### A value computed from a sensitive field

A computed value follows the sensitivity of what it reads. A tagged field with `mask unless` passes its mask on. An `internal` one protects itself by not being served, so a served value computed from it needs a protection of its own, or it is refused (`loom.sensitive-served-unmasked`):

```ddd
aggregate Patient is optimisticallyConcurrent {
  name: string
  internal ssn: string sensitive(pii)
  derived last4: string = ssn.substring(5, 4)      // refused: a read serves it
}
```

Either way out works:

```ddd
aggregate Patient is optimisticallyConcurrent {
  name: string
  ssn: string sensitive(pii) mask unless currentUser.role == medic
  derived last4: string = ssn.substring(5, 4)      // masked like `ssn`
}
aggregate Donor is optimisticallyConcurrent {
  name: string
  internal ssn: string sensitive(pii)
  function last4(): string = ssn.substring(5, 4)   // no read serves a function
}
```

```ts
// patient.wire.ts
last4: currentUser !== null && (currentUser.role === "medic") ? patient.last4 : null,
```

The rule covers a `derived` and what a handler, workflow or operation answers. A comparison counts, since `ssn == guess` answers a guess. A filter may compare the field. `exposed(…)` accepts one exit and warns on every build.

### The tag follows a copied value

A field that takes a tagged value, or one computed from it, declares the same tag, or the copy is refused (`loom.sensitive-copy-untagged`). The message names the tag to add:

```ddd
aggregate Patient is optimisticallyConcurrent {
  name: string
  internal ssn: string sensitive(pii)
  internal note: string? sensitive(pii)            // without the tag, `file` is refused
  operation file() { note := `SSN {ssn}` }
}
```

| | |
|---|---|
| Which fields | those of an aggregate, a part, an event and workflow state, and a projection's columns. A value object's tagged field keeps the tag wherever the value object goes |
| What carries the value | a `let`, a function, a domain service, an operation, and the fields of a command into the body that handles it, in another context too |
| Another kind of tag | does not count: a `pii` value needs `pii`. A field with values of two kinds declares both |
| What leaves the app (a `resource`, a port, a call to another api) | not refused |
| What a client sends | carries a tag only where the command's field declares one |

Only what is written counts. A comparison and a choice between two values are computed from the field; a write that merely stands under a test of it is not, and neither is what stands beside it in a row found by it:

```ddd
matches := ssn == given                            // `matches` needs `sensitive(pii)`: it answers the comparison
kind := ssn == "" ? 0 : 1                          // so does `kind`: the value is chosen by the field
if ssn == given { status := Verified }             // `status` does not: `Verified` is not computed from it
```

The answer of a search is computed from what it searches by. A `count`, an `any`, a `sum`, an `exists` or a test for null over rows found by comparing the field needs the tag, wherever the rows are: a list, the parts of an aggregate, a repository read, the rows of a projection. Storing or sending the list itself counts too. The other fields of a row that was found do not, and a read may filter by the field:

```ddd
hits := lines.where(l => l.code == given).count    // `hits` needs the tag of `code`
title := lines.where(l => l.code == given).first().title   // `title` does not
```

A `secret` and a masked field are followed more strictly: there the test tells of the value as well ([Auth](17-auth.md#mask-unless--field-read-redaction)).

A target with the tag is a tagged field like any other: if a read serves it, it says who reads it. `exposed(…)` around the value accepts one store and warns on every build; in an aggregation it goes around the column, `total = sum(exposed(e.salary))`.
<!-- gate: `test/ir/sensitive-copies.test.ts` -->

<!-- gate: `test/ir/sensitive-served-unmasked.test.ts` -->

`sensitive(...)` itself redacts the debug form; what reaches the API wire is decided by the access modifier or `mask unless <currentUser predicate>` ([Auth](17-auth.md)). A user-written `derived inspect = …` is rendered verbatim, which opts out of the redaction.

## `commandHandler` & `queryHandler`

Application-layer handlers are context members — the named command / query entry points of a context (a workflow has no `handle` member). Each takes one request record of its context as its only parameter (`loom.handler-one-record`), a `commandHandler` a `command` and a `queryHandler` a `query`, and a body in the ordinary statement vocabulary (load → mutate → save → return); a `queryHandler` always declares a return type and may not save (`loom.query-handler-saves`), a `commandHandler` may omit it, reads any aggregate of its context and changes only one (`loom.command-handler-multi-aggregate`). An `extern` handler is bodyless (`;`) or carries a gates-only body of `requires` statements, and dispatches to a scaffolded, user-owned implementation file (`loom.extern-handler-has-body` / `loom.handler-missing-body`; [Externs](21-externs.md)). A `command` / `query` record has at most one handler — a second `commandHandler` / `queryHandler` / workflow `create` taking the same record is refused whether or not a route sends it (`loom.handler-duplicate`); a record with no handler is a plain contract record. A handler reaches HTTP only through an explicit `route` on an `api` (`route POST "/orders/close" send Orders.CloseOrder`; a record nothing declares is `loom.route-send-record`) — [APIs](14-apis-storage-resources-channels.md#api).

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent, has crud {
    reference: string
    operation close() { reference := reference + "-closed" }
  }
  command  CloseOrder    { orderId: Order id }
  response OrderResponse { reference: string }

  commandHandler CloseOrder(cmd: CloseOrder): OrderResponse {
    let o = Order.get(cmd.orderId)
    o.close()
    return o
  }
  query GetOrder { orderId: Order id }
  queryHandler GetOrder(q: GetOrder): OrderResponse {
    let o = Order.get(q.orderId)
    return o
  }
}
// at system level:
//   api OrdersApi has routes(of: Sales) { route POST "/orders/close" send Orders.CloseOrder }
```

::: tabs backend
== node
```ts
// http/ordersApi-routes.ts — one createRoute per `route`, body inlined
serve(app,
  createRoute({
    method: "post", path: "/orders/close", tags: ["OrdersApi"], operationId: "ordersCloseOrder",
    request: { body: { content: { "application/json": { schema: z.object({ orderId: z.string().uuid() }) } } } },
    responses: { 200: { /* OrderResponse */ }, 400: { /* … */ }, 404: { /* … */ }, 415: { /* … */ } },
  }),
  async (c) => {
    const body = c.req.valid("json");
    const cmd = { orderId: Ids.OrderId(body.orderId) };
    const orders = new OrderRepository(work);
    const o = await orders.getById(cmd.orderId);
    o.close();
    await orders.save(o);
    return answer(c, orderWire(o), 200);
  },
);
```
== dotnet
```csharp
// <Context>/Application/Orders/Commands/CloseOrderHandler.cs — a Mediator handler
public sealed class CloseOrderHandler : ICommandHandler<CloseOrderCommand, Order>
{
    public async ValueTask<Order> Handle(CloseOrderCommand command, CancellationToken cancellationToken)
    {
        var o = await _orders.GetByIdAsync(command.OrderId, cancellationToken)
            ?? throw new AggregateNotFoundException($"Order {command.OrderId} not found");
        o.Close();
        await _orders.SaveAsync(o, cancellationToken);
        return o;
    }
}
// <Api>/Controllers/OrdersApiRoutesController.cs
[HttpPost("/orders/close")]
public async Task<IActionResult> CloseOrder([FromBody] CloseOrderBody body)
{
    var result = await _mediator.Send(new CloseOrderCommand(body.OrderId));
    return Ok(new OrderResponse(result.Id.Value, result.Reference, result.RowVersion));
}
```
::: end

A handler answers a row of its own context only (`loom.handler-foreign-answer`). To hand on what
another context's query answered, declare a record with the fields you need:

```ddd
response BadgeCard { label: string }
queryHandler OneBadge(q: OneBadge): BadgeCard {   // `: Rooms.Badge` is refused
  let b = send Rooms.GetBadge { id: q.id }
  return BadgeCard { label: b.label }
}
```

```ts
// lockers/dispatch.ts
export async function dispatchOneBadge(work: Work<StoreCaller>, q: OneBadge) {
  const bSent = await dispatchGetBadge(work, { id: q.id });
  const b = { ...bSent, id: Ids.BadgeId(bSent.id) };
  return badgeCardWire({ label: b.label });
}
```

A handler runs when something sends its record: a `route … send` of an api, or a `send` in a workflow,
a reaction or another handler. `has routes(of: S)` routes the handlers `has handlers` wrote, never one
you wrote beside them. One that nothing reaches is a warning, `loom.handler-unreachable`:

```ddd
api OrdersApi has routes(of: Sales)   // no route for `CloseOrder`
// loom.handler-unreachable: commandHandler 'Orders.CloseOrder' can never run: no api routes
// 'CloseOrder' and nothing sends it. Add 'route POST "…" send Orders.CloseOrder' to an api, or
// remove the handler.
```

It leaves out a `published` record, which another project may send, and a context no deployable hosts.

The multi-aggregate, long-running, and event-reacting forms are [`workflow`](13-workflows.md); the stateless cross-aggregate calculator is [`domainService`](23-domain-services-and-seeds.md).
