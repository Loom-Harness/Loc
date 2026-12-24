// Flutter FORM projector — the Track B whole-primitive form overrides
// (`CreateForm` / `OperationForm` / `DestroyForm`).  The Dart analogue of
// Feliz's `wire.ts` form projection, but SELF-CONTAINED: instead of threading
// a Model/Msg/update/Api quadruple through the page shell, each form becomes a
// stand-alone `StatefulWidget` (its own `TextEditingController`s + a
// `GlobalKey<FormState>`) that POSTs/DELETEs over `package:http` and pops the
// route on success.  The view seam (`flutter-target.ts`) only names the widget
// (`CreateProductForm()` / `DiscountProductForm(id: id)` / `DeleteProductForm(id:
// id)`); this module emits the widget CLASS the reference resolves to, into one
// shared `lib/forms.dart`.
//
// Field introspection reuses the framework-neutral create-input contract
// (`createRequestFields`, the declared create command record) and the op's declared params.
// Every field is classified ONCE by the shared form model
// (`_frontend/form-spec.ts`: kind, optionality, enum values, picker, element
// kind, value-object children) and rendered here through
// `FLUTTER_FORM_FIELD_ARMS`; this module never reads the field's `TypeIR`:
//   - string                      → `TextFormField`
//   - int / decimal / money       → `TextFormField` (numeric keyboard); money
//                                   submits the TEXT, never a parsed double
//   - bool                        → `SwitchListTile`
//   - enum                        → `DropdownButtonFormField`
//   - date / datetime             → a `showDatePicker` field
//   - file                        → pick → `POST /files` → the `FileRef` map
//   - value object                → flattened into its sub-fields; an optional
//                                   one is an opt-in group behind a switch
//   - ref                         → a runtime-loaded dropdown when the target
//                                   declares `derived display`, else a raw id
//                                   `TextFormField`
//   - scalar / enum / ref arrays  → repeatable rows / a checkbox per row / a
//                                   dropdown per row / a multi-select
//   - value-object array          → a row of cells per element
// A field with no Flutter form (an opaque field, a date element array, a
// value-object array with a cell that has no flat input) is dropped LOUDLY:
// a `// TODO(flutter form-field): …` marker on the widget class
// (`FlutterFormSpec.dropped`), counted by the parity lint and by the form-spec
// census.

