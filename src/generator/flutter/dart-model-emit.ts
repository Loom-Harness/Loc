// Dart wire-model emitter for the Flutter frontend — the Dart analogue of
// `feliz/wire.ts`'s record + Thoth-decoder blocks and of the React/Svelte zod
// schemas.  One `class` per aggregate / entity-part / value-object / event /
// payload (DTO) wire shape, read off the Frontend Contract: an aggregate's or
// part's declared response record, a value object's fields and derived
// members, a record's fields — the same field set, in the same order, as every
// other target's wire contract.
//
// Each class has: `final` fields typed via `dart-types.ts`, a `const`
// constructor, and hand-written `factory X.fromJson(...)` / `toJson()` — no
// `json_serializable` / `build_runner` codegen needed.
//
// Discriminated payload unions (`payload Foo = A | B`, and `A or B` in any
// transport position) emit a Dart-3 `sealed class` hierarchy: a `sealed class
// <Union>` base with a `switch`-based `factory fromJson` keyed on the `type`
// discriminator, plus one `final class <Union><Tag> extends <Union>` per
// variant (each carrying its own `final` fields + `const` ctor + `toJson`).
// Because the base is `sealed`, a Dart-3 `switch` over an instance is
// exhaustive with no default — the payoff that mirrors Loom's `match`.  See
// `renderDartUnion`; the record/scalar/`none` variant shapes are the ones the
// shared `unionMembers` resolver gives every backend's tagged union.

import type {
  ContractProjection,
  ContractRecord,
  ContractValueObject,
  ContractWorkflow,
  FrontendContract,
} from "../../ir/contract/frontend-contract.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type { TypeIR, WireField } from "../../ir/types/loom-ir.js";
import {
  AUDIT_ENTRY_TYPE,
  AUDIT_FIELD_CHANGE_TYPE,
  auditEntryWireShape,
  auditFieldChangeWireShape,
} from "../../ir/util/audit-wire.js";
import type { ContractResponse } from "../../ir/util/declared-response.js";
import { lines } from "../../util/code-builder.js";
import { upperFirst } from "../../util/naming.js";
import { responseWireType } from "../_frontend/api-module.js";
import { clientAggregates, clientProjections, clientWorkflows } from "../_frontend/contract.js";
import { contractUsesProvenance } from "../_frontend/usage-flags.js";
import type { UnionMember } from "../_payload/union-wire.js";
import { dartMember } from "./dart-member.js";
import {
  DART_PROVENANCED,
  dartFromJson,
  dartToJson,
  dartType,
  isIdentityJson,
} from "./dart-types.js";

/** One field of a Dart wire model — the JSON key (kept verbatim from the wire
 *  shape), its domain type, and whether it is optional (nullable). */
export interface DartField {
  name: string;
  type: TypeIR;
  optional: boolean;
}

/** A Dart wire model — a class name + its ordered fields.  The neutral shape
 *  every collector produces and `renderDartModel` consumes. */
export interface DartRecord {
  className: string;
  fields: DartField[];
  /** Read-only wire model — never the target of a nested page-state write, so
   *  skip the `copyWith`.  Load-bearing for the audit models: `copyWith` spells
   *  every param as the nullable `<T>?`, and a `json` field's Dart type is
   *  `dynamic` — `dynamic?` is an `unnecessary_question_mark` analyzer error
   *  under flutter_lints, not just noise. */
  omitCopyWith?: boolean;
}

/** Peel a single `optional` layer (optionality is carried by `DartField`). */
function base(t: TypeIR): TypeIR {
  return t.kind === "optional" ? t.inner : t;
}

