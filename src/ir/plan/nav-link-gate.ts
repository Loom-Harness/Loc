// When a menu link to a page is hidden — one answer for every menu surface.
//
// A page's `requires` gate is the read-side mirror of the backend's 403; a link
// that leads only to a refusal is not advertised.  The gate a link evaluates is
// the target page's own `requires`, already expanded over the `implies` closure
// of the permission catalogue at lowering, so it reads the user's resolved
// permission set with a flat membership test.  It is evaluated only where the
// page gate is: a ui whose deployable has `auth: ui` carries a verified session
// to evaluate it against.  The gate subset (`ir/util/ui-gate.ts`) is
// `currentUser`-only, so the same expression renders in a page, a component or
// a frame, none of which has a page's params or state.

import type { ExprIR, PageIR, UiIR } from "../types/loom-ir.js";

/** The gate a link to `page` evaluates to decide whether to render, or
 *  undefined when the link is always shown. */
export function navLinkGate(page: Pick<PageIR, "requires">, authUi: boolean): ExprIR | undefined {
  return authUi ? page.requires : undefined;
}

/** The gate of every gated page of `ui`, by route — what a walk renders a
 *  `NavLink { Page() }` against (the link's lowered target is the route). */
export function navLinkGates(
  ui: Pick<UiIR, "pages">,
  authUi: boolean,
): ReadonlyMap<string, ExprIR> {
  const gates = new Map<string, ExprIR>();
  if (!authUi) return gates;
  for (const page of ui.pages) {
    const gate = navLinkGate(page, authUi);
    if (gate && page.route) gates.set(page.route, gate);
  }
  return gates;
}
