// `rateLimited(n, per: <duration>, by: <key>)`, the counting clause of a
// callable's header.  Its arguments are ordinary call arguments; this is the
// one place that reads them, for the validator and for lowering.

import { DURATION_UNIT_MS, durationUnitOf } from "../util/temporal.js";
import {
  type CallArg,
  type Expression,
  isCallSuffix,
  isIntLit,
  isNameRef,
  isPostfixChain,
  type RateLimit,
} from "./generated/ast.js";

export interface RateLimitArgs {
  /** The first argument, when it is a positive whole number. */
  readonly max?: number;
  /** `per:` in milliseconds, when it is `days(n)` / `hours(n)` / `minutes(n)`
   *  of a positive whole number. */
  readonly windowMs?: number;
  /** The `by:` expression. */
  readonly key?: Expression;
  /** Arguments that are none of the three, a repeated one included. */
  readonly extra: readonly CallArg[];
}

const positiveInt = (e: Expression | undefined): number | undefined =>
  isIntLit(e) && Number(e.value) > 0 ? Number(e.value) : undefined;

function windowMs(e: Expression | undefined): number | undefined {
  if (!isPostfixChain(e) || !isNameRef(e.head) || e.suffixes.length !== 1) return undefined;
  const unit = durationUnitOf(e.head.name);
  const [call] = e.suffixes;
  if (!unit || !isCallSuffix(call) || call.args.length !== 1) return undefined;
  const n = positiveInt(call.args[0]?.value);
  return n === undefined ? undefined : n * DURATION_UNIT_MS[unit];
}

export function readRateLimit(limit: RateLimit): RateLimitArgs {
  const count = limit.args[0]?.name ? undefined : limit.args[0];
  const per = limit.args.find((a) => a.name === "per");
  const by = limit.args.find((a) => a.name === "by");
  const max = positiveInt(count?.value);
  const window = windowMs(per?.value);
  return {
    ...(max === undefined ? {} : { max }),
    ...(window === undefined ? {} : { windowMs: window }),
    ...(by ? { key: by.value } : {}),
    extra: limit.args.filter((a) => a !== count && a !== per && a !== by),
  };
}
