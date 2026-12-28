# D-LONG-AVG-DEFAULTS — `long` is int64, a `bigint` on node and a decimal string on the wire; projection `avg` over money is typed `money`

**Reference:** [ch 04 § Numeric representation rules](../language-reference/04-type-system.md#numeric-representation-rules)

**Status:** applied — owner ruling on `long`, 8 November, confirmed 26 December
2026; the `avg` half applied 13 September 2026.

**Question.** What is `long`'s contract, and what type does a query-time
projection's `avg` over a money column carry?

**Options (`long`).** (a) a safe-integer ceiling of 2^53−1, a JSON number on the
wire; (b) int64, a `bigint` on node and a string on the wire; (c) no declared
contract. **Options (`avg`).** (a) retype to `money`; (b) keep `decimal` and
document the divergence from the in-memory `avg`.

**Decision.** `long`: (b). `avg`: (a).

- `long` is int64. It is a `bigint` in node's and React's memory, a `BIGINT`
  column, and its decimal digits in every JSON document:
  `views: long` → `{ "views": "120" }`. The bounds are int64's.
- `int` stays int32 and a JSON number.

**Rationale (`long`).**

- A JSON number is read as a double by most clients, which is exact only to
  2^53. An id or a counter past it arrives as another number, with no error.
  Text loses nothing, in any client.
- The form follows the declared type, never the value: a field that turned into
  a string only when it grew large would break its reader on the day it did.
- The change moves the wire, so it lands before the first stable version.

**Rationale (`avg`).** The in-memory `avg` of a money field types `money?` and
ships the RS-12 four-decimal string. A query-time `avg` typed `decimal` would
cross the wire as a float64, so one word would have two meanings.

**Consequences.**

- One fact, `longWire` (`src/ir/util/codec.ts`), owns the grammar and the
  bounds. A request that sends a number for a `long` is refused at the field.
- `bigint` and `number` do not mix in JavaScript, so each implicit widening from
  or to `long` is written as a `convert` node for the live targets
  (`src/ir/plan/long-widening.ts`).
- A count or a sum takes the form of the row field it is declared as.
- `File.size` is an `int`. Page counts and other runtime counters are no declared
  `long` and stay numbers.
- A `long` claim is read from a string or from a JSON number a double holds
  exactly.
- A frozen target keeps its number form inside a body and refuses a `long` on
  its wire (`loom.target-frozen-unsupported`, `src/ir/plan/long-surface.ts`).
- The declared projection row type is what every coercion dispatches on, so
  `loom.projection-aggregate-type-mismatch` refuses a money mean declared
  `decimal` and admits the one widening, `int` to `long`.

**Enforced by:** `test/fixtures/corpus/long-int64.ddd`, `test/ir/codec.test.ts`, `test/ir/plan/long-surface.test.ts`, `test/language/integer-literal-precision.test.ts`, `test/ir/projection-aggregate-declared-type.test.ts`
