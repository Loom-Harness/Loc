// What a .NET handler announces about its writes: the log line and counter of
// each domain operation and the audit row of each audited write, spelled as the
// per-command handlers spell them for a derived route and decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).  Provenance
// lineage needs nothing here: a repository's save drains it.
//
// An audit row is staged on the request's unit of work, which the aggregate's
// save flushes in its own transaction, so it is staged where the statement
// runs.  A create's log line follows the exit save of the created aggregate
// (`_workflow/after-save.ts`).

import { auditedHandlerWrite } from "../../ir/plan/handler-audit.js";
import type { SaveEntry } from "../../ir/plan/workflow-saves.js";
import type { BoundedContextIR } from "../../ir/types/loom-ir.js";
import { renderDotnetLogCall } from "../_obs/render-dotnet.js";
import { camelId, opCreate, opDestroy, opOperation } from "../_symbols/plan.js";
import { afterSavePlacement } from "../_workflow/after-save.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";
import { ROLE_ROOT } from "./layout.js";

export interface CsHandlerAnnouncer {
  wrap(target: WorkflowStmtTarget): WorkflowStmtTarget;
  /** The lines that follow the exit save of `name`, at `indent`. */
  afterSave(name: string, indent: string): string[];
}

export interface CsHistoryScope {
  readonly ns: string;
  /** The `<Agg>Response` projection of the aggregate held by `expr`. */
  readonly snapshot: (aggregate: string, expr: string) => string;
}

/** The announcer of a handler body. */
export function csHandlerAnnouncer(
  ctx: Pick<BoundedContextIR, "aggregates">,
  saves: readonly SaveEntry[],
  scope: CsHistoryScope,
): CsHandlerAnnouncer {
  const { place, afterSave } = afterSavePlacement(saves);
  let seq = 0;
  const json = (expr: string): string => `System.Text.Json.JsonSerializer.SerializeToNode(${expr})`;
  return {
    afterSave,
    wrap: (target) => ({
      ...target,
      observe: (op, indent) =>
        place(
          op.subject,
          op.announce,
          (i) => [
            `${i}${renderDotnetLogCall(op.event, [
              { name: "aggregate", valueExpr: JSON.stringify(op.aggregate) },
              ...(op.event === "operationInvoked"
                ? [{ name: "op", valueExpr: JSON.stringify(op.op) }]
                : []),
              { name: "id", valueExpr: `${op.subject}.Id.Value` },
            ])}`,
            `${i}global::${scope.ns}.${ROLE_ROOT.Observability}.HttpMetrics.RecordDomainOperation(${JSON.stringify(op.aggregate)}, ${JSON.stringify(op.op)});`,
          ],
          indent,
        ),
      audit: (st, indent) => {
        const w = auditedHandlerWrite(st, ctx);
        if (!w) return undefined;
        const n = seq++;
        const before = `__auditBefore${n}`;
        const operationId =
          w.kind === "create"
            ? opCreate(w.aggregate)
            : w.kind === "destroy"
              ? opDestroy(w.aggregate)
              : opOperation(w.aggregate, w.action);
        const snapshot = json(scope.snapshot(w.aggregate, w.subject));
        const stage = (beforeExpr: string, afterExpr: string): string[] => [
          `${indent}_audit.Stage(new AuditRecord`,
          `${indent}{`,
          `${indent}    AuditId = Guid.NewGuid().ToString(),`,
          `${indent}    OperationId = ${JSON.stringify(camelId(operationId))},`,
          `${indent}    Action = ${JSON.stringify(w.action)},`,
          `${indent}    TargetType = ${JSON.stringify(w.aggregate)},`,
          `${indent}    TargetId = ${w.subject}.Id.Value.ToString(),`,
          `${indent}    Actor = RequestContext.Current?.PrincipalJson(),`,
          `${indent}    Before = ${beforeExpr},`,
          `${indent}    After = ${afterExpr},`,
          `${indent}    At = DateTime.UtcNow,`,
          `${indent}    Status = "ok",`,
          `${indent}    CorrelationId = RequestContext.Current?.CorrelationId,`,
          `${indent}    ScopeId = RequestContext.Current?.ScopeId,`,
          `${indent}    ParentId = RequestContext.Current?.ParentId,`,
          `${indent}});`,
          `${indent}${renderDotnetLogCall("auditRecorded", [
            { name: "action", valueExpr: JSON.stringify(w.action) },
            { name: "target", valueExpr: JSON.stringify(w.aggregate) },
            { name: "actor", valueExpr: "RequestContext.Current?.PrincipalJson()" },
          ])}`,
        ];
        if (w.kind === "destroy") return { after: [], before: stage(snapshot, "null") };
        if (w.kind === "create") return { after: stage("null", snapshot), before: [] };
        return {
          after: stage(before, json(scope.snapshot(w.aggregate, w.subject))),
          before: [`${indent}var ${before} = ${snapshot};`],
        };
      },
    }),
  };
}
