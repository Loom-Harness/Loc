// The `signOut()` view effect — ends the signed-in session of a ui behind
// `auth: ui`.  It is written as a call statement in a page or component
// `action` body and nowhere else (an expression position such as a lambda or a
// `then:` slot cannot carry it).  One detector, read by the validators, the
// frozen-target census and the React shells, so no reader re-derives it.

import type { ActionIR, PageIR, StmtIR, UiIR } from "../types/loom-ir.js";
import { walkStmtsDeep } from "./walk.js";

/** The effect's spelling in a `.ddd` action body. */
export const SIGN_OUT_EFFECT = "signOut";

/** True for the call statement that is the `signOut()` effect. */
function isSignOutCall(s: StmtIR): s is Extract<StmtIR, { kind: "call" }> {
  return s.kind === "call" && s.name === SIGN_OUT_EFFECT && s.target === "private-operation";
}

/** Every `signOut()` call statement reachable from these actions' bodies. */
function signOutCalls(actions: readonly ActionIR[]): Extract<StmtIR, { kind: "call" }>[] {
  const out: Extract<StmtIR, { kind: "call" }>[] = [];
  for (const a of actions) {
    for (const st of a.body) {
      walkStmtsDeep(st, (s) => {
        if (isSignOutCall(s)) out.push(s);
      });
    }
  }
  return out;
}

/** True when an `action` list calls `signOut()`.  A ui that declares its own
 *  `function signOut` owns the name (the call then resolves to that function,
 *  never `private-operation`), so it does not count. */
export function actionsSignOut(actions: readonly ActionIR[]): boolean {
  return signOutCalls(actions).length > 0;
}

/** Every page or component of the ui that calls `signOut()`, by host. */
export function uiSignOutHosts(ui: UiIR): { where: string; origin: PageIR["origin"] }[] {
  const hosts: { where: string; origin: PageIR["origin"] }[] = [];
  for (const p of ui.pages) {
    if (actionsSignOut(p.actions)) hosts.push({ where: `page '${p.name}'`, origin: p.origin });
  }
  for (const c of ui.components) {
    if (actionsSignOut(c.actions)) hosts.push({ where: `component '${c.name}'`, origin: c.origin });
  }
  return hosts;
}
