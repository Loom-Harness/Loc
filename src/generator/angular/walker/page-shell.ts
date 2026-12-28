import type {
  ActionIR,
  DerivedIR,
  PageIR,
  ParamIR,
  StateFieldIR,
  TypeIR,
  UiApiParamIR,
} from "../../../ir/types/loom-ir.js";
import { type PageNameCtx, pageEmitName } from "../../../ir/util/page-kind.js";
import { upperFirst } from "../../../util/naming.js";
import { coerceMoneyStateInit, usesDecimalBinding } from "../../_expr/js-intrinsics.js";
import { forbiddenTexts } from "../../_frontend/auth-ui.js";
import { type PropValueObject, takeMoneyPropImport } from "../../_frontend/component-prop-type.js";
import {
  componentImportSpecifier,
  externFunctionImportSpecifier,
} from "../../_frontend/extern-shim.js";
import { unwrapOpt } from "../../_frontend/form-helpers.js";
import { FORMAT_CALL_HELPERS } from "../../_frontend/format-helpers.js";
import { renderGateExpr } from "../../_frontend/gate-expr.js";
import { usesToastEffect } from "../../_frontend/toast-effect.js";
import type { LoadedPack } from "../../_packs/loader.js";
import { localizedPageTitle } from "../../_walker/i18n-emit.js";
import { addImportToMap } from "../../_walker/name-from.js";
import { I18N_MODULE } from "../../_walker/render-primitive.js";
import {
  closeUsedActions,
  emitExpr,
  emitStmt,
  extendLambdaParams,
  type WalkContext,
  type WalkResult,
} from "../../_walker/walker-core.js";
import {
  emptyWalkerModel,
  type WalkerModel,
  walkerAggregatesOf,
  walkerWorkflowsOf,
} from "../../_walker/walker-model.js";
import { ANGULAR_APPS_CLASS } from "../apps.js";
import { angularWireType } from "../extern-components.js";
import {
  type AngularFieldArraySpec,
  type AngularFieldGroupSpec,
  type AngularFormControlSpec,
  fieldArrayControlDecl,
  fieldArrayMembers,
  fieldGroupControlDecl,
  fileUploadMethodLines,
  groupArrayMembers,
  listInputMethodLines,
  optionalGroupNames,
} from "../form-fields.js";
import { formTextPlan, submitInputExpr } from "../form-prefill.js";
import { ANGULAR_LOCALE_SWITCHER_CLASS } from "../locale-switcher.js";
import { ANGULAR_REF_LABEL_CLASS } from "../ref-label-runtime.js";
import { storeClassName, storeFileSlug } from "../store-builder.js";
import { angularTarget } from "./angular-target.js";
import { angularSink } from "./sink.js";

/** The `new FormGroup({ … })` control body for a form spec — flat
 *  `FormControl`s, any `FormArray` declarations for dynamic-row fields, and any
 *  nested `FormGroup` declarations for value-object fields. */
function formGroupBody(form: {
  controls: AngularFormControlSpec[];
  fieldArrays?: AngularFieldArraySpec[];
  fieldGroups?: AngularFieldGroupSpec[];
}): string {
  const flat = form.controls.map((c) => {
    // A nullable typed control (e.g. a File field's `FileRef | null`) emits with
    // an explicit generic and no `nonNullable`; such fields carry no
    // wire-translatable invariant, so no validators option applies.
    if (c.tsType) return `${c.name}: new FormControl<${c.tsType}>(${c.init})`;
    // An array-valued control keeps `nonNullable` but pins its generic — a bare
    // `new FormControl([], { nonNullable: true })` infers `FormControl<never[]>`,
    // which satisfies the DTO only by accident.
    if (c.nonNullableTsType) {
      return `${c.name}: new FormControl<${c.nonNullableTsType}>(${c.init}, { nonNullable: true })`;
    }
    // A field carrying wire-translatable invariants gets a `validators: [ … ]`
    // option (the Angular twin of the other frontends' zod native chain);
    // fields without one stay byte-identical to the validator-free form.
    const opts =
      c.validators && c.validators.length > 0
        ? `{ nonNullable: true, validators: [${c.validators.join(", ")}] }`
        : "{ nonNullable: true }";
    return `${c.name}: new FormControl(${c.init}, ${opts})`;
  });
  const arrays = (form.fieldArrays ?? []).map((fa) => fieldArrayControlDecl(fa));
  const groups = (form.fieldGroups ?? []).map((fg) => fieldGroupControlDecl(fg));
  return [...flat, ...arrays, ...groups].join(", ");
}

/** The invalid-submit guard for a form's submit handler.  A form carrying
 *  field validators additionally `markAllAsTouched()` so every failing field
 *  reveals its inline error on a blocked submit (the field errors render only
 *  once `touched`); a validator-free form keeps the bare early-return so its
 *  handler stays byte-identical. */
function invalidGuard(form: {
  formVar: string;
  controls: AngularFormControlSpec[];
  fieldArrays?: AngularFieldArraySpec[];
  fieldGroups?: AngularFieldGroupSpec[];
}): string {
  const hasValidators =
    form.controls.some((c) => c.validators && c.validators.length > 0) ||
    formTextPlan([], form.fieldGroups ?? [], form.fieldArrays ?? []) !== undefined;
  const clear = `    this.${form.formVar}Failure.set(null);`;
  return hasValidators
    ? `${clear}\n    if (this.${form.formVar}.invalid) { this.${form.formVar}.markAllAsTouched(); return; }`
    : `${clear}\n    if (this.${form.formVar}.invalid) return;`;
}

/** A form submit's mutate-then-follow-up lines, wrapped so a rejection lands on
 *  the form: `placeServerErrors` (`src/lib/server-errors.ts`) puts each 422
 *  `errors[]` entry on the control its pointer names and answers the one
 *  message everything else becomes, which the form's `<formVar>Failure` signal
 *  holds and its markup renders.  Nothing is rethrown to the app-level error
 *  handler.  The follow-up (navigate / close) runs only on success. */
function submitBody(formVar: string, lines: readonly string[]): string[] {
  return [
    "    try {",
    ...lines.map((l) => `  ${l}`),
    "    } catch (e) {",
    `      this.${formVar}Failure.set(placeServerErrors(e, this.${formVar}));`,
    "    }",
  ];
}

/** The member lines a form contributes besides its `FormGroup`: the signal
 *  holding its failure message (`failureMarkup`) and the getter + add/remove
 *  lines of its dynamic-row fields, including the arrays nested in its
 *  value-object groups. */
function formArrayMemberLines(
  formVar: string,
  form: {
    fieldArrays?: AngularFieldArraySpec[];
    fieldGroups?: AngularFieldGroupSpec[];
  },
): string[] {
  return [
    `  readonly ${formVar}Failure = signal<string | null>(null);`,
    ...(form.fieldArrays ?? []).flatMap((fa) => fieldArrayMembers(formVar, fa)),
    ...(form.fieldGroups ?? []).flatMap(groupArrayMembers),
  ];
}

// ---------------------------------------------------------------------------
// Angular page shell — assembles a generated standalone component around a
// walked page body (angular-frontend-plan.md).
//
// Batch 1 scope: static content + signal state + router navigation.  The
// walked markup lands in the component's inline `template`; `state` fields
// become `signal()`s (read `name()` / write `name.set()` per angularTarget),
// and `Button(to:)`-style navigation injects `Router`.  Per-aggregate
// @Injectable api services + Reactive Forms (api-hook / form results) land
// in the following batches — pages that need them are stubbed for now.
// ---------------------------------------------------------------------------

/** The import a page carries when a delete or action button can be refused. */
const REFUSAL_TOAST_IMPORT = 'import { showRefusalToast } from "../../lib/refusal-toast";';

