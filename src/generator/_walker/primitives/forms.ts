// Form family: CreateForm(of:) / WorkflowForm(runs:) / OperationForm(of:,op:)
// and the Modal that
// hosts an operation form. The emitters record a FormOfState on the
// shared sink (ctx.formOfs) which the page shell reads afterwards to
// emit the useForm/mutation-hook wiring. emitModal back-patches the
// trigger surface onto the operation state its Form child just pushed,
// so it must share the same sink and live alongside the form emitters.

import { formResultPlanOf } from "../../../ir/plan/form-result.js";
import { gateForVisitors } from "../../../ir/plan/public-pages.js";
import { wordChoices } from "../../../ir/plan/wire-invariants.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type { ExprIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { authoredOperandOf } from "../../../ir/util/api-forms.js";
import { errorVariantResponse } from "../../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { escapeTsIdent, humanize, lowerFirst, snake, upperFirst } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { formStateDiffers } from "../../_frontend/api-module.js";
import {
  clientPrefillSource,
  clockInputJs,
  sessionPrefillJs,
} from "../../_frontend/client-prefill.js";
import { arrayInputRendererFor } from "../../_frontend/form-array-input.js";
import {
  formSeedTs,
  idTargetHookVar,
  idTargetsInFields,
  initialValuesTs,
  needsController,
  unanswered,
} from "../../_frontend/form-helpers.js";
import { optionalGroupRendererFor } from "../../_frontend/form-optional-group.js";
import { rowBinderFor } from "../../_frontend/form-row-binding.js";
import {
  clientPrefilled,
  type FormFieldSpec,
  formFieldSpec,
  operationFormSpec,
  type RefusedBlank,
  refusedBlanks,
} from "../../_frontend/form-spec.js";
import { tryRenderGate } from "../../_frontend/gate-expr.js";
import { FORM_ERROR_TESTID_SUFFIX } from "../../_frontend/submit-failure.js";
import type { FormFieldVM } from "../../_frontend/view-models.js";
import { atRecord, workflowLanding } from "../../_frontend/workflow-landing.js";
import { authoredCreateOf } from "../authored-create.js";
import { answeredType, bindDestroyWrite, ROUTES_MODULE } from "../data-access.js";
import { FIELD_ERROR_TEXT, prepareFormFieldVM } from "../form-fields-vm.js";
import { GIVE_UP_SENTINEL, giveUp } from "../give-up.js";
import {
  opDialogChrome,
  operationToastName,
  opGateReasonName,
  sentenceChromeName,
  workflowToastName,
} from "../i18n-chrome.js";
import {
  localizedNamedAttr,
  localizedNamedText,
  localizedNamedValue,
  localizedPageChromeText,
  localizedPageChromeValue,
  localizedPageChromeValueUnbound,
  localizedText,
  registerI18nImport,
} from "../i18n-emit.js";
import { stateSetter } from "../js-target-helpers.js";
import {
  formFieldModelTextTokens,
  type LabelOwner,
  opModelText,
  opParamLabelOwner,
  paramLabelOwner,
  routedParamLabelOwner,
  workflowRunDefault,
  workflowRunModelText,
} from "../model-text-sites.js";
import { nameFrom, navigator, refusalToast, typeFrom } from "../name-from.js";
import { givenObject, opDialogNames } from "../op-dialog.js";
import { opGateFor, opRequiresClientGate, opTriggerShown } from "../op-gate.js";
import { isReferencePair } from "../reference-pair.js";
import { renderFormField } from "../render-form-field.js";
import {
  addImport,
  addImportsForPrimitive,
  packName,
  registerFormFieldImports,
  renderPrimitive,
} from "../render-primitive.js";
import {
  actionRefArg,
  lambdaArg,
  namedArgValue,
  positionalArgs,
  stringNamed,
} from "../shared/args.js";
import type { OperationFormState, OpGateState, WalkContext } from "../walker-core.js";
import {
  emitExpr,
  emitStmt,
  extendLambdaParams,
  handlerLocal,
  propagateChildFlags,
  testidAttr,
  walk,
} from "../walker-core.js";
import type {
  WalkerAggregate,
  WalkerField,
  WalkerHome,
  WalkerOperation,
  WalkerParam,
} from "../walker-model.js";
import { operationNameSuffix } from "../walker-model.js";
import { clickedWrite, emitActionThen, heldRecord, pendingControl } from "./controls.js";
import { listRoute, recordRoute } from "./generated-routes.js";
import { selectPlaceholderAttr } from "./inputs.js";

/** `CreateForm(of: <Agg>)` — the create-form primitive.  Delegates to
 *  `emitFormOfAggregate`, which builds the per-field view models and
 *  pushes a `FormOfState` on the shell sink. */

const FORM_RUNTIME = "react-hook-form";

type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** The `<Action>FormState` alias of `apiModule` when the form's schema carries a real
 *  TRANSFORM — i.e. some field reaches `money`, the one wire type whose
 *  `z.input` (a decimal string) differs from its `z.output` (a `Decimal`).
 *  `undefined` otherwise.
 *
 *  Gated identically to `dualTypeAliases` in the api-module emitter, because
 *  the alias only EXISTS where that gate fires — importing it unconditionally
 *  would break every non-money form.  Returning `undefined` keeps those forms
 *  on the single-generic `useForm`, byte-identical to before. */
function formStateTypeFor(
  ctx: WalkContext,
  apiModule: string,
  action: string,
  fields: readonly { type: TypeIR }[],
  home: WalkerHome,
): string | undefined {
  return fields.some((f) => formStateDiffers(f.type, home))
    ? typeFrom(ctx, apiModule, `${action}FormState`)
    : undefined;
}

export function emitCreateForm(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // A target may fork the whole primitive (Angular emits typed Reactive
  // Forms instead of the shared react-hook-form path).
  const override = ctx.target.renderCreateForm?.(call, ctx, depth);
  if (override != null) return override;
  return emitFormOfAggregate(call, ctx, depth);
}

/** `OperationForm(of: <Agg>, op: <opName>)` or
 *  `OperationForm(<instance>.<op>)` — the operation-modal form.
 *  Accepts both shapes: the instance-member form binds to a record in
 *  scope (lambda or param), the flat-named form resolves the id from
 *  the route. */
export function emitOperationForm(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  _depth: number,
): string {
  // A target may fork the whole primitive (Angular defers the op-dialog form,
  // so it never reaches the RHF / `field-input-*` path below).
  const override = ctx.target.renderOperationForm?.(call, ctx, _depth);
  if (override != null) return override;
  const ofArg = namedArgValue(call, "of");
  const opArg = namedArgValue(call, "op");
  if (ofArg && opArg && ofArg.kind === "ref" && opArg.kind === "ref") {
    return emitFormOfOperationByName(call, ctx, ofArg.name, opArg.name);
  }
  const opRef = positionalArgs(call)[0];
  // `OperationForm { <Api>.<write>(<given>) }`: the write of an api's route.
  if (opRef?.kind === "call" && opRef.callKind === "page-api-op" && opRef.pageApiOp.bare)
    return emitFormOfWrite(call, opRef, ctx);
  if (opRef && opRef.kind === "member" && opRef.receiver.kind === "ref") {
    return emitFormOfOperation(call, ctx, opRef.receiver, opRef.member);
  }
  return giveUp(
    ctx.target,
    "loom.page-primitive-arg-invalid",
    `OperationForm: expected (of: <Agg>, op: <opName>), (<instance>.<op>) or (<Api>.<operation>)`,
  );
}

/** A record in scope a form prefills from. */
interface FormRecord {
  /** The name that binds it. */
  readonly name: string;
  readonly fields: readonly WalkerField[];
  /** The type of the record: an aggregate's response, or what a read answers. */
  readonly type: { readonly aggregate: string } | { readonly read: string };
}

/** The record a write changes, as the page holds it: the one every id in `ids`
 *  names.  A record read by another id is another record, and fills nothing. */
function recordOfWrite(
  ctx: WalkContext,
  ids: readonly { readonly aggregate: string; readonly id: ExprIR | undefined }[],
): FormRecord | undefined {
  const found = ids.map((i) => i.id && recordNamed(ctx, i.aggregate, i.id));
  return new Set(found.map((r) => r?.name)).size === 1 ? found[0] : undefined;
}

/** The record of `aggregate` the id names: the one whose own id it is (`o.id`),
 *  else the one read by it.  Of several, the aggregate's own response, then the
 *  innermost. */
function recordNamed(ctx: WalkContext, aggregate: string, id: ExprIR): FormRecord | undefined {
  if (id.kind === "member" && id.member === "id" && id.receiver.kind === "ref") {
    const { name, type } = id.receiver;
    const agg = ctx.aggregatesByName.get(aggregate);
    const of =
      ctx.paramTypes?.get(name) ??
      ctx.listRowAggregates?.get(name) ??
      (type && ctx.model.answeredRecord?.(type)?.aggregate);
    return agg && of === aggregate ? aggregateRecord(name, agg) : undefined;
  }
  const value = emitExpr(id, ctx);
  const held = [...(ctx.heldRecords ?? [])].filter(
    ([name, r]) =>
      r.ids.some((i) => i.aggregate === aggregate && i.value === value) &&
      ctx.lambdaParams.get(name) === r.access,
  );
  const own = held.filter(([, r]) => r.aggregate === aggregate);
  const [name, record] = own.at(-1) ?? held.at(-1) ?? [];
  if (!name || !record) return undefined;
  return {
    name,
    fields: record.fields,
    type: record.aggregate ? { aggregate: record.aggregate } : { read: record.read },
  };
}

const aggregateRecord = (name: string, agg: WalkerAggregate): FormRecord => ({
  name,
  fields: agg.fields,
  type: { aggregate: agg.name },
});

/** `DestroyForm(of: <Agg>, then?: navigate(...))` — the named-leaf
 *  confirmation form for the aggregate's CANONICAL destroy
 *  (loom-forms.md).  Confirmation-only v1 (the canonical destroy takes
 *  no params): a destructive button that `window.confirm()`s, then
 *  dispatches `useDelete<Agg>` with the record's id and navigates —
 *  default: the aggregate's list route; override via `then:
 *  navigate(<Page>)`.  Named destroys (`for: <inst>.<name>`) are a
 *  follow-up. */
