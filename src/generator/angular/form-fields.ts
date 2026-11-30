import { type FormTextKind, formTextRule } from "../../ir/plan/form-text.js";
import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { enumPool, type ScopeField } from "../../ir/util/reachable-types.js";
import { modelTextEntry, modelTextKey } from "../../util/model-text-key.js";
import { humanize, lowerFirst, plural, upperFirst } from "../../util/naming.js";
import {
  clientPrefillSource,
  clockInputJs,
  sessionPrefillJs,
} from "../_frontend/client-prefill.js";
import { renderDefaultSeed } from "../_frontend/default-seed.js";
import { unwrapOpt } from "../_frontend/form-helpers.js";
import {
  clientPrefilled,
  type FormFieldArms,
  type FormFieldSpec,
  formBlankBlocks,
  formFieldSpec,
  formRulesSkipBlank,
  formSpecEnvOf,
  mapPayloadTypes,
  renderFormField,
} from "../_frontend/form-spec.js";
import { sentenceChromeName } from "../_walker/i18n-chrome.js";
import { localizedModelText, localizedPageChromeText } from "../_walker/i18n-emit.js";
import { enumLabelEntries, implicitModelTextOn } from "../_walker/model-text-sites.js";
import { emitExpr, type WalkContext } from "../_walker/walker-core.js";
import type { WalkerAggregate, WalkerHome } from "../_walker/walker-model.js";
import type { AngularFieldMessage } from "./form-validators.js";

// ---------------------------------------------------------------------------
// Shared Reactive-Forms field rendering for the Angular form forks
// (`CreateForm` and the operation/modal forms).  Both build a typed
// `FormGroup` of `nonNullable` `FormControl`s and render per-field Material
// inputs; this module owns the type → control-init + input-markup mapping so
// the two renderers stay byte-consistent.
// ---------------------------------------------------------------------------

/** A single `FormControl` the page-shell declares in the `FormGroup`. */
export interface AngularFormControlSpec {
  name: string;
  /** JS literal for the control's initial value (`""`, `0`, `false`, …). */
  init: string;
  /** Explicit control generic — when set, the control emits as
   *  `new FormControl<${tsType}>(${init})` (nullable, no `nonNullable`).  A
   *  `File` field uses `FileRef | null` so the uploaded ref + the `null` seed
   *  both assign (a `nonNullable` string control rejects the FileRef). */
  tsType?: string;
  /** Explicit control generic for a control that STAYS `nonNullable` — emits as
   *  `new FormControl<${nonNullableTsType}>(${init}, { nonNullable: true })`.
   *  Used by array-valued fields (`Tag id[]`, `string[]`): the request DTO
   *  types them `string[]`, and the bare `new FormControl([], …)` would infer
   *  `FormControl<never[]>` — assignable only by accident.  Distinct from
   *  {@link tsType}, which drops `nonNullable` (a nullable control). */
  nonNullableTsType?: string;
  /** `Validators.*` calls derived from the aggregate's wire-translatable
   *  invariants (`Validators.min(N)`, `Validators.pattern(/…/)`, …) — the
   *  Angular twin of the zod native-chain the other frontends emit on
   *  `Create<Agg>Request`.  Absent (undefined) when the field carries no
   *  wire constraint, keeping the emitted `FormControl` byte-identical. */
  validators?: string[];
  /** The parse rule the control's text answers to (`src/ir/plan/form-text.ts`):
   *  a number or money control holds the typed text, its validator refuses
   *  what the rule refuses, and the submit parses it (`parseFormValue`). */
  textKind?: AngularTextKind;
  /** The field's invariant validators skip its blank value
   *  (`formRulesSkipBlank`); absent ⇒ they judge it. */
  rulesSkipBlank?: boolean;
}

/** The kinds whose required control starts on the field's zero literal. */
const ZERO_SEEDED = new Set<FormFieldSpec["kind"]>([
  "string",
  "int",
  "decimal",
  "money",
  "bool",
  "date",
  "datetime",
  "enum",
  "ref",
]);

/** A required scalar control's initial value, read off the field's zero; an
 *  optional or non-scalar field keeps its type's control init. */
function zeroInit(spec: FormFieldSpec): string | undefined {
  if (spec.absence !== "required" || spec.opaque || !ZERO_SEEDED.has(spec.kind)) return undefined;
  return JSON.stringify(spec.zero);
}

/** The parse rule a control's text answers to: `[kind, optional]`, plus
 *  `"list"` for a comma-separated list of numbers. */
export type AngularTextKind =
  | readonly [FormTextKind, boolean]
  | readonly [FormTextKind, boolean, "list"];

/** The parse rule of a field whose input is parsed text (`FormFieldSpec.text`),
 *  or `undefined`. */
function angularTextKind(spec: FormFieldSpec): AngularTextKind | undefined {
  if (!spec.text) return undefined;
  return spec.kind === "scalarArray" ? [spec.text, false, "list"] : [spec.text, spec.optional];
}

/** The validator call a parsed control carries. */
function textValidatorCall(k: AngularTextKind): string {
  return `formTextValidator(${JSON.stringify(k[0])}, ${k[1]}${k[2] ? ", true" : ""})`;
}

/** A parsed control's initial text: a seed spelled as text, else the blank an
 *  optional field starts on, else the kind's zero. */
function textInit(k: AngularTextKind, seed: string | null): string {
  if (k[2]) return "[]";
  if (seed !== null) return `String(${seed})`;
  return k[1] ? '""' : JSON.stringify(String(formTextRule(k[0]).blankZero));
}

/** The messages a parsed control's refusals show, keyed by the error key
 *  `formTextValidator` sets. */
function formTextMessages(k: AngularTextKind): AngularFieldMessage[] {
  const rule = formTextRule(k[0]);
  return [rule.refusal, ...(rule.rangeRefusal ? [rule.rangeRefusal] : [])].map((r) => ({
    errorKey: r.code === "field.integer-range" ? "formTextRange" : "formText",
    code: r.code,
    text: r.message,
    params: Object.fromEntries(
      Object.entries(r.params ?? {}).filter((e): e is [string, number] => typeof e[1] === "number"),
    ),
    errorParams: ["value"],
  }));
}

/** A `use<X>Options()` query the page-shell hoists so an `X id` form field can
 *  render a Select populated from every row of the referenced aggregate.
 *  `hookVar` is the class field the hoist declares (`readonly <hookVar> =
 *  <hookFn>();`); the field markup reads its options off `<hookVar>.data()`,
 *  a bare array whatever the list route's shape. */
export interface AngularIdTargetSpec {
  /** Class field name the page-shell hoists (`customerOptions`). */
  hookVar: string;
  /** `use<X>Options` factory the field calls (imported from `importFrom`). */
  hookFn: string;
  /** `src/api/<x>` module path the `hookFn` is imported from (page-relative). */
  importFrom: string;
  /** The picker's OPTION SOURCE — the bare array `<hookVar>.data() ?? []`. */
  optionsExpr: string;
}

/** Resolve the `use<X>Options()` query an `X id` field needs to render a Select,
 *  or `undefined` when the field is not a Select-rendered id (not an id type,
 *  the target aggregate is unresolved, or it carries no `derived display`).
 *
 *  Mirrors the shared `form-fields-vm.ts` gate (`inner.kind === "id"` with a
 *  resolvable `target.display`): the page-shell hoists `use<X>Options()`
 *  exactly for the fields {@link fieldInput} renders as a `<select>`. */
export function idTargetForField(t: TypeIR, ctx: WalkContext): AngularIdTargetSpec | undefined {
  // A reference collection (`Tag id[]`) reads its options from the same query.
  const unwrapped = unwrapOpt(t);
  const inner = unwrapped.kind === "array" ? unwrapOpt(unwrapped.element) : unwrapped;
  if (inner.kind !== "id") return undefined;
  const target = resolveIdTarget(inner.targetName, ctx);
  if (!target?.display) return undefined;
  const hookVar = `${lowerFirst(target.name)}Options`;
  return {
    hookVar,
    hookFn: `use${plural(target.name)}Options`,
    importFrom: `../../api/${lowerFirst(target.name)}`,
    optionsExpr: `${hookVar}.data() ?? []`,
  };
}

/** Collect the de-duplicated `use<X>Options()` queries a form's fields need —
 *  one per distinct Select-rendered `X id` target.  The page-shell hoists each
 *  as a class field and imports its `use<X>Options` factory. */
export function collectIdTargets(
  fields: readonly { type: TypeIR }[],
  ctx: WalkContext,
): AngularIdTargetSpec[] {
  const seen = new Set<string>();
  const out: AngularIdTargetSpec[] = [];
  for (const f of fields) {
    const target = idTargetForField(f.type, ctx);
    if (target && !seen.has(target.hookVar)) {
      seen.add(target.hookVar);
      out.push(target);
    }
  }
  return out;
}

/** Resolve an `X id` field's target aggregate among every aggregate the ui
 *  reaches (covers cross-module refs the way the React seam does). */
function resolveIdTarget(name: string, ctx: WalkContext): WalkerAggregate | undefined {
  return ctx.aggregatesByName.get(name);
}

/** The inline Reactive-Form rendering flavour the active Angular pack uses.
 *  - `material` (`angularMaterial`) — `mat-form-field` / `matInput` / `Mat*Module`.
 *  - `primeng` — idiomatic PrimeNG inputs (`pInputText` / `p-inputnumber` /
 *    `p-select` / `p-checkbox` / `p-password` / `pButton`) + `primeng/*` modules.
 *  - `plain` (`spartanNg`) — plain styled elements + the pack's `.loom-*`
 *    classes; no component-library modules to register.
 *  The `material` branch must stay byte-identical (it's frozen by the
 *  generator tests); PrimeNG and `spartanNg` never register `Mat*Module`
 *  (those symbols don't resolve and the standalone `imports: []` would fail
 *  `ng build`). */
export type AngularFormStyle = "material" | "primeng" | "plain";

