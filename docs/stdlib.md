# Standard library

<!-- GENERATED FILE — do not edit by hand.  Regenerate with `npm run docs:stdlib`
     (source of truth: src/util/intrinsics.ts, src/util/collection-ops.ts,
     src/language/stdlib-source.ts). -->

Loom ships a small standard library in two layers.  **Layer 0** is the set of
built-in *intrinsics* — irreducible operations on scalar and collection
receivers that the compiler renders natively on every backend (and, where
marked queryable, pushes down to SQL).  **Layer 1** is the *ambient prelude* —
ordinary expression-form top-level functions written in Loom on top of Layer 0,
callable with nothing imported and inlined at each call site.

This page is generated from the registries; see `docs/language.md` for the
surrounding expression-language reference.

## Layer 0 — scalar intrinsics

Built-in operations on a scalar receiver.  A `queryable` op may appear in a
criterion or capability `filter` predicate; a non-queryable one there is
rejected (`loom.criterion-not-selectable`) rather than silently degrading.

`startsWith` is the one BOOL-returning queryable op, so it stands alone as a
whole predicate (`filter this.code.startsWith(p)`) instead of feeding a
comparison.  It lowers to an ANCHORED position test on every backend
(`strpos(col, $p) = 1`, JPQL `locate(:p, col) = 1`, EF Core's one-argument
`StartsWith`) rather than `col LIKE $p || '%'`: the argument is a value, so a
`%` or `_` inside it matches literally.

These are Loom's OWN spellings, translated per target — `s.toUpper()` is
`toUpperCase()` in JavaScript, `.ToUpper()` in C#, `String.upcase/1` in
Elixir.  Two carry semantics the host language spells the same but defines
differently, so read the contract, not the name: **`replace` replaces every
occurrence** (not just the first), and **`substring(start, len)` takes a
LENGTH** (not an end index).

Available in aggregate/operation bodies on all five backends, and in page /
component expressions on the four JS frontends (React / Vue / Svelte /
Angular), which share the TypeScript backend's snippet table.  Feliz and
Flutter page bodies do not translate them yet.

#### `string`

| op | signature | queryable |
| --- | --- | --- |
| `trim` | `(): string` | yes |
| `toUpper` | `(): string` | yes |
| `toLower` | `(): string` | yes |
| `substring` | `(start: int, len?: int): string` | no |
| `startsWith` | `(s: string): bool` | yes |
| `endsWith` | `(s: string): bool` | no |
| `contains` | `(s: string): bool` | yes |
| `replace` | `(find: string, repl: string): string` | no |
| `split` | `(sep: string): string[]` | no |
| `padStart` | `(n: int, fill: string): string` | no |
| `padEnd` | `(n: int, fill: string): string` | no |

#### `int`

| op | signature | queryable |
| --- | --- | --- |
| `abs` | `(): int` | yes |
| `min` | `(other: int): int` | yes |
| `max` | `(other: int): int` | yes |
| `divTrunc` | `(divisor: int): int` | no |

#### `long`

| op | signature | queryable |
| --- | --- | --- |
| `abs` | `(): long` | yes |
| `min` | `(other: long): long` | yes |
| `max` | `(other: long): long` | yes |
| `divTrunc` | `(divisor: long): long` | no |

#### `decimal`

| op | signature | queryable |
| --- | --- | --- |
| `abs` | `(): decimal` | yes |
| `min` | `(other: decimal): decimal` | yes |
| `max` | `(other: decimal): decimal` | yes |
| `round` | `(places?: int): decimal` | yes |
| `floor` | `(): decimal` | yes |
| `ceil` | `(): decimal` | yes |
| `format` | `(places: int): string` | no |

#### `money`

| op | signature | queryable |
| --- | --- | --- |
| `abs` | `(): money` | yes |
| `min` | `(other: money): money` | yes |
| `max` | `(other: money): money` | yes |
| `round` | `(places?: int): money` | yes |
| `floor` | `(): money` | yes |
| `ceil` | `(): money` | yes |
| `format` | `(places: int): string` | no |

#### `date`

