// Lowering the `rateLimited(n, per: <duration>, by: <key>)` conjunct of a
// header gate (⑤b leaf, imported by `lower-workflow.ts`).  The arguments are
// checked by the AST validator (`loom.rate-limit-invalid`); a call that is not
// well formed lowers to nothing.

import {
  type Expression,
  isCallSuffix,
  isIntLit,
  isNameRef,
  isPostfixChain,
} from "../../language/generated/ast.js";
import { splitRateGate } from "../../language/rate-limit.js";
import { DURATION_UNIT_MS, durationUnitOf } from "../../util/temporal.js";
import type { RateLimitIR } from "../types/loom-ir.js";
import { lowerExpr } from "./lower-expr.js";
import type { Env } from "./lower-types.js";

/** `hours(1)` in milliseconds, or undefined for anything else. */
function windowMs(e: Expression): number | undefined {
  if (!isPostfixChain(e) || e.suffixes.length !== 1 || !isNameRef(e.head)) return undefined;
  const unit = durationUnitOf(e.head.name);
  const [call] = e.suffixes;
  if (!unit || !isCallSuffix(call!) || call.args.length !== 1) return undefined;
  const n = call.args[0]!.value;
  return isIntLit(n) ? Number(n.value) * DURATION_UNIT_MS[unit] : undefined;
}

/** The rate limit a header's gates state, keyed in bucket `bucket`. */
export function lowerRateLimit(
  gates: readonly Expression[],
  env: Env,
  bucket: string,
): RateLimitIR | undefined {
  const call = gates.flatMap((g) => splitRateGate(g).limits)[0];
  const suffix = call?.suffixes[0];
  if (!suffix || !isCallSuffix(suffix)) return undefined;
  const [first, ...named] = suffix.args;
  const max = first && !first.name && isIntLit(first.value) ? Number(first.value.value) : undefined;
  const per = named.find((a) => a.name === "per");
  const by = named.find((a) => a.name === "by");
  const window = per ? windowMs(per.value) : undefined;
  if (max === undefined || window === undefined || !by) return undefined;
  return { bucket, max, windowMs: window, key: lowerExpr(by.value, env) };
}
