# D-BINDING-LAYOUT — storage layout is declared on the binding, per aggregate

**Reference:** [ch 14 § Per-aggregate layout: `shape` and `inheritanceUsing`](../language-reference/14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing), [ch 08 § `inheritanceUsing: …` — the storage strategy](../language-reference/08-inheritance-and-polymorphism.md#inheritanceusing---the-storage-strategy)

**Status:** PINNED.

**Question.** `shape:` (relational / embedded / document) and `inheritanceUsing:`
(sharedTable / ownTable) say how an aggregate is laid out in storage. They were
header clauses on the aggregate, beside `persistedAs:`. Where should they live?

**Decision.** On the `resource` binding of the aggregate's context, as per-aggregate
maps, and nowhere else:

```ddd
resource shop {
  for: Shopping, kind: state, use: pg,
  shape: { Cart: document, Wishlist: embedded },
  inheritanceUsing: { Payment: sharedTable }
}
```

- The layout is a storage fact: it changes tables and wire shape, never the
  domain. The model describes the domain; the binding describes how it is stored.
- The map is per aggregate, not per context, because one context mixes shapes
  (a relational `Customer`, a `document` `Cart` and an `embedded` `Wishlist`) under
  one binding.
- The maps live on the `kind: state` binding. An entry on another kind is
  `loom.resource-layout-not-state`; an entry naming an unknown aggregate or an
  aggregate twice is `loom.resource-layout-unknown-aggregate` /
  `loom.resource-layout-duplicate`.
- `persistedAs: eventLog` stays on the aggregate header: event sourcing is what the
  aggregate *is*, not where its rows go. A layout entry naming an event-sourced
  aggregate is a compile error, `loom.resource-layout-on-event-sourced`: an event
  log is a stream with no table layout to choose.
- An event-sourced concrete of a `sharedTable` hierarchy has no row to share with
  its base, so its layout is `ownTable` by derivation: the entry that would say so
  is the one the previous rule refuses, and nothing needs to write it.
- A refusal a layout causes (`loom.saving-shape-unsupported`,
  `loom.tph-backend-unsupported`, the inheritance rules) points at the binding
  entry, so the fix is edited where the layout is written.
- The old spellings are refused, not aliased: `loom.removed-aggregate-layout-header`
  for a header clause and `loom.removed-binding-shape-scalar` for a bare
  `shape: document` on a binding. `scripts/codemod-binding-layout.mjs` rewrites a
  model; both messages name it.

**Consequence for the API.** A binding's `shape:` can change what an aggregate's
list read answers. A relational aggregate's `GET /<plural>` answers the `paged`
envelope; a `document` or `embedded` one answers a bare array, because its rows are
not sliced by `LIMIT`/`OFFSET`. The difference is documented in
[`payloads.md`](../payloads.md#the-implicit-list-read-follows-the-bindings-shape)
and [`inheritance.md`](../inheritance.md).

**Mechanism.** The lowerer folds the state binding's entry for each aggregate onto
`AggregateIR.savingShape` / `inheritanceUsing`, so every emitter reads one place.
`src/language/binding-layout.ts` answers the same question on the AST for the macro
layer and the AST validators, across the project's import closure.

**Enforced by:** `test/language/validation/resource-layout.test.ts`
