// Which pages of a ui nothing points to.
//
// A page is reached when:
//   - its route is the landing route `/`;
//   - the ui has no frame of its own and the generated sidebar lists it (a
//     route without parameters, not `hidden` in its menu metadata);
//   - a link anywhere in the ui names it: a string equal to its route (a typed
//     page link `Orders.List()` lowers to its route), a string that starts a
//     route with parameters (`"/orders/" + o.id` reaches `/orders/:id`), or an
//     `IdLink { …, of: Order }`, which links the aggregate's records.
// Everything else is unlinked: it still builds, and the check names it.

import { routeSegmentFor } from "../../util/storage-names.js";
import type { ExprIR, PageIR, UiIR } from "../types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "../util/walk.js";

/** The routed pages of `ui` that no menu entry or link reaches. */
export function unlinkedPagesOf(ui: UiIR): readonly PageIR[] {
  const exact = new Set<string>();
  const prefixes = new Set<string>();
  const visit = (e: ExprIR): void => {
    const value = stringValue(e);
    if (value !== undefined) exact.add(value);
    const prefix = concatPrefix(e) ?? idLinkPrefix(e);
    if (prefix !== undefined) prefixes.add(prefix);
  };
  const scan = (e: ExprIR | undefined): void => {
    if (e) walkExprDeep(e, visit);
  };
  for (const p of ui.pages) {
    scan(p.body);
    scan(p.title);
    for (const f of p.state) scan(f.init);
    for (const d of p.derived) scan(d.expr);
    for (const a of p.actions) for (const st of a.body) walkStmtExprsDeep(st, visit);
  }
  for (const c of ui.components) {
    scan(c.body);
    for (const a of c.actions) for (const st of a.body) walkStmtExprsDeep(st, visit);
  }
  for (const f of ui.frames ?? []) scan(f.markup);
  for (const f of ui.subframes ?? []) scan(f.markup);

  const defaultShell = !(ui.frames ?? []).some((f) => f.area.length === 0);
  return ui.pages.filter((p) => {
    const route = p.route;
    if (!route || route === "/") return false;
    if (defaultShell && !route.includes(":") && !hiddenInMenu(p)) return false;
    if (exact.has(route)) return false;
    const params = route.indexOf(":");
    if (params < 0) return true;
    const fixed = route.slice(0, params);
    return ![...prefixes].some((pre) => pre.length > 1 && fixed.startsWith(pre));
  });
}

function stringValue(e: ExprIR): string | undefined {
  return e.kind === "literal" && e.lit === "string" ? e.value : undefined;
}

/** `"/orders/" + o.id` → `/orders/`. */
function concatPrefix(e: ExprIR): string | undefined {
  return e.kind === "binary" && e.op === "+" ? stringValue(leftmost(e)) : undefined;
}

/** `IdLink { o.id, of: Order }` links `/orders/<id>`. */
function idLinkPrefix(e: ExprIR): string | undefined {
  if (e.kind !== "call" || e.name !== "IdLink") return undefined;
  const at = e.argNames?.indexOf("of") ?? -1;
  const of = at >= 0 ? e.args[at] : undefined;
  return of?.kind === "ref" ? `/${routeSegmentFor(of.name)}/` : undefined;
}

function leftmost(e: ExprIR): ExprIR {
  let cur = e;
  while (cur.kind === "binary" && cur.op === "+") cur = cur.left;
  return cur;
}

function hiddenInMenu(p: PageIR): boolean {
  const entry = p.menuMeta?.entries.find((e) => e.name === "hidden");
  return (
    entry?.value.kind === "literal" && entry.value.lit === "bool" && entry.value.value === "true"
  );
}
