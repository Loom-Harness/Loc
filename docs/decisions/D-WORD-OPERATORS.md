# D-WORD-OPERATORS — `and`, `or` and `not` are the boolean operators

**Reference:** [ch 05 § Precedence & associativity](../language-reference/05-expressions.md#precedence--associativity)

**Status:** PINNED. Owner ruling, 27 December 2026.

**Decision.**
- Expressions join with `and` / `or` and negate with `not`. There is no symbol form:
  `&&`, `||` and `!` are refused with the word to write (`loom.removed-operator-symbol`).
- Comparisons (`==` `!=` `<` `<=` `>` `>=`), the ternary and `??` are signs.
- `not` binds weaker than a comparison and stronger than `and`: `not a == b` means
  `a != b`. `not` beside a comparison is written with parentheses:
  `(not a) == b`.
- `and`, `or` and `not` are hard keywords: no declaration takes them as its name.
- Every text that quotes an expression to a person writes the words: a diagnostic, the
  rule in a refusal's message, the OpenAPI document, the generated docs.

**Why.** A rule should read as a sentence to somebody who does not program:
`requires not order.closed and currentUser.permissions.contains(ship)`. One spelling,
so two models never differ only in style. The weak `not` is what a reader of the
sentence expects; the tight binding of `!` made `!a == b` mean `(!a) == b`.

**The IR keeps the symbols.** `src/ir/util/source-operator.ts` maps both ways, so a
backend's operator table does not depend on the source spelling.

**Unions.** `Order or NotFound` joins types. A type position never continues into an
expression, so the parser needs no lookahead to tell the two apart.

**Enforced by:** `test/language/parsing/word-operators.test.ts`
