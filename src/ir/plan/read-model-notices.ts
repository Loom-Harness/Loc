// ---------------------------------------------------------------------------
// Completion notices of read models (`on <ReadModel>.updated(k)`,
// docs/channels.md → "Completion notices").
//
// A folded projection or a workflow that a ui listens to tells the browser a row
// or an instance finished: its key and nothing else.  The notice is a read of its
// existence, so it takes the gates of the read: the projection's own `requires`
// and the read gates of the sources it folds, or the instance read's `requires`.
// ---------------------------------------------------------------------------

import type {
  BoundedContextIR,
  ExprIR,
  ProjectionIR,
  SystemIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import { instanceLadder, ladderPredicates, projectionLadder } from "./gate-ladder.js";
import { eventReadGates } from "./row-ruled-events.js";

/** The folded projections of `ctx` some ui listens to, in declaration order. */
export function readModelNotices(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "uis"> | undefined,
): ProjectionIR[] {
  const listened = new Set(
    (sys?.uis ?? []).flatMap((u) => (u.readModelListeners ?? []).map((n) => n.source)),
  );
  return ctx.projections.filter((p) => isMaterializedProjection(p) && listened.has(p.name));
}

/** Every gate a subscriber has to pass to receive `p`'s notice. */
export function noticeGates(ctx: BoundedContextIR, p: ProjectionIR): ExprIR[] {
  const sources = eventReadGates(ctx);
  return [
    ...ladderPredicates(projectionLadder(p)),
    ...p.handlers.flatMap((h) => sources.get(h.event) ?? []),
  ];
}

/** The workflows of `ctx` some ui listens to, in declaration order. */
export function workflowNotices(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "uis"> | undefined,
): WorkflowIR[] {
  const listened = new Set(
    (sys?.uis ?? []).flatMap((u) => (u.readModelListeners ?? []).map((n) => n.source)),
  );
  return ctx.workflows.filter((w) => !!w.instanceWireShape && listened.has(w.name));
}

/** A workflow's notice says an instance moved: it takes the gate of the
 *  instance read. */
export function workflowNoticeGates(wf: WorkflowIR): ExprIR[] {
  return ladderPredicates(instanceLadder(wf));
}

/** Every read model of `ctx` that announces to a browser, by name. */
export function announcedReadModels(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "uis"> | undefined,
): string[] {
  return [...readModelNotices(ctx, sys), ...workflowNotices(ctx, sys)].map((m) => m.name);
}

/** How the replicas of one deployable pass completion notices to each other: a
 *  listed redis broadcast `channelSource` (every replica receives a redis
 *  publish; a kafka broadcast has one group per deployable), on a subject of the
 *  deployable's own, so no other application's gates ever see its notices. */
export function noticeBackplane(
  bindings: readonly {
    csName: string;
    transport: string;
    delivery: string;
    address: string;
  }[],
  deployableName: string,
): { csName: string; subject: string } | undefined {
  const binding = bindings.find((b) => b.transport === "redis" && b.delivery === "broadcast");
  return (
    binding && { csName: binding.csName, subject: `${binding.address}.notices.${deployableName}` }
  );
}
