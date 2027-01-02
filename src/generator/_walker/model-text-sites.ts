// ---------------------------------------------------------------------------
// IMPLICIT model-text sites — words a frontend renders about the model with no
// `label(…)` call in the source: a form field's label, an enum select's option
// labels, an `EnumBadge`'s value, an operation form's submit button and default
// dialog title, a create form's submit button.
//
// Each is keyed by model identity through `src/util/model-text-key.ts`, the
// same helper the `label(…)` lowering uses, so the catalog has ONE entry per
// model fact however many pages, forms and badges show it.
//
// Two halves that must agree:
//
//   - the EMIT half (`formFieldModelTextTokens`, `opModelText`, …) turns a site
//     into its translation call — only when the UI is i18n-enabled AND the
//     target's packs consume the tokens (`WalkerTarget.modelTextImplicitSites`);
//     otherwise the site keeps its humanized English, byte-identical;
//   - the CATALOG half (`implicitModelTextEntries`) enumerates the same keys off
//     the UI's form calls.  It is merged under the already-enabled gate
//     (`chromeMergedWhenEnabled`), like the form chrome: a form must never turn
//     the translation runtime on by itself.
// ---------------------------------------------------------------------------

import { instanceFieldKind } from "../../ir/plan/instance-view.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type { BoundedContextIR, ExprIR, TypeIR, UiIR } from "../../ir/types/loom-ir.js";
import { formOperandOf } from "../../ir/util/api-forms.js";
import { routedProjectionName } from "../../ir/util/projection-read.js";
import {
  enumPool,
  findValueObjectInScope,
  type ScopeEnum,
  unionVariantsOf,
  variantFields,
} from "../../ir/util/reachable-types.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import {
  type ModelTextEntry,
  type ModelTextRef,
  modelTextDefaultOfKey,
  modelTextEntry,
  modelTextKey,
  pickerLabelFacet,
} from "../../util/model-text-key.js";
import { humanize } from "../../util/naming.js";
import type { FormFieldVM } from "../_frontend/view-models.js";
import { ENUMS_IMPORT, type NamedEnum, namedEnums } from "./enum-names.js";
import { recordKindOf, recordLabelOwner, showsPicker } from "./form-fields-vm.js";
import { historyActions, historyAggregate, historyFields } from "./history-rows.js";
import { CHROME_MESSAGES, chromeKey } from "./i18n-chrome.js";
import { localizedModelText, localizedModelTextNode } from "./i18n-emit.js";
import type { MessageEntry } from "./i18n-extract.js";
import { nameFrom } from "./name-from.js";
import { simpleAccessorField } from "./primitives/data-grid-shape.js";
import { isReferencePair } from "./reference-pair.js";
import { lambdaArg, namedArgValue, stringNamed } from "./shared/args.js";
import type { WalkContext } from "./walker-core.js";
import type { WalkerAggregate, WalkerHome, WalkerModel } from "./walker-model.js";

const STRING: TypeIR = { kind: "primitive", name: "string" };

/** True when the implicit sites render through the translation runtime. */
export function implicitModelTextOn(ctx: WalkContext): boolean {
  return ctx.i18nPrefix !== undefined && ctx.target.modelTextImplicitSites === true;
}

/** `((v: string | null | undefined): string => v == null ? "" : ({ "Draft": t(…), … } as Record<string, string>)[v] ?? v)`
 *  — the label of an enum value, by its wire value.  The parameter admits
 *  `null`/`undefined` because an optional enum field reaches the badge unset,
 *  and renders as the empty string there.  `keys` parallels `values`. */
function enumLabelFn(ctx: WalkContext, values: readonly string[], keys: readonly string[]): string {
  const entries = values.map((v, i) => {
    return `${JSON.stringify(v)}: ${localizedModelText(ctx, keys[i]!, modelTextDefaultOfKey(keys[i]!))}`;
  });
  return `((v: string | null | undefined): string => v == null ? "" : ({ ${entries.join(", ")} } as Record<string, string>)[v] ?? v)`;
}

/** The enum whose values `keys` label, by its shared name — on the reference
 *  frontend and pack, whose pages import it from `lib/enums.ts`. */
function sharedEnum(ctx: WalkContext, keys: readonly string[]): NamedEnum | undefined {
  if (!isReferencePair(ctx) || keys[0] === undefined) return undefined;
  return namedEnums(ctx.model).get(keys[0]);
}

