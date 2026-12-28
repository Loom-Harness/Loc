// Page-file shell assembly: wraps a walked body in the full page
// module (imports, hooks, useForm/mutation wiring, state, typed
// useParams) and renders user-defined component files. This is the
// page-assembly layer that sits on top of the core walker engine in
// body-walker.ts; it consumes the FormOfState records the form
// primitives push onto the walk sink.

import { testedInActions } from "../../../ir/plan/api-answers.js";
import type {
  ActionIR,
  DerivedIR,
  ExprIR,
  ParamIR,
  StateFieldIR,
  TypeIR,
  UiApiParamIR,
} from "../../../ir/types/loom-ir.js";
import { typeUsesMoney } from "../../../ir/types/loom-ir.js";
import { enumPool } from "../../../ir/util/reachable-types.js";
import { sessionEffectsOf } from "../../../ir/util/session-effects.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import {
  escapeTsIdent,
  humanize,
  kebabFile,
  lowerFirst,
  plural,
  snake,
  upperFirst,
} from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { usesDecimalBinding } from "../../_expr/js-intrinsics.js";
import { forbiddenTexts } from "../../_frontend/auth-ui.js";
import {
  type AggregateNames,
  componentPropTsType,
  type PropValueObject,
  paramPropTsType,
  takeMoneyPropImport,
} from "../../_frontend/component-prop-type.js";
import {
  componentImportSpecifier,
  externComponentPropsSpecifier,
  externComponentUserSpecifier,
  externFunctionImportSpecifier,
  rebaseIntoExternComponentDir,
} from "../../_frontend/extern-shim.js";
import { renderGateExpr } from "../../_frontend/gate-expr.js";
import { FORM_ERROR_TESTID_SUFFIX } from "../../_frontend/submit-failure.js";
import type { LoadedPack } from "../../_packs/loader.js";
import { isBuiltinFrozenPack } from "../../_packs/pack-defects.js";
import { ROUTER_PACKAGE } from "../../_packs/stack-runtime.js";
import { chromeMessage, opDialogChrome, operationToastName } from "../../_walker/i18n-chrome.js";
import { localizedPageTitle } from "../../_walker/i18n-emit.js";
import {
  storeActionHookName,
  storeAwaitingAction,
  storeHookName,
  storeMemberLocal,
} from "../../_walker/js-target-helpers.js";
import {
  addImportToMap,
  I18N_MODULE,
  needsPackChromeT,
  takeDecimalImport,
} from "../../_walker/render-primitive.js";
import {
  collectStoreReads,
  innerNames,
  storeReservedNames,
} from "../../_walker/shared/store-reads.js";
import { planStateNow, STORE_NOW } from "../../_walker/state-now.js";
import type { DataBinding } from "../../_walker/target.js";
import {
  awaitingActions,
  renderActionHandlers,
  renderActionMutationArg,
} from "../../_walker/walker-core.js";
import {
  emptyWalkerModel,
  operationNameSuffix,
  type WalkerModel,
  type WalkerWorkflow,
  walkerAggregatesOf,
} from "../../_walker/walker-model.js";
import type {
  ActionMutationState,
  FormOfState,
  OperationFormState,
  WalkContext,
  WorkflowFormState,
} from "../body-walker.js";
import { emitExpr, walkBodyToTsx } from "../body-walker.js";
import { idTargetHookVar } from "../form-helpers.js";
import { currentUserBinding } from "../public-pages.js";
import { routeParamPlan } from "../route-params.js";
import { ABSENT, StateTypes, stateType } from "../state-type.js";
import { usesToastEffect } from "../toast-runtime.js";
import {
  importsSaidIn,
  renderApiHookImports,
  renderImportLines,
  takeReactSpecifiers,
  withoutRepeatedNames,
} from "./import-lines.js";
import {
  aliasComponentCalls,
  componentAliases,
  type ModelNames,
  unshadowShell,
} from "./shadowing.js";
import { indentJsx } from "./shared/args.js";
import { reactStateNow, reactStateSetter } from "./state-setter.js";
import { asExpression, CLOCK_READ_JS, tsxTarget } from "./tsx-target.js";

/** Map each aggregate-typed param to its aggregate name, so the
 *  walker can resolve `Action(<param>.<op>)` (the lowering env is
 *  neutral, so the IR's receiverType is unresolved for page bodies). */
function aggregateParamTypes(
  params: readonly ParamIR[],
  aggregatesByName: AggregateNames,
): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of params) {
    if (p.type.kind === "entity" && aggregatesByName.has(p.type.name)) {
      m.set(p.name, p.type.name);
    }
  }
  return m;
}

/** Function-top mutation-hook declarations + api imports for the
 *  `Action(<instance>.<op>)` primitives recorded during the walk. */
function renderActionMutations(
  actionMutations: readonly ActionMutationState[],
  srcImportPrefix: string,
  /** The file's data bindings: a hook one of them imports is not imported again. */
  dataBindings: ReadonlyMap<string, DataBinding>,
): { imports: string; decls: string } {
  const importsByModule = new Map<string, Set<string>>();
  const imported = new Set([...dataBindings.values()].map((b) => `${b.importFrom}#${b.hookName}`));
  for (const m of actionMutations) {
    if (imported.has(`../api/${m.aggCamel}#${m.hookName}`)) continue;
    const mod = `${srcImportPrefix}api/${m.aggCamel}`;
    (importsByModule.get(mod) ?? importsByModule.set(mod, new Set()).get(mod)!).add(m.hookName);
  }
  const imports = [...importsByModule.entries()]
    .map(([mod, names]) => `import { ${[...names].sort().join(", ")} } from "${mod}";\n`)
    .join("");
  const decls = actionMutations
    .filter((m) => !m.importOnly)
    .map(
      (m) => `  const ${m.localVar} = ${m.hookName}(${renderActionMutationArg(m, (id) => id)});\n`,
    )
    .join("");
  return { imports, decls };
}

/** Render the page-file shell around a walked body — imports +
 *  function component + return.
 *
 *  When the page has typed route params, the walker is given their
 *  names.  If the body referenced any of them
 *  (`Heading(name)`, `Text(customerId)`), the shell adds a
 *  `useParams<{ name: string, customerId: string }>()` hook and
 *  destructures the names so the JSX expressions resolve at
 *  render time.  Unused params are NOT destructured (avoids TS
 *  "declared but never read" warnings) — but the type parameter
 *  always lists every declared param so the typed shape stays
 *  intact regardless of usage. */
/** A page module, with the names the model shares with the shell kept apart
 *  (`./shadowing.ts`). */
export function renderCustomLayoutPage(...args: Parameters<typeof renderPageModule>): string {
  const [name, body, pack, params = [], state = [], , userComponents = new Map()] = args;
  const [derived = [], actions = [], externComponents = new Set<string>()] = [
    args[14],
    args[17],
    args[19],
  ];
  let out = renderPageModule(...args);
  const aliases = componentAliases(out, userComponents.keys());
  if (aliases.size > 0) {
    const next: Parameters<typeof renderPageModule> = [...args];
    next[1] = aliasComponentCalls(body, aliases);
    next[6] = withAliases(userComponents, aliases);
    next[19] = aliasedExterns(externComponents, aliases);
    out = importAliased(renderPageModule(...next), aliases);
  }
  return unshadowShell(out, name, modelNames(params, state, derived, actions, body, pack));
}

/** The component twin of `renderCustomLayoutPage`. */
export function renderUserComponentFile(...args: Parameters<typeof renderComponentModule>): string {
  const [name, params, state, body, pack, userComponents] = args;
  const [derived = [], actions = [], externComponents = new Set<string>()] = [
    args[12],
    args[14],
    args[16],
  ];
  let out = renderComponentModule(...args);
  const aliases = componentAliases(out, userComponents.keys());
  if (aliases.size > 0) {
    const next: Parameters<typeof renderComponentModule> = [...args];
    next[3] = aliasComponentCalls(body, aliases);
    next[5] = withAliases(userComponents, aliases);
    next[16] = aliasedExterns(externComponents, aliases);
    out = importAliased(renderComponentModule(...next), aliases);
  }
  return unshadowShell(out, name, modelNames(params, state, derived, actions, body, pack));
}

function modelNames(
  params: readonly ParamIR[],
  state: readonly StateFieldIR[],
  derived: readonly DerivedIR[],
  actions: readonly ActionIR[],
  body: ExprIR,
  pack: LoadedPack,
): ModelNames {
  const inner = isBuiltinFrozenPack(pack.manifest.name)
    ? []
    : innerNames([body, ...derived.map((d) => d.expr)], actions);
  return {
    values: new Set([...[...params, ...state, ...derived].map((n) => n.name), ...inner]),
    actions: new Set(actions.map((a) => a.name)),
  };
}

function withAliases<V>(
  components: ReadonlyMap<string, V>,
  aliases: ReadonlyMap<string, string>,
): ReadonlyMap<string, V> {
  return new Map([
    ...components,
    ...[...aliases].map(([name, alias]) => [alias, components.get(name)!] as const),
  ]);
}

function aliasedExterns(
  externs: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  return new Set([...externs, ...[...aliases].filter(([n]) => externs.has(n)).map(([, a]) => a)]);
}

/** The alias is the binding's name; the module it comes from keeps its own. */
function importAliased(source: string, aliases: ReadonlyMap<string, string>): string {
  let out = source;
  for (const [name, alias] of aliases) {
    out = out.replace(
      new RegExp(`^(import ${alias} from "[^"]*/)${alias}(";)$`, "m"),
      `$1${name}$2`,
    );
  }
  return out;
}

