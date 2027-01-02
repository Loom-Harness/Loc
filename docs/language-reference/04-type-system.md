# 4. The type system

Every type position in the language: the eleven primitive scalars (plus the expression-only `duration`), the distinct `money` type that is precise in the column and a fixed-scale string on the wire, `X id` cross-aggregate references, collections and options, and the postfix generic carrier `paged`. Reach for it when you need to know what column a field becomes, why `money` serializes differently than `decimal`, or how a carrier projects onto each backend.

> **Grammar:** `TypeRef`, `TypeAtom`, `BaseType`, `PrimitiveType`, `IdType`, `NamedType`, `GenericCtor`, `DURATION` (the `timerSource` literal) · **Validators:** type-system checks in `src/language/type-system.ts`; `loom.bare-aggregate-in-type`, `loom.generic-position`, `loom.generic-arg-not-carrier`, `loom.union-*`, `loom.nullable-receiver`, `loom.duration-arity` / `loom.duration-arg-type`, `loom.file-field-needs-object-storage`, `loom.token-nullable`, `loom.list-find-removed` · **Docs:** [`../payloads.md`](../payloads.md), [`../conformance-semantics.md`](../conformance-semantics.md) (RS-12 / RS-24 — the numeric wire rules), [`../resources.md`](../resources.md) (`File` storage)

A `TypeRef` is one `BaseType` head atom, followed by zero or more postfix carrier constructors, an optional `[]` array marker, an optional `?` nullable marker, and an optional `or`-union tail — in that fixed order. Carriers and the array/optional markers bind **tighter** than `or` (`string or int paged` ≡ `string or (int paged)`). The head `BaseType` is one of: a `PrimitiveType`, an `X id` (`IdType`), a bare `NamedType` (enum / value object / part; an event or payload only in the transport positions that admit them), or the UI-only `slot` / `action` / capability-only `Self id`. All examples below are generated from one scratch system with a backend deployable per platform; output is excerpted.

## Named types

A bare name in type position resolves to one of these; `X id` is the only way to cross an aggregate boundary.

