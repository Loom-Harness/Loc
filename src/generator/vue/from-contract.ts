import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import type { FrontendHost } from "../../ir/contract/host.js";
import type { ComponentIR, PageIR, ParamIR, UiIR } from "../../ir/types/loom-ir.js";
import { uiUsesMoney } from "../../ir/types/loom-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import { uiUsesChart } from "../../ir/util/chart.js";
import { uiUsesCodeBlock } from "../../ir/util/code-block.js";
import { classifyPage, type PageNameCtx, pageConstructId } from "../../ir/util/page-kind.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { emissionSink } from "../../util/emission-sink.js";
import { humanize, plural, snake } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import {
  e2ePackageName,
  projectPackageName,
  systemNamespace,
} from "../../util/system-namespace.js";
import { contractAggregate, frontendAggregatesOfContract } from "../_frontend/aggregate-model.js";
import { buildApiModule } from "../_frontend/api-module.js";
import { AUTH_SESSION_TS, AUTH_USE_SESSION_VUE, authGateVue } from "../_frontend/auth-ui.js";
import { HIGHLIGHT_MODULE_VITE_TS } from "../_frontend/code-highlight.js";
import {
  type AggregateNames,
  valueObjectIndexOfContract,
} from "../_frontend/component-prop-type.js";
import {
  clientAggregates,
  clientFinds,
  clientProjections,
  clientWorkflows,
  contractUiOf,
  servesHistory,
} from "../_frontend/contract.js";
import {
  E2E_TSCONFIG_JSON,
  e2eHarnessFiles,
  e2ePackageJson,
  e2eSignsIn,
} from "../_frontend/e2e-harness.js";
import {
  ERROR_CODE_HELPERS_TS,
  errorCodeTBinding,
  submitFailureTs,
} from "../_frontend/error-codes.js";
import {
  buildExternFunctionShim,
  buildExternFunctionSignature,
} from "../_frontend/extern-functions.js";
import {
  externComponentPropsPath,
  externComponentShimPath,
  externFunctionShimPath,
  externFunctionSignaturePath,
} from "../_frontend/extern-shim.js";
import { formTextModuleTs } from "../_frontend/form-text-runtime.js";
import { renderGateExpr } from "../_frontend/gate-expr.js";
// The i18n translation runtime (M-T1.11) is framework-AGNOSTIC — `t(key,
// default, values?)` over `./locales/en.json` with `{name}` substitution — so
// the Vue generator reuses the React module verbatim (same sharing pattern as
// the page objects / emit-templates above; a candidate for a later `_frontend/`
// move alongside them).
import {
  renderI18nModule,
  renderLocaleCatalog,
  renderTranslatedCatalogs,
  type TranslationCatalogs,
} from "../_frontend/i18n-runtime.js";
import { LIB_SCHEMAS_PROV_TS, PROV_LINEAGE_SCHEMA_BLOCK } from "../_frontend/lib-schemas.js";
import { localeDir } from "../_frontend/locale-meta.js";
import { uiUsesLocaleSwitcher } from "../_frontend/locale-switcher-use.js";
import {
  deriveSidebarFromUi,
  type NavEntryVM,
  type NavSectionVM,
  navPageNameFallbacks,
} from "../_frontend/menu-emitter.js";
import { MONEY_TEXT_SOURCE } from "../_frontend/money-format.js";
import { MONEY_SCHEMA_TS } from "../_frontend/money-schema.js";
import { VUE_NAV_LABELS, withNavLabelTokens } from "../_frontend/nav-labels.js";
import { pageEmitPath } from "../_frontend/page-identity.js";
import { pageNamesOfContract } from "../_frontend/page-names.js";
import { emitPageObjectsForUi } from "../_frontend/page-objects-emit.js";
import { buildProjectionsApiModule } from "../_frontend/projections-module.js";
import { renderRealtimeClient } from "../_frontend/realtime.js";
import { REFUSAL_TOAST_PATH, refusalToastTs } from "../_frontend/refusal-toast.js";
import {
  vueChromeAttr as shellChromeAttr,
  vueChromeText as shellChromeText,
} from "../_frontend/shell-chrome.js";
import { buildTableSortHelper } from "../_frontend/table-sort-helper.js";
import { prepareThemeFonts, prepareThemeVM, withFontImports } from "../_frontend/theme-preparer.js";
import { uiUsesToastEffect } from "../_frontend/toast-effect.js";
import { contractUsesMoney, contractUsesProvenance } from "../_frontend/usage-flags.js";
import { emitJsValueEqualsHelpers } from "../_frontend/value-equals.js";
import { workflowPageObjectsOfContract } from "../_frontend/workflow-page-object.js";
import {
  buildWorkflowsApiModule,
  workflowsModuleScopeOfContract,
} from "../_frontend/workflows-module.js";
import type { LoadedPack } from "../_packs/loader.js";
import { loadPack, resolvePackDir } from "../_packs/loader-fs.js";
import { packChromeCatalog } from "../_packs/pack-chrome.js";
import { requireDesign } from "../_packs/require-design.js";
import { emitShellFiles, emitShellGlobs } from "../_packs/shell-emits.js";
import { TS_RUNTIME } from "../_symbols/plan.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import {
  collectUiMessages,
  componentKeyPrefix,
  messageKey,
  pageKeyPrefix,
} from "../_walker/i18n-extract.js";
import { walkBody } from "../_walker/walker-core.js";
import { walkerModelOfContract, walkerWorkflowsOf } from "../_walker/walker-model.js";
import { renderVueApps, VUE_APPS_PATH } from "./apps.js";
import { renderVueChartRuntime } from "./chart-runtime.js";
import { addComponentImports } from "./component-imports.js";
import { prepareVueNamedLayouts } from "./layouts-emitter.js";
import {
  renderVueLocaleComposable,
  renderVueLocaleSwitcher,
  VUE_LOCALE_COMPOSABLE_PATH,
  VUE_LOCALE_SWITCHER_PATH,
} from "./locale-switcher.js";
import { buildVueRealtimeHandlers } from "./realtime-handlers-builder.js";
import { VUE_REF_LABEL, VUE_REF_LABEL_PATH } from "./ref-label-runtime.js";
import { renderVueStoreModule } from "./store-builder.js";
import {
  renderVueComponentFile,
  renderVueExternComponentProps,
  renderVueExternComponentShim,
  renderVuePage,
} from "./walker/page-shell.js";
import { vueTarget } from "./walker/vue-target.js";
// ---------------------------------------------------------------------------
// Vue 3 + vue-query + Zod + Vuetify generator.
//
// Emits a Vite-built SPA per web deployable whose ui renders Vue — the structural
// mirror of the React generator (`src/generator/react/index.ts`):
// same `ui:`-driven page model, same wire-shape-derived api modules
// (the SHARED `_frontend/api-module.ts` builder — only the TanStack
// Query import specifier differs), same two-stage vite-build /
// vite-preview docker runtime.
//
// Scope (vue-frontend-plan.md): project shell + api modules +
// router + page SKELETONS.  Page bodies walk through the shared
// markup walker with `vueTarget` in the next slice; until then each
// declared page emits a stub SFC (route + testid + title) so the
// route table, nav, and build gates are real.
// ---------------------------------------------------------------------------

