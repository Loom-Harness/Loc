// An aggregate factory call is persisted only where it is a statement of its
// own (`let x = A.create(…)` in a handler or workflow body, which lowers to a
// `factory-let` with its save).  Anywhere else in domain code — a returned
// value, an argument, an aggregate's operation — lowering has no repository to
// save through and leaves the receiver unresolved.  Test and seed bodies make
// in-memory values and keep the expression form.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedLoomModel } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { forEachModelExpr } from "../../util/model-exprs.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const IN_MEMORY_SITES: ReadonlySet<string> = new Set([
  "TestIR.statements",
  "TestStmtIR.expr",
  "TestE2EIR.statements",
  "SeedRowIR.fields",
]);

export const CREATE_POSITION_CODE = "loom.workflow-create-position";

export function validateCreatePosition(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  // Like the lowering backstop behind it, this speaks only when nothing else
  // refused the model: a call refused for its arguments (the record form, an
  // unknown field) also lowers without a save.
  if (diags.some((d) => d.severity === "error")) return;
  const aggregates = new Set(allContexts(loom).flatMap((c) => c.aggregates.map((a) => a.name)));
  const seen = new Set<string>();
  forEachModelExpr(loom, ({ expr, source, site, ui }) => {
    if (ui || IN_MEMORY_SITES.has(site)) return;
    walkExprDeep(expr, (e) => {
      if (e.kind !== "method-call" || e.member !== "create") return;
      const recv = e.receiver;
      if (recv.kind !== "ref" || recv.refKind !== "unknown" || !aggregates.has(recv.name)) return;
      const key = `${source}/${recv.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      diags.push({
        severity: "error",
        code: CREATE_POSITION_CODE,
        message: diagMessage("loom.workflow-create-position", { aggName: recv.name }),
        source,
        origin: e.origin ?? recv.origin,
      });
    });
  });
}
