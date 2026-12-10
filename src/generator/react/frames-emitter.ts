// The `frame:` clauses of a ui, walked into the App shell's layout routes.
//
// The ui's own frame replaces the default shell (`AppShellLayout`), so every
// page without a nearer frame — the scaffolded ones included — renders inside
// it.  An area's frame becomes its own layout route holding that area's pages;
// `frame: none` mounts the area's pages outside every frame.  Which frame wraps
// a page is `frameOfPage` (`src/ir/plan/page-frame.ts`).  An area's
// `subframe:` becomes a layout route nested inside the route of the frame that
// wraps its pages, and a nested area's sub-frame nests inside that one
// (`subframesOfPage`).

import { frameKey, subframeKey } from "../../ir/plan/page-frame.js";
import type { ComponentIR, ExprIR, ParamIR, UiIR } from "../../ir/types/loom-ir.js";
import { upperFirst } from "../../util/naming.js";
import { frameKeyPrefix, subframeKeyPrefix } from "../_frontend/layout-key.js";
import type { LoadedPack } from "../_packs/loader.js";
import { namedArgValue } from "../_walker/shared/args.js";
import { walkSlot } from "./layouts-emitter.js";
import { hostKey, type SubframedRoutes } from "./pages-emitter.js";
import type { ImportVM } from "./templating/view-models.js";

/** One walked frame: its JSX (the `Frame` call, with the routed page in its
 *  main region), its not-found route element, and what the JSX needs. */
export interface WalkedFrame {
  /** `AppShellLayout` for the ui's own frame, `<Area>FrameLayout` otherwise. */
  name: string;
  key: string;
  jsx: string;
  notFoundJsx: string;
  usesNavigate: boolean;
  /** A gated `NavLink` reads the session user the layout binds. */
  usesCurrentUser: boolean;
  imports: Map<string, Set<string>>;
  usedUserComponents: Set<string>;
}

export function walkFrames(
  ui: UiIR,
  pack: LoadedPack,
  topLevelComponents: readonly ComponentIR[],
  i18nEnabled: boolean,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
): WalkedFrame[] {
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  const walked: WalkedFrame[] = [];
  for (const frame of ui.frames ?? []) {
    if (!frame.markup) continue;
    const prefix = i18nEnabled ? frameKeyPrefix(ui, frame) : undefined;
    walked.push(
      walkMarkup(frameKey(frame), frame.markup, pack, userComponents, prefix, "Frame", navGates),
    );
  }
  return walked;
}

/** The ui's `subframe:` clauses, walked: each is a layout component of
 *  `App.tsx`, named `<Area>SubframeLayout`. */
export function walkSubframes(
  ui: UiIR,
  pack: LoadedPack,
  topLevelComponents: readonly ComponentIR[],
  i18nEnabled: boolean,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
): WalkedFrame[] {
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  return (ui.subframes ?? []).map((sub) =>
    walkMarkup(
      subframeKey(sub),
      sub.markup,
      pack,
      userComponents,
      i18nEnabled ? subframeKeyPrefix(ui, sub) : undefined,
      "Subframe",
      navGates,
    ),
  );
}

function walkMarkup(
  key: string,
  markup: ExprIR,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  prefix: string | undefined,
  kind: "Frame" | "Subframe",
  navGates: ReadonlyMap<string, ExprIR>,
): WalkedFrame {
  const body = walkSlot(markup, pack, userComponents, prefix, navGates);
  const notFound = markup.kind === "call" ? namedArgValue(markup, "notFound") : undefined;
  const notFoundSlot = notFound
    ? walkSlot(notFound, pack, userComponents, prefix, navGates)
    : undefined;
  const imports = new Map(body.imports);
  const usedUserComponents = new Set(body.usedUserComponents);
  for (const [from, symbols] of notFoundSlot?.imports ?? []) {
    imports.set(from, new Set([...(imports.get(from) ?? []), ...symbols]));
  }
  for (const name of notFoundSlot?.usedUserComponents ?? []) usedUserComponents.add(name);
  const pascal = key.split("_").map(upperFirst).join("");
  return {
    name: key === "" ? "AppShellLayout" : `${pascal}${kind}Layout`,
    key,
    jsx: body.jsx,
    notFoundJsx: notFoundSlot?.jsx ?? "",
    usesNavigate: body.usesNavigate || (notFoundSlot?.usesNavigate ?? false),
    // The not-found element mounts in `App`, outside the layout that binds the
    // session, so it renders ungated.
    usesCurrentUser: body.usesCurrentUser,
    imports,
    usedUserComponents,
  };
}

