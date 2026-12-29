// ---------------------------------------------------------------------------
// A value compared with a column, in the form both node ORMs take it in.
//
// The COLUMN's type decides, not the value's: a `numeric` column (every
// `money` and `decimal`) is a string to drizzle and to MikroORM alike, while
// the value compared with it may be a `number`, a `Decimal`, an `int`
// parameter or a computed call.
// ---------------------------------------------------------------------------

import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { isLong, jsLongLiteral } from "../_expr/js-long.js";
import { type PositionTable, renderAt, renderElementAt } from "../_type/position.js";

type Encode = (value: string) => string;

/** A value to bind: its spelling, and whether it can be null here. */
interface Operand {
  readonly value: string;
  readonly nullable: boolean;
}

const asIs = (_t: TypeIR, cx: Operand): string => cx.value;
const sameElement = (): null => null;
const text = (value: string): string => `String(${value})`;
/** `String(null)` is the text "null", which a `numeric` column rejects. */
const asTextValue = (_t: TypeIR, cx: Operand): string =>
  cx.nullable ? `${cx.value} == null ? null : ${text(cx.value)}` : text(cx.value);
const asText = (): Encode => text;

const FILTER_OPERAND: PositionTable<"filterOperand", Operand, string, Encode | null> = {
  value: {
    string: asIs,
    int: asIs,
    long: asIs,
    bool: asIs,
    date: asIs,
    datetime: asIs,
    guid: asIs,
    json: asIs,
    decimal: asTextValue,
    money: asTextValue,
    File: asIs,
    id: asIs,
    enum: asIs,
    valueobject: asIs,
  },
  element: {
    string: sameElement,
    int: sameElement,
    long: sameElement,
    bool: sameElement,
    date: sameElement,
    datetime: sameElement,
    guid: sameElement,
    json: sameElement,
    decimal: asText,
    money: asText,
    File: sameElement,
    id: sameElement,
    enum: sameElement,
    valueobject: sameElement,
  },
  optional: (inner, cx) => renderAt("filterOperand", FILTER_OPERAND, inner, cx),
  list: (element, cx) => {
    const encode = renderElementAt("filterOperand", FILTER_OPERAND, element, cx);
    return encode ? `${cx.value}.map((__v) => ${encode("__v")})` : cx.value;
  },
};

/** Whether `value` can be null: everything that is not provably present.  A
 *  method call is, because its receiver cannot be optional
 *  (`loom.nullable-receiver`). */
export function mayBeNull(value: ExprIR): boolean {
  if (value.kind === "paren") return mayBeNull(value.inner);
  if (value.kind === "literal") return value.lit === "null";
  if (value.kind === "ref") return value.type?.kind === "optional";
  if (value.kind === "member") return value.memberType.kind === "optional";
  return value.kind !== "method-call";
}

/** The type of the column side of a comparison, or undefined where the operand
 *  is not a field of the row (an intrinsic over a column is an SQL fragment,
 *  which takes any value). */
export function columnTypeOf(column: ExprIR): TypeIR | undefined {
  if (column.kind === "paren") return columnTypeOf(column.inner);
  if (column.kind === "ref") return column.refKind === "this-prop" ? column.type : undefined;
  return column.kind === "member" ? column.memberType : undefined;
}

/** `value` as a column of type `column` holds it.  `nullable` says the value
 *  can be null where it is spelled. */
export function filterOperand(column: TypeIR, value: string, nullable: boolean): string {
  return renderAt("filterOperand", FILTER_OPERAND, column, { value, nullable });
}

/** `rendered`, the text of `value`, as an integer column of type `column` holds
 *  it: a `long` is a `bigint` and an `int` a `number`, and a row type takes no
 *  other.  Undefined when the two are not an `int` and a `long`. */
export function integerOperand(
  column: TypeIR,
  value: ExprIR,
  rendered: string,
  nullable: boolean,
): string | undefined {
  const type = bodyTypeOf(value);
  let as: string | undefined;
  if (isLong(column) && isInt(type)) as = "BigInt";
  if (isInt(column) && isLong(type)) as = "Number";
  if (!as) return undefined;
  if (value.kind === "literal") return as === "BigInt" ? jsLongLiteral(value.value) : value.value;
  return nullable ? `${rendered} == null ? null : ${as}(${rendered})` : `${as}(${rendered})`;
}

const isInt = (t: TypeIR | undefined): boolean => {
  const p = t?.kind === "optional" ? t.inner : t;
  return p?.kind === "primitive" && p.name === "int";
};

/** `list`, each value as a column of type `column` holds it (an optional
 *  column holds the same values as a required one). */
export function filterListOperand(column: TypeIR, list: string): string {
  const element = column.kind === "optional" ? column.inner : column;
  return filterOperand({ kind: "array", element }, list, false);
}

/** Whether a column of this type takes its operand as text. */
export function isTextOperandColumn(column: TypeIR): boolean {
  return filterOperand(column, "v", false) !== "v";
}
