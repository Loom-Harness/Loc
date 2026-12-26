// Which pages of a signed-in ui show without sign-in, and what they reach.
//
// Under `auth: ui` a page whose gate is `requires true` is public: it is the
// page twin of a `requires true` route (`admitsAnonymous`, `entry-surface.ts`).
// Every other page, one without a gate included, needs sign-in, and so does an
// address no page has.  A visitor on a public page is nobody, so `currentUser`
// may be null there and in every component, frame and sub-frame it renders in.

import { type ExprIR, exprUsesCurrentUser, type PageIR, type UiIR } from "../types/loom-ir.js";
import { allHostBodies } from "../util/bodies.js";
import { walkExprDeep, walkStmtExprsDeep } from "../util/walk.js";
import { admitsAnonymous } from "./anonymous-gates.js";
import { frameKey, frameOfPage, subframeKey, subframesOfPage } from "./page-frame.js";

/** The page shows without sign-in on a ui that has one. */
export function isPublicPage(page: Pick<PageIR, "requires">): boolean {
  return page.requires !== undefined && admitsAnonymous([page.requires]);
}

/** What a visitor who is not signed in can have on screen, each with the public
 *  page that puts it there. */
export interface VisitorReach {
  /** The public pages. */
  readonly pages: ReadonlySet<PageIR>;
  /** Component name → the public page rendering it, directly or through another. */
  readonly components: ReadonlyMap<string, string>;
  /** `frameKey` → the public page the frame wraps; `""` is the ui's own frame or,
   *  without one, the generated shell. */
  readonly frames: ReadonlyMap<string, string>;
  /** `subframeKey` → the public page the sub-frame wraps. */
  readonly subframes: ReadonlyMap<string, string>;
}

/** What a visitor reaches on `ui`; empty when no page is public.  A component of
 *  the same name in `shared` (the workspace's own) is followed too. */
export function visitorReach(ui: UiIR, shared: UiIR["components"] = []): VisitorReach {
  const byName = new Map([...shared, ...ui.components].map((c) => [c.name, c]));
  const components = new Map<string, string>();
  const frames = new Map<string, string>();
  const subframes = new Map<string, string>();
  const pages = new Set(ui.pages.filter(isPublicPage));

  const follow = (e: ExprIR, page: string): void =>
    walkExprDeep(e, (x) => {
      if (x.kind !== "call" || components.has(x.name)) return;
      const c = byName.get(x.name);
      if (!c) return;
      components.set(x.name, page);
      followHost(c, page);
    });
  const followHost = (host: Parameters<typeof allHostBodies>[0], page: string): void =>
    allHostBodies(host, (b) => {
      if (b.form === "expr") follow(b.expr, page);
      if (b.form === "stmts") for (const s of b.stmts) walkStmtExprsDeep(s, (x) => follow(x, page));
    });

  for (const page of pages) {
    followHost(page, page.name);
    const frame = frameOfPage(ui, page);
    const key = frame ? frameKey(frame) : "";
    if (!frames.has(key)) frames.set(key, page.name);
    if (frame?.markup) follow(frame.markup, page.name);
    for (const sub of subframesOfPage(ui, page)) {
      if (!subframes.has(subframeKey(sub))) subframes.set(subframeKey(sub), page.name);
      follow(sub.markup, page.name);
    }
  }
  return { pages, components, frames, subframes };
}

/** Every routed page and whether it shows without sign-in, the closed ones
 *  first: of two routes that match an address equally well, sign-in wins. */
export function pageAccess(ui: Pick<UiIR, "pages">): { route: string; open: boolean }[] {
  const routed = ui.pages.flatMap((p) =>
    p.route ? [{ route: p.route, open: isPublicPage(p) }] : [],
  );
  return [...routed.filter((r) => !r.open), ...routed.filter((r) => r.open)];
}

/** `gate` as a browser with nobody signed in can evaluate it: nobody passes a
 *  gate that reads `currentUser`.  A gate that does not read it stands. */
export function gateForVisitors(gate: ExprIR): ExprIR {
  if (!exprUsesCurrentUser(gate)) return gate;
  const user = { kind: "ref", name: "currentUser", refKind: "current-user" } as ExprIR;
  const nobody: ExprIR = { kind: "literal", lit: "null", value: "null" };
  return {
    kind: "binary",
    op: "&&",
    left: { kind: "binary", op: "!=", left: user, right: nobody } as ExprIR,
    right: { kind: "paren", inner: gate },
  } as ExprIR;
}
