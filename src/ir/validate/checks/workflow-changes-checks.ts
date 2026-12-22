// ---------------------------------------------------------------------------
// A workflow changes aggregates only through commands.
//
//   loom.workflow-changes-aggregate   a workflow `create` or `on` body creates,
//                                     calls an operation on, or removes an
//                                     aggregate itself (or hands one to a
//                                     domain service that does), instead of
//                                     sending the command whose handler does.
//
// The body reads aggregates freely, keeps its own state and emits.  The change
// is the handler's: there it runs behind the operation's gates, in the block's
// transaction, and every path to the aggregate is one of its commands.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The change `st` makes to an aggregate itself, as the author wrote it, or
 *  undefined when it makes none.  A let-bound call of a service that changes
 *  nothing is an `expr-let`, so a `domain-service-call` always does. */
function changeIn(st: WorkflowStmtIR): string | undefined {
  switch (st.kind) {
    case "factory-let":
      return `${st.aggName}.create(…)`;
    case "op-call":
      return `${st.target}.${st.op}(…)`;
    case "repo-delete":
      return `${st.aggName}.remove(…)`;
    case "domain-service-call":
      return `${st.service}.${st.op}(…)`;
    default:
      return undefined;
  }
}

export function validateWorkflowChanges(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const wf of ctx.workflows) {
    const bodies = [
      ...wf.creates.map((c) => ({
        body: c.name ? `create ${c.name}` : "create",
        statements: c.statements,
      })),
      ...wf.subscriptions.map((o) => ({ body: `on(${o.event})`, statements: o.statements })),
    ];
    for (const { body, statements } of bodies) {
      for (const top of statements) {
        walkWorkflowStmtsDeep(top, (st) => {
          const change = changeIn(st);
          if (!change) return;
          diags.push({
            severity: "error",
            code: "loom.workflow-changes-aggregate",
            message: diagMessage("loom.workflow-changes-aggregate", {
              workflow: wf.name,
              body,
              change,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: st.origin ?? wf.origin,
          });
        });
      }
    }
  }
}
