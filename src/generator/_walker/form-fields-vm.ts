// ---------------------------------------------------------------------------
// View-model preparer for a single form-input field.  Picks the
// right field-input-* template per type and assembles the VM data
// the template needs.  Recursive value-objects don't render here —
// the preparer returns nested children, the renderer walks them in
// TS so the per-pack templates stay flat.
//
// Shares the testid shape and option-label resolution rules
// (`X id`'s display field; placeholder fallback when the target
// lacks a display) with `formInput` in form-helpers.ts.
// ---------------------------------------------------------------------------

import type { TypeIR } from "../../ir/types/loom-ir.js";
import {
  type ModelTextRef,
  modelTextKey,
  pickerLabel,
  pickerLabelFacet,
} from "../../util/model-text-key.js";
import { humanize } from "../../util/naming.js";
import {
  idTargetHookVar,
  initialValueTs,
  memberSeedTs,
  type PickerTarget,
  unwrapOpt,
} from "../_frontend/form-helpers.js";
import {
  type FormFieldArms,
  type FormFieldSpec,
  formFieldSpec,
  recordKindOf,
  renderFormField,
} from "../_frontend/form-spec.js";
import type { FormFieldVM } from "../_frontend/view-models.js";
import type { WalkerHome, WalkerModel } from "./walker-model.js";

export function prepareFormFieldVM(
  path: string,
  t: TypeIR,
  ctx: WalkerHome,
  testId: string,
  aggregatesByName: ReadonlyMap<string, PickerTarget>,
  /** The walk's model: whether a referenced aggregate's list read is paged,
   *  and which context a label is keyed under.  A model that reaches no
   *  aggregate answers "the bare array", the conservative answer per
   *  `isPagedAllRead` — a bare-array read of an envelope renders an empty
   *  list, while an `.items` read of a bare array is a type error AND an
   *  empty list. */
  model: WalkerModel,
  /** The model type the field is declared on (an aggregate, value object or
   *  workflow) or the action it is a parameter of, for its identity-keyed label;
   *  absent when the input names no model fact.  Nested value-object fields key under the value object. */
  labelOwner?: string | Omit<ModelTextRef, "facet" | "member">,
  /** The reference frontend and pack: enum inputs, nested ones included, start
   *  with nothing chosen, and a picker's label names the record, not its id. */
  live = false,
): FormFieldVM {
  const vm = prepareFormFieldVMInner(path, t, ctx, testId, aggregatesByName, model, live);
  if (labelOwner === undefined) return vm;
  const leaf = path.split(".").pop()!;
  const labelKey = modelTextKey({
    ...(typeof labelOwner === "string" ? model.modelTextType(labelOwner, ctx) : labelOwner),
    facet: live && vm.template === PICKER_TEMPLATE ? pickerLabelFacet(leaf) : "field",
    member: leaf,
  });
  return { ...vm, labelKey };
}

/** The template of a reference field shown as a picker over the target's records. */
const PICKER_TEMPLATE = "field-input-id-select";

/** True when a form shows `field` as a picker over the target's records. */
export function showsPicker(
  field: { name: string; type: TypeIR },
  home: WalkerHome,
  model: WalkerModel,
): boolean {
  const spec = formFieldSpec(field, model.formSpecEnv(home), field.name);
  return (spec.kind === "ref" || spec.kind === "optionalRef") && spec.picker?.hasDisplay === true;
}

/** The identity key of every value of enum `name`, in declaration order. */
function enumValueKeysOf(
  name: string,
  values: readonly string[],
  ctx: WalkerHome,
  model: WalkerModel,
): string[] {
  const owner = model.modelTextType(name, ctx);
  return values.map((v) => modelTextKey({ ...owner, facet: "value", member: v }));
}

function prepareFormFieldVMInner(
  path: string,
  t: TypeIR,
  ctx: WalkerHome,
  testId: string,
  aggregatesByName: ReadonlyMap<string, PickerTarget>,
  model: WalkerModel,
  live: boolean,
): FormFieldVM {
  // Label = humanised leaf segment so nested VO fields render as
  // "Amount" / "Currency" rather than "price.amount" / etc.
  const leaf = path.split(".").pop()!;
  const spec = formFieldSpec({ name: leaf, type: t }, model.formSpecEnv(ctx), path);
  const arm: JsxArmCtx = {
    path,
    label: humanize(leaf),
    testId,
    errorExpr: errorAccess(path),
    ctx,
    aggregatesByName,
    model,
    live,
  };
  if (live && spec.variants) return variantVM(spec, arm);
  return renderFormField(spec, JSX_FORM_FIELD_ARMS, arm);
}