export function emitDestroyForm(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // A target may fork the whole primitive (Angular emits a confirm-delete button
  // wired to its `useDelete<Agg>` mutation + `router.navigateByUrl` redirect,
  // instead of the shared `actionMutations` + `window.confirm` path).
  const override = ctx.target.renderDestroyForm?.(call, ctx, depth);
  if (override != null) return override;
  const ofArg = namedArgValue(call, "of");
  if (ofArg?.kind !== "ref") {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-invalid",
      `DestroyForm: expected (of: <Agg>)`,
    );
  }
  const agg = ctx.aggregatesByName.get(ofArg.name);
  if (!agg) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `DestroyForm(of: ${ofArg.name}): aggregate not found`,
    );
  }
  // The author's command at the destroy's route.
  const authored = isReferencePair(ctx) ? authoredOperandOf(call)?.pageApiOp : undefined;
  if (!agg.destroyable && !authored) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `DestroyForm(of: ${agg.name}): no canonical destroy — declare 'destroy { }' (or use 'has crud')`,
    );
  }
  const localVar = bindDestroyWrite(ctx, agg.name, authored?.operationId);
  // The record the call names (`DestroyForm { SalesApi.destroyOrder(id: o.id) }`);
  // the `of:` shape of the frozen frameworks names none and deletes the one at
  // the route's `id`.
  const operand = positionalArgs(call)[0];
  const given =
    operand?.kind === "call" && operand.callKind === "page-api-op"
      ? operand.args.find((_, i) => operand.argNames?.[i] === "id")
      : undefined;
  const idExpr = given ? givenIdExpr(given, ctx) : routeIdExpr(ctx);
  // After a successful delete the record is gone, so the default `then:`
  // navigates to the aggregate's list route (loom-forms.md §submission).
  const thenArg = namedArgValue(call, "then");
  let thenJs: string;
  if (thenArg) {
    thenJs = emitActionThen(thenArg, ctx);
  } else {
    ctx.usesNavigate = true;
    const list = listRoute(ctx, routeSegmentFor(agg.name));
    thenJs = `${navigator(ctx)}(${JSON.stringify(list ?? "/")})`;
  }
  // Both the prompt and the button label are user-visible English the EMITTER
  // builds from the aggregate name, so neither the content-hash extraction pass
  // (literals in the .ddd body) nor the pack-chrome slice (.hbs templates) ever
  // saw them — they shipped untranslated on every frontend.  Now stable
  // `chrome.*` keys with the entity name as an ICU hole.
  const confirmMsg = localizedPageChromeValue(ctx, sentenceChromeName("deleteConfirm", agg.name));
  // A refused delete leaves the page as it was and shows the refusal in a toast.
  const drafts = isReferencePair(ctx);
  const onClick = drafts
    ? `() => { if (window.confirm(${confirmMsg})) ${clickedWrite(localVar, idExpr, authored ? `{ id: ${idExpr} }` : "undefined", thenJs)}; }`
    : `() => { if (window.confirm(${confirmMsg})) void ${localVar}.mutateAsync(${idExpr}).then(() => { ${thenJs}; }, ${refusalToast(ctx)}); }`;
  const testidNamespace = stringNamed(call, "testid") ?? `${routeSegmentFor(agg.name)}-destroy`;
  ctx.collectedTestids.add(testidNamespace);
  // A caller the destroy's `requires` refuses does not see the button, as with
  // the operation triggers.
  const clientGate = opRequiresClientGate(
    { clientGates: agg.destroyGates, personGates: agg.personDestroyGates },
    ctx,
  );
  const button = renderPrimitive(ctx, "primitive-button", {
    label: localizedPageChromeText(ctx, sentenceChromeName("deleteEntity", agg.name)),
    onClick,
    hasOnClick: true,
    ...pendingControl(`${localVar}.isPending`, undefined, ctx),
    testidAttr: ` data-testid="${testidNamespace}"`,
    styleAttr: "",
    // Delete button's visible text is its accessible name — no aria-label.
    a11yAttr: "",
  });
  return clientGate === null
    ? button
    : ctx.target.renderConditionalChild(clientGate, button, "null", depth);
}

/** `WorkflowForm(runs: <Wf>)` — the workflow-run form.  Delegates
 *  to `emitFormRuns` (or a target's whole-primitive fork). */
export function emitWorkflowForm(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const runsArg = namedArgValue(call, "runs");
  // An event-only saga (`create(e: Event) by …`) has no command route on any
  // backend (`emitsCommandRoute`), so there is no `POST /workflows/<wf>` for a
  // form to submit to and no `use<Wf>Workflow` call helper to bind — give up
  // honestly, on every walker target, before a target fork could wire one.
  const runsWf = runsArg?.kind === "ref" ? ctx.workflowsByName.get(runsArg.name) : undefined;
  if (runsWf && !runsWf.startable) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `WorkflowForm(runs: ${runsWf.name}): an event-triggered workflow has no command route to submit to`,
    );
  }
  // A target may fork the whole primitive (Angular emits a typed Reactive Form
  // posting the workflow command, instead of the shared react-hook-form path).
  const override = ctx.target.renderWorkflowForm?.(call, ctx, depth);
  if (override != null) return override;
  if (!runsArg) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `WorkflowForm: missing 'runs: <Workflow>'`,
    );
  }
  return emitFormRuns(call, ctx, depth, runsArg);
}

/** Chrome BOTH OperationForm shapes need, whether or not an enclosing `Modal`
 *  ever runs.  The page shell ALWAYS emits the op-form's module-scope component
 *  from the recorded `formOfs` state, and that component references the pack
 *  modal shell (toast lib, modals manager, `Button`/`Group`,
 *  `applyServerErrors`) — specifiers that live on `imports["primitive-modal"]`.
 *  Registering them here rather than relying on `emitModal` to have run is what
 *  lets a BARE `OperationForm(…)` in a hand-written page body compile.
 *
 *  This used to sit inline in `emitFormOfOperation` only, so the by-name shape
 *  (`OperationForm(of:, op:)`) still emitted a component referencing
 *  un-imported `modals`/`notifications`/`Button`/`Group` — a Svelte page that
 *  called `createForm` / declared `AppForm<…>` / called `toast.*` with none of
 *  the three imported.  A no-op for packs that ship no `primitive-modal` key;
 *  idempotent when a Modal registers it too. */
function registerOperationFormChrome(ctx: WalkContext): void {
  addImportsForPrimitive(ctx, "primitive-modal");
  if (ctx.target.framework === "react") addImportsForPrimitive(ctx, "form-op-module");
  registerFormFailure(ctx);
}

/** How a form sends: through its draft on the reference pair. */
const sendOf = (ctx: WalkContext): string => (isReferencePair(ctx) ? "send" : "mutateAsync");

/** The page a form links to beside the message of an earlier save: the record it
 *  made, or the list to look in when nobody can say whether it did. */
function earlierLink(
  ctx: WalkContext,
  write: string,
  record: string | undefined,
  list: string | undefined,
): Pick<FormSubmitConfig, "earlierHref"> {
  if (!isReferencePair(ctx)) return {};
  const listed = JSON.stringify(list) ?? "undefined";
  const saved = record ? `\`${record}\`` : listed;
  if (saved === "undefined" && listed === "undefined") return {};
  return {
    earlierHref: `${write}.earlier === undefined ? undefined : ${write}.earlier === "unknown" ? ${listed} : ${saved}`,
  };
}

/** The React forms render a failed submit's one form-level message through
 *  `FormFailure` (`src/lib/form-failure.tsx`), which every pack's form markup
 *  places; the import rides with the form, not with a pack template, so a form
 *  with its own `onSubmit:` imports it too. */
function registerFormFailure(ctx: WalkContext): void {
  if (ctx.target.framework === "react") addImport(ctx, "../lib/form-failure", "FormFailure");
}

/** The op dialog's dismiss-button label (markup text) and close-icon name
 *  (a value expression), both derived from the submit label by the one rule
 *  in `opDialogChrome`. */
function opDialogChromeLabels(
  ctx: WalkContext,
  opName: string,
): { cancelLabel: string; closeLabelExpr: string; successMessage: string } {
  const chrome = opDialogChrome(humanize(opName));
  return {
    cancelLabel: localizedPageChromeText(ctx, chrome.dismiss),
    closeLabelExpr: localizedPageChromeValue(ctx, chrome.close),
    successMessage: localizedPageChromeValue(
      ctx,
      operationToastName(ctx.pack.manifest.sentenceChrome, opName),
    ),
  };
}

/** The id an op form mutates when there is no in-scope record to read it off:
 *  the ROUTE `id` (a `/things/:id` page).  Marking it used is not enough — the
 *  shells gate the whole `id` binding on `usesRouteId` (React destructures
 *  `useParams<{ id: string }>()`, Svelte `$derived(page.params.id ?? "")`, Vue
 *  `route.params.id`), so without the flag every target emitted
 *  `use<Op><Agg>(id ?? "")` against a name it never bound — a TS2304 on the
 *  page.  Same pair `emitDestroyForm` sets for the same reason. */
function routeIdExpr(ctx: WalkContext): string {
  ctx.usedParams.add("id");
  ctx.usesRouteId = true;
  return `id ?? ""`;
}

/** The op form's OWN trigger — what a BARE `OperationForm(…)` (one no `Modal`
 *  wraps) renders.  `emitModal` walks its form child for the recorded state and
 *  DISCARDS the returned markup, rendering `primitive-modal` itself from the
 *  authored trigger; so returning the default trigger here reaches only the
 *  un-wrapped shape, which previously returned `""` and rendered NOTHING — the
 *  page-shell emitted the opener + form component and no call site ever reached
 *  them (React), or `{@render <op>Modal(<op>Form)}` was never emitted at all
 *  (Svelte).  Label/emphasis are the same defaults the state carries. */
function renderBareOperationFormTrigger(
  ctx: WalkContext,
  state: OperationFormState,
  gate: OpGateState | undefined,
) {
  // Deliberately UNGUARDED (no `ctx.pack.templates.has` probe), matching the
  // `emitModal` call site this mirrors.  A probe here would mark
  // `primitive-modal` guarded for the whole `_walker/` scrape in
  // `test/platform/pack-render-reachability.test.ts`, hiding the fact that
  // `emitModal` still renders it unguarded on a format whose packs are not
  // obliged to ship it (angular).  The formats that reach this path — react /
  // vue / svelte — all ship it; angular, feliz and flutter each FORK
  // `renderOperationForm` and never fall through (flutter's decline for the
  // instance-qualified shape is explicit in `flutter-target.ts` for exactly
  // this reason: its procedural pack has no `primitive-modal`, and its
  // missing-renderer fallback is a line comment).
  return renderPrimitive(ctx, "primitive-modal", {
    label: state.triggerLabel,
    emphasisPrimary: true,
    ...opDialogUse(ctx, state),
    testidAttr: "",
    recordVar: isReferencePair(ctx) ? state.recordVar : undefined,
    gateDisabled: gate?.disabledExpr,
    gateReason: gate?.reasonExpr,
  });
}

/** What the use of an operation form's dialog says of it: its name, the record
 *  it writes to and the values the call gives. */
function opDialogUse(ctx: WalkContext, state: OperationFormState): Record<string, unknown> {
  const live = isReferencePair(ctx);
  return {
    aggregateName: operationNameSuffix(state.op, state.agg.name),
    ...opDialogNames(state),
    idExpr: live && !state.write ? state.idExpr : undefined,
    given: live && state.given ? givenObject(state.given) : undefined,
    thenJs: state.thenJs,
  };
}

