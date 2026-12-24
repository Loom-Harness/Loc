// The algebra of the built-in `Money` value object — one table the typing pass
// (what an operator over Money types to) and the IR plan (what a backend
// renders for it, `src/ir/plan/money-ops.ts`) both read.
//
//   Money ± Money                  → Money    the currencies must match
//   Money × {int|long|decimal}     → Money    either side
//   Money ÷ {int|long|decimal}     → Money
//   Money ÷ Money                  → decimal  the ratio; the currencies must match
//   Money < <= > >= Money          → bool     the currencies must match
//   Money == != Money              → bool     never raises: a different code is unequal;
//                                             the amounts compare by value (10 == 10.00)
//
// A currency mismatch is the domain error `loom.currency-mismatch`, a 422.
// Anything else over Money is ill-typed.
//
// Pure data, zero dependencies.

import { MONEY } from "./builtin-type-names.js";

/** The static constructor `Money.zero(c)`: no amount, in currency `c`. */
const MONEY_ZERO = "zero";

/** Is `receiver.member(…)` the static constructor `Money.zero(…)`? */
export function isMoneyZeroCall(receiver: string, member: string): boolean {
  return receiver === MONEY && member === MONEY_ZERO;
}

/** The tail of the refusal of an aggregate over a whole `Money` column: how to
 *  total it per currency.  Empty for any other value object. */
export function moneyAggregateAdvice(voName: string, column: string): string {
  return voName === MONEY ? `; sum '${column}.amount' and 'group by ${column}.currency'` : "";
}

/** The named argument of `.sum(λ, zero: Money)`. */
export const MONEY_SUM_ZERO_ARG = "zero";

/** An operand of a Money operator, by its type. */
export type MoneyOperand = "money" | "scalar" | "other";

/** What an operator over Money computes. */
export type MoneyOpKind =
  | "add"
  | "sub"
  | "scale"
  | "divide"
  | "ratio"
  | "lt"
  | "le"
  | "gt"
  | "ge"
  | "eq"
  | "ne";

/** The result of a Money operator: the `Money` value object, a `decimal`
 *  ratio, or a `bool`. */
export type MoneyResult = "money" | "decimal" | "bool";

export interface MoneyOp {
  readonly kind: MoneyOpKind;
  readonly result: MoneyResult;
  /** Does the operator raise `loom.currency-mismatch` on two codes? */
  readonly checksCurrency: boolean;
  /** For `scale`: is the Money the left operand? */
  readonly moneyLeft: boolean;
}

/** Is `name` the built-in Money value object's name? */
export function isMoneyName(name: string | undefined): boolean {
  return name === MONEY;
}

/** Does a source type name the built-in Money, one value of it (present or
 *  optional)?  The AST half of `isMoneyType` (`src/ir/plan/money-ops.ts`), for
 *  the macros, which run before lowering. */
export function isMoneyTypeRef(type: {
  readonly array?: boolean;
  readonly base: { readonly $type: string; readonly target?: { readonly $refText: string } };
}): boolean {
  return !type.array && type.base.$type === "NamedType" && isMoneyName(type.base.target?.$refText);
}

/** The scalar primitives a Money scales by. */
export const MONEY_SCALARS: ReadonlySet<string> = new Set(["int", "long", "decimal"]);

const ORDERING: Readonly<Record<string, MoneyOpKind>> = {
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
};

/** The Money operator `left op right` denotes, or undefined when neither side is
 *  Money (not a Money operator) — and `"ill-typed"` when one side is Money and
 *  the combination is not in the table. */
export function moneyOp(
  left: MoneyOperand,
  op: string,
  right: MoneyOperand,
): MoneyOp | "ill-typed" | undefined {
  if (left !== "money" && right !== "money") return undefined;
  const both = left === "money" && right === "money";
  if (both) {
    if (op === "+") return { kind: "add", result: "money", checksCurrency: true, moneyLeft: true };
    if (op === "-") return { kind: "sub", result: "money", checksCurrency: true, moneyLeft: true };
    if (op === "/")
      return { kind: "ratio", result: "decimal", checksCurrency: true, moneyLeft: true };
    const ord = ORDERING[op];
    if (ord) return { kind: ord, result: "bool", checksCurrency: true, moneyLeft: true };
    if (op === "==") return { kind: "eq", result: "bool", checksCurrency: false, moneyLeft: true };
    if (op === "!=") return { kind: "ne", result: "bool", checksCurrency: false, moneyLeft: true };
    return "ill-typed";
  }
  const scalar = left === "scalar" || right === "scalar";
  if (!scalar) return "ill-typed";
  if (op === "*")
    return { kind: "scale", result: "money", checksCurrency: false, moneyLeft: left === "money" };
  if (op === "/" && left === "money")
    return { kind: "divide", result: "money", checksCurrency: false, moneyLeft: true };
  return "ill-typed";
}
