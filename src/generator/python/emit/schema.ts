import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
import {
  aggregateTableName,
  partTableName,
  projectionTableName,
} from "../../../ir/enrich/storage-names.js";
import { isTenantScopedStream, STREAM_TENANT_METADATA } from "../../../ir/enrich/stream-tenancy.js";
import { foldRowHoldsValue, hasDurableEvents } from "../../../ir/plan/index.js";
import type {
  AggregateIR,
  AssociationIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
  ProjectionIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { isQueryTimeProjection } from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import {
  discriminatorValue,
  isDiscriminatedTphBase,
  isTphBase,
  isTphConcrete,
  ownFieldsOf,
  tableOwnerName,
  tphConcretesOf,
} from "../../../ir/util/inheritance.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import type { ResolvedDataSource } from "../../../ir/util/resolve-datasource.js";
import { effectiveSavingShape } from "../../../ir/util/resolve-datasource.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { lines } from "../../../util/code-builder.js";
import { pythonIdent, snake, workflowStateTableName } from "../../../util/naming.js";
import { ROW_VERSION_COLUMN } from "../../../util/row-version.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { pyRef } from "../../_imports/python.js";
import { pyIdColumnType, pyIntColumnType } from "../codec-spelling.js";
import {
  columnsForFields,
  contextEventRowClassName,
  contextEventsTableName,
  joinRowClassName,
  type PyColumn,
  pyColumnAttr,
  rowClassName,
  valueCollectionChildColumns,
  valueCollectionRowClassName,
} from "../py-columns.js";
import { PY, pyVoOrEnum } from "../py-symbols.js";
import { hydrateField, persistFieldValue } from "../repository-builder.js";
import { PY_CALENDAR_DATE, PY_CALENDAR_DATE_NAME } from "./calendar-date.js";
import { provColumn } from "./provenance.js";
// ---------------------------------------------------------------------------
// A context's `models.py` — SQLAlchemy 2 typed declarative models, one
// `Base` per context.  Table /
// column / index naming mirrors the Drizzle schema exactly (snake_case
// columns, the `src/ir/enrich/storage-names.ts` tables, part FK column
// `<parent>_id` behind the `parent_id` attribute, join tables
// `snake(owner)_snake(field)` with composite PK + reverse index) so
// every backend reads/writes the same shared Postgres DDL.
//
// Deferred shapes (guarded out, landing with their slices): TPH/TPC
// inheritance (S13), event-log + document + embedded persistence
// (S14), `<VO>[]` value-collection child tables, workflow state (S15).
// ---------------------------------------------------------------------------

export type PyDataSourceLookup = (agg: AggregateIR) => ResolvedDataSource | undefined;

/** A context's models module text and the row classes it declares. */
export interface PyModels {
  text: string;
  rows: string[];
}

/** `ctx` is the deployable's merged context narrowed to ONE hosted context's
 *  aggregates, workflows and projections: the lookups a model needs (value
 *  objects, enums) reach the whole deployable, the rows are the context's own. */
export function renderPySchema(
  ctx: EnrichedBoundedContextIR,
  resolveDataSource?: PyDataSourceLookup,
  /** Per-workflow saga-table schema, resolved from the workflow's OWNING
   *  context (`ctx` here may be a merged union).  Built by the caller via
   *  `resolveContextSchema`; undefined → unqualified, byte-identical. */
  resolveWorkflowSchema?: (wf: WorkflowIR) => string | undefined,
  /** Per-projection read-model-table schema — same owning-context map-back. */
  resolveProjectionSchema?: (proj: ProjectionIR) => string | undefined,
  /** Per-stream OWNING-context name lookup — maps an event-sourced aggregate /
   *  workflow name to the context that declares it.  This `ctx` may be a merged
   *  union (multi-context deployable), so the per-context `<ctx>_events` model
   *  must be named after the stream's OWNING context (matching the repository +
   *  migrations), not the merged `ctx.name`.  Absent → the merged `ctx.name`,
   *  byte-identical for single-context systems. */
  resolveStreamContext?: (streamName: string) => string | undefined,
): PyModels | null {
  const models: string[] = [];
  for (const agg of ctx.aggregates) {
    // Event-sourced (`persistedAs: eventLog`): the aggregate's stream lives in
    // the single per-context `<ctx>_events` log emitted once below (shared by
    // every ES aggregate + ES workflow, discriminated by `stream_type`), not a
    // per-aggregate table.
    if (agg.persistedAs === "eventLog") continue;
    // TPH (`sharedTable`) BEATS the saving-shape modifier, and the check has to
    // come FIRST — before `document` / `embedded` — because a TPH concrete owns
    // no table of its own at all.  The phase-⑨ migration builder already rules
    // this way (`tablesForOneAggregate`, src/system/migrations-builder.ts: the
    // `isTphConcrete` / `isTphBase` arms precede the shape arms, with the
    // comment "mirrors the schema emitter"), and so does the drizzle schema
    // emitter — so the runtime DDL for `shape: embedded` × TPH is the shared
    // base table plus relational child tables for the containments, with NO
    // jsonb column anywhere.
    //
    // Ordered the other way round (which is how this loop shipped), the
    // embedded arm claimed the concrete first and python emitted a SECOND
    // table — `things` with a jsonb `lines` column — that the DDL never
    // creates, while the TPH base table already carried the same columns.  The
    // repository then split across both (`save` → `ThingRow`, a `find` →
    // `ThingBaseRow`), which is pairwise F13: `ruff` F821 on the un-imported
    // owner row, and a write to a non-existent relation behind it.
    //
    // `document` / `persistedAs: eventLog` cannot reach a `sharedTable` base at
    // all — `loom.es-tph-forced-own-table` (src/language/validators/
    // inheritance.ts) makes the author write `inheritanceUsing: ownTable` — so
    // `embedded` is the only crossing this ordering changes.
    if (isTphBase(agg, ctx.aggregates) || isTphConcrete(agg, ctx.aggregates)) {
      const tphDs = resolveDataSource?.(agg);
      models.push(...tphModels(agg, ctx, tphDs?.schema, tphDs?.tablePrefix));
      continue;
    }
    // shape: document: the whole aggregate tree is one jsonb blob — the
    // canonical document triple `(id, data, version)`.
    if (effectiveSavingShape(agg as EnrichedAggregateIR, resolveDataSource?.(agg)) === "document") {
      const dds = resolveDataSource?.(agg);
      models.push(
        renderDocumentModel(
          agg,
          aggregateTableName(agg, ctx.aggregates),
          dds?.schema,
          dds?.tablePrefix,
        ),
      );
      continue;
    }
    // shape: embedded: the root stays a queryable row, but each
    // containment folds into one JSONB column and reference collections
    // fold into a JSONB id-array column — no part / join tables.
    if (effectiveSavingShape(agg as EnrichedAggregateIR, resolveDataSource?.(agg)) === "embedded") {
      const eds = resolveDataSource?.(agg);
      models.push(renderEmbeddedModel(agg, ctx, eds?.schema, eds?.tablePrefix));
      continue;
    }
    // dataSource-driven routing — the table lives in the binding's
    // schema (default `snake(context)`), exactly where the shared DDL
    // (sql-pg) creates it.
    const ds = resolveDataSource?.(agg);
    const schema = ds?.schema;
    const prefix = ds?.tablePrefix;
    // TPC base: owns no table (each concrete is standalone).
    if (agg.isAbstract) continue;
    models.push(
      renderModel(
        agg.name,
        aggregateTableName(agg, ctx.aggregates),
        agg,
        undefined,
        ctx,
        schema,
        prefix,
      ),
    );
    for (const part of agg.parts) {
      models.push(
        renderModel(
          part.name,
          partTableName(part),
          part,
          directParentName(agg, part.name, agg.name),
          ctx,
          schema,
          prefix,
        ),
      );
    }
    for (const assoc of (agg as EnrichedAggregateIR).associations ?? []) {
      models.push(renderJoinModel(assoc, schema, prefix));
    }
    // Id-less child tables for `<VO>[]` value-object collections — one row
    // per element keyed by (parent_fk, ordinal), columns flattened from the
    // value object.  Plain relational shape, portable across SQL backends.
    for (const vc of valueCollectionsFor(agg)) {
      models.push(renderValueCollectionModel(vc, ctx, schema, prefix));
    }
    for (const part of agg.parts) {
      for (const vc of valueCollectionsFor(part)) {
        models.push(renderValueCollectionModel(vc, ctx, schema, prefix));
      }
    }
  }
  // The single per-context event log (event-log-architecture.md): ONE
  // `<ctx>_events` table shared by every `persistedAs: eventLog` aggregate and
  // every `eventSourced` workflow in the context, discriminated by
  // `stream_type`.  Its schema/prefix follows the context's event-sourced
  // streams (aggregate binding first, else the workflow schema resolver) —
  // mirrors the Drizzle call site.
  // Keyed by OWNING context — `ctx` may be a merged union of several contexts
  // (multi-context deployable), so each owning context that has any
  // event-sourced stream gets its own `<owner>_events` model, matching the
  // repository + migrations.  Aggregate binding fixes the schema/prefix first
  // (an owner with both an ES aggregate and an ES workflow shares one log).
  const eventLogs = new Map<
    string,
    { schema?: string; prefix?: string; carriesTenant?: boolean }
  >();
  for (const agg of ctx.aggregates) {
    if (agg.persistedAs !== "eventLog") continue;
    const owner = resolveStreamContext?.(agg.name) ?? ctx.name;
    if (!eventLogs.has(owner)) {
      const ds = resolveDataSource?.(agg);
      eventLogs.set(owner, { schema: ds?.schema, prefix: ds?.tablePrefix });
    }
    // A tenant-scoped stream's log carries the tenant metadata columns.
    if (isTenantScopedStream(agg)) eventLogs.get(owner)!.carriesTenant = true;
  }
  for (const wf of ctx.workflows) {
    if (!wf.eventSourced) continue;
    const owner = resolveStreamContext?.(wf.name) ?? ctx.name;
    if (!eventLogs.has(owner)) {
      eventLogs.set(owner, { schema: resolveWorkflowSchema?.(wf) });
    }
  }
  for (const [owner, info] of eventLogs) {
    models.push(renderEventLogModel(owner, info.schema, info.prefix, info.carriesTenant));
  }
  // Persisted workflow-correlation state (workflow-and-applier.md A2-S2):
  // one row per running instance, keyed by the correlation field.  The
  // shared migration leaves these unqualified (public schema).
  for (const wf of ctx.workflows) {
    if (!wf.correlationField) continue;
    // An `eventSourced` workflow's stream lives in the shared per-context
    // `<ctx>_events` log emitted above (folded on load, filtered by
    // `stream_type`) — no per-workflow state table.
    if (wf.eventSourced) continue;
    // The saga table lands in the workflow's owning-context schema, matching
    // the migration DDL (unqualified when the context has no binding).
    const wfSchema = resolveWorkflowSchema?.(wf);
    models.push(renderWorkflowStateModel(wf, ctx, wfSchema));
  }
  // Projection read models (projection.md): one context-owned read-model row
  // per projection, keyed by its correlation column, non-key columns nullable
  // (a fold upserts partial rows) — matches the shared nullable DDL.
  for (const proj of ctx.projections) {
    // A QUERY-TIME projection has no read-model table — it is computed live
    // from its source on every read, and `buildMigrations` emits no DDL for
    // it.  Mapping one anyway produced a keyless `Base` subclass over a table
    // that does not exist, and SQLAlchemy refuses to configure a mapper with
    // no primary key: `configure_mappers()` raised at import time, so the
    // WHOLE app failed to boot as soon as any query-time projection existed.
    // The other four backends already skip these here.
    if (isQueryTimeProjection(proj)) continue;
    models.push(renderProjectionStateModel(proj, ctx, resolveProjectionSchema?.(proj)));
  }
  if (models.length === 0) return null;
  const body = models.join("\n\n\n");
  return {
    text: lines(
      `"""SQLAlchemy persistence models of ${ctx.name}.  Auto-generated."""`,
      "",
      "from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column",
      "",
      "",
      "class Base(DeclarativeBase):",
      "    pass",
      "",
      "",
      body,
      "",
    ),
    rows: models.flatMap((m) =>
      [...m.matchAll(/^class (\w+)\(/gm)].map((r) => r[1]!).filter((n) => n !== "Base"),
    ),
  };
}

/** `app/platform/db/schema.py`: the runtime tables no context owns — the
 *  `Base` of the audit / provenance history rows, and the transactional outbox
 *  (docs/channels.md) when any channel asks for durability. */
export function renderPyPlatformSchema(ctx: EnrichedBoundedContextIR): PyModels {
  const models = hasDurableEvents(ctx) ? [renderOutboxModel()] : [];
  // `Mapped` / `mapped_column` are only used by the outbox row.
  const ormNames =
    models.length > 0 ? ["DeclarativeBase", "Mapped", "mapped_column"] : ["DeclarativeBase"];
  return {
    text: lines(
      `"""SQLAlchemy models of the runtime tables.  Auto-generated."""`,
      "",
      `from sqlalchemy.orm import ${ormNames.join(", ")}`,
      "",
      "",
      "class Base(DeclarativeBase):",
      "    pass",
      "",
      "",
      models.join("\n\n\n"),
      "",
    ),
    rows: models.flatMap((m) =>
      [...m.matchAll(/^class (\w+)\(/gm)].map((r) => r[1]!).filter((n) => n !== "Base"),
    ),
  };
}

const sa = (name: string): string => pyRef("sqlalchemy", name);
const SA = {
  BigInteger: sa("BigInteger"),
  Boolean: sa("Boolean"),
  Date: sa("Date"),
  DateTime: sa("DateTime"),
  Identity: sa("Identity"),
  Index: sa("Index"),
  Integer: sa("Integer"),
  Numeric: sa("Numeric"),
  PrimaryKeyConstraint: sa("PrimaryKeyConstraint"),
  Text: sa("Text"),
  text: sa("text"),
  Uuid: sa("Uuid"),
} as const;
const PG = {
  ARRAY: pyRef("sqlalchemy.dialects.postgresql", "ARRAY"),
  JSONB: pyRef("sqlalchemy.dialects.postgresql", "JSONB"),
} as const;

/** The importable names a `PyColumn` type expression may carry — its python
 *  annotation (`Decimal`, `datetime`, `FileRef`) and its SQLAlchemy column
 *  type (`Numeric(19, 4)`, `ARRAY(Text)`, …) — keyed by spelling.  Column
 *  descriptors are plain data shared with the repository emitters, so the
 *  closed vocabulary is marked here, where the column is rendered. */
const TYPE_NAMES: Record<string, string> = {
  ...SA,
  ...PG,
  Decimal: PY.Decimal,
  datetime: PY.datetime,
  [PY_CALENDAR_DATE_NAME]: PY_CALENDAR_DATE,
  FileRef: PY.FileRef,
};

function markTypeNames(typeExpr: string): string {
  return typeExpr.replace(/\b[A-Za-z_]\w*\b/g, (n) =>
    n !== "text" && Object.hasOwn(TYPE_NAMES, n) ? TYPE_NAMES[n]! : n,
  );
}

interface FieldOwner {
  fields: AggregateIR["fields"];
}

function renderModel(
  name: string,
  /** The row's table (`aggregateTableName` / `partTableName`). */
  table: string,
  owner: FieldOwner,
  parentName: string | undefined,
  ctx: EnrichedBoundedContextIR,
  schema?: string,
  prefix?: string,
): string {
  const tableName = `${prefix ?? ""}${table}`;
  const cols: PyColumn[] = [
    { attr: "id", pyType: "str", saType: pyIdColumnType(), optional: false, primaryKey: true },
    ...(parentName
      ? [
          {
            attr: "parent_id",
            sqlName: `${snake(parentName)}_id`,
            pyType: "str",
            saType: pyIdColumnType(),
            optional: false,
          },
        ]
      : []),
    ...columnsForFields(owner.fields, ctx),
    // Co-located provenance lineage (provenance.md): a `<field>_provenance`
    // jsonb column per provenanced field, holding the current lineage.  The
    // column itself is added by the LATE hand-emitted migration; the model
    // declares it so the save persist / hydrate read type-check.
    ...provenanceColumns(owner.fields),
  ];
  const tableArgs = [
    ...(parentName
      ? // Index name keys off the real FK column (`<parent>_id`), matching the
        // shared migration's `CREATE INDEX <table>_<parent>_id_idx`.
        [
          `        ${SA.Index}("${tableName}_${snake(parentName)}_id_idx", "${snake(parentName)}_id"),`,
        ]
      : []),
    ...(schema ? [`        {"schema": "${schema}"},`] : []),
  ];
  return lines(
    `class ${rowClassName(name)}(Base):`,
    `    __tablename__ = "${tableName}"`,
    tableArgs.length > 0 ? ["    __table_args__ = (", ...tableArgs, "    )"] : null,
    "",
    cols.map(renderColumn),
  );
}

/** Co-located `<field>_provenance` jsonb columns for an owner's provenanced
 *  fields (provenance.md).  Nullable — null until the field is first written. */
function provenanceColumns(fields: AggregateIR["fields"]): PyColumn[] {
  return fields
    .filter((f) => f.provenanced)
    .map((f) => ({
      attr: provColumn(f.name),
      pyType: "object",
      saType: "JSONB",
      optional: true,
    }));
}

function renderColumn(c: PyColumn): string {
  const pyType = markTypeNames(c.pyType);
  const annotation = c.optional ? `${pyType} | None` : pyType;
  // A column whose snake name is a python keyword (`def`) is mapped under the
  // escaped attribute (`def_`) with the SQL name spelled explicitly, so the
  // table keeps the column every other backend and the migration use
  // (eval item 6, ruling D2).
  const attr = pyColumnAttr(c);
  const sqlName = c.sqlName ?? (attr !== c.attr ? c.attr : undefined);
  const args = [
    sqlName ? `"${sqlName}"` : null,
    markTypeNames(c.saType),
    c.primaryKey ? "primary_key=True" : null,
    c.nullableColumn ? "nullable=True" : null,
  ].filter((a): a is string => a != null);
  return `    ${attr}: Mapped[${annotation}] = mapped_column(${args.join(", ")})`;
}

/** Document-shaped aggregate (`shape: document`): the whole tree is one
 *  jsonb blob, so the table is the canonical document triple — `id` (PK),
 *  `data` (the serialised tree, JSONB), `version` (optimistic counter). */
function renderDocumentModel(
  agg: AggregateIR,
  table: string,
  schema?: string,
  prefix?: string,
): string {
  const tableName = `${prefix ?? ""}${table}`;
  return lines(
    `class ${agg.name}Row(Base):`,
    `    __tablename__ = "${tableName}"`,
    ...(schema ? [`    __table_args__ = ({"schema": "${schema}"},)`] : []),
    "",
    `    id: Mapped[str] = mapped_column(${SA.Uuid}(as_uuid=False), primary_key=True)`,
    `    data: Mapped[object] = mapped_column(${PG.JSONB})`,
    `    ${ROW_VERSION_COLUMN}: Mapped[int] = mapped_column(${SA.Integer})`,
  );
}

/** Embedded-children aggregate (`shape: embedded`): the root is a normal
 *  queryable row — `id` plus its flattened scalar / VO / `X id` columns,
 *  exactly like the relational root — but each containment folds into one
 *  JSONB column and reference collections (`X id[]`) fold into a JSONB
 *  id-array column.  No part tables, no join tables (parity with the
 *  shared DDL's `embeddedTableForAggregate`). */
function renderEmbeddedModel(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  schema?: string,
  prefix?: string,
): string {
  const tableName = `${prefix ?? ""}${aggregateTableName(agg, ctx.aggregates)}`;
  const cols: PyColumn[] = [
    { attr: "id", pyType: "str", saType: pyIdColumnType(), optional: false, primaryKey: true },
  ];
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      cols.push({ attr: snake(f.name), pyType: "object", saType: "JSONB", optional: !!f.optional });
      continue;
    }
    cols.push(...columnsForFields([f], ctx));
  }
  for (const c of agg.contains) {
    cols.push({ attr: snake(c.name), pyType: "object", saType: "JSONB", optional: false });
  }
  return lines(
    `class ${rowClassName(agg.name)}(Base):`,
    `    __tablename__ = "${tableName}"`,
    schema ? ["    __table_args__ = (", `        {"schema": "${schema}"},`, "    )"] : null,
    "",
    cols.map(renderColumn),
  );
}

/** The single per-context append-only event log `<ctx>_events`
 *  (event-log-architecture.md) — one table per bounded context, shared by
 *  every `persistedAs: eventLog` aggregate stream AND every `eventSourced`
 *  workflow stream.  A row is one recorded event keyed by
 *  `(stream_type, stream_id, version)`: `stream_type` discriminates the owning
 *  aggregate/workflow (each fold reads only its own rows), `stream_id` is the
 *  aggregate id / workflow correlation key, `version` its gap-free per-stream
 *  position (the optimistic-concurrency control).  `seq` is the context-global
 *  monotonic cursor (`BIGSERIAL`, DB-assigned, carried inert). */
function renderEventLogModel(
  ctxName: string,
  schema?: string,
  prefix?: string,
  carriesTenant = false,
): string {
  const tableName = `${prefix ?? ""}${contextEventsTableName(ctxName)}`;
  return lines(
    `class ${contextEventRowClassName(ctxName)}(Base):`,
    `    __tablename__ = "${tableName}"`,
    "    __table_args__ = (",
    `        ${SA.PrimaryKeyConstraint}("stream_type", "stream_id", "version"),`,
    ...(schema ? [`        {"schema": "${schema}"},`] : []),
    "    )",
    "",
    // `seq` — context-global monotonic cursor (bigserial); DB-assigned, so
    // `Identity()` marks it server-generated (inserts omit it).
    `    seq: Mapped[int] = mapped_column(${SA.BigInteger}, ${SA.Identity}(), unique=True)`,
    `    stream_type: Mapped[str] = mapped_column(${SA.Text})`,
    // The shared DDL types stream_id TEXT (Drizzle parity), not UUID.
    `    stream_id: Mapped[str] = mapped_column(${SA.Text})`,
    `    version: Mapped[int] = mapped_column(${SA.Integer})`,
    `    type: Mapped[str] = mapped_column(${SA.Text})`,
    `    data: Mapped[object] = mapped_column(${PG.JSONB})`,
    `    occurred_at: Mapped[${PY.datetime}] = mapped_column(${SA.DateTime}(timezone=True))`,
    // The tenant metadata of a tenant-scoped stream (`stream-tenancy.ts`):
    // nullable, because the log's other streams leave it unset.
    ...(carriesTenant
      ? STREAM_TENANT_METADATA.map(
          (m) => `    ${m.column}: Mapped[str | None] = mapped_column(${SA.Text})`,
        )
      : []),
  );
}

/** Saga-state row for a correlation-bearing workflow — PK is the
 *  id-shaped correlation column (UUID, parity with the shared DDL);
 *  reference-collection state fields fold to JSONB. */
function renderWorkflowStateModel(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  schema?: string,
): string {
  const tableName = workflowStateTableName(wf.name);
  const corr = wf.correlationField as string;
  const cols: PyColumn[] = [];
  for (const f of wf.stateFields ?? []) {
    if (f.name === corr) {
      cols.push({
        attr: snake(f.name),
        pyType: "str",
        saType: pyIdColumnType(),
        optional: false,
        primaryKey: true,
      });
      continue;
    }
    const t = f.type.kind === "optional" ? f.type.inner : f.type;
    if (isRefCollectionType(t)) {
      cols.push({
        attr: snake(f.name),
        pyType: "object",
        saType: "JSONB",
        optional: !!f.optional,
      });
      continue;
    }
    cols.push(...columnsForFields([f], ctx));
  }
  return lines(
    `class ${wf.name}Row(Base):`,
    `    __tablename__ = "${tableName}"`,
    schema ? `    __table_args__ = ({"schema": "${schema}"},)` : null,
    "",
    cols.map(renderColumn),
    ...(wf.stateFields ?? [])
      .filter((f) => f.name !== corr)
      .flatMap((f) => valueObjectStateProperty(f, ctx)),
  );
}

/** A value-object state field is FLATTENED to its leaf columns
 *  (`total_amount` / `total_currency`, the shared migration's shape), but the
 *  workflow handlers and the instance routes read and write it whole
 *  (`state.total = Money(…)`, `row.total`).  A property pair over the leaf
 *  columns gives the row that attribute: the getter rebuilds the value object
 *  exactly as a repository hydrates one (`hydrateField`), the setter writes
 *  the leaves exactly as a repository persists one (`persistFieldValue`).
 *  Before it, `row.total` named no column — an AttributeError-free silent
 *  instance attribute that never reached the table, while the NOT NULL leaf
 *  columns stayed unset (eval B-A3a, python's #14a).  Empty for any other
 *  field type. */
function valueObjectStateProperty(f: FieldIR, ctx: EnrichedBoundedContextIR): string[] {
  const inner = f.type.kind === "optional" ? f.type.inner : f.type;
  if (inner.kind !== "valueobject") return [];
  if (!ctx.valueObjects.some((v) => v.name === inner.name)) return [];
  const opt = f.optional || f.type.kind === "optional";
  const attr = pythonIdent(f.name);
  const voType = pyVoOrEnum(inner.name);
  const ty = opt ? `${voType} | None` : voType;
  return [
    "",
    "    @property",
    `    def ${attr}(self) -> ${ty}:`,
    `        return ${hydrateField("self", f, ctx)}`,
    "",
    `    @${attr}.setter`,
    `    def ${attr}(self, value: ${ty}) -> None:`,
    ...persistFieldValue("value", f, ctx).map(([col, val]) => `        self.${col} = ${val}`),
  ];
}

/** Projection read-model row (mirrors `renderWorkflowStateModel`): PK is the
 *  `keyed by` correlation column; every non-key column is forced NULLABLE so a
 *  fold can upsert a partial row (matches the shared nullable `MigrationsIR`
 *  DDL — a mismatch would break `mypy --strict` / inserts). */
function renderProjectionStateModel(
  proj: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  schema?: string,
): string {
  const tableName = projectionTableName(proj);
  const corr = proj.correlationField as string;
  const cols: PyColumn[] = [];
  for (const f of proj.stateFields) {
    if (f.name === corr) {
      cols.push({
        attr: snake(f.name),
        pyType: "str",
        saType: pyIdColumnType(),
        optional: false,
        primaryKey: true,
      });
      continue;
    }
    const t = f.type.kind === "optional" ? f.type.inner : f.type;
    if (isRefCollectionType(t)) {
      cols.push({ attr: snake(f.name), pyType: "object", saType: "JSONB", optional: true });
      continue;
    }
    // Every non-key column is nullable.  A field the row always holds is
    // still typed as declared.
    const required = foldRowHoldsValue(f);
    cols.push(
      ...columnsForFields([f], ctx).map((c) =>
        required && !c.optional
          ? { ...c, optional: false, nullableColumn: true }
          : { ...c, optional: true },
      ),
    );
  }
  // A tenant-scoped fold (`fold-tenancy.ts`): the event's tenant, part of the
  // composite key `(tenant_id, <key>)`.
  for (const m of foldTenancyFor(proj)?.metadata ?? []) {
    const [c] = columnsForFields(
      [{ name: m.field, type: { kind: "primitive", name: "string" }, optional: false }],
      ctx,
    );
    cols.push({ ...c!, optional: false, primaryKey: true });
  }
  return lines(
    `class ${proj.name}Row(Base):`,
    `    __tablename__ = "${tableName}"`,
    schema ? `    __table_args__ = ({"schema": "${schema}"},)` : null,
    "",
    cols.map(renderColumn),
  );
}

/** The shared transactional-outbox table (`_outbox`) — fixed shape;
 *  the relay drains undispatched rows ordered by `occurred_at`.  Server
 *  defaults (`gen_random_uuid()` / `now()` / `0`) match the shared DDL so
 *  inserts omitting those columns let Postgres fill them. */
function renderOutboxModel(): string {
  return lines(
    "class LoomOutboxRow(Base):",
    `    __tablename__ = "${RUNTIME_TABLES.outbox}"`,
    "",
    "    id: Mapped[str] = mapped_column(",
    `        ${SA.Uuid}(as_uuid=False), primary_key=True, server_default=${SA.text}("gen_random_uuid()")`,
    "    )",
    `    occurred_at: Mapped[${PY.datetime}] = mapped_column(`,
    `        ${SA.DateTime}(timezone=True), server_default=${SA.text}("now()")`,
    "    )",
    `    type: Mapped[str] = mapped_column(${SA.Text})`,
    `    payload: Mapped[object] = mapped_column(${PG.JSONB})`,
    `    dispatched_at: Mapped[${PY.datetime} | None] = mapped_column(${SA.DateTime}(timezone=True))`,
    `    attempts: Mapped[int] = mapped_column(${SA.Integer}, server_default=${SA.text}("0"))`,
    `    dead_at: Mapped[${PY.datetime} | None] = mapped_column(${SA.DateTime}(timezone=True))`,
  );
}

/** Every model a TPH (`sharedTable`) participant contributes.
 *
 *  The BASE owns the one shared table — id + `kind` discriminator + base
 *  columns + every concrete's own columns, forced nullable (only rows of that
 *  kind populate them).  A CONCRETE owns no table of its own, but its contained
 *  parts, join tables and `<VO>[]` child tables still exist, each FK'd to the
 *  SHARED table — so the parent column is `<base>_id`.
 *
 *  Extracted so the one `isTphBase || isTphConcrete` gate in the emit loop can
 *  sit AHEAD of the saving-shape arms (see the comment there): a TPH concrete's
 *  `shape:` modifier never reaches storage, on any backend. */
function tphModels(
  agg: EnrichedBoundedContextIR["aggregates"][number],
  ctx: EnrichedBoundedContextIR,
  schema?: string,
  prefix?: string,
): string[] {
  if (isTphBase(agg, ctx.aggregates)) return [renderTphModel(agg, ctx, schema, prefix)];
  const models: string[] = [];
  const owner = tableOwnerName(agg, ctx.aggregates);
  for (const part of agg.parts) {
    models.push(
      renderModel(
        part.name,
        partTableName(part),
        part,
        directParentName(agg, part.name, owner),
        ctx,
        schema,
        prefix,
      ),
    );
  }
  for (const assoc of (agg as EnrichedAggregateIR).associations ?? []) {
    models.push(renderJoinModel(assoc, schema, prefix));
  }
  for (const vc of valueCollectionsFor(agg)) {
    models.push(renderValueCollectionModel(vc, ctx, schema, prefix));
  }
  for (const part of agg.parts) {
    for (const vc of valueCollectionsFor(part)) {
      models.push(renderValueCollectionModel(vc, ctx, schema, prefix));
    }
  }
  return models;
}

/** TPH shared-table model — the whole hierarchy in one table named for
 *  the abstract base (aggregate-inheritance.md). */
function renderTphModel(
  base: EnrichedBoundedContextIR["aggregates"][number],
  ctx: EnrichedBoundedContextIR,
  schema?: string,
  prefix?: string,
): string {
  const tableName = `${prefix ?? ""}${aggregateTableName(base, ctx.aggregates)}`;
  // A childless base (`isDiscriminatedTphBase` false) maps a plain table: no
  // `kind` column and no polymorphic mapper args.
  const discriminated = isDiscriminatedTphBase(base, ctx.aggregates);
  const cols: PyColumn[] = [
    { attr: "id", pyType: "str", saType: pyIdColumnType(), optional: false, primaryKey: true },
    ...(discriminated ? [{ attr: "kind", pyType: "str", saType: "Text", optional: false }] : []),
    ...columnsForFields(base.fields, ctx),
  ];
  const seen = new Set(base.fields.map((f) => f.name));
  for (const concrete of tphConcretesOf(base, ctx.aggregates)) {
    for (const f of ownFieldsOf(concrete, base)) {
      if (seen.has(f.name)) continue;
      seen.add(f.name);
      // Force nullable: only rows of this concrete's kind populate it.
      cols.push(...columnsForFields([{ ...f, optional: true }], ctx));
    }
  }
  // SQLAlchemy's native single-table inheritance: the root maps the shared
  // table with `kind` as its `polymorphic_on` column, and is abstract (no row
  // is ever a bare base).  Each concrete is a mapped subclass with its
  // `polymorphic_identity`, so `select(CarRow)` — a get, an `in_` load, a
  // count `select_from(CarRow)`, an ORM `delete(CarRow)` — carries
  // `kind IN ('Car')` without the repository spelling it, and `select(BaseRow)`
  // loads every row as the subclass its `kind` names.  Every column stays on
  // the root: two concretes may declare a same-named own field, which
  // subclass-declared columns would map twice onto one table column.
  const concreteRows = tphConcretesOf(base, ctx.aggregates).map((concrete) =>
    lines(
      "",
      "",
      `class ${rowClassName(concrete.name)}(${rowClassName(base.name)}):`,
      `    __mapper_args__ = {"polymorphic_identity": ${JSON.stringify(discriminatorValue(concrete, ctx.aggregates))}}`,
    ),
  );
  return lines(
    `class ${rowClassName(base.name)}(Base):`,
    `    __tablename__ = "${tableName}"`,
    schema ? ["    __table_args__ = (", `        {"schema": "${schema}"},`, "    )"] : null,
    discriminated
      ? [`    __mapper_args__ = {"polymorphic_on": "kind", "polymorphic_abstract": True}`, ""]
      : [""],
    cols.map(renderColumn),
    ...concreteRows,
  );
}

/** Id-less child table for a `<VO>[]` value-object collection — owner FK +
 *  `ordinal` + the value object's flattened columns, composite PK
 *  `(parentFk, ordinal)`, reverse FK index.  A plain relational child table
 *  (no Postgres array / jsonb), so it shares the migration's DDL with every
 *  other SQL backend.  The `parentFk` carried by the descriptor already
 *  names the owner column (the TPH base for a concrete's own VO[] fields). */
function renderValueCollectionModel(
  vc: ValueCollectionIR,
  ctx: EnrichedBoundedContextIR,
  schema?: string,
  prefix?: string,
): string {
  const tableName = `${prefix ?? ""}${vc.childTable}`;
  const cols: PyColumn[] = [
    { attr: vc.parentFk, pyType: "str", saType: pyIdColumnType(), optional: false },
    { attr: "ordinal", pyType: "int", saType: pyIntColumnType(), optional: false },
    ...valueCollectionChildColumns(vc.voName, ctx),
  ];
  return lines(
    `class ${valueCollectionRowClassName(vc.childTable)}(Base):`,
    `    __tablename__ = "${tableName}"`,
    "    __table_args__ = (",
    `        ${SA.PrimaryKeyConstraint}("${vc.parentFk}", "ordinal"),`,
    `        ${SA.Index}("${tableName}_${vc.parentFk}_idx", "${vc.parentFk}"),`,
    ...(schema ? [`        {"schema": "${schema}"},`] : []),
    "    )",
    "",
    cols.map(renderColumn),
  );
}

/** Many-to-many join table for a `T id[]` reference collection — two FK
 *  columns, composite PK, reverse-membership index.  `T id[]` is a set
 *  (membership only, no order): the composite (owner, target) PK is the whole
 *  row, no payload column.  Deterministic read-back order is a read-time
 *  projection (ORDER BY the target FK id), not a stored `ordinal`. */
function renderJoinModel(assoc: AssociationIR, schema?: string, prefix?: string): string {
  const tableName = `${prefix ?? ""}${assoc.joinTable}`;
  return lines(
    `class ${joinRowClassName(assoc)}(Base):`,
    `    __tablename__ = "${tableName}"`,
    "    __table_args__ = (",
    `        ${SA.PrimaryKeyConstraint}("${assoc.ownerFk}", "${assoc.targetFk}"),`,
    `        ${SA.Index}("${assoc.joinTable}_${assoc.targetFk}_idx", "${assoc.targetFk}"),`,
    ...(schema ? [`        {"schema": "${schema}"},`] : []),
    "    )",
    "",
    `    ${assoc.ownerFk}: Mapped[str] = mapped_column(${SA.Uuid}(as_uuid=False))`,
    `    ${assoc.targetFk}: Mapped[str] = mapped_column(${SA.Uuid}(as_uuid=False))`,
  );
}