/** The App shell's own imports, which a frame's JSX must not import again. */
function shellSymbols(defaultShell: boolean): ReadonlyMap<string, readonly string[]> {
  return new Map<string, readonly string[]>([
    ["@/components/ui/button", ["Button"]],
    ["@/components/ui/alert", ["Alert", "AlertDescription", "AlertTitle"]],
    ["lucide-react", defaultShell ? ["Loader2", "Menu"] : ["Loader2"]],
    ["react", ["React"]],
  ]);
}

/** The import lines App.tsx needs for the frames' JSX: the walker writes them
 *  relative to `src/pages/`, the frames render in `src/App.tsx`. */
export function frameImports(
  frames: readonly WalkedFrame[],
  externComponents: ReadonlySet<string>,
  defaultShell: boolean,
  componentImportSpecifier: (dir: string, name: string, extern: boolean) => string,
): ImportVM[] {
  const merged = new Map<string, Set<string>>();
  const components = new Set<string>();
  for (const f of frames) {
    for (const [from, symbols] of f.imports) {
      merged.set(from, new Set([...(merged.get(from) ?? []), ...symbols]));
    }
    for (const name of f.usedUserComponents) components.add(name);
  }
  const taken = shellSymbols(defaultShell);
  const out: ImportVM[] = [];
  for (const [from, symbols] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
    if (from === "react-router" || from === "react-router-dom") continue;
    if (from === "../i18n") {
      if (symbols.has("tRich")) out.push({ specifier: "{ tRich }", from: "./i18n" });
      continue;
    }
    const left = [...symbols].filter((s) => !(taken.get(from) ?? []).includes(s)).sort();
    if (left.length === 0) continue;
    const fromShell = from.startsWith("../") ? `./${from.slice(3)}` : from;
    out.push({ specifier: `{ ${left.join(", ")} }`, from: fromShell });
  }
  for (const name of [...components].sort()) {
    out.push({
      specifier: name,
      from: componentImportSpecifier("./components/", name, externComponents.has(name)),
    });
  }
  return out;
}

/** The `<Route>` tree of the sub-framed pages that sit in `host`, one layout route
 *  per sub-frame and nested for a chain, at `indent` spaces.  Each line ends in a
 *  newline; empty when no page of the host is sub-framed. */
export function subframeRoutesJsx(
  groups: readonly SubframedRoutes[],
  host: SubframedRoutes["host"],
  indent: number,
): string {
  const mine = groups.filter((g) => hostKey(g.host) === hostKey(host));
  const render = (chains: readonly SubframedRoutes[], depth: number, pad: string): string => {
    let out = "";
    for (const g of chains.filter((c) => c.chain.length === depth)) {
      for (const r of g.routes) {
        out += `${pad}<Route path="${r.route}" element={<${r.componentName} />} />\n`;
      }
    }
    const next = [
      ...new Set(chains.filter((c) => c.chain.length > depth).map((c) => c.chain[depth]!)),
    ];
    for (const key of next) {
      const inner = chains.filter((c) => c.chain.length > depth && c.chain[depth] === key);
      out += `${pad}<Route element={<${subframeLayoutName(key)} />}>\n`;
      out += render(inner, depth + 1, `${pad}  `);
      out += `${pad}</Route>\n`;
    }
    return out;
  };
  return render(mine, 0, " ".repeat(indent));
}

function subframeLayoutName(key: string): string {
  return `${key.split("_").map(upperFirst).join("")}SubframeLayout`;
}