export interface AngularPageShellInput {
  page: PageIR;
  result: WalkResult;
  /** Page-level `derived name: T = expr` bindings — hoisted as
   *  `readonly <name> = computed(() => <expr>)` class fields. */
  derived?: readonly DerivedIR[];
  /** Active design pack — builds the `WalkContext` the derived expressions
   *  and state initializers emit through. */
  pack: LoadedPack;
  /** True when the hosting frontend deployable has `auth: ui` (a verified
   *  session is available client-side).  Enables the page-level `requires`
   *  guard below — without it, a `requires` predicate stays purely a
   *  server-side 403. */
  authUi?: boolean;
  /** Served decl names for the component's emitted identifier. */
  nameCtx: PageNameCtx;
  /** The ui's api handles (`api Sales: SalesApi`) — needed so an action body
   *  that awaits a remote op (`match await Sales.Order.op()`,
   *  async-actions-and-effects.md Stage 2) can resolve the handle and hoist the
   *  mutation.  Empty for pages whose actions never await. */
  apiParams?: readonly UiApiParamIR[];
  /** The walker model the action-body api-hook detection + variant-match
   *  error-variant classification consult (the one the main body walk
   *  receives). */
  model?: WalkerModel;
  /** Declared value objects by name, for a `valueobject`-typed `@Input()` in
   *  component mode (`valueObjectIndexOfContract`). */
  valueObjects?: ReadonlyMap<string, PropValueObject>;
  /** Page name -> route.  The BODY walk already receives this; the action walk
   *  did not, so a `navigate(<Page>)` in an action body resolved the fallback
   *  `/<snake(page)>` rather than the destination's declared `route:`. */
  pageRoutes?: ReadonlyMap<string, string>;
  /** Extern frontend function names declared on this ui
   *  (`function f(…): T extern from "…"`) — an action-body call registers a
   *  use so the shell imports the shim and re-exposes it as a component member
   *  (same as a main-body call, resolved via `result.usedExternFunctions`). */
  externFunctions?: ReadonlySet<string>;
  /** Set for a walked USER COMPONENT rather than a routed page — see
   *  `AngularComponentMode` and `../components-emit.ts`.  Undefined for a page,
   *  which keeps every line below byte-identical. */
  componentMode?: AngularComponentMode;
  /** Walked (non-`extern`) user-component names.  Their class files are
   *  siblings under `src/app/` (`src/app/components/<Name>.ts`), while an
   *  `extern` component's re-export shim sits in the extern directory under
   *  `src/components/` — so the import path a call site needs differs by
   *  flavour.  A name absent
   *  here is treated as extern (the pre-existing path). */
  walkedComponents?: ReadonlySet<string>;
  /** i18n key prefix (`page.<Name>`) — set only when the UI has extractable
   *  strings; the page `title:` keys against it. */
  i18nPrefix?: string;
}

/** Component mode — render the walked body as a reusable standalone component
 *  instead of a routed page.  The two subjects share ONE assembler (state
 *  signals, `derived` computeds, action methods, api-read hoists, Reactive
 *  Forms, the i18n / format-helper / `Decimal` member lifts), and diverge only
 *  in what this carries: the exported class name + selector, and the declared
 *  params, which bind as `@Input()` fields rather than off the route snapshot. */
export interface AngularComponentMode {
  /** Exported class name — the BARE component name, because a call site
   *  imports `{ <Name> }` and passes it to `[ngComponentOutlet]`. */
  className: string;
  selector: string;
  /** Declared params → `@Input()` class fields the walked template reads as
   *  bare identifiers (exactly as a page reads a bound route param). */
  inputs: readonly ParamIR[];
}

/** PascalCase component class name (`CustomerHome` → `CustomerHomeComponent`).
 *  Uses the aggregate-qualified emit name (`OrderList`), not the scaffold's
 *  role-scoped page name (`List`), which would collide across aggregates. */
export function pageComponentName(page: PageIR, nameCtx: PageNameCtx): string {
  return `${upperFirst(pageEmitName(page, nameCtx))}Component`;
}

/** kebab selector (`CustomerHome` → `app-customer-home`). */
export function pageSelector(page: PageIR, nameCtx: PageNameCtx): string {
  const kebab = pageEmitName(page, nameCtx)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
  return `app-${kebab}`;
}

/** file slug (`CustomerHome` → `customer-home`). */
export function pageSlug(page: PageIR, nameCtx: PageNameCtx): string {
  return pageSelector(page, nameCtx).slice("app-".length);
}

/** True when the walked body needs features the Angular shell does not assemble
 *  — such a page is stubbed.  EVERY form / mutation primitive is now
 *  Angular-forked through a `WalkerTarget` seam onto its own side-channel:
 *  `CreateForm` / `WorkflowForm` / standalone `OperationForm` (and the spoken
 *  `Form(<inst>.<op>)`) → `angularForms` / `angularWorkflowForms` /
 *  `angularOpForms`; `Action` / `Modal` / `DestroyForm` →
 *  `angularActions` / `angularModals` / `angularDestroyForms`.  Every api read —
 *  collection (`useAll…`), single-record (`use…ById`), reactive parameterised
 *  finds (`use<Find><Agg>`), views (`use<View>View`) and workflow-instance reads
 *  — is hoisted generically.  So the shared React-shaped sinks below stay EMPTY
 *  on Angular for the whole primitive surface; the two checks remain only as
 *  defence-in-depth — a future primitive that records onto the shared sink
 *  before it is forked degrades to a labelled stub rather than emitting a
 *  dangling reference. */
export function pageNeedsDeferredFeatures(result: WalkResult): boolean {
  // Shared RHF form sink — Angular forks every form primitive onto its own
  // side-channel, so this is empty in practice (defence-in-depth only).
  if (result.formOfs.length > 0) return true;
  // Shared mutation sink — likewise empty (Action/Modal/DestroyForm are forked).
  if (result.actionMutations.length > 0) return true;
  return false;
}

/** The TS element type of an array-typed state field, or undefined when the
 *  field isn't an array.  Only the shapes reachable from an explicit annotation
 *  are spelled out; ids / enums / value objects are carried as their wire
 *  string form in page state. */
function arrayElementTs(t: TypeIR): string | undefined {
  const base = t.kind === "optional" ? t.inner : t;
  if (base.kind !== "array") return undefined;
  const el = base.element;
  if (el.kind === "primitive") {
    if (el.name === "bool") return "boolean";
    if (el.name === "int" || el.name === "long" || el.name === "decimal") return "number";
    return "string";
  }
  return "string";
}

/** Render a `state {}` field's `signal(...)` initial value: the field's
 *  declared `= <init>` through the real expression emitter (as the React and
 *  Svelte shells do), with an empty context — an initializer evaluates before
 *  any signal exists, so it cannot reference state or params.  The type's zero
 *  value only when there is no initializer. */
function renderStateInit(field: StateFieldIR, pack: LoadedPack): string {
  const init =
    field.init !== undefined
      ? emitExpr(field.init, derivedCtx(pack, new Set(), new Set(), new Set()))
      : angularTarget.defaultInitFor(field.type);
  return coerceMoneyStateInit(field.type, init);
}

/** A `File`-typed `state {}` field (optional-unwrapped).  Its signal is typed
 *  `signal<FileRef | null>(null)` (the uploaded ref + the `null` seed both
 *  assign), and its writes go through `onFileUploadTo` — not a plain
 *  `renderStateInit` zero value. */
function isFileStateField(field: StateFieldIR): boolean {
  const t = unwrapOpt(field.type);
  return t.kind === "primitive" && t.name === "File";
}

/** Register named imports on the walk result's `imports` map (drained into
 *  the page's import lines).  Mirrors `addNg` on a `WalkResult` instead of a
 *  `WalkContext`, so File-signal + `onFileUploadTo` imports merge with any
 *  in-form `../../api/client` import into one line. */
function addResultImport(result: WalkResult, from: string, ...names: string[]): void {
  let set = result.imports.get(from);
  if (!set) {
    set = new Set<string>();
    result.imports.set(from, set);
  }
  for (const n of names) set.add(n);
}

function indentTemplate(markup: string): string {
  return markup
    .split("\n")
    .map((line) => (line.length > 0 ? `      ${line}` : line))
    .join("\n");
}

/** The `src/lib/format.ts` helpers a primitive template may call inside an
 *  Angular interpolation.  Angular evaluates template expressions against the
 *  component instance, so any helper the walked markup references has to be
 *  re-exposed as a component member — detected here by a `<helper>(` call in
 *  the rendered template. */
const FORMAT_HELPERS: readonly string[] = FORMAT_CALL_HELPERS;