/** The `(value → label)` entries of an enum, each label the translation call of
 *  the value's identity key.  `keys` parallels `values`. */
export function enumLabelEntries(
  ctx: WalkContext,
  values: readonly string[],
  keys: readonly string[],
): Array<{ value: string; label: string }> {
  return values.map((v, i) => ({
    value: v,
    label: localizedModelText(ctx, keys[i]!, modelTextDefaultOfKey(keys[i]!)),
  }));
}

/** The label of `valueExpr`'s enum value as one expression: the typed
 *  `enumLabelFn` applied to it, or — for a target whose template language has
 *  no arrow functions or type assertions (`WalkerTarget.renderEnumLabelLookup`)
 *  — that target's own lookup. */
function enumLabelLookup(
  ctx: WalkContext,
  values: readonly string[],
  keys: readonly string[],
  valueExpr: string,
): string {
  const shared = sharedEnum(ctx, keys);
  if (shared) {
    return `${nameFrom(ctx, ENUMS_IMPORT, shared.label)}(${valueExpr})`;
  }
  if (ctx.target.renderEnumLabelLookup) {
    return ctx.target.renderEnumLabelLookup(enumLabelEntries(ctx, values, keys), valueExpr);
  }
  return `${enumLabelFn(ctx, values, keys)}(${valueExpr})`;
}

/** The pack-template tokens of one form field's identity-keyed text:
 *  `labelExpr` (the label as an expression) and, for an enum select,
 *  `enumLabelFn` (value → option label) and the list it is picked from.  Empty when the site is off, so the
 *  templates fall back to their literal spelling. */
export function formFieldModelTextTokens(
  ctx: WalkContext,
  vm: FormFieldVM,
): Record<string, string> {
  if (!implicitModelTextOn(ctx)) return {};
  const out: Record<string, string> = {};
  if (vm.labelKey) out.labelExpr = localizedModelText(ctx, vm.labelKey, vm.label);
  if (vm.enumValueKeys && vm.enumValuesJson) {
    const shared = sharedEnum(ctx, vm.enumValueKeys);
    if (shared) {
      out.enumLabelFn = nameFrom(ctx, ENUMS_IMPORT, shared.label);
      out.enumValuesJson = nameFrom(ctx, ENUMS_IMPORT, shared.valueList);
    } else {
      out.enumLabelFn = enumLabelFn(ctx, JSON.parse(vm.enumValuesJson), vm.enumValueKeys);
    }
  }
  return out;
}

/** An operation's label as both a markup token and an expression, keyed
 *  `<Ctx>.<Agg>.op.<op>`; undefined when the site is off. */
export function opModelText(
  ctx: WalkContext,
  home: WalkerHome,
  aggName: string,
  opName: string,
): { markup: string; expr: string } | undefined {
  if (!implicitModelTextOn(ctx)) return undefined;
  const { key, defaultText } = modelTextEntry({
    ...ctx.model.modelTextType(aggName, home),
    facet: "op",
    member: opName,
  });
  const expr = localizedModelText(ctx, key, defaultText);
  return { markup: ctx.target.renderInterpolation(expr, STRING), expr };
}

/** The visible text of an `Action { x.<op> }` button, as markup for a text
 *  position: the operation's identity-keyed translation call under i18n (the
 *  key the scaffold's operation forms and `implicitModelTextEntries` share),
 *  else the humanized operation name. */
export function actionButtonLabel(
  ctx: WalkContext,
  agg: { readonly name: string },
  opName: string,
): string {
  const home = ctx.model.homeOfAggregate(agg.name);
  return (home && opModelText(ctx, home, agg.name, opName)?.markup) || humanize(opName);
}

/** The English default of an operation's identity-keyed label
 *  (`<Ctx>.<Type>.op.<op>`): what a button reads when its ui carries no
 *  translation runtime, so the literal and the catalog entry cannot drift. */
export function opDefaultText(typeName: string, opName: string): string {
  return modelTextEntry({ ctx: undefined, type: typeName, facet: "op", member: opName })
    .defaultText;
}

/** The English default of a workflow's run button: what it starts, by name, on
 *  the reference frontend and pack; a frozen one keeps "Run". */
export function workflowRunDefault(wfName: string, live: boolean): string {
  return live ? humanize(wfName) : "Run";
}

