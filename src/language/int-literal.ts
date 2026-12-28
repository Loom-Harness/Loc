// The digits of an integer literal.
//
// A `long` is int64, and a JS `number` is exact only to 2^53−1.  The value
// converter (`DddValueConverter`) therefore holds a literal past it as a
// `bigint` in the `number`-typed `value`, which a macro's copy of the node keeps
// too.  Read the value here, never off the node.

import { LONG_MAX, LONG_MIN, SAFE_INTEGER_MAX } from "../util/numeric-range.js";
import { type IntLit, isUnaryExpr } from "./generated/ast.js";

/** The value a literal writes. */
export function intLiteralValue(node: IntLit): bigint {
  return BigInt(node.value);
}

/** Whether a JS `number` cannot hold the literal: it is then a `long`. */
export function isLongLiteral(node: IntLit): boolean {
  return intLiteralValue(node) > BigInt(SAFE_INTEGER_MAX);
}

/** Whether the literal is outside int64, counting the sign in front of it. */
export function isPastLong(node: IntLit): boolean {
  const value = intLiteralValue(node);
  const up = node.$container;
  return isUnaryExpr(up) && up.op === "-" ? -value < LONG_MIN : value > LONG_MAX;
}
