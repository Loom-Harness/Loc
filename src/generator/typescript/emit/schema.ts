import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
import {
  aggregateTableName,
  partTableName,
  projectionTableName,
} from "../../../ir/enrich/storage-names.js";
import { isTenantScopedStream, STREAM_TENANT_METADATA } from "../../../ir/enrich/stream-tenancy.js";
import {
  DELIVERY_COLUMNS,
  DELIVERY_KEY_INDEX,
  type DeliveryColumn,
} from "../../../ir/plan/delivery.js";
import { eventLogTable, hasDurableEvents, hasStateRow } from "../../../ir/plan/index.js";
import { type EventPayloadMask, eventPayloadMasks } from "../../../ir/plan/mask-points.js";
import { INSTANCE_UNKNOWN_TENANT, workflowInstanceRowScope } from "../../../ir/plan/route-scope.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { tableReadsByTenant } from "../../../ir/plan/tenant-index.js";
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
import { directParentName } from "../../../ir/util/containment-parent.js";
import { fkIndexedFields } from "../../../ir/util/fk-index-fields.js";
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
import { TENANT_OWNED_TENANT_ID_FIELD } from "../../../ir/util/tenant-stance.js";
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
import {
  lowerFirst,
  nestedKey,
  plural,
  snake,
  workflowStateTableName,
} from "../../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { TS_RUNTIME } from "../../_symbols/plan.js";
import { drizzleIdColumn, drizzleRuntimeColumn, drizzleScalarColumn } from "../codec-spelling.js";
import { authModule, NODE_MODULES } from "../layout.js";
import { tsProvSibling } from "../prov-names.js";
import { renderTsExpr } from "../render-expr.js";
import {
  HISTORY_TABLES_OF,
  type HistoryTarget,
  historySchemas,
  historyTableConst,
  renderHistoryLookup,
} from "./history-tables.js";
/** Per-aggregate dataSource lookup the orchestrator passes in.  Lets
 *  the schema emitter ask "what schema / tablePrefix does THIS
 *  aggregate's storage binding say?" without coupling to the
 *  resolver internals.  Returns `undefined` when the system has no
 *  matching dataSource — the table emits as a plain `pgTable(...)`
 *  with no schema qualifier, byte-identical with pre-dataSource emit.
 *  When defined, `.schema` is always populated (defaulted to
 *  `snake(context.name)` when the DSL omits `schema:`). */
export type DataSourceLookup = (agg: AggregateIR) => ResolvedDataSource | undefined;

/** Snake-case a schema name into a valid Drizzle const identifier with
 *  a `Schema` suffix (`sales` → `salesSchema`).  The suffix is what
 *  keeps the pgSchema declaration from colliding with a table const of
 *  the same lemma — e.g. context `Orders` defaults its schema to
 *  `"orders"` and the `Order` aggregate emits a table const `orders`,
 *  so the schema needs to live under a distinct name. */