function renderPageModule(
  pageName: string,
  body: ExprIR,
  pack: LoadedPack,
  params: ParamIR[] = [],
  state: StateFieldIR[] = [],
  /** Page-level `title:` expression.  Renders into a
   *  `useEffect` that sets `document.title` on mount and whenever
   *  any referenced param/state changes (deps array auto-derived
   *  from the title expression's refs). */
  title: ExprIR | undefined = undefined,
  /** User-defined components in scope, so calls to
   *  them in the body emit as `<Name prop={…} />` instead of
   *  unknown-component placeholders. */
  userComponents: ReadonlyMap<string, readonly ParamIR[]> = new Map(),
  /** UI api parameters.  Body refs of the form
   *  `<paramName>.<aggregate>.<op>` become hook calls injected at
   *  page-top by the walker. */
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  /** Aggregates reachable from this UI's deployable.
   *  Required for `CreateForm(of: <Agg>)` field dispatch and
   *  `IdLink(of: <Agg>)` display-field resolution. */
  aggregatesByName: AggregateNames = new Set(),
  /** The domain facts the body walk reads — the form type scopes, finds,
   *  create requests and workflow homes. */
  model: WalkerModel = emptyWalkerModel(),
  /** Relative-path prefix from the emitted page TSX
   *  back to the `src/` root.  Defaults to `"../"` for pages at
   *  `src/pages/<name>.tsx` (1 hop).  Scaffold-expanded pages live
   *  at `src/pages/<plural>/<arch>.tsx` (2 hops) so the caller
   *  passes `"../../"`.  Used to resolve api-hook + format-helper
   *  imports the shell emits at function-top. */
  srcImportPrefix: string = "../",
  /** Workflows reachable from this UI's deployable.
   *  Required for `WorkflowForm(runs: <wf>)` field dispatch. */
  workflowsByName: ReadonlyMap<string, WalkerWorkflow> = new Map(),
  /** Page name → route path, for `Action`'s `then: navigate(<Page>)`. */
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** Extern frontend functions declared on this ui — body calls
   *  register a use; the shell imports each used one from its
   *  conformance shim in the extern directory under `src/lib/`. */
  externFunctions: ReadonlySet<string> = new Set(),
  /** Page-level `derived name: T = expr` bindings — read-only computed
   *  values hoisted as `useMemo` before the body. */
  derived: DerivedIR[] = [],
  /** Page-level `requires <expr>` UI authorization gate (D-AUTH-OIDC).  When
   *  set (the frontend has `auth: ui`), the component binds the verified
   *  session user and renders a `<Forbidden/>` fallback instead of the body
   *  when the currentUser-only predicate fails — the client mirror of the
   *  backend 403.  Undefined → no gate (byte-identical to the ungated page). */
  requires: ExprIR | undefined = undefined,
  /** True when the hosting frontend deployable has `auth: ui`.  Threaded into
   *  the walk so `Action(<instance>.<op>)` buttons gate on currentUser-only
   *  operation `requires` predicates (the action-level mirror of the page
   *  `requires` guard).  When any such button is gated, the shell binds
   *  `currentUser` even if the page itself has no `requires`. */
  authUi: boolean = false,
  /** Named, typed page event handlers — `action next() { … }` (Proposal A
   *  Stage 1).  Each referenced action hoists to a `const <name> = … =>`
   *  handler before the body; a bare `onSubmit: <name>` reference binds it. */
  actions: ActionIR[] = [],
  /** i18n key prefix (`page.<Name>` / `component.<Name>`) — set only when the
   *  UI has extractable strings, so literal text slots emit `{t(...)}`
   *  (M-T1.11 React runtime).  Undefined → raw text (byte-identical). */
  i18nPrefix: string | undefined = undefined,
  /** Names of the `extern` user components in scope — imported from their
   *  shims in the extern directory rather than the component directory. */
  externComponents: ReadonlySet<string> = new Set(),
  /** Menu-link gates by route (`navLinkGates`): a `NavLink` to a gated page
   *  renders behind the gate, which binds `currentUser` like an action gate. */
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  /** Declared value objects by name — a cell of one is spelled from its fields. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
  /** The page shows without sign-in (`isPublicPage`), so its `currentUser` may be
   *  null. */
  visitors = false,
): string {
  const paramNames = new Set(params.map((p) => p.name));
  const cells = isBuiltinFrozenPack(pack.manifest.name)
    ? undefined
    : new StateTypes(aggregatesByName, valueObjects);
  const stateNames = new Set(state.map((s) => s.name));
  const derivedNames = new Set(derived.map((d) => d.name));
  // Planned before the walk, so every use site and the hoisted binding agree.
  const storeReserved = storeReservedNames({ stateNames, paramNames, derived, actions, body });
  const stateNow = cells ? planStateNow({ state, derived, actions, body }) : undefined;
  const {
    tsx,
    imports,
    usedParams,
    usesNavigate,
    usesState,
    usesCurrentUser,
    usesRouterLink,
    usesRouteId,
    usedUserComponents,
    dataBindings,
    formOfs,
    actionMutations,
    usedExternFunctions,
    usedActions,
    usedStores,
    usesFragment,
    hoistedModuleDecls,
  } = walkBodyToTsx(
    body,
    pack,
    paramNames,
    stateNames,
    userComponents,
    apiParams,
    new Map(),
    model,
    workflowsByName,
    aggregateParamTypes(params, aggregatesByName),
    pageRoutes,
    externFunctions,
    derivedNames,
    authUi,
    i18nPrefix,
    navGates,
    storeReserved,
    awaitingActions(actions, (store, action) => storeMemberLocal(store, action, storeReserved)),
    visitors,
    stateNow,
  );
  // Page-derived bindings → hoisted `useMemo` computeds, in declaration
  // order (a derived may reference state, params, and EARLIER derived).
  // Body refs resolve to the bare const via the walker's `derivedNames`.
  // The deps array is the referenced state/param/earlier-derived names so
  // the memo recomputes reactively (over state).
  //
  // A derived may also read a STORE field (`derived n: int = Cart.count`).
  // That read renders as the shell-hoisted selector local (`count`), which
  // exists only because `recordStoreUse` put the member in the walk's
  // `usedStores` map — and the derived context used to carry no such map, so
  // the record no-oped and the memo referenced an identifier nothing declared
  // (F9 of the 2026-09-03 audit: `const itemCount = useMemo(() => count, [])`,
  // TS2304).  Recording into the SAME map the body walk filled is the whole
  // fix: `store.decls` is spliced above `derivedLines`, so the binding is
  // already in scope by the time the memo reads it.
  const storeUses: Map<string, Set<string>> = usedStores ?? new Map();
  let derivedLines = "";
  let usesMemo = false;
  let usesStateForDerived = false;
  let usesCurrentUserOutsideBody = false;
  const seenDerived = new Set<string>();
  for (const d of derived) {
    const storeReads = collectStoreReads(d.expr);
    const dctx: WalkContext = {
      target: tsxTarget,
      imports,
      pack,
      paramNames,
      usedParams,
      usesNavigate,
      stateNames,
      derivedNames: new Set(seenDerived),
      storeReserved,
      usedStores: storeUses,
      ...(cells ? { i18nPrefix } : {}),
      authUi: false,
      usesState: false,
      usesCurrentUser: false,
      usesRouterLink: false,
      usesRouteId: false,
      userComponents: new Map(),
      usedUserComponents: new Set(),
      usesChildren: false,
      apiParamNames: new Map(),
      dataBindings: new Map(),
      lambdaParams: new Map(),
      shellLocals: new Set(),
      aggregatesByName: new Map(),
      domainAggregates: new Map(),
      model: emptyWalkerModel(),
      workflowsByName: new Map(),
      formOfs: [],
      actionMutations: [],
      collectedTestids: new Set(),
      usesCodeBlock: false,
      usesFileUpload: false,
    };
    const exprStr = emitExpr(d.expr, dctx);
    if (dctx.usesState) usesStateForDerived = true;
    if (dctx.usesCurrentUser) usesCurrentUserOutsideBody = true;
    const refs = new Set<string>();
    collectExprRefs(d.expr, refs);
    const deps = [
      ...[...refs].filter((n) => paramNames.has(n) || stateNames.has(n) || seenDerived.has(n)),
      // Store selector locals — a Zustand selector returns a new value when the
      // store cell changes, so the memo must depend on it or it goes stale.
      ...storeReads.map((r) => storeMemberLocal(r.store, r.member, storeReserved)),
      ...localeDep(d.expr, cells ? i18nPrefix : undefined, imports),
    ].sort();
    derivedLines += `  const ${d.name} = useMemo(() => ${exprStr}, [${[...new Set(deps)].join(", ")}]);\n`;
    seenDerived.add(d.name);
    usesMemo = true;
  }
  // Named-action handlers → hoisted `const <name> = (<p>?) => { … }` consts
  // before the body (Proposal A Stage 1).  Only referenced actions emit
  // (`usedActions`).  Bodies reuse `emitStmt` against a ctx with the page's
  // state/derived/params in scope, so a handler that mutates state sets
  // `usesState` (tracked into `effectiveUsesState`) and resolves `setX`.
  let actionLines = "";
  let usesStateForActions = false;
  let usesRouteIdForActions = false;
  let usesNavigateForActions = false;
  if (actions.length > 0 && usedActions && usedActions.size > 0) {
    const actx: WalkContext = {
      actionTests: testedInActions(actions),
      target: tsxTarget,
      storeReserved,
      ...(stateNow ? { stateNow } : {}),
      ...(cells ? { payloadType: (t) => cells.value(t) } : {}),
      imports,
      pack,
      ...(cells ? { i18nPrefix } : {}),
      paramNames,
      usedParams,
      usesNavigate,
      // An action body may `navigate(<Page>)` (docs/actions.md — the documented
      // home for navigation), which resolves the destination page's ROUTE.  The
      // action ctx omitted the table, so the resolver fell back to
      // `/<snake(page)>` and a page with a custom `route:` navigated nowhere.
      pageRoutes,
      stateNames,
      derivedNames,
      authUi: false,
      usesState: false,
      usesCurrentUser: false,
      usesRouterLink: false,
      usesRouteId: false,
      userComponents: new Map(),
      usedUserComponents: new Set(),
      usesChildren: false,
      // An action body may await a remote op (`match await Sales.Order.op()` —
      // async-actions-and-effects.md Stage 2), so the api-param handles must be
      // in scope for `tryDetectApiHook` to recognise the mutation + hoist it.
      apiParamNames: new Map(apiParams.map((p) => [p.name, p.apiName])),
      dataBindings,
      lambdaParams: new Map(),
      shellLocals: new Set(),
      aggregatesByName: walkerAggregatesOf(model),
      domainAggregates: new Map(),
      model,
      workflowsByName,
      formOfs: [],
      actionMutations: [],
      collectedTestids: new Set(),
      usesCodeBlock: false,
      usesFileUpload: false,
      externFunctions,
      usedExternFunctions,
      // Share the body walk's store-usage map so a store referenced ONLY from
      // an action body (`discard() { Cart.clear() }`) still drives the shell's
      // store-hook import + binding hoist (Stage 5).
      usedStores,
    };
    const handlers = renderActionHandlers(actions, usedActions, actx);
    if (handlers) {
      actionLines = `${handlers
        .split("\n")
        .map((l) => `  ${l}`)
        .join("\n")}\n`;
    }
    usesStateForActions = actx.usesState;
    if (actx.usesCurrentUser) usesCurrentUserOutsideBody = true;
    // An awaited op mutation hoists `use<Op><Agg>(id)` off the route id, so the
    // shell must destructure `id` from `useParams` even if the body never did.
    usesRouteIdForActions = actx.usesRouteId;
    // …and a `navigate(<Page>)` in the body needs the navigator bound.  Only
    // `usesState`/`usesRouteId` were read back, so an action-only navigation
    // emitted a `navigate(…)` call with no `useNavigate` import — a TS2304.
    usesNavigateForActions = actx.usesNavigate;
  }
  // Render the title expression through emitExpr
  // (sharing the body's tracking state so the shell destructures
  // any param/state the title references).  Compute the deps
  // array from the title's referenced names so the effect re-runs
  // when those values change.
  let titleEffect = "";
  let usesEffect = false;
  let usesStateForTitle = false;
  if (title !== undefined) {
    const titleCtx: WalkContext = {
      target: tsxTarget,
      imports,
      pack,
      paramNames,
      usedParams,
      usesNavigate,
      stateNames,
      derivedNames,
      authUi: false,
      usesState,
      usesCurrentUser: false,
      usesRouterLink: false,
      usesRouteId: false,
      userComponents: new Map(),
      usedUserComponents: new Set(),
      usesChildren: false,
      apiParamNames: new Map(),
      dataBindings: new Map(),
      lambdaParams: new Map(),
      shellLocals: new Set(),
      aggregatesByName: new Map(),
      domainAggregates: new Map(),
      model: emptyWalkerModel(),
      workflowsByName: new Map(),
      formOfs: [],
      actionMutations: [],
      collectedTestids: new Set(),
      usesCodeBlock: false,
      usesFileUpload: false,
      i18nPrefix,
    };
    const titleExpr = localizedPageTitle(title, titleCtx);
    if (titleCtx.usesCurrentUser) usesCurrentUserOutsideBody = true;
    // emitExpr may have added to usedParams; reflect title's state
    // usage separately so the shell knows whether to import useState.
    usesStateForTitle = titleCtx.usesState && !usesState;
    const refs = new Set<string>();
    collectExprRefs(title, refs);
    const deps = [...refs].filter((n) => paramNames.has(n) || stateNames.has(n)).sort();
    titleEffect = `  useEffect(() => { document.title = ${titleExpr}; }, [${deps.join(", ")}]);\n`;
    usesEffect = true;
  }
  const effectiveUsesState =
    usesState || usesStateForTitle || usesStateForDerived || usesStateForActions;
  const effectiveUsesRouteId = usesRouteId || usesRouteIdForActions;

  const form = formOfs.reduce<{
    decls: string;
    moduleScope: string;
    usesNavigate: boolean;
  }>(
    (acc, state) => {
      const w = renderFormOfWiring(state, pack, srcImportPrefix);
      return {
        decls: acc.decls + w.decls,
        moduleScope: acc.moduleScope + w.moduleScope,
        usesNavigate: acc.usesNavigate || w.usesNavigate,
      };
    },
    { decls: "", moduleScope: "", usesNavigate: false },
  );
  // An operation-form module is a PACK fragment that lands in THIS file, so any
  // pack-DECLARED chrome it renders ("This operation has no parameters.", the
  // success toast) binds a `t` this page's import block must carry — and that
  // block is serialized on the next line.  Which is why the form wiring runs
  // here rather than further down with the rest of the page assembly.
  if (needsPackChromeT(form.moduleScope)) addImportToMap(imports, I18N_MODULE, "t");
  if (cells && i18nPrefix && state.some((f) => holdsText(f.init))) {
    addImportToMap(imports, I18N_MODULE, "t");
  }
  // The forbidden view reads its text through `t` under i18n.
  if (requires && i18nPrefix) addImportToMap(imports, I18N_MODULE, "t");
  // Drain the walked body's react-hook imports (a hoisted DataGrid child needs
  // `useMemo`/`useState`/`useEffect`) so they merge into the shell's single
  // react import line below instead of emitting a second, clashing one.
  const bodyReactSpecifiers = takeReactSpecifiers(imports);
  // Same drain, same reason: the shell is the single owner of this file's
  // `Decimal` binding, so the active pack's `field-input-money` declaration is
  // absorbed here rather than serialized beside the shell's own line.  See
  // `takeDecimalImport`.
  const packDeclaresDecimal = takeDecimalImport(imports);
  // An action reads the loaded record too, so it is declared below the guard
  // that narrows it; the hooks of the ones that await stay above it.
  const pending = pendingReadGuard(dataBindings);
  let actionRuns = "";
  if (pending) ({ actionRuns, actionLines } = liftActionRuns(actionLines, imports));
  // One default-import line per user component
  // referenced in the body, sorted alphabetically.
  const userComponentImports = [...usedUserComponents]
    .sort()
    .map(
      (name) =>
        `import ${name} from "${componentImportSpecifier(
          `${srcImportPrefix}components/`,
          name,
          externComponents.has(name),
        )}";\n`,
    )
    .join("");
  // One named-import line per extern function the body calls — the
  // conformance shim in the extern directory under `src/lib/` (the typed
  // seam; see extern-function-hook-escape-hatch.md §3).
  const externFunctionImports = [...(usedExternFunctions ?? [])]
    .sort()
    .map(
      (name) =>
        `import { ${name} } from "${externFunctionImportSpecifier(`${srcImportPrefix}lib/`, name)}";\n`,
    )
    .join("");
  // Api hook imports, grouped per `from` path so
  // multiple ops on the same aggregate dedupe to one import line
  // (matching the existing scaffold output's per-aggregate api file).
  const apiHookImports = renderApiHookImports(dataBindings, srcImportPrefix);
  // Api hook declarations, emitted at page-top right before the
  // JSX return.  Each unique `<param>.<aggregate>.<op>` becomes
  // one `const <var> = use<Op><Aggregate>(args?);` line.
  // Delegated to `tsxTarget.renderDataBindings` — see
  // `src/generator/_walker/target.ts`.  Walker passes DataBinding
  // fields through as pre-resolved varName/hookName/argsRendered
  // overrides on ApiCallSite, sidestepping the formula-based
  // recomputation (View hooks like `useXxxView` don't follow the
  // aggregate+op shape).  The 2-space indent + trailing newline
  // stays at the call site for splice into the function-shell
  // template.
  const clock = holdClockForReads(dataBindings);
  const apiHookDecls =
    clock.decl +
    tsxTarget
      .renderDataBindings(
        [...clock.bindings.values()].map((h) => ({
          apiHandle: "",
          aggregateName: "",
          operation: "",
          kind: "query" as const,
          args: [],
          varName: h.varName,
          hookName: h.hookName,
          argsRendered: h.argsRendered,
        })),
      )
      .map((line) => `  ${line}\n`)
      .join("");
  // RHF wiring when the body included `CreateForm(of:)` /
  // `WorkflowForm(runs:)` / `OperationForm(of:, op:)` primitives.  Emits the
  // mutation-hook import, per-X id target `useXList()` hooks, the
  // `useForm` declaration, and the `react-hook-form` import.  A
  // detail page can host several forms (one per operation modal)
  // plus its QueryView, so wiring is concatenated across every
  // recorded form state.
  // Form wiring across every recorded form state — all imports
  // already flowed through `ctx.imports` via `addImport` in the
  // emit functions (no textual merge needed; renderImportLines
  // dedupes by module).  Only page-scope decls + module-scope
  // helpers concatenate here.
  const actionWiring = renderActionMutations(actionMutations, srcImportPrefix, dataBindings);
  const hasParams = params.length > 0;
  // The magic route `id` (`byId(id)`) binds from `useParams` too, even when
  // the page declares no params — synthesize an `id: string` route param.
  const routeIdParam = effectiveUsesRouteId && !paramNames.has("id");
  const needsUseParams = hasParams || effectiveUsesRouteId;
  const routerSpecifiers: string[] = [];
  if (needsUseParams) routerSpecifiers.push("useParams");
  const navigates = usesNavigate || usesNavigateForActions || form.usesNavigate;
  // A live page's `navigate` ends with the user's visit of the page.
  const visitNavigate = navigates && !isBuiltinFrozenPack(pack.manifest.name);
  if (navigates && !visitNavigate) routerSpecifiers.push("useNavigate");
  if (usesRouterLink) routerSpecifiers.push("Link as RouterLink");
  const reactRouterImport =
    routerSpecifiers.length > 0
      ? `import { ${routerSpecifiers.join(", ")} } from "${ROUTER_PACKAGE}";\n`
      : "";
  const visitImport = visitNavigate
    ? `import { useNavigate } from "${srcImportPrefix}lib/page-per-path";\n`
    : "";
  // Emit the `useState` hook + per-field declaration
  // when any state ref or `:=` mutation surfaced during the walk.
  // Pages that DECLARE state but never reference it from the body
  // skip the import so unused-var warnings stay quiet (parallel to
  // how `usedParams` shapes the useParams destructure).
  // `useEffect` joins the same React import line.
  const reactSpecifiers: string[] = [];
  if (usesFragment) reactSpecifiers.push("Fragment");
  if (state.some((f) => effectiveUsesState && !stateNow?.cells.has(f.name)) || clock.decl)
    reactSpecifiers.push("useState");
  if (usesEffect) reactSpecifiers.push("useEffect");
  if (usesMemo) reactSpecifiers.push("useMemo");
  // Body specifiers append AFTER the shell's, in their own sorted order — the
  // shell's order is load-bearing for existing output bytes, so merging must
  // not re-sort it.
  for (const n of [...bodyReactSpecifiers].sort()) {
    if (!reactSpecifiers.includes(n)) reactSpecifiers.push(n);
  }
  const reactImport =
    reactSpecifiers.length > 0 ? `import { ${reactSpecifiers.join(", ")} } from "react";\n` : "";
  const session = { usesCurrentUser: usesCurrentUser || usesCurrentUserOutsideBody };
  const scope = {
    paramNames,
    usedParams,
    usedStores: storeUses,
    storeReserved,
    model,
    ...(cells && i18nPrefix !== undefined ? { i18nPrefix } : {}),
  };
  const stateLines = effectiveUsesState
    ? state
        .map(
          (f) =>
            `  ${renderUseState(f, pack, session, cells, scope, stateNow?.cells.has(f.name))}\n`,
        )
        .join("")
    : "";
  // A money-typed `state {}` field renders as `useState<Decimal>(new
  // Decimal("0"))` — pull decimal.js into scope (the dep is added to
  // package.json via the deployable's money-usage flag).  A pack that DECLARED
  // the module for a money form field counts too: its declaration was drained
  // above, so if the body scan below can't see the template's own `Decimal`
  // use, this is the only thing left to bind it.
  const decimalImport =
    (effectiveUsesState && state.some((f) => typeUsesMoney(f.type))) ||
    packDeclaresDecimal ||
    cells?.decimal
      ? `import Decimal from "decimal.js";\n`
      : "";
  const typeEntries = params.map((p) => `${p.name}: ${typeRefAsTsString(p)}`);
  if (routeIdParam) typeEntries.push("id: string");
  const paramsType = needsUseParams ? `<{ ${typeEntries.join("; ")} }>` : "";
  const usedSet = new Set([...usedParams]);
  if (effectiveUsesRouteId) usedSet.add("id");
  const used = [...usedSet].sort();
  // A frozen pack reads every parameter as it arrives.
  const route = routeParamPlan(
    cells ? params : [],
    usedSet,
    (name) => model.homes.flatMap((h) => enumPool(h)).find((e) => e.name === name)?.values,
  );
  const paramsLine =
    used.length > 0
      ? `  const { ${used.map((n) => route.entries.get(n) ?? n).join(", ")} } = useParams${paramsType}();\n${route.decls}`
      : needsUseParams
        ? `  useParams${paramsType}();\n`
        : "";
  const routeImport =
    route.imports.length > 0
      ? `import { ${route.imports.join(", ")} } from "${srcImportPrefix}lib/route-params";\n`
      : "";
  const navigateLine =
    usesNavigate || usesNavigateForActions || form.usesNavigate
      ? `  const navigate = useNavigate();\n`
      : "";
  // Page-level `requires` UI gate (D-AUTH-OIDC): bind the verified session user
  // and render a `<Forbidden/>` fallback when the currentUser-only predicate
  // fails.  The guard lands AFTER every hook (useSession is itself a hook, so it
  // stays unconditional) and right before the body `return`, keeping the
  // rules-of-hooks contract intact while short-circuiting the render.
  const gate = renderPageGate(
    requires,
    session.usesCurrentUser,
    srcImportPrefix,
    i18nPrefix !== undefined,
    visitors,
  );
  const store = renderStoreWiring(storeUses, srcImportPrefix, storeReserved);
  // `toast(<msg>)` from an `action` body / an `Action { then: … }` slot renders
  // as a bare call, so the page has to import the effect the project emits at
  // `src/lib/toast.ts` — without it the symbol is undeclared (F3, TS2304).
  const toastImport = usesToastEffect(body, actions, externFunctions)
    ? `import { toast } from "${srcImportPrefix}lib/toast";\n`
    : "";
  const sessionEffectImport = renderSessionEffectImport(actions, srcImportPrefix);
  // Module-scope declarations a primitive hoisted out of the body (DataGrid's
  // generated child component + its column defs).  They sit between the
  // imports and the page component: a hook-bearing component cannot be
  // declared inside the page (fresh identity every render ⇒ remounted subtree)
  // and cannot run inside `QueryView`'s conditional slot at all.
  const moduleDecls = (hoistedModuleDecls ?? []).join("\n");
  // Everything below the import block, assembled FIRST so the decimal.js
  // import can be decided by scanning it — see `decimalImportFor`.
  const tail = pending
    ? `${actionRuns}${titleEffect}${route.guard}${gate.guard}${pending}${actionLines}`
    : `${actionLines}${titleEffect}${route.guard}${gate.guard}`;
  const belowImports = `${form.moduleScope}${moduleDecls === "" ? "" : `${moduleDecls}\n`}
export default function ${pageName}() {
${paramsLine}${navigateLine}${gate.binding}${store.decls}${stateLines}${derivedLines}${apiHookDecls}${actionWiring.decls}${form.decls}${tail}  return (
    ${indentJsx(asExpression(tsx), "    ")}
  );
}
`;
  if (/\buseCell</.test(stateLines)) addImportToMap(imports, "../platform/use-cell", "useCell");
  const packImports = renderImportLines(
    isBuiltinFrozenPack(pack.manifest.name) ? imports : importsSaidIn(belowImports, imports),
    srcImportPrefix,
  );
  return `// Auto-generated.  Do not edit by hand.
${gate.import}${reactImport}${decimalImportFor(belowImports, decimalImport)}${reactRouterImport}${visitImport}${withoutRepeatedNames(packImports, apiHookImports, cells?.imports(srcImportPrefix) ?? "", actionWiring.imports)}${store.imports}${toastImport}${sessionEffectImport}${userComponentImports}${externFunctionImports}${routeImport}${belowImports}`;
}

