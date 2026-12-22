// `rateLimited(n, per: <duration>, by: <key>)` — the rate-limit conjunct of a
// header gate (`requires rateLimited(…)`, `requires isOps() && rateLimited(…)`).
// It is not a predicate a backend evaluates: lowering takes it out of the gate
// into the declaration's `rateLimit`, and the gates that remain run ahead of it,
// so a caller they refuse uses no quota.  The AST shape is read here once, by
// lowering and by the validator.

import {
  type Expression,
  isBinaryChain,
  isCallSuffix,
  isNameRef,
  isParenExpr,
  isPostfixChain,
  type PostfixChain,
} from "./generated/ast.js";

export const RATE_LIMITED_FN = "rateLimited";

export type RateLimitCall = PostfixChain;

export function isRateLimitCall(e: Expression): e is RateLimitCall {
  if (!isPostfixChain(e) || e.suffixes.length !== 1) return false;
  const [call] = e.suffixes;
  return isNameRef(e.head) && e.head.name === RATE_LIMITED_FN && isCallSuffix(call!);
}

/** The `&&` conjuncts of a gate, through parentheses. */
function conjuncts(e: Expression): Expression[] {
  if (isParenExpr(e)) return conjuncts(e.inner);
  if (isBinaryChain(e) && e.ops.every((op) => op === "&&"))
    return [e.head, ...e.rest].flatMap(conjuncts);
  return [e];
}

/** A gate split into the predicates it states and its `rateLimited` calls.  A
 *  gate with none is returned whole. */
export function splitRateGate(gate: Expression): {
  readonly rest: readonly Expression[];
  readonly limits: readonly RateLimitCall[];
} {
  const parts = conjuncts(gate);
  const limits = parts.filter(isRateLimitCall);
  if (limits.length === 0) return { rest: [gate], limits };
  return { rest: parts.filter((p) => !isRateLimitCall(p)), limits };
}