/** The Dart type spelling for a field — `dartType` of the peeled base, with the
 *  `?` the `DartField.optional` flag carries appended ONLY when the base
 *  spelling isn't already nullable.  A `File` primitive spells `FileRef?` on its
 *  own (`dart-types.ts` — a File holds a FileRef-or-nothing), so blindly
 *  appending produced the non-parsing `FileRef??`.  Mirrors the sibling
 *  `buildStateFields` rule in `riverpod-emit.ts` (`dt.endsWith("?")`).
 *
 *  `dynamic` (a `json` field, and the `Provenanced` carrier's `lineage`) counts
 *  as already-nullable for the same reason: `dynamic?` is legal Dart but the
 *  analyzer calls it `unnecessary_question_mark`, a WARNING in every generated
 *  model that carries one. */
function dartFieldType(f: DartField): string {
  const dt = dartType(base(f.type));
  return f.optional && !dt.endsWith("?") && dt !== "dynamic" ? `${dt}?` : dt;
}

/** Whether the field's DART type is nullable — the only correct test for
 *  null-guarding `fromJson` / `toJson`.  The IR `optional` flag is NOT it: a
 *  required `File` field is non-optional on the wire yet nullable in Dart, and
 *  keying off `optional` emitted `blob.toJson()` on a nullable receiver. */
function isNullableField(f: DartField): boolean {
  return dartFieldType(f).endsWith("?");
}

/** The `final <type> <name>;` field declaration line. */
function fieldDecl(f: DartField): string {
  return `  final ${dartFieldType(f)} ${dartMember(f.name)};`;
}

/** The constructor parameter for a field — `required this.x` for a required
 *  field, `this.x` for an optional (nullable) one. */
function ctorParam(f: DartField): string {
  const n = dartMember(f.name);
  return f.optional ? `    this.${n},` : `    required this.${n},`;
}

/** The `fromJson` entry decoding one field out of the JSON map. */
function fromJsonEntry(f: DartField): string {
  const access = `json['${f.name}']`;
  if (isNullableField(f)) {
    return `        ${dartMember(f.name)}: ${access} == null ? null : ${dartFromJson(base(f.type), access)},`;
  }
  return `        ${dartMember(f.name)}: ${dartFromJson(f.type, access)},`;
}

/** The `toJson` entry encoding one field into the JSON map. */
function toJsonEntry(f: DartField): string {
  // The JSON KEY stays the wire name; only the Dart member is respelled.
  const n = dartMember(f.name);
  if (isNullableField(f) && !isIdentityJson(base(f.type))) {
    return `        '${f.name}': ${n} == null ? null : ${dartToJson(base(f.type), `${n}!`)},`;
  }
  return `        '${f.name}': ${dartToJson(f.type, n)},`;
}

/** The `copyWith` parameter type for a field — always the nullable form so an
 *  omitted arg keeps `this` (`field ?? this.field`).  A field that is already
 *  optional keeps its single `?`. */
function copyWithParam(f: DartField): string {
  const t = dartFieldType(f);
  return `    ${t.endsWith("?") || t === "dynamic" ? t : `${t}?`} ${dartMember(f.name)},`;
}

/** The `copyWith` body entry — `field: field ?? this.field`. */
function copyWithEntry(f: DartField): string {
  const n = dartMember(f.name);
  return `        ${n}: ${n} ?? this.${n},`;
}

/** The `copyWith({...}) => X(...)` method lines for a wire model — the immutable
 *  rebuild a nested page-state write (`order.shipping.zip := v`) folds into
 *  (`state.order.copyWith(shipping: …)`).  Mirrors the `<Page>State` copyWith
 *  shape (`renderStateDataClass`); an omitted arg keeps the current value, so a
 *  write can't clear a field to null — the nested-write use never needs to. */
function copyWithMethod(className: string, fields: readonly DartField[]): string[] {
  if (fields.length === 0) return [];
  return [
    "",
    `  ${className} copyWith({`,
    ...fields.map(copyWithParam),
    "  }) =>",
    `      ${className}(`,
    ...fields.map(copyWithEntry),
    "      );",
  ];
}

/** Emit one Dart wire-model `class` — `final` fields, a `const` constructor,
 *  and hand-written `fromJson` / `toJson`. */
