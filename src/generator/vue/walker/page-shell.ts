import type {
  ActionIR,
  DerivedIR,
  ExprIR,
  PageIR,
  ParamIR,
  StateFieldIR,
  StoreIR,
  TypeIR,
  UiApiParamIR,
} from "../../../ir/types/loom-ir.js";
import { typeUsesMoney } from "../../../ir/types/loom-ir.js";
import {
  escapeTsIdent,
  humanize,
  lowerFirst,
  plural,
  snake,
  upperFirst,
} from "../../../util/naming.js";
import { coerceMoneyStateInit, usesDecimalBinding } from "../../_expr/js-intrinsics.js";
import { forbiddenTexts } from "../../_frontend/auth-ui.js";
import {
  type AggregateNames,
  componentPropTsType,
  type PropValueObject,
  takeMoneyPropImport,
} from "../../_frontend/component-prop-type.js";
import {
  componentImportSpecifier,
  externComponentPropsSpecifier,
  externComponentUserSpecifier,
  externFunctionImportSpecifier,
  rebaseIntoExternComponentDir,
} from "../../_frontend/extern-shim.js";
import { formSeedTs } from "../../_frontend/form-helpers.js";
import { formSpecEnvOf, operationFormSpec } from "../../_frontend/form-spec.js";
import { renderGateExpr } from "../../_frontend/gate-expr.js";
import { pageEmitPath } from "../../_frontend/page-identity.js";
import { usesToastEffect } from "../../_frontend/toast-effect.js";
import type { ImportSpec, LoadedPack } from "../../_packs/loader.js";
import { chromeMessage, opDialogChrome } from "../../_walker/i18n-chrome.js";
import { localizedPageTitle } from "../../_walker/i18n-emit.js";
import { storeHookName, storeMemberLocal } from "../../_walker/js-target-helpers.js";
import { addImportToMap, I18N_MODULE, needsPackChromeT } from "../../_walker/render-primitive.js";
import type { DataBinding } from "../../_walker/walker-core.js";
import {
  closeUsedActions,
  emitExpr,
  emitStmt,
  extendLambdaParams,
  type FormOfState,
  type ImportMap,
  type OperationFormState,
  renderActionMutationArg,
  type WalkContext,
  type WalkResult,
  walkBody,
} from "../../_walker/walker-core.js";
import {
  emptyWalkerModel,
  type WalkerModel,
  walkerAggregatesOf,
} from "../../_walker/walker-model.js";
import { idTargetHookVar } from "../../react/form-helpers.js";
import { vueTarget } from "./vue-target.js";

/** A `state {}` field's `ref(...)` initial value: the declared `= <init>`
 *  through the real expression emitter (as the React and Svelte shells do),
 *  with an empty context — an initializer evaluates before any ref exists, so
 *  it cannot reference state or params.  The type's zero value only when there
 *  is no initializer. */
function renderVueStateInit(field: StateFieldIR, pack: LoadedPack): string {
  const init = field.init !== undefined ? emitExpr(field.init, initCtx(pack)) : undefined;
  return coerceMoneyStateInit(field.type, init ?? vueTarget.defaultInitFor(field.type));
}

/** An empty `WalkContext` for a state initializer: no params, state, derived
 *  or components are in scope. */
function initCtx(pack: LoadedPack): WalkContext {
  return {
    target: vueTarget,
    imports: new Map(),
    pack,
    paramNames: new Set(),
    usedParams: new Set(),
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
    model: emptyWalkerModel(),
    workflowsByName: new Map(),
    formOfs: [],
    actionMutations: [],
    collectedTestids: new Set(),
    usesCodeBlock: false,
    usesFileUpload: false,
  };
}

/** A page-state field's TS type, for the cases `ref()` can't infer.  Only the
 *  shapes reachable from an explicit annotation are spelled out; anything else
 *  falls back to `unknown[]`-free `any`-free inference at the `ref()` call. */
function vueStateTypeAsTs(t: TypeIR): string {
  switch (t.kind) {
    case "array":
      return `${vueStateTypeAsTs(t.element)}[]`;
    case "optional":
      return `${vueStateTypeAsTs(t.inner)} | null`;
    case "primitive":
      return t.name === "bool"
        ? "boolean"
        : t.name === "int" || t.name === "long" || t.name === "decimal"
          ? "number"
          : "string";
    // An id / enum / value-object / entity element is carried as its wire
    // string form in page state (the walker binds ids as strings).
    default:
      return "string";
  }
}

// A `this.<param>` op-default seeds `defaultValuesTs` as `record.<field>` (the
// shared walker's `seedsOpFormRecord` convention — `record` is React's threaded
// prop name).  Vue inlines the op-form in `<script setup>`, where the loaded
// aggregate is the in-scope component prop, already spelled by the resolved
// id expression as `<recordExpr>.id`.  Re-point the seed's `record.` token at
// that expression so the value binds at setup — no prop/reset plumbing needed.
// Guarded on the `.id` suffix so the by-name / render-lambda case (`id ?? ""`,
// record not in `<script setup>` scope) is left as the type-zero seed.
function recordQualifiedSeed(
  defaultValuesTs: string,
  recordVar: string | undefined,
  resolvedIdExpr: string,
): string {
  if (!recordVar || !resolvedIdExpr.endsWith(".id")) return defaultValuesTs;
  const recordExpr = resolvedIdExpr.slice(0, -".id".length);
  return defaultValuesTs.replace(/\brecord\./g, `${recordExpr}.`);
}

/** Where an operation dialog's form takes its values.  A record-threaded seed
 *  (`record.<field>`, see `formSeedTs`) binds at setup when the record is the
 *  in-scope component prop; inside a QueryView's data lambda it is not, so the
 *  form starts on the record-free seed and the opener — which the trigger hands
 *  the loaded record — writes the record seed into it each time the dialog
 *  opens. */
function opFormSeeds(
  st: OperationFormState,
  resolvedIdExpr: string,
  formVar: string,
): { setup: string; recordParam: string; onOpen: string } {
  if (!st.recordVar || resolvedIdExpr.endsWith(".id")) {
    return {
      setup: recordQualifiedSeed(st.defaultValuesTs, st.recordVar, resolvedIdExpr),
      recordParam: "",
      onOpen: "",
    };
  }
  const spec = operationFormSpec(
    st.agg,
    st.op,
    formSpecEnvOf(st.home, () => false),
  );
  return {
    setup: formSeedTs(spec, st.home, {}),
    recordParam: `, record?: ${st.recordType}`,
    onOpen: `if (record) Object.assign(${formVar}.values, ${st.defaultValuesTs}); `,
  };
}

// ---------------------------------------------------------------------------
// Vue page shell — assembles a generated `.vue` SFC around a walked
// page body.  The Vue analogue of `react/walker/page-shell.ts`, v1
// scope (vue-frontend-plan.md):
//
//   - `<script setup lang="ts">` carries the api-composable hoists,
//     route-param reads, `ref()` state fields, and the `navigate`
//     adapter the walked markup references.
//   - api handles are wrapped in `reactive(...)`: vue-query returns
//     an object of nested Refs, and Vue templates only auto-unwrap
//     TOP-LEVEL refs — `customerAll.data` in a `v-if` would otherwise
//     be an always-truthy Ref.  `reactive()` deep-unwraps, so the
//     SAME rendered expression reads correctly in template and
//     script positions.
//   - the walker emits `navigate("/path")` for `Button(to:)` — a
//     local `const navigate = (to: string) => { void router.push(to) }`
//     adapter keeps that contract without a new WalkerTarget seam.
//   - form wiring assembles from the FormOfState records: an
//     aggregate create-form gets the `form` LoomForm instance + the
//     `create` mutation handle the pack's primitive-form-of markup
//     references; a workflow run-form gets the same with the `run`
//     mutation handle; each operation form gets a v-dialog appended
//     after the walked body, dialog state, an open-fn, and its own
//     `<op>Form` instance.  A default-submit create/workflow form
//     imports `pushToast` for its success toast (the host is mounted
//     by the app-shell — see `hasToastHost` in index.ts).
// ---------------------------------------------------------------------------

/** Everything the SFC assembler needs beyond the walk result. */
export interface VuePageShellInput {
  page: PageIR;
  /** Route params the page's route declares (`:id` → `id`). */
  routeParams: readonly string[];
  result: WalkResult;
  /** Active design pack — operation dialogs render through its
   *  `op-dialog` template so the modal markup stays pack-owned
   *  (v-dialog on vuetify, the ui Dialog components on shadcnVue). */
  pack: LoadedPack;
  /** Names of `extern` user components — imported from their `<Name>.ts`
   *  re-export shim in the extern directory (forwarding the hand-written
   *  module), unlike walked components (`<Name>.vue`). */
  externComponents?: ReadonlySet<string>;
  /** The ui's `extern function` names.  A ui that declares `toast` owns the
   *  name — the walker binds its shim — so the page must NOT also import the
   *  built-in effect over it. */
  externFunctions?: ReadonlySet<string>;
  /** True when the frontend opts into `auth: ui` — a page's `requires` gate
   *  then renders a `v-if` `<Forbidden/>` guard against the verified session
   *  claims (`useSession().user`).  Absent ⇒ ungated. */
  authUi?: boolean;
  /** The ui's `store` declarations — the field/action shape the store
   *  wiring needs to bind each used member (a field → reactive `computed`,
   *  an action → a bound callable).  Empty when the ui declares no stores. */
  stores?: readonly StoreIR[];
  /** The ui's `api X: Y` bindings — the api-param handles a page action may
   *  await (`match await Sales.Order.op()` — async-actions-and-effects.md
   *  Stage 2).  Threaded into the action-handler walk so `tryDetectApiHook`
   *  recognises the awaited op + hoists its vue-query mutation. */
  apiParams?: readonly UiApiParamIR[];
  /** Aggregates reachable from this UI's deployable — the awaited op's
   *  aggregate is looked up here (its `operation` params build the request
   *  payload; its `or`-union response type names the discriminated DTO). */
  aggregatesByName?: AggregateNames;
  /** The domain facts the action walk reads — classifies the awaited union's
   *  error variant (via the owning context's `error` payloads). */
  model?: WalkerModel;
  /** Page name -> route.  The BODY walk already receives this; the action walk
   *  did not, so a `navigate(<Page>)` in an action body resolved the fallback
   *  `/<snake(page)>` rather than the destination's declared `route:`. */
  pageRoutes?: ReadonlyMap<string, string>;
  /** i18n key prefix (`page.<Name>`) — set only when the UI has extractable
   *  strings; the page `title:` keys against it. */
  i18nPrefix?: string;
}

