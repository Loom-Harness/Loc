// The `observe` members of an aggregate, read at the save step.
//
// Order at the save step is stamp, then precondition, then the write, then
// observe, then the outbox record, all in one transaction: a failing observer
// fails the command.  An observer never changes its host (`loom.observe-body-*`),
// so the order among the observers of one join point does not matter; every
// target runs them in declaration order (context-level first, then the
// aggregate's own), which this module returns.
//
// An observer appends a row with `Agg.create(…)` (the `append` statement);
// `observerAppends` is the one reader of those statements for the save step.
//
// The member is not on the `AggregateIR` a generator holds
// (`../types/lowered.ts`), and `test/system/observer-plan-census.test.ts`
// forbids a generator, platform package or the system composer from finding
// the `append` statements of a body on its own.

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  ObserveEventIR,
  ObserverIR,
  StmtIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { hasObservers } from "../util/has-observers.js";
import { walkExprDeep, walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { recordsOverrides } from "./override-record.js";

/** Every `observe` member of `agg`, in run order. */
export function observersOf(agg: AggregateIR): readonly ObserverIR[] {
  return loweredAggregate(agg).observers ?? [];
}

/** The observers that fire on `event`, in run order. */
export function observersAt(agg: AggregateIR, event: ObserveEventIR): readonly ObserverIR[] {
  return observersOf(agg).filter((o) => o.events.includes(event));
}

/** True when any observer of `agg` fires on `event`. */
export function observesAt(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).length > 0;
}

export { hasObservers };

/** True when an observer firing on `event` reads the row before the write
 *  (`persisted`) — the one case a save must load the stored row first. */
export function observersReadPersisted(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).some((o) => {
    let hit = false;
    forEachExpr(o, (e) => {
      if (e.kind === "ref" && e.refKind === "persisted") hit = true;
    });
    return hit;
  });
}

/** Every expression of `o`: its guard, then its body. */
function forEachExpr(o: ObserverIR, visit: (e: ExprIR) => void): void {
  walkExprDeep(o.guard, visit);
  for (const s of o.body) walkStmtExprsDeep(s, visit);
}

/** True when an observer of `agg` reads `ambient`: `command` (its name, id
 *  or isPublic) or `currentUser.copy`.  A write that reaches an observer
 *  reading `command` must run inside a command. */
export function observersRead(agg: AggregateIR, ambient: "command" | "principal-copy"): boolean {
  return observersOf(agg).some((o) => {
    let hit = false;
    forEachExpr(o, (e) => {
      if (e.kind === "ref" && e.refKind === ambient) hit = true;
    });
    return hit;
  });
}

/** True when an observer in `ctx` reads `command`, or an entry it records names
 *  one (`recordsOverrides`): every entry of `ctx` that
 *  writes rows then runs its work inside the command `entryCommand` names
 *  (`src/ir/plan/entry-surface.ts`). */
export function contextReadsCommand(ctx: BoundedContextIR): boolean {
  return ctx.aggregates.some((a) => observersRead(a, "command")) || recordsOverrides(ctx);
}

/** An `append` statement of an observer body. */
export type AppendStmtIR = Extract<StmtIR, { kind: "append" }>;

/** A row an observer appends: the statement, and the observer whose guard
 *  (and enclosing branches) decide whether it runs. */
export interface ObserverAppend {
  observer: ObserverIR;
  append: AppendStmtIR;
}

/** The rows the observers at `event` append, in run order: observer by
 *  observer, each body in statement order.  Every appended row is written on
 *  the observed save's transaction, after the observed write and before the
 *  outbox record, so a failing append fails the command and rolls the write
 *  back with it. */
export function observerAppends(agg: AggregateIR, event: ObserveEventIR): ObserverAppend[] {
  const out: ObserverAppend[] = [];
  for (const observer of observersAt(agg, event)) {
    for (const root of observer.body) {
      walkStmtsDeep(root, (s) => {
        if (s.kind === "append") out.push({ observer, append: s });
      });
    }
  }
  return out;
}

/** The aggregates the observers at `event` append to — at any join point
 *  when `event` is absent — each once, in the order of their first append.  A
 *  save of `agg` writes these rows too, so it can raise what their writes
 *  raise. */
export function observerAppendTargets(agg: AggregateIR, event?: ObserveEventIR): string[] {
  const events: readonly ObserveEventIR[] = event ? [event] : ["create", "update", "delete"];
  return [...new Set(events.flatMap((e) => observerAppends(agg, e).map((a) => a.append.aggName)))];
}

/** Whether an observer of `agg` at `event` keeps who the caller is, as
 *  `currentUser.copy` or in an `AuditEntry` it appends. */
export function eventKeepsCaller(agg: AggregateIR, event: ObserveEventIR): boolean {
  let keeps = observerAppendTargets(agg, event).includes(AUDIT_ENTRY_AGGREGATE);
  const see = (e: ExprIR): void => {
    if (e.kind === "ref" && e.refKind === "principal-copy") keeps = true;
  };
  for (const o of observersAt(agg, event)) {
    if (o.guard) walkExprDeep(o.guard, see);
    for (const s of o.body) walkStmtExprsDeep(s, see);
  }
  return keeps;
}
