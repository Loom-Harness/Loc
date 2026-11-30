// ---------------------------------------------------------------------------
// SPIKE S18 prototype — `Frame` / `Nav` / `NavSection` / `NavLink`.
//
//   Frame { banner: { start: <markup>, center?: <markup>, end: <markup> },
//           nav?: <markup>, aside?: <markup>, footer?: <markup> }
//   Nav { <NavSection | NavLink>… }
//   NavSection { "Label", <NavLink>… }
//   NavLink { Page }            // label defaults to the page name
//
// Shared decisions (every target): which regions exist and in what landmark
// order (banner → navigation → main → contentinfo), where the routed page
// goes (the target's outlet seam), a NavLink's route (the page's declared
// route, resolved here), its active-match rule (prefix, as the scaffolded
// menu does).  The pack decides only the markup/component library.
// ---------------------------------------------------------------------------

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { humanize } from "../../../util/naming.js";
import { renderPrimitive } from "../render-primitive.js";
import { namedArgValue, positionalArgs } from "../shared/args.js";
import type { WalkContext } from "../walker-core.js";
import { walk } from "../walker-core.js";

/** `banner: { start: …, end: … }` lowers to an object literal; read one field. */
function objField(e: ExprIR | undefined, name: string): ExprIR | undefined {
  if (!e) return undefined;
  const any = e as unknown as { kind: string; fields?: { name: string; value: ExprIR }[] };
  return any.fields?.find((f) => f.name === name)?.value;
}

function region(e: ExprIR | undefined, ctx: WalkContext, depth: number): string {
  return e ? walk(e, ctx, depth + 1, "value") : "";
}

export function emitFrame(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  const banner = namedArgValue(call, "banner");
  const regions = {
    bannerStart: region(objField(banner, "start"), ctx, depth),
    bannerCenter: region(objField(banner, "center"), ctx, depth),
    bannerEnd: region(objField(banner, "end"), ctx, depth),
    navBlock: region(namedArgValue(call, "nav"), ctx, depth),
    asideBlock: region(namedArgValue(call, "aside"), ctx, depth),
    footerBlock: region(namedArgValue(call, "footer"), ctx, depth),
  };
  return renderPrimitive(ctx, "primitive-frame", {
    ...regions,
    hasBanner: banner !== undefined,
    hasNav: regions.navBlock !== "",
    hasAside: regions.asideBlock !== "",
    hasFooter: regions.footerBlock !== "",
    // The routed page: a target seam (React `<Outlet/>` inside the crash
    // catch + Suspense; Vue `<RouterView/>`; …).  Prototype: the React value.
    outlet: ctx.target.renderOutlet?.() ?? "<Outlet />",
    indent: "  ".repeat(depth + 1),
  });
}

export function emitNav(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  const items = positionalArgs(call).map((c) => walk(c, ctx, depth + 1, "children"));
  const label = namedArgValue(call, "label");
  return renderPrimitive(ctx, "primitive-nav", {
    childrenJsx: items.join(`\n${"  ".repeat(depth + 1)}`),
    ariaLabel: label && label.kind === "literal" ? String(label.value) : "Primary navigation",
    indent: "  ".repeat(depth + 1),
  });
}

export function emitNavSection(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  const [head, ...rest] = positionalArgs(call);
  const label = head && head.kind === "literal" ? String(head.value) : "";
  const items = rest.map((c) => walk(c, ctx, depth + 1, "children"));
  return renderPrimitive(ctx, "primitive-nav-section", {
    label,
    childrenJsx: items.join(`\n${"  ".repeat(depth + 1)}`),
    indent: "  ".repeat(depth + 1),
  });
}

export function emitNavLink(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  void depth;
  const target = positionalArgs(call)[0];
  // Prototype resolution: a bare page name (`NavLink { About }`) through the
  // same `pageRoutes` table `navigate(Page)` reads.  The real piece resolves a
  // typed `Area.Page` reference in lowering (B9) and refuses a miss.
  const name = target && target.kind === "ref" ? target.name : "";
  const to = ctx.pageRoutes?.get(name) ?? "/";
  const labelArg = namedArgValue(call, "label");
  const label = labelArg && labelArg.kind === "literal" ? String(labelArg.value) : humanize(name);
  ctx.usesRouterLink = true;
  return renderPrimitive(ctx, "primitive-nav-link", {
    to,
    label,
    exact: to === "/",
    testId: `nav-${name.toLowerCase()}`,
  });
}