| op | signature | queryable |
| --- | --- | --- |
| `year` | `(): int` | no |
| `month` | `(): int` | no |
| `day` | `(): int` | no |
| `daysUntil` | `(other: date): int` | no |
| `format` | `(pattern: string): string` | no |
| `addDays` | `(n: int): date` | no |
| `addMonths` | `(n: int): date` | no |
| `addYears` | `(n: int): date` | no |
| `startOfMonth` | `(): date` | no |
| `endOfMonth` | `(): date` | no |
| `monthsUntil` | `(other: date): int` | no |

#### `datetime`

| op | signature | queryable |
| --- | --- | --- |
| `startOfDay` | `(): datetime` | yes |
| `toDate` | `(): date` | no |
| `format` | `(pattern: string): string` | no |

#### `duration`

| op | signature | queryable |
| --- | --- | --- |
| `toDays` | `(): long` | no |
| `toHours` | `(): long` | no |
| `toMinutes` | `(): long` | no |

## Collection operations

Operations on a collection receiver `T[]`.  These render in-memory on every
backend that executes domain logic; they are non-queryable (a reference-
collection `contains` is the one exception — it pushes down to an `EXISTS`
subquery).  `λ` is a lambda whose parameter is bound to the element type.

**Nine of these render in a page body too.**  The ops that RESHAPE a
collection — `count`, `where`, `any`, `all`, `map`, `sortBy`, `take`,
`skip`, `join` — have a real renderer on every frontend (React / Vue /
Svelte / Angular / Feliz / Flutter, and the Phoenix LiveView walker), so
`rows.where(o => o.open).count` is an ordinary page expression.

The other eight are refused in a page / component / store expression
(`loom.frontend-collection-op-unsupported`), because the frontends disagree
on how the RESULT is represented: `sum` / `min` / `max` / `avg` fold
arithmetic, and `money` is a `Decimal` object on the JS frontends and
Phoenix but a native scalar on Feliz and Flutter; `first` / `firstOrNull`
differ on emptiness and on the optional type; `distinct` / `contains` need
value equality, which Flutter's generated models do not define.  For those,
compute the value in an aggregate `derived` or a
`projection` read model and bind the result in the page.  See
[`page-metamodel.md` §8.1](page-metamodel.md).

| op | signature |
| --- | --- |
| `count` | `int` |
| `sum` | `(λ?, zero?: U): U` |
| `all` | `(λ): bool` |
| `any` | `(λ?): bool` |
| `where` | `(λ): T[]` |
| `first` | `T` |
| `firstOrNull` | `T?` |
| `contains` | `(x: T): bool` |
| `map` | `(λ): U[]` |
| `sortBy` | `(λ, desc?: bool): T[]` |
| `distinct` | `T[]` |
| `take` | `(n: int): T[]` |
| `skip` | `(n: int): T[]` |
| `join` | `(sep: string): string` |
| `min` | `(λ): U?` |
| `max` | `(λ): U?` |
| `avg` | `(λ?): decimal?` |

