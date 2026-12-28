// ---------------------------------------------------------------------------
// View-model preparer for App.tsx — the application shell that hosts
// the sidebar navigation, header bar, error boundary, and React
// Router routes.  Produces per-aggregate List/New/Detail page imports
// + matching routes, per-workflow form-page imports + routes, and
// sidebar entries grouped by construct kind.
//
// The preparer's job is to flatten these decisions into typed
// arrays the template iterates.  Layout (AppShell sizing, header
// branding, breakpoint behaviour) lives in the template.
// ---------------------------------------------------------------------------

import type { AggregateIR, PageIR } from "../../../../ir/types/loom-ir.js";
import { humanize, kebabFile, plural, snake } from "../../../../util/naming.js";
import { routeSegmentFor } from "../../../../util/storage-names.js";
import { requiresJsField } from "../../../_frontend/menu-emitter.js";
import { JSX_NAV_LABELS, withNavLabelTokens } from "../../../_frontend/nav-labels.js";
import {
  jsxChromeAttr as shellChromeAttr,
  jsxChromeText as shellChromeText,
} from "../../../_frontend/shell-chrome.js";
import type {
  AppShellVM,
  ImportVM,
  LazyPageVM,
  NavEntryVM,
  NavSectionVM,
  RouteVM,
} from "../view-models.js";

