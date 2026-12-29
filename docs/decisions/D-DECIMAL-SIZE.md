# D-DECIMAL-SIZE — `decimal(p, s)` is an exact decimal, and `money` is one of them

**Reference:** [ch 04 § Exact decimals — `decimal(p, s)`](../language-reference/04-type-system.md#exact-decimals--decimalp-s)

**Status:** PINNED.

**Problem.** `money` holds four decimals and `decimal` is a float on the wire, so
an exchange rate, a unit price or a crypto amount had no exact type.

**Decision.**

- `decimal(p, s)` declares both numbers, by position or as `precision:` and
  `scale:`, with `1 <= p <= 38` and `0 <= s <= p`. The column is
  `DECIMAL(p, s)`. A bare `decimal` stays the loose number.
- `money` is `decimal(19, 4)`: one representation, one set of rules.
- The value is exact in memory whatever its size. The size decides the edges
  only: a JSON number up to 15 digits, which a float64 carries exactly, and a
  string with `s` decimals above that.
- Input is never rounded: a request value with more digits than the type holds is
  a 422 at its field. A computed value is rounded half-even once, where it is
  stored or sent, and is a 422 when its column cannot hold it.
- Any two exact decimals add, subtract, multiply, divide and compare, and each is
  assignable to the other. A bare `decimal` only scales one (`price * rate`);
  every other mix is written as a conversion.

**Why.** Rounding input would accept a value the caller never sent; rounding a
computed value is what a column does anyway, so it happens once and at one place.
A number on the wire keeps the small sizes readable for every client, and 15 is
the last size a JSON number carries without loss. Assignability between sizes
follows from the rounding rule: the type of the target says how the value is
stored, so a cast would say it twice.

**Consequences.** Working precision is 76 digits, enough for a product of two of
the largest sizes. A changed size is a column change: safe when the new size holds
every old value, destructive otherwise, and breaking for clients when `p` crosses
15. Frozen targets refuse a size of its own and a product or quotient of two exact
decimals (`loom.target-frozen-unsupported`), and keep rounding a `money` sent with
more than four decimals.

**Enforced by:** `test/language/exact-decimal.test.ts`, `test/fixtures/corpus/exact-decimal.ddd`
