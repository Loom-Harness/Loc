// step 2 — walk each declared `layout <Name> { … }`
// SystemMember's slot expressions into TSX so the AppShell preparer
// can emit a `<Name>Layout` wrapper component per layout.
//
// Layouts are static wrappers: no params, no state, no API calls,
// no react-query hooks.  The walker handles all of that with empty
// defaults; what comes back is a slot of pure JSX + the set of
// pack imports the JSX needs.  The preparer wires those imports
// into the App.tsx shell's import list (deduped).

import type { ComponentIR, ExprIR, LayoutIR, ParamIR, UiIR } from "../../ir/types/loom-ir.js";
import { componentImportSpecifier, externComponentNamesOf } from "../_frontend/extern-shim.js";
import { layoutKeyPrefix } from "../_frontend/layout-key.js";
import type { LoadedPack } from "../_packs/loader.js";
import { walkBodyToTsx } from "./body-walker.js";
import type { ExtraPageRoute } from "./templating/preparers/app-shell.js";
import type { ImportVM } from "./templating/view-models.js";

interface WalkedSlot {
  jsx: string;
  imports: Map<string, Set<string>>;
  usesNavigate: boolean;
  usesRouterLink: boolean;
  /** A gated `NavLink` reads the session user the host must bind. */
  usesCurrentUser: boolean;
  usedUserComponents: Set<string>;
}

export function walkSlot(
  body: NonNullable<LayoutIR["header"]>,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  i18nPrefix: string | undefined,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
): WalkedSlot {
  const { tsx, imports, usesNavigate, usesRouterLink, usesCurrentUser, usedUserComponents } =
    walkBodyToTsx(
      body,
      pack,
      new Set(),
      new Set(),
      userComponents,
      [],
      new Map(),
      undefined,
      new Map(),
      new Map(),
      new Map(),
      new Set(),
      new Set(),
      false,
      i18nPrefix,
      navGates,
    );
  return { jsx: tsx, imports, usesNavigate, usesRouterLink, usesCurrentUser, usedUserComponents };
}

/** Pre-walked named layout — slots rendered to JSX, routes bucket
 *  populated.  The AppShell preparer flattens `ExtraPageRoute[]`
 *  into the final `RouteVM[]` shape the template iterates. */
export interface PreparedNamedLayout {
  name: string;
  hasHeader: boolean;
  headerJsx: string;
  hasSidebar: boolean;
  sidebarJsx: string;
  hasFooter: boolean;
  footerJsx: string;
  /** Any slot uses `Button { to: ... }` (or another walker primitive
   *  that lowers to a programmatic `navigate(...)` call).  Template
   *  declares `const navigate = useNavigate()` at the top of the
   *  wrapper function when set. */
  usesNavigate: boolean;
  /** Any slot uses `Anchor { to: ... }` (a `<RouterLink>` wrapper).
   *  `RouterLink` is already imported by the AppShell shell so this
   *  flag is informational today; reserved for packs whose shell
   *  doesn't pre-import it. */
  usesRouterLink: boolean;
  /** Any slot renders a gated `NavLink`; the wrapper binds `currentUser`. */
  usesCurrentUser: boolean;
  routes: ExtraPageRoute[];
}

/** For every named layout actually referenced by a page in this ui,
 *  pre-walk its slot expressions and bucket the routes that opted
 *  into it.  Returns `[]` when the ui has no layouts in scope.
 *
 *  `topLevelComponents` carries the workspace-wide bare-`ModelMember`
 *  components from `LoomModel.components` so a layout slot like
 *  `header: Logo { }` resolves the same shared name a page body can —
 *  ui-scope entries override on collision (matching the precedence
 *  in `pages-emitter.ts`). */
