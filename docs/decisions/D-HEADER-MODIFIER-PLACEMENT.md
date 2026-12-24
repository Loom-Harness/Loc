# D-HEADER-MODIFIER-PLACEMENT — aggregate header modifiers are placed by meaning: the prefix says what it is, the header region how it is realized

**Reference:** [ch 03 § `aggregate`](../language-reference/03-domain-modeling.md#aggregate)

**Status:** applied (see the comment on the aggregate header in
`src/language/ddd.langium`).

**Decision.**
- Prefix: what the declaration IS at the type level (`abstract`).
- Header region after the name: how it PARTICIPATES or is REALIZED
  (`persistedAs:`, `shape:`, `inheritanceUsing:`, `audited`).
  The region is order-independent and colon-uniform.

**Why.** The prefix slot reads as access/nature territory (`private
operation`, `abstract`); a participation or realization modifier hoisted
there reads as a nature claim. `audited` is per-aggregate participation in a
compiler-owned facility (the audit log), the same category as `persistedAs:`.

**Consequence.** A new header modifier is placed by this rule, not by its
value type.

**Enforced by:** `test/language/parsing/aggregate-header-colon-modifiers.test.ts`
