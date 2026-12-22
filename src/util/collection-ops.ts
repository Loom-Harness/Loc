// Canonical collection-op catalogue — the single source for both the
// membership check (`isCollectionOp`) and member enumeration
// (`membersOfType` in language/type-system.ts re-uses the signatures
// table).
//
// Pure data: zero language / AST dependencies, so this lives at a leaf
// under src/util/ and every layer (language, ir, generator, system)
// imports from here without back-edges into language/.

export interface CollectionOpSignature {
  name: string;
  /** Free-form display signature for completion-item details
   *  (e.g. `"(λ): bool"`).  Not parsed; purely informational. */
  signature: string;
  /** Fewest and most POSITIONAL arguments the op reads.  An argument past
   *  `max` reaches no renderer, so the call would answer as if it were absent.
   *  Named `zero:` (a Money `sum`) is not positional. */
  min: number;
  max: number;
}

// Cross-backend semantics contract for the EDGE cases (the collection-op twin
// of `src/util/intrinsics.ts`'s per-op edge notes — each op must behave the same
// from `.ddd` source on every target, and the edge is pinned HERE rather than
// rediscovered per backend):
//
//   - `first` is PARTIAL (**D-FIRST-ON-EMPTY**, RS-36): its declared type is a
//     non-optional `T`, so an EMPTY receiver FAILS on every target rather than
//     yielding a null typed as non-null.  The failure is the sanitized 500 RS-28
//     governs — the request was valid and the model's assumption was not — and
//     its message names `firstOrNull`.  node raises through an explicit guard
//     (`_expr/js-collection-ops.ts`) and elixir through `hd/1`; dotnet `.First()`,
//     java `.get(0)` and python `[0]` already raise natively.
//   - `firstOrNull` is the TOTAL form: `T?`, null/nil on empty, never raises.
//   - `min` / `max` / `avg` are likewise declared optional (`T?` / `decimal?`)
//     and yield the empty value rather than raising.
export const COLLECTION_OP_SIGNATURES: ReadonlyArray<CollectionOpSignature> = [
  { name: "count", signature: "int", min: 0, max: 0 },
  // `sum` is typed as the lambda BODY's type (`U`: an `int` projection sums to
  // `int`, a `money` one to `money`), or the element type `T` when called with
  // no lambda — the `sum` arm of `collectionOpType` in language/type-system.ts,
  // not a fixed `decimal`.
  { name: "sum", signature: "(λ?): U", min: 0, max: 1 },
  { name: "all", signature: "(λ): bool", min: 1, max: 1 },
  { name: "any", signature: "(λ?): bool", min: 0, max: 1 },
  { name: "where", signature: "(λ): T[]", min: 1, max: 1 },
  { name: "first", signature: "T", min: 0, max: 0 },
  { name: "firstOrNull", signature: "T?", min: 0, max: 0 },
  { name: "contains", signature: "(x: T): bool", min: 1, max: 1 },
  { name: "map", signature: "(λ): U[]", min: 1, max: 1 },
  { name: "sortBy", signature: "(λ, desc?: bool): T[]", min: 1, max: 2 },
  { name: "distinct", signature: "T[]", min: 0, max: 0 },
  { name: "take", signature: "(n: int): T[]", min: 1, max: 1 },
  { name: "skip", signature: "(n: int): T[]", min: 1, max: 1 },
  { name: "join", signature: "(sep: string): string", min: 1, max: 1 },
  { name: "min", signature: "(λ): U?", min: 1, max: 1 },
  { name: "max", signature: "(λ): U?", min: 1, max: 1 },
  { name: "avg", signature: "(λ?): decimal?", min: 0, max: 1 },
];

const COLLECTION_OPS = new Set(COLLECTION_OP_SIGNATURES.map((o) => o.name));

export function isCollectionOp(name: string): boolean {
  return COLLECTION_OPS.has(name);
}

/** The catalogue signature of a collection op (`""` for a non-op). */
export function collectionOpSignature(name: string): string {
  return COLLECTION_OP_SIGNATURES.find((o) => o.name === name)?.signature ?? "";
}

/** The argument bounds of a collection op, or undefined for a non-op. */
export function collectionOpArity(name: string): CollectionOpSignature | undefined {
  return COLLECTION_OP_SIGNATURES.find((o) => o.name === name);
}