export function formStyle(ctx: WalkContext): AngularFormStyle {
  const name = ctx.pack.manifest.name;
  if (name === "primeng") return "primeng";
  if (name === "angularMaterial") return "material";
  return "plain";
}

const STRING: TypeIR = { kind: "primitive", name: "string" };

/** A form input's label as Angular template TEXT: the interpolated
 *  identity-keyed translation (`{{ t("Shop.Order.field.status", "Status") }}`)
 *  when the input is a declared field of `owner` and the implicit model-text
 *  sites are on, else the humanized name.  An input that names no model fact
 *  (`owner` undefined) keeps its English. */
function fieldLabelText(
  ctx: WalkContext,
  bc: WalkerHome,
  owner: string | undefined,
  name: string,
): string {
  if (owner === undefined || !implicitModelTextOn(ctx)) return humanize(name);
  // A payload record is no model type with field text: its fields keep their English.
  if (ctx.model.formSpecEnv(bc).payloadFields(owner)) return humanize(name);
  const { key, defaultText } = modelTextEntry({
    ctx: ctx.model.modelTextOwner(owner, bc),
    type: owner,
    facet: "field",
    member: name,
  });
  return ctx.target.renderInterpolation(localizedModelText(ctx, key, defaultText), STRING);
}

/** The translation-call expression of each of an enum's values (by wire value),
 *  or `undefined` while the implicit sites are off (the options keep the raw
 *  wire values). */
function enumOptionLabels(
  ctx: WalkContext,
  bc: WalkerHome,
  enumName: string,
  values: readonly string[],
): Map<string, string> | undefined {
  if (!implicitModelTextOn(ctx)) return undefined;
  const owner = ctx.model.modelTextOwner(enumName, bc);
  const keys = values.map((v) =>
    modelTextKey({ ctx: owner, type: enumName, facet: "value", member: v }),
  );
  return new Map(enumLabelEntries(ctx, values, keys).map((e) => [e.value, e.label]));
}

/** Render one form submit/cancel/action button, Material- or plain-styled per
 *  the active pack.  Material registers `MatButtonModule`; plain packs use the
 *  `.app-button` classes from their theme (no module to register). */
/** The one element a form shows for a failed submit that no field owns: the
 *  text of its `<formVar>Failure` signal (`placeServerErrors`), announced as an
 *  alert, test id `<form test id>-error`. */
export function formFailureMarkup(formVar: string, testid: string): string {
  return `@if (${formVar}Failure(); as failure) {<p role="alert" data-testid="${testid}-error">{{ failure }}</p>}`;
}

export function formButton(
  ctx: WalkContext,
  opts: {
    type: "submit" | "button";
    emphasis: "primary" | "secondary" | "warn";
    label: string;
    attrs?: string;
  },
): string {
  const { type, emphasis, label, attrs = "" } = opts;
  const style = formStyle(ctx);
  if (style === "material") {
    addNg(ctx, "@angular/material/button", "MatButtonModule");
    const matAttr =
      emphasis === "secondary"
        ? "mat-stroked-button"
        : emphasis === "warn"
          ? 'mat-raised-button color="warn"'
          : type === "button"
            ? "mat-button"
            : "mat-raised-button";
    return `<button ${matAttr} type="${type}"${attrs}>${label}</button>`;
  }
  if (style === "primeng") {
    addNg(ctx, "primeng/button", "ButtonModule");
    const pAttr =
      emphasis === "secondary"
        ? ' [outlined]="true"'
        : emphasis === "warn"
          ? ' severity="danger"'
          : "";
    return `<button pButton type="${type}"${pAttr}${attrs}>${label}</button>`;
  }
  const cls =
    emphasis === "secondary"
      ? "app-button app-button-secondary"
      : emphasis === "warn"
        ? "app-button app-button-warn"
        : "app-button app-button-primary";
  return `<button class="${cls}" type="${type}"${attrs}>${label}</button>`;
}

/** Register the imports a File field's file input + `onFileUpload` method need:
 *  `AbstractControl` (the method's typed control param) and the `api` client
 *  (the multipart `upload` call).  The client sits at `../../api/client` —
 *  same depth as a form's `../../api/<agg>` mutation import. */
export function registerFileUploadImports(ctx: WalkContext): void {
  addNg(ctx, "@angular/forms", "AbstractControl");
  addNg(ctx, "../../api/client", "api");
  // The File FormControl is typed `FormControl<FileRef | null>`.
  addNg(ctx, "../../api/client", "FileRef");
}

/** The shared `onFileUpload` component method a form with ≥1 `File` field emits
 *  once: reads the chosen file off the change event, POSTs it multipart via
 *  `api.upload("/files", …)`, and `setValue`s the returned `FileRef` into the
 *  passed reactive-form control (clearing to `null` when the pick is cleared). */
export function fileUploadMethodLines(): string[] {
  return [
    "  async onFileUpload(event: Event, control: AbstractControl | null): Promise<void> {",
    "    if (!control) return;",
    "    const file = (event.target as HTMLInputElement).files?.[0];",
    "    if (!file) {",
    "      control.setValue(null);",
    "      return;",
    "    }",
    "    const fd = new FormData();",
    '    fd.append("file", file);',
    '    control.setValue(await api.upload("/files", fd));',
    "  }",
  ];
}

/** Register a `@angular/*` import on the walk's import map. */
export function addNg(ctx: WalkContext, from: string, ...names: string[]): void {
  let set = ctx.imports.get(from);
  if (!set) {
    set = new Set<string>();
    ctx.imports.set(from, set);
  }
  for (const n of names) set.add(n);
}

/** FormControl initial value per field type (kept in sync with the request
 *  field type so the nonNullable control stays assignable). */
export function controlInit(t: TypeIR): string {
  if (t.kind === "primitive") {
    if (t.name === "bool") return "false";
    // `money` is a STRING on the wire (`wireTsType` maps it to `string`), so the
    // control must seed a string too — a `FormControl(0)` types as
    // `FormControl<number>` and fails `TS2345` when `getRawValue()` is handed to
    // the request DTO, and if suppressed it would POST a JSON number the
    // backends reject.  `"0"` (not `""`) so an untouched required control is a
    // parseable decimal.
    if (t.name === "money") return '"0"';
    if (t.name === "int" || t.name === "long" || t.name === "decimal") {
      return "0";
    }
    return '""';
  }
  if (t.kind === "enum") return '""';
  // Required `X id` (FK) → the request wants a `string` (`wireTsType`'s id case),
  // and a Select binds the chosen id into it.  Init `""` (not `null`) so the
  // `nonNullable` control types as `FormControl<string>` and `getRawValue()`
  // stays assignable to the request DTO — a `FormControl(null)` typed as
  // `FormControl<null>` failed `mutateAsync` under `ng build` (TS2345/2322).
  if (t.kind === "id") return '""';
  // An array field the VO-row `FormArray` path did NOT claim — a reference
  // collection (`Tag id[]`), a primitive collection (`string[]`), an enum
  // collection.  The request DTO types these `string[]` / `number[]` / …, so
  // the control must seed an EMPTY ARRAY: `null` typed the control
  // `FormControl<null>` and `getRawValue()` then failed `ng build` with
  // TS2322/TS2345 against `Create<Agg>Request` (the whole `{ …; tags: null }`
  // object was rejected).  `flatControls` pairs this with an explicit
  // `nonNullableTsType` so the control types as `FormControl<string[]>` rather
  // than the accidental `FormControl<never[]>` a bare `[]` would infer.
  if (t.kind === "array") return "[]";
  // Optional id (`t.kind === "optional"`), value objects and nested entities
  // keep `null`: their request type is nullable or `unknown` (request-side VO/
  // entity stay `unknown` in `wireTsType`), both null-assignable.
  return "null";
}

// ---------------------------------------------------------------------------
// Field validation messages, and the ARIA that makes them audible
// (M-T1.12 slice 6, the Angular half).
//
// Angular is the one frontend that builds its form controls ITSELF rather than
// through a design-pack template or a UI-kit field component, so the wiring the
// others inherit for free — Mantine's `error` prop, vuetify's
// `<v-text-field>`, formsnap on Svelte — has no equivalent here.  What shipped
// was a visible message appended AFTER the whole control:
//
//     <mat-form-field><input matInput formControlName="sku"></mat-form-field>
//     @if (f.controls.sku.invalid && f.controls.sku.touched) {
//       <p class="app-error" data-testid="…-error-sku">Sku is invalid</p> }
//
// Sighted users saw it; a screen reader announced nothing, because nothing tied
// the message to the control.  The remedy diverges by pack style, and the
// divergence is the point — spelling ARIA a library already host-binds makes it
// WORSE, not better:
//
//   material — `MatInput` host-binds `[attr.aria-invalid]` off its own
//     `errorState` (`invalid && (touched || submitted)`, which is our
//     condition), and `MatFormField` sets the input's `aria-describedby` from
//     the `<mat-error>` children it finds.  So the message moves INSIDE the
//     form field as a `<mat-error>` and the association is the library's.  An
//     explicit `[attr.aria-invalid]` beside the host binding would be a second
//     writer on one attribute — measured in a booted bundle, where the
//     attribute was present on load and was not ours.
//
//   primeng / plain — `pInputText` and the spartanNg input are plain `<input>`
//     elements with no directive managing either attribute, so Loom spells both
//     itself, bound to exactly the condition the visible message is gated on.
// ---------------------------------------------------------------------------

/** The two ARIA bindings a RAW form control of a form carries (a client
 *  constraint or a server 422 can invalidate any of them).  Both are `[attr.…]` bindings evaluating to `null`
 *  while the field is valid or untouched, so each attribute is absent from the
 *  DOM exactly when the visible message is — one condition, both channels. */
export interface AngularFieldAria {
  /** Template expression for `[attr.aria-invalid]`. */
  invalid: string;
  /** Template expression for `[attr.aria-describedby]`. */
  describedBy: string;
}

