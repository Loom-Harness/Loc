// `observe` members on node: one method per write join point on the
// aggregate class, called by the repository after the write and before the
// outbox record, inside the save's transaction (`repository-save-builder.ts`,
// `repository-builder.ts`).  `this` in the body is the row after the write
// and the `persisted` parameter the row before it.  The body only emits, binds
// and branches (`loom.observe-body-*`), so an `emit` lands on the instance's
// pending events, which the repository drains again after the call; the order
// among observers does not matter.

import { observersAt, observesAt } from "../../../ir/plan/observers.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  ObserveEventIR,
  ObserverIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { renderTsExpr, renderTsType } from "../render-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { TT } from "../ts-symbols.js";
import { aggregateIsAudited, insertStampEntries, updateStampEntries } from "./audit-stamp.js";

const EVENTS: readonly ObserveEventIR[] = ["create", "update", "delete"];

const METHOD: Record<ObserveEventIR, string> = {
  create: "_observeOnCreate",
  update: "_observeOnUpdate",
  delete: "_observeOnDelete",
};

/** The join points `agg` observes, in a fixed order. */
function observedEvents(agg: AggregateIR): ObserveEventIR[] {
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

/** The fields a stamp writes on the save branches `agg` observes: the insert
 *  stamps when it observes `onCreate`, the update stamps when it observes
 *  `onUpdate`.  The stamp helpers write these on the row only, so the save
 *  reflects them onto the instance before the observer reads `this`. */
function observedStampFields(agg: AggregateIR): string[] {
  if (!aggregateIsAudited(agg as EnrichedAggregateIR)) return [];
  const e = agg as EnrichedAggregateIR;
  const out = new Set<string>();
  if (observesAt(agg, "create")) for (const s of insertStampEntries(e)) out.add(s.field);
  if (observesAt(agg, "update")) for (const s of updateStampEntries(e)) out.add(s.field);
  return [...out];
}

/** `_applyStamps`: copies the stamped columns of the row the save wrote onto
 *  the instance and hands the row back, so the save wraps the stamp call in
 *  place.  A column the branch does not stamp (an update drops the create-only
 *  ones) is absent from the row and leaves its field alone. */
function applyStampsLines(agg: AggregateIR): string[] {
  const fields = observedStampFields(agg);
  if (fields.length === 0) return [];
  const sets = fields.map((name) => {
    const f = agg.fields.find((x) => x.name === name);
    const type = f ? renderTsType(f.type) : "unknown";
    return `    if ("${name}" in row) this._${name} = row.${name} as ${type};`;
  });
  return [
    "  /** @internal Repository save only: the stamped columns as written, so an observer reads the row after the write. */",
    "  _applyStamps<T extends Record<string, unknown>>(row: T): T {",
    ...sets,
    "    return row;",
    "  }",
    "",
  ];
}

/** The save's stamp call `stamped` (`stampInsert<Agg>(…)` / `stampUpdate<Agg>(…)`)
 *  wrapped so the instance carries the stamped values before the observer of
 *  `event` runs; unchanged when nothing observes that branch or nothing is
 *  stamped on it. */
export function reflectStamps(
  agg: AggregateIR,
  event: "create" | "update",
  instance: string,
  stamped: string,
): string {
  if (!observesAt(agg, event)) return stamped;
  const e = agg as EnrichedAggregateIR;
  const entries = event === "create" ? insertStampEntries(e) : updateStampEntries(e);
  return entries.length === 0 ? stamped : `${instance}._applyStamps(${stamped})`;
}

/** The observer methods of the aggregate class, one per observed join point,
 *  plus `_applyStamps` when an observed branch is stamped. */
export function observerMethodLines(agg: AggregateIR, emitProvenance: boolean): string[] {
  return [
    ...applyStampsLines(agg),
    ...observedEvents(agg).flatMap((event) => {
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
    }),
  ];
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
