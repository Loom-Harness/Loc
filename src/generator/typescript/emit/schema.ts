import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
import {
  aggregateTableName,
  partTableName,
  projectionTableName,
} from "../../../ir/enrich/storage-names.js";
import { eventLogTenantMetadata } from "../../../ir/enrich/stream-tenancy.js";
import { countsRowVersion } from "../../../ir/enrich/version-check.js";
import {
  DELIVERY_COLUMNS,
  DELIVERY_KEY_INDEX,
  type DeliveryColumn,
} from "../../../ir/plan/delivery.js";
import { foldTables } from "../../../ir/plan/fold-parts.js";
import { eventLogTable, hasStateRow } from "../../../ir/plan/index.js";
import {
  CLAUSE_COLUMN,
  CLAUSE_PROP,
  type PartKeys,
  type PartOwnerKey,
  partKeys,
} from "../../../ir/plan/part-keys.js";
import { instanceKeyIndex, workflowInstanceRowScope } from "../../../ir/plan/route-scope.js";
import {
  elementColumns,
  lineageColumn,
  type StoredColumn,
  storedColumns,
} from "../../../ir/plan/stored-columns.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { tableTenantReadField } from "../../../ir/plan/tenant-index.js";
import {
  eventLogTenantClass,
  rowTenantField,
  sharedTableRequires,
  type TenantClass,
} from "../../../ir/plan/tenant-tables.js";
import { uniqueKeyFields } from "../../../ir/plan/unique-key.js";
import type {
  AggregateIR,
  AssociationIR,
  BoundedContextIR,
  EnrichedBoundedContextIR,
  FieldIR,
  ManualIndexIR,
  ProjectionIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import type { ColumnType } from "../../../ir/types/migrations-ir.js";
import {
  columnNamed,
  columnOf,
  referenceColumn,
  tenantColumnType,
  valueColumn,
} from "../../../ir/util/column-name.js";
import { fkIndexedFields } from "../../../ir/util/fk-index-fields.js";
import { onStoringEntities } from "../../../ir/util/index-column.js";
import {
  isDiscriminatedTphBase,
  isTphBase,
  isTphConcrete,
  ownFieldsOf,
  tableOwnerName,
  tphConcretesOf,
} from "../../../ir/util/inheritance.js";
import { enumPool, findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import type { ResolvedDataSource } from "../../../ir/util/resolve-datasource.js";
import { effectiveSavingShape } from "../../../ir/util/resolve-datasource.js";
import { tenantField } from "../../../ir/util/tenant-field.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import {
  type BuiltinField,
  type BuiltinStore,
  builtinDescriptor,
  builtinIndexesOf,
  runtimeTableStore,
} from "../../../util/builtin-aggregates.js";
import { OUTBOX_PENDING_PREDICATE } from "../../../util/channels.js";
import { lines as joinLines } from "../../../util/code-builder.js";
import { lowerFirst, nestedKey, snake, workflowStateTableName } from "../../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { RUNTIME_ROW_TENANT, TENANT_COLUMN } from "../../../util/tenant-names.js";
import { ref } from "../../_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../_imports/ts.js";
import {
  TS_RUNTIME,
  tsHeldTableConst,
  tsPgSchemaConst,
  tsTableConst,
} from "../../_symbols/plan.js";
import { drizzleColumn, drizzleIdColumn, drizzleRuntimeColumn } from "../codec-spelling.js";
import { authModule, NODE_MODULES } from "../layout.js";
import { tsProvSibling } from "../prov-names.js";
import { T } from "../ts-symbols.js";
import {
  HISTORY_TABLES_OF,
  type HistoryTarget,
  historySchemas,
  historyTableConst,
  renderHistoryLookup,
} from "./history-tables.js";
import { type LetterHolder, storedEventReader } from "./stored-event.js";
/** Per-aggregate dataSource lookup the orchestrator passes in.  Lets
 *  the schema emitter ask "what schema does THIS
 *  aggregate's storage binding say?" without coupling to the
 *  resolver internals.  Returns `undefined` when the system has no
 *  matching dataSource — the table emits as a plain `pgTable(...)`
 *  with no schema qualifier, byte-identical with pre-dataSource emit.
 *  When defined, `.schema` is always populated (defaulted to
 *  `snake(context.name)` when the DSL omits `schema:`). */
export type DataSourceLookup = (agg: AggregateIR) => ResolvedDataSource | undefined;

/** The schema a drizzle table names itself in: none for `public`, which `pgSchema`
 *  refuses and which an unqualified `pgTable` is in. */
function qualifyingSchema(name: string | undefined): string | undefined {
  return name === "public" ? undefined : name;
}

// All-procedural Drizzle schema emission.  Column generation has too
// much per-field branching to express cleanly in any template engine,
// so the entire file is built with the `lines` helper + small per-table
// builders.
//
// Indexes: parts always get an index on their parentId column (joined
// on every aggregate load); aggregate roots get an index on every
// column referenced by a repository find — either by an explicit
// `where this.<col>` clause or by a convention-based parameter
// match.  Without these, common reads degrade to sequential scans
// once the table has more than a few hundred rows.
export function renderSchema(
  ctx: EnrichedBoundedContextIR,
  opts: {
    /** Where the deployable keeps its system tables. */
    systemTables: SystemTables;
    /** Per-aggregate dataSource lookup — when present, the schema
     *  emitter routes each table through `pgSchema(...)` (when
     *  `schema` is set).  Absent / returns undefined → byte-identical with the
     *  pre-dataSource single-`pgTable(...)` shape.  Join tables and
     *  the audit / provenance tables inherit the schema of the
     *  aggregate they belong to (or stay schemaless when there's no
     *  binding). */
    resolveDataSource?: DataSourceLookup;
    /** Per-workflow schema lookup — the schema its saga table (correlation
     *  state / event-log stream) lands in, resolved from the workflow's
     *  OWNING context (this `ctx` may be a merged union of several, so a
     *  workflow's schema can't be derived from `ctx` alone).  Built by the
     *  caller via `resolveContextSchema`, mirroring `resolveDataSource`'s
     *  agg→context map-back.  Absent / undefined → unqualified `pgTable`,
     *  byte-identical with the pre-fix output. */
    resolveWorkflowSchema?: (wf: WorkflowIR) => string | undefined;
    /** Per-projection schema lookup — the schema its read-model table lands in,
     *  resolved from the projection's OWNING context (mirrors
     *  `resolveWorkflowSchema`).  Absent / undefined → unqualified `pgTable`. */
    resolveProjectionSchema?: (proj: ProjectionIR) => string | undefined;
    /** Whether the context declares the enum itself: its module then holds the
     *  enum's values tuple. */
    ownEnum: (name: string) => boolean;
    /** The module holding the values tuple of an enum a column names and the
     *  context does not declare. */
    enumModule: (name: string) => string;
  },
): string {
  const lookup = opts.resolveDataSource;
  const enumValues: EnumValues = (name) =>
    opts.ownEnum(name)
      ? enumValuesConst(name)
      : ref(tsNamed(opts.enumModule(name), enumValuesConst(name)));
  // Collect every distinct schema name we'll need across the body so
  // we can emit ONE `pgSchema(...)` declaration at the top per
  // schema.  Order: insertion order from the aggregate walk.
  const schemaNames: string[] = [];
  const schemaSeen = new Set<string>();
  // Register a schema name so exactly one `pgSchema(...)` decl is emitted for
  // it (order = first-seen).  Returns undefined where the table is unqualified.
  const registerSchema = (declared: string | undefined): string | undefined => {
    const name = qualifyingSchema(declared);
    if (!name) return undefined;
    if (!schemaSeen.has(name)) {
      schemaSeen.add(name);
      schemaNames.push(name);
    }
    return name;
  };
  const schemaFor = (agg: AggregateIR): string | undefined => registerSchema(lookup?.(agg)?.schema);
  const manualOf = (agg: AggregateIR): ManualIndexIR[] => [
    ...onStoringEntities(lookup?.(agg)?.manualIndexes ?? [], ctx.aggregates),
    ...builtinIndexesOf(agg),
  ];
  const tables: string[] = [];
  for (const agg of ctx.aggregates) {
    // A built-in owns no table: its constant maps its fields onto the runtime
    // table its rows live in, and the scope helper picks its rows out.
    const runtimeStore = runtimeTableStore(agg.name);
    if (agg.builtin && runtimeStore) {
      tables.push(
        emitBuiltinTable(
          agg,
          ctx,
          runtimeStore,
          opts.systemTables,
          systemFactory(opts.systemTables, registerSchema),
        ),
      );
      continue;
    }
    const schema = schemaFor(agg);
    // An abstract base that is NOT a TPH base owns no table.  A TPC
    // (`ownTable`) base is kept in the generation view only so the base-reader
    // pass can emit its polymorphic `find all <Base>` reader — it must not emit
    // a table of its own (each concrete is standalone).  The TPH base falls
    // through to `emitTphTable` below; every other abstract base emits nothing.
    if (agg.isAbstract && !isTphBase(agg, ctx.aggregates)) continue;
    // TPH (aggregate-inheritance.md, sharedTable): the whole hierarchy is one
    // table named for the abstract base.  A TPH concrete shares it, so it
    // emits no table of its own; the abstract base emits the shared table
    // (base columns + every concrete's own columns, made nullable, + the
    // `kind` discriminator).
    if (isTphConcrete(agg, ctx.aggregates)) {
      // …but a TPH concrete's contained parts still need their own tables.
      // Each part FKs the SHARED base table (the concrete has no table of its
      // own), so the parent name resolves through `tableOwnerName` — the part
      // row's `parentId` holds the shared-table row id, which is exactly the
      // concrete's id (Pattern 4, TPT-via-`contains`).  `emitTable` keys the
      // parts otherwise identically to a plain aggregate's.
      const owner = tableOwnerName(agg, ctx.aggregates);
      for (const part of agg.parts) {
        tables.push(
          emitTable(
            part.name,
            part.fields,
            partKeys(agg, part.name, owner),
            ctx,
            enumValues,
            idColumnKeys(part.fields, ctx),
            {
              table: partTableName(part),
              schema,
              manual: manualOf(agg),
              ownerTenant: ownerTenantProp(agg),
            },
          ),
        );
      }
      // …and its `X id[]` fields their join tables.
      for (const assoc of agg.associations) {
        tables.push(emitJoinTable(assoc, { schema, tenant: rowTenantProp(agg) !== undefined }));
      }
      // …and its value-object array fields keep their child tables, FK'd to
      // the shared base table like the parts (the migration builder's TPH
      // branch derives the same tables).
      for (const vc of valueCollectionsFor(agg)) {
        tables.push(
          emitValueCollectionTable(vc, owner, ctx, enumValues, {
            schema,
            ownerTenant: rowTenantProp(agg),
          }),
        );
      }
      for (const part of agg.parts) {
        for (const vc of valueCollectionsFor(part)) {
          tables.push(
            emitValueCollectionTable(vc, part.name, ctx, enumValues, {
              schema,
              ownerTenant: rowTenantProp(agg) && RUNTIME_ROW_TENANT,
            }),
          );
        }
      }
      continue;
    }
    if (isTphBase(agg, ctx.aggregates)) {
      tables.push(emitTphTable(agg, ctx, enumValues, { schema, manual: manualOf(agg) }));
      continue;
    }
    // Event-sourced (`persistedAs: eventLog`): the aggregate's truth is its
    // event stream, which lives in the single per-context `<ctx>_events` log
    // (emitted once after this loop, event-log-architecture.md) — no
    // per-aggregate table.  State is rehydrated by folding the stream, filtered
    // by `stream_type`, through the appliers.
    if (agg.persistedAs === "eventLog") {
      continue;
    }
    const shape = effectiveSavingShape(agg, lookup?.(agg));
    // Document (`shape: document`): the whole aggregate is one opaque
    // jsonb blob (`id, data, version`).  No part/join tables.
    if (shape === "document") {
      tables.push(emitDocumentTable(agg, ctx, { schema }));
      continue;
    }
    // Embedded (`shape: embedded`): queryable root row + one jsonb column
    // per containment.  No part tables, no join tables.
    if (shape === "embedded") {
      tables.push(
        emitEmbeddedTable(agg, ctx, enumValues, indexedColumnsFor(agg, false, ctx), {
          schema,
          manual: manualOf(agg),
        }),
      );
      continue;
    }
    const indexed = indexedColumnsFor(agg, true, ctx);
    tables.push(
      emitTable(agg.name, agg.fields, undefined, ctx, enumValues, indexed, {
        table: aggregateTableName(agg, ctx.aggregates),
        constant: tsHeldTableConst(agg, ctx),
        schema,
        uniqueOf: agg,
        manual: manualOf(agg),
      }),
    );
    for (const part of agg.parts) {
      tables.push(
        emitTable(
          part.name,
          part.fields,
          partKeys(agg, part.name, agg.name),
          ctx,
          enumValues,
          idColumnKeys(part.fields, ctx),
          {
            table: partTableName(part),
            schema,
            manual: manualOf(agg),
            ownerTenant: ownerTenantProp(agg),
          },
        ),
      );
    }
    // Many-to-many join tables for `T id[]` reference collections.
    // Live in the same schema as the owning aggregate so cross-table
    // FKs stay valid.
    for (const assoc of agg.associations) {
      tables.push(emitJoinTable(assoc, { schema, tenant: rowTenantProp(agg) !== undefined }));
    }
    // Id-less child tables for `<VO>[]` value-object collections — one
    // row per element keyed by (parent_id, ordinal), columns flattened
    // from the value object.  Plain relational shape (portable).
    for (const vc of valueCollectionsFor(agg)) {
      tables.push(
        emitValueCollectionTable(vc, agg.name, ctx, enumValues, {
          schema,
          ownerTenant: rowTenantProp(agg),
        }),
      );
    }
    for (const part of agg.parts) {
      for (const vc of valueCollectionsFor(part)) {
        // Owner is the PART, not the aggregate — the child table's FK points at
        // the part row (`valueCollectionTableShape(..., partName)` agrees).
        tables.push(
          emitValueCollectionTable(vc, part.name, ctx, enumValues, {
            schema,
            ownerTenant: rowTenantProp(agg) && RUNTIME_ROW_TENANT,
          }),
        );
      }
    }
  }
  // The context's event log (event-log-architecture.md): one `<ctx>_events`
  // table shared by every `persistedAs: eventLog` aggregate and every
  // `eventSourced` workflow of the context, discriminated by `stream_type`.
  // An aggregate's binding fixes the schema, else the workflow schema resolver.
  let eventLog: { schema?: string } | undefined;
  for (const agg of ctx.aggregates) {
    if (agg.persistedAs !== "eventLog") continue;
    eventLog ??= { schema: schemaFor(agg) };
  }
  for (const wf of ctx.workflows) {
    if (!wf.eventSourced) continue;
    eventLog ??= { schema: registerSchema(opts.resolveWorkflowSchema?.(wf)) };
  }
  if (eventLog)
    tables.push(emitEventLogTable(ctx.name, { ...eventLog, tenant: eventLogTenant(ctx) }));
  // Persisted workflow-correlation state (workflow-and-applier.md A2-S2):
  // one row per running workflow instance, keyed by the correlation field, with
  // the saga state fields as columns.  Emitted for any workflow that declares a
  // single id-shaped correlation field; the in-process dispatcher loads/saves
  // these rows to route inbound events to the right instance.  A workflow
  // without a correlation field (a plain command workflow) gets no table —
  // byte-identical.
  for (const wf of ctx.workflows) {
    // The saga table is context-owned — it lands in the workflow's context
    // schema (registered so its `pgSchema(...)` decl is emitted), matching the
    // migration DDL.  Unqualified when the context has no dataSource binding.
    const wfSchema = registerSchema(opts.resolveWorkflowSchema?.(wf));
    // An `eventSourced` workflow's stream lives in the shared per-context
    // `<ctx>_events` log emitted above (folded on load, filtered by
    // `stream_type`) — no per-workflow table.  A plain correlation-bearing
    // workflow keeps its mutable state row.
    if (hasStateRow(wf)) tables.push(emitWorkflowStateTable(wf, ctx, enumValues, wfSchema));
  }
  // Projection read models (projection.md): one context-owned state table per
  // MATERIALIZED (folded) projection, keyed by its correlation column — the
  // fold dispatcher upserts rows here and the read routes select from it.  A
  // query-time projection is aggregated from its source tables at read time
  // and has no table, exactly as in the migration chain.  Shares the workflow
  // saga schema resolution (a projection is a context member like a workflow).
  for (const proj of ctx.projections.filter(isMaterializedProjection)) {
    const projSchema = registerSchema(opts.resolveProjectionSchema?.(proj));
    for (const part of foldTables([proj]))
      tables.push(emitProjectionTable(part, ctx, enumValues, projSchema));
  }
  const schemaDecls = schemaNames.map(
    (name) => `export const ${tsPgSchemaConst(name)} = ${T.pgSchema}("${name}");`,
  );
  // A VALUES TUPLE, not `pgEnum`.  The physical column an enum field gets is
  // `TEXT` — `mapTypeToColumn` in `src/system/migrations-builder.ts` maps
  // `enum` to `{ kind: "text" }` for EVERY backend, and this project's own
  // `db/migrations/*.sql` (which `index.ts` applies through drizzle's runtime
  // migrator at boot) therefore says `"status" TEXT NOT NULL`.  Declaring the
  // column as `pgEnum` here claimed a `CREATE TYPE … AS ENUM` that no
  // migration ever creates, so the schema and the DDL beside it disagreed.
  //
  // That disagreement was not cosmetic.  A pg enum orders by DECLARATION
  // position and TEXT orders by COLLATION, so `ORDER BY <enum column>` —
  // which every grouped query-time projection emits — answered differently
  // depending on which of the two halves built the database.  The behavioural
  // tier builds its PGlite database from THIS schema object (`synthDDL`,
  // `web/src/runtime/ddl.ts`), so the node leg — the oracle every wire golden
  // is captured on — was the only backend in the fleet reading an enum key in
  // declaration order, and it read it that way on a schema the shipped node
  // app never has.
  //
  // `text(col, { enum: [...] })` is type-identical to `pgEnum(...)` on the TS
  // side (drizzle infers the same `"Draft" | "Confirmed" | …` union for reads
  // and writes) and emits the TEXT column the migration actually creates.
  const enumLines = enumPool(ctx)
    .filter((e) => opts.ownEnum(e.name))
    .map(enumValuesLine);
  return schemaModule(schemaDecls, enumLines, tables);
}

/** How a column names the values tuple of the enum `name`. */
type EnumValues = (name: string) => string;

const enumValuesConst = (name: string): string => `${lowerFirst(name)}Values`;

const enumValuesLine = (e: { name: string; values: readonly string[] }): string =>
  `export const ${enumValuesConst(e.name)} = [${e.values.map((v) => `"${v}"`).join(", ")}] as const;`;

function schemaModule(
  schemaDecls: readonly string[],
  enumLines: readonly string[],
  tables: readonly string[],
): string {
  return (
    joinLines(
      "// Auto-generated.",
      tsImportSlot("drizzle-orm"),
      tsImportSlot(authModule("middleware")),
      tsImportSlot("drizzle-orm/pg-core"),
      "",
      ...(schemaDecls.length > 0 ? [...schemaDecls, ""] : []),
      ...enumLines,
      "",
      tables.join("\n\n"),
    ) + "\n"
  );
}

/** The deployable's own tables and shared values tuples, beside the
 *  per-context schemas: the transactional outbox (any durable channel), and the values of each enum `enums` lists that no
 *  hosted context declares (a root-level or sibling-context enum). */
export function renderRuntimeSchema(opts: {
  readonly systemTables: SystemTables;
  readonly enums: readonly { name: string; values: readonly string[] }[];
  readonly outbox: boolean;
  /** The provenance history: one table per context schema and the
   *  lookup every writer and reader goes through. */
  readonly provenance?: readonly HistoryTarget[];
}): string {
  const tables: string[] = [];
  const schemaNames: string[] = [];
  const registerSystemSchema = (declared: string | undefined): string | undefined => {
    const name = qualifyingSchema(declared);
    if (name && !schemaNames.includes(name)) schemaNames.push(name);
    return name;
  };
  if (opts.provenance?.length) {
    for (const schemaName of historySchemas(opts.provenance)) {
      const qualifier = registerSystemSchema(schemaName);
      const factory = qualifier ? `${tsPgSchemaConst(qualifier)}.table` : T.pgTable;
      tables.push(provenanceTable(historyTableConst(schemaName), factory));
    }
    tables.push(renderHistoryLookup(opts.provenance, historyTableConst, HISTORY_TABLES_OF));
  }
  // Registered only by a system table emitted here, so a deployable with none
  // declares no schema handle of its own.
  const systemTableFactory = (): string => systemFactory(opts.systemTables, registerSystemSchema);
  if (opts.outbox) tables.push(outboxTable(opts.systemTables, systemTableFactory()));
  // The context schemas the history tables live in, as local handles: the
  // contexts' own schema modules re-export this one.
  const schemaDecls = schemaNames.map(
    (name) => `const ${tsPgSchemaConst(name)} = ${T.pgSchema}("${name}");`,
  );
  return schemaModule(schemaDecls, opts.enums.map(enumValuesLine), tables);
}

/** Drizzle read-model table for a projection (projection.md) — mirrors
 *  `emitWorkflowStateTable`: the `key:` correlation column is the PK, the
 *  remaining state fields are columns.  No idempotent marker in v1. */
function emitProjectionTable(
  proj: ProjectionIR,
  ctx: BoundedContextIR,
  enums: EnumValues,
  schema?: string,
): string {
  const tableName = projectionTableName(proj);
  const lines: string[] = [];
  const factory = schema ? `${tsPgSchemaConst(schema)}.table` : T.pgTable;
  const constName = tsTableConst(proj.name);
  // A tenant-scoped fold (`fold-tenancy.ts`) keys its row by
  // `(tenantId, <key>)` and carries the tenant columns under the
  // `tenantOwned` field names, so the floor lowers over it like a table's.
  const tenancy = foldTenancyFor(proj);
  lines.push(`export const ${constName} = ${factory}("${tableName}", {`);
  for (const f of proj.stateFields) {
    if (f.name === proj.correlationField) {
      const pk = tenancy ? ".notNull()" : ".primaryKey()";
      lines.push(`  ${f.name}: ${drizzleIdColumn(columnOf(f))}${pk},`);
    } else {
      // Non-key columns NULLABLE — a fold upserts only the fields its event
      // carries, so a row is partial until every contributing event arrives.
      lines.push(...columnLines(storedColumns({ ...f, optional: true }, ctx, "state"), enums));
    }
  }
  if (!tenancy) {
    lines.push(`});`);
    return lines.join("\n");
  }
  for (const m of tenancy.metadata)
    lines.push(`  ${m.field}: ${tenantColumn(m.column)}.notNull(),`);
  const keyCols = [
    ...tenancy.metadata.map((m) => `table.${m.field}`),
    `table.${proj.correlationField}`,
  ];
  lines.push(`}, (table) => ({`);
  lines.push(`  ${constName}Pk: ${T.primaryKey}({ columns: [${keyCols.join(", ")}] }),`);
  lines.push(`}));`);
  return lines.join("\n");
}

/** A many-to-many join table for an `T id[]` reference collection.
 * Two FK columns, a composite primary key over (owner, target) — the
 * pair IS the whole row, since `T id[]` is contractually a set (membership
 * only, no order) — and an index on the target FK for the reverse
 * membership query.  No `ordinal` column: deterministic read-back order is
 * a read-time projection (ORDER BY the target FK id), not stored state. */
function emitJoinTable(
  assoc: AssociationIR,
  options: { schema?: string; tenant: boolean },
): string {
  const tableConst = joinTableConstName(assoc);
  const ownerKey = joinColumnName(assoc.ownerFk);
  const targetKey = joinColumnName(assoc.targetFk);
  const lines: string[] = [];
  const tableName = assoc.joinTable;
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  lines.push(`export const ${tableConst} = ${tableFactory}("${tableName}", {`);
  if (options.tenant) lines.push(childTenantColumn());
  lines.push(`  ${ownerKey}: ${drizzleIdColumn(assoc.ownerFk)}.notNull(),`);
  lines.push(`  ${targetKey}: ${drizzleIdColumn(assoc.targetFk)}.notNull(),`);
  lines.push(`}, (table) => ({`);
  lines.push(
    `  ${tableConst}Pk: ${T.primaryKey}({ columns: [table.${ownerKey}, table.${targetKey}] }),`,
  );
  lines.push(
    `  ${tableConst}TargetIdx: ${T.index}("${assoc.joinTable}_${assoc.targetFk}_idx").on(table.${targetKey}),`,
  );
  lines.push(`}));`);
  return lines.join("\n");
}

/** Drizzle `const` name for a join table — `trainer_party` →
 * `trainerParty`.  Shared with the repository builder so both refer to
 * the same `schema.<const>`. */
export function joinTableConstName(assoc: AssociationIR): string {
  return lowerFirst(camelizeSnake(assoc.joinTable));
}

/** Drizzle column-property key for a join FK — `pokemon_id` →
 * `pokemonId`.  The SQL column name stays snake_case. */
export function joinColumnName(fk: string): string {
  return camelizeSnake(fk);
}

/** `trainer_party` → `trainerParty`; `pokemon_id` → `pokemonId`.  The drizzle
 *  property of a runtime-table column (`dead_at` → `deadAt`). */
export function camelizeSnake(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

// Audit-log table.  Emitted only when the model declares at least one
// `audited` operation.  One row per successful audited invocation, written
// in the same transaction as the operation's aggregate save (atomic — the
// row and the state change commit or roll back together).  See
// `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/audit-and-logging.md`.
/** The drizzle table factory of the deployable's system tables: its schema's
 *  `.table` (registering the schema declaration), or `pgTable` in `public`. */
function systemFactory(
  tables: SystemTables,
  register: (name: string | undefined) => string | undefined,
): string {
  return register(tables.schema) ? `${tsPgSchemaConst(tables.schema!)}.table` : T.pgTable;
}

function outboxTable(tables: SystemTables, factory: string): string {
  return `export const ${TS_RUNTIME.outboxTable} = ${factory}("${tables.name.outbox}", {
  id: ${T.uuid}("id").defaultRandom().primaryKey(),
  occurredAt: ${T.timestamp}("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  type: ${T.text}("type").notNull(),
  payload: ${T.jsonb}("payload").notNull(),
  dispatchedAt: ${T.timestamp}("dispatched_at", { withTimezone: true }),
  attempts: ${T.integer}("attempts").notNull().default(0),
  deadAt: ${T.timestamp}("dead_at", { withTimezone: true }),
${DELIVERY_COLUMNS.map((c) => `  ${camelizeSnake(c.name)}: ${drizzleDeliveryColumn(c)},`).join("\n")}
}, (table) => ({
  outboxPendingIdx: ${T.index}("${tables.index.outboxPending}").on(table.occurredAt).where(${T.sql}\`${OUTBOX_PENDING_PREDICATE}\`),
  outboxKeyIdx: ${T.index}("${tables.index.outboxKey}").on(${DELIVERY_KEY_INDEX.columns.map((c) => `table.${camelizeSnake(c)}`).join(", ")}).where(${T.sql}\`${DELIVERY_KEY_INDEX.predicate}\`),
}));`;
}

/** The drizzle constant of a built-in aggregate: its fields (and, under
 *  tenancy, its `tenantId`) over the columns of the runtime table its rows
 *  live in (`src/util/builtin-aggregates.ts`).  No DDL derives from it — the
 *  table is the runtime's. */
function emitBuiltinTable(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  b: Extract<BuiltinStore, { kind: "outbox" }>,
  systemTables: SystemTables,
  factory: string,
): string {
  const descriptor = builtinDescriptor(agg.name);
  const column = (kind: ColumnType["kind"], name: string, notNull: boolean): string =>
    `${drizzleRuntimeColumn({ kind } as ColumnType, name)}${notNull ? ".notNull()" : ""}`;
  const kinds: Record<Exclude<BuiltinField["type"], "enum">, ColumnType["kind"]> = {
    string: "text",
    int: "int",
    datetime: "datetime",
    json: "json",
  };
  const held = tenantField(agg);
  const tenant = held
    ? // Typed non-null: the tenant floor reads only rows of the caller's tenant.
      [`  ${held.name}: ${tenantColumn(b.tenantColumn)}.notNull(),`]
    : [];
  return [
    `export const ${tsHeldTableConst(agg, ctx)} = ${factory}("${systemTables.name[b.table]}", {`,
    `  id: ${drizzleIdColumn("id")}.primaryKey(),`,
    ...tenant,
    ...descriptor.fields.map((f) =>
      f.storedEvent
        ? `  ${f.name}: ${storedEventJson(ctx, f.column)}${f.optional ? "" : ".notNull()"},`
        : `  ${f.name}: ${column(kinds[f.type as keyof typeof kinds], f.column, !f.optional)},`,
    ),
    `});`,
  ].join("\n");
}

/** A read-only `jsonb` column holding a stored event's wire, as a caller reads
 *  it (`storedEventReader`). */
function storedEventJson(holder: LetterHolder, col: string): string {
  return `${T.customType}<{ data: unknown; driverData: unknown }>({ dataType: () => "jsonb", fromDriver: ${storedEventReader(holder)} })(${JSON.stringify(col)})`;
}

/** A delivery column of the outbox as a drizzle column builder — on PGlite
 *  the drizzle table is the DDL, so it carries exactly the shared columns. */
function drizzleDeliveryColumn(c: DeliveryColumn): string {
  const base = drizzleRuntimeColumn({ kind: c.type }, c.name);
  return c.nullable ? base : `${base}.notNull()`;
}

// Provenance history table.  Emitted only when the model declares at least
// one written `provenanced` field.  One append-only row per provenanced
// write, inserted in the same transaction as the operation's aggregate
// save (atomic).  The current lineage is *also* stored co-located on the
// aggregate row's `<field>_provenance` jsonb column; this table is the
// full per-write history.
function provenanceTable(name: string, tableFactory: string): string {
  return `export const ${name} = ${tableFactory}("provenance_records", {
  traceId: ${T.text}("trace_id").primaryKey(),
  snapshotId: ${T.text}("snapshot_id").notNull(),
  targetType: ${T.text}("target_type").notNull(),
  field: ${T.text}("field").notNull(),
  inputs: ${T.jsonb}("inputs").notNull(),
  computedValue: ${T.jsonb}("computed_value"),
  at: ${T.timestamp}("at", { withTimezone: true }).notNull(),
  correlationId: ${T.text}("correlation_id"),
  scopeId: ${T.text}("scope_id"),
  actorId: ${T.text}("actor_id"),
  parentId: ${T.text}("parent_id"),
  ${RUNTIME_ROW_TENANT}: ${tenantColumn(TENANT_COLUMN)},
}, (t) => [
  ${T.index}("provenance_records_target_idx").on(t.targetType, t.field),
  ${T.index}("provenance_records_correlation_idx").on(t.correlationId),
]);`;
}

/** An `unchecked` reference is a plain column: no foreign key, and so no
 *  covering index in the migration. */
function isUncheckedRef(type: TypeIR): boolean {
  const base = type.kind === "optional" ? type.inner : type;
  return base.kind === "id" && base.unchecked === true;
}

function isIdType(type: TypeIR): boolean {
  return (type.kind === "optional" ? type.inner : type).kind === "id";
}

/** Root columns that carry a plain index — exactly the FK covering indexes the
 *  shared migration creates for `X id` columns (`fkIndexedFields`).  Find
 *  filters contribute nothing: Loom auto-emits no performance index
 *  (D-INDEX-SUGGEST), and a Drizzle index the migrations never create makes
 *  `drizzle-kit` diverge from the migrated database. */
function indexedColumnsFor(
  agg: AggregateIR,
  uniqueIndexed: boolean,
  ctx: BoundedContextIR,
): Set<string> {
  const direct = fkIndexedFields(agg, uniqueIndexed)
    .filter((f) => !isUncheckedRef(f.type))
    .map((f) => f.name);
  // An `X id` inside a flattened value object is a column of its own.
  const nested = idColumnKeys(
    agg.fields.filter((f) => !isIdType(f.type)),
    ctx,
  );
  return new Set([...direct, ...nested]);
}

/** The column keys of the checked `X id` leaves of `fields` — the migration
 *  puts a covering index on each.  A value object flattens into one column per
 *  member, keyed as `drizzleColumnLines` keys it (`nestedKey`). */
function idColumnKeys(fields: readonly FieldIR[], ctx: BoundedContextIR): Set<string> {
  const out = new Set<string>();
  const walk = (name: string, type: TypeIR): void => {
    const base = type.kind === "optional" ? type.inner : type;
    if (base.kind === "id" && !base.unchecked) out.add(name);
    if (base.kind !== "valueobject") return;
    for (const m of findValueObjectInScope(ctx, base.name)?.fields ?? []) {
      walk(nestedKey(name, m.name), m.type);
    }
  };
  for (const f of fields) walk(f.name, f.type);
  return out;
}

/** The table `agg` owns with the tenant field its reads compare, if they do. */
function tenantReadsOf(
  agg: AggregateIR,
  ctx: Pick<BoundedContextIR, "aggregates">,
): { of: AggregateIR; field: string } | undefined {
  const field = tableTenantReadField(agg, ctx.aggregates);
  return field === undefined ? undefined : { of: agg, field };
}

/** The index entries the migration creates beyond the FK covering ones: the
 *  tenant read index and the binding's manual `resource index:` entries for this table's entity.  Names follow
 *  the migration (`<table>_<cols>_idx`) and an entry whose name the table
 *  already declares is skipped, as there. */
function extraIndexEntries(args: {
  entity: string;
  tableName: string;
  declared: Set<string>;
  manual: readonly ManualIndexIR[] | undefined;
  /** The aggregate whose table this is and the tenant field its reads compare
   *  (`tableTenantReadField`): a table with one carries the tenant read index. */
  tenantReads?: { of: AggregateIR; field: string };
  /** The fields stored as columns of this table, which a manual index names: a
   *  relational reference collection lives in a join table, not a column. */
  fields: readonly FieldIR[];
}): string[] {
  const { entity, tableName, declared, manual, tenantReads, fields } = args;
  const isColumn = (name: string) => name === "id" || fields.some((f) => f.name === name);
  const out: string[] = [];
  const push = (cols: readonly string[], keys: readonly string[], unique = false): void => {
    const name = `${tableName}_${cols.join("_")}_idx`;
    if (declared.has(name)) return;
    declared.add(name);
    const key = `${lowerFirst(entity)}${keys.map((k) => pascalize(k)).join("")}Idx`;
    out.push(
      `    ${key}: ${unique ? T.uniqueIndex : T.index}("${name}").on(${keys.map((k) => `table.${k}`).join(", ")}),`,
    );
  };
  // Unique: the keys of the rows below point at it (`keyToOwner`).
  if (tenantReads) push([TENANT_COLUMN, "id"], [tenantReads.field, "id"], true);
  for (const m of manual ?? []) {
    if (m.entity !== entity || !m.columns.every(isColumn)) continue;
    push(
      m.columns.map((c) => columnNamed(fields, c)),
      m.columns,
    );
  }
  return out;
}

/** Embedded-children persistence table (`shape: embedded`): the root's
 *  scalar / `X id` fields stay queryable columns (like the relational
 *  root), but each containment folds into a single jsonb column and
 *  reference collections into a jsonb id-array column.  No part tables,
 *  no join tables.  Mirrors the EF owned-`.ToJson()` / Phoenix embedded
 *  shape and the shared embedded migration table. */
function emitEmbeddedTable(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  enums: EnumValues,
  indexedColumns: Set<string>,
  options: {
    schema?: string;
    manual?: readonly ManualIndexIR[];
  } = {},
): string {
  const tableName = aggregateTableName(agg, ctx.aggregates);
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  const lines: string[] = [];
  lines.push(`export const ${tsTableConst(agg.name)} = ${tableFactory}("${tableName}", {`);
  lines.push(`  id: ${drizzleIdColumn("id")}.primaryKey(),`);
  for (const f of agg.fields) {
    // The repository casts the row's lists, so their columns carry no `$type`.
    lines.push(...columnLines(storedColumns(f, ctx, "row"), enums, { typedIds: false }));
  }
  for (const c of agg.contains) {
    // A collection containment defaults to `[]` (never null), so it stays
    // `.notNull()`.  An OPTIONAL single containment (`contains note: Memo?`)
    // may be unset at runtime → the jsonb cell is NULL, so its column must be
    // nullable, matching the shared migration DDL (`JSONB NULL`).
    const not = c.optional && !c.collection ? "" : ".notNull()";
    lines.push(`  ${c.name}: ${T.jsonb}("${valueColumn(c.name)}")${not},`);
  }
  lines.push(...rowVersionLines(agg));
  const indexEntries = [...indexedColumns].map(
    (col) =>
      `    ${lowerFirst(agg.name)}${pascalize(col)}Idx: ${T.index}("${tableName}_${referenceColumn(col)}_idx").on(table.${col}),`,
  );
  indexEntries.push(
    ...extraIndexEntries({
      entity: agg.name,
      tableName,
      declared: new Set([...indexedColumns].map((c) => `${tableName}_${referenceColumn(c)}_idx`)),
      manual: options.manual,
      tenantReads: tenantReadsOf(agg, ctx),
      fields: agg.fields,
    }),
  );
  if (indexEntries.length === 0) {
    lines.push(`});`);
  } else {
    lines.push(`}, (table) => ({`);
    lines.push(...indexEntries);
    lines.push(`}));`);
  }
  return lines.join("\n");
}

/** Persisted workflow-correlation state table.  PK is the workflow's single
 *  id-shaped correlation field (`text(...).primaryKey()`, mirroring the
 *  aggregate-id column); the remaining state fields are saga columns rendered
 *  the same way an aggregate's are.  Reuses `drizzleColumnLines`, so column
 *  types stay in lockstep with aggregate tables. */
function emitWorkflowStateTable(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  enums: EnumValues,
  schema: string | undefined,
): string {
  const tableName = workflowStateTableName(wf.name);
  const lines: string[] = [];
  const factory = schema ? `${tsPgSchemaConst(schema)}.table` : T.pgTable;
  const constName = tsTableConst(wf.name);
  const scope = workflowInstanceRowScope(wf);
  lines.push(`export const ${constName} = ${factory}("${tableName}", {`);
  for (const f of wf.stateFields ?? []) {
    if (f.name === wf.correlationField) {
      const key = scope ? ".notNull()" : ".primaryKey()";
      lines.push(`  ${f.name}: ${drizzleIdColumn(columnOf(f))}${key},`);
    } else {
      lines.push(...columnLines(storedColumns(f, ctx, "state"), enums));
    }
  }
  // The instance's tenant, which leads its key (`workflowInstanceRowScope`).
  if (scope) {
    lines.push(`  ${scope.field}: ${tenantColumn(scope.column)},`);
    lines.push(`}, (table) => ({`);
    lines.push(
      `  ${constName}Key: ${T.unique}("${instanceKeyIndex(tableName)}").on(table.${scope.field}, table.${wf.correlationField}).nullsNotDistinct(),`,
    );
    lines.push(`}));`);
  } else {
    lines.push(`});`);
  }
  return lines.join("\n");
}

/** Document-shaped persistence table: one jsonb `data` column holding
 *  the whole serialised aggregate read model + a `version` concurrency
 *  counter.  Mirrors the .NET `<Agg>Document` record. */
/** Event-log stream table (D-DOCUMENT-AXIS / appliers A2): one append-only
 *  table per event-sourced aggregate.  A row is one recorded event keyed by
 *  `(stream_id, version)` — `stream_id` is the aggregate id, `version` its
 *  position in the stream (1-based, gap-free).  `type` discriminates the
 *  event for the fold; `data` is the event payload.  No global sequence in
 *  the MVP — `(stream_id, version)` ordering is all fold-from-zero needs. */
interface EventLogTenant {
  readonly field: string;
  readonly column: string;
  readonly class: TenantClass;
}

/** The tenant column of `ctx`'s event log, when a stream in it has a tenant. */
function eventLogTenant(ctx: BoundedContextIR): EventLogTenant | undefined {
  const cls = eventLogTenantClass(ctx, { tenancy: undefined });
  return cls === "none" ? undefined : { ...eventLogTenantMetadata(ctx)[0]!, class: cls };
}

function emitEventLogTable(
  name: string,
  options: { schema?: string; tenant?: EventLogTenant } = {},
): string {
  const tableName = eventLogTable(name);
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  const constName = `${lowerFirst(name)}Events`;
  return [
    `export const ${constName} = ${tableFactory}("${tableName}", {`,
    // `seq` — context-global monotonic cursor (event-log-architecture.md).
    // DB-assigned bigserial; inert until the replay reader lands.
    `  seq: ${T.bigserial}("seq", { mode: "number" }).notNull(),`,
    // `stream_type` — the owning aggregate/workflow name; discriminates the
    // streams that share this per-context log so a fold reads only its own.
    `  streamType: ${T.text}("stream_type").notNull(),`,
    `  streamId: ${T.text}("stream_id").notNull(),`,
    `  version: ${T.integer}("version").notNull(),`,
    `  type: ${T.text}("type").notNull(),`,
    `  data: ${T.jsonb}("data").notNull(),`,
    `  occurredAt: ${T.timestamp}("occurred_at", { withTimezone: true }).notNull().defaultNow(),`,
    // Stream tenant metadata (`stream-tenancy.ts`) — present when a
    // `tenantOwned` stream shares this log; null on every other stream's rows.
    // Property names match the aggregate's `tenantOwned` fields, so the
    // tenancy read restriction lowers over this table unchanged.
    ...(options.tenant
      ? [
          `  ${options.tenant.field}: ${tenantColumn(options.tenant.column)}${options.tenant.class === "tenant" ? ".notNull()" : ""},`,
        ]
      : []),
    `}, (table) => ({`,
    `  ${constName}Pk: ${T.primaryKey}({ columns: [table.streamType, table.streamId, table.version] }),`,
    // The replay cursor's index, as the migration creates it.
    `  ${constName}SeqKey: ${T.uniqueIndex}("${tableName}_seq_key").on(table.seq),`,
    `}));`,
  ].join("\n");
}

const ROW_VERSION_LINE = `  ${ROW_VERSION_FIELD}: ${T.integer}("${ROW_VERSION_COLUMN}").notNull().default(1),`;

/** The version counter of a root's table, where no field of it is the counter. */
const rowVersionLines = (agg: AggregateIR | undefined): string[] =>
  agg && countsRowVersion(agg) && !agg.fields.some((f) => f.name === ROW_VERSION_FIELD)
    ? [ROW_VERSION_LINE]
    : [];

function emitDocumentTable(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  options: { schema?: string },
): string {
  const tableName = aggregateTableName(agg, ctx.aggregates);
  const tenant = tenantField(agg);
  const indexes = extraIndexEntries({
    entity: agg.name,
    tableName,
    declared: new Set(),
    manual: undefined,
    tenantReads: tenantReadsOf(agg, ctx),
    fields: tenant ? [tenant] : [],
  });
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  return [
    `export const ${tsTableConst(agg.name)} = ${tableFactory}("${tableName}", {`,
    `  id: ${drizzleIdColumn("id")}.primaryKey(),`,
    // The row's tenant stands beside the document, where SQL compares it.
    tenant && `  ${tenant.name}: ${tenantColumn(columnOf(tenant))}.notNull(),`,
    `  data: ${T.jsonb}("data").notNull(),`,
    ROW_VERSION_LINE,
    ...(indexes.length > 0 ? [`}, (table) => ({`, ...indexes, `}));`] : [`});`]),
  ]
    .filter((l) => l !== undefined)
    .join("\n");
}

/** A `tenant_id` column the runtime writes, of the registry id's type. */
const tenantColumn = (name: string): string => drizzleRuntimeColumn(tenantColumnType(), name);

/** TPH shared table (aggregate-inheritance.md, sharedTable): one table for
 *  the whole hierarchy.  Columns are `id`, the `kind` discriminator, the
 *  abstract base's own columns (keeping their declared nullability), then
 *  every concrete subtype's own columns forced nullable but for the tenant
 *  column every subtype fills (`sharedTableRequires`; a row is only ever
 *  one `kind`, so the other kinds' columns are null).  Concrete columns are
 *  de-duplicated by name (first declaration wins) — a later validator can
 *  tighten clashing redeclarations.  v1 covers scalar / value-object / enum /
 *  id columns; parts, containments, and reference collections on a TPH
 *  hierarchy are a later slice. */
function emitTphTable(
  base: AggregateIR,
  ctx: BoundedContextIR,
  enums: EnumValues,
  options: { schema?: string; manual?: readonly ManualIndexIR[] } = {},
): string {
  const tableName = aggregateTableName(base, ctx.aggregates);
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  const lines: string[] = [];
  lines.push(`export const ${tsTableConst(base.name)} = ${tableFactory}("${tableName}", {`);
  lines.push(`  id: ${drizzleIdColumn("id")}.primaryKey(),`);
  // A childless base's table is concrete-shaped: no `kind` column.
  if (isDiscriminatedTphBase(base, ctx.aggregates))
    lines.push(`  kind: ${T.text}("kind").notNull(),`);
  for (const f of base.fields) {
    lines.push(...columnLines(storedColumns(f, ctx, "tables"), enums));
  }
  lines.push(...rowVersionLines(base));
  const seen = new Set(base.fields.map((f) => f.name));
  if (countsRowVersion(base)) seen.add(ROW_VERSION_FIELD);
  for (const concrete of tphConcretesOf(base, ctx.aggregates)) {
    for (const f of ownFieldsOf(concrete, base)) {
      // A list takes no column, so it leaves the name to a sibling's field.
      // Only rows of this concrete's `kind` populate it, unless every kind has it.
      const required = sharedTableRequires(base, ctx.aggregates, f);
      const columns = storedColumns(required ? f : { ...f, optional: true }, ctx, "tables");
      if (columns.length === 0 || seen.has(f.name)) continue;
      seen.add(f.name);
      lines.push(...columnLines(columns, enums));
    }
  }
  // The indexes the migration puts on the shared table: its `X id` columns,
  // the unique keys, the tenant read index, the manual ones.
  const shared = [
    ...base.fields,
    ...tphConcretesOf(base, ctx.aggregates).flatMap((c) => ownFieldsOf(c, base)),
  ];
  const idColumns = [...idColumnKeys(shared, ctx)];
  const entries = idColumns.map(
    (col) =>
      `    ${lowerFirst(base.name)}${pascalize(col)}Idx: ${T.index}("${tableName}_${referenceColumn(col)}_idx").on(table.${col}),`,
  );
  entries.push(...uniqueIndexEntries(base, tableName));
  entries.push(
    ...extraIndexEntries({
      entity: base.name,
      tableName,
      declared: new Set(idColumns.map((c) => `${tableName}_${referenceColumn(c)}_idx`)),
      manual: options.manual,
      tenantReads: tenantReadsOf(base, ctx),
      fields: shared,
    }),
  );
  if (entries.length === 0) {
    lines.push(`});`);
  } else {
    lines.push(`}, (table) => ({`);
    lines.push(...entries);
    lines.push(`}));`);
  }
  return lines.join("\n");
}

/** Id-less child table for a value-object collection field (`<VO>[]`).
 *  Columns: the owner FK + an `ordinal` (preserves list order) + the value
 *  object's flattened fields; primary key `(parentId, ordinal)`.  A plain
 *  relational child table — no Postgres array / jsonb — so it ports to any
 *  SQL backend that shares the database. */
/** The property of `agg`'s own table that holds the tenant its child rows carry
 *  (`rowTenantField`). */
const rowTenantProp = (agg: AggregateIR): string | undefined => rowTenantField(agg)?.name;

/** The same, on the table of the row a key of a part of `agg` leads to. */
const ownerTenantProp = (agg: AggregateIR): ((o: PartOwnerKey) => string) | undefined => {
  const tenant = rowTenantProp(agg);
  return tenant === undefined
    ? undefined
    : (o) => (o.owner === agg.name ? tenant : RUNTIME_ROW_TENANT);
};

/** A child row's column for its owner, and the key it makes: with the row's tenant
 *  (`childTenantColumn`) for tenant data, whose property on the owner's table is
 *  `tenant`. */
function keyToOwner(
  owner: {
    table: string;
    column: string;
    prop: string;
    nullable: boolean;
    tenant: string | undefined;
  },
  childConst: string,
): { column: string; entries: string[] } {
  const id = `  ${owner.prop}: ${drizzleIdColumn(owner.column)}${owner.nullable ? "" : ".notNull()"}`;
  if (owner.tenant === undefined) {
    return {
      column: `${id}.references(() => ${owner.table}.id, { onDelete: "cascade" }),`,
      entries: [],
    };
  }
  return {
    column: `${id},`,
    entries: [
      `  ${childConst}OwnerFk: ${T.foreignKey}({ columns: [table.${RUNTIME_ROW_TENANT}, table.${owner.prop}], foreignColumns: [${owner.table}.${owner.tenant}, ${owner.table}.id] }).onDelete("cascade"),`,
    ],
  };
}

const childTenantColumn = (): string =>
  `  ${RUNTIME_ROW_TENANT}: ${drizzleIdColumn(TENANT_COLUMN)}.notNull(),`;

function emitValueCollectionTable(
  vc: ValueCollectionIR,
  // The row this child table hangs off — the aggregate, or the entity part
  // when the `<VO>[]` field is declared on a part.  REQUIRED: the FK and its
  // index are both named after it, and `valueCollectionTableShape` in the
  // migration builder resolves the same owner (`partName ?? parentAgg.name`).
  // Deriving it from `vc.parentFk` instead would mean un-snaking a name.
  ownerName: string,
  ctx: BoundedContextIR,
  enums: EnumValues,
  options: { schema?: string; ownerTenant: string | undefined },
): string {
  const tableName = vc.childTable;
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  const ownerTableConst = tsTableConst(ownerName);
  const lines: string[] = [];
  lines.push(`export const ${vc.tableConst} = ${tableFactory}("${tableName}", {`);
  // Mirrors the migration's `FOREIGN KEY … REFERENCES … ON DELETE CASCADE`,
  // exactly as the containment-part table does.
  const key = keyToOwner(
    {
      table: ownerTableConst,
      column: vc.parentFk,
      prop: "parentId",
      nullable: false,
      tenant: options.ownerTenant,
    },
    vc.tableConst,
  );
  if (options.ownerTenant !== undefined) lines.push(childTenantColumn());
  lines.push(key.column);
  lines.push(`  ordinal: ${T.integer}("ordinal").notNull(),`);
  lines.push(...columnLines(elementColumns(vc.voName, ctx), enums));
  lines.push(`}, (table) => ({`);
  lines.push(
    `  ${vc.tableConst}Pk: ${T.primaryKey}({ columns: [table.parentId, table.ordinal] }),`,
  );
  lines.push(...key.entries);
  // Index name keys off the REAL FK column (`vc.parentFk`, e.g. `order_id`),
  // matching `valueCollectionTableShape`'s `<child>_<parentFk>_idx` — the same
  // rule the part table above follows.  The literal `parent_id` this used to
  // emit names no column that exists, so the ORM and the migration could never
  // agree and `drizzle-kit` would try to create a second index.
  lines.push(
    `  ${vc.tableConst}${pascalize(snake(ownerName))}IdIdx: ${T.index}("${tableName}_${vc.parentFk}_idx").on(table.parentId),`,
  );
  lines.push(`}));`);
  return lines.join("\n");
}

function emitTable(
  name: string,
  fields: FieldIR[],
  /** The keys of a part's row. */
  keys: PartKeys | undefined,
  ctx: BoundedContextIR,
  enums: EnumValues,
  indexedColumns: Set<string>,
  /** `table` is the row's table (`aggregateTableName` / `partTableName`),
   *  `constant` the name it is declared under when that is not `name`'s own. */
  options: {
    table: string;
    constant?: string;
    schema?: string;
    uniqueOf?: AggregateIR;
    manual?: readonly ManualIndexIR[];
    /** On a part of tenant data: the tenant's property on the table a key leads to. */
    ownerTenant?: (owner: PartOwnerKey) => string;
  },
): string {
  const tableName = options.table;
  const lines: string[] = [];
  // dataSource-driven schema routing: when the owning aggregate's
  // dataSource declares `schema: "tenant_a"`, the table goes through
  // the schema's `.table(...)` factory instead of the top-level
  // `pgTable(...)` — same shape on the database side, Drizzle
  // qualifies the SQL with the schema name.
  const tableFactory = options.schema ? `${tsPgSchemaConst(options.schema)}.table` : T.pgTable;
  lines.push(
    `export const ${options.constant ?? tsTableConst(name)} = ${tableFactory}("${tableName}", {`,
  );
  lines.push(`  id: ${drizzleIdColumn("id")}.primaryKey(),`);
  // Mirrors the migration's `FOREIGN KEY … REFERENCES … ON DELETE CASCADE`, so the
  // Drizzle schema's relational metadata matches the DDL Loom emits.
  const ownerKeys = keys?.owners.map((o) =>
    keyToOwner(
      {
        table: tsTableConst(o.references),
        column: o.column,
        prop: o.prop,
        nullable: o.nullable,
        tenant: options.ownerTenant?.(o),
      },
      `${lowerFirst(name)}${keys.owners.length > 1 ? o.references : ""}`,
    ),
  );
  if (options.ownerTenant) lines.push(childTenantColumn());
  lines.push(...(ownerKeys ?? []).map((k) => k.column));
  if (keys?.clauses) lines.push(`  ${CLAUSE_PROP}: ${T.text}("${CLAUSE_COLUMN}").notNull(),`);
  for (const f of fields) {
    lines.push(...columnLines(storedColumns(f, ctx, "tables"), enums));
  }
  // Co-located provenance: a `<field>_provenance` jsonb column holding the
  // current lineage for each provenanced field.  Typed (via `$type`) as
  // the ProvLineage shape so save, hydrate and the serializer round-trip without casts.
  for (const f of fields) {
    const lineage = lineageColumn(f);
    if (!lineage) continue;
    lines.push(
      `  ${tsProvSibling(f.name)}: ${T.jsonb}("${lineage.column}").$type<import("${NODE_MODULES.provenance}").ProvLineage>(),`,
    );
  }
  lines.push(...rowVersionLines(options.uniqueOf));
  // Index callback — Drizzle's pgTable accepts a second arg
  // `(table) => ({ idxName: index(...).on(table.col) })`.  We emit
  // an entry for parts' `parentId` (joined every read) plus every
  // root column referenced by a find.
  const indexEntries: string[] = [];
  const declared = new Set<string>();
  for (const o of keys?.owners ?? []) {
    // Named after the real FK column (`<parent>_id`), as the migration names it.
    declared.add(`${tableName}_${o.column}_idx`);
    indexEntries.push(
      `    ${lowerFirst(name)}${pascalize(snake(o.references))}IdIdx: ${T.index}("${tableName}_${o.column}_idx").on(table.${o.prop}),`,
    );
    if (keys?.clauses && o.single.length > 0) {
      const single = o.single.map((c) => `'${c}'`).join(", ");
      declared.add(`${tableName}_${o.column}_single_uq`);
      indexEntries.push(
        `    ${lowerFirst(name)}${pascalize(snake(o.references))}IdSingleUq: ${T.uniqueIndex}("${tableName}_${o.column}_single_uq").on(table.${o.prop}, table.${CLAUSE_PROP}).where(${T.sql}\`${CLAUSE_COLUMN} IN (${single})\`),`,
      );
    }
  }
  if (options.ownerTenant !== undefined) {
    const inTenant = `${tableName}_${TENANT_COLUMN}_id_idx`;
    declared.add(inTenant);
    indexEntries.push(
      ...(ownerKeys ?? []).flatMap((k) => k.entries.map((entry) => `  ${entry}`)),
      `    ${lowerFirst(name)}InTenantIdx: ${T.uniqueIndex}("${inTenant}").on(table.${RUNTIME_ROW_TENANT}, table.id),`,
    );
  }
  for (const col of indexedColumns) {
    declared.add(`${tableName}_${referenceColumn(col)}_idx`);
    indexEntries.push(
      `    ${lowerFirst(name)}${pascalize(col)}Idx: ${T.index}("${tableName}_${referenceColumn(col)}_idx").on(table.${col}),`,
    );
  }
  if (options.uniqueOf) indexEntries.push(...uniqueIndexEntries(options.uniqueOf, tableName));
  indexEntries.push(
    ...extraIndexEntries({
      entity: name,
      tableName,
      declared,
      manual: options.manual,
      tenantReads: options.uniqueOf && tenantReadsOf(options.uniqueOf, ctx),
      fields: fields.filter((f) => !isRefCollectionType(f.type)),
    }),
  );
  if (indexEntries.length === 0) {
    lines.push(`});`);
  } else {
    lines.push(`}, (table) => ({`);
    lines.push(...indexEntries);
    lines.push(`}));`);
  }
  return lines.join("\n");
}

function pascalize(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** The Drizzle `uniqueIndex(...)` entries for each `unique (...)` key the
 *  aggregate declares — the same index the migration creates
 *  (`<table>_<cols>_uq`, partial `WHERE is_deleted = false` under
 *  `softDeletable`).  The schema object is the DDL wherever a database is
 *  synthesised from it (the playground's `synthDDL`), and the shape
 *  `drizzle-kit` diffs against the database everywhere else: without the
 *  entry, a synthesised database accepts a duplicate with 201, and a diff
 *  against a migrated one proposes dropping the index. */
function uniqueIndexEntries(agg: AggregateIR, tableName: string): string[] {
  const softDeletable = agg.capabilities?.includes("softDeletable") ?? false;
  const entry = (fields: readonly string[], predicate: string | undefined): string => {
    const cols = fields.map((c) => columnNamed(agg.fields, c));
    const key = `${lowerFirst(agg.name)}${fields.map(pascalize).join("")}Uq`;
    const on = fields.map((c) => `table.${c}`).join(", ");
    const where = predicate ? `.where(${T.sql}\`${predicate}\`)` : "";
    return `    ${key}: ${T.uniqueIndex}("${tableName}_${cols.join("_")}_uq").on(${on})${where},`;
  };
  const deleted = softDeletable ? "is_deleted = false" : undefined;
  const member = agg.activeUniqueKey;
  return [
    ...(agg.uniqueKeys ?? []).map((uk) => entry(uniqueKeyFields(agg, uk), deleted)),
    ...(member
      ? [entry(member.fields, deleted ? `${deleted} AND ${member.where}` : member.where)]
      : []),
  ];
}

/** The table-object lines of a field's columns.  An id list kept on the row is
 *  typed `string[]`, unless `typedIds` is off. */
function columnLines(
  columns: readonly StoredColumn[],
  enums: EnumValues,
  { typedIds = true }: { typedIds?: boolean } = {},
): string[] {
  return columns.map((c) => {
    const ids = typedIds && isRefCollectionType(c.type) ? ".$type<string[]>()" : "";
    const not = c.nullable ? "" : ".notNull()";
    return `  ${c.prop}: ${columnBuilder(c.type, c.columnType, c.column, enums)}${ids}${not},`;
  });
}

/** The drizzle builder of a column.  An enum's text column also lists its
 *  values, which only the model type knows. */
function columnBuilder(t: TypeIR, c: ColumnType, column: string, enums: EnumValues): string {
  if (c.kind === "array") {
    const element = t.kind === "array" ? t.element : t;
    return `${columnBuilder(element, c.inner, column, enums)}.array()`;
  }
  if (t.kind === "enum") return `${T.text}("${column}", { enum: ${enums(t.name)} })`;
  return drizzleColumn(c, column);
}

// Used by the repository builder to learn which columns a value-object
// field expands into.
export function valueObjectColumnNames(
  ownerFieldName: string,
  voName: string,
  ctx: BoundedContextIR,
): { columnName: string; subFieldName: string; type: TypeIR }[] {
  const vo = findValueObjectInScope(ctx, voName);
  if (!vo) return [];
  return vo.fields.map((f) => ({
    columnName: nestedKey(ownerFieldName, f.name),
    subFieldName: f.name,
    type: f.type,
  }));
}