/** The ARIA bindings as an attribute fragment — empty for a control outside a
 *  form and on the material pack, whose `MatInput` binds both itself. */
function fieldAriaAttrs(a: AngularFieldAria | undefined): string {
  if (!a) return "";
  return ` [attr.aria-invalid]="${a.invalid}" [attr.aria-describedby]="${a.describedBy}"`;
}

/** The id of a form field's inline message, and the `aria-describedby`
 *  target that points at it.  ONE definition, so the two halves cannot drift
 *  into a dangling reference. */
export function fieldErrorId(ns: string, name: string): string {
  return `${ns}-error-${name}`;
}

/** The `@if` condition a form field's message is gated on — and, on the
 *  raw packs, the expression both ARIA bindings evaluate. */
function fieldErrorWhen(formVar: string, name: string): string {
  return `${formVar}.controls.${name}.invalid && ${formVar}.controls.${name}.touched`;
}

/** A field message slot's content: the server's message for the field when a
 *  rejected submit set one (`errors.server`), else the client constraint's
 *  sentence — or nothing, for a field with no client constraint (it can only
 *  be invalid through the server). */
function serverErrorText(formVar: string, name: string, clientText: string | undefined): string {
  const server = `${formVar}.controls.${name}.errors?.['server']`;
  if (clientText === undefined) return `{{ ${server} }}`;
  return `@if (${server}; as serverError) { {{ serverError }} } @else { ${clientText} }`;
}

/** A client constraint's sentence as template text.  Under i18n it is the
 *  catalog entry of the validator that failed (`{{ t("field.min", "Sku is
 *  invalid", { min: 1 }) }}`), evaluated when the form renders so a locale
 *  change re-renders it; without i18n it is the English as written. */
/** A validator message's English with its data holes filled — what a
 *  string-less app shows.  The catalog text may carry one ICU `plural` hole
 *  (`{min, plural, one {Must be at least # character} other {…}}`) and plain
 *  `{name}` holes, both over the validator's own numeric params. */
function englishMessage(m: AngularFieldMessage, control: string): string {
  const filled = m.text.replace(
    /\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g,
    (_, name: string, one: string, other: string) => {
      const n = m.params[name];
      return (n === 1 ? one : other).replace("#", String(n));
    },
  );
  return filled.replace(/\{(\w+)\}/g, (hole, name: string) =>
    name in m.params
      ? String(m.params[name])
      : m.errorParams?.includes(name)
        ? `{{ ${errorParam(control, m, name)} }}`
        : hole,
  );
}

/** The expression reading a hole off the failed validator's error value. */
function errorParam(control: string, m: AngularFieldMessage, name: string): string {
  return `${control}?.errors?.['${m.errorKey}']?.params?.${name}`;
}

function clientRuleText(
  ctx: WalkContext,
  control: string,
  messages: readonly AngularFieldMessage[],
): string {
  if (messages.length === 0) return "";
  const text = (m: AngularFieldMessage) =>
    ctx.i18nPrefix
      ? ctx.target.renderInterpolation(
          localizedModelText(
            ctx,
            m.code,
            m.text,
            Object.keys(m.params).length > 0 || m.errorParams
              ? [
                  ...Object.entries(m.params).map(([name, v]) => ({ name, expr: String(v) })),
                  ...(m.errorParams ?? []).map((name) => ({
                    name,
                    expr: errorParam(control, m, name),
                  })),
                ]
              : undefined,
          ),
          STRING,
        )
      : englishMessage(m, control);
  // One branch per distinct error key, first validator wins; the last stands
  // for any error key none names.
  const seen = new Set<string>();
  const branches = messages.filter((m) => !seen.has(m.errorKey) && seen.add(m.errorKey));
  if (branches.length === 1) return text(branches[0] as AngularFieldMessage);
  const last = branches[branches.length - 1] as AngularFieldMessage;
  const chain = branches
    .slice(0, -1)
    .map(
      (m, i) =>
        `${i === 0 ? "@if" : " @else if"} (${control}.errors?.['${m.errorKey}']) { ${text(m)} }`,
    )
    .join("");
  return `${chain} @else { ${text(last)} }`;
}

/** The ARIA bindings for one flat field of `formVar`'s group. */
export function fieldAriaFor(formVar: string, ns: string, name: string): AngularFieldAria {
  const when = fieldErrorWhen(formVar, name);
  return {
    invalid: `${when} ? 'true' : null`,
    describedBy: `${when} ? '${fieldErrorId(ns, name)}' : null`,
  };
}

/** Attach a constrained field's inline message to its rendered control.
 *
 *  On `material` the message is a `<mat-error>` spliced INSIDE the
 *  `<mat-form-field>` — that placement is what makes `MatFormField` point the
 *  input's `aria-describedby` at it.  A control that is NOT a form field (a
 *  `mat-checkbox`, the plain File input every pack shares) has nowhere inside
 *  to put it, so it falls back to the trailing `<p>` like the raw packs, which
 *  is why this branches on the rendered markup rather than on the style alone.
 *  On `primeng` / `plain` the message always trails and the control carries the
 *  ARIA itself. */
export function withFieldError(
  markup: string,
  style: AngularFormStyle,
  error: { id: string; testid: string; when: string; text: string } | undefined,
): string {
  if (!error) return markup;
  const { id, testid, when, text } = error;
  const CLOSE = "</mat-form-field>";
  if (style === "material" && markup.endsWith(CLOSE)) {
    const inner = `@if (${when}) {<mat-error id="${id}" data-testid="${testid}">${text}</mat-error>}`;
    return `${markup.slice(0, -CLOSE.length)}${inner}${CLOSE}`;
  }
  return `${markup}@if (${when}) {<p id="${id}" class="app-error" data-testid="${testid}">${text}</p>}`;
}

/** The explicit `FormControl` generic for an array-valued field, or
 *  `undefined` when the field is not a bare (non-optional) array.
 *
 *  Mirrors the request DTO's element typing (the `wireTsType` conventions the
 *  api emitter uses): `X id[]` / `string[]` / `datetime[]` / an enum collection
 *  → `string[]`, numeric collections → `number[]`, `bool[]` → `boolean[]`.
 *  Anything else the DTO leaves `unknown` → `unknown[]`. */
export function controlTsType(t: TypeIR): string | undefined {
  if (t.kind !== "array") return undefined;
  return `${elementTsType(unwrapOpt(t.element))}[]`;
}

function elementTsType(el: TypeIR): string {
  if (el.kind === "id" || el.kind === "enum") return "string";
  if (el.kind === "primitive") {
    switch (el.name) {
      case "int":
      case "long":
      case "decimal":
        return "number";
      case "bool":
        return "boolean";
      case "string":
      case "date":
      case "datetime":
      case "guid":
      case "money":
        return "string";
      default:
        return "unknown";
    }
  }
  return "unknown";
}

/** Placeholder text on the disabled input an unclaimed array field renders —
 *  the Angular twin of the JSX packs' `arrayUnsupported` chrome string
 *  (each pack's `field-input-array.hbs`).  The Angular form fields are emitted
 *  procedurally (not through pack templates), so the string lives here. */
const ARRAY_UNSUPPORTED_PLACEHOLDER = "(arrays not yet supported in forms)";

/** Render one field's control markup, registering the Material module it needs.
 *  `testidBase` overrides the field's `data-testid` (default `${ns}-input-${name}`)
 *  — a value-object sub-field passes `${container}-${sub}` so its testid nests
 *  under the fieldset container (`products-new-input-price-amount`).
 *  `a11y` is set only for a FLAT field of a form whose group variable is known
 *  and whose name carries a constraint — a value-object sub-field or an array
 *  row resolves against a nested group, so `formVar.controls.<name>` would not
 *  address it. */
export function fieldInput(
  name: string,
  t: TypeIR,
  bc: WalkerHome,
  ns: string,
  ctx: WalkContext,
  testidBase: string = `${ns}-input-${name}`,
  formVar?: string,
  a11y?: AngularFieldAria,
  /** The model type the input is declared on (an aggregate, value object or
   *  workflow) — keys its label by identity; absent for an input naming no
   *  model fact. */
  owner?: string,
): string {
  const label = fieldLabelText(ctx, bc, owner, name);
  // Attributes every branch puts on the CONTROL element itself (never on a
  // wrapper): the test id, plus — when this field carries a client-side
  // constraint — the two ARIA bindings that announce its error state.  Folded
  // into one string so a new control branch cannot forget half of it.
  const testid = ` data-testid="${testidBase}"${fieldAriaAttrs(a11y)}`;
  const cn = JSON.stringify(name);
  const style = formStyle(ctx);
  // Dispatch on the UNWRAPPED type — an optional field (`attachment: File?`,
  // `estimate: int?`, `resolvedAt: datetime?`) renders the same control as its
  // required twin, exactly as the shared `prepareFormFieldVM` does for the JSX
  // frontends.  Matching on the raw `t` instead sent every optional field to
  // the plain-text fallback, and for a `File?` that silently skipped
  // `registerFileUploadImports` while `flatControls` (which DOES unwrap) still
  // typed the control `FormControl<FileRef | null>` — `ng build` then failed on
  // an unimported `FileRef` and an unimported `api` in the emitted
  // `onFileUpload` method.
  const inner = unwrapOpt(t);
  const c: AngularArmCtx = {
    name,
    t,
    bc,
    ctx,
    testidBase,
    formVar,
    label,
    testid,
    cn,
    style,
    inner,
  };
  const spec = formFieldSpec({ name, type: t }, ctx.model.formSpecEnv(bc));
  return renderFormField(spec, ANGULAR_FORM_FIELD_ARMS, c);
}

interface AngularArmCtx {
  name: string;
  t: TypeIR;
  bc: WalkerHome;
  ctx: WalkContext;
  testidBase: string;
  formVar: string | undefined;
  label: string;
  testid: string;
  cn: string;
  style: ReturnType<typeof formStyle>;
  inner: TypeIR;
}

