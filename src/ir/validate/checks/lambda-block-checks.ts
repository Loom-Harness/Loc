// `loom.statement-in-lambda`: a lambda in a body of a context holds one
// expression.  Every backend renders a lambda through `ExprTarget.lambda`, which
// takes the expression; a block (`x => { … }`) has none, so its statements would
// never run.  A page's block lambda is an event handler, which the page walker
// renders, so the bodies of a ui are not asked.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, ExprIR } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { type Body, eachContextBody } from "../../util/bodies.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkTestStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The parameter of each block lambda of a body, at any depth. */
function blockLambdas(b: Body): string[] {
  const out: string[] = [];
  const visit = (e: ExprIR): void => {
    if (e.kind === "lambda" && e.block !== undefined) out.push(e.param);
  };
  switch (b.form) {
    case "expr":
      walkExprDeep(b.expr, visit);
      break;
    case "stmts":
      for (const s of b.stmts) walkStmtExprsDeep(s, visit);
      break;
    case "workflow":
      for (const s of b.stmts) walkWorkflowStmtExprsDeep(s, visit);
      break;
    case "test":
      for (const s of b.stmts) walkTestStmtExprsDeep(s, visit);
      break;
    default: {
      const _exhaustive: never = b;
      void _exhaustive;
    }
  }
  return out;
}

export function validateLambdaBlocks(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // No kind of body renders one, so none is left out.
  eachContextBody(ctx, {}, (b) => {
    const place = b.workflow?.name ?? b.source.split("/").slice(1).join(".");
    for (const param of blockLambdas(b)) {
      diags.push({
        severity: "error",
        code: "loom.statement-in-lambda",
        message: diagMessage("loom.statement-in-lambda", { place, param }),
        source: `${ctx.name}/${place}`,
        origin: (b.decl as { origin?: OriginRef }).origin ?? b.workflow?.origin ?? ctx.origin,
      });
    }
  });
}
