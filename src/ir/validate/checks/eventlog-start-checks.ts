// A field of an event-sourced aggregate holds its default, `null` for `T?`, or
// its type's zero until an event assigns it (`foldStart`).  A required field
// whose type has no zero (a datetime, an enum, an id, a value object) holds
// nothing, so a read right after the create would have no value to answer: the
// events of every create have to assign it.

import { diagMessage } from "../../../diagnostics/messages.js";
import { foldStart } from "../../plan/projection-fold.js";
import type { AggregateIR, BoundedContextIR, FieldIR, StmtIR } from "../../types/loom-ir.js";
import { loweredAggregate } from "../../types/lowered.js";
import { eachContextBody } from "../../util/bodies.js";
import { hasTenantOwned, TENANT_OWNED_TENANT_ID_FIELD } from "../../util/tenant-stance.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What the bodies of one aggregate's log do in every run, by a statement of
 *  their own: a write inside a branch may not happen. */
interface LogBodies {
  /** The events each create raises, by the create's source path. */
  readonly raised: Map<string, readonly string[]>;
  /** The fields each event's applier assigns. */
  readonly assigned: Map<string, ReadonlySet<string>>;
}

function logBodies(ctx: BoundedContextIR): Map<AggregateIR, LogBodies> {
  const out = new Map<AggregateIR, LogBodies>();
  eachContextBody(
    ctx,
    {
      expr: "an event is raised and folded by a statement",
      workflow: "a workflow creates an aggregate through its create",
      test: "a test reads what the log answers",
    },
    (b) => {
      if (b.form !== "stmts" || !b.aggregate) return;
      const of = out.get(b.aggregate) ?? { raised: new Map(), assigned: new Map() };
      out.set(b.aggregate, of);
      if (b.kind === "create") of.raised.set(b.source, raisedEvents(b.stmts));
      if (b.kind === "applier") of.assigned.set(b.decl.event, assignedFields(b.stmts));
    },
  );
  return out;
}

const raisedEvents = (stmts: readonly StmtIR[]): string[] =>
  stmts.flatMap((s) => (s.kind === "emit" ? [s.eventName] : []));

const assignedFields = (stmts: readonly StmtIR[]): Set<string> =>
  new Set(
    stmts.flatMap((s) =>
      s.kind === "assign" && s.target.segments.length === 1 ? [s.target.segments[0]!] : [],
    ),
  );

/** The fields of `agg` with no value until an event assigns one.  The stream's
 *  own metadata holds the tenant, and a stamped field is refused with the capability
 *  that brings it (`loom.capability-event-sourced`). */
function unstarted(agg: AggregateIR): FieldIR[] {
  const stamped = new Set(
    loweredAggregate(agg).contextStamps.flatMap((s) => s.assignments.map((a) => a.field)),
  );
  return agg.fields.filter(
    (f) =>
      !foldStart(f) &&
      !stamped.has(f.name) &&
      !(hasTenantOwned(agg) && f.name === TENANT_OWNED_TENANT_ID_FIELD),
  );
}

export function validateEventLogStarts(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const logs = ctx.aggregates.filter((a) => a.persistedAs === "eventLog" && !a.isAbstract);
  if (logs.length === 0) return;
  const bodies = logBodies(ctx);
  for (const agg of logs) {
    const own = bodies.get(agg);
    for (const field of unstarted(agg)) {
      const without = [...(own?.raised ?? [])].filter(
        ([, events]) => !events.some((e) => own?.assigned.get(e)?.has(field.name)),
      );
      for (const [create, events] of without) {
        diags.push({
          severity: "error",
          code: "loom.applier-field-no-start",
          message: diagMessage("loom.applier-field-no-start", {
            name: agg.name,
            field: field.name,
            create: create.split("/").at(-1),
            events: events.join(", "),
          }),
          source: `${ctx.name}/${agg.name}`,
          origin: agg.origin,
        });
      }
    }
  }
}