/** Like `emitFormOfOperation` but addressed by aggregate name +
 *  op name (`OperationForm(of: <Agg>, op: <opName>)`) instead of an
 *  instance-qualified member.  No in-scope record needed — the
 *  mutation hook resolves the id from the route `id`.  The by-name shape for a
 *  hand-written page with no loaded record (the scaffold's Detail op modals are
 *  instance-qualified inside the QueryView data lambda, so they seed from it). */
function emitFormOfOperationByName(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  aggName: string,
  opName: string,
): string {
  const agg = ctx.aggregatesByName.get(aggName);
  const home = ctx.model.homeOfAggregate(aggName);
  if (!agg || !home) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `OperationForm(of: ${aggName}, op: ${opName}): aggregate not found`,
    );
  }
  const op = agg.operations.find((o) => o.name === opName && o.visibility === "public");
  if (!op) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `OperationForm(of: ${aggName}, op: ${opName}): no public operation '${opName}' on ${aggName}`,
    );
  }
  return pushOperationForm(call, ctx, {
    agg,
    op,
    home,
    fields: op.formParams,
    idExpr: routeIdExpr(ctx),
    autoGate: true,
  });
}

/** What a write's call gives, by the field it fills. */
function givenValues(operand: PageApiCallExpr): Map<string, ExprIR> {
  const given = new Map<string, ExprIR>();
  operand.args.forEach((a, i) => {
    const name = operand.argNames?.[i];
    if (name) given.set(name, a);
  });
  return given;
}

/** The aggregates a write changes, each with the id its call gives. */
function subjectsOf(
  operand: PageApiCallExpr,
): { readonly aggregate: string; readonly id: ExprIR | undefined }[] {
  const { pageApiOp: api } = operand;
  const given = givenValues(operand);
  if (api.kind === "operation") return [{ aggregate: api.aggregate, id: given.get("id") }];
  return (api.sent?.form?.subjects ?? []).map((s) => ({
    aggregate: s.aggregate,
    id: given.get(s.param),
  }));
}

/** The read a `use` handle of the page shows that holds the record the form `expr` (or the
 *  `Modal` around it) writes to.  The form opens on that record, so it waits for it;
 *  undefined where the page has bound the record already. */
export function readFillingForm(expr: ExprIR, ctx: WalkContext): PageApiCallExpr | undefined {
  if (expr.kind !== "call" || !ctx.handleReads?.length) return undefined;
  if (expr.name === "Modal") {
    for (const child of expr.args) {
      const read = readFillingForm(child, ctx);
      if (read) return read;
    }
    return undefined;
  }
  const operand = expr.args[0];
  if (expr.name !== "OperationForm" || operand?.kind !== "call") return undefined;
  if (operand.callKind !== "page-api-op") return undefined;
  const subjects = subjectsOf(operand).map((s) => ({
    aggregate: s.aggregate,
    value: s.id && emitExpr(s.id, ctx),
  }));
  if (subjects.length === 0 || recordOfWrite(ctx, subjectsOf(operand))) return undefined;
  return ctx.handleReads.find((read) => {
    const ids = heldRecord(read, "", ctx)?.ids ?? [];
    return subjects.every((s) =>
      ids.some((i) => i.aggregate === s.aggregate && i.value === s.value),
    );
  });
}

/** The form of the write `operand` names (D-FORM-BINDS-ACTION): it asks for the
 *  fields of the request the route parses, without the ones the call gives. */
function emitFormOfWrite(
  call: ExprIR & { kind: "call" },
  operand: PageApiCallExpr,
  ctx: WalkContext,
): string {
  const { pageApiOp: api } = operand;
  const given = givenValues(operand);
  const id = given.get("id");
  const written = recordOfWrite(ctx, subjectsOf(operand));
  if (api.kind === "operation") {
    const agg = ctx.aggregatesByName.get(api.aggregate);
    const record = agg && written;
    const home = ctx.model.homeOfAggregate(api.aggregate);
    const op = agg?.operations.find((o) => o.name === api.verb && o.visibility === "public");
    // A call that names no record is refused (`loom.api-call-argument`).
    if (!agg || !home || !op || !id) {
      return giveUp(
        ctx.target,
        "loom.page-ref-unreachable",
        `OperationForm(${api.apiName}.${operand.name}): operation not found in this UI's reachable contexts`,
      );
    }
    given.delete("id");
    const asked = new Set(op.formParams.map((p) => p.name));
    return pushOperationForm(call, ctx, {
      agg,
      op,
      home,
      fields: [
        ...op.formParams,
        ...op.params.filter((p) => !asked.has(p.name) && given.has(p.name)),
      ],
      idExpr: givenIdExpr(id, ctx),
      ...(record ? { record } : {}),
      seeded: true,
      given,
    });
  }
  const { sent } = api;
  const home = sent && ctx.model.homes.find((h) => h.name === sent.context);
  if (!sent?.form || !home) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `OperationForm(${api.apiName}.${operand.name}): the write is not reachable from this UI`,
    );
  }
  const { subjects, stored } = sent.form;
  const agg = subjects[0] && ctx.aggregatesByName.get(subjects[0].aggregate);
  const record = written;
  const { params } = sent;
  const base = upperFirst(api.operationId);
  return pushOperationForm(call, ctx, {
    ...(agg ? { agg } : {}),
    op: {
      name: api.operationId,
      baseName: base,
      visibility: "public",
      segment: "",
      ifMatch: sent.ifMatch === true,
      params,
      formParams: params,
      storedParams: stored,
      gated: false,
      invariants: [],
    },
    home,
    fields: params,
    ...(record ? { record } : {}),
    seeded: true,
    given,
    write: {
      module: ROUTES_MODULE,
      slug: api.path.slice(API_BASE_PATH.length).split("/")[1] || "api",
    },
  });
}

/** The id a form's call gives, as the string its write takes. */
function givenIdExpr(id: ExprIR, ctx: WalkContext): string {
  const text = emitExpr(id, ctx);
  // The page's own `:id` is absent until the route matches.
  if (text === "id") return routeIdExpr(ctx);
  return id.kind === "ref" && ctx.paramNames.has(id.name) ? `${text} ?? ""` : text;
}

/** An operation form resolved: what it sends, on which record, and what it asks
 *  for. */
interface OpFormTarget {
  /** The aggregate of the record it writes to; absent when the write names
   *  none. */
  readonly agg?: WalkerAggregate;
  readonly op: WalkerOperation;
  readonly home: WalkerHome;
  /** The fields it sends. */
  readonly fields: readonly WalkerParam[];
  /** The record's id, where the write is sent to it (an aggregate's operation);
   *  a routed write carries it as a field. */
  readonly idExpr?: string;
  /** The record it opens on. */
  readonly record?: FormRecord;
  /** Seed each field by its form spec, with or without a record. */
  readonly seeded?: boolean;
  /** The values the call gives. */
  readonly given?: ReadonlyMap<string, ExprIR>;
  /** A write that goes out through `src/api/routes.ts`. */
  readonly write?: OperationFormState["write"];
  /** The trigger disables on the op's `can_<op>` probe by itself. */
  readonly autoGate?: boolean;
}

/** The masked inputs of the form `t`, each with the condition it shows under,
 *  read off the dialog's own `record`.  A value the record answers is one the
 *  caller reads; a field that may be empty answers `null` to everyone, so there
 *  the mask itself is asked, where the session decides it. */
function maskedInputs(
  ctx: WalkContext,
  t: OpFormTarget,
  given: ReadonlyMap<string, ExprIR>,
): ReadonlyMap<string, string> {
  const shownWhen = new Map<string, string>();
  const { record } = t;
  if (!record || !isReferencePair(ctx)) return shownWhen;
  for (const { name, readable } of t.op.maskedParams ?? []) {
    const param = t.op.params.find((p) => p.name === name);
    if (!param || given.has(name) || !record.fields.some((f) => f.name === name)) continue;
    const mayBeEmpty = formFieldSpec(param, ctx.model.formSpecEnv(t.home)).optional;
    const gate =
      mayBeEmpty && readable && ctx.authUi
        ? tryRenderGate(ctx.visitors ? gateForVisitors(readable) : readable, "currentUser")
        : null;
    const answered = `record.${name} != null`;
    shownWhen.set(name, gate ? `(${answered} || (${gate}))` : answered);
  }
  return shownWhen;
}

/** What the form of `t` asks for, its masked inputs at their declared place. */
function withMaskedParams(
  t: OpFormTarget,
  shownWhen: ReadonlyMap<string, string>,
): OpFormTarget["fields"] {
  if (shownWhen.size === 0) return t.fields;
  const own = new Map(t.fields.map((f) => [f.name, f]));
  return t.op.params.flatMap((p) => own.get(p.name) ?? (shownWhen.has(p.name) ? [p] : []));
}

/** Record the state of an operation form for the page shell, and answer its
 *  trigger.  Field rendering is `CreateForm`'s (same preparer and
 *  `field-input-*` templates). */