export function renderDartModel(record: DartRecord): string {
  const { className, fields } = record;
  return lines(
    `class ${className} {`,
    ...fields.map(fieldDecl),
    "",
    `  const ${className}({`,
    ...fields.map(ctorParam),
    "  });",
    "",
    `  factory ${className}.fromJson(Map<String, dynamic> json) => ${className}(`,
    ...fields.map(fromJsonEntry),
    "      );",
    "",
    "  Map<String, dynamic> toJson() => {",
    ...fields.map(toJsonEntry),
    "      };",
    ...(record.omitCopyWith ? [] : copyWithMethod(className, fields)),
    "}",
  );
}

// ---------------------------------------------------------------------------
// Collectors — contract record → `DartRecord`, each off the declared wire.
// ---------------------------------------------------------------------------

function toDartField(w: { name: string; type: TypeIR; optional: boolean }): DartField {
  return { name: w.name, type: w.type, optional: w.optional || w.type.kind === "optional" };
}

/** The wire rows of an aggregate's or part's declared response record: a
 *  containment reads as the part it projects, a provenanced field as its
 *  `Provenanced<T>` carrier. */
function responseRows(r: ContractResponse): DartField[] {
  return r.fields.map((f) =>
    toDartField({ name: f.name, type: responseWireType(f), optional: f.optional }),
  );
}

/** The Dart wire model for an aggregate or entity part: the rows of its
 *  declared `<Entity>Response` record (a `provenanced` property's lineage rides
 *  inside its own `Provenanced<T>` field). */
export function dartRecordForResponse(r: ContractResponse): DartRecord {
  return { className: upperFirst(r.entity), fields: responseRows(r) };
}

/** The Dart wire model for a value object: its fields, then its derived
 *  members. */
export function dartRecordForValueObject(vo: ContractValueObject): DartRecord {
  return {
    className: upperFirst(vo.name),
    fields: [...vo.fields, ...vo.derived].map(toDartField),
  };
}

/** The Dart wire model for an event or a record-shaped payload (command /
 *  query / response / error DTO): its fields, no synthesized id.  Null for a
 *  discriminated *union* payload — those emit a whole `sealed class` hierarchy
 *  via `renderDartUnion`, not a single record. */
export function dartRecordForRecord(p: ContractRecord): DartRecord | null {
  if (p.variants) return null;
  return { className: upperFirst(p.name), fields: p.fields.map(toDartField) };
}

/** The Dart wire model for a query-time PROJECTION's row.
 *
 *  `<Proj>Row`, off the SAME row the backend's row DTO and every other
 *  frontend's row type are built from — which is the whole reason a projection
 *  read needs no wire negotiation per frontend.  Named `…Row` rather than after
 *  the projection so it never collides with an aggregate of the same name, and
 *  matching what the JS clients call the object inside their `Response`. */
export function dartRecordForProjection(proj: ContractProjection): DartRecord {
  return { className: `${upperFirst(proj.name)}Row`, fields: proj.fields.map(toDartField) };
}

/** The Dart class an observable workflow's instance row decodes into
 *  (`BookInstance`) — the row `GET /workflows/<wf>/instances[/{id}]` serves,
 *  and the name the read providers in `providers.dart` decode through. */
export function workflowInstanceClass(workflow: string): string {
  return `${upperFirst(workflow)}Instance`;
}

/** The Dart wire model for an observable workflow's instance row, off the same
 *  instance shape the backends serve and every other frontend types its
 *  `<Wf>Instance` row from.  The correlation token is a string on the wire
 *  whatever its declared type (the JS clients parse it `z.string()`).
 *  Read-only: no page state ever holds one, so it carries no `copyWith`. */
function dartRecordForWorkflowInstance(wf: ContractWorkflow): DartRecord | null {
  if (!wf.instance || wf.instance.length === 0) return null;
  return {
    className: workflowInstanceClass(wf.name),
    fields: wf.instance.map((f) =>
      f.id
        ? { name: f.name, type: { kind: "primitive", name: "string" }, optional: f.optional }
        : toDartField(f),
    ),
    omitCopyWith: true,
  };
}

