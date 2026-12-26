// ---------------------------------------------------------------------------
// `can o.op()` over an aggregate whose write scope is narrower than its read scope.
//
// The operation loads its row through the write scope, so the query asks it too:
// a read of the database, beside gates that read the row in hand.  A handler's or
// workflow's body can wait for that read; a lambda and a synchronous body cannot,
// and an answer without it would promise a write that answers 404.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedLoomModel, ExprIR } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { loweredAggregate } from "../../types/lowered.js";
import { type Body, eachContextBody, entryName } from "../../util/bodies.js";
import { walkExprDeep, walkStmtExprsDeep, walkWorkflowStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The bodies that hold repositories and are asynchronous. */
const awaits = (b: Body): boolean =>
  b.form === "workflow" || b.kind === "handler-answer" || b.kind === "create-answer";

export function validateCanWriteScope(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const ctx of allContexts(loom)) {
    const narrowed = new Set(
      ctx.aggregates.filter((a) => loweredAggregate(a).writeScopeFilter).map((a) => a.name),
    );
    if (narrowed.size === 0) continue;
    eachContextBody(ctx, { test: "a test's calls run the server's own answer" }, (b) => {
      const flagged = new Set<ExprIR>();
      const flag = (e: ExprIR): void => {
        if (e.kind !== "paren" || !e.can || !narrowed.has(e.can.aggName) || flagged.has(e)) return;
        flagged.add(e);
        diags.push({
          severity: "error",
          code: "loom.can-write-scope",
          message: diagMessage("loom.can-write-scope", {
            aggregate: e.can.aggName,
            op: e.can.op,
          }),
          source: `${ctx.name}/${entryName(b)}`,
        });
      };
      const see = (e: ExprIR): void => {
        if (!awaits(b)) flag(e);
        else if (e.kind === "lambda") walkExprDeep(e, flag);
      };
      if (b.form === "expr") walkExprDeep(b.expr, see);
      else if (b.form === "stmts") for (const s of b.stmts) walkStmtExprsDeep(s, see);
      else if (b.form === "workflow") for (const s of b.stmts) walkWorkflowStmtExprsDeep(s, see);
    });
  }
}