function pushOperationForm(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  t: OpFormTarget,
): string {
  const { agg, op, home, write } = t;
  const record = t.record?.name;
  const given = new Map([...(t.given ?? [])].filter(([n]) => t.fields.some((f) => f.name === n)));
  // Only the reference pack's op module reads the `onResult:` arms; any other pack would drop
  // them without a trace.
  if (namedArgValue(call, "onResult") && ctx.pack.manifest.name !== "shadcn") {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-invalid",
      `OperationForm: \`onResult:\` renders on the shadcn design pack only`,
    );
  }
  // A masked field a merge-patch update guards is on the form only for a caller
  // who reads it: sending its key is refused to anyone else (403), and left out
  // the stored value stays (`maskedPatchParams`).
  const shownWhen = maskedInputs(ctx, t, given);
  const all = withMaskedParams(t, shownWhen);
  // Op params carry no `optional` flag: form-helpers get one, as the
  // workflow-form variant does.
  const fields = all.filter((f) => !given.has(f.name));
  const fieldsForHelpers = fields.map((f) => ({ ...f, optional: false }));
  // A `this.<field>` param default can seed `defaultValues` from the loaded
  // record, but only when the active pack threads a `record` prop into the
  // op-form component (`seedsOpFormRecord`) AND something reads it.  Inside the
  // component the record is the prop `record`; the trigger passes the rendered
  // in-scope receiver (`order`, or `<hook>.data` for a QueryView data-lambda
  // binding) as that prop.
  //
  // The form's spec also prefills every param named and typed like one of the
  // aggregate's fields from the record (an update form opens on the current
  // values), so the record is threaded for that too.
  const env = ctx.model.formSpecEnv(home);
  const spec = operationFormSpec(
    {
      name: agg?.name ?? "",
      fields: t.record?.fields ?? [],
      stored: op.storedParams ?? [],
      kept: op.keptParams ?? [],
    },
    { name: op.name, formParams: all },
    env,
  );
  const reads = new Set(fields.map((f) => f.name));
  const wantsRecord =
    record !== undefined &&
    ctx.pack.manifest.seedsOpFormRecord === true &&
    (spec.fields.some((f) => reads.has(f.name) && f.prefill.from === "record") ||
      fieldsForHelpers.some((f) => defaultUsesThis(f.default)));
  const seedRecordVar = wantsRecord ? "record" : undefined;
  const asked = isReferencePair(ctx) ? spec.fields.filter((f) => reads.has(f.name)) : [];
  const refused = refusedBlanks(asked).flatMap((b): (RefusedBlank & { shown?: string })[] => {
    const shown = shownWhen.get(b.path.split(".")[0]!);
    if (shown === undefined) return [b];
    // Hidden, it is not sent; shown, the user saw the stored value.
    return b.unless || b.untouched ? [] : [{ ...b, shown }];
  });
  const pathsOf = (all: typeof refused): string =>
    `[${all
      .map(
        ({ path, unless, shown }) =>
          `${shown ? `(${shown}) && ` : unless ? `${unanswered("record", unless)} && ` : ""}${JSON.stringify(path)}`,
      )
      .join(", ")}]`;
  const kept = asked.filter((f) => f.unseen === "kept").map((f) => f.name);
  const required = new Set(asked.filter((f) => !f.optional).map((f) => f.name));
  const untouched = refused.filter((b) => b.untouched);
  const blanks = [
    pathsOf(refused.filter((b) => !b.untouched)),
    ...(untouched.length + kept.length > 0 ? [pathsOf(untouched)] : []),
    ...(kept.length > 0 ? [JSON.stringify(kept)] : []),
  ];
  // A page may hold several forms of one write (`setStatus(status: Approved)`
  // beside `setStatus(status: Rejected)`): each has its own dialog.
  const nth = isReferencePair(ctx)
    ? ctx.formOfs.filter((f) => f.kind === "operation" && f.op.baseName === op.baseName).length + 1
    : 1;
  const slug = write?.slug ?? routeSegmentFor(agg?.name ?? "");
  const testidNamespace =
    stringNamed(call, "testid") ?? `${slug}-op-${op.name}${nth > 1 ? `-${nth}` : ""}`;
  registerOperationFormChrome(ctx);
  const prepared = prepareFormFields(
    ctx,
    [...fields],
    fieldsForHelpers,
    home,
    testidNamespace,
    seedRecordVar,
    (name) => {
      if (!isReferencePair(ctx)) return agg && paramLabelOwner(agg, name);
      if (write) return routedParamLabelOwner(agg, op.name, name, home);
      return agg && opParamLabelOwner(agg, op, name, home, ctx.model);
    },
    t.seeded || record !== undefined
      ? formSeedTs(
          spec,
          home,
          { recordVar: seedRecordVar, instants: takesInstants(ctx) },
          env.payloadFields,
          blanksEnums(ctx),
          new Set(given.keys()),
          shownWhen,
        )
      : undefined,
    false,
    wordChoices(op.invariants),
  );
  const opLabel = write
    ? routedLabel(ctx, op.name)
    : agg && opModelText(ctx, home, agg.name, op.name);
  const moduleOf = (name: string): string => `../api/${lowerFirst(name)}`;
  const apiModule = moduleOf(agg?.name ?? "");
  const module = write?.module ?? apiModule;
  addImport(ctx, module, `${op.baseName}Request`);
  if (!write) addImport(ctx, module, `use${op.baseName}`);
  // The threaded record prop is typed as the aggregate's response type
  // (`<Agg>Response`).  When the instance is a function-top param (a component
  // prop) the shell's props-interface channel already imports it, and a second
  // import would duplicate the binding; a data-lambda binding's type (a page's
  // QueryView `data`) the shell does not import.
  const isParam = record !== undefined && ctx.paramNames.has(record);
  let recordType = `${agg?.name}Response`;
  if (wantsRecord && !isParam && t.record) {
    const { type } = t.record;
    recordType =
      "read" in type
        ? answeredType(ctx, type.read)
        : nameFrom(ctx, moduleOf(type.aggregate), `${type.aggregate}Response`);
  }
  ctx.collectedTestids.add(testidNamespace);
  ctx.collectedTestids.add(`${testidNamespace}-form`);
  ctx.collectedTestids.add(`${testidNamespace}-submit`);
  // The request schema carries every param, a masked merge-patch key the form
  // leaves out included, so its money fields decide the generics.
  const opFormStateType = formStateTypeFor(ctx, module, op.baseName, op.params, home);
  const gate = t.autoGate && agg ? opGateFor(ctx, agg, op) : undefined;
  const recordExpr = record && emitExpr({ kind: "ref", name: record, refKind: "lambda" }, ctx);
  // A row is there while it is rendered; the QueryView's `data &&` guard proves
  // its record present too, but that narrowing doesn't survive into the
  // trigger's onClick closure, so the binding is non-null-asserted.
  const isRow =
    record !== undefined && !ctx.paramTypes?.has(record) && !ctx.heldRecords?.has(record);
  const hides = given.size > 0;
  const state: OperationFormState = {
    kind: "operation",
    // Pack chrome the op-module TEMPLATE bakes in, resolved HERE because this
    // is where a WalkContext exists (the page-shell that renders the template
    // has only the state + pack).
    ...opDialogChromeLabels(ctx, op.name),
    agg: agg ?? NO_AGGREGATE,
    op,
    home,
    formStateType: opFormStateType,
    fields,
    idExpr: t.idExpr ?? "",
    idTargets: prepared.idTargets,
    useController: prepared.useController,
    defaultValuesTs: prepared.defaultValuesTs,
    testidNamespace,
    fieldHtmls: prepared.fieldHtmls.map((html, i) => {
      const { name } = fields[i]!;
      const notes = [
        ...untouched.filter((b) => b.path.split(".")[0] === name).map((b) => b.path),
        ...kept.filter((k) => k === name),
      ].map((path) => {
        const note = nameFrom(ctx, "../lib/unseen-value", "UnseenValue");
        // A member's note stands below its group, so it names the member.
        const member = path.slice(path.lastIndexOf(".") + 1);
        const label = path === name ? "" : ` label="${humanize(member)}"`;
        const input = path.replace(/\.\*/g, "").replaceAll(".", "-");
        const keeps = path === name && kept.includes(name);
        const flags = `${keeps ? " kept" : ""}${keeps && required.has(name) ? " required" : ""}`;
        return `<${note} form={form} path="${path}"${label} testid="${testidNamespace}-input-${input}-unseen"${flags} />`;
      });
      const input = [html, ...notes].join("\n");
      const shown = shownWhen.get(name);
      return shown === undefined ? input : `{${shown} ? (\n<>\n${input}\n</>\n) : null}`;
    }),
    ...([...shownWhen.values()].some((c) => c.includes("currentUser"))
      ? { readsCurrentUser: ctx.visitors ? ("visitor" as const) : ("user" as const) }
      : {}),
    fieldArrays: prepared.fieldArrays,
    onSubmitJs: null,
    // Defaults: the enclosing Modal overrides from its trigger.
    triggerLabel: opLabel?.markup ?? humanize(op.name),
    triggerPrimary: true,
    ...(opLabel ? { opLabel } : {}),
    ...(wantsRecord
      ? {
          recordVar: isParam || isRow ? recordExpr : `${recordExpr}!`,
          recordType,
          versioned: t.record?.fields.some((f) => f.name === "rowVersion") === true,
        }
      : {}),
    ...(refused.length + kept.length > 0
      ? {
          refusedBlanks: blanks.join(", "),
          refusingBlanks: nameFrom(ctx, "../lib/zod-resolver", "refusingBlanks"),
        }
      : {}),
    ...(recordExpr ? { record: recordExpr } : {}),
    gate: gate && { ...gate, hook: nameFrom(ctx, apiModule, gate.hook) },
    ...renderFormResult(ctx, namedArgValue(call, "onResult")),
    ...(write ? { write } : {}),
    ...(nth > 1 ? { nth } : {}),
    ...(isReferencePair(ctx) ? { local: writeLocal(ctx, op.name, nth) } : {}),
    ...(hides
      ? {
          givenError: nameFrom(ctx, "../lib/form-failure", "givenFieldError"),
          given: [...given].map(([name, e]) => ({
            name,
            label: humanize(name),
            value: givenValueExpr(e, spec.fields.find((f) => f.name === name)!, ctx),
          })),
        }
      : {}),
  };
  const then = isReferencePair(ctx) ? namedArgValue(call, "then") : undefined;
  if (then) state.thenJs = emitActionThen(then, ctx);
  ctx.formOfs.push(state);
  // An enclosing `Modal` discards this and renders its own authored trigger; a
  // BARE form keeps it, so the shell-emitted opener/component is actually
  // reachable.
  return renderBareOperationFormTrigger(ctx, state, gate);
}

/** The page's local for the hook of a write its form sends.  A page declares many
 *  names besides (`navigate`, `deleteOrder`, its reads and state) and calls
 *  `window.confirm`, and a command may be named like any of them, so the local
 *  says what it is and steps aside for a name the author gave. */
function writeLocal(ctx: WalkContext, op: string, nth: number): string {
  const taken = (name: string): boolean =>
    ctx.stateNames.has(name) ||
    ctx.paramNames.has(name) ||
    ctx.derivedNames?.has(name) === true ||
    ctx.awaiting?.has(name) === true;
  let local = `${lowerFirst(op)}${nth > 1 ? nth : ""}Write`;
  while (taken(local)) local += "_";
  return local;
}

/** The record of a write that names none. */
const NO_AGGREGATE: WalkerAggregate = {
  name: "",
  fields: [],
  parts: [],
  contains: [],
  operations: [],
  display: false,
  destroyable: false,
};

/** A value the call gives for a field, as the field's request type. */
function givenValueExpr(e: ExprIR, field: FormFieldSpec, ctx: WalkContext): string {
  if (field.kind === "ref" || field.kind === "optionalRef") return givenIdExpr(e, ctx);
  // A bare number given to a money field is a money literal.
  return field.kind === "money" && e.kind === "literal" && (e.lit === "int" || e.lit === "decimal")
    ? emitExpr({ kind: "literal", lit: "money", value: e.value }, ctx)
    : emitExpr(e, ctx);
}

/** What a form of a write no aggregate operation stands behind calls it: the
 *  write's own name, as a sentence. */
function routedLabel(ctx: WalkContext, operation: string): { markup: string; expr: string } {
  const name = sentenceChromeName("operationLabel", operation);
  return { markup: localizedPageChromeText(ctx, name), expr: localizedPageChromeValue(ctx, name) };
}

/** The statements an `OperationForm`'s `onResult:` arms run (`ir/plan/form-result.ts`): the
 *  success arm after the write resolves, each error arm when the write fails with that
 *  variant's problem body.  The body names its variant by `type` (`errorVariantResponse`), so
 *  the arms are told apart by the record, never by status. */