/** A history wire field → `DartField`.  One deviation from `toDartField`: a
 *  `json` leaf spells `dynamic` in Dart, which is ALREADY nullable — carrying
 *  the wire `optional` flag through would emit `dynamic?`, an
 *  `unnecessary_question_mark` analyzer error under flutter_lints.  The decode
 *  is unchanged either way (a `json` value passes through `fromJson`/`toJson`
 *  as identity, null included). */
function auditDartField(w: WireField): DartField {
  const isJson = w.type.kind === "primitive" && w.type.name === "json";
  return { name: w.name, type: w.type, optional: w.optional && !isJson };
}

/** The two entity-history wire models (docs/audit.md) — `AuditFieldChange` and
 *  `AuditEntry`, built off the SAME canonical wire shapes every backend serves
 *  (`auditEntryWireShape` / `auditFieldChangeWireShape` in
 *  `ir/util/audit-history.ts`), so the Dart decode lines up with the
 *  `GET /<coll>/{id}/history` route by construction.  `changes` is `json[]` on
 *  the wire (TypeIR has no nested-record leaf); the client narrows the ELEMENT
 *  to `AuditFieldChange` so `__c.field` resolves in the Timeline — the same
 *  narrowing the JS clients' `z.array(AuditFieldChange)` does.  Both are
 *  read-only (`omitCopyWith`) — see `DartRecord`. */
export function dartAuditRecords(): DartRecord[] {
  const changes: DartField = {
    name: "changes",
    type: {
      kind: "array",
      element: { kind: "entity", name: AUDIT_FIELD_CHANGE_TYPE, declKind: "synthetic" },
    },
    optional: false,
  };
  return [
    {
      className: AUDIT_FIELD_CHANGE_TYPE,
      fields: auditFieldChangeWireShape().map(auditDartField),
      omitCopyWith: true,
    },
    {
      className: AUDIT_ENTRY_TYPE,
      fields: auditEntryWireShape().map((w) =>
        w.name === "changes" ? changes : auditDartField(w),
      ),
      omitCopyWith: true,
    },
  ];
}

// ---------------------------------------------------------------------------
// Discriminated-union sealed classes.
// ---------------------------------------------------------------------------

/** The `final` fields a union variant contributes: a record variant flattens
 *  its wire fields; a scalar variant carries a single `value`; `none` is
 *  empty. */
function unionVariantFields(m: UnionMember): DartField[] {
  if (m.shape === "record") return m.fields.map(toDartField);
  if (m.shape === "scalar") return [{ name: "value", type: m.type, optional: false }];
  return [];
}

/** Emit one `final class <Union><Tag> extends <Union>` variant — its `final`
 *  fields, a `const` constructor, a `fromJson` reading the flattened variant
 *  body, and an `@override toJson()` that re-stamps the `type` discriminator. */
function renderUnionVariant(unionName: string, m: UnionMember): string {
  const className = `${unionName}${upperFirst(m.tag)}`;
  const fields = unionVariantFields(m);
  const tagEntry = `        'type': '${m.tag}',`;

  if (fields.length === 0) {
    // `none` (or any empty variant): a bare tagged object.  `json` is unused
    // (nothing to decode) — flutter_lints doesn't flag an unused parameter.
    return lines(
      `final class ${className} extends ${unionName} {`,
      `  const ${className}();`,
      "",
      `  factory ${className}.fromJson(Map<String, dynamic> json) => const ${className}();`,
      "",
      "  @override",
      "  Map<String, dynamic> toJson() => {",
      tagEntry,
      "      };",
      "}",
    );
  }

  return lines(
    `final class ${className} extends ${unionName} {`,
    ...fields.map(fieldDecl),
    "",
    `  const ${className}({`,
    ...fields.map(ctorParam),
    "  });",
    "",
    `  factory ${className}.fromJson(Map<String, dynamic> json) => ${className}(`,
    ...fields.map(fromJsonEntry),
    "      );",
    "",
    "  @override",
    "  Map<String, dynamic> toJson() => {",
    tagEntry,
    ...fields.map(toJsonEntry),
    "      };",
    "}",
  );
}