import type { FormTextKind } from "../../ir/plan/form-text.js";
import type { WireInvariant } from "../../ir/plan/wire-invariants.js";
import { PAGED_MAX_PAGE_SIZE } from "../../ir/stdlib/generics.js";
import type { ExprIR, InvariantIR, TypeIR, UiIR } from "../../ir/types/loom-ir.js";
import { enumPool, type ScopeField, valueObjectPool } from "../../ir/util/reachable-types.js";
import { walkExprChildren } from "../../ir/util/walk.js";
import { lines } from "../../util/code-builder.js";
import { modelTextEntry } from "../../util/model-text-key.js";
import { humanize, lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { clientPrefillSource } from "../_frontend/client-prefill.js";
import {
  clientPrefilled,
  type FormFieldArms,
  type FormFieldSpec,
  type FormRecordOwner,
  type FormScalarKind,
  type FormSpecEnv,
  formBlankBlocks,
  formFieldSpec,
  formRulesSkipBlank,
  formZeroText,
  operationFormSpec,
  renderFormField,
} from "../_frontend/form-spec.js";
import {
  FALLBACK_PROBLEM_CODE,
  FORM_ERROR_TESTID_SUFFIX,
  REFUSAL_TOAST_TESTID,
  STATUS_PROBLEM_CODE,
  UNREACHABLE_CHROME,
} from "../_frontend/submit-failure.js";
import { sourceText } from "../_i18n/source-text.js";
import { chromeKey, chromeMessage, sentenceChromeName } from "../_walker/i18n-chrome.js";
import {
  type FormInputModelText,
  formInputModelText,
  opDefaultText,
  paramLabelOwner,
  workflowRunEntry,
} from "../_walker/model-text-sites.js";
import { STANDARD_AGG_OPS } from "../_walker/walker-core.js";
import type {
  WalkerAggregate,
  WalkerHome,
  WalkerModel,
  WalkerOperation,
  WalkerWorkflow,
} from "../_walker/walker-model.js";
import { flutterHttpImport } from "./api-client.js";
import {
  type FlutterFieldRule,
  flutterValidatorMap,
  ruleGuards,
  validatorMessage,
} from "./form-validators.js";
import { dartStringLit } from "./i18n.js";
// ---------------------------------------------------------------------------
// Widget-name helpers — the ONE place the view seam and the class emitter agree
// on the generated widget class name.  A collision here (seam emits `X`, emitter
// emits `Y`) would be an unresolved-reference compile error, never silent.
// ---------------------------------------------------------------------------

/** `Product` → `CreateProductForm` (the create-form widget class). */
export function createFormWidgetName(aggregate: string): string {
  return `Create${upperFirst(aggregate)}Form`;
}

/** `Product` + `discount` → `DiscountProductForm` (the op-form widget class). */
export function operationFormWidgetName(aggregate: string, op: string): string {
  return `${upperFirst(op)}${upperFirst(aggregate)}Form`;
}

/** `Product` → `DeleteProductForm` (the destroy-form widget class). */
export function destroyFormWidgetName(aggregate: string): string {
  return `Delete${upperFirst(aggregate)}Form`;
}

/** `placeOrder` → `PlaceOrderWorkflowForm` (the workflow-run-form widget class). */
export function workflowFormWidgetName(workflow: string): string {
  return `${upperFirst(workflow)}WorkflowForm`;
}

// ---------------------------------------------------------------------------
// Field preparation
// ---------------------------------------------------------------------------

/** The Flutter input widget a form field renders as — read off the field's
 *  `FormFieldSpec` (`flatInputKind`).  The form widget keeps text/number values in
 *  `TextEditingController`s and bool/enum/datetime in plain state fields. */
export type FlutterInputKind =
  | "text"
  | "number-int"
  | "number-double"
  | "bool"
  | "enum"
  | "datetime"
  | "file"
  | "fk-select"
  | "fk-multi"
  | "scalar-array"
  | "bool-array"
  | "enum-array"
  | "object-array";

/** One prepared form field — a scalar input the widget renders + submits. */
export interface FlutterFormField {
  /** Base field name (the aggregate/param field, or `<field><Sub>` for a
   *  flattened value-object sub-field) — drives the Dart state identifier. */
  wireName: string;
  /** JSON key this field encodes to — its own name, or the VO sub-field name
   *  (`amount`) inside its `objectKey` group. */
  jsonKey: string;
  /** Human label shown on the input's `InputDecoration.labelText`. */
  label: string;
  /** The label as a Dart EXPRESSION — a `t('<identity key>', '<default>')` call
   *  — when the ui is translatable and the input names a model fact; absent ⇒
   *  the literal {@link label}. */
  labelExpr?: string;
  /** For an enum input: each value's option label as a Dart expression. */
  optionExprs?: Readonly<Record<string, string>>;
  /** The widget kind derived from the type. */
  kind: FlutterInputKind;
  /** Whether the field is required (non-optional): a blank input still
   *  submits a value — `""`, `0`, `"0"` — never `null`. */
  required: boolean;
  /** Whether a blank input holds the submit: a required file or reference
   *  (`formBlankBlocks`). */
  blocksBlank?: true;
  /** The field's zero as input text (`formZeroText`): what a text-backed input
   *  and an enum start on. */
  zeroText?: string;
  /** The field's rules skip its blank input (`formRulesSkipBlank`): an optional
   *  field, whose blank is absent.  Otherwise its rules run on the blank. */
  rulesSkipBlank?: true;
  /** For an `enum` field, the allowed values (rendered as dropdown items). */
  enumValues?: string[];
  /** `money` — the input is still a numeric `TextFormField`, but the SUBMIT
   *  value is the fixed-scale decimal STRING the wire carries
   *  (`money-scale.ts`, RS-12), not a bare JSON number the backend's
   *  `z.string()` request schema rejects. */
  money?: boolean;
  /** The parse rule a number or money input's text answers to
   *  (`src/ir/plan/form-text.ts`): its validator asks `FormText.refusal`, its
   *  submit value is `FormText.wire`. */
  textKind?: FormTextKind;
  /** A calendar `date` — the same date picker a `datetime` renders, but the
   *  SUBMIT value is the picked day's `YYYY-MM-DD` (the wire form), never an
   *  instant a zone could move. */
  dateOnly?: boolean;
  /** When flattened OUT of value objects, the chain of JSON object keys it
   *  nests under, outermost first — `["cost"]` for a `cost: Money` expanded to
   *  `costAmount`/`costCurrency`, `["addr", "geo"]` for a `Geo` nested inside an
   *  `Addr`.  A PATH, not a single key: VO flattening is recursive, so the
   *  request body has to rebuild the same depth (`bodyAssembly`). */
  objectPath?: readonly string[];
  /** The opt-in groups (`optionalValueObject` fields) this leaf sits under,
   *  outermost first.  A group's leaves render and submit only while its
   *  presence switch is on; while off the value object submits `null`. */
  presence?: readonly FlutterPresenceGroup[];
  /** The field seeds from the loaded record (`widget.record`) in `initState` —
   *  its top-level operation param is named and typed like an aggregate field
   *  (`operationFormSpec` → `prefill.from === "record"`).  A flattened
   *  value-object leaf reads through its `objectPath`. */
  fromRecord?: true;
  /** A create-form input the form computes when it opens (`FormPrefill.client`,
   *  D-FORM-PREFILL): `clock` seeds `now()` in `initState`; `session` seeds the
   *  value the hosting page passes in as {@link prefillParam} (the page binds
   *  the session's `currentUser` and renders the claim read). */
  clientPrefill?: "clock" | "session";
  /** The record field is `provenanced`: its value is the wire carrier's
   *  `value`. */
  recordCarrier?: true;
  /** Client-side rules derived from the aggregate's (or operation's)
   *  wire-translatable `invariant`s — M-T1.16 / ledger row
   *  `M-T1.16-invariant-validation-feliz-flutter`.  Empty/absent ⇒ the emitted
   *  `validator:` is byte-identical to the emptiness-and-parseability-only
   *  form.  Only TOP-LEVEL fields carry these: an invariant names an
   *  aggregate/operation field, never a value-object sub-field flattened out
   *  of one (`addrGeoLat`), whose rules live on the value object's own
   *  invariants and are enforced server-side. */
  rules?: FlutterFieldRule[];
  /** True in an i18n app: the field's validator messages are
   *  `t('<catalog code>', '<english>')` calls, evaluated when the validator
   *  runs, instead of English literals. */
  translateMessages?: boolean;
  /** For an `fk-select` field, the snake-plural collection path (`categories`)
   *  its option list loads from (`GET /<collection>`); the option label is the
   *  target's derived `display` field (falling back to the row's `id`). */
  fkCollection?: string;
  /** For a `scalar-array` field, the scalar kind of each element — drives the
   *  per-row keyboard + parse (a `string[]` submits the raw list; a numeric array
   *  parses each row). */
  elementKind?: "text" | "number-int" | "number-double";
  /** `money[]` — the elements submit as fixed-scale decimal strings. */
  elementMoney?: boolean;
  /** The parse rule of a numeric list's elements. */
  elementTextKind?: FormTextKind;
  /** For an `object-array` field (`items: LineItem[]`), the value object's
   *  scalar sub-fields in order — each row is a group of cells, one per
   *  sub-field, and submits a `{sub: value, …}` map per row.  The cell kinds
   *  are the flat scalar ones: text/number cells are `TextFormField`s over a
   *  per-cell `TextEditingController`, and bool / enum / datetime cells hold
   *  their VALUE in the row slot directly (see `objectRowCell`). */
  elementName?: string;
  objectFields?: {
    jsonKey: string;
    label: string;
    /** {@link FlutterFormField.labelExpr}, for this cell. */
    labelExpr?: string;
    /** {@link FlutterFormField.optionExprs}, for this cell. */
    optionExprs?: Readonly<Record<string, string>>;
    kind: "text" | "number-int" | "number-double" | "bool" | "enum" | "datetime" | "fk-select";
    /** For an `fk-select` cell, the collection its option list loads from
     *  (see {@link FlutterFormField.fkCollection}). */
    fkCollection?: string;
    /** `money` sub-field — submits as a fixed-scale decimal string. */
    money?: boolean;
    /** {@link FlutterFormField.textKind}, for this cell. */
    textKind?: FormTextKind;
    /** `date` sub-field — submits the picked day's `YYYY-MM-DD`. */
    dateOnly?: boolean;
    /** For an `enum` cell, the allowed values (the dropdown's items). */
    enumValues?: string[];
    /** Whether the sub-field is required: a blank cell submits its zero. */
    required?: boolean;
    /** The sub-field's zero as input text: what a new row's cell starts on. */
    zeroText?: string;
  }[];
}

/** A fully prepared form → everything `renderFormWidget` needs. */
export interface FlutterFormSpec {
  /** The generated widget class name (matches the view seam's reference). */
  widgetName: string;
  kind: "create" | "operation" | "destroy";
  /** The aggregate operated on (`Product`). */
  aggregate: string;
  /** A workflow run may write any aggregate, so its success drops every cached
   *  read rather than one aggregate's. */
  invalidatesAllReads?: boolean;
  /** A workflow run whose start route answers with the created record's id:
   *  the route segment of that record, which the form opens on success. */
  resultSegment?: string;
  /** Whether the widget takes a `required String id` ctor arg (op / destroy). */
  needsId: boolean;
  /** Fully-built request path (a Dart string-literal body, e.g. `/products` or
   *  `/products/${widget.id}/discount`). */
  pathExpr: string;
  /** The test id namespace of the form (`products-new`); its refusal message
   *  carries `<testid>-error` as its semantics identifier. */
  testid: string;
  /** The submit button's label (`Create Product` / `Discount` / `Delete
   *  Product`). */
  submitLabel: string;
  /** {@link submitLabel} as a Dart expression (`t('<identity key>', …)`) when
   *  the ui is translatable; absent ⇒ the literal. */
  submitExpr?: string;
  /** The prepared input fields (empty for a destroy form). */
  fields: FlutterFormField[];
  /** LOUD form-field drop markers (M-A).  One `// TODO(flutter form-field): …`
   *  comment line per input `prepareFields` could not render (nested-VO
   *  sub-field, mixed value-object array, enum/bool/datetime/id element array,
   *  unresolved value-object field).  Emitted into the widget class so the drop
   *  is visible in the generated Dart AND counted by the parity lint's
   *  `TODO_LINE` regex, rather than silent.  Empty for a fully rendered
   *  form. */
  dropped: string[];
  /** Whether this form styles its submit as a destructive (error-coloured)
   *  action (destroy forms). */
  destructive: boolean;
  /** Whether the submit sends the optimistic-concurrency `If-Match`
   *  precondition (`sendsIfMatchPrecondition` — a `versioned` aggregate's
   *  `update`).  The widget then takes an optional `expectedVersion` — the
   *  version of the record the call site has loaded — and quotes it into the
   *  header.  Left null (no loaded record at the call site) it sends no header,
   *  exactly like the JS clients' `ifMatch(undefined)`.  Optional so every
   *  other spec stays byte-identical. */
  ifMatch?: boolean;
  /** A `when`-gated operation's `can_<op>` probe provider (declared in
   *  `gates.dart`, see {@link renderGatesFile}).  The widget takes a `blocked`
   *  flag that disables its submit; the call site watches the provider.
   *  Absent for an ungated op: the widget is byte-identical. */
  gateProbe?: { provider: string };
  /** The widget takes an optional `record` (the loaded record's wire map) and
   *  seeds every {@link FlutterFormField.fromRecord} input from it, so an update
   *  form opens on the current values.  Absent for a form with no
   *  record-prefilled param: the widget is byte-identical. */
  takesRecord?: true;
}

/** One opt-in value-object group: the Dart state id of its presence flag, the
 *  JSON key path of the value object, and its switch label. */
interface FlutterPresenceGroup {
  /** The wire name (nest-qualified) the `_<id>Present` flag derives from. */
  id: string;
  path: readonly string[];
  label: string;
}

/** Whether an operation's form opens on a loaded record: some param is named
 *  and typed like an aggregate field (`operationFormSpec`).  Independent of the
 *  context the widget is built in, so the widget declaration and the call site
 *  that passes the record always agree. */
export function opFormTakesRecord(agg: FormRecordOwner, op: WalkerOperation): boolean {
  return operationFormSpec(
    agg,
    op,
    flutterSpecEnv(new Map(), new Map(), () => false),
  ).prefillsFromRecord;
}

/** The Riverpod provider of a `when`-gated op's `can_<op>` probe
 *  (`Task` + `complete` → `canCompleteTaskProvider`). */
export function canProbeProviderName(aggregate: string, op: string): string {
  return `can${upperFirst(op)}${upperFirst(aggregate)}Provider`;
}

/** Build one LOUD form-field drop marker (M-A) — a Dart line comment shaped so
 *  the parity lint's `TODO_LINE` regex (`/\/\/\s*(TODO\(flutter[^)]*\):[^\n]*)/`)
 *  counts it.  The paren group stays colon-free (`flutter form-field`); the colon
 *  comes right after it, and the human reason follows.  Naming the owning
 *  follow-up mission (M-B) keeps the deferral a reviewed decision, not a silent
 *  gap. */
function droppedMarker(field: string, reason: string): string {
  return `// TODO(flutter form-field): ${field} — ${reason} dropped (deferred, M-B)`;
}

/** The picked `DateTime?` in its wire form: a `datetime` as the ISO instant, a
 *  `date` as the calendar day the picker chose (the picker returns that day at
 *  local midnight, so its first ten ISO characters ARE the day). */
function pickedWire(expr: string, dateOnly: boolean | undefined): string {
  return dateOnly ? `${expr}?.toIso8601String().substring(0, 10)` : `${expr}?.toIso8601String()`;
}

/** The flat input a scalar field kind renders as, or `undefined` when the kind
 *  has no flat input (a value object, an array, or an opaque field).  Read off
 *  the shared form model: the kind, the resolved enum values and the picker are
 *  `FormFieldSpec` facts, never re-derived from the type here. */
function flatInputKind(f: FormFieldSpec): FlutterInputKind | undefined {
  if (f.opaque) return undefined;
  switch (f.kind) {
    case "string":
      return "text";
    case "int":
      return "number-int";
    case "decimal":
    case "money":
      return "number-double";
    case "bool":
      return "bool";
    // A calendar date rides the same picker; `dateOnly` changes what it submits.
    case "date":
    case "datetime":
      return "datetime";
    // A `File` field is the fixed `FileRef` wire object — it renders the same
    // pick → multipart `POST /files` → `FileRef` write-back the `FileUpload`
    // page primitive ships, and submits the `FileRef` map, not a string.
    case "file":
      return "file";
    case "enum":
      return f.enumValues ? "enum" : "text";
    // A reference whose target declares `derived display` is a runtime-loaded
    // dropdown labelled by it; without one the picker is a raw id text field.
    case "ref":
    case "optionalRef":
      return f.picker?.hasDisplay ? "fk-select" : "text";
    default:
      return undefined;
  }
}

/** The per-row input a `scalarArray` element kind renders as. */
function elementInputKind(k: FormScalarKind | undefined): "text" | "number-int" | "number-double" {
  return k === "int" ? "number-int" : k === "decimal" || k === "money" ? "number-double" : "text";
}

/** Build one flat `FlutterFormField`. */
function buildField(
  f: FormFieldSpec,
  wireName: string,
  kind: FlutterInputKind,
  objectPath?: readonly string[],
): FlutterFormField {
  return {
    wireName,
    jsonKey: f.name,
    // A nested sub-field is labelled by its whole path (`addr geo lat`), so two
    // sub-fields with the same leaf name in sibling value objects stay tellable
    // apart on the form.
    label:
      objectPath && objectPath.length > 0 ? [...objectPath, f.name].join(" ") : humanize(wireName),
    kind,
    required: !f.optional,
    blocksBlank: formBlankBlocks(f) || undefined,
    zeroText: formZeroText(f) || undefined,
    rulesSkipBlank: formRulesSkipBlank(f) || undefined,
    enumValues: kind === "enum" && f.enumValues ? [...f.enumValues] : undefined,
    money: f.kind === "money" || undefined,
    textKind: f.text,
    dateOnly: f.kind === "date" || undefined,
    ...(clientPrefilled(f) ? { clientPrefill: clientPrefillSource(f.prefill.expr) } : {}),
    objectPath,
    fkCollection: kind === "fk-select" && f.picker ? routeSegmentFor(f.picker.target) : undefined,
  };
}

/** Prepare the form fields from a `{name, type, optional?}` input list.  A
 *  value-object field is FLATTENED into one field per scalar sub-field
 *  (`cost: Money` → `costAmount` / `costCurrency`); a scalar renders directly.
 *  An input with no Flutter form is dropped — loudly: each drop pushes a
 *  `// TODO(flutter form-field): …` marker alongside the rendered fields, so
 *  the omission is visible in the Dart and caught by the parity lint. */
function prepareFields(
  inputs: readonly { name: string; type: TypeIR; optional?: boolean; createInput?: boolean }[],
  enumsByName: ReadonlyMap<string, readonly string[]>,
  vosByName: ReadonlyMap<string, readonly ScopeField[]>,
  hasDisplay: (aggregate: string) => boolean,
  payloadFields: FormSpecEnv["payloadFields"] = () => undefined,
): { fields: FlutterFormField[]; dropped: string[] } {
  const env = flutterSpecEnv(enumsByName, vosByName, hasDisplay, payloadFields);
  return prepareSpecs(
    inputs.map((f) => formFieldSpec(f, env, f.name)),
    { path: [], prefix: "", label: "" },
  );
}

/** The create request of `aggName`, as its form's fields: a default the server
 *  would fill is computed when the form opens (`FieldInput.createInput`). */
function createInputsOf(aggName: string, model: WalkerModel) {
  const bc = model.homeOfAggregate(aggName);
  const inputs = bc ? model.createRequestFields(bc, { name: aggName }) : [];
  return inputs.map((f) => ({ ...f, createInput: true as const }));
}

/** The create-form inputs `aggName`'s hosting page seeds from the session
 *  (`clientPrefill: "session"`): the widget parameter each value arrives
 *  through and the declared default the page renders against its bound
 *  `currentUser`.  Read off the same form fields the widget renders. */
export function flutterCreateFormSessionPrefills(
  aggName: string,
  model: WalkerModel,
): { param: string; expr: ExprIR }[] {
  const bc = model.homeOfAggregate(aggName);
  const inputs = createInputsOf(aggName, model);
  const { fields } = prepareFields(inputs, enumsFromBc(bc), vosFromBc(bc), displayIn(model));
  return fields.flatMap((f) => {
    const expr = inputs.find((i) => i.name === f.jsonKey)?.default;
    return f.clientPrefill === "session" && !f.objectPath && expr
      ? [{ param: prefillParam(f), expr }]
      : [];
  });
}

/** The widget parameter a session-prefilled input's value arrives through. */
function prefillParam(f: FlutterFormField): string {
  return `${lowerFirst(f.wireName)}Prefill`;
}

/** The `initState` statements seeding the inputs a create form computes when
 *  it opens: `now()` from the clock, a session value from its widget
 *  parameter when the page passed one (no session: the input keeps its zero). */
function clientPrefillSeeds(fields: readonly FlutterFormField[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (!f.clientPrefill || f.objectPath) continue;
    const st = stateId(f.wireName);
    if (f.clientPrefill === "clock") {
      if (f.kind === "datetime") out.push(`    ${st} = DateTime.now();`);
      else if (isTextBacked(f))
        out.push(`    ${ctrlId(f.wireName)}.text = DateTime.now().toIso8601String();`);
      continue;
    }
    const v = `widget.${prefillParam(f)}`;
    switch (f.kind) {
      case "text":
      case "number-int":
      case "number-double":
        out.push(`    if (${v} != null) ${ctrlId(f.wireName)}.text = '\${${v}}';`);
        break;
      case "bool":
        out.push(`    if (${v} != null) ${st} = ${v} == true;`);
        break;
      case "enum":
      case "fk-select":
        out.push(`    if (${v} != null) ${st} = '\${${v}}';`);
        break;
      case "datetime":
        out.push(`    if (${v} != null) ${st} = DateTime.tryParse('\${${v}}');`);
        break;
      default:
        break;
    }
  }
  return out;
}

/** Render a list of field specs one value-object level deep.  `nest` is the
 *  value-object keys walked into so far (outermost first), the Dart identifier
 *  prefix built from them, and the dotted source path a drop marker names. */
function prepareSpecs(
  specs: readonly FormFieldSpec[],
  nest: FlutterNest,
): { fields: FlutterFormField[]; dropped: string[] } {
  const out: FlutterFormField[] = [];
  const dropped: string[] = [];
  for (const f of specs) {
    // Names are NEST-QUALIFIED: the Dart identifier prefixes the walked VO keys
    // (`addrGeoLat`), the drop marker uses the dotted source path (`addr.geo`),
    // and `objectPath` carries the keys so the request body re-nests.
    const r = renderFormField(f, FLUTTER_FORM_FIELD_ARMS, {
      wireName: nest.prefix ? `${nest.prefix}${upperFirst(f.name)}` : f.name,
      markerName: nest.label ? `${nest.label}.${f.name}` : f.name,
      objectPath: nest.path.length > 0 ? nest.path : undefined,
      nest,
    });
    out.push(...r.fields);
    dropped.push(...r.dropped);
  }
  return { fields: out, dropped };
}

/** The lookup env `formFieldSpec` classifies against, rebuilt from the maps the
 *  form projection already carries (it holds no bounded context). */
function flutterSpecEnv(
  enumsByName: ReadonlyMap<string, readonly string[]>,
  vosByName: ReadonlyMap<string, readonly ScopeField[]>,
  hasDisplay: (aggregate: string) => boolean,
  payloadFields: FormSpecEnv["payloadFields"] = () => undefined,
): FormSpecEnv {
  return {
    enumValues: (name) => enumsByName.get(name),
    valueObjectFields: (name) => vosByName.get(name),
    // Only a workflow form resolves payload records (its parameters may be
    // payload-typed); every other form classifies a payload-typed field as a
    // text input.
    payloadFields,
    hasDisplay,
    isPaged: () => false,
  };
}

/** Whether the model's aggregate `name` declares `derived display` (its
 *  reference picker then labels its options). */
function displayIn(model: WalkerModel): (aggregate: string) => boolean {
  return (aggregate) => model.aggregates.get(aggregate)?.agg.display === true;
}

interface FlutterNest {
  path: readonly string[];
  prefix: string;
  label: string;
}

interface FlutterArmCtx {
  wireName: string;
  markerName: string;
  objectPath: readonly string[] | undefined;
  nest: FlutterNest;
}

interface FlutterPrepared {
  fields: FlutterFormField[];
  dropped: string[];
}

/** A flat scalar input (or, for an opaque field, a drop marker). */
function flutterScalarArm(f: FormFieldSpec, c: FlutterArmCtx): FlutterPrepared {
  const kind = flatInputKind(f);
  if (!kind) {
    return { fields: [], dropped: [droppedMarker(c.markerName, "unsupported field")] };
  }
  return { fields: [buildField(f, c.wireName, kind, c.objectPath)], dropped: [] };
}

/** Value objects flatten RECURSIVELY: `addr: Addr { line, geo: Geo { lat,
 *  lng } }` becomes `addrLine` + `addrGeoLat` + `addrGeoLng`, each carrying its
 *  full `objectPath` so `bodyAssembly` rebuilds the same nesting on the wire.
 *  Each leaf keeps its own optionality: an opt-in group's presence switch is
 *  what makes the whole value object optional. */
function flutterValueObjectArm(f: FormFieldSpec, c: FlutterArmCtx): FlutterPrepared {
  const { nest } = c;
  const inner = prepareSpecs(f.children ?? [], {
    path: [...nest.path, f.name],
    prefix: nest.prefix ? `${nest.prefix}${upperFirst(f.name)}` : f.name,
    label: nest.label ? `${nest.label}.${f.name}` : f.name,
  });
  if (f.kind !== "optionalValueObject") return inner;
  const group: FlutterPresenceGroup = {
    id: c.wireName,
    path: [...(c.objectPath ?? []), f.name],
    label: humanize(f.name),
  };
  return {
    fields: inner.fields.map((ff) => ({ ...ff, presence: [group, ...(ff.presence ?? [])] })),
    dropped: inner.dropped,
  };
}

/** Array of value objects → each row is a group of the VO's sub-field CELLS.  A
 *  cell is any flat scalar the form already knows how to render — text / number
 *  (a `TextEditingController` in the row slot), bool (a checkbox), enum (a
 *  dropdown) or datetime (a date picker).  Only a sub-field with no flat cell (a
 *  nested VO, an array, a File, a reference picker) defers the whole array. */
function flutterObjectArrayArm(f: FormFieldSpec, c: FlutterArmCtx): FlutterPrepared {
  const objectFields: NonNullable<FlutterFormField["objectFields"]> = [];
  const children = f.children ?? [];
  for (const sub of children) {
    const k = flatInputKind(sub);
    if (
      k !== "text" &&
      k !== "number-int" &&
      k !== "number-double" &&
      k !== "bool" &&
      k !== "enum" &&
      k !== "datetime" &&
      !(k === "fk-select" && sub.picker !== undefined)
    ) {
      // A value-object array carrying a sub-field with no flat cell — the whole
      // array defers, loudly.
      return {
        fields: [],
        dropped: [
          droppedMarker(c.markerName, "value-object array with a non-renderable sub-field"),
        ],
      };
    }
    objectFields.push({
      jsonKey: sub.name,
      label: humanize(sub.name),
      kind: k,
      money: sub.kind === "money" || undefined,
      textKind: sub.text,
      dateOnly: sub.kind === "date" || undefined,
      enumValues: k === "enum" && sub.enumValues ? [...sub.enumValues] : undefined,
      fkCollection:
        k === "fk-select" && sub.picker ? routeSegmentFor(sub.picker.target) : undefined,
      required: !sub.optional || undefined,
      zeroText: formZeroText(sub) || undefined,
    });
  }
  if (objectFields.length === 0) {
    return { fields: [], dropped: [droppedMarker(c.markerName, "empty value-object array")] };
  }
  return {
    fields: [
      {
        wireName: c.wireName,
        jsonKey: f.name,
        label: humanize(f.name),
        kind: "object-array",
        required: !f.optional,
        elementName: f.valueObject,
        objectFields,
        objectPath: c.objectPath,
      },
    ],
    dropped: [],
  };
}

/** Scalar, enum and reference arrays.  Text / numeric elements are a column of
 *  text rows; bool and enum elements are their own row editors (a checkbox / a
 *  dropdown per row); references with a display are a multi-select.  Date and
 *  opaque element arrays stay deferred. */
function flutterScalarArrayArm(f: FormFieldSpec, c: FlutterArmCtx): FlutterPrepared {
  const common = {
    wireName: c.wireName,
    jsonKey: f.name,
    label: humanize(f.name),
    required: !f.optional,
    objectPath: c.objectPath,
  };
  const field = ((): FlutterFormField | undefined => {
    if (f.opaque) return undefined;
    if (f.kind === "enumArray") {
      return { ...common, kind: "enum-array", enumValues: f.enumValues && [...f.enumValues] };
    }
    if (f.kind === "refArray") {
      // A multi-select over the target's runtime-loaded options, loaded exactly
      // like the single fk-select; the selected ids submit as a `List<String>`.
      return f.picker?.hasDisplay
        ? { ...common, kind: "fk-multi", fkCollection: routeSegmentFor(f.picker.target) }
        : { ...common, kind: "scalar-array", elementKind: "text" };
    }
    if (f.elementKind === "bool") return { ...common, kind: "bool-array" };
    if (f.elementKind === "date" || f.elementKind === "datetime") return undefined;
    return {
      ...common,
      kind: "scalar-array",
      elementKind: elementInputKind(f.elementKind),
      elementMoney: f.elementKind === "money" || undefined,
      elementTextKind: f.text,
    };
  })();
  if (field) return { fields: [field], dropped: [] };
  const what = f.opaque ? "unsupported" : f.elementKind;
  return { fields: [], dropped: [droppedMarker(c.markerName, `${what} element array`)] };
}

/** The Flutter arm per form field kind.  Every flat scalar kind shares one arm;
 *  value objects flatten; arrays split by element. */
export const FLUTTER_FORM_FIELD_ARMS: FormFieldArms<FlutterPrepared, FlutterArmCtx> = {
  string: flutterScalarArm,
  int: flutterScalarArm,
  decimal: flutterScalarArm,
  money: flutterScalarArm,
  bool: flutterScalarArm,
  date: flutterScalarArm,
  datetime: flutterScalarArm,
  file: flutterScalarArm,
  enum: flutterScalarArm,
  ref: flutterScalarArm,
  optionalRef: flutterScalarArm,
  valueObject: flutterValueObjectArm,
  optionalValueObject: flutterValueObjectArm,
  scalarArray: flutterScalarArrayArm,
  enumArray: flutterScalarArrayArm,
  refArray: flutterScalarArrayArm,
  objectArray: flutterObjectArrayArm,
};

/** Enum name → values in a form's home context's type scope. */
function enumsFromBc(bc: WalkerHome | undefined): Map<string, readonly string[]> {
  const m = new Map<string, readonly string[]>();
  if (bc) for (const e of enumPool(bc)) m.set(e.name, e.values);
  return m;
}

/** Value-object name → its fields, over the context's own declarations PLUS the
 *  sibling contexts' — a `valueobject` declared in another context and merely
 *  REFERENCED here resolves through `valueObjectPool` (see
 *  `BoundedContextIR.siblingValueObjects`).  Without it the form field silently
 *  became `// TODO(flutter form-field): … unresolved value-object … dropped`
 *  while the SAME VO on a same-context aggregate flattened into its
 *  `<field>Amount` / `<field>Currency` inputs. */
function vosFromBc(bc: WalkerHome | undefined): Map<string, readonly ScopeField[]> {
  const m = new Map<string, readonly ScopeField[]>();
  if (bc) for (const vo of valueObjectPool(bc)) m.set(vo.name, vo.fields);
  return m;
}

// ---------------------------------------------------------------------------
// Spec builders
// ---------------------------------------------------------------------------

/** Attach the client-side rules an invariant set implies to the TOP-LEVEL
 *  fields that carry them, in place.  A field flattened out of a value object
 *  (`objectPath` non-empty) is skipped: an aggregate/operation invariant names
 *  the value-object FIELD (`cost`), never one of its sub-fields, so there is
 *  nothing to attach and a name collision (`amount` on two different VOs)
 *  would otherwise mis-attach.  `available` is the same field-name set the
 *  classifier is given, so a rule on a field the form does not render is
 *  refused at the gate rather than dropped here. */
function attachRules(
  fields: FlutterFormField[],
  invariants: readonly WireInvariant[],
  available: ReadonlySet<string>,
): void {
  const byField = flutterValidatorMap(
    invariants.map((inv): InvariantIR => ({ ...inv, source: "" })),
    available,
  );
  if (byField.size === 0) return;
  for (const f of fields) {
    if (f.objectPath && f.objectPath.length > 0) continue;
    const rules = byField.get(f.wireName);
    if (rules && rules.length > 0) f.rules = rules;
  }
}

// ---------------------------------------------------------------------------
// Identity-keyed model text (i18n)
// ---------------------------------------------------------------------------

/** The translatable-ui switch the spec builders take: its presence means the
 *  ui ships `lib/i18n.dart`, so a form's labels, enum options and submit button
 *  render through `t(<identity key>, <default>)`; `model` resolves the key
 *  namespace.  Absent ⇒ every site keeps its literal English, byte-identical. */
export interface FlutterFormText {
  readonly model: WalkerModel;
}

/** `t('<key>', '<default>')` — the Dart translation call for a model fact. */
function dartTranslate(key: string, defaultText: string): string {
  return `t(${dartStringLit(key)}, ${dartStringLit(sourceText(key, defaultText))})`;
}

/** Where a form's inputs come from, for keying their text by model identity. */
interface FormTextSource {
  readonly inputs: readonly { name: string; type: TypeIR }[];
  readonly ownerOf: (name: string) => string | undefined;
  readonly bc: WalkerHome | undefined;
  readonly text: FlutterFormText;
}

function inputTextOf(
  src: FormTextSource,
  path: readonly string[],
  leaf: string,
  /** Label a flattened value-object leaf by its whole path (`Address Street`),
   *  each segment its own identity key — the translated twin of the literal
   *  `addr geo lat` label, which keeps two sibling value objects' same-named
   *  leaves tellable apart.  False: the leaf's own label alone. */
  joinPath = false,
): { labelExpr: string; optionExprs?: Record<string, string> } | undefined {
  const textOf = (p: readonly string[], l: string): FormInputModelText | undefined =>
    formInputModelText(src.inputs, p, l, src.ownerOf, src.bc, src.text.model);
  const t = textOf(path, leaf);
  if (!t) return undefined;
  const segments =
    joinPath && path.length > 0 ? path.map((k, i) => textOf(path.slice(0, i), k)) : [];
  const joined =
    segments.length > 0 && segments.every((s) => s !== undefined)
      ? [...segments, t].map((s) => dartTranslate(s!.key, s!.defaultText))
      : undefined;
  return {
    labelExpr: joined ? `[${joined.join(", ")}].join(' ')` : dartTranslate(t.key, t.defaultText),
    ...(t.enumOptions
      ? {
          optionExprs: Object.fromEntries(
            t.enumOptions.map((o) => [o.value, dartTranslate(o.key, o.defaultText)]),
          ),
        }
      : {}),
  };
}

/** Attach the identity-keyed label / option expressions to the prepared fields
 *  (and the cells of an object-array), in place.  A flattened value-object leaf
 *  resolves through its `objectPath`. */
function attachModelText(fields: FlutterFormField[], src: FormTextSource | undefined): void {
  if (!src) return;
  for (const f of fields) {
    f.translateMessages = true;
    const own = inputTextOf(src, f.objectPath ?? [], f.jsonKey, true);
    if (own) {
      f.labelExpr = own.labelExpr;
      if (own.optionExprs) f.optionExprs = own.optionExprs;
    }
    for (const sf of f.objectFields ?? []) {
      const cell = inputTextOf(src, [...(f.objectPath ?? []), f.jsonKey], sf.jsonKey);
      if (!cell) continue;
      sf.labelExpr = cell.labelExpr;
      if (cell.optionExprs) sf.optionExprs = cell.optionExprs;
    }
  }
}

/** The submit button's identity-keyed `<Agg>.op.<op>` text, or undefined. */
function opSubmitExpr(
  aggName: string,
  opName: string,
  bc: WalkerHome | undefined,
  text: FlutterFormText | undefined,
): string | undefined {
  if (!text || !bc) return undefined;
  const e = modelTextEntry({
    ctx: text.model.modelTextOwner(aggName, bc),
    type: aggName,
    facet: "op",
    member: opName,
  });
  return dartTranslate(e.key, e.defaultText);
}

/** A hand-built form sentence as a Dart `Text` widget: the catalog lookup in a
 *  translatable app, else the constant English literal. */
function sentenceText(translate: boolean, name: string): string {
  const english = chromeMessage(name);
  return translate
    ? `Text(${dartTranslate(chromeKey(name), english)})`
    : `const Text('${dartStr(english)}')`;
}

/** Build the `FlutterFormSpec` for a `CreateForm(of: <aggName>)`: the fields
 *  of the aggregate's create request (`WalkerModel.createRequestFields`),
 *  validated against the request's rules (`WalkerModel.createInvariants`). */
export function flutterCreateForm(
  aggName: string,
  model: WalkerModel,
  text?: FlutterFormText,
): FlutterFormSpec {
  const bc = model.homeOfAggregate(aggName);
  const agg = { name: aggName };
  const inputs = createInputsOf(aggName, model);
  const { fields, dropped } = prepareFields(
    inputs,
    enumsFromBc(bc),
    vosFromBc(bc),
    displayIn(model),
  );
  attachRules(
    fields,
    bc ? model.createInvariants(bc, agg) : [],
    new Set(inputs.map((i) => i.name)),
  );
  attachModelText(fields, text && { inputs, ownerOf: () => aggName, bc, text });
  const submitExpr = opSubmitExpr(aggName, "create", bc, text);
  return {
    widgetName: createFormWidgetName(aggName),
    testid: `${routeSegmentFor(aggName)}-new`,
    kind: "create",
    aggregate: aggName,
    needsId: false,
    pathExpr: `/${routeSegmentFor(aggName)}`,
    submitLabel: opDefaultText(aggName, "create"),
    ...(submitExpr ? { submitExpr } : {}),
    fields,
    dropped,
    destructive: false,
  };
}

/** Build the `FlutterFormSpec` for an `OperationForm(of: agg, op: op)`: the
 *  op's form params (a masked merge-patch key stays off the form), validated
 *  against its request rules (`WalkerOperation.invariants` — the aggregate's
 *  invariants and the op's own preconditions, as every wire validator composes
 *  them). */
export function flutterOperationForm(
  agg: WalkerAggregate,
  op: WalkerOperation,
  model: WalkerModel,
  text?: FlutterFormText,
): FlutterFormSpec {
  const aggName = agg.name;
  const bc = model.homeOfAggregate(aggName);
  const formParams = op.formParams;
  const { fields, dropped } = prepareFields(
    formParams,
    enumsFromBc(bc),
    vosFromBc(bc),
    displayIn(model),
  );
  const takesRecord = opFormTakesRecord(agg, op);
  if (takesRecord) {
    const spec = operationFormSpec(
      agg,
      op,
      flutterSpecEnv(enumsFromBc(bc), vosFromBc(bc), displayIn(model)),
    );
    const seeded = new Set(
      spec.fields.filter((f) => f.prefill.from === "record").map((f) => f.name),
    );
    const carriers = new Set(
      spec.fields
        .filter((f) => f.prefill.from === "record" && f.prefill.carrier)
        .map((f) => f.name),
    );
    for (const f of fields) {
      const root = f.objectPath?.[0] ?? f.jsonKey;
      if (seeded.has(root)) f.fromRecord = true;
      if (carriers.has(root)) f.recordCarrier = true;
    }
  }
  attachRules(fields, op.invariants, new Set(formParams.map((pp) => pp.name)));
  attachModelText(
    fields,
    text && {
      inputs: formParams,
      ownerOf: (name) => paramLabelOwner(agg, name),
      bc,
      text,
    },
  );
  const submitExpr = opSubmitExpr(aggName, op.name, bc, text);
  return {
    widgetName: operationFormWidgetName(aggName, op.name),
    testid: `${routeSegmentFor(aggName)}-op-${op.name}`,
    kind: "operation",
    aggregate: aggName,
    needsId: true,
    pathExpr: `/${routeSegmentFor(aggName)}/\${widget.id}/${op.segment}`,
    submitLabel: humanize(op.name),
    ...(submitExpr ? { submitExpr } : {}),
    fields,
    dropped,
    destructive: false,
    ...(op.ifMatch ? { ifMatch: true } : {}),
    ...(takesRecord ? { takesRecord: true as const } : {}),
    ...(op.gated ? { gateProbe: { provider: canProbeProviderName(aggName, op.name) } } : {}),
  };
}

/** Build the `FlutterFormSpec` for a `DestroyForm(of: agg)`. */
function flutterDestroyForm(aggName: string, text?: FlutterFormText): FlutterFormSpec {
  // The delete button is the whole sentence `chrome.deleteEntity.<Agg>`, the one
  // every other frontend renders — not a "Delete " frame around the name.
  const name = sentenceChromeName("deleteEntity", aggName);
  const submitExpr = text ? dartTranslate(chromeKey(name), chromeMessage(name)) : undefined;
  return {
    widgetName: destroyFormWidgetName(aggName),
    testid: `${routeSegmentFor(aggName)}-destroy`,
    kind: "destroy",
    aggregate: aggName,
    needsId: true,
    pathExpr: `/${routeSegmentFor(aggName)}/\${widget.id}`,
    submitLabel: chromeMessage(name),
    ...(submitExpr ? { submitExpr } : {}),
    fields: [],
    dropped: [],
    destructive: true,
  };
}

/** Build the `FlutterFormSpec` for a `WorkflowForm(runs: wf)`.  Structurally a
 *  create form — a plain POST of the workflow params as a JSON body — but the
 *  endpoint is the command route `/workflows/<wf>` (matching every backend's
 *  workflow-command emit).  Reuses the `"create"` widget shape (POST + body +
 *  `GlobalKey<FormState>`, no route id). */
export function flutterWorkflowForm(
  wf: WalkerWorkflow,
  model: WalkerModel,
  text?: FlutterFormText,
): FlutterFormSpec {
  const bc = model.homeOfWorkflow(wf.name);
  const { fields, dropped } = prepareFields(
    wf.params,
    enumsFromBc(bc),
    vosFromBc(bc),
    displayIn(model),
    (name) => (bc ? model.formSpecEnv(bc).payloadFields(name) : undefined),
  );
  attachModelText(fields, text && { inputs: wf.params, ownerOf: () => wf.name, bc, text });
  const run = bc ? workflowRunEntry(wf.name, bc, text?.model ?? model) : undefined;
  return {
    widgetName: workflowFormWidgetName(wf.name),
    testid: `workflow-${snake(wf.name)}`,
    kind: "create",
    aggregate: wf.name,
    needsId: false,
    pathExpr: `/workflows/${snake(wf.name)}`,
    invalidatesAllReads: true,
    ...(wf.resultSegment ? { resultSegment: wf.resultSegment } : {}),
    submitLabel: run ? run.defaultText : opDefaultText(wf.name, "run"),
    ...(text && run ? { submitExpr: dartTranslate(run.key, run.defaultText) } : {}),
    fields,
    dropped,
    destructive: false,
  };
}

// ---------------------------------------------------------------------------
// Collection — scan a ui's pages for the form primitives they host
// ---------------------------------------------------------------------------

/** Direct child expressions of `e`, from the shared `never`-checked walker —
 *  every expression slot, including each `match` arm (where a scaffolded filter
 *  bar hosts both of its reads).  Lambda-block statements are action bodies,
 *  never a read or form host, so the statement channel is not followed. */
function exprChildren(e: ExprIR): ExprIR[] {
  const out: ExprIR[] = [];
  walkExprChildren(e, { expr: (c) => out.push(c) });
  return out;
}

/** The named-arg value of a call, or undefined. */
function namedArg(e: Extract<ExprIR, { kind: "call" }>, name: string): ExprIR | undefined {
  const names = e.argNames ?? [];
  const idx = names.indexOf(name);
  return idx >= 0 ? e.args[idx] : undefined;
}

/** Walk a page body, building a form spec for each hosted form primitive,
 *  deduped by widget name.  A form whose aggregate/op can't be resolved is
 *  skipped — the seam then emits a comment. */
function collectBodyForms(
  body: ExprIR,
  model: WalkerModel,
  out: FlutterFormSpec[],
  seen: Set<string>,
  text?: FlutterFormText,
): void {
  const aggregatesByName = new Map([...model.aggregates].map(([n, { agg }]) => [n, agg] as const));
  const push = (spec: FlutterFormSpec): void => {
    if (seen.has(spec.widgetName)) return;
    seen.add(spec.widgetName);
    out.push(spec);
  };
  const pushOp = (agg: WalkerAggregate, opName: string): void => {
    const op = agg.operations.find((o) => o.name === opName && o.visibility === "public");
    if (op) push(flutterOperationForm(agg, op, model, text));
  };
  // Aggregate-typed bindings in scope, so the INSTANCE-QUALIFIED
  // `OperationForm { data.<op> }` the Detail scaffold emits inside its QueryView
  // `data:` lambda resolves to a widget here — without it the renderer resolved
  // the form (through the walker's `paramTypes`) while this collector emitted
  // nothing, and `lib/forms.dart` was missing the class the page names.
  //
  // Deliberately MORE permissive than the walker (it does not re-derive the
  // query's single/paged shape): an over-collected widget is an unused class in
  // a library file, a MISSING one is a Dart compile error.
  const walk = (e: ExprIR, scope: ReadonlyMap<string, WalkerAggregate>): void => {
    let childScope = scope;
    if (e.kind === "call") {
      if (e.name === "CreateForm") {
        const ofArg = namedArg(e, "of");
        const agg = ofArg?.kind === "ref" ? aggregatesByName.get(ofArg.name) : undefined;
        if (agg) push(flutterCreateForm(agg.name, model, text));
      } else if (e.name === "OperationForm") {
        const ofArg = namedArg(e, "of");
        const opArg = namedArg(e, "op");
        const agg = ofArg?.kind === "ref" ? aggregatesByName.get(ofArg.name) : undefined;
        if (agg && opArg?.kind === "ref") {
          pushOp(agg, opArg.name);
        } else {
          const inst = (e.args ?? []).find((_, i) => !(e.argNames ?? [])[i]);
          const recv =
            inst?.kind === "member" && inst.receiver.kind === "ref"
              ? scope.get(inst.receiver.name)
              : undefined;
          if (recv && inst?.kind === "member") pushOp(recv, inst.member);
        }
      } else if (e.name === "DestroyForm") {
        const ofArg = namedArg(e, "of");
        const agg = ofArg?.kind === "ref" ? aggregatesByName.get(ofArg.name) : undefined;
        if (agg) push(flutterDestroyForm(agg.name, text));
      } else if (e.name === "QueryView") {
        const agg = queryViewAggregate(namedArg(e, "of"), aggregatesByName);
        const data = namedArg(e, "data");
        if (agg && data?.kind === "lambda" && data.param) {
          childScope = new Map([...scope, [data.param, agg]]);
        }
      }
    }
    for (const c of exprChildren(e)) walk(c, childScope);
  };
  walk(body, new Map());
}

/** The aggregate a `QueryView { of: … }` reads, by the same peel the shared
 *  walker's `singleAggregateOfQuery` uses: step past a method call's receiver
 *  and past a standard verb (`all` / `byId` / …) that is not itself a declared
 *  aggregate name. */
function queryViewAggregate(
  ofArg: ExprIR | undefined,
  aggregatesByName: ReadonlyMap<string, WalkerAggregate>,
): WalkerAggregate | undefined {
  if (!ofArg) return undefined;
  let recv = ofArg.kind === "method-call" ? ofArg.receiver : ofArg;
  if (
    recv.kind === "member" &&
    STANDARD_AGG_OPS.has(recv.member) &&
    !aggregatesByName.has(recv.member)
  ) {
    recv = recv.receiver;
  }
  const name = recv.kind === "member" ? recv.member : recv.kind === "ref" ? recv.name : undefined;
  return name ? aggregatesByName.get(name) : undefined;
}

/** Collect every form a single page hosts (drives the page's forms import).
 *  `model` is the page walk's: its aggregates and their contexts. */
export function collectPageForms(
  body: ExprIR | undefined,
  model: WalkerModel,
  i18n = false,
): FlutterFormSpec[] {
  if (!body) return [];
  const out: FlutterFormSpec[] = [];
  collectBodyForms(body, model, out, new Set(), i18n ? { model } : undefined);
  return out;
}

/** Collect every distinct form a ui's pages host — deduped by widget name
 *  across the whole ui (the set emitted into `lib/forms.dart`). */
export function collectFlutterForms(
  ui: UiIR | undefined,
  model: WalkerModel,
  i18n = false,
): FlutterFormSpec[] {
  if (!ui) return [];
  const out: FlutterFormSpec[] = [];
  const seen = new Set<string>();
  const text = i18n ? { model } : undefined;
  for (const page of ui.pages ?? []) {
    if (!page.body) continue;
    collectBodyForms(page.body, model, out, seen, text);
  }
  return out;
}

/** Walk a page body building a workflow-form spec per `WorkflowForm(runs: <wf>)`
 *  it hosts, deduped by widget name.  A `runs:` that doesn't resolve to a
 *  workflow of `model` a command starts is skipped (the seam then emits a
 *  comment). */
function collectBodyWorkflowForms(
  body: ExprIR,
  model: WalkerModel,
  out: FlutterFormSpec[],
  seen: Set<string>,
  text?: FlutterFormText,
): void {
  const walk = (e: ExprIR): void => {
    if (e.kind === "call" && e.name === "WorkflowForm") {
      const runsArg = namedArg(e, "runs");
      const wf = runsArg?.kind === "ref" ? model.workflows.get(runsArg.name)?.wf : undefined;
      // An event-only saga has no command route — no form widget.
      if (wf?.startable && !seen.has(workflowFormWidgetName(wf.name))) {
        seen.add(workflowFormWidgetName(wf.name));
        out.push(flutterWorkflowForm(wf, model, text));
      }
    }
    for (const c of exprChildren(e)) walk(c);
  };
  walk(body);
}

/** Collect every workflow-run form a single page hosts (drives the page's forms
 *  import alongside the aggregate forms).  `model` reaches every context of
 *  the ui. */
export function collectPageWorkflowForms(
  body: ExprIR | undefined,
  model: WalkerModel,
  i18n = false,
): FlutterFormSpec[] {
  if (!body) return [];
  const out: FlutterFormSpec[] = [];
  collectBodyWorkflowForms(body, model, out, new Set(), i18n ? { model } : undefined);
  return out;
}

/** Collect every distinct workflow-run form a ui's pages host — deduped by
 *  widget name across the whole ui (appended to the `lib/forms.dart` set).
 *  `model` reaches every context of the ui. */
export function collectFlutterWorkflowForms(
  ui: UiIR | undefined,
  model: WalkerModel,
  i18n = false,
): FlutterFormSpec[] {
  if (!ui) return [];
  const out: FlutterFormSpec[] = [];
  const seen = new Set<string>();
  const text = i18n ? { model } : undefined;
  for (const page of ui.pages ?? []) {
    if (!page.body) continue;
    collectBodyWorkflowForms(page.body, model, out, seen, text);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dart widget emission
// ---------------------------------------------------------------------------

/** The private Dart state identifier for a field (`name` → `_name`). */
function stateId(wireName: string): string {
  return `_${lowerFirst(wireName)}`;
}

/** The `TextEditingController` field name (`price` → `_priceController`). */
function ctrlId(wireName: string): string {
  return `${stateId(wireName)}Controller`;
}

/** The controller-list field name for a scalar-array field
 *  (`tags` → `_tagsControllers`) — one `TextEditingController` per row. */
function arrayCtrlsId(wireName: string): string {
  return `${stateId(wireName)}Controllers`;
}

/** The row-list field name for an object-array field (`items` → `_itemsRows`).
 *  Each row is a `List<dynamic>`, one slot per VO sub-field: a text / number
 *  cell holds its `TextEditingController`, a bool / enum / datetime cell holds
 *  the VALUE itself.  One heterogeneous list (rather than a controller list
 *  plus a parallel value list) keeps row add / remove a single operation and
 *  the cell index the same on both sides. */
function rowsId(wireName: string): string {
  return `${stateId(wireName)}Rows`;
}

/** The value-list field name for a bool / enum element array
 *  (`flags` → `_flagsValues`) — the non-text twin of `arrayCtrlsId`. */
function arrayValuesId(wireName: string): string {
  return `${stateId(wireName)}Values`;
}

/** True when the field is backed by a `TextEditingController`. */
function isTextBacked(f: FlutterFormField): boolean {
  return f.kind === "text" || f.kind === "number-int" || f.kind === "number-double";
}

/** Escape a bare label for a single-quoted Dart string literal. */
function dartStr(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\$/g, "\\$");
}

/** The presence flag identifier of an opt-in group (`vehicle` → `_vehiclePresent`). */
function presenceId(g: FlutterPresenceGroup): string {
  return `${stateId(g.id)}Present`;
}

/** The distinct opt-in groups a form's fields sit under, in first-seen order. */
function presenceGroups(fields: readonly FlutterFormField[]): FlutterPresenceGroup[] {
  const seen = new Map<string, FlutterPresenceGroup>();
  for (const f of fields) for (const g of f.presence ?? []) if (!seen.has(g.id)) seen.set(g.id, g);
  return [...seen.values()];
}

/** The Dart condition under which a field is mounted ("" when ungrouped). */
function presenceCond(groups: readonly FlutterPresenceGroup[] | undefined): string {
  return (groups ?? []).map(presenceId).join(" && ");
}

/** The state field declarations for a form's non-text-backed inputs. */
function stateDecls(fields: readonly FlutterFormField[]): string[] {
  const out: string[] = presenceGroups(fields).map((g) => `  bool ${presenceId(g)} = false;`);
  for (const f of fields) {
    if (isTextBacked(f)) {
      // A text-backed input starts on the field's zero (`0` for a number).
      out.push(`  final ${ctrlId(f.wireName)} = ${textController(f.zeroText)};`);
    } else if (f.kind === "bool") {
      out.push(`  bool ${stateId(f.wireName)} = ${f.zeroText === "true"};`);
    } else if (f.kind === "enum") {
      // A required enum starts on its zero, its first value; an optional one unset.
      const first = f.zeroText;
      out.push(`  String? ${stateId(f.wireName)}${first ? ` = '${dartStr(first)}'` : ""};`);
    } else if (f.kind === "datetime") {
      out.push(`  DateTime? ${stateId(f.wireName)};`);
    } else if (f.kind === "file") {
      // The uploaded `FileRef` (null until the user picks + the upload lands).
      out.push(`  FileRef? ${stateId(f.wireName)};`);
    } else if (f.kind === "fk-select") {
      out.push(`  String? ${stateId(f.wireName)};`);
      out.push(`  List<Map<String, dynamic>> ${optionsId(f.wireName)} = const [];`);
    } else if (f.kind === "fk-multi") {
      out.push(`  final List<String> ${arrayValuesId(f.wireName)} = [];`);
      out.push(`  List<Map<String, dynamic>> ${optionsId(f.wireName)} = const [];`);
    } else if (f.kind === "scalar-array") {
      out.push(`  final List<TextEditingController> ${arrayCtrlsId(f.wireName)} = [];`);
    } else if (f.kind === "bool-array") {
      out.push(`  final List<bool> ${arrayValuesId(f.wireName)} = [];`);
    } else if (f.kind === "enum-array") {
      out.push(`  final List<String> ${arrayValuesId(f.wireName)} = [];`);
    } else if (f.kind === "object-array") {
      // `dynamic` slots — see `rowsId`: a text cell stores its controller, a
      // bool / enum / datetime cell stores its value.
      out.push(`  final List<List<dynamic>> ${rowsId(f.wireName)} = [];`);
      for (const sf of f.objectFields ?? []) {
        if (sf.kind === "fk-select") {
          out.push(`  List<Map<String, dynamic>> ${cellOptionsId(f.wireName, sf)} = const [];`);
        }
      }
    }
  }
  return out;
}

/** The options-list state identifier for an fk-select field
 *  (`category` → `_categoryOptions`). */
function optionsId(wireName: string): string {
  return `${stateId(wireName)}Options`;
}

/** The options-list state identifier of an object-array row's `fk-select` cell
 *  (`riders` × `insurer` → `_ridersInsurerOptions`). */
function cellOptionsId(wireName: string, sf: { jsonKey: string }): string {
  return `${optionsId(wireName)}${upperFirst(sf.jsonKey)}`;
}

/** The async loader-method name for an object-array `fk-select` cell. */
function cellLoaderId(wireName: string, sf: { jsonKey: string }): string {
  return `${loaderId(wireName)}${upperFirst(sf.jsonKey)}`;
}

/** The async loader-method name for an fk-select field
 *  (`category` → `_loadCategoryOptions`). */
function loaderId(wireName: string): string {
  return `_load${upperFirst(wireName)}Options`;
}

/** The Dart expression reading one flattened input's value out of the record's
 *  wire map `r` — through its value-object `objectPath`, null at any absent
 *  level. */
function recordLeaf(f: FlutterFormField, rowKey = f.jsonKey): string {
  let e = "r";
  for (const k of f.objectPath ?? []) e = `(${e}['${dartStr(k)}'] as Map<String, dynamic>?)`;
  const leaf = `${e}${(f.objectPath ?? []).length > 0 ? "?" : ""}['${dartStr(rowKey)}']`;
  return f.recordCarrier ? `(${leaf} as Map<String, dynamic>?)?['value']` : leaf;
}

/** One object-array cell's initial slot value, read out of the row map `m`. */
function recordCell(sf: NonNullable<FlutterFormField["objectFields"]>[number]): string {
  const v = `m['${dartStr(sf.jsonKey)}']`;
  switch (sf.kind) {
    case "bool":
      return `${v} == true`;
    case "enum":
    case "fk-select":
      return `${v} as String?`;
    case "datetime":
      return `DateTime.tryParse(${v}?.toString() ?? '')`;
    default:
      return `TextEditingController(text: ${v}?.toString() ?? '')`;
  }
}

/** The `initState` statements seeding the record-prefilled inputs from
 *  `widget.record` (empty when no input prefills).  The inverse of
 *  `fieldValueExpr`: each kind reads the same wire form it submits. */
function recordSeeds(fields: readonly FlutterFormField[]): string[] {
  const out: string[] = [];
  for (const g of presenceGroups(fields)) {
    if (!fields.some((f) => f.fromRecord && f.presence?.some((p) => p.id === g.id))) continue;
    let e = "r";
    for (const k of g.path) {
      e = `${e === "r" ? "r" : `(${e} as Map<String, dynamic>?)?`}['${dartStr(k)}']`;
    }
    out.push(`      ${presenceId(g)} = ${e} != null;`);
  }
  for (const f of fields) {
    if (!f.fromRecord) continue;
    const v = recordLeaf(f);
    const st = stateId(f.wireName);
    switch (f.kind) {
      case "text":
      case "number-int":
      case "number-double":
        out.push(`      ${ctrlId(f.wireName)}.text = ${v}?.toString() ?? '';`);
        break;
      case "bool":
        out.push(`      ${st} = ${v} == true;`);
        break;
      case "enum":
        out.push(`      ${st} = ${v} as String? ?? ${st};`);
        break;
      case "fk-select":
        out.push(`      ${st} = ${v} as String?;`);
        break;
      case "fk-multi":
        out.push(
          `      ${arrayValuesId(f.wireName)}.addAll((${v} as List? ?? const []).map((e) => e.toString()));`,
        );
        break;
      case "datetime":
        out.push(`      ${st} = DateTime.tryParse(${v}?.toString() ?? '');`);
        break;
      case "file":
        out.push(
          `      final ${st}Json = ${v};`,
          `      ${st} = ${st}Json is Map<String, dynamic> ? FileRef.fromJson(${st}Json) : null;`,
        );
        break;
      case "scalar-array":
        out.push(
          `      for (final e in (${v} as List? ?? const [])) { ${arrayCtrlsId(f.wireName)}.add(TextEditingController(text: e?.toString() ?? '')); }`,
        );
        break;
      case "bool-array":
        out.push(
          `      ${arrayValuesId(f.wireName)}.addAll((${v} as List? ?? const []).map((e) => e == true));`,
        );
        break;
      case "enum-array":
        out.push(
          `      ${arrayValuesId(f.wireName)}.addAll((${v} as List? ?? const []).map((e) => e.toString()));`,
        );
        break;
      case "object-array": {
        const cells = (f.objectFields ?? []).map(recordCell).join(", ");
        out.push(
          `      for (final e in (${v} as List? ?? const [])) { final m = e as Map<String, dynamic>; ${rowsId(f.wireName)}.add(<dynamic>[${cells}]); }`,
        );
        break;
      }
    }
  }
  return out.length === 0
    ? []
    : ["    final r = widget.record;", "    if (r != null) {", ...out, "    }"];
}

/** The `initState` + per-field loader methods for a form's fk-select inputs
 *  (empty when the form hosts none and seeds nothing from a record).  Each
 *  loader walks every page of `/<collection>` (`?page=N&pageSize=500` until
 *  `totalPages`; a bare-array read is complete in one request) and stores the rows as the dropdown options. */
function fkLoaders(fields: readonly FlutterFormField[]): string[] {
  // One loader per option list: each flat fk input, plus each `fk-select` cell
  // of an object-array row (its list is shared by every row).
  const loads: { loader: string; options: string; collection: string | undefined }[] = [];
  for (const f of fields) {
    if (f.kind === "fk-select" || f.kind === "fk-multi") {
      loads.push({
        loader: loaderId(f.wireName),
        options: optionsId(f.wireName),
        collection: f.fkCollection,
      });
    }
    for (const sf of f.objectFields ?? []) {
      if (sf.kind === "fk-select") {
        loads.push({
          loader: cellLoaderId(f.wireName, sf),
          options: cellOptionsId(f.wireName, sf),
          collection: sf.fkCollection,
        });
      }
    }
  }
  const seeds = recordSeeds(fields);
  const atOpen = clientPrefillSeeds(fields);
  if (loads.length === 0 && seeds.length === 0 && atOpen.length === 0) return [];
  const out: string[] = [
    "  @override",
    "  void initState() {",
    "    super.initState();",
    ...atOpen,
    ...seeds,
    ...loads.map((l) => `    ${l.loader}();`),
    "  }",
  ];
  for (const l of loads) {
    out.push(
      "",
      `  Future<void> ${l.loader}() async {`,
      "    try {",
      "      final rows = <Map<String, dynamic>>[];",
      "      for (var page = 1; ; page++) {",
      `        final __response__0 = await http.get(apiUri('/${l.collection}?page=$page&pageSize=${PAGED_MAX_PAGE_SIZE}'));`,
      "        if (__response__0.statusCode < 200 || __response__0.statusCode >= 300) break;",
      "        final decoded = jsonDecode(__response__0.body);",
      "        final raw = decoded is Map<String, dynamic> ? decoded['items'] : decoded;",
      "        if (raw is! List) break;",
      "        rows.addAll(raw.whereType<Map<String, dynamic>>());",
      "        // A bare-array read is complete in one request; a paged envelope",
      "        // carries `totalPages`.",
      "        final total = decoded is Map<String, dynamic> ? decoded['totalPages'] : null;",
      "        if (total is! int || page >= total) break;",
      "      }",
      "      if (!mounted) return;",
      "      setState(() {",
      `        ${l.options} = rows;`,
      "      });",
      "    } catch (_) {",
      "      // A failed option load leaves the dropdown empty — never crashes the form.",
      "    }",
      "  }",
    );
  }
  return out;
}

/** The pick-and-upload method name for a `file` field
 *  (`avatar` → `_pickAvatar`). */
function pickerId(wireName: string): string {
  return `_pick${upperFirst(wireName)}`;
}

/** True when the form hosts at least one `file` input — drives the extra
 *  `file_picker` / `models.dart` imports and the `file_picker` pubspec dep. */
export function formHasFileField(spec: FlutterFormSpec): boolean {
  return spec.fields.some((f) => f.kind === "file");
}

/** True when ANY collected form hosts a `file` input.  The pubspec/Makefile
 *  gate: an in-form File field pulls `file_picker` exactly as a standalone
 *  `FileUpload` primitive does. */
export function formsUseFilePicker(forms: readonly FlutterFormSpec[]): boolean {
  return forms.some(formHasFileField);
}

/** The per-`file`-field pick + upload methods.  Each picks a file (with bytes —
 *  web needs `withData`), POSTs it as multipart to `/files`, and stores the
 *  returned `FileRef` in state.  Same contract as the standalone `FileUpload`
 *  page primitive (`pack.ts`), so both paths hit the one objectStore route. */
function filePickers(fields: readonly FlutterFormField[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f.kind !== "file") continue;
    const st = stateId(f.wireName);
    out.push(
      "",
      `  Future<void> ${pickerId(f.wireName)}() async {`,
      "    final picked = await FilePicker.platform.pickFiles(withData: true);",
      "    if (picked == null || picked.files.isEmpty) return;",
      "    final __file__0 = picked.files.single;",
      "    if (__file__0.bytes == null) return;",
      "    try {",
      "      final __request__0 = http.MultipartRequest('POST', apiUri('/files'))",
      "        ..files.add(http.MultipartFile.fromBytes('file', __file__0.bytes!, filename: __file__0.name));",
      "      final __response__0 = await http.Response.fromStream(await __request__0.send());",
      "      if (!mounted) return;",
      "      if (__response__0.statusCode >= 200 && __response__0.statusCode < 300) {",
      `        setState(() => ${st} = FileRef.fromJson(jsonDecode(__response__0.body) as Map<String, dynamic>));`,
      "      } else {",
      // Escaped template literal — the `${__response__0.statusCode}` stays Dart interp.
      "        setState(() => _formError = ServerErrors.fromResponse(__response__0.statusCode, __response__0.body).formLevel(const <String>[]));",
      "      }",
      "    } catch (e) {",
      "      if (mounted) setState(() => _formError = ServerIssue.unreachable);",
      "    }",
      "  }",
    );
  }
  return out;
}

/** The `dispose` overrides for text-backed controllers + scalar-array
 *  controller lists. */
function disposeBody(fields: readonly FlutterFormField[]): string[] {
  const out = fields.filter(isTextBacked).map((f) => `    ${ctrlId(f.wireName)}.dispose();`);
  for (const f of fields) {
    if (f.kind === "scalar-array") {
      out.push(`    for (final c in ${arrayCtrlsId(f.wireName)}) c.dispose();`);
    } else if (f.kind === "object-array") {
      // Only the text cells own a controller (`rowsId`); a bool / enum /
      // datetime slot is a plain value with nothing to dispose.
      out.push(
        `    for (final row in ${rowsId(f.wireName)}) { for (final c in row) { if (c is TextEditingController) c.dispose(); } }`,
      );
    }
  }
  return out;
}

/** A parsed input's submit value. */
function textWire(k: FormTextKind, optional: boolean, text: string): string {
  return `FormText.wire('${k}', ${optional}, ${text})`;
}

/** A fresh `TextEditingController` starting on `text` (empty when absent). */
function textController(text: string | undefined): string {
  return text ? `TextEditingController(text: '${dartStr(text)}')` : "TextEditingController()";
}

/** The Dart expression producing one field's submit value.  A blank REQUIRED
 *  input submits its kind's zero — `""`, `0`, `"0"` — never `null`. */
function fieldValueExpr(f: FlutterFormField): string {
  const ctrl = `${ctrlId(f.wireName)}.text`;
  switch (f.kind) {
    case "text":
      return f.required ? ctrl : `${ctrl}.isEmpty ? null : ${ctrl}`;
    case "number-int":
    case "number-double":
      return textWire(f.textKind ?? "decimal", !f.required, ctrl);
    case "bool":
      return stateId(f.wireName);
    case "enum":
      return stateId(f.wireName);
    case "fk-select":
      return stateId(f.wireName);
    case "datetime": {
      // An unpicked required date submits `""`, like the other frontends'
      // untouched date input.
      const picked = pickedWire(stateId(f.wireName), f.dateOnly);
      return f.required ? `${picked} ?? ''` : picked;
    }
    case "file":
      // The `{url,key,contentType,size}` object the backend's File column wants.
      return `${stateId(f.wireName)}?.toJson()`;
    case "scalar-array": {
      const ctrls = arrayCtrlsId(f.wireName);
      if (f.elementTextKind) {
        // Each typed item, parsed by the rule; a blank row drops out.
        return `${ctrls}.map((c) => c.text.trim()).where((s) => s.isNotEmpty).map((s) => FormText.wire('${f.elementTextKind}', false, s)).toList()`;
      }
      return `${ctrls}.map((c) => c.text).toList()`;
    }
    case "bool-array":
      // Already a `List<bool>`; copy so the submitted body never aliases the
      // live row state.
      return `${arrayValuesId(f.wireName)}.toList()`;
    case "enum-array":
    case "fk-multi":
      return `${arrayValuesId(f.wireName)}.toList()`;
    case "object-array": {
      const rows = rowsId(f.wireName);
      const entries = (f.objectFields ?? [])
        .map((sf, i) => `'${dartStr(sf.jsonKey)}': ${objectCellValueExpr(sf, i)}`)
        .join(", ");
      return `${rows}.map((row) => <String, dynamic>{${entries}}).toList()`;
    }
  }
}

/** One object-array CELL's submit value, read out of the row slot at `i`.
 *  Text / number cells hold a `TextEditingController` there and parse exactly
 *  like their flat twins (a `money` cell carries the typed digits through
 *  unparsed, RS-12; a blank required number submits its zero); bool / enum /
 *  datetime cells hold the value itself. */
function objectCellValueExpr(
  sf: NonNullable<FlutterFormField["objectFields"]>[number],
  i: number,
): string {
  const text = `(row[${i}] as TextEditingController).text`;
  switch (sf.kind) {
    case "number-int":
    case "number-double":
      return textWire(sf.textKind ?? "decimal", !sf.required, text);
    case "bool":
      return `row[${i}] as bool`;
    case "enum":
    case "fk-select":
      return `row[${i}] as String?`;
    case "datetime": {
      const picked = pickedWire(`(row[${i}] as DateTime?)`, sf.dateOnly);
      return sf.required ? `${picked} ?? ''` : picked;
    }
    default:
      return `(row[${i}] as TextEditingController).text`;
  }
}

/** One level of the request body under construction — the fields written
 *  directly at this level, plus the nested object keys below it, in first-seen
 *  order so the emitted body follows the declaration order. */
interface BodyNode {
  /** The presence flag gating this object (`null` when absent), if opt-in. */
  presence?: string;
  fields: FlutterFormField[];
  children: Map<string, BodyNode>;
  order: string[];
}

function newBodyNode(): BodyNode {
  return { fields: [], children: new Map(), order: [] };
}

/** The request-body assembly (`final body = <String, dynamic>{ … };`).  Fields
 *  flattened out of value objects re-nest under their `objectPath` — a PATH, not
 *  one key, because VO flattening is recursive (`addr.geo.lat` →
 *  `{'addr': {'geo': {'lat': …}}}`).  The tree is built first, so sibling leaves
 *  and sub-objects at the same level land in ONE literal. */
function bodyAssembly(fields: readonly FlutterFormField[]): string[] {
  const root = newBodyNode();
  for (const f of fields) {
    let node = root;
    let depth = 0;
    for (const key of f.objectPath ?? []) {
      let child = node.children.get(key);
      if (!child) {
        child = newBodyNode();
        node.children.set(key, child);
        node.order.push(key);
      }
      node = child;
      depth++;
      const g = f.presence?.find((p) => p.path.length === depth);
      if (g) node.presence = presenceId(g);
    }
    node.fields.push(f);
  }
  const emit = (node: BodyNode, indent: string): string[] => {
    const out: string[] = [];
    for (const f of node.fields) {
      out.push(`${indent}'${dartStr(f.jsonKey)}': ${fieldValueExpr(f)},`);
    }
    for (const key of node.order) {
      const child = node.children.get(key)!;
      const gate = child.presence ? `${child.presence} ? ` : "";
      out.push(`${indent}'${dartStr(key)}': ${gate}<String, dynamic>{`);
      out.push(...emit(child, `${indent}  `));
      out.push(`${indent}}${child.presence ? " : null" : ""},`);
    }
    return out;
  };
  return ["    final body = <String, dynamic>{", ...emit(root, "      "), "    };"];
}

/** The `validator:` argument fragment for a text/number input (or "" when the
 *  field needs no validation). */
function validatorArg(f: FlutterFormField): string {
  // Rules derived from the aggregate's `invariant`s (M-T1.16).  When a field
  // has none the one-liner arrow forms below are emitted UNCHANGED — this is
  // the byte-identical floor, and the block-bodied closure only appears on a
  // field that actually carries a constraint.
  const guards = f.rules ?? [];
  // Each message is the English literal, or in an i18n app the catalog lookup
  // `t('<code>', '<english>')` — evaluated every time the validator runs.
  const tr = f.translateMessages === true;
  const required = validatorMessage(tr, "field.missing", "Required");
  if (f.kind === "text") {
    const extra = ruleGuards(guards, ["text"], tr);
    if (extra.length === 0) {
      return f.blocksBlank
        ? `, validator: (v) => (v == null || v.trim().isEmpty) ? ${required} : null`
        : "";
    }
    return `, validator: (v) { final s = (v ?? '').trim(); ${blankArm(f, required)}${extra.join(" ")} return null; }`;
  }
  // A number or money input's text answers to the form text rule: `FormText`
  // refuses what the wire refuses (`1e5`, `NaN`, `12abc`, an out-of-range
  // integer) with the refusal's own code and message.
  const kind = f.textKind ?? (f.kind === "number-int" ? "int" : "decimal");
  const refused = tr ? "t(r.code, r.message, r.params)" : "r.message";
  const extra = ruleGuards(guards, ["text", "number"], tr);
  if (extra.length === 0 && !f.blocksBlank) {
    return `, validator: (v) { final r = FormText.refusal('${kind}', v); return r == null ? null : ${refused}; }`;
  }
  // A blank required number is its zero, the value the form submits.
  const value = f.rulesSkipBlank ? "num.parse(s)" : "s.isEmpty ? 0 : num.parse(s)";
  return (
    `, validator: (v) { final s = (v ?? '').trim(); ${blankArm(f, required)}` +
    `final r = FormText.refusal('${kind}', s); if (r != null) { return ${refused}; } ` +
    `${extra.length > 0 ? `final n = ${value}; ${extra.join(" ")} ` : ""}return null; }`
  );
}

/** The blank arm a rule-bearing validator opens with: a blocking input refuses
 *  its blank, an input whose rules skip the blank (`formRulesSkipBlank`)
 *  accepts it, and any other runs its rules on the blank value. */
function blankArm(f: FlutterFormField, required: string): string {
  if (f.blocksBlank) return `if (s.isEmpty) { return ${required}; } `;
  return f.rulesSkipBlank ? "if (s.isEmpty) { return null; } " : "";
}

/** The presence switch of an opt-in value-object group. */
function presenceSwitch(g: FlutterPresenceGroup): string {
  const label = dartStringLit(g.label);
  const flag = presenceId(g);
  return `Semantics(label: ${label}, child: SwitchListTile(key: const ValueKey(${dartStringLit(`${g.path.join(".")}-present`)}), title: const Text(${label}), value: ${flag}, onChanged: (v) => setState(() => ${flag} = v)))`;
}

/** The Flutter input widget for one field (a single build-children element). */
function fieldWidget(f: FlutterFormField): string {
  // A translated label is a runtime call, so nothing it feeds can be `const`.
  const label = f.labelExpr ?? `'${dartStr(f.label)}'`;
  const kw = f.labelExpr ? "" : "const ";
  const decoration = `${kw}InputDecoration(labelText: ${label})`;
  switch (f.kind) {
    case "text":
      return `TextFormField(controller: ${ctrlId(f.wireName)}, decoration: ${decoration}${validatorArg(f)})`;
    case "number-int":
    case "number-double":
      return `TextFormField(controller: ${ctrlId(f.wireName)}, keyboardType: TextInputType.number, decoration: ${decoration}${validatorArg(f)})`;
    case "bool":
      return `SwitchListTile(title: ${kw}Text(${label}), value: ${stateId(f.wireName)}, onChanged: (v) => setState(() => ${stateId(f.wireName)} = v))`;
    case "enum": {
      const items = (f.enumValues ?? [])
        .map(
          (v) =>
            `DropdownMenuItem(value: '${dartStr(v)}', child: Text(${f.optionExprs?.[v] ?? `'${dartStr(v)}'`}))`,
        )
        .join(", ");
      const itemsConst = f.optionExprs ? "" : "const ";
      // A required enum starts on its first value and has no blank to refuse.
      return `DropdownButtonFormField<String>(initialValue: ${stateId(f.wireName)}, decoration: ${decoration}, items: ${itemsConst}[${items}], onChanged: (v) => setState(() => ${stateId(f.wireName)} = v))`;
    }
    case "fk-select": {
      // Options load at runtime (`_<name>Options`); the label is the target's
      // derived `display` field, falling back to the row id.
      const items = `${optionsId(f.wireName)}.map((o) => DropdownMenuItem(value: o['id'] as String?, child: Text((o['display'] ?? o['id'] ?? '').toString()))).toList()`;
      const validator = f.blocksBlank
        ? `, validator: (v) => v == null ? ${validatorMessage(f.translateMessages === true, "field.missing", "Required")} : null`
        : "";
      // A record-seeded id is held before its options load; the dropdown only
      // shows it once an option carries it (an unmatched `initialValue` asserts).
      const initial = f.fromRecord
        ? `${optionsId(f.wireName)}.any((o) => o['id'] == ${stateId(f.wireName)}) ? ${stateId(f.wireName)} : null`
        : stateId(f.wireName);
      return `DropdownButtonFormField<String>(initialValue: ${initial}, decoration: ${decoration}, isExpanded: true, items: ${items}, onChanged: (v) => setState(() => ${stateId(f.wireName)} = v)${validator})`;
    }
    case "file":
      // A pick button + the current selection.  Not a `FormField`, so the
      // required check rides in `_submit` (`requiredFileGuards`) rather than the
      // `Form`'s validator sweep.
      return (
        `Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Row(children: <Widget>[` +
        `OutlinedButton.icon(icon: const Icon(Icons.upload_file), label: ${kw}Text(${label}), onPressed: ${pickerId(f.wireName)}), ` +
        `const SizedBox(width: 12), ` +
        `Expanded(child: Text(${stateId(f.wireName)}?.key ?? 'No file selected', overflow: TextOverflow.ellipsis)), ` +
        `]))`
      );
    case "datetime":
      return `InkWell(onTap: () async { final picked = await showDatePicker(context: context, initialDate: ${stateId(f.wireName)} ?? DateTime.now(), firstDate: DateTime(2000), lastDate: DateTime(2100)); if (picked != null) setState(() => ${stateId(f.wireName)} = picked); }, child: InputDecorator(decoration: ${decoration}, child: Text(${pickedWire(stateId(f.wireName), f.dateOnly)} ?? 'Select date')))`;
    case "scalar-array": {
      const ctrls = arrayCtrlsId(f.wireName);
      const kbd =
        f.elementKind === "number-int" || f.elementKind === "number-double"
          ? "keyboardType: TextInputType.number, "
          : "";
      // A labelled column of add/remove rows — one TextFormField per controller,
      // a trailing "Add" button that appends a fresh controller.
      return (
        `Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[` +
        `Padding(padding: const EdgeInsets.only(top: 8, bottom: 4), child: Text(${label}, style: Theme.of(context).textTheme.labelLarge)), ` +
        `...${ctrls}.asMap().entries.map((entry) => Padding(padding: const EdgeInsets.only(bottom: 4), child: Row(children: <Widget>[` +
        `Expanded(child: TextFormField(controller: entry.value, ${kbd}decoration: const InputDecoration(isDense: true))), ` +
        `IconButton(icon: const Icon(Icons.remove_circle_outline), onPressed: () => setState(() => ${ctrls}.removeAt(entry.key).dispose())), ` +
        `]))), ` +
        `Align(alignment: Alignment.centerLeft, child: TextButton.icon(icon: const Icon(Icons.add), label: ${sentenceText(f.translateMessages === true, sentenceChromeName("addValue", f.jsonKey))}, onPressed: () => setState(() => ${ctrls}.add(TextEditingController())))), ` +
        `])`
      );
    }
    case "bool-array": {
      // A repeatable CHECKBOX row list — the bool twin of `scalar-array`'s text
      // rows.  Each row edits `_<name>Values[i]` in place.
      const vals = arrayValuesId(f.wireName);
      const row = `Expanded(child: Checkbox(value: entry.value, onChanged: (v) => setState(() => ${vals}[entry.key] = v ?? false)))`;
      return arrayEditor(
        label,
        vals,
        row,
        `${vals}.add(false)`,
        `${vals}.removeAt(entry.key)`,
        sentenceText(f.translateMessages === true, sentenceChromeName("addValue", f.jsonKey)),
      );
    }
    case "enum-array": {
      // A repeatable DROPDOWN row list.  A new row seeds the first declared
      // value, so the list never carries a null the wire would reject.
      const vals = arrayValuesId(f.wireName);
      const values = f.enumValues ?? [];
      const items = values
        .map((v) => `DropdownMenuItem(value: '${dartStr(v)}', child: Text('${dartStr(v)}'))`)
        .join(", ");
      const seed = values.length > 0 ? `'${dartStr(values[0]!)}'` : "''";
      const row =
        `Expanded(child: DropdownButtonFormField<String>(initialValue: entry.value, isExpanded: true, ` +
        `decoration: const InputDecoration(isDense: true), items: const [${items}], ` +
        `onChanged: (v) => setState(() => ${vals}[entry.key] = v ?? ${seed})))`;
      return arrayEditor(
        label,
        vals,
        row,
        `${vals}.add(${seed})`,
        `${vals}.removeAt(entry.key)`,
        sentenceText(f.translateMessages === true, sentenceChromeName("addValue", f.jsonKey)),
      );
    }
    case "fk-multi": {
      const vals = arrayValuesId(f.wireName);
      const opts = optionsId(f.wireName);
      const tile =
        `CheckboxListTile(key: ValueKey('${dartStr(f.jsonKey)}-option-\${o['id']}'), dense: true, controlAffinity: ListTileControlAffinity.leading, ` +
        `title: Text((o['display'] ?? o['id'] ?? '').toString()), value: ${vals}.contains(o['id']), ` +
        `onChanged: (v) => setState(() { if (v == true) { if (!${vals}.contains(o['id'])) ${vals}.add(o['id'] as String); } else { ${vals}.remove(o['id']); } }))`;
      return (
        `Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[` +
        `Padding(padding: const EdgeInsets.only(top: 8, bottom: 4), child: Text(${label}, style: Theme.of(context).textTheme.labelLarge)), ` +
        `...${opts}.map((o) => ${tile}), ` +
        `])`
      );
    }
    case "object-array": {
      const rows = rowsId(f.wireName);
      const subs = f.objectFields ?? [];
      // One cell per VO sub-field, each reading its own slot in the row.
      const cells = subs.map((sf, i) => objectCellWidget(sf, i, f.wireName)).join(", ");
      const newRow = subs.map((sf) => newObjectCell(sf)).join(", ");
      return (
        `Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[` +
        `Padding(padding: const EdgeInsets.only(top: 8, bottom: 4), child: Text(${label}, style: Theme.of(context).textTheme.labelLarge)), ` +
        `...${rows}.asMap().entries.map((entry) { final row = entry.value; return Padding(padding: const EdgeInsets.only(bottom: 4), child: Row(children: <Widget>[` +
        `${cells}, ` +
        `IconButton(icon: const Icon(Icons.remove_circle_outline), onPressed: () => setState(() { final removed = ${rows}.removeAt(entry.key); for (final c in removed) { if (c is TextEditingController) c.dispose(); } })), ` +
        `])); }), ` +
        `Align(alignment: Alignment.centerLeft, child: TextButton.icon(icon: const Icon(Icons.add), label: ${sentenceText(f.translateMessages === true, sentenceChromeName("addItem", f.elementName ?? f.jsonKey))}, onPressed: () => setState(() => ${rows}.add(<dynamic>[${newRow}])))), ` +
        `])`
      );
    }
  }
}

/** The shared shape of a repeatable single-value row editor: a label, one row
 *  per element (built by `rowWidget`, which reads `entry.key` / `entry.value`),
 *  a remove button per row and a trailing "Add".  `scalar-array` keeps its own
 *  spelling (its rows are controller-backed); the bool / enum editors share
 *  this one so the two can't drift. */
function arrayEditor(
  label: string,
  listId: string,
  rowWidget: string,
  addExpr: string,
  removeExpr: string,
  addLabel: string,
): string {
  return (
    `Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[` +
    `Padding(padding: const EdgeInsets.only(top: 8, bottom: 4), child: Text(${label}, style: Theme.of(context).textTheme.labelLarge)), ` +
    `...${listId}.asMap().entries.map((entry) => Padding(padding: const EdgeInsets.only(bottom: 4), child: Row(children: <Widget>[` +
    `${rowWidget}, ` +
    `IconButton(icon: const Icon(Icons.remove_circle_outline), onPressed: () => setState(() => ${removeExpr})), ` +
    `]))), ` +
    `Align(alignment: Alignment.centerLeft, child: TextButton.icon(icon: const Icon(Icons.add), label: ${addLabel}, onPressed: () => setState(() => ${addExpr}))), ` +
    `])`
  );
}

/** One object-array CELL's widget, over the row slot at `i`.  Mirrors the flat
 *  scalar widgets, narrowed to a dense in-row form; `row` and `entry` are the
 *  locals the enclosing `.map` binds. */
function objectCellWidget(
  sf: NonNullable<FlutterFormField["objectFields"]>[number],
  i: number,
  wireName: string,
): string {
  const slot = `row[${i}]`;
  const lbl = sf.labelExpr ?? `'${dartStr(sf.label)}'`;
  switch (sf.kind) {
    case "bool":
      return (
        `Expanded(child: Row(mainAxisSize: MainAxisSize.min, children: <Widget>[` +
        `Checkbox(value: ${slot} as bool, onChanged: (v) => setState(() => ${slot} = v ?? false)), ` +
        `Flexible(child: Text(${lbl}, overflow: TextOverflow.ellipsis)), ` +
        `]))`
      );
    case "enum": {
      const items = (sf.enumValues ?? [])
        .map(
          (v) =>
            `DropdownMenuItem(value: '${dartStr(v)}', child: Text(${sf.optionExprs?.[v] ?? `'${dartStr(v)}'`}))`,
        )
        .join(", ");
      const itemsConst = sf.optionExprs ? "" : "const ";
      return (
        `Expanded(child: Padding(padding: const EdgeInsets.only(right: 4), child: ` +
        `DropdownButtonFormField<String>(initialValue: ${slot} as String?, isExpanded: true, ` +
        `decoration: InputDecoration(isDense: true, labelText: ${lbl}), items: ${itemsConst}[${items}], ` +
        `onChanged: (v) => setState(() => ${slot} = v))))`
      );
    }
    case "fk-select": {
      // The row cell's options load once per form (`_load<Field><Cell>Options`);
      // a seeded id shows only once an option carries it (an unmatched
      // `initialValue` asserts).
      const opts = cellOptionsId(wireName, sf);
      const items = `${opts}.map((o) => DropdownMenuItem(value: o['id'] as String?, child: Text((o['display'] ?? o['id'] ?? '').toString()))).toList()`;
      return (
        `Expanded(child: Padding(padding: const EdgeInsets.only(right: 4), child: ` +
        `DropdownButtonFormField<String>(initialValue: ${opts}.any((o) => o['id'] == ${slot}) ? ${slot} as String? : null, isExpanded: true, ` +
        `decoration: InputDecoration(isDense: true, labelText: ${lbl}), items: ${items}, ` +
        `onChanged: (v) => setState(() => ${slot} = v))))`
      );
    }
    case "datetime":
      return (
        `Expanded(child: Padding(padding: const EdgeInsets.only(right: 4), child: ` +
        `InkWell(onTap: () async { final picked = await showDatePicker(context: context, initialDate: ${slot} as DateTime? ?? DateTime.now(), firstDate: DateTime(2000), lastDate: DateTime(2100)); if (picked != null) setState(() => ${slot} = picked); }, ` +
        `child: InputDecorator(decoration: InputDecoration(isDense: true, labelText: ${lbl}), child: Text(${pickedWire(`(${slot} as DateTime?)`, sf.dateOnly)} ?? 'Select date', overflow: TextOverflow.ellipsis)))))`
      );
    default: {
      const kbd =
        sf.kind === "number-int" || sf.kind === "number-double"
          ? "keyboardType: TextInputType.number, "
          : "";
      return (
        `Expanded(child: Padding(padding: const EdgeInsets.only(right: 4), child: ` +
        `TextFormField(controller: ${slot} as TextEditingController, ${kbd}decoration: InputDecoration(isDense: true, labelText: ${lbl}))))`
      );
    }
  }
}

/** The fresh slot a new object-array row carries for one cell — the mirror of
 *  `objectCellWidget`'s read, so the two agree on what lives in the slot. */
function newObjectCell(sf: NonNullable<FlutterFormField["objectFields"]>[number]): string {
  switch (sf.kind) {
    case "bool":
      return "false";
    case "enum":
      return sf.zeroText ? `'${dartStr(sf.zeroText)}'` : "null";
    case "datetime":
    case "fk-select":
      return "null";
    default:
      return textController(sf.zeroText);
  }
}

/** The message of a required `File` input's guard: the whole sentence
 *  `chrome.fieldRequired.<input>`, a catalog lookup in a translatable app. */
function fileRequiredMessage(f: FlutterFormField): string {
  const name = sentenceChromeName("fieldRequired", f.jsonKey);
  const english = chromeMessage(name);
  return f.translateMessages === true
    ? dartTranslate(chromeKey(name), english)
    : `'${dartStr(english)}'`;
}

/** The required-file guards for a form's `file` inputs.  A `file` input is not a
 *  `FormField`, so the `Form`'s validator sweep never sees it — a required one is
 *  enforced here instead, with the same visible `_formError` banner a failed request
 *  uses. */
function requiredFileGuards(fields: readonly FlutterFormField[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f.kind !== "file" || !f.blocksBlank) continue;
    const cond = presenceCond(f.presence);
    out.push(
      `    if (${cond ? `${cond} && ` : ""}${stateId(f.wireName)} == null) {`,
      `      setState(() => _formError = ServerIssue.plain(${fileRequiredMessage(f)}));`,
      "      return;",
      "    }",
    );
  }
  return out;
}

