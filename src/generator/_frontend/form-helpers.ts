import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import {
  type AnyTypeScope,
  enumPool,
  findValueObjectInScope,
  heldTypes,
  unionVariantsOf,
} from "../../ir/util/reachable-types.js";
import { lowerFirst, plural } from "../../util/naming.js";
import { type DefaultSeedCtx, renderDefaultSeed } from "./default-seed.js";
import {
  type FormFieldSpec,
  type FormSpec,
  type FormSpecEnv,
  isGroupRecordType,
  payloadTypeName,
  typeFormText,
} from "./form-spec.js";

// ---------------------------------------------------------------------------
// React form helpers — Mantine input rendering on top of `react-hook-form`,
// import-set computation, and default-values generation.  Shared by every
// page-level builder.
//
// Why react-hook-form (not @mantine/form): Mantine's form library types
// `value` and `onChange` against the form generic but lets components like
// `<Select>` paper over typing mismatches with `(value, option)` callbacks
// that don't roundtrip through `getInputProps`.  RHF's `Controller`
// renders any component with `field.value` / `field.onChange` typed off
// the schema directly — no `as never` casts to bridge the mismatch.
// `register("name")` handles plain `<TextInput>`s natively.
//
// Three emission patterns:
//   - register: native HTML inputs that accept `onChange={(e) => …}` —
//     `<TextInput {...register("name")} error={errors.name?.message} />`.
//   - Controller: components whose `onChange` doesn't take a DOM event —
//     `<NumberInput>`, `<Select>`, `<Switch>`.  Wrapped in
//     `<Controller … render={({ field, fieldState }) => …}/>`.  (Datetime
//     fields use a native `<input type="datetime-local">` rather than a
//     pack DateTimePicker; see the `case "datetime"` dispatch below.)
//   - Fieldset: value-object aggregation — emits nested register/Controller
//     calls with dot-paths (`register("price.amount")`).
// ---------------------------------------------------------------------------

/** Resolves a `payload` record's fields; a record type that is a group in a
 *  form but is no value object (the form-spec env's `payloadFields`). */
export type PayloadFieldsOf = FormSpecEnv["payloadFields"];

interface GroupMember {
  readonly name: string;
  readonly type: TypeIR;
  readonly default?: ExprIR;
}

/** What a member's input starts on in a group or a list's row that has just been
 *  added: its declared default, else its blank. */
export function memberSeedTs(
  member: GroupMember,
  ctx: AnyTypeScope,
  payloadFields: PayloadFieldsOf | undefined,
  live: boolean,
): string {
  const seed = live && member.default ? renderDefaultSeed(member.default) : null;
  return seed ?? initialValueTs(member.type, ctx, false, payloadFields, live);
}

/** The fields of the record `t` groups in a form — a value object's, or a
 *  `payload` record's — or `undefined` when `t` is neither. */
function groupFieldsOf(
  t: TypeIR,
  ctx: AnyTypeScope,
  payloadFields: PayloadFieldsOf | undefined,
): readonly GroupMember[] | undefined {
  if (t.kind === "valueobject") return findValueObjectInScope(ctx, t.name)?.fields;
  const payload = payloadTypeName(t);
  return payload === undefined ? undefined : payloadFields?.(payload);
}

/** The aggregate an `X id` field picks from: its name, and whether it serves
 *  a `display` an option label reads. */
export interface PickerTarget {
  readonly name: string;
  readonly display: boolean;
}

/** Whether the given field set requires `Controller` (anything that's
 * not a plain TextInput).  Drives the import line for `react-hook-form`.
 *
 * X id dispatches on the target's display field:
 *  - target with a `display`-marked field → field-input-id-select.hbs
 *    (renders inside a `<Controller>`).
 *  - target without one → field-input-id-text.hbs (plain TextInput via
 *    `register`, no Controller).
 *
 * `aggregatesByName` lets the probe resolve the target so the import
 * surface is precise — no unused `Controller` import when every Id
 * field falls back to the text variant. */