function angularFileInput(_f: FormFieldSpec, c: AngularArmCtx): string {
  const { name, ctx, formVar, label, testid } = c;
  // A `File` field renders a native file input that multipart-POSTs the chosen
  // file to `/files` (`api.upload`) and writes the returned `FileRef` back into
  // the reactive-form control — file inputs can't use `formControlName` (the
  // value accessor rejects a non-string value), so the change handler resolves
  // the control off the form group and `setValue`s it via `onFileUpload`.  A
  // plain input across all packs (no design-system file component exists in
  // Material/PrimeNG/spartanNg); mirrors the JSX frontends' `field-input-file`.
  registerFileUploadImports(ctx);
  // The control name is single-quoted: it sits inside the double-quoted
  // `(change)="…"` attribute, so `JSON.stringify`'s double quotes would close
  // the attribute early.  Field names are safe identifiers (no escaping needed).
  const change = formVar ? ` (change)="onFileUpload($event, ${formVar}.get('${name}'))"` : "";
  return `<label class="app-field"><span class="app-label">${label}</span><input type="file" class="app-input"${testid}${change} /></label>`;
}

function angularArrayStub(_f: FormFieldSpec, c: AngularArmCtx): string {
  const { ctx, label, testid, style } = c;
  // An array-valued field that the VO-row `FormArray` path did not claim (a
  // reference collection `Tag id[]`, a primitive/enum collection).  Rendered
  // like the JSX frontends' `field-input-array` fallback: a DISABLED,
  // placeholder-only input.  Crucially it carries NO `formControlName` — the
  // default value accessor would write the typed STRING back into an array
  // control, so the form would POST `"a,b"` where the wire wants `["a","b"]`.
  // Left unbound, the control keeps its `[]` seed and the submit path sends an
  // array.  (Same reasoning as the `File` branch above.)
  const ph = ARRAY_UNSUPPORTED_PLACEHOLDER;
  if (style === "material") {
    addNg(ctx, "@angular/material/form-field", "MatFormFieldModule");
    addNg(ctx, "@angular/material/input", "MatInputModule");
    return `<mat-form-field class="app-field"><mat-label>${label}</mat-label><input matInput placeholder="${ph}" disabled${testid}></mat-form-field>`;
  }
  if (style === "primeng") {
    addNg(ctx, "primeng/inputtext", "InputTextModule");
    return `<label class="app-field"><span class="app-label">${label}</span><input pInputText class="app-input" placeholder="${ph}" disabled${testid} /></label>`;
  }
  return `<label class="app-field"><span class="app-label">${label}</span><input class="app-input" placeholder="${ph}" disabled${testid} /></label>`;
}

/** Members the collection inputs call: `setListItems` parses the comma-separated
 *  text into the control's array; `toggleListItem` adds/removes one choice. */
export function listInputMethodLines(): string[] {
  return [
    '  setListItems(control: AbstractControl | null, text: string, kind: "string" | "number" | "boolean"): void {',
    "    if (!control) return;",
    '    const items = text.split(",").map((s) => s.trim()).filter((s) => s !== "");',
    '    if (kind === "number") control.setValue(items.map(Number).filter((n) => !Number.isNaN(n)));',
    '    else if (kind === "boolean") control.setValue(items.map((s) => s === "true"));',
    "    else control.setValue(items);",
    "  }",
    "  toggleListItem(control: AbstractControl | null, value: string, event: Event): void {",
    "    if (!control) return;",
    "    const current = ((control.value ?? []) as string[]);",
    "    const on = (event.target as HTMLInputElement).checked;",
    "    control.setValue(on ? [...current.filter((v) => v !== value), value] : current.filter((v) => v !== value));",
    "  }",
  ];
}

/** A collection field: a CHOICE collection (enum values, references labelled by
 *  `display`) is a checkbox group, a SCALAR collection one comma-separated text
 *  input.  Both write the array into the (unbound) control.  Inside a nested
 *  group (`formVar` unknown) the disabled stub remains. */
function angularListInput(f: FormFieldSpec, c: AngularArmCtx): string {
  const { name, t, bc, ctx, testidBase, formVar, label, testid } = c;
  if (!formVar) return angularArrayStub(f, c);
  addNg(ctx, "@angular/forms", "AbstractControl");
  const control = `${formVar}.controls.${name}`;
  const box = (value: string, text: string): string =>
    `<label><input type="checkbox" data-testid="${testidBase}-option-${value}" [checked]="(${control}.value ?? []).includes(${JSON.stringify(value).replaceAll('"', "'")})" (change)="toggleListItem(${control}, ${JSON.stringify(value).replaceAll('"', "'")}, $event)" /> ${text}</label>`;
  if (f.kind === "enumArray" && f.enumValues) {
    const optionLabels = f.enumName
      ? enumOptionLabels(ctx, bc, f.enumName, f.enumValues)
      : undefined;
    const boxes = f.enumValues
      .map((v) =>
        box(v, optionLabels ? ctx.target.renderInterpolation(optionLabels.get(v)!, STRING) : v),
      )
      .join("");
    return `<fieldset class="app-field" data-testid="${testidBase}"><legend class="app-label">${label}</legend>${boxes}</fieldset>`;
  }
  const idTarget = f.kind === "refArray" ? idTargetForField(t, ctx) : undefined;
  if (idTarget) {
    return `<fieldset class="app-field" data-testid="${testidBase}"><legend class="app-label">${label}</legend>@for (__o of ${idTarget.optionsExpr}; track __o.id) {<label><input type="checkbox" [attr.data-testid]="'${testidBase}-option-' + __o.id" [checked]="(${control}.value ?? []).includes(__o.id)" (change)="toggleListItem(${control}, __o.id, $event)" /> {{ __o.display }}</label>}</fieldset>`;
  }
  // A list of numbers keeps its items as typed; the submit parses them.
  const kind = f.elementKind === "bool" ? "boolean" : "string";
  return `<label class="app-field"><span class="app-label">${label}</span><input class="app-input"${testid} [value]="(${control}.value ?? []).join(', ')" (change)="setListItems(${control}, $any($event.target).value, '${kind}')" /></label>`;
}

function angularEnumInput(_f: FormFieldSpec, c: AngularArmCtx): string {
  const { bc, ctx, label, testid, cn, style, inner } = c;
  if (inner.kind !== "enum") return angularTextInput(_f, c);
  const en = enumPool(bc).find((e) => e.name === inner.name);
  const values = en?.values ?? [];
  // Each option's text: the identity-keyed translation of the value, else the
  // raw wire value.
  const optionLabels = enumOptionLabels(ctx, bc, inner.name, values);
  const optionText = (v: string): string =>
    optionLabels ? ctx.target.renderInterpolation(optionLabels.get(v)!, STRING) : v;
  if (style === "material") {
    addNg(ctx, "@angular/material/form-field", "MatFormFieldModule");
    addNg(ctx, "@angular/material/select", "MatSelectModule");
    const opts = values
      .map((v) => `<mat-option value=${JSON.stringify(v)}>${optionText(v)}</mat-option>`)
      .join("");
    return `<mat-form-field class="app-field"><mat-label>${label}</mat-label><mat-select formControlName=${cn}${testid}>${opts}</mat-select></mat-form-field>`;
  }
  if (style === "primeng") {
    addNg(ctx, "primeng/select", "SelectModule");
    const opts = optionLabels
      ? `[${values.map((v) => `{ "label": ${optionLabels.get(v)}, "value": ${JSON.stringify(v)} }`).join(", ")}]`
      : JSON.stringify(values.map((v) => ({ label: v, value: v })));
    return `<label class="app-field"><span class="app-label">${label}</span><p-select [options]='${opts}' optionLabel="label" optionValue="value" styleClass="app-input" formControlName=${cn}${testid}></p-select></label>`;
  }
  const opts = values
    .map((v) => `<option value=${JSON.stringify(v)}>${optionText(v)}</option>`)
    .join("");
  return `<label class="app-field"><span class="app-label">${label}</span><select class="app-input" formControlName=${cn}${testid}>${opts}</select></label>`;
}

function angularBoolInput(_f: FormFieldSpec, c: AngularArmCtx): string {
  const { ctx, label, testid, cn, style } = c;
  if (style === "material") {
    addNg(ctx, "@angular/material/checkbox", "MatCheckboxModule");
    return `<mat-checkbox formControlName=${cn}${testid}>${label}</mat-checkbox>`;
  }
  if (style === "primeng") {
    addNg(ctx, "primeng/checkbox", "CheckboxModule");
    return `<label class="app-toggle"><p-checkbox [binary]="true" formControlName=${cn}${testid}></p-checkbox><span>${label}</span></label>`;
  }
  return `<label class="app-toggle"><input type="checkbox" formControlName=${cn}${testid} />${label}</label>`;
}

