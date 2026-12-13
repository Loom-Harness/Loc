// `observe` members on node: one method per write join point on the
// aggregate class, called by the repository after the write and before the
// outbox record, inside the save's transaction (`repository-save-builder.ts`,
// `repository-builder.ts`).  `this` in the body is the row after the write
// and the `persisted` parameter the row before it.  The body only emits, binds
// and branches (`loom.observe-body-*`), so an `emit` lands on the instance's
// pending events, which the repository drains again after the call; the order
// among observers does not matter.

import { observersAt, observesAt } from "../../../ir/plan/observers.js";
import type { AggregateIR, ObserveEventIR, ObserverIR } from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { renderTsExpr } from "../render-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { TT } from "../ts-symbols.js";

const EVENTS: readonly ObserveEventIR[] = ["create", "update", "delete"];

const METHOD: Record<ObserveEventIR, string> = {
  create: "_observeOnCreate",
  update: "_observeOnUpdate",
  delete: "_observeOnDelete",
};

/** The join points `agg` observes, in a fixed order. */
export function observedEvents(agg: AggregateIR): ObserveEventIR[] {
  return EVENTS.filter((e) => observesAt(agg, e));
}

function observerUsesUser(o: ObserverIR): boolean {
  return (o.guard ? exprUsesCurrentUser(o.guard) : false) || o.body.some(stmtUsesCurrentUser);
}

/** True when an observer of `agg` at `event` reads `currentUser`: its method
 *  then takes the ambient principal. */
function eventUsesUser(agg: AggregateIR, event: ObserveEventIR): boolean {
  return observersAt(agg, event).some(observerUsesUser);
}

/** True when any observer of `agg` reads `currentUser` (the class then
 *  imports the `User` type). */
export function observersUseCurrentUser(agg: AggregateIR): boolean {
  return observedEvents(agg).some((e) => eventUsesUser(agg, e));
}

/** The observer methods of the aggregate class, one per observed join point. */
export function observerMethodLines(agg: AggregateIR, emitProvenance: boolean): string[] {
  return observedEvents(agg).flatMap((event) => {
    const params = [
      ...(event === "create" ? [] : [`persisted: ${agg.name}`]),
      ...(eventUsesUser(agg, event) ? [`currentUser: ${TT.User}`] : []),
    ];
    const bodies = observersAt(agg, event).flatMap((o) => {
      const stmts = renderTsStatements(o.body, emitProvenance);
      if (!o.guard) return stmts.length > 0 ? [stmts] : [];
      return [
        `    if (${renderTsExpr(o.guard, { thisName: "this" })}) {`,
        ...(stmts.length > 0 ? [stmts.replace(/^/gm, "  ")] : []),
        "    }",
      ];
    });
    return [
      `  /** @internal Repository only: the \`observe on${event[0]!.toUpperCase()}${event.slice(1)}\` members, run after the write. */`,
      `  ${METHOD[event]}(${params.join(", ")}): void {`,
      ...bodies,
      "  }",
      "",
    ];
  });
}

/** The call the repository makes after the write at `event`: `instance` is
 *  the row after the write, `persisted` the row before it. */
export function observerCall(
  agg: AggregateIR,
  event: ObserveEventIR,
  instance: string,
  persisted: string,
  principal: string,
): string {
  const args = [
    ...(event === "create" ? [] : [persisted]),
    ...(eventUsesUser(agg, event) ? [principal] : []),
  ];
  return `${instance}.${METHOD[event]}(${args.join(", ")});`;
}
