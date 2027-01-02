import { type FormTextKind, formTextKindOf } from "../../ir/plan/form-text.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  ExprIR,
  FieldIR,
  PayloadIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { isPagedAllRead } from "../../ir/util/paged-all.js";
import {
  type AnyTypeScope,
  enumPool,
  findValueObjectInScope,
  type ScopeField,
} from "../../ir/util/reachable-types.js";
import { sameValueType } from "../../ir/util/same-value-type.js";
import { clientPrefillDefault } from "./client-prefill.js";

/** The closed set of input shapes a scaffolded form renders.  Optionality is a
 *  separate axis ({@link FormFieldSpec.optional}) except where it changes the
 *  input itself: an optional value object is an opt-in group and an optional
 *  reference is a clearable picker, so those are kinds of their own.
 *
 *  A kind names an input SHAPE, not a declared type: `valueObject`,
 *  `optionalValueObject` and `objectArray` are the nested field group (one
 *  input per field of a record, recursively) whether the record is a value
 *  object or a `payload` (a workflow `create` parameter typed as a payload is
 *  a group, never one text input).  A group's fields are its
 *  {@link FormFieldSpec.children}; a target renders them from there rather
 *  than looking the record up by name. */
export const FORM_FIELD_KINDS = [
  "string",
  "int",
  "decimal",
  "money",
  "bool",
  "date",
  "datetime",
  "file",
  "enum",
  "ref",
  "optionalRef",
  "valueObject",
  "optionalValueObject",
  "scalarArray",
  "enumArray",
  "refArray",
  "objectArray",
] as const;

export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];

/** Scalar element kinds a `scalarArray` carries. */
export type FormScalarKind = "string" | "int" | "decimal" | "money" | "bool" | "date" | "datetime";

/** What the form submits for a field the user left untouched or cleared.
 *  - `required` — the field has no absent state: an untouched input submits its
 *    {@link FormFieldSpec.zero}, a cleared one its kind's zero too (a cleared
 *    number is `0`), and the server decides whether that value is acceptable.
 *    The client never holds the submit because a required input is blank,
 *    except where there is no value to send at all ({@link formBlankBlocks}).
 *  - `null` — an optional field: an empty input, an unset picker, or a disabled
 *    optional group submits `null`, never `""` / `0` / a zero object.
 *  - `emptyArray` — a collection: no rows submits `[]`. */
export type FormAbsence = "required" | "null" | "emptyArray";

/** Where a field's initial value comes from.
 *  - `record` — an update / operation form opened on a loaded record seeds the
 *    field from the record's same-named, same-typed field (`field`).  A
 *    `provenanced` record field reads as its wire carrier `{ value, lineage }`,
 *    so `carrier` says the value is the carrier's `value`.  `mayBeAbsent`: the
 *    form requires the field and the record may answer no value for it (a null
 *    one, or one this caller may not read); the reference frontend then opens
 *    it blank and refuses the blank ({@link refusedBlanks}).
 *  - `default` — the declared `= <expr>` default (`expr`), when the target can
 *    evaluate it client-side; otherwise the target falls back to `zero`.
 *  - `client` — a create-request field whose declared default is one the
 *    server would otherwise fill (`clientPrefillDefault`: `now()`, or an
 *    expression over `currentUser`).  The form computes `expr` when it opens —
 *    `now()` from the clock, in the input's own format; a `currentUser`
 *    expression from the session the app already holds — shows the value in an
 *    ordinary editable input, and sends it like any other field, so what the
 *    user saw is what is stored (D-FORM-PREFILL).  With no session there is
 *    nothing to compute: the input starts on its `zero`.
 *  - `zero` — the field's {@link FormFieldSpec.zero}. */
export type FormPrefill =
  | { from: "record"; field: string; carrier?: true; mayBeAbsent?: true }
  | { from: "default"; expr: ExprIR }
  | { from: "client"; expr: ExprIR }
  | { from: "zero" };

