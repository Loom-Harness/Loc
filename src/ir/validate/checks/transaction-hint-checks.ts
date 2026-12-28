// Diagnostics that make a transaction boundary visible where the author cannot
// see it from the source.
//
//   loom.effect-in-transaction — a call that causes an outside effect (a
//     stored object, a queued job, a sent mail, a POST or any other non-GET
//     call to another service, a port `effect`) runs before a commit: in a command
//     handler's body or the value it returns, in a reaction (`on` reactor,
//     event-triggered `create`), or in the command `create` of a workflow that writes
//     something, whether it holds its transaction from the start (`transactional`, or
//     one that keeps its instance) or opens it where it writes.  The effect is not
//     undone if the commit fails.  A read is never flagged, nor is a body that commits
//     nothing.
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
import { outsideCallClass, workflowCommitBodies } from "../../plan/index.js";
import type { BoundedContextIR, CreateIR, ExprIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { type Body, eachContextBody, entryName } from "../../util/bodies.js";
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
  // Keyed by the declaring node, which a statement body and its answer share.
  const commands = new Map<object, Entry & { name: string }>();
  const queries = new Map<object, Entry & { name: string }>();
  const createAnswers = new Map<CreateIR, ExprIR>();
  const into = (entries: Map<object, Entry & { name: string }>, b: Body) => {
    const entry = entries.get(b.decl) ?? { name: entryName(b), statements: [] };
    entries.set(b.decl, entry);
    return entry;
  };
  // Which workflow bodies commit something is the plan's decision
  // (`workflowCommitBodies`); the list supplies the handlers and the returned
  // values.  An outside call in any other body stands before no commit.
  eachContextBody(ctx, {}, (b) => {
    if (b.kind === "command-handler" && b.form === "workflow") {
      into(commands, b).statements = b.stmts;
    } else if (b.kind === "query-handler" && b.form === "workflow") {
      into(queries, b).statements = b.stmts;
    } else if (b.kind === "handler-answer" && b.form === "expr") {
      into(b.entry === "query-handler" ? queries : commands, b).answer = b.expr;
    } else if (b.kind === "create-answer" && b.form === "expr") {
      createAnswers.set(b.decl, b.expr);
    }
  });
  for (const { name, ...h } of commands.values()) {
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
  for (const { name, ...h } of queries.values()) {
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
    const keepsInstance = wf.correlationField !== undefined;
    for (const body of workflowCommitBodies(wf, ctx)) {
      const where = `workflow '${wf.name}' ${body.label}`;
      const at = { source: `${ctx.name}/${wf.name}`, origin: wf.origin };
      for (const call of effectCalls(
        body.statements,
        body.create && createAnswers.get(body.create),
      )) {
        if (body.opensLate)
          diags.push({
            severity: "warning",
            code: "loom.effect-in-transaction",
            message: diagMessage("loom.effect-in-transaction#before-commit", { where, call }),
            ...at,
          });
        else if (!body.reaction && keepsInstance)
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
