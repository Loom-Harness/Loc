// ---------------------------------------------------------------------------
// TypeTarget — the shared `TypeIR.kind` dispatcher for the backends' type
// printers.  Expression-side analogue of `src/generator/_expr/target.ts`
// (`ExprTarget` / `renderExprWith`): this file OWNS the exhaustive
// `TypeIR.kind` switch + all recursion once, and each backend supplies only a
// leaf table (`TS_TYPE_TARGET` / `CS_TYPE_TARGET` / `JAVA_TYPE_TARGET` /
// `PY_TYPE_TARGET`).  Before the extraction the same ~12-arm switch was
// hand-rolled in five places (`renderTsType` / `renderCsType` /
// `renderJavaType` + `boxedJavaType` / `renderPyType`), each carrying the
// identical `enum`/`valueobject`/`entity` → `t.name` arms and the same
// primitive-name inner switch — a new domain-logic backend now writes one
// target, not a new dispatcher.
//
// The uniform arms are handled here, never on the interface (mirrors
// `paren`/`this` on `ExprTarget`):
//   - `enum` / `valueobject` / `entity` all render `t.name` on every backend.
//   - `slot` / `action` are UI-only param markers that never reach a backend;
//     the dispatcher throws, keeping the assumption explicit.
// ---------------------------------------------------------------------------

import type { PrimitiveName, TypeIR } from "../../ir/types/loom-ir.js";
import { eventIdent, idTypeName } from "../../ir/util/view-names.js";

/** Boxing/position mode threaded through recursion.  `reference` marks a
 *  position that cannot hold an unboxed primitive — an array element, a
 *  nullable optional, or a generic type argument.  Only Java distinguishes the
 *  two (it boxes `int`/`long`/`bool` in reference position, `int` → `Integer`);
 *  every other backend's `primitive` leaf ignores the mode, so threading it is
 *  a no-op for TS / .NET / Python. */
export type TypeMode = "value" | "reference";

type GenericInstanceType = Extract<TypeIR, { kind: "genericInstance" }>;
type UnionType = Extract<TypeIR, { kind: "union" }>;

/**
 * Per-backend leaf formatters for the divergent `TypeIR.kind` arms.  Recursive
 * sub-parts arrive already rendered (`array` / `optional`), except the two arms
 * where a leaf branches on the raw node (`genericInstance` / `union`) and so
 * receive a `recur` that renders a sub-type in `reference` mode.
 */
export interface TypeTarget {
  /** A primitive scalar (`int`, `money`, `datetime`, …).  `mode` is
   *  `reference` when the primitive sits in a boxed position; only Java acts
   *  on it. */
  primitive(name: Exclude<PrimitiveName, "bytes">, mode: TypeMode): string;
  /** An aggregate/entity id reference (`OrderId`); TS namespaces it `Ids.`. */
  id(targetName: string): string;
  /** A homogeneous array; `element` arrives rendered in `reference` mode. */
  array(element: string): string;
  /** An optional / nullable; `inner` arrives rendered in `reference` mode. */
  optional(inner: string): string;
  /** A carrier-bounded generic (`order paged` → `Paged<Order>`, or a
   *  monomorphized record shape on the structural TS backend).  `recur`
   *  renders a sub-type in `reference` mode. */
  genericInstance(t: GenericInstanceType, recur: (t: TypeIR) => string): string;
  /** A discriminated union (`A or B`, `T option`).  Nominal backends return the
   *  union's instance name; the structural TS backend inlines the tagged
   *  variants through its own variant renderer (which re-enters via the public
   *  `renderTsType` wrapper), so no `recur` is threaded here. */
  union(t: UnionType): string;
  /** The `none` unit type — appears standalone only defensively (it normally
   *  lives inside an option's union). */
  none(): string;
  /** A nominal `enum` / `valueobject` / `entity` reference.  Optional: absent,
   *  the bare declared name is written (every backend but python, whose leaf
   *  writes an import marker — M-T9.84). */
  named?(kind: "enum" | "valueobject" | "entity", name: string): string;
}

/** The live half of the contract: the leaves only the reference backend's
 *  table is typed with (`src/util/post-freeze-constructs.ts`).  A frozen
 *  backend never sees a `bytes` (`type:bytes@record` is refused there). */
export interface LiveTypeTarget extends TypeTarget {
  /** An opaque byte string (`bytes(max: N)`). */
  bytes(): string;
}

/**
 * Dispatch a resolved `TypeIR` through a backend's `TypeTarget`.  Owns the full
 * `TypeIR.kind` switch and all recursion; the exhaustive switch makes a new
 * `kind` a compile error until handled.  `mode` defaults to `value` (the top
 * level); the dispatcher re-enters in `reference` mode for the boxed positions
 * (array element, optional inner, generic argument).
 */
export function renderTypeWith(t: TypeIR, target: TypeTarget, mode: TypeMode = "value"): string {
  const recur = (x: TypeIR): string => renderTypeWith(x, target, "reference");
  switch (t.kind) {
    case "primitive":
      if (t.name === "bytes") {
        if (!("bytes" in target)) throw new Error("type: `bytes` renders on the live targets only");
        return (target as LiveTypeTarget).bytes();
      }
      return target.primitive(t.name, mode);
    case "id":
      return target.id(idTypeName(t));
    case "enum":
    case "valueobject":
    case "entity":
      return target.named ? target.named(t.kind, t.name) : eventIdent(t.name);
    case "array":
      return target.array(recur(t.element));
    case "optional":
      // A NESTED optional is degenerate — `T??` means exactly `T?` in every
      // target language — and rendering it verbatim is not merely redundant,
      // it does not compile: `.NET` gets `CustomerId??` (`??` is the
      // null-coalescing OPERATOR, not a type suffix, so the project does not
      // parse), TS gets `Ids.CustomerId | null | null`, Python gets
      // `CustomerId | None | None`.  It arises whenever an emitter wraps a
      // field's type in `optional` off the redundant `FieldIR.optional` flag,
      // because `FieldIR.type` ALREADY carries the wrapper for every field
      // lowered from source (`lowerAtom` wraps on `t.optional`).  Collapse it
      // once, here, instead of at each construction site — the auth emitters
      // hit this for an `X id?` user claim (D6/P2).
      return target.optional(recur(flattenOptional(t.inner)));
    case "action":
    case "slot":
      throw new Error(
        "renderTypeWith: 'slot'/'action' type is UI-only and should not reach a backend.",
      );
    case "genericInstance":
      return target.genericInstance(t, recur);
    case "union":
      return target.union(t);
    case "none":
      return target.none();
  }
}

/** Strip any further `optional` wrappers off an optional's inner type.
 *  `T??` collapses to `T?`; a non-optional inner is returned unchanged. */
function flattenOptional(t: TypeIR): TypeIR {
  let inner = t;
  while (inner.kind === "optional") inner = inner.inner;
  return inner;
}