/** The key a field's server error is filed under: the dot-path of the JSON
 *  pointer a 422 names it with (`/price/amount` → `price.amount`). */
function serverKey(f: FlutterFormField): string {
  return [...(f.objectPath ?? []), f.jsonKey].join(".");
}

/** The slot under a field where its rejected submit's message renders — a
 *  collection-`if`, so a field with no server error adds no widget. */
function serverFieldError(f: FlutterFormField): string {
  const key = `'${dartStr(serverKey(f))}'`;
  return (
    `if (_serverErrors?.fields[${key}] != null) Padding(padding: const EdgeInsets.only(bottom: 8), ` +
    `child: Text(_serverErrors!.fields[${key}]!.text, style: TextStyle(color: Theme.of(context).colorScheme.error))),`
  );
}

/** The marker a page's source carries when it calls the refusal toast; the
 *  import of `forms.dart` and the toast helpers' emission both key off it. */
export const FLUTTER_REFUSAL_TOAST_MARKER = "showRefusalToast(";

/** The refused-button toast: the message a refused form shows (`ServerIssue`),
 *  in a SnackBar the accessibility tree carries as `refusal-toast`.  A
 *  `DestroyForm` and an `Action` button call it from the response they got;
 *  the page stays as it was. */
const REFUSAL_TOAST_DART = `

/// The refusal a non-2xx answer carries, as the one message a toast shows.
ServerIssue refusalOf(int status, String body) =>
    ServerErrors.fromResponse(status, body).formLevel(const <String>[]) ?? ServerIssue.unreachable;

/// Show a refused button's message in a toast; the page is left as it was.
void showRefusalToast(BuildContext context, ServerIssue issue) {
  final messenger = ScaffoldMessenger.maybeOf(context);
  if (messenger == null) return;
  final text = issue.text;
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      duration: const Duration(seconds: 6),
      content: Semantics(identifier: ${dartStringLit(REFUSAL_TOAST_TESTID)}, liveRegion: true, label: text, child: ExcludeSemantics(child: Text(text))),
    ));
}`;