/** The key and English default of a workflow's run button,
 *  `<Ctx>.<Workflow>.op.run` — the one spelling every target's `WorkflowForm`
 *  submit reads. */
export function workflowRunEntry(
  wfName: string,
  home: WalkerHome,
  model: WalkerModel,
  live = false,
): { key: string; defaultText: string } {
  const entry = modelTextEntry({
    ...model.modelTextType(wfName, home),
    facet: "op",
    member: "run",
  });
  return live ? { ...entry, defaultText: workflowRunDefault(wfName, true) } : entry;
}

/** A workflow form's run button as a target-native expression; undefined when
 *  the site is off (the target keeps its literal "Run"). */
export function workflowRunExpr(
  ctx: WalkContext,
  home: WalkerHome,
  wfName: string,
): string | undefined {
  if (!implicitModelTextOn(ctx)) return undefined;
  const { key, defaultText } = workflowRunEntry(wfName, home, ctx.model, isReferencePair(ctx));
  return localizedModelText(ctx, key, defaultText);
}

/** {@link workflowRunExpr} as a markup token. */
export function workflowRunModelText(
  ctx: WalkContext,
  home: WalkerHome,
  wfName: string,
): string | undefined {
  const expr = workflowRunExpr(ctx, home, wfName);
  return expr === undefined ? undefined : ctx.target.renderInterpolation(expr, STRING);
}

/** The identity-keyed text of ONE form input, resolved off the model rather
 *  than a pack view-model — for the frontends whose forms are emitted from a
 *  spec, not rendered through pack templates (Feliz, Flutter).  Mirrors
 *  `prepareFormFieldVM`'s keying: a declared field of `owner` is
 *  `<Ctx>.<Owner>.field.<leaf>`, a flattened value-object leaf keys under the
 *  value object, and an enum select's options key under the enum. */
export interface FormInputModelText {
  readonly key: string;
  readonly defaultText: string;
  /** For an enum input: each value with its identity key and English default. */
  readonly enumOptions?: ReadonlyArray<{
    readonly value: string;
    readonly key: string;
    readonly defaultText: string;
  }>;
}

function unwrapInputType(t: TypeIR): TypeIR {
  let cur = t;
  while (cur.kind === "optional") cur = cur.inner;
  if (cur.kind === "array") {
    cur = cur.element;
    while (cur.kind === "optional") cur = cur.inner;
  }
  return cur;
}

/** Resolve the model text of the input `leaf`, reached from `inputs` by
 *  walking the value-object keys in `path` (outermost first).  `ownerOf` names
 *  the model type a TOP-LEVEL input is declared on (`undefined` ⇒ the input
 *  names no model fact and keeps its English).  `undefined` when the input
 *  cannot be resolved against `home`. */
export function formInputModelText(
  inputs: readonly { name: string; type: TypeIR }[],
  path: readonly string[],
  leaf: string,
  ownerOf: (name: string) => string | undefined,
  home: WalkerHome | undefined,
  model: WalkerModel,
): FormInputModelText | undefined {
  if (!home) return undefined;
  let fields: readonly { name: string; type: TypeIR }[] = inputs;
  let owner: string | undefined;
  let nested = false;
  for (const key of path) {
    const f = fields.find((x) => x.name === key);
    const t = f ? unwrapInputType(f.type) : undefined;
    const vo = t?.kind === "valueobject" ? findValueObjectInScope(home, t.name) : undefined;
    if (!vo) return undefined;
    fields = vo.fields;
    owner = vo.name;
    nested = true;
  }
  const field = fields.find((x) => x.name === leaf);
  if (!field) return undefined;
  if (!nested) owner = ownerOf(leaf);
  if (owner === undefined) return undefined;
  const { key, defaultText } = modelTextEntry({
    ...model.modelTextType(owner, home),
    facet: "field",
    member: leaf,
  });
  const t = unwrapInputType(field.type);
  const en = t.kind === "enum" ? enumPool(home).find((e) => e.name === t.name) : undefined;
  if (!en) return { key, defaultText };
  const enumCtx = model.modelTextType(en.name, home);
  return {
    key,
    defaultText,
    enumOptions: en.values.map((v) => {
      const e = modelTextEntry({ ...enumCtx, facet: "value", member: v });
      return { value: v, key: e.key, defaultText: e.defaultText };
    }),
  };
}