/** A wire value, as a form field's zero: what an untouched field submits. */
export type FormZero =
  | null
  | string
  | number
  | boolean
  | readonly FormZero[]
  | { readonly [key: string]: FormZero };

/** Where a reference picker reads its options. */
export interface FormPickerSource {
  /** The referenced aggregate. */
  target: string;
  /** The target declares `derived display`, so options carry a label; without
   *  one the picker degrades to a free-text id input. */
  hasDisplay: boolean;
  /** The target's list read is a paged envelope (`{ items, … }`) rather than a
   *  bare array. */
  paged: boolean;
}

export interface FormFieldSpec {
  /** Wire key (the leaf name). */
  name: string;
  /** Dotted path from the form root (`vehicle.vin`). */
  path: string;
  kind: FormFieldKind;
  /** The declared type, optional wrapper included. */
  type: TypeIR;
  optional: boolean;
  absence: FormAbsence;
  /** The wire value the field submits when the user leaves it untouched, and
   *  the value its input starts on when nothing else seeds it: `""` for text,
   *  dates and a reference, `0` for a number, `"0"` for money (a wire string),
   *  `false` for a flag, an enum's first value, the children's zeros for a
   *  value object, `[]` for a collection, and `null` for an optional field or
   *  a file (nothing uploaded yet).  Every frontend starts its inputs here. */
  zero: FormZero;
  prefill: FormPrefill;
  /** The declared `= <expr>` default, whatever the prefill source — a form
   *  opened without the record falls back to it. */
  default?: ExprIR;
  /** `enum` / `enumArray`: the enum's name and values, declaration order. */
  enumName?: string;
  enumValues?: readonly string[];
  /** `ref` / `optionalRef` / `refArray`: the option source. */
  picker?: FormPickerSource;
  /** `valueObject` / `optionalValueObject` / `objectArray`: the grouped
   *  record's name and its fields (row fields for an array, paths relative to
   *  the row).  `record` says what the name declares: a `valueobject`, or a
   *  `payload` record — whose name is no value object's, so a target never
   *  resolves it as one. */
  valueObject?: string;
  record?: "valueobject" | "payload";
  children?: FormFieldSpec[];
  /** A union: what the user chooses between, each with the inputs it asks for.
   *  Set beside whatever `kind` a target without that choice falls back to. */
  variants?: readonly FormVariant[];
  /** `scalarArray`: the element's scalar kind. */
  elementKind?: FormScalarKind;
  /** `scalarArray`: its items are files, each uploaded as a lone `File` is. */
  files?: true;
  /** The parse rule the input's text answers to (`src/ir/plan/form-text.ts`):
   *  set on an `int` (an `int` or a `long`), `decimal` or `money` field, and on
   *  a `scalarArray` of those (each item answers to it). */
  text?: FormTextKind;
  /** The declared type has no form input of its own: a `string` field over a
   *  type that is not a string (an unresolved value object, a record), or a
   *  `scalarArray` whose element is not a scalar, enum or reference (a `File`, a
   *  record).  A target that refuses to fake such a field as text reads this. */
  opaque?: true;
  /** A `json` cell: a `string` input whose value is the JSON its text spells. */
  json?: true;
  /** A member no read answers (a value object's `secret` field): a form filled
   *  from a record has no value for it. */
  writeOnly?: true;
  /** A field of an operation form that changes a stored one whose value the page
   *  does not hold.  `kept`: left out of the request, the stored value stays. */
  unseen?: "hidden" | "kept";
}

/** One variant of a union: its `type` tag on the wire, and its fields. */
export interface FormVariant {
  tag: string;
  /** The record it is; absent for a scalar or an id. */
  record?: "valueobject" | "payload";
  children: FormFieldSpec[];
}

export type FormSpecKind = "update" | "operation";

export interface FormSpec {
  kind: FormSpecKind;
  /** The aggregate the form posts to. */
  owner: string;
  /** The operation name. */
  operation: string;
  fields: FormFieldSpec[];
  /** Some field seeds from the loaded record, so the target must have the
   *  record in scope where the form's initial values are built. */
  prefillsFromRecord: boolean;
}