function renderFormResult(
  ctx: WalkContext,
  onResult: ExprIR | undefined,
): { onResultSuccessJs?: string; onResultCatchJs?: string; onResultReadsResponse?: boolean } {
  const plan = onResult ? formResultPlanOf(onResult) : undefined;
  if (!plan) return {};
  const run = (arm: (typeof plan.arms)[number]): string => {
    const effect = arm.effect;
    if (!effect) return "";
    // The arm's binding is a JS local of the same name while its message renders.
    const armCtx =
      arm.binding === undefined
        ? ctx
        : { ...ctx, lambdaParams: extendLambdaParams(ctx, arm.binding, arm.binding) };
    const message = emitExpr(effect.message, armCtx);
    if (armCtx !== ctx) propagateChildFlags(ctx, armCtx);
    return `${packName(ctx, "form-op-module", "sonnerToast")}.${arm.isError ? "error" : "success"}(${message});`;
  };
  const success = plan.arms.find((a) => !a.isError);
  // A refused write throws, so what is answered is the success variant.
  const answered = (arm: (typeof plan.arms)[number]): string => {
    const tag = JSON.stringify(variantTag(arm.type));
    return `(result as Extract<typeof result, { type: ${tag} }>)${arm.carried ? ".value" : ""}`;
  };
  const caught = plan.arms
    .filter((a) => a.isError)
    .map((a) => {
      const bind = a.binding ? `const ${a.binding} = problem; ` : "";
      const type = JSON.stringify(errorVariantResponse(a.variant).type);
      return `if (problem?.type === ${type}) { ${bind}${run(a)} return; }`;
    });
  return {
    ...(success
      ? {
          // The `Ok` arm reads no response: there is none.
          ...(success.ok ? {} : { onResultReadsResponse: true }),
          onResultSuccessJs: `${success.binding ? `const ${success.binding} = ${answered(success)}; ` : ""}${run(success)}\n                setOpen(false);`,
        }
      : {}),
    ...(caught.length > 0
      ? {
          onResultCatchJs: ["const problem = (e as { body?: any }).body;", ...caught].join(
            "\n                ",
          ),
        }
      : {}),
  };
}

interface PreparedForm {
  idTargets: WalkerAggregate[];
  useController: boolean;
  defaultValuesTs: string;
  fieldHtmls: string[];
  /** Field-array (`X[]` of a value-object) fields the form hosts — the module
   *  template hoists one `useFieldArray` per entry; a dynamic-row field template
   *  renders the repeatable rows.  Empty for forms with no object arrays. */
  fieldArrays: FieldArraySpec[];
}

/** One `useFieldArray`-backed field the module template must hoist. */
interface FieldArraySpec {
  /** RHF field name / array path (`items`). */
  name: string;
  /** Pascal-cased name for the hoisted vars (`Items` → `itemsFields` /
   *  `appendItems` / `removeItems`). */
  pascal: string;
}

/** Shared field preparation for all three Form variants.  Resolves the
 *  `X id` targets / `Controller` need / RHF default-values literal,
 *  prepares each field's view-model (driving its `field-input-*`
 *  template), and registers the universal RHF imports, the per-idTarget
 *  `use<X>List` imports, the per-field template imports, and the per-field
 *  testids.  Import insertion order is irrelevant (the import block is
 *  sorted on render), so callers register their variant-specific
 *  request/hook import separately; the per-field testids are added here
 *  because that ordering is identical across variants. */
/** Whether this target's enum inputs start with nothing chosen (the reference
 *  frontend and pack; a frozen one keeps its pre-selected first value). */
function blanksEnums(ctx: WalkContext): boolean {
  return isReferencePair(ctx);
}

/** A picker whose options did not load has nothing to pick, and says why. */
function pickerFailure(ctx: WalkContext, read: string, testId: string): string {
  return `{ ${read}.isError && (<${nameFrom(ctx, "../lib/read-failure", "ReadFailure")} error={${read}.error} onRetry={() => { void ${read}.refetch(); }} className="text-sm text-destructive" testid="${testId}-failure" />) }`;
}

/** Whether the pack's datetime control takes an instant. */
const takesInstants = (ctx: WalkContext): boolean => ctx.pack.manifest.datetimeInput === "instant";

const isNavigation = (then: ExprIR): boolean => then.kind === "call" && then.name === "navigate";

/** Where a form goes once a record of the aggregate routed under `segment` is
 *  created: its page, else its list, else nowhere, with the form emptied for the
 *  next one.  Asked where the ui's routes decide it; a frozen target opens the
 *  record's page whether the ui has one or not. */
function landingOf(ctx: WalkContext, segment: string): "record" | "list" | "stay" {
  if (recordRoute(ctx, segment)) return "record";
  return listRoute(ctx, segment) ? "list" : "stay";
}

function prepareFormFields(
  ctx: WalkContext,
  fields: { name: string; type: TypeIR }[],
  fieldsForHelpers: { name: string; type: TypeIR; optional: boolean; default?: ExprIR }[],
  home: WalkerHome,
  testidNamespace: string,
  seedRecordVar: string | undefined,
  /** The model type each input's label is keyed under (by input name), for
   *  its identity-keyed text; a name it maps to `undefined` keeps the
   *  humanized English. */
  labelOwnerOf: (name: string) => LabelOwner | undefined,
  /** The form's `defaultValues` literal when the caller builds it from a
   *  FormSpec; absent ⇒ the declared-default / type-zero seed. */
  defaultValuesSeed?: string,
  /** The fields are an aggregate's create request (`FieldInput.createInput`):
   *  a default the server would fill is computed when the form opens. */
  createInput = false,
  /** The inputs that take one word of a fixed list (`wordChoices`). */
  choices: ReadonlyMap<string, readonly string[]> = new Map(),
): PreparedForm {
  const aggregatesByNameMut = new Map(ctx.aggregatesByName);
  const payloadFields = ctx.model.formSpecEnv(home).payloadFields;
  // React declares an option query only for a field that reads it.
  const idTargets = idTargetsInFields(
    fieldsForHelpers,
    home,
    aggregatesByNameMut,
    payloadFields,
    ctx.target.framework === "react",
  );
  const useController = needsController(fieldsForHelpers, home, aggregatesByNameMut, payloadFields);
  // A `this.<field>` op-param default seeds as `<seedRecordVar>.<field>` only
  // when the caller passes a record var in scope at the seed site (op forms on
  // record-threading packs); otherwise it falls back to the type-zero seed.
  const defaultValuesTs =
    defaultValuesSeed ??
    initialValuesTs(
      fieldsForHelpers,
      home,
      { recordVar: seedRecordVar, instants: takesInstants(ctx) },
      createInput ? clientSeedsJs(ctx, home, fieldsForHelpers) : undefined,
      payloadFields,
      blanksEnums(ctx),
    );
  const fieldVMs = fields.map((f) => {
    const vm = prepareFormFieldVM(
      f.name,
      f.type,
      home,
      `${testidNamespace}-input-${f.name}`,
      aggregatesByNameMut,
      ctx.model,
      labelOwnerOf(f.name),
      blanksEnums(ctx),
    );
    const words = choices.get(f.name);
    // A choice of words renders as the pack's select on the reference frontend
    // and pack; a frozen one keeps the text input.
    return words && blanksEnums(ctx)
      ? { ...vm, template: "field-input-enum-select", enumValuesJson: JSON.stringify(words) }
      : vm;
  });
  // RHF + zodResolver are universal across all React packs; the
  // per-idTarget hook paths are dynamic per-aggregate.  Per-field input
  // components come from each `field-input-*` template's import
  // declaration in pack.json (recursing into value-object children).
  // Form-runtime imports are framework-shaped: RHF for TSX targets,
  // nothing for runes-based Svelte (the pack's form-of-decls template
  // imports `createForm` itself).  Optional seam with the RHF fallback
  // so TSX/Vue output is unchanged.  A React form takes its `zodResolver` from
  // the project's `src/lib/zod-resolver.ts`, which keeps each issue's catalog
  // code on the field error so the error localizes when it renders.
  const formImports = ctx.target.formRuntimeImports?.(useController) ?? [
    { from: FORM_RUNTIME, named: useController ? ["useForm", "Controller"] : ["useForm"] },
    ctx.target.framework === "react"
      ? { from: "../lib/zod-resolver", named: ["zodResolver"] }
      : { from: "@hookform/resolvers/zod", named: ["zodResolver"] },
  ];
  for (const imp of formImports) {
    for (const n of imp.named) addImport(ctx, imp.from, n);
  }
  for (const t of idTargets) {
    addImport(ctx, `../api/${lowerFirst(t.name)}`, `use${t.name}Options`);
  }
  for (const vm of fieldVMs) registerFormFieldImports(ctx, vm);
  // Pack chrome the field templates share (M-T1.11): the id/enum picker's
  // "Select…" placeholder.  Built once per form and handed to every field — a
  // template that renders no picker simply ignores the key.
  //
  // Under i18n this is a `t("chrome.selectPlaceholder", …)` binding; the key
  // reaches the catalog through `FORM_CHROME`, which is merged only for an
  // ALREADY-i18n-enabled UI.  Both sides therefore answer the same question
  // (`ctx.i18nPrefix` is set iff the UI is enabled), so a form can never emit a
  // binding the catalog lacks — nor drag the runtime into an app that has
  // nothing else to translate.
  const fieldChrome = {
    selectPlaceholderAttr: selectPlaceholderAttr(ctx),
    ...(isReferencePair(ctx)
      ? {
          yesText: localizedPageChromeText(ctx, "yes"),
          noText: localizedPageChromeText(ctx, "no"),
        }
      : {}),
    // A dynamic-row field's add button reads as one whole sentence per element
    // type ("Add line"), never an "Add {item}" frame.
    addItemLabelFor: (element: string) =>
      localizedPageChromeText(ctx, sentenceChromeName("addItem", element)),
    // Each field's identity-keyed label / enum option labels.
    fieldTokens: (vm: FormFieldVM) => formFieldModelTextTokens(ctx, vm),
    partName: (part: string) =>
      part === "Controller"
        ? (ctx.pack.references && ctx.target.reference?.(FORM_RUNTIME, part)) || part
        : packName(ctx, "field-input-string", part),
    optionalGroup: optionalGroupRendererFor(ctx.target.framework),
    arrayInput: arrayInputRendererFor(ctx.target.framework, isReferencePair(ctx)),
    rowBinding: rowBinderFor(ctx.target.framework),
    formControl: ctx.pack.manifest.formControl,
    ...(isReferencePair(ctx)
      ? {
          optionsFailure: (read: string, testId: string) => pickerFailure(ctx, read, testId),
        }
      : {}),
  };
  const fieldHtmls = fieldVMs.map((vm) => renderFormField(vm, ctx.pack, fieldChrome));
  // The one part of a scalar list's field that a form does not import already.
  if (isReferencePair(ctx) && fieldVMs.some((vm) => vm.arrayInput?.kind === "scalar"))
    addImportsForPrimitive(ctx, "field-input-string");
  if (fieldHtmls.some((h) => h.includes(`${FIELD_ERROR_TEXT}(`))) {
    addImport(ctx, "../lib/field-error", FIELD_ERROR_TEXT);
  }
  for (const vm of fieldVMs) ctx.collectedTestids.add(vm.testId);
  // Field-arrays (`X[]` of a value-object) → one `useFieldArray` per field.  The
  // hook needs `control`, so it forces the controller on; a `useFieldArray`
  // import joins the RHF set (TSX targets only — the pack renders the rows).
  const fieldArrays: FieldArraySpec[] = fieldVMs
    .filter((vm) => vm.rowFields && vm.rowFields.length > 0)
    .map((vm) => ({ name: vm.path, pascal: upperFirst(vm.path) }));
  if (fieldArrays.length > 0 && !ctx.target.formRuntimeImports) {
    addImport(ctx, FORM_RUNTIME, "useFieldArray");
  }
  return {
    idTargets,
    useController: useController || fieldArrays.length > 0,
    defaultValuesTs,
    fieldHtmls,
    fieldArrays,
  };
}

