// `loom.ui-instance-view-of` — what an `InstanceView` reads.
//
// `of:` names an api operation that answers one instance of a workflow
// (`instanceReadsOf`): the view's rows are that instance's state fields, so a
// read of anything else has none to show.  A call the api does not route is
// `loom.api-call-unknown-operation`'s to report.

import { diagMessage } from "../../../diagnostics/messages.js";
import { instanceReadsOf } from "../../plan/instance-view.js";
import type { DeclaredSystemIR, ExprIR } from "../../types/loom-ir.js";
import { forEachUiExpr } from "../../util/model-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateInstanceViews(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const apiNames = new Set(sys.apis.map((a) => a.name));
  const reads = new Set(
    sys.subdomains
      .flatMap((sd) => sd.contexts)
      .flatMap((c) => c.workflows.flatMap((w) => instanceReadsOf(c, w.name)))
      .map((r) => r.operation),
  );
  const unrouted = (of: ExprIR | undefined): boolean =>
    of?.kind === "method-call" && of.receiver.kind === "ref" && apiNames.has(of.receiver.name);
  for (const ui of sys.uis) {
    forEachUiExpr(ui, ({ expr, source }) => {
      if (expr.kind !== "call" || expr.name !== "InstanceView") return;
      const of = expr.args[(expr.argNames ?? []).indexOf("of")];
      if (unrouted(of)) return;
      if (
        of?.kind === "call" &&
        of.callKind === "page-api-op" &&
        of.pageApiOp.kind === "route" &&
        reads.has(of.pageApiOp.operationId)
      )
        return;
      diags.push({
        severity: "error",
        code: "loom.ui-instance-view-of",
        message: diagMessage("loom.ui-instance-view-of", { site: source }),
        source,
        ...(expr.origin ? { origin: expr.origin } : {}),
      });
    });
  }
}
