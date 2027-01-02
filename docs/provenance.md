# Provenance — the `provenanced` field modifier

`provenanced` is a stored-field modifier that captures the **lineage**
of every value the field has ever held.  For each distinct assignment
site to a `provenanced` field, the compiler captures the right-hand
side expression as an immutable **rule snapshot**.  The generated
backend records a runtime trace on every write so a value can later
be explained: "this 128.40 came from `reprice(qty=8, price=16)` via
rule `<snapshotId>`".

Provenance has a runtime on the **Hono (`node`)**, **.NET (`dotnet`)**,
**Java (`java`)**, **Python (`python`)** and **elixir** (plain Ecto/Phoenix)
backends — each emits the co-located lineage column, per-write
trace capture, and the transactional `provenance_records` flush.  The
remaining surface (`react`) parses the keyword but emits no trace code; only the
snapshot capture runs across all backends.

## Surface

```ddd
aggregate Order is optimisticallyConcurrent {
  quantity: int
  unitPrice: int
  discount: int

  total: int provenanced               // marked

  operation reprice(qty: int, price: int) {
    total := qty * price - discount    // write-site #1
  }

  operation applyDiscount(amount: int) {
    total := quantity * unitPrice - amount   // write-site #2
  }
}
```

The grammar admits `provenanced` on any stored property; the
validator rejects it on `derived` properties (their value is
recomputed, not assigned).

**`provenanced` / `sensitive(...)` / the access modifier parse in any
order.** Marking an *existing* `sensitive(...)` or access-modified field
provenanced by appending the keyword at the end just works:

```ddd
total: int sensitive(pii) provenanced   // ✓
total: int provenanced sensitive(pii)   // ✓ — same meaning, either order
protected total: int provenanced = 0      // ✓
```

