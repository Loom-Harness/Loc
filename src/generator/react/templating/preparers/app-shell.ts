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
import {
  classifyPage,
  conventionalRoute,
  type PageNameCtx,
  pageSlotKey,
} from "../../../../ir/util/page-kind.js";
import { humanize, plural, snake } from "../../../../util/naming.js";
import { routeSegmentFor } from "../../../../util/storage-names.js";
import { isNavigable, requiresJsField } from "../../../_frontend/menu-emitter.js";
import { jsxNavLabels, withNavLabelTokens } from "../../../_frontend/nav-labels.js";
import {
  jsxChromeAttr as shellChromeAttr,
  jsxChromeText as shellChromeText,
} from "../../../_frontend/shell-chrome.js";
import { pageRef, R, SHELL } from "../../react-symbols.js";
import type { AppShellVM, ImportVM, NavEntryVM, NavSectionVM, RouteVM } from "../view-models.js";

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
/** An aggregate the app shell routes: its name, and whether the ui has its
 *  `New` page. */
/** The sidebar's links to the generated pages: each aggregate's List page, then the
 *  workflows' index and forms, each at the route the page declares. */
export function defaultNavSections(
  aggregates: readonly Pick<AggregateIR, "name">[],
  workflows: readonly { readonly name: string }[],
  uiPages: readonly PageIR[],
  nameCtx: PageNameCtx,
  /** A frozen pack links the generated route whatever the page declares, and the
   *  workflows' index beside any workflow form. */
  live: boolean,
  authUi = false,
  visitors = false,
): NavSectionVM[] {
  const bySlot = new Map<string, PageIR>();
  for (const page of uiPages) {
    const slot = pageSlotKey(classifyPage(page, nameCtx));
    if (slot !== undefined && !bySlot.has(slot) && (!live || isNavigable(page)))
      bySlot.set(slot, page);
  }
  /** The link to the page filling `slot`, or none where no page a menu can open
   *  does.  It inherits the page's gate. */
  const link = (slot: string, label: string, testId: string, exact = false): NavEntryVM[] => {
    const page = bySlot.get(slot);
    if (!page?.route) return [];
    const to = live ? page.route : conventionalRoute(classifyPage(page, nameCtx))!;
    const { requiresJs } = requiresJsField(page, authUi, visitors);
    return [
      {
        to,
        label,
        testId,
        activeArgs: `${JSON.stringify(to)}${exact ? ", { exact: true }" : ""}`,
        ...(requiresJs ? { requiresJs } : {}),
      },
    ];
  };
  return [
    {
      label: "Aggregates",
      entries: aggregates.flatMap(({ name }) =>
        link(`agg:${name}:list`, humanize(plural(name)), `nav-${routeSegmentFor(name)}`),
      ),
    },
    {
      label: "Workflows",
      entries: [
        // Exact-match, so a `/workflows/<slug>` child does not light its parent.
        ...link("workflows-index", "All workflows", "nav-workflows", true),
        ...workflows.flatMap(({ name }) =>
          link(`wf:${name}:form`, humanize(name), `nav-workflow-${snake(name)}`),
        ),
      ],
    },
  ].filter((section) => section.entries.length > 0);
}