export function needsController(
  fields: { type: TypeIR }[],
  ctx: AnyTypeScope,
  aggregatesByName: ReadonlyMap<string, PickerTarget>,
  payloadFields?: PayloadFieldsOf,
): boolean {
  const probe = (t: TypeIR): boolean => {
    const inner = unwrapOpt(t);
    if (inner.kind === "primitive") {
      return (
        inner.name === "int" ||
        inner.name === "long" ||
        inner.name === "decimal" ||
        inner.name === "money" ||
        inner.name === "bool" ||
        // A `File` field is a non-DOM-event compound value (a FileRef
        // object bound via `field.onChange(fileRef)`), exactly like money —
        // it renders inside a `<Controller>`, so force the RHF import.
        inner.name === "File"
      );
    }
    if (inner.kind === "enum") return true;
    if (inner.kind === "id") {
      const target = aggregatesByName.get(inner.targetName);
      return target?.display === true;
    }
    if (isGroupRecordType(inner)) {
      // An optional group's opt-in is a `<Controller>`.
      if (t.kind === "optional") return true;
      const fields = groupFieldsOf(inner, ctx, payloadFields);
      return !!fields && fields.some((f) => probe(f.type));
    }
    // An object array's ROWS render each sub-field through the same template
    // the field gets at the top level, so a row needs `Controller` exactly when
    // one of its fields would.  `control` itself is forced separately by the
    // `useFieldArray` hook in `prepareFieldsAndImports`.
    if (inner.kind === "array") {
      const el = unwrapOpt(inner.element);
      // A scalar / enum / reference collection is a `<Controller>`-bound
      // collection input (`form-array-input.ts`).
      if (!isGroupRecordType(el)) return true;
      const fields = groupFieldsOf(el, ctx, payloadFields);
      return !!fields && fields.some((f) => probe(f.type));
    }
    return false;
  };
  return fields.some((f) => probe(f.type));
}

/** Collect every aggregate referenced by an `X id` field anywhere in
 * the field set (recursing into value objects and arrays).  Drives
 * `use<X>List()` hook calls + imports in the form component, plus
 * the option-label resolution (each target's `display`-marked field).
 *
 * `pickersOnly` leaves out a target no field reads: a single reference whose
 * target has no `display` renders as a text input, not a picker. */
export function idTargetsInFields<A extends PickerTarget>(
  fields: { type: TypeIR }[],
  ctx: AnyTypeScope,
  aggregatesByName: ReadonlyMap<string, A>,
  payloadFields?: PayloadFieldsOf,
  pickersOnly = true,
): A[] {
  const seen = new Set<string>();
  const out: A[] = [];
  const visit = (t: TypeIR, inArray = false): void => {
    const inner = unwrapOpt(t);
    if (inner.kind === "id") {
      if (seen.has(inner.targetName)) return;
      const agg = aggregatesByName.get(inner.targetName);
      if (pickersOnly && !inArray && !agg?.display) return;
      seen.add(inner.targetName);
      if (agg) out.push(agg);
      return;
    }
    if (isGroupRecordType(inner)) {
      const fields = groupFieldsOf(inner, ctx, payloadFields);
      if (fields) for (const f of fields) visit(f.type);
      return;
    }
    if (inner.kind === "array") visit(inner.element, true);
  };
  for (const f of fields) visit(f.type);
  return out;
}

/** `fields` and what the variants of each union among them hold: the inputs a form
 *  may come to show. */
export const withVariantFields = (
  fields: readonly { type: TypeIR }[],
  ctx: AnyTypeScope,
): { type: TypeIR }[] =>
  fields.flatMap((f) => [
    f,
    ...(unionVariantsOf(f.type, ctx) ? heldTypes(f.type, ctx).map((type) => ({ type })) : []),
  ]);

/** Local-variable name for the `use<X>List()` query inside a form
 * component.  e.g. Product → `__products`. */