/** The type a form input's label is keyed under: the aggregate when it
 *  declares a field of that name (an operation parameter mirroring a field),
 *  else none — an input that names no model fact keeps its English. */
export function paramLabelOwner(
  agg: { readonly name: string; readonly fields: readonly { readonly name: string }[] },
  name: string,
): string | undefined {
  return agg.fields.some((f) => f.name === name) ? agg.name : undefined;
}

/** What a form input's label is keyed under: the name of a model type that has a
 *  member of the input's name, or the action the input is a parameter of. */
export type LabelOwner = string | Omit<ModelTextRef, "facet" | "member">;

/** The context, type and action of the key `owner`'s members are labelled under. */
function labelOwnerRef(
  owner: LabelOwner,
  home: WalkerHome,
  model: WalkerModel,
): Omit<ModelTextRef, "facet" | "member"> {
  return typeof owner === "string" ? model.modelTextType(owner, home) : owner;
}

/** {@link paramLabelOwner} on the reference frontend and pack: a parameter of `op`
 *  that sets a field the record leaves out is the field's too, and one that names no
 *  field is keyed under the operation. */
export function opParamLabelOwner(
  agg: { readonly name: string; readonly fields: readonly { readonly name: string }[] },
  op: { readonly name: string; readonly storedParams?: readonly string[] },
  name: string,
  home: WalkerHome,
  model: WalkerModel,
): LabelOwner {
  if (op.storedParams?.includes(name)) return agg.name;
  return paramLabelOwner(agg, name) ?? { ...model.modelTextType(agg.name, home), action: op.name };
}

/** The same for an input of the write that goes to an explicit route: the operation id
 *  stands where a type's name does. */
export function routedParamLabelOwner(
  agg: { readonly name: string; readonly fields: readonly { readonly name: string }[] } | undefined,
  operationId: string,
  name: string,
  home: WalkerHome,
): LabelOwner {
  return (agg && paramLabelOwner(agg, name)) ?? { ctx: home.name, type: operationId };
}

/** `EnumBadge` — the value's label lookup wrapped around `valueExpr`, when the
 *  value's enum is known and the site is on; else `valueExpr` unchanged. */
export function enumBadgeValueExpr(
  ctx: WalkContext,
  enumName: string | undefined,
  valueExpr: string,
): string {
  if (!enumName || !implicitModelTextOn(ctx)) return valueExpr;
  for (const home of ctx.model.homes) {
    const en = enumPool(home).find((e) => e.name === enumName);
    if (!en) continue;
    const owner = ctx.model.modelTextType(en.name, home);
    const keys = en.values.map((v) => modelTextKey({ ...owner, facet: "value", member: v }));
    return enumLabelLookup(ctx, en.values, keys, valueExpr);
  }
  return valueExpr;
}

/** What a `Chart` plots, by name: the text entry of each axis's field, keyed as
 *  `label(<Projection>.<field>)` is.  Undefined when the call names no
 *  projection, or an axis no plain field. */
export function chartAxisTexts(
  call: ExprIR & { kind: "call" },
  model: WalkerModel,
): { readonly x: ModelTextEntry; readonly y: ModelTextEntry } | undefined {
  const of = namedArgValue(call, "of");
  const type = of?.kind === "member" ? of.member : routedProjectionName(of);
  const ctx = type && model.contextOfProjection(type);
  const x = simpleAccessorField(lambdaArg(call, "x"));
  const y = simpleAccessorField(lambdaArg(call, "y"));
  if (!type || !ctx || !x || !y) return undefined;
  const text = (member: string): ModelTextEntry =>
    modelTextEntry({ ctx, type, facet: "field", member });
  return { x: text(x), y: text(y) };
}

/** The chrome sentence that names a chart without a `label:`. */
export function chartChromeName(call: ExprIR & { kind: "call" }): "barChart" | "lineChart" {
  return stringNamed(call, "kind") === "line" ? "lineChart" : "barChart";
}

/** The option words of a `SelectField` that `screen-texts.ts` found a catalog
 *  entry for, by option value. */
export const OPTION_LABELS_ARG = "optionLabels";

/** The label of a `SelectField` option, `valueExpr` being its value: an enum
 *  value's own label, the translated word of a written option, else the value. */
