import { diagMessage } from "../../../diagnostics/messages.js";
import { refusesAlways } from "../../plan/save-preconditions.js";
import type {
  AggregateIR,
  BoundedContextIR,
  OperationIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { isMutatingOperation } from "../../util/domain-service-tier.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// `loom.append-only-write` — a write path Loom itself authors that reaches an
// aggregate whose save precondition on that write is the constant `false`.
//
// The plan reads the constant as a fact (`refusesAlways`), with no capability
// name check: `with appendOnly` is one spelling, a hand-written
// `precondition onUpdate false` is another.  The paths refused:
//
//   - an operation that assigns, adds to or removes from the aggregate's state
//     when its update is refused always;
//   - a `destroy` when its delete is refused always;
//   - a workflow or handler `<Repo>.remove(…)` of the aggregate.
//
// An `extern` operation, destroy or handler is hand-written code Loom cannot
// see; the guarded save answers `Immutable` (409) for it at run time.
// ---------------------------------------------------------------------------

type Push = (code: string, message: string, origin: AggregateIR["origin"], source: string) => void;

/** The statement lists of every workflow and handler body of `ctx`, each
 *  paired with the name the diagnostic cites. */
function writerBodies(ctx: BoundedContextIR): { name: string; stmts: readonly WorkflowStmtIR[] }[] {
  const out: { name: string; stmts: readonly WorkflowStmtIR[] }[] = [];
  for (const wf of ctx.workflows) {
    out.push({ name: wf.name, stmts: wf.statements });
    for (const c of wf.creates) out.push({ name: wf.name, stmts: c.statements });
    for (const s of wf.subscriptions) out.push({ name: wf.name, stmts: s.statements });
  }
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) {
    if (!h.extern) out.push({ name: h.name, stmts: h.statements });
  }
  return out;
}

export function validateAppendOnlyWrites(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const push: Push = (code, message, origin, source) =>
    diags.push({ severity: "error", code, message, source, origin });
  const refusedDelete = new Set<string>();
  for (const agg of ctx.aggregates) {
    const source = `${ctx.name}/${agg.name}`;
    if (refusesAlways(agg, "update")) {
      for (const op of agg.operations) {
        if (op.extern || !isMutatingOperation(op)) continue;
        push(
          "loom.append-only-write",
          diagMessage("loom.append-only-write#operation", {
            aggregate: agg.name,
            operation: (op as OperationIR).name,
          }),
          op.origin ?? agg.origin,
          source,
        );
      }
    }
    if (refusesAlways(agg, "delete")) {
      refusedDelete.add(agg.name);
      for (const d of agg.destroys) {
        if (d.extern) continue;
        push(
          "loom.append-only-write",
          diagMessage("loom.append-only-write#destroy", { aggregate: agg.name, operation: d.name }),
          d.origin ?? agg.origin,
          source,
        );
      }
    }
  }
  if (refusedDelete.size === 0) return;
  for (const body of writerBodies(ctx)) {
    for (const top of body.stmts) {
      walkWorkflowStmtsDeep(top, (s) => {
        if (s.kind !== "repo-delete" || !refusedDelete.has(s.aggName)) return;
        push(
          "loom.append-only-write",
          diagMessage("loom.append-only-write#remove", { aggregate: s.aggName, body: body.name }),
          s.origin,
          `${ctx.name}/${body.name}`,
        );
      });
    }
  }
}