/** The tagged-wire member of each variant, in source order, resolved against
 *  the contract's records: an aggregate / part variant exposes its response
 *  rows, a value object its fields and derived members, a payload or event its
 *  fields and a workflow its instance row (each without the `internal` /
 *  `secret` rows an API read never serves); a scalar variant wraps a `value`;
 *  `none` is the empty unit.  The same members `unionMembers` resolves over a
 *  bounded context, so the wire is every backend's tagged union. */
function contractUnionMembers(
  variants: readonly TypeIR[],
  wire: FrontendContract["wire"],
): UnionMember[] {
  return variants.map((v): UnionMember => {
    const tag = variantTag(v);
    if (v.kind === "none") return { tag, shape: "none" };
    const fields = variantRecordFields(v, wire);
    return fields
      ? { tag, shape: "record", fields: fields.map((f) => ({ ...f, isId: false })) }
      : { tag, shape: "scalar", type: v };
  });
}

function variantRecordFields(
  v: TypeIR,
  wire: FrontendContract["wire"],
): { name: string; type: TypeIR; optional: boolean }[] | null {
  if (v.kind === "valueobject") {
    const vo = wire.valueObjects.find((o) => o.name === v.name);
    return vo ? [...vo.fields, ...vo.derived] : null;
  }
  if (v.kind !== "entity") return null;
  switch (v.declKind) {
    case "aggregate":
    case "part": {
      const r = wire.responses.find((x) => x.entity === v.name);
      return r ? responseRows(r) : null;
    }
    case "event":
    case "payload":
    case "command":
    case "query":
    case "response":
    case "error": {
      const p = [...wire.records, ...wire.events].find((x) => x.name === v.name && !x.variants);
      return p ? p.fields.map((f) => ({ ...f, optional: f.optional ?? false })) : null;
    }
    case "workflow":
      return wire.workflows.find((w) => w.name === v.name)?.instance ?? null;
    case "projection":
    case "principal":
    case "synthetic":
      return null;
    default: {
      const unreachable: never = v.declKind;
      return unreachable;
    }
  }
}

/** Emit the full Dart-3 `sealed class` hierarchy for a discriminated union: a
 *  `sealed class <Union>` base whose `factory fromJson` switches on the `type`
 *  discriminator into the right variant, plus one `final class` per variant.
 *  A `switch` over an instance of the sealed base is exhaustive with no
 *  `default` — the consumer-side payoff that mirrors Loom's `match`. */
export function renderDartUnion(
  name: string,
  variants: readonly TypeIR[],
  wire: FrontendContract["wire"],
): string {
  const members = contractUnionMembers(variants, wire);
  const base = lines(
    `sealed class ${name} {`,
    `  const ${name}();`,
    "",
    `  factory ${name}.fromJson(Map<String, dynamic> json) {`,
    "    switch (json['type'] as String) {",
    ...members.flatMap((m) => [
      `      case '${m.tag}':`,
      `        return ${name}${upperFirst(m.tag)}.fromJson(json);`,
    ]),
    "      default:",
    `        throw ArgumentError('Unknown ${name} variant: \${json['type']}');`,
    "    }",
    "  }",
    "",
    "  Map<String, dynamic> toJson();",
    "}",
  );
  return lines(base, ...members.flatMap((m) => ["", renderUnionVariant(name, m)]));
}

/** A transport contract record the app never decodes into or encodes from by
 *  class: a `command` / `query` request record (requests are built per route),
 *  or a `response <X>Response` record that mirrors an aggregate / part `X`
 *  of `entities` (decoded through `X`'s own wire class, which this library
 *  already emits).  Every exposed context carries these records, so they are
 *  not models. */