/** `signOut()` and `signIn()` in an `action` body render as bare calls into the
 *  session module the `auth: ui` shell emits. */
function renderSessionEffectImport(actions: readonly ActionIR[], srcImportPrefix: string): string {
  const called = [...sessionEffectsOf(actions)].sort();
  return called.length === 0
    ? ""
    : `import { ${called.join(", ")} } from "${srcImportPrefix}auth/session";\n`;
}

/** The page file's decimal.js import.
 *
 *  The narrow trigger (`fallback`) is a money-typed `state {}` field, whose
 *  `useState<Decimal>(new Decimal("0"))` needs the binding.  That misses every
 *  OTHER way a page body produces a `Decimal`: `jsExprLeaves.exprConvert`
 *  emits `new Decimal(…)` for a cast to money, and the shared intrinsic table
 *  emits `Decimal.min`/`Decimal.max`/`Decimal.ROUND_HALF_EVEN`.
 *
 *  Deciding it by scanning the RENDERED file body covers all three producers
 *  at once and cannot drift as the tables change — the same detect-once shape
 *  as the `usesMoney` / `usesCodeBlock` conditional-dep gates in
 *  `react/index.ts`.  The narrow trigger is kept as the fallback so a money
 *  state field that is declared but never READ still imports exactly as
 *  before, keeping pre-existing pages byte-identical. */