export function selectOptionLabelExpr(
  ctx: WalkContext,
  call: ExprIR & { kind: "call" },
  valueExpr: string,
): string {
  const options = namedArgValue(call, "options");
  if (options?.kind !== "list") return valueExpr;
  const enums = new Set(options.elements.map(enumOfValue));
  const [only] = enums;
  if (enums.size === 1 && only) return enumBadgeValueExpr(ctx, only, valueExpr);
  const labels = namedArgValue(call, OPTION_LABELS_ARG);
  if (labels?.kind !== "object") return valueExpr;
  const entries = labels.fields.map(
    (f) =>
      `${JSON.stringify(f.name)}: ${f.value.kind === "modelText" ? localizedModelTextNode(ctx, f.value) : JSON.stringify(f.name)}`,
  );
  return `(({ ${entries.join(", ")} } as Record<string, string>)[${valueExpr}] ?? ${valueExpr})`;
}

/** The enum a written value belongs to (`Size.Small`). */
function enumOfValue(e: ExprIR): string | undefined {
  return e.kind === "ref" && e.refKind === "enum-value" ? e.enumName : undefined;
}

// ---------------------------------------------------------------------------
// Catalog half
// ---------------------------------------------------------------------------

/** Which of the frontends rendering a ui label a picker without the "Id"
 *  (`prepareFormFieldVM`'s `live`): with `some`, the others still read the
 *  field's own text. */
export type PickerLabels = "all" | "some";

/** Catalog entries for a form input `name: type` declared on `owner`: its
 *  label, plus — through its type — the labels a nested value object's inputs
 *  and an enum select's options render.  Mirrors `prepareFormFieldVM`. */
function fieldEntries(
  owner: LabelOwner | undefined,
  field: { name: string; type: TypeIR },
  home: WalkerHome,
  model: WalkerModel,
  out: MessageEntry[],
  pickers: PickerLabels | undefined,
  seen: Set<string> = new Set(),
): void {
  if (owner !== undefined) {
    const facet =
      pickers && showsPicker(field, home, model) ? pickerLabelFacet(field.name) : "field";
    for (const f of facet === "picker" && pickers === "some"
      ? [facet, "field" as const]
      : [facet]) {
      const e = modelTextEntry({
        ...labelOwnerRef(owner, home, model),
        facet: f,
        member: field.name,
      });
      out.push({ key: e.key, message: e.defaultText });
    }
  }
  let t = field.type;
  while (t.kind === "optional") t = t.inner;
  if (t.kind === "array") {
    t = t.element;
    while (t.kind === "optional") t = t.inner;
  }
  if (t.kind === "enum") {
    const en = enumPool(home).find((x) => x.name === (t as { name: string }).name);
    if (en) out.push(...enumEntries(en, home, model));
  } else if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(home, t.name);
    if (vo && !seen.has(vo.name)) {
      const next = new Set(seen).add(vo.name);
      for (const vf of vo.fields) fieldEntries(vo.name, vf, home, model, out, pickers, next);
    }
  } else if (pickers) {
    recordEntries(t, home, model, out, pickers, seen);
  }
}

/** The labels of a payload's inputs, and of a union's variants and theirs, which the
 *  reference frontend alone has (`variantVM`, `groupLabelOwner`). */
function recordEntries(
  t: TypeIR,
  home: WalkerHome,
  model: WalkerModel,
  out: MessageEntry[],
  pickers: PickerLabels,
  seen: ReadonlySet<string>,
): void {
  /** The inputs of the record `of`, under its own name. */
  const held = (fields: readonly { name: string; type: TypeIR }[], of: TypeIR) => {
    const name = variantTag(of);
    const owner = recordLabelOwner(recordKindOf(of), name, home)!;
    if (seen.has(name)) return;
    const next = new Set(seen).add(name);
    for (const f of fields) fieldEntries(owner, f, home, model, out, pickers, next);
  };
  // A bounded context holds its records as `payloads`, a contract's home as `records`.
  const scope =
    "payloads" in home ? { ...home, records: (home as BoundedContextIR).payloads } : home;
  const variants = unionVariantsOf(t, scope);
  if (!variants) {
    if (recordKindOf(t)) held(variantFields(t, scope), t);
    return;
  }
  for (const v of variants) {
    const kind = recordKindOf(v);
    if (!kind) continue;
    const owner = labelOwnerRef(recordLabelOwner(kind, variantTag(v), home)!, home, model);
    const e = modelTextEntry({ ...owner, facet: "name.one" });
    out.push({ key: e.key, message: e.defaultText });
    held(variantFields(v, scope), v);
  }
}

