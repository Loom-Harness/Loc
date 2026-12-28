// The non-2xx statuses a workflow's command route declares.
//
// The set is the shared `errorStatuses("workflow")` table — 403 only when the
// body is guarded, the not-found rung only when the body can answer it, each
// rung resolved through the context's `httpStatus` map — plus, for an
// expected-failure result (`T or E`), the status each `error` arm answers at
// (its `httpStatus` override, else its stdlib default), and the
// still-referenced refusal when the body sends to a handler that deletes a
// row (`referenced-delete.ts`), 502 when the body calls a port or sends a mail
// (`upstream-answer.ts`), and the taken-key refusal when it writes a row under a
// `unique (…)` key (`unique-conflict.ts`), and on a live backend the stale-row
// refusal when it changes a loaded one (`version-conflict.ts`).  The runtime answers
// those same statuses, so a backend that resolved the set any other way would
// publish an OpenAPI document its own server contradicts.

import type { BoundedContextIR, WorkflowIR } from "../types/loom-ir.js";
import { workflowCanAnswerNotFound, workflowIsGuarded } from "../types/queries.js";
import { errorStatuses } from "../util/openapi-errors.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { errorVariantResponse, wireStatus, wireStatusResolver } from "../util/wire-policy.js";
import { commandCreateEntryResult, commandCreateResult } from "../util/workflow-command-route.js";
import { callGates, routedRefusals } from "./gate-ladder.js";
import { UPSTREAM_FAILED } from "./ports.js";
import { RATE_LIMITED_STATUS } from "./rate-limit.js";
import { referencedDeleteAnswer, workflowReachesDelete } from "./referenced-delete.js";
import { type RoutedHandler, sentHandler } from "./route-handler.js";
import { bodyCanRepeatKey, uniqueConflictStatus } from "./unique-conflict.js";
import { bodyCallsUpstream } from "./upstream-answer.js";
import { bodyCanLoseRace } from "./version-conflict.js";
import { sendsIn } from "./workflow-sends.js";

/** The rung resolver every route of `ctx` threads into `errorStatuses`. */
export function routeStatusResolver(
  ctx: Pick<BoundedContextIR, "structuralErrorStatuses">,
): (name: string) => number {
  return wireStatusResolver(ctx.structuralErrorStatuses);
}

/** The statuses the workflow's expected-failure result answers its `error`
 *  arms at, ascending and de-duplicated; empty without an expected-failure
 *  result. */
export function workflowEntryErrorStatuses(wf: WorkflowIR, ctx: BoundedContextIR): number[] {
  const result = commandCreateResult(wf);
  if (!commandCreateEntryResult(wf) || result?.type.kind !== "union") return [];
  const variants = result.type.variants;
  const errorName = (v: (typeof variants)[number]): string | undefined =>
    v.kind === "entity" && v.declKind === "error" ? v.name : undefined;
  // An all-error union has no success body to split from, so its arms answer
  // inside the 200 like any other union.
  if (variants.every((v) => errorName(v) !== undefined)) return [];
  const statuses = variants.flatMap((v) => {
    const name = errorName(v);
    return name === undefined ? [] : [errorVariantResponse(name, ctx.errorStatusOverrides).status];
  });
  return [...new Set(statuses)].sort((a, b) => a - b);
}

/** Every non-2xx status the workflow's command route declares, ascending and
 *  de-duplicated.  `contexts` are those the body's sends resolve among: the
 *  deployable's, or `ctx` alone when it is their merged view. */
export function workflowRouteErrorStatuses(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[] = [ctx],
): number[] {
  // A create or `remove` in the body runs the aggregate's lifecycle gates, so it answers 403
  // like a `requires` of the body's own.
  // So does the handler of a command it sends, which answers the route's caller.
  const sent = sentHandlers(wf, contexts);
  const guarded =
    workflowIsGuarded(wf) ||
    callIsGated(wf, ctx) ||
    sent.some(({ routed, context }) => routedRefusals(routed, context).length > 0);
  const base = errorStatuses("workflow", guarded, routeStatusResolver(ctx), {
    readsAggregate:
      workflowCanAnswerNotFound(wf, ctx) ||
      sent.some(({ routed, context }) => workflowCanAnswerNotFound(routed.handler, context)),
  });
  // A body that sends to a deleting handler answers its still-referenced
  // refusal (`referenced-delete.ts`).
  const referenced = workflowReachesDelete(wf, contexts)
    ? [referencedDeleteAnswer(ctx).status]
    : [];
  // A failed port call or mail answers 502 on a live backend.
  const upstream =
    ctx.readsBeforeWrites && bodyCallsUpstream(wf.statements) ? [UPSTREAM_FAILED.status] : [];
  const limited = wf.creates.some((c) => c.rateLimit) ? [RATE_LIMITED_STATUS] : [];
  const taken = wf.creates.some(
    (c) => c.triggerKind === "command" && bodyCanRepeatKey(c.statements, contexts),
  )
    ? [uniqueConflictStatus(ctx.structuralErrorStatuses)]
    : [];
  const stale =
    ctx.readsBeforeWrites &&
    wf.creates.some((c) => c.triggerKind === "command" && bodyCanLoseRace(c.statements, contexts))
      ? [wireStatus("version-conflict")]
      : [];
  return [
    ...new Set([
      ...base,
      ...stale,
      ...referenced,
      ...upstream,
      ...limited,
      ...taken,
      ...workflowEntryErrorStatuses(wf, ctx),
    ]),
  ].sort((a, b) => a - b);
}

/** The handlers the workflow's command body sends to, once each, with the
 *  context that hosts each: a refusal or a missing row of theirs is the answer
 *  of this route.  A record resolves in its declaring context when that is
 *  among `contexts`, else in a merged context (a deployable's union, which
 *  keeps one member's name) that hosts the handler. */
export function sentHandlers(
  wf: Pick<WorkflowIR, "statements">,
  contexts: readonly BoundedContextIR[],
): { routed: RoutedHandler; context: BoundedContextIR }[] {
  const out = new Map<string, { routed: RoutedHandler; context: BoundedContextIR }>();
  for (const send of sendsIn(wf.statements)) {
    const named = contexts.find((c) => c.name === send.context);
    for (const context of named ? [named] : contexts) {
      const routed = sentHandler(context, send.record);
      if (!routed) continue;
      out.set(`${send.context}.${send.record}`, { routed, context });
      break;
    }
  }
  return [...out.values()];
}

/** True when a `remove` or (on a live backend, `readsBeforeWrites`) a create of
 *  the body carries a lifecycle gate of its aggregate. */
function callIsGated(wf: WorkflowIR, ctx: BoundedContextIR): boolean {
  const door = ctx.readsBeforeWrites ? "start" : "in-process";
  let gated = false;
  for (const top of wf.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (
        (s.kind === "repo-delete" || s.kind === "factory-let") &&
        callGates(s, ctx, door).length > 0
      ) {
        gated = true;
      }
    });
  }
  return gated;
}
