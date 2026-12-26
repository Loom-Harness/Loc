// The `signOut()` and `signIn()` view effects of a ui behind `auth: ui`: one
// ends the signed-in session, the other starts the sign-in and returns to the
// page it was called on.  Each is written as a call statement in a page or
// component `action` body and nowhere else (an expression position such as a
// lambda or a `then:` slot cannot carry it).  One detector, read by the
// validators, the frozen-target check and the React shells, so no reader
// re-derives it.

import type { ActionIR, PageIR, UiIR } from "../types/loom-ir.js";
import { walkStmtsDeep } from "./walk.js";

/** The effects' spellings in a `.ddd` action body. */
export const SESSION_EFFECTS = ["signOut", "signIn"] as const;
export type SessionEffect = (typeof SESSION_EFFECTS)[number];

/** `name` when it spells a session effect. */
export function sessionEffect(name: string): SessionEffect | undefined {
  return SESSION_EFFECTS.find((e) => e === name);
}

/** The session effects these actions' bodies call, in `SESSION_EFFECTS` order.
 *  A ui that declares its own `function signOut` owns the name (the call then
 *  resolves to that function, never `private-operation`), so it does not count. */
export function sessionEffectsOf(actions: readonly ActionIR[]): SessionEffect[] {
  const called = new Set<string>();
  for (const a of actions) {
    for (const st of a.body) {
      walkStmtsDeep(st, (s) => {
        if (s.kind === "call" && s.target === "private-operation") called.add(s.name);
      });
    }
  }
  return SESSION_EFFECTS.filter((e) => called.has(e));
}

/** Every page or component of the ui that calls `effect`, by host. */
export function sessionEffectHosts(
  ui: UiIR,
  effect: SessionEffect,
): { where: string; origin: PageIR["origin"] }[] {
  const calls = (actions: readonly ActionIR[]): boolean =>
    sessionEffectsOf(actions).includes(effect);
  return [
    ...ui.pages
      .filter((p) => calls(p.actions))
      .map((p) => ({ where: `page '${p.name}'`, origin: p.origin })),
    ...ui.components
      .filter((c) => calls(c.actions))
      .map((c) => ({ where: `component '${c.name}'`, origin: c.origin })),
  ];
}
