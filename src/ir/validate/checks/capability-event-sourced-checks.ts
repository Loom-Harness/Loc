import { diagMessage } from "../../../diagnostics/messages.js";
import { isTenancyStampAssignment } from "../../enrich/stream-tenancy.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../types/loom-ir.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// `loom.capability-event-sourced` — a capability whose member needs a stored
// row, on an event-sourced aggregate (`persistedAs: eventLog`).  Such an
// aggregate has only its stream: a stamp has no column to write, the soft-delete
// flag no read that filters on it, and the row version no update to guard.
//
// The rule reads the model alone, so it answers the same wherever the context is
// deployed, and it names the capability, the member and the aggregate: with a
// capability written on the context, the aggregate's own header doesn't show it.
//
// A save-time precondition and an observer a capability brings are refused by
// their own rules (`loom.save-precondition-event-sourced`,
// `loom.observe-event-log`).  `tenantOwned` is carried by the stream's metadata.
// ---------------------------------------------------------------------------

/** The prelude capabilities that work through a column of the row, by the field
 *  they bring. */
const ROW_FIELD: Readonly<Record<string, string>> = {
  optimisticallyConcurrent: "rowVersion",
  softDeletable: "isDeleted",
};

/** The capability → member pairs of `agg` that need a stored row, one per
 *  capability. */
function rowBoundMembers(agg: EnrichedAggregateIR): Map<string, string> {
  const out = new Map<string, string>();
  for (const cap of agg.capabilities) {
    const field = ROW_FIELD[cap];
    if (field) out.set(cap, field);
  }
  for (const rule of agg.contextStamps ?? [])
    for (const a of rule.assignments)
      if (a.capability && !out.has(a.capability) && !isTenancyStampAssignment(agg, a))
        out.set(a.capability, a.field);
  return out;
}

export function validateCapabilitiesOnEventSourced(
  ctx: EnrichedBoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  for (const agg of ctx.aggregates) {
    if (!aggregateIsEventSourced(agg)) continue;
    for (const [capability, member] of rowBoundMembers(agg)) {
      diags.push({
        severity: "error",
        code: "loom.capability-event-sourced",
        message: diagMessage("loom.capability-event-sourced", {
          aggregate: agg.name,
          capability,
          member,
        }),
        source: `${ctx.name}/${agg.name}`,
        origin: agg.origin,
      });
    }
  }
}
