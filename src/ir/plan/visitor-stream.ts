// ---------------------------------------------------------------------------
// What a visitor receives on the live stream: a browser that has not signed in,
// on a deployable that requires sign-in.
//
// A visitor may only learn of what it could read on a `requires true` route: an
// event or a completion notice whose every source reads under `requires true`,
// holds no tenant's rows and has no row rule.  An event a command handler raises
// itself has no such source, so no visitor receives it, whatever else raises it.
// The rest arrives as a notice, never with its payload: the type and the ids of
// those sources, so a page refetches through the public read.
// ---------------------------------------------------------------------------

import { noticeType } from "../../util/read-model-notice.js";
import type { BoundedContextIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import { realtimeEventTypes } from "../util/channels.js";
import { readGateLine } from "../util/policy-lines.js";
import { realtimeRoomPlan } from "../util/realtime-rooms.js";
import { classifyTenantStance } from "../util/tenant-stance.js";
import { admitsAnonymous } from "./anonymous-gates.js";
import { instanceLadder, ladderPredicates } from "./gate-ladder.js";
import {
  noticeGates,
  readModelNotices,
  workflowNoticeGates,
  workflowNotices,
} from "./read-model-notices.js";
import {
  raisedBy,
  raisedByHandlers,
  raisedByWorkflow,
  readIsRowRuled,
} from "./row-ruled-events.js";

/** Each stream type a visitor receives, with the members of its frame the
 *  visitor is sent beside `type`. */
export function visitorStreamTypes(
  ctx: BoundedContextIR,
  sys: SystemIR,
): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  const open = (gate: ExprIR | undefined): boolean => !!gate && admitsAnonymous([gate]);
  const publicAggregates = new Set(
    ctx.aggregates
      .filter((agg) => {
        const stance = classifyTenantStance(agg, ctx.name, sys);
        return (
          (stance === "crossTenant" || stance === "unscoped") &&
          !readIsRowRuled(ctx, agg) &&
          open(readGateLine(ctx, agg.name)?.gate)
        );
      })
      .map((agg) => agg.name),
  );
  // A tenant's event goes to its room, which a visitor never joins.
  const { tenantEventTypes } = realtimeRoomPlan(ctx, sys);
  const fromHandlers = raisedByHandlers(ctx);
  for (const type of realtimeEventTypes(ctx)) {
    const event = ctx.events.find((e) => e.name === type);
    if (!event || tenantEventTypes.has(type) || fromHandlers.has(type)) continue;
    const sources = [
      ...ctx.aggregates
        .filter((a) => raisedBy(a).has(type))
        .map((a) => publicAggregates.has(a.name)),
      ...ctx.workflows
        .filter((w) => raisedByWorkflow(w).has(type))
        .map((w) => admitsAnonymous(ladderPredicates(instanceLadder(w)))),
    ];
    if (sources.length === 0 || !sources.every(Boolean)) continue;
    out.set(
      type,
      event.fields
        .filter((f) => f.type.kind === "id" && publicAggregates.has(f.type.targetName))
        .map((f) => f.name),
    );
  }
  // A completion notice carries its row's key alone; a tenant's row goes to
  // that tenant's room, which a visitor never joins.
  const notices = [
    ...readModelNotices(ctx, sys).map((p) => [p.name, noticeGates(ctx, p)] as const),
    ...workflowNotices(ctx, sys).map((w) => [w.name, workflowNoticeGates(w)] as const),
  ];
  for (const [name, gates] of notices) {
    if (admitsAnonymous(gates)) out.set(noticeType(name), ["key"]);
  }
  return out;
}
