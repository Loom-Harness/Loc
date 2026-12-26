// What a Java handler bean announces about its writes: the log line and counter
// of each domain operation and the audit row of each audited write, spelled as
// the aggregate services spell them for a derived route and decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).  Provenance
// lineage needs nothing here: a repository's save drains it.
//
// An aggregate saved at exit is announced right after that save
// (`_workflow/after-save.ts`).

import { auditedHandlerWrite } from "../../ir/plan/handler-audit.js";
import type { SaveEntry } from "../../ir/plan/workflow-saves.js";
import type { BoundedContextIR } from "../../ir/types/loom-ir.js";
import { javaLogEvent } from "../_obs/render-java.js";
import { camelId, opCreate, opDestroy, opOperation } from "../_symbols/plan.js";
import { afterSavePlacement } from "../_workflow/after-save.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";

/** The injected operation counter every handler that raises one holds. */
export const HTTP_METRICS_FIELD = "httpMetrics";
/** The injected audit-row repository a handler that audits holds. */
export const AUDIT_RECORDS_FIELD = "auditRecords";

export interface JavaHandlerAnnouncer {
  wrap(target: WorkflowStmtTarget): WorkflowStmtTarget;
  /** The lines that follow the exit save of `name`, at `indent`. */
  afterSave(name: string, indent: string): string[];
}

export interface JavaHistoryScope {
  /** The Java expression for the local that holds a bound aggregate. */
  readonly local: (name: string) => string;
  /** The repository field that persists an aggregate. */
  readonly repoField: (aggregate: string) => string;
  /** The `<Agg>Response` projection of an aggregate (its wire snapshot). */
  readonly snapshot: (aggregate: string, expr: string) => string;
  /** The audit row's `actor`: a call that reads the principal, or `null`. */
  readonly actor: string;
}

/** The announcer of a handler body. */
export function javaHandlerAnnouncer(
  ctx: Pick<BoundedContextIR, "aggregates">,
  saves: readonly SaveEntry[],
  scope: JavaHistoryScope,
): JavaHandlerAnnouncer {
  const { place, afterSave } = afterSavePlacement(saves);
  let seq = 0;
  return {
    afterSave,
    wrap: (target) => ({
      ...target,
      observe: (op, indent) => {
        const aggregate = JSON.stringify(op.aggregate);
        const id = `${scope.local(op.subject)}.id().value()`;
        const fields =
          op.event === "aggregateCreated"
            ? `"aggregate", ${aggregate}, "id", ${id}`
            : `"aggregate", ${aggregate}, "op", ${JSON.stringify(op.op)}, "id", ${id}`;
        return place(
          op.subject,
          op.announce,
          (i) => [
            `${i}StructuredLog.event(${javaLogEvent(op.event)}, ${fields});`,
            `${i}${HTTP_METRICS_FIELD}.recordDomainOperation(${aggregate}, ${JSON.stringify(op.op)});`,
          ],
          indent,
        );
      },
      audit: (st, indent) => {
        const w = auditedHandlerWrite(st, ctx);
        if (!w) return undefined;
        const subject = scope.local(w.subject);
        const before = `__auditBefore__${seq++}`;
        const operationId =
          w.kind === "create"
            ? opCreate(w.aggregate)
            : w.kind === "destroy"
              ? opDestroy(w.aggregate)
              : opOperation(w.aggregate, w.action);
        const row = (i: string, beforeExpr: string, afterExpr: string): string[] => [
          `${i}${AUDIT_RECORDS_FIELD}.save(new AuditRecord(`,
          `${i}    UUID.randomUUID().toString(),`,
          `${i}    ${JSON.stringify(camelId(operationId))},`,
          `${i}    ${JSON.stringify(w.action)},`,
          `${i}    ${JSON.stringify(w.aggregate)},`,
          `${i}    ${subject}.id().value().toString(),`,
          `${i}    ${scope.actor},`,
          `${i}    ${beforeExpr},`,
          `${i}    ${afterExpr},`,
          `${i}    OffsetDateTime.now(),`,
          `${i}    "ok",`,
          `${i}    RequestContext.correlationId(),`,
          `${i}    RequestContext.scopeId(),`,
          `${i}    RequestContext.parentId()));`,
          `${i}StructuredLog.event(${javaLogEvent("auditRecorded")}, "action", ${JSON.stringify(w.action)}, "target", ${JSON.stringify(w.aggregate)}, "actor", RequestContext.actorId());`,
        ];
        const snapshot = scope.snapshot(w.aggregate, subject);
        if (w.kind === "destroy") {
          return {
            after: [],
            before: [
              `${indent}var ${before} = ${snapshot};`,
              ...row(indent, before, "NullNode.getInstance()"),
            ],
          };
        }
        // A create's snapshot is read back through the repository: an
        // assigned-id entity is merged by `save`, so the managed copy carries
        // the stamps the instance handed in lacks.
        if (w.kind === "create") {
          const saved = scope.snapshot(
            w.aggregate,
            `${scope.repoField(w.aggregate)}.getById(${subject}.id())`,
          );
          return {
            after: place(
              w.subject,
              "after",
              (i) => row(i, "NullNode.getInstance()", saved),
              indent,
            ),
            before: [],
          };
        }
        return {
          after: place(w.subject, "after", (i) => row(i, before, snapshot), indent),
          before: [`${indent}var ${before} = ${snapshot};`],
        };
      },
    }),
  };
}