/** The seeds of a create form's fields the form computes when it opens
 *  (`FormPrefill.client`, D-FORM-PREFILL): `now()` from the clock in the
 *  input's format, a `currentUser` expression rendered through the target's
 *  claims seam and read off the session.  Without a session (no `auth: ui`)
 *  a session field keeps its zero. */
function clientSeedsJs(
  ctx: WalkContext,
  home: WalkerHome,
  fields: readonly { name: string; type: TypeIR; optional: boolean; default?: ExprIR }[],
): Map<string, (zero: string) => string> {
  const env = ctx.model.formSpecEnv(home);
  const seeds = new Map<string, (zero: string) => string>();
  for (const f of fields) {
    const spec = formFieldSpec({ ...f, createInput: true }, env);
    if (!clientPrefilled(spec)) continue;
    const expr = spec.prefill.expr;
    if (clientPrefillSource(expr) === "clock") {
      seeds.set(f.name, () => clockInputJs(spec.kind, takesInstants(ctx)));
      continue;
    }
    if (!ctx.authUi) continue;
    const read = emitExpr(expr, ctx);
    seeds.set(
      f.name,
      (zero) => sessionPrefillJs(ctx.target.framework, read, zero, ctx.visitors) ?? zero,
    );
  }
  return seeds;
}

/** Walk an optional `onSubmit:` lambda into the handler-body string,
 *  rebinding its source param to `values` and exposing the form's
 *  shell-locals (the mutation hook + RHF handles + per-idTarget query
 *  hooks) so refs resolve.  Returns null when there's no `onSubmit:`
 *  (callers then emit the pack's default submit body). */
function emitFormOnSubmit(
  ctx: WalkContext,
  call: ExprIR & { kind: "call" },
  idTargets: WalkerAggregate[],
  mutationLocal: string,
): string | null {
  // A named-action reference (`onSubmit: setCustomer`) binds the hoisted
  // handler the page-shell emits from `page.actions` (named-actions-and-
  // stores.md, Proposal A Stage 1): the submit body is a single call to it.
  // A nullary action (a Form `into:` two-way binding) is called with no arg;
  // a single-payload action receives the form's `values`.  The validator
  // (`loom.action-payload-mismatch`) gates that arity at the IR level.
  const onSubmitAction = actionRefArg(call, "onSubmit");
  if (onSubmitAction) {
    const arg = onSubmitAction.paramType ? "values" : "";
    return `{ ${handlerLocal(onSubmitAction, ctx)}(${arg}); }`;
  }
  const onSubmit = lambdaArg(call, "onSubmit");
  if (!onSubmit) return null;
  const shellLocals = new Set<string>([
    mutationLocal,
    "register",
    "handleSubmit",
    "control",
    "errors",
    ...idTargets.map((t) => idTargetHookVar(t)),
  ]);
  const childCtx: WalkContext = {
    ...ctx,
    lambdaParams: extendLambdaParams(ctx, onSubmit.param, "values"),
    shellLocals,
  };
  let onSubmitJs: string | null = null;
  if (onSubmit.body) {
    onSubmitJs = emitExpr(onSubmit.body, childCtx);
  } else if (onSubmit.block && onSubmit.block.length > 0) {
    const stmts = onSubmit.block.map((s) => emitStmt(s, childCtx)).join(" ");
    onSubmitJs = `{ ${stmts} }`;
  }
  propagateChildFlags(ctx, childCtx);
  return onSubmitJs;
}

interface FormSubmitConfig {
  mutationCall: string;
  successMessage: string;
  redirectStmt: string;
  submitPendingExpr: string;
  submitLabel: string;
  /** Where the form leads after an earlier submit whose answer was lost was
   *  saved, or may have been. */
  earlierHref?: string;
}

/** Shared render for the inline create/run forms (`CreateForm(of:)` and
 *  `WorkflowForm(runs:)`): emits the pack's default submit body when no explicit
 *  `onSubmit:` was given, then renders the `primitive-form-of` shell.
 *  The op-form variant (`OperationForm(<instance>.<operation>)`) does NOT use this — it emits
 *  no inline JSX; its shell component is rendered from the recorded
 *  OperationFormState by the page shell. */
function renderFormOfPrimitive(
  ctx: WalkContext,
  call: ExprIR & { kind: "call" },
  depth: number,
  testidNamespace: string,
  fieldHtmls: string[],
  onSubmitJs: string | null,
  cfg: FormSubmitConfig,
): string {
  // The default submit body references the pack's toast lib
  // (`notifications.show` on mantine, `toast.success` on shadcn, …);
  // each pack declares the matching import under
  // `imports["form-default-onsubmit"]`, registered only when this
  // branch actually fires.
  if (onSubmitJs === null) {
    addImportsForPrimitive(ctx, "form-default-onsubmit");
  }
  registerFormFailure(ctx);
  if (isReferencePair(ctx)) addImport(ctx, "../lib/write", "useFormWrite");
  const submitBody =
    onSubmitJs !== null
      ? onSubmitJs
      : ctx.pack.render("form-default-onsubmit", {
          mutationCall: cfg.mutationCall,
          successMessage: cfg.successMessage,
          redirectStmt: cfg.redirectStmt,
        });
  return renderPrimitive(ctx, "primitive-form-of", {
    fieldHtmls,
    submitBody,
    submitTestid: `${testidNamespace}-submit`,
    errorTestid: `${testidNamespace}${FORM_ERROR_TESTID_SUFFIX}`,
    submitPendingExpr: cfg.submitPendingExpr,
    submitLabel: cfg.submitLabel,
    earlierHref: cfg.earlierHref,
    testidAttr: testidAttr(call, ctx),
    indent: "  ".repeat(depth + 1),
    innerIndent: "  ".repeat(depth + 2),
    deepIndent: "  ".repeat(depth + 3),
    deeperIndent: "  ".repeat(depth + 4),
    closeIndent: "  ".repeat(depth),
  });
}

function emitFormOfAggregate(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const ofArg = namedArgValue(call, "of");
  const aggName =
    ofArg && ofArg.kind === "ref"
      ? ofArg.name
      : ofArg && ofArg.kind === "literal" && ofArg.lit === "string"
        ? ofArg.value
        : undefined;
  if (!aggName) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `CreateForm(of: …): missing 'of:' aggregate ref`,
    );
  }
  const agg = ctx.aggregatesByName.get(aggName);
  const home = ctx.model.homeOfAggregate(aggName);
  if (!agg || !home) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `CreateForm(of: ${aggName}): aggregate not found in this UI's reachable contexts`,
    );
  }
  // The form renders the create request: the declared create command record
  // (`createRequestFields`), the same record the api module's
  // `Create<Agg>Request` schema, the page object and every backend's create
  // command read.  So a server-owned field (`protected`/`stamped`/`token`/`internal`) or
  // an event-sourced aggregate's folded state never surfaces as an input.
  // On the reference framework optional fields render too: an optional input
  // submits `null` until it is filled, and the scaffold has no edit page that
  // could set it later.  Frozen frameworks keep the required-only form (their
  // output is locked; a `null` seed does not type-check against their state).
  // An optional value object is the exception everywhere: it renders as an
  // opt-in group that submits `null` until the user adds it.
  const authored = isReferencePair(ctx) ? authoredCreateOf(ctx, call, agg.name) : undefined;
  const request = authored?.fields ?? ctx.model.createRequestFields(home, agg);
  const fields =
    ctx.target.framework === "react"
      ? [...request]
      : request.filter(
          (f) => !f.optional || (f.type.kind === "optional" && f.type.inner.kind === "valueobject"),
        );
  const testidNamespace = stringNamed(call, "testid") ?? `${routeSegmentFor(agg.name)}-new`;
  // The pack's `primitive-form-of` imports cover the form-shell
  // components (Stack/Button/Group on Mantine, equivalents elsewhere).
  addImportsForPrimitive(ctx, "primitive-form-of");
  const prepared = prepareFormFields(
    ctx,
    fields,
    fields,
    home,
    testidNamespace,
    undefined,
    (name) => (authored ? paramLabelOwner(agg, name) : agg.name),
    undefined,
    true,
    wordChoices(ctx.model.createInvariants(home, agg)),
  );
  const apiModule = authored ? ROUTES_MODULE : `../api/${lowerFirst(agg.name)}`;
  const requestBase = authored ? upperFirst(authored.operationId) : `Create${agg.name}`;
  addImport(ctx, apiModule, `${requestBase}Request`, ...(authored ? [] : [`useCreate${agg.name}`]));
  ctx.collectedTestids.add(`${testidNamespace}-submit`);
  const onSubmitJs = emitFormOnSubmit(ctx, call, prepared.idTargets, "create");
  // Gate on the FULL create request, not the `!optional`-filtered `fields`
  // the form RENDERS.  The generic has to describe what `zodResolver` parses —
  // `Create<Agg>Request`, built by `api-module.ts` from the same unfiltered
  // request — and that is also the set its `dualTypeAliases` gate reads.  An
  // aggregate whose only money field is OPTIONAL takes the dual alias, so the
  // filtered list would disagree with the schema.
  const createFormStateType = formStateTypeFor(ctx, apiModule, requestBase, request, home);
  ctx.formOfs.push({
    kind: "aggregate",
    agg,
    home,
    formStateType: createFormStateType,
    fields,
    idTargets: prepared.idTargets,
    useController: prepared.useController,
    defaultValuesTs: prepared.defaultValuesTs,
    testidNamespace,
    fieldHtmls: prepared.fieldHtmls,
    fieldArrays: prepared.fieldArrays,
    onSubmitJs,
    ...(authored ? { write: { module: apiModule, operationId: authored.operationId } } : {}),
  });
  const slug = routeSegmentFor(agg.name);
  // `then:` replaces the default of opening the new record.
  const thenArg = namedArgValue(call, "then");
  const opens = landingOf(ctx, slug);
  // The author's command opens the new record when it answers its id.
  const landing = thenArg
    ? undefined
    : opens === "record" && authored && !authored.createdId
      ? listRoute(ctx, slug)
        ? "list"
        : "stay"
      : opens;
  // A refused create throws, so what is answered is the success variant.
  const tag = authored?.createdId?.tag;
  const idOf = (created: string): string => {
    if (!authored) return `${created}.id`;
    return tag
      ? `(${created} as Extract<typeof ${created}, { type: ${JSON.stringify(tag)} }>).value`
      : created;
  };
  const toRecord = (id: string): string =>
    atRecord(recordRoute(ctx, slug) ?? `/${slug}/:id`, `\${${id}}`);
  const redirectStmt =
    thenArg && onSubmitJs === null
      ? // The form that stays on the page is emptied for the next record.
        `${isNavigation(thenArg) ? "" : "form.reset(); "}${emitActionThen(thenArg, ctx)}`
      : landing === "list"
        ? `${navigator(ctx)}(${JSON.stringify(listRoute(ctx, slug))})`
        : landing === "stay"
          ? "form.reset()"
          : `${navigator(ctx)}(\`${toRecord(idOf("created"))}\`)`;
  const send = sendOf(ctx);
  return renderFormOfPrimitive(ctx, call, depth, testidNamespace, prepared.fieldHtmls, onSubmitJs, {
    ...earlierLink(
      ctx,
      "create",
      landing === "record" ? toRecord(idOf("create.earlier.saved")) : undefined,
      listRoute(ctx, slug),
    ),
    mutationCall:
      thenArg || landing === "list" || landing === "stay"
        ? `await create.${send}(values);`
        : `const created = await create.${send}(values);`,
    // `then:` says what follows, in place of the toast too.
    successMessage:
      onSubmitJs === null && !thenArg
        ? localizedPageChromeValue(ctx, sentenceChromeName("created", agg.name))
        : "",
    redirectStmt,
    submitPendingExpr: "create.isPending",
    submitLabel: opModelText(ctx, home, agg.name, "create")?.markup ?? "Create",
  });
}

