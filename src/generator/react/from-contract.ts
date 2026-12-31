import type { ContractProjection, FrontendContract } from "../../ir/contract/frontend-contract.js";
import type { FrontendHost } from "../../ir/contract/host.js";
import { gridRouteRead } from "../../ir/plan/grid-read.js";
import { holdsLong } from "../../ir/plan/long-widening.js";
import { navLinkGates } from "../../ir/plan/nav-link-gate.js";
import { replacesShell } from "../../ir/plan/page-frame.js";
import { pageAccess, visitorReach } from "../../ir/plan/public-pages.js";
import {
  type ExprIR,
  type PageApiOpIR,
  type PageApiSent,
  type PageIR,
  type UiIR,
  uiUsesMoney,
} from "../../ir/types/loom-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import { formOperandOf } from "../../ir/util/api-forms.js";
import {
  awaitedCallsOf,
  awaitingHosts,
  awaitingStoreActions,
} from "../../ir/util/awaited-calls.js";
import { uiUsesChart } from "../../ir/util/chart.js";
import { uiUsesCodeBlock } from "../../ir/util/code-block.js";
import { landingPage } from "../../ir/util/landing-page.js";
import { forEachUiExpr } from "../../ir/util/model-exprs.js";
import { namedInstanceWritesOf } from "../../ir/util/named-instance-writes.js";
import { namedTypes } from "../../ir/util/named-types.js";
import { classifyPage } from "../../ir/util/page-kind.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { PACK_FAMILY_FACTS, parseBuiltinDesignRef } from "../../util/builtin-formats.js";
import { emissionSink } from "../../util/emission-sink.js";
import { withFileNames } from "../../util/file-ref.js";
import { containsHatchTag } from "../../util/hatch.js";
import { humanize, kebabFile, lowerFirst, snake } from "../../util/naming.js";
import {
  BASELINE_SECURITY_HEADERS,
  HSTS_HEADER,
  SECURE_TRANSPORT_ENV,
  SECURE_TRANSPORT_OFF_VALUES,
} from "../../util/security-headers.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import {
  e2ePackageName,
  projectPackageName,
  systemNamespace,
} from "../../util/system-namespace.js";
import { longClaimNames } from "../_expr/js-long.js";
import { contractAggregate, frontendAggregatesOfContract } from "../_frontend/aggregate-model.js";
import { buildApiModule, recordRefsToEntities } from "../_frontend/api-module.js";
import { authGateTsx, authSessionTs } from "../_frontend/auth-ui.js";
import { HIGHLIGHT_MODULE_VITE_TS } from "../_frontend/code-highlight.js";
import { valueObjectIndexOfContract } from "../_frontend/component-prop-type.js";
import {
  clientAggregates,
  clientFinds,
  clientProjections,
  clientWorkflows,
  contractUiOf,
  servesHistory,
} from "../_frontend/contract.js";
import { e2eHarnessFiles, e2eSignsIn } from "../_frontend/e2e-harness.js";
import {
  componentImportSpecifier,
  externComponentNamesOf,
  isExternPath,
} from "../_frontend/extern-shim.js";
import { formTextModuleTs } from "../_frontend/form-text-runtime.js";
import {
  renderI18nParams,
  renderLocaleCatalog,
  renderTranslatedCatalogs,
  type TranslationCatalogs,
} from "../_frontend/i18n-runtime.js";
import { LIB_SCHEMAS_PROV_TS, PROV_LINEAGE_SCHEMA_BLOCK } from "../_frontend/lib-schemas.js";
import { localeDir } from "../_frontend/locale-meta.js";
import { uiUsesLocaleSwitcher } from "../_frontend/locale-switcher-use.js";
import { LONG_MODULE_TS } from "../_frontend/long-module.js";
import { navPageNameFallbacks } from "../_frontend/menu-emitter.js";
import { MONEY_TEXT_SOURCE } from "../_frontend/money-format.js";
import { withExactSchemas } from "../_frontend/money-schema.js";
import { buildPageModuleIndex } from "../_frontend/page-identity.js";
import { pageNamesOfContract } from "../_frontend/page-names.js";
import { emitPageObjectsForUi } from "../_frontend/page-objects-emit.js";
import { buildProjectionsApiModule } from "../_frontend/projections-module.js";
import { renderRealtimeClient } from "../_frontend/realtime.js";
import { REFUSAL_TOAST_PATH } from "../_frontend/refusal-toast.js";
import {
  buildRoutesApiModule,
  needsSend,
  type RouteRead,
  type RouteWrite,
  sentThroughRoutes,
} from "../_frontend/routes-module.js";
import { routesModuleScope } from "../_frontend/routes-scope.js";
import { jsxChromeText as shellChromeText } from "../_frontend/shell-chrome.js";
import { brandTokens, prepareThemeFonts, withFontImports } from "../_frontend/theme-preparer.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { contractUsesMoney, contractUsesProvenance } from "../_frontend/usage-flags.js";
import { emitJsValueEqualsHelpers } from "../_frontend/value-equals.js";
import { workflowPageObjectsOfContract } from "../_frontend/workflow-page-object.js";
import {
  buildWorkflowsApiModule,
  workflowsModuleScopeOfContract,
} from "../_frontend/workflows-module.js";
import { withLiveRuleTexts } from "../_i18n/rule-text.js";
import { tidyTsModule } from "../_imports/tidy.js";
import { kitFile } from "../_kit/kit.js";
import { loadPack, resolvePackDir } from "../_packs/loader-fs.js";
import { packChromeCatalog } from "../_packs/pack-chrome.js";
import { isBuiltinFrozenPack } from "../_packs/pack-defects.js";
import { requireDesign } from "../_packs/require-design.js";
import { emitShellFiles, emitShellGlobs } from "../_packs/shell-emits.js";
import { ROUTER_PACKAGE } from "../_packs/stack-runtime.js";
import { spellLocals } from "../_symbols/ts-locals.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import { collectUiMessages, messageKey, pageKeyPrefix } from "../_walker/i18n-extract.js";
import { withScreenTexts } from "../_walker/screen-texts.js";
import { walkerModelOfContract } from "../_walker/walker-model.js";
import { renderAppsModule } from "./apps.js";
import { withAttemptKeys } from "./attempt-key.js";
import {
  E2E_TSCONFIG_JSON,
  e2ePackageJson,
  REACT_LIB_FORM_FAILURE_TSX,
  REACT_LIB_SCHEMAS_MONEY_TS,
  REACT_LIB_STRICT_FIELD_MAP_TS,
  REACT_LIB_ZOD_RESOLVER_BLANKS_TS,
  REACT_LIB_ZOD_RESOLVER_TS,
  reactLibApplyServerErrorsTs,
  reactLibFieldErrorTs,
  reactLibFormFailureTsx,
  reactLibUnseenValueTsx,
} from "./emit-templates.js";
import { REACT_ENUMS_PATH, renderEnumsModule, shareValueLists } from "./enums-module.js";
import {
  emitExternFrames,
  frameImports,
  subframeRoutesJsx,
  walkFrames,
  walkSubframes,
} from "./frames-emitter.js";
import { renderLocaleSwitcherModule } from "./locale-switcher.js";
import { deriveSidebarFromUi } from "./menu-emitter.js";
import { EXACT_DRAFT_MODULE_TSX, MONEY_DRAFT_MODULE_TSX, TYPED_AMOUNT_TS } from "./money-draft.js";
import {
  REACT_ORG_SWITCH_PATH,
  REACT_TENANT_LIB_PATH,
  renderOrgSwitchModule,
  renderTenantModule,
  withTenantHeaders,
} from "./org-switch.js";
import { PAGE_PER_PATH_PATH, PAGE_PER_PATH_TSX } from "./page-per-path.js";
import { keptStores, renderOwnStores, withoutSession, withPageUser } from "./page-user.js";
import { deriveExtraRoutesFromUi, emitPagesForUi } from "./pages-emitter.js";
import { publicPagesAuthGateTsx } from "./public-pages.js";
import { oneHopRef, R, tSlot } from "./react-symbols.js";
import { READ_FAILURE_PATH, reactLibReadFailureTsx } from "./read-failure.js";
import { buildRealtimeHandlers } from "./realtime-handlers-builder.js";
import { REACT_REF_LABEL, REACT_REF_LABEL_PATH, REF_LABEL_MARKER } from "./ref-label-runtime.js";
import { assertImportsResolve } from "./resolved-imports.js";
import { routeParamsModule } from "./route-params.js";
import { REACT_SORT_HEADER, REACT_SORT_HEADER_PATH, SORT_HEADER_MARKER } from "./sort-header.js";
import { StateTypes } from "./state-type.js";
import { renderZustandStoreModule } from "./store-builder.js";
import { defaultNavSections } from "./templating/preparers/app-shell.js";
import { renderAppShell, renderMain, renderShellFile, renderTheme } from "./templating/render.js";
import {
  REACT_LIB_TOAST_PATH,
  reactLibToast,
  reactRefusalToast,
  uiUsesToastEffect,
} from "./toast-runtime.js";
import { withoutActiveMark } from "./unread.js";
import { dropPackages, dropUnused } from "./unused.js";
import { tsxTarget } from "./walker/tsx-target.js";
import { DRAFT_PARAMS_PATH, draftParamsTs, WRITE_PATH, WRITE_TS } from "./write-runtime.js";