interface JsxArmCtx {
  path: string;
  label: string;
  testId: string;
  errorExpr: string;
  ctx: WalkerHome;
  aggregatesByName: ReadonlyMap<string, PickerTarget>;
  model: WalkerModel;
  live: boolean;
}

/** The VM fields every arm shares; each arm names its `template` literally
 *  (`template: "field-input-…"`), which is what the pack-render reachability
 *  scrape reads. */
function base(c: JsxArmCtx): Omit<FormFieldVM, "template"> {
  return { path: c.path, label: c.label, testId: c.testId, errorExpr: c.errorExpr };
}

/** A select over an optional field offers the way back to nothing chosen. */
function clearableOf(f: FormFieldSpec): { clearable?: true } {
  return f.optional ? { clearable: true } : {};
}

function refVM(f: FormFieldSpec, c: JsxArmCtx): FormFieldVM {
  const targetName = f.picker!.target;
  const target = c.aggregatesByName.get(targetName);
  // The Select picker reads the option label off the wire `display`
  // field — backends emit the `derived display: string = ...`
  // expression as a JSON field on the response DTO, so the picker
  // doesn't need to know the underlying source expression shape.
  // Text-input fallback only when there's truly no display to read
  // — target unresolved (cross-module ref to an aggregate the
  // context doesn't see) or target has no `derived display` at all.
  if (!target?.display) {
    // The placeholder is what an end user reads; the missing `derived display`
    // is the author's matter, reported at generate time.
    return {
      ...base(c),
      template: "field-input-id-text",
      placeholderJson: JSON.stringify(`${humanize(targetName)} ID`),
    };
  }
  const hookVar = idTargetHookVar(target);
  return {
    ...base(c),
    ...(c.live ? { label: pickerLabel(c.path.split(".").pop()!) } : {}),
    template: "field-input-id-select",
    ...clearableOf(f),
    hookVar,
    displayField: "display",
    optionsExpr: idSelectOptionsExpr(hookVar),
  };
}

function valueObjectVM(f: FormFieldSpec, c: JsxArmCtx): FormFieldVM {
  const children = f.children!.map((cf) =>
    prepareFormFieldVM(
      `${c.path}.${cf.name}`,
      cf.type,
      c.ctx,
      `${c.testId}-${cf.name}`,
      c.aggregatesByName,
      c.model,
      groupLabelOwner(f, c),
      c.live,
    ),
  );
  return { ...base(c), template: "field-input-valueobject", children };
}

/** A union on the reference frontend and pack: a select of its variants, and the
 *  inputs of the chosen one. */
function variantVM(f: FormFieldSpec, c: JsxArmCtx): FormFieldVM {
  const { payloadFields } = c.model.formSpecEnv(c.ctx);
  return {
    ...base(c),
    template: "field-input-variant",
    ...clearableOf(f),
    variants: f.variants!.map(({ tag, record, children }) => ({
      tag,
      label: humanize(tag),
      ...(record ? { labelKey: recordNameKey(recordLabelOwner(record, tag, c.ctx)!, c) } : {}),
      zeroTs: `{ ${[
        `type: ${JSON.stringify(tag)}`,
        ...children.map((cf) => `${cf.name}: ${memberSeedTs(cf, c.ctx, payloadFields, true)}`),
      ].join(", ")} }`,
      children: children.map((cf) =>
        prepareFormFieldVM(
          `${c.path}.${cf.name}`,
          cf.type,
          c.ctx,
          `${c.testId}-${cf.name}`,
          c.aggregatesByName,
          c.model,
          record && recordLabelOwner(record, tag, c.ctx),
          true,
        ),
      ),
    })),
  };
}

/** The catalog key of a record's own name. */
function recordNameKey(owner: RecordLabelOwner, c: Pick<JsxArmCtx, "model" | "ctx">): string {
  const of = typeof owner === "string" ? c.model.modelTextType(owner, c.ctx) : owner;
  return modelTextKey({ ...of, facet: "name.one" });
}

/** What a group's fields are labelled under: the value object, or on the reference
 *  frontend and pack the payload record. */
function groupLabelOwner(f: FormFieldSpec, c: JsxArmCtx): RecordLabelOwner | undefined {
  if (f.record === "payload" && !c.live) return undefined;
  return recordLabelOwner(f.record, f.valueObject, c.ctx);
}

/** What the fields of a record a form holds are labelled under, by the record's
 *  name: a value object is a model type of its own, a payload one of the context. */
export type RecordLabelOwner = string | Omit<ModelTextRef, "facet" | "member">;

export { recordKindOf };

export function recordLabelOwner(
  record: "valueobject" | "payload" | undefined,
  name: string | undefined,
  home: WalkerHome,
): RecordLabelOwner | undefined {
  if (name === undefined) return undefined;
  return record === "payload" ? { ctx: home.name, type: name } : name;
}

