// The `observe` members of an aggregate, read at the save step.
//
// Order at the save step is stamp, then precondition, then the write, then
// observe, then the outbox record, all in one transaction: a failing observer
// fails the command.  An observer never changes its host (`loom.observe-body-*`),
// so the order among the observers of one join point does not matter; every
// target runs them in declaration order (context-level first, then the
// aggregate's own), which this module returns.
//
// `test/system/observer-plan-census.test.ts` forbids any generator, platform
// package or the system composer from reading `AggregateIR.observers` itself.

import type { AggregateIR, ExprIR, ObserveEventIR, ObserverIR } from "../types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "../util/walk.js";

/** Every `observe` member of `agg`, in run order. */
export function observersOf(agg: AggregateIR): readonly ObserverIR[] {
  return agg.observers ?? [];
}

/** The observers that fire on `event`, in run order. */
export function observersAt(agg: AggregateIR, event: ObserveEventIR): readonly ObserverIR[] {
  return observersOf(agg).filter((o) => o.events.includes(event));
}

/** True when any observer of `agg` fires on `event`. */
export function observesAt(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).length > 0;
}

/** True when `agg` carries any observer. */
export function hasObservers(agg: AggregateIR): boolean {
  return observersOf(agg).length > 0;
}

/** True when an observer firing on `event` reads the row before the write
 *  (`persisted`) — the one case a save must load the stored row first. */
export function observersReadPersisted(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).some((o) => {
    let hit = false;
    const visit = (e: ExprIR) => {
      if (e.kind === "ref" && e.refKind === "persisted") hit = true;
    };
    walkExprDeep(o.guard, visit);
    for (const s of o.body) walkStmtExprsDeep(s, visit);
    return hit;
  });
}