/** `ServerErrors` — a rejected submit, decoded from the backend's RFC 7807
 *  ProblemDetails.  Each `errors[]` entry whose JSON pointer names a field is
 *  filed under the field's dot-path (the form renders it under that field); a
 *  pointer-less entry, or the problem's `detail`/`title` when there is no
 *  `errors[]`, is the form-level message.  The Dart twin of the React
 *  projects' `apply-server-errors.ts`; emitted once into `lib/forms.dart`. */
export function serverErrorsDart(i18n: boolean, toast = false): string {
  const text = i18n
    ? `    if (code.isEmpty) return message;
    try {
      return t(key, message, params);
    } catch (_) {
      return message;
    }`
    : "    return message;";
  // The two-step lookup: a refusal that concerns one aggregate names it in
  // `params.type`, and the catalog may carry that aggregate's own sentence.
  const keyGetter = i18n
    ? `

  /// The catalog key this refusal is localized by: its aggregate's own sentence
  /// (\`<type>.problem.<class>\`, the aggregate named by \`params.type\`) when the
  /// active catalog carries one, else its code.
  String get key {
    final type = params?['type'];
    if (type is String && code.startsWith('problem.') && hasMessage('$type.$code')) return '$type.$code';
    return code;
  }`
    : "";
  return `/// One refusal message: the catalog \`code\` the server sent ('' when there is
/// none), its English \`message\`, and the \`params\` its placeholders name.
class ServerIssue {
  const ServerIssue(this.code, this.message, [this.params]);
  const ServerIssue.plain(this.message) : code = '', params = null;

  /// The submit got no answer from the server: the chrome sentence, localized.
  static const ServerIssue unreachable = ${
    i18n
      ? `ServerIssue(${dartStringLit(chromeKey(UNREACHABLE_CHROME))}, ${dartStringLit(chromeMessage(UNREACHABLE_CHROME))})`
      : `ServerIssue.plain(${dartStringLit(chromeMessage(UNREACHABLE_CHROME))})`
  };

  final String code;
  final String message;
  final Map<String, Object>? params;

  /// The message in the active locale, computed when the form RENDERS.
  String get text {
${text}
  }${keyGetter}

  static Map<String, Object>? paramsOf(Object? raw) {
    if (raw is! Map) return null;
    return <String, Object>{for (final e in raw.entries) if (e.value != null) '\${e.key}': e.value as Object};
  }
}

/// A rejected submit, decoded from the backend's RFC 7807 ProblemDetails, decoded from the backend's RFC 7807 ProblemDetails:
/// field messages keyed by the dot-path of the JSON pointer naming the field,
/// and the form-level message.
class ServerErrors {
  const ServerErrors(this.fields, this.form);

  final Map<String, ServerIssue> fields;
  final ServerIssue? form;

  /// The problem code a status answers when the body names none.
  static String _statusCode(int status) {
    switch (status) {
${Object.entries(STATUS_PROBLEM_CODE)
  .map(([st, code]) => `      case ${st}:\n        return ${dartStringLit(code)};`)
  .join("\n")}
      default:
        return ${dartStringLit(FALLBACK_PROBLEM_CODE)};
    }
  }

  /// Decode a non-2xx response.  A 422 carrying field errors files each under
  /// its field; every other answer is ONE form-level message.
  static ServerErrors fromResponse(int status, String body) {
    Object? decoded;
    try {
      decoded = jsonDecode(body);
    } catch (_) {
      decoded = null;
    }
    final fields = <String, ServerIssue>{};
    ServerIssue? form;
    if (decoded is Map<String, dynamic>) {
      final entries = decoded['errors'];
      if (status == 422 && entries is List) {
        for (final entry in entries) {
          if (entry is! Map) continue;
          final message = entry['message'];
          if (message is! String || message.isEmpty) continue;
          final pointer = entry['pointer'];
          final path = pointer is String ? _pointerToPath(pointer) : '';
          final code = entry['code'];
          final issue = ServerIssue(code is String ? code : '', message, ServerIssue.paramsOf(entry['params']));
          if (path.isEmpty) {
            form ??= issue;
          } else {
            fields[path] = issue;
          }
        }
      }
      if (fields.isEmpty && form == null) {
        final detail = decoded['detail'];
        final title = decoded['title'];
        final code = decoded['code'];
        final english = (detail is String && detail.isNotEmpty)
            ? detail
            : ((title is String && title.isNotEmpty) ? title : null);
        if (english != null) {
          form = ServerIssue(code is String ? code : _statusCode(status), english, ServerIssue.paramsOf(decoded['params']));
        }
      }
    }
    if (fields.isEmpty && form == null) form = ServerIssue(_statusCode(status), 'Request failed ($status)');
    return ServerErrors(fields, form);
  }

  /// The form-level message, or else a field message whose pointer names no
  /// field the form renders (\`rendered\`) — no rejection goes unseen.
  ServerIssue? formLevel(List<String> rendered) {
    if (form != null) return form;
    for (final entry in fields.entries) {
      if (!rendered.contains(entry.key)) return entry.value;
    }
    return null;
  }

  /// A JSON pointer (RFC 6901) as a dot-path; '' for the whole document.
  static String _pointerToPath(String pointer) {
    if (!pointer.startsWith('/')) return pointer;
    return pointer.substring(1).split('/').map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~')).join('.');
  }
}${toast ? REFUSAL_TOAST_DART : ""}`;
}

