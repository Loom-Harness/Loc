// The .NET rehydration-holder type name (F-015, #2922).
//
// Every emitted aggregate / entity-part class carries a NESTED init-only
// holder that the persistence adapters fill and pass to `_Create(…)`:
//
//     public sealed class __State { public OrderId Id { get; init; } … }
//     public static Order _Create(__State s) { … }
//
// The plain word would collide with a model that has a `state` field: that
// emits `public string State { get; }` on the same class (CS0102) and a slot
// named after its enclosing type inside the holder (CS0542).  So the emitters
// write the reserved spelling below, and `spellCsMembers` gives it the word
// `State`, or `StoredState` in a project that already uses `State`.
//
// One exported constant so the declaration site (`emit/entity.ts`) and every
// construction site (`emit/dapper.ts`, `render-expr.ts`) cannot drift apart.

/** Nested rehydration-holder type name, e.g. `Order.__State`. */
export const CS_STATE_HOLDER = "__State";

/** `<Type>.__State` — the holder as named from OUTSIDE the entity class. */
export function csStateHolderOf(typeName: string): string {
  return `${typeName}.${CS_STATE_HOLDER}`;
}
