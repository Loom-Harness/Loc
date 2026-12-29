// ---------------------------------------------------------------------------
// Render orchestrator for the template-pack rendering layer.
//
// Page emission routes through `body-walker.ts` (the shared markup walker);
// the previous archetype-based renderers were removed.  This module
// owns the project-shell and theme/app-shell renderers that sit
// alongside the body walker:
//
//   - `renderShellFile`  — pack helper for project-shell files
//                          (api/client.ts, api/config.ts,
//                          src/lib/format.tsx, package.json,
//                          tsconfig.json, vite.config.ts).
//   - `renderTheme`      — `src/theme.ts` from the theme block.
//   - `renderAppShell`   — `src/App.tsx`.
//   - `renderMain`       — `src/main.tsx`.
//   - `renderFormField`  — drives the per-field input templates
//                          (`field-input-*.hbs`); used by the
//                          walker's `CreateForm(of: <Agg>)` emission.
// ---------------------------------------------------------------------------

import type { BoundedContextIR, PageIR, ThemeIR } from "../../../ir/types/loom-ir.js";
import { sessionTexts } from "../../_frontend/auth-ui.js";
import { finalizeFrontendModule } from "../../_frontend/ts-frontend-symbols.js";
import { spellMarkers } from "../../_imports/symbol.js";
import type { LoadedPack } from "../../_packs/loader.js";
import { isBuiltinFrozenPack } from "../../_packs/pack-defects.js";
import { ROUTER_PACKAGE } from "../../_packs/stack-runtime.js";
import { currentUserBinding } from "../public-pages.js";
import { importLineOf, importSlotOf, placeNavigate, R, SHELL } from "../react-symbols.js";
import { placeShellNames } from "../walker/shadowing.js";
import { prepareAppShellVM } from "./preparers/app-shell.js";
import { prepareThemeVM } from "./preparers/theme.js";

// renderFormField moved to src/generator/_walker/render-form-field.ts
// (shared by the walker's form primitives across frontends); re-export
// preserves this module's original surface.
export { renderFormField } from "../../_walker/render-form-field.js";

/** Render any pack-level "shell file" (project scaffolding outside
 *  the page-emission path).  Pack manifest's `emits` map names the
 *  template; `context` is passed verbatim to Handlebars. */
export function renderShellFile(name: string, context: unknown, pack: LoadedPack): string {
  return pack.render(name, context);
}

/** Render `src/theme.ts` from the system's theme block (or
 *  defaults when undefined). */
export function renderTheme(t: ThemeIR | undefined, pack: LoadedPack): string {
  return pack.render("theme", prepareThemeVM(t));
}

/** One layout's `currentUser` line and the hook it calls; neither when the
 *  layout reads no session. */
interface SessionBinding {
  readonly hook: string | undefined;
  readonly line: string;
}

