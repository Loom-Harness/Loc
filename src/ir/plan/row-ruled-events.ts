// ---------------------------------------------------------------------------
// Events whose source rows not every caller of the tenant may read.
//
// An event raised by an aggregate with an `own` rule, or a `local` rule that
// narrows (`when` / `where`), describes a row some signed-in users of the same
// tenant must not see.  A browser push has no caller to evaluate the rule for, so
// such an event reaches a browser as a notice — its name and the source's id —
// and the page refetches through the authorised read.  A workflow's events are
// its own: its gates decide.
//
// A read gate (`policy { read X requires … }`) reads the caller alone, so a
// gated source's event is decided per subscriber (`eventReadGates`).
// ---------------------------------------------------------------------------

import type {
  AggregateIR,
  BoundedContextIR,
  EventIR,
  ExprIR,
  PolicyReadGateIR,
  SystemIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { loweredWorkflow } from "../types/lowered.js";
import { realtimeRoomPlan } from "../util/realtime-rooms.js";
import { walkStmtsDeep, workflowEmits } from "../util/walk.js";
import { observersOf } from "./observers.js";

/** Some signed-in callers of the tenant may not read every row of `agg`. */
export function readIsRowRuled(ctx: BoundedContextIR, agg: AggregateIR): boolean {
  return (ctx.policyReadLevels ?? []).some(
    (l) =>
      l.aggregate === agg.name &&
      (l.level === "own" ||
        (l.level === "local" && (l.when !== undefined || l.where !== undefined))),
  );
}

/** The events `agg`'s callables raise. */
export function raisedBy(agg: AggregateIR): Set<string> {
  const out = new Set<string>();
  const bodies = [
    ...agg.operations.map((o) => o.statements),
    ...(agg.creates ?? []).map((c) => c.statements),
    ...(agg.destroys ?? []).map((d) => d.statements),
    ...observersOf(agg).map((o) => o.body),
  ];
  for (const body of bodies) {
    for (const top of body) {
      walkStmtsDeep(top, (s) => {
        if (s.kind === "emit") out.add(s.eventName);
      });
    }
  }
  return out;
}

/** Each row-ruled event of `ctx` with the fields that carry its source's id. */
export function rowRuledEvents(ctx: BoundedContextIR): Map<string, readonly string[]> {
  const out = new Map<string, string[]>();
  const byName = new Map<string, EventIR>(ctx.events.map((e) => [e.name, e]));
  for (const agg of ctx.aggregates) {
    if (!readIsRowRuled(ctx, agg)) continue;
    for (const name of raisedBy(agg)) {
      const ids =
        byName
          .get(name)
          ?.fields.filter((f) => f.type.kind === "id" && f.type.targetName === agg.name)
          .map((f) => f.name) ?? [];
      out.set(name, [...new Set([...(out.get(name) ?? []), ...ids])]);
    }
  }
  return out;
}

/** The gate rows are read under when `event` is raised by read-gated aggregates
 *  alone (`policy { read X requires … }`), or undefined when anything else in
 *  `contexts` raises it too, or nothing does. */
export function gatedRaiser(
  event: string,
  contexts: readonly BoundedContextIR[],
): PolicyReadGateIR | undefined {
  let gate: PolicyReadGateIR | undefined;
  for (const ctx of contexts) {
    if (
      ctx.workflows.some((w) => raisedByWorkflow(w).has(event)) ||
      raisedByHandlers(ctx).has(event)
    )
      return undefined;
    for (const agg of ctx.aggregates) {
      if (!raisedBy(agg).has(event)) continue;
      const own = ctx.policyReadGates.find((g) => g.aggregate === agg.name);
      if (!own) return undefined;
      gate ??= own;
    }
  }
  return gate;
}

/** The events the command handlers of `ctx` raise themselves.  No row stands behind
 *  such an event, so no read gate says who may hear of it. */
export function raisedByHandlers(ctx: BoundedContextIR): Set<string> {
  return new Set(
    ctx.commandHandlers.flatMap((h) => workflowEmits(h.statements).map((e) => e.eventName)),
  );
}

/** The events a workflow raises, from any of its bodies. */
export function raisedByWorkflow(wf: WorkflowIR): Set<string> {
  const bodies = [
    ...wf.creates.map((c) => c.statements),
    ...wf.subscriptions.map((s) => s.statements),
  ];
  return new Set(bodies.flatMap((b) => workflowEmits(b).map((e) => e.eventName)));
}

/** Who may receive an event's frame: each event whose source has a read gate,
 *  with every gate a subscriber has to pass.  The source of an aggregate's event
 *  is the aggregate (`policy { read X requires … }`), of a workflow's the
 *  workflow (its instance read gate).  Both read `currentUser` only, so a server
 *  decides them per subscriber.  An event several sources raise needs all of
 *  their gates: the frame does not say which one raised it. */
export function eventReadGates(ctx: BoundedContextIR): Map<string, readonly ExprIR[]> {
  const out = new Map<string, ExprIR[]>();
  const add = (event: string, gate: ExprIR): void => {
    out.set(event, [...(out.get(event) ?? []), gate]);
  };
  for (const agg of ctx.aggregates) {
    const gate = (ctx.policyReadGates ?? []).find((g) => g.aggregate === agg.name)?.gate;
    if (!gate) continue;
    for (const name of raisedBy(agg)) add(name, gate);
  }
  for (const wf of ctx.workflows) {
    const { instanceReadGate } = loweredWorkflow(wf);
    if (!instanceReadGate) continue;
    for (const name of raisedByWorkflow(wf)) add(name, instanceReadGate);
  }
  return out;
}

/** The events a browser receives as a notice (name and source ids): the
 *  row-ruled ones, and in a system with tenants a tenant-less event whose source
 *  is read-gated. */
export function noticeEvents(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "tenancy"> | undefined,
): Map<string, readonly string[]> {
  const out = rowRuledEvents(ctx);
  if (!sys?.tenancy) return out;
  const { tenantEventTypes } = realtimeRoomPlan(ctx, sys);
  for (const name of eventReadGates(ctx).keys()) {
    if (tenantEventTypes.has(name) || out.has(name)) continue;
    const event = ctx.events.find((e) => e.name === name);
    out.set(name, event?.fields.filter((f) => f.type.kind === "id").map((f) => f.name) ?? []);
  }
  return out;
}