/** The `_submit` method for a fields-bearing (create / operation) form. */
function submitMethod(spec: FlutterFormSpec, invalidates: boolean): string[] {
  // A param-less form has no field to point at: its rejection is all banner.
  const hasSlots = spec.fields.length > 0;
  const gate =
    spec.fields.length > 0 ? "    if (!(_formKey.currentState?.validate() ?? false)) return;" : "";
  return [
    "  Future<void> _submit() async {",
    ...(gate ? [gate] : []),
    ...requiredFileGuards(spec.fields),
    "    setState(() {",
    "      _submitting = true;",
    "      _formError = null;",
    ...(hasSlots ? ["      _serverErrors = null;"] : []),
    "    });",
    ...bodyAssembly(spec.fields),
    "    try {",
    `      final __response__0 = await http.post(apiUri('${spec.pathExpr}'),`,
    // #27 / F-023 — a `versioned` update carries the loaded record's version as
    // a QUOTED entity-tag (RFC 9110 §8.8.3, the spelling every backend parses),
    // so a concurrent edit is refused (409/412) instead of silently overwritten.
    spec.ifMatch
      ? "          headers: {'Content-Type': 'application/json', if (widget.expectedVersion != null) 'If-Match': '\"${widget.expectedVersion}\"'},"
      : "          headers: const {'Content-Type': 'application/json'},",
    "          body: jsonEncode(body));",
    "      if (__response__0.statusCode >= 200 && __response__0.statusCode < 300) {",
    "        if (!mounted) return;",
    ...invalidateCall(spec, invalidates),
    // A run that created a record opens it in place of the form.
    spec.resultSegment
      ? `        Navigator.of(context).pushReplacementNamed('/${spec.resultSegment}/\${jsonDecode(__response__0.body) as String}');`
      : "        Navigator.of(context).pop();",
    "        return;",
    "      }",
    // A rejection lands at the fields its ProblemDetails pointers name; the
    // rest is the banner's form-level message.
    ...(hasSlots
      ? [
          "      final server = ServerErrors.fromResponse(__response__0.statusCode, __response__0.body);",
          "      setState(() {",
          "        _serverErrors = server;",
          "        _formError = server.formLevel(_fieldNames);",
          "      });",
        ]
      : [
          "      setState(() => _formError = ServerErrors.fromResponse(__response__0.statusCode, __response__0.body).formLevel(const <String>[]));",
        ]),
    "    } catch (e) {",
    "      setState(() => _formError = ServerIssue.unreachable);",
    "    } finally {",
    "      if (mounted) setState(() => _submitting = false);",
    "    }",
    "  }",
  ];
}