function isTransportContract(p: ContractRecord, entities: ReadonlySet<string>): boolean {
  if (p.kind === "command" || p.kind === "query") return true;
  if (p.kind !== "response" || !p.name.endsWith("Response")) return false;
  return entities.has(p.name.slice(0, -"Response".length));
}

/** The fixed `FileRef` wire object (`url`/`key`/`contentType`/`size`) — the Dart
 *  shape a `File` field / a `FileUpload` `/files` response maps to.  Emitted into
 *  `lib/models.dart` only when a File field or a FileUpload primitive is present
 *  (`fileRef` option), so File-free projects stay byte-identical. */
const FILE_REF_CLASS = lines(
  "class FileRef {",
  "  final String url;",
  "  final String key;",
  "  final String contentType;",
  "  final int size;",
  "",
  "  const FileRef({required this.url, required this.key, required this.contentType, required this.size});",
  "",
  "  factory FileRef.fromJson(Map<String, dynamic> json) => FileRef(",
  "        url: json['url'] as String,",
  "        key: json['key'] as String,",
  "        contentType: json['contentType'] as String,",
  "        size: (json['size'] as num).toInt(),",
  "      );",
  "",
  "  Map<String, dynamic> toJson() => {",
  "        'url': url,",
  "        'key': key,",
  "        'contentType': contentType,",
  "        'size': size,",
  "      };",
  "}",
);

/** The fixed provenance-lineage wire classes — the Dart analogue of the JSX
 *  frontends' `provLineageSchema` and of Feliz's `ProvLineage` record
 *  (docs/provenance.md).  `computedValue` and each input `value` are `unknown`
 *  JSON, so both ride a permissive scalar→String coercion (the same display-only
 *  narrowing every other frontend applies); `target` is dropped (not displayed).
 *  Emitted only when a provenanced property is in scope. */
const PROV_LINEAGE_CLASSES = lines(
  "// Provenance lineage — the `lineage` half of the `Provenanced<T>` wire",
  "// carrier a `provenanced` field ships as.",
  "// `computedValue` / `value` are opaque JSON scalars, coerced to String for",
  "// display (the same narrowing the JSX + Feliz frontends apply).",
  "String _provScalar(dynamic v) => v == null ? '' : v.toString();",
  "",
  "class ProvInput {",
  "  final String path;",
  "  final String value;",
  "",
  "  const ProvInput({required this.path, required this.value});",
  "",
  "  factory ProvInput.fromJson(Map<String, dynamic> json) => ProvInput(",
  "        path: _provScalar(json['path']),",
  "        value: _provScalar(json['value']),",
  "      );",
  "",
  "  Map<String, dynamic> toJson() => {",
  "        'path': path,",
  "        'value': value,",
  "      };",
  "}",
  "",
  "class ProvLineage {",
  "  final String snapshotId;",
  "  final String computedValue;",
  "  final List<ProvInput> inputs;",
  "",
  "  const ProvLineage({required this.snapshotId, required this.computedValue, required this.inputs});",
  "",
  "  factory ProvLineage.fromJson(Map<String, dynamic> json) => ProvLineage(",
  "        snapshotId: _provScalar(json['snapshotId']),",
  "        computedValue: _provScalar(json['computedValue']),",
  "        inputs: ((json['inputs'] as List<dynamic>?) ?? const <dynamic>[])",
  "            .map((e) => ProvInput.fromJson(e as Map<String, dynamic>))",
  "            .toList(),",
  "      );",
  "",
  "  Map<String, dynamic> toJson() => {",
  "        'snapshotId': snapshotId,",
  "        'computedValue': computedValue,",
  "        'inputs': inputs.map((e) => e.toJson()).toList(),",
  "      };",
  "}",
  "",
  "// `Provenanced<T>` — a provenanced field's value and the lineage of the write",
  "// that produced it, travelling together as one JSON object.  The",
  "// same shape every other Loom backend and frontend uses.",
  `class ${DART_PROVENANCED}<T> {`,
  "  final T value;",
  "  final ProvLineage? lineage;",
  "",
  `  const ${DART_PROVENANCED}({required this.value, this.lineage});`,
  "",
  // `fromValue` decodes the carried half, so the carrier stays generic over any
  // wire type (a `datetime` value still parses, a nested VO still builds).
  `  factory ${DART_PROVENANCED}.fromJson(`,
  "    Map<String, dynamic> json,",
  "    T Function(dynamic) fromValue,",
  "  ) =>",
  `      ${DART_PROVENANCED}(`,
  "        value: fromValue(json['value']),",
  "        lineage: json['lineage'] == null",
  "            ? null",
  "            : ProvLineage.fromJson(json['lineage'] as Map<String, dynamic>),",
  "      );",
  "",
  "  Map<String, dynamic> toJson() => {",
  "        'value': value,",
  "        'lineage': lineage?.toJson(),",
  "      };",
  "}",
);