function angularRefInput(f: FormFieldSpec, c: AngularArmCtx): string {
  const { t, ctx, testidBase, label, testid, cn, style } = c;
  // `X id` (cross-aggregate reference) → a Select populated from the target's
  // `useAll<X>()` collection (parity with React/Vue/Svelte's
  // `field-input-id-select`).  Gated exactly like `form-fields-vm.ts`: emit a
  // Select only when the target aggregate resolves and carries a `derived
  // display` (the option label = its wire `display` field); otherwise fall
  // through to the plain text input below (the user types the raw id).  Each
  // option's `data-testid="<ns>-input-<name>-option-<id>"` matches the
  // combobox page-object locator (`page-objects-builder.ts`).
  const idTarget = idTargetForField(t, ctx);
  if (idTarget) {
    const { optionsExpr } = idTarget;
    const optionTestid = `${testidBase}-option`;
    if (style === "material") {
      addNg(ctx, "@angular/material/form-field", "MatFormFieldModule");
      addNg(ctx, "@angular/material/select", "MatSelectModule");
      return `<mat-form-field class="app-field"><mat-label>${label}</mat-label><mat-select formControlName=${cn}${testid}>@for (__o of ${optionsExpr}; track __o.id) {<mat-option [value]="__o.id" [attr.data-testid]="'${optionTestid}-' + __o.id">{{ __o.display }}</mat-option>}</mat-select></mat-form-field>`;
    }
    if (style === "primeng") {
      addNg(ctx, "primeng/select", "SelectModule");
      return `<label class="app-field"><span class="app-label">${label}</span><p-select [options]="${optionsExpr}" optionLabel="display" optionValue="id" styleClass="app-input" formControlName=${cn}${testid}><ng-template let-__o pTemplate="item"><span [attr.data-testid]="'${optionTestid}-' + __o.id">{{ __o.display }}</span></ng-template></p-select></label>`;
    }
    return `<label class="app-field"><span class="app-label">${label}</span><select class="app-input" formControlName=${cn}${testid}>@for (__o of ${optionsExpr}; track __o.id) {<option [value]="__o.id" [attr.data-testid]="'${optionTestid}-' + __o.id">{{ __o.display }}</option>}</select></label>`;
  }
  return angularTextInput(f, c);
}

function angularTextInput(_f: FormFieldSpec, c: AngularArmCtx): string {
  const { ctx, label, testid, cn, style, inner } = c;
  // `money` is deliberately NOT numeric input: its control holds a decimal
  // STRING (see `controlInit`), and a numeric widget — `type="number"` or
  // PrimeNG's `p-inputnumber` — would bind a JS number back into it, losing the
  // scale the wire carries.  A text input with `inputmode="decimal"` keeps the
  // numeric soft keyboard on mobile without the coercion.
  // A number or money control holds the typed text (`angularTextKind`), so its
  // input is a text input with the numeric soft keyboard: a numeric widget
  // (`type="number"`, PrimeNG's `p-inputnumber`) would swallow `abc` as blank
  // before the form text rule could refuse it.
  const textKind = angularTextKind(_f);
  const isParsed = textKind !== undefined;
  const textMode = textKind
    ? ` inputmode="${textKind[0] === "int" || textKind[0] === "long" ? "numeric" : "decimal"}"`
    : "";
  if (style === "primeng") {
    addNg(ctx, "primeng/inputtext", "InputTextModule");
    const inputType =
      inner.kind === "primitive" && inner.name === "datetime"
        ? ' type="datetime-local"'
        : inner.kind === "primitive" && inner.name === "date"
          ? ' type="date"'
          : "";
    return `<label class="app-field"><span class="app-label">${label}</span><input pInputText class="app-input"${inputType}${textMode} formControlName=${cn}${testid} /></label>`;
  }
  let inputType = "";
  if (inner.kind === "primitive") {
    if (isParsed) {
      inputType = ' type="text"';
    } else if (inner.name === "datetime") {
      inputType = ' type="datetime-local"';
    } else if (inner.name === "date") {
      // A date picker, whose value is already the wire's `YYYY-MM-DD`.
      inputType = ' type="date"';
    }
  }
  if (style === "material") {
    addNg(ctx, "@angular/material/form-field", "MatFormFieldModule");
    addNg(ctx, "@angular/material/input", "MatInputModule");
    return `<mat-form-field class="app-field"><mat-label>${label}</mat-label><input matInput${inputType}${textMode} formControlName=${cn}${testid}></mat-form-field>`;
  }
  return `<label class="app-field"><span class="app-label">${label}</span><input class="app-input"${inputType}${textMode} formControlName=${cn}${testid} /></label>`;
}

/** The Angular arm per form field kind.  Value objects and value-object arrays
 *  never reach `fieldInput` — `partitionAngularFields` claims them as a nested
 *  `FormGroup` / `FormArray` first — so their arms here are the text fallback
 *  the dispatch has always had for an unclaimed field. */
export const ANGULAR_FORM_FIELD_ARMS: FormFieldArms<string, AngularArmCtx> = {
  string: angularTextInput,
  int: angularTextInput,
  decimal: angularTextInput,
  money: angularTextInput,
  bool: angularBoolInput,
  date: angularTextInput,
  datetime: angularTextInput,
  file: angularFileInput,
  enum: angularEnumInput,
  ref: angularRefInput,
  optionalRef: angularRefInput,
  valueObject: angularTextInput,
  optionalValueObject: angularTextInput,
  scalarArray: angularListInput,
  enumArray: angularListInput,
  refArray: angularListInput,
  objectArray: angularArrayStub,
};

// ---------------------------------------------------------------------------
// Dynamic sub-form rows — an `X[]`-of-value-object input renders as a
// `FormArray` of nested `FormGroup`s (one per row).  The row sub-field inputs
// REUSE `fieldInput` (its `formControlName="<sub>"` resolves against the
// enclosing `[formGroupName]="$index"`), so every pack style gets row rendering
// for free; only the FormArray wrapper + add/remove methods are new.
// ---------------------------------------------------------------------------

/** A dynamic-row form field — the `FormArray` sibling of an
 *  `AngularFormControlSpec`.  The page-shell declares `<fieldName>: new
 *  FormArray<FormGroup>([])` in the form group and emits the getter + add/remove
 *  methods; the markup (`fieldArrayInput`) hosts the `@for` row loop. */
export interface AngularFieldArraySpec {
  /** Form-group control name holding the array (`items`). */
  fieldName: string;
  /** The per-row `FormControl` specs (one per value-object sub-field). */
  rowControls: AngularFormControlSpec[];
  /** The per-row nested `FormGroup`s (one per nested value-object sub-field). */
  rowGroups: AngularFieldGroupSpec[];
  /** The per-row nested `FormArray`s (one per array-of-value-object sub-field). */
  rowArrays: AngularFieldArraySpec[];
  /** The value object each row holds (`LineItem`) — names the Add button's
   *  whole-sentence catalog entry (`chrome.addItem.LineItem`). */
  elementName: string;
  /** Component method that pushes a fresh row (`addItems`). */
  addMethod: string;
  /** Component method that removes a row by index (`removeItems`). */
  removeMethod: string;
  /** Typed getter returning the `FormArray` (`itemsArray`).  On a nested array
   *  (one inside a value object or a row) it is the rows accessor taking the
   *  enclosing control (`rowsAddressStops(parent)`). */
  getter: string;
}

/** Can a value-object sub-field render as form markup?  A primitive, enum or
 *  `X id` is one control; a nested value object with a renderable sub-field is
 *  a nested group; an array inside a value object is one control (scalar
 *  elements) or a nested `FormArray` (value-object elements).  `seen`
 *  guards a self-referencing value object. */
function isFormSubField(f: ScopeField, bc: WalkerHome, seen: ReadonlySet<string>): boolean {
  const ft = unwrapOpt(f.type);
  if (ft.kind === "primitive" || ft.kind === "enum" || ft.kind === "id") return true;
  // A scalar collection is one control (rendered as the array stub, seeded
  // `[]`); a collection of value objects is a nested `FormArray` of row groups.
  if (ft.kind === "array") {
    const el = unwrapOpt(ft.element);
    if (el.kind === "primitive" || el.kind === "enum" || el.kind === "id") return true;
    if (el.kind !== "valueobject" || seen.has(el.name)) return false;
    const elVo = bc.valueObjects.find((v) => v.name === el.name);
    return !!elVo && formSubFields(elVo.fields, bc, new Set(seen).add(el.name)).length > 0;
  }
  if (ft.kind !== "valueobject" || seen.has(ft.name)) return false;
  const vo = bc.valueObjects.find((v) => v.name === ft.name);
  return !!vo && formSubFields(vo.fields, bc, new Set(seen).add(ft.name)).length > 0;
}

function formSubFields(
  fields: readonly ScopeField[],
  bc: WalkerHome,
  seen: ReadonlySet<string>,
): ScopeField[] {
  return fields.filter((f) => isFormSubField(f, bc, seen));
}

/** The value-object element fields of an `X[]`-of-value-object input, or null
 *  when the field isn't an array whose element is a resolvable value object.
 *  The sub-fields kept are the ones {@link isFormSubField} admits; a nested
 *  value object renders as a nested group inside the row. */
function arrayVoFields(
  t: TypeIR,
  bc: WalkerHome,
  seen: ReadonlySet<string> = new Set(),
): ScopeField[] | null {
  const inner = unwrapOpt(t);
  if (inner.kind !== "array") return null;
  const el = unwrapOpt(inner.element);
  if (el.kind !== "valueobject") return null;
  const vo = bc.valueObjects.find((v) => v.name === el.name);
  if (!vo) return null;
  const kept = formSubFields(vo.fields, bc, new Set(seen).add(vo.name));
  return kept.length > 0 ? kept : null;
}

/** Build the `AngularFieldArraySpec` for an array-of-value-object field. */
export function fieldArraySpec(
  name: string,
  voFields: ScopeField[],
  elementName: string,
  bc: WalkerHome,
  /** The enclosing path (`Address`) when the array sits inside a value object
   *  or a row; absent for a form-level array. */
  parentPath?: string,
): AngularFieldArraySpec {
  const pascal = `${parentPath ?? ""}${upperFirst(name)}`;
  const parts = splitSubFields(voFields, bc, pascal);
  return {
    fieldName: name,
    rowControls: parts.controls,
    rowGroups: parts.groups,
    rowArrays: parts.arrays,
    elementName,
    addMethod: `add${pascal}`,
    removeMethod: `remove${pascal}`,
    getter: parentPath === undefined ? `${name}Array` : `rows${pascal}`,
  };
}

/** The `FormArray` control declaration for the form group (`items: new
 *  FormArray<FormGroup>([])`).  The `FormArray` import is registered by the
 *  form builder (walk time), not here (member emission runs after the walk). */
export function fieldArrayControlDecl(spec: AngularFieldArraySpec): string {
  return `${spec.fieldName}: new FormArray<FormGroup>([])`;
}

