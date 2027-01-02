// ---------------------------------------------------------------------------
// A value compared with a column, in the form both node ORMs take it in.
//
// The COLUMN's type decides, not the value's: a `numeric` column (every
// `money` and `decimal`) is a string to drizzle and to MikroORM alike, while
// the value compared with it may be a `number`, a `Decimal`, an `int`
// parameter or a computed call.
//
// An integer column is the other way round when the value is the WIDER number:
// `1.5` against a `bigint`, or a `long` past the range of an `integer`.  As a
// plain parameter Postgres reads it at the column's type and refuses the query,
// so such a comparison names the value's type (`wideningCast`).
// ---------------------------------------------------------------------------

import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import type { ListMembership } from "../../ir/util/list-membership.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { isLong, jsLongLiteral } from "../_expr/js-long.js";
import { type PositionTable, renderAt, renderElementAt } from "../_type/position.js";

type Encode = (value: string) => string;

/** The number types by the values their column holds. */
const SQL_NUMBER = {
  int: { rank: 0, cast: undefined },
  long: { rank: 1, cast: "bigint" },
  decimal: { rank: 2, cast: "numeric" },
  money: { rank: 2, cast: "numeric" },
} as const;
type NumberType = keyof typeof SQL_NUMBER;

/** A value to bind: its spelling, and whether it can be null here. */
interface Operand {
  readonly value: string;
  readonly nullable: boolean;
  /** The number type of the value, where it has one. */
  readonly from?: NumberType;
}

const asIs = (_t: TypeIR, cx: Operand): string => cx.value;
const sameElement = (): null => null;
const text = (value: string): string => `String(${value})`;
/** `String(null)` is the text "null", which a `numeric` column rejects. */
const asTextValue = (_t: TypeIR, cx: Operand): string =>
  cx.nullable ? `${cx.value} == null ? null : ${text(cx.value)}` : text(cx.value);
const asText = (): Encode => text;
/** A `long` column holds a `bigint`; an `int` value is a `number`. */
const asLongValue = (_t: TypeIR, cx: Operand): string => {
  if (cx.from !== "int") return cx.value;
  return cx.nullable ? `${cx.value} == null ? null : BigInt(${cx.value})` : `BigInt(${cx.value})`;
};

const FILTER_OPERAND: PositionTable<"filterOperand", Operand, string, Encode | null> = {
  value: {
    string: asIs,
    int: asIs,
    long: asLongValue,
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

/** The number type of an operand, or undefined where it is no number. */
function numberTypeOf(e: ExprIR): NumberType | undefined {
  const type = bodyTypeOf(e);
  const held = type?.kind === "optional" ? type.inner : type;
  const name = held?.kind === "primitive" ? held.name : undefined;
  return name !== undefined && Object.hasOwn(SQL_NUMBER, name) ? (name as NumberType) : undefined;
}

/** The type Postgres has to read `value` at to compare it with `column`: the
 *  value's own, where it is wider than the column's.  Undefined where the
 *  column's type holds every such value, or either side is no number. */
export function wideningCast(column: ExprIR, value: ExprIR): "bigint" | "numeric" | undefined {
  const held = numberTypeOf(column);
  const given = numberTypeOf(value);
  if (!held || !given || SQL_NUMBER[held].rank >= SQL_NUMBER[given].rank) return undefined;
  return SQL_NUMBER[given].cast;
}

/** `value` as a parameter that {@link wideningCast} casts. */
export function castOperand(cast: "bigint" | "numeric", value: string, nullable: boolean): string {
  if (cast === "bigint") return value;
  return nullable ? `${value} == null ? null : ${text(value)}` : text(value);
}

/** `value` as a column of type `column` holds it.  `nullable` says the value
 *  can be null where it is spelled. */
export function filterOperand(
  column: TypeIR,
  value: string,
  nullable: boolean,
  from?: NumberType,
): string {
  return renderAt("filterOperand", FILTER_OPERAND, column, { value, nullable, from });
}

/** `rendered`, the text of `value`, as a column of type `column` holds it,
 *  literals included. */
export function columnOperand(
  column: TypeIR,
  value: ExprIR,
  rendered: string,
  nullable: boolean,
): string {
  const given = numberTypeOf(value);
  if (value.kind !== "literal") return filterOperand(column, rendered, nullable, given);
  if (given && isTextOperandColumn(column)) return JSON.stringify(value.value);
  return given === "int" && isLong(column) ? jsLongLiteral(value.value) : rendered;
}

/** The list of the membership `m`, spelled `rendered`, each value as the tested
 *  column holds it (an optional column holds the same values as a required
 *  one).  A list that is absent holds nothing, so it reads as the empty one. */
export function filterListOperand(m: ListMembership, rendered: string): string {
  const list = mayBeNull(m.list) ? `(${rendered} ?? [])` : rendered;
  const column = columnTypeOf(m.value);
  if (!column) return list;
  const element = column.kind === "optional" ? column.inner : column;
  return filterOperand({ kind: "array", element }, list, false);
}

/** Whether a column of this type takes its operand as text. */
function isTextOperandColumn(column: TypeIR): boolean {
  return filterOperand(column, "v", false) !== "v";
}
