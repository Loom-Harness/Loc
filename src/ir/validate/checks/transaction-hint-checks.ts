// Diagnostics that make a transaction boundary visible where the author cannot
// see it from the source.
//
//   loom.effect-in-transaction — a call that causes an outside effect (a
//     stored object, a queued job, a sent mail, a POST or any other non-GET
//     call to another service, a port `effect`) runs inside a database transaction: a command
//     handler's body or the value it returns, a `transactional` workflow's command `create`, or a
//     reaction (`on` reactor, event-triggered `create`), which always runs in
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
import { eachContextBody, entryName } from "../../util/bodies.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** A handler's or workflow `create`'s statements with the value it returns,
 *  which runs where the statements do. */
interface Entry {
  statements: readonly WorkflowStmtIR[];
  answer?: ExprIR;
}

/** Each call in the body that causes an outside effect (`outsideCallClass`),
 *  spelled as the author wrote it, without repeats: raw resource verbs first,
 *  then typed calls on another Loom service, then port operations. */
function effectCalls(statements: readonly WorkflowStmtIR[], answer?: ExprIR): string[] {
  const rank = { resource: 0, api: 1, port: 2 } as const;
  const found: { rank: number; label: string }[] = [];
  const visit = (e: ExprIR): void => {
    const call = outsideCallClass(e);
    if (call?.kind === "effect") found.push({ rank: rank[call.via], label: call.label });
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  walkExprDeep(answer, visit);
  found.sort((a, b) => a.rank - b.rank);
  return [...new Set(found.map((f) => f.label))];
}

export function validateTransactionHints(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const commands = new Map<string, Entry>();
  const queries = new Map<string, Entry>();
  // A workflow `create`'s returned value, found by the statements it follows.
  const createAnswers = new Map<readonly WorkflowStmtIR[], ExprIR>();
  const createStatements = new Map<object, readonly WorkflowStmtIR[]>();
  const into = (entries: Map<string, Entry>, name: string): Entry => {
    const entry = entries.get(name) ?? { statements: [] };
    entries.set(name, entry);
    return entry;
  };
  // Which workflow statements run in a transaction is the plan's decision
  // (`workflowTransactionBodies`); the list supplies the handlers and the
  // returned values.  An outside call in any other body has no transaction of
  // an entry point to name.
  eachContextBody(ctx, {}, (b) => {
    if (b.kind === "command-handler" && b.form === "workflow") {
      into(commands, entryName(b)).statements = b.stmts;
    } else if (b.kind === "query-handler" && b.form === "workflow") {
      into(queries, entryName(b)).statements = b.stmts;
    } else if (b.kind === "handler-answer" && b.form === "expr") {
      const entries = b.site.startsWith("Query") ? queries : commands;
      into(entries, entryName(b)).answer = b.expr;
    } else if (b.kind === "workflow-create" && b.form === "workflow") {
      createStatements.set(b.decl, b.stmts);
    } else if (b.kind === "create-answer" && b.form === "expr") {
      const statements = createStatements.get(b.decl);
      if (statements) createAnswers.set(statements, b.expr);
    }
  });
  for (const [name, h] of commands) {
    for (const call of effectCalls(h.statements, h.answer)) {
      diags.push({
        severity: "warning",
        code: "loom.effect-in-transaction",
        message: diagMessage("loom.effect-in-transaction#command", {
          where: `commandHandler '${name}'`,
          call,
        }),
        source: `${ctx.name}/${name}`,
      });
    }
  }
  for (const [name, h] of queries) {
    for (const call of effectCalls(h.statements, h.answer)) {
      diags.push({
        severity: "error",
        code: "loom.effect-in-query",
        message: diagMessage("loom.effect-in-query", { name, call }),
        source: `${ctx.name}/${name}`,
      });
    }
  }
  for (const wf of ctx.workflows) {
    for (const body of workflowTransactionBodies(wf)) {
      const where = `workflow '${wf.name}' ${body.label}`;
      for (const call of effectCalls(body.statements, createAnswers.get(body.statements))) {
        diags.push({
          severity: "warning",
          code: "loom.effect-in-transaction",
          message: body.reaction
            ? diagMessage("loom.effect-in-transaction#reaction", { where, call })
            : diagMessage("loom.effect-in-transaction#command", { where, call }),
          source: `${ctx.name}/${wf.name}`,
          origin: wf.origin,
        });
      }
    }
  }
}