export function renderAngularPage(input: AngularPageShellInput): string {
  const { page, result, nameCtx } = input;
  // Component mode (a walked user component, `../components-emit.ts`) — set,
  // this diverts the class name / selector, binds declared params as `@Input()`
  // fields instead of route params, and resolves sibling-component imports
  // relative to `src/app/components/` instead of `src/app/pages/`.
  const cm = input.componentMode;
  // The Angular render seams parked the per-primitive form/action specs on the
  // walker's opaque `sink` slot; drain it here (empty when the body had none).
  const sink = angularSink(result);
  const coreSymbols = new Set<string>(["Component"]);
  const routerSymbols = new Set<string>();
  const members: string[] = [];
  // Directives the standalone component registers in `imports: []` — the
  // pack-declared `*Module`s plus `RouterLink`.
  const componentImports = new Set<string>();

  // Page-level `requires` UI gate (D-AUTH-OIDC): a currentUser-only predicate
  // gates the page body client-side on an `auth: ui` frontend.  Resolved up
  // front so the `inject` core symbol is registered BEFORE the import lines are
  // built (the gate's `inject(SessionService)` member needs it).  Stays
  // undefined — byte-identical to the ungated page — without `auth: ui`.
  // Component mode: declared params → `@Input()` class fields, FIRST in the
  // member list so a later field initializer (an api-read hoist, a `computed`)
  // may reference them without tripping TS2729 ("used before its
  // initialization").  The walked template reads them as bare identifiers, the
  // same shape a page's bound route param has — which is why a decorated field
  // is used rather than a signal `input()` (that would read `label()`).
  const inputImportLines: string[] = [];
  if (cm) {
    const dtoImports = new Map<string, string>();
    // Declared value objects, for a `valueobject`-typed `@Input()` — spelled
    // structurally from its fields (there is no importable `<VO>Schema`; see
    // `_frontend/component-prop-type.ts`).
    const inputValueObjects = input.valueObjects ?? new Map();
    for (const p of cm.inputs) {
      coreSymbols.add("Input");
      const ts = angularWireType(p.type, dtoImports, inputValueObjects);
      // Deliberately NOT `@Input({ required: true })`: a call site may legally
      // omit an argument (no validator gates component-call arity), and every
      // other frontend renders that as `undefined`.  A required input would turn
      // the same `.ddd` into an Angular-only runtime throw (NG0950) — a
      // divergence one target should not invent.  The honest place for that rule
      // is a cross-frontend validator, not this decorator.
      members.push(
        p.type.kind === "optional"
          ? `  @Input() ${p.name}?: ${ts};`
          : `  @Input() ${p.name}!: ${ts};`,
      );
    }
    // A money-typed `@Input()` asks for decimal.js by sentinel (it is a default
    // import, and the class file binds `Decimal` at most once) — drain it here
    // or it serializes as `import type { <NUL>decimal }`.
    if (takeMoneyPropImport(dtoImports)) {
      inputImportLines.push(`import type Decimal from "decimal.js";`);
    }
    for (const [type, mod] of [...dtoImports.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      // `angularWireType` spells the api root as `../api/<agg>` (the depth the
      // extern props file sits at); a component class is one hop deeper.
      inputImportLines.push(
        `import type { ${type} } from "${mod.replace(/^\.\.\/api\//, "../../api/")}";`,
      );
    }
  }

  const requires = input.authUi ? page.requires : undefined;
  // The forbidden view reads its text through `t` under i18n.
  if (requires && input.i18nPrefix) addImportToMap(result.imports, I18N_MODULE, "t");
  // The verified-session `currentUser` accessor is needed for the page guard
  // (`requires`) AND for a currentUser-gated `Action` button inside the body
  // (the walker sets `result.usesCurrentUser` when it `@if`-hides one) — even
  // when the page itself carries no `requires`.  Inject once for either.
  const needsSession = input.authUi && (!!requires || result.usesCurrentUser);
  if (needsSession) coreSymbols.add("inject");

  // `derived name: T = expr` → `readonly <name> = computed(() => <expr>)`
  // class fields, in declaration order (a later derived may reference an
  // earlier one — resolved as a `<name>()` signal call via `derivedNames`).
  // Angular's `computed` auto-tracks the signals the expression reads, so
  // no deps array is derived; signal reads (`n()`) come from angularTarget.
  // Built first so a derived that reads a state field forces the `signal`
  // declaration below even when the body never reads it directly.
  const derived = input.derived ?? [];
  const derivedLines: string[] = [];
  let derivedUsesState = false;
  if (derived.length > 0 && input.pack) {
    coreSymbols.add("computed");
    const paramNames = new Set(page.params.map((p) => p.name));
    const stateNames = new Set(page.state.map((s) => s.name));
    const seenDerived = new Set<string>();
    for (const d of derived) {
      const dctx = derivedCtx(input.pack, paramNames, stateNames, seenDerived);
      const exprStr = emitExpr(d.expr, dctx);
      if (dctx.usesState) derivedUsesState = true;
      // The `computed(() => …)` body is a CLASS-FIELD initializer (not a
      // template), so signal/computed reads — which angularTarget emits as
      // bare `name()` for the template instance scope — must resolve against
      // `this`.  Prefix `this.` before each state-field / earlier-derived
      // signal call so the field initializer typechecks.
      const refNames = new Set<string>([...stateNames, ...seenDerived]);
      const body = prefixSignalReadsWithThis(exprStr, refNames);
      derivedLines.push(`  readonly ${d.name} = computed(() => ${body});`);
      seenDerived.add(d.name);
    }
  }

  // Per-page document title: a field-initializer `effect` (an injection
  // context) that re-runs when a signal the title reads changes — the
  // counterpart of React's `useEffect` and Svelte's `$effect`.  The title
  // expression shares `result.imports` + the page's i18n prefix, so a
  // translated title lands its `t` import and keys against the catalog.
  const titleEffectLines: string[] = [];
  if (page.title && input.pack && !cm) {
    coreSymbols.add("effect");
    const paramNames = new Set(page.params.map((p) => p.name));
    const stateNames = new Set(page.state.map((s) => s.name));
    const derivedNames = new Set(derived.map((d) => d.name));
    const tctx = {
      ...derivedCtx(input.pack, paramNames, stateNames, derivedNames),
      imports: result.imports,
      i18nPrefix: input.i18nPrefix,
    };
    const titleExpr = prefixSignalReadsWithThis(
      localizedPageTitle(page.title, tctx),
      new Set<string>([...stateNames, ...derivedNames]),
    );
    if (tctx.usesState) derivedUsesState = true;
    titleEffectLines.push(
      `  private readonly titleEffect = effect(() => { document.title = ${titleExpr}; });`,
    );
  }

  // Named-action handlers → class methods (`<name>(<param>?) { … }`;
  // named-actions-and-stores.md, Proposal A Stage 1).  The body lowers through
  // the shared `emitStmt`, then signal reads (`count()`) + write targets
  // (`count.set(…)`) are `this.`-prefixed for class-method scope (same lift the
  // derived `computed` initializers apply).  Built before state so a handler
  // that mutates state forces the `signal` declaration below.
  const actions = (page.actions ?? []) as readonly ActionIR[];
  const actionMethods: string[] = [];
  let actionUsesState = false;
  if (actions.length > 0 && input.pack && result.usedActions && result.usedActions.size > 0) {
    const paramNames = new Set(page.params.map((p) => p.name));
    const stateNames = new Set(page.state.map((s) => s.name));
    const derivedNames = new Set(derived.map((d) => d.name));
    // Sibling action methods are `this.`-scoped class methods, so a body call
    // `next()` must render `this.next()` (Proposal A Stage 1, Fix 1).  Include
    // every action name in the whole-word prefix set alongside state/derived.
    const actionNames = new Set(actions.map((a) => a.name));
    // `router` joins them: `angularTarget.renderNavigate` emits the bare
    // `router.navigateByUrl(...)` a TEMPLATE binding wants, but an action body
    // is a class METHOD, where the injected member needs `this.`.
    const refNames = new Set<string>([...stateNames, ...derivedNames, ...actionNames, "router"]);
    // Transitively include any sibling action a used action's body calls so its
    // method emits too.
    const effectiveUsed = closeUsedActions(actions, result.usedActions);
    // An action body may `await` a remote op (`match await Sales.Order.op()` —
    // async-actions-and-effects.md Stage 2).  The awaited-op detection + mutation
    // hoist need the api handles + aggregate/BC lookups in scope, and the
    // emitted imports (`ApiError`, the union response type) + hoisted hook must
    // flow back to the shell — so SHARE the walk's object sinks (`imports`,
    // `dataBindings`, `usedParams`) and POPULATE the lookups, rather than the
    // isolated `derivedCtx` the Stage-1 named-action path used.
    const actionModel = input.model ?? emptyWalkerModel();
    const actionApiParamNames = new Map((input.apiParams ?? []).map((p) => [p.name, p.apiName]));
    for (const action of actions) {
      if (!effectiveUsed.has(action.name)) continue;
      const param = action.params[0]?.name;
      const baseCtx: WalkContext = {
        ...derivedCtx(input.pack, paramNames, stateNames, derivedNames),
        imports: result.imports,
        dataBindings: result.dataBindings,
        usedParams: result.usedParams,
        apiParamNames: actionApiParamNames,
        aggregatesByName: walkerAggregatesOf(actionModel),
        domainAggregates: new Map(),
        model: actionModel,
        workflowsByName: walkerWorkflowsOf(actionModel),
        // An action body may call an extern frontend function; register the use
        // into the SHARED result set so the import/member block below covers it
        // exactly like a main-body call.
        externFunctions: input.externFunctions ?? new Set(),
        usedExternFunctions: result.usedExternFunctions,
        // A `navigate(<Page>)` in an action body resolves the DESTINATION's
        // declared `route:` through this table; without it the resolver fell
        // back to `/<snake(page)>` and the navigation went nowhere.
        pageRoutes: input.pageRoutes,
      };
      const mctx: WalkContext = param
        ? { ...baseCtx, lambdaParams: extendLambdaParams(baseCtx, param, param) }
        : baseCtx;
      const stmts = action.body.map((s) => {
        const rendered = emitStmt(s, mctx);
        return prefixSignalReadsWithThis(prefixWholeWordsWithThis(rendered, refNames), refNames);
      });
      if (mctx.usesState) actionUsesState = true;
      // Copy the by-value boolean sinks the spread snapshotted back into the
      // shell's `result`: an awaited op sets `usesRouteId` (the shell must bind
      // `id` off the route) and a `then:` navigate sets `usesNavigate`.
      result.usesRouteId ||= mctx.usesRouteId;
      result.usesNavigate ||= mctx.usesNavigate;
      // A body containing a `variant-match` awaits, so the method must be `async`.
      const asyncKw = action.body.some((s) => s.kind === "variant-match") ? "async " : "";
      actionMethods.push(`  ${asyncKw}${action.name}(${param ?? ""}) { ${stmts.join(" ")} }`);
    }
  }

  // State fields → signals (read `name()`, write `name.set()`).  Declared
  // before the derived `computed`s that may read them.
  if (result.usesState || derivedUsesState || actionUsesState) {
    coreSymbols.add("signal");
    for (const f of page.state) {
      // A `File`-typed field's signal holds a nullable `FileRef` (the uploaded
      // ref, or `null` before/when cleared) — `signal<FileRef | null>(null)` —
      // not the string zero `renderStateInit` would emit.  `FileUpload(bind:)`
      // writes it via `onFileUploadTo`.
      if (isFileStateField(f)) {
        addResultImport(result, "../../api/client", "FileRef");
        members.push(`  readonly ${f.name} = signal<FileRef | null>(null);`);
      } else if (arrayElementTs(f.type) !== undefined) {
        // `signal([])` infers `WritableSignal<never[]>`, so any later `.set(…)`
        // is a type error — an array field must carry its element type.  Same
        // gap the React/Svelte shells had before #2294 and Vue's before the
        // DataGrid Vue port.
        members.push(
          `  readonly ${f.name} = signal<${arrayElementTs(f.type)}[]>(${renderStateInit(f, input.pack)});`,
        );
      } else {
        members.push(`  readonly ${f.name} = signal(${renderStateInit(f, input.pack)});`);
      }
    }
  }

  // Standalone `FileUpload(bind: <File state>)` — wire the component's
  // `onFileUploadTo` method (uploads the picked file via `api.uploadFile`, then
  // `set`s the returned `FileRef` into the passed signal) + its imports.  Only
  // Angular reads `usesFileUpload`; the method is emitted once per page.
  if (result.usesFileUpload) {
    coreSymbols.add("WritableSignal");
    addResultImport(result, "../../api/client", "api", "FileRef");
    members.push(
      [
        "  async onFileUploadTo(event: Event, sig: WritableSignal<FileRef | null>): Promise<void> {",
        "    const file = (event.target as HTMLInputElement).files?.[0];",
        "    if (!file) {",
        "      sig.set(null);",
        "      return;",
        "    }",
        "    sig.set(await api.uploadFile(file));",
        "  }",
      ].join("\n"),
    );
  }
  members.push(...derivedLines);
  members.push(...titleEffectLines);
  members.push(...actionMethods);

  // Navigation → `inject(Router)`; the walked handler calls
  // `router.navigateByUrl(...)`.
  if (result.usesNavigate) {
    coreSymbols.add("inject");
    routerSymbols.add("Router");
    members.push("  readonly router = inject(Router);");
  }

  // Stores referenced from this body (named-actions-and-stores.md §3, Stage 5)
  // — inject each used store ONCE (`readonly cart = inject(CartStore)`); the
  // body reads `this.cart.lines()` and calls `this.cart.clear(args)` (the
  // walker-core store seam emits the `this.`-qualified member forms).  Pages
  // sit at `src/app/pages/<slug>.component.ts` and stores at
  // `src/app/stores/<dasherized>.store.ts` — both under `src/app/`, so the
  // import path is ONE hop up (`../stores/<dasherized>.store`).  The member
  // declarations register here (alongside `inject`); the import lines ride the
  // `imports` array built below.
  const usedStoreNames = result.usedStores ? [...result.usedStores.keys()].sort() : [];
  if (usedStoreNames.length > 0) {
    coreSymbols.add("inject");
    for (const storeName of usedStoreNames) {
      const className = storeClassName(storeName);
      const member = `${storeName[0]!.toLowerCase()}${storeName.slice(1)}`;
      members.push(`  readonly ${member} = inject(${className});`);
    }
  }

  // `Anchor(to:)` / `IdLink` / `Breadcrumbs` emit `[routerLink]` bindings — the
  // standalone component registers the `RouterLink` directive.
  if (result.usesRouterLink) {
    routerSymbols.add("RouterLink");
    componentImports.add("RouterLink");
  }

  // Route params (`/orders/:id`) the body or a byId read references — bound from
  // the `ActivatedRoute` snapshot below.  Compute + register the imports here
  // (before the import lines are built); the member fields emit further down.
  // A component has no route of its own, but it renders INSIDE one — an
  // `Order.byId(id)` read in a component body resolves `id` off the enclosing
  // page's `ActivatedRoute` snapshot exactly as the page would.  So the
  // candidate set is the magic route `id` when the walk asked for it, rather
  // than the (absent) route pattern's `:params`.
  const routeParams = cm
    ? result.usesRouteId
      ? ["id"]
      : []
    : [...(page.route ?? "").matchAll(/:(\w+)/g)].map((m) => m[1]);
  const argRefs = new Set<string>();
  for (const h of result.dataBindings.values()) for (const a of h.argsRendered) argRefs.add(a);
  // The magic route `id` (`usesRouteId` — `byId(id)` / a bare `id` read) binds
  // even when it isn't a declared param or a hook arg, so a `/…/:id` page that
  // references it resolves `id` against the snapshot.
  const boundParams = routeParams.filter(
    (p) => result.usedParams.has(p) || argRefs.has(p) || (result.usesRouteId && p === "id"),
  );
  if (boundParams.length > 0) {
    coreSymbols.add("inject");
    routerSymbols.add("ActivatedRoute");
  }

  // `Modal` operation-dialog forms use `signal()` for their open/id state —
  // register the core import before the import lines are built (the spec block
  // that consumes them runs further down).
  if (sink.modals.length > 0) coreSymbols.add("signal");
  // Every form holds its failure message in a signal.
  if (sink.forms.length + sink.workflowForms.length + sink.opForms.length > 0) {
    coreSymbols.add("signal");
  }

  const imports: string[] = [
    `import { ${[...coreSymbols].sort().join(", ")} } from "@angular/core";`,
  ];
  if (routerSymbols.size > 0) {
    imports.push(`import { ${[...routerSymbols].sort().join(", ")} } from "@angular/router";`);
  }
  // Wire-DTO types an aggregate-typed `@Input()` names (component mode only).
  imports.push(...inputImportLines);

  // Store-service imports for each used store (the `inject(<Store>Store)`
  // members registered above) — `import { CartStore } from
  // "../stores/cart.store"`.
  for (const storeName of usedStoreNames) {
    imports.push(
      `import { ${storeClassName(storeName)} } from "../stores/${storeFileSlug(storeName)}.store";`,
    );
  }

  // Format helpers the walked markup calls (Money/DateDisplay/IdLink) — import
  // them from `src/lib/format.ts` and re-expose as members so the template
  // interpolations resolve against the component.
  const usedHelpers = FORMAT_HELPERS.filter((h) => result.tsx.includes(`${h}(`));
  if (usedHelpers.length > 0) {
    imports.push(`import { ${usedHelpers.join(", ")} } from "../../lib/format";`);
    for (const h of usedHelpers) members.push(`  protected readonly ${h} = ${h};`);
  }

  // Interactive-table sort helper (M-T1.1) — a sortable `Table` renders a
  // `sortRows(…)` call; import it and re-expose as a member so the template
  // resolves it against the component (same lift as FORMAT_HELPERS).
  // A filterable `Table` renders a `filterRows(…)` call (M-T1.1); both helpers
  // share `src/lib/table-sort.ts`, so collect the used names into ONE import to
  // avoid a duplicate-module import, and re-expose each as a member.
  const tableHelpers = (["sortRows", "filterRows"] as const).filter((h) =>
    result.tsx.includes(`${h}(`),
  );
  if (tableHelpers.length > 0) {
    imports.push(`import { ${tableHelpers.join(", ")} } from "../../lib/table-sort";`);
    for (const h of tableHelpers) members.push(`  protected readonly ${h} = ${h};`);
  }

  // Interactive-table pager (M-T1.1) — the "Page N of M" label calls `Math.*`,
  // which Angular templates can't resolve against the global.  Re-expose `Math`
  // as a member so `Math.ceil(…)` binds to the component (same lift pattern).
  if (result.tsx.includes("Math.")) {
    members.push(`  protected readonly Math = Math;`);
  }

  // `String(…)` needs the same lift, for the same reason: Angular templates
  // resolve identifiers against the component instance, never the JS global.
  // The walker emits it wherever a non-string expression reaches a string
  // position — an interpolated `{count}` / `{items.length}`, or a `convert`.
  // The hoisted `DataGrid` child has always re-exposed it; the PAGE had not,
  // so a page interpolating any numeric value failed `ng build` with
  // "Property 'String' does not exist".
  if (result.tsx.includes("String(")) {
    members.push(`  protected readonly String = String;`);
  }

  // `Number(…)` needs the identical lift, and for the identical reason.  The
  // walker emits it wherever a value must be coerced numerically in a binding —
  // a `Chart`'s series projection is the first caller (a `money` field parses
  // into a `Decimal`, which nothing can plot).
  if (result.tsx.includes("Number(")) {
    members.push(`  protected readonly Number = Number;`);
  }

  // `Array.from(…)` likewise: the string `padStart` / `padEnd` intrinsics cut
  // their fill to a code-point count through it (`_expr/js-intrinsics.ts`).
  if (result.tsx.includes("Array.")) {
    members.push(`  protected readonly Array = Array;`);
  }

  // decimal.js's `Decimal`, hoisted for the SAME reason as `Math` and `String`
  // above — an Angular template resolves identifiers against the component
  // instance, never module scope, so an `import Decimal from "decimal.js"`
  // alone would NOT make `Decimal.min(…)` resolve here (it does on React /
  // Vue / Svelte, whose markup reads module-scoped bindings directly).  That
  // asymmetry is why this arrived as a design call rather than one uniform
  // fix: Angular needs the binding on the class.
  //
  // The producers are the shared intrinsic table's money arms —
  // `Decimal.min` / `Decimal.max` / `toDecimalPlaces(…, Decimal.ROUND_HALF_EVEN)`
  // — which `renderJsIntrinsic` renders only because the page shell brings the
  // binding into scope here.  Declining them instead falls through to a
  // verbatim `amt.min(x)`, which decimal.js has no instance method for.
  // The scan covers the members too: a money `state { x: money = 1.5 }`
  // initializer renders `new Decimal(…)` into a class member, never the template.
  if (usesDecimalBinding(result.tsx) || usesDecimalBinding(members.join("\n"))) {
    // A money `@Input()` already imported the type-only binding; the value
    // import replaces it (one `Decimal` binding per class file).
    const typeOnly = imports.indexOf(`import type Decimal from "decimal.js";`);
    if (typeOnly >= 0) imports.splice(typeOnly, 1);
    imports.push(`import Decimal from "decimal.js";`);
    members.push(`  protected readonly Decimal = Decimal;`);
  }

  // The chart component (`Chart`, M-T1.3) — a standalone component used
  // BY TAG, so it takes one import line and one `imports: []` entry, exactly
  // like a hoisted `DataGrid` child.  Marker-keyed off the emitted tag so the
  // file and its registration cannot dangle apart.
  if (result.tsx.includes("<app-chart")) {
    imports.push(`import { AppChart } from "../components/app-chart.component";`);
    componentImports.add("AppChart");
  }
  // The language picker — same marker discipline (`angular/locale-switcher.ts`).
  if (result.tsx.includes("<app-locale-switcher")) {
    imports.push(`import { ${ANGULAR_LOCALE_SWITCHER_CLASS} } from "../../lib/locale-switcher";`);
    componentImports.add(ANGULAR_LOCALE_SWITCHER_CLASS);
  }
  // The gateway's apps — same marker discipline (`angular/apps.ts`).
  if (result.tsx.includes("<app-apps")) {
    imports.push(`import { ${ANGULAR_APPS_CLASS} } from "../../lib/apps";`);
    componentImports.add(ANGULAR_APPS_CLASS);
  }

  // Extern frontend functions the walked body / action bodies call — import
  // each from its conformance shim (in the extern directory under `src/lib/`,
  // reached through `../../lib/` from `src/app/pages/`) and re-expose it as a component member so the
  // template interpolation (`{{ initials(name()) }}`) resolves it against the
  // instance.  Same lift as `FORMAT_HELPERS`; sorted for stable output.
  // `toast(<msg>)` — a BARE call in a method body, so a module-scope import is
  // exactly what resolves it; unlike the format helpers above it needs no
  // `protected readonly` lift, which is only for template interpolation.
  if (usesToastEffect(page.body, actions, input.externFunctions)) {
    imports.push('import { toast } from "../../lib/toast";');
  }
  // Every form submit's catch (`submitBody`) lands a 422 on the form controls.
  if (
    sink.forms.length > 0 ||
    sink.workflowForms.length > 0 ||
    sink.opForms.length > 0 ||
    sink.modals.length > 0
  ) {
    imports.push('import { placeServerErrors } from "../../lib/server-errors";');
  }
  const usedExternFns = [...(result.usedExternFunctions ?? new Set<string>())].sort();
  for (const fn of usedExternFns) {
    imports.push(`import { ${fn} } from "${externFunctionImportSpecifier("../../lib/", fn)}";`);
    members.push(`  protected readonly ${fn} = ${fn};`);
  }

  // `DataGrid` children hoisted into their own component files — a plain
  // standalone component used by TAG, so it takes one import line and one
  // `imports: []` entry (unlike the extern components below, which route
  // through `NgComponentOutlet`).
  for (const g of sink.dataGrids) {
    // The seam spells the path from `src/app/pages/`; a component class is
    // already IN `src/app/components/`, so its grid child is a sibling.
    const from = cm ? g.importPath.replace(/^\.\.\/components\//, "./") : g.importPath;
    imports.push(`import { ${g.className} } from "${from}";`);
    componentImports.add(g.className);
  }

  // User components the walked body renders.  The two addressing forms
  // (`renderAngularUserComponent`) need two different registrations, and which
  // one a name takes is decided by the SAME set the call-site renderer keyed
  // on — `walkedComponents` — so the markup and its registration cannot drift:
  //
  //   WALKED — a class Loom emitted at `src/app/components/<Name>.ts` (a
  //   sibling of the page dir, and of another component).  Addressed by its
  //   kebab TAG, so the CLASS goes in the standalone `imports: []`, exactly
  //   like the hoisted `DataGrid` child above.  No instance member: an element
  //   tag is resolved by Angular's compiler, not against `this`.
  //
  //   EXTERN — the re-export shim in the extern directory under
  //   `src/components/`, two hops up from either
  //   (extern-component-escape-hatch.md).  Its selector is the
  //   author's, so it is addressed through `<ng-container
  //   [ngComponentOutlet]="<Name>">`: the class is re-exposed as an instance
  //   member (the outlet reads it against the component) and Angular's
  //   `NgComponentOutlet` directive is registered instead of the class.
  const usedComponents = [...result.usedUserComponents].sort();
  let usesComponentOutlet = false;
  for (const name of usedComponents) {
    const walked = input.walkedComponents?.has(name) ?? false;
    const from = walked
      ? componentImportSpecifier(cm ? "./" : "../components/", name, false)
      : componentImportSpecifier("../../components/", name, true);
    imports.push(`import { ${name} } from "${from}";`);
    if (walked) {
      componentImports.add(name);
    } else {
      usesComponentOutlet = true;
      members.push(`  protected readonly ${name} = ${name};`);
    }
  }
  if (usesComponentOutlet) {
    imports.push('import { NgComponentOutlet } from "@angular/common";');
    componentImports.add("NgComponentOutlet");
  }

  // Bind each route param synchronously as a class field so both the template
  // (`{{ id }}`) and a `use…ById(this.id)` hoist resolve.  Declared BEFORE the
  // api-read hoists, which reference them via `this.<param>` (class fields
  // initialise top-to-bottom).
  if (boundParams.length > 0) {
    members.push("  private readonly route = inject(ActivatedRoute);");
    for (const p of boundParams) {
      members.push(
        `  readonly ${p} = this.route.snapshot.paramMap.get(${JSON.stringify(p)}) ?? "";`,
      );
    }
  }

  // Per-aggregate api reads — import each `use*` read factory from
  // `src/api/<agg>.ts` and hoist it as a class field (`readonly <var> =
  // use…();`).  The field initializer is the injection context the factory's
  // `inject()` needs; pages sit two hops under `src/`, so the pack's default
  // `../api/<agg>` import path rewrites to `../../api/<agg>`.
  if (result.dataBindings.size > 0) {
    const byPath = new Map<string, Set<string>>();
    for (const h of result.dataBindings.values()) {
      const from = h.importFrom.replace(/^\.\.\/api\//, "../../api/");
      const names = byPath.get(from) ?? new Set<string>();
      names.add(h.hookName);
      byPath.set(from, names);
    }
    for (const [from, names] of [...byPath.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      imports.push(`import { ${[...names].sort().join(", ")} } from ${JSON.stringify(from)};`);
    }
    // Hoist args are class-field initializers, so every member they read must
    // resolve against `this`.  A bare route-param arg (`id`) → `this.id`; a
    // parameterised-find query object (`{ status: status() }`) carries state /
    // derived signal CALLS that need `this.` too (`{ status: this.status() }`).
    // Route params bound as plain string fields are read bare inside the object
    // (not as a signal call), so prefix them as whole words there.
    const stateAndDerived = new Set<string>([
      ...page.state.map((s) => s.name),
      ...derived.map((d) => d.name),
    ]);
    const bind = (arg: string): string => {
      if (boundParams.includes(arg)) return `this.${arg}`;
      let out = prefixSignalReadsWithThis(arg, stateAndDerived);
      for (const p of boundParams) {
        out = out.replace(new RegExp(`(?<![.\\w])${p}\\b(?!\\()`, "g"), `this.${p}`);
      }
      return out;
    };
    const hoisted = angularTarget.renderDataBindings(
      [...result.dataBindings.values()].map((h) => {
        const bound = h.argsRendered.map(bind);
        // A parameterised `find` takes a REACTIVE getter, not a snapshot: wrap
        // the resolved query object in `() => (...)` so the `injectQuery`
        // options callback re-reads it and a state-bound filter live-refetches.
        // A bare `{ status: this.status() }` field-initializer would freeze the
        // query at construction.
        const args = h.reactiveQuery && bound.length > 0 ? bound.map((a) => `() => (${a})`) : bound;
        return {
          apiHandle: "",
          aggregateName: "",
          operation: "",
          kind: "query" as const,
          args: [],
          varName: h.varName,
          hookName: h.hookName,
          argsRendered: args,
        };
      }),
    );
    for (const line of hoisted) members.push(`  ${line}`);
  }

  // `CreateForm(of: …)` — the Angular renderer recorded one spec per form on
  // the `angularForms` side-channel.  Each hoists the `useCreate<Agg>`
  // mutation, builds the typed Reactive `FormGroup`, and declares the submit
  // handler (`mutate` → navigate).  The form-shell imports (FormGroup /
  // ReactiveFormsModule / Mat modules / the api types) ride `result.imports`.
  // A `File` field in any of the component's forms needs the shared
  // `onFileUpload` method (uploads via `api.upload`, `setValue`s the FileRef).
  // Emit it once, regardless of how many forms carry a File field.
  if (
    sink.forms.some((f) => f.hasFile) ||
    sink.opForms.some((f) => f.hasFile) ||
    sink.workflowForms.some((f) => f.hasFile) ||
    sink.modals.some((m) => m.hasFile)
  ) {
    members.push(fileUploadMethodLines().join("\n"));
  }
  if (
    sink.forms.some((f) => f.hasList) ||
    sink.opForms.some((f) => f.hasList) ||
    sink.workflowForms.some((f) => f.hasList) ||
    sink.modals.some((m) => m.hasList)
  ) {
    members.push(listInputMethodLines().join("\n"));
  }

  const angularForms = sink.forms;
  for (const form of angularForms) {
    members.push(`  readonly ${form.mutationVar} = ${form.mutationFn}();`);
    members.push(`  readonly ${form.formVar} = new FormGroup({ ${formGroupBody(form)} });`);
    members.push(...formArrayMemberLines(form.formVar, form));
    members.push(
      [
        `  async ${form.submitMethod}(): Promise<void> {`,
        invalidGuard(form),
        ...submitBody(form.formVar, [
          `    const created = await this.${form.mutationVar}.mutateAsync(${submitInputExpr(form.formVar, form.nullable, optionalGroupNames(form), form.controls, form)});`,
          `    this.router.navigateByUrl(\`/${form.redirectSlug}/\${created.id}\`);`,
        ]),
        "  }",
      ].join("\n"),
    );
  }

  // `WorkflowForm(runs: …)` — the Angular renderer recorded one spec per form on
  // `angularWorkflowForms`.  Each hoists the `use<Wf>Workflow` mutation, builds
  // the typed Reactive `FormGroup` over the command params, and declares the
  // submit handler (`mutateAsync(getRawValue())`, then open the record the run
  // created when the start route answers its id, else the workflows index).
  const angularWorkflowForms = sink.workflowForms;
  for (const form of angularWorkflowForms) {
    members.push(`  readonly ${form.mutationVar} = ${form.mutationFn}();`);
    members.push(`  readonly ${form.formVar} = new FormGroup({ ${formGroupBody(form)} });`);
    members.push(...formArrayMemberLines(form.formVar, form));
    members.push(
      [
        `  async ${form.submitMethod}(): Promise<void> {`,
        invalidGuard(form),
        ...submitBody(form.formVar, [
          ...(form.resultSegment
            ? [
                `    const id = await this.${form.mutationVar}.mutateAsync(${submitInputExpr(form.formVar, form.nullable, optionalGroupNames(form), form.controls, form)});`,
                `    this.router.navigateByUrl(\`/${form.resultSegment}/\${id}\`);`,
              ]
            : [
                `    await this.${form.mutationVar}.mutateAsync(${submitInputExpr(form.formVar, form.nullable, optionalGroupNames(form), form.controls, form)});`,
                '    this.router.navigateByUrl("/workflows");',
              ]),
        ]),
        "  }",
      ].join("\n"),
    );
  }

  // Standalone `OperationForm(...)` — the renderer recorded one spec per form on
  // `angularOpForms`.  Each hoists the `use<Op><Agg>()` mutation, builds the
  // typed Reactive `FormGroup` over the op params, and declares the submit
  // handler (`mutateAsync({ id, input: getRawValue() })`).  The id expression
  // resolves in template scope (a bare route `id`, or `<param>.id`); it's
  // `this.`-prefixed here for the method body.
  const angularOpForms = sink.opForms;
  if (angularOpForms.length > 0) {
    // The `use<Op><Agg>` import rides `result.imports` (the renderer `addNg`s it),
    // emitted once by the generic import block below — no separate line here.
    const idFields = new Set<string>([
      ...page.state.map((s) => s.name),
      ...page.params.map((p) => p.name),
      ...boundParams,
    ]);
    for (const f of angularOpForms) {
      members.push(`  readonly ${f.mutationVar} = ${f.mutationFn}();`);
      const opBody = formGroupBody(f);
      members.push(`  readonly ${f.formVar} = new FormGroup(${opBody ? `{ ${opBody} }` : "{}"});`);
      members.push(...formArrayMemberLines(f.formVar, f));
      // The id expression is a template-scope ref (`id` / `order.id`); class
      // fields read against `this` (`this.id` / `this.order.id`).
      const idExpr = prefixWholeWordsWithThis(f.idExpr, idFields);
      if (f.gate) {
        members.push(`  readonly ${f.gate.local} = ${f.gate.hook}(() => ${idExpr} ?? "");`);
      }
      members.push(
        [
          `  async ${f.submitMethod}(): Promise<void> {`,
          invalidGuard(f),
          ...submitBody(f.formVar, [
            `    await this.${f.mutationVar}.mutateAsync({ id: ${idExpr}, input: ${submitInputExpr(f.formVar, f.nullable, optionalGroupNames(f), f.controls, f)} });`,
          ]),
          "  }",
        ].join("\n"),
      );
    }
  }

  // `DestroyForm(of: …)` — the renderer recorded one spec per form on
  // `angularDestroyForms`.  Each hoists `readonly <var> = useDelete<Agg>()` and a
  // confirm-delete method: `window.confirm` → `mutateAsync(id)` → the `then:`
  // redirect (default the aggregate's list route).
  const angularDestroyForms = sink.destroyForms;
  if (angularDestroyForms.length > 0) {
    // The `useDelete<Agg>` import rides `result.imports` (the renderer `addNg`s
    // it), emitted once by the generic import block below.
    imports.push(REFUSAL_TOAST_IMPORT);
    for (const f of angularDestroyForms) {
      members.push(`  readonly ${f.localVar} = ${f.hookName}();`);
      members.push(
        [
          `  async ${f.method.name}(): Promise<void> {`,
          `    if (!window.confirm(${f.method.confirmMsg})) return;`,
          "    try {",
          `      await this.${f.localVar}.mutateAsync(this.id);`,
          "    } catch (error) {",
          "      showRefusalToast(error);",
          "      return;",
          "    }",
          `    ${f.method.thenJs};`,
          "  }",
        ].join("\n"),
      );
    }
  }

  // `Action(inst.op)` — the Angular renderer recorded one spec per operation on
  // the `angularActions` side-channel.  Each hoists `readonly <var> =
  // use<Op><Agg>()` and a "dumb template" method the `(click)="on<Op><Agg>()"`
  // calls: it reads the record id with a `?.id` guard, awaits the mutation,
  // then runs the optional `then:` effect.
  const angularActions = sink.actions;
  if (angularActions.length > 0) {
    if (!imports.includes(REFUSAL_TOAST_IMPORT)) imports.push(REFUSAL_TOAST_IMPORT);
    const byPath = new Map<string, Set<string>>();
    for (const a of angularActions) {
      const names = byPath.get(a.importFrom) ?? new Set<string>();
      names.add(a.hookName);
      if (a.gate) names.add(a.gate.hook);
      byPath.set(a.importFrom, names);
    }
    for (const [from, names] of [...byPath.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      imports.push(`import { ${[...names].sort().join(", ")} } from ${JSON.stringify(from)};`);
    }
    // A row-scoped and a record-scoped Action on the same op share one
    // mutation (its id travels with each call) but not one method.
    const declared = new Set<string>();
    for (const a of angularActions) {
      if (!declared.has(a.localVar)) {
        declared.add(a.localVar);
        members.push(`  readonly ${a.localVar} = ${a.hookName}();`);
      }
      if (a.gate) {
        members.push(
          `  readonly ${a.gate.local} = ${a.gate.hook}(() => ${a.method.idAccess} ?? "");`,
        );
      }
      const body = a.method.rowId
        ? [
            `  async ${a.method.name}(id: string): Promise<void> {`,
            "    try {",
            `      await this.${a.localVar}.mutateAsync({ id, input: {} });`,
            "    } catch (error) {",
            "      showRefusalToast(error);",
            "      return;",
            "    }",
          ]
        : [
            `  async ${a.method.name}(): Promise<void> {`,
            `    const id = ${a.method.idAccess};`,
            "    if (!id) return;",
            "    try {",
            `      await this.${a.localVar}.mutateAsync({ id, input: {} });`,
            "    } catch (error) {",
            "      showRefusalToast(error);",
            "      return;",
            "    }",
          ];
      if (a.method.thenJs) body.push(`    ${a.method.thenJs};`);
      body.push("  }");
      members.push(body.join("\n"));
    }
  }

  // `Modal { OperationForm(…) }` — the renderer recorded one spec per
  // operation-dialog on `angularModals`.  Each gets a toggle `<op>Open` signal,
  // an `<op>Id` signal the trigger captures the record id into, the
  // `use<Op><Agg>()` mutation, the op `FormGroup`, and the submit method that
  // mutates (id from the signal) then closes.  The `use…` import + the field /
  // forms modules ride `result.imports`.
  const angularModals = sink.modals;
  if (angularModals.length > 0) {
    coreSymbols.add("signal");
    // Class-field names a modal trigger's template-scope id can read: route
    // params, page params/state, and the hoisted query handles.
    const modalIdRefs = new Set<string>([
      ...page.state.map((s) => s.name),
      ...page.params.map((p) => p.name),
      ...boundParams,
      ...[...result.dataBindings.values()].map((h) => h.varName),
    ]);
    for (const m of angularModals) {
      members.push(`  readonly ${m.openSig} = signal(false);`);
      members.push(`  readonly ${m.targetSig} = signal("");`);
      members.push(`  readonly ${m.mutationVar} = ${m.mutationFn}();`);
      if (m.gate) {
        // The trigger's id is a TEMPLATE-scope expression (`taskById.data()!.id`,
        // a route `id`); the class field reads it against `this`, null-safely —
        // the probe initialiser runs before an async record resolves (the
        // query stays idle on the empty id until it does).
        const classId = prefixWholeWordsWithThis(m.gate.idExpr, modalIdRefs).replace(/!\./g, "?.");
        members.push(`  readonly ${m.gate.local} = ${m.gate.hook}(() => ${classId} ?? "");`);
      }
      members.push(`  readonly ${m.formVar} = new FormGroup({ ${formGroupBody(m)} });`);
      members.push(...formArrayMemberLines(m.formVar, m));
      if (m.seedMethod) members.push(m.seedMethod);
      members.push(
        [
          `  async ${m.submitMethod}(): Promise<void> {`,
          invalidGuard(m),
          ...submitBody(m.formVar, [
            `    await this.${m.mutationVar}.mutateAsync({ id: this.${m.targetSig}(), input: ${submitInputExpr(m.formVar, m.nullable, optionalGroupNames(m), m.controls, m)} });`,
            `    this.${m.openSig}.set(false);`,
          ]),
          "  }",
        ].join("\n"),
      );
    }
  }

  // `X id` Select fields — every form fork records the `use<X>List()` queries
  // its reference fields need (`idTargets`).  Hoist each distinct query once as
  // a class field (`readonly <hookVar> = use<X>List();`) and import its factory;
  // the field markup (`form-fields.ts`) reads its options off `<hookVar>.data()`.
  // Deduped across all forms on the page so two forms sharing a target share the
  // single hoisted query.
  const idTargets = [
    ...angularForms.flatMap((f) => f.idTargets),
    ...angularWorkflowForms.flatMap((f) => f.idTargets),
    ...angularOpForms.flatMap((f) => f.idTargets),
    ...angularModals.flatMap((m) => m.idTargets),
  ];
  if (idTargets.length > 0) {
    const seen = new Set<string>();
    const byPath = new Map<string, Set<string>>();
    for (const t of idTargets) {
      if (seen.has(t.hookVar)) continue;
      seen.add(t.hookVar);
      const from = t.importFrom.replace(/^\.\.\/api\//, "../../api/");
      const names = byPath.get(from) ?? new Set<string>();
      names.add(t.hookFn);
      byPath.set(from, names);
      members.push(`  readonly ${t.hookVar} = ${t.hookFn}();`);
    }
    for (const [from, names] of [...byPath.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      imports.push(`import { ${[...names].sort().join(", ")} } from ${JSON.stringify(from)};`);
    }
  }

  // Primitive imports collected by `renderPrimitive` (pack-declared) —
  // each becomes an import line, and Angular declarables (the `*Module`
  // symbols a standalone component must register) go into `imports: []`.
  for (const [from, names] of [...result.imports.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    // Pages sit two hops under `src/` (`src/app/pages/…`), so any pack-default
    // `../api/…` path (e.g. the `ApiError` + union-response-type imports the
    // shared variant-match envelope records) rewrites one level deeper.  The
    // Angular renderers that add api imports directly already spell `../../api/`,
    // so this only lifts the framework-neutral single-dot entries.
    // The Angular `t` lives in `src/lib/locale.ts` (the signal-reading wrapper
    // over `src/lib/i18n.ts`), two hops up from `src/app/pages/` — the walker's
    // `../i18n` seam import rewrites to `../../lib/locale`, same lift as the
    // `../api/` entries.
    const rewritten = from
      .replace(/^\.\.\/api\//, "../../api/")
      .replace(/^\.\.\/i18n$/, "../../lib/locale");
    const sorted = [...names].sort();
    imports.push(`import { ${sorted.join(", ")} } from ${JSON.stringify(rewritten)};`);
    for (const n of sorted) {
      // `*Module` declarables, plus the `IdLink` reference-label child — a
      // standalone component the walker imports the same way.
      if (n.endsWith("Module") || n === ANGULAR_REF_LABEL_CLASS) componentImports.add(n);
    }
  }

  // i18n `t()` lift (M-T1.11) — the walked body emits `{{ t(key, default, …) }}`
  // interpolations, which Angular resolves against the component instance, so
  // re-expose the imported `t` as a member (same lift `FORMAT_HELPERS` uses).
  // The import line itself rides `result.imports` (drained + path-rewritten
  // above); this only adds the member so the template binding resolves.
  if (result.imports.get("../i18n")?.has("t")) {
    members.push(`  protected readonly t = t;`);
  }
  // A rich-text sentence binds \`[innerHTML]="tRich(…)"\`, which resolves the same way.
  if (result.imports.get("../i18n")?.has("tRich")) {
    members.push(`  protected readonly tRich = tRich;`);
  }
  const componentImportsList = [...componentImports].sort();

  // Verified-session binding (D-AUTH-OIDC): on an `auth: ui` frontend, `inject`
  // the `SessionService` and expose the verified claims as a `currentUser`
  // accessor the template reads as bare member refs.  Needed by the page-level
  // `requires` guard AND by a currentUser-gated `Action` button in the body
  // (`result.usesCurrentUser`) — one member only, even when both are present.
  // Empty (byte-identical to the ungated page) without `auth: ui` or any gate.
  let template = indentTemplate(result.tsx);
  if (needsSession) {
    imports.push('import { SessionService } from "../auth/session.service";');
    members.push("  readonly session = inject(SessionService);");
    members.push("  get currentUser(): Record<string, any> { return this.session.user() ?? {}; }");
  }
  // Page-level `requires` UI gate: wrap the body in an `@if (<gate>) { … }
  // @else { … }` rendering a Forbidden fallback when the gate fails (the client
  // mirror of the backend 403).  The action-button gate, by contrast, is
  // already woven into `result.tsx` by the walker, so it needs no wrap here.
  if (requires) {
    const forbidden = forbiddenTexts(input.i18nPrefix !== undefined, (call) => `{{ ${call} }}`);
    const gateExpr = renderGateExpr(requires, "currentUser");
    template = [
      `      @if (${gateExpr}) {`,
      indentTemplate(result.tsx),
      "      } @else {",
      `        <section style="padding:24px"><h2>${forbidden.title}</h2><p>${forbidden.body}</p></section>`,
      "      }",
    ].join("\n");
  }

  // The form text-parse rule (`src/lib/form-text.ts`): the validators a parsed
  // control carries and the submit's parse, imported as the class uses them.
  const classText = `${members.join("\n")}\n${template}`;
  const formText = ["formTextValidator", "parseFormValue"].filter((n) =>
    classText.includes(`${n}(`),
  );
  if (formText.length > 0) {
    imports.push(`import { ${formText.join(", ")} } from "../../lib/form-text";`);
  }

  return [
    "// Auto-generated.",
    ...imports,
    "",
    "@Component({",
    `  selector: ${JSON.stringify(cm ? cm.selector : pageSelector(page, nameCtx))},`,
    `  imports: [${componentImportsList.join(", ")}],`,
    "  template: `",
    template,
    "  `,",
    "})",
    `export class ${cm ? cm.className : pageComponentName(page, nameCtx)} {${members.length > 0 ? "\n" + members.join("\n") + "\n" : ""}}`,
    "",
  ].join("\n");
}

/** Prefix `this.` before each signal-call read (`<name>()`) whose name is
 *  in `refNames` (state fields + earlier-derived).  angularTarget emits
 *  these as bare `name()` for the template instance scope, but a `derived`
 *  hoist is a class-field initializer where the names must resolve against
 *  `this`.  The negative lookbehind keeps an already-prefixed `this.name()`
 *  (and any `x.name()` member access) untouched. */
function prefixSignalReadsWithThis(expr: string, refNames: ReadonlySet<string>): string {
  let out = expr;
  for (const n of refNames) {
    out = out.replace(new RegExp(`(?<![.\\w])${n}\\(\\)`, "g"), `this.${n}()`);
  }
  return out;
}

/** Prefix `this.` before each bare WHOLE-WORD class-field reference in
 *  `refNames` (e.g. a route-param field `id` → `this.id`, `order` → `this.order`
 *  in `order.id`).  Used to lift a template-scope id expression into a method
 *  body.  The negative lookbehind keeps an already-prefixed / member access
 *  untouched; the trailing lookahead leaves a signal-CALL read (`name()`) to
 *  `prefixSignalReadsWithThis`. */
function prefixWholeWordsWithThis(expr: string, refNames: ReadonlySet<string>): string {
  let out = expr;
  for (const n of refNames) {
    out = out.replace(new RegExp(`(?<![.\\w])${n}\\b(?!\\()`, "g"), `this.${n}`);
  }
  return out;
}

/** A minimal `WalkContext` for rendering a single `derived` expression
 *  to an Angular `computed(...)` body.  `derivedNames` (accumulating
 *  `seenDerived`) lets a later derived reference an earlier one as a
 *  `<name>()` signal call. */
function derivedCtx(
  pack: LoadedPack,
  paramNames: ReadonlySet<string>,
  stateNames: ReadonlySet<string>,
  derivedNames: ReadonlySet<string>,
): WalkContext {
  return {
    target: angularTarget,
    imports: new Map(),
    pack,
    paramNames,
    usedParams: new Set(),
    usesNavigate: false,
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

/** Stub component for a page whose body needs deferred features. */
export function renderAngularPageStub(
  page: PageIR,
  nameCtx: PageNameCtx,
  authUi = false,
  i18n = false,
): string {
  const testid = JSON.stringify(`page-${pageSlug(page, nameCtx)}`);
  const section = `<section data-testid=${testid}><h2>${page.name}</h2></section>`;
  const className = pageComponentName(page, nameCtx);

  // Page-level `requires` UI gate (D-AUTH-OIDC) — applies to the stub too, so a
  // gated page whose body needs deferred features still renders a `<Forbidden>`
  // fallback instead of leaking its (stub) chrome to an unauthorized user.  The
  // gate validator guarantees a page `requires` is currentUser-only, so
  // `renderGateExpr` can't throw.  Without `auth: ui` / no `requires` the stub
  // stays byte-identical (no injection, no wrap).
  const requires = authUi ? page.requires : undefined;
  if (requires) {
    const gate = renderGateExpr(requires, "currentUser");
    const forbidden = forbiddenTexts(i18n, (call) => `{{ ${call} }}`);
    return [
      "// Auto-generated (stub — the body needs api/forms support).",
      'import { Component, inject } from "@angular/core";',
      'import { SessionService } from "../auth/session.service";',
      ...(i18n ? ['import { t } from "../../lib/locale";'] : []),
      "",
      "@Component({",
      `  selector: ${JSON.stringify(pageSelector(page, nameCtx))},`,
      "  imports: [],",
      "  template: `",
      `    @if (${gate}) {`,
      `      ${section}`,
      "    } @else {",
      `      <section style="padding:24px"><h2>${forbidden.title}</h2><p>${forbidden.body}</p></section>`,
      "    }",
      "  `,",
      "})",
      `export class ${className} {`,
      "  readonly session = inject(SessionService);",
      "  get currentUser(): Record<string, any> { return this.session.user() ?? {}; }",
      ...(i18n ? ["  protected readonly t = t;"] : []),
      "}",
      "",
    ].join("\n");
  }

  return [
    "// Auto-generated (stub — the body needs api/forms support).",
    'import { Component } from "@angular/core";',
    "",
    "@Component({",
    `  selector: ${JSON.stringify(pageSelector(page, nameCtx))},`,
    "  imports: [],",
    `  template: \`${section}\`,`,
    "})",
    `export class ${className} {}`,
    "",
  ].join("\n");
}
