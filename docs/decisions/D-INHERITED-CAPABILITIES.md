# D-INHERITED-CAPABILITIES — a capability on an abstract base applies to every subtype

**Reference:** [ch 11 § Propagation](../language-reference/11-capabilities-filters-stamps.md#propagation--context-vs-aggregate-scope), [ch 08 § `abstract aggregate`](../language-reference/08-inheritance-and-polymorphism.md#abstract-aggregate--the-base)

**Status:** PINNED (owner ruling 2026-10-25, epic #3954).

**Question.** `abstract aggregate Vehicle is softDeletable` + `aggregate Car
extends Vehicle`. Does `Car` hide soft-deleted rows, and may a `Car` read say
`ignoring softDeletable`? Before this ruling the base's fields reached the
subtype but its capability identity did not: the subtype carried `is_deleted`
and nothing filtered it (node, Python, Java, Elixir, .NET Dapper, .NET EF
TPC), `ignoring softDeletable` on the subtype was refused as an unknown
capability, and `is tenantOwned` had to be repeated on every concrete.

**Decision.** A `Car` is a `Vehicle`, so everything a capability on the base
contributes applies to every concrete that `extends` it, transitively: its
filters and bare `filter` declarations, its stamps and its capability tags
(`tenantOwned` included).

- **Where.** Once, in phase ⑥ (`src/ir/enrich/inherited-capabilities.ts`).
  Every backend reads the merged `contextFilters` / `contextFilterOrigins` /
  `contextStamps` / `capabilities` and carries no inheritance logic, and the
  `ignoring` and tenancy validators resolve against the same set.
- **Order.** Ancestors' filters first (root-most first), then the concrete's
  own; `inheritedFilterCount` (`src/ir/util/inheritance.ts`) reads that prefix.
- **Repeats.** A subtype re-applying its base's capability gets that filter once
  (the inherited entry wins); a stamp assignment the base already makes on the
  same event is dropped from the subtype's own rules.
- **.NET EF TPH.** The root config registers the root's filters once,
  unguarded; a subtype neither re-registers them nor prefixes their names, so
  `ignoring <rootCap>` on a subtype lifts the root's filter.
- **Tenancy.** A subtype of a `tenantOwned` base is tenant data with no
  marker of its own; a subtype of a base without it is shared data unless it
  carries `tenantOwned` itself.
- **Policy gates.** `policy { read Base requires … }` and `write Base requires …`
  hold for every concrete below the base. A concrete's own line is added with
  "and": a base's rule cannot be opened from below.
- **Every other rule.** `deny` on a base closes its subtypes, and `changeAudited`
  on a base audits each subtype under its own name. A subtype that declares a
  protected field again repeats the protection
  (`loom.inherited-field-unprotected`), and a read through the base keeps what a
  subtype's own version of a member hides. Where a rule cannot be composed on a
  hierarchy, the model is refused.

Gate: `test/generator/inherited-capability-filter.test.ts` — one case per
backend × TPH/TPC; a Truck read carries the base's `is_deleted` filter and
`ignoring softDeletable` on Truck drops it.

**Enforced by:** `test/fixtures/corpus/inheritance-base-reads.ddd`, `test/fixtures/corpus/policy-on-base.ddd`, `test/fixtures/corpus/audit-on-base.ddd`, `test/ir/policy-line-on-base.test.ts`, `test/ir/rules-on-base.test.ts`, `test/system/policy-line-census.test.ts`