/** Options for the Vue generator's secondary entry point — the
 *  backend-host embedding path (dotnet / java / elixir hosting a
 *  `framework: vue` ui).  Mirrors `GenerateReactOptions`:
 *  `apiBaseUrl: "/api"` for same-origin fetches; `pathPrefix`
 *  relocates the project under the host's SPA dir. */
export interface GenerateVueOptions {
  /** The system's Frontend Contract (`src/ir/contract/`). */
  frontendContract?: FrontendContract;
  apiBaseUrl?: string;
  pathPrefix?: string;
  /** Sub-path the built bundle is served under (Phoenix `/app`) — sets
   *  the vite `base` and bakes the vue-router history basename.  Unset
   *  for root-served hosts (dotnet/java wwwroot, standalone) →
   *  byte-identical. */
  basePath?: string;
  /** Top-level (workspace-wide) components, for the `--sourcemap` origins of
   *  the enriched-side entry; the components Vue renders are the contract's
   *  root components. */
  topLevelComponents?: ComponentIR[];
  /** Generate-time source-map recorder (`--sourcemap`) — see
   *  `PlatformSurface.emitProject`'s doc comment.  Records whole-file
   *  regions for pages + components alongside their `out.set(...)`. */
  sourcemap?: SourceMapRecorder;
  /** Where each page and component of the ui was declared, by construct id,
   *  for the `--sourcemap` file regions: the Frontend Contract carries no
   *  source origins (`uiSourceOrigins`). */
  sourceOrigins?: ReadonlyMap<string, OriginRef>;
  /** Translated locale catalogs from the `ddd i18n` translator tree, keyed by
   *  locale tag — see `PlatformSurface.emitProject`'s `translations`.  Each is
   *  emitted as `src/locales/<locale>.json` beside `en.json` and registered in the
   *  generated i18n shim, under the SAME `i18nEnabled` gate as `en.json`.
   *  Absent / empty is the normal case → byte-identical output. */
  translations?: TranslationCatalogs;
}

/** The Vue project of the frontend `host` describes, from the system's
 *  Frontend Contract alone (D-FRONTEND-CONTRACT). */
