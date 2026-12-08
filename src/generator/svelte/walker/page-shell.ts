// .svelte page/component assembly: wraps a walked body in the full
// single-file-component module (`<script lang="ts">` imports, runes
// state, svelte-query handles, form wiring, `$effect` title) — the
// Svelte sibling of src/generator/react/walker/page-shell.ts on top
// of the shared markup walker (`src/generator/_walker/walker-core.ts`
// + `svelteTarget`).
//
// Structural deltas vs the react shell:
//   - file-based routing — no useParams; used route params derive
//     from `$app/state`'s `page.params`
//   - state is `let x = $state<T>(init)`; the title effect is a
//     plain `$effect` (runes auto-track, no deps array)
//   - operation forms can't be module-scope components (one
//     component per .svelte file) — the pack's `form-op-module`
//     template emits a top-level `{#snippet <op>OpModal()}` placed
//     after the main markup; `primitive-modal` renders
//     `{@render <op>OpModal()}` at the modal site
//   - navigation imports `{ goto as navigate }` so walker-emitted
//     `navigate(...)` calls (incl. pack default-submit redirects)
//     resolve unchanged

import type {
  ActionIR,
  DerivedIR,
  ExprIR,
  ParamIR,
  StateFieldIR,
  StoreIR,
  TypeIR,
  UiApiParamIR,
} from "../../../ir/types/loom-ir.js";
import { typeUsesMoney } from "../../../ir/types/loom-ir.js";
import { escapeTsIdent, humanize, lowerFirst, plural, upperFirst } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { coerceMoneyStateInit, usesDecimalBinding } from "../../_expr/js-intrinsics.js";
import { forbiddenTexts } from "../../_frontend/auth-ui.js";
import {
  type AggregateNames,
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
import { formSeedTs, idTargetHookVar } from "../../_frontend/form-helpers.js";
import { formSpecEnvOf, operationFormSpec } from "../../_frontend/form-spec.js";
import { renderGateExpr } from "../../_frontend/gate-expr.js";
import { FORM_ERROR_TESTID_SUFFIX } from "../../_frontend/submit-failure.js";
import { SVELTE_LIB_TOAST_EFFECT_IMPORT, usesToastEffect } from "../../_frontend/toast-effect.js";
import type { LoadedPack } from "../../_packs/loader.js";
import { chromeMessage, opDialogChrome, sentenceChromeName } from "../../_walker/i18n-chrome.js";
import { localizedPageTitle } from "../../_walker/i18n-emit.js";
import { storeMemberLocal } from "../../_walker/js-target-helpers.js";
import {
  addImportToMap,
  I18N_MODULE,
  needsPackChromeT,
  takeDecimalImport,
} from "../../_walker/render-primitive.js";
import { indentJsx } from "../../_walker/shared/args.js";
import { collidingDerivedNames } from "../../_walker/shared/store-reads.js";
import type {
  ActionMutationState,
  DataBinding,
  FormOfState,
  ImportMap,
  OperationFormState,
  WalkContext,
  WorkflowFormState,
} from "../../_walker/walker-core.js";
import {
  emitExpr,
  renderActionHandlers,
  renderActionMutationArg,
  walkBody,
} from "../../_walker/walker-core.js";
import {
  emptyWalkerModel,
  type WalkerAggregate,
  type WalkerModel,
  type WalkerWorkflow,
  walkerAggregatesOf,
  walkerWorkflowsOf,
} from "../../_walker/walker-model.js";
import { storeImportSpecifier, storeVarName } from "../store-builder.js";
import { renderSvelteApiHookImports, renderSvelteImportLines } from "./import-lines.js";
import { svelteTarget } from "./svelte-target.js";

/** The `IdLink` reference-label child's import, keyed off the tag the template
 *  carries (the `LoomChart` discipline) — `svelte/ref-label-runtime.ts`. */
function refLabelImport(markup: string): string {
  return markup.includes("<LoomRefLabel")
    ? `  import LoomRefLabel from "$lib/components/LoomRefLabel.svelte";\n`
    : "";
}

/** The language picker's import, keyed off the tag the template carries —
 *  `svelte/locale-switcher.ts`. */
/** The page's `navigate`: SvelteKit's `goto`, or under a base path the
 *  emitted `$lib/navigate` that spells a root-relative route beneath it
 *  (`goto` does not). */
function svelteNavigateImport(routeBase: string | undefined): string {
  return routeBase === undefined
    ? `  import { goto as navigate } from "$app/navigation";\n`
    : `  import { navigate } from "$lib/navigate";\n`;
}

/** `src/lib/navigate.ts` for a bundle served under a base path. */
export const SVELTE_BASE_NAVIGATE_TS = `// Auto-generated.
import { goto } from "$app/navigation";
import { base } from "$app/paths";

/** \`goto\` for a route of this app: SvelteKit serves the bundle under \`base\`
 *  but does not prefix it onto a root-relative path it is handed. */
export function navigate(to: string, opts?: Parameters<typeof goto>[1]): ReturnType<typeof goto> {
  return goto(to.startsWith("/") ? \`\${base}\${to}\` : to, opts);
}
`;

export function localeSwitcherImport(markup: string): string {
  return `${
    markup.includes("<LocaleSwitcher")
      ? `  import LocaleSwitcher from "$lib/components/LocaleSwitcher.svelte";\n`
      : ""
  }${markup.includes("<Apps ") ? `  import Apps from "$lib/components/Apps.svelte";\n` : ""}`;
}

/** Map each aggregate-typed param to its aggregate name (mirrors the
 *  react shell — powers `Action(<param>.<op>)` resolution). */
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

/** Function-top mutation-handle declarations + api imports for
 *  `Action(<instance>.<op>)`.  The svelte api factories take the id
 *  as an accessor, so a PRESENT idExpr wraps in a thunk — but an
 *  ABSENT one must not, since `useDelete<Agg>()` (hoisted by
 *  `DestroyForm`) takes no hook-time argument and `() => ` is a syntax
 *  error.  `renderActionMutationArg` owns that distinction. */
function renderActionMutations(actionMutations: readonly ActionMutationState[]): {
  imports: string;
  decls: string;
} {
  const importsByModule = new Map<string, Set<string>>();
  for (const m of actionMutations) {
    const mod = `$lib/api/${m.aggCamel}`;
    (importsByModule.get(mod) ?? importsByModule.set(mod, new Set()).get(mod)!).add(m.hookName);
  }
  const imports = [...importsByModule.entries()]
    .map(([mod, names]) => `  import { ${[...names].sort().join(", ")} } from "${mod}";\n`)
    .join("");
  // A row-scoped Action's hook reads its id from a holder the row's click sets
  // (see `ActionMutationState.rowIdHolder`).
  const decls = actionMutations
    .map((m) =>
      m.rowIdHolder
        ? `  const ${m.rowIdHolder} = { current: "" };\n  const ${m.localVar} = ${m.hookName}(() => ${m.rowIdHolder}.current);\n`
        : `  const ${m.localVar} = ${m.hookName}(${renderActionMutationArg(m, (id) => `() => ${id}`)});\n`,
    )
    .join("");
  return { imports, decls };
}

type FormWiring = {
  decls: string;
  /** Top-level `{#snippet …}` blocks (operation-form modals) placed
   *  after the main markup — Svelte's one-component-per-file rule
   *  means "module scope" lands in the template as snippets. */
  templateScope: string;
  usesNavigate: boolean;
};

/** The `X id` picker targets THIS form still has to declare.
 *
 *  Every form on a Svelte page shares one page-level `<script>` (Svelte
 *  allows exactly one component per file), so the `const <hookVar> =
 *  useAll<X>()` lines the three `*-decls` pack templates emit all land in
 *  the SAME lexical scope.  Two forms that reference the same target —
 *  two operations on one aggregate each taking a `Location id`, say —
 *  would otherwise redeclare it: `Identifier '__locations' has already
 *  been declared`, a hard parse error that fails the generated app's own
 *  `npm run build` (#2864 T5).
 *
 *  So the FIRST form to reach a target declares it and the rest reuse the
 *  binding: the field templates only ever REFERENCE `idTargetHookVar`, so
 *  one declaration per page serves them all.  React scopes each form to
 *  its own component and never collides; Vue emits these lines itself and
 *  dedupes at the same seam (`vue/walker/page-shell.ts`). */
function undeclaredIdTargets(
  idTargets: readonly WalkerAggregate[],
  declaredPickers: Set<string>,
): WalkerAggregate[] {
  const out: WalkerAggregate[] = [];
  for (const t of idTargets) {
    const hookVar = idTargetHookVar(t);
    if (declaredPickers.has(hookVar)) continue;
    declaredPickers.add(hookVar);
    out.push(t);
  }
  return out;
}

/** Fold every form state on the page into one wiring block, sharing the
 *  `declaredPickers` set across them so each `useAll<X>()` is declared once. */
function renderFormOfsWiring(formOfs: readonly FormOfState[], pack: LoadedPack): FormWiring {
  const declaredPickers = new Set<string>();
  return formOfs.reduce<FormWiring>(
    (acc, st) => {
      const w = renderFormOfWiring(st, pack, declaredPickers);
      return {
        decls: acc.decls + w.decls,
        templateScope: acc.templateScope + w.templateScope,
        usesNavigate: acc.usesNavigate || w.usesNavigate,
      };
    },
    { decls: "", templateScope: "", usesNavigate: false },
  );
}

function renderFormOfWiring(
  state: FormOfState,
  pack: LoadedPack,
  declaredPickers: Set<string>,
): FormWiring {
  if (state.kind === "workflow") return renderFormRunsWiring(state, pack, declaredPickers);
  if (state.kind === "operation") return renderFormOpWiring(state, pack, declaredPickers);
  const { agg, useController, defaultValuesTs, onSubmitJs } = state;
  const idTargets = undeclaredIdTargets(state.idTargets, declaredPickers);
  const tplCtx = {
    aggregateName: agg.name,
    aggregateNameCamel: lowerFirst(agg.name),
    pluralAggregateName: plural(agg.name),
    snakePluralAggregate: routeSegmentFor(agg.name),
    humanAgg: humanize(agg.name),
    humanAggLower: humanize(agg.name).toLowerCase(),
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
  const decls = pack.render("form-of-decls", tplCtx);
  return {
    decls: decls.endsWith("\n") ? decls : `${decls}\n`,
    templateScope: "",
    usesNavigate: onSubmitJs === null,
  };
}

function renderFormRunsWiring(
  state: WorkflowFormState,
  pack: LoadedPack,
  declaredPickers: Set<string>,
): FormWiring {
  const { workflow, useController, defaultValuesTs, onSubmitJs } = state;
  const idTargets = undeclaredIdTargets(state.idTargets, declaredPickers);
  // Universe-resolved identifier base (see `ir/util/request-names.ts`) — the
  // `form-runs-decls` template spells `{{workflowPascal}}Request` /
  // `use{{workflowPascal}}Workflow`, so this must be what the api module
  // exported, not a re-derivation from the workflow's name.
  const wfPascal = state.requestBase;
  const tplCtx = {
    workflowName: workflow.name,
    workflowPascal: wfPascal,
    humanWorkflow: humanize(workflow.name),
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
    decls: decls.endsWith("\n") ? decls : `${decls}\n`,
    templateScope: "",
    usesNavigate: onSubmitJs === null,
  };
}

function renderFormOpWiring(
  state: OperationFormState,
  pack: LoadedPack,
  declaredPickers: Set<string>,
): FormWiring {
  const { agg, op, useController, defaultValuesTs, fieldHtmls, idExpr } = state;
  const idTargets = undeclaredIdTargets(state.idTargets, declaredPickers);
  const opPascal = upperFirst(op.name);
  const tplCtx = {
    aggregateName: agg.name,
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
      JSON.stringify(chromeMessage(sentenceChromeName("operationSucceeded", op.name))),
    cancelLabel: state.cancelLabel ?? chromeMessage(opDialogChrome(humanize(op.name)).dismiss),
    closeLabelExpr:
      state.closeLabelExpr ??
      JSON.stringify(chromeMessage(opDialogChrome(humanize(op.name)).close)),
    modalTitle: state.modalTitle || state.opLabel?.markup || humanize(op.name),
    modalTitleExpr:
      state.modalTitleExpr ?? state.opLabel?.expr ?? JSON.stringify(humanize(op.name)),
    slug: routeSegmentFor(agg.name),
    errorTestid: `${routeSegmentFor(agg.name)}-op-${op.name}${FORM_ERROR_TESTID_SUFFIX}`,
    idTargets: idTargets.map((t) => ({
      name: t.name,
      nameCamel: lowerFirst(t.name),
      namePlural: plural(t.name),
      hookVar: idTargetHookVar(t),
    })),
    useController,
    // The decls build the form at page scope, where the loaded record is not in
    // scope: a record-threaded form starts on the record-free seed, and its
    // snippet's trigger — handed the record — writes the record seed
    // (`record.<field>`, see `formSeedTs`) into it each time the dialog opens.
    defaultValuesTs: state.recordVar
      ? formSeedTs(
          operationFormSpec(
            agg,
            op,
            formSpecEnvOf(state.home, () => false),
          ),
          state.home,
          {},
        )
      : defaultValuesTs,
    recordType: state.recordVar ? state.recordType : undefined,
    recordSeed: state.recordVar ? defaultValuesTs : undefined,
    hasParams: fieldHtmls.length > 0,
    fieldHtmls,
    triggerLabel: state.triggerLabel,
    triggerPrimary: state.triggerPrimary,
    // `when`-gated op: the page-scope snippet's trigger binds the `can_<op>`
    // probe directly (both undefined for an ungated op).
    gateDisabled: state.gate?.disabledExpr,
    gateReason: state.gate?.reasonExpr,
  };
  const rendered = pack.render("form-op-decls", tplCtx);
  // The `can_<op>` probe rides beside the mutation hook, against the same id —
  // pack-independent, so the shell owns it.
  const decls = state.gate
    ? `${rendered.endsWith("\n") ? rendered : `${rendered}\n`}  const ${state.gate.local} = ${state.gate.hook}(() => ${idExpr});`
    : rendered;
  const snippet = pack.render("form-op-module", tplCtx);
  return {
    decls: decls.endsWith("\n") ? decls : `${decls}\n`,
    templateScope: snippet.endsWith("\n") ? snippet : `${snippet}\n`,
    usesNavigate: false,
  };
}

/** The op-modal snippet (`form-op-module`) uses the pack's `modalTrap` action
 *  (focus trap + Escape-to-close).  Unlike walker primitives, that snippet is
 *  rendered via a direct `pack.render`, so its `pack.json` `imports` entry does
 *  NOT ride the walker's import collector — merge it into the page map here when
 *  the page carries any operation form.  Pack-driven (reads whatever the pack
 *  declares), so a pack whose op-modal needs no runtime import contributes none. */
function addOpModuleImports(
  imports: ImportMap,
  pack: LoadedPack,
  formOfs: readonly FormOfState[],
): void {
  if (!formOfs.some((st) => st.kind === "operation")) return;
  for (const spec of pack.manifest.imports?.["form-op-module"] ?? []) {
    const names = imports.get(spec.from) ?? new Set<string>();
    for (const name of spec.named) names.add(name);
    imports.set(spec.from, names);
  }
}

/** A rendered page: its `+page.svelte` source, plus any whole SIBLING FILES a
 *  primitive hoisted out of it.
 *
 *  `DataGrid` needs the second half: a `.svelte` file holds exactly ONE
 *  component, so the grid's child cannot share the page's file the way React's
 *  does (see `svelte/walker/data-grid-child.ts`).  Empty for every page without
 *  such a primitive, so the caller can splice unconditionally. */
export interface RenderedSveltePage {
  content: string;
  componentFiles: readonly { path: string; content: string }[];
}

/** Render a page's full `+page.svelte` module around a walked body. */
export function renderSveltePage(
  pageName: string,
  body: ExprIR,
  pack: LoadedPack,
  params: ParamIR[] = [],
  state: StateFieldIR[] = [],
  title: ExprIR | undefined = undefined,
  userComponents: ReadonlyMap<string, readonly ParamIR[]> = new Map(),
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  /** The aggregates the frontend serves, by name. */
  aggregatesByName: AggregateNames = new Set(),
  /** The domain facts the page walk reads; every workflow in it may run. */
  model: WalkerModel = emptyWalkerModel(),
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** Extern frontend function names declared on this ui. */
  externFunctions: ReadonlySet<string> = new Set(),
  /** Page-level `derived name: T = expr` bindings — hoisted as `$derived`
   *  consts before the body. */
  derived: DerivedIR[] = [],
  /** Page-level `requires <expr>` UI authorization gate (D-AUTH-OIDC).  When
   *  set (the frontend has `auth: ui`), the `<script>` binds the verified
   *  session user and the body is wrapped in an `{#if}` that renders a
   *  `<Forbidden/>` fallback when the currentUser-only predicate fails — the
   *  client mirror of the backend 403.  Undefined ⇒ ungated (byte-identical). */
  requires: ExprIR | undefined = undefined,
  /** True when the hosting deployable has `auth: ui` — enables currentUser-only
   *  operation-`requires` gating on `Action(...)` buttons in the body. */
  authUi = false,
  /** Named, typed page event handlers — hoisted as `const <name> = … =>`
   *  arrow consts in `<script>` (Proposal A Stage 1). */
  actions: ActionIR[] = [],
  /** Shared client-side stores declared on the hosting ui (`store Cart { … }`).
   *  Drives the `<script>` store-import + `$derived` field bindings for any
   *  store this page reads / calls (named-actions-and-stores.md §3, Stage 5). */
  stores: readonly StoreIR[] = [],
  /** i18n key prefix — `page.<Name>` (M-T1.11).  Set only when the UI has
   *  extractable strings; undefined → user-visible text renders raw
   *  (byte-identical to pre-i18n).  Threaded into the body walk's last arg,
   *  where the seam turns literal text slots into `{t("<key>", "<default>")}`. */
  i18nPrefix: string | undefined = undefined,
  /** Names of the `extern` user components in scope — imported from their
   *  shims in the extern directory rather than the component directory. */
  externComponents: ReadonlySet<string> = new Set(),
  /** The base path the bundle is served under (`WalkEnv.routeBase`). */
  routeBase: string | undefined = undefined,
): RenderedSveltePage {
  void pageName;
  const paramNames = new Set(params.map((p) => p.name));
  const stateNames = new Set(state.map((s) => s.name));
  const derivedNames = new Set(derived.map((d) => d.name));
  const pageModel = model;
  const pageWorkflows = walkerWorkflowsOf(model);
  const {
    tsx,
    imports,
    usedParams,
    usesNavigate,
    usesTableSort,
    usesTableFilter,
    usesState,
    usesCurrentUser,
    usesRouteId,
    usedUserComponents,
    dataBindings,
    formOfs,
    actionMutations,
    usedExternFunctions,
    usedActions,
    usedStores,
    hoistedComponentFiles,
  } = walkBody(
    body,
    svelteTarget,
    pack,
    paramNames,
    stateNames,
    userComponents,
    apiParams,
    new Map(),
    pageModel,
    pageWorkflows,
    aggregateParamTypes(params, aggregatesByName),
    pageRoutes,
    externFunctions,
    derivedNames,
    authUi,
    i18nPrefix,
    {},
    routeBase,
  );
  // Page `derived` bindings → hoisted `$derived` consts (runes auto-track).
  // A derived reading a state field forces the `$state` declaration even
  // when the body never reads it directly.
  const derivedResult = buildDerivedLines(
    derived,
    pack,
    paramNames,
    stateNames,
    usedStores,
    derivedNames,
  );
  const derivedLines = derivedResult.lines;

  // Named-action handlers → `<script>` arrow consts (Proposal A Stage 1).
  // A handler that mutates state forces the `$state` declaration.  Share the
  // body walk's `usedStores` map so a store referenced ONLY from an action body
  // (`discard() { Cart.clear() }`) still drives the shell's store import + bind.
  const actionResult = buildActionLines(
    actions,
    usedActions ?? new Set(),
    pack,
    paramNames,
    stateNames,
    usedStores,
    // Share the page's api/import sinks + entity lookups so an action body that
    // awaits a remote op (`match await Sales.Order.op()` — async-actions-and-
    // effects.md Stage 2) detects the mutation, hoists `use<Op><Agg>(id)`, and
    // lands the `ApiError` / union-type imports on THIS page.
    {
      imports,
      dataBindings,
      apiParams,
      aggregatesByName,
      model,
      workflowsByName: pageWorkflows,
      pageRoutes,
      usedParams,
      usesNavigate,
      authUi,
    },
    { declared: externFunctions, used: usedExternFunctions ?? new Set() },
  );
  const actionLines = actionResult.lines;
  // Store wiring (Stage 5) — import + `$derived` field bindings.  Computed AFTER
  // action handlers so action-body store use is included in `usedStores`.
  const store = renderStoreWiring(
    usedStores,
    stores,
    new Set([...stateNames, ...paramNames, ...derivedNames]),
  );

  // Title — a plain `$effect`; runes auto-track any param/state the
  // expression reads, so no deps array is derived.
  let titleEffect = "";
  let usesStateForTitle = false;
  if (title !== undefined) {
    // Shares the page's import map + i18n prefix so a translated title lands
    // its `t` import on this file and keys against the catalog entry.
    const titleCtx = dummyCtx(pack, paramNames, stateNames, usedParams, imports, i18nPrefix);
    const titleExpr = localizedPageTitle(title, titleCtx);
    usesStateForTitle = titleCtx.usesState && !usesState;
    titleEffect = `  $effect(() => {\n    document.title = ${titleExpr};\n  });\n`;
  }
  const effectiveUsesState =
    usesState || usesStateForTitle || derivedResult.usesState || actionResult.usesState;

  const form = renderFormOfsWiring(formOfs, pack);
  // An operation-form module is a PACK fragment spliced into THIS file, so any
  // pack-DECLARED chrome it renders binds a `t` this page must import — and the
  // import block is serialized two lines below.  Hence the form wiring runs here.
  if (needsPackChromeT(form.templateScope)) addImportToMap(imports, I18N_MODULE, "t");
  // The forbidden view reads its text through `t` under i18n.
  if (requires && i18nPrefix) addImportToMap(imports, I18N_MODULE, "t");
  addOpModuleImports(imports, pack, formOfs);
  // The <script> block is the SINGLE owner of this file's `Decimal` binding, so
  // the active pack's `field-input-money` declaration is absorbed here instead
  // of being serialized beside it (svelte-check: "Identifier 'Decimal' has
  // already been declared").  See `takeDecimalImport`.
  const packDeclaresDecimal = takeDecimalImport(imports);
  const packImports = renderSvelteImportLines(imports);
  // Interactive-table sort helper — imported only when a sortable `Table`
  // renders on this page (M-T1.1).
  const tableHelperNames = [
    ...(usesTableSort ? ["sortRows"] : []),
    ...(usesTableFilter ? ["filterRows"] : []),
  ];
  const tableSortImport =
    tableHelperNames.length > 0
      ? `  import { ${tableHelperNames.join(", ")} } from "$lib/table-sort";\n`
      : "";
  // The chart component (`Chart`, M-T1.3).  Keyed off the same MARKER
  // the template carries rather than a walker import, so the emitted file and
  // its import cannot dangle apart — the discipline the Flutter and Vue shells
  // already use for `LoomModalHost` / `LoomChart`.
  const chartImport = `${
    tsx.includes("<LoomChart")
      ? `  import LoomChart from "$lib/components/LoomChart.svelte";\n`
      : ""
  }${refLabelImport(tsx)}${localeSwitcherImport(tsx)}`;
  const userComponentImports = [...usedUserComponents]
    .sort()
    .map(
      (name) =>
        `  import ${name} from "${componentImportSpecifier(
          "$lib/components/",
          name,
          externComponents.has(name),
          ".svelte",
        )}";\n`,
    )
    .join("");
  // One named-import line per extern function the body calls — the
  // conformance shim in the extern directory under `src/lib/` (the typed
  // seam; see extern-function-hook-escape-hatch.md §3).
  const externFunctionImports = [...(usedExternFunctions ?? [])]
    .sort()
    .map((name) => `  import { ${name} } from "${externFunctionImportSpecifier("$lib/", name)}";\n`)
    .join("");
  const apiHookImports = renderSvelteApiHookImports(dataBindings);
  const apiHookDecls = svelteTarget
    .renderDataBindings(
      [...dataBindings.values()].map((h) => ({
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
  const actionWiring = renderActionMutations(actionMutations);

  const navigateImport =
    usesNavigate || form.usesNavigate || actionResult.usesNavigate
      ? svelteNavigateImport(routeBase)
      : "";
  // `toast(<msg>)` from an `action` body / an `Action { …, then: … }` slot
  // renders as a bare call, so the page has to import the emitted effect
  // module — without it the symbol is undeclared and `svelte-check` fails
  // (F50, the Svelte twin of react's F3).
  const toastImport = usesToastEffect(body, actions, externFunctions)
    ? SVELTE_LIB_TOAST_EFFECT_IMPORT
    : "";
  // Route params to bind: the declared/used ones plus the magic route `id`
  // (`byId(id)`) when the body — OR an awaited-op action handler (Stage 2, whose
  // `use<Op><Agg>(id)` hook binds off the route id) — referenced it.
  const routeParamNames = new Set(usedParams);
  if (usesRouteId || actionResult.usesRouteId) routeParamNames.add("id");
  const pageStateImport = routeParamNames.size > 0 ? `  import { page } from "$app/state";\n` : "";
  // Used route params derive from the reactive `page.params` — bare
  // refs in the walked body (`{id}`) resolve against these locals.
  const paramLines = [...routeParamNames]
    .sort()
    .map((n) => `  const ${n} = $derived(page.params.${n} ?? "");\n`)
    .join("");
  const stateLines = effectiveUsesState
    ? state.map((f) => `  ${renderRunesState(f, pack)}\n`).join("")
    : "";
  // A money-typed `state {}` field renders as `$state<Decimal>(new
  // Decimal("0"))` — pull decimal.js into the <script> (the dep rides
  // the deployable's money-usage flag in package.json).
  const decimalImport =
    (effectiveUsesState && state.some((f) => typeUsesMoney(f.type))) || packDeclaresDecimal
      ? `  import Decimal from "decimal.js";\n`
      : "";

  const templateScope = form.templateScope === "" ? "" : `\n${form.templateScope}`;
  // Page-level `requires` UI gate: bind the verified session user in `<script>`
  // and wrap the body markup in an `{#if}` that renders `<Forbidden/>` when the
  // currentUser-only predicate fails (Svelte has no early-return in markup, so
  // the guard is a template conditional, not a control-flow return).
  const gate = renderSveltePageGate(requires, usesCurrentUser, i18nPrefix !== undefined);
  const markup = gate.guardOpen
    ? `${gate.guardOpen}\n${indentJsx(tsx, "  ")}\n${gate.guardClose}`
    : indentJsx(tsx, "");
  return {
    content: withDecimalImport(
      `<!-- Auto-generated.  Do not edit by hand. -->
<script lang="ts">
${gate.import}${navigateImport}${pageStateImport}${decimalImport}${packImports}${tableSortImport}${chartImport}${apiHookImports}${store.imports}${actionWiring.imports}${toastImport}${userComponentImports}${externFunctionImports}${paramLines}${stateLines}${apiHookDecls}${store.decls}${actionWiring.decls}${form.decls}${derivedLines}${actionLines}${gate.binding}${titleEffect}</script>

${markup}
${templateScope}`,
      decimalImport !== "",
    ),
    componentFiles: hoistedComponentFiles ?? [],
  };
}

/** Render the page's `requires` UI gate fragments: the `useSession` import, the
 *  `<script>` user binding, and the `{#if}` markup wrapper.  All empty when the
 *  page is ungated. */
function renderSveltePageGate(
  requires: ExprIR | undefined,
  usesCurrentUser: boolean,
  i18n: boolean,
): {
  import: string;
  binding: string;
  guardOpen: string;
  guardClose: string;
} {
  // The session-user binding + `useSession` import are needed when the page
  // has a `requires` gate OR the body has a currentUser-gated action button
  // (`usesCurrentUser`).  The `{#if}` Forbidden wrap is page-`requires`-only.
  if (!requires && !usesCurrentUser) {
    return { import: "", binding: "", guardOpen: "", guardClose: "" };
  }
  const text = forbiddenTexts(i18n, (call) => `{${call}}`);
  return {
    import: `  import { useSession } from "$lib/auth/AuthGate.svelte";\n`,
    // Dynamic OIDC/JWT claims → loose type so chained access / membership stays
    // svelte-check-clean under the generated project's strict config.
    binding: `  const currentUser = useSession().user as Record<string, any>;\n`,
    guardOpen: requires
      ? `{#if !(${renderGateExpr(requires, "currentUser")})}
  <div style="padding:24px"><h2>${text.title}</h2><p>${text.body}</p></div>
{:else}`
      : "",
    guardClose: requires ? `{/if}` : "",
  };
}

/** Render the `<script>` store wiring for a page/component
 *  (named-actions-and-stores.md §3, Stage 5).  For every store member the body
 *  used, import it from the store's `.svelte.ts` module and — for FIELD reads —
 *  bind a local named after the field via `$derived` so the reactive read
 *  survives (the walker emits the body ref as the bare field name).  ACTION
 *  calls need only the import; the body invokes the bare imported name.
 *
 *  The store object singleton (`cart`) is imported when any field is read so
 *  `$derived(cart.lines)` resolves; individual action functions are imported by
 *  name.  Distinguishing fields from actions needs the store definitions, hence
 *  the `stores` lookup. */
function renderStoreWiring(
  usedStores: Map<string, Set<string>> | undefined,
  stores: readonly StoreIR[],
  /** Page-level binding names (state / params / derived).  A store member whose
   *  name collides binds/imports a store-qualified local (`cartLines`) so it
   *  doesn't duplicate the page declaration — matching `storeLocalFor` in
   *  walker-core.  An aliased action imports `{ clear as cartClear }`. */
  reserved: ReadonlySet<string> = new Set(),
): { imports: string; decls: string } {
  if (!usedStores || usedStores.size === 0) return { imports: "", decls: "" };
  const storesByName = new Map(stores.map((s) => [s.name, s]));
  const importLines: string[] = [];
  const declLines: string[] = [];
  for (const storeName of [...usedStores.keys()].sort()) {
    const store = storesByName.get(storeName);
    const fieldNames = new Set((store?.state ?? []).map((f) => f.name));
    const storeVar = storeVarName(storeName);
    const used = [...usedStores.get(storeName)!].sort();
    const usedFields = used.filter((m) => fieldNames.has(m));
    const usedActions = used.filter((m) => !fieldNames.has(m));
    // Named imports: the store-object singleton (only when a field is read) +
    // each used action function.  An action whose name collides with a page
    // binding imports aliased (`clear as cartClear`) so the body's bound-local
    // call resolves.  Deduped + sorted for stable output.
    const actionImports = usedActions.map((a) => {
      const local = storeMemberLocal(storeName, a, reserved);
      return local === a ? a : `${a} as ${local}`;
    });
    const named = [...(usedFields.length > 0 ? [storeVar] : []), ...actionImports].sort();
    importLines.push(`  import { ${named.join(", ")} } from "${storeImportSpecifier(storeName)}";`);
    // Field reads → reactive `$derived` binding named after the field (the body
    // references the bare local, store-qualified on collision).
    for (const field of usedFields) {
      const local = storeMemberLocal(storeName, field, reserved);
      declLines.push(`  const ${local} = $derived(${storeVar}.${field});`);
    }
  }
  return {
    imports: importLines.length > 0 ? `${importLines.join("\n")}\n` : "",
    decls: declLines.length > 0 ? `${declLines.join("\n")}\n` : "",
  };
}

/** Render one ComponentIR as `src/lib/components/<Name>.svelte`:
 *  typed `$props()` destructure, runes state, body walked through
 *  the shared machinery. */
export function renderSvelteComponentFile(
  name: string,
  params: ParamIR[],
  state: StateFieldIR[],
  body: ExprIR,
  pack: LoadedPack,
  userComponents: ReadonlyMap<string, readonly ParamIR[]>,
  /** UI api parameters — the SAME list the page shell threads.  A component
   *  body reads (`QueryView { of: Sales.Order.all }`) exactly as a page body
   *  does, so the handle (`Sales`) has to resolve here too; handed an empty
   *  list the walk emitted `{#if /* unresolved: Sales *​/ undefined.Order.all
   *  .isLoading}` — uncompilable under `svelte-check`.  The hook imports and
   *  `$derived` declarations below were already wired; only the input was
   *  missing. */
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  /** The aggregates the frontend serves, by name. */
  aggregatesByName: AggregateNames = new Set(),
  /** The domain facts the component walk reads. */
  model: WalkerModel = emptyWalkerModel(),
  /** Declared value objects, for a `valueobject`-typed prop — spelled
   *  structurally from its fields by the shared prop layer. */
  propValueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** Extern frontend function names declared on this ui. */
  externFunctions: ReadonlySet<string> = new Set(),
  /** Component-level `derived` bindings — hoisted as `$derived` consts. */
  derived: DerivedIR[] = [],
  /** True when the hosting deployable has `auth: ui` — enables currentUser-only
   *  operation-`requires` gating on `Action(...)` buttons (a component is the
   *  canonical Action host).  Binding-only: components carry no page gate. */
  authUi = false,
  /** Named, typed component event handlers (Proposal A Stage 1). */
  actions: ActionIR[] = [],
  /** Shared client-side stores declared on the hosting ui — drives the
   *  `<script>` store-import + `$derived` field bindings (Stage 5). */
  stores: readonly StoreIR[] = [],
  /** i18n key prefix — `component.<Name>` (M-T1.11).  Set only when the UI has
   *  extractable strings; undefined → user-visible text renders raw
   *  (byte-identical to pre-i18n). */
  i18nPrefix: string | undefined = undefined,
  /** Names of the `extern` user components in scope — imported from their
   *  shims in the extern directory rather than the component directory. */
  externComponents: ReadonlySet<string> = new Set(),
  /** The base path the bundle is served under (`WalkEnv.routeBase`). */
  routeBase: string | undefined = undefined,
): string {
  void name;
  const paramNames = new Set(params.map((p) => p.name));
  const stateNames = new Set(state.map((s) => s.name));
  const derivedNames = new Set(derived.map((d) => d.name));
  const {
    tsx,
    imports,
    usesState,
    usesTableSort,
    usesTableFilter,
    usesNavigate,
    usesCurrentUser,
    usedUserComponents,
    usesChildren,
    dataBindings,
    actionMutations,
    formOfs,
    usedExternFunctions,
    usedActions,
    usedStores,
  } = walkBody(
    body,
    svelteTarget,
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
    {},
    routeBase,
  );
  // currentUser binding for any gated `Action(...)` button in the body (the
  // action-level mirror of the page gate; binding-only — components have no
  // page `requires`).
  const gate = renderSveltePageGate(undefined, usesCurrentUser, false);
  // Component `derived` bindings → hoisted `$derived` consts.  A derived
  // reading a state field forces the `$state` declaration.
  const derivedResult = buildDerivedLines(
    derived,
    pack,
    paramNames,
    stateNames,
    usedStores,
    derivedNames,
  );
  const derivedLines = derivedResult.lines;
  // Named-action handlers → `<script>` arrow consts (Proposal A Stage 1).
  // Share `usedStores` so an action-body store call is recorded for the shell.
  const actionResult = buildActionLines(
    actions,
    usedActions ?? new Set(),
    pack,
    paramNames,
    stateNames,
    usedStores,
    undefined,
    { declared: externFunctions, used: usedExternFunctions ?? new Set() },
  );
  const actionLines = actionResult.lines;
  // Store wiring (Stage 5) — after action handlers so action-body store use is
  // included.
  const store = renderStoreWiring(
    usedStores,
    stores,
    new Set([...stateNames, ...paramNames, ...derivedNames]),
  );
  const actionWiring = renderActionMutations(actionMutations);
  const form = renderFormOfsWiring(formOfs, pack);
  addOpModuleImports(imports, pack, formOfs);
  // See the page renderer above.
  if (needsPackChromeT(form.templateScope)) addImportToMap(imports, I18N_MODULE, "t");
  // Component twin of the page drain above — see `takeDecimalImport`.
  const packDeclaresDecimal = takeDecimalImport(imports);
  const packImports = renderSvelteImportLines(imports);
  const tableHelperNames = [
    ...(usesTableSort ? ["sortRows"] : []),
    ...(usesTableFilter ? ["filterRows"] : []),
  ];
  const tableSortImport =
    tableHelperNames.length > 0
      ? `  import { ${tableHelperNames.join(", ")} } from "$lib/table-sort";\n`
      : "";
  const apiHookImports = renderSvelteApiHookImports(dataBindings);
  const apiHookDecls = svelteTarget
    .renderDataBindings(
      [...dataBindings.values()].map((h) => ({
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
  const navigateImport = usesNavigate || form.usesNavigate ? svelteNavigateImport(routeBase) : "";
  // Component twin of the page shell's toast import (F50).
  const toastImport = usesToastEffect(body, actions, externFunctions)
    ? SVELTE_LIB_TOAST_EFFECT_IMPORT
    : "";
  // Same marker-keyed chart import as the page shell above — a ui-scoped
  // component can host a `Chart` too.
  const chartImport = `${
    tsx.includes("<LoomChart")
      ? `  import LoomChart from "$lib/components/LoomChart.svelte";\n`
      : ""
  }${refLabelImport(tsx)}${localeSwitcherImport(tsx)}`;
  const userComponentImports = [...usedUserComponents]
    .sort()
    .map(
      (n) =>
        `  import ${n} from "${componentImportSpecifier("./", n, externComponents.has(n), ".svelte")}";\n`,
    )
    .join("");
  const externFunctionImports = [...(usedExternFunctions ?? [])]
    .sort()
    .map((n) => `  import { ${n} } from "${externFunctionImportSpecifier("$lib/", n)}";\n`)
    .join("");
  // Snippet type for slot params + children — Svelte 5's analog of
  // ReactNode props.
  const dtoImports = new Map<string, string>();
  const propType = (p: ParamIR): string => {
    if (p.type.kind === "entity" && aggregatesByName.has(p.type.name)) {
      dtoImports.set(`${p.type.name}Response`, `$lib/api/${lowerFirst(p.type.name)}`);
      return `${p.type.name}Response`;
    }
    if (isSlotShape(p.type)) return "Snippet";
    return typeRefAsTsString(p, dtoImports, propValueObjects);
  };
  const propEntries = params.map((p) => {
    const optional = p.type.kind === "optional" && p.type.inner.kind === "slot";
    return { name: p.name, optional, type: propType(p) };
  });
  if (usesChildren) propEntries.push({ name: "children", optional: true, type: "Snippet" });
  const needsSnippet = propEntries.some((e) => e.type === "Snippet");
  const snippetImport = needsSnippet ? `  import type { Snippet } from "svelte";\n` : "";
  // `Decimal` is bound once per `<script>` by a DEFAULT import; a money PROP is
  // only a type annotation, so `decimalImportFor`'s body scan cannot see it and
  // the sentinel is the signal.  Drain it here or it serializes as a garbage
  // `import type { … }` line.
  const moneyProp = takeMoneyPropImport(dtoImports);
  const dtoImportLines =
    (moneyProp ? `  import type Decimal from "decimal.js";\n` : "") +
    [...dtoImports.entries()]
      .map(([type, mod]) => `  import type { ${type} } from "${mod}";\n`)
      .join("");
  const propsDestructure =
    propEntries.length > 0
      ? `  let { ${propEntries.map((e) => e.name).join(", ")} }: { ${propEntries
          .map((e) => `${e.name}${e.optional ? "?" : ""}: ${e.type}`)
          .join("; ")} } = $props();\n`
      : "";
  // Slot-typed params render through `{@render}` — bare `{name}`
  // refs to a Snippet would print the function.  The walker emits
  // bare `{name}` for param refs; rewrite the slot-param ones.
  let markup = tsx;
  for (const p of params) {
    if (!isSlotShape(p.type)) continue;
    markup = markup.split(`{${p.name}}`).join(`{@render ${p.name}?.()}`);
  }
  const effectiveUsesState = usesState || derivedResult.usesState || actionResult.usesState;
  const stateLines = effectiveUsesState
    ? state.map((f) => `  ${renderRunesState(f, pack)}\n`).join("")
    : "";
  const decimalImport =
    (effectiveUsesState && state.some((f) => typeUsesMoney(f.type))) || packDeclaresDecimal
      ? `  import Decimal from "decimal.js";\n`
      : "";
  const templateScope = form.templateScope === "" ? "" : `\n${form.templateScope}`;
  return withDecimalImport(
    `<!-- Auto-generated.  Do not edit by hand. -->
<script lang="ts">
${gate.import}${snippetImport}${navigateImport}${decimalImport}${packImports}${tableSortImport}${chartImport}${apiHookImports}${dtoImportLines}${store.imports}${actionWiring.imports}${toastImport}${userComponentImports}${externFunctionImports}${propsDestructure}${gate.binding}${stateLines}${apiHookDecls}${store.decls}${actionWiring.decls}${form.decls}${derivedLines}${actionLines}</script>

${indentJsx(markup, "")}
${templateScope}`,
    decimalImport !== "",
  );
}

function isSlotShape(t: ParamIR["type"]): boolean {
  return t.kind === "slot" || (t.kind === "optional" && t.inner.kind === "slot");
}

function actionShape(t: ParamIR["type"]): Extract<ParamIR["type"], { kind: "action" }> | undefined {
  if (t.kind === "action") return t;
  if (t.kind === "optional" && t.inner.kind === "action") return t.inner;
  return undefined;
}

/** Machine-owned typed props for an `extern` component, beside its shim
 *  (`externComponentPropsPath`) — the SvelteKit sibling of
 *  react's `renderExternComponentProps`.  Each declared param becomes a
 *  typed field by the same wire rules the walked component uses: an
 *  aggregate-typed param gets the wire DTO (`<Agg>Response`, imported
 *  from `$lib/api/<agg>`), `slot` / `slot?` map to Svelte 5's `Snippet`,
 *  an `action` param maps to a void callback (Tier 2), everything else
 *  falls back to the route-param shape.  The hand-written `.svelte`
 *  module imports this type to check its `$props()`. */
export function renderSvelteExternComponentProps(
  name: string,
  params: ParamIR[],
  aggregatesByName: AggregateNames = new Set(),
  /** Declared value objects by name.  A `valueobject`-typed prop is spelled
   *  structurally from its fields. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  const dtoImports = new Map<string, string>();
  const wireType = (t: ParamIR["type"]): string => {
    if (t.kind === "entity" && aggregatesByName.has(t.name)) {
      dtoImports.set(`${t.name}Response`, `$lib/api/${lowerFirst(t.name)}`);
      return `${t.name}Response`;
    }
    if (t.kind === "array") return `${wireType(t.element)}[]`;
    return "string";
  };
  const propType = (p: ParamIR): string => {
    if (p.type.kind === "entity" || (p.type.kind === "array" && p.type.element.kind === "entity")) {
      return wireType(p.type);
    }
    if (isSlotShape(p.type)) return "Snippet";
    const action = actionShape(p.type);
    if (action) return action.arg ? `(arg: ${wireType(action.arg)}) => void` : "() => void";
    return typeRefAsTsString(p, dtoImports, valueObjects);
  };
  const propLines = params.map((p) => {
    const optional =
      p.type.kind === "optional" &&
      (p.type.inner.kind === "slot" || p.type.inner.kind === "action");
    return `  ${p.name}${optional ? "?:" : ":"} ${propType(p)};`;
  });
  const needsSnippet = params.some((p) => isSlotShape(p.type));
  const snippetImport = needsSnippet ? `import type { Snippet } from "svelte";\n` : "";
  const dtoImportLines =
    (takeMoneyPropImport(dtoImports) ? `import type Decimal from "decimal.js";\n` : "") +
    [...dtoImports.entries()]
      .map(
        ([type, mod]) => `import type { ${type} } from "${rebaseIntoExternComponentDir(mod)}";\n`,
      )
      .join("");
  const body =
    propLines.length > 0
      ? `export interface ${name}Props {\n${propLines.join("\n")}\n}\n`
      : `export type ${name}Props = Record<string, never>;\n`;
  return `// AUTO-GENERATED by Loom — typed props for the extern component '${name}'.
// Do not edit; overwritten on every generate.  Import this type from your
// hand-written .svelte module (declared via \`component ${name}(...) extern from\`).
${snippetImport}${dtoImportLines}\n${body}`;
}

/** Machine-owned re-export wrapper for an `extern` component, in the
 *  extern directory (`externComponentShimPath`).  Call sites import the
 *  wrapper; it forwards its typed `$props()` to the hand-written module at
 *  the `from` path (src-relative).  Loom owns this wrapper +
 *  `<Name>.props.ts`; the user owns the target module — a missing target or
 *  a props mismatch fails `svelte-check`, the fail-fast (react's contract,
 *  SvelteKit shape). */
export function renderSvelteExternComponentShim(name: string, externPath: string): string {
  const user = externComponentUserSpecifier("svelte", externPath);
  const props = externComponentPropsSpecifier(name);
  return `<!-- AUTO-GENERATED extern component shim.  Forwards to the hand-written
     module declared via \`component ${name}(...) extern from "${externPath}"\`.
     Loom owns this wrapper + '${props}'; you own '${user}'. -->
<script lang="ts">
  import Impl from "${user}";
  import type { ${name}Props } from "${props}";

  const props: ${name}Props = $props();
</script>

<Impl {...props} />
`;
}

/** `let name = $state<T>(init);` — one per state field. */
function renderRunesState(field: StateFieldIR, pack: LoadedPack): string {
  const tsType = stateTypeAsTsString(field.type);
  const init = coerceMoneyStateInit(
    field.type,
    field.init !== undefined
      ? renderInitExpr(field.init, pack)
      : svelteTarget.defaultInitFor(field.type),
  );
  return `let ${field.name} = $state<${tsType}>(${init});`;
}

/** Render a state-field initializer with an empty walker context —
 *  initializers can't reference state or params. */
function renderInitExpr(expr: ExprIR, pack: LoadedPack): string {
  return emitExpr(expr, dummyCtx(pack, new Set(), new Set(), new Set()));
}

function dummyCtx(
  pack: LoadedPack,
  paramNames: ReadonlySet<string>,
  stateNames: ReadonlySet<string>,
  usedParams: Set<string>,
  imports: ImportMap = new Map(),
  i18nPrefix?: string,
): WalkContext {
  return {
    target: svelteTarget,
    imports,
    i18nPrefix,
    pack,
    paramNames,
    usedParams,
    usesNavigate: false,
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

/** Build the `<script>` hoist lines for a page/component's
 *  `derived name: T = expr` bindings — each lands as a
 *  `const <name> = $derived(<expr>);`.  Svelte 5's `$derived` rune takes
 *  the expression DIRECTLY (not a thunk) and auto-tracks its `$state` /
 *  `$props` dependencies, so no deps array is derived.  Bindings emit in
 *  declaration order, accumulating `seenDerived` so a later derived can
 *  reference an earlier one (resolved as a bare ref via `derivedNames`).
 *  Runes reads are bare names everywhere, so no `.value` re-pointing is
 *  needed (unlike Vue/React). */
function buildDerivedLines(
  derived: readonly DerivedIR[],
  pack: LoadedPack,
  paramNames: ReadonlySet<string>,
  stateNames: ReadonlySet<string>,
  /** Shared BY REFERENCE with the body walk so a derived whose initialiser is
   *  the ONLY reader of a store field (`derived itemCount: int = Cart.count`)
   *  still records the use — `renderStoreWiring` runs after this and declares
   *  one `$derived(<store>.<field>)` local per recorded member.  Without it
   *  `recordStoreUse` no-opped into a throwaway context and the page emitted
   *  `const itemCount = $derived(count);` against an unbound `count` (F50, the
   *  Svelte twin of react's F9). */
  usedStores?: Map<string, Set<string>>,
  /** The page/component's FULL derived-name set.  `renderStoreWiring` reserves
   *  it when it names a store member's local, so a context scoped to the
   *  derived seen so far would disagree with it for a member whose name
   *  matches the current or a later derived — `derived count: int = Cart.count`
   *  emitted `const count = $derived(count);` beside a `cartCount` binding. */
  allDerivedNames: ReadonlySet<string> = new Set(),
): { lines: string; usesState: boolean } {
  const seenDerived = new Set<string>();
  let lines = "";
  let usesState = false;
  for (const d of derived) {
    const dctx = dummyCtx(pack, paramNames, stateNames, new Set());
    if (usedStores) dctx.usedStores = usedStores;
    dctx.derivedNames = new Set([
      ...seenDerived,
      ...collidingDerivedNames(d.expr, allDerivedNames, seenDerived),
    ]);
    const exprStr = emitExpr(d.expr, dctx);
    if (dctx.usesState) usesState = true;
    lines += `  const ${d.name} = $derived(${exprStr});\n`;
    seenDerived.add(d.name);
  }
  return { lines, usesState };
}

/** Build the `<script>` named-action handlers for a page/component
 *  (named-actions-and-stores.md, Proposal A Stage 1).  Svelte 5 `$state`
 *  reads/writes are bare names everywhere (no `.value` deref), so the shared
 *  `renderActionHandlers` default (`const <name> = (<p>?) => { … }`) is
 *  already correct — only referenced actions emit. */
/** Shared page-level sinks + lookups an action-handler walk must see so an
 *  awaited remote effect (`match await Sales.Order.op()` — async-actions-and-
 *  effects.md Stage 2) in an action body resolves + hoists into the SAME shell
 *  as the main body walk: the api-param handles (`apiParamNames`) let
 *  `tryDetectApiHook` recognise the mutation, and sharing `imports` +
 *  `dataBindings` by reference lands the `ApiError` / union-type imports and the
 *  hoisted `use<Op><Agg>(id)` on the page (not a throwaway ctx). */
interface ActionWalkShared {
  imports: ImportMap;
  dataBindings: Map<string, DataBinding>;
  apiParams: ReadonlyArray<UiApiParamIR>;
  aggregatesByName: AggregateNames;
  model: WalkerModel;
  workflowsByName: ReadonlyMap<string, WalkerWorkflow>;
  pageRoutes: ReadonlyMap<string, string>;
  usedParams: Set<string>;
  usesNavigate: boolean;
  authUi: boolean;
}

function buildActionLines(
  actions: readonly ActionIR[],
  used: ReadonlySet<string>,
  pack: LoadedPack,
  paramNames: ReadonlySet<string>,
  stateNames: ReadonlySet<string>,
  /** Shared by reference from the page/component body walk so a store call in an
   *  action body (`discard() { Cart.clear() }`) is recorded for the shell's
   *  store wiring (Stage 5). */
  usedStores?: Map<string, Set<string>>,
  /** When present, the action walk shares the page's api/import sinks + entity
   *  lookups so an awaited op (Stage 2) hoists into the same shell.  Omitted for
   *  components (no api handles to await against). */
  shared?: ActionWalkShared,
  /** The ui's `extern` frontend function names, plus the shell's used-set
   *  shared BY REFERENCE — an extern called ONLY from an action body
   *  (`action save() { track("saved") }`) never reached the body walk, so the
   *  shell emitted the call with no `import { track } from "$lib/track"` beside
   *  it: TS2304, the same shape as F50's bare `toast(...)`. */
  externs?: { declared: ReadonlySet<string>; used: Set<string> },
): { lines: string; usesState: boolean; usesRouteId: boolean; usesNavigate: boolean } {
  const ctx = dummyCtx(pack, paramNames, stateNames, shared?.usedParams ?? new Set());
  if (usedStores) ctx.usedStores = usedStores;
  if (externs) {
    ctx.externFunctions = externs.declared;
    ctx.usedExternFunctions = externs.used;
  }
  if (shared) {
    ctx.imports = shared.imports;
    ctx.dataBindings = shared.dataBindings;
    ctx.apiParamNames = new Map(shared.apiParams.map((p) => [p.name, p.apiName]));
    ctx.aggregatesByName = walkerAggregatesOf(shared.model);
    ctx.model = shared.model;
    ctx.workflowsByName = shared.workflowsByName;
    ctx.pageRoutes = shared.pageRoutes;
    ctx.authUi = shared.authUi;
    ctx.usesNavigate = shared.usesNavigate;
  }
  const handlers = renderActionHandlers(actions, used, ctx);
  const lines = handlers
    ? `${handlers
        .split("\n")
        .map((l) => `  ${l}`)
        .join("\n")}\n`
    : "";
  return {
    lines,
    usesState: ctx.usesState,
    usesRouteId: ctx.usesRouteId,
    usesNavigate: ctx.usesNavigate,
  };
}

function stateTypeAsTsString(type: TypeIR): string {
  if (type.kind === "primitive") {
    switch (type.name) {
      case "int":
      case "long":
      case "decimal":
        return "number";
      case "money":
        return "Decimal";
      case "bool":
        return "boolean";
      case "string":
      case "date":
      case "datetime":
      case "guid":
        return "string";
    }
  }
  if (type.kind === "id" || type.kind === "enum") return "string";
  if (type.kind === "optional") {
    // `| null` too: an optional cell initialised `= null` (the absent value a
    // `.ddd` author writes) holds `null`, not `undefined`.
    return `${stateTypeAsTsString(type.inner)} | null | undefined`;
  }
  // `string[]` / `int[]` state — see the React page-shell twin.  `any` here
  // also defeats `svelte-check --fail-on-warnings`, the generated-svelte-build
  // gate, on every use of the field.
  if (type.kind === "array") return `${stateTypeAsTsString(type.element)}[]`;
  return "any";
}

function typeRefAsTsString(
  p: ParamIR,
  /** Import sink — a `money` prop types as `Decimal` and asks for decimal.js
   *  through it (by sentinel; see `MONEY_IMPORT_SENTINEL`).  Optional so the
   *  route-param callers, which carry no import block of their own, keep
   *  calling with no sink at all. */
  dtoImports: Map<string, string> = new Map(),
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  // Delegates to the shared component-prop mapping (`_frontend/
  // component-prop-type.ts`) — React, Vue and Svelte emit the same language,
  // so they must agree on what `component Badge(level: int)` types as.  This
  // was a partial copy (top-level primitives only); the shared version also
  // handles `id` / `enum` / arrays / optionals.  Aggregate params never reach
  // here (the caller resolves those to their wire DTO first), so an empty
  // aggregate map and a throwaway import sink are correct.
  return paramPropTsType(p, new Map(), dtoImports, valueObjects);
}

/** Ensure the Svelte file imports decimal.js when anything in it names the
 *  `Decimal` binding.
 *
 *  Decided by scanning the ASSEMBLED file rather than the walk result: a
 *  `Decimal` can enter from a money `state {}` field (the narrow `already`
 *  trigger), a body cast to money (`jsExprLeaves.exprConvert` → `new
 *  Decimal(…)`), or the shared intrinsic table
 *  (`Decimal.min`/`max`/`ROUND_HALF_EVEN`).  Scanning the finished artifact
 *  cannot miss one, and cannot drift as those tables change.
 *
 *  Svelte markup reads module-scoped `<script>` bindings directly, so the
 *  import alone suffices — unlike Angular, whose template resolves against the
 *  component instance and needs the binding hoisted onto the class. */
function withDecimalImport(file: string, already: boolean): string {
  if (already || !usesDecimalBinding(file)) return file;
  return file.replace(
    '<script lang="ts">\n',
    '<script lang="ts">\n  import Decimal from "decimal.js";\n',
  );
}