export function renderVuePage(input: VuePageShellInput): string {
  const { page, routeParams, result } = input;
  // `toast(<msg>)` is rendered verbatim by every walker target, exactly like
  // `navigate(…)`, so without this import the page references a symbol the
  // project never declares (TS2304 under `vue-tsc`).  React and Svelte wire the
  // shared self-mounting module; Vue does NOT need it — it already ships
  // `src/lib/toast.ts`, a reactive queue the app-shell hosts for realtime and
  // form-success toasts.  Aliasing its `pushToast` puts the page effect through
  // the pack's own host instead of standing up a second mechanism beside it.
  if (usesToastEffect(page.body, page.actions ?? [], input.externFunctions)) {
    // The canonical ONE-LEVEL key, like `../i18n` and `../api/client`: the fold
    // below looks it up by that exact string and `adjustDepth` rewrites it for
    // a nested page.  Writing the page's own prefix here instead makes the fold
    // miss on any page under a subdirectory — which is how the first draft of
    // this fix silently kept the bug for `src/pages/orders/list.vue`.
    addImportToMap(result.imports, "../lib/toast", "pushToast as toast");
  }
  const script: string[] = [];
  const vueImports = new Set<string>();

  // Route params — `const id = computed(() => route.params.id as string)`
  // would be the reactive form, but walker-rendered expressions read
  // the bare name (`id`), so bind plain consts off `useRoute()`; a
  // param change remounts via the router's default behaviour for
  // generated CRUD pages.
  // Form wiring (the vee-validate `useLoomForm` runtime, D-VUE-FRONTEND):
  //   - an aggregate create-form gets `const form = useLoomForm(...)`
  //     + the `create` mutation handle the pack's primitive-form-of
  //     markup references;
  //   - each operation form gets a v-dialog appended after the walked
  //     body, an open-fn the trigger button calls, its own
  //     `<op>Form` instance, and the mutation handle.
  const opFormLines: string[] = [];
  const opFormStates = result.formOfs.filter(
    (f): f is OperationFormState => f.kind === "operation",
  );
  const aggFormState = result.formOfs.find((f) => f.kind === "aggregate");
  const wfFormState = result.formOfs.find((f) => f.kind === "workflow");
  const usesLoomForm =
    aggFormState !== undefined || wfFormState !== undefined || opFormStates.length > 0;
  // A default-submit create/workflow form (no custom `onSubmit:`) renders
  // the pack's `form-default-onsubmit` body, which pushes a success toast
  // on completion — so the page imports `pushToast` and the app-shell
  // mounts the toast host (gated on `hasToastHost` in index.ts).
  const usesFormToast = formNeedsToast(aggFormState) || formNeedsToast(wfFormState);
  // Create + workflow forms' default submit bodies navigate.
  const idExprParams = new Set<string>();
  for (const state of opFormStates) {
    for (const p of routeParams) {
      if (state.idExpr.includes(p)) idExprParams.add(p);
    }
  }

  // Api-composable hoists, deduped by var name; `reactive()` wrapper
  // per the header note.
  const hookLines: string[] = [];
  const apiImports = new Map<string, Set<string>>();
  const seenVars = new Set<string>();
  // Hoisted hook args were rendered at WALK time (template-position
  // forms: state refs are bare names) but the hoist line lives in
  // SCRIPT position — re-point state-field reads at `.value`.  Plain
  // captured values, not reactive inputs: a vue filter input doesn't
  // live-refetch yet (the api module would need MaybeRefOrGetter
  // params — tracked as a parity follow-up).
  const stateNames = new Set(page.state.map((f) => f.name));

  // Page `derived` bindings → hoisted `computed`s.  The expression runs
  // in script position, so state reads re-point to `.value` (the same
  // rewrite the hoisted hook args use); `computed` auto-tracks deps.
  const repointDerived = (s: string): string => {
    let out = s;
    for (const n of stateNames) {
      out = out.replace(new RegExp(`\\b${n}\\b(?!\\.value)`, "g"), `${n}.value`);
    }
    return out;
  };
  const derivedResult = buildDerivedLines(
    page.derived,
    input.pack,
    new Set(page.params.map((p) => p.name)),
    stateNames,
    repointDerived,
    result.usedStores,
    input.stores ?? [],
    new Set([...stateNames, ...page.params.map((p) => p.name), ...page.derived.map((d) => d.name)]),
    page.title
      ? { expr: page.title, imports: result.imports, i18nPrefix: input.i18nPrefix }
      : undefined,
  );
  const derivedLines = derivedResult.lines;
  if (derivedLines.length > 0) vueImports.add("computed");
  // The per-page document title: `watchEffect` re-runs when the title's state
  // / param reads change, mirroring React's `useEffect` and Svelte's `$effect`.
  const titleEffectLine = page.title
    ? `watchEffect(() => { document.title = ${TITLE_LOCAL}.value; });`
    : undefined;
  if (titleEffectLine) vueImports.add("watchEffect");

  // Named-action handlers → `<script setup>` arrow consts (Proposal A
  // Stage 1).  Built before stateLines so a handler that mutates state
  // forces the `ref()` declaration (same as a derived that reads state).
  // The shared `result.usedStores` map flows in so a store referenced ONLY
  // from an action body (`discard() { Cart.clear() }`) still drives the
  // shell's store import + member bind (Stage 5).
  const actionResult = buildActionLines(
    page.actions,
    result.usedActions ?? new Set(),
    input.pack,
    new Set(page.params.map((p) => p.name)),
    stateNames,
    repointDerived,
    result.usedStores,
    {
      // An action may `match await Sales.Order.op()` (Stage 2) — thread the
      // api-param handles + aggregate/context maps so the awaited op is detected
      // and its vue-query mutation hoisted (registered into the shared
      // `result.dataBindings`, drained by the hoist loop below).
      apiParamNames: new Map((input.apiParams ?? []).map((p) => [p.name, p.apiName])),
      aggregatesByName: input.aggregatesByName,
      model: input.model,
      dataBindings: result.dataBindings,
      pageRoutes: input.pageRoutes,
    },
  );
  const actionLines = actionResult.lines;

  // The magic route `id` (`byId(id)`, or a `DestroyForm`'s hoisted handler)
  // binds from `route.params.id` whenever the body — OR an action that awaited
  // an instance op (Stage 2) — referenced it, regardless of an `:id` segment.
  // Matches React's unconditional `useParams<{id:string}>()`: a `DestroyForm`
  // on a non-detail page still needs `id` declared (it reads `undefined` at
  // runtime there, typed via the `as string` cast — same as React's generic).
  const usesRouteId = result.usesRouteId || actionResult.usesRouteId;
  // A `navigate(<Page>)` in a BODY, in an ACTION body, or the default submit of
  // a create/workflow form all need `useRouter()` bound.  The action term was
  // missing, so an action-only navigation emitted a `router.push(...)` against
  // an unbound `router`.
  const needsNavigate =
    result.usesNavigate ||
    actionResult.usesNavigate ||
    aggFormState !== undefined ||
    wfFormState !== undefined;
  const routeIdParam = usesRouteId ? ["id"] : [];
  const usedParams = [
    ...new Set([
      ...[...result.usedParams].filter((p) => routeParams.includes(p)),
      ...idExprParams,
      ...routeIdParam,
    ]),
  ];
  const needsRoute = usedParams.length > 0;
  // Reification imports the action walk resolved (`ApiError`, the op's union
  // response type) — route them into the api-import block, which the shell
  // emits (and depth-adjusts each `../api/*` key on drain).  `result.imports`
  // is the walker's own sink and is filtered for relative specifiers, so these
  // must land here instead.
  for (const [from, names] of actionResult.imports) {
    if (names.size === 0) continue;
    const set = apiImports.get(from) ?? new Set<string>();
    for (const n of names) set.add(n);
    apiImports.set(from, set);
  }

  // Store wiring (Stage 5) — computed AFTER the action/derived walks so a
  // store member referenced only from a handler body is recorded.  One hook
  // import + singleton bind + per-member local for each used store; a field
  // bind is a reactive `computed`, so pull `computed` into the import.
  const storeWiring = renderStoreWiring(
    result.usedStores,
    input.stores ?? [],
    relPrefix(input),
    new Set([...stateNames, ...page.params.map((p) => p.name), ...page.derived.map((d) => d.name)]),
  );
  if (storeWiring.usesComputed) vueImports.add("computed");

  // State fields — `ref()` per declared field; the walked markup
  // reads bare names (template auto-unwrap) per vueTarget.  A `derived`
  // that reads a state field also forces the `ref()` declaration even
  // when the body never reads it directly.
  const stateLines: string[] = [];
  if (result.usesState || derivedResult.usesState || actionResult.usesState) {
    for (const f of page.state) {
      // A `File`-typed state field (FileUpload bind target) holds a nullable
      // FileRef.  Its `ref()` init (undefined) would infer `Ref<undefined>` and
      // reject the uploaded FileRef, so type it explicitly and import FileRef.
      const base = f.type.kind === "optional" ? f.type.inner : f.type;
      const isFile = base.kind === "primitive" && base.name === "File";
      if (isFile) {
        stateLines.push(`const ${f.name} = ref<FileRef | null>(null);`);
        const set = apiImports.get("../api/client") ?? new Set<string>();
        set.add("FileRef");
        apiImports.set("../api/client", set);
      } else if (base.kind === "array") {
        // `ref([])` infers `Ref<never[]>`, so any later assignment is a type
        // error — an array field must carry its element type explicitly.  Same
        // gap the React/Svelte shells had before #2294 (`useState<any>`).
        stateLines.push(
          `const ${f.name} = ref<${vueStateTypeAsTs(base)}>(${renderVueStateInit(f, input.pack)});`,
        );
      } else {
        stateLines.push(`const ${f.name} = ref(${renderVueStateInit(f, input.pack)});`);
      }
      // The shared input primitives' VM carries the React-style
      // `set<Pascal>` setter name (`@update:model-value` callbacks in
      // the vue packs call it) — provide it as a plain function.
      const pascal = f.name[0]!.toUpperCase() + f.name.slice(1);
      stateLines.push(
        `const set${pascal} = (v: typeof ${f.name}.value) => { ${f.name}.value = v; };`,
      );
      vueImports.add("ref");
    }
  }
  // Controlled tab state — a `Tabs` on the body v-models `__loomTab` in the
  // vuetify pack, so declare the ref (defaulting to the first tab's value).
  if (result.tabsDefault !== undefined) {
    stateLines.push(`const __loomTab = ref(${JSON.stringify(result.tabsDefault)});`);
    vueImports.add("ref");
  }
  const scriptArgs = (rendered: readonly string[]): string =>
    rendered
      .map((a) => {
        let out = a;
        for (const n of stateNames) {
          // A name in OBJECT-KEY position (`{ status: status }`, the find
          // hook's query bag) stays the bare key; only its value reads `.value`.
          out = out.replace(
            new RegExp(`(?<![{,]\\s*)\\b${n}\\b(?!\\.value)|\\b${n}\\b(?!\\.value)(?!\\s*:)`, "g"),
            `${n}.value`,
          );
        }
        return out;
      })
      .join(", ");
  for (const use of result.dataBindings.values()) {
    if (seenVars.has(use.varName)) continue;
    seenVars.add(use.varName);
    const args = scriptArgs(use.argsRendered ?? []);
    // A parameterised `find` query takes a `MaybeRefOrGetter` arg on
    // Vue: pass it as a getter so vue-query re-runs when a bound filter
    // input changes (a snapshot `{ status: status.value }` would freeze
    // the query at setup).  Other hooks take their captured value.
    const callArg = use.reactiveQuery && args !== "" ? `() => (${args})` : args;
    hookLines.push(`const ${use.varName} = reactive(${use.hookName}(${callArg}));`);
    vueImports.add("reactive");
    const names = apiImports.get(use.importFrom) ?? new Set<string>();
    names.add(use.hookName);
    apiImports.set(use.importFrom, names);
  }
  // Aggregate create-form wiring — the pack's primitive-form-of
  // markup references `form` (the LoomForm instance) and `create`
  // (the mutation handle); its default submit body navigates.
  if (aggFormState && aggFormState.kind === "aggregate") {
    const agg = aggFormState.agg.name;
    if (!seenVars.has("create")) {
      seenVars.add("create");
      opFormLines.push(`const create = reactive(useCreate${agg}());`);
      vueImports.add("reactive");
    }
    opFormLines.push(
      `const form = useLoomForm(Create${agg}Request, ${aggFormState.defaultValuesTs});`,
    );
    const from = `../api/${lowerFirst(agg)}`;
    const names = apiImports.get(from) ?? new Set<string>();
    names.add(`useCreate${agg}`);
    names.add(`Create${agg}Request`);
    apiImports.set(from, names);
  }
  // Workflow run-form wiring — the pack markup references `form` +
  // `run` (the workflow mutation handle); default submit navigates
  // to /workflows.  Mutually exclusive with an aggregate form on the
  // same page in practice (one `form` instance per page).
  if (wfFormState && wfFormState.kind === "workflow") {
    // Universe-resolved identifier base (`ir/util/request-names.ts`), not a
    // re-derivation from the workflow's name — it must match what
    // `api/workflows.ts` exported.
    const wf = wfFormState.requestBase;
    if (!seenVars.has("run")) {
      seenVars.add("run");
      opFormLines.push(`const run = reactive(use${wf}Workflow());`);
      vueImports.add("reactive");
    }
    opFormLines.push(`const form = useLoomForm(${wf}Request, ${wfFormState.defaultValuesTs});`);
    const from = "../api/workflows";
    const names = apiImports.get(from) ?? new Set<string>();
    names.add(`use${wf}Workflow`);
    names.add(`${wf}Request`);
    apiImports.set(from, names);
  }
  // Operation forms — dialog state + open-fn + per-op LoomForm.
  const dialogBlocks: string[] = [];
  for (const state of opFormStates) {
    if (state.kind !== "operation") continue;
    const opCamel = escapeTsIdent(lowerFirst(state.op.name));
    const opPascal = upperFirst(state.op.name);
    const agg = state.agg.name;
    const from = `../api/${lowerFirst(agg)}`;
    const names = apiImports.get(from) ?? new Set<string>();
    if (!seenVars.has(opCamel)) {
      seenVars.add(opCamel);
      const hookName = `use${opPascal}${agg}`;
      opFormLines.push(`const ${opCamel} = reactive(${hookName}(${state.idExpr}));`);
      vueImports.add("reactive");
      names.add(hookName);
      // `when`-gated op: its `can_<op>` probe, against the same id.
      if (state.gate) {
        opFormLines.push(
          `const ${state.gate.local} = reactive(${state.gate.hook}(${state.idExpr}));`,
        );
        names.add(state.gate.hook);
      }
    }
    const openFn = `open${opPascal}Modal`;
    if (seenVars.has(openFn)) {
      apiImports.set(from, names);
      continue;
    }
    seenVars.add(openFn);
    names.add(`${opPascal}${agg}Request`);
    apiImports.set(from, names);
    opFormLines.push(`const ${opCamel}Open = ref(false);`);
    vueImports.add("ref");
    const seeds1 = opFormSeeds(state, state.idExpr, `${opCamel}Form`);
    if (seeds1.recordParam && state.recordType) {
      names.add(state.recordType);
      apiImports.set(from, names);
    }
    opFormLines.push(
      `const ${openFn} = (_mut: unknown${seeds1.recordParam}) => { ${seeds1.onOpen}${opCamel}Open.value = true; };`,
    );
    opFormLines.push(
      `const ${opCamel}Form = useLoomForm(${opPascal}${agg}Request, ${seeds1.setup});`,
    );
    // Field markup was walked with the create-form instance name
    // (`form.`) — re-point it at this dialog's instance.  Provisional
    // until the field VM carries a `formVar` slot.
    const fields = state.fieldHtmls
      .map((h) => h.replaceAll("form.values.", `${opCamel}Form.values.`))
      .map((h) => h.replaceAll("form.errors[", `${opCamel}Form.errors[`))
      .map((h) => `            ${h}`)
      .join("\n");
    const ns = state.testidNamespace;
    dialogBlocks.push(
      input.pack.render("op-dialog", {
        openVar: `${opCamel}Open`,
        formVar: `${opCamel}Form`,
        mutVar: opCamel,
        // The authored `Modal { title: … }` (already translated — the
        // `modalTitle` catalog slot), else the humanized op name, which is what
        // this template hardcoded.  `title` is the TEXT spelling (shadcnVue's
        // `<DialogTitle>`), `titleExpr` the bound-attribute expression
        // (vuetify's `:title`) — D-I18N-ATTR's two spellings of one name.
        title: state.modalTitle || state.opLabel?.markup || humanize(state.op.name),
        titleExpr:
          state.modalTitleExpr ?? state.opLabel?.expr ?? JSON.stringify(humanize(state.op.name)),
        submitLabel: state.opLabel?.markup ?? humanize(state.op.name),
        // The close icon's accessible name (shadcnVue's DialogContent) — never
        // equal to the submit label (`opDialogChrome`).
        closeLabelExpr:
          state.closeLabelExpr ??
          JSON.stringify(chromeMessage(opDialogChrome(humanize(state.op.name)).close)),
        ns,
        fieldsHtml: fields,
      }),
    );
    // The dialog template's component imports (pack.json
    // `imports["op-dialog"]`) merge into the page's import lines —
    // the walk never sees this template, so the walker's ImportMap
    // can't carry them.
    for (const spec of (input.pack.manifest.imports?.["op-dialog"] ?? []) as ImportSpec[]) {
      const names = result.imports.get(spec.from) ?? new Set<string>();
      for (const n of spec.named) names.add(n);
      result.imports.set(spec.from, names);
    }
    // Pack-DECLARED chrome inside the dialog (an array field's "Remove", a file
    // picker's placeholder) binds a `t` this page must import.  The walk never
    // sees this template either, so — like the component imports above — the
    // rendered output is what gets asked.
    if (needsPackChromeT(dialogBlocks[dialogBlocks.length - 1] ?? "")) {
      addImportToMap(result.imports, I18N_MODULE, "t");
    }
  }
  // Id-target lookup hooks (`X id` form fields render as selects fed
  // by `useAll<Target>()` — the field templates reference the
  // `idTargetHookVar` name baked in at walk time), deduped across
  // all form states.
  for (const state of result.formOfs) {
    for (const t of state.idTargets) {
      const hookVar = idTargetHookVar(t);
      if (seenVars.has(hookVar)) continue;
      seenVars.add(hookVar);
      opFormLines.push(`const ${hookVar} = reactive(use${plural(t.name)}Options());`);
      vueImports.add("reactive");
      const from = `../api/${lowerFirst(t.name)}`;
      const names = apiImports.get(from) ?? new Set<string>();
      names.add(`use${plural(t.name)}Options`);
      apiImports.set(from, names);
    }
  }
  // `Action(<inst>.<op>)` mutation hoists — same reactive() wrapper.  The
  // hook targets a specific instance, so it takes the instance id as a GETTER
  // (`use<Op><Agg>(() => <idExpr>)`): `setup` runs once, and the instance is
  // usually an async QueryView record whose id only exists after it loads.
  // `scriptArgs` applies the page's state `.value` rewrite to the idExpr, as
  // for find hooks above.
  for (const m of result.actionMutations) {
    if (seenVars.has(m.localVar)) continue;
    seenVars.add(m.localVar);
    if (m.rowIdHolder) {
      // A row-scoped Action: one hook for every row, its id read from the
      // holder the row's click sets (`ActionMutationState.rowIdHolder`).
      hookLines.push(
        `const ${m.rowIdHolder} = { current: "" };`,
        `const ${m.localVar} = reactive(${m.hookName}(() => ${m.rowIdHolder}.current));`,
      );
    } else {
      hookLines.push(
        `const ${m.localVar} = reactive(${m.hookName}(${renderActionMutationArg(m, (id) => `() => ${scriptArgs([id])}`)}));`,
      );
    }
    vueImports.add("reactive");
    const from = `../api/${m.aggCamel}`;
    const names = apiImports.get(from) ?? new Set<string>();
    names.add(m.hookName);
    apiImports.set(from, names);
  }

  // --- script assembly, imports first -------------------------------------
  if (vueImports.size > 0) {
    script.push(`import { ${[...vueImports].sort().join(", ")} } from "vue";`);
  }
  // A money-typed `state {}` field refs as `ref(new Decimal("0"))` — pull
  // decimal.js into the <script setup> (the dep rides the deployable's
  // money-usage flag in package.json).  This narrow trigger is the FALLBACK;
  // the authoritative decision is a scan of the assembled SFC below, which
  // also catches a `Decimal` produced by the body (a cast to money, or the
  // shared intrinsic table's `Decimal.min`/`max`/`ROUND_HALF_EVEN`).
  const moneyStateImport = result.usesState && page.state.some((f) => typeUsesMoney(f.type));
  if (moneyStateImport) {
    script.push(`import Decimal from "decimal.js";`);
  }
  if (needsRoute && needsNavigate) {
    script.push(`import { useRoute, useRouter } from "vue-router";`);
  } else if (needsRoute) {
    script.push(`import { useRoute } from "vue-router";`);
  } else if (needsNavigate) {
    script.push(`import { useRouter } from "vue-router";`);
  }
  // Format helpers — imported unconditionally (generated tsconfig
  // keeps noUnusedLocals off, mirroring the React project) so pack
  // templates can call them without an import-registration channel.
  script.push(
    `import { EMPTY, formatBool, formatDateTime, formatMoney, formatNumber, formatPlain, isEmpty, shortId } from "${relPrefix(input)}lib/format";`,
  );
  // Interactive-table helpers — imported only when a `Table` on this page
  // renders sortable columns / a filter box (M-T1.1); both share one module.
  const tableHelpers = [
    ...(result.usesTableSort ? ["sortRows"] : []),
    ...(result.usesTableFilter ? ["filterRows"] : []),
  ];
  if (tableHelpers.length > 0) {
    script.push(`import { ${tableHelpers.join(", ")} } from "${relPrefix(input)}lib/table-sort";`);
  }
  // Page-level `requires` UI gate (D-AUTH-OIDC): bind the verified session
  // user so the `<template>` can `v-if`-guard a `<Forbidden/>` fallback — the
  // client mirror of the backend 403.  The currentUser binding is also needed
  // when the body has a currentUser-gated `Action(...)` button
  // (`usesCurrentUser`); the `v-if` Forbidden wrap is page-`requires`-only.
  const gated = !!input.authUi && !!page.requires;
  const needsUser = gated || result.usesCurrentUser;
  // The forbidden view reads its text through `t` under i18n; registered before
  // the `../i18n` fold below.
  if (gated && input.i18nPrefix) addImportToMap(result.imports, I18N_MODULE, "t");
  if (needsUser) {
    script.push(`import { useSession } from "${relPrefix(input)}auth/useSession";`);
  }
  if (usesLoomForm) {
    script.push(`import { useLoomForm } from "${relPrefix(input)}lib/form";`);
  }
  if (usesFormToast) {
    script.push(`import { pushToast } from "${relPrefix(input)}lib/toast";`);
  }
  // Extern frontend functions called from the body — one conformance-
  // shim import per used name (in the extern directory under `src/lib/`).
  // The shim re-exports the user's impl behind the Loom-derived signature,
  // so call sites get a stable import regardless of where the user's module
  // lives.
  for (const name of [...(result.usedExternFunctions ?? new Set<string>())].sort()) {
    script.push(
      `import { ${name} } from "${externFunctionImportSpecifier(`${relPrefix(input)}lib/`, name)}";`,
    );
  }
  // User components the body invoked — one default-import per name.
  // Walked components resolve to `<Name>.vue`; `extern` ones resolve to
  // the `<Name>.ts` re-export shim (imported without the extension), so
  // the walker's `<Name :prop="…" />` tag binds either way.
  for (const n of [...result.usedUserComponents].sort()) {
    const from = componentImportSpecifier(
      `${relPrefix(input)}components/`,
      n,
      input.externComponents?.has(n) ?? false,
      ".vue",
      "",
    );
    script.push(`import ${n} from "${from}";`);
  }
  // The file-upload templates (`field-input-file` / `primitive-file-upload`)
  // declare `import { api } from "../api/client"` via their pack.json `imports`
  // table, which lands in `result.imports`.  The relative-import skip below
  // drops it, so fold `../api/client` into `apiImports` here — this loop
  // depth-adjusts the specifier and dedupes with any `ApiError` import from the
  // same module into one line.
  const clientNames = result.imports.get("../api/client");
  if (clientNames && clientNames.size > 0) {
    const set = apiImports.get("../api/client") ?? new Set<string>();
    for (const n of clientNames) set.add(n);
    apiImports.set("../api/client", set);
  }
  // The i18n `t` helper (M-T1.11) — the shared walker seam records
  // `import { t } from "../i18n"` into `result.imports`, a relative specifier
  // the pass-through loop below drops.  Fold it into `apiImports` so the
  // `adjustDepth` pass rewrites `../lib/locale` → `../../lib/locale` for a nested page.
  const i18nNames = result.imports.get("../i18n");
  if (i18nNames && i18nNames.size > 0) {
    const set = apiImports.get("../lib/locale") ?? new Set<string>();
    for (const n of i18nNames) set.add(n);
    apiImports.set("../lib/locale", set);
  }
  // Same fold for the `toast(<msg>)` page effect, recorded above as the
  // one-level `../lib/toast`: the pass-through loop below drops every relative
  // specifier, so it has to ride `apiImports` to be emitted at all — and to get
  // depth-adjusted for a nested page.
  const toastNames = result.imports.get("../lib/toast");
  if (toastNames && toastNames.size > 0) {
    const set = apiImports.get("../lib/toast") ?? new Set<string>();
    for (const n of toastNames) set.add(n);
    apiImports.set("../lib/toast", set);
  }
  // The refused delete / action button's toast rides the same fold: the
  // one-level `../lib/refusal-toast` the walker records, depth-adjusted below.
  const refusalNames = result.imports.get("../lib/refusal-toast");
  if (refusalNames && refusalNames.size > 0) {
    const set = apiImports.get("../lib/refusal-toast") ?? new Set<string>();
    for (const n of refusalNames) set.add(n);
    apiImports.set("../lib/refusal-toast", set);
  }
  for (const [from, names] of [...apiImports.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const adjusted = adjustDepth(from, input);
    script.push(`import { ${[...names].sort().join(", ")} } from "${adjusted}";`);
  }
  // Pack-declared per-primitive imports (pack.json `imports` tables) —
  // shadcnVue's ui-component barrel (`@/components/ui`) flows in here;
  // packs with globally-registered components (vuetify) declare none.
  // `@/` specifiers resolve through the pack's vite/tsconfig alias and
  // need no depth adjustment.
  //
  // The shared walker also drops React-pipeline imports into the same
  // sink (`react-hook-form` / `@hookform/resolvers/zod` from
  // `prepareFormFields`, plus un-depth-adjusted `../api/<agg>` request
  // imports the Vue shell already hoists itself via `apiImports`).
  // Those are TSX-shell concerns — emitting them here produces
  // duplicate identifiers and unresolvable modules — so only
  // non-relative, non-RHF specifiers pass through.
  const walkerInternalSources = new Set(["react-hook-form", "@hookform/resolvers/zod"]);
  for (const [from, names] of [...result.imports.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (names.size === 0) continue;
    if (walkerInternalSources.has(from) || from.startsWith("./") || from.startsWith("../")) {
      continue;
    }
    script.push(`import { ${[...names].sort().join(", ")} } from "${from}";`);
  }
  // The chart component (`Chart`, M-T1.3).  It cannot ride
  // `result.imports` like a pack component: the loop above drops every RELATIVE
  // specifier (React-pipeline leakage), and a Vue SFC is a DEFAULT export,
  // which the walker's named-import map cannot express either.  So the page
  // imports it off the same MARKER the template carries — the discipline the
  // Flutter shell already uses for `LoomModalHost`, which keeps the emitted
  // file and its import from ever dangling apart.
  if (result.tsx.includes("<LoomChart")) {
    script.push(`import LoomChart from "${adjustDepth("../components/LoomChart.vue", input)}";`);
  }
  // The `IdLink` reference-label child — same marker discipline, same reason
  // (`vue/ref-label-runtime.ts`).
  if (result.tsx.includes("<LoomRefLabel")) {
    script.push(
      `import LoomRefLabel from "${adjustDepth("../components/LoomRefLabel.vue", input)}";`,
    );
  }
  // The language picker — same marker discipline (`vue/locale-switcher.ts`).
  if (result.tsx.includes("<LocaleSwitcher")) {
    script.push(
      `import LocaleSwitcher from "${adjustDepth("../components/LocaleSwitcher.vue", input)}";`,
    );
  }
  // The gateway's apps — same marker discipline (`vue/apps.ts`).
  if (result.tsx.includes("<Apps ")) {
    script.push(`import Apps from "${adjustDepth("../components/Apps.vue", input)}";`);
  }
  for (const line of storeWiring.imports) script.push(line);
  script.push("");
  if (needsRoute) {
    script.push("const route = useRoute();");
    for (const p of usedParams) {
      script.push(`const ${p} = route.params.${p} as string;`);
    }
  }
  if (needsNavigate) {
    script.push("const router = useRouter();");
    // The walker's `Button(to:)` contract (and the create-form's
    // default redirect) reference a bare `navigate(path)` — adapt it
    // onto vue-router locally.
    script.push("const navigate = (to: string) => { void router.push(to); };");
  }
  if (needsUser) {
    // Dynamic OIDC/JWT claims → loose type so chained claim access stays
    // vue-tsc-clean; `?? {}` is a safe default (AuthGate guarantees a session
    // before the page mounts, so this branch is for typing only).
    script.push(`const currentUser = (useSession().user.value ?? {}) as Record<string, any>;`);
  }
  if (gated) {
    script.push(`const loomPageAllowed = ${renderGateExpr(page.requires!, "currentUser")};`);
  }
  for (const line of storeWiring.decls) script.push(line);
  script.push(...stateLines);
  script.push(...hookLines);
  // Handlers a target hoisted out of template position (Vue `DestroyForm`'s
  // `window.confirm` handler) — after the route-id + mutation decls they read.
  if (result.hoistedHandlers) script.push(...result.hoistedHandlers);
  script.push(...opFormLines);
  script.push(...derivedLines);
  if (titleEffectLine) script.push(titleEffectLine);
  script.push(...actionLines);
  // Trim trailing blanks.
  while (script.length > 0 && script[script.length - 1] === "") script.pop();

  const title = humanize(page.name);
  const dialogs = dialogBlocks.length > 0 ? `\n${dialogBlocks.join("\n")}` : "";
  // Page-`requires` guard: a forbidden caller sees `<Forbidden/>` instead of
  // the body (Vue 3 allows multiple template roots, so the guard `div` + the
  // `v-else` body sit side by side).  Ungated pages keep the bare body.
  const forbidden = forbiddenTexts(input.i18nPrefix !== undefined, (call) => `{{ ${call} }}`);
  const templateBody = gated
    ? `  <div v-if="!loomPageAllowed" style="padding: 24px;">
    <h2>${forbidden.title}</h2>
    <p>${forbidden.body}</p>
  </div>
  <template v-else>
${indent(result.tsx, "    ")}${dialogs}
  </template>`
    : `${indent(result.tsx, "  ")}${dialogs}`;
  const sfc = `<!-- Auto-generated.  Do not edit by hand.  (${title}) -->
<script setup lang="ts">
${script.join("\n")}
</script>

<template>
${templateBody}
</template>
`;
  return withDecimalImport(sfc, moneyStateImport);
}

/** Ensure the SFC imports decimal.js when anything in it names the `Decimal`
 *  binding.
 *
 *  Decided by scanning the ASSEMBLED file rather than the walk result, because
 *  a `Decimal` can enter from several places that are stitched together at
 *  different points — a money `state {}` field (the narrow `already` trigger),
 *  a body cast to money (`jsExprLeaves.exprConvert` → `new Decimal(…)`), the
 *  shared intrinsic table (`Decimal.min`/`max`/`ROUND_HALF_EVEN`), a hoisted
 *  dialog block, a form template.  Scanning the finished artifact cannot miss
 *  one, and cannot drift as those tables change.
 *
 *  A Vue template CAN see a module-scoped binding (`<script setup>` bindings
 *  are exposed to the template), which is why the import alone suffices here —
 *  unlike Angular, whose template resolves against the component instance and
 *  needs the binding hoisted onto the class. */
function withDecimalImport(sfc: string, already: boolean): string {
  if (already || !usesDecimalBinding(sfc)) return sfc;
  return sfc.replace(
    '<script setup lang="ts">\n',
    '<script setup lang="ts">\nimport Decimal from "decimal.js";\n',
  );
}

/** Wire the stores a page/component body references (named-actions-and-
 *  stores.md §3, Stage 5).  For each used store, emit one hook import
 *  (`import { useCart } from "<prefix>stores/cart"`), one singleton bind
 *  (`const cart = useCart()`), and one local per used member:
 *
 *    - a FIELD read (`Cart.lines`) → `const lines = computed(() => cart.state.lines)`
 *      — a `ComputedRef` the template auto-unwraps (the body reads the bare
 *      name, per `vueTarget.renderStoreFieldRead`), staying reactive;
 *    - an ACTION call (`Cart.clear()`) → `const clear = cart.clear` — a bound
 *      callable the body invokes bare.
 *
 *  Returns the import lines + the script-decl lines and whether any field bind
 *  was emitted (so the caller pulls `computed` into the `vue` import). */
function renderStoreWiring(
  usedStores: Map<string, Set<string>> | undefined,
  stores: readonly StoreIR[],
  srcImportPrefix: string,
  /** Page-level binding names (state / params / derived).  A store member whose
   *  name collides binds a store-qualified local (`cartLines`) so it doesn't
   *  duplicate the page declaration — matching `storeLocalFor` in walker-core. */
  reserved: ReadonlySet<string> = new Set(),
): { imports: string[]; decls: string[]; usesComputed: boolean } {
  if (!usedStores || usedStores.size === 0) {
    return { imports: [], decls: [], usesComputed: false };
  }
  const storesByName = new Map(stores.map((s) => [s.name, s]));
  const imports: string[] = [];
  const decls: string[] = [];
  let usesComputed = false;
  for (const storeName of [...usedStores.keys()].sort()) {
    const hook = storeHookName(storeName);
    const local = lowerFirst(storeName);
    imports.push(`import { ${hook} } from "${srcImportPrefix}stores/${snake(storeName)}";`);
    decls.push(`const ${local} = ${hook}();`);
    const store = storesByName.get(storeName);
    const actionNames = new Set((store?.actions ?? []).map((a) => a.name));
    for (const member of [...usedStores.get(storeName)!].sort()) {
      const memberLocal = storeMemberLocal(storeName, member, reserved);
      if (actionNames.has(member)) {
        decls.push(`const ${memberLocal} = ${local}.${member};`);
      } else {
        usesComputed = true;
        decls.push(`const ${memberLocal} = computed(() => ${local}.state.${member});`);
      }
    }
  }
  return { imports, decls, usesComputed };
}

/** The `computed` locals `renderStoreWiring` binds for the store FIELD reads
 *  recorded so far (actions bind plain callables and are excluded). */
function storeFieldLocals(
  usedStores: Map<string, Set<string>> | undefined,
  stores: readonly StoreIR[],
  reserved: ReadonlySet<string>,
): string[] {
  if (!usedStores) return [];
  const storesByName = new Map(stores.map((s) => [s.name, s]));
  const out: string[] = [];
  for (const [storeName, members] of usedStores) {
    const actionNames = new Set((storesByName.get(storeName)?.actions ?? []).map((a) => a.name));
    for (const member of members) {
      if (!actionNames.has(member)) out.push(storeMemberLocal(storeName, member, reserved));
    }
  }
  return out;
}

/** Relative prefix from the page's emit dir up to `src/` —
 *  `src/pages/x.vue` → `../`; `src/pages/orders/list.vue` → `../../`. */
function relPrefix(input: VuePageShellInput): string {
  const depth = pageDirDepth(input.page);
  return "../".repeat(depth);
}

/** Adjust an `DataBinding.importFrom` (recorded as `../api/<agg>` —
 *  the one-level-deep convention) to the page's actual directory
 *  depth. */
function adjustDepth(importFrom: string, input: VuePageShellInput): string {
  const depth = pageDirDepth(input.page);
  if (!importFrom.startsWith("../")) return importFrom;
  return "../".repeat(depth) + importFrom.slice(3);
}

function pageDirDepth(page: PageIR): number {
  // Same shared derivation the router import and the file write use — see
  // `src/generator/_frontend/page-identity.ts`.
  const path = pageEmitPath(page, ".vue");
  // segments under src/ minus the filename = number of `../` hops
  // back to src/.
  return path.replace(/^src\//, "").split("/").length - 1;
}

function indent(markup: string, prefix: string): string {
  return markup
    .split("\n")
    .map((l) => (l.length > 0 ? prefix + l : l))
    .join("\n");
}

// ---------------------------------------------------------------------------
// User components — `src/components/<Name>.vue`
//
// The Vue analogue of react's `renderUserComponentFile`, common-case
// scope: a typed `defineProps`, `ref()` state, nested user-component
// invocation, extern-function shims, and `Action(<inst>.<op>)` mutation
// hoists.  Component files sit one hop from `src/`, so api / lib / format
// imports resolve via `../`, and sibling components via `./<Name>.vue`.
//
// Forms inside a component (an aggregate/operation/workflow `Form`) are a
// parity follow-up: they throw loudly here rather than emit broken markup
// — host the form on a page (the same posture Svelte shipped components
// with).
// ---------------------------------------------------------------------------

/** A `slot`-typed param (`head: slot` / `head: slot?`). Vue slots are template
 *  content (`<slot>`), not props, so these are kept OUT of the props interface
 *  in both the extern and walked-component paths. */
function isSlotParam(p: ParamIR): boolean {
  return p.type.kind === "slot" || (p.type.kind === "optional" && p.type.inner.kind === "slot");
}

/** The TS prop type for a non-slot component param. An `action(T)` param becomes
 *  a callback prop (`(arg: TResponse) => void`) — the parent wires the handler —
 *  mirroring the React/Svelte frontends; everything else defers to
 *  `componentPropTsType`. */
function paramPropType(
  p: ParamIR,
  aggregatesByName: AggregateNames,
  dtoImports: Map<string, string>,
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  const t = p.type;
  const action =
    t.kind === "action"
      ? t
      : t.kind === "optional" && t.inner.kind === "action"
        ? t.inner
        : undefined;
  if (action) {
    return action.arg
      ? `(arg: ${componentPropTsType(action.arg, aggregatesByName, dtoImports, valueObjects)}) => void`
      : "() => void";
  }
  return componentPropTsType(t, aggregatesByName, dtoImports, valueObjects);
}

// ---------------------------------------------------------------------------
// Extern components — the UI escape hatch.  A `component <Name>(...) extern
// from "<path>"` makes Loom own two files and import the user's `.vue`
// module.  Both sit in the machine-owned extern directory
// (`_frontend/extern-shim.ts`), so neither can land on the user's module:
//   ① `<Name>.props.ts` — the typed props interface derived from the params'
//      wire shape; the user annotates their `defineProps`.
//   ② `<Name>.ts` — a re-export shim forwarding the user module's default +
//      the props type; call sites import it (no extension).
// Vue slots are a template construct (`<slot>`), not props, so a `slot`
// param on a vue extern component is a narrow deferral (throws) — pass slot
// content as children at the call site instead.
// ---------------------------------------------------------------------------

/** ① The typed props interface. */
export function renderVueExternComponentProps(
  name: string,
  params: readonly ParamIR[],
  aggregatesByName: AggregateNames = new Set(),
  /** Declared value objects by name.  A
   *  `valueobject`-typed prop is spelled structurally from its fields. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  const dtoImports = new Map<string, string>();
  // Vue slots are template content (`<slot>`), not props — a `slot`
  // param maps to a typed `<Name>Slots` contract (for the user's
  // `defineSlots`), kept OUT of the props interface.
  const slotParams = params.filter(isSlotParam);
  const propParams = params.filter((p) => !isSlotParam(p));
  const propLines = propParams.map((p) => {
    const optional = p.type.kind === "optional" && p.type.inner.kind === "action";
    return `  ${p.name}${optional ? "?:" : ":"} ${paramPropType(p, aggregatesByName, dtoImports, valueObjects)};`;
  });
  // A money-typed prop asks for decimal.js by sentinel — a DEFAULT import, since
  // the name is bound once per file (see `MONEY_IMPORT_SENTINEL`).  Draining it
  // here is what keeps it out of the `import type { … }` serialization below.
  const moneyPropImport = takeMoneyPropImport(dtoImports)
    ? `import type Decimal from "decimal.js";\n`
    : "";
  const dtoImportLines =
    moneyPropImport +
    [...dtoImports.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([type, mod]) => `import type { ${type} } from "${rebaseIntoExternComponentDir(mod)}";\n`,
      )
      .join("");
  const propsBody =
    propLines.length > 0
      ? `export interface ${name}Props {\n${propLines.join("\n")}\n}\n`
      : `export type ${name}Props = Record<string, never>;\n`;
  // Slots: `aside: slot` → required, `aside: slot?` → optional render fn.
  const slotsBody =
    slotParams.length > 0
      ? `\nexport interface ${name}Slots {\n${slotParams
          .map((p) => `  ${p.name}${p.type.kind === "optional" ? "?" : ""}(): unknown;`)
          .join("\n")}\n}\n`
      : "";
  return `// AUTO-GENERATED by Loom — typed props for the extern component '${name}'.
// Do not edit; overwritten on every generate.  Import this type into your
// hand-written .vue module (declared via \`component ${name}(...) extern from\`).
${dtoImportLines}\n${propsBody}${slotsBody}`;
}

/** ② The re-export shim.  `hasSlots` adds the `<Name>Slots` re-export when
 *  the component declares slot params. */
export function renderVueExternComponentShim(
  name: string,
  externPath: string,
  hasSlots = false,
): string {
  const user = externComponentUserSpecifier("vue", externPath);
  const props = externComponentPropsSpecifier(name);
  const typeExports = hasSlots ? `${name}Props, ${name}Slots` : `${name}Props`;
  return `// AUTO-GENERATED extern component shim.  Re-exports the hand-written
// module declared via \`component ${name}(...) extern from "${externPath}"\`.
// Loom owns this shim and '${props}'; you own '${user}'.
export { default } from "${user}";
export type { ${typeExports} } from "${props}";
`;
}

export function renderVueComponentFile(
  name: string,
  params: readonly ParamIR[],
  state: readonly StateFieldIR[],
  body: ExprIR,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  /** UI api parameters — the SAME list the page shell threads.  A component
   *  body reads (`QueryView { of: Sales.Order.all }`) exactly as a page body
   *  does, so the handle (`Sales`) has to resolve here too; handed an empty
   *  list the walk emitted `<template v-if="/* unresolved: Sales *​/ undefined
   *  .Order.all.isLoading">` — uncompilable under `vue-tsc`. */
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  aggregatesByName: AggregateNames = new Set(),
  /** Declared value objects by name — a `valueobject`-typed prop is spelled
   *  structurally from its fields. */
  propValueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
  /** The domain facts the body walk reads. */
  model: WalkerModel = emptyWalkerModel(),
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  externFunctions: ReadonlySet<string> = new Set(),
  externComponents: ReadonlySet<string> = new Set(),
  derived: readonly DerivedIR[] = [],
  /** True when the hosting deployable has `auth: ui` — enables currentUser-only
   *  operation-`requires` gating on `Action(...)` buttons (a component is the
   *  canonical Action host).  Binding-only: components carry no page gate. */
  authUi = false,
  /** Named, typed component event handlers (Proposal A Stage 1). */
  actions: readonly ActionIR[] = [],
  /** The ui's `store` declarations — drives store-member binding (Stage 5).
   *  Components reference stores by dotted name exactly like pages do. */
  stores: readonly StoreIR[] = [],
  /** i18n key prefix — `component.<Name>` (M-T1.11).  Set only when the UI has
   *  extractable strings; undefined → user-visible text renders raw
   *  (byte-identical to pre-i18n). */
  i18nPrefix: string | undefined = undefined,
): { source: string; usesFormToast: boolean } {
  const paramNames = new Set(params.map((p) => p.name));
  const stateNames = new Set(state.map((s) => s.name));
  const derivedNames = new Set(derived.map((d) => d.name));
  // Aggregate-typed params power `Action(<inst>.<op>)` resolution.
  const paramTypes = new Map<string, string>();
  for (const p of params) {
    if (p.type.kind === "entity" && aggregatesByName.has(p.type.name)) {
      paramTypes.set(p.name, p.type.name);
    }
  }
  const result = walkBody(
    body,
    vueTarget,
    pack,
    paramNames,
    stateNames,
    userComponents,
    apiParams,
    new Map(),
    model,
    new Map(),
    paramTypes,
    pageRoutes,
    externFunctions,
    derivedNames,
    authUi,
    i18nPrefix,
  );
  // Operation forms (Action dialogs).  Same op-dialog host + per-op
  // LoomForm the page shell emits — the only twist is the instance
  // `idExpr`: in a component the instance is an aggregate-typed PROP
  // (`OperationForm { order.confirm }`), so `idExpr` reads off `props`
  // (rewritten below) rather than a route param.
  const opFormStates = result.formOfs.filter(
    (f): f is OperationFormState => f.kind === "operation",
  );
  const aggFormState = result.formOfs.find((f) => f.kind === "aggregate");
  const wfFormState = result.formOfs.find((f) => f.kind === "workflow");
  // Default-submit create/workflow form → the pack body pushes a success
  // toast, so the component imports `pushToast` (the host is mounted by
  // the app-shell — see `hasToastHost` in index.ts).
  const usesFormToast = formNeedsToast(aggFormState) || formNeedsToast(wfFormState);

  const script: string[] = [];
  const vueImports = new Set<string>();

  // Prop typing. Slot params are template content (`<slot>`), not props, so
  // they're excluded here (the body's `Slot { }` renders `<slot>`); `action(T)`
  // params become callback props — matching the extern-component path and the
  // React/Svelte frontends.
  const dtoImports = new Map<string, string>();
  // Declared value objects, for a `valueobject`-typed prop — spelled
  // structurally from its fields by the shared prop layer.
  const propFields = params
    .filter((p) => !isSlotParam(p))
    .map((p) => {
      const optional = p.type.kind === "optional" && p.type.inner.kind === "action";
      return `${p.name}${optional ? "?:" : ":"} ${paramPropType(p, aggregatesByName, dtoImports, propValueObjects)};`;
    });
  // `Decimal` is bound at most once per <script setup>, by a default import.
  // A money PROP is a type annotation, so nothing in the rendered body reveals
  // it — the sentinel is the only signal, and draining it here also keeps it
  // out of the `import type { … }` loop below.
  const moneyProp = takeMoneyPropImport(dtoImports);

  // `Action(<inst>.<op>)` mutation hoists — the only api a component
  // body reaches (no apiParams in component scope).  Hoist args (when
  // present) reference props/state; re-point them for script position.
  const rewriteScript = (s: string): string => {
    let out = s;
    for (const n of stateNames) {
      out = out.replace(new RegExp(`\\b${n}\\b(?!\\.value)`, "g"), `${n}.value`);
    }
    for (const n of paramNames) {
      out = out.replace(new RegExp(`\\b${n}\\b(?!\\.value)`, "g"), `props.${n}`);
    }
    return out;
  };

  // Component `derived` bindings → hoisted `computed`s.  `rewriteScript`
  // re-points state reads to `.value` and param reads to `props.<name>`
  // (the same rewrite the action-mutation hoists use), so a derived can
  // read both; `computed` auto-tracks deps.
  const derivedResult = buildDerivedLines(
    derived,
    pack,
    paramNames,
    stateNames,
    rewriteScript,
    result.usedStores,
    stores,
    new Set([...stateNames, ...paramNames, ...derivedNames]),
  );
  const derivedLines = derivedResult.lines;
  if (derivedLines.length > 0) vueImports.add("computed");

  // Named-action handlers → `<script setup>` arrow consts (Proposal A
  // Stage 1).  `rewriteScript` re-points state reads/writes to `.value` and
  // param reads to `props.<name>`, matching the component derived path.  The
  // shared `result.usedStores` map flows in so a store action called only
  // from a handler (`addOne() { Cart.add(...) }`) drives store wiring.
  const actionResult = buildActionLines(
    actions,
    result.usedActions ?? new Set(),
    pack,
    paramNames,
    stateNames,
    rewriteScript,
    result.usedStores,
  );
  const actionLines = actionResult.lines;

  // Store wiring (Stage 5) — computed AFTER the action/derived walks so a
  // store member referenced only from a handler body is recorded.  A
  // component lives at `src/components/<name>.vue`, so the import prefix up
  // to `src/` is always `../`.
  const storeWiring = renderStoreWiring(
    result.usedStores,
    stores,
    "../",
    new Set([...stateNames, ...paramNames, ...derivedNames]),
  );
  if (storeWiring.usesComputed) vueImports.add("computed");

  // State — `ref()` per field + a `set<Pascal>` setter (the shared input
  // primitives' VM references it), matching the page shell.  A `derived`
  // reading a state field also forces the `ref()` declaration.
  const stateLines: string[] = [];
  if (result.usesState || derivedResult.usesState || actionResult.usesState) {
    for (const f of state) {
      stateLines.push(`const ${f.name} = ref(${renderVueStateInit(f, pack)});`);
      const pascal = upperFirst(f.name);
      stateLines.push(
        `const set${pascal} = (v: typeof ${f.name}.value) => { ${f.name}.value = v; };`,
      );
      vueImports.add("ref");
    }
  }

  const apiImports = new Map<string, Set<string>>();
  const seenVars = new Set<string>();
  const hookLines: string[] = [];
  for (const m of result.actionMutations) {
    if (seenVars.has(m.localVar)) continue;
    seenVars.add(m.localVar);
    // The mutation hook targets a specific instance, so it takes the
    // instance id as a getter (`use<Op><Agg>(() => <idExpr>)`), read when the
    // mutation runs rather than once at `setup`.  The raw `idExpr`
    // (`order.id`) is rewritten to `props.order.id` by the `rewriteScript`
    // map below, since the instance is a component prop.  A row-scoped Action
    // reads its id from the holder the row's click sets.
    if (m.rowIdHolder) {
      hookLines.push(
        `const ${m.rowIdHolder} = { current: "" };`,
        `const ${m.localVar} = reactive(${m.hookName}(() => ${m.rowIdHolder}.current));`,
      );
    } else {
      hookLines.push(
        `const ${m.localVar} = reactive(${m.hookName}(${renderActionMutationArg(m, (id) => `() => ${id}`)}));`,
      );
    }
    vueImports.add("reactive");
    const from = `../api/${m.aggCamel}`;
    const names = apiImports.get(from) ?? new Set<string>();
    names.add(m.hookName);
    apiImports.set(from, names);
  }
  // Api-read hoists — the component twin of the page shell's `dataBindings`
  // loop.  A read in a component body (`QueryView { of: Sales.Order.all }`)
  // records the same `DataBinding`, so it gets the same `reactive(use…())`
  // declaration and the same `../api/<agg>` import; `importFrom` is already
  // recorded one hop from `src/`, which is exactly where a component file
  // sits (no `adjustDepth` needed).  Args flow through `rewriteScript` below
  // with the mutation hoists, so a read parameterised by a prop reads
  // `props.<name>`.
  for (const use of result.dataBindings.values()) {
    if (seenVars.has(use.varName)) continue;
    seenVars.add(use.varName);
    const args = (use.argsRendered ?? []).join(", ");
    // Same reactive-query rule as the page shell: a parameterised `find`
    // takes a getter so vue-query re-runs when the bound input changes.
    const callArg = use.reactiveQuery && args !== "" ? `() => (${args})` : args;
    hookLines.push(`const ${use.varName} = reactive(${use.hookName}(${callArg}));`);
    vueImports.add("reactive");
    const names = apiImports.get(use.importFrom) ?? new Set<string>();
    names.add(use.hookName);
    apiImports.set(use.importFrom, names);
  }
  const rewrittenHooks = hookLines.map(rewriteScript);

  // Form wiring — the same create-/workflow-form decls the page shell
  // emits (no route dependency, so they transplant verbatim; component
  // files sit one hop from `src/`, matching the page's `../api` / `../lib`
  // import depth).  Operation forms were rejected above.
  const formLines: string[] = [];
  let usesLoomForm = false;
  if (aggFormState && aggFormState.kind === "aggregate") {
    const agg = aggFormState.agg.name;
    usesLoomForm = true;
    if (!seenVars.has("create")) {
      seenVars.add("create");
      formLines.push(`const create = reactive(useCreate${agg}());`);
      vueImports.add("reactive");
    }
    formLines.push(
      `const form = useLoomForm(Create${agg}Request, ${aggFormState.defaultValuesTs});`,
    );
    const from = `../api/${lowerFirst(agg)}`;
    const names = apiImports.get(from) ?? new Set<string>();
    names.add(`useCreate${agg}`);
    names.add(`Create${agg}Request`);
    apiImports.set(from, names);
  }
  if (wfFormState && wfFormState.kind === "workflow") {
    // Universe-resolved identifier base (`ir/util/request-names.ts`), not a
    // re-derivation from the workflow's name — it must match what
    // `api/workflows.ts` exported.
    const wf = wfFormState.requestBase;
    usesLoomForm = true;
    if (!seenVars.has("run")) {
      seenVars.add("run");
      formLines.push(`const run = reactive(use${wf}Workflow());`);
      vueImports.add("reactive");
    }
    formLines.push(`const form = useLoomForm(${wf}Request, ${wfFormState.defaultValuesTs});`);
    const from = "../api/workflows";
    const names = apiImports.get(from) ?? new Set<string>();
    names.add(`use${wf}Workflow`);
    names.add(`${wf}Request`);
    apiImports.set(from, names);
  }
  // Operation forms — dialog state + open-fn + per-op LoomForm + the
  // pack op-dialog host appended after the body.  Identical to the page
  // shell except the mutation-hook arg is `rewriteScript(state.idExpr)`
  // (the instance is a prop, so `order.id` → `props.order.id`).
  const dialogBlocks: string[] = [];
  for (const st of opFormStates) {
    usesLoomForm = true;
    const opCamel = lowerFirst(st.op.name);
    const opPascal = upperFirst(st.op.name);
    const agg = st.agg.name;
    const from = `../api/${lowerFirst(agg)}`;
    const names = apiImports.get(from) ?? new Set<string>();
    if (!seenVars.has(opCamel)) {
      seenVars.add(opCamel);
      const hookName = `use${opPascal}${agg}`;
      formLines.push(`const ${opCamel} = reactive(${hookName}(${rewriteScript(st.idExpr)}));`);
      vueImports.add("reactive");
      names.add(hookName);
      // `when`-gated op: its `can_<op>` probe, against the same id.
      if (st.gate) {
        formLines.push(
          `const ${st.gate.local} = reactive(${st.gate.hook}(${rewriteScript(st.idExpr)}));`,
        );
        names.add(st.gate.hook);
      }
    }
    const openFn = `open${opPascal}Modal`;
    if (seenVars.has(openFn)) {
      apiImports.set(from, names);
      continue;
    }
    seenVars.add(openFn);
    names.add(`${opPascal}${agg}Request`);
    apiImports.set(from, names);
    formLines.push(`const ${opCamel}Open = ref(false);`);
    vueImports.add("ref");
    const seeds2 = opFormSeeds(st, rewriteScript(st.idExpr), `${opCamel}Form`);
    if (seeds2.recordParam && st.recordType) {
      names.add(st.recordType);
      apiImports.set(from, names);
    }
    formLines.push(
      `const ${openFn} = (_mut: unknown${seeds2.recordParam}) => { ${seeds2.onOpen}${opCamel}Open.value = true; };`,
    );
    formLines.push(
      `const ${opCamel}Form = useLoomForm(${opPascal}${agg}Request, ${seeds2.setup});`,
    );
    const fields = st.fieldHtmls
      .map((h) => h.replaceAll("form.values.", `${opCamel}Form.values.`))
      .map((h) => h.replaceAll("form.errors[", `${opCamel}Form.errors[`))
      .map((h) => `            ${h}`)
      .join("\n");
    dialogBlocks.push(
      pack.render("op-dialog", {
        openVar: `${opCamel}Open`,
        formVar: `${opCamel}Form`,
        mutVar: opCamel,
        // Same two title spellings as the page-level call site above — this is
        // the COMPONENT path (`component X { … }` bodies), and a template var
        // only one caller passes throws on the strict-Handlebars packs.
        title: st.modalTitle || st.opLabel?.markup || humanize(st.op.name),
        titleExpr: st.modalTitleExpr ?? st.opLabel?.expr ?? JSON.stringify(humanize(st.op.name)),
        submitLabel: st.opLabel?.markup ?? humanize(st.op.name),
        // The close icon's accessible name (shadcnVue's DialogContent) — never
        // equal to the submit label (`opDialogChrome`).
        closeLabelExpr:
          st.closeLabelExpr ??
          JSON.stringify(chromeMessage(opDialogChrome(humanize(st.op.name)).close)),
        ns: st.testidNamespace,
        fieldsHtml: fields,
      }),
    );
    // The op-dialog template's pack component imports (pack.json
    // `imports["op-dialog"]`) — the walk never sees this template, so
    // merge them into the result import sink the loop below drains.
    for (const spec of (pack.manifest.imports?.["op-dialog"] ?? []) as ImportSpec[]) {
      const set = result.imports.get(spec.from) ?? new Set<string>();
      for (const n of spec.named) set.add(n);
      result.imports.set(spec.from, set);
    }
    // See the page renderer above — pack-declared chrome in the dialog needs `t`.
    if (needsPackChromeT(dialogBlocks[dialogBlocks.length - 1] ?? "")) {
      addImportToMap(result.imports, I18N_MODULE, "t");
    }
  }
  // Same `toast(<msg>)` wiring as the page renderer above — a ui-scoped
  // component hosts an `action` body too, and rendered the call with no import.
  // One level up from `src/components/`.
  if (usesToastEffect(body, actions, externFunctions)) {
    addImportToMap(result.imports, "../lib/toast", "pushToast as toast");
  }
  // Id-target select hooks (`X id` form fields render as `useAll<Target>()`
  // selects), deduped across the form states.
  for (const st of result.formOfs) {
    for (const t of st.idTargets) {
      const hookVar = idTargetHookVar(t);
      if (seenVars.has(hookVar)) continue;
      seenVars.add(hookVar);
      formLines.push(`const ${hookVar} = reactive(use${plural(t.name)}Options());`);
      vueImports.add("reactive");
      const from = `../api/${lowerFirst(t.name)}`;
      const names = apiImports.get(from) ?? new Set<string>();
      names.add(`use${plural(t.name)}Options`);
      apiImports.set(from, names);
    }
  }
  // `const props =` when any hoist/form/derived line reads a prop.
  const propsReferenced = [...rewrittenHooks, ...formLines, ...derivedLines].some((l) =>
    l.includes("props."),
  );
  // Create / workflow forms' default submit navigates.
  const needsNavigate =
    result.usesNavigate || aggFormState !== undefined || wfFormState !== undefined;

  // --- script assembly, imports first -------------------------------------
  if (vueImports.size > 0) {
    script.push(`import { ${[...vueImports].sort().join(", ")} } from "vue";`);
  }
  // A money-typed `state {}` field refs as `ref(new Decimal("0"))` —
  // pull decimal.js in, same as the page shell.
  if ((result.usesState && state.some((f) => typeUsesMoney(f.type))) || moneyProp) {
    script.push(`import Decimal from "decimal.js";`);
  }
  if (needsNavigate) {
    script.push(`import { useRouter } from "vue-router";`);
  }
  for (const [type, mod] of [...dtoImports.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    script.push(`import type { ${type} } from "${mod}";`);
  }
  // Format helpers — imported unconditionally (mirrors the page shell;
  // the generated tsconfig keeps unused named imports tolerable).
  script.push(
    `import { EMPTY, formatBool, formatDateTime, formatMoney, formatNumber, formatPlain, isEmpty, shortId } from "../lib/format";`,
  );
  const componentTableHelpers = [
    ...(result.usesTableSort ? ["sortRows"] : []),
    ...(result.usesTableFilter ? ["filterRows"] : []),
  ];
  if (componentTableHelpers.length > 0) {
    script.push(`import { ${componentTableHelpers.join(", ")} } from "../lib/table-sort";`);
  }
  // currentUser binding for a gated `Action(...)` button in the body (the
  // action-level mirror of the page gate; binding-only — a component has no
  // page `requires`).
  if (result.usesCurrentUser) {
    script.push(`import { useSession } from "../auth/useSession";`);
  }
  if (usesLoomForm) {
    script.push(`import { useLoomForm } from "../lib/form";`);
  }
  // A component is a sibling of the reference-label SFC in `src/components/`.
  if (result.tsx.includes("<LoomRefLabel")) {
    script.push(`import LoomRefLabel from "./LoomRefLabel.vue";`);
  }
  if (result.tsx.includes("<LocaleSwitcher")) {
    script.push(`import LocaleSwitcher from "./LocaleSwitcher.vue";`);
  }
  if (result.tsx.includes("<Apps ")) {
    script.push(`import Apps from "./Apps.vue";`);
  }
  if (usesFormToast) {
    script.push(`import { pushToast } from "../lib/toast";`);
  }
  // The i18n `t` helper (M-T1.11) — folded out of `result.imports` (a relative
  // specifier the pass-through loop drops) into the api-import block.  A
  // component always sits at `src/components/<Name>.vue`, one hop from `src/`,
  // so `../lib/locale` needs no depth adjustment.
  const i18nNames = result.imports.get("../i18n");
  if (i18nNames && i18nNames.size > 0) {
    const set = apiImports.get("../lib/locale") ?? new Set<string>();
    for (const n of i18nNames) set.add(n);
    apiImports.set("../lib/locale", set);
  }
  // Same fold for the `toast(<msg>)` page effect, recorded above as the
  // one-level `../lib/toast`: the pass-through loop below drops every relative
  // specifier, so it has to ride `apiImports` to be emitted at all — and to get
  // depth-adjusted for a nested page.
  const toastNames = result.imports.get("../lib/toast");
  if (toastNames && toastNames.size > 0) {
    const set = apiImports.get("../lib/toast") ?? new Set<string>();
    for (const n of toastNames) set.add(n);
    apiImports.set("../lib/toast", set);
  }
  // The refused delete / action button's toast rides the same fold: the
  // one-level `../lib/refusal-toast` the walker records, depth-adjusted below.
  const refusalNames = result.imports.get("../lib/refusal-toast");
  if (refusalNames && refusalNames.size > 0) {
    const set = apiImports.get("../lib/refusal-toast") ?? new Set<string>();
    for (const n of refusalNames) set.add(n);
    apiImports.set("../lib/refusal-toast", set);
  }
  for (const [from, names] of [...apiImports.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    script.push(`import { ${[...names].sort().join(", ")} } from "${from}";`);
  }
  for (const fn of [...(result.usedExternFunctions ?? new Set<string>())].sort()) {
    script.push(`import { ${fn} } from "${externFunctionImportSpecifier("../lib/", fn)}";`);
  }
  for (const n of [...result.usedUserComponents].sort()) {
    const from = componentImportSpecifier("./", n, externComponents.has(n), ".vue", "");
    script.push(`import ${n} from "${from}";`);
  }
  // Pack per-primitive imports (shadcnVue barrel etc.) — same filter as
  // the page shell: only non-relative, non-RHF specifiers pass through.
  const walkerInternalSources = new Set(["react-hook-form", "@hookform/resolvers/zod"]);
  for (const [from, names] of [...result.imports.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (names.size === 0) continue;
    if (walkerInternalSources.has(from) || from.startsWith("./") || from.startsWith("../")) {
      continue;
    }
    script.push(`import { ${[...names].sort().join(", ")} } from "${from}";`);
  }
  for (const line of storeWiring.imports) script.push(line);
  script.push("");
  if (propFields.length > 0) {
    // `const props =` only when the script references a prop — keeps an
    // otherwise-unused binding out (template auto-exposes props by name).
    script.push(`${propsReferenced ? "const props = " : ""}defineProps<{`);
    for (const f of propFields) script.push(`  ${f}`);
    script.push(`}>();`);
  }
  if (needsNavigate) {
    script.push("const router = useRouter();");
    script.push("const navigate = (to: string) => { void router.push(to); };");
  }
  if (result.usesCurrentUser) {
    script.push(`const currentUser = (useSession().user.value ?? {}) as Record<string, any>;`);
  }
  for (const line of storeWiring.decls) script.push(line);
  script.push(...stateLines);
  script.push(...rewrittenHooks);
  script.push(...formLines);
  script.push(...derivedLines);
  script.push(...actionLines);
  while (script.length > 0 && script[script.length - 1] === "") script.pop();

  const dialogs = dialogBlocks.length > 0 ? `\n${dialogBlocks.join("\n")}` : "";
  const source = `<!-- Auto-generated.  Do not edit by hand.  (${name}) -->
<script setup lang="ts">
${script.join("\n")}
</script>

<template>
${indent(result.tsx, "  ")}${dialogs}
</template>
`;
  return { source, usesFormToast };
}

/** Build the `<script setup>` hoist lines for a page/component's
 *  `derived name: T = expr` bindings — each lands as a
 *  `const <name> = computed(() => <expr>);`.  Vue's `computed` tracks
 *  its dependencies automatically, so no deps array is derived.  Bindings
 *  emit in declaration order, accumulating `seenDerived` so a later
 *  derived can reference an earlier one (resolved as a bare ref via
 *  `derivedNames`).  The expression is walked in SCRIPT position, where
 *  state refs are `ref`s — `repointToScript` rewrites them to `.value`
 *  (and a component rewrites param refs to `props.<name>`), matching the
 *  api-hook hoists. */
/** The `computed` local the page `title:` rides on; `document.title` follows it. */
const TITLE_LOCAL = "__loomPageTitle";

function buildDerivedLines(
  derived: readonly DerivedIR[],
  pack: LoadedPack,
  paramNames: ReadonlySet<string>,
  stateNames: ReadonlySet<string>,
  repointToScript: (s: string) => string,
  usedStores?: Map<string, Set<string>>,
  /** The ui's stores + the page-level names `renderStoreWiring` reserves —
   *  together they name the `computed` local each store FIELD read binds to. */
  stores: readonly StoreIR[] = [],
  reserved: ReadonlySet<string> = new Set(),
  /** The page `title:` — emitted LAST as a `computed` named {@link TITLE_LOCAL}
   *  (so it re-points state/derived reads exactly like a derived does), through
   *  `localizedPageTitle` against the page's import map + i18n prefix. */
  pageTitle?: { expr: ExprIR; imports: ImportMap; i18nPrefix: string | undefined },
): { lines: string[]; usesState: boolean } {
  const lines: string[] = [];
  const seenDerived = new Set<string>();
  const allDerived = new Set(derived.map((d) => d.name));
  let usesState = false;
  const entries: Array<{ name: string; expr: ExprIR; title: boolean }> = derived.map((d) => ({
    name: d.name,
    expr: d.expr,
    title: false,
  }));
  if (pageTitle) entries.push({ name: TITLE_LOCAL, expr: pageTitle.expr, title: true });
  for (const d of entries) {
    const dctx: WalkContext = {
      target: vueTarget,
      imports: d.title && pageTitle ? pageTitle.imports : new Map(),
      i18nPrefix: d.title ? pageTitle?.i18nPrefix : undefined,
      pack,
      paramNames,
      usedParams: new Set(),
      usesNavigate: false,
      stateNames,
      // EVERY derived name, not just the ones seen so far: `storeLocalFor`
      // reads this set to decide a store member's local, and it must match
      // the full reserved set `renderStoreWiring` binds with (a derived named
      // like the member it reads → `cartCount`, not a self-reference).
      derivedNames: allDerived,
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
      // Share the body's store-usage map so a store read in a derived
      // expression records into the shell's store wiring (Stage 5).
      usedStores,
    };
    let exprStr = repointToScript(
      d.title ? localizedPageTitle(d.expr, dctx) : emitExpr(d.expr, dctx),
    );
    if (dctx.usesState) usesState = true;
    // Earlier-derived reads land as bare `name` (walker reads a derived
    // like a state field), but each hoisted derived is a `ComputedRef`, so
    // in SCRIPT position the read must `.value`-deref — same as state.
    for (const prior of seenDerived) {
      exprStr = exprStr.replace(new RegExp(`\\b${prior}\\b(?!\\.value)`, "g"), `${prior}.value`);
    }
    // A store FIELD read lands as the bare member local too, and that local
    // is a `ComputedRef` (`const count = computed(() => cart.state.count)`),
    // so in script position it needs the same `.value` deref — else the
    // derived holds the ref itself, not the number.
    for (const local of storeFieldLocals(usedStores, stores, reserved)) {
      exprStr = exprStr.replace(
        new RegExp(`(?<![.\\w$])${local}\\b(?!\\.value)`, "g"),
        `${local}.value`,
      );
    }
    lines.push(`const ${d.name} = computed(() => ${exprStr});`);
    seenDerived.add(d.name);
  }
  return { lines, usesState };
}

/** Build the `<script setup>` action handlers for a page/component's named
 *  `action`s (named-actions-and-stores.md, Proposal A Stage 1).  Mirrors
 *  `buildDerivedLines`: only referenced actions emit; the body lowers through
 *  the shared `emitStmt` against `vueTarget`, then `repointToScript` re-points
 *  every state ref to `.value` (vueTarget renders bare names for template
 *  inline-handler position, but a script-position `const <name> = () => …`
 *  arrow needs the explicit `.value` deref/assign).  The negative-lookahead
 *  in `repointToScript` keeps already-`.value` refs from double-pointing, so
 *  a `step := step + 1` write renders `step.value = step.value + 1`. */
/** Detection context an action body needs to lower a `variant-match`
 *  (`match await <op>() { … }` — async-actions-and-effects.md Stage 2): the
 *  api-param handles + aggregate/context maps `tryDetectApiHook` and the error-
 *  variant classifier consult, plus the SHARED sinks the resolved mutation
 *  hook + reification imports must land in (the page shell hoists the hook from
 *  `dataBindings` and routes `imports` into its api-import block).  All optional
 *  — a body with no awaited effect (the Stage-1 case, and every component body)
 *  passes none and behaves exactly as before. */
interface ActionWalkCtx {
  apiParamNames?: Map<string, string>;
  dataBindings?: Map<string, DataBinding>;
  imports?: Map<string, Set<string>>;
  aggregatesByName?: AggregateNames;
  model?: WalkerModel;
  /** Page name -> route, so a `navigate(<Page>)` in an action body resolves the
   *  destination's declared `route:` instead of falling back to
   *  `/<snake(page)>` (docs/actions.md - the documented home for navigation). */
  pageRoutes?: ReadonlyMap<string, string>;
}

function buildActionLines(
  actions: readonly ActionIR[],
  used: ReadonlySet<string>,
  pack: LoadedPack,
  paramNames: ReadonlySet<string>,
  stateNames: ReadonlySet<string>,
  repointToScript: (s: string) => string,
  usedStores?: Map<string, Set<string>>,
  ctxOpts: ActionWalkCtx = {},
): {
  lines: string[];
  usesState: boolean;
  usesRouteId: boolean;
  usesNavigate: boolean;
  imports: Map<string, Set<string>>;
} {
  const lines: string[] = [];
  let usesState = false;
  let usesRouteId = false;
  let usesNavigate = false;
  // Shared across every action's handler walk: the mutation hooks a
  // `variant-match` registers (the shell hoists them from here) and the
  // reification imports (`ApiError`, the op's union response type) it needs.
  const dataBindings = ctxOpts.dataBindings ?? new Map<string, DataBinding>();
  const imports = ctxOpts.imports ?? new Map<string, Set<string>>();
  // Transitively include any sibling action a used action's body calls
  // (Proposal A Stage 1, Fix 1) so its handler emits too.
  const effectiveUsed = closeUsedActions(actions, used);
  for (const action of actions) {
    if (!effectiveUsed.has(action.name)) continue;
    const param = action.params[0]?.name;
    const baseCtx: WalkContext = {
      target: vueTarget,
      imports,
      pack,
      paramNames,
      usedParams: new Set(),
      usesNavigate: false,
      pageRoutes: ctxOpts.pageRoutes,
      stateNames,
      derivedNames: new Set(),
      authUi: false,
      usesState: false,
      usesCurrentUser: false,
      usesRouterLink: false,
      usesRouteId: false,
      userComponents: new Map(),
      usedUserComponents: new Set(),
      usesChildren: false,
      apiParamNames: ctxOpts.apiParamNames ?? new Map(),
      dataBindings,
      lambdaParams: new Map(),
      shellLocals: new Set(),
      aggregatesByName: walkerAggregatesOf(ctxOpts.model ?? emptyWalkerModel()),
      domainAggregates: new Map(),
      model: ctxOpts.model ?? emptyWalkerModel(),
      workflowsByName: new Map(),
      formOfs: [],
      actionMutations: [],
      collectedTestids: new Set(),
      usesCodeBlock: false,
      usesFileUpload: false,
      // Share the body's store-usage map so a store action called ONLY from
      // an action handler (`discard() { Cart.clear() }`) drives the shell's
      // store import + member bind (Stage 5).
      usedStores,
    };
    const handlerCtx: WalkContext = param
      ? { ...baseCtx, lambdaParams: extendLambdaParams(baseCtx, param, param) }
      : baseCtx;
    const body = action.body.map((s) => repointToScript(emitStmt(s, handlerCtx))).join(" ");
    if (handlerCtx.usesState) usesState = true;
    // An awaited op mutation hoists `use<Op><Agg>(id)` off the route id, so the
    // shell must bind `id` from `route.params` even if the body never did.
    if (handlerCtx.usesRouteId) usesRouteId = true;
    // ...and a `navigate(<Page>)` needs `useRouter()` bound in the script setup.
    if (handlerCtx.usesNavigate) usesNavigate = true;
    // A body that awaits a remote effect (`variant-match`) must be `async`.
    const isAsync = action.body.some((s) => s.kind === "variant-match");
    lines.push(`const ${action.name} = ${isAsync ? "async " : ""}(${param ?? ""}) => { ${body} };`);
  }
  return { lines, usesState, usesRouteId, usesNavigate, imports };
}

/** True when a form state renders the pack's default-submit body — an
 *  aggregate create-form or a workflow run-form with no custom
 *  `onSubmit:` (so the `form-default-onsubmit` template, which pushes a
 *  success toast, is what runs).  Drives both the per-page/component
 *  `pushToast` import and the app-shell toast-host gate. */
function formNeedsToast(state: FormOfState | undefined): boolean {
  return (
    state !== undefined &&
    (state.kind === "aggregate" || state.kind === "workflow") &&
    state.onSubmitJs === null
  );
}