export function generateVueFromContract(
  contract: FrontendContract,
  host: FrontendHost,
  options: GenerateVueOptions = {},
): Map<string, string> {
  const out = emissionSink("generator/vue/from-contract");
  const contextNames = host.contexts;
  const contractUi = contractUiOf(contract);
  const target = host.target;
  // The frontend session guard (`auth: ui`): also decides which chrome the
  // translation catalog carries, so it is derived before the catalog scope.
  const authUi = host.authUi;
  // Same-origin relative `/api` base; `vite dev` proxies it to the
  // target backend, docker-compose overrides via `VITE_API_BASE_URL`.
  const apiBaseUrl = options.apiBaseUrl ?? API_BASE_PATH;
  const apiProxyTarget = `http://localhost:${target?.port ?? 8080}`;
  // A native `vite` run serves on this deployable's declared port.  Only a
  // standalone frontend (one that `targets:` a backend) has a port of its
  // own; a bundle embedded in a backend keeps the template default.
  const devPort = target ? host.port : undefined;
  const basePath = options.basePath ?? host.basePath ?? "";
  const viteBase = basePath ? `${basePath}/` : undefined;
  const routerBasename = basePath || undefined;

  const aggregates = clientAggregates(contract, contextNames);

  // `deployable.design` is fully qualified by lowering ("vuetify@v3");
  // it is always declared.
  const design = requireDesign(host);
  const pack = loadPack(resolvePackDir(design, host.designBaseDir));

  // Every deployable rendering a Vue ui declares a `ui:` binding (validator rule
  // `loom.web-deployable-missing-ui`).  Same fail-loudly contract as
  // the React orchestrator.
  if (!host.uiName) {
    throw new Error(
      `Deployable '${host.deployable}' (Vue ui) has no 'ui:' binding. The validator should have caught this; an upstream pipeline (programmatic IR construction?) skipped the AST validator.`,
    );
  }
  const ui = contractUi.uis.find((u) => u.name === host.uiName);
  if (!ui) {
    throw new Error(
      `Deployable '${host.deployable}' (Vue ui) references ui '${host.uiName}' but no such ui is declared in the system.`,
    );
  }

  // i18n (M-T1.11 Vue runtime — the React runtime ported to Vue): when this UI
  // has extractable user-visible strings, page/component bodies emit
  // `{{ t("<key>", "<default>") }}` for literal text slots (keyed identically to
  // the catalog via the SHARED walker seam) and the app ships an `src/i18n.ts`
  // shim + `src/locales/en.json`.  Empty catalog → no translation runtime, walk
  // sites pass `undefined` and output stays byte-identical to pre-i18n.
  const i18nEnabled =
    collectUiMessages(ui, contractUi.layouts).length > 0 ||
    uiUsesLocaleSwitcher(ui, contractUi.components);
  // Two or more locales ship (the source plus a translated catalog): the shell
  // header carries the `LocaleSwitcher` and the routed tree re-renders on a
  // switch.  Set where the translated catalogs are emitted, below.
  let localeSwitchable = false;
  // Pack-DECLARED chrome rides the SAME already-enabled gate (see the React
  // generator for the rationale) — never flips the runtime on by itself.
  pack.setChromeI18n(i18nEnabled);
  const walkerModel = walkerModelOfContract(contract, contextNames);
  const formScope = {
    layouts: contractUi.layouts,
    model: walkerModelOfContract(contract, contextNames, "contexts"),
    sentences: pack.manifest.sentenceChrome ?? [],
    implicitModelText: vueTarget.modelTextImplicitSites === true,
    sessionView: authUi,
    menuPageNames: navPageNameFallbacks(ui, pageNamesOfContract(contract, contextNames)),
  };
  if (i18nEnabled) {
    // The source-language catalog, then every TRANSLATED catalog `ddd i18n`
    // produced (scoped to this ui's keys, `TODO:` values already dropped by
    // the loader).  The shim imports and registers exactly the locales emitted
    // here, so what the translator wrote is what the app can resolve — with no
    // translator tree the list is empty and the shim is byte-identical.
    out.set(
      `src/locales/${host.sourceLocale}.json`,
      renderLocaleCatalog(ui, packChromeCatalog(pack.manifest), formScope),
    );
    const translated = renderTranslatedCatalogs(
      ui,
      options.translations,
      packChromeCatalog(pack.manifest),
      host.sourceLocale,
      formScope,
    );
    for (const [locale, content] of translated) {
      out.set(`src/locales/${locale}.json`, content);
    }
    out.set(
      "src/i18n.ts",
      renderI18nModule(systemNamespace(host.system), [...translated.keys()], host.sourceLocale),
    );
    // The Vue binding of that store (`useLocale`, `LocaleSwitcher`).
    out.set(VUE_LOCALE_COMPOSABLE_PATH, renderVueLocaleComposable());
    out.set(VUE_LOCALE_SWITCHER_PATH, renderVueLocaleSwitcher());
    localeSwitchable = [...translated.keys()].some((l) => l !== host.sourceLocale);
  }

  // Per-aggregate api modules — 1:1 with the aggregate inventory,
  // emitted from the shared `_frontend` builder with vue-query naming.
  const serves = host.serves;
  for (const agg of aggregates) {
    const finds = clientFinds(contract, agg.name, serves);
    out.set(
      `src/api/${agg.name[0]!.toLowerCase()}${agg.name.slice(1)}.ts`,
      buildApiModule(contractAggregate(contract, agg.name, finds), {
        queryPackage: "@tanstack/vue-query",
        finds,
        history: servesHistory(contract, agg.name),
        operations: contract.wire.operations,
        responses: contract.wire.responses,
        records: contract.wire.records,
      }),
    );
  }

  // Pages — bodies walk through the SHARED markup walker with
  // `vueTarget`; the vuetify pack templates own the Vue markup the
  // primitives emit.  A page with no body (legal but unusual) keeps
  // the stub shell so the route still mounts.
  const pages = ui.pages.filter((p) => p.route);
  // The aggregates an aggregate-typed prop names, and the declared value
  // objects a value-object prop is spelled from.
  const aggregateNames: AggregateNames = new Set(aggregates.map((a) => a.name));
  const valueObjects = valueObjectIndexOfContract(contract, contextNames);
  const pageRoutes = new Map<string, string>();
  for (const page of pages) pageRoutes.set(page.name, page.route!);
  // Name-context for `classifyPage` (replaces the stamped `origin`).
  const pageCtx = pageNamesOfContract(contract, contextNames);

  // Extern frontend functions (extern-function-hook-escape-hatch.md §3):
  // the SAME two machine-owned files as react — the wire-DTO-typed
  // signature (Vue keeps the api modules at `src/api/` like react, so the
  // default `"../../api"` import root is correct) and the conformance shim,
  // both in the extern directory under `src/lib/`.  Body calls register
  // through `externFunctionNames`; the page shell imports each used shim.
  const externFunctionNames = new Set<string>();
  for (const fn of ui.functions ?? []) {
    externFunctionNames.add(fn.name);
    out.set(
      externFunctionSignaturePath(fn.name),
      buildExternFunctionSignature(fn, undefined, valueObjects),
    );
    out.set(externFunctionShimPath(fn.name), buildExternFunctionShim(fn));
  }

  // User components.  Top-level (workspace-wide) components merge with
  // the ui's own, ui-scope last so it shadows on name collision.  The
  // name→params map threads into every page / component walk so a
  // `Name(args)` call renders as the `<Name :prop="…" />` tag.  A walked
  // component emits `src/components/<Name>.vue`; an `extern` one emits a
  // typed `<Name>.props.ts` + a `<Name>.ts` re-export shim in the extern
  // directory instead (the user owns the hand-written `.vue`, which may sit
  // in `src/components/`), and call sites import the shim.
  const userComponents = new Map<string, readonly ParamIR[]>();
  for (const c of contractUi.components) userComponents.set(c.name, c.params);
  for (const c of ui.components) userComponents.set(c.name, c.params);

  // Frontend auth guard (D-AUTH-OIDC, `auth: ui`): gates `page { requires … }`
  // and currentUser-only operation-`requires` action-button rendering.
  // Computed here (before component + page emission, both of which consume it).

  const emittedComponents = new Map<string, ComponentIR>();
  for (const c of contractUi.components) emittedComponents.set(c.name, c);
  for (const c of ui.components) emittedComponents.set(c.name, c);
  const externComponentNames = new Set<string>();
  // True once any page or component emits a default-submit create/workflow
  // form: those push a success toast, so `lib/toast.ts` must exist and the
  // app-shell must mount the toast host (`hasToastHost` below).
  let hasFormToast = false;
  for (const c of emittedComponents.values()) {
    const componentConstruct = `${ui.name}.${c.name}`;
    if (c.extern) {
      externComponentNames.add(c.name);
      const propsPath = externComponentPropsPath("vue", c.name);
      const propsContent = renderVueExternComponentProps(
        c.name,
        c.params,
        aggregateNames,
        valueObjects,
      );
      out.set(propsPath, propsContent);
      options.sourcemap?.file(
        propsPath,
        propsContent,
        options.sourceOrigins?.get(componentConstruct) ?? c.origin,
        componentConstruct,
      );
      const shimPath = externComponentShimPath("vue", c.name, ".ts");
      const shimContent = renderVueExternComponentShim(
        c.name,
        c.externPath ?? "",
        c.params.some(
          (p) =>
            p.type.kind === "slot" || (p.type.kind === "optional" && p.type.inner.kind === "slot"),
        ),
      );
      out.set(shimPath, shimContent);
      options.sourcemap?.file(
        shimPath,
        shimContent,
        options.sourceOrigins?.get(componentConstruct) ?? c.origin,
        componentConstruct,
      );
      continue;
    }
    const component = renderVueComponentFile(
      c.name,
      c.params,
      c.state,
      c.body!,
      pack,
      userComponents,
      // The ui's api handles — the SAME list the page shell gets.  A component
      // body reads (`QueryView { of: Sales.Order.all }`) exactly as a page body
      // does; handed `[]` the handle resolved to nothing.
      ui.apiParams,
      aggregateNames,
      valueObjects,
      walkerModel,
      pageRoutes,
      externFunctionNames,
      externComponentNames,
      c.derived,
      // `auth: ui` enables currentUser-only operation-`requires` gating on
      // `Action(...)` buttons in this component.
      authUi,
      // Named, typed component event handlers (Proposal A Stage 1).
      c.actions,
      // Store declarations — drives store-member binding (Stage 5).
      ui.stores,
      // i18n key prefix — `component.<Name>` matches the catalog; undefined
      // when the UI has no extractable strings (byte-identical to pre-i18n).
      i18nEnabled ? componentKeyPrefix(ui, c) : undefined,
    );
    if (component.usesFormToast) hasFormToast = true;
    const componentPath = `src/components/${c.name}.vue`;
    out.set(componentPath, component.source);
    options.sourcemap?.file(
      componentPath,
      component.source,
      options.sourceOrigins?.get(componentConstruct) ?? c.origin,
      componentConstruct,
    );
  }

  for (const page of pages) {
    if (!page.body) {
      const stubPath = pagePath(page);
      const stubContent = renderPageStub(page);
      out.set(stubPath, stubContent);
      options.sourcemap?.file(
        stubPath,
        stubContent,
        options.sourceOrigins?.get(pageConstructId(ui.name, page)) ?? page.origin,
        pageConstructId(ui.name, page),
      );
      continue;
    }
    const paramNames = new Set(page.params.map((p) => p.name));
    const stateNames = new Set(page.state.map((s) => s.name));
    const derivedNames = new Set(page.derived.map((d) => d.name));
    const result = walkBody(
      page.body,
      vueTarget,
      pack,
      paramNames,
      stateNames,
      userComponents,
      ui.apiParams,
      new Map(),
      walkerModel,
      walkerWorkflowsOf(walkerModel),
      new Map(),
      pageRoutes,
      externFunctionNames,
      derivedNames,
      authUi,
      // i18n key prefix — `page.<Name>` matches the catalog (the scaffold's
      // role-scoped `page.name`, e.g. `List`, not the router emit name);
      // undefined when the UI has no extractable strings (byte-identical).
      i18nEnabled ? pageKeyPrefix(ui, page) : undefined,
    );
    if (
      result.formOfs.some(
        (f) => (f.kind === "aggregate" || f.kind === "workflow") && f.onSubmitJs === null,
      )
    ) {
      hasFormToast = true;
    }
    const renderedPagePath = pagePath(page);
    const renderedPageContent = renderVuePage({
      page,
      routeParams: page.params.map((p) => p.name),
      result,
      pack,
      externComponents: externComponentNames,
      authUi,
      stores: ui.stores,
      // Stage 2 (`match await <op>()`): the detection context a page action
      // needs to recognise + hoist an awaited op's vue-query mutation.
      apiParams: ui.apiParams,
      aggregatesByName: aggregateNames,
      model: walkerModel,
      // The route table a `navigate(<Page>)` in an ACTION body resolves against
      // (the body walk above already gets it).
      pageRoutes,
      i18nPrefix: i18nEnabled ? pageKeyPrefix(ui, page) : undefined,
    });
    out.set(renderedPagePath, renderedPageContent);
    // Sibling component files a primitive hoisted out of the page — a Vue SFC
    // holds exactly one component, so `DataGrid` emits its child as its own
    // `src/components/<Name>.vue` (the page's import comes from the same
    // `usedUserComponents` channel a hand-written component uses).
    for (const f of result.hoistedComponentFiles ?? []) out.set(f.path, f.content);
    options.sourcemap?.file(
      renderedPagePath,
      renderedPageContent,
      options.sourceOrigins?.get(pageConstructId(ui.name, page)) ?? page.origin,
      pageConstructId(ui.name, page),
    );
  }
  // The 404 view's chrome reads the shared `chrome.notFound` / `backToHome`
  // keys under i18n; off it, the tokens are the English (byte-identical).
  out.set(
    "src/pages/NotFound.vue",
    renderShell(pack, "not-found-page", {
      scriptBody: i18nEnabled ? '\nimport { t } from "../lib/locale";\n' : "",
      notFoundText: shellChromeText("notFound", i18nEnabled),
      backToHomeText: shellChromeText("backToHome", i18nEnabled),
    }),
  );

  // Store modules (named-actions-and-stores.md §3, Stage 5) — one `reactive()`
  // singleton per `store Cart { … }` at `src/stores/<snake>.ts`.  Page/component
  // shells import these (`../stores/cart`) and bind one local per used member.
  for (const store of ui.stores) {
    out.set(
      `src/stores/${snake(store.name)}.ts`,
      renderVueStoreModule(store, systemNamespace(host.system)),
    );
  }

  // Named layouts.  A page selects one via `layout: <Name>`;
  // `layout: none` mounts outside all chrome.  When any page uses a
  // non-default layout we restructure into nested vue-router routes:
  // the default chrome moves to `src/layouts/DefaultLayout.vue`, App.vue
  // becomes a thin `<router-view />` host, and each named layout is its
  // own SFC.  Default-only uis keep the flat router + chrome-in-App.vue
  // shape (byte-identical).
  const namedLayoutPages = new Map<string, PageIR[]>();
  const nonePages: PageIR[] = [];
  const defaultPages: PageIR[] = [];
  for (const page of pages) {
    if (page.layout?.kind === "named") {
      const bucket = namedLayoutPages.get(page.layout.ref) ?? [];
      bucket.push(page);
      namedLayoutPages.set(page.layout.ref, bucket);
    } else if (page.layout?.kind === "preset" && page.layout.name === "none") {
      nonePages.push(page);
    } else {
      defaultPages.push(page);
    }
  }
  const preparedLayouts = prepareVueNamedLayouts(
    ui,
    contractUi.layouts,
    pack,
    contractUi.components,
    externComponentNames,
    i18nEnabled,
  );
  const useLayouts = preparedLayouts.length > 0 || nonePages.length > 0;
  for (const l of preparedLayouts) out.set(`src/layouts/${l.name}.vue`, l.content);

  out.set(
    "src/router.ts",
    useLayouts
      ? renderNestedRouter({ defaultPages, nonePages, namedLayoutPages }, routerBasename)
      : renderRouter(pages, routerBasename),
  );

  // Page objects + the Playwright e2e harness (vue-frontend-plan.md).
  // Page objects are framework-neutral — testid/DOM only,
  // driven by `@loom/ui-test-driver` — so the SAME builders the React
  // generator uses emit them here; the testid contract is identical
  // because the vuetify templates splice the same `{{{testidAttr}}}`
  // values.  The smoke spec navigates by route (shared
  // `_frontend/smoke-spec.ts`).
  const pageObjects = emitPageObjectsForUi(
    ui,
    {
      pageNames: pageCtx,
      workflowPageObject: workflowPageObjectsOfContract(contract, contextNames),
      pack,
      topLevelComponents: contractUi.components,
      walkerModel,
      frontendAggregate: frontendAggregatesOfContract(contract),
    },
    { walkerTarget: vueTarget },
  );
  for (const [path, content] of pageObjects) out.set(path, content);
  for (const [path, content] of e2eHarnessFiles(ui, pageCtx, e2eSignsIn(authUi, host))) {
    out.set(path, content);
  }
  out.set("e2e/package.json", e2ePackageJson(e2ePackageName(host.system, host.deployable)));
  out.set("e2e/tsconfig.json", E2E_TSCONFIG_JSON);

  // Shared workflows api module — 1:1 with the inventory,
  // same builder as React with the vue-query import.
  const clientWfs = clientWorkflows(contract, contextNames);
  if (clientWfs.length > 0) {
    out.set(
      "src/api/workflows.ts",
      buildWorkflowsApiModule(
        clientWfs,
        workflowsModuleScopeOfContract(contract, contextNames, serves),
        {
          queryPackage: "@tanstack/vue-query",
        },
      ),
    );
  }

  // Query-time projection clients (M-T1.3) — same shared builder as
  // React, differing only in the query-package import: `@tanstack/vue-query`'s
  // `useQuery` is API-compatible with the React one, so the emitted module is
  // otherwise identical.  Emitted only when the deployable actually serves a
  // readable projection, so a projection-free app stays byte-identical.
  const clientProjs = clientProjections(contract, contextNames);
  if (clientProjs.length > 0) {
    out.set(
      "src/api/projections.ts",
      buildProjectionsApiModule(
        clientProjs,
        {
          enums: contract.wire.enums,
          usesMoney: contractUsesMoney(contract, contextNames),
        },
        { queryPackage: "@tanstack/vue-query" },
      ),
    );
  }

  // Shared shell files (api/ + vue/ + docker/ shared-source layers).
  const hasDelete = aggregates.some((agg) =>
    contract.wire.operations.some((o) => o.aggregate === agg.name && o.kind === "destroy"),
  );
  // `authUi` computed above (before page emission, which consumes it for the
  // `page { requires … }` gate).  Drives the session client + provide/inject
  // route guard emits below (the Vue-shaped half of the React auth wiring).
  out.set(
    "src/api/client.ts",
    renderShell(pack, "api-client", { hasDelete, hasAuthUi: authUi, i18nEnabled }),
  );
  out.set("src/api/config.ts", renderShell(pack, "api-config", { apiBaseUrl }));
  if (authUi) {
    out.set("src/auth/session.ts", AUTH_SESSION_TS);
    out.set("src/auth/useSession.ts", AUTH_USE_SESSION_VUE);
    out.set("src/auth/AuthGate.vue", authGateVue(i18nEnabled));
  }
  out.set("src/logger.ts", renderShell(pack, "logger", {}));
  out.set(
    "src/lib/format.ts",
    renderShell(pack, "format-helpers", { moneySource: MONEY_TEXT_SOURCE, i18nEnabled }),
  );
  // Interactive-table sort helper (M-T1.1) — imported by a page only when it
  // renders a sortable `Table`; emitted unconditionally (like format.ts).
  out.set("src/lib/table-sort.ts", buildTableSortHelper());
  out.set(REFUSAL_TOAST_PATH, refusalToastTs("./form"));
  // The vee-validate form runtime (vue/ shared source) — the
  // generated pages' field inputs and v-form handlers bind to it.
  out.set(
    "src/lib/form.ts",
    renderShell(pack, "loom-form", {
      tBinding: errorCodeTBinding(i18nEnabled, "./locale"),
      helpers: `${ERROR_CODE_HELPERS_TS}\n${submitFailureTs(i18nEnabled)}`,
      issueCodeKey: TS_RUNTIME.issueCode,
    }),
  );

  // Realtime SSE client + live-event handlers (channels.md Part I).
  // Mirrors the react/svelte wiring: when the targeted backend exposes
  // the realtime wire (any `delivery: broadcast` channel; Hono is the
  // only backend serving GET /realtime/events so far), emit the
  // EventSource client.  When the ui ALSO declares `on <channel>.<Event>`
  // handlers, emit the renderless RealtimeHandlers component + the toast
  // queue the app-shell mounts; the config module exports `API_BASE_URL`
  // on Vue (the SvelteKit symbol).
  const realtimeTypes = host.realtime.eventTypes;
  if (realtimeTypes.length > 0) {
    out.set(
      "src/api/realtime.ts",
      // Stream credential from the shared realtime plan (M-T4.12 RULE 2) — the
      // SAME `auth: ui` / `auth: required` gate the api client's
      // `credentials: "include"` rides, so the SSE stream authenticates exactly
      // like an ordinary API call instead of 401-ing on an authenticated deployable.
      renderRealtimeClient(realtimeTypes, "API_BASE_URL", host.realtime.credential),
    );
  }
  const hasRealtimeHandlers = realtimeTypes.length > 0 && (ui.notifications?.length ?? 0) > 0;
  if (hasRealtimeHandlers) {
    out.set("src/components/RealtimeHandlers.vue", buildVueRealtimeHandlers(ui, pack));
  }
  // The chart component — emitted only when a page actually charts, the same
  // use-driven rule the react leg applies to its chart DEPENDENCY and the
  // Flutter leg to `lib/chart.dart`.
  if (uiUsesChart(ui)) {
    out.set("src/components/LoomChart.vue", renderVueChartRuntime());
  }
  // The toast queue + app-shell host serve realtime `on` handlers AND
  // form-submit success toasts; emit `lib/toast.ts` when either needs it.
  // …and the `toast(<msg>)` PAGE EFFECT, which reads the same queue through
  // `pushToast`.  Without this a page could import `../lib/toast` from a file
  // that was never emitted.
  const hasToastHost = hasRealtimeHandlers || hasFormToast || uiUsesToastEffect(ui);
  if (hasToastHost) {
    out.set("src/lib/toast.ts", renderShell(pack, "toast", {}));
  }

  // Pack shell tier.
  out.set("src/theme.ts", renderShell(pack, "theme", prepareThemeVM(host.theme)));
  // A web font the theme names is bundled: its Fontsource package is a
  // dependency and the entry loads its stylesheets.
  const themeFonts = prepareThemeFonts(host.theme, pack.manifest.name);
  out.set("src/main.ts", withFontImports(renderShell(pack, "main", { authUi }), themeFonts));
  // App root.  Default-only uis render the pack chrome straight into
  // App.vue (the flat-router shape).  When named layouts are in play the
  // chrome moves to `src/layouts/DefaultLayout.vue` and App.vue is a thin
  // `<router-view />` host that mounts the channel handlers once for
  // every layout.
  // Sidebar: an explicit `ui.menu { … }` wins (via the shared
  // `deriveSidebarFromUi` mirror — same driver as React/Svelte); the
  // scaffold-origin grouping is the default otherwise.  `authUi` lets
  // `deriveSidebarFromUi` render a `requiresJs` gate on any entry whose
  // linked page declares a `requires` clause, so the app-shell can hide a
  // forbidden page's nav link at runtime.
  // With no explicit `ui.menu` block the ui's own custom pages MERGE into the
  // scaffold grouping instead of replacing it (M-FT.6 / finding C1).
  const sidebarOverride = deriveSidebarFromUi(
    ui,
    pageCtx,
    authUi,
    deriveNavSections(defaultPages, pageCtx, authUi),
    { nameLabelKeys: true },
  );
  const navSections: Array<{
    label: string;
    labelKey?: string;
    entries: Array<{
      to: string;
      label: string;
      labelKey?: string;
      testId: string;
      exact?: boolean;
      external?: boolean;
      href?: string;
      requiresJs?: string;
    }>;
  }> = sidebarOverride
    ? sidebarOverride.map((s) => ({
        label: s.label,
        labelKey: s.labelKey,
        entries: s.entries.map((e) => ({
          to: e.to,
          label: e.label,
          labelKey: e.labelKey,
          testId: e.testId,
          // The Vue templates append `, { exact: true }` to `isActive(...)`
          // off this flag; the shared emitter carries it inside `activeArgs`.
          exact: e.activeArgs.includes("exact: true"),
          external: e.external,
          href: e.href,
          // Per-link gate condition (auth: ui) — the app-shell `v-if`-hides a
          // forbidden page's link.  Absent ⇒ link always shown.
          requiresJs: e.requiresJs,
        })),
      }))
    : deriveNavSections(defaultPages, pageCtx, authUi);
  // Bind the session user in the app-shell only when a nav entry is actually
  // gated — an unused `currentUser` binding would be a vue-tsc error.
  const navUsesSession = navSections.some((s) =>
    s.entries.some((e) => "requiresJs" in e && !!e.requiresJs),
  );
  // Pack-chrome i18n (M-T1.11): the shell's baked-in "Skip to content" link
  // binds through `t()` when the UI has authored strings, else stays the raw
  // source string (byte-identical to the pre-i18n shell).  The Vue form is a
  // text-interpolation `{{ t("chrome.skipToContent", "Skip to content") }}`,
  // and the `t` import is gated on `i18nEnabled` with a per-render-site
  // relative path (App.vue → `./i18n`; the one-level-deeper DefaultLayout.vue →
  // `../i18n`).
  const skipToContentText = shellChromeText("skipToContent", i18nEnabled);
  // The primary-navigation landmark's `aria-label` — an attribute fragment (NO
  // leading space; the template keeps the surrounding whitespace): Vue's bound
  // `:aria-label='t(…)'` (single-quoted, the `t()` call holds double quotes)
  // under i18n, else the static `aria-label="…"`.
  const primaryNavAria = shellChromeAttr("aria-label", "primaryNav", i18nEnabled);
  // Nav labels → their Vue-spelled tokens (`{{ t(key, def) }}` in text
  // position, `:attr='t(key, def)'` bound): the `menu.section.*`/`menu.link.*`
  // catalog keys the extractor has always written finally render (A13b).  With
  // i18n off — and for the emitter-DERIVED default sidebar, which carries no
  // key — the token is the escaped raw string, byte-identical to `{{label}}`.
  const navSectionsVM = withNavLabelTokens(navSections, i18nEnabled ? VUE_NAV_LABELS : undefined);
  const chromeVM = {
    systemNameHuman: humanize(host.system),
    navSections: navSectionsVM,
    navUsesSession,
    // `auth: ui` — the shell header carries the Sign out control (the
    // AuthGate renders none, so it never floats over page content).
    authUi,
    hasRealtimeHandlers,
    hasToastHost,
    i18nEnabled,
    skipToContentText,
    primaryNavAria,
    // The error boundary's "Something went wrong" heading — a TEXT child on
    // shadcnVue's `<AlertTitle>`, a `title=` prop on vuetify's `<v-alert>`.
    errorTitleText: shellChromeText("somethingWentWrong", i18nEnabled),
    errorTitleAttr: shellChromeAttr("title", "somethingWentWrong", i18nEnabled),
    // The mobile nav toggle's aria — "Toggle navigation" (shadcnVue; vuetify's
    // drawer toggle carries no label, so it stays untouched).
    toggleNavAria: shellChromeAttr("aria-label", "toggleNavigation", i18nEnabled),
    // The error boundary's "Back to home" recovery button (both Vue packs).
    backToHomeText: shellChromeText("backToHome", i18nEnabled),
    // The header's language picker, and the shell's subscription to the locale
    // ref that keys the routed tree.  Both off ⇒ the shell is byte-identical.
    localeSwitchable,
  };
  if (useLayouts) {
    // The chrome (and its toast/realtime hosts) move OUT of App.vue into
    // DefaultLayout — but that file sits a directory deeper than `src/`,
    // so the app-shell's `./lib/toast` / `./components` imports wouldn't
    // resolve there.  Both hosts stay off the layout (matching the
    // realtime host's existing behaviour); RealtimeHandlers re-mounts once
    // in App.vue via app-root.
    out.set(
      "src/layouts/DefaultLayout.vue",
      renderShell(pack, "app-shell", {
        ...chromeVM,
        hasRealtimeHandlers: false,
        hasToastHost: false,
        // DefaultLayout.vue sits one directory deeper than `src/`.
        i18nImportPath: "../lib/locale",
        srcPrefix: "../",
        sessionImportPath: "../auth/session",
      }),
    );
    out.set("src/App.vue", renderShell(pack, "app-root", { hasRealtimeHandlers }));
  } else {
    out.set(
      "src/App.vue",
      renderShell(pack, "app-shell", {
        ...chromeVM,
        i18nImportPath: "./lib/locale",
        srcPrefix: "./",
        sessionImportPath: "./auth/session",
      }),
    );
  }

  // The gateway's apps, when a page or layout renders `Apps {}`.
  if ([...out.values()].some((c) => c.includes("components/Apps.vue"))) {
    out.set(VUE_APPS_PATH, renderVueApps(i18nEnabled));
  }

  const usesMoney = contractUsesMoney(contract, contextNames) || uiUsesMoney(ui);
  // Provenance surfaces the co-located lineage sibling on the wire so the
  // scaffold's `ProvenanceInfo` "?" disclosure has a typed lineage to read
  // (mirrors the React generator).  The lib schema is framework-neutral zod.
  const usesProvenance = contractUsesProvenance(contract, contextNames);
  // The form text-parse rule every form's request schema parses through.
  out.set("src/lib/form-text.ts", formTextModuleTs("zod"));
  if (usesMoney || usesProvenance) {
    let schemas = usesMoney ? MONEY_SCHEMA_TS : "";
    if (usesProvenance) {
      schemas = usesMoney ? `${schemas}\n${PROV_LINEAGE_SCHEMA_BLOCK}` : LIB_SCHEMAS_PROV_TS;
    }
    out.set("src/lib/schemas.ts", schemas);
  }
  // `CodeBlock { ... }` pulls in the VENDORED highlighter — the `highlight.js`
  // dependency plus the `src/lib/highlight.ts` module that arms it — under one
  // per-deployable flag, exactly as `decimal.js` rides `usesMoney`.  Vue used
  // to hardcode this `false` (and its `index.html` gate with it), so a Vue app
  // rendering CodeBlock emitted `<pre><code class="language-…">` with no
  // highlighter anywhere.
  const usesCodeBlock = uiUsesCodeBlock(ui, contractUi.components);
  if (usesCodeBlock) out.set("src/lib/highlight.ts", HIGHLIGHT_MODULE_VITE_TS);
  out.set(
    "package.json",
    renderShell(pack, "package-json", {
      packageName: projectPackageName(host.system, host.deployable),
      usesMoney,
      usesCodeBlock,
      fontPackages: themeFonts.fontPackages,
    }),
  );
  out.set("tsconfig.json", renderShell(pack, "tsconfig", {}));
  out.set("tsconfig.node.json", renderShell(pack, "tsconfig-node", {}));
  out.set(
    "vite.config.ts",
    renderShell(pack, "vite-config", { base: viteBase, apiProxyTarget, port: devPort }),
  );
  // TS 6 (TS2882) requires a declaration for side-effect imports of
  // non-code modules; the shadcnVue pack's `main.ts` does
  // `import "./globals.css"`.  `vite/client` declares the `*.css`
  // side-effect module (mirrors the React generator).
  out.set("src/vite-env.d.ts", '/// <reference types="vite/client" />\n');
  out.set(
    "index.html",
    renderShell(pack, "index-html", {
      ...prepareIndexHtmlVM(host, ui, i18nEnabled),
      usesCodeBlock,
    }),
  );
  out.set("Dockerfile", renderShell(pack, "dockerfile", {}));
  out.set(".dockerignore", renderShell(pack, "dockerignore", {}));
  out.set("certs/.gitkeep", "");

  // Pack-specific extras — `shellFiles` and `shellGlobs` from
  // pack.json.  vuetify ships neither; shadcnVue ships globals-css /
  // lib-utils / the components-ui barrel plus the `components-ui-*`
  // source-copy glob (`src/components/ui/{1}.vue`).
  // The `IdLink` reference-label child — emitted only when a rendered page or
  // component actually wraps a link in it, so its file and its import cannot
  // dangle apart.
  if ([...out.values()].some((c) => c.includes("<LoomRefLabel"))) {
    out.set(VUE_REF_LABEL_PATH, VUE_REF_LABEL);
  }
  emitShellFiles(pack, out);
  emitShellGlobs(pack, out);
  // Last, over the finished file set: each SFC imports exactly the library
  // components its template renders (for a pack that opts in), so nothing
  // registers the whole library in the entry chunk.
  if (pack.manifest.componentImports) addComponentImports(out, pack.manifest.componentImports);

  // Value-object `==` in a page body renders `loomValueEquals(…)`; define it
  // in every finished file that calls it (`_frontend/value-equals.ts`).
  emitJsValueEqualsHelpers(out);

  // Path-prefix transform — applied once at the end (mirrors the
  // React generator) so every emitter above stays path-agnostic.
  const pathPrefix = options.pathPrefix ?? "";
  if (pathPrefix === "") return out;
  const prefixed = emissionSink("generator/vue/index");
  for (const [path, content] of out) {
    prefixed.set(`${pathPrefix}${path}`, content);
  }
  return prefixed;
}

