// `loom.action-sign-out#no-auth`, `loom.action-sign-in#no-auth` — `signOut()`
// and `signIn()` act on the session of a ui behind `auth: ui`; a ui mounted by a
// deployable without it has none.

import type { DeclaredSystemIR } from "../../types/loom-ir.js";
import { SESSION_EFFECTS, sessionEffectHosts } from "../../util/session-effects.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { refuseEffectWithoutAuth } from "./session-effect-diagnostics.js";
import { mountedUis } from "./ui-framework-checks.js";

export function validateSessionEffectAuth(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const d of sys.deployables) {
    if (d.auth?.ui) continue;
    for (const { ui } of mountedUis(sys, d)) {
      for (const effect of SESSION_EFFECTS) {
        for (const { where } of sessionEffectHosts(ui, effect)) {
          refuseEffectWithoutAuth(diags, effect, { where, uiName: ui.name, dName: d.name });
        }
      }
    }
  }
}
