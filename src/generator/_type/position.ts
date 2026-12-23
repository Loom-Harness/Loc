import {
  TYPE_POSITIONS,
  type TypeKey,
  type TypePosition,
  type TypeWrapper,
  typeKeyOf,
} from "../../ir/plan/type-positions.js";
import type { TypeIR } from "../../ir/types/loom-ir.js";

// ---------------------------------------------------------------------------
// The renderer table of a type position.  Its keys come from the facts
// (`TYPE_POSITIONS`): a cell that renders must be here, a refused one cannot.
// ---------------------------------------------------------------------------

/** The types `P` renders under wrapper `W`. */
type Rendered<P extends TypePosition, W extends TypeWrapper> = {
  [K in TypeKey]: (typeof TYPE_POSITIONS)[P][K][W] extends "render" ? K : never;
}[TypeKey];

/** The `TypeIR` a row's renderer receives. */
type TypeOf<K extends TypeKey> = K extends "record" | "model"
  ? Extract<TypeIR, { kind: "entity" }>
  : K extends TypeIR["kind"]
    ? Extract<TypeIR, { kind: K }>
    : Extract<TypeIR, { kind: "primitive" }>;

/** `E` is what an element renderer answers, where that is not what a value's
 *  does (a conversion to apply, or none). */
export interface PositionTable<P extends TypePosition, C, R, E = R> {
  /** One value, plain or inside `optional`. */
  readonly value: {
    readonly [K in Rendered<P, "plain"> | Rendered<P, "optional">]: (t: TypeOf<K>, cx: C) => R;
  };
  /** One element of a list. */
  readonly element: { readonly [K in Rendered<P, "list">]: (t: TypeOf<K>, cx: C) => E };
  readonly optional: (inner: Exclude<TypeIR, { kind: "optional" }>, cx: C) => R;
  readonly list: (element: TypeIR, cx: C) => R;
}

/** Render `t` at `position` through its table. */
export function renderAt<P extends TypePosition, C, R, E>(
  position: P,
  table: PositionTable<P, C, R, E>,
  t: TypeIR,
  cx: C,
): R {
  if (t.kind === "optional") {
    return t.inner.kind === "optional"
      ? renderAt(position, table, t.inner, cx)
      : table.optional(t.inner, cx);
  }
  if (t.kind === "array") return table.list(t.element, cx);
  return cell(position, table.value, t, "plain", cx);
}

/** Render one list element of `position`. */
export function renderElementAt<P extends TypePosition, C, R, E>(
  position: P,
  table: PositionTable<P, C, R, E>,
  t: TypeIR,
  cx: C,
): E {
  if (t.kind === "optional" || t.kind === "array")
    throw new Error(`loom internal: a ${t.kind} is not a list element at '${position}'`);
  return cell(position, table.element, t, "list", cx);
}

function cell<C, R>(
  position: TypePosition,
  // The table's own type proves each renderer takes the type of its row.
  row: object,
  t: Exclude<TypeIR, { kind: "optional" | "array" }>,
  wrapper: TypeWrapper,
  cx: C,
): R {
  const key = typeKeyOf(t);
  const leaf = (row as Partial<Record<TypeKey, (t: TypeIR, cx: C) => R>>)[key];
  if (!leaf) {
    throw new Error(
      `loom internal: '${key}' reached type position '${position}', which refuses it (${TYPE_POSITIONS[position][key][wrapper]})`,
    );
  }
  return leaf(t, cx);
}