/** The class members a field array contributes: a typed getter plus the
 *  add-row / remove-row methods the template buttons call. */
export function fieldArrayMembers(formVar: string, spec: AngularFieldArraySpec): string[] {
  const rowGroup = groupInnerDecl(spec.rowControls, spec.rowGroups, spec.rowArrays);
  return [
    `  get ${spec.getter}(): FormArray { return this.${formVar}.get(${JSON.stringify(spec.fieldName)}) as FormArray; }`,
    `  ${spec.addMethod}(): void { this.${spec.getter}.push(new FormGroup({ ${rowGroup} })); }`,
    `  ${spec.removeMethod}(i: number): void { this.${spec.getter}.removeAt(i); }`,
    ...spec.rowGroups.flatMap(groupArrayMembers),
    ...spec.rowArrays.flatMap(nestedArrayMembers),
  ];
}

/** The members of an array nested inside a value object or a row: the
 *  accessors take the enclosing control (a template expression names it), so one
 *  set serves every row. */
function nestedArrayMembers(spec: AngularFieldArraySpec): string[] {
  const rowGroup = groupInnerDecl(spec.rowControls, spec.rowGroups, spec.rowArrays);
  const arr = `(parent?.get(${JSON.stringify(spec.fieldName)}) as FormArray | null)`;
  return [
    `  ${spec.getter}(parent: AbstractControl | null): AbstractControl[] { return ${arr}?.controls ?? []; }`,
    `  ${spec.addMethod}(parent: AbstractControl | null): void { ${arr}?.push(new FormGroup({ ${rowGroup} })); }`,
    `  ${spec.removeMethod}(parent: AbstractControl | null, i: number): void { ${arr}?.removeAt(i); }`,
    ...spec.rowGroups.flatMap(groupArrayMembers),
    ...spec.rowArrays.flatMap(nestedArrayMembers),
  ];
}

/** The members of the arrays nested anywhere inside a value-object group. */
export function groupArrayMembers(spec: AngularFieldGroupSpec): string[] {
  return [
    ...spec.subGroups.flatMap(groupArrayMembers),
    ...spec.subArrays.flatMap(nestedArrayMembers),
  ];
}

/** The dynamic-row markup: a `formArrayName` block whose `@for` walks the array
 *  controls, each row a `[formGroupName]="$index"` group of reused `fieldInput`
 *  sub-field inputs + a Remove button, followed by an Add button. */
export function fieldArrayInput(
  spec: AngularFieldArraySpec,
  voFields: ScopeField[],
  label: string,
  bc: WalkerHome,
  ns: string,
  ctx: WalkContext,
  /** The value object each row holds — owns its sub-field labels. */
  voName?: string,
  /** The enclosing control when this array sits inside a value object or a
   *  row; absent for a form-level array. */
  scope?: FieldScope,
  /** The row-name prefix of a nested array's testids. */
  rowNsOverride?: string,
): string {
  // Row ids are `<ns>-input-<field>-<index>-<sub>`, the shape every other
  // frontend emits.  The index is a loop variable, so the row markup is built
  // with a depth-keyed token that `bindRowIndex` turns into a binding.
  const rowNs = rowNsOverride ?? `${ns}-input-${spec.fieldName}`;
  const depth = scope?.depth ?? 0;
  const rowVar = depth === 0 ? "__row" : `__row${depth}`;
  const idxVar = depth === 0 ? "__i" : `__i${depth}`;
  const rowScope: FieldScope = { base: rowVar, rel: [], depth: depth + 1 };
  const rowContainer = { groups: spec.rowGroups, arrays: spec.rowArrays };
  const rowInputs = bindRowIndex(
    voFields
      .map((f) =>
        subFieldMarkup(
          f,
          bc,
          rowNs,
          ctx,
          `${rowNs}-${rowIndexToken(depth)}-${f.name}`,
          voName,
          rowScope,
          rowContainer,
        ),
      )
      .join(""),
    depth,
    idxVar,
  );
  const parent = scope ? scopeExpr(scope) : undefined;
  const remove = formButton(ctx, {
    type: "button",
    emphasis: "warn",
    label: localizedPageChromeText(ctx, sentenceChromeName("removeItem", spec.elementName)),
    attrs: ` (click)="${spec.removeMethod}(${parent ? `${parent}, ` : ""}$index)"`,
  });
  const add = formButton(ctx, {
    type: "button",
    emphasis: "secondary",
    label: localizedPageChromeText(ctx, sentenceChromeName("addItem", spec.elementName)),
    attrs: ` (click)="${spec.addMethod}(${parent ?? ""})"`,
  });
  const rows = parent ? `${spec.getter}(${parent})` : `${spec.getter}.controls`;
  return `<div class="app-field" formArrayName=${JSON.stringify(spec.fieldName)}><span class="app-label">${label}</span>@for (${rowVar} of ${rows}; track $index; let ${idxVar} = $index) {<div class="loom-row" [formGroupName]="$index">${rowInputs}${remove}</div>}${add}</div>`;
}

/** The placeholder a row's ids carry for the row index until `bindRowIndex`. */
function rowIndexToken(depth: number): string {
  return `@@IDX${depth}@@`;
}

/** Turn a row's index token into the loop variable: a static `attr="…token…"`
 *  becomes `[attr.attr]="'…' + i + '…'"`, a token already inside a quoted
 *  template expression is spliced into it. */
function bindRowIndex(markup: string, depth: number, idxVar: string): string {
  const tok = rowIndexToken(depth);
  const splice = (v: string) => v.split(tok).join(`' + ${idxVar} + '`);
  return splice(
    markup.replace(/(\s)([\w-]+)="([^"]*@@IDX\d+@@[^"]*)"/g, (m, sp, name, value) =>
      value.includes(tok) ? `${sp}[attr.${name}]="'${splice(value)}'"` : m,
    ),
  ).replace(/ \+ ''/g, "");
}

/** Where a value-object sub-field's control lives: `base` is a template
 *  expression for the enclosing form (a `FormGroup`) or row (the `@for` loop
 *  variable), `rel` the group path from it, `depth` the row nesting level (names
 *  the loop variable). */
interface FieldScope {
  base: string;
  rel: readonly string[];
  depth: number;
}

/** The template expression for the control a scope names. */
function scopeExpr(scope: FieldScope): string {
  return scope.rel.length > 0 ? `${scope.base}.get('${scope.rel.join(".")}')` : scope.base;
}

/** The fields and home a form renders from, with every `payload` record a field
 *  groups presented as a value object: a payload group renders exactly as a
 *  value-object group (one input per field, recursively), and the group
 *  machinery below resolves records through the home's value objects.  The
 *  inputs are returned unchanged when no field groups a payload. */
function payloadGroupScope<F extends { type: TypeIR }>(
  fields: readonly F[],
  bc: WalkerHome,
  ctx: WalkContext,
): { fields: readonly F[]; bc: WalkerHome } {
  const payloadFields = ctx.model.formSpecEnv(bc).payloadFields;
  const records = new Map<string, ScopeField[]>();
  const asGroup = (t: TypeIR): TypeIR =>
    mapPayloadTypes(t, (name) => {
      const declared = payloadFields(name);
      if (!declared) return undefined;
      if (!records.has(name)) {
        const resolved: ScopeField[] = [];
        records.set(name, resolved);
        for (const pf of declared) resolved.push({ ...pf, type: asGroup(pf.type) });
      }
      return { kind: "valueobject", name };
    });
  const normalized = fields.map((f) => ({ ...f, type: asGroup(f.type) }));
  if (records.size === 0) return { fields, bc };
  return {
    fields: normalized,
    bc: {
      ...bc,
      valueObjects: [
        ...bc.valueObjects,
        ...[...records].map(([name, fs]) => ({ name, fields: fs })),
      ],
    },
  };
}

/** The nested specs a container (group or row) holds, looked up by sub-field name. */
interface SubContainer {
  groups: readonly AngularFieldGroupSpec[];
  arrays: readonly AngularFieldArraySpec[];
}

// ---------------------------------------------------------------------------
// Value-object sub-form group — a single `price: Money` input renders as a
// nested `FormGroup` (one sub-`FormControl` per value-object field), NOT one
// flat control.  This mirrors the shared page object's fill contract (a VO
// field `price` fills sub-inputs `<ns>-input-price-amount` / `-currency`), so
// `getRawValue()` yields `{ amount, currency }` — the object the request wants
// — instead of a single string.  Parallels the `FormArray` path above; only
// the wrapper (`formGroupName` vs `formArrayName`) and the fixed (non-dynamic)
// row differ.
// ---------------------------------------------------------------------------

/** A value-object sub-form group — the `FormGroup` sibling of an
 *  `AngularFieldArraySpec`.  The page-shell declares `<fieldName>: new
 *  FormGroup({ <sub>: new FormControl(...) , … })` inside the form group; the
 *  markup (`fieldGroupInput`) wraps the reused sub-field inputs in a
 *  `formGroupName` container. */
export interface AngularFieldGroupSpec {
  /** Form-group control name holding the nested group (`price`). */
  fieldName: string;
  /** The per-value-object-field sub-`FormControl` specs (`amount`, `currency`). */
  subControls: AngularFormControlSpec[];
  /** The nested value objects, each a `FormGroup` inside this one. */
  subGroups: AngularFieldGroupSpec[];
  /** The array-of-value-object sub-fields, each a `FormArray` inside this one. */
  subArrays: AngularFieldArraySpec[];
  /** A top-level optional value object: the group starts disabled (absent) and
   *  a presence checkbox enables it, so its validators never block a submit
   *  while absent and the submitted value is `null`. */
  optional?: boolean;
}

/** The renderable sub-fields of a single `X: <VO>` input, or null when the
 *  field isn't a resolvable value object (see {@link isFormSubField}). */