// ---------------------------------------------------------------------------
// React + React Query + Zod + Mantine generator.
//
// Emits a Vite-built SPA per web deployable whose ui renders React.  Every React
// deployable declares a `ui:` binding (enforced by validator rule
// `loom.web-deployable-missing-ui`); pages are emitted by walking
// `ui.pages` through the body walker.  The `scaffold` stdlib macro
// populates `ui.pages` for the bulk-CRUD case so authors don't
// hand-write per-aggregate List / New / Detail pages.
//
// API URLs are baked in at generation time from the target deployable's
// port (overridable via `import.meta.env.VITE_API_BASE_URL`).  The
// generated app uses `@hono/zod-openapi`-style Zod schemas matching the
// backend's wire shape, parsed at the boundary so response types are
// validated, not just trusted.
// ---------------------------------------------------------------------------

/** Options for the React generator's secondary entry point — used by
 *  the .NET orchestrator's fullstack branch where the React
 *  project becomes a sub-tree of the .NET project and the SPA calls
 *  its host's API on the same origin.
 *    - `apiBaseUrl`: overrides the computed `http://localhost:<port>`
 *      target URL.  Fullstack dotnet passes `"/api"` so the SPA hits
 *      its embedded API server on the same origin (.NET controllers
 *      get the matching `/api` route prefix).
 *    - `pathPrefix`: prepended to every emitted path.  Fullstack
 *      dotnet passes `"ClientApp/"` so the React project lands under
 *      the .NET project's `ClientApp/` directory; the Dockerfile
 *      multi-stage build then `npm run build`s it and copies the
 *      output into `wwwroot/`. */
export interface GenerateReactOptions {
  apiBaseUrl?: string;
  pathPrefix?: string;
  /** Sub-path the built bundle is *served* under (e.g. `"/app"` when a
   *  Phoenix host serves the SPA at `/app` via `Plug.Static`).  Sets the
   *  vite `base` (so `index.html` references `/app/assets/…`) and bakes
   *  the router basename so client-side routing resolves under it.
   *  Root-served hosts (dotnet/java `wwwroot`, standalone) leave it
   *  unset → byte-identical output. */
  basePath?: string;
  /** Top-level (workspace-wide) components, for the `--sourcemap` origins of
   *  the enriched-side entry; the components React renders are the contract's
   *  root components. */
  topLevelComponents?: import("../../ir/types/loom-ir.js").ComponentIR[];
  /** Generate-time source-map recorder (`--sourcemap`) — see
   *  `PlatformSurface.emitProject`'s doc comment.  Forwarded into
   *  `emitPagesForUi`'s context so the page/component loop can record
   *  whole-file regions alongside each `out.set(...)`. */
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
  /** The system's Frontend Contract (`src/ir/contract/`), when the caller has
   *  one. */
  frontendContract?: FrontendContract;
}

/** The React project of the frontend `host` describes, from the system's
 *  Frontend Contract alone (D-FRONTEND-CONTRACT). */
export function generateReactFromContract(
  contract: FrontendContract,
  host: FrontendHost,
  options: GenerateReactOptions = {},
): Map<string, string> {
  return withLiveRuleTexts(isLivePack(requireDesign(host)), () =>
    reactProject(contract, host, options),
  );
}

/** Whether `design` is a pack that still takes new rendering: a live built-in
 *  one, or the author's own. */
function isLivePack(design: string): boolean {
  const family = parseBuiltinDesignRef(design)?.family;
  return !(family && PACK_FAMILY_FACTS[family]?.frozen);
}

