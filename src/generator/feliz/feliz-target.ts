// The Feliz WalkerTarget — F#/Feliz seam implementations consumed by the
// shared `walkBody` (fable-elmish-frontend.md).  The view is expression-valued
// F# code (`Html.div [ … ]`), so it rides the shared engine exactly like the
// JSX-family targets; only the seams below differ.
//
// State reads resolve to the MVU `model.<Field>`; effect handlers dispatch a
// `Msg` (the effect body lives in `update`, not the view).  Expression syntax
// leaves forward to the shared F# leaf table (`FS_LEAVES`).

import type { ExprIR, ParamIR, TypeIR } from "../../ir/types/loom-ir.js";
import { enumPool, type ScopeField } from "../../ir/util/reachable-types.js";
import { requireFrontendAxes } from "../../util/frontend-axes.js";
import { humanize, lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { fsCodePointLength } from "../_expr/code-point.js";
import { apiReadMemberType } from "../_frontend/optional-member.js";
import { giveUp } from "../_walker/give-up.js";
import { sentenceChromeName } from "../_walker/i18n-chrome.js";
import {
  localizedModelText,
  localizedNamedValue,
  localizedPageChromeValue,
  localizedPositionalTranslation,
} from "../_walker/i18n-emit.js";
import {
  type FormInputModelText,
  formInputModelText,
  opDefaultText,
  opModelText,
  paramLabelOwner,
  workflowRunExpr,
} from "../_walker/model-text-sites.js";
import { opGateFor } from "../_walker/op-gate.js";
import { emitActionThen } from "../_walker/primitives/controls.js";
import { namedArgValue, stringNamed } from "../_walker/shared/args.js";
import type {
  InterpolationAbsence,
  RenderPosition,
  StateRef,
  WalkerTarget,
} from "../_walker/target.js";
import { emitExpr, provenanceLineageRead, type WalkContext, walk } from "../_walker/walker-core.js";
import type { WalkerHome } from "../_walker/walker-model.js";
import { opActionGate } from "./auth-gate.js";
import { FELIZ_GRID_ROW_VAR, renderFelizDataGridChild } from "./data-grid-child.js";
import {
  FELIZ_CHILDREN_FIELD,
  FELIZ_DISPATCH_PARAM,
  FELIZ_MODEL_PARAM,
  FS_LEAVES,
  fsCurrentUserRead,
  fsMoneyBinary,
  fsNumericBinary,
  fsString,
  fsTemporalBinary,
  fsValueEquality,
  renderFsCollectionOp,
  renderFsIntrinsic,
  storeModelField,
} from "./fs-expr.js";
import { fsIdent, isFsKeyword } from "./fs-ident.js";
import { loadedName } from "./spell-names.js";
import { fsZeroValue } from "./type-fs.js";
import {
  actionThenMsg,
  byIdFieldName,
  canProbeFieldName,
  type FelizFieldArray,
  type FelizFormField,
  type FelizRowField,
  felizAction,
  felizCreateForm,
  felizOperationForm,
  felizWorkflowForm,
  fieldErrorFn,
  formFieldServerKey,
  formFileSelectMsg,
  formOpenField,
  formPendingField,
  formServerField,
  formToggleMsg,
  formTouchedField,
  formTouchMsg,
  historyFieldName,
  idLabelsFrom,
  isValidatedField,
  opHasForm,
  pageMetaFieldName,
  pageMetaMember,
  pickerFieldName,
  projectionFieldName,
  readFieldName,
  wfHasForm,
} from "./wire.js";
/** The view-level toast an `Action { …, then: toast(…) }` calls (M-FT.5) —
 *  declared by from-contract.ts (`renderFelizActionToast`) only when a view calls it. */
export const FELIZ_ACTION_TOAST = "actionToast";

/** The DOM toast a refused delete / action button shows its message in
 *  (`renderRefusalToast`, declared by from-contract.ts ahead of `update`). */
export const FELIZ_REFUSAL_TOAST = "refusalToast";

/** An `Action`'s `then:` effect as an F# `unit` expression, run by `update` once
 *  the op's POST succeeds (M-FT.5).  `toast(<msg>)` shows the built-in toast;
 *  anything else — `navigate(<Page>)` included — goes through the walker's
 *  shared `emitActionThen`, exactly what the JSX frontends run, and is
 *  `ignore`d so a value-typed expression still types as `unit`. */
function felizActionThen(then: ExprIR, ctx: WalkContext): string {
  if (then.kind === "call" && then.name === "toast" && then.args.length === 1) {
    return `${FELIZ_ACTION_TOAST} (string (${emitExpr(then.args[0]!, ctx)}))`;
  }
  return `ignore (${emitActionThen(then, ctx)})`;
}

/** Msg case name for an action (`inc` → `Inc`). */
function msgCase(action: string): string {
  return upperFirst(action);
}

/** The visible label for a `Modal`'s `trigger: Button("Rename", …)` (its first
 *  positional string literal), else the modal `title:` literal, else "Action". */
function modalTriggerLabel(call: ExprIR & { kind: "call" }): string {
  const names = call.argNames ?? [];
  const trigIdx = names.indexOf("trigger");
  const trigger = trigIdx >= 0 ? call.args[trigIdx] : undefined;
  if (trigger?.kind === "call") {
    const lit = trigger.args.find(
      (a, i) => !(trigger.argNames ?? [])[i] && (a.kind === "literal" || a.kind === "modelText"),
    );
    if (lit?.kind === "literal" && lit.lit === "string") return String(lit.value);
    if (lit?.kind === "modelText") return lit.defaultText;
  }
  const titleIdx = names.indexOf("title");
  const title = titleIdx >= 0 ? call.args[titleIdx] : undefined;
  if (title?.kind === "literal" && title.lit === "string") return String(title.value);
  return "Action";
}

/** True when a value is already an F# `string` — so `Html.text` can take it
 *  directly, without the `string (…)` coercion.  `string` is the only F#
 *  representation that needs no cast; every other primitive (int / decimal /
 *  money / bool / datetime) must be coerced. */
function isStringType(type: TypeIR | undefined): boolean {
  return type?.kind === "primitive" && type.name === "string";
}

/** Enum name → allowed values, resolved from a form's owning bounded context so
 *  an enum-typed field renders a `<select>`.  Empty when the BC is absent (the
 *  enum field then renders as text — byte-identical to before enum-select). */
function enumsFromBc(bc: WalkerHome | undefined): Map<string, string[]> {
  const m = new Map<string, string[]>();
  if (bc) for (const e of enumPool(bc)) m.set(e.name, [...e.values]);
  return m;
}

/** Value-object name → its fields, resolved from a form's owning bounded context
 *  so a VO-typed field is flattened into per-sub-field inputs.  Empty when the
 *  BC is absent (the VO field is then dropped — as before nested-VO support). */
function vosFromBc(bc: WalkerHome | undefined): Map<string, readonly ScopeField[]> {
  const m = new Map<string, readonly ScopeField[]>();
  if (bc) for (const vo of bc.valueObjects) m.set(vo.name, vo.fields);
  return m;
}

/** The identity-keyed text of one form input, as F# expressions: its label and,
 *  for an enum select, each option's label (by wire value).  Absent when the
 *  implicit model-text sites are off or the input names no model fact. */
interface FelizInputText {
  readonly label: string;
  readonly options?: ReadonlyMap<string, string>;
}

/** Where a form's inputs come from, for keying their text by model identity. */
interface FormTextSource {
  readonly inputs: readonly { name: string; type: TypeIR }[];
  /** The model type a top-level input is declared on. */
  readonly ownerOf: (name: string) => string | undefined;
  readonly bc: WalkerHome | undefined;
}

function felizInputText(
  ctx: WalkContext,
  src: FormTextSource,
  path: readonly string[],
  leaf: string,
  /** Label a flattened value-object leaf by its whole path (`Address Street`),
   *  each segment its own identity key, so two sibling value objects'
   *  same-named leaves stay tellable apart.  False: the leaf's label alone. */
  joinPath = false,
): FelizInputText | undefined {
  if (!ctx.i18nPrefix) return undefined;
  const textOf = (p: readonly string[], l: string): FormInputModelText | undefined =>
    formInputModelText(src.inputs, p, l, src.ownerOf, src.bc, ctx.model);
  const text = textOf(path, leaf);
  if (!text) return undefined;
  const segments =
    joinPath && path.length > 0 ? path.map((k, i) => textOf(path.slice(0, i), k)) : [];
  const label =
    segments.length > 0 && segments.every((s) => s !== undefined)
      ? `(String.concat " " [ ${[...segments, text]
          .map((s) => localizedModelText(ctx, s!.key, s!.defaultText))
          .join("; ")} ])`
      : localizedModelText(ctx, text.key, text.defaultText);
  return {
    label,
    ...(text.enumOptions
      ? {
          options: new Map(
            text.enumOptions.map((o) => [o.value, localizedModelText(ctx, o.key, o.defaultText)]),
          ),
        }
      : {}),
  };
}

/** A flat field's text: a flattened value-object leaf resolves through its
 *  `objectKey`, a top-level field directly. */
function fieldInputText(
  ctx: WalkContext,
  src: FormTextSource,
  fld: FelizFormField,
): FelizInputText | undefined {
  return felizInputText(ctx, src, fld.objectKey ? fld.objectKey.split(".") : [], fld.jsonKey, true);
}

/** The `data-testid` a form field carries so the SHARED (testid-driven) page
 *  objects can fill it: `<base>-input-<jsonKey>` for a normal field, and
 *  `<base>-input-<objectKey>-<jsonKey>` for a FLATTENED value-object sub-field
 *  (`price-amount`) — matching the `fillBlock` recursion in
 *  `_frontend/page-objects-builder.ts` (`${testId}-${vf.name}`). */
function fieldTestid(base: string, fld: FelizFormField): string {
  if (fld.presenceOf) return `${base}-input-${fld.presenceOf}-present`;
  return fld.objectKey
    ? `${base}-input-${fld.objectKey.replaceAll(".", "-")}-${fld.jsonKey}`
    : `${base}-input-${fld.jsonKey}`;
}

/** One form field → its typed input (shared by create / operation / workflow
 *  forms — the markup is identical, only the field set differs).  The widget is
 *  derived from the field's `inputKind`:

 *   - `number` — a text input with the decimal keyboard + string `onChange`
 *     (form state is string; `FormText` parses it).
 *   - `checkbox` — `prop.type'.checkbox` + `prop.isChecked (… = "true")`; the
 *     bool `onChange` sets the string `"true"`/`"false"` (encoder reads that).
 *   - `select` — `Html.select` of `Html.option`s over the enum's values; an
 *     OPTIONAL enum leads with a blank option (its "" encodes to null).
 *   - `file` — a daisyUI file picker; the pick dispatches the browser file, the
 *     update arm uploads it (multipart POST /files) and the RESULT `FileRef`
 *     lands in the form cell (so the form submits the object, not a string).
 *   - `text` — a plain text input.
 *  Rendered on ONE line so it stays offside-safe inside the form's Feliz
 *  children list.  (`type'` — Feliz's apostrophe-suffixed name, since `type` is
 *  an F# keyword.)  `base` is the form's testid namespace (`orders-new` /
 *  `orders-op-addLine` / `workflow-place_order`); the input carries
 *  `<base>-input-<field>` via `prop.custom` so the shared page objects drive it. */
function renderFormInput(
  formField: string,
  fld: FelizFormField,
  base: string,
  text?: FelizInputText,
): string {
  const input = renderFormInputBody(formField, fld, base, text);
  // A sub-input of an optional value object mounts only while its presence
  // checkbox is checked.
  return fld.presentCell
    ? `(if model.${formField}.${fld.presentCell} = "true" then ${input} else Html.none)`
    : input;
}

function renderFormInputBody(
  formField: string,
  fld: FelizFormField,
  base: string,
  text?: FelizInputText,
): string {
  const value = `model.${formField}.${fld.fsName}`;
  const tidP = `prop.custom("data-testid", "${fieldTestid(base, fld)}"); `;
  // The identity-keyed label, above its input (only when the field names a
  // model fact and the ui is translatable; otherwise the input stands alone).
  const labelEl = text
    ? `Html.label [ prop.className "label-text font-semibold"; prop.text ${text.label} ]`
    : undefined;
  if (fld.inputKind === "checkbox") {
    // A bool checkbox is always a legitimate value (checked/unchecked) — no
    // required-ness, so no touched onBlur / inline error.
    const box = `Html.input [ ${tidP}prop.className "checkbox"; prop.type'.checkbox; prop.isChecked (${value} = "true"); prop.onChange (fun (v: bool) -> dispatch (${fld.setMsg} (if v then "true" else "false"))) ]`;
    return labelEl
      ? `Html.div [ prop.className "form-control"; prop.children [ ${labelEl}; ${box} ] ]`
      : box;
  }
  // Message-bearing fields (required, non-checkbox) get a touched onBlur + an
  // inline error below the input — the Elmish mirror of react-hook-form's
  // per-field `errors.<f>.message`, shown once the field has been blurred.
  // Required OR numeric — an optional numeric cell shows the same inline
  // error, since its text has to parse before the encoder converts it.
  const validated = isValidatedField(fld);
  const onBlur = validated
    ? `; prop.onBlur (fun _ -> dispatch (${formTouchMsg(formField)} "${fld.wireName}"))`
    : "";
  // a11y: a validated input links to its error via `aria-describedby` and marks
  // itself `aria-invalid` when the field is touched AND currently in error (the
  // same condition that reveals the visible message).  Unvalidated fields carry
  // no error binding, so no aria.
  const errorId = `${formField}-${fld.wireName}-error`;
  const aria = validated
    ? `; prop.ariaInvalid ((model.${formTouchedField(formField)} |> Set.contains "${fld.wireName}") && (Validation.${fieldErrorFn(formField, fld.wireName)} model.${formField} |> Option.isSome)); prop.ariaDescribedBy "${errorId}"`
    : "";
  const wrap = (input: string): string => {
    if (!validated) {
      return labelEl
        ? `Html.div [ prop.className "form-control"; prop.children [ ${labelEl}; ${input} ] ]`
        : input;
    }
    // The touched-gated message goes through the `View.fieldError` helper (the
    // codebase's convention for repeated view logic, beside `View.remoteList`)
    // rather than an inlined match at every input.  It carries the `errorId` the
    // input's `aria-describedby` references.
    const errEl = `(View.fieldError model.${formTouchedField(formField)} "${fld.wireName}" "${errorId}" (Validation.${fieldErrorFn(formField, fld.wireName)} model.${formField}))`;
    const parts = labelEl ? [labelEl, input, errEl] : [input, errEl];
    return `Html.div [ prop.className "form-control"; prop.children [ ${parts.join("; ")} ] ]`;
  };
  if (fld.inputKind === "select") {
    const opts = (fld.enumValues ?? []).map(
      (v) => `Html.option [ prop.value "${v}"; prop.text ${text?.options?.get(v) ?? `"${v}"`} ]`,
    );
    // An optional enum can be "unset" → a leading blank option (encodes to null).
    const allOpts = fld.required ? opts : ['Html.option [ prop.value ""; prop.text "" ]', ...opts];
    return wrap(
      `Html.select [ ${tidP}prop.className "select select-bordered w-full"; prop.value ${value}; prop.onChange (fun (v: string) -> dispatch (${fld.setMsg} v))${onBlur}${aria}; prop.children [ ${allOpts.join("; ")} ] ]`,
    );
  }
  if (fld.inputKind === "file") {
    // A `File` cell holds the uploaded `FileRef option`, not a typed string, so
    // there is nothing to bind `prop.value` to: the picker's typed `onChange
    // (File -> unit)` overload dispatches the picked browser file, the update
    // arm POSTs it (`Api.uploadFile` → multipart /files) and the result Msg
    // writes `Some fileRef` into the cell.  The name of the file already chosen
    // shows below the input, so a re-render after upload is visible.
    const pick = formFileSelectMsg(formField, fld.wireName);
    const chosen = `Html.span [ prop.className "label-text-alt"; prop.text (match model.${formField}.${fld.fsName} with | Some __file -> __file.key | None -> "") ]`;
    const input = `Html.input [ ${tidP}prop.className "file-input file-input-bordered w-full"; prop.type'.file; prop.onChange (fun (file: Browser.Types.File) -> dispatch (${pick} file))${onBlur}${aria} ]`;
    return wrap(`Html.div [ prop.className "w-full"; prop.children [ ${input}; ${chosen} ] ]`);
  }
  if (fld.inputKind === "checkgroup") {
    // One checkbox per option over the comma-joined cell (the encoder splits
    // it into the JSON array).  Group testid = the field's; each box
    // `<field testid>-option-<value>`.
    const gid = fieldTestid(base, fld);
    const sel = `(${value}.Split(',') |> Array.toList |> List.map (fun s -> s.Trim()) |> List.filter (fun s -> s <> ""))`;
    const box = (valueExpr: string, labelExpr: string): string => {
      const toggled = `(String.concat "," (if c then (${sel} @ [ ${valueExpr} ] |> List.distinct) else (${sel} |> List.filter (fun s -> s <> ${valueExpr}))))`;
      return `Html.label [ prop.className "label cursor-pointer gap-1"; prop.children [ Html.input [ prop.custom("data-testid", "${gid}-option-" + ${valueExpr}); prop.className "checkbox"; prop.type'.checkbox; prop.isChecked (${sel} |> List.contains ${valueExpr}); prop.onChange (fun (c: bool) -> dispatch (${fld.setMsg} ${toggled})) ]; Html.span [ prop.text ${labelExpr} ] ] ]`;
    };
    const boxes = fld.idTarget
      ? `(match model.${pickerFieldName(fld.idTarget)} with | Loaded items -> items |> List.map (fun x -> ${box("x.id", `x.${fld.idLabelField ?? "id"}`)}) | _ -> [])`
      : `[ ${(fld.enumValues ?? []).map((v) => box(`"${v}"`, text?.options?.get(v) ?? `"${v}"`)).join("; ")} ]`;
    return wrap(
      `Html.div [ prop.custom("data-testid", "${gid}"); prop.className "flex flex-wrap gap-3"; prop.children ${boxes} ]`,
    );
  }
  if (fld.inputKind === "idselect" && fld.idTarget) {
    // Options load at runtime from the target's `.all` (`View.idOptions` maps the
    // Remote list to `<option>`s); a leading blank option is the unselected state
    // (a required FK is guarded, so it must be chosen before submit).
    const listField = `model.${pickerFieldName(fld.idTarget)}`;
    const label = fld.idLabelField ?? "id";
    return wrap(
      `Html.select [ ${tidP}prop.className "select select-bordered w-full"; prop.value ${value}; prop.onChange (fun (v: string) -> dispatch (${fld.setMsg} v))${onBlur}${aria}; prop.children (Html.option [ prop.value ""; prop.text "" ] :: View.idOptions ${listField} (fun x -> x.id) (fun x -> x.${label})) ]`,
    );
  }
  const typeProp =
    fld.inputKind === "number"
      ? // A number cell is text the form text rule parses (`FormText`): a
        // `type=number` input would hand `abc` over as blank.
        'prop.type\'.text; prop.custom ("inputMode", "decimal"); '
      : fld.inputKind === "date"
        ? "prop.type'.date; "
        : "";
  // A scalar array renders as a comma-separated text input (the encoder splits
  // it into a JSON array); the placeholder hints the format.
  const placeholder = fld.isArray ? `${fld.wireName} (comma-separated)` : fld.wireName;
  return wrap(
    `Html.input [ ${tidP}prop.className "input input-bordered w-full"; ${typeProp}prop.placeholder "${placeholder}"; prop.value ${value}; prop.onChange (fun (v: string) -> dispatch (${fld.setMsg} v))${onBlur}${aria} ]`,
  );
}

/** A form's inputs, each followed by the slot its rejected submit's message for
 *  that field renders in (`View.serverError` over the form's `ServerErrors`,
 *  keyed by the field's JSON-pointer dot-path), plus the form-level slot that
 *  precedes the submit.  `inputs` is `[]` for a form with no record (a
 *  param-less op / workflow), which has no field to point at and no Model
 *  cell to read. */
function withServerErrors(
  formField: string,
  fields: readonly FelizFormField[],
  base: string,
  hasRecord: boolean,
  textOf: (fld: FelizFormField) => FelizInputText | undefined = () => undefined,
): { inputs: string[]; formError: string[] } {
  const inputs = fields.map((fld) => renderFormInput(formField, fld, base, textOf(fld)));
  const errs = `model.${formServerField(formField)}`;
  // A record-less form (param-less op / workflow) has no field to point at, but
  // its refusal still shows: every message is form-level.
  if (!hasRecord) {
    return {
      inputs,
      formError: [`(View.serverFormError ${errs} [] "${base}-error")`],
    };
  }
  return {
    inputs: fields.map((fld, i) => {
      const key = formFieldServerKey(fld);
      return `${inputs[i]}; (View.serverError ${errs} "${key}" "${base}-server-error-${key.replaceAll(".", "-")}")`;
    }),
    formError: [
      `(View.serverFormError ${errs} [ ${fields.map((f) => `"${formFieldServerKey(f)}"`).join("; ")} ] "${base}-error")`,
    ],
  };
}

/** The submit button's `prop.disabled …; ` clause: off while the previous submit
 *  is still in flight (a second click must not double-post) or, when the form has
 *  flat fields, while a required one is empty; `extra` ORs in a caller's own
 *  condition (a `when`-gated op's probe). */
function submitDisabled(
  form: { formField: string; validFn: string; fields: readonly unknown[] },
  extra?: string,
): string {
  const conds = [
    ...(extra ? [extra] : []),
    `model.${formPendingField(form.formField)}`,
    ...(form.fields.length > 0 ? [`not (Validation.${form.validFn} model.${form.formField})`] : []),
  ];
  return `prop.disabled (${conds.join(" || ")}); `;
}

/** One dynamic-row sub-field input — the row-scoped sibling of `renderFormInput`,
 *  under its own label.  Bound to `row.<wireName>` (the `List.mapi` lambda binds
 *  `row` + the index `i`) and dispatching the INDEXED setter `<setMsg> (i, v)`.
 *  One line (offside-safe inside the row's Feliz children list). */
function renderRowInput(fld: FelizRowField, testId: string, text?: FelizInputText): string {
  const value = `row.${fld.fsName}`;
  const tid = `prop.custom("data-testid", ${testId}); `;
  const set = (v: string): string => `dispatch (${fld.setMsg} (i, ${v}))`;
  const labelText = text?.label ?? fsString(humanize(fld.wireName));
  const labelled = (input: string): string =>
    `Html.label [ prop.className "form-control"; prop.children [ Html.span [ prop.className "label-text"; prop.text ${labelText} ]; ${input} ] ]`;
  if (fld.inputKind === "checkbox") {
    return labelled(
      `Html.input [ ${tid}prop.className "checkbox"; prop.type'.checkbox; prop.isChecked (${value} = "true"); prop.onChange (fun (v: bool) -> ${set('if v then "true" else "false"')}) ]`,
    );
  }
  if (fld.inputKind === "select") {
    const opts = (fld.enumValues ?? []).map(
      (v) => `Html.option [ prop.value "${v}"; prop.text ${text?.options?.get(v) ?? `"${v}"`} ]`,
    );
    const allOpts = fld.required ? opts : ['Html.option [ prop.value ""; prop.text "" ]', ...opts];
    return labelled(
      `Html.select [ ${tid}prop.className "select select-bordered"; prop.value ${value}; prop.onChange (fun (v: string) -> ${set("v")}); prop.children [ ${allOpts.join("; ")} ] ]`,
    );
  }
  if (fld.inputKind === "idselect" && fld.idTarget) {
    const listField = `model.${pickerFieldName(fld.idTarget)}`;
    return labelled(
      `Html.select [ ${tid}prop.className "select select-bordered"; prop.value ${value}; prop.onChange (fun (v: string) -> ${set("v")}); prop.children (Html.option [ prop.value ""; prop.text "" ] :: View.idOptions ${listField} (fun x -> x.id) (fun x -> x.${fld.idLabelField ?? "id"})) ]`,
    );
  }
  const typeProp =
    fld.inputKind === "number"
      ? // A number cell is text the form text rule parses (`FormText`): a
        // `type=number` input would hand `abc` over as blank.
        'prop.type\'.text; prop.custom ("inputMode", "decimal"); '
      : fld.inputKind === "date"
        ? "prop.type'.date; "
        : "";
  return labelled(
    `Html.input [ ${tid}prop.className "input input-bordered"; ${typeProp}prop.value ${value}; prop.onChange (fun (v: string) -> ${set("v")}) ]`,
  );
}

/** A dynamic-row form field (`items: LineItem[]`) → a repeatable sub-form: a
 *  labelled group whose rows come from `model.<form>.<field> |> List.mapi`, each
 *  row a line of sub-field inputs + a Remove button, followed by an Add button.
 *  One line (offside-safe): `[ label; yield! (rows); addBtn ]` — F# allows an
 *  implicit yield alongside the `yield!` splice. */
function renderFieldArray(
  formField: string,
  fa: FelizFieldArray,
  ctx: WalkContext,
  src: FormTextSource,
  base: string,
): string {
  const rowInputs = fa.rowFields.map((rf) =>
    renderRowInput(
      rf,
      `"${base}-input-${fa.jsonKey}-" + string i + "-${rf.jsonKey}"`,
      felizInputText(ctx, src, [fa.jsonKey], rf.jsonKey),
    ),
  );
  const remove = `Html.button [ prop.className "btn btn-sm btn-error"; prop.onClick (fun _ -> dispatch (${fa.removeMsg} i)); prop.text ${localizedPageChromeValue(ctx, sentenceChromeName("removeItem", fa.elementName))} ]`;
  const row = `Html.div [ prop.className "flex gap-2 items-end"; prop.children [ ${[...rowInputs, remove].join("; ")} ] ]`;
  const rows = `model.${formField}.${fa.fieldName} |> List.mapi (fun i row -> ${row})`;
  const labelText = felizInputText(ctx, src, [], fa.jsonKey);
  const label = `Html.label [ prop.className "font-semibold"; prop.text ${labelText?.label ?? `"${fa.label}"`} ]`;
  const add = `Html.button [ prop.className "btn btn-sm"; prop.onClick (fun _ -> dispatch ${fa.addMsg}); prop.text ${localizedPageChromeValue(ctx, sentenceChromeName("addItem", fa.elementName))} ]`;
  return `Html.div [ prop.className "flex flex-col gap-2"; prop.children [ ${label}; yield! (${rows}); ${add} ] ]`;
}

/** A route path → a `Router.navigatePath(<segments>)` call (Feliz.Router).  Each
 *  literal path segment becomes a quoted arg; a `:param` segment interpolates
 *  the matching named arg's value (or its bare name when no arg matches). */
function routerNavigate(
  routeTemplate: string,
  args: ReadonlyArray<{ name: string; value: string }>,
): string {
  return `Router.navigatePath(${felizRouteSegments(routeTemplate, args).join(", ")})`;
}

/** The rendered `Router.navigate*` ARG LIST for a route template — shared by the
 *  view-side `Router.navigatePath(...)` above and the MVU-side
 *  `Cmd.navigatePath(...)` an action body's `navigate(<Page>)` becomes
 *  (`update-emit.ts`), so the two spellings segment a route identically. */
export function felizRouteSegments(
  routeTemplate: string,
  args: ReadonlyArray<{ name: string; value: string }> = [],
): string[] {
  const byName = new Map(args.map((a) => [a.name, a.value]));
  const segs = routeTemplate.split("/").filter((s) => s.length > 0);
  const rendered = segs.map((s) => {
    if (!s.startsWith(":")) return fsString(s);
    const name = s.slice(1);
    // `Router.navigate` args are `obj[]`; a param value renders as `string <v>`.
    return `(string ${byName.get(name) ?? name})`;
  });
  // `Router.navigate` needs >=1 arg; the root path (`/`) navigates to `""`.
  return rendered.length === 0 ? ['""'] : rendered;
}

/** Collapse a walked markup fragment to ONE line.  The walker joins children
 *  with `\n<indent>`, but only re-indents a child's FIRST line, so a multi-line
 *  `if`/`match` spliced into a Feliz `[ … ]` list is offside-broken (the
 *  continuation lines keep the walker's inconsistent columns).  A single-line
 *  expression sidesteps offside entirely.  Safe to flatten: Feliz emits BLOCK
 *  comments (`(* … *)`, never `//`), and F#-source newlines here are all
 *  structural (string-literal newlines are the escape `\n`, two chars). */
function oneLine(s: string): string {
  return s.replace(/\s*\n\s*/g, " ").trim();
}

/** A predicate-arm `match` → an F# `if/elif/else` chain on ONE line (both value
 *  and markup-child position — the arm values are already rendered).  With no
 *  `else` arm the terminal is `Html.none` (renders nothing). */
function renderFsMatch(
  arms: ReadonlyArray<{ predicate: string; value: string }>,
  elseArm: string | undefined,
): string {
  const terminal = oneLine(elseArm ?? "Html.none");
  if (arms.length === 0) return `(${terminal})`;
  const parts = arms.map(
    (a, i) => `${i === 0 ? "if" : "elif"} ${oneLine(a.predicate)} then ${oneLine(a.value)}`,
  );
  return `(${parts.join(" ")} else ${terminal})`;
}

export const felizTarget: WalkerTarget = {
  framework: "feliz",
  axes: requireFrontendAxes("feliz"),

  // --- State seam — MVU model reads --------------------------------------
  renderStateRead: (ref: StateRef, _pos: RenderPosition) => `model.${upperFirst(ref.name)}`,
  // A `derived` binding is NOT an Elmish Model field — it is a pure function of
  // what is already in scope, emitted as an F# `let` ahead of the body (see
  // `component-emit.ts`).  So it reads BARE; `model.<Name>` (the pre-seam
  // default) named a record field the emitted `Model` never declares.
  renderDerivedRead: (ref: StateRef, _pos: RenderPosition) => fsIdent(ref.name),
  // `currentUser.<claim>` in a body (D-AUTH-OIDC, the read-side of the gate) →
  // an option-match against the decoded claims on the Model; the None branch
  // (no session yet) yields the claim type's zero value so the expression stays
  // well-typed.  One line (offside-safe inside a Feliz children list).  Emitting
  // this pulls in the claims machinery (from-contract.ts's `uiBodyUsesCurrentUser` joins
  // `pageGate`), so `model.CurrentUser` is always in scope here.
  renderCurrentUserAccess: (field: string, memberType: TypeIR) =>
    fsCurrentUserRead(field, memberType),
  // The view never writes state directly (effects live in `update`); the
  // shell's emitStmt over action bodies still reaches this, but the Feliz
  // named-handler ignores the emitted body (it dispatches a Msg instead), so a
  // harmless placeholder is correct.
  renderStateWrite: () => "()",
  renderNestedStateWrite: () => "()",

  // --- Store seam — stores fold into the single Elmish Model (Stage 5) ------
  // A store field reads from its namespaced Model field; the page-view shell
  // binds a local (`let <local> = model.<Store><Field>`) that the body walk
  // references, exactly as it binds `let <action> () = dispatch <Msg>`.
  renderStoreFieldRead: (ref: { storeName: string; field: string }) =>
    `model.${storeModelField(ref.storeName, ref.field)}`,
  // A `<Store>.<action>(args)` call → the shell-bound dispatcher local.
  renderStoreActionCall: (
    ref: { storeName: string; action: string; local: string },
    renderedArgs: string,
  ) => (renderedArgs.length > 0 ? `${ref.local} ${renderedArgs}` : `${ref.local} ()`),

  // --- API seam — MVU projection (fable-elmish-frontend.md §2.3/§7.2) -------
  // An Elmish read is NOT a per-component hook: the `<param>.<agg>.all` site
  // resolves to the Model field holding its `Remote<'T>`, the shell wires the
  // init `Cmd` + `Loaded` `Msg` + `update` arm (see from-contract.ts's read wiring).
  // So `bindDataAccess` names the Model field, `renderApiCall` returns it as the
  // value QueryView matches on, and `renderDataBindings` emits nothing (there is
  // no page-top hoist to make).
  bindDataAccess: (detected) => {
    // A query-time PROJECTION read (M-T1.3) resolves to its own Model
    // field, filled by the init Cmd.  Its Remote payload — and so which
    // `View.*` matcher renders it — follows the projection's RESPONSE SHAPE:
    // `Remote<<Proj>Row option>` + `remoteOne` for the whole-table aggregation,
    // `Remote<<Proj>Row list>` + `remoteList` for a `group by` read (see
    // `felizProjectionRead`).  No import and no hoist: Elmish has neither.
    if (detected.kind === "projection") {
      const field = projectionFieldName(detected.aggregateName);
      return { varName: field, hookName: lowerFirst(field), importFrom: "", argsRendered: [] };
    }
    // Every read resolves to its OWN Model field, keyed by the OPERATION:
    // `all` → `All<Plural>`, `byId` → `<Agg>ById` (its `Remote<'T option>`
    // envelope), the derived entity-history read (docs/audit.md) →
    // `<Agg>History`.  There is deliberately NO `All<Plural>` fallback for any
    // other operation: the validator refuses a find read on Feliz
    // (`loom.ui-read-unresolved#unrouted`) and the read collector
    // (`collectBodyReads`) emits no Model field for one, so a field named here
    // always exists.
    const field =
      detected.operation === "all"
        ? readFieldName(detected.aggregateName)
        : detected.operation === "byId"
          ? byIdFieldName(detected.aggregateName)
          : historyFieldName(detected.aggregateName);
    return { varName: field, hookName: lowerFirst(field), importFrom: "", argsRendered: [] };
  },
  renderApiCall: (call) => call.varName ?? readFieldName(call.aggregateName),
  // The magic route `id` (`byId(id)`) resolves to the local `id` the page view
  // function binds from its `Page` case (`| ProductDetail id -> …View … id`).
  renderRouteId: () => "id",
  renderDataBindings: () => [],
  // The `data:` lambda param binds to the match arm the QueryView pack emits
  // (`| Loaded <binding> -> …`), so a read handle's data dereferences to that
  // binding directly (no `.data` — the arm already unwrapped the `Remote`).
  renderQueryDataAccess: (handle) => loadedName(handle),
  // The probe is a page-entry `Remote<bool>` Model field (`collectPageGateProbes`).
  renderOpGateDisabled: (field) => `(model.${field} = Loaded false)`,
  // The Elmish decoder SPLITS the paged envelope: the rows land in the read's
  // `Remote<'T list>` Model field and the page METADATA in a sibling `PageMeta`
  // record (see `FelizReadPaging`).  So the scaffold's `rows.items` is the
  // binding itself, while `rows.total` / `rows.totalPages` / `rows.pageSize`
  // are fields of that sibling — named off the read's handle, since the binding
  // is a list with no such member.  Every member of the envelope resolves here;
  // there is no Feliz-shaped gap left for the validator to gate.
  renderPagedEnvelopeMember: ({ member, binding, handle }) => {
    if (member === "items") return binding;
    const meta = pageMetaMember(member);
    return meta ? `model.${pageMetaFieldName(handle)}.${meta}` : undefined;
  },

  // --- Control-flow seams — QueryView's loading/error/empty/data + Table's
  // per-row `For` exercise these in a parseable, Fable-verifiable position. --
  // `match { p => v, else => e }` in value position → an `if/elif/else` chain
  // (F# has no predicate-arm switch expression).
  renderMatch: (arms, elseArm) => renderFsMatch(arms, elseArm),
  // Same chain in child (markup) position — the arm values are Feliz elements.
  renderMatchChild: (arms, elseArm) => renderFsMatch(arms, elseArm),
  // `body: cond ? then : else` → `(if cond then <then> else <else>)`, on ONE
  // line so it stays offside-safe inside a Feliz `[ … ]` list.
  renderConditionalChild: (cond, thenS, elseS) =>
    `(if ${oneLine(cond)} then ${oneLine(thenS)} else ${oneLine(elseS)})`,
  // An optional VALUE splits on `Some`/`None`, not on truthiness (M-T1.33).
  // `renderConditionalChild` above is useless for one: its `if` wants a `bool`
  // and a `Location id?` decodes to `string option`, and even past a
  // `Option.isSome` test the pack's `("/locations/" + <id>)` would still be a
  // `string` + `string option`.  A `match` answers both halves at once — it
  // tests and unwraps in the same construct — and the caller has already
  // rendered `present` over the name this binds.  `None` renders the plain em
  // dash, the same absent placeholder `renderFileLink` uses.  One line, like
  // the ternary above: the walker does not re-indent seam output, and this
  // lands inside a Feliz children list where the offside rule bites.
  renderOptionalSplit: ({ value, bound, present }) =>
    `(match ${oneLine(value)} with | Some ${bound} -> ${oneLine(present)} | None -> Html.text "—")`,
  // `For { each: coll, x => <markup> }` → `yield! coll |> List.map (fun x -> …)`
  // spliced into the enclosing Feliz children list (the `yield!` and its
  // bracket-delimited body are offside-safe there).  An `empty:` arm folds into
  // a single-line element guard — `React.fragment` re-wraps the mapped list so
  // the whole thing is ONE child expression, offside-safe like the ternary.
  //
  // The splice is only legal where the slot IS a list expression.  F# admits
  // `yield!` only inside a list/array/sequence expression — FS0747 anywhere
  // else — so in a VALUE slot (a `QueryView` branch, a `match` arm, a ternary
  // branch, a table cell, the page body root) the splice emitted an `App.fs`
  // that could not build: `data: rows => For { … }`, the canonical
  // hand-written list body, was a page nothing compiled (ledger F2-CFE-3,
  // feliz half; the React half rides `wrapMultiRoot`).  `React.fragment` over
  // the mapped list is the same ONE-element answer the `empty:` arm already
  // reaches for.
  renderForEach: (coll, itemVar, _indexVar, _keyExpr, body, _depth, emptyBody, slot) => {
    if (emptyBody === undefined) {
      // `slot !== "children"`, not `slot === "value"`: the seam fails closed,
      // so an absent flag takes the wrapper too.  A caller that forgot the
      // argument would otherwise get the one shape that cannot compile.
      if (slot !== "children") {
        return `React.fragment (${coll} |> List.map (fun ${itemVar} -> ${oneLine(body)}))`;
      }
      return `yield! ${coll} |> List.map (fun ${itemVar} ->\n  ${body})`;
    }
    const frag = `React.fragment (${coll} |> List.map (fun ${itemVar} -> ${oneLine(body)}))`;
    return `(if List.isEmpty ${coll} then ${oneLine(emptyBody)} else ${frag})`;
  },
  // Cross-page navigation → `Router.navigatePath(<segments>)` (Feliz.Router).  A
  // `then: navigate(<Page>)` / `Anchor(to:)` reaches here with the target
  // page's route template; `:param` segments interpolate the matching arg.
  renderNavigate: (routeTemplate, args) => routerNavigate(routeTemplate, args),

  // `Button(to: "/products")` → `Router.navigatePath("products")`.  A literal path
  // is split into segments; a non-literal (a ref) navigates to it as one.
  renderNavigateExpr: (toArg) => {
    const lit = toArg.match(/^"(.*)"$/);
    if (!lit) return `Router.navigatePath(${toArg})`;
    return routerNavigate(lit[1]!, []);
  },

  // `DestroyForm(of: <Agg>)` → a delete button that DISPATCHES `Delete<Agg> id`
  // (the route id is bound by the detail page's view fn).  The mutation `Cmd` +
  // navigate-on-success live in `update` (wired by from-contract.ts's `collectPage
  // Mutations`); the view only dispatches.
  //
  // The `of:` arg is resolved through `ctx.aggregatesByName` — the SAME set
  // `formOfAggs` (`feliz/wire.ts`) filters by when it collects the `Msg` cases.
  // Until M-T1.31 this seam only checked that the arg was a `ref` and
  // interpolated its raw NAME, so a `DestroyForm { of: <not an aggregate> }`
  // emitted `dispatch (Delete<Name> id)` against a `Msg` union with no such
  // case — `dotnet fable` FS0039 (audit findings F11 / F62).  Returning `null`
  // now genuinely falls through to the shared give-up comment path, which is
  // what the old comment here claimed but a plain ref never did.
  // `loom.destroy-form-of-unresolved` (phase ⑦) makes this unreachable from
  // valid source; this is the defence in depth behind it.
  renderDestroyForm: (call, ctx) => {
    if (call.kind !== "call") return null;
    const names = call.argNames ?? [];
    const idx = names.indexOf("of");
    const ofArg = idx >= 0 ? call.args[idx] : undefined;
    if (ofArg?.kind !== "ref") return null;
    const agg = ctx.aggregatesByName.get(ofArg.name);
    if (!agg) return null;
    ctx.usesRouteId = true; // the delete dispatches with the route `id`
    // The label and the confirm prompt are emitter-built chrome:
    // the per-aggregate `chrome.deleteEntity.<Agg>` / `chrome.deleteConfirm.<Agg>`
    // whole sentences, as on every frontend — and, as there, the delete runs only once
    // the user confirms it.
    const label = localizedPageChromeValue(ctx, sentenceChromeName("deleteEntity", agg.name));
    const confirm = localizedPageChromeValue(ctx, sentenceChromeName("deleteConfirm", agg.name));
    return `Html.button [ prop.className "btn btn-error"; prop.onClick (fun _ -> if Browser.Dom.window.confirm (${confirm}) then dispatch (Delete${upperFirst(agg.name)} id)); prop.text ${label} ]`;
  },

  // `FileLink(<file-ref>)` → a plain daisyUI download anchor.  Feliz forks the
  // shared primitive because its "markup" is F# (`Html.a [ … ]`), not an HTML
  // string.  A `File` wire field is a `FileRef option` (always — see wire.ts), so
  // the guard is a `Some`/`None` match: `Some` hrefs the `url` and labels with the
  // `key`; `None` (an unset optional `File?`) renders an em-dash.
  renderFileLink: (call, ctx) => {
    if (call.kind !== "call") return null;
    const argNames = call.argNames ?? [];
    const named = argNames.indexOf("value");
    const arg = named >= 0 ? call.args[named] : (call.args ?? []).find((_, i) => !argNames[i]);
    if (!arg) return null;
    const recv = emitExpr(arg, ctx);
    const anchor =
      'Html.a [ prop.className "link link-primary"; prop.href __file.url; prop.download __file.key; prop.text __file.key ]';
    return `(match ${recv} with Some __file -> ${anchor} | None -> Html.text "—")`;
  },

  // `ProvenanceInfo(of: <record>, field: "<name>")` → a native `<details>`
  // disclosure over `<field>.lineage` (the `ProvLineage option` half of the
  // `Provenanced<'T>` wire carrier
  // on the decoded record).  Feliz forks because its "markup" is F# (`Html.details
  // [ … ]`).  A SINGLE-LINE expression (the walker doesn't re-indent seam output),
  // wrapped in `Html.span` so it starts with `Html.` (a bare `(match …)` list item
  // curries onto its sibling); a `Some`/`None` match guards the nullish lineage.
  renderProvenanceInfo: (call, ctx) => {
    if (call.kind !== "call") return null;
    const argNames = call.argNames ?? [];
    const ofIdx = argNames.indexOf("of");
    const ofArg = ofIdx >= 0 ? call.args[ofIdx] : (call.args ?? []).find((_, i) => !argNames[i]);
    const fieldIdx = argNames.indexOf("field");
    const fieldArg = fieldIdx >= 0 ? call.args[fieldIdx] : undefined;
    if (!ofArg || fieldArg?.kind !== "literal") {
      return giveUp(
        felizTarget,
        "loom.page-primitive-arg-missing",
        "ProvenanceInfo: missing record or field",
      );
    }
    const lineage = provenanceLineageRead(ofArg, String(fieldArg.value), ctx);
    const ruleLabel = localizedPageChromeValue(ctx, "provenanceRule");
    const valueLabel = localizedPageChromeValue(ctx, "provenanceValue");
    const rule = `Html.div [ prop.children [ Html.dt [ prop.text ${ruleLabel} ]; Html.dd [ Html.code [ prop.text __lineage.snapshotId ] ] ] ]`;
    const value = `Html.div [ prop.children [ Html.dt [ prop.text ${valueLabel} ]; Html.dd [ prop.text __lineage.computedValue ] ] ]`;
    const inputRow =
      "Html.div [ prop.children [ Html.dt [ prop.text __input.path ]; Html.dd [ prop.text __input.value ] ] ]";
    const dl = `Html.dl [ prop.children (List.append [ ${rule}; ${value} ] [ for __input in __lineage.inputs -> ${inputRow} ]) ]`;
    const howLabel = localizedPageChromeValue(ctx, "provenanceHowComputed");
    const details = `Html.details [ prop.className "app-provenance"; prop.children [ Html.summary [ prop.ariaLabel ${howLabel}; prop.text "?" ]; ${dl} ] ]`;
    const match = `(match ${lineage} with Some __lineage -> ${details} | None -> Html.none)`;
    return `Html.span [ prop.children [ ${match} ] ]`;
  },

  // `LocaleSwitcher {}` → the generated `I18n` module's language picker (a native
  // `select` over the shipped locales).  Its change handler calls
  // `I18n.setLocale`, whose `LocaleChanged` subscription message re-renders the
  // view, so the call needs neither `model` nor `dispatch` and works the same in
  // a page, a walked component or a shell slot.
  renderLocaleSwitcher: () => "I18n.localeSwitcher ()",
  // The `Apps` module `App.fs` carries when a page or the navbar renders it.
  renderApps: () => "Apps.view ()",

  // `Timeline(of: <entries>)` → the entity audit trail (docs/audit.md) as a
  // native ordered list, mirroring the React renderer semantically: per entry an
  // action span, a `<time>` (the ISO `at`, verbatim — like the Angular arm), the
  // actor when recorded, and a `<dl>` of field changes when non-empty ("—" for a
  // null before/after: a create has no before, a destroy no after).  Feliz forks
  // the shared primitive because its "markup" is F# (`Html.orderedList [ … ]`),
  // not an HTML string.  The entries expression is the QueryView data-lambda
  // binding — already the unwrapped `AuditEntry list` (the `Loaded` arm bound
  // it), so no `?? []` guard is needed here.  SINGLE-LINE (the walker doesn't
  // re-indent seam output); the entry header renders even when `changes` is
  // empty — "someone ran `recalc` at 14:02" is information.
  renderTimeline: (call, ctx) => {
    if (call.kind !== "call") return null;
    const argNames = call.argNames ?? [];
    const named = argNames.indexOf("of");
    const arg = named >= 0 ? call.args[named] : (call.args ?? []).find((_, i) => !argNames[i]);
    if (!arg) return null;
    const entries = emitExpr(arg, ctx);
    const tid = stringNamed(call, "testid");
    const tidP = tid ? `prop.custom("data-testid", "${tid}"); ` : "";
    const side = (v: string): string =>
      `(match __change.${v} with Some __value -> string __value | None -> "—")`;
    const changeRow = `Html.div [ prop.children [ Html.dt [ prop.text __change.field ]; Html.dd [ prop.text (${side("before")} + " → " + ${side("after")}) ] ] ]`;
    const changes = `(if List.isEmpty __entry.changes then Html.none else Html.dl [ prop.className "app-timeline-changes"; prop.children (__entry.changes |> List.map (fun __change -> ${changeRow})) ])`;
    const actor = `(match __entry.actor with Some __actor -> Html.span [ prop.className "app-timeline-actor"; prop.text __actor ] | None -> Html.none)`;
    const time = `Html.time [ prop.custom("dateTime", __entry.at); prop.text __entry.at ]`;
    const action = `Html.span [ prop.className "app-timeline-action"; prop.text __entry.action ]`;
    const entry = `Html.li [ prop.className "app-timeline-entry"; prop.children [ ${action}; ${time}; ${actor}; ${changes} ] ]`;
    return `Html.orderedList [ ${tidP}prop.className "app-timeline"; prop.children (${entries} |> List.map (fun (__entry: AuditEntry) -> ${entry})) ]`;
  },

  // `Action { <instance>.<op> }` → a one-click operation button that DISPATCHES
  // `<Op><Agg> id` (the route id bound by the detail page's view fn).  The
  // trigger `Msg` + POST `Cmd` + refetch-on-success live in `update`/`Api` (wired
  // by from-contract.ts's `collectPageActions`); the view only dispatches.  The Feliz
  // seam OWNS the primitive (never falls through to the shared React-shaped
  // `emitAction`): resolution is bounded to a parameterless public op on a
  // single-record QueryView instance (`ctx.paramTypes` — the collector's twin);
  // an unresolved instance / param-carrying op (that's an `OperationForm`) emits
  // a comment, not broken F#.  Under `auth: ui`, a currentUser-only op `requires`
  // hides the button via `model.CurrentUser` (the action-level page-gate mirror).
  renderAction: (call, ctx) => {
    if (call.kind !== "call") return null;
    const argNames = call.argNames ?? [];
    const opRef = (call.args ?? []).find((_, i) => !argNames[i]);
    if (opRef?.kind !== "member" || opRef.receiver.kind !== "ref") {
      return giveUp(
        felizTarget,
        "loom.page-primitive-arg-invalid",
        "Action: first argument must be <instance>.<operation>",
      );
    }
    // A detail record (`paramTypes`) dispatches with the route `id`; a ROW of
    // a list (a `Table` column / `For` lambda — `listRowAggregates`) with its
    // own `id`.
    const recordAgg = ctx.paramTypes?.get(opRef.receiver.name);
    const aggName = recordAgg ?? ctx.listRowAggregates?.get(opRef.receiver.name);
    const agg = aggName ? ctx.aggregatesByName.get(aggName) : undefined;
    const op = agg?.operations.find(
      (o) => o.name === opRef.member && o.visibility === "public" && o.params.length === 0,
    );
    if (!agg || !op) {
      return giveUp(
        felizTarget,
        "loom.page-ref-unreachable",
        `Action(${opRef.receiver.name}.${opRef.member}): no parameterless public operation in scope (use OperationForm for an op with parameters)`,
      );
    }
    const action = felizAction(agg.name, op);
    const id = recordAgg ? "id" : `(${emitExpr(opRef.receiver, ctx)}.id)`;
    if (recordAgg) ctx.usesRouteId = true;
    // M-FT.5 — a `then:` effect rides the trigger as a closure (the collector
    // marks the action `hasThen`, which declares the `…Then` Msg pair); `update`
    // runs it once the POST succeeds.  Built HERE, where the QueryView binding
    // the effect may read (`toast(n.title)`) is still in scope.
    const thenArg = namedArgValue(call, "then");
    const dispatched = thenArg
      ? `${actionThenMsg(action)} (${id}, (fun () -> ${felizActionThen(thenArg, ctx)}))`
      : `${action.triggerMsg} ${id}`;
    // A `when`-gated op's `can_<op>` probe is per RECORD, so a row button does
    // not pre-disable on it; the server still answers the op's own refusal.
    const gate = recordAgg
      ? opGateFor(ctx, agg, op, canProbeFieldName(agg.name, op.name))
      : undefined;
    const gateProps = gate
      ? `prop.disabled ${gate.disabledExpr}; prop.title (if ${gate.disabledExpr} then ${gate.reasonExpr} else ""); `
      : "";
    const button = `Html.button [ prop.className "btn btn-primary"; ${gateProps}prop.onClick (fun _ -> dispatch (${dispatched})); prop.text "${action.label}" ]`;
    if (ctx.authUi) {
      const gate = opActionGate(op.clientGates);
      if (gate) {
        // One-line `match` (offside-safe, §24) referencing the Model's decoded
        // claims; no session → the button is hidden.
        return `(match model.CurrentUser with Some currentUser when ${gate} -> ${button} | _ -> Html.none)`;
      }
    }
    return button;
  },

  // `CreateForm(of: <Agg>)` → one `Html.input` per required create-input field
  // (bound to `model.<Agg>Form.<field>` + dispatching `Set<Agg>Form<Field>`) and
  // a submit button dispatching `Submit<Agg>CreateForm`.  The form STATE + encoder +
  // POST `Cmd` live in `update`/`Api` (wired by from-contract.ts's `collectPageForms`);
  // the view only reads/dispatches.  The field set is derived identically here
  // and in from-contract.ts (both `felizCreateForm` off the same enriched aggregate).
  renderCreateForm: (call, ctx) => {
    if (call.kind !== "call") return null;
    const names = call.argNames ?? [];
    const idx = names.indexOf("of");
    const ofArg = idx >= 0 ? call.args[idx] : undefined;
    const aggName = ofArg?.kind === "ref" ? ofArg.name : undefined;
    const agg = aggName ? ctx.aggregatesByName.get(aggName) : undefined;
    if (!agg || !aggName) return null;
    const home = ctx.model.homeOfAggregate(aggName);
    const request = home ? ctx.model.createRequestFields(home, agg) : [];
    const form = felizCreateForm(
      agg.name,
      request,
      home ? ctx.model.createInvariants(home, agg) : [],
      enumsFromBc(home),
      idLabelsFrom(ctx.aggregatesByName.values()),
      vosFromBc(home),
    );
    // The testid namespace the SHARED page objects fill against — the scaffold's
    // `testid:` arg (`orders-new`) when present, else the same `<plural>-new`
    // default the page-object builder computes from the aggregate.
    const base = stringNamed(call, "testid") ?? `${routeSegmentFor(agg.name)}-new`;
    const src: FormTextSource = {
      inputs: request,
      ownerOf: () => agg.name,
      bc: ctx.model.homeOfAggregate(aggName),
    };
    const { inputs, formError } = withServerErrors(form.formField, form.fields, base, true, (f) =>
      fieldInputText(ctx, src, f),
    );
    const arrays = form.fieldArrays.map((fa) =>
      renderFieldArray(form.formField, fa, ctx, src, base),
    );
    const createLabel = src.bc ? opModelText(ctx, src.bc, agg.name, "create") : undefined;
    const disabled = submitDisabled(form);
    const submit = `Html.button [ prop.custom("data-testid", "${base}-submit"); prop.className "btn btn-primary"; ${disabled}prop.onClick (fun _ -> dispatch ${form.submitMsg}); prop.text ${createLabel?.expr ?? fsString(opDefaultText(agg.name, "create"))} ]`;
    return `Html.div [ prop.custom("data-testid", "${base}"); prop.className "flex flex-col gap-3"; prop.children [ ${[...inputs, ...arrays, ...formError, submit].join("; ")} ] ]`;
  },

  // `OperationForm(of: <Agg>, op: <op>)` → one `Html.input` per op param + a
  // submit button dispatching `Submit<Op><Agg>OpForm id` (the op is instance-
  // qualified, so it carries the route id).  The form state + encoder + POST
  // live in `update`/`Api` (wired by from-contract.ts's `collectPageOperationForms`).
  // Falls through when the args aren't `of:`+`op:` refs or the op is unknown /
  // non-public / paramless.
  renderOperationForm: (call, ctx) => {
    if (call.kind !== "call") return null;
    const names = call.argNames ?? [];
    const ofArg = names.indexOf("of") >= 0 ? call.args[names.indexOf("of")] : undefined;
    const opArg = names.indexOf("op") >= 0 ? call.args[names.indexOf("op")] : undefined;
    // Resolve the op through either shape: the by-name `OperationForm(of:, op:)`,
    // or the instance-qualified `OperationForm(<binding>.<op>)` used inside a
    // single-record QueryView data lambda (the scaffold Detail's op modals),
    // whose receiver resolves via `ctx.paramTypes` (the collector's twin).
    let aggName: string | undefined;
    let opName: string | undefined;
    if (ofArg?.kind === "ref" && opArg?.kind === "ref") {
      aggName = ofArg.name;
      opName = opArg.name;
    } else {
      const inst = call.args.find((_, i) => !names[i]);
      if (inst?.kind === "member" && inst.receiver.kind === "ref") {
        aggName = ctx.paramTypes?.get(inst.receiver.name);
        opName = inst.member;
      }
    }
    if (!aggName || !opName) return null;
    const agg = ctx.aggregatesByName.get(aggName);
    const op = agg?.operations.find((o) => o.name === opName && o.visibility === "public");
    if (!agg || !op) return null;
    const form = felizOperationForm(
      agg.name,
      op,
      enumsFromBc(ctx.model.homeOfAggregate(aggName)),
      idLabelsFrom(ctx.aggregatesByName.values()),
      vosFromBc(ctx.model.homeOfAggregate(aggName)),
    );
    // A PARAM-LESS op (`confirm()`) renders too — an empty form with just the
    // submit (no inputs, no validity guard); the page object still drives it as
    // trigger → submit → form-detach.  (Only the whole-body `null` fall-throughs
    // above — unresolved refs / unknown op — bail.)
    ctx.usesRouteId = true; // the op dispatches with the route `id`
    // Testid namespace: the scaffold's `testid:` arg (`orders-op-addLine`) or the
    // `<plural>-op-<op>` default the page-object builder computes.  The form
    // container is `<base>-form`, the submit `<base>-submit` — the exact ids the
    // op page-object method waits for / clicks.
    const base = stringNamed(call, "testid") ?? `${routeSegmentFor(agg.name)}-op-${op.name}`;
    const src: FormTextSource = {
      inputs: op.formParams,
      ownerOf: (name) => paramLabelOwner(agg, name),
      bc: ctx.model.homeOfAggregate(aggName),
    };
    const { inputs, formError } = withServerErrors(
      form.formField,
      form.fields,
      base,
      opHasForm(form),
      (f) => fieldInputText(ctx, src, f),
    );
    const arrays = form.fieldArrays.map((fa) =>
      renderFieldArray(form.formField, fa, ctx, src, base),
    );
    const opLabel = src.bc ? opModelText(ctx, src.bc, agg.name, op.name) : undefined;
    // The submit guard reads `Validation.<validFn>`, only emitted when the form
    // has flat fields; an array-only form has no required-field guard.
    const disabled = submitDisabled(form);
    // A `when`-gated op also disables on its `can_<op>` probe (a page-entry read
    // collected by `collectPageGateProbes`), with the reason as the title.
    const gate = opGateFor(ctx, agg, op, canProbeFieldName(agg.name, op.name));
    const gated = gate
      ? `${submitDisabled(form, gate.disabledExpr)}prop.title (if ${gate.disabledExpr} then ${gate.reasonExpr} else ""); `
      : disabled;
    const submit = `Html.button [ prop.custom("data-testid", "${base}-submit"); prop.className "btn btn-primary"; ${gated}prop.onClick (fun _ -> dispatch (${form.submitMsg} id)); prop.text ${opLabel?.expr ?? `"${upperFirst(form.op)} ${upperFirst(form.aggregate)}"`} ]`;
    return `Html.div [ prop.custom("data-testid", "${base}-form"); prop.className "flex flex-col gap-3"; prop.children [ ${[...inputs, ...arrays, ...formError, submit].join("; ")} ] ]`;
  },

  // `WorkflowForm(runs: <wf>)` → one `Html.input` per workflow param + a
  // (paramless) submit button dispatching `Submit<Wf>WorkflowForm`.  The form state +
  // encoder + POST `/workflows/<wf>` Cmd live in `update`/`Api` (wired by
  // from-contract.ts's `collectPageWorkflowForms`).  Falls through when `runs:` isn't a
  // ref to a reachable workflow.
  renderWorkflowForm: (call, ctx) => {
    if (call.kind !== "call") return null;
    const names = call.argNames ?? [];
    const runsArg = names.indexOf("runs") >= 0 ? call.args[names.indexOf("runs")] : undefined;
    const wfName = runsArg?.kind === "ref" ? runsArg.name : undefined;
    const wf = wfName ? ctx.workflowsByName.get(wfName) : undefined;
    if (!wf || !wfName) return null;
    const home = ctx.model.homeOfWorkflow(wfName);
    const form = felizWorkflowForm(
      wf,
      enumsFromBc(home),
      idLabelsFrom(ctx.aggregatesByName.values()),
      vosFromBc(home),
      home ? ctx.model.formSpecEnv(home).payloadFields : undefined,
    );
    // A PARAM-LESS workflow (`run()`) renders too — an empty form with just the
    // submit (no inputs, no validity guard), matching `renderOperationForm`'s
    // param-less op.  (Returning null here dropped the whole primitive: the
    // shared fallback emits `primitive-form-of`, which the feliz pack has no
    // renderer for, so the form vanished into a pack comment.)
    // Testid namespace: the scaffold's `testid:` arg (`workflow-place_order`) or
    // the `workflow-<snake(wf)>` default the workflow page-object builder computes.
    const base = stringNamed(call, "testid") ?? `workflow-${snake(wf.name)}`;
    const src: FormTextSource = {
      inputs: wf.params,
      ownerOf: () => wf.name,
      bc: ctx.model.homeOfWorkflow(wfName),
    };
    const { inputs, formError } = withServerErrors(
      form.formField,
      form.fields,
      base,
      wfHasForm(form),
      (f) => fieldInputText(ctx, src, f),
    );
    const arrays = form.fieldArrays.map((fa) =>
      renderFieldArray(form.formField, fa, ctx, src, base),
    );
    const runLabel = src.bc ? workflowRunExpr(ctx, src.bc, wfName) : undefined;
    const disabled = submitDisabled(form);
    const submit = `Html.button [ prop.custom("data-testid", "${base}-submit"); prop.className "btn btn-primary"; ${disabled}prop.onClick (fun _ -> dispatch ${form.submitMsg}); prop.text ${runLabel ?? fsString(opDefaultText(wf.name, "run"))} ]`;
    return `Html.div [ prop.custom("data-testid", "${base}"); prop.className "flex flex-col gap-3"; prop.children [ ${[...inputs, ...arrays, ...formError, submit].join("; ")} ] ]`;
  },

  // `Modal(trigger: Button(…), OperationForm(<agg>.<op>))` — the scaffold detail's
  // action dialog.  Rendered as a native `<details>` DISCLOSURE (no MVU open-state
  // needed): the `<summary>` is the trigger label, and the wrapped operation form
  // (rendered inline through the SAME `renderOperationForm` seam) is revealed on
  // click.  The form's Model/Msg/update/Api wiring is collected independently by
  // from-contract.ts (its `collectPageOperationForms` walks the nested `OperationForm`),
  // so this only renders markup.  Returns null when there's no OperationForm child
  // or the op has no renderable form (→ the shared `emitModal` stub/comment path).
  renderModal(call: ExprIR, ctx): string | null {
    if (call.kind !== "call") return null;
    const names = call.argNames ?? [];
    const formChild = call.args.find(
      (a, i): a is ExprIR & { kind: "call" } =>
        !names[i] && a.kind === "call" && a.name === "OperationForm",
    );
    if (!formChild) return null;
    const form = felizTarget.renderOperationForm?.(formChild, ctx, 0);
    if (!form) return null;
    // A `when`-gated op: a `<summary>` cannot be `disabled`, so while the
    // `can_<op>` probe answers false the click is swallowed (the disclosure
    // never opens) and the summary carries `aria-disabled` + the reason.  The
    // inner submit is disabled too (`renderOperationForm`).
    const gate = modalOpGate(formChild, ctx);
    // The disclosure is CONTROLLED: the summary click is taken over (the browser's
    // own toggle is cancelled) and flips the form's `Open` flag, which drives
    // both `open` and whether the form is rendered at all.  That is what lets a
    // successful submit close it — the form leaves the page, as the other
    // frontends' modal does — instead of navigating the user away.
    const found0 = modalOp(formChild, ctx);
    const opForm = found0
      ? felizOperationForm(
          found0.agg.name,
          found0.op,
          enumsFromBc(ctx.model.homeOfAggregate(found0.agg.name)),
          idLabelsFrom(ctx.aggregatesByName.values()),
          vosFromBc(ctx.model.homeOfAggregate(found0.agg.name)),
        )
      : undefined;
    if (!opForm) return null;
    const open = `model.${formOpenField(opForm.formField)}`;
    const toggle = `dispatch ${formToggleMsg(opForm.formType)}`;
    const summaryGate = gate
      ? `prop.ariaDisabled ${gate.disabledExpr}; prop.title (if ${gate.disabledExpr} then ${gate.reasonExpr} else ""); prop.onClick (fun e -> e.preventDefault(); if not ${gate.disabledExpr} then ${toggle}); `
      : `prop.onClick (fun e -> e.preventDefault(); ${toggle}); `;
    // The trigger label is the `button` user-visible slot — already extracted
    // into the catalog as `page.<Page>.button.<hash>`, and read RAW here, so the
    // key was dead and the summary shipped in English at every locale (A13).
    // `localizedPositionalTranslation` hands back an `I18n.t <key> <default>`
    // F# expression under i18n and `undefined` otherwise, which keeps the raw
    // `prop.text "…"` spelling byte-identical when i18n is off.
    const triggerCall = namedArgValue(call, "trigger");
    // A `label(…)` trigger (the scaffold's op trigger) is model text: its
    // identity-keyed translation call, like any other `label(…)` expression.
    const triggerText =
      triggerCall?.kind === "call"
        ? triggerCall.args.find((_, i) => !(triggerCall.argNames ?? [])[i])
        : undefined;
    // A non-literal trigger (`Button { someState }`) is a computed label: it
    // renders as its value, never the placeholder word `modalTriggerLabel`
    // falls back to.
    const labelT =
      triggerText?.kind === "modelText" && ctx.i18nPrefix
        ? emitExpr(triggerText, ctx)
        : triggerText && triggerText.kind !== "literal" && triggerText.kind !== "modelText"
          ? `string (${emitExpr(triggerText, ctx)})`
          : triggerCall?.kind === "call"
            ? localizedPositionalTranslation(triggerCall, ctx, "button")
            : undefined;
    const label = modalTriggerLabel(call).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const summaryText = labelT ? `prop.text (${labelT})` : `prop.text "${label}"`;
    // The op page-object method CLICKS the trigger (`<slug>-op-<op>`) before it
    // waits for the form (`<slug>-op-<op>-form`, on the OperationForm wrapper the
    // seam above emits).  The scaffold puts that trigger testid on the Modal's
    // `trigger: Button(…, testid:)` (not the Modal call itself), so read it off
    // the trigger Button; the `<summary>` IS the trigger in this native
    // `<details>` disclosure.  Fall back to the Modal's own `testid:` (a custom
    // page may set it there).
    const names2 = call.argNames ?? [];
    const triggerArg =
      names2.indexOf("trigger") >= 0 ? call.args[names2.indexOf("trigger")] : undefined;
    const triggerTid =
      (triggerArg?.kind === "call" ? stringNamed(triggerArg, "testid") : undefined) ??
      stringNamed(call, "testid");
    const summaryTid = triggerTid ? `prop.custom("data-testid", "${triggerTid}"); ` : "";
    // The dialog's `title:` heads the revealed content, as it heads the
    // open/close Modal's box.
    const titleValue = namedArgValue(call, "title")
      ? localizedNamedValue(call, ctx, "modalTitle", "title")
      : undefined;
    const title = titleValue
      ? `Html.h3 [ prop.className "text-lg font-bold"; prop.children [ Html.text (${titleValue}) ] ]; `
      : "";
    // ONE line (the op form is one line) so it stays offside-safe spliced into
    // the enclosing Group's children list; paren-wrapped against sibling absorption.
    // A native <details> styled as a daisyUI `collapse` disclosure — the summary
    // is the trigger, the operation form the revealed `collapse-content`.
    const disclosure = `(Html.details [ prop.className "collapse collapse-arrow border border-base-300 bg-base-200"; prop.isOpen ${open}; prop.children [ Html.summary [ ${summaryTid}${summaryGate}prop.className "collapse-title font-medium"; ${summaryText} ]; Html.div [ prop.className "collapse-content"; prop.children [ (if ${open} then Html.div [ prop.children [ ${title}${form} ] ] else Html.none) ] ] ] ])`;
    // A currentUser-only `requires` hides the disclosure for a principal it
    // refuses — the same one-line `match` over the decoded claims `Action` uses.
    const found = ctx.authUi ? modalOp(formChild, ctx) : undefined;
    const userGate = found ? opActionGate(found.op.clientGates) : null;
    return userGate
      ? `(match model.CurrentUser with Some currentUser when ${userGate} -> ${disclosure} | _ -> Html.none)`
      : disclosure;
  },

  defaultInitFor: (type) => fsZeroValue(type),

  // --- Extern component seam (extern-component-escape-hatch.md) -----------
  // An extern `component X(…) extern from "…"` is a hand-written Feliz
  // component FUNCTION the user owns.  It is referenced BARE (`OrderChart {|
  // … |}`); the `App.fs` head `open`s its module (derived from the `from`
  // path), so a fully-qualified reference isn't needed and a missing module
  // fails `dotnet fable` — the fail-fast, matching the JSX frontends' `tsc`.
  // Props pass as an anonymous record; a prop-less component takes unit.
  renderUserComponent: (call, ctx, _depth) => {
    if (call.kind !== "call") return null;
    const declared = ctx.userComponents.get(call.name) ?? [];
    // A READ- or STATE-bearing component takes the `Model`, and an ACTION-bearing
    // one the `dispatch`, as leading curried arguments rather than props fields
    // (`component-emit.ts`'s `MODEL_PARAM` / `DISPATCH_PARAM` markers) — so drop
    // the markers from the props assignment and prefix the application with the
    // `model` / `dispatch` the caller's page view was handed.
    const takesModel = declared.some((p) => p.name === FELIZ_MODEL_PARAM);
    const takesDispatch = declared.some((p) => p.name === FELIZ_DISPATCH_PARAM);
    const params = declared.filter(
      (p) => p.name !== FELIZ_MODEL_PARAM && p.name !== FELIZ_DISPATCH_PARAM,
    );
    const callee = [
      call.name,
      ...(takesModel ? ["model"] : []),
      ...(takesDispatch ? ["dispatch"] : []),
    ].join(" ");
    ctx.usedUserComponents.add(call.name);
    const argNames = call.argNames ?? [];
    const filledByName = new Set(argNames.filter((n): n is string => n !== undefined));
    const fields: string[] = [];
    // Args destined for a `slot`-typed param — which the synthetic `children`
    // param of a `Slot { }`-bearing component is (`component-emit.ts`).  They
    // are MARKUP, so they walk (not `emitExpr`), in the CALLER's scope, and
    // several fold into one element.
    const slotArgs = new Map<string, ExprIR[]>();
    let cursor = 0;
    for (let i = 0; i < call.args.length; i++) {
      const arg = call.args[i]!;
      const named = argNames[i];
      let param: ParamIR | undefined;
      if (named !== undefined) {
        param = params.find((p) => p.name === named) ?? { name: named, type: { kind: "none" } };
      } else {
        while (cursor < params.length && filledByName.has(params[cursor]!.name)) cursor += 1;
        param = params[cursor];
        if (param !== undefined) cursor += 1;
      }
      // Past the declared params — with a `Slot { }` in the component this
      // cannot happen (the synthetic `children` param absorbs the extras); with
      // no slot to hold it, an extra positional arg has nowhere to go, so it is
      // dropped exactly as before.
      if (param === undefined) continue;
      if (param.type.kind === "slot") {
        const bucket = slotArgs.get(param.name) ?? [];
        bucket.push(arg);
        slotArgs.set(param.name, bucket);
        // A TRAILING slot (the synthetic `children`) absorbs the whole run of
        // positional args that follows, since children arrive as a run, not one
        // — so re-point the cursor at it.  A slot declared mid-list keeps
        // taking exactly one arg, as it did before.
        if (named === undefined && cursor === params.length) cursor -= 1;
        continue;
      }
      fields.push(`${fsIdent(param.name)} = ${emitExpr(arg, ctx)}`);
    }
    for (const p of params) {
      if (p.type.kind !== "slot") continue;
      // Default `ChildSlot` — a VALUE slot, and deliberately so: a lone slot
      // arg becomes `field = <expr>` in the anonymous record just below, where
      // a `yield!` is FS0747.  (Several args DO land in a `React.fragment [ … ]`
      // list, but the flag describes the slot, not the arity, and the wrapper
      // the restrictive answer produces is valid in both.)
      const walked = (slotArgs.get(p.name) ?? []).map((c) => oneLine(walk(c, ctx, 0)));
      // An F# anonymous record is EXACT — an unfilled field is a type error, not
      // an absent prop — so a slot the caller left empty is filled with the
      // renders-nothing element rather than omitted.
      const value =
        walked.length === 0
          ? "Html.none"
          : walked.length === 1
            ? walked[0]!
            : `React.fragment [ ${walked.join("; ")} ]`;
      fields.push(`${fsIdent(p.name)} = ${value}`);
    }
    // PAREN-WRAPPED.  An F# function application is not self-delimiting, so a
    // bare `Panel model dispatch {| … |}` spliced into a child slot is (a)
    // ambiguous against its neighbours in an argument position and (b)
    // indistinguishable, to the pack's `isRenderedElement` prefix test, from raw
    // TEXT — which made the pack wrap the component's own F# SOURCE in a string
    // literal whose inner `"` were unescaped, so `App.fs` did not parse (the
    // `Column { …, r => Panel(…) }` cell was the reproducer).  The leading `(`
    // is the element marker the ~20 `asChild` / `textOrChildren` slots key on.
    const app = fields.length > 0 ? `${callee} {| ${fields.join("; ")} |}` : `${callee} ()`;
    return `(${app})`;
  },

  /** A component body's `Slot { }` → the `children` field of the props record
   *  its function takes (`component-emit.ts` adds the field when the walk
   *  reports `usesChildren`).  The JSX `{children}` default is an F# ANONYMOUS
   *  RECORD expression over an unbound `children` — it does not compile.
   *
   *  PAREN-WRAPPED for the same reason `renderUserComponent` above is: a bare
   *  `props.children` starts with neither `Html.` nor `(`, so the pack's
   *  `isRenderedElement` prefix test read it as raw TEXT and a `Slot { }`
   *  landing in one of the ~20 text-OR-markup slots emitted the literal
   *  `Html.text "props.children"` — the slot's content silently dropped and the
   *  expression's own source shown to the user (`KeyValueRow { "P", Slot { } }`
   *  was the reproducer).  The wrap makes "every Feliz element starts with
   *  `Html.` or `(`" an invariant of the target rather than a property that
   *  happened to hold. */
  renderChildrenSlot: () => `(props.${FELIZ_CHILDREN_FIELD})`,

  // --- Markup seams — F# flavoured ---------------------------------------
  renderComment: (text: string) => `(* ${text} *)`,
  // A comment-only body leaves `let view … =` with no expression — follow the
  // comment with `Html.none` so the view still returns an element.
  wrapCommentOnlyRoot: (comment: string) => `${comment}\nHtml.none`,
  // A VISIBLE degradation notice — an F# comment inside a `children` list is
  // not an expression at all, so on this target the "honest skip" was neither
  // honest (the reader saw an empty card) nor safe.  `Html.p` renders through
  // the same Feliz DSL every other text node uses.
  renderNotice: (text: string) =>
    `Html.p [ prop.className "app-unsupported"; prop.text "${text.replace(/"/g, '\\"')}" ]`,
  // Child-position interpolation → a text node.  `Html.text` takes a `string`,
  // so a non-string value is coerced with F#'s `string` function; a value the
  // call site knows is already a `string` (a string literal, a Yes/No ternary
  // of string literals) skips the redundant wrap.  A field read keeps the cast
  // until scaffold accessors carry real types (see `provableStringType`).
  // An optional value is an F# option: `None` renders as empty text, never
  // as `string None`.  A read through an optional receiver is already a
  // `match … | None -> ""`, so only the value's own optionality applies here.
  renderInterpolation: (js: string, exprType?: TypeIR, absent?: InterpolationAbsence) =>
    absent === "value"
      ? `Html.text (${js} |> Option.map string |> Option.defaultValue "")`
      : isStringType(exprType)
        ? `Html.text (${js})`
        : `Html.text (string (${js}))`,
  renderAttrBinding: (name: string, js: string) => `prop.custom("${name}", ${js})`,
  // An F# string literal — how a user-visible string reaching the pack as a
  // VALUE (`localizedNamedValue`, D-I18N-ATTR) is spelled with i18n off.
  // Same escaping as `escapeText`; both land in an F# `"…"` body.
  renderStringLiteral: (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,

  // A call into the generated F# translation runtime (M-T1.11).  The JS
  // frontends' `t(key, default, values)` is not F#, so Feliz spells the same
  // call its own way — the key, the source default and the ICU hole values are
  // shared verbatim, so the catalog entry is identical.  Paren-wrapped: these
  // land inside `Html.text (…)` / `prop.custom(…, …)` argument positions where a
  // bare curried application would bind wrongly.
  renderTranslate: ({ key, message, values }) =>
    values && values.length > 0
      ? `(I18n.tf ${fsString(key)} ${fsString(message)} [ ${values
          .map((v) => `${fsString(v.name)}, box (${v.expr})`)
          .join("; ")} ])`
      : `(I18n.t ${fsString(key)} ${fsString(message)})`,
  // A rich-text sentence → the runtime's `I18n.rich`, a `span` of styled
  // elements.  Parenthesised, like `renderTranslate`, for the child slot.
  renderRichText: ({ key, message, values }) =>
    `(I18n.rich ${fsString(key)} ${fsString(message)} [ ${(values ?? [])
      .map((v) => `${fsString(v.name)}, box (${v.expr})`)
      .join("; ")} ])`,
  renderStyleAttr: () => "",
  // Implicit model-text sites (form labels, enum options, submit buttons, the
  // `EnumBadge` value) are keyed by identity through `renderTranslate`.
  modelTextImplicitSites: true,
  // An `EnumBadge`'s value → label lookup: a `match` over the wire value, the
  // raw value when no case applies.  `string` is identity on a string.
  renderEnumLabelLookup: (entries, subject) =>
    `(match string (${subject}) with ${entries
      .map((e) => `| ${fsString(e.value)} -> ${e.label}`)
      .join(" ")} | __value -> __value)`,
  // Raw text for markup TEXT position — F# string-body escaping (the pack
  // wraps it in `Html.text "…"` or `prop.text "…"`).
  escapeText: (text: string) => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"'),
  // Feliz has no separate HTML-attribute syntax — a widget property takes the
  // same F# string-literal body `escapeText` renders — so the attribute-
  // position twin (Wave 2 packet 2.2) is the same rule.
  escapeAttr: (text: string) => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"'),

  /** F# member SPELLING for a plain read.  The walker's default is the JS
   *  `<recv>.<member>`, which Fable rejects for the handful of members F#
   *  capitalises: an F# `list`/`array`/`string` exposes `.Length`, not
   *  `.length`.  Everything else falls through unchanged (a wire record's
   *  fields keep their DSL casing, so `row.name` is already correct).
   *
   *  This mirrors the method-call mapping `fs-expr.ts` applies on the update
   *  path — the same members, reached from the view side. */
  /** F# spelling for a model-derived identifier — a page/component param, a
   *  shell local, a `let` binding.  ~70 F# keywords are legal Loom field and
   *  param names (`member`, `end`, `val`, `base`, …) and the bare emit is a
   *  parse error, so those take the double-backtick spelling; everything else
   *  falls through `undefined` and is emitted unchanged.  F-022. */
  escapeIdent: (name: string) => (isFsKeyword(name) ? fsIdent(name) : undefined),

  // An absent record field is an F# `option`: map (or bind, when the member is
  // itself an option) through it.
  renderOptionalHop: ({ receiver, member, memberOptional }) =>
    `(${receiver} |> Option.${memberOptional ? "bind" : "map"} (fun __record -> __record.${fsIdent(member)}))`,

  renderOptionalBoolTest: (value) => ({
    absent: `(${value}).IsNone`,
    isTrue: `(${value} = Some true)`,
  }),

  renderMemberRead: ({ receiver, member, receiverType, receiverExpr, ctx }) => {
    // An OPTIONAL value-object receiver (`vehicle: Vehicle?` is an F# `option`)
    // has no fields: read through the option and fall back to the field type's
    // zero value, so the cell renders empty rather than failing to compile.
    const optional =
      receiverType?.kind === "optional"
        ? receiverType
        : receiverExpr && ctx
          ? apiReadMemberType(receiverExpr, ctx)
          : undefined;
    if (optional?.kind === "optional") {
      const fieldType =
        optional.inner.kind === "valueobject" && ctx
          ? optionalVoFieldType(optional.inner.name, member, ctx)
          : undefined;
      return `(match ${receiver} with Some __record -> __record.${fsIdent(member)} | None -> ${fieldType ? fsZeroValue(fieldType) : '""'})`;
    }
    switch (member) {
      case "length":
        return `(${receiver}.Length)`;
      default:
        // A wire-record field named after an F# keyword (`member`, `end`, `val`,
        // …) must be read through the double-backtick spelling — `row.member` is
        // a parse error, `` row.``member`` `` is the same field.  F-022.
        return isFsKeyword(member) ? `${receiver}.${fsIdent(member)}` : undefined;
    }
  },

  // --- DataGrid seam (M-T1.1) ----------------------------------
  //
  // Feliz hosts the REAL TanStack row model — `@tanstack/table-core` through
  // Fable interop — so the grid behaves identically to the four JSX frontends
  // rather than being re-implemented.  The child is a `[<ReactComponent>]`
  // declaration spliced into `App.fs` (React's `moduleDecl` shape: an F# module
  // holds many declarations, unlike a Vue SFC or a `.svelte` file).  See
  // `data-grid-child.ts` for the whole rationale.
  dataGridRowVar: FELIZ_GRID_ROW_VAR,
  renderDataGridChild: (spec, ctx) => renderFelizDataGridChild(spec, ctx),
  // The `RefLabel` module App.fs carries when a view calls it
  // (`feliz/ref-label-runtime.ts`); the id text becomes its fallback element.
  renderRefLabelWrap: (spec) => ({
    open: `RefLabel.view ${fsString(spec.apiPath)} (${spec.idExpr}) (`,
    close: ")",
  }),

  // --- Table control seams (M-T1.1) --------------------------------------
  //
  // Every write here dispatches a `Set<Field>` Msg rather than assigning: the
  // Feliz `renderStateWrite` is a no-op because Elmish state lives in `update`.
  // Those Msg cases exist because `Table` is registered in `wire.ts`'s
  // `BOUND_INPUT_PRIMITIVES` — its `sortKey`/`sortDir`/`page`/`filter` refs are
  // collected exactly like a `Field`'s `bind:`, so `boundSetMsg`/`boundSetArm`
  // generate the case and the arm (including the string→int parse `page` needs).
  //
  // Everything below stays on ONE line: these render INSIDE an enclosing
  // `prop.children [ … ]`, and F# is offside-sensitive (§24).

  /** Clickable column header driving `sortKey`/`sortDir`.  Re-clicking the
   *  ACTIVE column flips the direction; clicking a new one selects it and
   *  resets to ascending — which needs two Msgs, so that branch dispatches
   *  twice (Elmish folds each in turn; no combined Msg case required). */
  renderSortableHeader(spec) {
    const { header, field } = spec;
    const k = `model.${upperFirst(spec.sortKey.name)}`;
    const d = `model.${upperFirst(spec.sortDir.name)}`;
    const setK = `Set${upperFirst(spec.sortKey.name)}`;
    const setD = `Set${upperFirst(spec.sortDir.name)}`;
    const q = `"${field}"`;
    const onClick =
      `fun _ -> if ${k} = ${q} then dispatch (${setD} (if ${d} = "asc" then "desc" else "asc")) ` +
      `else (dispatch (${setK} ${q}); dispatch (${setD} "asc"))`;
    const indicator = `(if ${k} = ${q} then (if ${d} = "asc" then " ↑" else " ↓") else "")`;
    // A real `<button>`, like the JSX targets emit — keyboard-focusable, with
    // the implicit ARIA role the a11y gate wants.  `btn-ghost` keeps the header
    // reading as a header rather than a control.
    return (
      `Html.button [ prop.className "btn btn-ghost btn-xs px-1 font-bold"; prop.type'.button; ` +
      // The caption is a user-visible slot (`columnHeader`): under i18n it
      // arrives as an F# translation EXPRESSION, otherwise as raw text this
      // spells as a string literal — byte-identical to before.
      `prop.onClick (${onClick}); prop.text (${spec.headerValue ?? `"${header}"`} + ${indicator}) ]`
    );
  },

  /** Client-side sort.  The sort key is a runtime string but an F# record can't
   *  be indexed by one, so this matches the key against the sortable columns and
   *  compares the FIELD — which also types each comparison correctly (F#
   *  `compare` orders ints numerically, strings lexicographically), matching
   *  JS's relational `<` instead of stringifying everything. */
  renderSortedRows({ rowsExpr, sortKey, sortDir, columns }) {
    const k = `model.${upperFirst(sortKey.name)}`;
    const d = `model.${upperFirst(sortDir.name)}`;
    // The match LABEL is the wire column name; the two field READS are F#
    // identifiers, so a column named after an F# keyword needs the
    // double-backtick spelling (`compare a.``member`` b.``member``).  F-022.
    const arms = columns
      .map((f) => `| "${f}" -> compare a.${fsIdent(f)} b.${fsIdent(f)}`)
      .join(" ");
    // No sortable column resolved a field → nothing to sort by; leave the rows
    // alone rather than emitting a `match` whose only arm is the wildcard.
    if (arms === "") return rowsExpr;
    return (
      `(${rowsExpr} |> List.sortWith (fun a b -> ` +
      `let c = (match ${k} with ${arms} | _ -> 0) in if ${d} = "desc" then -c else c))`
    );
  },

  /** A `Chart`'s plotted data is the `Remote<'T list>` Model field ITSELF, not
   *  a mapped row array: `View.chart` matches on the Remote (so a chart renders
   *  empty while loading, like every other Feliz read) and applies the `x:`/`y:`
   *  accessors the pack builds.  The default seam's `?? []` + `.map` + `Number`
   *  are JavaScript, and the per-row projection it does for the JS chart
   *  libraries buys nothing here — F# reads the record's fields directly. */
  renderChartData({ queryExpr }) {
    // `queryExpr` is the Model FIELD name — `bindDataAccess` returns it bare
    // because Elmish has no hook to hoist, and each consumer names the record
    // it reads from.  The QueryView pack renderer prefixes `model.` for exactly
    // the same reason.
    return `model.${queryExpr}`;
  },

  /** Client-side page window.  `List.skip` raises when the count exceeds the
   *  list length, so this filters on the index instead — total-safe, and it
   *  mentions the rows expression once. */
  renderClientPaging({ rowsExpr, page, pageSize }) {
    const p = `model.${upperFirst(page.name)}`;
    const lo = `((${p} - 1) * ${pageSize})`;
    return {
      rowsExpr:
        `(${rowsExpr} |> List.indexed |> List.filter ` +
        `(fun (i, _) -> i >= ${lo} && i < ${p} * ${pageSize}) |> List.map snd)`,
      // Ceiling division on ints — F# has no `Math.ceil` over an int quotient.
      totalPagesExpr: `(max 1 ((List.length (${rowsExpr}) + ${pageSize} - 1) / ${pageSize}))`,
    };
  },

  renderServerTotalPages: (totalPagesExpr: string) => `(max 1 (${totalPagesExpr}))`,

  // Server-paged mode is ON as of the M-T2.6 Feliz leg: a controlled `.all`
  // read decodes the envelope's `totalPages` into a sibling Model field, and
  // the page/sort `Set<Field>` arms refetch, so both halves the pager needs are
  // in place.

  /** Prev / "Page N of M" / Next.  `page` is an int state field, but the shared
   *  `Set<Field>` arm parses from a string (that is how every bound input
   *  dispatches), so the new page number is stringified on the way in. */
  renderPager({ page, totalPagesExpr, chrome }) {
    const p = `model.${upperFirst(page.name)}`;
    const setP = `Set${upperFirst(page.name)}`;
    // The page count is read four times (label, Next's disabled, Next's target
    // clamp) and in client mode it carries the whole filter+sort chain, so bind
    // it ONCE.  `let … in …` keeps that on one line, which the offside rule
    // needs here (§24).
    const tp = "__totalPages";
    const go = (v: string) => `prop.onClick (fun _ -> dispatch (${setP} (string ${v})))`;
    const prev =
      `Html.button [ prop.className "btn btn-sm"; prop.type'.button; ` +
      `prop.disabled (${p} <= 1); ${go(`(max 1 (${p} - 1))`)}; prop.text ${chrome.prevValue} ]`;
    // Under i18n the counter is an `I18n.tf` call over `chrome.pageOf`, whose
    // locale may reorder the two numbers; with i18n off it is `undefined` and
    // this `sprintf` — the sentence this target has always emitted — stands.
    const counter = chrome.pageOfValue(p, tp) ?? `(sprintf "Page %d of %d" ${p} ${tp})`;
    const label = `Html.span [ prop.text ${counter} ]`;
    const next =
      `Html.button [ prop.className "btn btn-sm"; prop.type'.button; ` +
      `prop.disabled (${p} >= ${tp}); ${go(`(min ${tp} (${p} + 1))`)}; prop.text ${chrome.nextValue} ]`;
    return (
      `(let ${tp} = ${totalPagesExpr} in ` +
      `Html.div [ prop.className "flex items-center justify-end gap-2 mt-3"; ` +
      `prop.custom("data-testid", "pager"); prop.children [ ${prev}; ${label}; ${next} ] ])`
    );
  },

  /** The search box above a filterable table — the same controlled-input idiom
   *  the pack's `Field` uses (`prop.value` + `onChange` dispatching `Set…`). */
  renderFilterInput(filter, labels) {
    const v = `model.${upperFirst(filter.name)}`;
    const set = `Set${upperFirst(filter.name)}`;
    return (
      `Html.input [ prop.className "input input-bordered input-sm w-full max-w-xs mb-3"; ` +
      `prop.type'.search; prop.placeholder (${labels.placeholderValue}); prop.ariaLabel (${labels.ariaValue}); ` +
      `prop.custom("data-testid", "table-filter"); prop.value ${v}; ` +
      `prop.onChange (fun (s: string) -> dispatch (${set} s)) ]`
    );
  },

  /** Case-insensitive substring filter.  The JSX targets search `Object.values
   *  (row)`; Fable has no reliable runtime value enumeration for an F# record,
   *  so this searches the fields the table DISPLAYS — narrower than every row
   *  value, and named as such in `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/T1-ui-frontend.md` rather than
   *  left to be discovered. */
  renderFilteredRows({ rowsExpr, filter, columns }) {
    const q = `model.${upperFirst(filter.name)}`;
    if (columns.length === 0) return rowsExpr;
    const vals = columns.map((f) => `string r.${fsIdent(f)}`).join("; ");
    return (
      `(${rowsExpr} |> List.filter (fun r -> let __needle = (${q}).Trim().ToLower() in ` +
      `__needle = "" || ([ ${vals} ] |> List.exists (fun v -> v.ToLower().Contains(__needle)))))`
    );
  },

  /** F# has no adjacent-sibling concatenation — `a\nb` sequences and discards
   *  `a` — so a table with a filter box and/or a pager becomes a real flex
   *  column.  A plain table never reaches here. */
  joinRoots: (parts: readonly string[]) =>
    `Html.div [ prop.className "flex flex-col"; prop.children [ ${parts.join("; ")} ] ]`,

  // --- Handler seams — MVU dispatch --------------------------------------
  // A button's `onClick: inc` reaches this with statements `["inc();"]`; the
  // hoisted wrapper (`renderNamedHandler`) turns `inc` into `dispatch Inc`.
  renderEventHandler: (stmts, expr) =>
    `fun _ -> ${expr ?? (stmts ?? []).map((s) => s.replace(/;\s*$/, "")).join("; ")}`,
  // Declare a named action as a dispatch wrapper at the view top: the effect
  // body itself is projected into `update`, so the view handler only
  // dispatches the Msg.  Ignores `bodyStmts` (they belong to `update`).
  renderNamedHandler: (name, param) =>
    param
      ? `    let ${fsIdent(name)} ${fsIdent(param)} = dispatch (${msgCase(name)} ${fsIdent(param)})`
      : `    let ${fsIdent(name)} () = dispatch ${msgCase(name)}`,

  // --- Expression-syntax leaves (F#) — forwarded to the shared table ------
  exprLiteral: (lit, value) => FS_LEAVES.literal(lit, value),
  exprBinary: (left, right, op) => FS_LEAVES.binary(left, right, op as never),
  exprUnary: (op, operand) => FS_LEAVES.unary(op as "-" | "!", operand),
  exprTernary: (cond, then, otherwise) => FS_LEAVES.ternary(cond, then, otherwise),
  exprCoalesce: (left, fallback) => FS_LEAVES.coalesce(left, fallback),
  exprConvert: (value, target, from) => FS_LEAVES.convert(value, target as never, from as never),
  exprList: (elements) => FS_LEAVES.list(elements),
  exprObject: (fields) => FS_LEAVES.object([...fields]),
  exprStringLength: (recv) => fsCodePointLength(recv),
  // A duration is a `System.TimeSpan` here, not the JS frontends' millisecond
  // number — and datetime arithmetic is `.Add`/`.Subtract`, not `+`/`-`.  Both
  // seams forward to the SAME shared table the MVU update path uses, so
  // `until + days(7)` cannot mean one thing in a page body and another in an
  // action body.
  exprDuration: (unit, amount) => FS_LEAVES.duration(unit, amount),
  exprTemporalBinary: (left, right, e) => fsTemporalBinary(left, right, e),
  // A record's `=` is structural already; the seam only lifts an optional /
  // plain value-object pair into one type (`alt = Some shipTo`).
  exprValueEquality: (left, right, e) => fsValueEquality(left, right, e),
  // `5 / 2` is `2.5` in Loom's type system, but F#'s integer `/` truncates —
  // and F# has NO implicit numeric conversion where Loom widens (`int + long`,
  // `qty * price`).  The seam converts the operands; it forwards to the SAME
  // shared function the MVU update path uses, so a numeric op cannot mean one
  // thing in a page body and another in an action body.
  // A `money?` side: lift it (`decimal option` vs `decimal` is an F# type
  // error, and option ORDER puts `None` below every value) — `fsMoneyBinary`.
  exprMoneyBinary: (left, right, e) => fsMoneyBinary(left, right, e),
  exprNumericBinary: (left, right, e) => fsNumericBinary(left, right, e),

  // Scalar intrinsics — the SAME F# table the MVU update path uses
  // (`renderFsMethodCall`), so `s.replace(a, b)` cannot mean one thing in a
  // page body and another in an action body.  Without this seam the view path
  // has no intrinsic arm and emits Loom's own spelling verbatim
  // (`(model.Name.toUpper())`), which is not F#.
  renderIntrinsic: (receiverType, member, recv, args) =>
    renderFsIntrinsic(receiverType, member, recv, args),

  // Collection ops — likewise the SAME F# table the MVU update path uses.
  // Without it the view path emitted `allCustomers.count` verbatim, which is
  // not F# (`loom.frontend-collection-op-unsupported` refused the body rather
  // than let `dotnet fable` fail on it).
  renderCollectionOp: (spec) => renderFsCollectionOp(spec),

  // A lambda in EXPRESSION position (a collection op's callback) is `fun p ->
  // body`, not the shared default's JS arrow.  This seam is what retires the
  // gate's Feliz `map` carve-out: `rows.map(o => o.name)` was ungated
  // everywhere else and shipped `(o) => o.name` — verbatim JavaScript in an
  // `.fs` file — on this one target, so `MAP_UNRENDERED_FRAMEWORK` had to gate
  // the op here alone.
  exprLambda: (param, body) => FS_LEAVES.lambda(param, body),
};

export { fsString };

/** The `can_<op>` gate of a `Modal`'s `OperationForm` child — resolved through
 *  the same two shapes `renderOperationForm` accepts — or undefined when the op
 *  is ungated / unresolvable. */
/** The aggregate + public operation a Modal's `OperationForm` child names. */
function modalOp(formChild: ExprIR & { kind: "call" }, ctx: WalkContext) {
  const names = formChild.argNames ?? [];
  const ofArg = names.indexOf("of") >= 0 ? formChild.args[names.indexOf("of")] : undefined;
  const opArg = names.indexOf("op") >= 0 ? formChild.args[names.indexOf("op")] : undefined;
  let aggName: string | undefined;
  let opName: string | undefined;
  if (ofArg?.kind === "ref" && opArg?.kind === "ref") {
    aggName = ofArg.name;
    opName = opArg.name;
  } else {
    const inst = formChild.args.find((_, i) => !names[i]);
    if (inst?.kind === "member" && inst.receiver.kind === "ref") {
      aggName = ctx.paramTypes?.get(inst.receiver.name);
      opName = inst.member;
    }
  }
  const agg = aggName ? ctx.aggregatesByName.get(aggName) : undefined;
  const op = agg?.operations.find((o) => o.name === opName && o.visibility === "public");
  return agg && op ? { agg, op } : undefined;
}

function modalOpGate(formChild: ExprIR & { kind: "call" }, ctx: WalkContext) {
  const found = modalOp(formChild, ctx);
  return found
    ? opGateFor(ctx, found.agg, found.op, canProbeFieldName(found.agg.name, found.op.name))
    : undefined;
}

/** The declared type of `<voName>.<member>`, looked up across the bounded
 *  contexts the walk carries; undefined when the value object is unknown. */
function optionalVoFieldType(voName: string, member: string, ctx: WalkContext): TypeIR | undefined {
  for (const home of ctx.model.homes) {
    const vo = home.valueObjects.find((v) => v.name === voName);
    if (vo) return vo.fields.find((f) => f.name === member)?.type;
  }
  return undefined;
}
