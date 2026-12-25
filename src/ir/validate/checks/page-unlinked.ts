// A routed page nothing points to (`unlinkedPagesOf`): it builds, and a
// warning names it, so a page left out of the menu is seen.  A page reached
// only from outside (an e-mail link) carries the warning as well; there is no
// mark to silence it.

import { diagMessage } from "../../../diagnostics/messages.js";
import { unlinkedPagesOf } from "../../plan/page-reach.js";
import type { DeclaredSystemIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateUnlinkedPages(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const ui of sys.uis) {
    for (const page of unlinkedPagesOf(ui)) {
      diags.push({
        severity: "warning",
        code: "loom.page-unlinked",
        message: diagMessage("loom.page-unlinked", { page: page.name, route: page.route }),
        source: `${ui.name}/page ${page.name}`,
      });
    }
  }
}