function renderShell(pack: LoadedPack, name: string, vm: unknown): string {
  return pack.render(name, vm);
}

// ---------------------------------------------------------------------------
// Pages + router
// ---------------------------------------------------------------------------

/** Emit path for a page — the React generator's path convention with
 *  `.vue` in place of `.tsx` (scaffold pages keep their conventional
 *  `src/pages/<plural>/list.vue` shape via `emitPath`). */
function pagePath(page: PageIR): string {
  // One derivation, shared with every other frontend
  // (`src/generator/_frontend/page-identity.ts`) — Vue was already the only
  // frontend that got this family right, so it becomes the helper's caller
  // rather than its own copy.
  return pageEmitPath(page, ".vue");
}

/** A routed page that declares NO `body:` — an intentionally-empty page
 *  (route + title, no content).  Vue's router imports a component for every
 *  routed page, so this shell keeps the import resolvable; the pages WITH a
 *  body walk through the shared markup walker above (`walkBody`), same as every
 *  other frontend.  (React/Svelte instead drop a bodyless page from both the
 *  route table and the file set; Vue keeps the route so its behaviour is
 *  visible rather than silently missing.)  No corpus/example page is bodyless,
 *  so this shell is a defensive fallback, not a walker gap. */
function renderPageStub(page: PageIR): string {
  const title = staticTitleOf(page) ?? humanize(page.name);
  const slug = snake(page.name).replace(/_/g, "-");
  return `<!-- Auto-generated: routed page with no \`body:\` — empty by declaration. -->
<script setup lang="ts"></script>

<template>
  <div data-testid="page-${slug}">
    <h2 class="text-h5">${escapeHtml(title)}</h2>
  </div>
</template>
`;
}

