// What a `rateLimited(n, per: …, by: …)` clause counts and answers.
//
// The counter lives in the deployable's database, so a limit holds across
// every replica.  One row per (bucket, key, window): a fixed window starting
// at a multiple of `windowMs` since the epoch.  A call is counted whether it is
// admitted or refused, after every other header gate has passed, in its own
// statement ahead of the body's transaction, so a body that fails keeps the
// count.  A call over the limit answers 429 with `Retry-After`, the seconds
// left in the window.  It is counted once, where the request enters: a handler
// another body reaches with `send` is not counted.

import type {
  BoundedContextIR,
  DeployableIR,
  RateLimitIR,
  SystemIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";

export const RATE_LIMITED_STATUS = 429;
export const RATE_LIMITED_PROBLEM_CODE = "problem.rate-limited";

export const RATE_LIMIT_COLUMNS = [
  { name: "bucket", type: "text", nullable: false },
  { name: "key", type: "text", nullable: false },
  { name: "window_start", type: "datetime", nullable: false },
  { name: "count", type: "int", nullable: false },
] as const;

export const RATE_LIMIT_PRIMARY_KEY = ["bucket", "key", "window_start"] as const;

/** Every rate limit a context's handlers and command creates state. */
export function rateLimitsOf(ctx: BoundedContextIR): RateLimitIR[] {
  return [
    ...ctx.commandHandlers,
    ...(ctx.queryHandlers ?? []),
    ...ctx.workflows.flatMap((w) => w.creates),
  ].flatMap((h) => (h.rateLimit ? [h.rateLimit] : []));
}

/** The header gates a counted body opens with, which run ahead of the count. */
export function gatesAheadOfCount(statements: readonly WorkflowStmtIR[]): WorkflowStmtIR[] {
  const end = statements.findIndex((s) => s.kind !== "requires");
  return statements.slice(0, end < 0 ? statements.length : end);
}

/** Whether `deployable` hosts a counted handler or create, and so keeps the
 *  counter table. */
export function keepsRateLimits(deployable: DeployableIR, sys: SystemIR): boolean {
  return sys.subdomains.some((sd) =>
    sd.contexts.some((c) => deployable.contextNames.includes(c.name) && rateLimitsOf(c).length > 0),
  );
}
