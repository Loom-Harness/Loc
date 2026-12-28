// ---------------------------------------------------------------------------
// The frame and its menus — `Frame`, `Nav`, `NavSection`, `NavLink`.
//
//   frame: Frame { banner: { start: …, center?: …, end?: … },
//                  nav?: …, aside?: …, footer?: …, loading?: …, notFound?: … }
//   subframe: Subframe { side?: …, top?: …, loading?: … }   (an area's, inside its frame)
//   Nav { label?: "…", <NavSection | NavLink>… }
//   NavSection { "Label", <NavLink>… }
//   NavLink { Page(), label?: "…" }
//
// The decisions every target shares live here: which regions exist, that the
// routed page fills the main region inside the generated crash boundary (so a
// crashing page leaves the frame standing), that `loading:` is what the main
// region shows while a page's code loads, a `NavLink`'s route (resolved in
// lowering from the typed page link) and its active rule — a prefix match, an
// exact match for `/` and for a link with another link of its menu below it.  The pack decides only the markup.  `notFound:` is the
// frame's not-found route, which the generator mounts beside the page routes.
// `Frame` renders only as a `frame:` value and `Subframe` only as a `subframe:`
// value (`loom.frame-misplaced`), so their markup always lands in the app shell.
// A sub-frame owns no landmark: the frame's `<main>` holds it, and its routed
// page fills the region beside the `side` column.
// ---------------------------------------------------------------------------

import { exactNavRoutes, navSectionGates } from "../../../ir/plan/nav-link-gate.js";
import { gateForVisitors } from "../../../ir/plan/public-pages.js";
import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { renderGateExpr } from "../../_frontend/gate-expr.js";
import { localizedNamedValue, localizedShellChromeValue, localizedText } from "../i18n-emit.js";
import { renderPrimitive } from "../render-primitive.js";
import { namedArgValue, positionalArgs } from "../shared/args.js";
import type { WalkContext } from "../walker-core.js";
import {
  navArgValue,
  navAttrFragment,
  propagateChildFlags,
  testidAttr,
  walk,
} from "../walker-core.js";

/** One field of `banner: { start: …, end: … }`. */
function bannerField(banner: ExprIR | undefined, name: string): ExprIR | undefined {
  return banner?.kind === "object" ? banner.fields.find((f) => f.name === name)?.value : undefined;
}

function region(e: ExprIR | undefined, ctx: WalkContext, depth: number): string {
  return e ? walk(e, ctx, depth + 1, "value") : "";
}

export function emitFrame(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const banner = namedArgValue(call, "banner");
  const regions = {
    bannerStart: region(bannerField(banner, "start"), ctx, depth),
    bannerCenter: region(bannerField(banner, "center"), ctx, depth),
    bannerEnd: region(bannerField(banner, "end"), ctx, depth),
    nav: region(namedArgValue(call, "nav"), ctx, depth),
    aside: region(namedArgValue(call, "aside"), ctx, depth),
    footer: region(namedArgValue(call, "footer"), ctx, depth),
    loading: region(namedArgValue(call, "loading"), ctx, depth),
  };
  return renderPrimitive(ctx, "primitive-frame", {
    ...regions,
    hasBanner: banner !== undefined,
    hasBannerCenter: regions.bannerCenter !== "",
    hasBannerEnd: regions.bannerEnd !== "",
    hasNav: regions.nav !== "",
    hasAside: regions.aside !== "",
    hasFooter: regions.footer !== "",
    hasLoading: regions.loading !== "",
    skipLabel: localizedShellChromeValue(ctx, "skipToContent"),
    toggleNavLabel: localizedShellChromeValue(ctx, "toggleNavigation"),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
  });
}

export function emitSubframe(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const regions = {
    side: region(namedArgValue(call, "side"), ctx, depth),
    top: region(namedArgValue(call, "top"), ctx, depth),
    loading: region(namedArgValue(call, "loading"), ctx, depth),
  };
  return renderPrimitive(ctx, "primitive-subframe", {
    ...regions,
    hasSide: regions.side !== "",
    hasTop: regions.top !== "",
    hasLoading: regions.loading !== "",
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
  });
}