/** The cache drop a successful write runs before it closes: the operated-on
 *  aggregate's reads, or every read for a workflow.  Absent when the ui issues
 *  no reads (`lib/providers.dart` does not exist). */
function invalidateCall(spec: FlutterFormSpec, invalidates: boolean): string[] {
  if (!invalidates) return [];
  return [
    spec.invalidatesAllReads
      ? "        invalidateQueries(context);"
      : `        invalidateQueries(context, '${dartStr(spec.aggregate)}');`,
  ];
}

/** The `_submit` method for a destroy form (no fields, a DELETE).  A refusal
 *  — or no answer at all — is a toast; the form has no message of its own. */
function destroySubmitMethod(spec: FlutterFormSpec, invalidates: boolean): string[] {
  return [
    "  Future<void> _submit() async {",
    "    setState(() => _submitting = true);",
    "    try {",
    `      final __response__0 = await http.delete(apiUri('${spec.pathExpr}'));`,
    "      if (__response__0.statusCode >= 200 && __response__0.statusCode < 300) {",
    "        if (!mounted) return;",
    ...invalidateCall(spec, invalidates),
    "        Navigator.of(context).pop();",
    "        return;",
    "      }",
    // The problem's own sentence ("Order is still referenced …").
    "      if (mounted) showRefusalToast(context, refusalOf(__response__0.statusCode, __response__0.body));",
    "    } catch (e) {",
    "      if (mounted) showRefusalToast(context, ServerIssue.unreachable);",
    "    } finally {",
    "      if (mounted) setState(() => _submitting = false);",
    "    }",
    "  }",
  ];
}