function enumEntries(en: ScopeEnum, home: WalkerHome, model: WalkerModel): MessageEntry[] {
  const owner = model.modelTextType(en.name, home);
  return en.values.map((v) => {
    const e = modelTextEntry({ ...owner, facet: "value", member: v });
    return { key: e.key, message: e.defaultText };
  });
}

function opEntry(
  agg: WalkerAggregate,
  opName: string,
  home: WalkerHome,
  model: WalkerModel,
): MessageEntry {
  const e = modelTextEntry({
    ctx: model.modelTextOwner(agg.name, home),
    type: agg.name,
    facet: "op",
    member: opName,
  });
  return { key: e.key, message: e.defaultText };
}

/** A form call's named reference arg (`of:` / `runs:`), as a ref or literal. */
function namedRef(call: ExprIR & { kind: "call" }, name: string): string | undefined {
  const idx = (call.argNames ?? []).indexOf(name);
  const arg = idx >= 0 ? call.args[idx] : undefined;
  if (arg?.kind === "ref") return arg.name;
  if (arg?.kind === "literal" && arg.lit === "string") return arg.value;
  return undefined;
}

/** Every implicit model-text catalog entry a UI's forms and badges render,
 *  read off its page and component bodies against `model`.  Enum values are
 *  catalogued for every enum the model's contexts declare: the enum of an
 *  `EnumBadge`, or of a live frontend's `Chart` axis, is a property of the row
 *  it reads, not of the call. */