/** Whether a form computes `field`'s value when it opens (`prefill.from ===
 *  "client"`, D-FORM-PREFILL). */
export function clientPrefilled(
  field: FormFieldSpec,
): field is FormFieldSpec & { prefill: { from: "client"; expr: ExprIR } } {
  return field.prefill.from === "client";
}

/** One render arm per field kind.  `Extract` narrows each arm's argument so a
 *  target reads only what its kind carries. */
export type FormFieldArms<R, C = void> = {
  [K in FormFieldKind]: (field: FormFieldSpec & { kind: K }, ctx: C) => R;
};

/** Dispatch a field to its arm. */
export function renderFormField<R, C>(field: FormFieldSpec, arms: FormFieldArms<R, C>, ctx: C): R {
  const arm = arms[field.kind] as (f: FormFieldSpec, c: C) => R;
  return arm(field, ctx);
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/** The lookups a classification reads.  `formSpecEnvOf` builds them from a
 *  bounded context; a frontend whose form projection carries its own maps
 *  supplies them directly. */
export interface FormSpecEnv {
  /** The values of a resolvable enum, declaration order. */
  enumValues(name: string): readonly string[] | undefined;
  /** The fields of a resolvable value object. */
  valueObjectFields(name: string):
    | readonly {
        name: string;
        type: TypeIR;
        optional?: boolean;
        default?: ExprIR;
        writeOnly?: true;
      }[]
    | undefined;
  /** The fields of a resolvable `payload` record (not a union). */
  payloadFields(
    name: string,
  ): readonly { name: string; type: TypeIR; optional?: boolean; default?: ExprIR }[] | undefined;
  /** The variants of the union a type is, and the fields each carries beside its
   *  tag.  Only the reference frontend renders a choice of them. */
  unionVariants?(type: TypeIR): readonly TypeIR[] | undefined;
  variantFields?(variant: TypeIR): readonly ScopeField[];
  /** The referenced aggregate declares `derived display`. */
  hasDisplay(aggregate: string): boolean;
  /** The aggregate's list read is a paged envelope. */
  isPaged(aggregate: string): boolean;
}

/** The env for forms over `ctx`'s types. */
export function formSpecEnvOf(
  ctx: AnyTypeScope & { readonly payloads?: readonly PayloadIR[] },
  hasDisplay: (aggregate: string) => boolean,
  bcByAggregate?: ReadonlyMap<string, BoundedContextIR>,
): FormSpecEnv {
  return {
    enumValues: (name) => enumPool(ctx).find((e) => e.name === name)?.values,
    valueObjectFields: (name) => findValueObjectInScope(ctx, name)?.fields,
    payloadFields: (name) => payloadRecordFields(ctx.payloads, name),
    hasDisplay,
    isPaged: (aggregate) => isPagedAllRead(aggregate, bcByAggregate),
  };
}

/** The fields of the author `payload` record `name` — a union payload, or one
 *  of another payload kind, has none. */
export function payloadRecordFields(
  payloads: readonly PayloadIR[] | undefined,
  name: string,
): readonly FieldIR[] | undefined {
  const p = payloads?.find((x) => x.name === name);
  return p && p.kind === "payload" && !p.variants ? p.fields : undefined;
}

/** The name of the `payload` record `t` is, or `undefined` for any other type. */
export function payloadTypeName(t: TypeIR): string | undefined {
  return t.kind === "entity" && t.declKind === "payload" ? t.name : undefined;
}

/** What kind of record `t` names; `undefined` for a scalar, an id or a union. */
export function recordKindOf(t: TypeIR): "valueobject" | "payload" | undefined {
  if (t.kind === "valueobject") return "valueobject";
  return payloadTypeName(t) === undefined ? undefined : "payload";
}

/** Whether `t` names a record a form can group: a value object or a payload. */
export function isGroupRecordType(t: TypeIR): boolean {
  return recordKindOf(t) !== undefined;
}

/** `t` with every payload record it names (through optional and array
 *  wrappers) replaced by `replace(name)`; a name `replace` declines stays. */
export function mapPayloadTypes(t: TypeIR, replace: (name: string) => TypeIR | undefined): TypeIR {
  const name = payloadTypeName(t);
  if (name !== undefined) return replace(name) ?? t;
  if (t.kind === "optional") return { kind: "optional", inner: mapPayloadTypes(t.inner, replace) };
  if (t.kind === "array") return { kind: "array", element: mapPayloadTypes(t.element, replace) };
  return t;
}

/** The record a type groups as a nested field group, if any. */
export function groupRecordOf(
  t: TypeIR,
  env: FormSpecEnv,
):
  | {
      name: string;
      record: "valueobject" | "payload";
      fields: NonNullable<ReturnType<FormSpecEnv["valueObjectFields"]>>;
    }
  | undefined {
  if (t.kind === "valueobject") {
    const fields = env.valueObjectFields(t.name);
    return fields ? { name: t.name, record: "valueobject", fields } : undefined;
  }
  if (t.kind === "entity" && t.declKind === "payload") {
    const fields = env.payloadFields(t.name);
    return fields ? { name: t.name, record: "payload", fields } : undefined;
  }
  return undefined;
}

function peel(t: TypeIR): { inner: TypeIR; optional: boolean } {
  return t.kind === "optional" ? { inner: t.inner, optional: true } : { inner: t, optional: false };
}

function scalarKindOf(name: string): FormScalarKind | "file" {
  switch (name) {
    case "int":
    case "long":
      return "int";
    case "decimal":
      return "decimal";
    case "money":
      return "money";
    case "bool":
      return "bool";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "File":
      return "file";
    default:
      return "string";
  }
}

function pickerFor(target: string, env: FormSpecEnv): FormPickerSource {
  return { target, hasDisplay: env.hasDisplay(target), paged: env.isPaged(target) };
}

/** The kind of input a declared type renders as.  `optional` is the field's own
 *  optionality (a `FieldIR.optional` flag or an `optional` type wrapper). */
function formFieldKindOf(t: TypeIR, env: FormSpecEnv, optional = false): FormFieldKind {
  const { inner, optional: wrapped } = peel(t);
  const opt = optional || wrapped;
  switch (inner.kind) {
    case "primitive":
      return scalarKindOf(inner.name);
    case "id":
      return opt ? "optionalRef" : "ref";
    case "enum":
      return env.enumValues(inner.name) ? "enum" : "string";
    case "valueobject":
    case "entity":
      if (!groupRecordOf(inner, env)) return "string";
      return opt ? "optionalValueObject" : "valueObject";
    case "array": {
      const el = peel(inner.element).inner;
      if (groupRecordOf(el, env)) return "objectArray";
      if (el.kind === "enum" && env.enumValues(el.name)) return "enumArray";
      if (el.kind === "id") return "refArray";
      if (el.kind === "primitive" && scalarKindOf(el.name) !== "file") return "scalarArray";
      return "scalarArray";
    }
    default:
      return "string";
  }
}

interface FieldInput {
  name: string;
  type: TypeIR;
  optional?: boolean;
  default?: ExprIR;
  /** A field of an aggregate's create request.  Only there does the server
   *  fill a default the request leaves out, so only there does the form
   *  compute that default itself (`clientPrefillDefault`). */
  createInput?: boolean;
  writeOnly?: true;
}

/** Build one field's spec.  `recordFields` maps a name to the record's field
 *  type when the form is opened on a loaded record (update / operation forms). */
export function formFieldSpec(
  f: FieldInput,
  env: FormSpecEnv,
  path: string = f.name,
  recordFields?: ReadonlyMap<string, TypeIR>,
): FormFieldSpec {
  const { inner, optional: wrapped } = peel(f.type);
  const optional = !!f.optional || wrapped;
  const kind = formFieldKindOf(f.type, env, optional);
  const absence: FormAbsence =
    inner.kind === "array" ? "emptyArray" : optional ? "null" : "required";
  const recordType = recordFields?.get(f.name);
  const atOpen = clientPrefillDefault(f);
  const prefill: FormPrefill =
    recordType && sameValueType(recordType, f.type)
      ? { from: "record", field: f.name }
      : atOpen
        ? { from: "client", expr: atOpen }
        : f.default
          ? { from: "default", expr: f.default }
          : { from: "zero" };
  const spec: FormFieldSpec = {
    name: f.name,
    path,
    kind,
    type: f.type,
    optional,
    absence,
    zero: null,
    prefill,
    ...(f.default ? { default: f.default } : {}),
    ...(isOpaque(kind, inner) ? { opaque: true as const } : {}),
    ...(inner.kind === "primitive" && inner.name === "json" ? { json: true as const } : {}),
    ...(f.writeOnly ? { writeOnly: true as const } : {}),
  };
  const variants = env.unionVariants?.(inner);
  if (variants) {
    spec.variants = variants.map((v) => ({
      tag: variantTag(v),
      ...(recordKindOf(v) ? { record: recordKindOf(v) } : {}),
      children: (env.variantFields?.(v) ?? []).map((vf) =>
        formFieldSpec(vf, env, `${path}.${vf.name}`),
      ),
    }));
  }
  switch (kind) {
    case "enum":
    case "enumArray": {
      const name = enumNameOf(inner);
      const values = name ? env.enumValues(name) : undefined;
      if (name && values) {
        spec.enumName = name;
        spec.enumValues = values;
      }
      break;
    }
    case "ref":
    case "optionalRef":
    case "refArray": {
      const target = inner.kind === "id" ? inner.targetName : refTargetOf(inner);
      if (target) spec.picker = pickerFor(target, env);
      break;
    }
    case "valueObject":
    case "optionalValueObject":
    case "objectArray": {
      const group = groupRecordOf(inner.kind === "array" ? peel(inner.element).inner : inner, env);
      if (group) {
        spec.valueObject = group.name;
        spec.record = group.record;
        spec.children = group.fields.map((vf) =>
          formFieldSpec(
            {
              name: vf.name,
              type: vf.type,
              optional: vf.optional,
              default: vf.default,
              ...(vf.writeOnly ? { writeOnly: true as const } : {}),
            },
            env,
            kind === "objectArray" ? vf.name : `${path}.${vf.name}`,
          ),
        );
      }
      break;
    }
    case "scalarArray": {
      const el = inner.kind === "array" ? peel(inner.element).inner : inner;
      const k = el.kind === "primitive" ? scalarKindOf(el.name) : "string";
      spec.elementKind = k === "file" ? "string" : k;
      if (k === "file") spec.files = true;
      break;
    }
    default:
      break;
  }
  const text = typeFormText(
    kind === "scalarArray" && inner.kind === "array" ? inner.element : inner,
  );
  if (
    text &&
    (kind === "int" || kind === "decimal" || kind === "money" || kind === "scalarArray")
  ) {
    spec.text = text;
  }
  spec.zero = zeroOf(spec);
  return spec;
}

/** The parse rule a declared type's form input answers to: its primitive's
 *  text kind (`int`, `long`, `decimal`, `money`), optional wrapper peeled. */
export function typeFormText(t: TypeIR): FormTextKind | undefined {
  const inner = peel(t).inner;
  return inner.kind === "primitive" ? formTextKindOf(inner.name) : undefined;
}

/** The value an untouched field submits (see {@link FormFieldSpec.zero}). */
function zeroOf(f: FormFieldSpec): FormZero {
  if (f.absence === "emptyArray") return [];
  if (f.absence === "null") return null;
  switch (f.kind) {
    case "int":
    case "decimal":
      return f.text === "long" ? "0" : 0;
    case "money":
      return "0";
    case "bool":
      return false;
    case "enum":
      return f.enumValues?.[0] ?? "";
    case "file":
      return null;
    case "valueObject":
      return Object.fromEntries((f.children ?? []).map((c) => [c.name, c.zero]));
    default:
      return "";
  }
}

/** The text an input cell holds for a scalar zero: `""` for an absent value,
 *  the number or flag spelled out (`"0"`, `"false"`), a string as itself.  A
 *  frontend whose form state is text (an all-string record, a text
 *  controller) starts its cell here. */
export function formZeroText(f: FormFieldSpec): string {
  const z = f.zero;
  if (z === null || typeof z === "object") return "";
  return String(z);
}

/** A required input that holds the submit while blank: a file (nothing
 *  uploaded is no value at all) and a reference (no row picked).  Every other
 *  required input submits its value, blank or not, and the server decides.
 *  Every frontend renders this one decision — a request schema that refuses
 *  the blank, a submit guard, a picker validator — and none re-derives it. */
export function formBlankBlocks(f: FormFieldSpec): boolean {
  return f.absence === "required" && (f.kind === "file" || f.kind === "ref");
}

/** A blank a form over a stored record refuses at its input, by the input's
 *  path; `unless` names the record field that must hold no value for it. */
export interface RefusedBlank {
  readonly path: string;
  readonly unless?: FormFieldSpec;
  /** An optional input: only the user's own clear empties it, so it is refused
   *  while nobody touched it. */
  readonly untouched?: true;
}

/** The blanks an operation form refuses, never sending them as `0`, `""` or
 *  `null`: a required number, and every input whose stored value the form could
 *  not show.  The value is not shown when the field is `unseen`, when the record
 *  answers `null` for a required one, and for a member no read answers.  Sent
 *  blank, it would overwrite that value with nobody having seen it.
 *
 *  A path names an input from the form's root; `*` stands for each row of a list,
 *  and an input inside an absent group is no input. */
export function refusedBlanks(fields: readonly FormFieldSpec[]): RefusedBlank[] {
  return fields.flatMap((f) =>
    formInputs(f).flatMap(({ input, path, inRow }): RefusedBlank[] => {
      if (f.unseen === "kept" && input === f) return [];
      if (NUMBERS.has(input.kind) && input.absence === "required") return [{ path }];
      const { prefill } = f;
      const hidden = f.unseen !== undefined || (prefill.from === "record" && input.writeOnly);
      const unless = prefill.from === "record" && prefill.mayBeAbsent ? f : undefined;
      // A row the user added holds the values its inputs opened on.
      if (!hidden && !unless) return [];
      if (inRow && !input.writeOnly) return [];
      return [
        {
          path,
          ...(hidden || !unless ? {} : { unless }),
          ...(input.absence === "null" ? { untouched: true as const } : {}),
        },
      ];
    }),
  );
}

const NUMBERS: ReadonlySet<FormFieldKind> = new Set(["int", "decimal", "money"]);

/** The inputs of `f`: itself, or a group's, or a list's with those of its rows. */
function formInputs(
  f: FormFieldSpec,
  base = "",
  inRow = false,
): { input: FormFieldSpec; path: string; inRow: boolean }[] {
  const path = `${base}${f.path}`;
  const own = { input: f, path, inRow };
  const under = (at: string, row: boolean) =>
    (f.children ?? []).flatMap((c) => formInputs(c, at, row));
  switch (f.kind) {
    case "valueObject":
      return under(base, inRow);
    case "optionalValueObject":
      return [own, ...under(base, inRow)];
    case "objectArray":
      return [own, ...under(`${path}.*.`, true)];
    default:
      return [own];
  }
}

/** Whether a field's single-field rules skip its blank input.  A rule judges a
 *  value: a required field's blank IS a value — its zero, `""` or `0`, the
 *  value the form submits — so its rules run on it; an optional field's blank
 *  is absent (`null`), and absence has no value to judge.  The web request
 *  schemas render this through their absence handling (an optional input's
 *  `""` reads as `null` and `.nullish()` passes it before any refine); the
 *  Angular, Feliz and Flutter rule emitters read it here. */
export function formRulesSkipBlank(f: FormFieldSpec): boolean {
  return f.absence !== "required";
}

/** The lookups a lone declared type needs to classify as a form input: none
 *  resolve, so only its scalar / reference shape and its optionality count. */
const BARE_ENV: FormSpecEnv = {
  enumValues: () => undefined,
  valueObjectFields: () => undefined,
  payloadFields: () => undefined,
  hasDisplay: () => false,
  isPaged: () => false,
};

/** {@link formBlankBlocks} for a schema that renders a declared type rather
 *  than a form field (a request schema's member). */
export function typeBlankBlocks(t: TypeIR): boolean {
  return formBlankBlocks(formFieldSpec({ name: "value", type: t }, BARE_ENV));
}

/** The kind fell back to a text input the type does not fit (see
 *  {@link FormFieldSpec.opaque}).  An unresolved enum stays a plain string. */
function isOpaque(kind: FormFieldKind, inner: TypeIR): boolean {
  if (kind === "string") return inner.kind !== "primitive" && inner.kind !== "enum";
  if (kind !== "scalarArray" || inner.kind !== "array") return false;
  const el = peel(inner.element).inner;
  if (el.kind === "primitive") return scalarKindOf(el.name) === "file";
  return el.kind !== "enum" && el.kind !== "id";
}

function enumNameOf(t: TypeIR): string | undefined {
  if (t.kind === "enum") return t.name;
  if (t.kind === "array") {
    const el = peel(t.element).inner;
    return el.kind === "enum" ? el.name : undefined;
  }
  return undefined;
}

function refTargetOf(t: TypeIR): string | undefined {
  if (t.kind !== "array") return undefined;
  const el = peel(t.element).inner;
  return el.kind === "id" ? el.targetName : undefined;
}

/** The record an operation form prefills from: the aggregate's fields. */
export interface FormRecordOwner {
  readonly name: string;
  readonly fields: readonly {
    readonly name: string;
    readonly type: TypeIR;
    readonly optional?: boolean;
    readonly provenanced?: boolean;
  }[];
  /** The params that change a stored field, whether or not `fields` holds it, and
   *  those of them the request may leave out. */
  readonly stored?: readonly string[];
  readonly kept?: readonly string[];
}

/** An operation as its form renders it: the params the form sends
 *  (`operationFormParams`), with their declared defaults. */
export interface FormOperation {
  readonly name: string;
  readonly formParams: readonly {
    readonly name: string;
    readonly type: TypeIR;
    readonly default?: ExprIR;
  }[];
}

/** An operation form.  A param named and typed like one of the aggregate's
 *  fields prefills from the loaded record, so an update form opens on the
 *  current values and a partial edit keeps every other field.  The form is an
 *  `update` form when every param prefills that way. */
export function operationFormSpec(
  agg: FormRecordOwner,
  op: FormOperation,
  env: FormSpecEnv,
): FormSpec {
  const recordFields = new Map<string, TypeIR>(agg.fields.map((f) => [f.name, f.type]));
  const carriers = new Set(agg.fields.filter((f) => f.provenanced).map((f) => f.name));
  const blanks = new Set(
    agg.fields.filter((f) => f.optional || f.type.kind === "optional").map((f) => f.name),
  );
  const fields = op.formParams.map((p) => {
    const spec = formFieldSpec(p, env, p.name, recordFields);
    if (spec.prefill.from !== "record") {
      if (!agg.stored?.includes(p.name) || spec.default) return spec;
      const kept = agg.kept?.includes(p.name) && spec.kind !== "valueObject";
      return { ...spec, unseen: kept ? ("kept" as const) : ("hidden" as const) };
    }
    return {
      ...spec,
      prefill: {
        ...spec.prefill,
        ...(carriers.has(p.name) ? { carrier: true as const } : {}),
        ...(blanks.has(p.name) && !spec.optional ? { mayBeAbsent: true as const } : {}),
      },
    };
  });
  const fromRecord = fields.filter((f) => f.prefill.from === "record").length;
  return {
    kind: fields.length > 0 && fromRecord === fields.length ? "update" : "operation",
    owner: agg.name,
    operation: op.name,
    fields,
    prefillsFromRecord: fromRecord > 0,
  };
}
