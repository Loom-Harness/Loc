// An operation called by another body of its row owes its `requires`
// (`src/ir/enrich/called-gates.ts`).  Two shapes have no place that could judge
// what the called operation asks:
//
//   loom.called-operation-gate-invalid#lookup
//       its gate, judged at the call, or its `when` asks for a row (`exists`): a
//       body of the row reads no database
//   loom.called-operation-gate-invalid#event-sourced-create
//       the `create` of an event-sourced aggregate calls one that asks about the
//       caller: that body is not handed one
//
// An operation is called from the body of an operation or a `create` alone:
//
//   loom.operation-call-placement
//       a `when`, a `requires`, a `function`, a `stamp` and every other expression
//       only reads
//
// And one hint, for an operation with a `can` query (`when`):
//
//   loom.called-operation-gate-not-in-can
//       a gate judged at the call, or one that reads an argument, is not part of what `can` answers

import { diagMessage } from "../../../diagnostics/messages.js";
import { operationCallsIn } from "../../plan/called-operations.js";
import type { BoundedContextIR, ExprIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { readsRepository } from "../../util/in-app-exists.js";
import { gateReadsParam, isPermissionQueryOp, operationGates } from "../../util/op-gates.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The operation an expression of `e` calls, if any. */
function calledIn(e: ExprIR | undefined): string | undefined {
  let name: string | undefined;
  walkExprDeep(e, (n) => {
    if (n.kind === "call" && n.callKind === "private-operation") name ??= n.name;
  });
  return name;
}

/** An operation called from a place that is no body of one. */
function checkPlacement(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(
    ctx,
    {
      derived: "refused where it is written (loom.rule-expr-impure)",
      invariant: "refused where it is written (loom.rule-expr-impure)",
      test: "a unit test calls through the row (test-checks.ts)",
    },
    (b) => {
      if (!b.aggregate || b.alias) return;
      const found =
        b.form === "expr"
          ? calledIn(b.expr)
          : b.kind === "operation" || b.kind === "create" || b.kind === "destroy"
            ? b.stmts
                .map((s) => (s.kind === "requires" ? calledIn(s.expr) : undefined))
                .find((name) => name !== undefined)
            : undefined;
      if (found === undefined) return;
      diags.push({
        severity: "error",
        code: "loom.operation-call-placement",
        message: diagMessage("loom.operation-call-placement", {
          name: found,
          agg: b.aggregate.name,
          source: b.source,
        }),
        source: `${ctx.name}/${b.aggregate.name}`,
        origin: "origin" in b.decl ? b.decl.origin : undefined,
      });
    },
  );
}

export function validateCalledOperations(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  checkPlacement(ctx, diags);
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "stmts" || (b.kind !== "operation" && b.kind !== "create")) return;
    const agg = b.aggregate;
    if (!agg || b.alias) return;
    const caller = b.decl;
    const creates = b.kind === "create";
    const eventSourced = agg.persistedAs === "eventLog";
    const where = `${agg.name}.${caller.name}`;
    const at = { source: `${ctx.name}/${agg.name}`, origin: caller.origin };
    const told = new Set<string>();
    for (const { name, called: how } of operationCallsIn(b.stmts)) {
      const callee = agg.operations.find((o) => o.name === name);
      if (!callee || told.has(name)) continue;
      const judged = how?.judged === true;
      const called = `${agg.name}.${name}`;
      if (readsRepository(callee.when)) {
        told.add(name);
        diags.push({
          severity: "error",
          code: "loom.called-operation-gate-invalid",
          message: diagMessage("loom.called-operation-gate-invalid#lookup-when", { where, called }),
          ...at,
        });
      } else if (judged && operationGates(callee).some((g) => readsRepository(g.expr))) {
        told.add(name);
        diags.push({
          severity: "error",
          code: "loom.called-operation-gate-invalid",
          message: creates
            ? diagMessage("loom.called-operation-gate-invalid#lookup-create", { where, called })
            : diagMessage("loom.called-operation-gate-invalid#lookup", { where, called }),
          ...at,
        });
      } else if (eventSourced && creates && how?.readsCaller === true) {
        told.add(name);
        diags.push({
          severity: "error",
          code: "loom.called-operation-gate-invalid",
          message: diagMessage("loom.called-operation-gate-invalid#event-sourced-create", {
            where,
            called,
          }),
          ...at,
        });
      } else if (
        isPermissionQueryOp(caller) &&
        (judged ||
          operationGates(caller).some(
            (g) => g.calledOp === name && (gateReadsParam(g) || readsRepository(g.expr)),
          ))
      ) {
        told.add(name);
        diags.push({
          severity: "warning",
          code: "loom.called-operation-gate-not-in-can",
          message: diagMessage("loom.called-operation-gate-not-in-can", {
            where,
            called: name,
            op: caller.name,
          }),
          ...at,
        });
      }
    }
  });
}