function decimalImportFor(source: string, fallback: string): string {
  return usesDecimalBinding(source) ? DECIMAL_DEFAULT_IMPORT : fallback;
}

/** The one spelling of the decimal.js binding a generated React file may carry.
 *
 *  A default import, and only ever ONE per file: a money `state {}` field, a
 *  money-typed prop and a `Decimal` intrinsic in the body all want the same
 *  name, and two import statements binding `Decimal` is TS2300. */
const DECIMAL_DEFAULT_IMPORT = `import Decimal from "decimal.js";\n`;

/** Render the page's currentUser binding + optional `requires` guard, as two
 *  fragments: the binding goes ahead of every declaration that may read it
 *  (a state initializer, a derived value, a read hook's argument), the guard
 *  after every hook.
 *
 *  The verified-session-user binding (`const currentUser = useSession().user`)
 *  + its `useSession` import are emitted when the page has a `requires` gate
 *  OR the body contains a currentUser-gated action button (`usesCurrentUser`)
 *  — either path needs `currentUser` in scope.  The bind happens exactly once
 *  (no double-import / double-const when both are present).
 *
 *  The `if (!(gate)) return <Forbidden/>` short-circuit is emitted ONLY when
 *  the page itself declares `requires` — a page whose only currentUser
 *  consumer is a gated button binds the user but renders its body normally
 *  (the button hides itself).  All empty when neither applies (byte-identical
 *  to the ungated page). */
function renderPageGate(
  requires: ExprIR | undefined,
  usesCurrentUser: boolean,
  srcImportPrefix: string,
  i18n = false,
  visitors = false,
): { import: string; binding: string; guard: string } {
  if (!requires && !usesCurrentUser) return { import: "", binding: "", guard: "" };
  // Dynamic JWT claims → the session user is loosely typed; the cast keeps
  // chained claim access (`currentUser.tenant.tier`) and membership (`.includes`)
  // clean under the generated project's `strict` tsconfig.  `any` (not
  // `unknown`) because an `unknown` claim can't be indexed/called past one hop.
  const user = currentUserBinding(visitors);
  // The Forbidden short-circuit only fires for a page-level `requires`.
  const text = forbiddenTexts(i18n, (call) => `{${call}}`);
  const forbidden = requires
    ? [
        `  if (!(${renderGateExpr(requires, "currentUser")})) {`,
        `    return (`,
        `      <div style={{ padding: 24 }}>`,
        `        <h2>${text.title}</h2>`,
        `        <p>${text.body}</p>`,
        `      </div>`,
        `    );`,
        `  }`,
      ].join("\n")
    : "";
  return {
    import: `import { ${user.hook} } from "${srcImportPrefix}auth/AuthGate";\n`,
    binding: user.line,
    guard: forbidden ? `${forbidden}\n` : "",
  };
}

/** The names a file imports from a store's module: the store's hook, and the
 *  hook of each action that awaits. */
export function storeImports(storeName: string, members: ReadonlySet<string>): string[] {
  const actions = [...members].flatMap((m) => storeAwaitingAction(m) ?? []);
  const reads = actions.length < members.size ? [storeHookName(storeName)] : [];
  return [...reads, ...actions.map((a) => storeActionHookName(storeName, a))].sort();
}

/** Wire the stores a page/component body references (named-actions-and-
 *  stores.md §3, Stage 5).  For each used store, emit one hook import
 *  (`import { useCart } from "<prefix>stores/cart"`) and one selector binding
 *  per used member (`const lines = useCart((s) => s.lines)`).  Field reads and
 *  action calls share the SAME Zustand selector form, so the shell binds every
 *  used member uniformly — the body / action handlers reference the bare local. */
export function renderStoreWiring(
  usedStores: Map<string, Set<string>> | undefined,
  srcImportPrefix: string,
  /** The names planned for the file (`storeReservedNames`).  A store member whose
   *  name collides with one of these binds a store-qualified local (`cartLines`)
   *  so the selector binding doesn't shadow/duplicate the page declaration —
   *  matching the body use-site (`storeLocalFor` in walker-core). */
  reserved: ReadonlySet<string> = new Set(),
): { imports: string; decls: string } {
  if (!usedStores || usedStores.size === 0) return { imports: "", decls: "" };
  const importLines: string[] = [];
  const declLines: string[] = [];
  for (const storeName of [...usedStores.keys()].sort()) {
    const hook = storeHookName(storeName);
    importLines.push(
      `import { ${storeImports(storeName, usedStores.get(storeName)!).join(", ")} } from "${srcImportPrefix}stores/${kebabFile(snake(storeName))}";`,
    );
    for (const member of [...usedStores.get(storeName)!].sort()) {
      if (member === STORE_NOW) continue;
      const hooked = storeAwaitingAction(member);
      if (hooked !== undefined) {
        const local = storeMemberLocal(storeName, hooked, reserved);
        declLines.push(`  const ${local} = ${storeActionHookName(storeName, hooked)}();`);
        continue;
      }
      const local = storeMemberLocal(storeName, member, reserved);
      declLines.push(`  const ${local} = ${hook}((s) => s.${member});`);
    }
  }
  return {
    imports: importLines.length > 0 ? `${importLines.join("\n")}\n` : "",
    decls: declLines.length > 0 ? `${declLines.join("\n")}\n` : "",
  };
}

/** Assemble the RHF + create-mutation wiring around a
 *  `CreateForm(of: <Agg>)` body emission.  Rendered through per-pack
 *  templates (`form-of-imports.hbs` + `form-of-decls.hbs`) so the
 *  pack controls exactly which packages it imports and how it
 *  destructures the RHF result (`form.handleSubmit` for shadcn,
 *  destructured `{ handleSubmit, register, … }` for mantine).
 *
 *  The form's JSX block (rendered by `emitFormOf`) embeds the
 *  `handleSubmit(...)` call directly; this helper produces only
 *  the shell-level surroundings: imports + in-function hook
 *  declarations + the `usesNavigate` signal. */

/** The `useForm` type arguments for a form.  Single generic by default; the
 *  RHF THREE-generic form (`<FormState, unknown, Request>`) when the schema
 *  carries a transform — see `FormStateBase.formStateType`.  `zodResolver`
 *  (`@hookform/resolvers` v5) types the resolver's INPUT as `z.input`, so a
 *  money-bearing form under the single generic asks for `Resolver<Request, …>`
 *  and gets `Resolver<FormState, …>`: TS2322 in the emitted page, plus a
 *  TS2345 where `handleSubmit`'s callback value flows into the mutation. */
function formGenericsFor(requestType: string, formStateType: string | undefined): string {
  return formStateType ? `${formStateType}, unknown, ${requestType}` : requestType;
}

type FormWiring = {
  /** Page-scope const declarations (the `useForm` destructure, the
   *  mutation hook, idTarget `use<X>List` calls) emitted above the
   *  `return (` JSX in the page component.  Imports are NOT
   *  carried here — every form variant routes its imports through
   *  the structured `ctx.imports` set (via `addImport` in the
   *  emit functions + `addImportsForPrimitive` for pack-specific
   *  shared) so cross-form duplicates dedupe naturally and no
   *  textual merge is needed. */
  decls: string;
  /** Module-scope helper functions emitted above `export default
   *  function` (operation forms only — their `<Op>Form` component
   *  + `open<Op>Modal` opener).  Empty for create/workflow forms. */
  moduleScope: string;
  usesNavigate: boolean;
};