function schemaConstName(schemaName: string): string {
  const camel = lowerFirst(
    schemaName
      .split(/[^a-zA-Z0-9]/)
      .filter(Boolean)
      .map((part, i) => (i === 0 ? part : part[0]!.toUpperCase() + part.slice(1)))
      .join(""),
  );
  return `${camel}Schema`;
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
    /** The same for `provenance_records` and `provenanceRecordsOf`. */
    provenance?: readonly HistoryTarget[];
    /** The deployable maps the outbox table (`ChannelPlan.hostedDurable` is
     *  non-empty).  Absent → the context's own durable channels decide. */
    outbox?: boolean;
    /** Per-aggregate dataSource lookup — when present, the schema
     *  emitter routes each table through `pgSchema(...)` (when
     *  `schema` is set) and prepends `tablePrefix` to the table
     *  name.  Absent / returns undefined → byte-identical with the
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
    /** Per-stream OWNING-context name lookup — maps an event-sourced aggregate /
     *  workflow name to the name of the bounded context that declares it.  This
     *  `ctx` may be a merged union of several contexts (multi-context
     *  deployable), so the per-context `<ctx>_events` log must be named after
     *  the stream's OWNING context (matching the repository + migrations), not
     *  the merged `ctx.name`.  Absent / undefined → the merged `ctx.name`,
     *  byte-identical for single-context systems. */
    resolveStreamContext?: (streamName: string) => string | undefined;
    /** One context's schema in a deployable: the deployable's runtime tables
     *  (outbox, workflow runs) are the platform's (`renderRuntimeSchema`),
     *  and an enum the context does not declare itself has its values tuple
     *  in the module `enumModule` names, imported where a column names it. */
    context?: {
      readonly ownEnum: (name: string) => boolean;
      readonly enumModule: (name: string) => string;
    };
  },
): string {
  const lookup = opts.resolveDataSource;
  // Collect every distinct schema name we'll need across the body so
  // we can emit ONE `pgSchema(...)` declaration at the top per
  // schema.  Order: insertion order from the aggregate walk.
  const schemaNames: string[] = [];
  const schemaSeen = new Set<string>();
  // Register a schema name so exactly one `pgSchema(...)` decl is emitted for
  // it (order = first-seen).  Returns undefined for a falsy name so callers
  // can pass through an unqualified table.
  const registerSchema = (name: string | undefined): string | undefined => {
    if (!name) return undefined;
    if (!schemaSeen.has(name)) {
      schemaSeen.add(name);
      schemaNames.push(name);
    }
    return name;
  };
  const schemaFor = (agg: AggregateIR): string | undefined => registerSchema(lookup?.(agg)?.schema);
  const prefixFor = (agg: AggregateIR): string | undefined => lookup?.(agg)?.tablePrefix;
  const manualOf = (agg: AggregateIR): ManualIndexIR[] => [
    ...(lookup?.(agg)?.manualIndexes ?? []),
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
          runtimeStore,
          eventPayloadMasks(ctx),
          opts.systemTables,
          systemFactory(opts.systemTables, registerSchema),
        ),
      );
      continue;
    }
    const schema = schemaFor(agg);
    const prefix = prefixFor(agg);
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
            directParentName(agg, part.name, owner),
            ctx,
            idColumnKeys(part.fields, ctx),
            { table: partTableName(part), schema, prefix, manual: manualOf(agg) },
          ),
        );
      }
      // …and its value-object array fields keep their child tables, FK'd to
      // the shared base table like the parts (the migration builder's TPH
      // branch derives the same tables).
      for (const vc of valueCollectionsFor(agg)) {
        tables.push(emitValueCollectionTable(vc, owner, ctx, { schema, prefix }));
      }
      for (const part of agg.parts) {
        for (const vc of valueCollectionsFor(part)) {
          tables.push(emitValueCollectionTable(vc, part.name, ctx, { schema, prefix }));
        }
      }
      continue;
    }
    if (isTphBase(agg, ctx.aggregates)) {
      tables.push(emitTphTable(agg, ctx, { schema, prefix }));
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
      tables.push(
        emitDocumentTable(agg.name, {
          table: aggregateTableName(agg, ctx.aggregates),
          schema,
          prefix,
        }),
      );
      continue;
    }
    // Embedded (`shape: embedded`): queryable root row + one jsonb column
    // per containment.  No part tables, no join tables.
    if (shape === "embedded") {
      tables.push(
        emitEmbeddedTable(agg, ctx, indexedColumnsFor(agg, false, ctx), {
          schema,
          prefix,
          manual: manualOf(agg),
        }),
      );
      continue;
    }
    const indexed = indexedColumnsFor(agg, true, ctx);
    tables.push(
      emitTable(agg.name, agg.fields, undefined, ctx, indexed, {
        table: aggregateTableName(agg, ctx.aggregates),
        schema,
        prefix,
        uniqueOf: agg,
        manual: manualOf(agg),
      }),
    );
    for (const part of agg.parts) {
      tables.push(
        emitTable(
          part.name,
          part.fields,
          directParentName(agg, part.name, agg.name),
          ctx,
          idColumnKeys(part.fields, ctx),
          { table: partTableName(part), schema, prefix, manual: manualOf(agg) },
        ),
      );
    }
    // Many-to-many join tables for `T id[]` reference collections.
    // Live in the same schema as the owning aggregate so cross-table
    // FKs stay valid.
    for (const assoc of agg.associations) {
      tables.push(emitJoinTable(assoc, { schema, prefix }));
    }
    // Id-less child tables for `<VO>[]` value-object collections — one
    // row per element keyed by (parent_id, ordinal), columns flattened
    // from the value object.  Plain relational shape (portable).
    for (const vc of valueCollectionsFor(agg)) {
      tables.push(emitValueCollectionTable(vc, agg.name, ctx, { schema, prefix }));
    }
    for (const part of agg.parts) {
      for (const vc of valueCollectionsFor(part)) {
        // Owner is the PART, not the aggregate — the child table's FK points at
        // the part row (`valueCollectionTableShape(..., partName)` agrees).
        tables.push(emitValueCollectionTable(vc, part.name, ctx, { schema, prefix }));
      }
    }
  }
  // The per-context event log (event-log-architecture.md): one `<ctx>_events`
  // table shared by every `persistedAs: eventLog` aggregate and every
  // `eventSourced` workflow in the context, discriminated by `stream_type`.
  // Keyed by OWNING context, because this `ctx` may be a merged union of
  // several contexts (multi-context deployable) — each owning context that has
  // any event-sourced stream gets its own log, named to match the repository +
  // migrations (`<owner>_events`).  Aggregate binding fixes the schema first
  // (an owning context with both an ES aggregate and an ES workflow shares one
  // log), else the workflow schema resolver.
  const eventLogs = new Map<string, { schema?: string; prefix?: string; tenant?: boolean }>();
  for (const agg of ctx.aggregates) {
    if (agg.persistedAs !== "eventLog") continue;
    const owner = opts.resolveStreamContext?.(agg.name) ?? ctx.name;
    if (!eventLogs.has(owner)) {
      eventLogs.set(owner, { schema: schemaFor(agg), prefix: prefixFor(agg) });
    }
    // A tenant-scoped stream puts the tenant metadata columns on its log.
    if (isTenantScopedStream(agg)) eventLogs.get(owner)!.tenant = true;
  }
  for (const wf of ctx.workflows) {
    if (!wf.eventSourced) continue;
    const owner = opts.resolveStreamContext?.(wf.name) ?? ctx.name;
    if (!eventLogs.has(owner)) {
      eventLogs.set(owner, { schema: registerSchema(opts.resolveWorkflowSchema?.(wf)) });
    }
    if (wf.instanceTenancy) eventLogs.get(owner)!.tenant = true;
  }
  for (const [owner, info] of eventLogs) {
    tables.push(emitEventLogTable(owner, info));
  }
  // The provenance history: one table per context schema, and the
  // per-aggregate lookup every writer and reader goes through.
  for (const [kind, targets, render] of [
    ["provenance", opts.provenance, provenanceTable],
  ] as const) {
    if (!targets || targets.length === 0) continue;
    for (const schemaName of historySchemas(targets)) {
      const factory = registerSchema(schemaName)
        ? `${schemaConstName(schemaName!)}.table`
        : "pgTable";
      tables.push(render(historyTableConst(kind, schemaName), factory));
    }
    tables.push(renderHistoryLookup(kind, targets, historyTableConst, HISTORY_TABLES_OF[kind]));
  }
  // Transactional outbox (docs/channels.md): emitted when any
  // channel asks for durability (`retention: log | work`).  The dispatcher
  // records durable events here; the relay drains undispatched rows in
  // insert order (serial id) through the in-process dispatcher.
  if (!opts.context && (opts.outbox ?? hasDurableEvents(ctx)))
    tables.push(outboxTable(opts.systemTables, systemFactory(opts.systemTables, registerSchema)));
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
    if (hasStateRow(wf)) tables.push(emitWorkflowStateTable(wf, ctx, wfSchema));
  }
  // Projection read models (projection.md): one context-owned state table per
  // MATERIALIZED (folded) projection, keyed by its correlation column — the
  // fold dispatcher upserts rows here and the read routes select from it.  A
  // query-time projection is aggregated from its source tables at read time
  // and has no table, exactly as in the migration chain.  Shares the workflow
  // saga schema resolution (a projection is a context member like a workflow).
  for (const proj of ctx.projections) {
    if (!isMaterializedProjection(proj)) continue;
    const projSchema = registerSchema(opts.resolveProjectionSchema?.(proj));
    tables.push(emitProjectionTable(proj, ctx, projSchema));
  }
  const schemaDecls = schemaNames.map(
    (name) => `export const ${schemaConstName(name)} = pgSchema("${name}");`,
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
  // Own enums always (unchanged output); a SIBLING context's enum only when a
  // column here actually names its `<enum>Values` const — a deployable that
  // does not host the declaring context must still declare it (claims D1), but
  // an unreferenced sibling enum would be a dead export.
  const tablesText = tables.join("\n\n");
  const siblingEnumNames = new Set((ctx.siblingEnums ?? []).map((e) => e.name));
  const named = (e: { name: string }): boolean =>
    new RegExp(`\\b${lowerFirst(e.name)}Values\\b`).test(tablesText);
  const declared = enumPool(ctx).filter((e) => !siblingEnumNames.has(e.name) || named(e));
  const ownEnum = opts.context?.ownEnum;
  const shared = ownEnum ? declared.filter((e) => !ownEnum(e.name) && named(e)) : [];
  const enumLines = declared
    .filter((e) => !ownEnum || ownEnum(e.name))
    .map(
      (e) =>
        `export const ${lowerFirst(e.name)}Values = [${e.values.map((v) => `"${v}"`).join(", ")}] as const;`,
    );
  // Derive the drizzle-pg-core import list from what the body actually
  // calls — every helper here is invoked as a function (`text(...)`,
  // `jsonb(...)`, etc.), so a `\b<name>\(` scan is exact and keeps the
  // import line free of dead names per the generated-code Biome gate.
  const body = [...schemaDecls, ...enumLines, "", tables.join("\n\n")].join("\n");
  const candidates = [
    "pgTable",
    "pgSchema",
    "text",
    "integer",
    "bigint",
    "bigserial",
    "numeric",
    "boolean",
    "timestamp",
    "date",
    "uuid",
    "index",
    "uniqueIndex",
    "primaryKey",
    "jsonb",
    "customType",
  ];
  // `(?<!\.)` excludes method calls like `text("id").primaryKey()` so we
  // only import a helper when it's invoked as a top-level function call.
  const imports = candidates.filter((c) => new RegExp(`(?<!\\.)\\b${c}[(<]`).test(body)).join(", ");
  return (
    joinLines(
      "// Auto-generated.",
      ...(/\bsql`/.test(body) ? ['import { sql } from "drizzle-orm";'] : []),
      // A built-in's stored-event column redacts by the caller (`storedEventJson`).
      ...(ctx.aggregates.some((a) => a.builtin && runtimeTableStore(a.name)) &&
      eventPayloadMasks(ctx).length > 0
        ? [
            `import { requireCurrentUser } from "${authModule("middleware")}";`,
            `import type { User } from "${authModule("user-types")}";`,
          ]
        : []),
      `import { ${imports} } from "drizzle-orm/pg-core";`,
      ...[...new Set(shared.map((e) => opts.context!.enumModule(e.name)))].map(
        (module) =>
          `import { ${shared
            .filter((e) => opts.context!.enumModule(e.name) === module)
            .map((e) => `${lowerFirst(e.name)}Values`)
            .join(", ")} } from "${module}";`,
      ),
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
   *  lookup every writer and reader goes through (`renderSchema`'s). */
  readonly provenance?: readonly HistoryTarget[];
}): string {
  const tables: string[] = [];
  const schemaNames: string[] = [];
  for (const [kind, targets, render] of [
    ["provenance", opts.provenance, provenanceTable],
  ] as const) {
    if (!targets || targets.length === 0) continue;
    for (const schemaName of historySchemas(targets)) {
      if (schemaName && !schemaNames.includes(schemaName)) schemaNames.push(schemaName);
      const factory = schemaName ? `${schemaConstName(schemaName)}.table` : "pgTable";
      tables.push(render(historyTableConst(kind, schemaName), factory));
    }
    tables.push(renderHistoryLookup(kind, targets, historyTableConst, HISTORY_TABLES_OF[kind]));
  }
  const registerSystemSchema = (name: string | undefined): string | undefined => {
    if (name && !schemaNames.includes(name)) schemaNames.push(name);
    return name;
  };
  // Registered only by a system table emitted here, so a deployable with none
  // declares no schema handle of its own.
  const systemTableFactory = (): string => systemFactory(opts.systemTables, registerSystemSchema);
  if (opts.outbox) tables.push(outboxTable(opts.systemTables, systemTableFactory()));
  // The context schemas the history tables live in, as local handles: the
  // contexts' own schema modules re-export this one.
  const schemaDecls = schemaNames.map(
    (name) => `const ${schemaConstName(name)} = pgSchema("${name}");`,
  );
  const enumLines = opts.enums.map(
    (e) =>
      `export const ${lowerFirst(e.name)}Values = [${e.values.map((v) => `"${v}"`).join(", ")}] as const;`,
  );
  const body = [...schemaDecls, tables.join("\n\n")].join("\n");
  const imports = [
    "pgTable",
    "pgSchema",
    "text",
    "integer",
    "bigint",
    "bigserial",
    "numeric",
    "boolean",
    "timestamp",
    "date",
    "uuid",
    "index",
    "uniqueIndex",
    "primaryKey",
    "jsonb",
  ].filter((c) => new RegExp(`(?<!\\.)\\b${c}[(<]`).test(body));
  return (
    joinLines(
      "// Auto-generated.",
      ...(/\bsql`/.test(body) ? ['import { sql } from "drizzle-orm";'] : []),
      ...(imports.length > 0
        ? [`import { ${imports.join(", ")} } from "drizzle-orm/pg-core";`]
        : []),
      "",
      ...(schemaDecls.length > 0 ? [...schemaDecls, ""] : []),
      ...enumLines,
      "",
      tables.join("\n\n"),
    ) + "\n"
  );
}

/** Drizzle read-model table for a projection (projection.md) — mirrors
 *  `emitWorkflowStateTable`: the `keyed by` correlation column is the PK, the
 *  remaining state fields are columns.  No idempotent marker in v1. */
function emitProjectionTable(proj: ProjectionIR, ctx: BoundedContextIR, schema?: string): string {
  const tableName = projectionTableName(proj);
  const lines: string[] = [];
  const factory = schema ? `${schemaConstName(schema)}.table` : "pgTable";
  const constName = lowerFirst(plural(proj.name));
  // A tenant-scoped fold (`fold-tenancy.ts`) keys its row by
  // `(tenantId, <key>)` and carries the tenant columns under the
  // `tenantOwned` field names, so the floor lowers over it like a table's.
  const tenancy = foldTenancyFor(proj);
  lines.push(`export const ${constName} = ${factory}("${tableName}", {`);
  for (const f of proj.stateFields) {
    if (f.name === proj.correlationField) {
      const pk = tenancy ? ".notNull()" : ".primaryKey()";
      lines.push(`  ${f.name}: ${drizzleIdColumn(snake(f.name))}${pk},`);
    } else if (isRefCollectionType(f.type)) {
      // A reference collection on a state row is one jsonb id-array column
      // (the shared migration's `JSONB NULL`) — there is no join table.
      lines.push(`  ${f.name}: jsonb("${snake(f.name)}").$type<string[]>(),`);
    } else {
      // Non-key columns NULLABLE — a fold upserts only the fields its event
      // carries, so a row is partial until every contributing event arrives.
      lines.push(...drizzleColumnLines({ ...f, optional: true }, ctx).map((s) => `  ${s}`));
    }
  }
  if (!tenancy) {
    lines.push(`});`);
    return lines.join("\n");
  }
  for (const m of tenancy.metadata) lines.push(`  ${m.field}: text("${m.column}").notNull(),`);
  const keyCols = [
    ...tenancy.metadata.map((m) => `table.${m.field}`),
    `table.${proj.correlationField}`,
  ];
  lines.push(`}, (table) => ({`);
  lines.push(`  ${constName}Pk: primaryKey({ columns: [${keyCols.join(", ")}] }),`);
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
  options: { schema?: string; prefix?: string } = {},
): string {
  const tableConst = joinTableConstName(assoc);
  const ownerKey = joinColumnName(assoc.ownerFk);
  const targetKey = joinColumnName(assoc.targetFk);
  const lines: string[] = [];
  const baseTable = assoc.joinTable;
  const tableName = options.prefix ? `${options.prefix}${baseTable}` : baseTable;
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  lines.push(`export const ${tableConst} = ${tableFactory}("${tableName}", {`);
  lines.push(`  ${ownerKey}: ${drizzleIdColumn(assoc.ownerFk)}.notNull(),`);
  lines.push(`  ${targetKey}: ${drizzleIdColumn(assoc.targetFk)}.notNull(),`);
  lines.push(`}, (table) => ({`);
  lines.push(
    `  ${tableConst}Pk: primaryKey({ columns: [table.${ownerKey}, table.${targetKey}] }),`,
  );
  lines.push(
    `  ${tableConst}TargetIdx: index("${assoc.joinTable}_${assoc.targetFk}_idx").on(table.${targetKey}),`,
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
  return register(tables.schema) ? `${schemaConstName(tables.schema!)}.table` : "pgTable";
}

function outboxTable(tables: SystemTables, factory: string): string {
  return `export const ${TS_RUNTIME.outboxTable} = ${factory}("${tables.name.outbox}", {
  id: uuid("id").defaultRandom().primaryKey(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  type: text("type").notNull(),
  payload: jsonb("payload").notNull(),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  deadAt: timestamp("dead_at", { withTimezone: true }),
${DELIVERY_COLUMNS.map((c) => `  ${camelizeSnake(c.name)}: ${drizzleDeliveryColumn(c)},`).join("\n")}
}, (table) => ({
  outboxPendingIdx: index("${tables.index.outboxPending}").on(table.occurredAt).where(sql\`${OUTBOX_PENDING_PREDICATE}\`),
  outboxKeyIdx: index("${tables.index.outboxKey}").on(${DELIVERY_KEY_INDEX.columns.map((c) => `table.${camelizeSnake(c)}`).join(", ")}).where(sql\`${DELIVERY_KEY_INDEX.predicate}\`),
}));`;
}

/** The drizzle constant of a built-in aggregate: its fields (and, under
 *  tenancy, its `tenantId`) over the columns of the runtime table its rows
 *  live in (`src/util/builtin-aggregates.ts`).  No DDL derives from it — the
 *  table is the runtime's. */
function emitBuiltinTable(
  agg: AggregateIR,
  b: Extract<BuiltinStore, { kind: "outbox" }>,
  masks: readonly EventPayloadMask[],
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
  const tenant = agg.fields.some((f) => f.name === "tenantId")
    ? // Typed non-null: the tenant floor reads only rows of the caller's tenant.
      [`  tenantId: ${column("text", b.tenantColumn, true)},`]
    : [];
  return [
    `export const ${lowerFirst(plural(agg.name))} = ${factory}("${systemTables.name[b.table]}", {`,
    `  id: ${drizzleIdColumn("id")}.primaryKey(),`,
    ...tenant,
    ...descriptor.fields.map((f) =>
      f.hiddenKeys
        ? `  ${f.name}: ${storedEventJson(f.hiddenKeys, masks, f.column)}${f.optional ? "" : ".notNull()"},`
        : `  ${f.name}: ${column(kinds[f.type as keyof typeof kinds], f.column, !f.optional)},`,
    ),
    `});`,
  ].join("\n");
}

/** A read-only `jsonb` column holding a stored event's wire: it drops `keys`
 *  (the runtime's own) and redacts each `mask unless` field of the event the
 *  object names in its `type`, unless the caller passes the field's predicate
 *  (`eventPayloadMasks`).  A read with no caller redacts every masked field. */
function storedEventJson(
  keys: readonly string[],
  masks: readonly EventPayloadMask[],
  col: string,
): string {
  const drop = keys.map((k) => `delete c[${JSON.stringify(k)}];`).join(" ");
  const arms = masks.map((m) => {
    const lines = m.fields.map((f) => {
      const pred = renderTsExpr(f.pred, { thisName: "this", principalExpr: "currentUser" });
      return `if (!(currentUser !== null && (${pred}))) c[${JSON.stringify(f.name)}] = null;`;
    });
    return `if (c.type === ${JSON.stringify(m.event)}) { ${lines.join(" ")} }`;
  });
  const redact =
    arms.length > 0
      ? `let currentUser: User | null = null; try { currentUser = requireCurrentUser(); } catch { currentUser = null; } ${arms.join(" else ")} `
      : "";
  return `customType<{ data: unknown; driverData: unknown }>({ dataType: () => "jsonb", fromDriver: (v) => { const o = typeof v === "string" ? JSON.parse(v) : v; if (o === null || typeof o !== "object" || Array.isArray(o)) return o; const c = { ...(o as Record<string, unknown>) }; ${drop} ${redact}return c; } })(${JSON.stringify(col)})`;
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
  traceId: text("trace_id").primaryKey(),
  snapshotId: text("snapshot_id").notNull(),
  targetType: text("target_type").notNull(),
  field: text("field").notNull(),
  inputs: jsonb("inputs").notNull(),
  computedValue: jsonb("computed_value"),
  at: timestamp("at", { withTimezone: true }).notNull(),
  correlationId: text("correlation_id"),
  scopeId: text("scope_id"),
  actorId: text("actor_id"),
  parentId: text("parent_id"),
}, (t) => [
  index("provenance_records_target_idx").on(t.targetType, t.field),
  index("provenance_records_correlation_idx").on(t.correlationId),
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
 *  puts a covering index on each.  A value object flattens into
 *  `<field>_<member>` columns. */
function idColumnKeys(fields: readonly FieldIR[], ctx: BoundedContextIR): Set<string> {
  const out = new Set<string>();
  const walk = (name: string, type: TypeIR): void => {
    const base = type.kind === "optional" ? type.inner : type;
    if (base.kind === "id" && !base.unchecked) out.add(name);
    if (base.kind !== "valueobject") return;
    for (const m of findValueObjectInScope(ctx, base.name)?.fields ?? []) {
      walk(`${name}_${m.name}`, m.type);
    }
  };
  for (const f of fields) walk(f.name, f.type);
  return out;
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
  /** The aggregate whose table this is, when its reads compare the tenant
   *  column (`tableReadsByTenant`): it carries the tenant read index. */
  tenantReadsOf?: AggregateIR;
  /** Whether a manual index's column names a column of this table: a
   *  relational reference collection lives in a join table, not a column. */
  isColumn: (name: string) => boolean;
}): string[] {
  const { entity, tableName, declared, manual, tenantReadsOf, isColumn } = args;
  const out: string[] = [];
  const push = (cols: readonly string[], keys: readonly string[]): void => {
    const name = `${tableName}_${cols.join("_")}_idx`;
    if (declared.has(name)) return;
    declared.add(name);
    const key = `${lowerFirst(entity)}${keys.map((k) => pascalize(k)).join("")}Idx`;
    out.push(`    ${key}: index("${name}").on(${keys.map((k) => `table.${k}`).join(", ")}),`);
  };
  // A unique `(tenant_id)` admits one row per tenant, so a page needs no
  // ordered index.
  const oneRowPerTenant = tenantReadsOf?.uniqueKeys?.some(
    (uk) => uniqueKeyFields(tenantReadsOf, uk).join() === TENANT_OWNED_TENANT_ID_FIELD,
  );
  if (tenantReadsOf && !oneRowPerTenant)
    push(["tenant_id", "id"], [TENANT_OWNED_TENANT_ID_FIELD, "id"]);
  for (const m of manual ?? []) {
    if (m.entity !== entity || !m.columns.every(isColumn)) continue;
    push(
      m.columns.map((c) => snake(c)),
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
  indexedColumns: Set<string>,
  options: {
    schema?: string;
    prefix?: string;
    manual?: readonly ManualIndexIR[];
  } = {},
): string {
  const baseTable = aggregateTableName(agg, ctx.aggregates);
  const tableName = options.prefix ? `${options.prefix}${baseTable}` : baseTable;
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  const lines: string[] = [];
  lines.push(`export const ${lowerFirst(plural(agg.name))} = ${tableFactory}("${tableName}", {`);
  lines.push(`  id: ${drizzleIdColumn("id")}.primaryKey(),`);
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      const not = f.optional ? "" : ".notNull()";
      lines.push(`  ${f.name}: jsonb("${snake(f.name)}")${not},`);
      continue;
    }
    lines.push(...drizzleColumnLines(f, ctx).map((s) => `  ${s}`));
  }
  for (const c of agg.contains) {
    // A collection containment defaults to `[]` (never null), so it stays
    // `.notNull()`.  An OPTIONAL single containment (`contains note: Memo?`)
    // may be unset at runtime → the jsonb cell is NULL, so its column must be
    // nullable, matching the shared migration DDL (`JSONB NULL`).
    const not = c.optional && !c.collection ? "" : ".notNull()";
    lines.push(`  ${c.name}: jsonb("${snake(c.name)}")${not},`);
  }
  const indexEntries = [...indexedColumns].map(
    (col) =>
      `    ${lowerFirst(agg.name)}${pascalize(col)}Idx: index("${tableName}_${snake(col)}_idx").on(table.${col}),`,
  );
  indexEntries.push(
    ...extraIndexEntries({
      entity: agg.name,
      tableName,
      declared: new Set([...indexedColumns].map((c) => `${tableName}_${snake(c)}_idx`)),
      manual: options.manual,
      tenantReadsOf: tableReadsByTenant(agg, ctx.aggregates) ? agg : undefined,
      isColumn: (c) => c === "id" || agg.fields.some((f) => f.name === c),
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
  schema: string | undefined,
): string {
  const tableName = workflowStateTableName(wf.name);
  const lines: string[] = [];
  const factory = schema ? `${schemaConstName(schema)}.table` : "pgTable";
  const constName = lowerFirst(plural(wf.name));
  const scope = workflowInstanceRowScope(wf);
  lines.push(`export const ${constName} = ${factory}("${tableName}", {`);
  for (const f of wf.stateFields ?? []) {
    if (f.name === wf.correlationField) {
      const key = scope ? ".notNull()" : ".primaryKey()";
      lines.push(`  ${f.name}: ${drizzleIdColumn(snake(f.name))}${key},`);
    } else if (isRefCollectionType(f.type)) {
      // A reference collection on a saga row is one jsonb id-array column
      // (the shared migration's `JSONB`) — there is no join table.
      const not = f.optional ? "" : ".notNull()";
      lines.push(`  ${f.name}: jsonb("${snake(f.name)}").$type<string[]>()${not},`);
    } else {
      lines.push(...drizzleColumnLines(f, ctx).map((s) => `  ${s}`));
    }
  }
  // The instance's tenant, which leads its key (`workflowInstanceRowScope`).
  if (scope) {
    const unknown = JSON.stringify(INSTANCE_UNKNOWN_TENANT);
    lines.push(`  ${scope.field}: text("${scope.column}").notNull().default(${unknown}),`);
    lines.push(`}, (table) => ({`);
    lines.push(
      `  ${constName}Pk: primaryKey({ columns: [table.${scope.field}, table.${wf.correlationField}] }),`,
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
function emitEventLogTable(
  name: string,
  options: { schema?: string; prefix?: string; tenant?: boolean } = {},
): string {
  const baseTable = eventLogTable(name);
  const tableName = options.prefix ? `${options.prefix}${baseTable}` : baseTable;
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  const constName = `${lowerFirst(name)}Events`;
  return [
    `export const ${constName} = ${tableFactory}("${tableName}", {`,
    // `seq` — context-global monotonic cursor (event-log-architecture.md).
    // DB-assigned bigserial; inert until the replay reader lands.
    `  seq: bigserial("seq", { mode: "number" }).notNull(),`,
    // `stream_type` — the owning aggregate/workflow name; discriminates the
    // streams that share this per-context log so a fold reads only its own.
    `  streamType: text("stream_type").notNull(),`,
    `  streamId: text("stream_id").notNull(),`,
    `  version: integer("version").notNull(),`,
    `  type: text("type").notNull(),`,
    `  data: jsonb("data").notNull(),`,
    `  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),`,
    // Stream tenant metadata (`stream-tenancy.ts`) — present when a
    // `tenantOwned` stream shares this log; null on every other stream's rows.
    // Property names match the aggregate's `tenantOwned` fields, so the
    // tenancy read restriction lowers over this table unchanged.
    ...(options.tenant
      ? STREAM_TENANT_METADATA.map((m) => `  ${m.field}: text("${m.column}"),`)
      : []),
    `}, (table) => ({`,
    `  ${constName}Pk: primaryKey({ columns: [table.streamType, table.streamId, table.version] }),`,
    // The replay cursor's index, as the migration creates it.
    `  ${constName}SeqKey: uniqueIndex("${tableName}_seq_key").on(table.seq),`,
    `}));`,
  ].join("\n");
}

function emitDocumentTable(
  name: string,
  /** `table` is the aggregate's table (`aggregateTableName`). */
  options: { table: string; schema?: string; prefix?: string },
): string {
  const baseTable = options.table;
  const tableName = options.prefix ? `${options.prefix}${baseTable}` : baseTable;
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  return [
    `export const ${lowerFirst(plural(name))} = ${tableFactory}("${tableName}", {`,
    `  id: ${drizzleIdColumn("id")}.primaryKey(),`,
    `  data: jsonb("data").notNull(),`,
    `  ${ROW_VERSION_FIELD}: integer("${ROW_VERSION_COLUMN}").notNull(),`,
    `});`,
  ].join("\n");
}

/** TPH shared table (aggregate-inheritance.md, sharedTable): one table for
 *  the whole hierarchy.  Columns are `id`, the `kind` discriminator, the
 *  abstract base's own columns (keeping their declared nullability), then
 *  every concrete subtype's own columns forced nullable (a row is only ever
 *  one `kind`, so the other kinds' columns are null).  Concrete columns are
 *  de-duplicated by name (first declaration wins) — a later validator can
 *  tighten clashing redeclarations.  v1 covers scalar / value-object / enum /
 *  id columns; parts, containments, and reference collections on a TPH
 *  hierarchy are a later slice. */
function emitTphTable(
  base: AggregateIR,
  ctx: BoundedContextIR,
  options: { schema?: string; prefix?: string } = {},
): string {
  const baseTable = aggregateTableName(base, ctx.aggregates);
  const tableName = options.prefix ? `${options.prefix}${baseTable}` : baseTable;
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  const lines: string[] = [];
  lines.push(`export const ${lowerFirst(plural(base.name))} = ${tableFactory}("${tableName}", {`);
  lines.push(`  id: ${drizzleIdColumn("id")}.primaryKey(),`);
  // A childless base's table is concrete-shaped: no `kind` column.
  if (isDiscriminatedTphBase(base, ctx.aggregates)) lines.push(`  kind: text("kind").notNull(),`);
  for (const f of base.fields) {
    lines.push(...drizzleColumnLines(f, ctx).map((s) => `  ${s}`));
  }
  const seen = new Set(base.fields.map((f) => f.name));
  for (const concrete of tphConcretesOf(base, ctx.aggregates)) {
    for (const f of ownFieldsOf(concrete, base)) {
      if (seen.has(f.name)) continue;
      seen.add(f.name);
      // Force nullable: only rows of this concrete's `kind` populate it.
      lines.push(...drizzleColumnLines({ ...f, optional: true }, ctx).map((s) => `  ${s}`));
    }
  }
  // The indexes the migration puts on the shared table: its `X id` columns,
  // the unique keys, the tenant read index.
  const shared = [
    ...base.fields,
    ...tphConcretesOf(base, ctx.aggregates).flatMap((c) => ownFieldsOf(c, base)),
  ];
  const entries = [...idColumnKeys(shared, ctx)].map(
    (col) =>
      `    ${lowerFirst(base.name)}${pascalize(col)}Idx: index("${tableName}_${snake(col)}_idx").on(table.${col}),`,
  );
  entries.push(...uniqueIndexEntries(base, tableName));
  entries.push(
    ...extraIndexEntries({
      entity: base.name,
      tableName,
      declared: new Set(),
      manual: undefined,
      tenantReadsOf: tableReadsByTenant(base, ctx.aggregates) ? base : undefined,
      isColumn: (c) => c === "id" || seen.has(c),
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
function emitValueCollectionTable(
  vc: ValueCollectionIR,
  // The row this child table hangs off — the aggregate, or the entity part
  // when the `<VO>[]` field is declared on a part.  REQUIRED: the FK and its
  // index are both named after it, and `valueCollectionTableShape` in the
  // migration builder resolves the same owner (`partName ?? parentAgg.name`).
  // Deriving it from `vc.parentFk` instead would mean un-snaking a name.
  ownerName: string,
  ctx: BoundedContextIR,
  options: { schema?: string; prefix?: string } = {},
): string {
  const vo = findValueObjectInScope(ctx, vc.voName);
  const tableName = options.prefix ? `${options.prefix}${vc.childTable}` : vc.childTable;
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  const ownerTableConst = lowerFirst(plural(ownerName));
  const lines: string[] = [];
  lines.push(`export const ${vc.tableConst} = ${tableFactory}("${tableName}", {`);
  // `.references()` mirrors the migration's `FOREIGN KEY … REFERENCES …
  // ON DELETE CASCADE`, exactly as the containment-part table does.
  lines.push(
    `  parentId: ${drizzleIdColumn(vc.parentFk)}.notNull().references(() => ${ownerTableConst}.id, { onDelete: "cascade" }),`,
  );
  lines.push(`  ordinal: integer("ordinal").notNull(),`);
  for (const f of vo?.fields ?? []) {
    lines.push(...drizzleColumnLines(f, ctx).map((s) => `  ${s}`));
  }
  lines.push(`}, (table) => ({`);
  lines.push(`  ${vc.tableConst}Pk: primaryKey({ columns: [table.parentId, table.ordinal] }),`);
  // Index name keys off the REAL FK column (`vc.parentFk`, e.g. `order_id`),
  // matching `valueCollectionTableShape`'s `<child>_<parentFk>_idx` — the same
  // rule the part table above follows.  The literal `parent_id` this used to
  // emit names no column that exists, so the ORM and the migration could never
  // agree and `drizzle-kit` would try to create a second index.
  lines.push(
    `  ${vc.tableConst}${pascalize(snake(ownerName))}IdIdx: index("${tableName}_${vc.parentFk}_idx").on(table.parentId),`,
  );
  lines.push(`}));`);
  return lines.join("\n");
}

function emitTable(
  name: string,
  fields: FieldIR[],
  parentName: string | undefined,
  ctx: BoundedContextIR,
  indexedColumns: Set<string>,
  /** `table` is the row's table (`aggregateTableName` / `partTableName`). */
  options: {
    table: string;
    schema?: string;
    prefix?: string;
    uniqueOf?: AggregateIR;
    manual?: readonly ManualIndexIR[];
  },
): string {
  const baseTable = options.table;
  const tableName = options.prefix ? `${options.prefix}${baseTable}` : baseTable;
  const lines: string[] = [];
  // dataSource-driven schema routing: when the owning aggregate's
  // dataSource declares `schema: "tenant_a"`, the table goes through
  // the schema's `.table(...)` factory instead of the top-level
  // `pgTable(...)` — same shape on the database side, Drizzle
  // qualifies the SQL with the schema name.
  const tableFactory = options.schema ? `${schemaConstName(options.schema)}.table` : "pgTable";
  lines.push(`export const ${lowerFirst(plural(name))} = ${tableFactory}("${tableName}", {`);
  lines.push(`  id: ${drizzleIdColumn("id")}.primaryKey(),`);
  if (parentName) {
    // `.references()` mirrors the migration's `FOREIGN KEY … REFERENCES …
    // ON DELETE CASCADE` so the Drizzle schema's relational metadata matches
    // the DDL Loom emits.
    const parentTableConst = lowerFirst(plural(parentName));
    lines.push(
      `  parentId: ${drizzleIdColumn(`${snake(parentName)}_id`)}.notNull().references(() => ${parentTableConst}.id, { onDelete: "cascade" }),`,
    );
  }
  for (const f of fields) {
    lines.push(...drizzleColumnLines(f, ctx).map((s) => `  ${s}`));
  }
  // Co-located provenance: a `<field>_provenance` jsonb column holding the
  // current lineage for each provenanced field.  Typed (via `$type`) as
  // the ProvLineage shape so save/hydrate/toWire round-trip without casts.
  for (const f of fields) {
    if (!f.provenanced) continue;
    lines.push(
      `  ${tsProvSibling(f.name)}: jsonb("${snake(f.name)}_provenance").$type<import("${NODE_MODULES.provenance}").ProvLineage>(),`,
    );
  }
  // Index callback — Drizzle's pgTable accepts a second arg
  // `(table) => ({ idxName: index(...).on(table.col) })`.  We emit
  // an entry for parts' `parentId` (joined every read) plus every
  // root column referenced by a find.
  const indexEntries: string[] = [];
  if (parentName) {
    // Index name keys off the real FK column (`<parent>_id`), matching the
    // migration's `CREATE INDEX <table>_<parent>_id_idx`.
    const parentSnake = snake(parentName);
    indexEntries.push(
      `    ${lowerFirst(name)}${pascalize(parentSnake)}IdIdx: index("${tableName}_${parentSnake}_id_idx").on(table.parentId),`,
    );
  }
  for (const col of indexedColumns) {
    indexEntries.push(
      `    ${lowerFirst(name)}${pascalize(col)}Idx: index("${tableName}_${snake(col)}_idx").on(table.${col}),`,
    );
  }
  if (options.uniqueOf) indexEntries.push(...uniqueIndexEntries(options.uniqueOf, tableName));
  const declared = new Set<string>(
    indexEntries.map((e) => /(?:index|uniqueIndex)\("([^"]+)"\)/i.exec(e)?.[1] ?? ""),
  );
  indexEntries.push(
    ...extraIndexEntries({
      entity: name,
      tableName,
      declared,
      manual: options.manual,
      tenantReadsOf:
        options.uniqueOf && tableReadsByTenant(options.uniqueOf, ctx.aggregates)
          ? options.uniqueOf
          : undefined,
      isColumn: (c) =>
        c === "id" || fields.some((f) => f.name === c && !isRefCollectionType(f.type)),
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
  return (agg.uniqueKeys ?? []).map((uk) => {
    const fields = uniqueKeyFields(agg, uk);
    const cols = fields.map((c) => snake(c));
    const key = `${lowerFirst(agg.name)}${fields.map(pascalize).join("")}Uq`;
    const on = fields.map((c) => `table.${c}`).join(", ");
    const where = softDeletable ? ".where(sql`is_deleted = false`)" : "";
    return `    ${key}: uniqueIndex("${tableName}_${cols.join("_")}_uq").on(${on})${where},`;
  });
}

function drizzleColumnLines(f: FieldIR, ctx: BoundedContextIR): string[] {
  const t = f.type;
  const optional = f.optional || t.kind === "optional";
  const innerType = t.kind === "optional" ? t.inner : t;
  // Value-object fields inline as multiple columns named
  // `<prefix>_<vo_field>`, keyed `<prefix><VoField>`; this keeps queries on single columns and avoids
  // an additional join for simple flattenable VOs.
  if (innerType.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, innerType.name);
    if (vo) {
      const out: string[] = [];
      for (const voField of vo.fields) {
        out.push(
          ...drizzleColumnLinesForName(
            nestedKey(f.name, voField.name),
            voField.type,
            optional,
            ctx,
          ),
        );
      }
      return out;
    }
  }
  return drizzleColumnLinesForName(f.name, innerType, optional, ctx);
}

function drizzleColumnLinesForName(
  fieldName: string,
  t: TypeIR,
  optional: boolean,
  ctx: BoundedContextIR,
): string[] {
  const colName = snake(fieldName);
  const inner = t.kind === "optional" ? t.inner : t;
  const opt = optional || t.kind === "optional";
  const not = opt ? "" : ".notNull()";
  switch (inner.kind) {
    case "primitive":
      if (inner.name === "duration")
        // Expression-only: never a stored column.
        throw new Error("internal: 'duration' is expression-only and never reaches a column");
      if (inner.name === "AuditEntry")
        // A record that stands only as a queryHandler return, never a field.
        throw new Error("internal: 'AuditEntry' is never a stored column");
      if (inner.name === "bytes")
        // A request-record field only (`loom.bytes-position`).
        throw new Error("internal: 'bytes' is never a stored column");
      return [`${fieldName}: ${drizzleScalarColumn(inner.name, colName)}${not},`];
    case "id":
      return [`${fieldName}: ${drizzleIdColumn(colName)}${not},`];
    case "enum":
      return [`${fieldName}: text("${colName}", { enum: ${lowerFirst(inner.name)}Values })${not},`];
    case "valueobject": {
      const vo = findValueObjectInScope(ctx, inner.name);
      if (!vo) return [`${fieldName}: text("${colName}")${not},`];
      const out: string[] = [];
      for (const voField of vo.fields) {
        out.push(
          ...drizzleColumnLinesForName(nestedKey(fieldName, voField.name), voField.type, opt, ctx),
        );
      }
      return out;
    }
    case "entity":
      return [`${fieldName}: text("${colName}")${not},`];
    case "array":
      // Collections of references (`T id[]`) are persisted as a
      // many-to-many join table (emitted separately in renderSchema),
      // so they contribute no column on the owning table.
      if (inner.element.kind === "id") return [];
      // Scalar collections (`string[]`, `int[]`, enum[]) map to a native
      // Postgres array column: the element's own column builder with
      // `.array()` appended, which drizzle types as `Element[]`.
      if (inner.element.kind === "primitive" || inner.element.kind === "enum") {
        // Render the element's bare column builder (opt = true suppresses its
        // own `.notNull()`); the array field's own nullability is applied via
        // `not` after `.array()`, so an optional `T[]?` stays nullable and a
        // required `T[]` becomes `.array().notNull()`.
        const elemLines = drizzleColumnLinesForName(fieldName, inner.element, true, ctx);
        if (elemLines.length === 1) {
          const elemLine = elemLines[0]!;
          // `field: <builder>,` → `field: <builder>.array()<not>,`
          const builder = elemLine.slice(elemLine.indexOf(": ") + 2, elemLine.lastIndexOf(","));
          return [`${fieldName}: ${builder}.array()${not},`];
        }
      }
      // Collections of value objects (`<VO>[]`) are persisted as an id-less
      // child table (emitted separately in renderSchema via
      // `emitValueCollectionTable`), so they contribute no column here.
      if (inner.element.kind === "valueobject") return [];
      return [`${fieldName}: text("${colName}")${not}, // non-scalar arrays stored as text`];
    case "optional":
      return drizzleColumnLinesForName(fieldName, inner.inner, true, ctx);
    case "action":
    case "slot":
      throw new Error(
        "drizzleColumnLinesForName: 'slot' type is UI-only and should not reach the schema emitter.",
      );
    case "genericInstance":
      throw new Error(
        `drizzleColumnLinesForName: generic carrier '${inner.ctor}' is not emittable yet (P3b); IR-validate should have rejected it.`,
      );
    case "union":
    case "none":
      throw new Error(
        `drizzleColumnLinesForName: discriminated unions are not emittable yet (P4); IR-validate should have rejected '${inner.kind}'.`,
      );
  }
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
