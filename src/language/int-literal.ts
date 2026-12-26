// The digits of an integer literal.
//
// The `INT` terminal answers a JS `number`, exact only to 2^53−1, so a literal
// is read off its source text: a `long` is int64.

import { LONG_MAX, LONG_MIN, SAFE_INTEGER_MAX } from "../util/numeric-range.js";
import { type IntLit, isUnaryExpr } from "./generated/ast.js";

/** The value a literal writes. */
export function intLiteralValue(node: IntLit): bigint {
  const written = node.$cstNode?.text?.trim();
  return BigInt(written && /^[0-9]+$/.test(written) ? written : node.value);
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
