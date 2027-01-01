// -------------------------------------------------------------------------
// MikroORM `@Entity` row-class emission — the schema layer every shape
// (relational / document / embedded / event-sourced) rides: column
// derivation from `TypeIR`, part/join/record row entities, and the
// timer-runs / outbox / audit / provenance / workflow / projection
// system-table entities `renderMikroEntities` assembles per module.  Split
// out of mikroorm.ts by packet 2.6 (wave-2) — mechanical move, no logic
// change.
// -------------------------------------------------------------------------

import type { CodecPrimitive } from "../../../ir/enrich/codec.js";
import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
import {
  aggregateTableName,
  partTableName,
  projectionTableName,
} from "../../../ir/enrich/storage-names.js";
import { eventLogTenantMetadata } from "../../../ir/enrich/stream-tenancy.js";
import { DELIVERY_COLUMNS, type DeliveryColumn } from "../../../ir/plan/delivery.js";
import { foldTables } from "../../../ir/plan/fold-parts.js";
import { eventLogTable, eventSourcedWorkflows, hasStateRow } from "../../../ir/plan/index.js";
import { savesAsRead } from "../../../ir/plan/list-judged.js";
import { CLAUSE_COLUMN, CLAUSE_PROP, type PartKeys, partKeys } from "../../../ir/plan/part-keys.js";
import {
  elementColumns,
  type ListPlace,
  lineageColumn,
  type StoredColumn,
  storedColumns,
} from "../../../ir/plan/stored-columns.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import {
  eventLogTenantClass,
  rowTenantField,
  sharedTableRequires,
} from "../../../ir/plan/tenant-tables.js";
import { uniqueKeyFields } from "../../../ir/plan/unique-key.js";
import { absenceProbe } from "../../../ir/plan/value-object-columns.js";
import type {
  AggregateIR,
  AssociationIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  FieldIR,
  ProjectionIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { columnNamed, columnOf, valueColumn } from "../../../ir/util/column-name.js";
import type { AggPool } from "../../../ir/util/inheritance.js";
import {
  discriminatorValue,
  isDiscriminatedTphBase,
  isTphBase,
  isTphConcrete,
  ownFieldsOf,
  tableOwnerName,
} from "../../../ir/util/inheritance.js";
import { letterRows } from "../../../ir/util/letter-events.js";
import { enumPool, findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import { tenantField, tenantFieldName } from "../../../ir/util/tenant-field.js";
import { isValueCollectionType, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import {
  type BuiltinField,
  builtinDescriptor,
  runtimeTableStore,
  servedPerContext,
} from "../../../util/builtin-aggregates.js";
import { lines } from "../../../util/code-builder.js";
import { nestedKey, upperFirst, workflowStateTableName } from "../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { RUNTIME_ROW_TENANT, TENANT_COLUMN } from "../../../util/tenant-names.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../../_imports/ts.js";
import { type MikroScalar, mikroScalar } from "../codec-spelling.js";
import { joinColumnName, joinTableConstName } from "../emit.js";
import { authModule, NODE_MODULES } from "../layout.js";
import { tsProvSibling } from "../prov-names.js";
import { docFieldType } from "../repository-document-builder.js";
import {
  HISTORY_ROWS_OF,
  type HistoryTarget,
  historyRowClass,
  historySchemas,
  renderHistoryLookup,
} from "./history-tables.js";
import {
  FILTER_USER,
  FILTER_USER_FN,
  mikroSchemaFilterLines,
  mikroSchemaFilters,
  ROWS_FILTER_NAME,
  tphConcreteAggregates,
} from "./mikroorm-schema-filters.js";
import { camelizeSnake } from "./schema.js";
import { type LetterHolder, storedEventReader } from "./stored-event.js";

/** A class of the ORM's core package. */
const mikroCore = (name: string): string => ref(tsNamed("@mikro-orm/core", name));
const mikroCoreType = (name: string): string => refType(tsNamed("@mikro-orm/core", name));

/** Row-entity class name for an aggregate (the MikroORM persistence model). */

export const rowClassOf = (aggName: string): string => `${aggName}Row`;

/** The Row class of `agg` as context `ctx` holds it: a built-in several contexts
 *  hold maps the one runtime table once per holder, each with its own events. */
export const heldRowClassOf = (
  agg: { readonly name: string; readonly builtin?: boolean },
  ctx: { readonly name: string },
): string => rowClassOf(servedPerContext(agg) ? `${agg.name}Of${upperFirst(ctx.name)}` : agg.name);

/** Row-entity class name for the shared per-context event-log stream row
 *  (`<Ctx>EventRow`) — one table for every `persistedAs: eventLog` aggregate in
 *  the context, discriminated by `streamType`. */
/** The MikroORM entity class for a context's shared `<ctx>_events` stream —
 *  exported so the ES-workflow fold helpers (workflow-eventsourced-builder.ts)
 *  can name it in their EntityManager branch. */

export const eventRowClassOf = (ctxName: string): string => `${upperFirst(ctxName)}EventRow`;

/** Pivot Row-entity class for an `Id[]` reference-collection association
 *  (`trainer_party` join table → `TrainerPartyRow`).  A plain composite-PK
 *  pivot, mirroring the drizzle many-to-many join table. */

export const joinRowClassOf = (assoc: AssociationIR): string =>
  `${upperFirst(joinTableConstName(assoc))}Row`;

// ---------------------------------------------------------------------------
// Column model — one entry per persisted column, matching the drizzle schema's
// property/column names (id, scalars, VO-flattened `field_sub`, id-ref) so the
// reused hydrate/save builders line up.
// ---------------------------------------------------------------------------

interface MikroColumn {
  prop: string; // property/column name (snake; == drizzle column)
  mikroType: string; // MikroORM EntitySchema `type`
  tsType: string; // Row class field TS type
  nullable: boolean;
  primary: boolean;
  /** Explicit columnType for precise numerics (money/decimal), or the
   *  element's own columnType with a trailing `[]` for a scalar array. */
  columnType?: string;
  /** A root SCALAR/ENUM collection (`tags: string[]`, `kinds: Status[]`) —
   *  emits MikroORM's `array: true` alongside `type: <element type>`, which
   *  `MetadataDiscovery` wraps in an element-typed `ArrayType` and, on
   *  Postgres (native array support), resolves the column to
   *  `<element column type>[]` — mirrors drizzle's own `.array()` (see
   *  `emit/schema.ts`, `case "array"`). */
  array?: boolean;
  /** The column, when it is not `prop` (a part row's `parentId` →
   *  `<owner>_id`, the shared schema's FK column). */
  fieldName?: string;
  /** A read-only property computed in SQL (`formula: (cols) => …`), the
   *  body as a template over `cols` — a value-object collection read off its
   *  child table. */
  formula?: string;
  /** Read only where a query asks for it (`populate`). */
  lazy?: boolean;
  /** A read-only column whose value is converted as it is read: the source of
   *  a `(v) => …` over the driver's value.  `mikroType` is then the column
   *  type. */
  readAs?: string;
  /** A `jsonb[]` column: each element is written as its json text (MikroORM's
   *  own json type writes the whole list as one document). */
  jsonArray?: boolean;
}

/** An enum's values as a TypeScript literal union; `string` when no enum of
 *  that name is in scope. */
function enumUnion(name: string, ctx: EnrichedBoundedContextIR): string {
  const values = enumPool(ctx).find((e) => e.name === name)?.values;
  return values?.map((v) => JSON.stringify(v)).join(" | ") ?? "string";
}

/** MikroORM type + Row TS type for a primitive — the `Codec` fact's column,
 *  spelled by `mikroScalar`. */
function primTypes(t: Extract<TypeIR, { kind: "primitive" }>): MikroScalar {
  return t.name === "duration" ? { mikro: "string", ts: "string" } : mikroScalar(t);
}

/** The `fieldName` of a property stored in `column`: `undefined` where MikroORM
 *  derives the same name.  Its `UnderscoreNamingStrategy` breaks a word only
 *  between a lower-case letter and a capital, so `line2Text` would be
 *  `line2text`, and `isURLSafe` `is_urlsafe`. */
function givenColumn(prop: string, column: string): string | undefined {
  const derived = prop.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
  return derived === column ? undefined : column;
}

/** The Row columns of a field, one per stored column (`storedColumns`).  A
 *  property is named by the column's `prop`, which the shared hydrate and save
 *  builders read, not by the column itself. */
function fieldColumns(
  f: FieldIR,
  ctx: EnrichedBoundedContextIR,
  lists: ListPlace = "tables",
): MikroColumn[] {
  return storedColumns(f, ctx, lists).map((c) => mikroColumn(c, ctx));
}

function mikroColumn(c: StoredColumn, ctx: EnrichedBoundedContextIR): MikroColumn {
  const { type } = c;
  const fieldName = givenColumn(c.prop, c.column);
  const base = { prop: c.prop, nullable: c.nullable, primary: false, fieldName };
  // The lists a row keeps itself (`ListPlace`): ids as one json array, value
  // objects as a `jsonb[]` of documents.
  if (isRefCollectionType(type))
    return { ...base, mikroType: "json", tsType: "string[]", columnType: "jsonb" };
  if (isValueCollectionType(type))
    return { ...base, mikroType: "json", tsType: docFieldType(type, ctx), jsonArray: true };
  switch (type.kind) {
    case "primitive": {
      const { mikro, ts, columnType } = primTypes(type);
      return { ...base, mikroType: mikro, tsType: ts, columnType };
    }
    case "enum": {
      // A value object's enum leaf hydrates straight into its constructor (the
      // shared hydrate casts only a root enum column), so its row property
      // carries the enum's literal union rather than `string`.
      const tsType = c.path.length > 0 ? enumUnion(type.name, ctx) : "string";
      return { ...base, mikroType: "string", tsType };
    }
    case "id":
      return { ...base, mikroType: "string", tsType: "string", fieldName: c.column };
    case "array": {
      // A list of scalars or enum values is a native array column, as drizzle's
      // `.array()`: the ELEMENT's own scalar type plus `array: true`, so a
      // `money[]` element takes the same string conversion as its scalar twin.
      const { element } = type;
      if (element.kind === "enum") {
        // The shared hydrate hands a list column back uncast, as drizzle's enum
        // array needs none, so the row carries the literal union.
        const tsType = `(${enumUnion(element.name, ctx)})[]`;
        return { ...base, mikroType: "string", tsType, array: true };
      }
      if (element.kind === "primitive") {
        const { mikro, ts, columnType } = primTypes(element);
        // A `File` or `json` element is a document: `ArrayType` writes text elements.
        if (mikro === "json")
          return { ...base, mikroType: mikro, tsType: `${ts}[]`, jsonArray: true };
        return {
          ...base,
          mikroType: mikro,
          tsType: `${ts}[]`,
          columnType: columnType ? `${columnType}[]` : undefined,
          array: true,
        };
      }
    }
  }
  throw new Error(`mikroorm: a '${type.kind}' on '${c.prop}' is no column (validator gap)`);
}

/** Co-located provenance sidecar columns (provenance.md): a `<field>_provenance`
 *  jsonb column holding the current lineage for each provenanced field.  Typed
 *  `ProvLineage | null` on the Row so the shared save-projection / hydrate seams
 *  (`provColumnEntries` / `hydrateRootExpr`) line up without a cast — mirrors the
 *  drizzle `$type<ProvLineage>()` column. */

function provColumnsOf(fields: readonly FieldIR[]): MikroColumn[] {
  return fields.flatMap((f) => {
    const lineage = lineageColumn(f);
    if (!lineage) return [];
    const prop = tsProvSibling(f.name);
    return {
      prop,
      mikroType: "json",
      tsType: `import("${NODE_MODULES.provenance}").ProvLineage`,
      nullable: lineage.nullable,
      primary: false,
      columnType: "jsonb",
      fieldName: givenColumn(prop, lineage.column),
    };
  });
}

/** A value-object collection field (`charges: Money[]`) is its `(parent_fk,
 *  ordinal)` child table (D-ONE-SCHEMA), written by the repository and read as
 *  one read-only formula property that aggregates the child rows, in ordinal
 *  order, into the document shape the repository already (de)serialises
 *  (`docFieldType`): the value object's fields by name, a nested one as a
 *  nested object (absent per `ABSENT_RULE`), money as text. */
function valueCollectionColumn(
  f: FieldIR,
  owner: string,
  ctx: EnrichedBoundedContextIR,
): MikroColumn {
  const inner = f.type.kind === "optional" ? f.type.inner : f.type;
  return {
    prop: f.name,
    mikroType: "json",
    tsType: docFieldType(inner, ctx),
    nullable: false,
    primary: false,
    formula: valueCollectionSql(f, owner, ctx),
  };
}

/** The document-shape json of `owner`'s child rows of collection `f`. */
function valueCollectionSql(f: FieldIR, owner: string, ctx: EnrichedBoundedContextIR): string {
  const inner = f.type.kind === "optional" ? f.type.inner : f.type;
  const vc = valueCollectionsFor({ name: owner, fields: [f] })[0]!;
  const el = (inner as Extract<TypeIR, { kind: "array" }>).element;
  return `(SELECT COALESCE(jsonb_agg(${elementJsonSql(el, "", ctx, leafColumnsOf(el, ctx))} ORDER BY __c.ordinal), '[]'::jsonb) FROM "${vc.childTable}" __c WHERE __c."${vc.parentFk}" = \${cols.id})`;
}

/** A value-object collection a TPH base declares.  Each concrete keeps its own
 *  child table (`rec_vs`), so the shared row reads the one its kind names; one
 *  property on the root, because the subclasses of a single-table mapping share
 *  their property names. */
function tphBaseValueCollectionColumn(
  f: FieldIR,
  base: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): MikroColumn {
  const arms = tphConcreteAggregates(base, ctx.aggregates).map(
    (c) =>
      `WHEN '${discriminatorValue(c, ctx.aggregates)}' THEN ${valueCollectionSql(f, c.name, ctx)}`,
  );
  return {
    ...valueCollectionColumn(f, base.name, ctx),
    formula: `(CASE \${cols.kind} ${arms.join(" ")} END)`,
  };
}

/** The columns of a list's child table by the key of their value. */
function leafColumnsOf(
  element: TypeIR,
  ctx: EnrichedBoundedContextIR,
): ReadonlyMap<string, string> {
  if (element.kind !== "valueobject") return new Map();
  return new Map(elementColumns(element.name, ctx).map((c) => [c.prop, c.column]));
}

/** One child row (`__c`) as the document-shape json of value-object type `t`,
 *  whose leaves are in `columns`; `prefix` is the field chain down to `t`. */
function elementJsonSql(
  t: TypeIR,
  prefix: string,
  ctx: EnrichedBoundedContextIR,
  columns: ReadonlyMap<string, string>,
): string {
  const vo = t.kind === "valueobject" ? findValueObjectInScope(ctx, t.name) : undefined;
  if (!vo) return "NULL";
  const pairs = vo.fields.map((vf) => {
    const name = prefix ? nestedKey(prefix, vf.name) : vf.name;
    const inner = vf.type.kind === "optional" ? vf.type.inner : vf.type;
    if (inner.kind === "valueobject" && findValueObjectInScope(ctx, inner.name)) {
      const nested = elementJsonSql(inner, name, ctx, columns);
      if (!(vf.optional || vf.type.kind === "optional")) return `'${vf.name}', ${nested}`;
      const absent = absenceProbe(name, inner, ctx)
        .map((l) => `__c."${l.column}" IS NULL`)
        .join(" AND ");
      return `'${vf.name}', CASE WHEN ${absent} THEN NULL ELSE ${nested} END`;
    }
    const col = `__c."${columns.get(name)}"`;
    const money = inner.kind === "primitive" && inner.name === "money";
    return `'${vf.name}', ${money ? `${col}::text` : col}`;
  });
  return `jsonb_build_object(${pairs.join(", ")})`;
}

/** The child-table Row entity of each value-object collection of `owner` (an
 *  aggregate or entity part): `parentId` (the `<owner>_id` FK) and `ordinal`
 *  key it, then the element's leaf columns. */
function renderValueCollectionRowEntities(
  owner: { name: string; fields: readonly FieldIR[] },
  ctx: EnrichedBoundedContextIR,
  tenant: readonly MikroColumn[],
): { block: string; schemaName: string }[] {
  return valueCollectionsFor(owner).map((vc) => {
    const cls = valueCollectionRowClassOf(vc);
    const schemaName = `${cls}Schema`;
    const cols: MikroColumn[] = [
      ...tenant,
      {
        prop: "parentId",
        mikroType: "string",
        tsType: "string",
        nullable: false,
        primary: true,
        fieldName: vc.parentFk,
      },
      { prop: "ordinal", mikroType: "integer", tsType: "number", nullable: false, primary: true },
      // The row is written, and read only by the owner's formula: no value object
      // is hydrated from it, so its enums need no literal type.
      ...elementColumns(vc.voName, ctx).map((c) => mikroColumn({ ...c, path: [] }, ctx)),
    ];
    return {
      schemaName,
      block: lines(
        `export class ${cls} {`,
        ...cols.map(classFieldLine),
        `}`,
        "",
        `export const ${schemaName} = new ${mikroCore("EntitySchema")}<${cls}>({`,
        `  class: ${cls},`,
        `  tableName: "${vc.childTable}",`,
        `  properties: {`,
        ...cols.map(mikroPropertyLine),
        `  },`,
        `});`,
        "",
      ),
    };
  });
}

/** `order_charges` → `OrderChargesRow`: the Row class of a value-object
 *  collection's child table. */
export function valueCollectionRowClassOf(vc: { tableConst: string }): string {
  return `${upperFirst(vc.tableConst)}Row`;
}

/** The version Postgres gives a root's row, which every read of one that has a part or a list
 *  takes with it: its save asks for it (`kit/node/platform/kept-rows.ts`). */
const XMIN: MikroColumn = {
  prop: "xmin",
  mikroType: "string",
  tsType: "string",
  nullable: false,
  primary: false,
  formula: "${cols}.xmin::text",
};

/** The Row columns of an aggregate's root, `X id[]` lists left out.  `listOf` is
 *  where a list of value objects is read from: its child table, unless the row
 *  holds it. */
function columnsOf(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  listOf = (f: FieldIR): MikroColumn[] => [valueCollectionColumn(f, agg.name, ctx)],
): MikroColumn[] {
  const id: MikroColumn = {
    prop: "id",
    mikroType: "string",
    tsType: "string",
    nullable: false,
    primary: true,
  };
  return [
    id,
    ...agg.fields.flatMap((f) => fieldColumns(f, ctx)),
    ...agg.fields.filter((f) => isValueCollectionType(f.type)).flatMap(listOf),
    ...provColumnsOf(agg.fields),
  ];
}

/** TPH root columns (aggregate-inheritance.md, sharedTable): `id`, the `kind`
 *  discriminator (only when the base has a shared-table concrete —
 *  `isDiscriminatedTphBase`), then the abstract base's own columns with their
 *  declared nullability.  Every concrete's own columns live on its subclass
 *  schema (`tphConcreteColumns`) — only rows of that `kind` populate them, so
 *  they are nullable in the shared table. */

function tphRootColumns(
  base: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  discriminated: boolean,
): MikroColumn[] {
  const cols: MikroColumn[] = [
    { prop: "id", mikroType: "string", tsType: "string", nullable: false, primary: true },
    ...(discriminated
      ? [{ prop: "kind", mikroType: "string", tsType: "string", nullable: false, primary: false }]
      : []),
  ];
  const seen = new Set(cols.map((c) => c.prop));
  for (const f of base.fields) {
    if (isRefCollectionType(f.type)) continue;
    if (isValueCollectionType(f.type)) {
      // A base with no concrete has no row to hold a list.
      if (discriminated) cols.push(tphBaseValueCollectionColumn(f, base, ctx));
      seen.add(f.name);
      continue;
    }
    for (const c of fieldColumns(f, ctx)) {
      if (seen.has(c.prop)) continue;
      seen.add(c.prop);
      cols.push(c);
    }
  }
  return cols;
}

/** The columns one TPH concrete adds to the shared table, forced nullable but for one
 *  every concrete fills (`sharedTableRequires`). */
function tphConcreteColumns(
  concrete: EnrichedAggregateIR,
  base: EnrichedAggregateIR,
  taken: ReadonlySet<string>,
  ctx: EnrichedBoundedContextIR,
): MikroColumn[] {
  const cols: MikroColumn[] = [];
  const seen = new Set(taken);
  for (const f of ownFieldsOf(concrete, base)) {
    if (isRefCollectionType(f.type)) continue;
    // A value-object collection rides inline as one jsonb column, as on a
    // plain aggregate (`valueCollectionColumn`).
    const fieldCols = isValueCollectionType(f.type)
      ? [valueCollectionColumn(f, concrete.name, ctx)]
      : fieldColumns(f, ctx);
    const required = sharedTableRequires(base, ctx.aggregates, f);
    for (const c of fieldCols) {
      if (seen.has(c.prop)) continue;
      seen.add(c.prop);
      cols.push(required ? c : { ...c, nullable: true });
    }
  }
  return cols;
}

/** A key column of a pivot row. */
const keyColumn = (prop: string, column: string): MikroColumn => ({
  prop,
  mikroType: "string",
  tsType: "string",
  nullable: false,
  primary: true,
  fieldName: givenColumn(prop, column),
});

/** Render one pivot Row entity class + EntitySchema for an association. */

function renderJoinRowEntity(
  assoc: AssociationIR,
  tenant: readonly MikroColumn[],
): { block: string; schemaName: string } {
  const cls = joinRowClassOf(assoc);
  const schemaName = `${cls}Schema`;
  const ownerProp = joinColumnName(assoc.ownerFk);
  const targetProp = joinColumnName(assoc.targetFk);
  return {
    schemaName,
    block: lines(
      `export class ${cls} {`,
      ...tenant.map(classFieldLine),
      `  ${ownerProp}!: string;`,
      `  ${targetProp}!: string;`,
      `}`,
      "",
      `export const ${schemaName} = new ${mikroCore("EntitySchema")}<${cls}>({`,
      `  class: ${cls},`,
      `  tableName: "${assoc.joinTable}",`,
      `  properties: {`,
      ...tenant.map(mikroPropertyLine),
      // Composite PK over (owner, target): the whole row IS the set membership
      // (no payload).
      mikroPropertyLine(keyColumn(ownerProp, assoc.ownerFk)),
      mikroPropertyLine(keyColumn(targetProp, assoc.targetFk)),
      `  },`,
      `});`,
      "",
    ),
  };
}

/** Row-entity class name for a contained entity part (`OrderLine` →
 *  `OrderLineRow`), its own child table keyed by a `parentId` FK. */

export const partRowClassOf = (partName: string): string => `${partName}Row`;

/** One field of a Row class.  A formula property is computed by the read, so
 *  an insert does not give it: `RequiredEntityData` asks for every field that
 *  is not optional. */
const classFieldLine = (c: MikroColumn): string =>
  `  ${c.prop}${c.formula === undefined ? "!" : "?"}: ${c.tsType}${c.nullable ? " | null" : ""};`;

/** One MikroORM EntitySchema property descriptor line for a {@link MikroColumn}
 *  — the single point every Row-entity emitter below builds its `properties:`
 *  block from, so a column concern (e.g. `array: true`) is added once rather
 *  than re-added at each duplicate call site. */
function mikroPropertyLine(c: MikroColumn): string {
  if (c.formula !== undefined) {
    return `    ${c.prop}: { type: "${c.mikroType}", formula: (cols) => \`${c.formula}\`${c.nullable ? ", nullable: true" : ""}${c.lazy ? ", lazy: true" : ""} },`;
  }
  if (c.jsonArray) {
    const write = `override convertToDatabaseValue(v: ${c.tsType} | null, platform: ${mikroCoreType("Platform")}): string | null { return v === null ? null : platform.marshallArray(v.map((x) => JSON.stringify(x))); }`;
    return `    ${c.prop}: { type: new (class extends ${mikroCore("Type")}<${c.tsType} | null, string | null> { override getColumnType(): string { return "jsonb[]"; } ${write} })()${c.nullable ? ", nullable: true" : ""}${c.fieldName ? `, fieldName: "${c.fieldName}"` : ""} },`;
  }
  if (c.readAs !== undefined) {
    const column = `override getColumnType(): string { return "${c.mikroType}"; }`;
    const read = `override convertToJSValue: (v: unknown) => unknown = ${c.readAs};`;
    return `    ${c.prop}: { type: new (class extends ${mikroCore("Type")}<unknown, unknown> { ${column} ${read} })(), fieldName: "${c.fieldName}"${c.nullable ? ", nullable: true" : ""} },`;
  }
  const parts = [
    c.array
      ? `type: new ${mikroCore("ArrayType")}(${mikroArrayToJs(c.mikroType)})`
      : `type: "${c.mikroType}"`,
  ];
  if (c.primary) parts.push("primary: true");
  if (c.array) {
    // `array: true` alone is inert on a SCALAR property: MikroORM wraps a
    // scalar in its `ArrayType` only for a `string[]`/`number[]`/`array` TYPE
    // name (or an enum with `items`), so the value went through the element's
    // scalar type instead — an `int[]` was bound as the JSON text `[7,2,9]`
    // into `integer[]`, and a `text[]` hydrated as the raw `{a,b}` literal
    // (wave C3 D1/D3).  The explicit `ArrayType` instance as the property
    // `type` marshals both directions (`EntitySchemaProperty` has no
    // `customType` key — tsc rejects it), and the pinned `columnType` keeps the
    // native element column.
    parts.push(`columnType: "${c.columnType ?? mikroArrayColumnType(c.mikroType)}"`);
  } else if (c.columnType) parts.push(`columnType: "${c.columnType}"`);
  // A counter the runtime keeps reads as a number; MikroORM's `bigint` type
  // hydrates a JS `BigInt` unless the property's runtime type says otherwise.
  if (!c.array && c.mikroType === "bigint" && c.tsType === "number") {
    parts.push(`runtimeType: "number"`);
  }
  if (c.nullable) parts.push("nullable: true");
  if (c.fieldName) parts.push(`fieldName: "${c.fieldName}"`);
  // The concurrency counter starts at 1, as the migration chain's `DEFAULT 1`
  // does: an entity created without it takes the column's default.
  if (c.prop === ROW_VERSION_FIELD && !c.nullable) parts.push("default: 1");
  return `    ${c.prop}: { ${parts.join(", ")} },`;
}

/** The Postgres array column for a scalar-collection element's mikro type
 *  (a precise numeric element carries its own `columnType` already). */
function mikroArrayColumnType(elementMikroType: string): string {
  switch (elementMikroType) {
    case "integer":
    case "bigint":
    case "boolean":
    case "uuid":
      return `${elementMikroType}[]`;
    case "datetime":
      return "timestamptz[]";
    case "date":
      return "date[]";
    default:
      return "text[]";
  }
}

/** The per-element JS conversion `ArrayType` applies on read — the SAME value
 *  the element's scalar mikro type would hydrate. An empty string is `ArrayType`'s identity default. */
function mikroArrayToJs(elementMikroType: string): string {
  switch (elementMikroType) {
    case "integer":
      return "(i) => +i";
    case "bigint":
      return "(i) => BigInt(i)";
    case "boolean":
      return '(i: string | boolean) => i === true || i === "t" || i === "true"';
    case "datetime":
      // Postgres text (`0001-01-01 00:00:00+00`) read as ISO 8601: `new Date`
      // takes the text itself for a two-digit-year spelling below year 0100.
      return '(i: string | Date) => (i instanceof Date ? i : new Date(i.replace(" ", "T").replace(/([+-]\\d\\d)$/, "$1:00")))';
    default:
      return "";
  }
}

function renderPartRowEntity(
  part: EntityPartIR,
  ctx: EnrichedBoundedContextIR,
  keys: PartKeys,
  tenant: readonly MikroColumn[],
): { block: string; schemaName: string } {
  const cls = partRowClassOf(part.name);
  const schemaName = `${cls}Schema`;
  const cols: MikroColumn[] = [
    { prop: "id", mikroType: "string", tsType: "string", nullable: false, primary: true },
    ...tenant,
    ...keys.owners.map((o) => ({
      prop: o.prop,
      mikroType: "string",
      tsType: "string",
      nullable: o.nullable,
      primary: false,
      fieldName: o.column,
    })),
    ...(keys.clauses
      ? [
          {
            prop: CLAUSE_PROP,
            mikroType: "string",
            tsType: "string",
            nullable: false,
            primary: false,
            fieldName: CLAUSE_COLUMN,
          },
        ]
      : []),
    ...part.fields.flatMap((f) =>
      isValueCollectionType(f.type)
        ? [valueCollectionColumn(f, part.name, ctx)]
        : fieldColumns(f, ctx),
    ),
  ];
  const classFields = cols.map(classFieldLine);
  const propLines = cols.map(mikroPropertyLine);
  return {
    schemaName,
    block: lines(
      `export class ${cls} {`,
      ...classFields,
      `}`,
      "",
      `export const ${schemaName} = new ${mikroCore("EntitySchema")}<${cls}>({`,
      `  class: ${cls},`,
      `  tableName: "${partTableName(part)}",`,
      `  properties: {`,
      ...propLines,
      `  },`,
      `});`,
      "",
    ),
  };
}

// ---------------------------------------------------------------------------
// db/entities.ts — Row classes + EntitySchema definitions.
// ---------------------------------------------------------------------------

/** Document-shape columns: the whole aggregate collapses to `(id, data,
 *  version)` — one opaque jsonb blob + a concurrency counter.  Mirrors the
 *  drizzle `emitDocumentTable`; no per-field / containment / pivot columns. */

function documentColumnsOf(agg: EnrichedAggregateIR): MikroColumn[] {
  const tenant = tenantField(agg);
  return [
    { prop: "id", mikroType: "string", tsType: "string", nullable: false, primary: true },
    // The row's tenant stands beside the document, where SQL compares it.
    ...(tenant ? [{ ...TENANT(tenant.name), fieldName: columnOf(tenant) }] : []),
    {
      prop: "data",
      mikroType: "json",
      tsType: "unknown",
      nullable: false,
      primary: false,
      columnType: "jsonb",
    },
    {
      prop: ROW_VERSION_FIELD,
      mikroType: "number",
      tsType: "number",
      nullable: false,
      primary: false,
    },
  ];
}

/** Embedded-shape columns: the queryable root columns (via `columnsOf`) plus
 *  one jsonb column per `Id[]` reference collection (the id-string array folds
 *  onto the root row — no pivot table under embedded) and one jsonb column per
 *  containment (typed `unknown` on the Row, cast in the repo through
 *  `<Part>Doc`).  Mirrors the drizzle `emitEmbeddedTable`. */

function embeddedColumnsOf(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): MikroColumn[] {
  // The shape has no join and no child tables, so a list is a column of the root.
  const cols = [
    ...columnsOf(agg, ctx, (f) => fieldColumns(f, ctx, "row")),
    ...agg.fields
      .filter((f) => isRefCollectionType(f.type))
      .flatMap((f) => fieldColumns(f, ctx, "row")),
  ];
  for (const c of agg.contains) {
    cols.push({
      prop: c.name,
      mikroType: "json",
      tsType: "unknown",
      nullable: c.optional ?? false,
      primary: false,
      columnType: "jsonb",
      fieldName: givenColumn(c.name, valueColumn(c.name)),
    });
  }
  return cols;
}

/** A plain Row entity block from a fixed column list (audit / provenance
 *  history tables — no aggregate to walk). */

function renderRecordRowEntity(
  cls: string,
  tableName: string,
  cols: MikroColumn[],
  /** The Postgres schema, for a table that is not found through the
   *  connection's `search_path` alone (one per context schema). */
  pgSchema?: string,
  /** The entity's `filters:` property, as source lines. */
  filterLines: readonly string[] = [],
): { block: string; schemaName: string } {
  const schemaName = `${cls}Schema`;
  const classFields = cols.map(classFieldLine);
  const propLines = cols.map(mikroPropertyLine);
  return {
    schemaName,
    block: lines(
      `export class ${cls} {`,
      ...classFields,
      `}`,
      "",
      `export const ${schemaName} = new ${mikroCore("EntitySchema")}<${cls}>({`,
      `  class: ${cls},`,
      ...(pgSchema !== undefined ? [`  schema: ${JSON.stringify(pgSchema)},`] : []),
      `  tableName: "${tableName}",`,
      `  properties: {`,
      ...propLines,
      `  },`,
      ...filterLines,
      `});`,
      "",
    ),
  };
}

const JSONB = (prop: string, nullable: boolean): MikroColumn => ({
  prop,
  mikroType: "json",
  tsType: "unknown",
  nullable,
  primary: false,
  columnType: "jsonb",
});

const TEXT = (prop: string, opts: { primary?: boolean; nullable?: boolean } = {}): MikroColumn => ({
  prop,
  mikroType: "string",
  tsType: "string",
  nullable: opts.nullable ?? false,
  primary: opts.primary ?? false,
});

/** A `tenant_id` column the runtime writes: the registry's id. */
const TENANT = (
  prop: string,
  opts: { primary?: boolean; nullable?: boolean } = {},
): MikroColumn => ({ ...TEXT(prop, opts), mikroType: "uuid" });

/** The tenant column of the rows below `agg`'s root (`rowTenantField`). */
const childTenantColumns = (agg: AggregateIR): readonly MikroColumn[] =>
  rowTenantField(agg) ? [TENANT(RUNTIME_ROW_TENANT)] : [];

const TIMESTAMPTZ = (prop: string, opts: { nullable?: boolean } = {}): MikroColumn => ({
  prop,
  mikroType: "Date",
  tsType: "Date",
  nullable: opts.nullable ?? false,
  primary: false,
  columnType: "timestamptz",
});

const INT = (prop: string): MikroColumn => ({
  prop,
  mikroType: "number",
  tsType: "number",
  nullable: false,
  primary: false,
});

/** Row-entity class name for the transactional-outbox table.  Exported so the
 *  workflow builder's mikro outbox machinery references the same symbol. */

export const MIKRO_OUTBOX_ROW_CLASS = "LoomOutboxRow";

/** Row-entity class name for the timer-scheduler watermark table. */

export const MIKRO_TIMER_RUNS_ROW_CLASS = "LoomTimerRunsRow";

/** Timer-scheduler watermark Row (`_timer_runs`).  The scheduler creates this
 *  table itself with `CREATE TABLE IF NOT EXISTS` (self-owned infrastructure,
 *  outside the domain MigrationsIR); the entity maps it. */

function timerRunsRowEntity(tables: SystemTables): { block: string; schemaName: string } {
  return renderRecordRowEntity(
    MIKRO_TIMER_RUNS_ROW_CLASS,
    tables.name.timerRuns,
    [TEXT("timer", { primary: true }), TIMESTAMPTZ("lastFiredAt")],
    tables.schema,
  );
}

/** Row-entity class name for the `every:` timer claim table. */

export const MIKRO_TIMER_CLAIM_ROW_CLASS = "LoomTimerClaimRow";

/** The `every:` timer claim Row (`_timer`, decision D-TIMER-SINGLE-FIRE).
 *  The table comes from the shared migration chain; the scheduler only ever
 *  writes it with the raw claim upsert. */

function timerClaimRowEntity(tables: SystemTables): { block: string; schemaName: string } {
  return renderRecordRowEntity(
    MIKRO_TIMER_CLAIM_ROW_CLASS,
    tables.name.timer,
    [
      TEXT("timer", { primary: true }),
      {
        prop: "lastPeriod",
        mikroType: "bigint",
        tsType: "string",
        nullable: false,
        primary: false,
      },
      TIMESTAMPTZ("firedAt"),
    ],
    tables.schema,
  );
}

/** A nullable delivery column (`DELIVERY_COLUMNS`) as a Row property. */
function deliveryColumn({ name, type }: DeliveryColumn): MikroColumn {
  const prop = camelizeSnake(name);
  if (name === TENANT_COLUMN) return TENANT(prop, { nullable: true });
  if (type === "json") return JSONB(prop, true);
  return (type === "datetime" ? TIMESTAMPTZ : TEXT)(prop, { nullable: true });
}

/** Transactional outbox Row (`_outbox`) — the MikroORM edition of the
 *  drizzle `outbox` pgTable (docs/channels.md).  The table
 *  comes from the shared migration chain; the mapping differs from drizzle's
 *  on two properties, because the capture site writes them:
 *    - `id` is a TEXT pk the capture site fills with `randomUUID()`, not a
 *      `uuid DEFAULT gen_random_uuid()` — every other id in the mikro model is
 *      an application-generated text id.
 *    - `occurredAt` / `attempts` are written by the capture site too, so they
 *      need no DDL default.
 *  `position` is left out: the database counts it, and the pick alone reads it. */

function outboxRowEntity(tables: SystemTables): { block: string; schemaName: string } {
  return renderRecordRowEntity(
    MIKRO_OUTBOX_ROW_CLASS,
    tables.name.outbox,
    [
      TEXT("id", { primary: true }),
      TIMESTAMPTZ("occurredAt"),
      TEXT("type"),
      JSONB("payload", false),
      TIMESTAMPTZ("dispatchedAt", { nullable: true }),
      INT("attempts"),
      TIMESTAMPTZ("deadAt", { nullable: true }),
      ...DELIVERY_COLUMNS.filter((c) => c.nullable).map(deliveryColumn),
    ],
    tables.schema,
  );
}

/** The Row of a built-in aggregate over the outbox (`runtimeTableStore`): its
 *  fields (and, under tenancy, its `tenantId`) over the columns of the runtime
 *  table its rows live in, plus the columns its operations set that no field
 *  reads.  `holder` is the context whose letters the rows are (`letterRows`):
 *  a default filter no `ignoring` names keeps the aggregate to the rows its
 *  descriptor marks present, of that context — on writes as on reads. */

function builtinRowEntity(
  agg: EnrichedAggregateIR,
  store: NonNullable<ReturnType<typeof runtimeTableStore>>,
  holder: LetterHolder,
  aggs: readonly EnrichedAggregateIR[],
  tables: SystemTables,
): { block: string; schemaName: string } {
  const descriptor = builtinDescriptor(agg.name);
  const letters = letterRows(holder.name);
  const scalars: Record<Exclude<BuiltinField["type"], "enum">, CodecPrimitive> = {
    string: "string",
    int: "int",
    datetime: "datetime",
    json: "json",
  };
  const fields = descriptor.fields.map((f): MikroColumn => {
    const scalar = mikroScalar({
      kind: "primitive",
      name: scalars[f.type as keyof typeof scalars],
    });
    return {
      prop: f.name,
      mikroType: f.storedEvent ? "jsonb" : scalar.mikro,
      tsType: scalar.ts,
      nullable: f.optional,
      primary: false,
      fieldName: f.column,
      ...(f.storedEvent ? { readAs: storedEventReader(holder) } : {}),
    };
  });
  const mapped = new Set(descriptor.fields.map((f) => f.column));
  const effectColumns = descriptor.operations
    .flatMap((op) => (op.effect.kind === "update" ? Object.keys(op.effect.set) : []))
    .filter((column) => !mapped.has(column))
    .map((column): MikroColumn => {
      return deliveryColumn(DELIVERY_COLUMNS.find((c) => c.name === column)!);
    });
  return renderRecordRowEntity(
    heldRowClassOf(agg, holder),
    tables.name[store.table],
    [
      TEXT("id", { primary: true }),
      ...(tenantField(agg)
        ? [{ ...TENANT(tenantFieldName(agg)), fieldName: store.tenantColumn }]
        : []),
      ...fields,
      ...effectColumns,
    ],
    tables.schema,
    mikroSchemaFilterLines(
      agg,
      [
        {
          name: ROWS_FILTER_NAME,
          base: [
            `{ ${store.presentWhen}: { $ne: null }, $or: [{ ${store.eventField}: { $like: ${JSON.stringify(letters.type)} } }, { ${store.listenerField}: { $like: ${JSON.stringify(letters.destination)} } }] }`,
          ],
          guarded: [],
        },
        ...mikroSchemaFilters(agg, aggs),
      ],
      () => heldRowClassOf(agg, holder),
    ),
  );
}

/** Consumer inbox Row (`_inbox`): one row per `(consumer, event_id)` a
 *  consumer applied.  The table comes from the shared migration chain; the
 *  consumers only write it with the raw claim insert. */

function inboxRowEntity(tables: SystemTables): { block: string; schemaName: string } {
  return renderRecordRowEntity(
    "ConsumerInboxRow",
    tables.name.inbox,
    [
      TEXT("consumer", { primary: true }),
      TEXT("eventId", { primary: true }),
      TIMESTAMPTZ("receivedAt"),
    ],
    tables.schema,
  );
}

/** One context schema's provenance history Row (`provenance_records`) — the
 *  MikroORM edition of the drizzle provenance table. */

function provenanceRecordEntity(pgSchema: string | undefined): {
  block: string;
  schemaName: string;
} {
  return renderRecordRowEntity(
    historyRowClass(pgSchema),
    "provenance_records",
    [
      TEXT("traceId", { primary: true }),
      TEXT("snapshotId"),
      TEXT("targetType"),
      TEXT("field"),
      JSONB("inputs", false),
      JSONB("computedValue", true),
      TIMESTAMPTZ("at"),
      TEXT("correlationId", { nullable: true }),
      TEXT("scopeId", { nullable: true }),
      TEXT("actorId", { nullable: true }),
      TEXT("parentId", { nullable: true }),
      TENANT(RUNTIME_ROW_TENANT, { nullable: true }),
    ],
    pgSchema,
  );
}

/** Row-entity class name for a workflow's persisted correlation state
 *  (`OrderFulfillment` → `OrderFulfillmentRow`).  Exported so the workflow
 *  builder's `usingMikro` store branch references the same symbol. */

export const mikroWorkflowRowClass = (wf: WorkflowIR): string => `${upperFirst(wf.name)}Row`;

/** Columns for a workflow's correlation-state Row: the correlation field is the
 *  string PK (an id column), every other declared saga state field maps through
 *  the shared `fieldColumns` — mirroring the drizzle `emitWorkflowStateTable`. */

function workflowStateColumns(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): MikroColumn[] {
  const corr = wf.correlationField;
  const cols: MikroColumn[] = (wf.stateFields ?? []).flatMap((f) =>
    f.name === corr
      ? [
          {
            prop: f.name,
            mikroType: "string",
            tsType: "string",
            nullable: false,
            primary: true,
            fieldName: columnOf(f),
          },
        ]
      : fieldColumns(f, ctx, "state"),
  );
  // The instance's tenant, which leads its key (`workflowInstanceRowScope`).  The ORM
  // wants a primary key and the table has none, since an instance may have no tenant:
  // the store writes the row by both columns itself.
  if (wf.instanceTenancy)
    cols.unshift(TENANT(RUNTIME_ROW_TENANT, { nullable: true, primary: true }));
  return cols;
}

/** Row-entity class name for a folded projection's read-model row
 *  (`OrderBoard` → `OrderBoardRow`).  Exported so the projection builder's
 *  `usingMikro` store branch references the same symbol. */

export const mikroProjectionRowClass = (proj: ProjectionIR): string =>
  `${upperFirst(proj.name)}Row`;

/** Columns for a folded projection's read-model Row: the correlation field is
 *  the string PK, every other state field maps through the shared `fieldColumns`
 *  but is forced NULLABLE — a fold upserts only the fields its event carries, so
 *  a row is partial until every contributing event arrives.  Mirrors the drizzle
 *  `emitProjectionTable`. */

function projectionStateColumns(proj: ProjectionIR, ctx: EnrichedBoundedContextIR): MikroColumn[] {
  const corr = proj.correlationField;
  const cols = proj.stateFields.flatMap((f): MikroColumn[] =>
    f.name === corr
      ? [
          {
            prop: f.name,
            mikroType: "string",
            tsType: "string",
            nullable: false,
            primary: true,
            fieldName: columnOf(f),
          },
        ]
      : fieldColumns(f, ctx, "state").map((c) => ({ ...c, nullable: true })),
  );
  // A tenant-scoped fold (`fold-tenancy.ts`): the row carries the tenant
  // columns and is keyed by `(tenantId, <key>)` — a composite primary key.
  const tenancy = foldTenancyFor(proj);
  if (tenancy) {
    for (const m of tenancy.metadata) cols.push(TENANT(m.field, { primary: true }));
  }
  return cols;
}

/** The `uniques:` block for each `unique (...)` key the aggregate declares —
 *  it names the index the migration chain creates (`<table>_<cols>_uq`).  A
 *  `softDeletable` key is partial (`WHERE is_deleted = false`, so a soft-deleted
 *  row frees its key), which MikroORM only expresses as the index's full DDL. */
function mikroUniquesLines(agg: EnrichedAggregateIR, pool: AggPool): string[] {
  const keys = agg.uniqueKeys ?? [];
  const member = agg.activeUniqueKey;
  if (keys.length === 0 && !member) return [];
  const table = aggregateTableName(agg, pool);
  const softDeletable = agg.capabilities?.includes("softDeletable") ?? false;
  const entries = keys.map((uk) => {
    const fields = uniqueKeyFields(agg, uk);
    const cols = fields.map((c) => columnNamed(agg.fields, c));
    const name = `${table}_${cols.join("_")}_uq`;
    if (softDeletable) {
      const ddl = `create unique index "${name}" on "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) where is_deleted = false`;
      return `    { name: "${name}", expression: ${JSON.stringify(ddl)} },`;
    }
    const props = fields.map((c) => JSON.stringify(c)).join(", ");
    return `    { name: "${name}", properties: [${props}] },`;
  });
  if (member) {
    const cols = member.fields.map((c) => columnNamed(agg.fields, c));
    const name = `${table}_${cols.join("_")}_uq`;
    const where = softDeletable ? `is_deleted = false and ${member.where}` : member.where;
    const ddl = `create unique index "${name}" on "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) where ${where}`;
    entries.push(`    { name: "${name}", expression: ${JSON.stringify(ddl)} },`);
  }
  return [`  uniques: [`, ...entries, `  ],`];
}

export function renderMikroEntities(
  aggs: readonly EnrichedAggregateIR[],
  ctx: EnrichedBoundedContextIR,
  shapeOf: (agg: EnrichedAggregateIR) => "relational" | "embedded" | "document" = (a) =>
    (a.savingShape as "relational" | "embedded" | "document" | undefined) ?? "relational",
  opts: {
    /** Where the deployable keeps its system tables. */
    systemTables: SystemTables;
    /** The same for `provenance_records` and `provenanceRecordRowOf`. */
    provenance?: readonly HistoryTarget[];
    outbox?: boolean;
    timerRuns?: boolean;
    /** The deployable owns an `every:` timer — map the `_timer` claim
     *  table. */
    timerClaim?: boolean;
    /** Some consumer claims in the consumer inbox (`deployableNeedsInbox`) —
     *  map the `_inbox` table. */
    inbox?: boolean;
    /** Maps an event-sourced aggregate / workflow to the context that declares
     *  it. A multi-context deployable passes one merged context here, and each
     *  `<Ctx>EventRow` must still be named after its stream's owner — the name
     *  the event-sourced repository and workflow fold helpers import. */
    resolveStreamContext?: (streamName: string) => string | undefined;
    /** The context that holds a built-in aggregate — `ctx` is a merged context on
     *  a multi-context deployable, where several can.  Absent: `ctx`. */
    holderOf?: (agg: EnrichedAggregateIR) => EnrichedBoundedContextIR | undefined;
  },
): string {
  const blocks: string[] = [];
  const schemaNames: string[] = [];
  // Event-sourced (`persistedAs: eventLog`) aggregates share a SINGLE
  // per-context `<ctx>_events` stream row (event-log-architecture.md),
  // discriminated by `stream_type`, rather than one table each.  Emitted once
  // after the per-aggregate walk; the entity maps the migrated table's
  // composite `(stream_type, stream_id, version)` PK and inert `seq` cursor.
  // An event-sourced WORKFLOW folds the same `<ctx>_events` stream (it has no
  // state table — see the correlation-row loop below), so it needs the stream
  // entity even when no AGGREGATE is event-sourced.  Gating on aggregates alone
  // meant a context whose only event-sourced thing was a workflow emitted no
  // entity at all, and the generated `http/workflows.ts` fell back to the
  // drizzle event store — importing `drizzle-orm`, which a `persistence:
  // mikroorm` project does not install, so the server died at import.
  const streamOwner = (name: string): string => opts.resolveStreamContext?.(name) ?? ctx.name;
  const eventLogOwners = [
    ...new Set([
      ...aggs.filter((agg) => agg.persistedAs === "eventLog").map((agg) => streamOwner(agg.name)),
      ...eventSourcedWorkflows(ctx.workflows ?? []).map((wf) => streamOwner(wf.name)),
    ]),
  ];
  for (const agg of aggs) {
    if (agg.persistedAs === "eventLog") continue;
    // A built-in over a runtime table owns none: its Row maps that table.
    const runtimeStore = agg.builtin ? runtimeTableStore(agg.name) : undefined;
    if (runtimeStore) {
      const { block, schemaName } = builtinRowEntity(
        agg,
        runtimeStore,
        opts.holderOf?.(agg) ?? ctx,
        aggs,
        opts.systemTables,
      );
      schemaNames.push(schemaName);
      blocks.push(block);
      continue;
    }
    // TPH concretes (aggregate-inheritance.md, sharedTable) own no Row — their
    // columns live in the base's shared table, emitted once for the base below.
    // …but a TPH concrete's contained parts still need their own child tables:
    // each part FKs the SHARED base row (the concrete has no table of its own),
    // and the part row's `parentId` holds that shared-table row id — which is
    // exactly the concrete's id (TPT-via-`contains`).  Mirrors emit/schema.ts.
    if (isTphConcrete(agg, aggs)) {
      const owner = tableOwnerName(agg, aggs);
      for (const part of agg.parts ?? []) {
        const { block, schemaName: partSchema } = renderPartRowEntity(
          part,
          ctx,
          partKeys(agg, part.name, owner),
          childTenantColumns(agg),
        );
        schemaNames.push(partSchema);
        blocks.push(block);
      }
      // …and its `X id[]` fields their pivot rows.
      for (const assoc of agg.associations ?? []) {
        const { block, schemaName: s } = renderJoinRowEntity(assoc, childTenantColumns(agg));
        schemaNames.push(s);
        blocks.push(block);
      }
      // …and its value-object collections, inherited ones included, keep their
      // child tables, FK'd to the shared base row like the parts.
      for (const owned of [agg, ...(agg.parts ?? [])]) {
        for (const { block, schemaName: s } of renderValueCollectionRowEntities(
          owned,
          ctx,
          childTenantColumns(agg),
        )) {
          schemaNames.push(s);
          blocks.push(block);
        }
      }
      continue;
    }
    // Abstract bases own no table EXCEPT a TPH root, which owns the shared
    // table (a TPC / intermediate abstract base emits nothing).
    if (agg.isAbstract && !isTphBase(agg, aggs)) continue;
    // TPH base → the one shared hierarchy table; document → one `(id, data,
    // version)` jsonb blob; embedded → root columns + one jsonb column per
    // containment; else the aggregate's own Row (a TPC concrete carries its
    // merged base+own fields via columnsOf).
    const shape = shapeOf(agg);
    const embedded = shape === "embedded";
    const document = shape === "document";
    const tph = isTphBase(agg, aggs);
    const discriminated = isDiscriminatedTphBase(agg, aggs);
    const own = tph
      ? tphRootColumns(agg, ctx, discriminated)
      : document
        ? documentColumnsOf(agg)
        : embedded
          ? embeddedColumnsOf(agg, ctx)
          : columnsOf(agg, ctx);
    const cols = savesAsRead(agg) ? [...own, XMIN] : own;
    const cls = heldRowClassOf(agg, opts.holderOf?.(agg) ?? ctx);
    const schemaName = `${cls}Schema`;
    schemaNames.push(schemaName);
    const classFields = cols.map(classFieldLine);
    const propLines = cols.map(mikroPropertyLine);
    // The aggregate's read scope, declared once as named default filters.  A
    // `document` row is an opaque blob (no queryable columns) — its repository
    // evaluates the scope in the app instead.
    const filterLines = document
      ? []
      : mikroSchemaFilterLines(agg, mikroSchemaFilters(agg, aggs), (name) =>
          name === agg.name ? cls : rowClassOf(name),
        );
    // A TPH root is the ABSTRACT parent of one subclass schema per concrete
    // (single-table inheritance): the discriminator column and its map live
    // here, so the ORM scopes `find(CarRow)` to `kind = 'Car'` and hydrates
    // `find(VehicleRow)` as the right subclass.  A childless base maps a plain
    // table: no discriminator, nothing to be abstract over.
    const concretes = tph ? tphConcreteAggregates(agg, aggs) : [];
    const stiLines = discriminated
      ? [
          `  abstract: true,`,
          `  discriminatorColumn: "kind",`,
          `  discriminatorMap: { ${concretes
            .map((c) => `${JSON.stringify(discriminatorValue(c, aggs))}: ${rowClassOf(c.name)}`)
            .join(", ")} },`,
        ]
      : [];
    const taken = new Set(cols.map((c) => c.prop));
    const concreteCols = concretes.map((c) => ({
      agg: c,
      cls: rowClassOf(c.name),
      cols: [...tphConcreteColumns(c, agg, taken, ctx), ...(savesAsRead(c) ? [XMIN] : [])],
    }));
    // A TPH root's `discriminatorMap` names the concrete CLASSES, so every class
    // of the hierarchy is declared before the first schema is built.
    if (tph) {
      blocks.push(
        lines(
          `export class ${cls} {`,
          ...classFields,
          `}`,
          "",
          ...concreteCols.flatMap((c) => [
            `export class ${c.cls} extends ${cls} {`,
            ...c.cols.map(classFieldLine),
            `}`,
            "",
          ]),
        ),
      );
    }
    blocks.push(
      lines(
        ...(tph ? [] : [`export class ${cls} {`, ...classFields, `}`, ""]),
        `export const ${schemaName} = new ${mikroCore("EntitySchema")}<${cls}>({`,
        `  class: ${cls},`,
        `  tableName: "${aggregateTableName(agg, ctx.aggregates)}",`,
        ...stiLines,
        `  properties: {`,
        ...propLines,
        `  },`,
        ...filterLines,
        ...mikroUniquesLines(agg, ctx.aggregates),
        `});`,
        "",
      ),
    );
    // Each concrete is a subclass schema: only its own columns are declared, the
    // table, discriminator and filters are the root's.
    for (const c of concreteCols) {
      const cschema = `${c.cls}Schema`;
      schemaNames.push(cschema);
      blocks.push(
        lines(
          `export const ${cschema} = new ${mikroCore("EntitySchema")}<${c.cls}, ${cls}>({`,
          `  class: ${c.cls},`,
          `  extends: ${cls},`,
          `  properties: {`,
          ...c.cols.map(mikroPropertyLine),
          `  },`,
          `});`,
          "",
        ),
      );
    }
    // `Id[]` reference-collection associations persist as pivot Row entities
    // (composite-PK join tables), one per declared collection field.  Under
    // document (whole blob) OR embedded (id-string array folded onto the root
    // jsonb column, see `embeddedColumnsOf`) they ride inline — no pivot table.
    if (!document && !embedded)
      for (const assoc of agg.associations ?? []) {
        const { block, schemaName: joinSchema } = renderJoinRowEntity(
          assoc,
          childTenantColumns(agg),
        );
        schemaNames.push(joinSchema);
        blocks.push(block);
      }
    // Contained entity parts persist as parent-scoped child Row entities
    // (relational shape only), one table per declared part.  Under embedded
    // (jsonb containment columns) or document (whole blob) they fold in — no
    // child tables.
    if (!embedded && !document) {
      for (const part of agg.parts ?? []) {
        const { block, schemaName: partSchema } = renderPartRowEntity(
          part,
          ctx,
          partKeys(agg, part.name, agg.name),
          childTenantColumns(agg),
        );
        schemaNames.push(partSchema);
        blocks.push(block);
      }
      // Value-object collections: one child table each, on the root and on
      // every part.
      for (const owned of [agg, ...(agg.parts ?? [])]) {
        for (const { block, schemaName: s } of renderValueCollectionRowEntities(
          owned,
          ctx,
          childTenantColumns(agg),
        )) {
          schemaNames.push(s);
          blocks.push(block);
        }
      }
    }
  }
  for (const owner of eventLogOwners) {
    const cls = eventRowClassOf(owner);
    const schemaName = `${cls}Schema`;
    // The tenant of a stream that has one.  A project's contexts are merged here, so
    // the class is asked for this log's own streams.
    const tenancy = eventLogTenantClass(
      {
        aggregates: aggs.filter((a) => streamOwner(a.name) === owner),
        workflows: (ctx.workflows ?? []).filter((w) => streamOwner(w.name) === owner),
      },
      { tenancy: undefined },
    );
    const tenant = tenancy === "none" ? undefined : eventLogTenantMetadata(ctx)[0]!;
    schemaNames.push(schemaName);
    blocks.push(
      lines(
        `export class ${cls} {`,
        // OPTIONAL, unlike every other column: `seq` is a DB-generated
        // `bigserial` (see the property below), so every append omits it — and
        // MikroORM derives `RequiredEntityData` from the CLASS, not from the
        // `autoincrement` flag.  Declared required, `em.insert(<Ctx>EventRow, {…})`
        // fails `tsc` with "Property 'seq' is missing" on every event-sourced
        // append.  Found by's compile proof: no gate hid this
        // one, the tsc TIERS did — the corpus tsc gates run drizzle only, and the
        // mikro behavioural leg builds with esbuild (no typecheck), so an
        // event-sourced aggregate or workflow on `persistence: mikroorm` has
        // never actually been type-checked.
        "  seq?: number;",
        "  streamType!: string;",
        "  streamId!: string;",
        "  version!: number;",
        "  type!: string;",
        "  data!: unknown;",
        "  occurredAt!: Date;",
        ...(tenant
          ? [`  ${tenant.field}${tenancy === "tenant" ? "!: string" : "?: string | null"};`]
          : []),
        "}",
        "",
        `export const ${schemaName} = new ${mikroCore("EntitySchema")}<${cls}>({`,
        `  class: ${cls},`,
        `  tableName: "${eventLogTable(owner)}",`,
        "  properties: {",
        // `seq` — context-global monotonic cursor, a sequence-backed column in
        // the migration chain; not part of the PK.  The `autoincrement` flag
        // keeps MikroORM treating it as DB-generated, so every event insert
        // leaves it out of the column list.
        '    seq: { type: "number", columnType: "bigserial", autoincrement: true },',
        // Composite `(stream_type, stream_id, version)` PK: every ES stream in
        // the context shares this table, discriminated by `streamType`.
        '    streamType: { type: "string", primary: true },',
        '    streamId: { type: "string", primary: true },',
        '    version: { type: "number", primary: true },',
        '    type: { type: "string" },',
        '    data: { type: "json", columnType: "jsonb" },',
        '    occurredAt: { type: "Date", columnType: "timestamptz" },',
        ...(tenant
          ? [
              `    ${tenant.field}: { type: "uuid"${tenancy === "tenant" ? "" : ", nullable: true"} },`,
            ]
          : []),
        "  },",
        "});",
        "",
      ),
    );
  }
  // Persisted workflow-correlation state (workflow-and-applier.md A2-S2): one
  // Row per non-event-sourced correlation-bearing workflow — the MikroORM twin
  // of the drizzle `emitWorkflowStateTable`.  The in-process dispatcher's
  // load/save helpers (http/workflows.ts, usingMikro branch) read/upsert these.
  // An event-sourced workflow folds its `<ctx>_events` stream instead (no state
  // table), and a plain command workflow has no correlation field → no Row.
  for (const wf of ctx.workflows ?? []) {
    if (!hasStateRow(wf)) continue;
    const { block, schemaName } = renderRecordRowEntity(
      mikroWorkflowRowClass(wf),
      workflowStateTableName(wf.name),
      workflowStateColumns(wf, ctx),
    );
    schemaNames.push(schemaName);
    blocks.push(block);
  }
  // Folded-projection read-model Row entities (projection.md): one Row per
  // FOLDED projection — the MikroORM twin of the drizzle `emitProjectionTable`.
  // The in-process dispatcher's fold helpers (http/projections.ts, usingMikro
  // branch) load/upsert these; the by-key/list read routes read them.  Query-
  // time projections have no read-model row and are skipped.
  for (const proj of foldTables(ctx.projections ?? [])) {
    const { block, schemaName } = renderRecordRowEntity(
      mikroProjectionRowClass(proj),
      projectionTableName(proj),
      projectionStateColumns(proj, ctx),
    );
    schemaNames.push(schemaName);
    blocks.push(block);
  }
  // Provenance history Row entities — emitted (like the drizzle
  // `provenance_records` table) only when the model has a
  // provenanced field, so a plain project pays nothing.
  if (opts.provenance?.length) {
    for (const pgSchema of historySchemas(opts.provenance)) {
      const { block, schemaName } = provenanceRecordEntity(pgSchema);
      schemaNames.push(schemaName);
      blocks.push(block);
    }
    blocks.push(`${renderHistoryLookup(opts.provenance, historyRowClass, HISTORY_ROWS_OF)}\n`);
  }
  // Transactional-outbox Row — emitted (like the drizzle `_outbox` table)
  // only when a context carries a durable channel, so a project with no
  // at-least-once delivery contract pays nothing.
  if (opts.outbox) {
    const { block, schemaName } = outboxRowEntity(opts.systemTables);
    schemaNames.push(schemaName);
    blocks.push(block);
  }
  // Timer-scheduler watermark Row — only for a deployable that OWNS a timer
  // (the same condition that emits `scheduler.ts`).
  if (opts.timerRuns) {
    const { block, schemaName } = timerRunsRowEntity(opts.systemTables);
    schemaNames.push(schemaName);
    blocks.push(block);
  }
  if (opts.timerClaim) {
    const { block, schemaName } = timerClaimRowEntity(opts.systemTables);
    schemaNames.push(schemaName);
    blocks.push(block);
  }
  if (opts.inbox) {
    const { block, schemaName } = inboxRowEntity(opts.systemTables);
    schemaNames.push(schemaName);
    blocks.push(block);
  }
  return (
    lines(
      "// Auto-generated.  Do not edit by hand.",
      "// MikroORM persistence model — Row entities mapped to the relational",
      "// tables.  Kept separate from the rich domain aggregates; the per-",
      "// aggregate repository maps between them.",
      tsImportSlot("@mikro-orm/core"),
      tsImportSlot(NODE_MODULES.callerFilters),
      tsImportSlot(authModule("middleware")),
      "",
      ...(blocks.some((b) => b.includes(FILTER_USER)) ? FILTER_USER_FN : []),
      ...blocks,
      `export const entities = [${schemaNames.join(", ")}];`,
    ) + "\n"
  );
}