/** Render `src/App.tsx` — routing + provider chain + sidebar. */
export function renderAppShell(
  aggs: readonly import("./preparers/app-shell.js").AppShellAggregate[],
  workflows: readonly { readonly name: string }[],
  systemName: string,
  sidebarOverride: import("./view-models.js").NavSectionVM[] | undefined,
  extraRoutes: import("./preparers/app-shell.js").ExtraPageRoute[] | undefined,
  pack: LoadedPack,
  hasScaffoldHome: boolean = true,
  outOfShellRoutes: import("./preparers/app-shell.js").ExtraPageRoute[] | undefined = undefined,
  /** One entry per area `frame:` (walked markup + route bucket), and the
   *  deduped pack imports that markup needs. */
  namedLayouts:
    | ReadonlyArray<{
        name: string;
        usesNavigate: boolean;
        /** The frame renders a gated `NavLink`: the wrapper binds `currentUser`. */
        usesCurrentUser?: boolean;
        /** The frame wraps a public page. */
        visitors?: boolean;
        storeDecls?: string;
        routes: import("./preparers/app-shell.js").ExtraPageRoute[];
        frameJsx?: string;
        subframesJsx?: string;
      }>
    | undefined = undefined,
  layoutImports: ReadonlyArray<{ specifier: string; from: string }> | undefined = undefined,
  /** Observable workflows (workflow-instance-visibility.md) — get read-only
   *  instance list/detail routes. */
  observableWorkflows: readonly { readonly name: string }[] = [],
  /** True when the ui declares `on <channel>.<Event>` live-event handlers
   *  and the realtime wire exists — App imports and mounts the renderless
   *  `<RealtimeHandlers />` component (channels.md Part I). */
  hasRealtimeHandlers = false,
  /** Whether a scaffold-synthesised `WorkflowsIndex` page
   *  exists — gates the `/workflows` index import+route so an
   *  explicit (non-scaffold) workflow page doesn't dangle against a
   *  missing index module.  Mirrors `hasScaffoldHome`. */
  hasWorkflowsIndex: boolean = true,
  /** Whether this deployable is `auth: ui` (verified session claims
   *  available client-side).  Gates the menu-link `requires` hiding in the
   *  App-shell template — the `useSession`/`currentUser` binding + per-link
   *  `{requiresJs}` wrap are emitted only when true, so non-auth output stays
   *  byte-identical. */
  authUi = false,
  /** Whether this UI is i18n-enabled — threads to the shell chrome tokens +
   *  the `{ t }` import (M-T1.11, pack-chrome). */
  i18nEnabled = false,
  /** Conventional-slot → emitted module specifier for this ui's pages
   *  (`buildPageModuleIndex`).  Lets the shell import where each scaffold page
   *  ACTUALLY landed instead of reconstructing the path by convention. */
  pageModules: ReadonlyMap<string, string> = new Map(),
  /** The ui's pages, so a DEFAULT sidebar entry inherits the `requires` gate of
   *  the page it links to (M-T3.15-C3). */
  uiPages: readonly PageIR[] = [],
  /** Two or more locales ship — the shell header mounts the `LocaleSwitcher`
   *  and the root re-renders on a locale switch. */
  localeSwitchable = false,
  /** The ui's own `frame:`, walked: it replaces the default shell. */
  uiFrame:
    | {
        jsx: string;
        notFoundJsx: string;
        usesNavigate: boolean;
        usesCurrentUser: boolean;
        visitors: boolean;
        storeDecls: string;
      }
    | undefined = undefined,
  /** The ui's `subframe:` layouts and the route trees mounted inside the default
   *  shell / the ui's frame and outside every frame. */
  subframes:
    | {
        layouts: ReadonlyArray<{
          name: string;
          key: string;
          jsx: string;
          usesNavigate: boolean;
          usesCurrentUser: boolean;
          visitors: boolean;
          storeDecls: string;
        }>;
        routes: ReadonlyArray<import("./preparers/app-shell.js").ExtraPageRoute>;
        shellRoutesJsx: string;
        outOfShellRoutesJsx: string;
      }
    | undefined = undefined,
  /** The ui places a tenant switcher: the root re-renders when the tab's tenant
   *  changes, so the links that carry it follow. */
  tenantSwitchable = false,
  /** Set on a ui with public pages; `shell` when one of them renders in the
   *  generated shell. */
  publicPages: { shell: boolean; liveVisitors: boolean } | undefined = undefined,
  /** The user components whose module is written by hand. */
  externs: ReadonlySet<string> = new Set(),
): string {
  const shellVisitors = uiFrame === undefined && (publicPages?.shell ?? false);
  const vm = prepareAppShellVM(
    aggs,
    workflows,
    systemName,
    sidebarOverride,
    extraRoutes,
    hasScaffoldHome,
    outOfShellRoutes,
    namedLayouts,
    layoutImports,
    observableWorkflows,
    hasWorkflowsIndex,
    authUi,
    i18nEnabled,
    pageModules,
    uiPages,
    localeSwitchable,
    subframes?.routes ?? [],
    shellVisitors,
  );
  // Each layout binds `currentUser` when its markup reads it.  The generated
  // shell under a public page always does: it offers Sign in or Sign out.
  const bind = (reads: boolean | undefined, visitors: boolean | undefined): SessionBinding =>
    reads ? currentUserBinding(visitors ?? false) : { hook: undefined, line: "" };
  const shellSession = bind(vm.navUsesSession || shellVisitors, shellVisitors);
  const uiFrameSession = bind(uiFrame?.usesCurrentUser, uiFrame?.visitors);
  const areaSessions = (namedLayouts ?? []).map((l) => bind(l.usesCurrentUser, l.visitors));
  const subframeSessions = (subframes?.layouts ?? []).map((l) =>
    bind(l.usesCurrentUser, l.visitors),
  );
  // Live events ride the session.  Where visitors have a stream too it opens
  // for either, and anew when the session changes; else a visitor opens none.
  const realtimePerSession = hasRealtimeHandlers && publicPages !== undefined;
  const realtimeSignedInOnly = realtimePerSession && !publicPages.liveVisitors;
  const sessionHooks = [
    shellSession,
    uiFrameSession,
    ...areaSessions,
    ...subframeSessions,
    ...(realtimePerSession ? [currentUserBinding(true)] : []),
  ].flatMap((s) => s.hook ?? []);
  const imports = tenantSwitchable
    ? [...vm.imports, { specifier: "{ useTenantChoice }", from: "./lib/tenant" }]
    : vm.imports;
  const app = pack.render("app-shell", {
    hasRealtimeHandlers,
    // `page-per-path.ts`; a frozen pack keeps a page mounted across records.
    pagesPerPath: !isBuiltinFrozenPack(pack.manifest?.name),
    ...vm,
    imports,
    ...(tenantSwitchable
      ? {
          useLocaleStatement: [vm.useLocaleStatement, `${SHELL.useTenantChoice}();`]
            .filter(Boolean)
            .join("\n  "),
        }
      : {}),
    importLines: imports
      .map((i) => `${pack.references ? importSlotOf(i) : importLineOf(i)}\n`)
      .join(""),
    // The ui's frame, flattened so the template reads defined values only.
    // App.tsx imports `RouterLink` under a frame only when something renders
    // one: the default not-found page, or a link in the frames' markup.
    hasUiFrame: uiFrame !== undefined,
    uiFrameJsx: uiFrame?.jsx ?? "",
    uiFrameNotFoundJsx: uiFrame?.notFoundJsx ?? "",
    uiFrameUsesNavigate: uiFrame?.usesNavigate ?? false,
    uiFrameUsesSession: uiFrame?.usesCurrentUser ?? false,
    uiFrameSessionLine: uiFrameSession.line,
    shellSessionLine: shellSession.line,
    shellVisitors,
    signInText: sessionTexts(i18nEnabled, (call) => `{${call}}`, R.t).signIn,
    realtimePerSession,
    realtimeSignedInOnly,
    namedLayouts: vm.namedLayouts.map((l, i) => ({ ...l, sessionLine: areaSessions[i]!.line })),
    uiFrameStoreDecls: uiFrame?.storeDecls ?? "",
    // Each session hook is imported once, for whichever of the sidebar, the ui
    // frame and the layouts binds the session user.
    importsUseSession: sessionHooks.length > 0,
    sessionHooks: [...new Set(sessionHooks)].sort().join(", "),
    subframeLayouts: (subframes?.layouts ?? []).map((l, i) => ({
      ...l,
      sessionLine: subframeSessions[i]!.line,
    })),
    shellSubframesJsx: subframes?.shellRoutesJsx ?? "",
    outOfShellSubframesJsx: subframes?.outOfShellRoutesJsx ?? "",
    uiFrameUsesRouterLink:
      uiFrame !== undefined &&
      (!uiFrame.notFoundJsx ||
        [
          uiFrame.jsx,
          uiFrame.notFoundJsx,
          ...(namedLayouts ?? []).map((l) => l.frameJsx ?? ""),
          ...(subframes?.layouts ?? []).map((l) => l.jsx),
        ].some((j) => spellMarkers(j).includes("<RouterLink"))),
    anyLayoutUsesNavigate:
      vm.anyLayoutUsesNavigate ||
      (uiFrame?.usesNavigate ?? false) ||
      (subframes?.layouts ?? []).some((l) => l.usesNavigate),
    routerPackage: ROUTER_PACKAGE,
  });
  const code = placeShellNames(placeNavigate(app, "navigate"), externs, !pack.references);
  return finalizeFrontendModule(code, "src/App.tsx");
}

/** Render `src/main.tsx` — provider chain + React-Query client.
 *  `basename` bakes the router basename fallback for sub-path hosts
 *  (Phoenix `/app`); omitted → the runtime `__APP_BASENAME__` hook
 *  still falls back to `undefined` (root), byte-identical. */
export function renderMain(
  pack: LoadedPack,
  basename?: string,
  authUi = false,
  routeReads = false,
  i18nEnabled = false,
): string {
  const main = pack.render("main", {
    routerPackage: ROUTER_PACKAGE,
    basename,
    authUi,
    routeReads,
    i18nEnabled,
  });
  return finalizeFrontendModule(main, "src/main.tsx");
}

// BoundedContextIR is re-exported below for callers that import it via this
// module; render.ts itself does not use it.
export type { BoundedContextIR };