/** `WorkflowForm(runs: <wf>)` walker variant.  Same per-field
 *  preparer + same outer <form> JSX as the aggregate form, but
 *  the shell wires a workflow request type + mutation hook + a
 *  default redirect to `/workflows`. */
function emitFormRuns(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
  runsArg: ExprIR,
): string {
  const wfName =
    runsArg.kind === "ref"
      ? runsArg.name
      : runsArg.kind === "literal" && runsArg.lit === "string"
        ? runsArg.value
        : undefined;
  if (!wfName) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `WorkflowForm(runs: …): missing 'runs:' workflow ref`,
    );
  }
  const workflow = ctx.workflowsByName.get(wfName);
  const home = ctx.model.homeOfWorkflow(wfName);
  if (!workflow || !home) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `WorkflowForm(runs: ${wfName}): workflow not found in this UI's reachable contexts`,
    );
  }
  const fields = [...workflow.params];
  // form-helpers expect `{ name, type, optional }` rows; workflow
  // params don't carry an `optional` flag so we adapt here.  All
  // workflow params are treated as required (matches the scaffold
  // workflow-form builder, which doesn't filter them either).
  const fieldsForHelpers = fields.map((f) => ({ ...f, optional: false }));
  const testidNamespace = stringNamed(call, "testid") ?? `workflow-${snake(workflow.name)}`;
  addImportsForPrimitive(ctx, "primitive-form-of");
  const prepared = prepareFormFields(
    ctx,
    fields,
    fieldsForHelpers,
    home,
    testidNamespace,
    undefined,
    () => workflow.name,
  );
  // Identifier base for the workflow's whole frontend surface, minted against
  // the SAME universe the api-module emitter resolves against (the frontend's
  // aggregates + workflows), so the import names the symbol `api/workflows.ts`
  // really exported — see `ir/util/request-names.ts`.  One no command starts
  // claims no base, so it keeps its own name.
  const wfPascalForImport = workflow.requestBase ?? upperFirst(workflow.name);
  addImport(
    ctx,
    "../api/workflows",
    `${wfPascalForImport}Request`,
    `use${wfPascalForImport}Workflow`,
  );
  ctx.collectedTestids.add(`${testidNamespace}-submit`);
  const onSubmitJs = emitFormOnSubmit(ctx, call, prepared.idTargets, "run");
  // A started instance has a page of its own; otherwise a run that answers the
  // created record's id opens that record.
  const landing = workflowLanding(workflow, isReferencePair(ctx) ? ctx.pageRoutes : undefined);
  const resultRoute = landing.kind === "record" ? landing.route : undefined;
  const redirectStmt =
    landing.kind === "instance"
      ? `${navigator(ctx)}(\`${landing.route.replace("/:id", `/\${encodeURIComponent(String(values.${workflow.instanceKey}))}`)}\`)`
      : resultRoute
        ? `${navigator(ctx)}(\`${atRecord(resultRoute, "${result}")}\`)`
        : landing.kind === "index"
          ? `${navigator(ctx)}("/workflows")`
          : "form.reset()";
  const wfFormStateType = formStateTypeFor(
    ctx,
    "../api/workflows",
    wfPascalForImport,
    fields,
    home,
  );
  ctx.formOfs.push({
    kind: "workflow",
    workflow,
    requestBase: wfPascalForImport,
    home,
    formStateType: wfFormStateType,
    fields,
    idTargets: prepared.idTargets,
    useController: prepared.useController,
    defaultValuesTs: prepared.defaultValuesTs,
    testidNamespace,
    fieldHtmls: prepared.fieldHtmls,
    fieldArrays: prepared.fieldArrays,
    onSubmitJs,
  });
  const send = sendOf(ctx);
  return renderFormOfPrimitive(ctx, call, depth, testidNamespace, prepared.fieldHtmls, onSubmitJs, {
    ...earlierLink(
      ctx,
      "run",
      resultRoute ? atRecord(resultRoute, "${run.earlier.saved}") : undefined,
      listRoute(ctx, "workflows"),
    ),
    mutationCall: resultRoute
      ? `const result = await run.${send}(values);`
      : `await run.${send}(values);`,
    successMessage:
      onSubmitJs === null
        ? localizedPageChromeValue(
            ctx,
            workflowToastName(ctx.pack.manifest.sentenceChrome, workflow.name),
          )
        : "",
    redirectStmt,
    submitPendingExpr: "run.isPending",
    submitLabel:
      workflowRunModelText(ctx, home, workflow.name) ??
      workflowRunDefault(workflow.name, isReferencePair(ctx)),
  });
}

/** `Form(<instance>.<operation>)` — records an OperationFormState
 *  and emits no inline JSX.  The enclosing `Modal` primitive
 *  renders the trigger button; the shell emits the module-scope
 *  `<Op>Form` component + `open<Op>Modal` opener + the page-scope
 *  `const <op> = use<Op><Agg>(<idExpr>)` mutation hook from the
 *  recorded state.  Field rendering is byte-identical to
 *  `CreateForm(of:)` (same preparer + `field-input-*` templates). */
function emitFormOfOperation(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  receiver: ExprIR,
  opName: string,
): string {
  const instanceName = receiver.kind === "ref" ? receiver.name : undefined;
  const aggName = instanceName ? ctx.paramTypes?.get(instanceName) : undefined;
  if (!instanceName || !aggName) {
    // A ROW binding (`For`/`Table`/`DataGrid` over a list query) is a known
    // aggregate instance — `ctx.listRowAggregates` holds its type — but it is
    // NOT an op-form instance: the mutation hook this primitive records is
    // hoisted to function top by the page shell, and a row binding only exists
    // inside the iteration callback.  Say which of the two refusals this is, so
    // the reader of the generated page is not told a resolvable name is
    // unresolvable.
    const rowAgg = instanceName ? ctx.listRowAggregates?.get(instanceName) : undefined;
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      rowAgg
        ? `Form(${instanceName}.${opName}): '${instanceName}' binds a ROW of ${rowAgg}; an operation form needs an instance in scope where the mutation hook is declared (a page/component param, or a single-record QueryView 'data:' binding) — not a per-row one`
        : `Form(${instanceName ?? "?"}.${opName}): '${instanceName ?? "?"}' is not an in-scope aggregate instance`,
    );
  }
  const agg = ctx.aggregatesByName.get(aggName);
  const home = ctx.model.homeOfAggregate(aggName);
  if (!agg || !home) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `Form(${instanceName}.${opName}): aggregate ${aggName} not found`,
    );
  }
  const op = agg.operations.find((o) => o.name === opName && o.visibility === "public");
  if (!op) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `Form(${instanceName}.${opName}): no public operation '${opName}' on ${agg.name}`,
    );
  }
  // The form writes to the record it names, whichever id that was read by.  A
  // render-lambda binding (a `QueryView`'s `data`) is the query's answer, absent
  // until it arrives, where the hooks at function top read it.  The frozen
  // frameworks bind the mutation itself there, to the route's `id`.
  const instance = emitExpr(receiver, ctx);
  const idExpr = ctx.paramNames.has(instanceName)
    ? `${instance}.id`
    : isReferencePair(ctx)
      ? `${instance}?.id ?? ""`
      : routeIdExpr(ctx);
  return pushOperationForm(call, ctx, {
    agg,
    op,
    home,
    fields: op.formParams,
    idExpr,
    record: aggregateRecord(instanceName, agg),
    autoGate: true,
  });
}

/** Whether a param default reads `this` (so it seeds from the loaded record) —
 *  the exact `this`-reaching subset {@link renderDefaultSeed} renders against a
 *  record var (`this.<field>`, plus paren/unary wrappers). */
function defaultUsesThis(e: ExprIR | undefined): boolean {
  if (!e) return false;
  switch (e.kind) {
    case "this":
      return true;
    case "member":
      return defaultUsesThis(e.receiver);
    case "paren":
      return defaultUsesThis(e.inner);
    case "unary":
      return defaultUsesThis(e.operand);
    // `false` for every other kind, and exactly right rather than merely safe:
    // this predicate MIRRORS `renderDefaultSeed`
    // (`src/generator/_frontend/default-seed.ts`), whose client-evaluable subset
    // is `literal | ref | this | member | paren | unary` and nothing else.  A
    // default of any other shape renders `null` there — the form keeps its
    // type-zero seed and needs no `record` prop — so answering `true` here would
    // thread a prop nothing reads.  The two vocabularies must move together,
    // which is what the `never` below enforces.
    case "exists":
    case "action-ref":
    case "authz-filter":
    case "binary":
    case "call":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "match":
    case "method-call":
    case "new":
    case "object":
    case "ref":
    case "coalesce":
    case "ternary":
      return false;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      return false;
    }
  }
}