/** A page's route component as a lazy loader.  vue-router resolves the
 *  `() => import(...)` before it renders the route, and the bundler splits each
 *  page into its own chunk — so the initial bundle carries only the shell
 *  (layouts, NotFound) and a page's code downloads the first time it is
 *  visited. */
function lazyPageComponent(page: PageIR): string {
  return `() => import(${JSON.stringify(pagePath(page).replace(/^src\//, "./"))})`;
}

/** The shared `__APP_BASENAME__` hook block both router shapes emit. */
function pushBasename(lines: string[], bakedBasename?: string): void {
  lines.push("// Optional basename hook the host page can set before the bundle");
  lines.push("// runs (e.g. the Loom playground iframe injects __APP_BASENAME__");
  lines.push("// so routes resolve inside the iframe scope).  Plain deploys");
  lines.push("// leave it undefined and the history defaults to `/`.");
  lines.push("const basename =");
  lines.push(`  (typeof window !== "undefined"`);
  lines.push("    ? (window as { __APP_BASENAME__?: string }).__APP_BASENAME__");
  lines.push(
    `    : undefined) ?? ${bakedBasename !== undefined ? JSON.stringify(bakedBasename) : "undefined"};`,
  );
}

function renderRouter(pages: PageIR[], bakedBasename?: string): string {
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { createRouter, createWebHistory } from "vue-router";`);
  lines.push(`import NotFound from "./pages/NotFound.vue";`);
  lines.push("");
  pushBasename(lines, bakedBasename);
  lines.push("");
  lines.push("export const router = createRouter({");
  lines.push("  history: createWebHistory(basename),");
  lines.push("  routes: [");
  for (const page of pages) {
    lines.push(
      `    { path: ${JSON.stringify(page.route!)}, component: ${lazyPageComponent(page)} },`,
    );
  }
  lines.push(`    { path: "/:pathMatch(.*)*", component: NotFound },`);
  lines.push("  ],");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

/** Nested-route table for the named-layouts shape: `layout: none` pages
 *  mount top-level (no chrome), each named layout wraps its pages as
 *  `children`, and the default `DefaultLayout` chrome wraps the rest +
 *  the NotFound catch-all. */
function renderNestedRouter(
  buckets: {
    defaultPages: PageIR[];
    nonePages: PageIR[];
    namedLayoutPages: ReadonlyMap<string, PageIR[]>;
  },
  bakedBasename?: string,
): string {
  const { defaultPages, nonePages, namedLayoutPages } = buckets;
  const layoutNames = [...namedLayoutPages.keys()].sort();
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { createRouter, createWebHistory } from "vue-router";`);
  lines.push(`import NotFound from "./pages/NotFound.vue";`);
  lines.push(`import DefaultLayout from "./layouts/DefaultLayout.vue";`);
  for (const name of layoutNames) {
    lines.push(`import ${name}Layout from "./layouts/${name}.vue";`);
  }
  lines.push("");
  pushBasename(lines, bakedBasename);
  lines.push("");
  lines.push("export const router = createRouter({");
  lines.push("  history: createWebHistory(basename),");
  lines.push("  routes: [");
  // `layout: none` — top-level, no chrome.
  for (const page of nonePages) {
    lines.push(
      `    { path: ${JSON.stringify(page.route!)}, component: ${lazyPageComponent(page)} },`,
    );
  }
  // Named layouts — each wraps its pages as children.  The parent is a
  // pathless (`path: ""`) layout route: children keep their absolute
  // paths, so the empty parent path is a grouping anchor (and satisfies
  // vue-router's `RouteRecordRaw`, which requires a string `path`).
  for (const name of layoutNames) {
    lines.push("    {");
    lines.push(`      path: "",`);
    lines.push(`      component: ${name}Layout,`);
    lines.push("      children: [");
    for (const page of namedLayoutPages.get(name)!) {
      lines.push(
        `        { path: ${JSON.stringify(page.route!)}, component: ${lazyPageComponent(page)} },`,
      );
    }
    lines.push("      ],");
    lines.push("    },");
  }
  // Default chrome — the rest + the NotFound catch-all.
  lines.push("    {");
  lines.push(`      path: "",`);
  lines.push("      component: DefaultLayout,");
  lines.push("      children: [");
  for (const page of defaultPages) {
    lines.push(
      `        { path: ${JSON.stringify(page.route!)}, component: ${lazyPageComponent(page)} },`,
    );
  }
  lines.push(`        { path: "/:pathMatch(.*)*", component: NotFound },`);
  lines.push("      ],");
  lines.push("    },");
  lines.push("  ],");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Nav sections — default sidebar derived from scaffold page origins