export function prepareAppShellVM(
  aggregates: readonly { readonly name: string }[],
  workflows: readonly { readonly name: string }[],
  systemName: string,
  /** The sidebar's sections (`deriveSidebarFromUi`). */
  sidebar: NavSectionVM[],
  /** Explicit pages with non-conventional names emit
   *  at `src/pages/<name-snake>.tsx`.  The caller hands their
   *  import + route shape so App.tsx can import & route them
   *  alongside the conventional aggregate/workflow set.
   *  Routes are appended after the per-aggregate / -workflow
   *  block so React Router matches conventional first. */
  extraRoutes?: ExtraPageRoute[],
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
  /** Conventional slot (`pageSlotKey`) → module specifier of the page the shell
   *  mounts there.  A slot without an entry has no page, or one that is mounted
   *  elsewhere at the route it declares, so the shell neither imports nor routes
   *  it. */
  pageModules: ReadonlyMap<string, string> = new Map(),
  /** Two or more locales ship (the source plus a translated catalog): the header
   *  carries the `LocaleSwitcher`, and the root component subscribes to the
   *  locale store so every `t()` / formatter call beneath it re-renders on a
   *  switch.  False ⇒ neither token is set and the shell is byte-identical. */
  localeSwitchable: boolean = false,
  /** Pages mounted inside an area's `subframe:` layout routes: the route tree is
   *  pre-rendered (`subframeRoutesJsx`), the shell only imports their modules. */
  subframedRoutes: readonly ExtraPageRoute[] = [],
): AppShellVM {
  const imports: ImportVM[] = [];
  /** Routed page components.  Each becomes a `React.lazy(() => import(...))`
   *  binding rather than a static import, so the bundler splits every page
   *  into its own chunk and the initial bundle carries only the shell; the
   *  template wraps each layout's `<Outlet />` in a `Suspense` whose fallback
   *  is the pack's loader.  Every page module default-exports its component,
   *  which is the shape `React.lazy` requires. */
  const lazyPages: ImportVM[] = [];
  const lazyPage = (specifier: string, from: string): void => {
    lazyPages.push({ specifier: pageRef(specifier), from });
  };
  const routes: RouteVM[] = [];
  // App.tsx sits at `src/App.tsx`, so the runtime shim is one hop away.
  if (i18nEnabled) imports.push({ specifier: "{ t }", from: "./i18n" });
  if (localeSwitchable) {
    imports.push({ specifier: "{ LocaleSwitcher, useLocale }", from: "./lib/locale-switcher" });
  }

  const mount = (slot: string, component: string, path: string): void => {
    const module = pageModules.get(slot);
    if (module === undefined) return;
    lazyPage(component, module);
    routes.push({ path, elementJsx: `<${pageRef(component)} />` });
  };

  // An author's page at "/" wins over the generated Home.
  if (!extraRoutes?.some((r) => r.route === "/")) mount("home", "Home", "/");

  for (const { name } of aggregates) {
    const slug = routeSegmentFor(name);
    const cap = upperFirst(name);
    mount(`agg:${name}:list`, `${cap}List`, `/${slug}`);
    mount(`agg:${name}:new`, `${cap}New`, `/${slug}/new`);
    mount(`agg:${name}:detail`, `${cap}Detail`, `/${slug}/:id`);
  }

  mount("workflows-index", "WorkflowsIndex", "/workflows");
  for (const { name } of workflows)
    mount(`wf:${name}:form`, `${upperFirst(name)}WorkflowPage`, `/workflows/${snake(name)}`);

  // Read-only list and detail over a saga's correlation-state rows; one that only
  // events start has them without a form page above.
  for (const { name } of workflows) {
    const base = `/workflows/${snake(name)}/instances`;
    mount(`wf:${name}:instances`, `${upperFirst(name)}InstancesList`, base);
    mount(`wf:${name}:instance-detail`, `${upperFirst(name)}InstanceDetail`, `${base}/:id`);
  }

  // Explicit pages with non-conventional names.
  // Mounted AFTER the conventional set so React Router matches
  // the conventional routes first when a user-supplied custom
  // route happens to start with `/orders` etc.  The preparer
  // doesn't dedupe — caller is responsible for not handing the
  // same component twice.
  for (const extra of extraRoutes ?? []) {
    lazyPage(extra.componentName, extra.importFrom);
    routes.push({
      path: extra.route,
      elementJsx: `<${pageRef(extra.componentName)} />`,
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
    lazyPage(extra.componentName, extra.importFrom);
    outOfShellRoutesVM.push({
      path: extra.route,
      elementJsx: `<${pageRef(extra.componentName)} />`,
    });
  }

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
      elementJsx: `<${pageRef(r.componentName)} />`,
    })),
  }));
  for (const nl of namedLayouts ?? []) {
    for (const route of nl.routes) {
      lazyPage(route.componentName, route.importFrom);
    }
  }
  for (const route of subframedRoutes) lazyPage(route.componentName, route.importFrom);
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
  const finalNavSections = sidebar;
  const navSectionsVM = withNavLabelTokens(
    finalNavSections,
    i18nEnabled ? jsxNavLabels(R.t) : undefined,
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
    localeSwitcherJsx: localeSwitchable ? `<${SHELL.LocaleSwitcher} />` : "",
    useLocaleStatement: localeSwitchable ? `${SHELL.useLocale}();` : "",
    // Pack-chrome: raw source string when i18n is off (byte-identical), else a
    // React text-position `{t("chrome.<name>", "<default>")}` interpolation
    // keyed to `APP_SHELL_CHROME` (M-T1.11).
    notFoundText: shellChromeText("notFound", i18nEnabled, R.t),
    skipToContentText: shellChromeText("skipToContent", i18nEnabled, R.t),
    routeLoadingAria: shellChromeAttr("aria-label", "routeLoading", i18nEnabled, R.t),
    primaryNavAria: shellChromeAttr("aria-label", "primaryNav", i18nEnabled, R.t),
    // The error boundary's heading — TEXT position on shadcn (`<AlertTitle>`),
    // a `title=` prop on mantine's `<Alert>`.  Same key, two tokens.
    errorTitleText: shellChromeText("somethingWentWrong", i18nEnabled, R.t),
    errorTitleAttr: shellChromeAttr("title", "somethingWentWrong", i18nEnabled, R.t),
    // The mobile nav toggle — chakra's "Open menu" vs shadcn's "Toggle
    // navigation"; each pack renders the token for the string it already spelt.
    openMenuAria: shellChromeAttr("aria-label", "openMenu", i18nEnabled, R.t),
    toggleNavAria: shellChromeAttr("aria-label", "toggleNavigation", i18nEnabled, R.t),
    // The recovery link, shared by the error boundary's button and the 404's
    // anchor.  The 404's "← " prefix stays literal in the template.
    backToHomeText: shellChromeText("backToHome", i18nEnabled, R.t),
    reloadText: shellChromeText("reload", i18nEnabled, R.t),
    crashReferenceText: shellChromeText("crashReference", i18nEnabled, R.t),
  };
}