export function idTargetHookVar(target: { readonly name: string }): string {
  return `__${lowerFirst(plural(target.name))}`;
}

/**
 * Render a TS object literal with sensible defaults for each field —
 * passed to `useForm({ defaultValues: … })`.  RHF requires every
 * registered field to have a default to avoid uncontrolled-input
 * warnings.
 */
/** An input with nothing chosen.  Typed `never` so it seeds a required field's row
 *  or default; its schema is what refuses it. */
const UNCHOSEN = "undefined!";

export function initialValuesTs(
  fields: { name: string; type: TypeIR; optional: boolean; default?: ExprIR }[],
  ctx: AnyTypeScope,
  seedCtx: DefaultSeedCtx = {},
  /** The seeds of the fields the form computes when it opens (a create form's
   *  `FormPrefill.client` fields), by name: each takes the field's zero, its
   *  value when there is nothing to compute. */
  clientSeeds: ReadonlyMap<string, (zero: string) => string> = new Map(),
  payloadFields?: PayloadFieldsOf,
  live = false,
): string {
  const entries = fields.map((f) => {
    const zero = initialValueTs(f.type, ctx, f.optional, payloadFields, live);
    const atOpen = clientSeeds.get(f.name);
    if (atOpen) return `${f.name}: ${atOpen(zero)}`;
    // A declared default (`field: T = <expr>`) seeds the input when the
    // frontend can evaluate it client-side; otherwise fall back to the
    // type-zero placeholder (RHF still needs a controlled value).
    const seed = f.default ? renderDefaultSeed(f.default, seedCtx) : null;
    return `${f.name}: ${seed ?? zero}`;
  });
  return `{ ${entries.join(", ")} }`;
}

/**
 * The `defaultValues` literal for a form, from its {@link FormSpec}.  With
 * `seedCtx.recordVar` set (the loaded record is in scope where the values are
 * built), a field the spec prefills from the record seeds from it, so an update
 * form opens on the current values; otherwise a field seeds from its declared
 * default when the client can evaluate it, else its kind's zero.
 */
export function formSeedTs(
  spec: FormSpec,
  ctx: AnyTypeScope,
  seedCtx: DefaultSeedCtx,
  payloadFields?: PayloadFieldsOf,
  /** The reference frontend: an input nobody touched holds no value the user did not see. */
  live = false,
  /** The fields the form's call gives, read off its `given` prop. */
  given: ReadonlySet<string> = new Set(),
  /** The condition a masked field is shown under; hidden, it holds no value. */
  shownWhen: ReadonlyMap<string, string> = new Map(),
): string {
  const entries = spec.fields.map((f) => {
    if (given.has(f.name)) {
      const own = { ...f, prefill: { from: "zero" as const } };
      return `${f.name}: ${recordSeedTs(own, "given", ctx, payloadFields, seedCtx.instants, live)}`;
    }
    const fromRecord =
      seedCtx.recordVar !== undefined && f.prefill.from === "record"
        ? recordSeedTs(f, seedCtx.recordVar, ctx, payloadFields, seedCtx.instants, live)
        : null;
    const seed = fromRecord ?? (f.default ? renderDefaultSeed(f.default, seedCtx) : null);
    const zero = (): string =>
      zeroSeedTs(f, live) ??
      (parsedTextBlank(f) ? '""' : initialValueTs(f.type, ctx, false, payloadFields, live));
    const shown = shownWhen.get(f.name);
    if (shown !== undefined) return `${f.name}: ${shown} ? ${seed ?? zero()} : undefined`;
    if (live && f.prefill.from === "record") {
      if (seedCtx.recordVar !== undefined && f.prefill.mayBeAbsent)
        return `${f.name}: ${unanswered(seedCtx.recordVar, f)} ? ${unseenTs(f)} : ${fromRecord}`;
    }
    if (live && f.unseen) return `${f.name}: ${unseenTs(f)}`;
    return `${f.name}: ${seed ?? zero()}`;
  });
  return `{ ${entries.join(", ")} }`;
}