| A bare name that is… | Means |
|---|---|
| an enum | an enum value |
| a value object | an embedded value, copied by value into the wire shape |
| an entity part of the *same* aggregate | a child of this aggregate, held as the loaded object |
| an entity part, in a record of the *same* context | the part's fields as a wire object (`command CreateOrder { lines: Line[] }`) |
| an event or payload record | a wire record, at a transport boundary only ([Where a type form may appear](#where-a-type-form-may-appear)) |

A bare aggregate name is refused with `loom.bare-aggregate-in-type`, and a part declared in another aggregate does not resolve:

```ddd
aggregate Cust is optimisticallyConcurrent { name: string }
aggregate A is optimisticallyConcurrent { entity L { x: string }  contains ls: L[] }
aggregate B is optimisticallyConcurrent {
  c: Cust       // error: write 'Cust id'
  l: L          // error: Unknown type 'L'
}
```

A handler that an `api` routes takes no event: a route would let any caller forge one (`loom.route-param-undecodable`). React to an event in a [workflow](13-workflows.md) instead.

`T[]` is a collection and `T?` an optional value, written in that order: `T[]?` is an optional collection and `int?[]` is a parse error. `Self id` stands for the host aggregate's id inside a `capability` body ([Capabilities](11-capabilities-filters-stamps.md#self-id--self-reference-inside-a-capability)).

## Every value has a type

Every expression a target generates has a type the model fixes: a declared field, parameter or result, a literal, or a rule the language derives from those (`a.total * 2`, `SalesApi.getOrderById(id: o.id).code`). An expression with no such type refuses the model with `loom.unresolved-type`, naming the expression and why; no target ever receives a guessed type.

```ddd
ui Web {
  page P { route: "/" body: For { each: orders, render: o => Text { o.code } } }
}
```

```text
loom.unresolved-type orders: Cannot work out the type of 'orders': it names nothing in scope. …
```

Most unresolved expressions already have a more specific diagnostic (an unknown name, member or e2e handle). `loom.unresolved-type` is the backstop that reports the rest, so it appears only when nothing else refuses the model.

## Primitive scalars

The plural names in this chapter's samples (`orders`) come from a `language` block (`term Order { plural: Orders }`); without one a table is spelled as the name is written (`"orders"."order"`) — see [the language dictionary](24-language-dictionary.md).

Eleven primitives: `int`, `long`, `decimal`, `money`, `string`, `bool`, `date`, `datetime`, `guid`, `json`, `File`. Each maps to a host-language type, a wire (DTO) type, and a SQL column per backend. (`duration` is a type in the expression language — the result of `days(3)` or `datetime - datetime` — but not a declarable field type; see [`duration`](#duration--expression-only).) `date` is a calendar day and `datetime` an instant — see [`date`](#date--a-calendar-day).

> **Declined — there is no `time` (time-of-day) scalar.** A time without a date has no defined ordering across a daylight-saving change, so `time` is refused with that reason (`Unknown type 'time'. Loom has no time-of-day type …`) rather than offered as a near miss. Use `datetime` for an instant, or `date` for a calendar day.

```ddd
aggregate Order is optimisticallyConcurrent {
  qty: int
  bigQty: long
  rate: decimal
  total: money
  ref: string
  active: bool
  placedAt: datetime
  externalId: guid
  meta: json
}
```

The SQL column types (shared `MigrationsIR`, identical DDL on every backend with a database — every context lives in its own Postgres schema):

```sql
CREATE TABLE "orders"."orders" (
  "id" UUID NOT NULL,
  "qty" INTEGER NOT NULL,
  "big_qty" BIGINT NOT NULL,
  "rate" DECIMAL NOT NULL,
  "total" DECIMAL(19, 4) NOT NULL,
  "ref" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL,
  "placed_at" TIMESTAMP WITH TIME ZONE NOT NULL,
  "external_id" UUID NOT NULL,
  "meta" JSONB NOT NULL,
  "row_version" INTEGER NOT NULL DEFAULT 1,    -- from `is optimisticallyConcurrent`
  PRIMARY KEY ("id")
);
```

The host-language field/column declarations:

::: tabs backend
== node
```ts
// <context>/schema.ts — Drizzle pg-core. money carries explicit precision (see below).
qty: integer("qty").notNull(),
bigQty: bigint("big_qty", { mode: "number" }).notNull(),
rate: numeric("rate").notNull(),
total: numeric("total", { precision: 19, scale: 4 }).notNull(),
ref: text("ref").notNull(),
active: boolean("active").notNull(),
placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
externalId: uuid("external_id").notNull(),
meta: jsonb("meta").notNull(),
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs
public int Qty { get; private set; } = default!;
public long BigQty { get; private set; } = default!;
public decimal Rate { get; private set; } = default!;
public decimal Total { get; private set; } = default!;
public string Ref { get; private set; } = default!;
public bool Active { get; private set; } = default!;
public DateTime PlacedAt { get; private set; } = default!;
public Guid ExternalId { get; private set; } = default!;
public System.Text.Json.JsonElement Meta { get; private set; } = default!;
```
== java
```java
// orders/domain/Order.java — JPA entity
@Column(name = "qty")          int qty;
@Column(name = "big_qty")      long bigQty;
@Column(name = "rate")         BigDecimal rate;
@Column(name = "total")        BigDecimal total;
@Column(name = "ref")          String ref;
@Column(name = "active")       boolean active;
@Column(name = "placed_at")    Instant placedAt;
@Column(name = "external_id")  UUID externalId;
@Column(name = "meta")         JsonNode meta;
```
== python
```python
# app/<context>/models.py — SQLAlchemy mapped columns
qty:         Mapped[int]      = mapped_column(Integer)
big_qty:     Mapped[int]      = mapped_column(BigInteger)
rate:        Mapped[Decimal]  = mapped_column(Numeric)
total:       Mapped[Decimal]  = mapped_column(Numeric(19, 4))
ref:         Mapped[str]      = mapped_column(Text)
active:      Mapped[bool]     = mapped_column(Boolean)
placed_at:   Mapped[datetime] = mapped_column(DateTime(timezone=True))
external_id: Mapped[str]      = mapped_column(Uuid(as_uuid=False))
meta:        Mapped[object]   = mapped_column(JSONB)
# app/<context>/domain.py holds rate as float, total as Decimal, meta as object
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex — Ecto schema fields
field :qty,         :integer
field :big_qty,     :integer
field :rate,        :decimal
field :total,       :decimal
field :ref,         :string
field :active,      :boolean
field :placed_at,   :utc_datetime
field :external_id, Ecto.UUID
field :meta,        :map
```
::: end

`json` is an **opaque blob** — `JSONB` in SQL, never structurally expanded (`z.unknown()` / `JsonElement` / `JsonNode` / `object` / `:map`). In the OpenAPI document it is the unconstrained schema `{}`, a leaf that is never expanded or diffed. Use a `valueObject` when the shape is known. A request may nest a `json` value at most 100 levels deep, objects and lists counted alike; a deeper one is refused at the field with 422.

### Numeric representation rules

The numeric types follow one cross-cutting contract (`docs/conformance-semantics.md` RS-12 / RS-24; audited in [`numeric-types-audit-2026-08-23`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/numeric-types-audit-2026-08-23.md)):

| Type | Column | JSON wire | Domain representation — node / dotnet / java / python / elixir |
|---|---|---|---|
| `int` | `INTEGER` | integer | `number` / `int` / `int` / `int` / integer |
| `long` | `BIGINT` | **string** of decimal digits (`"120"`) | `bigint` (`bigint(…, { mode: "bigint" })`) / — ; a frozen backend refuses a `long` on the wire |
| `decimal` | `DECIMAL` | **number** (float64, lossy by design) | `number` / `System.Decimal` (→ `double` on the response) / `BigDecimal` (→ `double` on the response) / `float` (column `Decimal`) / `%Decimal{}` (→ `Decimal.to_float` on the response) |
| `decimal(p, s)` | `DECIMAL(p, s)` | a number for `p <= 15`, else a **string** with `s` decimals — [exact decimals](#exact-decimals--decimalp-s) | `Decimal` / refused / refused / refused / refused |
| `money` | `DECIMAL(19, 4)` | **string**, always 4 decimals (`"12.5000"`) | decimal.js `Decimal` / `decimal` / `BigDecimal` / `Decimal` / `%Decimal{}` |

On node a plain `decimal` is narrowed to float64 before it is written, so the stored value equals what the wire carries.

A query-time projection's **`avg` over a money column is `money`**, not
`decimal` — the mean of exact money is money, and it ships as the same
fixed-scale string every other money field does (M-T5.24). `avg` over an
integral or `decimal` column is a `decimal` mean, as before. The declared row
field must carry the aggregation's own type; a mismatch is
`loom.projection-aggregate-type-mismatch` rather than a silent re-coding, since
the DECLARED type is what every backend's coercion and the response schema are
built from.

**`long` is int64.** Its range is −9223372036854775808…9223372036854775807, more
than a JSON number holds exactly (±(2^53−1)), so it travels as its decimal
digits (`D-LONG-AVG-DEFAULTS`, `longWire` in `src/ir/util/codec.ts`):

```ddd
aggregate Video has crud { title: string  views: long }
```

::: tabs backend
== node
```ts
// media/schema.ts
views: bigint("views", { mode: "bigint" }).notNull(),
// media-api/video.schemas.ts — digits in, a bigint in the handler
views: longSchema,
// GET /api/videos/{id}
{ "id": "…", "title": "Intro", "views": "9007199254740993" }
```
::: end

- **The document** says `{ "type": "string", "format": "int64" }`, so moving a
  field between `int` and `long` is a breaking change `ddd diff` reports.
- **A request** that sends a JSON number for a `long`, or text that is no
  integer, is a 422 at the field; so is an integer outside int64
  (`Integer out of range`). Path and query parameters are read by the same rule.
- **An integer literal** past ±(2^53−1) is a `long`; one past int64 is
  `loom.integer-literal-imprecise`.
- **Arithmetic** is exact and refuses a result outside int64
  ([RS-48](../conformance-semantics.md)).
- **React** (`shadcn`) holds a `bigint`, and a form field for one is a text input
  of digits.
- **A claim** of type `long` is read from a string of digits or from a JSON
  number of at most 2^53−1, the forms identity providers write.
- **A frozen target** holds and writes a JSON number, so a `long` that reaches
  its wire (a field, a record, a parameter, a claim, page state) is
  `loom.target-frozen-unsupported`. Inside one body, such as
  `(b - a).toDays()`, a `long` works on every target.

`File.size` is an `int`, so it is a JSON number.

An integral **aggregate** (`sum(o.qty)`, `count()`) is a bigint in SQL. Its row
field's declared type decides its range and its form: an `int` field is a JSON
number and fails the read when the total outgrows int32, a `long` field is a
string over int64. Declaring `long` for a total over `int` is the widening
`loom.projection-aggregate-type-mismatch` admits.

**Widening.** `int → long → decimal` is implicit (`isAssignable` in `type-system.ts`); `money` is a closed type that never joins the chain. Integral division widens to `decimal` (`5 / 2` is `2.5` on every backend, so `derived half: int = a / b` is a type error — declare it `decimal` or use `a.divTrunc(b)`); `+ - * %` stay int-preserving. Money arithmetic admits `money ± money`, `money × money`, `money ÷ money`, `money × {int|long|decimal}` (commutative) and `money ÷ {int|long|decimal}`, and a [`decimal(p, s)`](#exact-decimals--decimalp-s) stands wherever a `money` does — `total + rate` with `rate: decimal` is rejected (*Allowed for money and decimal(p, s): + - × ÷ between two of them, × ÷ by an int, a long or a decimal*). Bare numeric literals promote to the typed position they sit in (`subtotal >= 0` with `subtotal: money`). The operator surface is [Expressions](05-expressions.md#arithmetic--widening).

### `datetime` on the wire

A `datetime` is ISO-8601 UTC with `Z`, at most three fractional digits, and no fraction on a whole second: `2026-01-01T10:00:00Z`, `2026-01-01T10:00:00.120Z`.

```ts
// node — <context>/order.wire.ts
placedAt: (order.placedAt as Date).toISOString().replace(/\.000Z$/, "Z"),
```

## `money` — precise column, string on the wire

`money` behaves as a `decimal(19, 4)`, and it is **not** bare `decimal`, which has no fixed scale (the two do not mix: `money + decimal` is a type error). It is a distinct primitive with two guarantees: the **column is `DECIMAL(19, 4)`** (`MONEY_WIRE_SCALE`, `src/generator/money-scale.ts`), and the **wire representation is a string at a fixed scale of 4** (`"12.5"`, `"12.50"` and `"12"` all read back as `"12.5000"`, a computed value is quantized half-even, so `0.12345` is sent as `"0.1234"` and `0.12355` as `"0.1236"`, while an input with more than four decimals is a 422; `round` on `money` and `decimal` is half-even on the exact value on every backend) — never a float, so no JSON-number rounding can corrupt an amount in transit. The matching literal form is `money("10.50")` (a `STRING` argument, never a `DECIMAL`); see [Lexical structure](01-lexical-structure.md). `money` carries no currency. An amount with its currency is the built-in `Money` value object (`{ amount: money, currency: Currency }`, an ISO 4217 enum; both names are reserved) — see its [operators](05-expressions.md#money-and-currency--operators).

```ddd
aggregate Invoice {
  total: Money
}
```

```sql
"total_amount" NUMERIC(19,4) NOT NULL,
"total_currency" TEXT NOT NULL,     -- plus a CHECK over the ISO 4217 codes
```

On the wire a `Money` is `{ "amount": "12.5000", "currency": "EUR" }`.

```ddd
aggregate Order is optimisticallyConcurrent {
  rate: decimal
  total: money
}
```

The column pins precision `19, 4` where the ORM exposes it (the shared DDL always does):

::: tabs backend
== node
```ts
// <context>/schema.ts — explicit precision/scale, unlike a bare `decimal`
total: numeric("total", { precision: 19, scale: 4 }).notNull(),
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs — precise host decimal; the column type comes from the shared migration
public decimal Total { get; private set; } = default!;
```
== java
```java
// orders/domain/Order.java
@Column(name = "total") BigDecimal total;
```
== python
```python
# app/<context>/models.py — Numeric(19, 4), unlike bare `Numeric` for decimal
total: Mapped[Decimal] = mapped_column(Numeric(19, 4))
```
== elixir
```elixir
# priv/repo/migrations/…_create_orders.exs
add :total, :decimal, precision: 19, scale: 4, null: false
```
::: end

The contrast that matters is the **wire** type. On the response DTO `total` is a **string** and `rate` a **number** on all five backends — each backend narrows its decimal to a double and fixes money to scale 4 at the response boundary:

::: tabs backend
== node
```ts
// <api>/order.schemas.ts — money field is z.string(), not z.number()
export const OrderResponse = z.object({
  rate: z.number(),     // decimal → number
  total: z.string(),    // money   → string
  // …
});
// <context>/order.wire.ts — orderWire(): rate: order.rate, total: order.total.toFixed(4, Decimal.ROUND_HALF_EVEN)
```
== dotnet
```csharp
// <Context>/Application/Orders/Responses/OrderResponses.cs
public sealed record OrderResponse(
    [property: Required] double Rate,    // decimal → double
    [property: Required] string Total,   // money   → string
    /* … */);
// GetOrderByIdHandler.cs projects it:
//   double.Parse(found.Rate.ToString(InvariantCulture), InvariantCulture),
//   global::System.Math.Round(found.Total, 4, global::System.MidpointRounding.ToEven).ToString("F4", InvariantCulture)
```
== java
```java
// orders/application/responses/OrderResponse.java
public record OrderResponse(double rate, String total, /* … */) {
  public static OrderResponse from(Order value) {
    return new OrderResponse(
        value.rate().doubleValue(),                                            // decimal → double
        value.total().setScale(4, java.math.RoundingMode.HALF_EVEN).toPlainString(), // money → string
        /* … */);
  }
}
```
== python
```python
# app/<api>/<segment>.py
class OrderResponse(BaseModel):
    rate: float
    total: str

# app/platform/db/wire.py — to_wire() calls money_str(root.total)
def money_str(amount: Decimal) -> str:
    return format(amount.quantize(Decimal("1e-4"), rounding="ROUND_HALF_EVEN"), "f")
```
== elixir
```elixir
# lib/api_elixir_web/<api>/schemas/order_response.ex
rate:  %OpenApiSpex.Schema{type: :number, format: :double},
total: %OpenApiSpex.Schema{type: :string, format: :decimal},

# lib/api_elixir_web/<api>/order_controller.ex — serialize/1
"rate"  => decimal_to_number(record.rate),     # Decimal.to_float/1
"total" => round_money(record.total),    # Decimal.round(dec, 4, :half_even); Jason encodes a Decimal as a string
```
::: end

On the frontends a money value is displayed **verbatim from the wire** (`moneyText` in `src/lib/format.*` — no invented currency symbol, no 2-decimal truncation), and money form inputs submit the string. A `decimal` field, by contrast, is a JSON number in both directions.

Both halves are normative conformance rules, not emitter happenstance: money's fixed scale is [RS-12](../conformance-semantics.md#rs-12--money-wire-scale-is-consistent-across-backends), and "a plain `decimal` is a JSON number, and the *same* number every other backend sends" is [RS-24](../conformance-semantics.md#rs-24--a-plain-decimal-is-a-json-number-only-money-is-a-string) — which also records why the **request** direction deliberately stays on the wide type (a `double` request field turns an out-of-range 400 into a conversion 500). [Payloads](../payloads.md#numeric-wire-forms--money-is-a-string-decimal-is-a-number) frames the same split as the choice it is when you are declaring a payload field.

## Exact decimals — `decimal(p, s)`

A `decimal` written with a size is an exact number: at most `p` digits, `s` of them behind the point. Nothing narrows it to a float on its way through the app.

```ddd
aggregate Rate is optimisticallyConcurrent, has crud {
  fx: decimal(28, 10)
  share: decimal(precision: 5, scale: 2)
  price: money
  derived cost: money = price * fx
}
```

```ts
// node — <context>/schema.ts
fx: numeric("fx", { precision: 28, scale: 10 }).notNull(),
share: numeric("share", { precision: 5, scale: 2 }).notNull(),

// node — <context>-api/rate.schemas.ts, the create body
fx: exactDecimal(28, 10),
share: exactNumber(5, 2),

// node — <context>/rate.ts
get cost(): Decimal { return this._price.times(this._fx); }
```

Both numbers are required, by position or by name (`precision`, `scale`), and hold for `1 <= p <= 38` and `0 <= s <= p`; any other size is `loom.decimal-size`. A bare `decimal` stays the loose number, and `money` is the size `decimal(19, 4)`.

| | `p <= 15` | `p > 15` |
|---|---|---|
| Column | `DECIMAL(p, s)` | `DECIMAL(p, s)` |
| JSON wire | a number (`0.25`) | a string with exactly `s` decimals (`"1.0000000001"`) |
| In the domain (node) | decimal.js `Decimal` | decimal.js `Decimal` |

A value of up to 15 digits is exact in a JSON number, so it is sent as one; a longer one would lose digits there.

**Input is never rounded.** A request value with more decimals than `s`, or more digits before the point than `p - s`, is a 422 at its field. The same holds for `money`: `"1.23456"` is refused.

**A computed value is rounded once, where it is stored or sent**, half-even to `s` decimals. In between it keeps every digit. A result too large for its size is a 422 (`problem.arithmetic-overflow`) and nothing is stored. The size is checked where the value is written, so it holds alike in a column, a document, an embedded part, a list, a value object, an event stream and a parked delivery. A stream stores events, so its save checks the state they fold to. The same check holds for `money`; an `int` and a `long` are checked by the arithmetic itself.

**A read answers no number outside its declared size.** A sum can outgrow the size of what it adds up, and a JSON number would lose its last digits there. So the read fails with an error that names the field, and a sum is declared with a larger size:

```ddd
projection EntrySum {
  amount: decimal(20, 2)            // the entries are decimal(15, 2)
  from Entry as e
  select amount = sum(e.amount)
}
```

```ts
// node — an answer's encoder
amount: sentExact(new Decimal(row.amount ?? 0), 20, 2, "amount"),
```

A query parameter of a size that is a number on the wire takes any JSON number, `1e-7` included.

**Any two exact decimals mix.** Each is assignable to every other, `money` included, and `+ - * /` between them is exact — see [Arithmetic](05-expressions.md#arithmetic--widening). An `int`, a `long` or a bare `decimal` multiplies and divides one (`fx * qty`), and joins in otherwise through a conversion: `fx + money(loose)`. `fx + loose` and `fx: loose` are refused. A numeric literal takes the type of its place digit for digit. A literal past 2^53 is written with a point (`12345678901234567.0`), since a whole-number literal is an `int` or a `long`.

Changing a size is a migration: a size that holds every value of the old one is a safe change, a smaller one is destructive. A change of `p` across 15 also changes the JSON type, so `ddd diff` reports it as breaking for clients.

A frozen target refuses a sized `decimal` (`loom.target-frozen-unsupported`).

## `date` — a calendar day

`date` is a CALENDAR date — year, month, day; no time-of-day and no offset. Use it for a birth date, a due date, a policy's start: a value that is "January 1" for every reader. A `datetime` written `2026-01-01T00:00:00Z` is *December 31* for every principal west of UTC, and every backend, the wire and the column agree with each other about that — which is why it cannot be caught by comparing backends; `date` removes the instant entirely.

| | |
|---|---|
| Wire | ISO-8601 calendar date string, `"2026-01-01"` (OpenAPI `format: date`). A request value that is not exactly a calendar date (`"2026-02-30"`, `"2026-01-01T00:00Z"`) is a 422. |
| Column | Postgres `DATE` on every backend. |
| Domain | node `string` (the ISO text — orders correctly as a string) · dotnet `DateOnly` · java `java.time.LocalDate` · python `datetime.date` (imported as `CalendarDate`, so a field named `date` cannot shadow it) · elixir `%Date{}` (`:date`). |
| Frontends | the ISO text; the form field is a date picker (`<input type="date">`, Flutter's `showDatePicker`), never a datetime one. |

The operators are the comparisons (`==`, `<`, `>=`, …) between two dates. Arithmetic is the calendar methods below, never an operator: `date + duration` is refused (a duration is absolute, so `date + hours(5)` has no meaning), and there is no `date`/`datetime` mixing.

| Expression | Type | Meaning |
|---|---|---|
| `d.year()` / `d.month()` / `d.day()` | `int` | the components (month and day are 1-based) |
| `a.daysUntil(b)` | `int` | signed whole days from `a` to `b` (`b - a`; negative when `b` is earlier) |
| `d.addDays(n)` | `date` | `n` days later (earlier when `n` is negative) |
| `d.addMonths(n)` / `d.addYears(n)` | `date` | `n` calendar months / years later, the day **clamped** to the target month's last day: Jan 31 + 1 month is Feb 28 (Feb 29 in a leap year), Feb 29 + 1 year is Feb 28 |
| `d.startOfMonth()` / `d.endOfMonth()` | `date` | the first / last day of `d`'s month |
| `a.monthsUntil(b)` | `int` | signed whole months from `a` to `b`, cut toward zero and consistent with the clamp: the largest `k` for which `a.addMonths(k)` does not pass `b` (Jan 31 → Feb 28 is 1, Jan 31 → Feb 27 is 0) |
| `t.toDate()` | `date` | the **UTC** calendar date of a `datetime` |
| `today()` | `date` | the temporal prelude's `now().toDate()` — today in UTC |
| `string(d)` | `string` | the ISO `YYYY-MM-DD` text |

None is queryable — a `find … where` compares a date column with a date parameter (`this.birthDate < cutoff`), which needs no intrinsic. A UI message formats one with the existing ICU spec, `"Born {p.birthDate, date, ::yMMMd}"`; the runtime renders it at local midnight of that day, so the day shown is the day stored in every zone.

```ddd
aggregate Patient is optimisticallyConcurrent {
  birthDate: date
  nextVisit: date?
  derived birthYear: int = birthDate.year()
  derived daysToVisit: int = birthDate.daysUntil(nextVisit ?? birthDate)
  operation book(visit: date) {
    precondition birthDateNotFuture: birthDate <= today()
    nextVisit := visit
  }
}
criterion PatientsBornBefore(cutoff: date) of Patient = this.birthDate < cutoff
```

```sql
"birth_date" DATE NOT NULL,
"next_visit" DATE,
```

::: tabs backend
== node
```ts
// <context>/schema.ts — `mode: "string"`: the default Date mode would build a JS Date at LOCAL midnight
birthDate: date("birth_date", { mode: "string" }).notNull(),
// <api>/patient.schemas.ts — the request schema refuses a non-date as a 422
birthDate: z.string().date(),
// <context>/patient.ts
get birthYear(): number { return Number((this._birthDate).slice(0, 4)); }
get daysToVisit(): number { return Math.round((Date.parse(this._nextVisit === null ? this._birthDate : this._nextVisit) - Date.parse(this._birthDate)) / 86400000); }
```
== dotnet
```csharp
// <Context>/Domain/Patients/Patient.cs — the wire DTO is the ISO string; the domain is DateOnly
public DateOnly BirthDate { get; private set; } = default!;
public int BirthYear => this.BirthDate.Year;
public int DaysToVisit => ((this.NextVisit == null ? this.BirthDate : this.NextVisit.Value).DayNumber - (this.BirthDate).DayNumber);
```
== java
```java
// patients/application/PatientService.java — a non-date is a pointed 422
var birthDate = WireFormatException.date(request.birthDate(), "/birthDate");
// patients/application/responses/PatientResponse.java — LocalDate.toString() is ISO yyyy-MM-dd
value.birthDate().toString()
```
== python
```python
# app/<context>/domain.py
from datetime import date as CalendarDate
def days_to_visit(self) -> int:
    return (((self._birth_date if self._next_visit is None else self._next_visit)) - (self._birth_date)).days
```
== elixir
```elixir
# lib/d/clinic/patient.ex — %Date{} structs compare through Date.compare/2
field :birth_date, :date
def days_to_visit(%__MODULE__{} = record), do: Date.diff((if is_nil(record.next_visit), do: record.birth_date, else: record.next_visit), record.birth_date)
```
::: end

**Migrating a `datetime` field to `date`** is a column type change (`ALTER COLUMN … TYPE DATE USING col::DATE`): it drops the time-of-day, and the cast reads each instant in the database session's zone. Like every type change it is destructive, so `ddd migrate add` refuses it without `--allow-destructive`.

The corpus fixture `test/fixtures/corpus/date-scalar.ddd` drives create / update / an operation parameter / a SQL comparison and the intrinsics on all five backends, asserting each date read back as the exact string written.

## `duration` — expression-only

`duration` is the type of a temporal span. It has no field syntax (`d: duration` does not resolve) and no column; it exists so `datetime` arithmetic type-checks. It is produced by the intrinsics `days(n)` / `hours(n)` / `minutes(n)` (an `int` amount — `days(1.5)` is `loom.duration-arg-type`: *Fractional spans are written in the finer unit ('hours(36)', not 'days(1.5)')*; the wrong arity is `loom.duration-arity`) and by `datetime - datetime`. The closed rules (`temporalArithmetic` in `type-system.ts`): `datetime ± duration → datetime`, `datetime - datetime → duration`, `duration ± duration → duration`, `duration × int → duration`; everything else is rejected. Calendar-relative units (`months`, `years`) are deliberately absent — every unit is absolute. (The `DURATION` *token* — `15s`, `5m`, `1h` — is a separate literal admitted only in a `timerSource`'s `every:` clause; [Channels](14-apis-storage-resources-channels.md).)

```ddd
aggregate Order is optimisticallyConcurrent {
  placedAt: datetime
  derived dueAt: datetime = placedAt + days(3)
  derived overdue: bool = now() - placedAt > hours(48)
}
```

::: tabs backend
== node
```ts
// <context>/order.ts — milliseconds arithmetic on Date
get dueAt(): Date { return new Date((this._placedAt).getTime() + (((3) * 86400000))); }
get overdue(): boolean { return ((new Date()).getTime() - (this._placedAt).getTime()) > ((48) * 3600000); }
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs — TimeSpan
public DateTime DueAt => this.PlacedAt + TimeSpan.FromDays(3);
public bool Overdue => DateTime.UtcNow - this.PlacedAt > TimeSpan.FromHours(48);
```
== java
```java
// orders/domain/Order.java — java.time.Duration
public Instant dueAt() { return this.placedAt.plus(Duration.ofDays(3)); }
public boolean overdue() { return Duration.between(this.placedAt, Instant.now()).compareTo(Duration.ofHours(48)) > 0; }
```
== python
```python
# app/<context>/domain.py — timedelta
def due_at(self) -> datetime:
    return self._placed_at + timedelta(days=(3))
def overdue(self) -> bool:
    return datetime.now(UTC) - self._placed_at > timedelta(hours=(48))
```
== elixir
```elixir
# lib/api_elixir_web/<api>/order_controller.ex — derived values are computed at serialize time
"dueAt" => DateTime.add(record.placed_at, ((3) * 86400000), :millisecond),
```
::: end

## `File` — a stored object reference

`File` is a primitive modelled on `json`: a JSONB-backed, wire-only value with no expression semantics, whose wire shape is the fixed record `FileRef = { url, key, contentType, size }`, to which a node backend adds the optional `name` the file was uploaded under ([Resources](../resources.md)). The bytes live in an object store — a deployable hosting a `File`-bearing aggregate must bind a `kind: objectStore` resource (`storage blobs { type: localDisk }` or `s3`), else `loom.file-field-needs-object-storage`. Every backend then serves `POST /files` (multipart → `FileRef`) and `GET /files/{key}`; the page-side `FileUpload` / `FileLink` primitives are in [UI walker primitives](16-ui-walker-primitives.md).

An upload must be put on a row within 24 hours; after that the save is refused with a field error that asks for a new upload. An upload no row holds is deleted once it is 48 hours old. A row holds a file wherever it is stored, in every database of the deployable, and when one of them cannot be read nothing is deleted ([the exact rules](../resources.md#how-long-an-unused-upload-is-kept)).

On node, a stored file downloads only for a caller who can read a row that holds it, under that row's read rules and with the `File` field visible under its `mask unless`. An upload no row holds yet downloads only for its uploader, in the same tenant. The key is therefore not a bearer secret ([Who reads an uploaded file](../resources.md#who-reads-an-uploaded-file)).

```ddd
aggregate Order is optimisticallyConcurrent {
  reference: string
  attachment: File
}
// system level:
//   storage blobs { type: localDisk }
//   resource ordersFiles { for: Orders, kind: objectStore, use: blobs }
//   deployable api { … resources: [ordersState, ordersFiles] }
```

::: tabs backend
== node
```ts
// <context>/schema.ts
attachment: jsonb("attachment").notNull(),
// <api>/order.schemas.ts — the FileRef wire record, expanded inline
attachment: z.object({ url: z.string(), key: z.string(), contentType: z.string(), size: z.number().int(), name: z.string().optional() }),
```
== dotnet
```csharp
// Kernel — one shared record
public sealed record FileRef(string Url, string Key, string ContentType, long Size);
// <Context>/Domain/Orders/Order.cs
public FileRef Attachment { get; private set; } = default!;
```
== java
```java
// orders/domain/Order.java
FileRef attachment;
```
== python
```python
# app/kernel/file_ref.py
class FileRef(TypedDict): ...
# app/<context>/models.py
attachment: Mapped[FileRef] = mapped_column(JSONB)
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex
field :attachment, :map
```
::: end

## Byte strings — `bytes(max: N)`

`bytes(max: N)` is an opaque byte string whose maximum size, in bytes, is part of the type. The argument reads like a call argument — named (`bytes(max: 65536)`) or positional (`bytes(65536)`) — and it is required and above zero (`loom.bytes-max`). A byte string has no operators; a hand-written body reads it.

It crosses only a route's request door, so it stands only as a field of a `command` or `query` record, as one value, optional or not (`loom.bytes-position`): never stored, never in an event, a response, a list or a union. Where the request carries it:

- **in a JSON body** — a base64 string (`format: byte` in the contract). One that decodes to more than `N` bytes is a field rejection: **422**.
- **as the raw body** — when the route's binding block binds it (`{ payload: raw body }`, [send routes](14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record)), the body is the bytes themselves, any media type, `application/octet-stream` in the contract. The route stops reading at `N` bytes and answers **413**.

```ddd
command Attach { blob: bytes(max: 8) }
commandHandler MeasureAttachment(cmd: Attach): int extern requires true;
// api: route POST "/attachments" send Billing.Attach
```

::: tabs backend
== node
```ts
// <api>/routes.ts — the base64 field and its maximum
request: { body: { content: { "application/json": { schema: z.object({ blob: z.base64().refine((s) => Buffer.from(s, "base64").byteLength <= 8, { message: "Must be at most 8 bytes" }).openapi({ format: "byte" }) }) } } } },
// … the handler receives the decoded bytes
const cmd = { blob: new Uint8Array(Buffer.from(body.blob, "base64")) };
// <context>/measure-attachment-handler-impl.ts — the hand-written body's request
export async function measureAttachmentImpl(request: { blob: Uint8Array }, ctx: MeasureAttachmentCtx): Promise<number>
```
::: end

`bytes` renders on the reference backend only: a frozen backend refuses a record that carries one (`loom.target-frozen-unsupported`).

## `X id` — cross-aggregate references

A reference to another aggregate is spelled `Target id` (`IdType`), never the bare aggregate name. The structural validator rejects a bare cross-aggregate type with `loom.bare-aggregate-in-type` (*References across aggregate boundaries need an id link — write 'Customer id' (or 'Customer id[]' for many-to-many)*) — a bare `NamedType` resolves only to enums, value objects, and entity parts in the *same* aggregate (in a record, those of the same context). Only stored and wire positions are refused: a `domainService` operation's parameters and return may name an aggregate. `X id` lowers to the target's primary-key value type (always `guid`) and produces a real foreign key, an index, and, on the typed backends, a strongly-typed id wrapper.

Because of that wrapper, an `X id` value is not a `guid`: passing one where a `guid` (or a `Speciality id[]` where a `guid[]`) is declared — a call argument, a domain-service argument, a `create` field — is an error (`loom.call-arg-type`, `loom.create-field-id-target`). Declare the parameter or field as the id type it holds — below, `has: Speciality id[]` instead of `guid[]`:

```ddd
domainService Matching {
  operation coverage(wanted: Speciality id[], has: guid[]): int {
    return wanted.where(w => has.contains(w)).count
  }
  operation forProvider(p: Provider, wanted: Speciality id[]): int {
    return Matching.coverage(wanted, p.specialities)   // error
  }
}
```

```
loom.call-arg-type: Argument 2 of 'Matching.coverage' expects 'guid[]' but got 'Speciality id[]'.
```

The target must carry an identity: an aggregate (an `abstract` base included) or an entity part. A value object, enum, event, payload record (`command` / `query` / `response` / `error` / `payload`) or workflow has no id, so naming one is `loom.id-target-not-identity`:

```ddd
valueObject Point { x: int  y: int }
enum Color { red, green }

aggregate Shape is optimisticallyConcurrent {
  origin: Point id   // error
  color: Color id    // error
}
```

```
loom.id-target-not-identity: 'Point id' names a value object 'Point', which has no identity — only aggregates and entity parts carry an id. Reference an aggregate or an entity part instead, or hold the value itself: 'Point'.
```

Hold a value object or enum directly (`origin: Point`, `color: Color`); reference another aggregate's root with `Customer id`.

```ddd
aggregate Customer is optimisticallyConcurrent { name: string }

aggregate Order is optimisticallyConcurrent {
  customer: Customer id
}
```

The reference is a `UUID` column with an FK constraint and an index:

```sql
"customer_id" UUID NOT NULL,
FOREIGN KEY ("customer_id") REFERENCES "orders"."customers" ON DELETE RESTRICT
-- …
CREATE INDEX "orders_customer_id_idx" ON "orders"."orders" ("customer_id");
```

The host member is a wrapped id, not a raw `Guid`/`UUID`:

::: tabs backend
== node
```ts
// <context>/schema.ts — plain uuid column; the id branding lives in the domain layer
customer: uuid("customer_id").notNull(),
// <context>/order.repository.ts rehydrates it: customer: Ids.CustomerId(root.customer)
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs — strongly-typed CustomerId
public CustomerId Customer { get; private set; } = default!;
// OrderConfiguration.cs — EF value converter to/from the raw Guid column
builder.Property(x => x.Customer).HasConversion(v => v.Value, v => new CustomerId(v)).HasColumnName("customer");
```
== java
```java
// orders/domain/Order.java — @AttributeOverride maps the CustomerId record's
// `value` onto the `customer` column
@AttributeOverride(name = "value", column = @Column(name = "customer"))
CustomerId customer;
```
== python
```python
# app/<context>/domain.py holds the wrapped id; the row column is a plain uuid string
customer: CustomerId
# app/<context>/models.py
customer: Mapped[str] = mapped_column(Uuid(as_uuid=False))
```
== elixir
```elixir
# lib/api_elixir/orders/order.ex — a plain :binary_id field …
field :customer, :binary_id
# … with the FK in the Ecto migration
add :customer, references(:customers, prefix: "orders", type: :uuid, on_delete: :restrict), null: false
```
::: end

Deleting a row that another row still references answers 409 `ReferencedInUse`. A reference into another context gets the same `ON DELETE RESTRICT` foreign key when the writing deployable hosts both contexts on one storage and the target has a table of its own; a frozen backend keeps an id-only column there.

#### A reference into another database

PostgreSQL holds a foreign key only inside one database. Where the aggregate a reference names lives in another one of the same app, a save still looks the row up (422 when it is missing), but **a delete on the other side is not stopped**. That is so for two contexts of one deployable whose `state` resources bind different storages:

```ddd
aggregate Product is softDeletable, optimisticallyConcurrent has crud(updateOnly: true), softDelete {
  name: string
  create(name: string) { name := name }
}
// … in another context:
aggregate Order is optimisticallyConcurrent has crud { product: Catalog.Product id }

resource catalogState { for: Catalog, kind: state, use: catalogDb }
resource salesState   { for: Sales,   kind: state, use: salesDb }
```

```sql
-- migrations/contexts/Sales/…: the id alone, no FOREIGN KEY
"product_id" UUID NOT NULL,
```

An order whose product was removed then names a row that is gone. The usual answer is to keep the row: `is softDeletable` on the aggregate that is referred to, as on `Product` above. Its delete hides it from the reads and leaves it in the table, so the id still names a row, and `restore` brings it back.

On the wire the reference flattens to its id value (`customer: z.string()` / `Guid Customer` / `UUID customer` / `customer: str` / `format: :uuid`).

## Collections — `T[]`

A trailing `[]` makes the field an array. For scalar/enum elements this is a native array column.

```ddd
aggregate Order is optimisticallyConcurrent {
  tags: string[]
}
```

```sql
"tags" TEXT[] NOT NULL,
```

::: tabs backend
== node
```ts
tags: text("tags").array().notNull(),   // <context>/schema.ts
// OrderResponse: tags: z.array(z.string())
```
== dotnet
```csharp
public List<string> Tags { get; private set; } = default!;
// OrderResponse: IReadOnlyList<string> Tags
```
== java
```java
@JdbcTypeCode(SqlTypes.ARRAY)
@Column(name = "tags") List<String> tags;   // OrderResponse: List<String> tags
```
== python
```python
tags: Mapped[list[str]] = mapped_column(ARRAY(Text))   # OrderResponse: tags: list[str]
```
== elixir
```elixir
field :tags, {:array, :string}        # migration: add :tags, {:array, :text}, null: false
```
::: end

An array of **references** — `X id[]` — is a many-to-many relation with **set** semantics, stored in a join table with primary key `(owner_id, target_id)`: a target appears at most once per owner, no position is stored, every backend reads the list sorted by target id, and `+=` lands where its id sorts. If position matters, model a child entity with an ordinal field.

```ddd
aggregate Trainer {
  party: Pokemon id[]
  operation addToParty(pokemon: Pokemon id) {
    precondition party.count < 6
    party += pokemon
  }
}
```

```ts
// node — the join table is keyed on (trainer_id, pokemon_id); the repository reads
.orderBy(schema.trainerParty.pokemonId)
// and inserts with onConflictDoNothing
```
 A `contains … : Part[]` is a child table, not an array ([Domain modeling](03-domain-modeling.md#entity-parts--contains)).

### Where a collection of references or value objects can live

A collection of references (`X id[]`) or of value objects (`Money[]`) needs a table of its own, so it is accepted only where the schema gives it one:

| Position | `X id[]` | `<VO>[]` |
|---|---|---|
| aggregate root field | join table | id-less child table |
| entity part field | — refused | id-less child table; a JSON array inside the blob on a `shape: document` aggregate |
| projection / workflow state field | one `jsonb` id-array column | — refused |
| inside a persisted value object | — refused (on a `shape: document` aggregate too: a reference collection persists only as a join table, and none is derived inside a value object) | — refused (accepted on a `shape: document` aggregate, whose jsonb blob holds it as a JSON array) |

`X id[]?` is refused everywhere: a reference collection is a set, and the empty set already means "none". Each refusal is `loom.collection-field-unpersisted`:

```ddd
aggregate Order is optimisticallyConcurrent {
  tags: Tag id[]?          // error: drop the '?'
  contains lines: Line[]
  entity Line { refs: Tag id[] }   // error: no join table for a part
}
```

```text
loom.collection-field-unpersisted: aggregate 'Order' field 'tags' is an OPTIONAL reference collection ('X id[]?'). …
```

A projection or workflow state field `refs: Order id[]` is stored as one `jsonb` array of the ids:

```sql
"refs" JSONB NULL,
```

## Options — `T?`

A trailing `?` makes the field nullable: a `NULL`-able column and an optional/nullable host member and wire field. A `token` field may not be nullable (`loom.token-nullable`).

```ddd
aggregate Order is optimisticallyConcurrent {
  notes: string?
}
```

```sql
"notes" TEXT NULL,
```

::: tabs backend
== node
```ts
notes: text("notes"),                 // no .notNull()
// OrderResponse: notes: z.string().nullish()
```
== dotnet
```csharp
public string? Notes { get; private set; }   // no `= default!`, no [Required]
```
== java
```java
@Column(name = "notes") String notes;         // nullable record component
```
== python
```python
notes: Mapped[str | None] = mapped_column(Text)   # OrderResponse: notes: str | None = None
```
== elixir
```elixir
field :notes, :string                 # migration: add :notes, :text, null: true
```
::: end

**Nullable receivers.** Reading any member of a `T?` value — a field, `.length`, an intrinsic or a collection op — is rejected until the value is narrowed (`loom.nullable-receiver`). Every backend emits a bare dereference (`this._note.length` on a `string | null`) that the generated project's own compiler refuses or that crashes at runtime. A null test narrows the path it tests (including a `this.` path) in the part of the expression it decides: a ternary's branch, and the later operands of an `and` (`!= null`) or `or` (`== null`) chain:

```ddd
aggregate Order is optimisticallyConcurrent {
  notes: string?
  shipTo: Address?
  derived trimmed: string = notes.trim()                               // loom.nullable-receiver
  derived city:    string = shipTo.city                                // loom.nullable-receiver
  derived safe:    string = notes != null ? notes.trim() : ""          // OK — the ternary narrows
  derived size:    int    = this.notes != null ? this.notes.length : 0 // OK
  invariant notes == null or notes.length <= 200                      // OK — the rule skips an absent value
}
```

`size` on each backend:

::: tabs backend
== node
```ts
get size(): number { return this._notes !== null ? [...this._notes].length : 0; }
```
== dotnet
```csharp
public int Size => this.Notes != null ? this.Notes.EnumerateRunes().Count() : 0;
```
== java
```java
public int size() {
    return this.notes != null ? ((int) this.notes.codePoints().count()) : 0;
}
```
== python
```python
def size(self) -> int:
    return (len(self._notes) if self._notes is not None else 0)
```
== elixir
```elixir
"size" => (if not is_nil(record.notes), do: length(String.to_charlist(record.notes)), else: 0),
```
::: end

In a `ui` or `component` body a *field* read off a nullable record or value object is not a dereference: the frontends spell it null-safe (`order.shipTo?.city`), so a detail page reads an optional value object's leaves unguarded. Calls and scalar members there are refused like anywhere else.

*'.trim()' can't be read on 'string?' — the receiver may be null and every backend emits a bare dereference. Guard it with a null-narrowing ternary.* The catalogue checks (`loom.intrinsic-unknown` / `-arity` / `-arg-type` / `-bare` / `-named-arg`) run on the unwrapped type, so a typo on a nullable receiver is caught too. Numeric widening composes through the optional (`int? → long?`), and the `null` literal is assignable to any `T?`.

## Where a type form may appear

Primitives other than `bytes`, `X id`, enums, value objects and same-aggregate parts may be written in any type position. The forms below are bound to particular positions, and one table decides each pair: the scope provider, the position checks, the diagnostics and this section all read it (`src/language/type-positions.ts`). A pair the table does not admit is refused with the code in its cell.

- An **inline union** `A or B` and a **carrier** `T paged` are transport shapes: the tagged union wire and the page envelope are emitted at the top of a return, and no backend stores either one or nests one inside a record.
- An **event or payload record** names a wire record, so it stands only at a transport boundary — a workflow `create`, a handler's contract, a union variant. A stored value or a domain signature takes a value object, an enum, a primitive or an `X id`.
- A **named union** `payload U = A or B` is a variant set: a value of it is always one of its variants, so a return declared as the union itself cannot be answered. Write the inline union in a return instead.
- `slot` and `action` are UI markers: values that flow as markup or a callback into a `component`.
- `bytes(max: N)` crosses only a request door, so it stands only on a `command` or `query` record ([byte strings](#byte-strings--bytesmax-n)).

<!-- type-positions:begin (generated by `npm run docs:types`) -->

| Position | inline union `A or B` | named union `payload U = A or B` | event or payload record | carrier `T paged` | `slot` | `action` | built-in record `AuditEntry` | built-in event-stream union `<Aggregate>Event` | `bytes(max: N)` |
|---|---|---|---|---|---|---|---|---|---|
| An aggregate field | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| An entity-part field | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A value-object field | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A payload field | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | ✓ | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | ✓ |
| An event field | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A `user` claim field | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| An operation or aggregate `create` parameter | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| An operation return | ✓ | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A domainService operation parameter | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A domainService operation return | ✓ | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A function parameter | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A function return | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A workflow `create` parameter | `loom.union-position` | ✓ | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A workflow `create` result | ✓ with an `error` variant | `loom.union-position` | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A port operation parameter | `loom.union-position` | `loom.union-position` | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | ✓ |
| A port operation return | ✓ | `loom.union-position` | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | ✓ |
| A commandHandler parameter | `loom.union-position` | `loom.union-position` | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A commandHandler return | ✓ | `loom.union-position` | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A queryHandler parameter | `loom.union-position` | `loom.union-position` | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A queryHandler return | ✓ | `loom.union-position` | ✓ | ✓ | `loom.slot-out-of-position` | `loom.action-out-of-position` | ✓ | ✓ | `loom.bytes-position` |
| A ui component parameter | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | ✓ | ✓ | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A ui page parameter | `loom.union-position` | `loom.union-position` | `loom.transport-type-position` | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |
| A union variant or `match` arm | — | ✓ | ✓ | `loom.generic-position` | `loom.slot-out-of-position` | `loom.action-out-of-position` | `loom.audit-entry-position` | `loom.event-stream-position` | `loom.bytes-position` |

<!-- type-positions:end -->

## Generic carriers — `paged`

`paged` is the one **carrier-bounded generic payload**, instantiated ML-postfix (the keyword follows its argument): `T paged`. It may appear only in a **transport position** — a `queryHandler` return type or a payload field — never as a stored aggregate property (`loom.generic-position`: *A generic carrier ('paged') is a transport shape*). The argument must itself be a carrier (a primitive, an `X id`, an enum, a value object, or an aggregate, which projects through its `<Agg>Response` record); nesting two constructors (`Order paged paged`) or a `slot` argument is rejected (`loom.generic-arg-not-carrier`):

```
paged(T)    → { items: T[]; page: int; pageSize: int; total: int; totalPages: int }   # 1-based
```

```ddd
query ListOrders { region: string }
queryHandler ListOrders(q: ListOrders): Order paged { let r = Order.all(InRegion(q.region))  return r }
```

> A carrier appears in a transport position — a `queryHandler` return or a payload field.  Repository reads are the contract verbs ([Repositories & queries](10-repositories-and-queries.md#reads-go-through-the-aggregate)); the implicit list read `all` is `T paged`.

### `paged`

No backend serializes its framework-native paging type — each maps to the one DTO above, and every paged read auto-gains `page` / `pageSize` / `sort` / `dir` query controls (defaults `1` / `20` / `id` / `asc`, `pageSize` capped at 500).

::: tabs backend
== node
```ts
// <api>/order.schemas.ts
export const OrderPaged = z.object({
  items: z.array(OrderResponse), page: z.number().int(), pageSize: z.number().int(),
  total: z.number().int(), totalPages: z.number().int(),
}).openapi("OrderPaged");
// <context>/order.repository.ts — count() + limit/offset, totalPages = ceil(total / pageSize)
```
== dotnet
```csharp
// Kernel — one shared record, reused by every paged find
public sealed record Paged<T>(IReadOnlyList<T> Items, int Page, int PageSize, int Total, int TotalPages);
// OrderRepository.Recent: CountAsync + OrderBy(EF.Property<object>(e, sortColumn)).Skip(offset).Take(pageSize)
```
== java
```java
// kernel/Paged.java
public record Paged<T>(List<T> items, int page, int pageSize, int total, int totalPages) {}
// OrderRepositoryImpl.recent: jpa.recent(PageRequest.of(page - 1, pageSize, sort)) → new Paged<>(…)
```
== python
```python
# app/kernel/paging.py
@dataclass(frozen=True)
class PagedResult[T]:
    items: list[T]; page: int; page_size: int; total: int; total_pages: int
# app/<api>/<segment>.py — OrderPaged(BaseModel): items / page / pageSize / total / totalPages
```
== elixir
```elixir
# lib/api_elixir/orders/order_repository.ex
def recent(page \\ 1, page_size \\ 20, sort \\ "id", dir \\ "asc") do
  query = from(order in ApiElixir.Orders.Order)
  total = Repo.aggregate(query, :count, :id)
  offset = (page - 1) * page_size
  # … order_by / limit(^page_size) / offset(^offset) / Repo.all() → {:ok, %{items:, page:, …}}
end
```
::: end

### Single-value reads

A single-value read is spelled one of three ways, by what a miss means:

| Result | On a hit | On a miss |
|---|---|---|
| `T` | `200` + the `T` body | `404` ProblemDetails (the load refuses it) |
| `T?` | `200` + the `T` body | `404` ProblemDetails (the route refuses the `null`) |
| `T or E` | `200` + the tagged `T` arm | the error's mapped status + its declared body |

```ts
// node — query One { id: Order id }  queryHandler One(q: One): Order
const o = await orders.getById(q.id);     // absent → AggregateNotFoundError → 404
return answer(c, orderWire(o), 200);
```

### `T?` as a query return

`T?` is the one "may be missing" type ([D-ABSENCE-MODEL](../decisions/D-ABSENCE-MODEL.md)): `Order or none` and `Order?` are the same type, legal in every position.

```ddd
context Sales {
  aggregate Order is optimisticallyConcurrent, has crud { ref: string }
  criterion ByRef(ref: string) of Order = this.ref == ref
  query OrderByRef { ref: string }
  queryHandler OrderByRef(q: OrderByRef): Order? {
    return Order.find(ByRef(q.ref))
  }
}
```

As a query return it answers the success body at `200` and a `404` ProblemDetails on a miss. As a payload field it is `null` when absent, never a tagged `{ "type": "none" }` object. A `none` stays a tagged variant only beside two or more present variants (`string or int?` is `union[string, int, none]`).

::: tabs backend
== node
```ts
// http/salesApi-routes.ts — 200 OrderResponse | 404, no discriminator
const readOrders = (await orders.findByRef(ref, { limit: 1 }))[0] ?? null;
const found = readOrders;
if (found == null) throw new AggregateNotFoundError("not_found");
return answer(c, orderWire(found), 200);
```
== python
```python
# app/<context>/service.py
read_orders = __read_orders_hits[0] if __read_orders_hits else None
__found = read_orders
if __found is None:
    raise AggregateNotFoundError("not_found")
```
== java
```java
// api/SalesApiRoutesController.java
var result = orderByRefHandler.handle(ref);
if (result == null) throw new AggregateNotFoundException("not_found");
return ResponseEntity.ok(result == null ? null : (result) == null ? null : OrderResponse.from((result)));
```
::: end

The tagged-wire machinery — `z.discriminatedUnion("type", …)` / `[JsonPolymorphic]` / `@JsonTypeInfo` — backs the anonymous `A or B` union in the return positions [the position table](#where-a-type-form-may-appear) admits. The full union surface (variant kinds, precedence, the `loom.union-*` validators) lives in [Payloads & unions](09-payloads-and-unions.md) and [`../payloads.md`](../payloads.md).
