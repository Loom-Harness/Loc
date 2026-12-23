// ---------------------------------------------------------------------------
// Completion notices of read models (`on <Projection>.updated(k)`,
// docs/channels.md → "Completion notices").
//
// A folded projection that a ui listens to tells the browser a row finished
// folding: the row's key and nothing else.  The notice is a read of the row's
// existence, so it takes the gates of the read: the projection's own `requires`
// and the read gates of the sources it folds.
// ---------------------------------------------------------------------------

import type { BoundedContextIR, ExprIR, ProjectionIR, SystemIR } from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import { ladderPredicates, projectionLadder } from "./gate-ladder.js";
import { eventReadGates } from "./row-ruled-events.js";

/** The frame type a projection's notice travels under. */
export function noticeType(projection: string): string {
  return `${projection}.updated`;
}

/** The folded projections of `ctx` some ui listens to, in declaration order. */
export function readModelNotices(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "uis"> | undefined,
): ProjectionIR[] {
  const listened = new Set(
    (sys?.uis ?? []).flatMap((u) => (u.readModelListeners ?? []).map((n) => n.projection)),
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
