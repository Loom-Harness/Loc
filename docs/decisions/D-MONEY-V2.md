# D-MONEY-V2 — `Money` is a built-in value object over `money`, with an ISO 4217 `Currency`

**Reference:** [ch 03 § `valueObject`](../language-reference/03-domain-modeling.md#valueobject), [ch 04 § `money` — precise column, string on the wire](../language-reference/04-type-system.md#money--precise-column-string-on-the-wire)

**Status:** PINNED.

**Problem.** `money` is a precise amount with no currency.  Every model that
needed one declared its own `valueObject Money { amount: decimal  currency:
string }`.  That record uses `decimal` (a JSON number), so it loses the
precision `money` exists for, accepts any string as a currency, and lets EUR
plus USD type-check.

**Decision.**

- `money` stays the bare precise amount: scale 4, `NUMERIC(19,4)`, a
  4-decimal string on the wire.
- `Money` and `Currency` are a built-in library (`src/language/builtin-money.ts`):
  `enum Currency { <ISO 4217 codes> }` and
  `valueObject Money { amount: money  currency: Currency }`.  A context that
  names either sees both; every backend renders them through its ordinary
  enum and value-object emission.  Both names are reserved: a declaration is
  refused (`loom.parse-error`).
- A code is written bare (`currency: EUR`); a string is not a `Currency`.  The
  column is an ordinary enum column (`TEXT` plus a `CHECK`); the wire carries
  the code as a string.
- There is no built-in sign rule.  A model that needs one writes it:
  `invariant total.amount >= money("0")`.
- The operators are one table, `src/util/money-algebra.ts`, read by the typing
  pass and the IR plan (`src/ir/plan/money-ops.ts`): `±`, `× / ÷` by a scalar,
  `Money ÷ Money → decimal`, and the orderings.  Each checks the currency first;
  two codes are a domain error answered `422` with code
  `problem.currency-mismatch`.
- `==` / `!=` are value equality and never raise: different codes are unequal,
  and the amounts compare as decimals.

- `Money.zero(c)` builds the zero amount in currency `c`; `.sum(λ)` over Money is
  `Money?`, `.sum(λ, zero: z)` is `Money` and checks every element against `z`'s
  currency.

**Consequences.**  The operators, `Money.zero` and the Money `.sum` are
post-freeze constructs: they render on the reference pair and a frozen backend
refuses them (`loom.target-frozen-unsupported`, `expr:moneyOp@body`,
`expr:moneyFold@body`).  A `Money` field, its
construction and its equality render on every backend.

**Enforced by:** `test/fixtures/corpus/money-builtin.ddd`, `test/fixtures/corpus/money-ops.ddd`, `test/system/money-ops-census.test.ts`
