import type { ExprIR } from "../../ir/types/loom-ir.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { giveUp } from "../_walker/give-up.js";
import { workflowRunModelText } from "../_walker/model-text-sites.js";
import { namedArgValue, stringNamed } from "../_walker/shared/args.js";
import type { WalkContext } from "../_walker/walker-core.js";
import {
  type AngularFieldArraySpec,
  type AngularFieldGroupSpec,
  type AngularFormControlSpec,
  type AngularIdTargetSpec,
  addNg,
  formButton,
  formFailureMarkup,
  partitionAngularFields,
} from "./form-fields.js";
import { nullableTextFieldsOf } from "./form-prefill.js";
import { angularSink } from "./walker/sink.js";

// ---------------------------------------------------------------------------
// Angular `WorkflowForm(runs: <Wf>)` renderer — the workflow-command form,
// forked from the shared react-hook-form path via the `renderWorkflowForm`
// walker seam.
//
// IDIOMATIC TYPED REACTIVE FORMS — sibling of `renderAngularCreateForm`.  Emits
// a `[formGroup]` / `(ngSubmit)` `<form>` over the workflow's command params;
// the page-shell reads the recorded `AngularWorkflowFormSpec` to build the
// typed `FormGroup`, hoist the `use<Wf>Workflow` mutation, and emit the submit
// handler (`mutateAsync(getRawValue())` → navigate `/workflows`).
// ---------------------------------------------------------------------------

/** Everything the page-shell needs to wire one workflow-command form. */
export interface AngularWorkflowFormSpec {
  formVar: string;
  mutationVar: string;
  mutationFn: string;
  requestType: string;
  importFrom: string;
  submitMethod: string;
  controls: AngularFormControlSpec[];
  /** `use<X>List()` queries the page-shell hoists for the form's `X id` Select
   *  fields (empty when no field renders as a reference Select). */
  idTargets: AngularIdTargetSpec[];
  /** Dynamic-row (`X[]` of value-object) fields — page-shell adds a `FormArray`
   *  control + the add/remove methods per entry. */
  fieldArrays?: AngularFieldArraySpec[];
  /** Single-value-object (`price: Money`) params — page-shell adds a nested
   *  `FormGroup` control per entry. */
  fieldGroups?: AngularFieldGroupSpec[];
  /** True when the form has ≥1 `File` param — page-shell emits the shared
   *  `onFileUpload` method once per component. */
  hasFile?: boolean;
  hasList?: boolean;
  /** Top-level optional text-like fields whose cleared input submits `null`. */
  nullable?: string[];
  /** The route segment of the record a successful run created, when the
   *  start route answers its id (`workflowResultSegment`). */
  resultSegment?: string;
}

export function renderAngularWorkflowForm(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string | null {
  if (call.kind !== "call") return null;
  const runsArg = namedArgValue(call, "runs");
  const wfName =
    runsArg?.kind === "ref"
      ? runsArg.name
      : runsArg?.kind === "literal" && runsArg.lit === "string"
        ? runsArg.value
        : undefined;
  if (!wfName) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      "WorkflowForm(runs: …): missing 'runs:' workflow ref",
    );
  }
  const workflow = ctx.workflowsByName.get(wfName);
  const bc = ctx.model.homeOfWorkflow(wfName);
  if (!workflow || !bc) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `WorkflowForm(runs: ${wfName}): workflow not reachable from this UI`,
    );
  }

  // Universe-resolved identifier base for the command surface — must be what
  // `api/workflows.ts` exported, not a re-derivation from the workflow's name
  // (`ir/util/request-names.ts`).
  const R = workflow.requestBase ?? upperFirst(workflow.name);
  const ns = stringNamed(call, "testid") ?? `workflow-${snake(workflow.name)}`;
  const importFrom = "../../api/workflows";
  const requestType = `${R}Request`;
  const mutationFn = `use${R}Workflow`;
  // EVERY identifier this form contributes hangs off `R`, not off the raw
  // workflow name — the imported ones AND the three the page-shell declares as
  // class members of the component.  `<op><Agg>` and `<wf>` concatenate to the
  // same spelling (F-023), so an op form on the same page declared
  // `scheduleWorkOrderForm` too and the class body carried the name twice
  // (`TS2300`/`TS2393`) even though its imports were already disjoint.
  // `submitMethod` cannot collide with the op form's `submit<Op><Agg>` under
  // today's `onRun` prefix, but it is resolved here all the same: the prefixes
  // are two emitters' private choices, not a rule either one is holding, and a
  // half-disambiguated base is the state this defect was born in.
  const mutationVar = `${lowerFirst(R)}Run`;
  const formVar = `${lowerFirst(R)}Form`;
  const submitMethod = `onRun${R}`;

  addNg(ctx, "@angular/forms", "FormControl", "FormGroup", "ReactiveFormsModule");
  addNg(ctx, importFrom, mutationFn, requestType);
  ctx.usesNavigate = true; // hoists inject(Router) for the redirect

  const parts = partitionAngularFields(
    workflow.params,
    bc,
    ns,
    ctx,
    formVar,
    undefined,
    () => workflow.name,
  );
  const inner = "  ".repeat(depth + 1);
  const close = "  ".repeat(depth);
  const fieldMarkup = parts.flatMarkup;
  const submit = formButton(ctx, {
    type: "submit",
    emphasis: "primary",
    label: workflowRunModelText(ctx, bc, workflow.name) ?? "Run",
    attrs: ` [disabled]="${mutationVar}.isPending()" data-testid="${ns}-submit"`,
  });

  ctx.collectedTestids.add(ns);
  ctx.collectedTestids.add(`${ns}-submit`);
  for (const name of parts.flatNames) ctx.collectedTestids.add(`${ns}-input-${name}`);
  for (const g of parts.fieldGroups) ctx.collectedTestids.add(`${ns}-input-${g.fieldName}`);

  const spec: AngularWorkflowFormSpec = {
    formVar,
    mutationVar,
    mutationFn,
    requestType,
    importFrom,
    submitMethod,
    controls: parts.flatControls,
    idTargets: parts.idTargets,
    fieldArrays: parts.fieldArrays,
    fieldGroups: parts.fieldGroups,
    hasFile: parts.hasFileField,
    hasList: parts.hasListField,
  };
  // A cleared optional text input submits `null`, never `""` (P-UI-6).
  const nullable = nullableTextFieldsOf(workflow.params, ctx.model.formSpecEnv(bc));
  if (nullable.length > 0) spec.nullable = nullable;
  const resultSegment = workflow.resultSegment;
  if (resultSegment) spec.resultSegment = resultSegment;
  angularSink(ctx).workflowForms.push(spec);

  return [
    `<form [formGroup]="${formVar}" (ngSubmit)="${submitMethod}()" data-testid="${ns}">`,
    ...[
      ...fieldMarkup,
      ...parts.groupMarkup,
      ...parts.arrayMarkup,
      formFailureMarkup(formVar, ns),
      submit,
    ].map((m) => `${inner}${m}`),
    `${close}</form>`,
  ].join("\n");
}
