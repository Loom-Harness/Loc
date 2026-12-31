import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContextStampAssignmentIR,
  ContextStampIR,
} from "../../types/loom-ir.js";
import { membersRead } from "../../util/members-read.js";
import { stampEventsFor } from "../../util/stamped-fields.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// What a stamp may read.
//
// Every stamp of one save is evaluated on the row as the body left it, and the
// values are written together.  So a stamp that reads a field another stamp of
// the same save sets reads the value from before the save: at creation the
// empty value of its type, on an update the one the last save wrote.  And the
// first value of a field cannot be computed from the field.
//
// A read counts through a `derived` value and a `function` too, and wherever
// the stamp comes from: the aggregate, a base, the context or a capability.
// ---------------------------------------------------------------------------

export function validateStampReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // A subtype holds its base's assignments: each is reported once.
  const reported = new Set<ContextStampAssignmentIR>();
  for (const agg of ctx.aggregates) {
    // `loom.stamp-on-event-sourced-invalid` judges a stamp on folded state.
    if (agg.persistedAs === "eventLog") continue;
    checkSave(agg, ctx, stampEventsFor("insert"), reported, diags);
    checkSave(agg, ctx, stampEventsFor("update"), reported, diags);
  }
}

function checkSave(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  events: readonly ContextStampIR["event"][],
  reported: Set<ContextStampAssignmentIR>,
  diags: LoomDiagnostic[],
): void {
  const assignments = agg.contextStamps
    .filter((s) => events.includes(s.event))
    .flatMap((s) => s.assignments);
  const stamped = new Set(assignments.map((a) => a.field));
  for (const a of assignments) {
    if (reported.has(a)) continue;
    const read = membersRead(agg, [a.value]);
    const at = {
      severity: "error" as const,
      source: `${ctx.name}/${agg.name}`,
      origin: a.origin ?? agg.origin,
    };
    if (events.includes("create") && read.has(a.field)) {
      reported.add(a);
      diags.push({
        ...at,
        code: "loom.stamped-without-stamp",
        message: diagMessage("loom.stamped-without-stamp#reads-itself", {
          agg: agg.name,
          field: a.field,
        }),
      });
      continue;
    }
    const other = [...stamped].find((f) => f !== a.field && read.has(f));
    if (other === undefined) continue;
    reported.add(a);
    diags.push({
      ...at,
      code: "loom.stamp-reads-stamped",
      message: diagMessage("loom.stamp-reads-stamped", { agg: agg.name, field: a.field, other }),
    });
  }
}
