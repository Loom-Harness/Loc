import type { ExprIR } from "../types/loom-ir.js";

/** The right operand of a `target += value` / `target -= value` an emitter
 *  writes as text after the operator: grouped when it binds looser than the
 *  operator, or when a `-` would take only its first term
 *  (`n -= a - b` is `n - (a - b)`). */
export function sumOperand(value: ExprIR, op: "+" | "-"): ExprIR {
  const loose =
    value.kind === "ternary" ||
    value.kind === "coalesce" ||
    value.kind === "match" ||
    (value.kind === "binary" && op === "-");
  return loose ? { kind: "paren", inner: value } : value;
}