/** A scalar / enum / id array renders the pack's disabled stub: the
 *  `field-input-array` template with no `rowFields`. */
function arrayStubVM(_f: FormFieldSpec, c: JsxArmCtx): FormFieldVM {
  return { ...base(c), template: "field-input-array" };
}

/** The JSX-family (React / Vue / Svelte) arm per form field kind.  Each arm
 *  picks the pack's `field-input-*` template and assembles its view-model. */
export const JSX_FORM_FIELD_ARMS: FormFieldArms<FormFieldVM, JsxArmCtx> = {
  string: (f, c) =>
    c.live && f.json
      ? { ...base(c), template: "field-input-json", ...clearableOf(f) }
      : { ...base(c), template: "field-input-string" },
  int: (_f, c) => ({ ...base(c), template: "field-input-int" }),
  decimal: (_f, c) => ({ ...base(c), template: "field-input-decimal" }),
  money: (_f, c) => ({ ...base(c), template: "field-input-money" }),
  // A switch has no third state to say "not given" with.
  bool: (f, c) =>
    c.live && f.optional
      ? { ...base(c), template: "field-input-bool-select" }
      : { ...base(c), template: "field-input-bool" },
  // A calendar `date` gets a DATE picker (`<input type="date">`), whose value
  // is already the wire's `YYYY-MM-DD` — no zone conversion on either side.
  date: (_f, c) => ({ ...base(c), template: "field-input-date" }),
  datetime: (_f, c) => ({ ...base(c), template: "field-input-datetime" }),
  // A `File`-typed field renders a file-upload input: the pack's
  // `field-input-file` template wraps a `<Controller>` whose `onChange`
  // receives the uploaded `FileRef` (via `api.upload`).
  file: (_f, c) => ({ ...base(c), template: "field-input-file" }),
  enum: (f, c) => ({
    ...base(c),
    template: "field-input-enum-select",
    ...clearableOf(f),
    enumValuesJson: JSON.stringify(f.enumValues),
    enumValueKeys: enumValueKeysOf(f.enumName!, f.enumValues!, c.ctx, c.model),
  }),
  ref: refVM,
  optionalRef: refVM,
  valueObject: valueObjectVM,
  optionalValueObject: (f, c) => ({
    ...valueObjectVM(f, c),
    optionalGroup: {
      zeroTs: initialValueTs(
        unwrapOpt(f.type),
        c.ctx,
        false,
        c.model.formSpecEnv(c.ctx).payloadFields,
        c.live,
      ),
    },
  }),
  scalarArray: (f, c) => ({
    ...base(c),
    ...(c.live && f.files
      ? { template: "field-input-file" as const, many: true as const }
      : {
          template: "field-input-array" as const,
          arrayInput: { kind: "scalar" as const, element: f.elementKind ?? "string" },
        }),
  }),
  enumArray: (f, c) =>
    f.enumValues
      ? {
          ...base(c),
          template: "field-input-array",
          arrayInput: { kind: "enum", valuesJson: JSON.stringify(f.enumValues) },
        }
      : arrayStubVM(f, c),
  refArray: (f, c) => {
    const target = f.picker ? c.aggregatesByName.get(f.picker.target) : undefined;
    if (!target) return arrayStubVM(f, c);
    return {
      ...base(c),
      template: "field-input-array",
      arrayInput: {
        kind: "ref",
        optionsExpr: idSelectOptionsExpr(idTargetHookVar(target)),
        hookVar: idTargetHookVar(target),
        hasDisplay: target.display,
      },
    };
  },
  objectArray: (f, c) => objectArrayVM(f, c),
};

/** An array of a value-object → a dynamic-row field-array: one repeatable
 *  group per element, each carrying the value-object's sub-fields.  The row
 *  sub-fields carry BARE sub-paths (`sku`) so a `useFieldArray`-style template
 *  splices the runtime index (`items.${index}.sku`). */