export function voScalarFields(t: TypeIR, bc: WalkerHome): ScopeField[] | null {
  const inner = unwrapOpt(t);
  if (inner.kind !== "valueobject") return null;
  const vo = bc.valueObjects.find((v) => v.name === inner.name);
  if (!vo) return null;
  const kept = formSubFields(vo.fields, bc, new Set([vo.name]));
  return kept.length > 0 ? kept : null;
}

/** `voFields` with every nested value object replaced by its own sub-fields,
 *  recursively — the leaf fields a group's id-target query scan reads. */
function flattenSubFields(voFields: readonly ScopeField[], bc: WalkerHome): ScopeField[] {
  return voFields.flatMap((f) => {
    const nested = voScalarFields(f.type, bc);
    return nested ? flattenSubFields(nested, bc) : [f];
  });
}

/** A value object's or row's sub-fields split by control kind: one
 *  `FormControl` per scalar (or scalar-collection) sub-field, a nested
 *  `FormGroup` per value object, a nested `FormArray` per value-object
 *  collection.  `path` is the pascal-cased path to this container, naming the
 *  nested arrays' members. */
function splitSubFields(
  voFields: readonly ScopeField[],
  bc: WalkerHome,
  path: string,
): {
  controls: AngularFormControlSpec[];
  groups: AngularFieldGroupSpec[];
  arrays: AngularFieldArraySpec[];
} {
  const controls: AngularFormControlSpec[] = [];
  const groups: AngularFieldGroupSpec[] = [];
  const arrays: AngularFieldArraySpec[] = [];
  for (const f of voFields) {
    const group = voScalarFields(f.type, bc);
    const rows = arrayVoFields(f.type, bc);
    if (group) {
      groups.push(fieldGroupSpec(f.name, group, bc, path));
    } else if (rows) {
      const arr = unwrapOpt(f.type);
      const el = arr.kind === "array" ? unwrapOpt(arr.element) : arr;
      arrays.push(
        fieldArraySpec(f.name, rows, el.kind === "valueobject" ? el.name : f.name, bc, path),
      );
    } else {
      const textKind = angularTextKind(
        formFieldSpec(
          f,
          formSpecEnvOf(bc, () => false),
        ),
      );
      const tsType = textKind?.[2] ? "string[]" : controlTsType(unwrapOpt(f.type));
      controls.push({
        name: f.name,
        init: textKind ? textInit(textKind, null) : subControlInit(f.type, bc),
        ...(tsType ? { nonNullableTsType: tsType } : {}),
        ...(textKind ? { textKind, validators: [textValidatorCall(textKind)] } : {}),
      });
    }
  }
  return { controls, groups, arrays };
}

/** A value-object sub-control's initial value: a required enum starts on its
 *  zero, its first value, so the zero object a freshly enabled optional group
 *  holds is valid. */
function subControlInit(t: TypeIR, bc: WalkerHome): string {
  const spec = formFieldSpec(
    { name: "value", type: t },
    formSpecEnvOf(bc, () => false),
  );
  if (spec.kind === "enum" && spec.absence === "required") return JSON.stringify(spec.zero);
  return controlInit(t);
}

/** The control declarations inside a group / row: one `FormControl` per scalar
 *  sub-field, then one nested `FormGroup` per nested value object. */
function groupInnerDecl(
  controls: readonly AngularFormControlSpec[],
  groups: readonly AngularFieldGroupSpec[],
  arrays: readonly AngularFieldArraySpec[],
): string {
  return [
    ...controls.map((c) => {
      const opts =
        c.validators && c.validators.length > 0
          ? `{ nonNullable: true, validators: [${c.validators.join(", ")}] }`
          : "{ nonNullable: true }";
      return c.nonNullableTsType
        ? `${c.name}: new FormControl<${c.nonNullableTsType}>(${c.init}, ${opts})`
        : `${c.name}: new FormControl(${c.init}, ${opts})`;
    }),
    ...groups.map((g) => fieldGroupControlDecl(g)),
    ...arrays.map((a) => fieldArrayControlDecl(a)),
  ].join(", ");
}

/** Build the `AngularFieldGroupSpec` for a single value-object field. */
function fieldGroupSpec(
  name: string,
  voFields: ScopeField[],
  bc: WalkerHome,
  parentPath = "",
  optional = false,
): AngularFieldGroupSpec {
  const parts = splitSubFields(voFields, bc, `${parentPath}${upperFirst(name)}`);
  return {
    fieldName: name,
    subControls: parts.controls,
    subGroups: parts.groups,
    subArrays: parts.arrays,
    ...(optional ? { optional } : {}),
  };
}

/** The nested `FormGroup` control declaration for the form group (`price: new
 *  FormGroup({ amount: new FormControl(0, …), currency: new FormControl("", …) })`).
 *  The `FormGroup` import is registered by the form builder (walk time). */
export function fieldGroupControlDecl(spec: AngularFieldGroupSpec): string {
  const group = `new FormGroup({ ${groupInnerDecl(spec.subControls, spec.subGroups, spec.subArrays)} })`;
  // An optional group starts disabled: absent, and exempt from validation.
  if (spec.optional) {
    return `${spec.fieldName}: (() => { const g = ${group}; g.disable(); return g; })()`;
  }
  return `${spec.fieldName}: ${group}`;
}

/** The names of a form's optional value-object groups. */
export function optionalGroupNames(form: {
  fieldGroups?: readonly AngularFieldGroupSpec[];
}): string[] {
  return (form.fieldGroups ?? []).filter((g) => g.optional).map((g) => g.fieldName);
}

/** One value-object sub-field's markup: a control through `fieldInput`, or —
 *  for a nested value object — a nested group.  `tid` is the field's test id
 *  (default: `<ns>-input-<name>`). */
function subFieldMarkup(
  f: ScopeField,
  bc: WalkerHome,
  ns: string,
  ctx: WalkContext,
  tid: string | undefined,
  voName: string | undefined,
  scope: FieldScope,
  container: SubContainer,
): string {
  const nestedFields = voScalarFields(f.type, bc);
  if (nestedFields) {
    const nestedType = unwrapOpt(f.type);
    return fieldGroupInput(
      container.groups.find((g) => g.fieldName === f.name)!,
      nestedFields,
      fieldLabelText(ctx, bc, voName, f.name),
      bc,
      ns,
      ctx,
      nestedType.kind === "valueobject" ? nestedType.name : undefined,
      tid,
      { ...scope, rel: [...scope.rel, f.name] },
    );
  }
  const rowFields = arrayVoFields(f.type, bc);
  if (rowFields) {
    const spec = container.arrays.find((a) => a.fieldName === f.name)!;
    return fieldArrayInput(
      spec,
      rowFields,
      fieldLabelText(ctx, bc, voName, f.name),
      bc,
      ns,
      ctx,
      spec.elementName,
      scope,
      tid,
    );
  }
  const input = fieldInput(f.name, f.type, bc, ns, ctx, tid, undefined, undefined, voName);
  const textKind = angularTextKind(
    formFieldSpec(
      f,
      formSpecEnvOf(bc, () => false),
    ),
  );
  if (!textKind) return input;
  // A refused sub-field shows the refusal under its input.
  const control = scopeExpr({ ...scope, rel: [...scope.rel, f.name] });
  const branches = formTextMessages(textKind)
    .map(
      (m) =>
        `@if (${control}?.touched && ${control}?.errors?.['${m.errorKey}']) {<p class="app-error">${englishMessage(m, control)}</p>}`,
    )
    .join("");
  return `${input}${branches}`;
}

/** The value-object fieldset markup: a `formGroupName` container (carrying the
 *  field's `data-testid` so the page object's VO fill targets it) wrapping the
 *  reused `fieldInput` sub-field inputs, each with a nested
 *  `<container>-<sub>` testid matching the shared page-object fill path. */
export function fieldGroupInput(
  spec: AngularFieldGroupSpec,
  voFields: ScopeField[],
  label: string,
  bc: WalkerHome,
  ns: string,
  ctx: WalkContext,
  /** The value object the group holds — owns its sub-field labels. */
  voName: string | undefined,
  /** The container's test id; a nested group nests under its parent's. */
  containerTidOverride: string | undefined,
  /** Where this group's control lives (its own path included). */
  scope: FieldScope,
): string {
  const containerTid = containerTidOverride ?? `${ns}-input-${spec.fieldName}`;
  const container = { groups: spec.subGroups, arrays: spec.subArrays };
  const subInputs = voFields
    .map((f) =>
      subFieldMarkup(f, bc, ns, ctx, `${containerTid}-${f.name}`, voName, scope, container),
    )
    .join("");
  const fieldset = `<div class="app-fieldset" formGroupName=${JSON.stringify(spec.fieldName)} data-testid="${containerTid}"><span class="app-label">${label}</span>${subInputs}</div>`;
  if (!spec.optional) return fieldset;
  // The opt-in presence checkbox enables / disables the group; its inputs mount
  // only while the group is enabled.
  const control = `${scope.base}.controls.${spec.fieldName}`;
  return `<label class="app-optional-toggle"><input type="checkbox" data-testid="${containerTid}-present" [checked]="${control}.enabled" (change)="$any($event.target).checked ? ${control}.enable() : ${control}.disable()" /> ${label}</label>@if (${control}.enabled) {${fieldset}}`;
}

/** The initial value of a create-form control the form computes when it opens
 *  (`FormPrefill.client`, D-FORM-PREFILL), or null when the field is not one
 *  or there is no session to read.  The control is built in a class-field
 *  initializer, before the component's `currentUser` getter can answer, so the
 *  claim read binds the session user itself (`inject(SessionService)`, which
 *  the field initializer's injection context allows); the expression renders
 *  through the walker with the claims spelled off that binding. */