// (Aggregates / Workflows).  Explicit `menu { … }` blocks
// arrive with the parity slice (`deriveSidebarFromUi` mirror).
// ---------------------------------------------------------------------------

function deriveNavSections(
  pages: PageIR[],
  nameCtx: PageNameCtx,
  /** `auth: ui` — the verified session user is available client-side, so a
   *  gated entry can be `v-if`-hidden.  Without it every entry stays ungated
   *  (there is no `currentUser` to test), byte-identical. */
  authUi: boolean,
): NavSectionVM[] {
  const aggregates: NavEntryVM[] = [];
  const workflows: NavEntryVM[] = [];
  // A DEFAULT entry inherits the gate of the page it links to, exactly as the
  // menu-derived path does (`navEntryForLink`).  It is not true that scaffold
  // pages carry no `requires`: the scaffolded List page CLONES the
  // `find all … requires` gate guarding the very read it makes, so an ungated
  // default sidebar advertised routes the backend refuses (M-T3.15-C3).
  const gateOf = (page: PageIR): string | undefined =>
    authUi && page.requires ? renderGateExpr(page.requires, "currentUser") : undefined;
  for (const page of pages) {
    if (!page.route) continue;
    const o = classifyPage(page, nameCtx);
    const requiresJs = gateOf(page);
    if (o.kind === "aggregate-list") {
      const label = humanize(plural(o.aggregateName));
      aggregates.push({
        to: page.route,
        label,
        testId: `nav-${routeSegmentFor(o.aggregateName)}`,
        activeArgs: JSON.stringify(page.route),
        ...(requiresJs ? { requiresJs } : {}),
      });
    } else if (o.kind === "workflow-form") {
      workflows.push({
        to: page.route,
        label: humanize(o.workflowName),
        testId: `nav-wf-${snake(o.workflowName)}`,
        activeArgs: JSON.stringify(page.route),
        ...(requiresJs ? { requiresJs } : {}),
      });
    }
  }
  const sections: NavSectionVM[] = [];
  if (aggregates.length > 0) sections.push({ label: "Aggregates", entries: aggregates });
  if (workflows.length > 0) sections.push({ label: "Workflows", entries: workflows });
  return sections;
}

