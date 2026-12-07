// What a Python handler body announces about its writes: the log line and
// counter of each domain operation and the audit row of each audited write,
// spelled as the derived routes spell them and decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).  Provenance
// lineage needs nothing here: a repository's save drains it.
//
// An aggregate saved at exit is announced right after that save
// (`_workflow/after-save.ts`).

import { auditedHandlerWrite } from "../../ir/plan/handler-audit.js";
import type { SaveEntry } from "../../ir/plan/workflow-saves.js";
import type { BoundedContextIR } from "../../ir/types/loom-ir.js";
import { pyRef } from "../_imports/python.js";
import { LogEvents } from "../_obs/log-events.js";
import { camelId, DOMAIN_NAMES, opCreate, opDestroy, opOperation } from "../_symbols/plan.js";
import { afterSavePlacement } from "../_workflow/after-save.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";
import { PYM } from "./layout.js";
import { PY } from "./py-symbols.js";

const RECORD_DOMAIN_OPERATION = pyRef(PYM.obsMetrics, "record_domain_operation");
const SQLA_JSON = pyRef("sqlalchemy", "JSON");

export interface PyHandlerAnnouncer {
  wrap(target: WorkflowStmtTarget): WorkflowStmtTarget;
  /** The lines that follow the exit save of `name`, at `indent`. */
  afterSave(name: string, indent: string): string[];
}

/** The announcer of a handler body.  `repoVarOf` is the repository variable
 *  that projects an aggregate (`to_wire`) and writes its audit rows. */
export function pyHandlerAnnouncer(
  ctx: Pick<BoundedContextIR, "aggregates">,
  saves: readonly SaveEntry[],
  repoVarOf: (aggregate: string) => string | undefined,
): PyHandlerAnnouncer {
  const { place, afterSave } = afterSavePlacement(saves);
  let seq = 0;
  return {
    afterSave,
    wrap: (target) => ({
      ...target,
      observe: (op, indent) => {
        const aggregate = JSON.stringify(op.aggregate);
        const id = `${DOMAIN_NAMES.python.binding(op.subject)}.id`;
        const fields =
          op.event === "aggregateCreated"
            ? `aggregate=${aggregate}, id=${id}`
            : `aggregate=${aggregate}, op=${JSON.stringify(op.op)}, id=${id}`;
        return place(
          op.subject,
          op.announce,
          (i) => [
            `${i}${PY.log}("info", ${JSON.stringify(LogEvents[op.event].event)}, ${fields})`,
            `${i}${RECORD_DOMAIN_OPERATION}(${aggregate}, ${JSON.stringify(op.op)})`,
          ],
          indent,
        );
      },
      audit: (st, indent) => {
        const w = auditedHandlerWrite(st, ctx);
        const repo = w && repoVarOf(w.aggregate);
        if (!w || !repo) return undefined;
        const subject = DOMAIN_NAMES.python.binding(w.subject);
        const before = `__audit_before_${seq++}`;
        const operationId =
          w.kind === "create"
            ? opCreate(w.aggregate)
            : w.kind === "destroy"
              ? opDestroy(w.aggregate)
              : opOperation(w.aggregate, w.action);
        const row = (i: string, beforeExpr: string, afterExpr: string): string[] => [
          `${i}await ${repo}.record_audit(`,
          `${i}    operation_id=${JSON.stringify(camelId(operationId))},`,
          `${i}    action=${JSON.stringify(w.action)},`,
          `${i}    target_type=${JSON.stringify(w.aggregate)},`,
          `${i}    target_id=str(${subject}.id),`,
          `${i}    before=${beforeExpr},`,
          `${i}    after=${afterExpr},`,
          `${i})`,
        ];
        if (w.kind === "destroy") {
          return {
            after: [],
            before: [
              `${indent}${before} = ${repo}.to_wire(${subject})`,
              ...row(indent, before, `${SQLA_JSON}.NULL`),
            ],
          };
        }
        if (w.kind === "create") {
          return {
            after: place(
              w.subject,
              "after",
              (i) => row(i, `${SQLA_JSON}.NULL`, `${repo}.to_wire(${subject})`),
              indent,
            ),
            before: [],
          };
        }
        return {
          after: place(
            w.subject,
            "after",
            (i) => row(i, before, `${repo}.to_wire(${subject})`),
            indent,
          ),
          before: [`${indent}${before} = ${repo}.to_wire(${subject})`],
        };
      },
    }),
  };
}
