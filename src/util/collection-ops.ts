// Canonical collection-op catalogue — the single source for both the
// membership check (`isCollectionOp`) and member enumeration
// (`membersOfType` in language/type-system.ts re-uses the signatures
// table).
//
// Pure data: zero language / AST dependencies, so this lives at a leaf
// under src/util/ and every layer (language, ir, generator, system)
// imports from here without back-edges into language/.

/** One parameter an op reads.  `lambda` binds the element; `int` / `string`
 *  are scalars of that type; `element` is a value comparable to the element;
 *  `flag` must be written `true` or `false`; `result` has the op's own result
 *  type.  A `named` parameter is passed by name and is not positional. */
export interface CollectionParam {
  name: string;
  kind: "lambda" | "int" | "string" | "element" | "flag" | "result";
  optional?: true;
  named?: true;
}

/** What a call answers, over an element `T` and a lambda body `U` (the element
 *  where there is no lambda). */
export type CollectionResult =
  | "int"
  | "bool"
  | "string"
  | "element" // T
  | "element?" // T?
  | "elements" // T[]
  | "bodies" // U[]
  | "total" // U, the sum; a Money sum without `zero:` is U?
  | "extremum" // U?
  | "mean"; // decimal?, money over money

export interface CollectionOpSignature {
  name: string;
  params: readonly CollectionParam[];
  returns: CollectionResult;
  /** Fails on some receivers (an empty one) instead of answering. */
  partial?: true;
  /** How the op is written without parentheses: a `property` every backend
   *  reads as such, or a `call` lowering rewrites it into.  Absent: the op
   *  needs its parentheses. */
  bare?: "property" | "call";
  /** Also takes the multi-key `sort: [a, b desc]` slot in place of its
   *  positional parameters. */
  sortKeys?: true;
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
const predicate = { name: "pred", kind: "lambda" } as const;
const projection = { name: "key", kind: "lambda" } as const;
const optionalProjection = { name: "value", kind: "lambda", optional: true } as const;
const count = { name: "n", kind: "int" } as const;

export const COLLECTION_OP_SIGNATURES: ReadonlyArray<CollectionOpSignature> = [
  { name: "count", params: [], returns: "int", bare: "property" },
  // `sum` is typed as the lambda BODY's type (an `int` projection sums to
  // `int`, a `money` one to `money`), or the element type when called with no
  // lambda.  `zero:` is the empty answer of a Money sum.
  {
    name: "sum",
    params: [optionalProjection, { name: "zero", kind: "result", optional: true, named: true }],
    returns: "total",
  },
  { name: "all", params: [predicate], returns: "bool" },
  // Without a predicate, `any` asks whether the collection is non-empty.
  { name: "any", params: [{ ...predicate, optional: true }], returns: "bool" },
  { name: "where", params: [predicate], returns: "elements" },
  { name: "first", params: [], returns: "element", partial: true, bare: "call" },
  { name: "firstOrNull", params: [], returns: "element?", bare: "call" },
  { name: "contains", params: [{ name: "x", kind: "element" }], returns: "bool" },
  { name: "map", params: [projection], returns: "bodies" },
  {
    name: "sortBy",
    params: [projection, { name: "desc", kind: "flag", optional: true }],
    returns: "elements",
    sortKeys: true,
  },
  { name: "distinct", params: [], returns: "elements", bare: "property" },
  { name: "take", params: [count], returns: "elements" },
  { name: "skip", params: [count], returns: "elements" },
  { name: "join", params: [{ name: "sep", kind: "string" }], returns: "string" },
  { name: "min", params: [projection], returns: "extremum" },
  { name: "max", params: [projection], returns: "extremum" },
  { name: "avg", params: [optionalProjection], returns: "mean" },
];

/** The IR's name for `list + item`: a new list, one item longer.  Not a row of the
 *  catalogue above, because the language has no method spelling for it. */
export const LIST_PLUS_ITEM = "plusItem";

/** The IR's name for `x with { … }` over an `x` that is computed: the lambda, the copy of
 *  its parameter, applied to `x`, which is evaluated once.  No op of a list either. */
export const COPY_WITH = "copyWith";

/** The parameter a computed value is bound to while its copy is built. */
export const COPIED = "__copied__0";

/** `lines.get(id)` on a containment: the part of that id, as a reference the body may write
 *  through; an unknown id answers 404.  No row of the catalogue: any other list has no `get`. */
export const PART_GET = "get";

/** The IR's name for the copy a stored part is put in another place as
 *  (`src/ir/plan/part-copies.ts`).  No spelling of the language. */
export const PART_COPY = "partCopy";

/** The IR's name for the check that a list still holds the part a write goes
 *  through, on `list.partHeld(part, "<field>")` (`src/ir/plan/lost-parts.ts`).  No
 *  spelling of the language. */
export const PART_HELD = "partHeld";

const BY_NAME = new Map(COLLECTION_OP_SIGNATURES.map((o) => [o.name, o]));

export function isCollectionOp(name: string): boolean {
  return BY_NAME.has(name);
}

/** The catalogue row of a collection op, or undefined for a non-op. */
export function collectionOp(name: string): CollectionOpSignature | undefined {
  return BY_NAME.get(name);
}

/** The fewest and most positional arguments `op` reads. */
export function collectionOpArity(op: CollectionOpSignature): { min: number; max: number } {
  const positional = op.params.filter((p) => !p.named);
  return { min: positional.filter((p) => !p.optional).length, max: positional.length };
}

const RESULT_DISPLAY: Record<CollectionResult, string> = {
  int: "int",
  bool: "bool",
  string: "string",
  element: "T",
  "element?": "T?",
  elements: "T[]",
  bodies: "U[]",
  total: "U",
  extremum: "U?",
  mean: "decimal?",
};

function paramDisplay(p: CollectionParam): string {
  const opt = p.optional ? "?" : "";
  switch (p.kind) {
    case "lambda":
      return `λ${opt}`;
    case "int":
    case "string":
      return `${p.name}${opt}: ${p.kind}`;
    case "element":
      return `${p.name}${opt}: T`;
    case "flag":
      return `${p.name}${opt}: bool`;
    case "result":
      return `${p.name}${opt}: U`;
  }
}

/** The display signature, rendered from the row: `(n: int): T[]`, or the bare
 *  result type of an op with no parameters. */
export function renderCollectionSignature(op: CollectionOpSignature): string {
  if (op.params.length === 0) return RESULT_DISPLAY[op.returns];
  return `(${op.params.map(paramDisplay).join(", ")}): ${RESULT_DISPLAY[op.returns]}`;
}