/** Emit every Dart wire model the frontend's contexts declare — value objects,
 *  events, record payloads, aggregates and their entity parts, readable
 *  projection rows, observable workflows' instance rows — read off the
 *  Frontend Contract, deduped by class name and concatenated into one Dart
 *  library body. */
export function renderDartModels(
  contract: FrontendContract,
  /** The contexts the frontend reaches, in system declaration order. */
  contextNames: readonly string[],
  opts: { fileRef?: boolean; auditEntry?: boolean } = {},
): string {
  const w = contract.wire;
  const seen = new Set<string>();
  const blocks: string[] = [];
  if (opts.fileRef) blocks.push(FILE_REF_CLASS);
  if (contractUsesProvenance(contract, contextNames)) blocks.push(PROV_LINEAGE_CLASSES);
  const addRecord = (r: DartRecord | null): void => {
    if (!r || seen.has(r.className)) return;
    seen.add(r.className);
    blocks.push(renderDartModel(r));
  };
  // The entity-history entry DTOs (docs/audit.md) — only when the ui collects a
  // history read (the `history` flag on a `FlutterRead`), so audit-free
  // projects stay byte-identical.
  if (opts.auditEntry) for (const r of dartAuditRecords()) addRecord(r);
  const addUnion = (p: ContractRecord): void => {
    const name = upperFirst(p.name);
    if (!p.variants || seen.has(name)) return;
    seen.add(name);
    blocks.push(renderDartUnion(name, p.variants, w));
  };
  for (const ctx of contextNames) {
    const aggregates = clientAggregates(contract, [ctx]);
    const entities = new Set(aggregates.flatMap((a) => [a.name, ...(a.parts ?? [])]));
    // A system-level value object is in every context's scope.
    for (const vo of w.valueObjects) {
      if (vo.context === undefined || vo.context === ctx) addRecord(dartRecordForValueObject(vo));
    }
    for (const ev of w.events) if (ev.context === ctx) addRecord(dartRecordForRecord(ev));
    for (const p of w.records) {
      if (p.context !== ctx || isTransportContract(p, entities)) continue;
      if (p.variants) addUnion(p);
      else addRecord(dartRecordForRecord(p));
    }
    for (const agg of aggregates) {
      for (const entity of [agg.name, ...(agg.parts ?? [])]) {
        const r = w.responses.find((x) => x.entity === entity);
        if (r) addRecord(dartRecordForResponse(r));
      }
    }
    // Readable projections only — a keyed / folded one has no frontend route to
    // decode, so the contract carries no row a provider could fill.
    for (const proj of clientProjections(contract, [ctx])) addRecord(dartRecordForProjection(proj));
    for (const wf of clientWorkflows(contract, [ctx])) addRecord(dartRecordForWorkflowInstance(wf));
  }
  if (blocks.length === 0) return "";
  return lines(
    "// Wire models — one class per aggregate / part / value-object / event /",
    "// payload wire shape (discriminated unions → a `sealed class` hierarchy).",
    "// Generated by the Loom Flutter target; do not edit.",
    "",
    ...blocks.flatMap((b, i) => (i === 0 ? [b] : ["", b])),
  );
}
