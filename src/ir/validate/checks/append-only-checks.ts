import { diagMessage } from "../../../diagnostics/messages.js";
import { refusesAlways } from "../../plan/save-preconditions.js";
import type {
  AggregateIR,
  BoundedContextIR,
  OperationIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { eachContextBody, entryName } from "../../util/bodies.js";
import { canonicalDestroy } from "../../util/canonical-lifecycle.js";
import { isMutatingOperation } from "../../util/domain-service-tier.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// `loom.append-only-write` — a write path Loom itself authors that reaches an
// aggregate whose save precondition on that write is the constant `false`.
//
// The plan reads the constant as a fact (`refusesAlways`), with no capability
// name check: `is appendOnly` is one spelling, a hand-written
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

type Push = (message: string, origin: AggregateIR["origin"], source: string) => void;

/** The statement lists of every body that can hold a `<Repo>.remove`, each
 *  paired with the name the diagnostic cites. */
function writerBodies(ctx: BoundedContextIR): { name: string; stmts: readonly WorkflowStmtIR[] }[] {
  const out: { name: string; stmts: readonly WorkflowStmtIR[] }[] = [];
  eachContextBody(
    ctx,
    {
      expr: "an expression cannot remove a row",
      stmts: "aggregate, service and fold bodies hold no repository to remove through",
      test: "a test writes only its own fixture rows",
    },
    (b) => {
      if (b.form === "workflow") out.push({ name: entryName(b), stmts: b.stmts });
    },
  );
  return out;
}

export function validateAppendOnlyWrites(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const push: Push = (message, origin, source) =>
    diags.push({ severity: "error", code: "loom.append-only-write", message, source, origin });
  const refusedDelete = new Set<string>();
  for (const agg of ctx.aggregates) {
    const source = `${ctx.name}/${agg.name}`;
    if (refusesAlways(agg, "update")) {
      for (const op of agg.operations) {
        if (op.extern || !isMutatingOperation(op)) continue;
        push(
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
          diagMessage("loom.append-only-write#destroy", { aggregate: agg.name, operation: d.name }),
          d.origin ?? agg.origin,
          source,
        );
      }
    }
  }
  validateRemoveHasDestroy(ctx, refusedDelete, diags);
  if (refusedDelete.size === 0) return;
  for (const body of writerBodies(ctx)) {
    for (const top of body.stmts) {
      walkWorkflowStmtsDeep(top, (s) => {
        if (s.kind !== "repo-delete" || !refusedDelete.has(s.aggName)) return;
        push(
          diagMessage("loom.append-only-write#remove", { aggregate: s.aggName, body: body.name }),
          s.origin,
          `${ctx.name}/${body.name}`,
        );
      });
    }
  }
}

/** `<Repo>.remove(x)` is the aggregate's `destroy` called from a body: an
 *  aggregate that declares no canonical `destroy` has no delete to run (its
 *  repository emits no `delete`, and no gate admits one). */
function validateRemoveHasDestroy(
  ctx: BoundedContextIR,
  /** Aggregates whose delete is already refused (`loom.append-only-write`). */
  refused: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  for (const body of writerBodies(ctx)) {
    for (const top of body.stmts) {
      walkWorkflowStmtsDeep(top, (s) => {
        if (s.kind !== "repo-delete" || refused.has(s.aggName)) return;
        const agg = ctx.aggregates.find((a) => a.name === s.aggName);
        if (!agg || canonicalDestroy(agg)) return;
        diags.push({
          severity: "error",
          code: "loom.workflow-remove-without-destroy",
          message: diagMessage("loom.workflow-remove-without-destroy", {
            aggregate: s.aggName,
            body: body.name,
          }),
          source: `${ctx.name}/${body.name}`,
          origin: s.origin,
        });
      });
    }
  }
}
