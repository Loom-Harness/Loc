# 5. Expressions

The one expression language shared by invariants, derived fields, operation bodies, `criterion` and `retrieval` predicates, projection `select` clauses, and page bodies. Every backend consumes the *same* fully-resolved `ExprIR` — names already carry a `refKind`, member accesses a `receiverType`, calls a `callKind` — so the only thing that differs across targets is leaf spelling: operator syntax, money arithmetic, and collection-op shape. This chapter shows that divergence directly.

> **Grammar:** `Expression` (`Lambda` · `MatchExpr` · `TernaryExpr`), `OrExpr`..`MultiplicativeExpr`, `UnaryExpr`, `PostfixExpr` / `PostfixSuffix` (`MemberSuffix` / `CallSuffix`) / `WithExpr`, `CallArg`, `PrimaryExpr` (`LiteralExpr`, `NowExpr`, `ThisRef`, `IdRef`, `NameRef`, `ParenExpr`, `ListLit`, `TemplateString` / `TemplateHole`, `PrimitiveConversion`, `BuilderCall`, `ObjectLit`), `MatchSubject` (`AwaitExpr`), `VariantArm` · **Validators:** `loom.ternary-condition` / `loom.ternary-branches`, `loom.intrinsic-*`, `loom.interp-format-unknown` / `loom.interp-format-invalid` / `loom.interp-hole-type` / `loom.interp-format-in-domain`, `loom.intrinsic-format-pattern`, `loom.duration-arity` / `loom.duration-arg-type`, `loom.distinct-non-scalar` / `loom.avg-non-numeric` / `loom.join-non-string` / `loom.reduction-non-comparable` / `loom.bare-collection-accessor`, `loom.collection-op-in-ui` / `loom.frontend-collection-op-unsupported`, `loom.user-visible-concat`, `loom.match-*`, `loom.money-literal-malformed`, `loom.copy-*`, `loom.unknown-name` / `loom.unknown-member` / `loom.unknown-user-claim`, `loom.call-arg-count` / `loom.call-arg-type` / `loom.call-arg-unknown` / `loom.call-arg-duplicate` (`src/language/validators/types.ts`, `temporal.ts`, `template.ts`, `match.ts`, `i18n-strings.ts`, `statements.ts`) · **Lowering:** [`lower-expr.ts`](../../src/ir/lower/lower-expr.ts); shared dispatch in [`_expr/target.ts`](../../src/generator/_expr/target.ts) · **Docs:** [`../stdlib.md`](../stdlib.md), [`../criterion.md`](../criterion.md), [top-level functions](07-invariants-derived-functions.md#top-level-functions-and-the-prelude)

How the rest of the pipeline sees an expression: the `ExprIR.kind` switch and **all** recursion live once in `renderExprWith` (`src/generator/_expr/target.ts`); each backend supplies only a leaf table (`TS_TARGET` / `CS_TARGET` / `JAVA_TARGET` / `PY_TARGET` / `ELIXIR_TARGET`). The union's kinds are `literal`, `this`, `id`, `ref`, `member`, `method-call`, `call`, `action-ref`, `lambda`, `new`, `object`, `list`, `authz-filter`, `exists`, `paren`, `unary`, `coalesce`, `binary`, `ternary`, `convert`, `primitive`, `duration`, `i18nFormat`, `modelText`, `match` (`src/ir/types/expr.ts`). The leaf-divergence axes are: operator spelling, name casing, **money arithmetic**, collection ops, `refColl.contains` membership, regex, `ref` role, and `callKind` call syntax. Every example below puts the expression inside a `derived` field or a `criterion` read so it emits; the outputs were generated from one scratch system with one deployable per backend (`node bin/cli.js generate system expr.ddd -o out`).

## Precedence & associativity

Operator precedence is encoded as a rule cascade — lowest binds last. `Expression` itself is `Lambda | MatchExpr | TernaryExpr`, so a lambda or a `match` is a whole-expression form (an argument, a `derived` body), never a binary operand.

```
Lambda / MatchExpr / TernaryExpr  x => …   match { … }   ?:   (lowest)
CoalesceExpr  ??                        (right-associative)
OrExpr        or
AndExpr       and
NotExpr       not                       (prefix)
EqualityExpr  ==  !=
ComparisonExpr <  <=  >  >=
AdditiveExpr  +  -
MultiplicativeExpr *  /  %
UnaryExpr     -                         (prefix)
PostfixExpr   .member  .member(...)  (...)  with { … }   (highest)
```

`??` is its own band between the ternary and `or` (see [Null coalescing — `??`](#null-coalescing--)); `a ?? b ?? c` is `a ?? (b ?? c)`.

`and`, `or` and `not` are words, so a rule reads as a sentence, and they are the only spelling: `&&`, `||` and `!` are refused with the word to write (`loom.removed-operator-symbol`). `not` binds weaker than a comparison and stronger than `and`: `not a == b` means `a != b`, and `not a and b` means `(not a) and b`. Negating one side of a comparison takes parentheses:

```ddd
aggregate Door is optimisticallyConcurrent {
  locked: bool
  alarm: bool
  tries: int
  derived calm: bool = not locked and tries < 3
  derived fewTries: bool = not tries > 3
  derived mismatch: bool = (not locked) == alarm
}
```

```ts
get calm(): boolean { return !this._locked && this._tries < 3; }
get fewTries(): boolean { return !(this._tries > 3); }
get mismatch(): boolean { return (!this._locked) === this._alarm; }
```

They cannot name a field, an operation or a parameter. The `or` of a union type (`Order or NotFound`) stands in a type, which an expression never follows, so the two never meet.

Binary chains are flat in the AST (`head` + parallel `ops[]` / `rest[]`), not recursive — `a + b - c` is one `BinaryChain` node that lowering folds left-associatively into nested `binary` IR nodes. Parenthesise with `( … )` to override; the paren survives lowering as a `paren` node and re-emits verbatim.

## Literals

String, integer, decimal, boolean, `null`, `now()` (the current `datetime`), `money("…")`, list literals `[a, b]`, and backtick templates (see [String interpolation](#string-interpolation)). A span of time is written with a call, `days(n)` / `hours(n)` / `minutes(n)` ([Temporal arithmetic](#temporal-arithmetic--duration)).

```ddd
aggregate Sample is optimisticallyConcurrent {
  qty: int
  note: string
  derived greeting: string = note
  derived seenNow: datetime = now()
  derived xs: string[] = ["a", "b"]
}
```

The `STRING` terminal strips its quotes (`"hi"` → the 3-char value `hi`), so anything emitting a string literal **re-quotes** (`JSON.stringify` or the target equivalent). `INT`/`DECIMAL` pass through as source-compatible numeric text; `now()` is the current-instant constructor.

::: tabs backend
== node
```ts
get seenNow(): Date { return new Date(); }
get xs(): string[] { return ["a", "b"]; }
```
== dotnet
```csharp
public DateTime SeenNow => DateTime.UtcNow;
```
== java
```java
public Instant seenNow() {
    return Instant.now();
}
```
== python
```python
@property
def seen_now(self) -> datetime:
    return datetime.now(UTC)
```
== elixir
```elixir
# derived fields are rendered inline in the controller's serializer map
"seenNow" => DateTime.utc_now(),
```
::: end

`money("10.50")` is the money literal — the string argument carries the precise decimal, parsed losslessly into each host's precise-decimal type (`decimal.js`, `System.Decimal`, `BigDecimal`, Python `Decimal`, Elixir `Decimal`). It is distinct from a lossy `decimal`; see [Money arithmetic](#money-arithmetic-closed) and [Money literals vs `money(x)` conversion](#money-literals-vs-moneyx-conversion).

`[]` is one keyword token (the array marker in `string[]`), so an empty list literal is written either `[]` or `[ ]` — both parse (`ListLit`). A bare `{ a: 1 }` (`ObjectLit`) is only meaningful in e2e test bodies as a request payload; a typed construction is `Name { … }` (`BuilderCall`, see [Statements](06-behavior-and-statements.md#let--emit)).

## String concatenation

`+` with a `string` operand is concatenation. The other operand is **implicitly stringified** when its type has a canonical string form — `int` / `long` / `decimal` / `money` / `bool`, an `enum`, an `X id`, or an aggregate that declares `derived display`. Anything else (`datetime`, a value object, a collection) is rejected by the binary type checker (`Operator '+' has incompatible operand types …`); wrap it in a `derived` that formats it, or convert with `string(x)`. The explicit and implicit forms lower identically:

```ddd
aggregate Order is optimisticallyConcurrent {
  qty: int
  derived qtyLabel: string = "qty=" + string(qty)   // same output as "qty=" + qty
}
```

::: tabs backend
== node
```ts
get qtyLabel(): string { return `qty=${this._qty}`; }
```
== dotnet
```csharp
public string QtyLabel => "qty=" + this.Qty.ToString(System.Globalization.CultureInfo.InvariantCulture);
```
== java
```java
public String qtyLabel() {
    return "qty=" + String.valueOf(this.qty);
}
```
== python
```python
@property
def qty_label(self) -> str:
    return "qty=" + str(self._qty)
```
== elixir
```elixir
"qtyLabel" => "qty=" <> to_string(record.qty),
```
::: end

In a **user-visible page slot** (`Text { "Order " + name }`, a `title:`, a button label, …) string concatenation is an error — `loom.user-visible-concat` — because a fixed English prefix cannot be reordered by a translator. Write a backtick template instead (`` `Order {name}` ``), which extracts to an ICU catalog entry; see [String interpolation](#string-interpolation) and [UI pages](15-ui-pages-structure.md).

## Arithmetic & widening

`+ - * / %` on numeric types. `int < long < decimal` widen implicitly: an `int` is assignable to a `long` or `decimal`, a `long` to a `decimal`. `+ - * %` keep the widened integer type, but **`/` on two integers is a `decimal`** (`int / int`, `int / long`, `long / long`), so `5 / 2` is `2.5` on every backend. `derived half: int = a / b` is therefore a type error. Declare the field `decimal`, or use `a.divTrunc(b)` (`int`, truncating toward zero: `(-5).divTrunc(2) == -2`). `decimal` arithmetic is exact on every backend ([RS-37](../conformance-semantics.md#rs-37--decimal-arithmetic-is-exact--01--02-is-03-on-the-wire-and-in-storage)). Mixing in a `money` operand follows the closed rules below. Sensitivity tags (`sensitive(...)`) flow through arithmetic and concatenation.

```ddd
aggregate Sample {
  n: int
  rate: decimal
  derived half: decimal = 5 / 2
  derived pages: int = n.divTrunc(2)
  derived twice: decimal = rate + rate
}
```

```ts
// node
get half(): number { return new Decimal(5).div(2).toNumber(); }
get pages(): number { return Math.trunc(this._n / 2); }
get twice(): number { return new Decimal(this._rate).plus(this._rate).toNumber(); }
```

## Money arithmetic (closed)

Money is the headline divergence axis. The type checker admits exactly:

```
money ± money                → money
money × money                → money   (exact; rounded where it is stored)
money ÷ money                → money
money × {int|long|decimal}   → money   (commutative)
money ÷ {int|long|decimal}   → money
anything else involving money → rejected
```

A money operand beside a numeric literal (`price * 2`) is admitted as money × scalar. `money % x` is rejected.

The same table holds for every exact decimal: a [`decimal(p, s)`](04-type-system.md#exact-decimals--decimalp-s) stands wherever `money` does, and any two sizes combine (`price * fx`). The operation itself is exact; the result is rounded half-even once, to the size of the field that stores it or sends it.

A bare `decimal` and an exact one never mix implicitly: `money + decimal` and `decimal ÷ money` are refused. The two bridges are the conversions `money(x)` and `decimal(x)` ([Conversions](#conversions)).

`round(places?)` on `money` and `decimal` is half-even (banker's rounding) on the exact value: `money("2.5").round()` is `2`, `money("3.5").round()` is `4`, `money("0.125").round(2)` is `0.12`. A `money` value is quantized half-even to scale 4 on the wire. The column types and the wire forms of `money` and `decimal` are in [The type system](04-type-system.md#money--precise-column-string-on-the-wire).

An invariant over `money` is checked on the server only: it is not copied into the request-validation schema, because client JavaScript cannot compare `Decimal` values with host operators.

Each backend keeps **one representation rule** for the two types, and the rendered arithmetic follows from it:

| backend | `money` | `decimal` | mixed `money × decimal` site |
|---|---|---|---|
| node | `decimal.js` `Decimal` | `number` | `Decimal` methods (`plus`/`minus`/`times`/`div`/`mod`), the `number` operand is accepted as-is |
| dotnet | `decimal` | `decimal` | native operators |
| java | `BigDecimal` | `BigDecimal` | `add`/`subtract`/`multiply`/`divide(…, MathContext.DECIMAL128)` |
| python | `Decimal` | `float` | the `float` is re-wrapped: `Decimal(str(x))` |
| elixir | `Decimal` | `Decimal` | `Decimal.mult`/`add`/… |

`decimal` narrows at the wire boundary on the typed-serializer backends (`double` on .NET/Java, `Decimal.to_float` on Elixir, `float` in Python), while `money` stays a string — see [The type system](04-type-system.md#money--precise-column-string-on-the-wire).

```ddd
aggregate Order is optimisticallyConcurrent {
  subtotal: money
  taxRate: decimal
  derived tax: money   = subtotal * taxRate
  derived total: money = subtotal + tax
}
```

The same two lines, `subtotal * taxRate` and `subtotal + tax`:

::: tabs backend
== node
```ts
// decimal.js: operators are methods
get tax(): Decimal { return this._subtotal.times(this._taxRate); }
get total(): Decimal { return this._subtotal.plus(this.tax); }
```
== dotnet
```csharp
// System.Decimal: native operators, precise
public decimal Tax => this.Subtotal * this.TaxRate;
public decimal Total => this.Subtotal + this.Tax;
```
== java
```java
public BigDecimal tax() {
    return this.subtotal.multiply(this.taxRate);
}
public BigDecimal total() {
    return this.subtotal.add(this.tax());
}
```
== python
```python
# decimal is a float; it is re-wrapped at the arithmetic site so Decimal never meets float
@property
def tax(self) -> Decimal:
    return self._subtotal * Decimal(str(self._tax_rate))
@property
def total(self) -> Decimal:
    return self._subtotal + self.tax
```
== elixir
```elixir
"tax" => round_money(Decimal.mult(record.subtotal, record.tax_rate)),
```
::: end

Money **comparison** diverges the same way. In a derived field, `subtotal > money("100.00")`:

::: tabs backend
== node
```ts
this._subtotal.gt(new Decimal("100.00"))
```
== dotnet
```csharp
this.Subtotal > 100.00m
```
== java
```java
this.subtotal.compareTo(new BigDecimal("100.00")) > 0
```
== python
```python
self._subtotal > Decimal("100.00")
```
== elixir
```elixir
Decimal.compare(record.subtotal, Decimal.new("100.00")) == :gt
```
::: end

Inside a `criterion … = this.subtotal > money("100.00")` the same predicate is pushed down to the query layer instead — `gt(schema.orders.subtotal, "100.00")` (Drizzle), `x.Subtotal > 100.00m` (EF), `where e.subtotal > 100.00` (JPQL), `OrderRow.subtotal > Decimal("100.00")` (SQLAlchemy), `where: record.subtotal > 100.00` (Ecto). Java division emits `divide(r, MathContext.DECIMAL128)` (a bare `BigDecimal.divide` throws on non-terminating expansions), and the `==`/`!=`/`<`… set maps to `compareTo(...) </==/> 0`; Elixir native code maps `<=` to `Decimal.compare(...) in [:lt, :eq]`.

## `Money` and `Currency` — operators

`Money` (`{ amount: money, currency: Currency }`) and `Currency` (the ISO 4217 codes, written bare: `EUR`) are built in ([`stdlib.md`](../stdlib.md#money-and-currency)); declaring either name is refused (`loom.parse-error`). The currency check comes first: two different codes are a domain error, answered `422` with code `problem.currency-mismatch`.

| Operation | Result |
|---|---|
| `Money ± Money` | `Money` |
| `Money × {int\|long\|decimal}` (either order), `Money ÷ {int\|long\|decimal}` | `Money` |
| `Money ÷ Money` | `decimal` (a ratio) |
| `< <= > >=` | `bool` |
| `== !=` | by value: `10 == 10.00`, and two currencies are unequal, never an error |

Anything else over `Money` is refused (`src/util/money-algebra.ts`). `Money.zero(c)` is no amount in currency `c`, usable as a field default. `xs.sum(l => l.price)` over a `Money` projection is `Money?` (absent on an empty list). `xs.sum(l => l.price, zero: Money.zero(c))` is `Money` in currency `c`, and every element is checked against it (`loom.currency-mismatch`, 422).

```ddd
aggregate Invoice {
  total: Money
  billing: Currency = EUR
  contains lines: Line[]
  derived sum: Money = lines.sum(l => l.price, zero: Money.zero(billing))
  operation add(line: Money) { total := total + line }
  entity Line { price: Money }
}
```

```ts
// node
public add(line: Money): void {
  this._total = ((a: Money, b: Money): Money => { if (a.currency !== b.currency) throw DomainError.currencyMismatch(); return new Money(a.amount.plus(b.amount), a.currency); })(this._total, line);
  this._assertInvariants();
}
```

The operators, `Money.zero` and the `Money` sum render on node. A frozen backend refuses them (`loom.target-frozen-unsupported`). A `Money` field, its construction and its equality render on every backend as ordinary value-object and enum code.

## Comparison, logical & unary

`< <= > >= == !=` and `and`, `or`, `not` over `bool` operands; prefix `-` (negate).

```ddd
aggregate Order is optimisticallyConcurrent {
  subtotal: money
  qty: int
  derived isBig: bool = subtotal > money("100.00") and qty >= 5
}
```

::: tabs backend
== node
```ts
// == / != become === / !== in TS; `and` becomes &&
get isBig(): boolean { return this._subtotal.gt(new Decimal("100.00")) && this._qty >= 5; }
```
== dotnet
```csharp
public bool IsBig => this.Subtotal > 100.00m && this.Qty >= 5;
```
== java
```java
public boolean isBig() {
    return this.subtotal.compareTo(new BigDecimal("100.00")) > 0 && this.qty >= 5;
}
```
== python
```python
# `and` / `or` stay `and` / `or`
@property
def is_big(self) -> bool:
    return self._subtotal > Decimal("100.00") and self._qty >= 5
```
== elixir
```elixir
"isBig" => Decimal.compare(record.subtotal, Decimal.new("100.00")) == :gt and record.qty >= 5,
```
::: end

The leaf differences here: TS rewrites `==`→`===`, the TypeScript, C# and Java backends spell `and`→`&&`, and non-money `==`/`>=` stay as native operators on every backend.

An `X id` compares with an `X id`, and with a text literal that is a well-formed id. Any other text is `loom.compare-type-mismatch`: no id equals it, so the comparison would have one answer. Test for a missing id with `null`:

```ddd
precondition currentTenant == "00000000-0000-4000-8000-0000000000a1"   // ok
precondition currentTenant != null                                     // ok
precondition currentTenant != ""                                       // error: "" is not an id
```

```ts
work.caller.user.operatingTenant === "00000000-0000-4000-8000-0000000000a1"
```

Two lists compare with `==` / `!=` element by element, in order: the lengths match and each element equals the one at the same position.

## Ternary & `match`

`cond ? a : b` is the inline conditional. The condition must be `bool` (`loom.ternary-condition`) and the branches must **join** — one assignable to the other, both numeric, an optional and its inner, or a `null` literal against an optional (`loom.ternary-branches`: `qty > 0 ? "a" : 1` has no join). A null test in the condition **narrows** the tested value in the branch it proves safe ([Null narrowing](#null-narrowing)).

`match { c1 => v1, c2 => v2, else => f }` is the predicate-arm form — the first arm whose `cond` is `true` wins; `else` is the fallthrough. A value needs it (`loom.match-no-else`), also when the conditions happen to cover every case: write the last one as `else`, or `else => null` where the value may be absent. Arms that build page elements may leave it out, and the page then shows nothing. `match subject { Variant b => v, … }` is the **variant-match** form over an `or`-union value: each arm names a variant type and optionally binds it (narrowed); the subject must be a simple name or member read, not a call (`loom.match-subject-not-simple` — bind it with `let` first), must be a union or a `T?` (a `T?` is a presence check: the `T` arm runs when there is a value, `else` when there is none; anything else is `loom.match-non-union-subject`), and must cover every variant or carry `else` (`loom.match-non-exhaustive`, `loom.match-unknown-variant`, `loom.match-duplicate-variant`). See [Payloads & unions](09-payloads-and-unions.md) for unions and [UI primitives](16-ui-walker-primitives.md#match-in-markup--the-ternaryblock-split) for `match` in markup.

`match subject { Value => v, … }` over an **enum value** names the enum's values in its arms:

```ddd
enum Status { Draft, Placed, Shipped }
aggregate Order is optimisticallyConcurrent {
  status: Status
  priority: Priority?
  derived stage: string = match status { Draft => "draft", Placed => "placed", Shipped => "done" }
  derived urgency: string = match priority { High => "urgent", null => "not set", else => "normal" }
}
```

```ts
get stage(): string { return (this._status === Status.Draft ? "draft" : (this._status === Status.Placed ? "placed" : "done")); }
```

An arm may be qualified (`Status.Draft`) and binds nothing. Where the subject may be absent, `null` is a case like the values. Every case needs an arm, or the `match` ends in `else` (`loom.match-non-exhaustive` names the ones that are missing); an enum that gains a value therefore fails the build at each `match` that lists them. A second arm for a value is `loom.match-duplicate-variant`, and a name the enum does not have, or a `null` arm on a value that is never absent, is `loom.match-unknown-variant`. The frozen targets refuse the form (`loom.target-frozen-unsupported`).

Where an expected type is declared (a return, an assignment, an argument, a record or `emit` field, a condition), every branch of a `match`, `?:` or `??` has to fit it on its own, not only the branches' common type; the diagnostic names the branch that does not. `match { x => kind, else => 3 }` as a `string or Rejected` result is refused for `else => 3`.

```ddd
aggregate Order is optimisticallyConcurrent {
  qty: int
  status: Status
  derived label: string = qty > 0 ? "has items" : "empty"
  derived stage: string = match {
    status == Status.Draft  => "draft",
    status == Status.Placed => "placed",
    else                    => "done"
  }
}
```

`match` has no native equivalent on most backends, so it lowers to a **right-folded chain of ternaries** — except Elixir, which renders a real `cond do` block:

::: tabs backend
== node
```ts
get label(): string { return this._qty > 0 ? "has items" : "empty"; }
get stage(): string { return (this._status === Status.Draft ? "draft" : (this._status === Status.Placed ? "placed" : "done")); }
```
== dotnet
```csharp
public string Label => this.Qty > 0 ? "has items" : "empty";
public string Stage => (this.Status == Status.Draft ? "draft" : (this.Status == Status.Placed ? "placed" : "done"));
```
== java
```java
public String label() {
    return this.qty > 0 ? "has items" : "empty";
}
public String stage() {
    return (this.status == Status.Draft ? "draft" : (this.status == Status.Placed ? "placed" : "done"));
}
```
== python
```python
# ternary becomes `a if cond else b`; match folds into nested ternaries
@property
def label(self) -> str:
    return ("has items" if self._qty > 0 else "empty")
@property
def stage(self) -> str:
    return ("draft" if self._status == Status.Draft else ("placed" if self._status == Status.Placed else "done"))
```
== elixir
```elixir
"label" => if record.qty > 0, do: "has items", else: "empty",
"stage" => cond do
    record.status == :Draft -> "draft"
    record.status == :Placed -> "placed"
    true -> "done"
  end,
```
::: end

## Null narrowing

A `T?` is not usable where a `T` is required. A member read on a `T?` receiver is `loom.nullable-receiver` (a field read in a `ui` body is spelled null-safe and passes). Putting a `T?` into a non-optional slot is an error too: an assignment (`loom.assign-type-mismatch`), a call argument (`loom.call-arg-type`), a value-object or part field (`loom.construction-field-type`), an `emit` field (`loom.emit-field-type`) or an `Agg.create(…)` argument (`loom.create-field-type`).

A **null test is the guard**. These narrow:

| Guard | Narrowed region |
|---|---|
| `x != null ? … : …` | the then-branch |
| `x == null ? … : …` | the else-branch (`null` may sit on either side) |
| `x != null and …`, `x == null or …` | the later operands |
| `x ?? y` | `x` when present, else `y` |
| `if`, `precondition`, early `return` / `fail` in a body | see [Null narrowing in a body](06-behavior-and-statements.md#null-narrowing-in-a-body) |

```ddd
aggregate Folder {
  name: string
  path: string?
  derived full: string = path != null ? path + "." + name : name
  derived named: bool = path != null and path.length > 0
}
```

```ts
// node — narrowing changes only what type-checks, not the emitted expression
get full(): string { return this._path !== null ? this._path + "." + this._name : this._name; }
get named(): boolean { return this._path !== null && [...this._path].length > 0; }
```

.NET is the one backend whose output changes. In a ternary, when the narrowed branch is exactly the tested path and C# models it as `Nullable<T>` (an id, enum, number, `bool`, `datetime`, `guid`), the branch gets `.Value`, unless the other branch is a bare `null`:

```ddd
let t = Ticket.create(requester: currentUser.customerId != null ? currentUser.customerId : cmd.onBehalfOf)
```

```csharp
var t = Ticket.Create(requester: currentUser.CustomerId != null ? currentUser.CustomerId.Value : command.OnBehalfOf);
```

These do **not** narrow:

- a negated test (`not path == null`);
- a `let` that copies the optional;
- a use spelled differently from the test (`this.path != null ? path.trim() : ""`);
- a ternary branch that calls an `operation`, or any member that is not a scalar intrinsic or a collection operation: it could change the tested field. A bare call of anything else changes nothing (a `function`, a value-object constructor, `minutes(n)`), so `limit != null ? t + minutes(limit) : null` narrows;
- a `requires`.

### Comparing a value that may be absent

A comparison needs no guard. An equality is null-safe (both absent are equal, one absent is unequal). An ordering (`<` `<=` `>` `>=`) with an absent side is **false**, so `not fee > money("5")` is **true** when `fee` is absent. Write `fee == null or fee <= money("5")` when absent must mean something else. This holds for every optional number, text and instant on `node` and React. An invariant reads the same way: `invariant n <= 10` on an `int?` refuses a row without `n`, so write `n == null or n <= 10` when it may stay empty.

```ddd
fee: money?
derived feeOverFive: bool = fee > money("5")      // false when fee is absent
```

::: tabs backend
== node
```ts
get feeOverFive(): boolean { return ((this._fee)?.gt(new Decimal("5")) ?? false); }
```
== java
```java
return ((java.util.function.BiPredicate<java.math.BigDecimal, java.math.BigDecimal>) (loomL, loomR) -> loomL != null && loomR != null && loomL.compareTo(loomR) > 0).test(this.fee, new BigDecimal("5"));
```
::: end

## Null coalescing — `??`

`a ?? b` is `a` unless it is null, else `b`. It works wherever the ternary does, evaluates `a` once and `b` only when `a` is null, and narrows exactly as a null-test ternary does. It binds looser than `or` and tighter than `? :`, and is right-associative.

```ddd
aggregate Task is optimisticallyConcurrent {
  note: string
  lastNote: string?
  derived label: string = lastNote ?? note
}
```

::: tabs backend
== node
```ts
get label(): string { return (this._lastNote ?? this._note); }
```
== dotnet
```csharp
public string Label => (this.LastNote ?? this.Note);
```
== java
```java
public String label() {
    return java.util.Optional.ofNullable(this.lastNote).orElseGet(() -> this.note);
}
```
== python
```python
def label(self) -> str:
    return [__c if __c is not None else self._note for __c in (self._last_note,)][0]
```
== elixir
```elixir
"label" => (case record.last_note do nil -> record.note; value -> value end)
```
::: end

## Member access & calls

`a.b` reads a member; `a.b(x)` is a method call; bare `f(x)` is a free / function call. The chain rule is `PrimaryExpr (MemberSuffix | CallSuffix)+`, optionally closed by an `ignoring` clause on a repository read (see [Repositories](10-repositories-and-queries.md#ignoring--capability-filter-bypass)). Every call is tagged at lowering with a `callKind` — `function`, `workflow-fn`, `value-object-ctor`, `private-operation`, `resource-op`, `remote-api-op`, `repo-read`, `domain-service`, `action`, `store-action`, `free` — and every `ref` with a `refKind` — `param`, `let`, `lambda`, `this-prop`, `this-vo-prop`, `this-derived`, `helper-fn`, `workflow-fn`, `enum-value`, `current-user`, `resource`, `store-field`, `match-binding` — so the backend never re-resolves; it just spells the resolved form.

Field reads inside a body may be written bare (`subtotal`) or `this`-qualified (`this.subtotal`); both lower to a `this-prop` ref. A bare backing-field read becomes `this._field` (private) inside the aggregate class on TS, the public getter on .NET/Java, `self._field` in Python, `record.field` on Elixir. Enum members render as `Status.Draft` (`:Draft` on Elixir). Calls are arity- and type-checked (`loom.call-arg-count` / `loom.call-arg-type`); an unresolved name or member is `loom.unknown-name` / `loom.unknown-member`, a member read on a **primitive** receiver is `loom.unknown-primitive-member` (below), and a method call on an aggregate, part, value object or record that declares no such method is `loom.unknown-method`. The principal has its own code: `currentUser.<x>` where `x` is not a field of the system's `user { … }` block is `loom.unknown-user-claim` — the generated backend's `UserClaims` type is emitted from exactly that block, so an undeclared claim would otherwise reach it verbatim and break its compile. `CallArg` admits an optional `name:` prefix (`Form(state: order)`) for named arguments — threaded into `argNames`; renderers that don't care ignore it.

A call to a sibling `function` or `private operation` is a bare `recompute()` in the source and lowers to `this.recompute()` (TS/.NET/Java) or `self._recompute()` (Python); see [Behavior](06-behavior-and-statements.md#operation--a-mutating-method).

An `X id` names a row and does not load it, so a member is never read through one: `owner.name` on `owner: Owner id` is `loom.member-through-id` in every body of a context.

```ddd
aggregate Folder is optimisticallyConcurrent {
  owner: Owner id
  derived ownerName: string = owner.name      // error: loom.member-through-id
}

// A handler loads the row by naming the aggregate.
commandHandler Greet(cmd: Greet): Greeting {
  let folder = Folder.get(cmd.folder)
  let owner = Owner.get(folder.owner)
  return Greeting { text: owner.name }
}

// A projection joins it.
projection FolderList {
  ownerName: string
  from Folder as f join Owner as o on f.owner
  select ownerName = o.name
}
```

A derived value, an invariant, a function and an operation with its gates see their own row only: the handler that loads the other row passes the value in as a parameter. A fold of a projection takes it from the event.

### Named call arguments

A call binds its arguments to the callee's parameters by position, or by name when written `name: value`. This holds for every callee with declared parameters (a `function`, an `operation`, a domain-service or `port` operation, a `criterion`, `retrieval`, `policy` or parameterised `projection`, a page, component or store `action`, a resource verb) and in every body that can write the call. Names may come in any order; the call means the same as the positional spelling:

```ddd
function g(a: int, b: int): int = a - b
function f(): int = g(b: 1, a: 2)    // = g(2, 1)
```

```ts
public f(): number { return this.g(2, 1); }
```

On a row a handler loaded, `e.two(b: 1, a: c.x)` over `operation two(a: int, b: int)` generates:

```ts
twoOrder(work, e, c.x, 1);
```

A built-in callee takes its arguments by position (`navigate("/orders")`, `Order.remove(o)`, `toBe(1)`), and a name there is refused with the same code; a read by id may write `id:`.

A name that is not a parameter is `loom.call-arg-unknown`; a parameter given twice (by position and by name, or by two equal names) is `loom.call-arg-duplicate`; the count is still `loom.call-arg-count`.

A bare name resolves in this order: `currentUser` / `currentTenant` (nothing shadows them), then a parameter, `let` or lambda parameter, then a `resource` of the context, then a field, `derived` or `function` of the enclosing type, then an enum value.

### Construction

`Name { field: value, … }` builds a value object or a contained part; a value object also takes its fields by position. A part's `id` and parent id are filled in for you. Fields are checked at the site ([Invariants](07-invariants-derived-functions.md#construction-is-checked-before-the-floor-runs)).

```ddd
operation add(q: int) {
  lines += Line { qty: q }
  size := Size { 1, q }
}
```

```ts
// node
this._lines.push(Line._create({ id: Ids.newLineId(), parentId: this._id, qty: q }));
this._size = new Size(1, q);
```

### Copy with changes — `x with { … }`

`x with { field: value, … }` is a new value of `x`'s type: the named fields hold the new values, every other field holds what `x` holds, and `x` stays as it was. It works on a value object and on a payload record (`payload`, `command`, `query`, `response`, `error`). A value object's invariants run on the result, as for any construction.

```ddd
valueObject Geo { lat: int  lng: int  invariant lat <= 90 }
valueObject Addr { street: string  zip: string?  tags: string[]  geo: Geo }
aggregate Home has crud {
  addr: Addr
  operation move(street: string) { addr := addr with { street: street } }
  operation turn(lat: int) { addr := addr with { geo: addr.geo with { lat: lat } } }   // 91 answers 422
}
```

```ts
// node
this._addr = new Addr(street, this._addr.zip, [...this._addr.tags], this._addr.geo);
this._addr = new Addr(this._addr.street, this._addr.zip, [...this._addr.tags], new Geo(lat, this._addr.geo.lng));
```

It binds as tightly as a member access, so `a == b with { … }` changes `b`. The block statement [`with currentTenant = x { … }`](../tenancy.md) puts a name after `with` and is never read as this form.

- `x` is any expression, and it is evaluated once: `base() with { street: s }`, `(n > 0 ? a : b) with { street: s }`. A choice goes in parentheses, because `with` binds tighter.
- `x` must be there: on an `Addr?`, test it for null first (`loom.nullable-receiver`).
- An aggregate or a contained part has an identity and can't be copied (`loom.copy-not-a-value`). An aggregate changes through its operations.
- A name the type doesn't have, a value of another type, and a field named twice are errors (`loom.unknown-construction-field`, `loom.construction-field-type`, `loom.copy-duplicate-field`).
- A `test e2e` body reads the JSON the server sent, so it writes the fields out instead (`loom.copy-e2e-test-unsupported`).

It renders on node and React; a frozen target refuses it (`loom.target-frozen-unsupported`).

Aggregate reads (`Agg.get(id)`, `Agg.find(…)`, `Agg.all(…)`, `Agg.remove(x)`) are in [Repositories & queries](10-repositories-and-queries.md); the `exists` quantifier is under [`exists`](10-repositories-and-queries.md#exists--quantifying-over-another-aggregate).

## Scalar intrinsics

Primitive receivers carry a closed method catalogue ([`../stdlib.md`](../stdlib.md), regenerate with `npm run docs:stdlib`): `string` — `.length` (a member, not a call), `trim`, `toUpper`, `toLower`, `substring`, `startsWith`, `endsWith`, `contains`, `replace`, `split`, `padStart(n, fill)`, `padEnd(n, fill)`, plus the regex test `matches(re)`; `int`/`long` — `abs`, `min`, `max`, `divTrunc`; `decimal`/`money` — `abs`, `min`, `max`, `round(places?)`, `floor`, `ceil`, `format(places)`; `date` — `year`, `month`, `day`, `daysUntil`, `addDays`, `addMonths`, `addYears`, `startOfMonth`, `endOfMonth`, `monthsUntil`, `format(pattern)`; `datetime` — `startOfDay`, `toDate`, `format(pattern)`; `duration` — `toDays`, `toHours`, `toMinutes`. The catalogue is validated at the call site: `toUpper("x")` → `loom.intrinsic-arity`, `note.shout()` → `loom.intrinsic-unknown` (the message lists what *is* available), a bare `note.toUpper` → `loom.intrinsic-bare`, `startsWith(s: "a")` → `loom.intrinsic-named-arg`, `startsWith(3)` → `loom.intrinsic-arg-type`, and any intrinsic on a `T?` receiver → `loom.nullable-receiver`.

Formatting is invariant — the same text on every backend, no host locale:

| Call | Result |
|---|---|
| `string(seq).padStart(6, "0")` | `"000123"` — pads to `n` code points with `fill` repeated and cut to fit; never truncates; an empty `fill` pads nothing |
| `issued.format("yyyyMMdd")` | `"20261115"` — the tokens `yyyy MM dd HH mm ss`, other letters quoted (`'T'`, `''` is a quote); a `datetime` prints in UTC; the pattern must be a literal in this set (`loom.intrinsic-format-pattern`), and a `date` has no `HH`/`mm`/`ss` |
| `amount.format(2)` | `"2.66"` for `2.665` — exactly `places` decimals, rounded half-even, `.` separator, no grouping, never `-0.00` |

A member *read* on a primitive is judged against that same catalogue plus the one field-shaped scalar member (`string.length`) — a primitive is a value, not a record, so anything else it is asked for does not exist (`loom.unknown-primitive-member`). The message lists what *is* reachable; `money` and `json` and `File` get their own wording, because for each the fix is to declare a record (or to use the primitive that renders the value), not to correct a spelling. Membership outranks nullability: one optional level is unwrapped first, so `nickname.length` on a `string?` stays legal and the deref is `loom.nullable-receiver`'s business.

```ddd
aggregate Cover is optimisticallyConcurrent {
  limit: money
  deductible: money
  invariant limit.amount > deductible.amount   // ❌ loom.unknown-primitive-member
}
```

```text
9:23 error: 'amount' is not a member of 'money'. 'money' is a PRIMITIVE — a precise
decimal (decimal.js / decimal / BigDecimal / Decimal per backend), not a record: it
carries an amount and nothing else, so it has no '.amount' and no '.currency' to read.
Available on 'money': abs, min, max, round, floor, ceil, format. Compare or arithmetic the
value directly ('limit > deductible'); if you wanted an amount with its currency, type
the field with the built-in 'Money' ('{ amount: money, currency: Currency }').
```

Write the comparison on the values themselves:

```ddd
aggregate Cover is optimisticallyConcurrent {
  limit: money
  deductible: money
  invariant limit > deductible                 // ✅
}
```

```ddd
aggregate Order is optimisticallyConcurrent {
  note: string
  subtotal: money
  derived shout: string   = note.toUpper()
  derived rounded: money  = subtotal.round(2)
  derived isCode: bool    = note.matches("^[A-Z]{3}$")
}
```

::: tabs backend
== node
```ts
get shout(): string { return this._note.toUpperCase(); }
get rounded(): Decimal { return this._subtotal.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN); }
get isCode(): boolean { return /^[A-Z]{3}$/.test(this._note); }
```
== dotnet
```csharp
public string Shout => this.Note.ToUpperInvariant();
public decimal Rounded => Math.Round(this.Subtotal, 2, MidpointRounding.ToEven);
public bool IsCode => Regex.IsMatch(this.Note, "^[A-Z]{3}$");
```
== java
```java
public String shout() {
    return this.note.toUpperCase(java.util.Locale.ROOT);
}
public BigDecimal rounded() {
    return this.subtotal.setScale(2, java.math.RoundingMode.HALF_EVEN);
}
public boolean isCode() {
    return MATCHES_PATTERN_0.matcher(this.note).find();   // a hoisted static Pattern
}
```
== python
```python
@property
def shout(self) -> str:
    return self._note.upper()
@property
def rounded(self) -> Decimal:
    return self._subtotal.quantize(Decimal(1).scaleb(-(2)), rounding="ROUND_HALF_EVEN")
@property
def is_code(self) -> bool:
    return re.search("^[A-Z]{3}$", self._note) is not None
```
== elixir
```elixir
"shout" => String.upcase(record.note),
"rounded" => round_money(Decimal.round(record.subtotal, 2, :half_even)),
"isCode" => Regex.match?(~r/^[A-Z]{3}$/, record.note),
```
::: end

**A narrowed optional receiver keeps its intrinsic mapping.** `loom.nullable-receiver` tells you to guard the call with a null-narrowing ternary, and the guarded call lowers through the same host idiom as an unguarded one:

```ddd
derived safeNote: string = note2 != null ? note2.toUpper() : "none"   // note2: string?
```

renders `this._note2.toUpperCase()` (node), `this.Note2.ToUpperInvariant()` (.NET), `this.note2.toUpperCase(java.util.Locale.ROOT)` (java), `self._note2.upper()` (python) and `String.upcase(record.note2)` (elixir).

`string.length` counts **Unicode code points** on every backend (`[...s].length` / `EnumerateRunes().Count()` / `codePoints().count()` / `len(s)` / a charlist length) — see [Invariants](07-invariants-derived-functions.md#length-counts-code-points).

## Collection operators

The closed set over a list-typed receiver: `.count`, `.first`, `.firstOrNull`, `.distinct` (members, no parens), `.sum(λ)`, `.all(λ)`, `.any(λ)`, `.where(λ)`, `.map(λ)`, `.sortBy(λ, desc?)`, `.min(λ)`, `.max(λ)`, `.avg(λ)`, `.take(n)`, `.skip(n)`, `.join(sep)`, `.contains(x)`. Typing: `count` → `int`; `sum`/`map` → the lambda's body type; `min`/`max`/`firstOrNull` → optional; `avg` → `money?` for a money projection else `decimal?`. Gates: `.sum` without a lambda is `loom.bare-collection-accessor`; `.distinct` over entities / id references is `loom.distinct-non-scalar`; `.join` over a non-string list is `loom.join-non-string`; `.min`/`.max` over a non-comparable projection is `loom.reduction-non-comparable`; `.avg` over a non-numeric one is `loom.avg-non-numeric`. Each is flagged `isCollectionOp` at lowering and lowered to the host's idiom — there is no shared runtime.

| Form | Returns | Notes |
|---|---|---|
| `xs.count` | `int` | |
| `xs.sum(x => e)` | type of `e` | `Money` sums have their own rules [above](#money-and-currency--operators) |
| `xs.all(p)`, `xs.any(p)`, `xs.contains(x)` | `bool` | |
| `xs.where(p)`, `xs.sortBy(k, desc?)`, `xs.take(n)`, `xs.skip(n)`, `xs.distinct` | `T[]` | |
| `xs.map(x => e)` | `U[]` | |
| `xs.first` | `T` | the list must not be empty: an empty one raises on every backend (a sanitized 500); `firstOrNull` is the total form |
| `xs.firstOrNull` | `T?` | |
| `xs.min(x => e)`, `xs.max(x => e)` | `e?` | the smallest / largest **value** of `e`, not the element; `null` on empty. For the element: `xs.where(x => x.score == xs.max(y => y.score)).firstOrNull` |
| `xs.avg(x => e)` | `decimal?` (`money?` over money) | `null` on empty |
| `xs.join(sep)` | `string` | string elements |

**One sort order.** `sortBy` sorts by the same rule as a database `sort:` on every target ([`src/ir/plan/sort-order.ts`](../../src/ir/plan/sort-order.ts)): stable (descending keeps ties in order); text by **code point** (no locale, no case folding — the database sorts with `COLLATE "C"`); an enum by its member **name**, not declaration order; an absent key **last** ascending and first descending. Several keys reuse the query's `sort:` items — `xs.sortBy(sort: [status, code desc])` — which lower to chained single-key sorts, last key first (a stable sort applied last-key-first is the multi-key order).

**Page bodies take the reshaping ops only.** The ops that RESHAPE a collection — `count`, `where`, `any`, `all`, `map`, `sortBy`, `take`, `skip`, `join` — have a real renderer on every frontend (React / Vue / Svelte / Angular / Feliz / Flutter, and the Phoenix LiveView walker), so `rows.where(o => o.open).count` is an ordinary page expression. The other eight (`sum`, `min`, `max`, `avg`, `first`, `firstOrNull`, `distinct`, `contains`) are refused in a page / component / store body with `loom.frontend-collection-op-unsupported` (`src/ir/validate/checks/ui-checks.ts`), because the frontends disagree on how the RESULT is represented (`money` is a `Decimal` object on the JS frontends and Phoenix but a native scalar on Feliz and Flutter; emptiness and value equality differ). Compute the value in an aggregate `derived` or a `projection`, and bind the result in the page. The filter op is spelled `where`; `filter` is not a Loom op ([`stdlib.md`](../stdlib.md)).

```ddd
aggregate Order is optimisticallyConcurrent {
  notes: string[]
  contains lines: Line[]
  derived lineCount: int    = lines.count
  derived grandTotal: money = lines.sum(l => l.amount)
  derived allPositive: bool = lines.all(l => l.amount > money("0.00"))
  derived bigLines: Line[]  = lines.where(l => l.amount > money("10.00"))
  derived maxAmount: money? = lines.max(l => l.amount)
  derived noteList: string  = notes.join(", ")
  derived hasTag: bool      = notes.contains("vip")
  entity Line { amount: money }
}
```

::: tabs backend
== node
```ts
get lineCount(): number { return this._lines.length; }
get grandTotal(): Decimal { return (this._lines).reduce((acc, x) => acc.plus(((l) => l.amount)(x)), new Decimal(0)); }
get allPositive(): boolean { return (this._lines).every((l) => l.amount.gt(new Decimal("0.00"))); }
get bigLines(): Line[] { return (this._lines).filter((l) => l.amount.gt(new Decimal("10.00"))); }
get maxAmount(): Decimal | null { return ((this._lines).length ? (this._lines).map((l) => l.amount).reduce((a, b) => (b.gt(a) ? b : a)) : null); }
get noteList(): string { return (this._notes).join(", "); }
get hasTag(): boolean { return (this._notes).includes("vip"); }
```
== dotnet
```csharp
public int LineCount => this.Lines.Count;
public decimal GrandTotal => (this.Lines).Sum(l => l.Amount);
public bool AllPositive => (this.Lines).All(l => l.Amount > 0.00m);
public List<Line> BigLines => (this.Lines).Where(l => l.Amount > 10.00m).ToList();
public decimal? MaxAmount => ((this.Lines).Count == 0 ? (decimal?)null : (this.Lines).Max(l => l.Amount));
public string NoteList => string.Join(", ", (this.Notes));
public bool HasTag => (this.Notes).Contains("vip");
```
== java
```java
public int lineCount() { return this.lines.size(); }
public BigDecimal grandTotal() { return this.lines.stream().map(l -> l.amount()).reduce(BigDecimal.ZERO, BigDecimal::add); }
public boolean allPositive() { return this.lines.stream().allMatch(l -> l.amount().compareTo(new BigDecimal("0.00")) > 0); }
public List<Line> bigLines() { return this.lines.stream().filter(l -> l.amount().compareTo(new BigDecimal("10.00")) > 0).toList(); }
public BigDecimal maxAmount() { return this.lines.stream().map(l -> l.amount()).max(java.util.Comparator.naturalOrder()).orElse(null); }
public String noteList() { return String.join(", ", this.notes); }
public boolean hasTag() { return this.notes.contains("vip"); }
```
== python
```python
def line_count(self) -> int: return len(self._lines)
def grand_total(self) -> Decimal: return sum(((lambda l: l.amount)(__x) for __x in self._lines), Decimal(0))
def all_positive(self) -> bool: return all((lambda l: l.amount > Decimal("0.00"))(__x) for __x in self._lines)
def big_lines(self) -> list[Line]: return [__x for __x in self._lines if (lambda l: l.amount > Decimal("10.00"))(__x)]
def max_amount(self) -> Decimal | None: return max(((lambda l: l.amount)(__x) for __x in self._lines), default=None)
def note_list(self) -> str: return ", ".join(self._notes)
def has_tag(self) -> bool: return "vip" in self._notes
```
== elixir
```elixir
"lineCount" => Enum.count(record.lines),
"grandTotal" => round_money(Enum.reduce(Enum.map(record.lines, fn l -> l.amount end), Decimal.new(0), &Decimal.add/2)),
"allPositive" => Enum.all?(record.lines, fn l -> Decimal.compare(l.amount, Decimal.new("0.00")) == :gt end),
"bigLines" => Enum.filter(record.lines, fn l -> Decimal.compare(l.amount, Decimal.new("10.00")) == :gt end),
"maxAmount" => round_money(Enum.max(Enum.map(record.lines, fn l -> l.amount end), &(Decimal.compare(&1, &2) != :lt), fn -> nil end)),
"noteList" => Enum.join(record.notes, ", "),
"hasTag" => Enum.member?(record.notes, "vip"),
```
::: end

`.first` / `.firstOrNull` are spelled per backend: a checked `xs[0]` that throws on empty / `(xs[0] ?? null)` (TS), `.First()` / `.FirstOrDefault()` (.NET), `xs.get(0)` / `xs.stream().findFirst().orElse(null)` (Java), `xs[0]` / `(xs[0] if xs else None)` (Python), `hd(xs)` / `List.first(xs)` (Elixir). Money-typed lambdas ride the money rules above (Java `compareTo`, TS `.gt`, Elixir `Decimal.compare`), so a `.sum` over money seeds `new Decimal(0)` / `BigDecimal.ZERO` / `Decimal(0)` rather than `0`.

### Adding an item — `list + item`

`list + item` is a new list with the item at its end. The list on the left stays as it was. It is the one operator on a list: the list stands on the left, one item of its element type on the right. A numeric literal takes the element type (`amounts + 5` on a `money[]`), and nothing is turned into text, so `texts + "a" + "b"` adds two items.

It is how an operation adds to a list inside a value object, which is replaced and never changed ([Assignment](06-behavior-and-statements.md#assignment-----)):

```ddd
valueObject Labels { name: string  tags: string[]  invariant tags.count <= 3 }
aggregate Card has crud {
  labels: Labels
  operation tag(t: string) {
    labels := labels with { tags: labels.tags + t }   // the fourth tag answers 422
  }
}
```

```ts
this._labels = new Labels(this._labels.name, [...this._labels.tags, t]);
```

`list + list`, `item + list` and `list - item` are refused (`loom.operator-operand-mismatch`). An item is left out with `tags.where(x => x != t)`. An `X id[]` is a set, so a member it already holds is not added twice. A list that may be absent (`T[]?`) needs a null check first.

It renders on node and React; a frozen target refuses it (`loom.target-frozen-unsupported`).

### `.contains` — membership over a reference collection

`.contains(x)` is its own divergence axis, because inside a **query filter** (a criterion body, a find's `where`) over a `X id[]` reference collection it is *not* an in-memory scan — it lowers to a join-table query against the auto-derived association.

```ddd
aggregate Product is optimisticallyConcurrent {
  name: string
  tags: Tag id[]
}
criterion ProductsTaggedWith(t: Tag id) of Product = tags.contains(t)
```

The `tags.contains(t)` filter, run as `Product.all(ProductsTaggedWith(t))` (see [Repositories](10-repositories-and-queries.md)):

::: tabs backend
== node
```ts
// Drizzle: a subquery over the product_tags join table
async taggedWith(t: Ids.TagId): Promise<Product[]> {
  const productRows = await conn.select().from(schema.products).where(inArray(schema.products.id, conn.select({ id: schema.productTags.productId }).from(schema.productTags).where(eq(schema.productTags.tagId, t))));
  // …hydrate associations, return
}
```
== dotnet
```csharp
// EF Core: an EXISTS over the join DbSet
public async Task<List<Product>> TaggedWith(TagId t, CancellationToken cancellationToken = default)
{
    var result = await _db.Products.Where(x => _db.ProductTagses.Any(__j => __j.ProductId == x.Id && __j.TagId == t)).ToListAsync(cancellationToken);
    return result;
}
```
== java
```java
// Spring Data JPQL on the element collection
@Query("select e from Product e where exists (select 1 from e.tags tags_m where tags_m = :t)")
List<Product> taggedWith(@Param("t") TagId t);
```
== python
```python
# SQLAlchemy: EXISTS over the join-table row model
rows = (await self._session.execute(select(ProductRow).where(select(ProductTagsRow).where(ProductTagsRow.product_id == ProductRow.id, ProductTagsRow.tag_id == t).exists()))).scalars().all()
```
== elixir
```elixir
# Ecto: join through the many_to_many assoc
query =
  from(record in ExApi.Orders.Product,
    join: join_row in assoc(record, :tags),
    where: join_row.id == ^t,
    distinct: true
  )
```
::: end

Outside a query filter — a `.contains(x)` over an in-memory list — the same op falls back to the plain membership idiom: `.includes` / `.Contains` / `.contains` / `x in list` / `Enum.member?` (shown as `hasTag` above).

## Lambdas

`x => expr` (single-expression body, the only form domain-logic backends render) or `x => { stmt* }` (block body — page event-handler territory, and even there an effect belongs in a named `action`, see `loom.effect-in-lambda` in [UI pages](15-ui-pages-structure.md#state--derived--action)). A block in a body of a context is refused (`loom.statement-in-lambda`), since no backend renders its statements: write an expression, or put the statements in a `for` loop. A lambda does not wait, so a call that waits for an answer is refused in one (`loom.waiting-call-in-lambda`): a port call, a resource verb, a call of another service's api, and a domain-service operation that reads. So is one in a `with { … }` copy of a computed value. Bind it with a `let` ahead of the expression, call it per row in a `for` loop, or let it take the whole list. Lambdas are pure; their body renders with the outer `this` still in scope. They appear as the argument to a collection op (`l => l.amount` above) and in page event wiring.

```ddd
derived grandTotal: money = lines.sum(l => l.amount)
```

renders the lambda inline in each backend's collection-op call — `(l) => l.amount` (TS), `l => l.Amount` (.NET), `l -> l.amount()` (Java), `lambda l: l.amount` (Python), `fn l -> l.amount end` (Elixir), as shown under [Collection operators](#collection-operators).

## Temporal arithmetic — `duration`

`days(n)`, `hours(n)`, `minutes(n)` — the **three** unit constructors of the ambient `temporal` prelude ([`src/util/temporal.ts`](../../src/util/temporal.ts)) — build a `duration`, a closed temporal algebra with `datetime`: `datetime ± duration → datetime`, `datetime − datetime → duration`, `duration ± duration → duration`, `duration × int → duration`. The constructor takes exactly one `int` (`loom.duration-arity`; `days(1.5)` is `loom.duration-arg-type` — write the finer unit, `hours(36)`). There is no `months`/`years`: a `duration` is an **absolute** millisecond span with a fixed width per unit, so every backend renders it without calendar arithmetic; calendar-relative offsets would need a distinct type. The constructors are not keywords either — they are free calls that become `duration` nodes only when the name resolves to nothing else, so a user `function days(...)` shadows the builtin. `duration` is expression-only: written as a field, parameter or return type it is refused. Carry the amount as an `int` in a fixed unit and build the span where it is used (`openedAt + hours(slaHours(priority))`). `duration + datetime` is also admitted; `duration ÷ x`, `duration × decimal` and `datetime × …` are not. A calendar `date` stays outside this algebra: two dates compare, and they move with `addDays(n)` / `daysUntil(d)` and friends; `datetime.toDate()` and `today()` cross over (see [The type system](04-type-system.md#date--a-calendar-day)). There is no time-of-day type. The `DURATION` token (`15s`, `5m`) is only the `every:` cadence of a `timerSource`, not an expression literal.

```ddd
aggregate Order is optimisticallyConcurrent {
  seenAt: datetime
  derived due: datetime = seenAt + days(3)
  derived overdue: bool = now() > due
}
```

::: tabs backend
== node
```ts
// a duration is milliseconds
get due(): Date { return new Date((this._seenAt).getTime() + (((3) * 86400000))); }
get overdue(): boolean { return new Date() > this.due; }
```
== dotnet
```csharp
public DateTime Due => this.SeenAt + TimeSpan.FromDays(3);
```
== java
```java
public Instant due() {
    return this.seenAt.plus(Duration.ofDays(3));
}
```
== python
```python
@property
def due(self) -> datetime:
    return self._seen_at + timedelta(days=(3))
```
== elixir
```elixir
"due" => DateTime.add(record.seen_at, ((3) * 86400000), :millisecond),
```
::: end

A duration becomes an `int` with `toDays()`, `toHours()` or `toMinutes()`, each cutting toward zero: `hours(-90).toDays()` is `-3`.

## String interpolation

A backtick template `` `Order {qty} x {note}` `` (`TemplateString`) interleaves literal segments with `{expr}` holes. It lowers to plain concatenation of the segments and the `string()`-converted holes, so no backend sees a new node. A hole must be a string or an implicitly stringifiable value — the same set as [concatenation](#string-concatenation); a bare `datetime` hole is `loom.interp-hole-type`. A literal brace is `\{` / `\}`, a literal backtick `` \` ``, and `\n` / `\t` / `\\` behave as in a string. A hole holds a full expression, including a nested template, but not a literal `{ … }` block (an object, `match` or construction): put that in a `derived` and interpolate it. A template is concatenation, so it cannot appear in a query predicate.

Only a backtick template inserts values. A quoted string is emitted exactly as written, so another language's placeholder in one — `"Hello ${name}"` — is the warning `loom.string-dollar-placeholder`; write `` `Hello {name}` ``, or `"\${name}"` when the characters themselves are meant. The warning fires when the braces hold an expression (an identifier path, a call, an operation) and never on the pattern of `matches`. Inside a backtick template `$` is ordinary text: `` `Total: ${amount}` `` prints a dollar sign followed by the amount.

A hole may carry an **ICU format suffix** (`TemplateHole.format`): `{total, number, ::currency/USD}`, `{n, plural, one {# item} other {# items}}`, `{kind, select, …}`, `{when, date, short}`. The suffix narrows the hole — `number`/`plural` need a numeric, `date` needs a `datetime` or a `date`, `time` a `datetime` (which *lifts* the datetime rejection), `select` takes a string or enum; an unknown format word is `loom.interp-format-unknown`, whose message names the whole admitted set — `number` (incl. `::currency/USD`, `::percent`), `date`/`time`, `plural`/`selectordinal`, `select`. Each mismatch has its own slug of `loom.interp-hole-type` (`#number-format`, `#date-format`, `#select-format`, `#not-stringifiable`). A `plural`/`select`/`selectordinal` body must be ICU every runtime renders — `loom.interp-format-invalid#syntax` for a missing `other` branch, a plural selector that is no CLDR category (`zero`/`one`/`two`/`few`/`many`/`other`) or `=N`, or unbalanced braces; `#nested-arg` for a branch that reads a value other than the hole's own (use `#`). The catalog key of such a message hashes the whole ICU body, so editing a branch re-keys it; `ddd i18n check` then judges each translation's branches against its own locale's CLDR categories (cardinal for `plural`, ordinal for `selectordinal`). In a page slot the template extracts to the i18n catalog and renders through `t()`. In domain code — a `derived`, `function`, `operation`, handler, workflow or listener body — a template is concatenation with no translation layer, so a format code there is the error `loom.interp-format-in-domain`; the plain methods print the same text on every backend (`seq.padStart(6, "0")`, `issued.format("yyyyMMdd")`, `total.format(2)` — [scalar intrinsics](#scalar-intrinsics)), and branch text is a `match` or a ternary:

```ddd
aggregate Order is optimisticallyConcurrent {
  qty: int
  note: string
  derived summary: string = `Order {qty} x {note}`
}
```

::: tabs backend
== node
```ts
get summary(): string { return `Order ${this._qty} x ${this._note}`; }
```
== dotnet
```csharp
public string Summary => "Order " + this.Qty.ToString(System.Globalization.CultureInfo.InvariantCulture) + " x " + this.Note;
```
== java
```java
public String summary() {
    return "Order " + String.valueOf(this.qty) + " x " + this.note;
}
```
== python
```python
@property
def summary(self) -> str:
    return "Order " + str(self._qty) + " x " + self._note
```
== elixir
```elixir
"summary" => "Order " <> to_string(record.qty) <> " x " <> record.note,
```
::: end

## Parsing text

`s.toInt()`, `s.toLong()`, `s.toDecimal()` and `s.toDate()` turn a `string` into a value in domain code. A parse never throws: it answers `T or ParseError`, and the caller `match`es it:

```ddd
operation read(raw: string) {
  let q = raw.toInt()
  match q {
    int v => { qty := v }
    ParseError e => { problem := string(e.expected) + ":" + string(e.reason) }
  }
}
```

```ts
// node — the call goes to the context's built-in TextParser service
const q = TextParser.toInt(raw);
switch (q.type) { case "int": … case "ParseError": … }
```

`ParseError`, its two enums and the `TextParser` service are built in: a context that parses sees them (nothing is added to its source), and declaring any of those names yourself is `loom.intrinsic-parse`.

```ddd
error ParseError { input: string  expected: ParseTarget  reason: ParseFailure }
enum ParseTarget { Int, Long, Decimal, Date }
enum ParseFailure { Empty, Malformed, OutOfRange }
```

The rules are one set, written once as the service's Loom operations, so every backend accepts the same text:

| text | reason |
| --- | --- |
| `""` | `Empty` |
| anything but the exact form — surrounding space, `+`, grouping (`1,5`), an exponent (`1e3`), `.5`, `5.`, a date not `yyyy-MM-dd` | `Malformed` |
| int outside −2147483648…2147483647; long outside int64 (−9223372036854775808…9223372036854775807); a decimal with more than 28 significant digits; a date that is no calendar day (`2026-02-29`, `2026-04-31`) or before year 1 | `OutOfRange` |

Leading zeros are allowed and do not count toward a limit (`"007"` is 7), and `"-0"` is 0. A parse method on a nullable receiver needs the usual guard (`loom.nullable-receiver`); called with arguments, or outside a context (a page, an e2e body), it is `loom.intrinsic-parse`.

## Conversions

The explicit, infallible widening/projection vocabulary — `string(x)`, `long(x)`, `decimal(x)`, `money(x)` (`PrimitiveConversion`). Admitted pairs: `string ← {int,long,decimal,money,bool,guid,datetime}`, `long ← int`, `decimal ← {int,long,money}`, `money ← {int,long,decimal}`. Fallible parses (`int("42")`, `datetime("…")`) are deliberately **not** in the vocabulary, and `json` / `File` are not stringifiable — neither has a canonical scalar form. `guid` and `datetime` do (UUID text, ISO-8601), so `string(…)` on either is infallible; the ISO form is the same text on every backend, not the host's default `toString` (which on node would be `"Mon Sep 22 2026 07:00:00 GMT+0000"` and on elixir a space-separated `"2026-01-01 00:00:00Z"`).

Note the asymmetry with **implicit** stringification (`"x " + v`, a bare interpolation hole): that stays narrower — `guid` and `datetime` must go through an explicit `string(…)`, because a reader cannot tell from `` `at {t}` `` which of several plausible formats was meant. `string(…)` makes the choice visible at the call site. The per-(from, target) leaf decides the idiom:

```ddd
aggregate Order is optimisticallyConcurrent {
  subtotal: money
  taxRate: decimal
  derived asDecimal: decimal = decimal(subtotal)   // the one lossy projection
  derived asMoney: money     = money(taxRate)
}
```

::: tabs backend
== node
```ts
get asDecimal(): number { return this._subtotal.toNumber(); }
get asMoney(): Decimal { return new Decimal(this._taxRate); }
```
== dotnet
```csharp
// money IS System.Decimal in C#, so both directions are no-ops
public decimal AsDecimal => this.Subtotal;
public decimal AsMoney => this.TaxRate;
```
== java
```java
// both are BigDecimal — no-ops
public BigDecimal asDecimal() { return this.subtotal; }
public BigDecimal asMoney() { return this.taxRate; }
```
== python
```python
@property
def as_decimal(self) -> float:
    return float(self._subtotal)
@property
def as_money(self) -> Decimal:
    return Decimal(str(self._tax_rate))   # str-wrap avoids float artifacts
```
== elixir
```elixir
"asDecimal" => decimal_to_number(record.subtotal),   # Decimal.to_float at the wire
"asMoney" => round_money(record.tax_rate),
```
::: end

`string(x)` is `String(x)` / `.ToString(InvariantCulture)` / `String.valueOf(x)` / `str(x)` / `to_string(x)`; `money(intField)` on .NET casts `(decimal)x`.

### Money literals vs `money(x)` conversion

`money(` has **one** grammar rule (`PrimitiveConversion`), and the argument decides which of two very different things you wrote:

| you write | it is | it lowers to |
|---|---|---|
| `money("10.50")` | a **literal** — the precise decimal, fixed at compile time | `lit("money", "10.50")` |
| `money(rate)` | a **conversion** — a typed `int`/`long`/`decimal` widened at runtime | `convert(target: money, from: decimal)` |

A string argument is therefore never a `string → money` parse (that pair is not in the vocabulary above); it is the literal spelling.

Because the literal's string reaches each backend's precise-decimal constructor verbatim, it is checked at the source: `loom.money-literal-malformed` rejects anything that is not an optionally signed decimal, rather than letting it become a throw inside generated code on five backends.

```ddd
derived floor: money = money("2.50")     // literal
derived scaled: money = money(taxRate)   // conversion
derived bad: money = money("USD 2.50")   // loom.money-literal-malformed
```

## `snapshot` and `changes`

```ddd
operation rename(n: string) {
  let before = snapshot(this)                    // PatientSnapshot
  name := n
  let diff = changes(before, snapshot(this))     // { field, before, after }[]
}
```

`snapshot(x)` is the wire-shaped record of an aggregate row: the aggregate's declared response record without its `stamped` and `token` rows, built through the serializer an entity read uses.  A `sensitive(…)` member is held by value; how it is stored on a record that outlives the request is decided separately.  `changes(a, b)` lists a `{ field, before, after }` per member that differs; a member missing from either snapshot reads as null, so snapshots from before and after a field was added or removed still compare.  `changes(null, snapshot(x))` lists every member of a first snapshot.  An aggregate with no response record has no snapshot (`loom.snapshot-no-response`); the operand rules are `loom.snapshot-operand`.  Node only: a frozen target refuses both with `loom.target-frozen-unsupported`.  Reference: [`stdlib.md`](../stdlib.md).

## `can` — the permission query

`can o.op(args)` asks whether operation `op` would pass its own gates on the bound aggregate `o` for the current caller, without running it. It answers a `bool`. The gates are the operation's own — its signature `requires`, each `requires` its body starts with, and its `when` — checked in the order its route checks them: the `requires` gates that read no row, then the ones that read the row, then `when`. A later gate may therefore rely on an earlier one. An ungated operation answers `true`.

Where a `policy` lets the caller read a row it may not write, the answer includes the write scope: the operation would answer 404 for that row, so `can` answers `false`. That reads the database, so there `can` stands only in a handler's or workflow's own statements: inside a lambda, or in a synchronous body, it is refused (`loom.can-write-scope`).

```ddd
aggregate Order is optimisticallyConcurrent {
  code: string
  carrier: string = ""
  shipped: bool = false
  operation ship(c: string) requires c != code when not shipped {
    carrier := c
    shipped := true
  }
}
query CanShipOrder { id: Order id  carrier: string }
queryHandler CanShipOrderHandler(q: CanShipOrder): bool {
  let o = Order.get(q.id)
  return can o.ship(q.carrier)
}
```

It is the operation's gate expression itself, with `this` rebound to `o` and the parameters to the arguments, so every backend renders it as an ordinary boolean:

```ts
// node
return c.json(((q.carrier !== o.code) && (!o.shipped)) as unknown, 200);
```

Because the arguments are passed, a gate that reads a parameter is decided too. The arguments are any subset of the operation's parameters, by name (`can o.ship(c: "DHL")`) or in order: one no gate reads may be given or left out. Leaving out a parameter a gate reads is `loom.can-args`, naming it. In a page, `can SalesApi.shipOrder(id: id)` names the api's write and passes its arguments by name. The receiver must be a bound aggregate (`loom.can-receiver`) and the operation must be one it declares (`loom.can-operation`). `can` is a soft keyword: it starts a permission query only when a name, a `.` and an operation call follow.

## `await`

`await` is admitted in exactly one position: the subject of a variant `match` (`match await Orders.Order.place() { … }`) inside a page or component `action`. It marks the remote command's async boundary so its `or`-union result is matched; a bare remote mutating call in an action body is `loom.missing-effect-marker`. `await` is a soft keyword (it is in the `LooseName` set), so a field named `await` still parses. There is no *spurious*-marker diagnostic to pair with `loom.missing-effect-marker`: `await` appears only in the `MatchSubject` rule, so an `await` anywhere else is a plain parse error. See [Statements](06-behavior-and-statements.md#in-a-page-action) and [`../actions.md`](../actions.md).

## Magic references

Four identifiers resolve specially in expression position, plus the implicit `this`:

| Reference | Meaning | renders as |
|---|---|---|
| `this` | the aggregate/VO instance | the receiver name (`this` / `self` / `record`) |
| `id` | the instance's identity | `this._id` (TS, inside) / `this.Id` / `record.id`; the explicit `this.id` spelling is rejected inside a `create` body (`loom.this-id-in-create` — the id is allocated at persistence, after the body runs). A bare `id` in a create body is *not* gated, and is the spelling an event-sourced `create` uses in its `emit` |
| `currentUser` | the authenticated user-claim shape (`refKind: current-user`) | the per-request `currentUser` param/local each emitter materialises |
| `currentTenant` | the id of the request's OPERATING tenant — the tenant it acts in: the caller's home tenant (the tenancy claim), as admitted by the fail-closed `x-tenant-context` switch gate. Any other member is refused. Backend code only (`loom.tenant-context-surface`), and only where the gate exists (`loom.tenant-context-gate-unmet`) | lowered to the principal member `currentUser.operatingTenant` (`OperatingTenant` / `operatingTenant()` / `operating_tenant`), so it rides the same principal threading. See [`../tenancy.md`](../tenancy.md#currenttenant--the-operating-scope-and-its-switch-gate) |
| `permissions.<name>` | a permission from the module catalogue | rewritten at lowering to the **string literal** of its runtime name (`"projects.manageProjects"`: lowercased subdomain, then the name), so `currentUser.permissions.contains(permissions.x)` is a plain membership test |

`this` is byte-identical across backends (handled in `renderExprWith` itself, not the target table). Inside a `capability` body, `Self id` names the implementing aggregate (`loom.self-outside-capability` elsewhere). See [Auth](17-auth.md#currentuser--claim-access-in-domain-logic) for how `currentUser` / `permissions` thread through the request, and the `loom.current-user-needs-auth-ui` / `loom.guard-principal-without-auth` gates that require a bound principal on the hosting deployable.

---

Filters in criteria, retrievals and projections are this same expression language under a different validator lens (they must be *queryable* — translatable to SQL/Ecto; a non-queryable retrieval or projection predicate is `loom.retrieval-where-not-queryable` / `loom.projection-where-not-queryable`, one code per read surface). See [`../criterion.md`](../criterion.md) for the predicate-specification surface and the queryability rules; [Statements](06-behavior-and-statements.md) for the `:=` / `+=` / `let` / `emit` forms that expressions appear inside.