`= default` and `check ...` still must come **after** all three flags
(see [`language.md`](language.md)'s property-grammar row) — `default`'s
expression can end in a bare identifier, and the access-modifier names
(`protected`, `secret`, …) double as valid identifiers, so a flag keyword
left unconsumed after an in-progress default risks the expression
greedily swallowing it:

<!-- ddd-fence: skip — intentional: shows the parse error next to the fix -->
```ddd
total: int = 0 provenanced   // ✗ parse error — provenanced can't follow a default
total: int provenanced = 0   // ✓
```

## Rule snapshots

Each distinct assignment site (`:=`, `+=`, `-=`) to a `provenanced`
field is a **rule snapshot**.  Snapshots carry:

| Field | Meaning |
|---|---|
| `snapshotId` | Hash of the target field, the operator and the whole rule: the RHS and every formula it reaches by name ([what moves it](#rule-snapshots)). |
| `op` | `:=`, or `+=` / `-=` on a collection. |
| `expression.text` | Source text of the RHS as written. |
| `expression.ast` | The lowered IR of the RHS — the resolved form (names already bound, member types annotated). |
| `uses` | The formulas the RHS reaches by name, each with its kind, name and source text. Absent when it reaches none. |
| `target`, `source` | The aggregate and field that are written, and where the assignment stands. |

Two writes with the same operator, the same RHS and the same formulas behind it share a
`snapshotId`, whatever operation they stand in: identical rules need one
entry, not N.

**What a rule covers.** The assigned expression and every formula it reaches by
name, followed to the end: a `let` before it (and what a `match` binding stands for), a `function` of the aggregate, of a value
object or of the project, a `derived` field, a `criterion`, a named `policy`, an
operation whose result it uses, an operation of a `domainService`. Changing any of
them gives the rule a new id. Each formula is listed once, so two functions that
call each other end the walk.

```ddd
operation order(qty: int) { let net = lineTotal(qty)  total := net }
function lineTotal(qty: int): int = qty * price
```
```jsonc
"expression": { "text": "net", "ast": { … } },
"uses": [
  { "kind": "let", "name": "net", "text": "lineTotal(qty)" },
  { "kind": "function", "name": "Order.lineTotal", "text": "function lineTotal(qty: int): int = qty * price" }
]
```

**What moves an id.** The id is a hash of the target field, the operator and a
canonical form of the rule, read off its syntax tree with every name resolved, so it
is stable across formatting and across two ways of writing the same thing.

| Moves the id | Does not |
|---|---|
| another operand, or the operands in another order | spacing, line breaks, comments |
| another operator, `+=` / `-=` included | parentheses that group what is grouped anyway, `exposed(…)` |
| another literal, `1.0` for `1.00` included | how the language spells an operator |
| another name: of a field, a parameter (a lambda's too), a `let`, a function | `price` or `this.price`, `open` or `Status.open`, `Big` or `Big()` |
| any change of a formula the rule reaches | an argument given by place or by name, the order of a value object's fields |
| | `= e` or a block that returns `e` |
| | a sum written out: `n += e` and `n := n + e`, for a number |
| | a formula the rule does not reach, the condition of an `if` around the write |

What stands behind a `port` is not part of a rule. An operation calls no port: what
the outside answered arrives as a parameter, which is an input.

## The capture step

Snapshot capture is **explicit and separate from code generation**:

```bash
ddd snapshot path/to/system.ddd -o out
# → out/provenance/<ts>-<guid>.json
```

The output is one immutable file per system, containing every
`provenanced` write-site's snapshot.  Each capture is timestamped and
GUID-suffixed, so multiple captures can coexist.  The generated app does
not read these files: they are the record a person or an auditor uses to
explain a trace row's `snapshotId`.  Run the capture as an explicit
prebuild step whenever your provenance rules change.

`--dry-run` lists what would be captured without writing.

## Generated runtime (Hono)

For every Hono deployable that contains at least one `provenanced`
field, the generator emits:

- `kernel/provenance.ts` — a small module declaring the `ProvLineage`
  type (`{ snapshotId; target; inputs; computedValue }`) consumed by
  every other generated file.
- A per-aggregate **co-located backing field** `_<field>_provenance:
  ProvLineage | null` for each provenanced property, plus a private
  `_provTraces: ProvLineage[]` buffer on the aggregate class.
- **Inline trace capture** at every `provenanced` write site.  The
  generator wraps the assignment with code that snapshots the RHS
  leaf inputs *before* the write (so a self-referential `x := x + n`
  records the pre-write value), performs the write, builds a
  `ProvLineage` value (rule snapshot id + inputs + post-write
  computed value), and routes it both to the backing field
  (current lineage, persisted on the row) and to `_provTraces`
  (drained into the `provenance_records` history table inside the
  save transaction).  The drain happens wherever the aggregate is
  saved: the operation route handler, and equally a **workflow**
  handler — a provenanced write made inside a workflow block (which
  invokes ops inline) is captured, not dropped, and the workflow
  runs the drain inside a child frame so its rows record their
  call-structure position (see below).
- A `drainLineage(): ProvLineage[]` method on the aggregate that
  empties the buffer after a save.

A persisted trace carries enough to answer "why is `order.total`
equal to N?": the `snapshotId` it came from (and therefore the
formula), and the inputs that fed it.

**Who can read a lineage.** No generated code reads `provenance_records`: no
route, no frontend, and `ddd snapshot` captures the rules, never a row. Only
someone with access to the database sees it. The lineage of the last write is
served with the field, so a caller who may read the field reads its inputs. A
field written from a value those callers may not read is therefore refused
(`loom.mask-flow`): it needs the `mask unless` of every masked input, and has to
be `internal` or `secret` itself when an input is. `exposed(…)` does not change
this: it accepts that the computed value is seen, not the inputs.

The inputs are the fields, parameters, `let`s and member reads the assigned
expression names.  On node they also list the fields a called `function` of the
aggregate reads by itself, through every function it calls: `total :=
lineTotal(qty)` lists `qty` and `price`.  The other backends list what the
expression names; the formula in `uses` shows that `price` was read.  A function
that reads a value the field's readers may not see is refused like the value
named directly, on every platform, also where the lineage records less.
A `derived` field is not listed, named directly or read by a function; the
formula in `uses` shows it.  A path through an optional value, such as
`addr.zip`, is listed as `null` where the value is absent.
A list stands there with every field of its parts, so a sum
over parts that hold a hidden field is refused too. Compute the value into a
`let` first and assign that: the lineage then lists the `let`. The capture
holds the `let`'s formula and never a value, so a masked input appears in it as a
name only.

```ddd
pay: int mask unless currentUser.role == hr
band: string provenanced
operation grade() { band := exposed(pay > 100 ? "A" : "B") }   // refused: lists `pay`
operation grade() {
  let high = exposed(pay > 100)
  band := high ? "A" : "B"                                     // accepted: lists `high`
}
operation tally() { off := bonuses.sum(b => b.days) }          // refused when a bonus has a masked field
operation tally() { let days = bonuses.sum(b => b.days)  off := days }   // accepted
```

Or use a field that is not `provenanced`, or mark the field `internal` or
`secret`.

There is no separate `recordTrace(...)` function — the trace
capture is inlined statement-by-statement.  See
`src/generator/typescript/render-stmt.ts` (the `withTrace` wrapper)
and `src/generator/typescript/emit/aggregate.ts` (the field +
buffer + `drainLineage` plumbing).

## Generated runtime (.NET)

The .NET backend emits the same runtime shape, in EF Core / CQRS terms:

- `Kernel/ProvLineage.cs` — the `ProvLineage` / `ProvTarget` /
  `ProvInput` records (System.Text.Json Web defaults, so the jsonb
  shape matches the Hono lineage) plus `ProvJson.Options`.
- A co-located `public ProvLineage? <Field>Provenance { get; private
  set; }` per provenanced field, mapped to a `<field>_provenance` jsonb
  column via a value-converter, plus a private `_provTraces` buffer and
  a `DrainProv()` drainage hook on the aggregate.
- **Inline trace capture** at every provenanced write site in the
  aggregate method body — snapshot the leaf inputs *before* the write,
  build the `ProvLineage`, and route it to both the backing property and
  `_provTraces` (identical to the Hono `withTrace` logic).
- A `ProvenanceRecord` EF entity + configuration for the append-only
  `provenance_records` table; the repository's `SaveAsync` drains
  `DrainProv()` into it *before* `SaveChangesAsync`, so the history
  commits in the aggregate's transaction.
- The current lineage is exposed on the wire INSIDE the field's own
  `<Agg>Response` component — `Provenanced<int> Total`, the shared
  `Domain/Common` generic record (see "The wire shape" below).

## Schema — part of the migration chain

No backend hand-writes provenance DDL. Both halves are ordinary
[`MigrationsIR`](migrations.md) schema, derived in
`src/system/migrations-builder.ts` and rendered by each backend's migration
emitter with every other step:

- **The co-located column.** Each `provenanced` root field adds a nullable
  `<field>_provenance JSONB` column to its aggregate's root table
  (`withLineageColumns`). It is a column like any other: it is in the module's
  `Initial` when the field starts out provenanced, and marking a field
  `provenanced` on a live system records an `ADD COLUMN` in a **new**
  generation (`ddd migrate add`), above every migration already applied.
  Unlike other adds, it renders `ADD COLUMN IF NOT EXISTS`, because databases
  deployed while these columns came from a hand-written per-backend migration
  already hold them. Dropping `provenanced` drops the column as a destructive
  step.
- **The history table.** `provenance_records` is a companion table
  (`provenanceTableShape`, alongside `audit_records`), one per context that
  declares a `provenanced` field, in that context's schema and migration
  chain.

`dotnet`'s `persistence: dapper` path applies the same chain through its own
runner (`DbSchema.cs`).

## Governance stamps on each history row

Beyond the lineage itself, every `provenance_records` row carries the
ambient execution-context ids, read from the request carrier at flush
time: `correlation_id` (which request), `scope_id` (which frame),
`parent_id` (the caller frame — its call-structure position), and
`actor_id` (the principal's id — the design's "who computed").  These
are the carrier's [request-context](architecture/request-context.md)
slices; the same tuple is stamped on `audit_records`, so a forensic
query can join the two.  `tenant_id` is the tenant that owns the
written row, whoever wrote it, and null for a row no tenant owns; the frozen
backends leave it null.  `target_type` and `target_id` name the written row (an
index over them and `field` serves the history of one field of one row), and the
frozen backends store no `target_id`.  It is null in a row written before the table
had the column: nothing says any more which row that one was about.  On .NET each Mediator dispatch (command,
workflow, or reactor notification) opens a child frame, so `parent_id`
chains to the originating request; on Hono a workflow opens the child
frame explicitly, while a direct operation route runs in the root frame
(null `parent_id`).  Under background/outbox delivery the carrier is a
fresh root frame, so the row still records the write but with a
correlation orphaned from the original request.

## How long lineage is kept

Lineage goes with the tenant it is about. Its rows hold the tenant's own field
values, so [purging a closed tenant](tenancy.md#purging-a-closed-tenant) deletes
them with the tenant's other rows; they are not audit entries, and the audit
retention does not touch them. A row written before the table had a `tenant_id`
names no tenant. No purge can tell whose it is, so it stays, and the job counts
such rows in `unattributed`.

## Generated runtime (elixir)

The Elixir backend (plain Phoenix + Ecto) emits the same shape
in Elixir's immutable idiom:

- `lib/<app>/provenance.ex` — the `<App>.Provenance` SDK: a per-process trace
  buffer (`record/1` push, `drain/0` clear) and the transactional history
  flush (`flush/1`).  The BEAM has no AsyncLocal, so the buffer rides the
  **process dictionary** (cleared on drain) — the same per-process discipline
  `RequestContext` uses for `Logger.metadata`.  Alongside it: `<App>.Provenance
  .Json` (a pass-through Ecto type so a scalar `computed_value` and the
  `inputs` list share one jsonb shape) and `<App>.Provenance.Record` (the
  append-only history schema).
- A co-located `field :<field>_provenance, <App>.Provenance.Json` on the
  aggregate's Ecto schema (jsonb column).
- **Inline capture** at every provenanced write site inside a named operation:
  snapshot the leaf inputs *before* the struct rebind, build the lineage map,
  route it to the co-located column AND `<App>.Provenance.record(...)`.
- The named-operation persist runs the save + `<App>.Provenance.flush(Repo)`
  in **one `Repo.transaction`**, so the `provenance_records` rows commit
  atomically with the aggregate update.  Each row is stamped with the ambient
  `RequestContext` ids (correlation / scope / actor / parent).
- The co-located columns and the `provenance_records` table come from the
  migration chain (see "Schema" above): the column is an `add … :map` in the
  aggregate table's create (or an `add_if_not_exists` in a later generation's
  `alter table`), and the history table is its own
  `…_create_provenance_records.exs`.

Capture covers **named operations** (the persisting path); returning-op bodies
on vanilla don't persist, so a provenanced write there is a no-op (the
canonical reprice/applyDiscount shape is a named operation).

```elixir
# lib/<app>/<ctx>.ex — total := qty * price - discount, captured:
rule_inputs = [%{path: "qty", value: qty}, %{path: "price", value: price}, %{path: "discount", value: order.discount}]
order = %{order | total: qty * price - order.discount}
lineage = %{snapshot_id: "b6e6e6ff", target: %{type: "Order", field: "total"}, inputs: rule_inputs, computed_value: order.total}
order = %{order | total_provenance: lineage}
_ = MyApp.Provenance.record(lineage)
# …then save + MyApp.Provenance.flush(MyApp.Repo) inside Repo.transaction.
```

## The wire shape — `Provenanced<T>`, one carrier on every target

A provenanced field's value and its lineage travel together as ONE wire
object, on all five backends and all six frontends:

```jsonc
// GET /api/orders/:id
{
  "id": "…",
  "quantity": 3,
  "unitPrice": 40,
  "discount": 0,
  "total": {                     // ← the carrier, not a bare 120
    "value": 120,
    "lineage": {                 // null until the field is first written
      "snapshotId": "b6e6e6ff",
      "target": { "type": "Order", "field": "total" },
      "inputs": [ { "path": "qty", "value": 3 }, { "path": "price", "value": 40 } ],
      "computedValue": 120
    }
  }
}
```

The shape is declared **once**, in `GENERIC_SHAPES.provenanced`
(`src/ir/stdlib/generics.ts`), and put on the wire **once**, by
`responseWireFor` (`src/ir/util/response-wire.ts`), which wraps a declared
response record's `provenanced` field in the carrier.  Every DTO emitter
reads it from there through `src/generator/_payload/provenanced-wire.ts`, so
the two member names cannot drift between targets:

| Target | Spelling |
|---|---|
| Hono / TS | `total: z.object({ value: z.number().int(), lineage: ProvenanceLineage.nullable() })` |
| .NET | `Provenanced<int> Total` (`public sealed record Provenanced<T>(T Value, ProvLineage? Lineage)`) |
| Java | `Provenanced<Integer> total` (`public record Provenanced<T>(T value, ProvLineage lineage)`) |
| Python | `total: Provenanced[int]` (`class Provenanced(BaseModel, Generic[_ProvT])`) |
| Elixir (vanilla) | `"total" => %{"value" => record.total, "lineage" => record.total_provenance}` |
| React / Vue / Svelte | `total: z.object({ value: …, lineage: provLineageSchema.nullish() })` |
| Angular | `total: { value: number; lineage: ProvLineage | null }` |
| Feliz | `total: Provenanced<int>` (`provenancedDecoder Decode.int`) |
| Flutter | `final Provenanced<int> total;` |

Because the lineage is part of the response wire, it is also part of the contract
artifact — the reference OpenAPI document publishes the carrier's two properties, so a
change to the lineage half is visible to the wire diff.  It equally rides
`forApiRead`'s access filtering and any `mask unless` redaction, which a
bolted-on sibling key did not.

**A lineage value is encoded by the `Codec` fact** (`src/ir/enrich/codec.ts`,
D-CODEC).  Every scalar input or `computedValue` is written in its wire
encoding: a `money` as the RS-12 fixed-scale-4 string (`"3000.3000"`, never
`3000.3` or `"3000.3"`), a `decimal` as the RS-24 number, a `datetime` as the
RS-38 instant (`"2024-03-01T10:20:30Z"`, never `…30.000Z`), an `int` as its
wire number, and a `long` as its decimal digits.  node, python,
.NET (EF Core and Dapper), java and elixir write each value through their wire
encoders (java through the emitted `ProvWire` helper, elixir through the
emitted `<App>.Provenance.Wire` module).

```ddd
market: money provenanced
reviewedAt: datetime provenanced
operation assess(comparable: money, units: int) { market := comparable * units }
operation review(at: datetime) { reviewedAt := at }
```

```ts
// node
const provenance = [{ path: "comparable", value: (comparable == null ? null : comparable.toFixed(4)) }, { path: "units", value: units }];
const lineage: ProvLineage = { …, inputs: provenance, computedValue: (this._market == null ? null : this._market.toFixed(4)) };
const provenance2 = [{ path: "at", value: (at == null ? null : at.toISOString().replace(/\.000Z$/, "Z")) }];
```

```python
# python — the lineage is bound to a JSONB column through `json.dumps`, which
# refuses a raw `Decimal` or `datetime`
__prov_0 = [ProvInput(path="comparable", value=(None if comparable is None else money_str(comparable))), ProvInput(path="units", value=units)]
__prov_0 = [ProvInput(path="at", value=(None if at is None else iso(at)))]
```

**Storage is unchanged.** The row still carries a typed value column plus a
`<field>_provenance` jsonb column, and the in-memory domain object still keeps
the two apart — the carrier is a DTO/serialization shape only, assembled on the
way out and split on the way in.  That is also why a domain expression reading
`total` (an invariant, a derived, another operation) needs no unwrap: the domain
value never became a carrier.

**On the request side there is no carrier.** A `create` / `update` / operation
body carries the bare value — a caller supplies a value, never a lineage.

## Scaffolded UI — the "?" provenance disclosure (six frontends + the HEEx server render)

The lineage is already on the wire (the carrier's `lineage` member above),
so a **scaffolded detail page** surfaces it: every
`provenanced` field's value pairs with a small **"?" disclosure** that
expands to show where the value came from — the rule it was computed by,
the computed value, and the input list (`path = value`).

Rendered on **all six frontends** plus the
Phoenix/HEEx server render: **React** (`<details>` + JSX), **Vue**
(`<details v-if>` + `v-for`), **Svelte** (`{#if}` + keyed `{#each}`),
**Angular** (`@if (…; as prov)` + `@for`), **Feliz** (F# `Html.details`, a
`Some`/`None` match over the `ProvLineage option`), **Flutter** (a Material
`ExpansionTile` over the `ProvLineage?`, bound by a Dart switch pattern), and — server-side —
**HEEx** (Phoenix LiveView: a null-guarded `<%= if … %>` `<details>` + a
`<%= for … %>` comprehension). Two things make it work:

1. EVERY frontend's response schema carries the lineage, because it is part
   of the field's own wire type rather than a per-frontend opt-in append —
   the JSON frontends type it as the nullable `provLineageSchema`
   (`src/lib/schemas.ts`), Feliz as `ProvLineage option`, Flutter as
   `ProvLineage?`.
2. The scaffold pairs the value cell with the closed `ProvenanceInfo`
   primitive — a native `<details>`/`<summary>` (no design-pack component,
   no client state, accessible by default).

```ddd
// A scaffolded aggregate with a provenanced field (examples/provenance.ddd):
aggregate Order is optimisticallyConcurrent {
  protected quantity: int = 0
  protected unitPrice: int = 0
  protected discount: int = 0
  protected total: int provenanced = 0   // ← the scaffold detail page adds a "?" here

  operation reprice(qty: int, price: int) {
    total := qty * price - discount
  }
}
```

The scaffolded `unfold`-able page body pairs the value with the disclosure:

```ddd
KeyValueRow { "Total",
  Group { Text { data.total.value },
        ProvenanceInfo { of: data, field: "total", testid: "orders-detail-total-prov" } } }
```

Note `data.total.value` — the figure is the carrier's value half; the
disclosure reads the lineage half off the same field.

**A hand-written body may read the field bare.**  `Text { o.total }` and
`Text { o.total.value }` render identically: the body walker appends the
carrier hop itself when a member read lands on a `provenanced` field, so the
field's DECLARED type (`total: int`) keeps meaning what it says and only the
author who wants the lineage has to spell a hop.  Without that, a page body
written by hand — rather than emitted by the scaffold macro, which spells
`.value` — would put the whole `{ value, lineage }` object into a text slot:
a `tsc` error on the JSX frontends, a stringified record on Feliz/Flutter.
The explicit `.value` / `.lineage` spellings are left alone (no
`.value.value`).

The React generator renders the disclosure over `data.total.lineage`:

```tsx
<Text>{order.data.total.value}</Text>
{order.data.total.lineage != null ? (
  <details className="app-provenance" data-testid="orders-detail-total-prov">
    <summary aria-label="How this value was computed">?</summary>
    <dl className="app-provenance-tree">
      <div><dt>Rule</dt><dd><code>{order.data.total.lineage.snapshotId}</code></dd></div>
      <div><dt>Value</dt><dd>{String(order.data.total.lineage.computedValue)}</dd></div>
      {order.data.total.lineage.inputs.map((inp) => (
        <div key={inp.path}><dt>{inp.path}</dt><dd>{String(inp.value)}</dd></div>
      ))}
    </dl>
  </details>
) : null}
```

The disclosure is null-guarded: a field that has never been written has a
null lineage and the "?" simply doesn't render — the value still shows.

**HEEx is the exception to "read the wire".** Phoenix LiveView renders
server-side straight from the Ecto struct, where the pair is still SPLIT — so
there is no carrier to step into.  Both halves read the columns directly: the
walker drops the page body's `.value` hop (`@data.total`, see `renderMember`
in `heex-walker-core.ts`), and the disclosure reads the co-located
`<field>_provenance` jsonb column, which loads as a **string-keyed** map:

```heex
<%= if @data.total_provenance do %>
  <details class="app-provenance" data-testid="orders-detail-total-prov">
    <summary aria-label="How this value was computed">?</summary>
    <dl class="app-provenance-tree">
      <div><dt>Rule</dt><dd><code><%= @data.total_provenance["snapshot_id"] %></code></dd></div>
      <div><dt>Value</dt><dd><%= @data.total_provenance["computed_value"] %></dd></div>
      <%= for inp <- @data.total_provenance["inputs"] || [] do %>
        <div><dt><%= inp["path"] %></dt><dd><%= inp["value"] %></dd></div>
      <% end %>
    </dl>
  </details>
<% end %>
```

Note the snake_case keys (`snapshot_id`, `computed_value`) — the shape the
backend *stores*, not the frontends' camelCase JSON wire.

## Other backends

The React **runtime** doesn't *capture* lineage (a frontend runs no domain
logic) — it *consumes* the lineage the backend already recorded, as the
disclosure above.  The snapshot capture still produces a file for the
system as a whole; surfaces that don't implement the runtime half
ignore it.

This is intentional: provenance is opt-in at the deployable level
without being opt-in at the language level — you can declare a
`provenanced` field once and only a runtime-capable deployable
(node/dotnet/java/python/elixir) will exercise it, while the
others ignore the runtime half.

## Cross-references

- [`language.md`](language.md) — the `provenanced` property modifier
  in the property grammar.
- [`tools.md`](tools.md) — the `ddd snapshot` CLI sub-command,
  including `--dry-run`.
- `examples/provenance.ddd` — a single-deployable runnable example.
- `web/src/examples/provenance-system.ddd` — the same domain as a
  multi-deployable Hono + React system, runnable in the playground.