function objectArrayVM(f: FormFieldSpec, c: JsxArmCtx): FormFieldVM {
  const leaf = c.path.split(".").pop()!;
  // Row sub-fields carry a BARE sub-path (`sku`, not `items.sku`) so a
  // dynamic-row template splices the runtime index; numeric sub-fields
  // flag `valueAsNumber` so their register coerces the string input.
  //
  // `money` is deliberately NOT numeric here: a money value is a string
  // (or a `Decimal`) in form state and on the wire — never a JS number.
  // `valueAsNumber` would coerce the row input to a number, which fails
  // the `moneySchema` union (`Decimal | string`) and, were it to pass,
  // would put a JSON number on a wire the backends parse as a decimal
  // string.  Same contract the flat money field already honours via
  // `Controller` + `Decimal`.
  const NUMERIC = new Set(["field-input-int", "field-input-decimal"]);
  const rowFields = f.children!.map((vf) => {
    const vm = prepareFormFieldVM(
      vf.name,
      vf.type,
      c.ctx,
      `${c.testId}-${vf.name}`,
      c.aggregatesByName,
      c.model,
      groupLabelOwner(f, c),
      c.live,
    );
    // The row's own error access: the sub-field VM's `errorExpr` was built
    // from its BARE path (`errors.voyage?.message`) and points at nothing,
    // because the errors object mirrors the form VALUES — where the
    // sub-field sits under the array element.  `index` is the row
    // template's loop variable.
    const withRowError = { ...vm, rowErrorExpr: rowErrorAccess(c.path, vf.name) };
    return NUMERIC.has(vm.template) ? { ...withRowError, valueAsNumber: true } : withRowError;
  });
  // A fresh row starts as a fresh group does.
  const { payloadFields } = c.model.formSpecEnv(c.ctx);
  const cells = f.children!.map(
    (vf) => `${vf.name}: ${memberSeedTs(vf, c.ctx, payloadFields, true)}`,
  );
  const defaultRowJson = c.live ? `{ ${cells.join(", ")} }` : defaultObjectValue(rowFields);
  return {
    ...base(c),
    template: "field-input-array",
    rowFields,
    elementName: f.valueObject,
    arrayPascal: leaf.charAt(0).toUpperCase() + leaf.slice(1),
    defaultRowJson,
  };
}

/** The object literal a frozen frontend's freshly-appended row (or a group
 *  inside it) starts from, keyed by each sub-field's own name. */
function defaultObjectValue(fields: readonly FormFieldVM[]): string {
  const entries = fields.map((f) => `${f.path.split(".").pop()}: ${defaultRowValue(f)}`);
  return `{ ${entries.join(", ")} }`;
}

/** The value a freshly-appended dynamic row seeds one sub-field with.  A
 *  number or money cell holds the typed text, so it starts on its zero as text
 *  (`"0"`), parsed on submit by the form text rule like any other. */
function defaultRowValue(f: FormFieldVM): string {
  // A value object is a nested object; an optional one is absent until its
  // presence box is ticked.
  if (f.template === "field-input-valueobject") {
    return f.optionalGroup ? "null" : defaultObjectValue(f.children ?? []);
  }
  if (f.template === "field-input-array") return "[]";
  if (f.template === "field-input-money") return '"0"';
  if (f.template === "field-input-bool") return "false";
  // An enum row starts on its first value, the option its select shows.
  if (f.template === "field-input-enum-select" && f.enumValuesJson) {
    const first = (JSON.parse(f.enumValuesJson) as string[])[0];
    if (first !== undefined) return JSON.stringify(first);
  }
  return f.template === "field-input-int" || f.template === "field-input-decimal" ? "0" : '""';
}

/** RHF errors live at `errors.foo.bar.baz?.message` — translate a dot-
 *  path into the matching access expression. */
/** The id-select picker's option source: the target's `use<Plural>Options()`
 *  query, whose `data` is every row as a bare array (`_frontend/api-module.ts`
 *  `pickerOptionsHook`).  Every JSX/markup pack splices this verbatim, so the
 *  `field-input-id-select.hbs` templates carry no opinion about the wire. */
function idSelectOptionsExpr(hookVar: string): string {
  return `${hookVar}.data ?? []`;
}

/** The text a field's error renders: `fieldErrorText(errors.foo?.bar)`, which
 *  localizes the error by its catalog code when the form RENDERS (so a locale
 *  change re-renders it), falling back to the English message.  The helper is
 *  the React projects' `src/lib/field-error.ts`; only the React packs read
 *  `errorExpr`. */
function errorAccess(path: string): string {
  const parts = path.split(".");
  return `${FIELD_ERROR_TEXT}(errors.${parts.join("?.")})`;
}

/** Error text for one sub-field of one dynamic row —
 *  `fieldErrorText(errors.legs?.[index]?.voyage)`.  `arrayPath` is the array
 *  field's dotted path (so a nested array still optional-chains through its
 *  parents); `sub` is the row sub-field's bare name.  `index` is emitted
 *  verbatim: it is the row template's own loop variable, not a value this
 *  layer knows. */
export function rowErrorAccess(arrayPath: string, sub: string): string {
  const parts = arrayPath.split(".");
  return `${FIELD_ERROR_TEXT}(errors.${parts.join("?.")}?.[index]?.${sub.split(".").join("?.")})`;
}

/** The render-time field-error localizer a form's `errorExpr` calls. */
export const FIELD_ERROR_TEXT = "fieldErrorText";