// ---------------------------------------------------------------------------
// index.html metadata — same projection rule as the React generator:
// the route-`/` page (or the first page) supplies static SEO metadata;
// the SYSTEM name is the title fallback.
// ---------------------------------------------------------------------------

function prepareIndexHtmlVM(
  host: FrontendHost,
  ui: UiIR,
  i18nEnabled: boolean,
): Record<string, unknown> {
  const page = ui.pages.find((p) => p.route === "/") ?? ui.pages[0];
  const metadata = page?.metadata;
  const staticTitle = staticTitleOf(page);
  return {
    // System name before deployable name — see the react twin (finding E7).
    title: staticTitle ?? humanize(host.system) ?? host.deployable,
    // The translation runtime re-spells a keyed `<title>` in the active locale
    // before the app mounts.
    ...(i18nEnabled && page && staticTitle !== undefined
      ? { titleKey: messageKey(pageKeyPrefix(ui, page), "title", staticTitle) }
      : {}),
    lang: host.sourceLocale,
    // `dir` only under i18n: the runtime keeps it in step on a switch, and an
    // app with no locale model keeps its markup byte-identical.
    ...(i18nEnabled ? { dir: localeDir(host.sourceLocale) } : {}),
    description: metadata?.description,
    ogImage: metadata?.ogImage,
    canonical: metadata?.canonical,
    favicon: host.favicon,
    usesFileUpload: false,
  };
}

function staticTitleOf(page: PageIR | undefined): string | undefined {
  const t = page?.title;
  if (!t) return undefined;
  if (t.kind === "literal" && t.lit === "string") return t.value;
  return undefined;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