function clientSeed(ctx: WalkContext, spec: FormFieldSpec, zero: string): string | null {
  if (!clientPrefilled(spec)) return null;
  const expr = spec.prefill.expr;
  if (clientPrefillSource(expr) === "clock") return clockInputJs(spec.kind);
  if (!ctx.authUi) return null;
  const local: WalkContext = {
    ...ctx,
    target: { ...ctx.target, renderCurrentUserAccess: (field) => `currentUser.${field}` },
  };
  const read = emitExpr(expr, local);
  // The page shell injects `SessionService` for a walk that read the claims.
  ctx.usesCurrentUser = true;
  return sessionPrefillJs("angular", read, zero) ?? null;
}

/** Split a form's input fields into the flat `FormControl` fields (rendered +
 *  spec'd as before), the array-of-value-object `FormArray` fields (row markup +
 *  add/remove spec), and the single-value-object `FormGroup` fields (nested
 *  sub-field markup).  Shared by every Angular form builder (create / operation /
 *  modal / workflow) so the fork is uniform; when a field set has no object array
 *  and no value object, `flatMarkup`/`flatControls` are byte-identical to the
 *  previous all-flat output. */
export function partitionAngularFields(
  inputFields: readonly { name: string; type: TypeIR; optional?: boolean; default?: ExprIR }[],
  inputHome: WalkerHome,
  ns: string,
  ctx: WalkContext,
  formVar: string,
  /** Flat field names carrying a client-side constraint, each with the
   *  catalog messages of its validators (from `angularRuleCodes`): their
   *  message slot falls back to the client sentence when no server message is
   *  set, localized by the code of the validator that failed when the form
   *  renders. */
  errorFields?: ReadonlyMap<string, readonly AngularFieldMessage[]>,
  /** The model type each input's label is keyed under (by input name); an
   *  input it maps to `undefined` keeps its humanized English. */
  labelOwnerOf: (name: string) => string | undefined = () => undefined,
): {
  flatControls: AngularFormControlSpec[];
  flatMarkup: string[];
  flatNames: string[];
  idTargets: AngularIdTargetSpec[];
  fieldArrays: AngularFieldArraySpec[];
  arrayMarkup: string[];
  fieldGroups: AngularFieldGroupSpec[];
  groupMarkup: string[];
  /** True when any flat field is a `File` — the page-shell emits the shared
   *  `onFileUpload` method once for the component. */
  hasFileField: boolean;
  /** A flat collection field (the `setListItems` / `toggleListItem` members). */
  hasListField: boolean;
} {
  const { fields, bc } = payloadGroupScope(inputFields, inputHome, ctx);
  const isArray = (f: { type: TypeIR }) => arrayVoFields(f.type, bc) !== null;
  const isGroup = (f: { type: TypeIR }) => !isArray(f) && voScalarFields(f.type, bc) !== null;
  const flat = fields.filter((f) => !isArray(f) && !isGroup(f));
  const arrays = fields.filter(isArray);
  const groups = fields.filter(isGroup);
  const fieldArrays: AngularFieldArraySpec[] = [];
  const arrayMarkup: string[] = [];
  for (const f of arrays) {
    const voFields = arrayVoFields(f.type, bc)!;
    const arr = unwrapOpt(f.type);
    const el = arr.kind === "array" ? unwrapOpt(arr.element) : arr;
    const elementName = el.kind === "valueobject" ? el.name : f.name;
    const spec = fieldArraySpec(f.name, voFields, elementName, bc);
    fieldArrays.push(spec);
    arrayMarkup.push(
      fieldArrayInput(
        spec,
        voFields,
        fieldLabelText(ctx, bc, labelOwnerOf(f.name), f.name),
        bc,
        ns,
        ctx,
        elementName,
      ),
    );
  }
  const fieldGroups: AngularFieldGroupSpec[] = [];
  const groupMarkup: string[] = [];
  const groupIdFields: ScopeField[] = [];
  for (const f of groups) {
    const voFields = voScalarFields(f.type, bc)!;
    const spec = fieldGroupSpec(
      f.name,
      voFields,
      bc,
      "",
      f.optional === true || f.type.kind === "optional",
    );
    fieldGroups.push(spec);
    const groupType = unwrapOpt(f.type);
    groupMarkup.push(
      fieldGroupInput(
        spec,
        voFields,
        fieldLabelText(ctx, bc, labelOwnerOf(f.name), f.name),
        bc,
        ns,
        ctx,
        groupType.kind === "valueobject" ? groupType.name : undefined,
        undefined,
        { base: formVar, rel: [f.name], depth: 0 },
      ),
    );
    groupIdFields.push(...flattenSubFields(voFields, bc));
  }
  if (fieldArrays.length > 0 || fieldGroups.length > 0) {
    addNg(ctx, "@angular/forms", "FormGroup");
  }
  const hasNestedArray = (g: AngularFieldGroupSpec): boolean =>
    g.subArrays.length > 0 || g.subGroups.some(hasNestedArray);
  const rowHasNested = (a: AngularFieldArraySpec): boolean =>
    a.rowArrays.length > 0 || a.rowGroups.some(hasNestedArray);
  if (fieldArrays.length > 0 || fieldGroups.some(hasNestedArray)) {
    addNg(ctx, "@angular/forms", "FormArray");
  }
  if (fieldGroups.some(hasNestedArray) || fieldArrays.some(rowHasNested)) {
    addNg(ctx, "@angular/forms", "AbstractControl");
  }
  return {
    // A constant/enum `= default` seeds the control's initial value (client can
    // still edit it); non-evaluable defaults (money/now/this-relative/ref) and
    // no default fall back to the type-zero init.  A nonNullable control needs a
    // non-null literal, and `renderDefaultSeed` yields exactly that.
    flatControls: flat.map((f) => {
      const u = unwrapOpt(f.type);
      if (u.kind === "primitive" && u.name === "File") {
        // A File control holds a nullable FileRef, not a nonNullable string.
        return { name: f.name, init: "null", tsType: "FileRef | null" };
      }
      // An array-valued field (a reference collection `Tag id[]`, a primitive
      // collection) that the VO-row `FormArray` path did not claim: seed `[]`
      // and pin the control generic to the request DTO's element type, so
      // `getRawValue()` stays assignable under `ng build`.
      const textKind = angularTextKind(formFieldSpec(f, ctx.model.formSpecEnv(bc)));
      const arrayTsType = controlTsType(f.type);
      if (arrayTsType) {
        // A list of numbers holds its items as typed until the submit parses them.
        return textKind
          ? {
              name: f.name,
              init: "[]",
              nonNullableTsType: "string[]",
              textKind,
              validators: [textValidatorCall(textKind)],
            }
          : { name: f.name, init: controlInit(f.type), nonNullableTsType: arrayTsType };
      }
      // A required scalar starts on its zero (an enum on its first value) and a
      // cleared required number submits its zero too.
      const spec = formFieldSpec(f, ctx.model.formSpecEnv(bc));
      // A required reference with nothing picked holds the submit; every other
      // blank is a value the server decides on.  (A file control is built
      // above and never reaches here.)
      const blocks = formBlankBlocks(spec);
      if (blocks) addNg(ctx, "@angular/forms", "Validators");
      const atOpen = clientSeed(ctx, spec, zeroInit(spec) ?? controlInit(f.type));
      const seed = atOpen ?? (f.default ? renderDefaultSeed(f.default) : null);
      if (textKind) {
        return {
          name: f.name,
          init: textInit(textKind, seed),
          textKind,
          validators: [textValidatorCall(textKind)],
          ...(formRulesSkipBlank(spec) ? { rulesSkipBlank: true } : {}),
        };
      }
      return {
        name: f.name,
        init: seed ?? zeroInit(spec) ?? controlInit(f.type),
        ...(formRulesSkipBlank(spec) ? { rulesSkipBlank: true } : {}),
        ...(blocks ? { validators: ["Validators.required"] } : {}),
      };
    }),
    // A constrained field renders its message WITH its control (so the
    // material placement can be inside the form field) and, on a raw pack,
    // carries the matching ARIA.  A field with no constraint passes `undefined`
    // for both and is byte-identical to before.
    // Every field of a form carries its message slot: a server 422 can name any
    // of them (`src/lib/server-errors.ts` sets `errors.server` + touched), and a
    // client-side constraint shows its own sentence when no server one is set.
    flatMarkup: flat.map((f) => {
      // A parsed control's refusal shows before the field's rules.
      const textKind = angularTextKind(formFieldSpec(f, ctx.model.formSpecEnv(bc)));
      const messages = [
        ...(textKind ? formTextMessages(textKind) : []),
        ...(errorFields?.get(f.name) ?? []),
      ];
      const constrained = formVar !== undefined && messages.length > 0;
      const style = formStyle(ctx);
      const aria =
        formVar !== undefined && style !== "material"
          ? fieldAriaFor(formVar, ns, f.name)
          : undefined;
      const error =
        formVar !== undefined
          ? {
              id: fieldErrorId(ns, f.name),
              testid: `${ns}-error-${f.name}`,
              when: fieldErrorWhen(formVar, f.name),
              text: serverErrorText(
                formVar,
                f.name,
                constrained
                  ? clientRuleText(ctx, `${formVar}.controls.${f.name}`, messages)
                  : undefined,
              ),
            }
          : undefined;
      return withFieldError(
        fieldInput(f.name, f.type, bc, ns, ctx, undefined, formVar, aria, labelOwnerOf(f.name)),
        style,
        error,
      );
    }),
    flatNames: flat.map((f) => f.name),
    // A value-object sub-field that is itself an `X id` needs the target's
    // `useAll<X>()` Select query hoisted too (rare, but kept uniform).
    idTargets: collectIdTargets([...flat, ...groupIdFields], ctx),
    fieldArrays,
    arrayMarkup,
    fieldGroups,
    groupMarkup,
    hasListField: flat.some((f) => {
      const u = unwrapOpt(f.type);
      return u.kind === "array" && unwrapOpt(u.element).kind !== "valueobject";
    }),
    hasFileField: flat.some((f) => {
      const u = unwrapOpt(f.type);
      return u.kind === "primitive" && u.name === "File";
    }),
  };
}