export function prepareNamedLayouts(
  ui: UiIR,
  layouts: readonly LayoutIR[],
  pack: LoadedPack,
  routesByLayout: ReadonlyMap<string, ExtraPageRoute[]>,
  topLevelComponents: readonly ComponentIR[] = [],
  i18nEnabled = false,
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
): { namedLayouts: PreparedNamedLayout[]; extraImports: ImportVM[] } {
  if (layouts.length === 0) return { namedLayouts: [], extraImports: [] };
  const referenced = new Set<string>();
  for (const page of ui.pages) {
    if (page.layout?.kind === "named") referenced.add(page.layout.ref);
  }
  // Build the per-emit `userComponents` map the same way the page
  // emitter does: top-level seeds first, ui-scope overrides on
  // collision.  Layout-slot walks consult it identically.
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of topLevelComponents) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);
  const externComponents = externComponentNamesOf(topLevelComponents, ui.components);
  const namedLayouts: PreparedNamedLayout[] = [];
  const aggregatedImports = new Map<string, Set<string>>();
  const aggregatedUserComponents = new Set<string>();
  for (const layout of layouts) {
    if (!referenced.has(layout.name)) continue;
    const prefix = i18nEnabled ? layoutKeyPrefix(ui, layout) : undefined;
    const header = layout.header
      ? walkSlot(layout.header, pack, userComponents, prefix, navGates)
      : undefined;
    const sidebar = layout.sidebar
      ? walkSlot(layout.sidebar, pack, userComponents, prefix, navGates)
      : undefined;
    const footer = layout.footer
      ? walkSlot(layout.footer, pack, userComponents, prefix, navGates)
      : undefined;
    let usesNavigate = false;
    let usesRouterLink = false;
    let usesCurrentUser = false;
    for (const slot of [header, sidebar, footer]) {
      if (!slot) continue;
      for (const [from, symbols] of slot.imports) {
        const existing = aggregatedImports.get(from) ?? new Set<string>();
        for (const sym of symbols) existing.add(sym);
        aggregatedImports.set(from, existing);
      }
      for (const name of slot.usedUserComponents) aggregatedUserComponents.add(name);
      usesNavigate ||= slot.usesNavigate;
      usesRouterLink ||= slot.usesRouterLink;
      usesCurrentUser ||= slot.usesCurrentUser;
    }
    namedLayouts.push({
      name: layout.name,
      hasHeader: header !== undefined,
      headerJsx: header?.jsx ?? "",
      hasSidebar: sidebar !== undefined,
      sidebarJsx: sidebar?.jsx ?? "",
      hasFooter: footer !== undefined,
      footerJsx: footer?.jsx ?? "",
      usesNavigate,
      usesRouterLink,
      usesCurrentUser,
      routes: routesByLayout.get(layout.name) ?? [],
    });
  }
  // The shell template renders each entry as `import {{specifier}}
  // from "{{from}}"` (default-import syntax for page components).
  // Mantine primitives like `Title` / `Text` / `Stack` are already
  // destructured from `@mantine/core` at the top of the shell file,
  // so threading them again would emit duplicate (and worse,
  // default-vs-named-shape) imports.  Skip pack-bundled origins.
  // Pack-specific origins follow the same logic (the per-pack
  // AppShell template already imports its core primitives).
  const PACK_INTRINSIC_ORIGINS = new Set([
    "@mantine/core",
    "@mantine/hooks",
    "@chakra-ui/react",
    "@mui/material",
    "react",
    "react-router",
    "react-router-dom",
  ]);
  const extraImports: ImportVM[] = [];
  for (const [from, symbols] of aggregatedImports) {
    // The shell already imports `t` from the runtime beside App.tsx; only the
    // rich-text twin is added here.
    if (from === "../i18n") {
      if (symbols.has("tRich")) extraImports.push({ specifier: "{ tRich }", from: "./i18n" });
      continue;
    }
    if (PACK_INTRINSIC_ORIGINS.has(from)) continue;
    if (from.startsWith("@/components/ui/")) continue; // shadcn
    // The walker's imports are named, written relative to a page under
    // `src/pages/`; the layout renders in `src/App.tsx`, one directory up.
    const fromShell = from.startsWith("../") ? `./${from.slice(3)}` : from;
    extraImports.push({ specifier: `{ ${[...symbols].sort().join(", ")} }`, from: fromShell });
  }
  // User-defined components invoked from a layout slot — emit one
  // default-import line per component name.  App.tsx (the layout
  // wrapper's home) sits at `src/App.tsx`, so its components directory is
  // `./components/`; an extern component resolves to its shim there.  Sort
  // for deterministic output.
  for (const name of [...aggregatedUserComponents].sort()) {
    extraImports.push({
      specifier: name,
      from: componentImportSpecifier("./components/", name, externComponents.has(name)),
    });
  }
  return { namedLayouts, extraImports };
}