function reactProject(
  contract: FrontendContract,
  host: FrontendHost,
  options: GenerateReactOptions,
): Map<string, string> {
  const out = emissionSink("generator/react/from-contract");
  const contextNames = host.contexts;
  const contractUi = contractUiOf(contract);
  // Standalone react fetches the API same-origin via the relative
  // `/api` base; `vite dev` proxies it to the target backend (below),
  // docker-compose overrides via `VITE_API_BASE_URL`, and fullstack
  // dotnet passes `apiBaseUrl: "/api"` for its embedded same-origin API.
  const apiBaseUrl = options.apiBaseUrl ?? API_BASE_PATH;
  // `vite dev` same-origin proxy target: the standalone backend's dev
  // URL, so a relative `/api/*` fetch reaches it without CORS.
  const apiProxyTarget = `http://localhost:${host.target?.port ?? 8080}`;
  // A native `vite` run serves on this deployable's declared port.  Only a
  // standalone frontend (one that `targets:` a backend) has a port of its
  // own; a bundle embedded in a backend keeps the template default.
  const devPort = host.target ? host.port : undefined;
  // Sub-path the bundle is served under (Phoenix `/app`).  `viteBase`
  // is the trailing-slashed form vite wants (`/app/`); `basename` is
  // the slashless router basename.  Unset for root-served hosts.
  const basePath = options.basePath ?? host.basePath ?? "";
  const viteBase = basePath ? `${basePath}/` : undefined;
  const routerBasename = basePath || undefined;

  // Per-aggregate api modules + pages.
  const aggregates = clientAggregates(contract, contextNames);

  // Route list-page emission through the new template-pack
  // layer.  `deployable.design` is fully qualified by the lowering
  // pass (e.g. "mantine@v9") and is always declared.
  const design = requireDesign(host);
  const pack = loadPack(resolvePackDir(design, host.designBaseDir));
  const livePack = isLivePack(design);

  // Page metamodel routing.  Every deployable rendering a React ui declares a
  // `ui:` binding (validator rule `loom.web-deployable-missing-ui`
  // enforces this).  `ui` is the resolved UiIR; if a programmatic
  // IR bypasses the validator and produces such a deployable with
  // no `uiName`, that's a bug — fail loudly here rather than emit
  // a half-formed project.
  if (!host.uiName) {
    throw new Error(
      `Deployable '${host.deployable}' (React ui) has no 'ui:' binding. The validator should have caught this; an upstream pipeline (programmatic IR construction?) skipped the AST validator.`,
    );
  }
  const declaredUi = contractUi.uis.find((u) => u.name === host.uiName);
  if (!declaredUi) {
    throw new Error(
      `Deployable '${host.deployable}' (React ui) references ui '${host.uiName}' but no such ui is declared in the system.`,
    );
  }

  const ui = livePack ? withScreenTexts(declaredUi).ui : declaredUi;

  // Per-aggregate api modules — always emitted; 1:1 with the
  // aggregate inventory.  Page emission below walks the resolved
  // `ui.pages` for both pages and page-objects (single source).
  // A synthesized paged find is reachable only through the explicit route
  // the backend serves for it, so its hook binds to that route (or is absent).
  const perCallOps = namedInstanceWritesOf(contractUi.uis);
  for (const agg of aggregates) {
    const finds = clientFinds(contract, agg.name, host.serves);
    out.set(
      `src/api/${lowerFirst(agg.name)}.ts`,
      buildApiModule(contractAggregate(contract, agg.name, finds, "routed"), {
        finds,
        history: servesHistory(contract, agg.name),
        operations: contract.wire.operations,
        responses: contract.wire.responses,
        records: contract.wire.records,
        perCallOps,
        rulesSkipLeftOut: livePack,
        keepsUnsent: livePack,
        drafts: livePack,
      }),
    );
  }

  // The ui's tenant switcher, when it places one (`OrgSwitch`).
  const orgSwitch = contract.ui.orgSwitches?.find((o) => o.ui === ui.name);
  const workflows = [...clientWorkflows(contract, contextNames)].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  // Name-context for `classifyPage`: a page's kind is derived from
  // its role-scoped name + area against the served decls, not a stamped origin.
  const pageCtx = pageNamesOfContract(contract, contextNames);

  // Single codegen path: every `src/pages/...` file (scaffold-derived
  // OR explicit) routes through `emitPagesForUi` → walker.
  // Frontend auth guard (D-AUTH-OIDC, `auth: ui`): this deployable opts in
  // AND its target backend enforces auth (so `useSession()` / the verified claims
  // are available client-side).  Gates `page { requires … }` rendering below.
  const authUi = host.authUi;
  // The pages that show without sign-in, and what they reach; undefined when
  // the ui has none.
  const reached = authUi ? visitorReach(ui, contractUi.components) : undefined;
  const reach = reached && reached.pages.size > 0 ? reached : undefined;
  // i18n (M-T1.11 React runtime): when this UI has extractable user-visible
  // strings, page/component bodies emit `{t("<key>", "<default>")}` for literal
  // text slots (keyed to the catalog) and the app ships an `src/i18n.ts` shim +
  // `src/locales/en.json`.  Empty catalog → no translation runtime, output
  // byte-identical to pre-i18n.  User-visible text is escaped at RUNTIME by
  // React (a `t()` return in a JSX text node), not at compile time — safe, and
  // the reason the emitted default keeps its raw source form.
  const i18nEnabled =
    collectUiMessages(ui).length > 0 || uiUsesLocaleSwitcher(ui, contractUi.components);
  // Whether the app ships two or more locales (the source plus at least one
  // translated catalog) — the condition for the shell header's switcher.  Set
  // where the translated catalogs are emitted, below.
  let localeSwitchable = false;
  // Pack-DECLARED chrome rides the SAME gate: on only for a UI that is already
  // translatable by its authored strings, so a string-less app never grows a
  // runtime it doesn't need and its output stays byte-identical.
  pack.setChromeI18n(i18nEnabled);
  const packChrome = packChromeCatalog(pack.manifest, { ownFrame: replacesShell(ui) });
  const formScope = {
    model: walkerModelOfContract(contract, contextNames, "contexts", "routed"),
    sentences: pack.manifest.sentenceChrome ?? [],
    implicitModelText: tsxTarget.modelTextImplicitSites === true,
    pickerLabels: livePack ? ("all" as const) : undefined,
    sessionView: authUi,
    signInNotice: authUi,
    crashPanel: pack.manifest.crashPanel === true,
    readFailures: livePack,
    liveProblems: true,
    errorTexts: livePack,
    drafts: livePack,
    menuPageNames: navPageNameFallbacks(ui, pageCtx),
  };
  const emitCtx = {
    pageNames: pageCtx,
    valueObjects: valueObjectIndexOfContract(contract, contextNames),
    workflowPageObject: workflowPageObjectsOfContract(
      contract,
      contextNames,
      livePack
        ? new Map(ui.pages.flatMap((p) => (p.route ? [[p.name, p.route] as const] : [])))
        : undefined,
    ),
    pack,
    topLevelComponents: contractUi.components,
    authUi,
    ...(reach ? { visitors: reach } : {}),
    sourcemap: options.sourcemap,
    ...(options.sourceOrigins ? { sourceOrigins: options.sourceOrigins } : {}),
    i18nEnabled,
    walkerModel: walkerModelOfContract(contract, contextNames, "aggregates", "routed"),
    frontendAggregate: frontendAggregatesOfContract(contract, "routed"),
  };
  if (i18nEnabled) {
    // The source-language catalog, then every TRANSLATED catalog `ddd i18n`
    // produced (scoped to this ui's keys, `TODO:` values already dropped by
    // the loader).  The shim imports and registers exactly the locales emitted
    // here, so what the translator wrote is what the app can resolve — with no
    // translator tree the list is empty and the shim is byte-identical.
    out.set(
      `src/locales/${host.sourceLocale}.json`,
      renderLocaleCatalog(ui, packChrome, formScope),
    );
    const translated = renderTranslatedCatalogs(
      ui,
      options.translations,
      packChrome,
      host.sourceLocale,
      formScope,
      livePack ? contextNames : [],
    );
    for (const [locale, content] of translated) {
      out.set(`src/locales/${locale}.json`, content);
    }
    out.set("src/i18n.ts", kitFile("react", "src/i18n.ts"));
    out.set(
      "src/i18n.params.ts",
      renderI18nParams(systemNamespace(host.system), [...translated.keys()], host.sourceLocale),
    );
    // The React binding of that store (`useLocale`, `LocaleSwitcher`).
    out.set("src/lib/locale-switcher.tsx", renderLocaleSwitcherModule());
    localeSwitchable = [...translated.keys()].some((l) => l !== host.sourceLocale);
  }
  const pages = emitPagesForUi(ui, emitCtx);
  for (const [path, content] of pages) out.set(path, content);
  if ([...pages.values()].some((c) => c.includes("lib/route-params"))) {
    out.set("src/lib/route-params.tsx", routeParamsModule(i18nEnabled));
  }
  const pageObjects = emitPageObjectsForUi(ui, emitCtx, {
    walkerTarget: tsxTarget,
    everyBody: true,
    spellPath: kebabFile,
    rowLink: "href",
    fillsOptional: livePack,
  });
  for (const [path, content] of pageObjects) out.set(path, content);

  // Store modules (named-actions-and-stores.md §3, Stage 5) — one Zustand
  // module per `store Cart { … }` at `src/stores/<snake>.ts`.  Page/component
  // shells import these (`../stores/cart`) and bind the hook per used member.
  // Under a sign-in, a store the browser keeps belongs to the user who filled it.
  const ownStores = livePack && authUi ? keptStores(ui.stores) : [];
  for (const store of ui.stores) {
    out.set(
      `src/stores/${kebabFile(snake(store.name))}.ts`,
      renderZustandStoreModule(
        store,
        systemNamespace(host.system),
        livePack
          ? new StateTypes(new Set(pageCtx.aggregateNames), emitCtx.valueObjects)
          : undefined,
        livePack
          ? {
              pack,
              model: emitCtx.walkerModel,
              apiParams: ui.apiParams,
              awaiting: awaitingStoreActions(ui),
            }
          : undefined,
        livePack && i18nEnabled ? `${ui.name}.store.${store.name}` : undefined,
        ownStores.includes(store),
      ),
    );
  }

  // Workflow UI — the shared workflows API module is 1:1 with the
  // workflow inventory; emit it regardless of the page-emission
  // path.  Pages + page-objects emit through `emitPagesForUi` /
  // `emitPageObjectsForUi`.
  const clientWfs = clientWorkflows(contract, contextNames);
  if (clientWfs.length > 0) {
    out.set(
      "src/api/workflows.ts",
      buildWorkflowsApiModule(
        clientWfs,
        workflowsModuleScopeOfContract(contract, contextNames, host.serves),
        { drafts: livePack },
      ),
    );
  }

  // Query-time projection clients (M-T1.3) — one shared module, 1:1
  // with the frontend-readable projection inventory.  Emitted only when the
  // deployable actually serves one, so a projection-free app stays
  // byte-identical.
  const clientProjs = clientProjections(contract, contextNames);
  const routeReads = routeReadsOf(ui);
  const returned = new Set(routeReads.flatMap((r) => namedTypes(r.returnType)));
  const rowsOnly = [
    ...(contract.wire.foldedProjections ?? []).filter(
      (p) => [...contextNames].includes(p.context) && returned.has(p.name),
    ),
    ...handWrittenRecords(contract, returned),
  ];
  if (clientProjs.length > 0 || rowsOnly.length > 0) {
    out.set(
      "src/api/projections.ts",
      buildProjectionsApiModule(
        clientProjs,
        {
          enums: contract.wire.enums,
          valueObjects: contract.wire.valueObjects,
          usesMoney: contractUsesMoney(contract, contextNames),
        },
        { rowsOnly, live: livePack },
      ),
    );
  }

  const routeWrites = livePack
    ? routeWritesOf([...awaitingHosts(ui), ...contractUi.components])
    : [];
  if (routeReads.length + routeWrites.length > 0) {
    const listed = clientProjs.filter((p) => p.many).map((p) => p.name);
    const scope = routesModuleScope(
      contract,
      out,
      listed,
      new Set(pageCtx.aggregateNames),
      emitCtx.valueObjects,
      emitCtx.walkerModel.homes,
    );
    out.set("src/api/routes.ts", buildRoutesApiModule(routeReads, scope, { writes: routeWrites }));
  }

  for (const [path, content] of e2eHarnessFiles(
    ui,
    pageCtx,
    e2eSignsIn(authUi, host),
    livePack ? { port: host.port } : undefined,
  )) {
    out.set(path, content);
  }
  out.set("e2e/package.json", e2ePackageJson(e2ePackageName(host.system, host.deployable)));
  out.set("e2e/tsconfig.json", E2E_TSCONFIG_JSON);

  // `authUi` computed above (before page emission, which consumes it for the
  // `page { requires … }` gate).  Drives the session client + route guard emits.
  // A frozen pack keeps the client it was frozen with.
  const kitSource = kitFile("react", "src/api/client.ts");
  const keyed = livePack ? withAttemptKeys(kitSource, routeWrites.some(needsSend)) : kitSource;
  const kitClient = !livePack ? keyed : authUi ? withPageUser(keyed) : withoutSession(keyed);
  out.set("src/api/client.ts", orgSwitch ? withTenantHeaders(kitClient) : kitClient);
  out.set(
    "src/api/client.params.ts",
    finalizeFrontendModule(
      [
        i18nEnabled ? `${tSlot()}\n\n` : "",
        `export const HAS_AUTH_UI: boolean = ${authUi};\n`,
        `export const localeHeader: (() => string) | undefined = ${i18nEnabled ? oneHopRef("../i18n", "getLocale") : "undefined"};\n`,
      ].join(""),
      "src/api/client.params.ts",
    ),
  );
  out.set("src/api/config.ts", kitFile("react", "src/api/config.ts"));
  out.set(
    "src/api/config.params.ts",
    `export const DEFAULT_API_BASE = ${JSON.stringify(apiBaseUrl)};\nexport const DEFAULT_MAX_UPLOAD_BYTES: number | undefined = ${host.maxUploadBytes};\n`,
  );
  if (authUi) {
    out.set("src/auth/session.ts", authSessionTs(longClaimNames(contract.ui.user?.fields ?? [])));
    out.set(
      "src/auth/AuthGate.tsx",
      reach
        ? publicPagesAuthGateTsx(pageAccess(ui), {
            i18n: i18nEnabled,
            tenantSwitch: orgSwitch !== undefined,
            routerPackage: ROUTER_PACKAGE,
            ownStores: ownStores.length > 0,
          })
        : authGateTsx(i18nEnabled, orgSwitch !== undefined, livePack, ownStores.length > 0),
    );
    if (ownStores.length > 0) {
      out.set(
        "src/auth/own-stores.ts",
        renderOwnStores(
          ownStores,
          systemNamespace(host.system),
          (s) => kebabFile(snake(s.name)),
          reach !== undefined,
        ),
      );
    }
  }
  // Realtime SSE client (channels.md Part I): when the targeted backend
  // exposes the realtime wire (any `delivery: broadcast` channel; Hono is
  // the only backend serving GET /realtime/events so far), emit the
  // EventSource subscription helper.  Pack-agnostic shared shell file —
  // user code (and the future `on <channel>.<Event>` handlers) consume it.
  const realtimeTypes = host.realtime.eventTypes;
  const listens = (ui.notifications?.length ?? 0) + (ui.readModelListeners?.length ?? 0) > 0;
  if (realtimeTypes.length > 0) {
    out.set(
      "src/api/realtime.ts",
      // Stream credential from the shared realtime plan (M-T4.12 RULE 2) — the
      // SAME `auth: ui` / `auth: required` gate the api client's
      // `credentials: "include"` rides, so the SSE stream authenticates exactly
      // like an ordinary API call instead of 401-ing on an authenticated deployable.
      renderRealtimeClient(
        realtimeTypes,
        "API_BASE_URL",
        host.realtime.credential,
        livePack && listens,
        livePack && authUi,
      ),
    );
  }
  // Live-event handlers (`on <channel>.<Event>(e) { toast(…) }`) —
  // rendered as one renderless component App mounts at its root.
  // Gated on the wire actually existing for this deployable.
  const hasRealtimeHandlers = realtimeTypes.length > 0 && listens;
  if (hasRealtimeHandlers) {
    out.set(
      "src/components/RealtimeHandlers.tsx",
      buildRealtimeHandlers(ui, pack, livePack, routeReads.length > 0),
    );
  }
  // The `toast(<msg>)` page effect (docs/page-metamodel.md §15) — an `action`
  // body or an `Action { …, then: … }` slot.  The walker renders it as a bare
  // `toast(...)` call, so the project has to declare the symbol or the page
  // does not type-check (F3).  Emitted only when a page/component actually
  // reaches it: the realtime `on <chan>.<Event>` path has its own pack-shaped
  // toast and does not want this module.
  if (uiUsesToastEffect(ui)) {
    out.set(REACT_LIB_TOAST_PATH, reactLibToast(pack, livePack));
  }
  // Frontend observability: a namespaced loglevel logger + a top-level
  // error boundary.  Both are pack-agnostic shared shell files; main.tsx
  // (per pack) mounts the boundary and the api client logs through the
  // logger.  Output flows through console.* so the playground App-log
  // stream and Playwright console capture pick it up.
  if (livePack) {
    for (const file of ["use-action", "attempt-key", "draft"]) {
      const path = `src/platform/${file}.ts`;
      out.set(path, kitFile("react", path));
    }
    out.set(DRAFT_PARAMS_PATH, draftParamsTs(host.dedupesRequests === true));
    out.set(WRITE_PATH, WRITE_TS);
    if ([...out.values()].some((text) => text.includes('/platform/use-cell"')))
      out.set("src/platform/use-cell.ts", kitFile("react", "src/platform/use-cell.ts"));
  }
  out.set("src/logger.ts", kitFile("react", "src/logger.ts"));
  // The ROOT boundary sits OUTSIDE App.tsx, so it can't reuse the app-shell's
  // chrome tokens — it takes its own `chrome.rootErrorTitle` (its raw string
  // carries a full stop that the in-shell heading doesn't) and its own gated
  // `t` import, since it is a separate module.
  out.set("src/ErrorBoundary.tsx", kitFile("react", "src/ErrorBoundary.tsx"));
  const rootTitle = shellChromeText("rootErrorTitle", i18nEnabled, R.t);
  out.set(
    "src/ErrorBoundary.params.ts",
    finalizeFrontendModule(
      i18nEnabled
        ? `${tSlot()}\n\nexport const rootErrorTitle = (): string => ${rootTitle.slice(1, -1)};\n`
        : `export const rootErrorTitle = (): string => ${JSON.stringify(rootTitle)};\n`,
      "src/ErrorBoundary.params.ts",
    ),
  );
  out.set(
    "src/lib/format.tsx",
    renderShellFile("format-helpers", { moneySource: MONEY_TEXT_SOURCE, i18nEnabled }, pack),
  );
  // Frontend ACL shared utilities — pack-agnostic, emitted into every
  // React project.  `strict-field-map.ts` is type-only (zero runtime
  // cost; erased at compile time).  `apply-server-errors.ts` decodes
  // RFC 7807 ProblemDetails 422 responses into per-field RHF errors
  // via the per-action FieldMap instance the form walker passes in.
  // See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/frontend-acl.md.
  out.set("src/lib/strict-field-map.ts", REACT_LIB_STRICT_FIELD_MAP_TS);
  out.set("src/lib/apply-server-errors.ts", reactLibApplyServerErrorsTs(i18nEnabled, livePack));
  out.set(
    "src/lib/form-failure.tsx",
    livePack ? reactLibFormFailureTsx(i18nEnabled) : REACT_LIB_FORM_FAILURE_TSX,
  );
  if (livePack) out.set(READ_FAILURE_PATH, reactLibReadFailureTsx(i18nEnabled));
  if (livePack) out.set("src/lib/unseen-value.tsx", reactLibUnseenValueTsx(i18nEnabled));
  out.set(REFUSAL_TOAST_PATH, reactRefusalToast(pack, livePack));
  out.set("src/lib/field-error.ts", reactLibFieldErrorTs(i18nEnabled, livePack));
  out.set(
    "src/lib/zod-resolver.ts",
    livePack ? REACT_LIB_ZOD_RESOLVER_BLANKS_TS : REACT_LIB_ZOD_RESOLVER_TS,
  );
  // Theme — every generated app gets a tasteful baseline (indigo
  // primary, medium radius, Inter font) so the bare-Mantine
  // "construction site" look is gone by default.  System-level
  // `theme { ... }` blocks override the baseline through the
  // pack's "theme" template; the generated file always exists and
  // main.tsx always wires `<MantineProvider theme={theme}>`.
  out.set("src/theme.ts", renderTheme(host.theme, pack));
  // Vite ambient types — declares `*.css` (and other asset) modules so the
  // pack's side-effect style imports (`import "@mantine/core/styles.css"`)
  // type-check.  Required since TypeScript 6 (TS2882: side-effect imports of
  // non-code modules need a declaration); harmless on earlier versions.
  out.set("src/vite-env.d.ts", '/// <reference types="vite/client" />\n');
  // A web font the theme names is bundled: its Fontsource package is a
  // dependency and the entry loads its stylesheets.
  const themeFonts = prepareThemeFonts(host.theme, pack.manifest.name);
  out.set(
    "src/main.tsx",
    withFontImports(
      renderMain(pack, routerBasename, authUi, routeReads.length > 0, i18nEnabled),
      themeFonts,
    ),
  );
  // Explicit pages with non-conventional names need
  // to register their import + route in App.tsx so React Router
  // can mount them.  Pages that override a scaffolded shape at the
  // conventional name keep the conventional path and are routed
  // by the per-aggregate / -workflow loop in
  // `prepareAppShellVM`.  Pages under `frame: none` go to a
  // separate `outOfShell` channel that mounts as sibling routes
  // outside the AppShell chrome.
  const extraRouteSplit = deriveExtraRoutesFromUi(ui, contractUi.components, pageCtx);
  const extraRoutes = extraRouteSplit.inShell;
  const outOfShellRoutes = extraRouteSplit.outOfShell;
  // Menu links to a gated page render behind that page's gate.
  const navGates = navLinkGates(ui, authUi);
  // The `frame:` clauses: the ui's own replaces the default shell, an area's
  // becomes a layout route of its own (`frames-emitter.ts`).
  const walkedFrames = walkFrames(ui, pack, contractUi.components, i18nEnabled, navGates, reach);
  const uiFrame = walkedFrames.find((f) => f.key === "");
  for (const [path, content] of emitExternFrames(ui, {
    authUi,
    i18nEnabled,
    sourceLocale: host.sourceLocale,
    routerPackage: ROUTER_PACKAGE,
    ...(reach ? { reach } : {}),
  })) {
    out.set(path, content);
  }
  const areaFrameLayouts = walkedFrames
    .filter((f) => f.key !== "")
    .map((f) => ({
      name: f.name.replace(/Layout$/, ""),
      usesNavigate: f.usesNavigate,
      usesCurrentUser: f.usesCurrentUser,
      visitors: f.visitors,
      storeDecls: f.storeDecls,
      routes: extraRouteSplit.areaFrames.get(f.key) ?? [],
      frameJsx: f.jsx,
      subframesJsx: subframeRoutesJsx(
        extraRouteSplit.subframed,
        { kind: "areaFrame", key: f.key },
        8,
      ),
    }));
  // An area's `subframe:` is a layout route inside the frame that wraps its pages.
  const walkedSubframes = walkSubframes(
    ui,
    pack,
    contractUi.components,
    i18nEnabled,
    navGates,
    reach,
  );
  const subframeShell = {
    layouts: walkedSubframes.map((s) => ({
      name: s.name,
      key: s.key,
      jsx: s.jsx,
      usesNavigate: s.usesNavigate,
      usesCurrentUser: s.usesCurrentUser,
      visitors: s.visitors,
      storeDecls: s.storeDecls,
    })),
    routes: extraRouteSplit.subframed.flatMap((g) => g.routes),
    shellRoutesJsx: subframeRoutesJsx(extraRouteSplit.subframed, { kind: "shell" }, 8),
    outOfShellRoutesJsx: subframeRoutesJsx(extraRouteSplit.subframed, { kind: "outOfShell" }, 6),
  };
  const namedLayouts = areaFrameLayouts;
  const layoutImports = [
    ...frameImports(
      [...walkedFrames, ...walkedSubframes],
      externComponentNamesOf(contractUi.components, ui.components),
      uiFrame === undefined,
      componentImportSpecifier,
    ),
  ];

  // App.tsx's per-aggregate / -workflow route block emits
  // imports for scaffold-derived page files (`./pages/<plural>/list`,
  // etc.).  Those files exist only when the ui declared `scaffold:`
  // covering the target — explicit-page-only uis (no scaffold) would
  // otherwise produce dangling imports and duplicate identifiers
  // alongside the explicit-page extraRoutes.  Filter the lists down to
  // the targets that the ui actually scaffolded.
  const kindOf = (p: (typeof ui.pages)[number]) => classifyPage(p, pageCtx);
  const scaffoldedAggregates = aggregates.filter((agg) =>
    ui.pages.some((p) => {
      const k = kindOf(p);
      return k.kind === "aggregate-list" && k.aggregateName === agg.name;
    }),
  );
  const scaffoldedWorkflows = workflows.filter((wf) =>
    ui.pages.some((p) => {
      const k = kindOf(p);
      return k.kind === "workflow-form" && k.workflowName === wf.name;
    }),
  );
  // Observable workflows (workflow-instance-visibility.md) — those whose
  // scaffold produced read-only instance pages.  A superset of the form set in
  // one direction (an event-triggered-only saga has instance pages but no
  // form), so it's derived independently.
  const observableWorkflows = workflows.filter((wf) =>
    ui.pages.some((p) => {
      const k = kindOf(p);
      return k.kind === "workflow-instances-list" && k.workflowName === wf.name;
    }),
  );

  // Whether the scaffold expander synthesised a `Home` page (only
  // happens when the ui declared at least one scaffold).
  const hasScaffoldHome = ui.pages.some((p) => kindOf(p).kind === "home");
  // Same for the `WorkflowsIndex` singleton index page:
  // it is only synthesised by the scaffold macro, so an explicit-page
  // ui with a workflow page but no scaffold has none.  The App shell
  // must then skip the `/workflows` index import+route or
  // it dangles against a missing `./pages/workflows/index` module (TS2307) —
  // the per-workflow pages still mount.
  const hasWorkflowsIndex = ui.pages.some((p) => kindOf(p).kind === "workflows-index");

  // The ui's own custom pages are MERGED into the default Aggregates / Workflows
  // grouping.  `sidebarOverride` is `undefined` only when nothing is
  // derivable; the AppShell preparer then falls back to its own default shape.
  const sidebarOverride = deriveSidebarFromUi(
    ui,
    pageCtx,
    authUi,
    defaultNavSections(
      scaffoldedAggregates,
      scaffoldedWorkflows,
      ui.pages,
      authUi,
      reach?.frames.has("") ?? false,
    ),
    { nameLabelKeys: true, visitors: reach?.frames.has("") ?? false },
  );

  const hasNew = (aggregate: string): boolean =>
    ui.pages.some((p) => {
      const k = kindOf(p);
      return k.kind === "aggregate-new" && k.aggregateName === aggregate;
    });
  out.set(
    "src/App.tsx",
    renderAppShell(
      scaffoldedAggregates.map((a) => ({ name: a.name, hasNew: hasNew(a.name) })),
      scaffoldedWorkflows,
      host.system,
      sidebarOverride,
      extraRoutes,
      pack,
      hasScaffoldHome,
      outOfShellRoutes,
      namedLayouts,
      layoutImports,
      observableWorkflows,
      hasRealtimeHandlers,
      hasWorkflowsIndex,
      authUi,
      i18nEnabled,
      // Where each conventional page ACTUALLY landed.  The shell's
      // per-aggregate / -workflow loops must NOT rebuild
      // `./pages/<plural>/list` by convention: that diverges from
      // `page.emitPath` the moment the author re-declares a scaffold page
      // inside an `area { … }`, and the shell then imports the scaffolded
      // module while the author's page becomes a silently unreachable file.
      buildPageModuleIndex(ui, pageCtx),
      // The ui's pages, so a DEFAULT sidebar entry inherits the `requires`
      // gate of the page it links to (M-T3.15-C3): a scaffolded List page
      // clones the `find all … requires` gate that guards the very read it
      // makes, so an ungated default entry advertised a route the backend
      // refuses.
      ui.pages,
      localeSwitchable,
      uiFrame && {
        jsx: uiFrame.jsx,
        notFoundJsx: uiFrame.notFoundJsx,
        usesNavigate: uiFrame.usesNavigate,
        usesCurrentUser: uiFrame.usesCurrentUser,
        visitors: uiFrame.visitors,
        storeDecls: uiFrame.storeDecls,
      },
      subframeShell,
      orgSwitch !== undefined,
      reach && { shell: reach.frames.has(""), liveVisitors: host.realtime.visitors },
      externComponentNamesOf(contractUi.components, ui.components),
    ),
  );
  if (livePack) out.set(PAGE_PER_PATH_PATH, PAGE_PER_PATH_TSX);
  if (orgSwitch) {
    out.set(REACT_TENANT_LIB_PATH, renderTenantModule(orgSwitch));
    out.set(
      REACT_ORG_SWITCH_PATH,
      renderOrgSwitchModule(orgSwitch, i18nEnabled, reach !== undefined),
    );
  }
  // The gateway's apps, when a page or layout renders `Apps {}`.
  if ([...out.values()].some((c) => c.includes('lib/apps"'))) {
    out.set("src/lib/apps.tsx", renderAppsModule(i18nEnabled));
  }
  // Home is synthesised by the scaffold expander whenever the
  // ui declares `has pages(…)`.  Explicit-page-only uis
  // (no scaffold) produce no Home page and the AppShell preparer
  // skips the `/` route — the user's explicit `/`-routed page (if
  // any) takes its place.

  // `decimal.js` is conditional in the React package.json — only
  // pulled in when at least one served context uses a money field /
  // expression.  Mirrors the Hono backend's conditional dep gate.
  // A page or store that spells a `Decimal` of its own (a money route
  // parameter, a value object with an amount in a state) needs it too.
  const usesMoney =
    contractUsesMoney(contract, contextNames) ||
    uiUsesMoney(ui) ||
    [...(isBuiltinFrozenPack(pack.manifest.name) ? pages : out).values()].some((c) =>
      c.includes('from "decimal.js"'),
    );
  // Provenance surfaces the co-located lineage sibling on the wire (a
  // `provLineageSchema` field on the provenanced aggregate's response), so the
  // scaffold's `ProvenanceInfo` "?" disclosure has a typed lineage to read.
  const usesProvenance = contractUsesProvenance(contract, contextNames);
  // Shared `src/lib/schemas.ts` — the precise-decimal `moneySchema` and/or the
  // `provLineageSchema` lineage carrier.  A money-only project stays
  // byte-identical (money template verbatim); provenance appends its export
  // block (money already imports `z`) or, money-free, ships the standalone
  // provenance file.  Emitted only when something in the project uses either.
  // The form text-parse rule every form's request schema parses through.
  out.set("src/lib/form-text.ts", formTextModuleTs("zod", "number", livePack));
  if (usesMoney || usesProvenance) {
    const sized = [...out.values()].some((c) =>
      /\b(exact(Text|TextOpt|Value)|sentDecimal)\(/.test(c),
    );
    if (sized) out.set("src/lib/typed-amount.ts", TYPED_AMOUNT_TS);
    if ([...pages.values()].some((c) => c.includes("lib/money-draft"))) {
      out.set("src/lib/money-draft.tsx", sized ? EXACT_DRAFT_MODULE_TSX : MONEY_DRAFT_MODULE_TSX);
    }
    let schemas = usesMoney
      ? sized
        ? withExactSchemas(REACT_LIB_SCHEMAS_MONEY_TS)
        : REACT_LIB_SCHEMAS_MONEY_TS
      : "";
    if (usesProvenance) {
      schemas = usesMoney ? `${schemas}\n${PROV_LINEAGE_SCHEMA_BLOCK}` : LIB_SCHEMAS_PROV_TS;
    }
    out.set("src/lib/schemas.ts", schemas);
  }
  // `Chart` pulls in the pack's chart library (mantine v9: `@mantine/charts` +
  // its recharts peer) only when some page/component actually renders one —
  // same detect-once conditional-dep contract as `usesMoney` above.  Only the
  // mantine v9 `package-json.hbs` references the flag today.
  const usesChart = uiUsesChart(ui);
  // Pages that render `CodeBlock { ... }` pull in the VENDORED highlighter —
  // the `highlight.js` dependency plus the `src/lib/highlight.ts` module that
  // arms it, both gated on this one per-deployable flag exactly as
  // `decimal.js` is gated on `usesMoney`.  (It used to gate a CDN `<script>`
  // in `index.html`; a generated app must build and run air-gapped.)
  const usesCodeBlock = uiUsesCodeBlock(ui, contractUi.components);
  if (usesCodeBlock) out.set("src/lib/highlight.ts", HIGHLIGHT_MODULE_VITE_TS);
  out.set(
    "package.json",
    renderShellFile(
      "package-json",
      {
        packageName: projectPackageName(host.system, host.deployable),
        usesMoney,
        usesChart,
        usesCodeBlock,
        fontPackages: themeFonts.fontPackages,
      },
      pack,
    ),
  );
  out.set("tsconfig.json", renderShellFile("tsconfig", {}, pack));
  out.set("tsconfig.node.json", renderShellFile("tsconfig-node", {}, pack));
  out.set(
    "vite.config.ts",
    renderShellFile(
      "vite-config",
      {
        base: viteBase,
        apiProxyTarget,
        port: devPort,
        securityHeaders: Object.fromEntries(BASELINE_SECURITY_HEADERS),
        hstsName: HSTS_HEADER[0],
        hstsValue: HSTS_HEADER[1],
        secureTransportEnv: SECURE_TRANSPORT_ENV,
        secureTransportOff: SECURE_TRANSPORT_OFF_VALUES,
      },
      pack,
    ),
  );
  // `usesCodeBlock` also rides into the shell HTML — as the second module
  // entry (`/src/lib/highlight.ts`) Vite bundles and links the theme CSS for,
  // not as a CDN script tag.
  out.set(
    "index.html",
    renderShellFile(
      "index-html",
      { ...prepareIndexHtmlVM(host, ui, i18nEnabled), usesCodeBlock },
      pack,
    ),
  );
  out.set("Dockerfile", renderShellFile("dockerfile", {}, pack));
  out.set(".dockerignore", renderShellFile("dockerignore", {}, pack));
  // `@hookform/resolvers` 5.x declares two mutually-exclusive optional
  // peer deps (`valibot@^1` vs the `@typeschema/valibot@^0.39` branch);
  // npm's optional-peer resolver intermittently drags in the conflicting
  // graph and aborts `npm install` with ERESOLVE — even though this app
  // only ever imports `zodResolver` and never touches valibot.  Pinning
  // `legacy-peer-deps` makes the install deterministic across registry
  // drift (this exact conflict red-lined the conformance-full and a11y
  // nightlies for two days, then "recovered" on its own — the classic
  // signature of an unpinned optional-peer bug).  It only relaxes peer-
  // range resolution; tsc / vite build still catch real emitted-code
  // breakage, so the build gates keep their teeth.
  out.set(".npmrc", "# Auto-generated.\nlegacy-peer-deps=true\n");
  out.set("certs/.gitkeep", "");

  // Pack-specific extras — declared by the pack itself in
  // `pack.json`'s `shellFiles` and `shellGlobs` maps.  Mantine
  // ships neither (its theming is JS-only via createTheme); shadcn
  // ships `tailwind-config` / `postcss-config` / `globals-css` /
  // `lib-utils` plus the `components-ui-*` glob for its source-
  // imported component library.  Custom packs declare their own
  // file mappings here without touching this file.
  // The `IdLink` reference-label child — emitted only when a rendered page or
  // component actually wraps a link in it, so its file and its import cannot
  // dangle apart.
  if ([...out.values()].some((c) => c.includes(REF_LABEL_MARKER))) {
    out.set(REACT_REF_LABEL_PATH, REACT_REF_LABEL);
  }
  if ([...out.values()].some((c) => c.includes(SORT_HEADER_MARKER))) {
    out.set(REACT_SORT_HEADER_PATH, REACT_SORT_HEADER);
  }
  if (livePack) shareValueLists(out, emitCtx.walkerModel);
  const enums = renderEnumsModule(out, emitCtx.walkerModel);
  if (enums) out.set(REACT_ENUMS_PATH, enums);
  // A `long` has its JSON form from this module, so the entry loads it first.
  if (holdsLong(ui) || [...out.values()].some((c) => /"\.[./]*(?:\/lib)?\/long"/.test(c))) {
    out.set("src/lib/long.ts", LONG_MODULE_TS);
    out.replace("src/lib/form-text.ts", formTextModuleTs("zod", "digits", livePack));
    out.replace("src/main.tsx", `import "./lib/long";\n${out.get("src/main.tsx")}`);
  }
  const packFiles = new Map<string, string>();
  emitShellFiles(pack, packFiles, {
    brand: brandTokens(host.theme),
    fontFamily: host.theme?.fontFamily,
  });
  emitShellGlobs(pack, packFiles);
  for (const [path, content] of packFiles) out.set(path, content);

  // Value-object `==` in a page body renders `valueEquals(…)`; define it
  // in every finished file that calls it (`_frontend/value-equals.ts`).
  emitJsValueEqualsHelpers(out, "__valueEquals__0");

  if (livePack) {
    // The theme the model declares, and what the author's own pack writes.
    const packed = parseBuiltinDesignRef(design) !== null;
    const kept = !packed ? [...packFiles.keys()] : [];
    if (host.theme || kept.length > 0) kept.push("src/theme.ts");
    // The host of an embedded app takes no browser tests, so nothing they name counts.
    if (options.pathPrefix)
      for (const p of [...out.keys()]) if (p.startsWith("e2e/")) out.delete(p);
    out.replace("src/App.tsx", withoutActiveMark(out.get("src/App.tsx")!));
    for (const [path, text] of [...out])
      if (/^src\/.*\.tsx?$/.test(path) && !packFiles.has(path))
        out.replace(path, tidyTsModule(text, { oneLine: true }));
    dropUnused(out, new Set(kept));
    // An author's own pack lists its packages itself, and what a hand-written file
    // imports is not there to be read.
    const handWritten = [...out].some(([p, t]) => isExternPath(p) || containsHatchTag(t));
    if (packed && !handWritten) dropPackages(out);
  }

  if (pack.references) assertImportsResolve(new Map(out));

  // Path-prefix transform — applied once at the end so the per-page
  // emitters, pack shellFiles, shellGlobs, e2e harness, and every
  // `out.set(...)` above stay path-agnostic.  Empty prefix is a
  // no-op (default for standalone react); fullstack dotnet passes
  // `"ClientApp/"` to land the project under the .NET project's
  // ClientApp/ directory.
  const pathPrefix = options.pathPrefix ?? "";
  // The locals the emitters reserve are spelled as words (`_symbols/ts-locals.ts`).
  for (const [path, content] of [...out])
    if (/\.tsx?$/.test(path))
      out.replace(path, spellLocals(livePack ? withFileNames(content) : content));
  if (pathPrefix === "") return out;
  const prefixed = emissionSink("generator/react/from-contract");
  for (const [path, content] of out) {
    prefixed.set(`${pathPrefix}${path}`, content);
  }
  return prefixed;
}

// ---------------------------------------------------------------------------
// index.html shell — page metadata + favicon projection.
//
// The landing page (`landingPage`) is the source of the static title and metadata;
// any other page declaring metadata is refused (`loom.page-metadata-misplaced`).
//
// The favicon path on the deployable is platform-neutral text — the
// generator emits the path verbatim into `<link rel="icon" href="…">`.
// Users are responsible for placing the referenced file at the URL
// (typically by dropping it under `public/`).
// ---------------------------------------------------------------------------

interface IndexHtmlVM {
  title: string;
  /** Catalog key of the static `title` — set under i18n, for a literal title. */
  titleKey?: string;
  lang: string;
  dir?: string;
  description?: string;
  ogImage?: string;
  canonical?: string;
  favicon?: string;
}

function prepareIndexHtmlVM(host: FrontendHost, ui: UiIR, i18nEnabled: boolean): IndexHtmlVM {
  const page = landingPage(ui.pages);
  // Fallback order: the landing page's own static `title:`, then the SYSTEM
  // name, then the deployable's.  The deployable name is an infrastructure
  // identifier (`webApp`) — it named the browser tab of every scaffolded app,
  // which is the one string a user sees before any of their own (finding E7).
  const staticTitle = staticTitleOf(page);
  const title = staticTitle ?? humanize(host.system) ?? host.deployable;
  const metadata = page?.metadata;
  return {
    title,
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
  };
}

/** Extract a string title from a page's title expression, when the
 *  expression is a plain string literal.  Pages that interpolate
 *  state/params into their title (e.g. `title: "Order " + id`) get
 *  no static title — the shell falls back to the system name. */
function staticTitleOf(page: PageIR | undefined): string | undefined {
  if (!page) return undefined;
  const t = page.title;
  if (!t) return undefined;
  if (t.kind === "literal" && t.lit === "string") return t.value;
  return undefined;
}

// smokeSpec moved to src/generator/_frontend/smoke-spec.ts (shared
// with the Svelte + Vue frontends — it drives routes, not framework code).

/** The explicit GET routes `ui` reads (not links), one per operation id.  An `Anchor`'s `href:`
 *  operand is a link; every other route call is a read. */
function routeReadsOf(ui: UiIR): RouteRead[] {
  const links = new Set<ExprIR>();
  forEachUiExpr(ui, ({ expr: e }) => {
    if (e.kind !== "call" || e.name !== "Anchor") return;
    const i = (e.argNames ?? []).indexOf("href");
    if (i >= 0) links.add(e.args[i]!);
  });
  // The reads a grid takes whole, bound by the hook that walks the pages.
  const whole = new Set<ExprIR>();
  forEachUiExpr(ui, ({ expr: e }) => {
    const read = gridRouteRead(e);
    if (read) whole.add(read);
  });
  const reads = new Map<string, RouteRead>();
  forEachUiExpr(ui, ({ expr: e }) => {
    if (e.kind !== "call" || e.callKind !== "page-api-op" || links.has(e)) return;
    const op = e.pageApiOp;
    if (op.kind !== "route" || op.method !== "GET" || !op.responseType) return;
    const seen = reads.get(op.operationId);
    reads.set(op.operationId, {
      once: seen?.once === true || !whole.has(e),
      everyRow: seen?.everyRow === true || whole.has(e),
      operationId: op.operationId,
      path: op.path,
      params: op.params.map((p) => ({
        name: p.name,
        location: p.location as "path" | "query",
        wire: p.wire,
        type: p.type,
      })),
      returnType: recordRefsToEntities(op.responseType),
    });
  });
  return [...reads.values()];
}

/** The records among `names` that belong to no aggregate or part, so no
 *  aggregate module holds their schema, each named without its `Response`
 *  suffix.  A record names no other hand-written record. */
function handWrittenRecords(
  contract: FrontendContract,
  names: ReadonlySet<string>,
): Pick<ContractProjection, "name" | "fields">[] {
  const { records, responses } = contract.wire;
  return [...names].flatMap((name) => {
    if (responses.some((r) => r.entity === name)) return [];
    const record = records.find(
      (r) => !r.generic && (r.name === name || r.name === `${name}Response`),
    );
    return record ? [{ name, fields: record.fields }] : [];
  });
}

/** The writes the actions of `hosts` await that go out through `routes.ts`, and
 *  the ones their forms send there, one per operation id.  A form's also
 *  declares the request schema the form validates against. */
function routeWritesOf(
  hosts: readonly (Parameters<typeof awaitedCallsOf>[0][number] & { readonly body?: ExprIR })[],
): RouteWrite[] {
  const writes = new Map<string, RouteWrite>();
  const add = (op: PageApiOpIR, sent: PageApiSent): void => {
    const form = sent.form ?? writes.get(op.operationId)?.sent.form;
    const subjects = sent.form?.subjects ?? [];
    const guarded =
      op.kind === "operation"
        ? { param: "id", aggregate: op.aggregate }
        : subjects.length === 1
          ? subjects[0]
          : undefined;
    writes.set(op.operationId, {
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      sent: { ...sent, ...(form ? { form } : {}) },
      ...(guarded && sent.ifMatch
        ? { guard: { tag: routeSegmentFor(guarded.aggregate), id: guarded.param } }
        : {}),
    });
  };
  for (const { pageApiOp: op } of awaitedCallsOf(hosts)) {
    if (op.sent && sentThroughRoutes(op)) add(op, op.sent);
  }
  for (const { body } of hosts) {
    walkExprDeep(body, (e) => {
      const op = formOperandOf(e)?.pageApiOp;
      if (op?.sent) add(op, op.sent);
    });
  }
  return [...writes.values()];
}
