// Lowering the header's `rateLimited(n, per: <duration>, by: <key>)` clause
// (⑤b leaf, imported by `lower-workflow.ts`).  A clause the validator refuses
// (`loom.rate-limit-invalid`) lowers to nothing.

import type { RateLimit } from "../../language/generated/ast.js";
import { readRateLimit } from "../../language/rate-limit.js";
import type { RateLimitIR } from "../types/loom-ir.js";
import { lowerExpr } from "./lower-expr.js";
import type { Env } from "./lower-types.js";

/** The `rateLimit` slot of a callable whose header holds `limits`, counted in
 *  bucket `bucket`. */
export function lowerRateLimit(
  limits: readonly RateLimit[],
  env: Env,
  bucket: string,
): { rateLimit?: RateLimitIR } {
  const [limit] = limits;
  if (!limit) return {};
  const { max, windowMs, key } = readRateLimit(limit);
  if (max === undefined || windowMs === undefined || key === undefined) return {};
  return { rateLimit: { bucket, max, windowMs, key: lowerExpr(key, env) } };
}