/** The submit button element for a form's build children. */
function submitButton(spec: FlutterFormSpec): string {
  const label = spec.submitExpr ?? `'${dartStr(spec.submitLabel)}'`;
  const kw = spec.submitExpr ? "" : "const ";
  const style = spec.destructive
    ? "style: ElevatedButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error, foregroundColor: Theme.of(context).colorScheme.onError), "
    : "";
  // The button itself can't be const (its `onPressed` closes over `_submit`), but
  // its literal-text child can.
  const guard = spec.gateProbe ? "(_submitting || widget.blocked)" : "_submitting";
  return `ElevatedButton(${style}onPressed: ${guard} ? null : _submit, child: ${kw}Text(${label}))`;
}

/** Emit one form widget class (a `StatefulWidget` + its `State`). */
export function renderFormWidget(spec: FlutterFormSpec, invalidates = false): string {
  const w = spec.widgetName;
  // A session-prefilled input's value, passed in by the hosting page.
  const prefillParams = spec.fields
    .filter((f) => f.clientPrefill === "session" && !f.objectPath)
    .map(prefillParam);
  const prefillArgs = prefillParams.map((p) => `, this.${p}`).join("");
  const ctorArgs =
    spec.needsId || spec.gateProbe
      ? `{super.key, required this.id${spec.ifMatch ? ", this.expectedVersion" : ""}${spec.gateProbe ? ", this.blocked = false" : ""}${spec.takesRecord ? ", this.record" : ""}${prefillArgs}}`
      : `{super.key${prefillArgs}}`;
  const idField = spec.needsId || spec.gateProbe ? ["  final String id;"] : [];
  for (const p of prefillParams) idField.push(`  final Object? ${p};`);
  // The loaded record's `version` (the `versioned` capability's synthetic `int`
  // token), threaded in by the call site for the `If-Match` precondition.
  if (spec.ifMatch) idField.push("  final int? expectedVersion;");
  // A `when`-gated op: the call site passes the `can_<op>` probe's verdict.
  if (spec.gateProbe) idField.push("  final bool blocked;");
  // The loaded record's wire map, seeding the inputs (`recordSeeds`).
  if (spec.takesRecord) idField.push("  final Map<String, dynamic>? record;");

  const errorBanner =
    "        if (_formError != null)\n" +
    "          Padding(padding: const EdgeInsets.only(bottom: 8), child: Semantics(identifier: " +
    dartStringLit(`${spec.testid}${FORM_ERROR_TESTID_SUFFIX}`) +
    ", liveRegion: true, child: Text(_formError!.text, style: TextStyle(color: Theme.of(context).colorScheme.error)))),";
  const emittedGroups = new Set<string>();
  const inputChildren = spec.fields.flatMap((f) => {
    const out: string[] = [];
    (f.presence ?? []).forEach((g, i) => {
      if (emittedGroups.has(g.id)) return;
      emittedGroups.add(g.id);
      const outer = presenceCond(f.presence?.slice(0, i));
      out.push(`        ${outer ? `if (${outer}) ` : ""}${presenceSwitch(g)},`);
    });
    const cond = presenceCond(f.presence);
    const gate = cond ? `if (${cond}) ` : "";
    out.push(`        ${gate}${fieldWidget(f)},`, `        ${gate}${serverFieldError(f)}`);
    return out;
  });
  const submitChild = `        ${submitButton(spec)},`;

  let buildBody: string[];
  if (spec.kind === "destroy") {
    buildBody = [
      "    return Column(",
      "      crossAxisAlignment: CrossAxisAlignment.start,",
      "      mainAxisSize: MainAxisSize.min,",
      "      children: <Widget>[",
      submitChild,
      "      ],",
      "    );",
    ];
  } else {
    buildBody = [
      "    return Form(",
      "      key: _formKey,",
      "      child: Column(",
      "        crossAxisAlignment: CrossAxisAlignment.start,",
      "        mainAxisSize: MainAxisSize.min,",
      "        children: <Widget>[",
      ...inputChildren.map((c) => `  ${c}`),
      `  ${errorBanner}`,
      `  ${submitChild}`,
      "        ],",
      "      ),",
      "    );",
    ];
  }

  const stateMembers: string[] = [];
  if (spec.kind !== "destroy") stateMembers.push("  final _formKey = GlobalKey<FormState>();");
  stateMembers.push(...stateDecls(spec.fields));
  stateMembers.push("  bool _submitting = false;");
  if (spec.kind !== "destroy") stateMembers.push("  ServerIssue? _formError;");
  if (spec.kind !== "destroy" && spec.fields.length > 0) {
    // The last rejected submit, and the field keys this form renders a slot for.
    stateMembers.push("  ServerErrors? _serverErrors;");
    stateMembers.push(
      `  static const _fieldNames = <String>[${spec.fields.map((f) => `'${dartStr(serverKey(f))}'`).join(", ")}];`,
    );
  }

  const initState = fkLoaders(spec.fields);
  const initStateBlock = initState.length > 0 ? ["", ...initState] : [];

  const dispose = disposeBody(spec.fields);
  const disposeOverride =
    dispose.length > 0
      ? ["", "  @override", "  void dispose() {", ...dispose, "    super.dispose();", "  }"]
      : [];

  const submit =
    spec.kind === "destroy"
      ? destroySubmitMethod(spec, invalidates)
      : submitMethod(spec, invalidates);
  const pickers = filePickers(spec.fields);

  return lines(
    // LOUD form-field drop markers (M-A) — Dart line comments, zero compile risk,
    // parseable by the parity lint.  Precede the class so the omission is visible
    // at the widget it belongs to.
    ...spec.dropped,
    `class ${w} extends StatefulWidget {`,
    ...idField,
    `  const ${w}(${ctorArgs});`,
    "",
    "  @override",
    `  State<${w}> createState() => _${w}State();`,
    "}",
    "",
    `class _${w}State extends State<${w}> {`,
    ...stateMembers,
    ...initStateBlock,
    ...disposeOverride,
    "",
    ...submit,
    ...pickers,
    "",
    "  @override",
    "  Widget build(BuildContext context) {",
    ...buildBody,
    "  }",
    "}",
  );
}

