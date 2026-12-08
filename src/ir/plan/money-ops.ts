// An operator over the built-in `Money` value object — decided once, from the
// algebra in `src/util/money-algebra.ts`: what it computes, what it returns,
// and whether it raises `currency-mismatch` (422) on two codes.  A target
// spells the currency check and the amount arithmetic in its own idiom;
// equality is the value-object equality plan's (by value, never raising).

import { isMoneyName, MONEY_SCALARS, type MoneyOp, moneyOp } from "../../util/money-algebra.js";
import type { ExprIR, TypeIR } from "../types/loom-ir.js";

type BinaryExpr = Extract<ExprIR, { kind: "binary" }>;

/** Is `t` the built-in Money value object (present)? */
export function isMoneyType(t: TypeIR | undefined): boolean {
  return t?.kind === "valueobject" && isMoneyName(t.name);
}

function operand(t: TypeIR | undefined): "money" | "scalar" | "other" {
  if (isMoneyType(t)) return "money";
  if (t?.kind === "primitive" && MONEY_SCALARS.has(t.name)) return "scalar";
  return "other";
}

/** The Money operator a binary node is, or undefined when it is not one.
 *  Equality (`==` / `!=`) is answered by `valueObjectEqualityPlan`, so it is
 *  not a Money operator here. */
export function moneyOpPlan(e: BinaryExpr): MoneyOp | undefined {
  const op = moneyOp(operand(e.leftType), e.op, operand(e.rightType));
  if (op === undefined || op === "ill-typed") return undefined;
  if (op.kind === "eq" || op.kind === "ne") return undefined;
  return op;
}
