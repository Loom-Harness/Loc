// `loom.sensitive-flow` — a `sensitive(…)` value must not reach a log line or
// a span (ruling 240, narrowed by row 400 to logs, audit and traces).
//
// The generated machinery copies a field VALUE into a log line, a span or an
// audit row at these points:
//
//   - an audit row's snapshots — a tagged value is left out there and only
//     its name kept (`src/ir/plan/audit-snapshot.ts`), so it is no sink;
//   - a workflow's routing key — the value an inbound event is routed by is
//     written to the `event_unrouted` log line when no instance matches it.
//
// So a workflow whose correlation field is tagged, or whose `by <expr>` reads
// a tagged field of the event or of an aggregate, is refused.  Stored data —
// the workflow row, the outbox, a dead letter — may hold a tagged value under
// its mask (row 400).

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, ExprIR, FieldIR, WorkflowIR } from "../../types/loom-ir.js";
import { valueObjectPool } from "../../util/reachable-types.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const tagged = (f: FieldIR | undefined): boolean => (f?.sensitivity?.length ?? 0) > 0;

/** The `<Owner>.<field>` of the first tagged field `e` reads, if any. */
function taggedRead(e: ExprIR, ctx: BoundedContextIR): string | undefined {
  let hit: string | undefined;
  walkExprDeep(e, (n) => {
    if (hit !== undefined || n.kind !== "member") return;
    const held = n.receiverType?.kind === "optional" ? n.receiverType.inner : n.receiverType;
    const owner = held?.kind === "entity" || held?.kind === "valueobject" ? held.name : undefined;
    if (owner === undefined) return;
    const fields = [
      ...(valueObjectPool(ctx).find((x) => x.name === owner)?.fields ?? []),
      ...(ctx.events.find((x) => x.name === owner)?.fields ?? []),
      ...(ctx.aggregates.find((x) => x.name === owner)?.fields ?? []),
      ...(ctx.payloads.find((x) => x.name === owner)?.fields ?? []),
    ];
    if (tagged(fields.find((f) => f.name === n.member))) hit = `${owner}.${n.member}`;
  });
  return hit;
}

function workflowSinks(wf: WorkflowIR, ctx: BoundedContextIR): string[] {
  const out: string[] = [];
  const key = wf.correlationField;
  if (key !== undefined && tagged(wf.stateFields.find((f) => f.name === key)))
    out.push(`${wf.name}.${key}`);
  for (const by of [...wf.creates, ...(wf.subscriptions ?? [])]) {
    const read = by.correlation ? taggedRead(by.correlation, ctx) : undefined;
    if (read !== undefined) out.push(read);
  }
  return [...new Set(out)];
}

export function validateSensitiveFlow(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const wf of ctx.workflows) {
    for (const field of workflowSinks(wf, ctx)) {
      diags.push({
        severity: "error",
        code: "loom.sensitive-flow",
        message: diagMessage("loom.sensitive-flow", { workflow: wf.name, field }),
        source: `${ctx.name}/${wf.name}`,
        ...(wf.origin ? { origin: wf.origin } : {}),
      });
    }
  }
}