function renderFormOfWiring(
  state: FormOfState,
  pack: LoadedPack,
  /** See `renderImportLines` for prefix semantics. */
  srcImportPrefix: string = "../",
): FormWiring {
  if (state.kind === "workflow") {
    return renderFormRunsWiring(state, pack, srcImportPrefix);
  }
  if (state.kind === "operation") {
    return renderFormOpWiring(state, pack, srcImportPrefix);
  }
  const { agg, idTargets, useController, defaultValuesTs, fieldArrays, onSubmitJs } = state;
  const tplCtx = {
    formGenerics: formGenericsFor(`Create${agg.name}Request`, state.formStateType),
    aggregateName: agg.name,
    aggregateNameCamel: lowerFirst(agg.name),
    pluralAggregateName: plural(agg.name),
    snakePluralAggregate: routeSegmentFor(agg.name),
    humanAgg: humanize(agg.name),
    humanAggLower: humanize(agg.name).toLowerCase(),
    srcImportPrefix,
    idTargets: idTargets.map((t) => ({
      name: t.name,
      nameCamel: lowerFirst(t.name),
      namePlural: plural(t.name),
      hookVar: idTargetHookVar(t),
    })),
    fieldArrays,
    useController,
    defaultValuesTs,
    hasDefaultOnSubmit: onSubmitJs === null,
  };
  const decls = pack.render("form-of-decls", tplCtx);
  return {
    decls: decls.endsWith("\n") ? decls : decls + "\n",
    moduleScope: "",
    usesNavigate: onSubmitJs === null,
  };
}

/** `OperationForm(of: <Agg>, op: <name>)` wiring.  Splits into three
 *  emission sites: page-scope `decls` (the mutation hook
 *  `const <op> = use<Op><Agg>(id ?? "")`), `imports` (op hook +
 *  request type + RHF + notifications + modals manager), and
 *  `moduleScope` (the `<Op>Form` component — own `useForm`, op-
 *  param inputs — plus the `open<Op>Modal` opener the trigger
 *  button calls). */
