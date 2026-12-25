// What a `rateLimited(n, per: …, by: …)` clause counts and answers.
//
// The counter lives in the deployable's database, so a limit holds across
// every replica.  One row per (bucket, key, window): a fixed window starting
// at a multiple of `windowMs` since the epoch.  A call is counted whether it is
// admitted or refused, after every gate that reads the request alone, in its own
// statement ahead of the body's transaction, so a body that fails keeps the
// count.  An operation's gate that reads the row, and its `when`, run inside
// that transaction, after the count.  A call over the limit answers 429 with `Retry-After`, the seconds
// left in the window.  It is counted once, where the request enters: a handler
// another body reaches with `send` is not counted.

import {
  type BoundedContextIR,
  type DeclaredSystemIR,
  type DeployableIR,
  exprUsesCurrentUser,
  type RateLimitIR,
  type WorkflowStmtIR,
} from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import type { BodyGatePlan } from "./gate-ladder.js";
import { lookupOp } from "./operation-lookup.js";

export const RATE_LIMITED_STATUS = 429;
export const RATE_LIMITED_PROBLEM_CODE = "problem.rate-limited";

export const RATE_LIMIT_COLUMNS = [
  { name: "bucket", type: "text", nullable: false },
  { name: "key", type: "text", nullable: false },
  { name: "window_start", type: "datetime", nullable: false },
  { name: "count", type: "int", nullable: false },
] as const;

export const RATE_LIMIT_PRIMARY_KEY = ["bucket", "key", "window_start"] as const;

/** The limits a request entering by handler `h` is counted against, once each:
 *  the handler's own clause, then those of the operations its body calls.  A
 *  limit follows its operation as a `requires` gate does, whoever wrote the
 *  handler; a hand-written (`extern`) body's calls are not visible here. */
export function entryLimits(
  h: { readonly rateLimit?: RateLimitIR; readonly statements: readonly WorkflowStmtIR[] },
  ctx: Pick<BoundedContextIR, "aggregates">,
): RateLimitIR[] {
  const byBucket = new Map<string, RateLimitIR>();
  if (h.rateLimit) byBucket.set(h.rateLimit.bucket, h.rateLimit);
  for (const top of h.statements)
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind !== "op-call") return;
      const limit = lookupOp(ctx, s.aggName, s.op)?.rateLimit;
      if (limit && !byBucket.has(limit.bucket)) byBucket.set(limit.bucket, limit);
    });
  return [...byBucket.values()];
}

/** Whether one of those limits counts by the caller. */
export function limitsReadUser(limits: readonly RateLimitIR[]): boolean {
  return limits.some((l) => exprUsesCurrentUser(l.key));
}

/** Every rate limit an entry of the context is counted against. */
export function rateLimitsOf(ctx: BoundedContextIR): RateLimitIR[] {
  return [
    ...[...ctx.commandHandlers, ...(ctx.queryHandlers ?? [])].flatMap((h) => entryLimits(h, ctx)),
    ...ctx.workflows.flatMap((w) => w.creates).flatMap((c) => (c.rateLimit ? [c.rateLimit] : [])),
  ];
}

/** The header gates a counted body opens with, which run ahead of the count. */
export function gatesAheadOfCount(statements: readonly WorkflowStmtIR[]): WorkflowStmtIR[] {
  const end = statements.findIndex((s) => s.kind !== "requires");
  return statements.slice(0, end < 0 ? statements.length : end);
}

/** `plan` for a counted body, whose request-only gates already ran ahead of its
 *  transaction: its loads run none again. */
export function gatesTakenAhead(plan: BodyGatePlan): BodyGatePlan {
  return { ...plan, beforeLoad: () => [] };
}

/** Whether `deployable` hosts a counted handler or create, and so keeps the
 *  counter table. */
export function keepsRateLimits(deployable: DeployableIR, sys: DeclaredSystemIR): boolean {
  return sys.subdomains.some((sd) =>
    sd.contexts.some((c) => deployable.contextNames.includes(c.name) && rateLimitsOf(c).length > 0),
  );
}