export function implicitModelTextEntries(
  ui: UiIR,
  model: WalkerModel,
  opts: { optionalCreateInputs?: boolean; pickerLabels?: PickerLabels } = {},
): MessageEntry[] {
  const out: MessageEntry[] = [];
  const { aggregates, workflows } = model;
  let rendersBadge = false;
  // The form of an api's write asks for what the call does not give.
  const writeFormEntries = (operand: NonNullable<ReturnType<typeof formOperandOf>>): void => {
    const { pageApiOp: api } = operand;
    const given = new Set(operand.argNames ?? []);
    if (api.kind === "operation") {
      const hit = aggregates.get(api.aggregate);
      const op = hit?.agg.operations.find((o) => o.name === api.verb && o.visibility === "public");
      if (!hit || !op) return;
      out.push(opEntry(hit.agg, op.name, hit.home, model));
      for (const p of op.formParams.filter((x) => !given.has(x.name))) {
        const owner = opParamLabelOwner(hit.agg, op, p.name, hit.home, model);
        fieldEntries(owner, p, hit.home, model, out, opts.pickerLabels);
      }
      return;
    }
    const home = api.sent && model.homes.find((h) => h.name === api.sent?.context);
    if (!api.sent?.form || !home) return;
    const agg = aggregates.get(api.sent.form.subjects[0]?.aggregate ?? "")?.agg;
    for (const p of api.sent.params.filter((x) => !given.has(x.name))) {
      const owner = routedParamLabelOwner(agg, api.operationId, p.name, home);
      fieldEntries(owner, p, home, model, out, opts.pickerLabels);
    }
  };
  const visit = (body: ExprIR | undefined) =>
    walkExprDeep(body, (e) => {
      if (e.kind !== "call") return;
      if (e.name === "CreateForm") {
        const hit = aggregates.get(namedRef(e, "of") ?? "");
        if (!hit) return;
        for (const f of model
          .createRequestFields(hit.home, hit.agg)
          .filter((x) => opts.optionalCreateInputs || opts.pickerLabels || !x.optional)) {
          fieldEntries(hit.agg.name, f, hit.home, model, out, opts.pickerLabels);
        }
        out.push(opEntry(hit.agg, "create", hit.home, model));
      } else if (e.name === "OperationForm" && formOperandOf(e)) {
        writeFormEntries(formOperandOf(e)!);
      } else if (e.name === "OperationForm") {
        const opArg = (e.argNames ?? []).indexOf("op");
        const named = opArg >= 0 ? e.args[opArg] : undefined;
        const positional = e.args.find((_, i) => !(e.argNames ?? [])[i]);
        const opName =
          named?.kind === "ref"
            ? named.name
            : positional?.kind === "member"
              ? positional.member
              : undefined;
        if (!opName) return;
        const owner = namedRef(e, "of");
        const candidates = owner
          ? [aggregates.get(owner)].filter((x) => x !== undefined)
          : [...aggregates.values()];
        for (const { agg, home } of candidates) {
          const op = agg.operations.find((o) => o.name === opName && o.visibility === "public");
          if (!op) continue;
          out.push(opEntry(agg, opName, home, model));
          for (const p of op.params)
            fieldEntries(
              opts.pickerLabels
                ? opParamLabelOwner(agg, op, p.name, home, model)
                : paramLabelOwner(agg, p.name),
              p,
              home,
              model,
              out,
              opts.pickerLabels,
            );
        }
      } else if (e.name === "WorkflowForm") {
        const hit = workflows.get(namedRef(e, "runs") ?? "");
        if (!hit) return;
        const run = workflowRunEntry(hit.wf.name, hit.home, model, opts.pickerLabels !== undefined);
        out.push({ key: run.key, message: run.defaultText });
        for (const p of hit.wf.params)
          fieldEntries(hit.wf.name, p, hit.home, model, out, opts.pickerLabels);
      } else if (e.name === "Action") {
        const ref = (e.args.find((_, i) => !(e.argNames ?? [])[i]) ?? e.args[0]) as
          | ExprIR
          | undefined;
        if (ref?.kind !== "member" || ref.receiver.kind !== "ref") return;
        // The receiver is an in-scope instance whose aggregate the IR does not
        // name here, so every aggregate declaring the public operation is
        // catalogued — the same candidate rule `OperationForm` uses.
        for (const { agg, home } of aggregates.values()) {
          if (agg.operations.some((o) => o.name === ref.member && o.visibility === "public")) {
            out.push(opEntry(agg, ref.member, home, model));
          }
        }
      } else if (e.name === "InstanceView") {
        const of = e.args[(e.argNames ?? []).indexOf("of")];
        if (of?.kind !== "call" || of.callKind !== "page-api-op") return;
        const read = model.instanceRead(of.pageApiOp.operationId);
        for (const f of read?.fields ?? []) {
          const kind = instanceFieldKind(f.type);
          if (!read || !kind) continue;
          // A `Money` shows as one value, so its own fields carry no label.
          const shown = kind.kind === "money" ? { name: f.name, type: STRING } : f;
          fieldEntries(read.workflow, shown, read.home, model, out, undefined);
        }
      } else if (e.name === "QueryView" && opts.pickerLabels) {
        const hit = aggregates.get(historyAggregate(namedArgValue(e, "of"), aggregates) ?? "");
        if (!hit) return;
        rendersBadge = true;
        for (const op of historyActions(hit.agg)) out.push(opEntry(hit.agg, op, hit.home, model));
        for (const f of historyFields(hit.agg))
          fieldEntries(
            hit.agg.name,
            { name: f.name, type: STRING },
            hit.home,
            model,
            out,
            undefined,
          );
      } else if (e.name === "IdLink" && opts.pickerLabels) {
        out.push({
          key: chromeKey("refHidden"),
          message: CHROME_MESSAGES[chromeKey("refHidden")]!,
        });
      } else if (e.name === "EnumBadge" || (e.name === "Stat" && opts.pickerLabels)) {
        rendersBadge = true;
      } else if (e.name === "Chart" && opts.pickerLabels) {
        rendersBadge = true;
        const axes = chartAxisTexts(e, model);
        if (!axes) return;
        // The tooltip names the series; the rest of the name gives way to a `label:`.
        const named = (e.argNames ?? []).includes("label");
        for (const t of named ? [axes.y] : [axes.x, axes.y])
          out.push({ key: t.key, message: t.defaultText });
        const key = chromeKey(chartChromeName(e));
        if (!named) out.push({ key, message: CHROME_MESSAGES[key]! });
      } else if (e.name === "SelectField" && opts.pickerLabels) {
        rendersBadge = true;
      }
    });
  for (const page of ui.pages) visit(page.body);
  for (const component of ui.components) visit(component.body);
  if (rendersBadge) {
    for (const home of model.homes) {
      for (const en of home.enums) out.push(...enumEntries(en, home, model));
    }
  }
  return out;
}
