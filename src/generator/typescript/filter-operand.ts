// ---------------------------------------------------------------------------
// A value compared with a column, in the form both node ORMs take it in.
//
// The COLUMN's type decides, not the value's: a `numeric` column (every
// `money` and `decimal`) is a string to drizzle and to MikroORM alike, while
// the value compared with it may be a `number`, a `Decimal`, an `int`
// parameter or a computed call.
// ---------------------------------------------------------------------------

import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { type PositionTable, renderAt, renderElementAt } from "../_type/position.js";

type Encode = (value: string) => string;

const asIs = (_t: TypeIR, value: string): string => value;
const sameElement = (): null => null;
const asText = (): Encode => (value) => `String(${value})`;

const FILTER_OPERAND: PositionTable<"filterOperand", string, string, Encode | null> = {
  value: {
    string: asIs,
    int: asIs,
    long: asIs,
    bool: asIs,
    date: asIs,
    datetime: asIs,
    guid: asIs,
    json: asIs,
    decimal: (_t, value) => `String(${value})`,
    money: (_t, value) => `String(${value})`,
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
  optional: (inner, value) => renderAt("filterOperand", FILTER_OPERAND, inner, value),
  list: (element, value) => {
    const encode = renderElementAt("filterOperand", FILTER_OPERAND, element, value);
    return encode ? `${value}.map((__v) => ${encode("__v")})` : value;
  },
};

/** The type of the column side of a comparison, or undefined where the operand
 *  is not a field of the row (an intrinsic over a column is an SQL fragment,
 *  which takes any value). */
export function columnTypeOf(column: ExprIR): TypeIR | undefined {
  if (column.kind === "paren") return columnTypeOf(column.inner);
  if (column.kind === "ref") return column.refKind === "this-prop" ? column.type : undefined;
  return column.kind === "member" ? column.memberType : undefined;
}

/** `rendered` as a column of type `column` holds it. */
export function filterOperand(column: TypeIR, rendered: string): string {
  return renderAt("filterOperand", FILTER_OPERAND, column, rendered);
}

/** Whether a column of this type takes its operand as text. */
export function isTextOperandColumn(column: TypeIR): boolean {
  return filterOperand(column, "v") !== "v";
}