/** The condition under which `record` answers no value for `f`. */
export function unanswered(record: string, f: FormFieldSpec): string {
  const carried = f.prefill.from === "record" && f.prefill.carrier === true;
  return `${record}.${f.name}${carried ? "?.value" : ""} == null`;
}

/** The seed of a field whose stored value the form cannot show: no
 *  value at all, in each input of a group. */
function unseenTs(f: FormFieldSpec): string {
  if (f.kind !== "valueObject" || f.optional) return "undefined";
  const members = (f.children ?? []).map((c) => `${c.name}: ${unseenTs(c)}`);
  return `{ ${members.join(", ")} }`;
}

/** The kinds whose form value is the wire zero itself. */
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

/** A required scalar's seed, read off its {@link FormFieldSpec.zero}.  An
 *  optional field's input starts on its kind's empty input instead (the request
 *  schema reads it as `null`), so it falls back to {@link initialValueTs}. */
function zeroSeedTs(f: FormFieldSpec, live: boolean): string | undefined {
  if (f.absence !== "required" || f.opaque || !ZERO_SEEDED.has(f.kind)) return undefined;
  if (live && f.kind === "enum") return UNCHOSEN;
  // A money input holds its text, so its zero is the text `"0"`.
  return JSON.stringify(f.zero);
}

/** An optional parsed-text field (a number or money) starts blank: its input
 *  holds text, and the request schema reads a blank as `null` (P-UI-6). */
function parsedTextBlank(f: FormFieldSpec): boolean {
  return f.absence === "null" && f.text !== undefined && f.kind !== "scalarArray";
}

/** A record-prefilled field's seed.  The response carries the wire value, which
 *  is the form value for every kind but `datetime`: its ISO instant is cut to
 *  the `datetime-local` input's `YYYY-MM-DDTHH:mm`, unless the control takes
 *  the instant (`instants`): the cut would drop the seconds of a value the user
 *  never touched.  An absent optional value
 *  seeds the kind's empty input — `""` for the text-like kinds (the request
 *  schema reads an empty optional input as `null`), the zero otherwise. */
function recordSeedTs(
  f: FormFieldSpec,
  recordVar: string,
  ctx: AnyTypeScope,
  payloadFields?: PayloadFieldsOf,
  instants = false,
  /** An unset `bool?`, list or `json?` stays unset: the reference frontend. */
  keepsUnset = false,
): string {
  const carried = f.prefill.from === "record" && f.prefill.carrier === true;
  // An absent optional value has no carrier either.
  const carrier = carried ? (keepsUnset && f.optional ? "?.value" : ".value") : "";
  const read = `${recordVar}.${f.name}${carrier}`;
  const textLike =
    parsedTextBlank(f) ||
    f.kind === "string" ||
    f.kind === "date" ||
    f.kind === "datetime" ||
    f.kind === "enum" ||
    f.kind === "ref" ||
    f.kind === "optionalRef";
  if (f.kind === "datetime" && !instants) {
    return f.optional ? `${read}?.slice(0, 16) ?? ""` : `${read}.slice(0, 16)`;
  }
  // A collection or an object is copied: the record is the read cache's value,
  // which the form must neither mutate nor be refused by (a reactive form's
  // add-row pushes onto the array it was seeded with).
  if (keepsUnset && f.optional) {
    if (f.json) return `${read} ?? null`;
    if (f.kind === "objectArray") return `${read}?.map((__r) => ({ ...__r })) ?? null`;
    if (f.kind === "scalarArray" || f.kind === "enumArray" || f.kind === "refArray") {
      return `${read} ? [...${read}] : null`;
    }
  }
  const rows = f.optional ? `(${read} ?? [])` : read;
  if (f.kind === "objectArray") return `${rows}.map((__r) => ({ ...__r }))`;
  if (f.kind === "scalarArray" || f.kind === "enumArray" || f.kind === "refArray") {
    return `[...${rows}]`;
  }
  if (f.kind === "valueObject") return f.optional ? `{ ...(${read} ?? {}) }` : `{ ...${read} }`;
  if (f.kind === "optionalValueObject") return `${read} ? { ...${read} } : null`;
  if (!f.optional) return read;
  if (textLike) return `${read} ?? ""`;
  if (keepsUnset && f.kind === "bool") return `${read} ?? null`;
  return `${read} ?? ${initialValueTs(f.type, ctx, false, payloadFields)}`;
}