/** True when a rendered widget calls the generated translation runtime `t(…)`
 *  (the lookbehind keeps `Text(` / `.set(` / identifiers ending in `t` out). */
function callsTranslate(dart: string): boolean {
  return /(?<![\w.$])t\('/.test(dart);
}

/** Emit `lib/forms.dart` — every form widget a ui hosts.  Returns "" when the
 *  ui hosts no forms (the caller then emits no file). */
export function renderFormsFile(
  forms: readonly FlutterFormSpec[],
  /** True when the deployable authenticates its api calls — `auth: ui` against
   *  an `auth: required` target with a declared `user { }`.  The generated
   *  library then imports the credentialed `api_client.dart` drop-in instead of
   *  `package:http/http.dart`, which credentials EVERY call site at once
   *  (D-FLUTTER-BEARER).  False keeps the emitted bytes identical. */
  credentialed = false,
  /** True when the ui ships `lib/i18n.dart`: the server's refusals localize by
   *  code through its `t`. */
  i18n = false,
  /** True when the ui issues reads (`lib/providers.dart` exists): a successful write
   *  drops the cached reads it made stale. */
  invalidatesReads = false,
  /** True when a destroy form or a page's `Action` button shows a refusal in a
   *  toast: the file then carries the toast helpers, and exists even when the
   *  ui hosts no form. */
  refusalToast = false,
): string {
  if (forms.length === 0 && !refusalToast) return "";
  const blocks = forms.map((f) => renderFormWidget(f, invalidatesReads));
  // A `file` input picks through `file_picker` and reifies the uploaded
  // `FileRef` from `models.dart`; a File-free form set keeps its old import
  // list byte-identical.
  const usesFile = formsUseFilePicker(forms);
  return `${lines(
    "// Form widgets — one self-contained StatefulWidget per CreateForm /",
    "// OperationForm / DestroyForm a ui hosts.  Each POSTs/DELETEs over",
    "// package:http and pops the route on success.  Generated by the Loom",
    "// Flutter target; do not edit.",
    "",
    "import 'dart:convert';",
    "",
    ...(usesFile ? ["import 'package:file_picker/file_picker.dart';"] : []),
    "import 'package:flutter/material.dart';",
    ...(forms.length > 0 ? [flutterHttpImport(credentialed)] : []),
    "",
    ...(forms.length > 0 ? ["import 'config.dart';"] : []),
    ...(i18n || blocks.some(callsTranslate) ? ["import 'i18n.dart';"] : []),
    ...(usesFile ? ["import 'models.dart';"] : []),
    // Only a form invalidates reads; the toast helpers alone never do.
    ...(invalidatesReads && forms.length > 0 ? ["import 'providers.dart';"] : []),
    ...(blocks.some((b) => b.includes("FormText.")) ? ["import 'form_text.dart';"] : []),
    "",
    ...blocks.flatMap((b, i) => (i === 0 ? [b] : ["", b])),
    ...(blocks.length > 0 ? [""] : []),
    serverErrorsDart(i18n, refusalToast),
  )}\n`;
}

/** `lib/gates.dart` — one Riverpod probe per `when`-gated public operation of
 *  the deployable's aggregates, over its `GET /<plural>/{id}/can_<op>`
 *  companion.  Every op trigger (`OperationForm` dialog, `Action` button)
 *  watches its probe, so it lives beside neither the forms nor the reads: a
 *  page with an `Action` and no form must still reach it.  `autoDispose`, so a
 *  page re-entered after a mutation re-queries rather than reading a stale
 *  verdict.  `""` when no operation is gated (no file is emitted). */
export function renderGatesFile(
  aggregates: readonly WalkerAggregate[],
  credentialed = false,
): string {
  const blocks = aggregates.flatMap((agg) =>
    agg.operations
      .filter((op) => op.visibility === "public" && op.gated)
      .map((op) => {
        const path = `/${routeSegmentFor(agg.name)}/$id/can_${op.segment}`;
        return [
          `final ${canProbeProviderName(agg.name, op.name)} = FutureProvider.autoDispose.family<bool, String>((ref, id) async {`,
          `  final __response__0 = await http.get(apiUri('${path}'));`,
          "  if (__response__0.statusCode != 200) {",
          `    throw Exception('GET ${path} failed (\${__response__0.statusCode})');`,
          "  }",
          "  return (jsonDecode(__response__0.body) as Map<String, dynamic>)['allowed'] == true;",
          "});",
        ].join("\n");
      }),
  );
  if (blocks.length === 0) return "";
  return `${lines(
    "// `can_<op>` probes — one per `when`-gated operation.  An op trigger",
    "// watches its probe and disables while it answers `allowed: false`.",
    "// Generated by the Loom Flutter target; do not edit.",
    "",
    "import 'dart:convert';",
    "",
    "import 'package:flutter_riverpod/flutter_riverpod.dart';",
    flutterHttpImport(credentialed),
    "",
    "import 'config.dart';",
    "",
    ...blocks.flatMap((b, i) => (i === 0 ? [b] : ["", b])),
  )}\n`;
}
