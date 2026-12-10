// Which pages of a ui something links to — one answer for the sidebar
// derivation and the `loom.page-unlinked` warning.
//
// A hand-written page is linked when
//   - it is the ui's entry point (route "/"),
//   - a typed page reference names it (`PageIR.linkedByRef`, stamped by
//     lowering from the resolved `Page()` / `Area.Page(args)` links of the
//     whole ui: pages, components, frame regions, stores),
//   - an explicit `menu { link … }` block lists it, or
//   - the ui has no `menu` block and the auto-derived sidebar lists it
//     (`listedByAutoSidebar`), which a `frame:` replaces for the pages it wraps.
// A scaffold-synthesised page is reached through the scaffold's own links and
// sidebar, so it is never reported.

import type { PageIR, UiIR } from "../types/loom-ir.js";
import { classifyPage, type PageNameCtx } from "../util/page-kind.js";
import { menuLinkPage } from "../util/page-menu.js";
import { frameOfPage } from "./page-frame.js";

/** A page reachable by a plain link: a parameterless route, inside the app
 *  shell (`layout: none` is outside it). */
export function isNavigablePage(p: PageIR): boolean {
  const route = p.route;
  if (!route || route.includes(":")) return false;
  if (p.layout?.kind === "preset" && p.layout.name === "none") return false;
  return true;
}

/** True when the page's own `menu { hidden: true }` keeps it out of the
 *  sidebar. */
export function isMenuHidden(p: PageIR): boolean {
  const entry = p.menuMeta?.entries.find((e) => e.name === "hidden");
  return entry?.value.kind === "literal" && entry.value.lit === "bool"
    ? entry.value.value === "true"
    : false;
}

/** A custom page the auto-derived sidebar lists: not hidden, and either it
 *  wrote a `menu { … }` block or it is navigable. */
export function listedByAutoSidebar(p: PageIR): boolean {
  if (isMenuHidden(p)) return false;
  return p.menuMeta ? true : isNavigablePage(p);
}

/** The hand-written pages of `ui` that no link, menu or sidebar points to. */
export function unlinkedPages(ui: UiIR, ctx: PageNameCtx): PageIR[] {
  const listed = new Set<PageIR>();
  for (const section of ui.menu?.sections ?? []) {
    for (const link of section.links) {
      if (link.kind !== "page") continue;
      const page = menuLinkPage(link, ui);
      if (page) listed.add(page);
    }
  }
  return ui.pages.filter((p) => {
    if (classifyPage(p, ctx).kind !== "custom") return false;
    if (p.route === "/" || p.linkedByRef || listed.has(p)) return false;
    if (ui.menu) return true;
    if (frameOfPage(ui, p)) return true;
    return !listedByAutoSidebar(p);
  });
}
