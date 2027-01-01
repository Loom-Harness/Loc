// `loom.statement-in-lambda`: a lambda in a body of a context holds one
// expression.  Every backend renders a lambda through `ExprTarget.lambda`, which
// takes the expression; a block (`x => { … }`) has none, so its statements would
// never run.  A page's block lambda is an event handler, which the page walker
// renders, so the bodies of a ui are not asked.
//
// `loom.waiting-call-in-lambda`: that expression calls nothing that waits
// (`waitingCall`).  A lambda is a plain function on every target, and how often
// and in what order a list operation calls it is the target's own, so a call to
// the outside has no place in one.

import { diagMessage } from "../../../diagnostics/messages.js";
import { COPIED } from "../../../util/collection-ops.js";
import { waitingCall } from "../../plan/index.js";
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
import { resourceCallRendersAt } from "./resource-op-positions.js";

type Lambda = Extract<ExprIR, { kind: "lambda" }>;

/** Each lambda of a body, at any depth, an outer one ahead of those in it. */
function lambdasOf(b: Body): Lambda[] {
  const out: Lambda[] = [];
  const visit = (e: ExprIR): void => {
    if (e.kind === "lambda") out.push(e);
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

/** The element `call` is given something of, the parameter of a lambda around it, and whether
 *  it is a row, which a `for` over a read takes one at a time. */
function elementOf(call: ExprIR): { name: string; row: boolean } | undefined {
  let found: { name: string; row: boolean } | undefined;
  walkExprDeep(call, (e) => {
    if (e.kind === "ref" && e.refKind === "lambda")
      found ??= {
        name: e.name,
        row: e.type?.kind === "entity" && e.type.declKind === "aggregate",
      };
  });
  return found;
}

export function validateLambdaBodies(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // No kind of body renders either, so none is left out.
  eachContextBody(ctx, {}, (b) => {
    const place = b.workflow?.name ?? b.source.split("/").slice(1).join(".");
    const at = {
      source: `${ctx.name}/${place}`,
      origin: (b.decl as { origin?: OriginRef }).origin ?? b.workflow?.origin ?? ctx.origin,
    };
    const service = b.kind === "domain-service" ? serviceOf(ctx, b.decl) : undefined;
    const lambdas = lambdasOf(b);
    for (const { param, block } of lambdas)
      if (block !== undefined)
        diags.push({
          severity: "error",
          code: "loom.statement-in-lambda",
          message: diagMessage("loom.statement-in-lambda", { place, param }),
          ...at,
        });
    // The innermost lambda around a call names it.
    const seen = new Set<ExprIR>();
    for (const lambda of lambdas.reverse())
      walkExprDeep(lambda, (e) => {
        const call = seen.has(e) ? undefined : waitingCall(ctx, e, service);
        if (!call) return;
        seen.add(e);
        // An outside call that stands in the wrong body is refused for that.
        if (call.via !== "service" && call.via !== "repository") {
          if (!resourceCallRendersAt(b.site, call.via === "api")) return;
        }
        diags.push({
          severity: "error",
          code: "loom.waiting-call-in-lambda",
          message: diagMessage("loom.waiting-call-in-lambda", {
            place,
            call: call.label,
            via: call.via,
            param: lambda.param === COPIED ? undefined : lambda.param,
            element: elementOf(e),
          }),
          ...at,
        });
      });
  });
}

/** The name of the service that declares `op`. */
function serviceOf(ctx: BoundedContextIR, op: unknown): string | undefined {
  return ctx.domainServices.find((s) => s.operations.some((o) => o === op))?.name;
}