function renderFormOpWiring(
  state: OperationFormState,
  pack: LoadedPack,
  srcImportPrefix: string,
): FormWiring {
  const { agg, op, idTargets, useController, defaultValuesTs, fieldHtmls, idExpr, fieldArrays } =
    state;
  const opPascal = upperFirst(op.name);
  const tplCtx = {
    formGenerics: formGenericsFor(`${op.baseName}Request`, state.formStateType),
    // Present iff a this-relative default seeded from the loaded record: the
    // component takes a `record: <recordType>` prop and its `defaultValues`
    // reads it (`record.<field>`).  Absent → no record prop (default path).
    recordVar: state.recordVar,
    recordType: state.recordType,
    // The form sends the record's values back, so it must not send them with a
    // version it was not filled from.
    versioned: state.recordVar !== undefined && op.ifMatch,
    aggregateName: operationNameSuffix(op, agg.name),
    aggregateNameCamel: lowerFirst(agg.name),
    opName: op.name,
    opPascal,
    opCamel: escapeTsIdent(lowerFirst(op.name)),
    idExpr,
    humanOp: state.opLabel?.markup ?? humanize(op.name),
    // The dialog title: the authored `Modal { title: … }` (already translated,
    // the `modalTitle` catalog slot) when present, else the humanized op name —
    // which is what every pack hardcoded before the slot was honoured.  Two
    // spellings because packs render the title in both positions: markup text
    // (`<DialogTitle>`) and a JS prop (Mantine's `modals.open({ title })`).
    // Pack chrome the TEMPLATE bakes in: the dialog's dismiss label and its
    // close icon's name, routed through the `chrome.*` keys `opDialogChrome`
    // picks so the catalog entries the extraction pass records for a Modal are
    // actually USED (an unused entry is the same dead-catalog bug as an
    // unrendered slot, seen from the other side).  Neither ever equals
    // `humanOp`.
    successMessage:
      state.successMessage ??
      JSON.stringify(chromeMessage(operationToastName(pack.manifest.sentenceChrome, op.name))),
    onResultSuccessJs: state.onResultSuccessJs,
    onResultReadsResponse: state.onResultReadsResponse,
    onResultCatchJs: state.onResultCatchJs,
    cancelLabel: state.cancelLabel ?? chromeMessage(opDialogChrome(humanize(op.name)).dismiss),
    closeLabelExpr:
      state.closeLabelExpr ??
      JSON.stringify(chromeMessage(opDialogChrome(humanize(op.name)).close)),
    modalTitle: state.modalTitle || state.opLabel?.markup || humanize(op.name),
    modalTitleExpr:
      state.modalTitleExpr ?? state.opLabel?.expr ?? JSON.stringify(humanize(op.name)),
    slug: routeSegmentFor(agg.name),
    errorTestid: `${routeSegmentFor(agg.name)}-op-${op.name}${FORM_ERROR_TESTID_SUFFIX}`,
    srcImportPrefix,
    fieldArrays,
    idTargets: idTargets.map((t) => ({
      name: t.name,
      nameCamel: lowerFirst(t.name),
      namePlural: plural(t.name),
      hookVar: idTargetHookVar(t),
    })),
    useController,
    defaultValuesTs,
    hasParams: fieldHtmls.length > 0,
    fieldHtmls,
    triggerLabel: state.triggerLabel,
    triggerPrimary: state.triggerPrimary,
    // `when`-gated op: a component-owned trigger (shadcn/mui/chakra) takes
    // `disabled` + `disabledReason` props from the call site.
    gated: state.gate !== undefined || state.triggerGated === true,
    destructured: (() => {
      // Scan the rendered field markup to keep only the destructured
      // pieces the form actually references — when every field is wired
      // via <Controller render={({ field, fieldState }) => …}>, `register`
      // and the formState `errors` map fall out as unused locals.
      const formBody = fieldHtmls.join("\n");
      const usesRegister = /\bregister\(/.test(formBody);
      // The form-level failure message reads `errors.root` whatever the fields do.
      const usesErrors = true;
      const parts: string[] = [];
      if (usesRegister) parts.push("register");
      parts.push("handleSubmit");
      // setError is required by the catch-block `applyServerErrors` call
      // emitted by the pack's form-op-module template (see
      // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/frontend-acl.md).  Always included.
      parts.push("setError");
      if (useController) parts.push("control");
      if (usesErrors) parts.push("formState: { errors }");
      return `{ ${parts.join(", ")} }`;
    })(),
  };
  const rendered = pack.render("form-op-decls", tplCtx);
  // The `can_<op>` probe of a `when`-gated op rides beside the mutation hook,
  // against the same id — pack-independent, so the shell owns it.
  const decls = state.gate
    ? `${rendered.endsWith("\n") ? rendered : rendered + "\n"}  const ${state.gate.local} = ${state.gate.hook}(${idExpr});`
    : rendered;
  const moduleScope = pack.render("form-op-module", tplCtx);
  return {
    decls: decls.endsWith("\n") ? decls : decls + "\n",
    moduleScope: moduleScope.endsWith("\n") ? moduleScope : moduleScope + "\n",
    usesNavigate: false,
  };
}

/** Workflow-form variant of renderFormOfWiring.  Same
 *  RHF wiring, but the request type / mutation hook / import
 *  source come from the workflow surface (`<Wf>Request`,
 *  `use<Wf>Workflow`, `../api/workflows`) instead of the
 *  aggregate's. */
function renderFormRunsWiring(
  state: WorkflowFormState,
  pack: LoadedPack,
  srcImportPrefix: string,
): FormWiring {
  const { workflow, idTargets, useController, defaultValuesTs, onSubmitJs, fieldArrays } = state;
  // The walker already resolved this workflow's identifier base against the
  // deployable's universe (`ir/util/request-names.ts`); reading it back is
  // what keeps `<base>Request` / `use<base>Workflow` here identical to what
  // `api/workflows.ts` exported.
  const wfPascal = state.requestBase;
  const tplCtx = {
    formGenerics: formGenericsFor(`${wfPascal}Request`, state.formStateType),
    workflowName: workflow.name,
    workflowPascal: wfPascal,
    humanWorkflow: humanize(workflow.name),
    srcImportPrefix,
    fieldArrays,
    idTargets: idTargets.map((t) => ({
      name: t.name,
      nameCamel: lowerFirst(t.name),
      namePlural: plural(t.name),
      hookVar: idTargetHookVar(t),
    })),
    useController,
    defaultValuesTs,
    hasDefaultOnSubmit: onSubmitJs === null,
  };
  const decls = pack.render("form-runs-decls", tplCtx);
  return {
    decls: decls.endsWith("\n") ? decls : decls + "\n",
    moduleScope: "",
    usesNavigate: onSubmitJs === null,
  };
}

/** Render one ComponentIR as a `.tsx` file: typed
 *  Props interface, default-export function component, useState
 *  declarations from the component's own state, body walked
 *  through the same machinery as page bodies.  Components don't
 *  have routes / titles, so the shell skips useParams /
 *  useEffect; they CAN have state and CAN invoke other user
 *  components. */
function renderComponentModule(
  name: string,
  params: ParamIR[],
  state: StateFieldIR[],
  body: ExprIR,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  /** UI api parameters — the SAME list the page shell threads.  A component
   *  body is a read-bearing region like any page body (`QueryView { of:
   *  Sales.Order.all }`), so the handle (`Sales`) has to resolve here too.
   *  Handed an empty list, `emitExpr`'s ref fallthrough emitted `/* unresolved:
   *  Sales *​/ undefined` and appended the member chain to it — a guaranteed
   *  TypeError that also fails `tsc --noEmit`. */
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  /** Aggregates / owning BCs reachable from this UI — needed for
   *  `Action(<instance>.<op>)` operation + mutation-hook resolution. */
  aggregatesByName: AggregateNames = new Set(),
  /** Declared value objects by name — a `valueobject`-typed prop is spelled
   *  structurally from its fields. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
  /** The domain facts the body walk reads. */
  model: WalkerModel = emptyWalkerModel(),
  /** Page name → route path, for `Action`'s `then: navigate(<Page>)`. */
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** Extern frontend functions declared on this ui (shim imports for
   *  body calls — same seam as pages). */
  externFunctions: ReadonlySet<string> = new Set(),
  /** Component-level `derived` bindings — read-only computed values
   *  hoisted as `useMemo` before the body (same as pages). */
  derived: DerivedIR[] = [],
  /** True when the hosting frontend deployable has `auth: ui`.  A component
   *  is the canonical host for `Action(<instance>.<op>)` buttons, so the same
   *  currentUser-only operation-`requires` gating applies here — when a button
   *  is gated, the component binds `currentUser` + imports `useSession`.
   *  Components never carry a page-level `requires`, so no Forbidden guard. */
  authUi: boolean = false,
  /** Named, typed component event handlers — the component twin of the page
   *  `actions` (Proposal A Stage 1). */
  actions: ActionIR[] = [],
  /** i18n key prefix (`page.<Name>` / `component.<Name>`) — set only when the
   *  UI has extractable strings, so literal text slots emit `{t(...)}`
   *  (M-T1.11 React runtime).  Undefined → raw text (byte-identical). */
  i18nPrefix: string | undefined = undefined,
  /** Names of the `extern` user components in scope — imported from their
   *  shims in the extern directory rather than the component directory. */
  externComponents: ReadonlySet<string> = new Set(),
  /** Menu-link gates by route (`navLinkGates`): a `NavLink` to a gated page
   *  renders behind the gate, which binds `currentUser` like an action gate. */
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  /** A public page renders the component, so its `currentUser` may be null. */
  visitors = false,
): string {
  const paramNames = new Set(params.map((p) => p.name));
  const cells = isBuiltinFrozenPack(pack.manifest.name)
    ? undefined
    : new StateTypes(aggregatesByName, valueObjects);
  const stateNames = new Set(state.map((s) => s.name));
  const derivedNames = new Set(derived.map((d) => d.name));
  // Planned before the walk, so every use site and the hoisted binding agree.
  const storeReserved = storeReservedNames({ stateNames, paramNames, derived, actions, body });
  const stateNow = cells ? planStateNow({ state, derived, actions, body }) : undefined;
  const {
    tsx,
    imports,
    usedParams,
    usesState,
    usesCurrentUser,
    usesRouterLink,
    usesNavigate,
    usedUserComponents,
    usesChildren,
    actionMutations,
    formOfs,
    usedExternFunctions,
    usedActions,
    usedStores,
    usesFragment,
    hoistedModuleDecls,
    dataBindings,
  } = walkBodyToTsx(
    body,
    pack,
    paramNames,
    stateNames,
    userComponents,
    apiParams,
    new Map(),
    model,
    new Map(),
    aggregateParamTypes(params, aggregatesByName),
    pageRoutes,
    externFunctions,
    derivedNames,
    authUi,
    i18nPrefix,
    navGates,
    storeReserved,
    awaitingActions(actions, (store, action) => storeMemberLocal(store, action, storeReserved)),
    visitors,
    stateNow,
  );
  // Component-derived bindings → hoisted `useMemo` computeds (same as the
  // page shell). Body refs resolve to the bare const via `derivedNames`.
  // A store read inside one records onto the SAME `usedStores` map the body
  // walk filled, so the shell hoists its selector binding — see the page
  // shell's twin for why (F9).
  const storeUses: Map<string, Set<string>> = usedStores ?? new Map();
  let derivedLines = "";
  let usesMemo = false;
  let usesStateForDerived = false;
  let usesCurrentUserOutsideBody = false;
  const seenDerived = new Set<string>();
  for (const d of derived) {
    const storeReads = collectStoreReads(d.expr);
    const dctx: WalkContext = {
      target: tsxTarget,
      imports,
      pack,
      paramNames,
      usedParams,
      usesNavigate,
      stateNames,
      derivedNames: new Set(seenDerived),
      storeReserved,
      usedStores: storeUses,
      ...(cells ? { i18nPrefix } : {}),
      authUi: false,
      usesState: false,
      usesCurrentUser: false,
      usesRouterLink: false,
      usesRouteId: false,
      userComponents: new Map(),
      usedUserComponents: new Set(),
      usesChildren: false,
      apiParamNames: new Map(),
      dataBindings: new Map(),
      lambdaParams: new Map(),
      shellLocals: new Set(),
      aggregatesByName: new Map(),
      domainAggregates: new Map(),
      model: emptyWalkerModel(),
      workflowsByName: new Map(),
      formOfs: [],
      actionMutations: [],
      collectedTestids: new Set(),
      usesCodeBlock: false,
      usesFileUpload: false,
    };
    const exprStr = emitExpr(d.expr, dctx);
    if (dctx.usesState) usesStateForDerived = true;
    if (dctx.usesCurrentUser) usesCurrentUserOutsideBody = true;
    const refs = new Set<string>();
    collectExprRefs(d.expr, refs);
    const deps = [
      ...[...refs].filter((n) => paramNames.has(n) || stateNames.has(n) || seenDerived.has(n)),
      // Store selector locals — a Zustand selector returns a new value when the
      // store cell changes, so the memo must depend on it or it goes stale.
      ...storeReads.map((r) => storeMemberLocal(r.store, r.member, storeReserved)),
      ...localeDep(d.expr, cells ? i18nPrefix : undefined, imports),
    ].sort();
    derivedLines += `  const ${d.name} = useMemo(() => ${exprStr}, [${[...new Set(deps)].join(", ")}]);\n`;
    seenDerived.add(d.name);
    usesMemo = true;
  }
  // Named-action handlers → hoisted `const <name> = … =>` consts (same as the
  // page shell; Proposal A Stage 1).
  let actionLines = "";
  let usesStateForActions = false;
  let usesNavigateForActions = false;
  if (actions.length > 0 && usedActions && usedActions.size > 0) {
    const actx: WalkContext = {
      actionTests: testedInActions(actions),
      target: tsxTarget,
      storeReserved,
      ...(stateNow ? { stateNow } : {}),
      ...(cells ? { payloadType: (t) => cells.value(t) } : {}),
      imports,
      pack,
      ...(cells ? { i18nPrefix } : {}),
      paramNames,
      usedParams,
      usesNavigate,
      // A component has no route table of its own (a `navigate(<Page>)` in a
      // component action falls back to `/<snake(page)>`, as the body walk does).
      pageRoutes,
      stateNames,
      derivedNames,
      authUi: false,
      usesState: false,
      usesCurrentUser: false,
      usesRouterLink: false,
      usesRouteId: false,
      userComponents: new Map(),
      usedUserComponents: new Set(),
      usesChildren: false,
      apiParamNames: new Map(),
      // A write or a read in an action hoists its hook beside the body's.
      dataBindings,
      lambdaParams: new Map(),
      shellLocals: new Set(),
      aggregatesByName: walkerAggregatesOf(model),
      domainAggregates: new Map(),
      model,
      workflowsByName: new Map(),
      formOfs: [],
      actionMutations: [],
      collectedTestids: new Set(),
      usesCodeBlock: false,
      usesFileUpload: false,
      externFunctions,
      usedExternFunctions,
      // Share the body walk's store-usage map so a store referenced ONLY from
      // an action body (`discard() { Cart.clear() }`) still drives the shell's
      // store-hook import + binding hoist (Stage 5).
      usedStores,
    };
    const handlers = renderActionHandlers(actions, usedActions, actx);
    if (handlers) {
      actionLines = `${handlers
        .split("\n")
        .map((l) => `  ${l}`)
        .join("\n")}\n`;
    }
    usesStateForActions = actx.usesState;
    if (actx.usesCurrentUser) usesCurrentUserOutsideBody = true;
    usesNavigateForActions = actx.usesNavigate;
  }
  const compUsesState = usesState || usesStateForDerived || usesStateForActions;
  // Components live at `src/components/<Name>.tsx` (one hop to `src/`),
  // so api imports for Action mutation hooks resolve via `../api/<agg>`.
  const actionWiring = renderActionMutations(actionMutations, "../", dataBindings);
  // Api-read hoisting — the component twin of the page shell's block above.
  // A read in a component body (`QueryView { of: Sales.Order.all }`) records
  // the same `DataBinding`, so it gets the same `use<Op><Agg>()` import + the
  // same `const <var> = use…()` declaration.  One hop to `src/`, so the
  // default `"../"` prefix is already right.
  const apiHookImports = renderApiHookImports(dataBindings, "../");
  const clock = holdClockForReads(dataBindings);
  const apiHookDecls =
    clock.decl +
    tsxTarget
      .renderDataBindings(
        [...clock.bindings.values()].map((h) => ({
          apiHandle: "",
          aggregateName: "",
          operation: "",
          kind: "query" as const,
          args: [],
          varName: h.varName,
          hookName: h.hookName,
          argsRendered: h.argsRendered,
        })),
      )
      .map((line) => `  ${line}\n`)
      .join("");
  // Form wiring (create / workflow / operation forms) — same as the
  // page shell: module-scope `<Op>Form` components + function-top hook
  // decls.  Component files sit one hop from `src/`, so the api/format
  // imports the wiring emits resolve via `../`.
  const form = formOfs.reduce<{
    decls: string;
    moduleScope: string;
    usesNavigate: boolean;
  }>(
    (acc, state) => {
      const w = renderFormOfWiring(state, pack, "../");
      return {
        decls: acc.decls + w.decls,
        moduleScope: acc.moduleScope + w.moduleScope,
        usesNavigate: acc.usesNavigate || w.usesNavigate,
      };
    },
    { decls: "", moduleScope: "", usesNavigate: false },
  );
  // See the page renderer above: a pack fragment's chrome binds `t` in this
  // file, and the import block is rendered on the next line.
  if (needsPackChromeT(form.moduleScope)) addImportToMap(imports, I18N_MODULE, "t");
  if (cells && i18nPrefix && state.some((f) => holdsText(f.init))) {
    addImportToMap(imports, I18N_MODULE, "t");
  }
  const bodyReactSpecifiers = takeReactSpecifiers(imports);
  const packDeclaresDecimal = takeDecimalImport(imports);
  // An action reads the loaded record too, so it is declared below the guard
  // that narrows it; the hooks of the ones that await stay above it.
  const pending = pendingReadGuard(dataBindings);
  let actionRuns = "";
  if (pending) ({ actionRuns, actionLines } = liftActionRuns(actionLines, imports));
  // Components don't have routes — useNavigate/Link still legal in
  // a component subtree (e.g. Button(to:) inside).
  const routerSpecifiers: string[] = [];
  const navigates = usesNavigate || usesNavigateForActions || form.usesNavigate;
  // A live page's `navigate` ends with the user's visit of the page.
  const visitNavigate = navigates && !isBuiltinFrozenPack(pack.manifest.name);
  if (navigates && !visitNavigate) routerSpecifiers.push("useNavigate");
  if (usesRouterLink) routerSpecifiers.push("Link as RouterLink");
  const reactRouterImport =
    routerSpecifiers.length > 0
      ? `import { ${routerSpecifiers.join(", ")} } from "${ROUTER_PACKAGE}";\n`
      : "";
  const visitImport = visitNavigate ? `import { useNavigate } from "../lib/page-per-path";\n` : "";
  const reactSpecifiers: string[] = [];
  if (usesFragment) reactSpecifiers.push("Fragment");
  if (state.some((f) => compUsesState && !stateNow?.cells.has(f.name)) || clock.decl)
    reactSpecifiers.push("useState");
  if (usesMemo) reactSpecifiers.push("useMemo");
  // See the page assembly above — body specifiers append, never re-sort.
  for (const n of [...bodyReactSpecifiers].sort()) {
    if (!reactSpecifiers.includes(n)) reactSpecifiers.push(n);
  }
  const reactImport =
    reactSpecifiers.length > 0 ? `import { ${reactSpecifiers.join(", ")} } from "react";\n` : "";
  // The component twin of the page shell's decimal binding.  It was computed
  // and then dropped on the floor (`_decimalImport`, never spliced), so a
  // `component` hosting a money `state {}` field emitted `new Decimal("0")`
  // with nothing importing `Decimal` — TS2304, masked until now because the
  // pack's `field-input-money` declaration happened to render a `Decimal` line
  // into the same file whenever a money FORM was present.  Draining that
  // declaration (above) removes the accident, so the real owner has to be wired
  // — same commit, or the drain trades one broken shape for another.
  const decimalFallback =
    (usesState && state.some((f) => typeUsesMoney(f.type))) || packDeclaresDecimal
      ? `import Decimal from "decimal.js";\n`
      : "";
  // Components that reference Slot() or declare a `slot`-typed
  // param get `ReactNode` in scope — Slot() emits `{children}` and
  // slot params are typed as `ReactNode`.  `slot?` (optional) lowers
  // to `{kind: "optional", inner: {kind: "slot"}}` and gets the same
  // treatment, but emits as `name?: ReactNode` so the caller can
  // omit it.
  const hasSlotParam = params.some((p) => isSlotShape(p.type));
  const needsReactNode = usesChildren || hasSlotParam;
  const reactTypesImport = needsReactNode ? `import type { ReactNode } from "react";\n` : "";
  const userComponentImports = [...usedUserComponents]
    .sort()
    .map(
      (n) => `import ${n} from "${componentImportSpecifier("./", n, externComponents.has(n))}";\n`,
    )
    .join("");
  // Extern-function shim imports — components live at
  // `src/components/<Name>.tsx`, one hop from `src/lib/`.
  const externFunctionImports = [...(usedExternFunctions ?? [])]
    .sort()
    .map((n) => `import { ${n} } from "${externFunctionImportSpecifier("../lib/", n)}";\n`)
    .join("");
  // Props interface — every declared param becomes a typed field;
  // Slot()-using components also get a `children` field.  An
  // aggregate-typed param (`order: Order`) gets the aggregate's wire
  // DTO type (`OrderResponse`, imported from its api module) so member
  // accesses like `order.id` / `order.customerId` typecheck;
  // slot-typed params (`heading: slot` / `heading: slot?`) render as
  // `ReactNode` so the caller can drop any walker expression into the
  // prop; other params fall back to the route-param `string` shape.
  const dtoImports = new Map<string, string>(); // DTO type → api module
  // Declared value objects, for a `valueobject`-typed prop — the shared prop
  // layer spells one structurally from its fields (there is no importable
  // `<VO>Schema`; see `component-prop-type.ts`).
  const propType = (p: ParamIR): string => {
    if (p.type.kind === "entity" && aggregatesByName.has(p.type.name)) {
      dtoImports.set(`${p.type.name}Response`, `../api/${lowerFirst(p.type.name)}`);
      return `${p.type.name}Response`;
    }
    if (isSlotShape(p.type)) {
      return "ReactNode";
    }
    const action = actionShape(p.type);
    // A live pack types the callback by its declared argument, and the control
    // that starts it waits with it (`busy`).
    if (action && cells) {
      dtoImports.set("ActionHandler", "../platform/use-action");
      return action.arg
        ? `ActionHandler<[arg: ${componentPropTsType(action.arg, aggregatesByName, dtoImports, valueObjects)}]>`
        : "ActionHandler";
    }
    // `action` / `action(Order)` → void callback (Tier 2); the arg
    // maps by the same wire-DTO rule as a data param.
    if (action) {
      if (action.arg?.kind === "entity" && aggregatesByName.has(action.arg.name)) {
        dtoImports.set(`${action.arg.name}Response`, `../api/${lowerFirst(action.arg.name)}`);
        return `(arg: ${action.arg.name}Response) => void`;
      }
      return action.arg ? "(arg: string) => void" : "() => void";
    }
    // Component props carry their DECLARED type — NOT `typeRefAsTsString`,
    // whose `string` answer is right for a ROUTE param (React Router hands
    // every `:id` over as a string) but wrong here: it types
    // `component Badge(level: int)` as `level: string`, making `level > 2` a
    // TS2365 and `<Badge level={count} />` a TS2322.  Shared with Vue and
    // Svelte — all three emit the same language.
    return componentPropTsType(
      p.type,
      aggregatesByName,
      dtoImports,
      valueObjects,
      cells ? ABSENT : undefined,
    );
  };
  const propLines = params.map((p) => {
    // An optional parameter is an optional prop: the caller may leave it out,
    // or pass a value that is absent, which is `null`.
    if (p.type.kind !== "optional") return `  ${p.name}: ${propType(p)};`;
    return absentAsNull(p)
      ? `  ${p.name}?: ${propType({ ...p, type: p.type.inner })} | null;`
      : `  ${p.name}?: ${propType(p)};`;
  });
  if (usesChildren) propLines.push(`  children?: ReactNode;`);
  const session = { usesCurrentUser: usesCurrentUser || usesCurrentUserOutsideBody };
  const scope = {
    paramNames,
    usedParams,
    usedStores: storeUses,
    storeReserved,
    model,
    ...(cells && i18nPrefix !== undefined ? { i18nPrefix } : {}),
  };
  const stateLines = compUsesState
    ? state
        .map(
          (f) =>
            `  ${renderUseState(f, pack, session, cells, scope, stateNow?.cells.has(f.name))}\n`,
        )
        .join("")
    : "";
  // A `money` prop types as `Decimal`, and asks for decimal.js through a
  // sentinel rather than an import line — the file binds that name ONCE, with
  // the default import below, so a second `import type { Decimal }` would be
  // TS2300.  Drain it here or it serializes as a garbage import.
  const moneyProp = takeMoneyPropImport(dtoImports) || cells?.decimal === true;
  for (const [type, mod] of cells?.dtos ?? []) dtoImports.set(type, mod);
  const dtoImportLines = [...dtoImports.entries()]
    .map(([type, mod]) => `import type { ${type} } from "${mod}";\n`)
    .join("");
  const propsType =
    propLines.length > 0 ? `\nexport interface ${name}Props {\n${propLines.join("\n")}\n}\n` : "";
  // The body tests an absent value as `=== null`, so an omitted prop reads so.
  const destructureNames = params.map((p) => (absentAsNull(p) ? `${p.name} = null` : p.name));
  if (usesChildren) destructureNames.push("children");
  const propDestructure =
    destructureNames.length > 0 ? `{ ${destructureNames.join(", ")} }: ${name}Props` : "";
  const navigateLine =
    usesNavigate || usesNavigateForActions || form.usesNavigate
      ? `  const navigate = useNavigate();\n`
      : "";
  // currentUser binding for any gated `Action(...)` button in the body
  // (the action-level mirror of the page `requires` guard).  A component
  // never has a page-level `requires`, so this is binding-only — no
  // Forbidden short-circuit.  Components sit one hop from `src/`, so the
  // `useSession` shim resolves via `../`.
  const gate = renderPageGate(undefined, session.usesCurrentUser, "../", false, visitors);
  // Suppress used-prop warnings — params declared but unused at
  // walker-emit time (e.g. typed pass-through to a child component
  // not yet wired) shouldn't trigger TS lint noise.  We reference
  // them with a `void` block when none made it into `tsx`.
  void usedParams;
  const store = renderStoreWiring(storeUses, "../", storeReserved);
  // Component twin of the page shell's toast import (F3).
  const toastImport = usesToastEffect(body, actions, externFunctions)
    ? `import { toast } from "../lib/toast";\n`
    : "";
  const sessionEffectImport = renderSessionEffectImport(actions, "../");
  // Module-scope hoists (DataGrid's child component) — same contract as the
  // page shell above; a user `component` can host a DataGrid too.
  const moduleDecls = (hoistedModuleDecls ?? []).join("\n");
  // A body that is one slot is an embedded expression (`{view}`), which a
  // `return` would read as an object.
  const rendered = isBuiltinFrozenPack(pack.manifest.name) ? tsx : asExpression(tsx);
  // Assembled FIRST so the decimal.js import can be decided by scanning it —
  // the page shell's `belowImports` contract, applied here for the same reason
  // (a `Decimal` can come from a cast or an intrinsic, not just a money state
  // field, and only the rendered text knows).
  const belowImports = `${propsType}${form.moduleScope}${moduleDecls === "" ? "" : `${moduleDecls}\n`}
export default function ${name}(${propDestructure}) {
${navigateLine}${gate.binding}${store.decls}${actionWiring.decls}${form.decls}${stateLines}${derivedLines}${apiHookDecls}${actionRuns}${pending}${actionLines}  return (
    ${indentJsx(rendered, "    ")}
  );
}
`;
  if (/\buseCell</.test(stateLines)) addImportToMap(imports, "../platform/use-cell", "useCell");
  const packImports = renderImportLines(
    isBuiltinFrozenPack(pack.manifest.name) ? imports : importsSaidIn(belowImports, imports),
  );
  return `// Auto-generated.  Do not edit by hand.
${gate.import}${reactImport}${decimalImportFor(belowImports, moneyProp ? DECIMAL_DEFAULT_IMPORT : decimalFallback)}${reactTypesImport}${reactRouterImport}${visitImport}${withoutRepeatedNames(packImports, apiHookImports, dtoImportLines, actionWiring.imports)}${store.imports}${toastImport}${sessionEffectImport}${userComponentImports}${externFunctionImports}${belowImports}`;
}

/** An optional parameter that holds a value, as opposed to markup or a callback,
 *  whose absence nothing in the body compares. */
function absentAsNull(p: ParamIR): boolean {
  return (
    p.type.kind === "optional" && p.type.inner.kind !== "slot" && p.type.inner.kind !== "action"
  );
}

/** True when a param type is `slot` or `slot?` — both render as
 *  `ReactNode` in props. */
function isSlotShape(t: ParamIR["type"]): boolean {
  return t.kind === "slot" || (t.kind === "optional" && t.inner.kind === "slot");
}

/** Unwrap an `action` / `action?` param type to the action TypeIR, else
 *  undefined (extern-component-escape-hatch.md, Tier 2). */
export function actionShape(
  t: ParamIR["type"],
): Extract<ParamIR["type"], { kind: "action" }> | undefined {
  if (t.kind === "action") return t;
  if (t.kind === "optional" && t.inner.kind === "action") return t.inner;
  return undefined;
}

/** Emit the machine-owned typed-props interface for an `extern`
 *  component, beside its shim (`externComponentPropsPath`).  Each declared
 *  param becomes a typed field by the same rules `renderUserComponentFile`
 *  uses: an aggregate-typed param (`order: Order`) gets the wire DTO
 *  (`OrderResponse`, imported from its api module) so member accesses
 *  typecheck in the hand-written component; `slot` / `slot?` render as
 *  `ReactNode`; everything else falls back to the route-param shape.
 *  Regenerated every run — the user imports it to type their module. */
export function renderExternComponentProps(
  name: string,
  params: ParamIR[],
  aggregatesByName: AggregateNames = new Set(),
  /** Declared value objects by name.  A
   *  `valueobject`-typed prop is spelled structurally from its fields; with no
   *  index in reach the shared layer's floor fires, which is the intended
   *  behaviour for an unvalidated model. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
  /** A live design pack types a callback by its declared argument. */
  livePack = false,
): string {
  const dtoImports = new Map<string, string>(); // DTO type → api module
  const wireType = (t: ParamIR["type"]): string => {
    if (t.kind === "entity" && aggregatesByName.has(t.name)) {
      dtoImports.set(`${t.name}Response`, `../api/${lowerFirst(t.name)}`);
      return `${t.name}Response`;
    }
    // `orders: Order[]` — the doc's headline extern signature — maps to
    // the wire-DTO array so the widget sees `OrderResponse[]`.
    if (t.kind === "array") return `${wireType(t.element)}[]`;
    return "string";
  };
  const propType = (p: ParamIR): string => {
    if (p.type.kind === "entity" || (p.type.kind === "array" && p.type.element.kind === "entity")) {
      return wireType(p.type);
    }
    if (isSlotShape(p.type)) return "ReactNode";
    if (actionShape(p.type) && livePack) {
      return paramPropTsType(p, aggregatesByName, dtoImports, valueObjects);
    }
    // `action` / `action(Order)` → a void callback the component fires
    // (Tier 2); the arg type maps by the same wire-DTO rule as a data
    // param, so the hand-written widget sees `(order: OrderResponse) =>
    // void` and calls it from its own handlers.
    const action = actionShape(p.type);
    if (action) {
      return action.arg ? `(arg: ${wireType(action.arg)}) => void` : "() => void";
    }
    // Same declared-type rule as the generated-component props above — the
    // hand-written widget must see `level: number`, not `level: string`.
    return componentPropTsType(p.type, aggregatesByName, dtoImports, valueObjects);
  };
  const propLines = params.map((p) => {
    // An optional parameter is an optional prop: the caller may leave it out.
    return `  ${p.name}${p.type.kind === "optional" ? "?:" : ":"} ${propType(p)};`;
  });
  const needsReactNode = params.some((p) => isSlotShape(p.type));
  const reactTypesImport = needsReactNode ? `import type { ReactNode } from "react";\n` : "";
  // A `money` prop types as `Decimal`, and asks for decimal.js through a
  // sentinel rather than an import line — the file binds that name ONCE, with
  // the default import below, so a second `import type { Decimal }` would be
  // TS2300.  Drain it here or it serializes as a garbage import.
  const moneyProp = takeMoneyPropImport(dtoImports);
  const dtoImportLines =
    (moneyProp ? DECIMAL_DEFAULT_IMPORT : "") +
    [...dtoImports.entries()]
      .map(
        ([type, mod]) => `import type { ${type} } from "${rebaseIntoExternComponentDir(mod)}";\n`,
      )
      .join("");
  const body =
    propLines.length > 0
      ? `export interface ${name}Props {\n${propLines.join("\n")}\n}\n`
      : `export type ${name}Props = Record<string, never>;\n`;
  return `// Auto-generated — typed props for the extern component '${name}'.
// Do not edit; overwritten on every generate.  Import this type from your
// hand-written module (declared via \`component ${name}(...) extern from\`).
${reactTypesImport}${dtoImportLines}\n${body}`;
}

/** Emit the machine-owned re-export shim for an `extern` component, in the
 *  extern directory (`externComponentShimPath`).  Call sites import the shim;
 *  it forwards the default export to the hand-written module at the `from`
 *  path (src-relative).  Loom owns this shim and `<Name>.props.ts`; the user
 *  owns the target module.  A missing target is a `tsc` error here — the
 *  fail-fast. */
export function renderExternComponentShim(name: string, externPath: string): string {
  const user = externComponentUserSpecifier("react", externPath);
  const props = externComponentPropsSpecifier(name);
  return `// AUTO-GENERATED extern component shim. Re-exports the hand-written module
// declared via \`component ${name}(...) extern from "${externPath}"\`.
// This file and '${props}' are regenerated; '${user}' is yours to edit.
export { default } from "${user}";
export type { ${name}Props } from "${props}";
`;
}

/** Collect every name referenced in an expression (via `ref` nodes),
 *  used to derive the deps array for `derived` `useMemo`s and the
 *  page `title:` `useEffect`.
 *
 *  Deep: it rides the shared, exhaustively-`never`-checked IR walker
 *  (`walkExprDeep`) rather than a hand-rolled switch, so every ref
 *  reachable from the expression is a dep — including the ones a
 *  four-arm copy dropped (a ternary's test/branches, a member or
 *  method-call RECEIVER, list/object elements, `match` arms).  A
 *  missing dep freezes the memo at its first-render value while the
 *  state it reads keeps changing, and `tsc` cannot see it.  Callers
 *  filter the result down to the names actually in render scope
 *  (params / state / earlier derived), so over-collecting a lambda
 *  parameter is inert. */
function collectExprRefs(expr: ExprIR, out: Set<string>): void {
  walkExprDeep(expr, (e) => {
    // A `<Store>.<field>` read is NOT a ref to the page binding of that name —
    // it renders as the shell's selector local, whose name is store-qualified
    // when it collides.  `collectStoreReads` returns those separately so the
    // deps array can name the local rather than a same-named state cell.
    if (e.kind === "ref" && e.refKind === "store-field") return;
    if (e.kind === "ref") out.add(e.name);
  });
}

/** Split the hook of each action that awaits off its handler, so the handler can
 *  stand below an early return: `const __saveRun__0 = useActionRun();` above it
 *  and `const save = __saveRun__0(async () => …)` below. */
function liftActionRuns(
  source: string,
  imports: Map<string, Set<string>>,
): { actionRuns: string; actionLines: string } {
  let actionRuns = "";
  const actionLines = source.replace(
    /^( *)const (\w+) = useAction\(/gm,
    (_line, indent: string, name: string) => {
      const run = `__${name}Run__0`;
      actionRuns += `${indent}const ${run} = useActionRun();\n`;
      return `${indent}const ${name} = ${run}(`;
    },
  );
  if (actionRuns)
    for (const names of imports.values()) if (names.delete("useAction")) names.add("useActionRun");
  return { actionRuns, actionLines };
}

/** What the page does about the reads its elements do not answer for
 *  (`DataBinding.waits`): an action needs the answer, so the page is shown once it
 *  is there; and a failed read that nothing on the page tests shows its message. */
function pendingReadGuard(bindings: ReadonlyMap<string, DataBinding>): string {
  return [...bindings.values()]
    .map(({ varName: v, waits, testsFailure }) => {
      const message = `<p role="alert">{${v}.error.message}</p>`;
      if (waits === "answer")
        return `  if (${v}.data === undefined) return ${v}.error ? ${message} : null;\n`;
      return waits === "failure" && !testsFailure
        ? `  if (${v}.data === undefined && ${v}.error) return ${message};\n`
        : "";
    })
    .join("");
}

/** A read's arguments are its cache key, so a clock read among them holds one
 *  value per mount: a fresh instant on every render is a new query on every
 *  render, and the read never answers. */
function holdClockForReads(bindings: Map<string, DataBinding>): {
  decl: string;
  bindings: Map<string, DataBinding>;
} {
  const reads = (b: DataBinding): boolean => b.argsRendered.some((a) => a.includes(CLOCK_READ_JS));
  if (![...bindings.values()].some(reads)) return { decl: "", bindings };
  const held = "__mountedAt";
  return {
    decl: `  const [${held}] = useState(() => ${CLOCK_READ_JS});\n`,
    bindings: new Map(
      [...bindings].map(([k, b]) => [
        k,
        reads(b)
          ? { ...b, argsRendered: b.argsRendered.map((a) => a.replaceAll(CLOCK_READ_JS, held)) }
          : b,
      ]),
    ),
  };
}

/** Render one `state {}` field as a React `useState`
 *  declaration: `const [name, setName] = useState<T>(init);`.  Init
 *  comes from the field's optional `=` initializer; absent
 *  initializers fall back to the type's zero value. */
function renderUseState(
  field: StateFieldIR,
  pack: LoadedPack,
  session: { usesCurrentUser: boolean },
  cells: StateTypes | undefined,
  scope: InitScope,
  /** An action asks for the state's value at that moment. */
  cell = false,
): string {
  const setter = reactStateSetter(field.name);
  const tsType = cells ? cells.cell(field) : stateTypeAsTsString(field.type);
  const init =
    field.init !== undefined
      ? renderInitExpr(field.init, pack, session, scope)
      : zeroValueForType(field.type);
  if (cell)
    return `const [${field.name}, ${setter}, ${reactStateNow(field.name)}] = useCell<${tsType}>(${init});`;
  return `const [${field.name}, ${setter}] = useState<${tsType}>(${init});`;
}

/** A memo that holds a translated text reads it again after a locale switch. */
function localeDep(
  expr: ExprIR,
  i18nPrefix: string | undefined,
  imports: Map<string, Set<string>>,
): readonly string[] {
  if (i18nPrefix === undefined || !holdsText(expr)) return [];
  addImportToMap(imports, I18N_MODULE, "getLocale");
  return ["getLocale()"];
}

/** Whether an expression reads the translation runtime. */
function holdsText(expr: ExprIR | undefined): boolean {
  let found = false;
  walkExprDeep(expr, (e) => {
    if (e.kind === "modelText") found = true;
  });
  return found;
}

/** What a state initializer can read from the page around it: a route
 *  parameter and a store field.  A read of either records onto the shell's own
 *  sets, so the shell declares what the initializer names.  `model` tells a value
 *  object's construction from a component's; `i18nPrefix` is set where a text is
 *  translated. */
type InitScope = Pick<
  WalkContext,
  "paramNames" | "usedParams" | "usedStores" | "storeReserved" | "model" | "i18nPrefix"
>;

/** Render a state-field initializer ExprIR as a JS expression string.  Reuses
 *  the shape `emitExpr` produces, outside the body walk: an initializer cannot
 *  reference state (it evaluates at component-mount time). */
function renderInitExpr(
  expr: ExprIR,
  pack: LoadedPack,
  session: { usesCurrentUser: boolean },
  scope: InitScope,
): string {
  const dummy: WalkContext = {
    target: tsxTarget,
    imports: new Map(),
    pack,
    ...(scope.i18nPrefix !== undefined ? { i18nPrefix: scope.i18nPrefix } : {}),
    paramNames: scope.paramNames,
    usedParams: scope.usedParams,
    usedStores: scope.usedStores,
    storeReserved: scope.storeReserved,
    usesNavigate: false,
    stateNames: new Set(),
    derivedNames: new Set(),
    authUi: false,
    usesState: false,
    usesCurrentUser: false,
    usesRouterLink: false,
    usesRouteId: false,
    userComponents: new Map(),
    usedUserComponents: new Set(),
    usesChildren: false,
    apiParamNames: new Map(),
    dataBindings: new Map(),
    lambdaParams: new Map(),
    shellLocals: new Set(),
    aggregatesByName: new Map(),
    domainAggregates: new Map(),
    model: scope.model,
    workflowsByName: new Map(),
    formOfs: [],
    actionMutations: [],
    collectedTestids: new Set(),
    usesCodeBlock: false,
    usesFileUpload: false,
  };
  const js = emitExpr(expr, dummy);
  if (dummy.usesCurrentUser) session.usesCurrentUser = true;
  return js;
}

/** Map a Loom `TypeIR` to the TS type used in `useState<T>(...)`.
 *  on a frozen design pack (a live one: `StateTypes`): a type with fields is
 *  `any`. */
function stateTypeAsTsString(type: TypeIR): string {
  // `| null` too: an optional cell initialised `= null` (the absent value a
  // `.ddd` author writes) holds `null`, not `undefined`.
  return stateType(type, { opaque: "any", named: () => "any", absent: " | null | undefined" });
}

/** Default initial value for a state field that doesn't declare an
 *  `=` initializer.  Delegated to `tsxTarget.defaultInitFor` —
 *  see `src/generator/_walker/target.ts` for the contract.  The
 *  per-type zero-value table now lives next to the rest of TSX
 *  framework-specific rendering.  Spec §6 still pins the values. */
function zeroValueForType(type: TypeIR): string {
  return tsxTarget.defaultInitFor(type);
}

/** Render a `ParamIR` (route param) as the TS type the
 *  `useParams<{...}>()` generic should declare for it.  Every route
 *  param is `string` at the React-Router level; the original Loom
 *  type intent (e.g. `Order id`) is preserved in the IR but doesn't
 *  affect the typed-useParams shape today.
 *  A future change can layer `z.coerce` or similar at the page-
 *  shell to convert to the declared types. */
function typeRefAsTsString(p: ParamIR): string {
  void p;
  return "string";
}