function children(items: readonly ExprIR[], ctx: WalkContext, depth: number): string {
  const indent = "  ".repeat(depth + 1);
  return items
    .map((c) => walk(c, ctx, depth + 1, "children"))
    .join(`${ctx.target.interChildSeparator ?? ""}\n${indent}`);
}

/** The route a `NavLink` opens: its typed page link, lowered. */
function navLinkRoute(e: ExprIR): string | undefined {
  if (e.kind !== "call" || e.name !== "NavLink") return undefined;
  const target = positionalArgs(e)[0];
  return target?.kind === "literal" && target.lit === "string" ? target.value : undefined;
}

export function emitNav(
  call: ExprIR & { kind: "call" },
  outer: WalkContext,
  depth: number,
): string {
  const routes: string[] = [];
  walkExprDeep(call, (e) => {
    const route = navLinkRoute(e);
    if (route !== undefined) routes.push(route);
  });
  const ctx: WalkContext = { ...outer, exactNavRoutes: exactNavRoutes(routes) };
  const rendered = renderNav(call, ctx, depth);
  propagateChildFlags(outer, ctx);
  return rendered;
}

function renderNav(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  return renderPrimitive(ctx, "primitive-nav", {
    childrenJsx: children(positionalArgs(call), ctx, depth),
    // The landmark's accessible name: the author's `label:`, else the chrome
    // "Primary navigation".
    ariaLabelExpr:
      localizedNamedValue(call, ctx, "navAria", "label") ??
      localizedShellChromeValue(ctx, "primaryNav"),
    testidAttr: testidAttr(call, ctx),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
  });
}

export function emitNavSection(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const [, ...links] = positionalArgs(call);
  const section = renderPrimitive(ctx, "primitive-nav-section", {
    label: localizedText(call, ctx, "navSection", '""'),
    childrenJsx: children(links, ctx, depth),
    testidAttr: testidAttr(call, ctx),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
  });
  // A heading over links that are all hidden would head nothing.
  const gates = navSectionGates(
    links.map((l) => {
      const route = navLinkRoute(l);
      return route === undefined ? undefined : ctx.navGates?.get(route);
    }),
  );
  if (!gates) return section;
  ctx.usesCurrentUser = true;
  const shown = ctx.visitors ? gates.map(gateForVisitors) : gates;
  const conditions = [...new Set(shown.map((g) => `(${renderGateExpr(g, "currentUser")})`))];
  return ctx.target.renderConditionalChild(conditions.join(" || "), section, "null", depth);
}

export function emitNavLink(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // The positional is the typed page link, lowered to the page's route.
  const target = positionalArgs(call)[0];
  const nav =
    target?.kind === "literal" && target.lit === "string"
      ? {
          expr: ctx.target.exprLiteral("string", target.value),
          dynamic: false,
          literal: target.value,
        }
      : navArgValue(call, "to", ctx);
  const link = renderPrimitive(ctx, "primitive-nav-link", {
    navAttr: (name: unknown) => navAttrFragment(nav, ctx, String(name)),
    // Every link but these is active on the pages below its own too.
    exact:
      nav?.literal !== undefined &&
      (ctx.exactNavRoutes ?? exactNavRoutes([nav.literal])).has(nav.literal),
    // Lowering fills `label:` from the page's constant title when the author
    // wrote none, and the validator refuses a link left with neither.
    label: localizedNamedValue(call, ctx, "navLink", "label") ?? '""',
    testidAttr: testidAttr(call, ctx),
  });
  // A link to a page whose `requires` gate fails is not rendered (`navLinkGate`).
  // The gate reads the session user the host binds as `currentUser`, so a gated
  // link renders nothing until the session is there.
  const gate = nav?.literal !== undefined ? ctx.navGates?.get(nav.literal) : undefined;
  if (!gate) return link;
  ctx.usesCurrentUser = true;
  return ctx.target.renderConditionalChild(
    renderGateExpr(ctx.visitors ? gateForVisitors(gate) : gate, "currentUser"),
    link,
    "null",
    depth,
  );
}