/** The primitives whose blank input has no text to stand for "absent". */
const NULL_BLANKS: ReadonlySet<string> = new Set(["bool", "json"]);

export function initialValueTs(
  t: TypeIR,
  ctx: AnyTypeScope,
  optional: boolean,
  payloadFields?: PayloadFieldsOf,
  /** The reference frontend: an input nobody touched submits no value of its own. */
  live = false,
): string {
  const inner = unwrapOpt(t);
  const absent = optional || t !== inner;
  // A union starts with no variant chosen.
  if (live && unionVariantsOf(inner, ctx)) return absent ? "null" : UNCHOSEN;
  // An optional value object starts absent: its form group is opt-in
  // (`form-optional-group.ts`), and a zero object would fail its invariants.
  if (absent && (inner.kind === "valueobject" || groupFieldsOf(inner, ctx, payloadFields))) {
    return "null";
  }
  // An optional number or money input starts blank: it holds text, and its
  // request schema reads the blank as `null` (P-UI-6).
  if (absent && typeFormText(t) !== undefined) {
    return `""`;
  }
  if (optional && inner.kind === "primitive") {
    return "null";
  }
  if (live && absent && inner.kind === "primitive" && NULL_BLANKS.has(inner.name)) return "null";
  if (inner.kind === "primitive") {
    switch (inner.name) {
      case "int":
      case "decimal":
        return "0";
      case "long":
      case "money":
        // A money or `long` input holds its text (the request schema parses it).
        return `"0"`;
      case "bool":
        return "false";
      case "date":
      case "datetime":
        return `""`;
      case "File":
        // No file uploaded yet is a valid initial state — seed `null`,
        // not a zero FileRef object.  The form's request schema types a
        // File field as the FileRef object; a `.nullish()` (optional)
        // File field accepts the null default cleanly.  A REQUIRED file on
        // the reference frontend starts `undefined`: a value object's and a
        // workflow request's File schema refuse `null`, and the submit is
        // held while nothing is uploaded (`formBlankBlocks`).
        return live && t === inner ? "undefined" : "null";
      default:
        return `""`;
    }
  }
  if (inner.kind === "id") return `""`;
  if (inner.kind === "enum") {
    const en = enumPool(ctx).find((e) => e.name === inner.name);
    // Nothing chosen: the request schema refuses it on a required field and reads
    // the blank of an optional one as `null`, so an untouched form never submits
    // a value nobody picked.
    if (live) return absent ? `""` : UNCHOSEN;
    return en ? JSON.stringify(en.values[0]) : `""`;
  }
  if (isGroupRecordType(inner)) {
    const fields = groupFieldsOf(inner, ctx, payloadFields);
    if (!fields) return inner.kind === "entity" ? `""` : "{}";
    const inner2 = fields
      .map((vf) => `${vf.name}: ${memberSeedTs(vf, ctx, payloadFields, live)}`)
      .join(", ");
    return `{ ${inner2} }`;
  }
  if (inner.kind === "array") return "[]";
  return `""`;
}

// ---------------------------------------------------------------------------
// Type helpers — used by every page-level builder, lives here so the
// form-input subsystem owns its own utilities.
// ---------------------------------------------------------------------------

export function unwrapOpt(t: TypeIR): TypeIR {
  return t.kind === "optional" ? t.inner : t;
}

export function isPrimitiveLike(t: TypeIR): boolean {
  const inner = unwrapOpt(t);
  return inner.kind === "primitive" || inner.kind === "id" || inner.kind === "enum";
}
