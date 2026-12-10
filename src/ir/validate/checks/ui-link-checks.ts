// `loom.page-unlinked` — a hand-written page that nothing points to still
// builds; the warning names it so a forgotten page is not found by a user.
// Which pages count as linked is one plan fact (`ir/plan/page-links.ts`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { unlinkedPages } from "../../plan/page-links.js";
import type { EnrichedLoomModel } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateUiPageLinks(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const nameCtx = {
    aggregateNames: allContexts(loom).flatMap((c) => c.aggregates.map((a) => a.name)),
    workflowNames: allContexts(loom).flatMap((c) => c.workflows.map((w) => w.name)),
  };
  for (const sys of loom.systems) {
    for (const ui of sys.uis) {
      for (const page of unlinkedPages(ui, nameCtx)) {
        diags.push({
          severity: "warning",
          message: diagMessage("loom.page-unlinked", { page: page.name, ui: ui.name }),
          source: sys.name,
          code: "loom.page-unlinked",
          origin: page.origin,
        });
      }
    }
  }
}