/** State-controlled modal: `Modal { <children>, open: <stateBool>, title: "…" }`
 *  — a dialog whose visibility is a page `state` field (distinct from the
 *  operation-form modal).  Reuses the input-bindables' state-ref plumbing: the
 *  `open:` ref marks `usesState` so the page emits `useState`, and the pack's
 *  `primitive-modal-controlled` template wraps the walked children in a
 *  controlled dialog.  Returns undefined when `open:` is not a state ref or the
 *  pack ships no controlled-modal template (→ caller falls back to the stub).
 *  See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/state-controlled-modal.md. */
function emitControlledModal(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string | undefined {
  const openArg = namedArgValue(call, "open");
  if (openArg?.kind !== "ref" || !ctx.stateNames.has(openArg.name)) return undefined;
  if (!ctx.pack.templates.has("primitive-modal-controlled")) return undefined;
  ctx.usesState = true;
  const stateName = openArg.name;
  const setter = stateSetter(ctx.target, stateName);
  // `hasTitle` gates the title block exactly as before — true only for a literal
  // `title:` (a dynamic/absent title is byte-identical to the pre-i18n path).
  // Presence is the ARG, not a literal — a dynamic `title:` still has text.
  const hasTitle = namedArgValue(call, "title") !== undefined;
  const indent = "  ".repeat(depth + 1);
  const closeIndent = "  ".repeat(depth);
  // Children = the modal body (every positional except the op-form, which this
  // shape doesn't have).  Joined with the target's `interChildSeparator`, like
  // every other container primitive: JSX children juxtapose (empty separator),
  // but a Dart `<Widget>[…]` list needs the commas, and this emitter was the one
  // container that hardcoded the JSX assumption.
  const children = positionalArgs(call).map((c) => walk(c, ctx, depth + 1, "children"));
  const childrenJsx = children.join(`${ctx.target.interChildSeparator ?? ""}\n${indent}`);
  // The close icon's accessible name (on the packs whose dialog has one).  No
  // submit button here, so nothing to collide with — always `chrome.close`.
  const closeLabelExpr = localizedPageChromeValueUnbound(ctx, "close");
  const out = renderPrimitive(ctx, "primitive-modal-controlled", {
    closeLabelExpr,
    opened: stateName,
    setter,
    hasTitle,
    // `childrenBlock`/`hasChildren` are the names the procedural packs' shared
    // container helpers read (`childrenList` on Flutter); `childrenJsx` is what
    // the `.hbs` templates already interpolate.  Same content, both spellings.
    childrenBlock: childrenJsx,
    hasChildren: children.length > 0,
    // The `title` named slot is user-visible text: a plain literal translates
    // through `t()` under i18n (keyed to the `modalTitle` catalog slot), else
    // byte-identical.  `title` is the text-children form (shadcn/chakra/mui/…),
    // `titleAttr` the complete bound-attribute fragment (mantine/vuetify).
    title: localizedNamedText(call, ctx, "modalTitle", "title", '""'),
    titleAttr: localizedNamedAttr(call, ctx, "modalTitle", "title", "title"),
    childrenJsx,
    indent,
    closeIndent,
    testidAttr: testidAttr(call, ctx),
  });
  if (ctx.i18nPrefix && out.includes(closeLabelExpr)) registerI18nImport(ctx);
  return out;
}

export function emitModal(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // A target may fork the whole primitive (Angular defers the op-dialog form;
  // delegating here avoids walking the OperationForm child + the
  // `primitive-modal` lookup the inline-forms pack doesn't ship).
  const override = ctx.target.renderModal?.(call, ctx, depth);
  if (override != null) return override;
  const positionals = positionalArgs(call);
  const formChild = positionals.find(
    (a): a is ExprIR & { kind: "call" } => a.kind === "call" && a.name === "OperationForm",
  );
  const triggerArg = namedArgValue(call, "trigger");
  if (!formChild) {
    // No operation-form child → maybe a state-controlled modal
    // (`Modal { <children>, open: <stateBool> }`).  Returns undefined when
    // `open:` isn't a state ref or the pack ships no controlled-modal template,
    // falling through to the explanatory stub below.
    const controlled = emitControlledModal(call, ctx, depth);
    if (controlled !== undefined) return controlled;
  }
  if (!formChild || !triggerArg || triggerArg.kind !== "call") {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-invalid",
      `Modal: expects trigger: Button(...) and an OperationForm(<instance>.<operation>) child`,
    );
  }
  // Walk the form child first — records the OperationFormState
  // (and returns "" — the form has no inline JSX).
  //
  // …UNLESS it DECLINED.  The op-form emitters give up whenever the instance
  // receiver is not an in-scope aggregate instance — which is exactly the
  // `For { each: rows, o => Modal { OperationForm { o.confirm } } }` shape: a
  // row binding is a lambda param of a `.map(…)` callback, so the mutation
  // hook the shell hoists at function top cannot bind that row's id (React
  // forbids a hook inside the iteration, and the same is true of every other
  // frontend's hoisting).  The refusal used to be DROPPED here — `walk`'s
  // result was discarded and the trigger rendered anyway, calling an
  // `open<Op>Modal` opener the shell never emits because nothing was pushed
  // onto `ctx.formOfs`.  react/vue/svelte therefore emitted an undeclared
  // symbol at 0 errors / 0 warnings (on react, `openConfirmModal(confirm)`,
  // where `confirm` even resolves to `window.confirm`); only Angular, which
  // forks the whole primitive, degraded visibly.  Propagate the child's
  // give-up instead, so the Modal is a refusal on every target.
  const formChildOut = walk(formChild, ctx, depth);
  if (formChildOut.includes(GIVE_UP_SENTINEL)) return formChildOut;
  // The op-form names its operation either through an instance-
  // member shape (`OperationForm(data.confirm)` — the scaffold's Detail modals,
  // instance-qualified inside the QueryView data lambda) or through the
  // `OperationForm(of: <Agg>, op: <opName>)` flat shape (a hand-written page with
  // no loaded record in scope).  Recover the op name from whichever
  // shape the child carries.
  const opRef = positionalArgs(formChild)[0];
  const opNameNamed = (() => {
    const opArg = namedArgValue(formChild, "op");
    return opArg && opArg.kind === "ref" ? opArg.name : undefined;
  })();
  const opName =
    opRef?.kind === "member"
      ? opRef.member
      : opRef?.kind === "call" && opRef.callKind === "page-api-op"
        ? opRef.pageApiOp.kind === "operation"
          ? opRef.pageApiOp.verb
          : opRef.pageApiOp.operationId
        : opNameNamed;
  if (!opName) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-invalid",
      `Modal: child must be OperationForm(<instance>.<op>), OperationForm(of:, op:) or OperationForm(<Api>.<operation>)`,
    );
  }
  // The trigger's label is a `Button` first-positional — the `button`
  // user-visible slot, which the extraction pass ALREADY writes to the catalog
  // as `page.<Page>.button.<hash>`.  Reading it raw here meant the key existed
  // and nothing ever rendered it: a translator translated a string the app
  // showed in English at every locale (audit finding A13).  Routed through the
  // same helper the plain `Button` path uses, so the emitted key equals the
  // extracted one by construction.  With i18n off, `localizedText` is the raw
  // literal — byte-identical to the `firstPositionalContent` it replaces.
  const label = localizedText(triggerArg, ctx, "button", '"Action"');
  // Platform-neutral emphasis token from the scaffold-expander
  // (`primary` for the aggregate's first public op, `secondary`
  // for the rest).  Each pack's template maps it to its own button
  // vocabulary — the walker never emits a pack-specific variant.
  const emphasis = stringNamed(triggerArg, "emphasis") ?? "primary";
  const triggerPrimary = emphasis === "primary";
  // Backfill the trigger surface onto the OperationFormState the
  // form child just pushed so packs that own the trigger inside
  // their module component (shadcn/mui/chakra) can render it.
  let recordVar: string | undefined;
  let gate: OpGateState | undefined;
  let opState: (typeof ctx.formOfs)[number] | undefined;
  let clientGate: string | null = null;
  for (let i = ctx.formOfs.length - 1; i >= 0; i--) {
    const st = ctx.formOfs[i]!;
    if (st.kind === "operation" && st.op.name === opName) {
      st.triggerLabel = label;
      st.triggerPrimary = triggerPrimary;
      // `title:` is the `modalTitle` user-visible slot — extracted into the
      // catalog whether or not a pack renders it.  Every pack hardcoded the
      // humanized op name instead, so an authored title was silently dropped
      // AND its catalog entry was dead.  Both spellings are stashed here (the
      // page-shell falls back to `humanOp` when there is no authored title).
      st.modalTitle = localizedNamedText(call, ctx, "modalTitle", "title", "");
      st.modalTitleExpr = localizedNamedValue(call, ctx, "modalTitle", "title");
      // When a this-relative default was seeded, the op state carries the
      // in-scope instance var the trigger must pass as the `record` prop.
      recordVar = st.recordVar;
      gate = st.gate;
      opState = st;
      clientGate = opTriggerShown(st.op, st.record, ctx);
      break;
    }
  }
  // A trigger that states its own `disabled:` (`!can SalesApi.shipOrder(id: id)`)
  // is gated by it, in place of the op's own probe.
  const disabledArg = namedArgValue(triggerArg, "disabled");
  const triggerDisabled =
    disabledArg && opRef?.kind === "call" && opRef.callKind === "page-api-op"
      ? emitExpr(disabledArg, ctx)
      : undefined;
  if (triggerDisabled !== undefined && opState?.kind === "operation") opState.triggerGated = true;
  const modal = renderPrimitive(ctx, "primitive-modal", {
    label,
    emphasisPrimary: triggerPrimary,
    ...(opState?.kind === "operation"
      ? opDialogUse(ctx, opState)
      : {
          aggregateName: "",
          opPascal: upperFirst(opName),
          opCamel: escapeTsIdent(lowerFirst(opName)),
        }),
    testidAttr: testidAttr(triggerArg, ctx),
    recordVar,
    // `when`-gated op: the trigger disables on the `can_<op>` probe.  Both
    // undefined for an ungated op, so its template output is unchanged.
    gateDisabled: triggerDisabled ?? gate?.disabledExpr,
    gateReason:
      triggerDisabled !== undefined
        ? localizedPageChromeValue(ctx, opGateReasonName(ctx.pack.manifest.sentenceChrome))
        : gate?.reasonExpr,
  });
  // The `when` gate above DISABLES the trigger (the state may change); a
  // currentUser-only `requires` HIDES it (this principal can never run the op),
  // exactly as an `Action` button is hidden.
  return clientGate === null
    ? modal
    : ctx.target.renderConditionalChild(clientGate, modal, "null", depth);
}
