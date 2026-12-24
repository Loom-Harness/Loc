// `loom.action-sign-out#no-auth` — `signOut()` ends the session of a ui behind
// `auth: ui`; a ui mounted by a deployable without it has no session to end.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { DeclaredSystemIR } from "../../types/loom-ir.js";
import { uiSignOutHosts } from "../../util/sign-out-effect.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { mountedUis } from "./ui-framework-checks.js";

export function validateSignOutAuth(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const d of sys.deployables) {
    if (d.auth?.ui) continue;
    for (const { ui } of mountedUis(sys, d)) {
      for (const host of uiSignOutHosts(ui)) {
        diags.push({
          severity: "error",
          code: "loom.action-sign-out",
          message: diagMessage("loom.action-sign-out#no-auth", {
            where: host.where,
            uiName: ui.name,
            dName: d.name,
          }),
          source: `${ui.name}/${host.where}`,
        });
      }
    }
  }
}