function upperFirst(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** Extra Routes / imports for explicit pages with
 *  non-conventional routes.  Each entry is a flat record because
 *  the AppShell preparer doesn't pull in the page-IR module. */
export interface ExtraPageRoute {
  /** Page name in PascalCase — used as the React-component import
   *  specifier and as the JSX element name in the Route entry. */
  componentName: string;
  /** Module path relative to `src/`, no extension —
   *  e.g. `"./pages/order_console"`. */
  importFrom: string;
  /** Route path verbatim — e.g. `"/customers/:customerId/orders"`. */
  route: string;
}

/** The sidebar this shell renders with no menu input of its own: one section
 *  per construct kind, in aggregate/workflow declaration order.  Exported so
 *  the react generator can hand it to `deriveSidebarFromUi` as the base the
 *  ui's own custom pages MERGE into (M-FT.6) — the preparer keeps calling it
 *  directly for callers that pass no override.
 *
 *  `uiPages` + `authUi` carry the per-entry `requires` gating (M-T3.15-C3): a
 *  scaffolded List page clones the `find all … requires` gate guarding the very
 *  read it makes, so a default entry inherits the gate of the page it links to
 *  and the two sidebar paths cannot disagree about link visibility. */
/** An aggregate the app shell routes: its name, and whether its api serves a
 *  create (the `New` page exists only then). */
export interface AppShellAggregate {
  name: string;
  creatable: boolean;
}

export function defaultNavSections(
  aggregates: readonly Pick<AggregateIR, "name">[],
  workflows: readonly { readonly name: string }[],
  uiPages: readonly PageIR[] = [],
  authUi = false,
  visitors = false,
): NavSectionVM[] {
  /** The `requiresJs` a default nav entry inherits from the page it links to.
   *  Same derivation `navEntryForLink` uses for menu-declared links. */
  const gateForRoute = (route: string): string | undefined => {
    const page = uiPages.find((p) => p.route === route);
    return page ? requiresJsField(page, authUi, visitors).requiresJs : undefined;
  };
  const sections: NavSectionVM[] = [];
  sections.push({
    label: "Aggregates",
    entries: aggregates.map((a) => {
      const slug = routeSegmentFor(a.name);
      const requiresJs = gateForRoute(`/${slug}`);
      const entry: NavEntryVM = {
        to: `/${slug}`,
        label: humanize(plural(a.name)),
        testId: `nav-${slug}`,
        activeArgs: JSON.stringify(`/${slug}`),
        ...(requiresJs ? { requiresJs } : {}),
      };
      return entry;
    }),
  });
  if (workflows.length > 0) {
    const entries: NavEntryVM[] = [];
    // Index link first, exact-match so /workflows/<slug> children
    // don't shadow the parent.
    const indexGate = gateForRoute("/workflows");
    entries.push({
      to: "/workflows",
      label: "All workflows",
      testId: "nav-workflows",
      activeArgs: `"/workflows", { exact: true }`,
      ...(indexGate ? { requiresJs: indexGate } : {}),
    });
    for (const wf of workflows) {
      const slug = snake(wf.name);
      const wfGate = gateForRoute(`/workflows/${slug}`);
      entries.push({
        to: `/workflows/${slug}`,
        label: humanize(wf.name),
        testId: `nav-workflow-${slug}`,
        activeArgs: JSON.stringify(`/workflows/${slug}`),
        ...(wfGate ? { requiresJs: wfGate } : {}),
      });
    }
    sections.push({ label: "Workflows", entries });
  }
  return sections;
}

export function prepareAppShellVM(
  aggregates: readonly AppShellAggregate[],
  workflows: readonly { readonly name: string }[],
  systemName: string,
  /** The caller derives `navSections` (via `deriveSidebarFromUi`) and passes
   *  them here.  When undefined the default hardcoded grouping (Aggregates /
   *  Workflows) is used. */
  sidebarOverride?: NavSectionVM[],
  /** Explicit pages with non-conventional names emit
   *  at `src/pages/<name-snake>.tsx`.  The caller hands their
   *  import + route shape so App.tsx can import & route them
   *  alongside the conventional aggregate/workflow set.
   *  Routes are appended after the per-aggregate / -workflow
   *  block so React Router matches conventional first. */
  extraRoutes?: ExtraPageRoute[],
  /** Whether the ui's scaffold expander produced a synthesised
   *  `Home` page.  When false the import is skipped to avoid a
   *  dangling reference (explicit-page-only uis emit no Home file).
   *  Default true is the safe assumption for callers without a ui. */
  hasScaffoldHome: boolean = true,
  /** Pages under `frame: none` — mounted OUTSIDE the
   *  AppShell chrome as sibling routes to the layout-route.
   *  Imports go into the shared `imports` channel so each component
   *  appears once regardless of which shell branch routes it.
   *  Phoenix LiveView ignores this channel today. */
  outOfShellRoutes?: ExtraPageRoute[],
  /** One entry per area `frame:`, with its markup walked and its route bucket
   *  populated.  The preparer flattens the per-entry routes into `RouteVM[]`
   *  and threads the VM list into `AppShellVM.namedLayouts` for the template
   *  to iterate. */
  namedLayouts?: ReadonlyArray<{
    name: string;
    usesNavigate: boolean;
    /** The frame renders a gated `NavLink`: the wrapper binds `currentUser`. */
    usesCurrentUser?: boolean;
    /** The frame reads a store: the wrapper binds its selectors. */
    storeDecls?: string;
    routes: ExtraPageRoute[];
    /** The area's `frame:` markup. */
    frameJsx?: string;
    /** The route tree of the area's sub-frames, mounted inside the layout route. */
    subframesJsx?: string;
  }>,
  /** Extra imports the frame JSX needs; the preparer appends them to the shared
   *  `imports` list. */
  layoutImports?: ReadonlyArray<{ specifier: string; from: string }>,
  /** Observable workflows (workflow-instance-visibility.md) — those whose
   *  scaffold synthesised read-only instance pages.  Each gets a list route
   *  (`/workflows/<slug>/instances`) + a detail route
   *  (`/workflows/<slug>/instances/:id`).  Distinct from `workflows` (the
   *  form set): an event-triggered-only saga appears here but not there. */
  observableWorkflows: readonly { readonly name: string }[] = [],
  /** Whether a scaffold-synthesised `WorkflowsIndex` page (origin
   *  `workflows-index`) exists.  When false — an explicit workflow page
   *  with no scaffold — the `/workflows` index import+route is skipped to
   *  avoid a dangling `./pages/workflows/index` reference; the per-workflow
   *  pages still mount.  Mirrors `hasScaffoldHome`.  Default true is the
   *  safe assumption for callers without a ui. */
  hasWorkflowsIndex: boolean = true,
  /** Whether the deployable is `auth: ui` — the verified session user is
   *  available client-side.  Surfaced verbatim on the VM as `authUi` so the
   *  App-shell template can bind `currentUser = useSession().user` and wrap
   *  menu links that carry a `requiresJs` gate.  The default hardcoded sidebar
   *  entries are gated too, resolved against `uiPages` by route: a scaffolded
   *  List page CLONES the `find all … requires` gate that guards the very read
   *  it makes, so "scaffold pages have no `requires`" stopped being true and
   *  the default sidebar advertised routes the backend refuses (M-T3.15-C3). */
  authUi: boolean = false,
  /** Whether this UI is i18n-enabled (has authored translatable strings).  When
   *  true the shell's baked-in chrome (404 text, skip link) binds through `t()`
   *  keyed to `APP_SHELL_CHROME`, and the `{ t }` import is added to App.tsx;
   *  when false every chrome token is the raw source string — byte-identical to
   *  the pre-i18n shell (M-T1.11, pack-chrome). */
  i18nEnabled: boolean = false,
  /** Conventional-slot → module specifier, built from the ui's ACTUAL pages
   *  (`buildPageModuleIndex`).  The per-aggregate / per-workflow loops below
   *  reconstructed their imports by convention (`./pages/<plural>/list`) while
   *  the page emitter wrote each file at `page.emitPath` — so a scaffold page
   *  the author re-declared inside an `area { … }` landed at
   *  `src/pages/sales/orders/list.tsx` and this shell went on importing the
   *  scaffolded module: the author's page became a dead file, silently, with
   *  no tsc error.  Consulting the index first makes the router import what
   *  was actually emitted; the conventional string stays as the fallback for
   *  callers with no ui. */
  pageModules: ReadonlyMap<string, string> = new Map(),
  /** The ui's ACTUAL pages, so a DEFAULT (non-menu-derived) sidebar entry can
   *  pick up the `requires` gate of the page it links to.  Resolved by route,
   *  which is what the entry carries.  Empty for callers with no ui — every
   *  entry then stays ungated, byte-identical. */
  uiPages: readonly PageIR[] = [],
  /** Two or more locales ship (the source plus a translated catalog): the header
   *  carries the `LocaleSwitcher`, and the root component subscribes to the
   *  locale store so every `t()` / formatter call beneath it re-renders on a
   *  switch.  False ⇒ neither token is set and the shell is byte-identical. */
  localeSwitchable: boolean = false,
  /** Pages mounted inside an area's `subframe:` layout routes: the route tree is
   *  pre-rendered (`subframeRoutesJsx`), the shell only imports their modules. */
  subframedRoutes: readonly ExtraPageRoute[] = [],
  /** A public page renders in the generated shell, so nobody may be signed in. */
  shellVisitors = false,
  /** Mount a page anew when a parameter of its path changes
   *  (`page-per-path.ts`).  A frozen pack keeps the page mounted. */
  pagesPerPath: boolean = false,
): AppShellVM {
  /** Where the page filling `slot` actually landed, else the conventional
   *  path. */
  const moduleFor = (slot: string, conventional: string): string =>
    pageModules.get(slot) ?? kebabFile(conventional);
  const imports: ImportVM[] = [];
  /** Routed page components.  Each becomes a `React.lazy(() => import(...))`
   *  binding rather than a static import, so the bundler splits every page
   *  into its own chunk and the initial bundle carries only the shell; the
   *  template wraps each layout's `<Outlet />` in a `Suspense` whose fallback
   *  is the pack's loader.  Every page module default-exports its component,
   *  which is the shape `React.lazy` requires. */
  const lazyPages: LazyPageVM[] = [];
  const lazyPage = (specifier: string, from: string, route: string): void => {
    const perPath = pagesPerPath && route.includes("/:");
    lazyPages.push({ specifier, from, ...(perPath ? { perPath } : {}) });
  };
  const routes: RouteVM[] = [];
  // App.tsx sits at `src/App.tsx`, so the runtime shim is one hop away.
  if (i18nEnabled) imports.push({ specifier: "{ t }", from: "./i18n" });
  if (localeSwitchable) {
    imports.push({ specifier: "{ LocaleSwitcher, useLocale }", from: "./lib/locale-switcher" });
  }

  // Home page — generator-synthesised landing, mounted at "/".
  // Skipped when an explicit `page` already claims route "/" (the
  // user's page wins; no synthesised Home file is emitted either,
  // so referencing one here would dangle), OR when the ui declared
  // no scaffold so the scaffold expander never synthesised Home.
  const userHasRootRoute = extraRoutes?.some((r) => r.route === "/") ?? false;
  if (!userHasRootRoute && hasScaffoldHome) {
    lazyPage("Home", moduleFor("home", "./pages/home"), "/");
    routes.push({ path: "/", elementJsx: "<Home />" });
  }

  // Per-aggregate pages.
  for (const agg of aggregates) {
    const slug = routeSegmentFor(agg.name);
    const cap = upperFirst(agg.name);
    // The `New` page (scaffold create form) exists only for an aggregate whose
    // api serves a create — `dropNonConstructibleNewPages` removes it from
    // `ui.pages` on exactly that fact, so no `pages/<slug>/new` file is
    // emitted.  Gate its import + route on the same fact, else App.tsx imports
    // a module that doesn't exist (tsc TS2307).
    const hasNew = agg.creatable;
    const page = (kind: "List" | "New" | "Detail", path: string): void => {
      const file = kind.toLowerCase();
      const from = moduleFor(`agg:${agg.name}:${file}`, `./pages/${slug}/${file}`);
      lazyPage(`${cap}${kind}`, from, path);
      routes.push({ path, elementJsx: `<${cap}${kind} />` });
    };
    page("List", `/${slug}`);
    if (hasNew) page("New", `/${slug}/new`);
    page("Detail", `/${slug}/:id`);
  }

  // Per-workflow pages — index (only when the scaffold synthesised one)
  // + per-workflow form.
  if (workflows.length > 0) {
    if (hasWorkflowsIndex) {
      lazyPage(
        "WorkflowsIndex",
        moduleFor("workflows-index", "./pages/workflows/index"),
        "/workflows",
      );
      routes.push({ path: "/workflows", elementJsx: "<WorkflowsIndex />" });
    }
    for (const wf of workflows) {
      const slug = snake(wf.name);
      const cap = `${upperFirst(wf.name)}WorkflowPage`;
      const path = `/workflows/${slug}`;
      lazyPage(cap, moduleFor(`wf:${wf.name}:form`, `./pages/workflows/${slug}`), path);
      routes.push({ path, elementJsx: `<${cap} />` });
    }
  }

  // Per-observable-workflow instance pages (workflow-instance-visibility.md):
  // read-only list + detail over a saga's correlation-state rows.  Default
  // imports (local name = component) keep the page-name → module mapping; an
  // event-triggered-only saga is routed here even with no form page above.
  for (const wf of observableWorkflows) {
    const slug = snake(wf.name);
    const cap = upperFirst(wf.name);
    lazyPage(
      `${cap}InstancesList`,
      moduleFor(`wf:${wf.name}:instances`, `./pages/workflows/${slug}/instances`),
      `/workflows/${slug}/instances`,
    );
    lazyPage(
      `${cap}InstanceDetail`,
      moduleFor(`wf:${wf.name}:instance-detail`, `./pages/workflows/${slug}/instance_detail`),
      `/workflows/${slug}/instances/:id`,
    );
    routes.push({ path: `/workflows/${slug}/instances`, elementJsx: `<${cap}InstancesList />` });
    routes.push({
      path: `/workflows/${slug}/instances/:id`,
      elementJsx: `<${cap}InstanceDetail />`,
    });
  }

  // Explicit pages with non-conventional names.
  // Mounted AFTER the conventional set so React Router matches
  // the conventional routes first when a user-supplied custom
  // route happens to start with `/orders` etc.  The preparer
  // doesn't dedupe — caller is responsible for not handing the
  // same component twice.
  for (const extra of extraRoutes ?? []) {
    lazyPage(extra.componentName, extra.importFrom, extra.route);
    routes.push({
      path: extra.route,
      elementJsx: `<${extra.componentName} />`,
    });
  }

  // Pages under `frame: none` — same import shape as the in-shell
  // extras, routed via a separate channel that the template emits
  // OUTSIDE the AppShell layout-route.  Imports live in the
  // shared list so each component module is imported exactly
  // once even if a future extension routes a single page through
  // both channels.
  const outOfShellRoutesVM: RouteVM[] = [];
  for (const extra of outOfShellRoutes ?? []) {
    lazyPage(extra.componentName, extra.importFrom, extra.route);
    outOfShellRoutesVM.push({
      path: extra.route,
      elementJsx: `<${extra.componentName} />`,
    });
  }

  // Sidebar nav sections.  Each construct kind contributes at most
  // one section, omitted entirely when its entry list is empty.
  const navSections = defaultNavSections(aggregates, workflows, uiPages, authUi, shellVisitors);

  // Flatten the pre-walked area-frame VMs into the AppShellVM channel + extend
  // the import list.  Routes inside an area frame are routed via
  // `<Route element={<NameLayout />}> <Route .../>… </Route>` in the template;
  // the page-component imports for those routes are appended to the shared
  // `imports` list (so e.g. `<Home />` resolves regardless of which channel
  // routes it).
  const namedLayoutsVM = (namedLayouts ?? []).map((nl) => ({
    name: nl.name,
    usesNavigate: nl.usesNavigate,
    usesCurrentUser: nl.usesCurrentUser,
    storeDecls: nl.storeDecls ?? "",
    frameJsx: nl.frameJsx,
    subframesJsx: nl.subframesJsx ?? "",
    routes: nl.routes.map((r) => ({
      path: r.route,
      elementJsx: `<${r.componentName} />`,
    })),
  }));
  for (const nl of namedLayouts ?? []) {
    for (const route of nl.routes) {
      lazyPage(route.componentName, route.importFrom, route.route);
    }
  }
  for (const route of subframedRoutes) lazyPage(route.componentName, route.importFrom, route.route);
  // A frame slot may render what the shell already imports (`LocaleSwitcher`
  // in a banner): one binding, one import.
  const names = (specifier: string): string[] =>
    specifier
      .replace(/[{}]/g, "")
      .split(",")
      .map((n) => n.trim());
  for (const imp of layoutImports ?? []) {
    const bound = new Set(
      imports.filter((i) => i.from === imp.from).flatMap((i) => names(i.specifier)),
    );
    if (!names(imp.specifier).every((n) => bound.has(n))) imports.push(imp);
  }

  // Nav labels carry their catalog key from the menu emitter; `withNavLabelTokens`
  // turns each into the JSX-spelled token the app-shell splices (`{t(key, def)}`
  // in text position, `label={t(key, def)}` as an attribute).  With i18n off —
  // and for the DEFAULT aggregate/workflow sidebar, whose labels the emitter
  // derives and no translator ever sees — the token is the Handlebars-escaped
  // raw string, i.e. byte-identical to the `{{label}}` it replaces (A13b).
  const finalNavSections = sidebarOverride ?? navSections;
  const navSectionsVM = withNavLabelTokens(
    finalNavSections,
    i18nEnabled ? JSX_NAV_LABELS : undefined,
  ).map((section) => {
    // A heading over links that are ALL gated renders only while one gate
    // passes; a section with any ungated or external link always shows it.
    const gates = section.entries.map((e) => (e.external ? undefined : e.requiresJs));
    const allGated = gates.length > 0 && gates.every((g): g is string => !!g);
    return allGated
      ? {
          ...section,
          headingGateJs: [...new Set(gates as string[])].map((g) => `(${g})`).join(" || "),
        }
      : section;
  });
  // The App-shell binds the session user only when at least one nav entry is
  // actually gated — binding it under bare `authUi` (with no gated link) would
  // leave `currentUser` + the `useSession` import unused, which the generated
  // project's Biome config rejects as an error.
  const navUsesSession = finalNavSections.some((s) => s.entries.some((e) => !!e.requiresJs));

  // An app with no page of its own at "/" opens on the first page its menu links.
  const paths = [
    ...routes,
    ...outOfShellRoutesVM,
    ...namedLayoutsVM.flatMap((nl) => nl.routes),
    ...subframedRoutes.map((r) => ({ path: r.route })),
  ].map((r) => r.path);
  const fixed = (path: string): boolean => paths.includes(path) && !path.includes(":");
  const startPath = paths.includes("/")
    ? undefined
    : [
        ...finalNavSections.flatMap((s) => s.entries).flatMap((e) => (e.external ? [] : [e.to])),
        ...paths,
      ].find(fixed);

  return {
    startPath,
    systemNameHuman: humanize(systemName),
    imports,
    lazyPages,
    importsPagePerPath: lazyPages.some((p) => p.perPath),
    routes,
    outOfShellRoutes: outOfShellRoutesVM,
    namedLayouts: namedLayoutsVM,
    hasNamedLayouts: namedLayoutsVM.length > 0,
    anyLayoutUsesNavigate: namedLayoutsVM.some((nl) => nl.usesNavigate),
    navSections: navSectionsVM,
    authUi,
    navUsesSession,
    // The header's language picker, and the root's subscription to the locale
    // store (a hook call must sit in a component body, so the template splices
    // it as the first statement of `App`).
    localeSwitcherJsx: localeSwitchable ? "<LocaleSwitcher />" : "",
    useLocaleStatement: localeSwitchable ? "useLocale();" : "",
    // Pack-chrome: raw source string when i18n is off (byte-identical), else a
    // React text-position `{t("chrome.<name>", "<default>")}` interpolation
    // keyed to `APP_SHELL_CHROME` (M-T1.11).
    notFoundText: shellChromeText("notFound", i18nEnabled),
    skipToContentText: shellChromeText("skipToContent", i18nEnabled),
    routeLoadingAria: shellChromeAttr("aria-label", "routeLoading", i18nEnabled),
    primaryNavAria: shellChromeAttr("aria-label", "primaryNav", i18nEnabled),
    // The error boundary's heading — TEXT position on shadcn (`<AlertTitle>`),
    // a `title=` prop on mantine's `<Alert>`.  Same key, two tokens.
    errorTitleText: shellChromeText("somethingWentWrong", i18nEnabled),
    errorTitleAttr: shellChromeAttr("title", "somethingWentWrong", i18nEnabled),
    // The mobile nav toggle — chakra's "Open menu" vs shadcn's "Toggle
    // navigation"; each pack renders the token for the string it already spelt.
    openMenuAria: shellChromeAttr("aria-label", "openMenu", i18nEnabled),
    toggleNavAria: shellChromeAttr("aria-label", "toggleNavigation", i18nEnabled),
    // The recovery link, shared by the error boundary's button and the 404's
    // anchor.  The 404's "← " prefix stays literal in the template.
    backToHomeText: shellChromeText("backToHome", i18nEnabled),
    reloadText: shellChromeText("reload", i18nEnabled),
    crashReferenceText: shellChromeText("crashReference", i18nEnabled),
  };
}
