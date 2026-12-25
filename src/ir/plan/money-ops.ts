// An operator over the built-in `Money` value object — decided once, from the
// algebra in `src/util/money-algebra.ts`: what it computes, what it returns,
// and whether it raises `currency-mismatch` (422) on two codes.  A target
// spells the currency check and the amount arithmetic in its own idiom;
// equality is the value-object equality plan's (by value, never raising).

import { bodyTypeOf } from "../../util/expr-body-type.js";
import {
  isMoneyName,
  MONEY_SCALARS,
  MONEY_SUM_ZERO_ARG,
  type MoneyOp,
  moneyOp,
} from "../../util/money-algebra.js";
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

type MethodCall = Extract<ExprIR, { kind: "method-call" }>;

/** A `.sum` over `Money` — `xs.sum(λ)` (absent when `xs` is empty) or
 *  `xs.sum(λ, zero: z)` (`z` when it is) — decided once.  Every element's
 *  currency is checked against the running total's (`loom.currency-mismatch`),
 *  and with a `zero` the first element is checked against its currency.
 *  Undefined for any other call. */
export function moneySumPlan(
  e: MethodCall,
): { project: ExprIR | undefined; zero: ExprIR | undefined } | undefined {
  if (!e.isCollectionOp || e.member !== "sum") return undefined;
  const lam = e.args[0];
  const bodyT = lam?.kind === "lambda" && lam.body ? bodyTypeOf(lam.body) : undefined;
  const rt = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
  const elementT = rt.kind === "array" ? rt.element : undefined;
  if (!isMoneyType(lam?.kind === "lambda" ? bodyT : elementT)) return undefined;
  const zeroAt = e.argNames?.indexOf(MONEY_SUM_ZERO_ARG) ?? -1;
  return {
    project: lam?.kind === "lambda" ? lam : undefined,
    zero: zeroAt >= 0 ? e.args[zeroAt] : undefined,
  };
}

/** The built-in `Money` a `Money(m)` page display call reads, present or
 *  optional, or undefined when its value is not one (a `money` amount, which
 *  `Money(x, currency: …)` formats). */
export function moneyDisplayValue(call: Extract<ExprIR, { kind: "call" }>): ExprIR | undefined {
  if (call.name !== "Money") return undefined;
  const named = call.argNames?.indexOf("value") ?? -1;
  const value = named >= 0 ? call.args[named] : call.args.find((_, i) => !call.argNames?.[i]);
  return value && isMoneyType(present(bodyTypeOf(value))) ? value : undefined;
}

/** Whether the `Money` a display call reads may be absent. */
export function moneyDisplayOptional(value: ExprIR): boolean {
  return bodyTypeOf(value)?.kind === "optional";
}

function present(t: TypeIR | undefined): TypeIR | undefined {
  return t?.kind === "optional" ? t.inner : t;
}
