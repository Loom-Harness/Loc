// Diagnostics that make a transaction boundary visible where the author cannot
// see it from the source.
//
//   loom.effect-in-transaction — a call that causes an outside effect (a
//     stored object, a queued job, a sent mail, a POST or any other non-GET
//     call to another service, a port `effect`) runs inside a database transaction: a command
//     handler's body, the command `create` of a workflow that is `transactional`
//     or keeps its instance, or a reaction (`on` reactor, event-triggered `create`), which always runs in
//     one.  The effect is not undone if the transaction rolls back.  A read
//     is never flagged.
//
//   loom.effect-in-transaction is an advisory: the model is legal, and it
//   prints under the `Suggestions:` channel (`ADVISORY_CODES`).
//
//   loom.effect-in-query — a query handler makes such a call.  It is an
//     error: a query is a read, so every caller that reads it would repeat
//     the effect.
//
// Two codes, not one, because the fix differs: an effect in a transaction
// moves to a reactor that runs after the commit; an effect in a query moves to
// a command.

import { diagMessage } from "../../../diagnostics/messages.js";
import { outsideCallClass, workflowTransactionBodies } from "../../plan/index.js";
import type { BoundedContextIR, ExprIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { walkWorkflowStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Each call in the body that causes an outside effect (`outsideCallClass`),
 *  spelled as the author wrote it, without repeats: raw resource verbs first,
 *  then typed calls on another Loom service, then port operations. */
function effectCalls(statements: readonly WorkflowStmtIR[]): string[] {
  const rank = { resource: 0, api: 1, port: 2 } as const;
  const found: { rank: number; label: string }[] = [];
  const visit = (e: ExprIR): void => {
    const call = outsideCallClass(e);
    if (call?.kind === "effect") found.push({ rank: rank[call.via], label: call.label });
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  found.sort((a, b) => a.rank - b.rank);
  return [...new Set(found.map((f) => f.label))];
}

export function validateTransactionHints(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const h of ctx.commandHandlers) {
    for (const call of effectCalls(h.statements)) {
      diags.push({
        severity: "warning",
        code: "loom.effect-in-transaction",
        message: diagMessage("loom.effect-in-transaction#command", {
          where: `commandHandler '${h.name}'`,
          call,
        }),
        source: `${ctx.name}/${h.name}`,
      });
    }
  }
  for (const h of ctx.queryHandlers) {
    for (const call of effectCalls(h.statements)) {
      diags.push({
        severity: "error",
        code: "loom.effect-in-query",
        message: diagMessage("loom.effect-in-query", { name: h.name, call }),
        source: `${ctx.name}/${h.name}`,
      });
    }
  }
  for (const wf of ctx.workflows) {
    const keepsInstance = wf.correlationField !== undefined;
    for (const body of workflowTransactionBodies(wf)) {
      const where = `workflow '${wf.name}' ${body.label}`;
      const at = { source: `${ctx.name}/${wf.name}`, origin: wf.origin };
      for (const call of effectCalls(body.statements)) {
        if (!body.reaction && keepsInstance)
          diags.push({
            severity: "warning",
            code: "loom.effect-in-transaction",
            message: diagMessage("loom.effect-in-transaction#instance", { where, call }),
            ...at,
          });
        else
          diags.push({
            severity: "warning",
            code: "loom.effect-in-transaction",
            message: body.reaction
              ? diagMessage("loom.effect-in-transaction#reaction", { where, call })
              : diagMessage("loom.effect-in-transaction#command", { where, call }),
            ...at,
          });
      }
    }
  }
}