`list + item` is no op of this table: it is the one operator on a list, a new
list with the item at its end.  See
[Adding an item](language-reference/05-expressions.md#adding-an-item--list--item).

## Value-object equality

Every value object answers one member it does not declare:

| op | signature |
| --- | --- |
| `equals` | `(other: Self): bool` |

`a.equals(b)` is VALUE equality — field by field, the
defining property of a value object — and means exactly what `a == b` means
on two value objects.  It lowers to that same comparison, so each backend
renders its own value-equality idiom: python `==` (frozen-dataclass
`__eq__`), Java `Objects.equals` (record `equals`), .NET record `==`, Elixir
`<App>.ValueObject.equal?/2` (field-wise across the map, column and
collection-element shapes a value object takes there), TypeScript the
`equals()` method every value-object class emits.  The
argument must be the same value object type and the receiver must be
non-null (the `loom.intrinsic-*` diagnostics); a value object that declares
its own `equals` member keeps it.  Domain logic only — in a
page expression compare the fields you mean instead.

## Reserved built-in names

The names Loom ships as built-in types and declarations are reserved by the
language: an authored declaration with one of them is refused with
`loom.parse-error#built-in-name`, so no model can shadow a built-in.

- Built-in types: `File`, `AuditEntry`, `bytes`, `ParseError`.
- Built-in declarations: `ParseTarget`, `ParseFailure`, `TextParser` (the text parse service, seen by a
  context that parses text), `ShareGranteeKind` (`enum { Partner, User }`,
  a share's grantee kind, seen by a context holding an aggregate `has sharing`),
  `CanResult` (`payload { allowed: bool }`, what a permission query answers) and
  `QueueStats` (`payload { depth: int, consumers: int }`, what a queue's `stats()` answers).
- Built-in aggregates: `DeadLetter`, `DeadLetterRepository`, `DeadLetterResponse`, `AuditEntry`, `AuditEntryRepository`, `AuditEntryResponse`, `AuditKind`, `AccessRecord`, `AccessRecordRepository`, `AccessRecordResponse` (each aggregate, its
  repository and its response record; see below).
- Money: `Money`, `Currency` (see below).

## Money and Currency

An amount with its currency, seen by a context that names either:

<!-- ddd-fence: skip — intentional: shows the library the toolchain provides, which a model cannot declare -->
```ddd
enum Currency { <the ISO 4217 codes> }   // written bare: `currency: EUR`
valueObject Money { amount: money  currency: Currency }
```

`Currency` declares the 156 active ISO 4217 alphabetic codes.  The
operators over `Money` and the currency check are in
[`language.md`](language-reference/05-expressions.md#money-and-currency--operators).

## Word search — `matches(q, a, b, …)`

`matches(q, title, note)` in a query condition holds where every word of `q` starts a
word in one of the string fields, upper and lower case being equal.  The rule, its
index `Entity.search(a, b)` and what it refuses are in
[the queries chapter](language-reference/10-repositories-and-queries.md#word-search--matches).

## Snapshots — `snapshot(x)`, `changes(a, b)` and `typeName(x)`

Two free calls over an aggregate row, in domain-logic bodies (operations, handlers):

```ddd
let before = snapshot(this)                       // OrderSnapshot
let diff   = changes(before, snapshot(this))      // AuditFieldChange[]: { field, before, after }
let first  = changes(null, snapshot(this))        // a first snapshot: every member is new
```

- A snapshot is the aggregate's declared response record without its `stamped`
  and `token` rows (`internal` and `secret` fields are not response rows).  It is
  built through the same serializer an entity read uses, so enum names, value-object
  members and datetimes agree with the wire.  An aggregate with no response record
  has nothing to snapshot (`loom.snapshot-no-response`).
- A `sensitive(…)` member is held by value in the snapshot.  How it is stored on a
  record that outlives the request is a separate decision (`snapshotMemberForm`).
- `changes(a, b)` lists one `{ field, before, after }` per member whose value
  differs.  A member missing from either snapshot reads as null, so snapshots taken
  before and after a field was added or removed still compare.
- Node only: a frozen target refuses both (`loom.target-frozen-unsupported`).
  Operands: `loom.snapshot-operand`.

`typeName(x)` is the name of the aggregate row `x` is, as a string (`typeName(this)`
in `Order` is `"Order"`).  It is how capability source names its host: the
prelude's `changeAudited` records `targetType: typeName(this)`.  It is resolved at
compile time, so every target renders it as a string literal.

## Built-in aggregates

The runtime's own rows, read and acted on through the ordinary aggregate surface.
A built-in aggregate has no `.ddd` source: it is ambient in the contexts that use
its feature, it cannot be declared, extended or unfolded, and Loom code never
writes one (`loom.builtin-readonly`) — its operations are its only writes, and
their effects are the runtime's.  Its id stands only in a request: a command,
query or response record, or a handler, workflow-create, page or component
parameter (`loom.builtin-position`).

It is gated like any aggregate, and it is refused (403) until it is: `policy
{ read X requires … }` opens its list and by-id reads, `policy { write X requires
… }` its operations, whatever the system's `enforcement:`.  Under a tenancy it is
tenant-owned: a caller sees the rows of the tenant it operates in.  It is served
when its context is, read in a handler through its name, and rendered on
`platform: node`; a frozen backend refuses a model that names it
(`loom.target-frozen-unsupported`).

### `DeadLetter`

Seen by a context that declares a durable channel (`retention: log` or `work`), or that has a listener and names `DeadLetter`; read through `DeadLetter`, answered as `DeadLetterResponse`.

| Field | Type | |
|---|---|---|
| `type` | `string` | the event type the row delivers |
| `destination` | `string?` | the listener or broker channel it was owed to; absent on a row written before rows had one |
| `payload` | `json` | the event's wire JSON; each event field declared `mask unless` is null for a caller its predicate does not admit, and an `internal` or `secret` one is left out (the stored row keeps it, so `retry` delivers it) |
| `attempts` | `int` | delivery attempts spent |
| `error` | `string?` | the last attempt's error |
| `occurredAt` | `datetime` | when the event was raised |
| `deadAt` | `datetime` | when the relay parked it |

Each context that sees it serves its own rows at its own address: a context `Sales` answers `GET /dead_letters/sales` (`listSalesDeadLetterRepository`) and `GET /dead_letters/sales/{id}` (`getSalesDeadLetterById`).

| Operation | Effect |
|---|---|
| `retry()` | makes the row deliverable again with a fresh attempt budget; the relay then delivers it as its original origin |
| `discard()` | drops the row; later rows it held back for its destination and key are delivered |

### `AuditEntry`

Seen by a context that names `AuditEntry`; read through `AuditEntry`, answered as `AuditEntryResponse`.

| Field | Type | |
|---|---|---|
| `kind` | `AuditKind` | what the line records: a change, a read, a disclosure or an override |
| `targetType` | `string` | the aggregate the line is about |
| `targetId` | `string` | the row the line is about |
| `action` | `string` | what happened to the row |
| `commandId` | `string` | the command the line was written under |
| `before` | `json?` | the row before the change; absent on a create and on a read |
| `after` | `json?` | the row after the change; absent on a destroy and on a read |
| `fields` | `json?` | the names of the fields the change touched, or the read served, as a JSON list |
| `actor` | `json?` | the principal as recorded at command time |
| `operatingTenant` | `string?` | the tenant the actor operated in |
| `correlationId` | `string?` | the request the line was written in, as the logs name it |
| `at` | `datetime` | when the line was written |

Each context that sees it serves its own rows at its own address: a context `Sales` answers `GET /audit_entries/sales` (`listSalesAuditEntryRepository`) and `GET /audit_entries/sales/{id}` (`getSalesAuditEntryById`).

Its rows live in a table of the context's own (`audit_entries`), written once: every update and delete is refused (`Immutable`, 409).

### `AccessRecord`

Seen by the tenancy registry's context, where the registry rung (`allow on <Registry> when …`) lets a caller switch into a foreign tenant; read through `AccessRecord`, answered as `AccessRecordResponse`.

| Field | Type | |
|---|---|---|
| `actor` | `string` | the principal id of the caller who switched |
| `reason` | `string` | the access reason the caller gave (`x-access-reason`) |
| `firstSeen` | `datetime` | the day's first switch for this actor and reason |
| `lastSeen` | `datetime` | the day's latest switch for this actor and reason |
| `count` | `int` | the switches that day for this actor and reason |

Its rows live in a table of the context's own (`access_records`).

## Layer 1 — the ambient prelude

Auto-injected top-level functions, callable in any `.ddd` with nothing
imported.  Each is expression-form, so a call inlines and an uncalled
function emits nothing; a user-declared top-level function of the same name
shadows the prelude.

### `strings`

String predicates and shaping.

```ddd
// Loom stdlib — strings.
function isBlank(s: string): bool = s.trim().length == 0
function isPresent(s: string): bool = s.trim().length > 0
function truncate(s: string, n: int): string = s.substring(0, n)
```

### `math`

Numeric clamping, ratios, and rounding.

```ddd
// Loom stdlib — math.
function clamp(n: int, lo: int, hi: int): int = n.max(lo).min(hi)
function percentOf(part: decimal, whole: decimal): decimal = part / whole * 100
function roundTo(n: decimal, places: int): decimal = n.round(places)
```

### `temporal`

Datetime comparisons against `now()`, and `today()`'s UTC calendar date.

```ddd
// Loom stdlib — temporal.
function isOverdue(due: datetime): bool = now() > due
function isFuture(t: datetime): bool = t > now()
function isPast(t: datetime): bool = t < now()
function today(): date = now().toDate()
```
