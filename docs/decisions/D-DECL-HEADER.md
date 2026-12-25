# D-DECL-HEADER — one declaration header: `is` capabilities, `has` macros

**Reference:** [ch 22 § The declaration header](../language-reference/22-macros.md#the-declaration-header), [ch 11 § Declaration header](../language-reference/11-capabilities-filters-stamps.md#declaration-header)

**Status:** PINNED.

**Problem.** A declaration listed what it was made of through two spellings
(`with` for capabilities and macros alike, `implements <Cap>` as a body member),
and the reader could not tell a capability (fields, a filter, a stamp) from a
macro (generated operations and declarations) without looking the name up.

**Decision.** One header after the declaration name, with two words:

```ddd
aggregate Note is tenantOwned, timestamped has crud(requires: P), softDelete(requires: P) { … }
event Joined is tenantOwned { … }
```

- `is` names capabilities, `has` names macros (with arguments). A macro after
  `is`, or a capability after `has`, is `loom.macro-word-mismatch`.
- Items come in any order, either word may repeat, and a bare name after a comma
  continues the previous word. `aggregate`, `context`, `ui` and `api` take both
  words; an `event` takes `is` items only.
- The formatter prints one canonical form: the `is` items first, then the `has`
  items, each word once, items in source order.
- **Expansion order is the printed order.** The `is` items apply first, then the
  `has` items, so reformatting a header never changes what it expands to.
- A `has` item never changes a declaration outside its host (a context's
  aggregates are inside it). A macro that needs a capability on its host emits
  `applyCapability(name)`; `unfold` prints it as an `is` item in the header.
- `with` as a header word and `implements <Cap>` are removed
  (`loom.removed-with-header`, `loom.removed-implements`). Neither is in the
  grammar: like every dropped spelling, the refusal is recognised in the source
  text where the parser stops (`src/language/removed-spellings.ts`), so the error
  still lands on the word the author wrote.

**Consequences.**
- `is` and `has` are soft keywords: field, parameter, enum-value and operation
  names may still be spelled `is` / `has`.
- Capability names are checked against the capability inventory and macro names
  against the macro registry, so a misspelled capability no longer falls through
  to "unknown macro".

**Enforced by:** `test/language/validation/removed-forms.test.ts`
