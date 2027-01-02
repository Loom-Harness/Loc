import { diagMessage } from "../diagnostics/messages.js";
import { qIdent, renderDropForeignKey, renderPgType } from "../generator/sql-pg.js";
import { renderSqlScalarExpr } from "../generator/sql-pg-expr.js";
import { onlyFrozenHosted } from "../ir/enrich/builtin-hosting.js";
import { idColumn } from "../ir/enrich/codec.js";
import { foldTenancyFor } from "../ir/enrich/fold-tenancy.js";
import { timerOwner } from "../ir/enrich/hosting-facts.js";
import {
  aggregateTableName,
  associationTables,
  partTableName,
  projectionTableName,
  tableNameFor,
} from "../ir/enrich/storage-names.js";
import { backfillColumns, valueObjectMember } from "../ir/plan/backfill-columns.js";
import { crossContextForeignKeys } from "../ir/plan/cross-context-fk.js";
import { DELIVERY_COLUMNS, DELIVERY_KEY_INDEX } from "../ir/plan/delivery.js";
import {
  IDEMPOTENCY_COLUMNS,
  IDEMPOTENCY_PRIMARY_KEY,
  keepsIdempotencyStore,
  SEND_RESULT_COLUMNS,
  SEND_RESULT_PRIMARY_KEY,
} from "../ir/plan/effect-key.js";
import { type FileIndex, fileIndexes } from "../ir/plan/file-columns.js";
import { foldParts, foldTables } from "../ir/plan/fold-parts.js";
import { keepsHistory } from "../ir/plan/history-tables.js";
import {
  contextHasOutbox,
  contextReceivesDurable,
  eventLogTable,
  hasStateRow,
  inboxDedupes,
  keepsSendResults,
  workflowStreamType,
} from "../ir/plan/index.js";
import {
  chainKey,
  contextHosts,
  type MigrationChainUnit,
  migrationChains,
} from "../ir/plan/migration-chains.js";
import { CLAUSE_COLUMN, partKeys } from "../ir/plan/part-keys.js";
import type { PrincipalCopyRename } from "../ir/plan/principal-copy.js";
import { resolveProjectionFill } from "../ir/plan/projection-fill.js";
import { type FoldRowSeed, foldRowSeeds } from "../ir/plan/projection-fold.js";
import {
  keepsRateLimits,
  RATE_LIMIT_COLUMNS,
  RATE_LIMIT_PRIMARY_KEY,
} from "../ir/plan/rate-limit.js";
import { instanceKeyIndex, workflowInstanceRowScope } from "../ir/plan/route-scope.js";
import { contextRowSecurity } from "../ir/plan/row-security.js";
import {
  elementColumns,
  type ListPlace,
  lineageColumn,
  type StoredColumn,
  storedColumns,
} from "../ir/plan/stored-columns.js";
import {
  eventCompatibility,
  eventStreams,
  movedStoredEvents,
  orphanedStreams,
  recordedStoredEvents,
  storedEventShapes,
} from "../ir/plan/stored-events.js";
import {
  FROZEN_SYSTEM_TABLES,
  type SystemTables,
  systemTablesOfHost,
} from "../ir/plan/system-tables.js";
import { frozenTenantIndexes, tableReadsByTenant } from "../ir/plan/tenant-index.js";
import {
  contextTenantTables,
  eventLogTenantClass,
  sharedTableRequires,
} from "../ir/plan/tenant-tables.js";
import { uniqueKeyFields } from "../ir/plan/unique-key.js";
import { recordsUploads, UPLOAD_COLUMNS, UPLOAD_PRIMARY_KEY } from "../ir/plan/upload-records.js";
import type {
  AggregateIR,
  AssociationIR,
  BackfillIntentIR,
  DeclaredSystemIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedDeclaredSystemIR,
  EnrichedSubdomainIR,
  EnrichedSystemIR,
  EntityPartIR,
  EnumValueRenameIntentIR,
  ExprIR,
  FieldIR,
  ManualIndexIR,
  ProjectionFillIntentIR,
  ProjectionIR,
  RenameIntentIR,
  SavingShape,
  SqlStepIR,
  SubdomainIR,
  TableRenameIntentIR,
  TypeIR,
  WorkflowIR,
} from "../ir/types/loom-ir.js";
import { isMaterializedProjection } from "../ir/types/loom-ir.js";
import type {
  CheckKind,
  CheckShape,
  ColumnShape,
  ColumnType,
  FKShape,
  IndexShape,
  MigrationStep,
  MigrationsIR,
  SchemaSnapshot,
  StoredJsonShape,
  StoredTypeShape,
  TableShape,
} from "../ir/types/migrations-ir.js";
import {
  columnNamed,
  columnNamingInForce,
  columnNamingOf,
  columnOf,
  leafColumn,
  ownerKeyColumn,
  tenantColumnType,
  valueColumn,
  withColumnNaming,
} from "../ir/util/column-name.js";
import { contextDatabase, databasesOf } from "../ir/util/databases.js";
import { onStoringEntities } from "../ir/util/index-column.js";
import {
  isDiscriminatedTphBase,
  isTpcBase,
  isTpcConcrete,
  isTphBase,
  isTphConcrete,
  ownFieldsOf,
  ownUniqueKeysOf,
  rootBaseOf,
  tableOwnerName,
  tpcConcretesOf,
  tphConcretesOf,
  uniqueKeyIndex,
} from "../ir/util/inheritance.js";
import {
  MEMBERSHIP_ACTIVE_PREDICATE,
  MEMBERSHIP_ISSUED_COLUMN,
  MEMBERSHIP_REVOKED_COLUMN,
  MEMBERSHIP_REVOKING_STATUSES,
} from "../ir/util/membership-aggregate.js";
import { enumPool, findValueObjectInScope, type TypeScope } from "../ir/util/reachable-types.js";
import {
  bareValueName,
  spelledAsDeclared,
  uniqueValueName,
  withUniqueValues,
} from "../ir/util/renamed-declarations.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveResourceConfig,
  resolveResourceForAggregate,
} from "../ir/util/resolve-resource.js";
import { sqlLiteralColumnDefault, sqlRenderableExpr } from "../ir/util/sql-renderable-expr.js";
import { resolveTableStepTarget } from "../ir/util/table-step-target.js";
import { contextView, deployableView, refuseTenancyRead } from "../ir/util/tenancy-view.js";
import { tenantField } from "../ir/util/tenant-field.js";
import {
  isValueCollectionType,
  type ValueCollectionIR,
  valueCollectionsFor,
} from "../ir/util/value-collections.js";
import { factsFor } from "../platform/metadata.js";
import { servedByLiveTargets } from "../platform/reads-through-apis.js";
import {
  AUDIT_RECORD_COLUMNS,
  AUDIT_RECORD_INDEXES,
  AUDIT_RECORDS_PK,
  AUDIT_RECORDS_TABLE,
} from "../util/audit-records-table.js";
import { builtinIndexesOf, keepsRowsInRuntimeTable } from "../util/builtin-aggregates.js";
import { OUTBOX_PENDING_PREDICATE } from "../util/channels.js";
import {
  inLanguageOf,
  legacyWorkflowStateTableName,
  snake,
  undeclaredEraTableName,
  uniqueIndexName,
  upperFirst,
  workflowStateTableName,
} from "../util/naming.js";
import { ROW_VERSION_COLUMN } from "../util/row-version.js";
import { fieldTableName } from "../util/storage-names.js";
import { TENANT_COLUMN } from "../util/tenant-names.js";
import { callerCopyRenames } from "./caller-copy-renames.js";
import {
  type ClauseRename,
  clausesMadeSingle,
  containmentPlan,
  keepOnePart,
} from "./containment-migrations.js";
import {
  type PendingRename,
  pendingRenames,
  renamedColumn,
  renameKey,
  type UnmadeRename,
} from "./declared-renames.js";
import { systemForSchema } from "./deployable-view.js";
import {
  enumJsonPlaces,
  enumRenameKey,
  enumStoredBy,
  enumValueRenameUpdates,
  moduleStoresEnum,
} from "./enum-value-renames.js";
import type { SnapshotStore } from "./snapshot.js";
import { storedJsonChanges, storedJsonOf, withRenamedField } from "./stored-json.js";

// ---------------------------------------------------------------------------
// MigrationsIR builder + diff.
//
// `schemaFromModule` is the single source of truth for "what tables this
// module needs"; both the Phoenix refactor (was inline at
// `elixir/migrations-emit.ts`) and the new TS / .NET emitters
// read from it.  Backends never derive their own table list.
//
// `diffSchema` is a pure function from (prev, next) snapshots to an
// ordered op list.  Idempotent: same snapshot in ⇒ empty steps.
//
// `buildMigrations` wires the two together at system scope, one entry
// per migration chain (`src/ir/plan/migration-chains.ts`): each context's
// tables, and each deployable's runtime tables.
// ---------------------------------------------------------------------------

export function schemaFromModule(
  module: EnrichedSubdomainIR,
  /** Per-aggregate saving shape (D-DOCUMENT-AXIS).  Selects the table
   *  shape: `relational` (table-per-entity + join tables), `embedded`
   *  (queryable root row + one JSONB column per containment, no part
   *  tables), or `document` (the whole aggregate as one `(id, data,
   *  version)` blob).  Defaults to the aggregate-header value;
   *  `buildMigrations` passes a binding-aware resolver so a
   *  per-projection `resource shape:` override is honoured (the schema
   *  stays consistent with the EF/Drizzle/Ecto emitters, which resolve
   *  the same way via `effectiveSavingShape`). */
  shapeOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => SavingShape = (agg) =>
    effectiveSavingShape(agg),
  /** Per-aggregate Postgres schema — the owning context's schema, from
   *  `resolveResourceConfig` (`buildMigrations` passes a binding-aware
   *  resolver; mirrors `shapeOf`).  Defaults to `() => undefined` so
   *  callers (and the many `schemaFromModule(module)` unit tests) that
   *  have no system to resolve against keep the legacy unqualified
   *  output.  Every table an aggregate produces is stamped with its
   *  schema.  The OWNING CONTEXT is passed in (not looked up by aggregate
   *  name) so two same-named aggregates in different contexts
   *  (`Sales.Order` / `Billing.Order`) each resolve their OWN schema
   *  instead of both collapsing onto the first name-match (audit
   *  finding 16). */
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined = () =>
    undefined,
  /** Manual performance indexes for an aggregate — the `index: [...]` specs
   *  on its (context, state) storage binding (uniqueness-and-indexes.md §3.2).
   *  Each entry names its target entity + columns.  `buildMigrations` passes a
   *  binding-aware resolver; defaults to none so schema-only unit tests keep
   *  their legacy output.  Applied to the spec's explicitly-named entity table
   *  (aggregate root or contained part). */
  manualIndexesOf: (
    agg: EnrichedAggregateIR,
    ctx: EnrichedBoundedContextIR,
  ) => readonly ManualIndexIR[] = () => [],
  /** The owning context's Postgres schema — for context-owned tables that
   *  aren't tied to a single aggregate (a workflow's saga correlation-state /
   *  event-log table), so they land beside the context's aggregate tables
   *  instead of leaking to `public`.  `buildMigrations` passes
   *  `resolveContextSchema`; defaults to `() => undefined` so schema-only unit
   *  tests keep the legacy unqualified output.  Module/cross-context infra
   *  (outbox) is deliberately NOT stamped — it spans every context. */
  contextSchemaOf: (ctx: EnrichedBoundedContextIR) => string | undefined = () => undefined,
  /** Whether a context receives durable events on some deployable hosting
   *  it (`contextReceivesDurable`, which `buildMigrations` answers over the
   *  system).  The consumer inbox exists on the plan's answer
   *  (`inboxDedupes`).  Defaults to the context's own durable channels for
   *  schema-only unit tests. */
  receivesDurable: (ctx: EnrichedBoundedContextIR) => boolean = (ctx) =>
    contextReceivesDurable(ctx),
  /** Whether a timerSource with an `every:` cadence fires an event of one of
   *  this module's contexts — the module then owns the `_timer` claim
   *  table.  Timers are system-scope, so `buildMigrations` resolves this from
   *  the system; defaults to false for schema-only callers. */
  ownsIntervalTimer = false,
  /** Which tables to derive: the contexts' own (every table stamped with a
   *  context schema, the audit and provenance records included — what a
   *  context chain records), the runtime tables that carry no context schema
   *  (outbox, inbox, timer claims — what a deployable chain records), or
   *  both. */
  include: "all" | "context" | "runtime" = "all",
  /** Whether the deployable keeps the idempotency-key store
   *  (`keepsIdempotencyStore`): another deployable calls its api.  Resolved
   *  from the system by `buildMigrations`; false for schema-only callers. */
  keepsIdempotencyKeys = false,
  /** Whether a deployable hosting the context maps the outbox table
   *  (`contextHasOutbox`, answered over the system by `buildMigrations`).
   *  Defaults to the context's own durable channels for schema-only unit
   *  tests. */
  hasOutbox: (ctx: EnrichedBoundedContextIR) => boolean = (ctx) => contextHasOutbox(ctx),
  /** Where the runtime tables live (`systemTablesOf` of the deployable whose
   *  chain records them).  Defaults to the frozen spelling for schema-only
   *  callers. */
  systemTables: SystemTables = FROZEN_SYSTEM_TABLES,
  /** The other-context tables a context's references carry a foreign key to
   *  (`crossContextForeignKeys`): target table name → its schema.
   *  `buildMigrations` answers it from the plan; schema-only callers have none. */
  crossContextRefs: (ctx: EnrichedBoundedContextIR) => ReadonlyMap<string, string> = () =>
    new Map(),
  /** Whether a workflow body the deployable hosts sends to another of its
   *  databases (`keepsSendResults`): its chain then keeps `_send_result`. */
  keepsSendResultTable = false,
  /** Whether the chain's deployable counts `rateLimited` calls
   *  (`keepsRateLimits`): its chain then keeps `_rate_limit`. */
  keepsRateLimitTable = false,
  /** Whether the deployable records its uploads (`recordsUploads`). */
  keepsUploadTable = false,
  /** The indexes behind the lookup of a file's holders in a context's tables
   *  (`fileIndexes`), answered over the system by `buildMigrations`;
   *  schema-only callers have none. */
  fileIndexesOf: (ctx: EnrichedBoundedContextIR) => readonly FileIndex[] = () => [],
  /** Whether a context's lineage names its row; schema-only callers have a live one. */
  provenanceTarget: (ctx: EnrichedBoundedContextIR) => ProvenanceTarget = () => "required",
): SchemaSnapshot {
  const tables: TableShape[] = [];
  const withContext = include !== "runtime";
  const withRuntime = include !== "context";
  const aggPairs = collectAggregatePairs(module);
  const pool = aggPairs.map((p) => p.agg);
  // Owning context per aggregate INSTANCE (identity, not name) so the
  // shape / schema resolvers target the right binding for same-named
  // aggregates in sibling contexts.
  const ctxByAgg = new Map<EnrichedAggregateIR, EnrichedBoundedContextIR>();
  for (const { agg, ctx } of aggPairs) ctxByAgg.set(agg, ctx);
  const ctxFor = (agg: EnrichedAggregateIR): EnrichedBoundedContextIR => ctxByAgg.get(agg)!;
  // Enum member lists, for the `enumValues` CHECKs (see `enumChecksForFields`).
  // Keyed by name, resolved through `enumPool`: migrations are derived per
  // MODULE, but a type declared in one context is legal to reference from
  // another, also from one in a different SUBDOMAIN, which `module.contexts`
  // does not hold.  A missed enum loses its CHECK constraint silently.
  const enumLookup: EnumLookup = new Map(
    module.contexts.flatMap((c) => enumPool(c).map((e) => [e.name, e.values] as const)),
  );
  // Produce the table(s) for one aggregate.  Returns an array so the
  // caller can stamp the schema uniformly — every table an aggregate
  // contributes lives in the same (context) schema.
  const tablesForOneAggregate = (agg: EnrichedAggregateIR): TableShape[] => {
    // An abstract base that is NOT a TPH base owns no table — a TPC
    // (`ownTable`) base emits nothing here (each concrete is standalone);
    // mirrors the schema emitter (emit/schema.ts).  The TPH base falls through
    // to `tphTableForAggregate` below.
    if (agg.isAbstract && !isTphBase(agg, pool)) return [];
    const types = ctxFor(agg);
    // TPH (aggregate-inheritance.md, sharedTable): the hierarchy is one
    // shared table named for the abstract base.  A TPH concrete shares it
    // (emits no table); the base emits the shared table (base columns + every
    // concrete's own columns made nullable + the `kind` discriminator) so the
    // runtime DDL matches the Drizzle schema (emit/schema.ts `emitTphTable`).
    if (isTphConcrete(agg, pool)) {
      // A TPH concrete emits no table of its own, but its contained parts
      // still need their tables — FK'd to the SHARED base table (Pattern 4),
      // mirroring emit/schema.ts.  `tableOwnerName` resolves the concrete to
      // its base; the part's `parentId` holds the shared-table row id.
      const owner = tableOwnerName(agg, pool);
      // Its `X id[]` reference collections need their join tables too — the
      // owner FK points at the shared base table, whose row id the concrete's
      // id IS (every backend's TPH repository writes the base row id there).
      // Its value-object array fields (`lines: Line[]`) keep their id-less
      // child tables, FK'd to the shared base table for the same reason.
      return [
        ...agg.parts.map((part) => tableForPart(part, agg, module.name, types, enumLookup, owner)),
        ...agg.associations.map((assoc) => tableForAssociation(assoc, module.name, pool)),
        ...valueCollectionsFor(agg).map((vc) =>
          valueCollectionTableShape(vc, agg, module.name, types, enumLookup, undefined, owner),
        ),
        ...agg.parts.flatMap((part) =>
          valueCollectionsFor(part).map((vc) =>
            valueCollectionTableShape(vc, agg, module.name, types, enumLookup, part.name),
          ),
        ),
      ];
    }
    if (isTphBase(agg, pool)) {
      return [tphTableForAggregate(agg, pool, module.name, types, enumLookup)];
    }
    // Event-sourced (`persistedAs: eventLog`): no per-aggregate table — its
    // stream lives in the single per-context `<ctx>_events` log, emitted once in
    // the per-context pass below (event-log-architecture.md).  State is folded
    // from that stream (filtered by `stream_type`) at load time.
    if (agg.persistedAs === "eventLog") {
      return [];
    }
    const shape = shapeOf(agg, ctxFor(agg));
    if (shape === "document") {
      return [
        withLineageColumns(
          agg,
          documentTableForAggregate(agg, aggregateTableName(agg, pool), module.name),
        ),
      ];
    }
    if (shape === "embedded") {
      return [
        withLineageColumns(
          agg,
          embeddedTableForAggregate(
            agg,
            aggregateTableName(agg, pool),
            module.name,
            types,
            enumLookup,
          ),
        ),
      ];
    }
    const out: TableShape[] = [
      withLineageColumns(agg, tableForAggregate(agg, module.name, types, enumLookup)),
    ];
    for (const part of agg.parts) {
      out.push(tableForPart(part, agg, module.name, types, enumLookup));
    }
    // Reference-collection fields (`Target id[]`) persist via a join
    // table rather than a column on the owner row — enrichment derives
    // one `AssociationIR` per such field, and the schema picks them up
    // here.  `tableForAggregate` / `tableForPart` skip the column at
    // emission time (see `storedColumns`).
    for (const assoc of agg.associations) {
      out.push(tableForAssociation(assoc, module.name, pool));
    }
    // Value-object array fields (`charges: Money[]`) persist as an id-less
    // child table (flattened VO columns + parent FK + ordinal).  Relational
    // backends create it; Phoenix skips it (it stores the array inline as a
    // `{:array, :map}` column on the parent).
    for (const vc of valueCollectionsFor(agg)) {
      out.push(valueCollectionTableShape(vc, agg, module.name, types, enumLookup));
    }
    for (const part of agg.parts) {
      for (const vc of valueCollectionsFor(part)) {
        out.push(valueCollectionTableShape(vc, agg, module.name, types, enumLookup, part.name));
      }
    }
    return out;
  };

  const storedJson: StoredJsonShape[] = [];
  for (const agg of withContext ? pool : []) {
    const produced = withRowTenant(
      withTenantIndex(agg, tablesForOneAggregate(agg), pool),
      ctxFor(agg),
    );
    const schema = schemaOf(agg, ctxFor(agg));
    if (schema !== undefined) {
      for (const t of produced) t.schema = schema;
    }
    // Reshape-detection stamp (M-T2.4): mark the aggregate ROOT table with its
    // saving shape / inheritance strategy so a later generation's diff can tell
    // a full-table reshape (relational→document, TPH↔TPC) from ordinary column
    // churn.  Stamped on the root only; parts / joins / saga / event-log carry
    // no stamp.
    const savingShape = shapeOf(agg, ctxFor(agg));
    stampReshapeMetadata(agg, produced, pool, savingShape, ctxFor(agg));
    const root = produced.find((t) => t.name === aggregateTableName(agg, pool));
    if (root && agg.persistedAs !== "eventLog" && savingShape !== "relational") {
      storedJson.push(...storedJsonOf(agg, ctxFor(agg), root, savingShape));
    }
    // Manual performance indexes (`resource index: [...]`): place each index
    // on its EXPLICITLY-named entity's table (an aggregate root or a contained
    // part).  A spec whose entity isn't one of this aggregate's tables belongs
    // to a sibling aggregate — skipped here, applied on its own iteration.
    applyManualIndexes(
      produced,
      [
        ...onStoringEntities(manualIndexesOf(agg, ctxFor(agg)), ctxFor(agg).aggregates),
        ...builtinIndexesOf(agg),
      ],
      pool,
    );
    tables.push(...produced);
  }
  keyOwnersByTenant(tables);
  // Persisted workflow-correlation state tables (workflow-and-applier.md A2-S2):
  // one per correlation-bearing workflow, keyed by its correlation field with
  // the saga state fields as columns.  Emitted in the (unqualified) public
  // schema, matching the plain `pgTable(...)` the Drizzle schema emitter uses
  // for these, so the runtime DDL and the ORM mapping line up.
  for (const ctx of withContext ? module.contexts : []) {
    // The workflow's saga tables are context-owned (a workflow belongs to a
    // context), so they live in that context's schema — beside its aggregate
    // tables — not in `public`, where two contexts each with a `Tracker`
    // workflow would collide on `tracker_events`.
    const ctxSchema = contextSchemaOf(ctx);
    // The single per-context event log (event-log-architecture.md): one
    // `<ctx>_events` table when the context has ANY event-sourced stream — a
    // `persistedAs: eventLog` aggregate or an `eventSourced` workflow.  Every
    // such stream shares it, discriminated by `stream_type`.
    const hasEventStream =
      ctx.aggregates.some((a) => a.persistedAs === "eventLog") ||
      ctx.workflows.some((w) => w.eventSourced);
    if (hasEventStream) {
      const t = eventLogTableForStream(snake(ctx.name), module.name, eventLogTenantColumn(ctx));
      if (ctxSchema !== undefined) t.schema = ctxSchema;
      tables.push(t);
    }
    for (const wf of ctx.workflows) {
      // An `eventSourced` workflow's stream lives in the shared `<ctx>_events`
      // log emitted above (folded on load, filtered by `stream_type`) — no
      // per-workflow table.  A plain correlation-bearing workflow keeps its
      // mutable state table.
      if (hasStateRow(wf)) {
        const t = workflowStateTableShape(wf, module.name, ctx);
        if (ctxSchema !== undefined) t.schema = ctxSchema;
        tables.push(t);
      }
    }
    // Projection read models (projection.md): each folds foreign events into a
    // context-owned state table, keyed by its correlation column — the same
    // shape a plain correlation-bearing workflow persists.  Query-time
    // projections (read-path-architecture.md rev.13) are a LIVE read (source
    // find + join bulk-loads) with no folded read-model table, so they own no
    // physical table on any backend.
    for (const proj of foldTables(ctx.projections)) {
      const t = projectionTableShape(proj, module.name, ctx);
      if (ctxSchema !== undefined) t.schema = ctxSchema;
      tables.push(t);
    }
  }
  // Command audit (audit-and-logging.md) and provenance history
  // (provenance.md): each context with an audited target, or a `provenanced`
  // field, keeps its own append-only `audit_records` / `provenance_records`
  // table in its own schema, recorded in its context chain — so the context's
  // history moves with it when the context moves to another deployable.  A row
  // goes to the table of the TARGET aggregate's context.  Two contexts bound to
  // one schema share the table.
  //
  // Which contexts keep one is `keepsHistory` (`src/ir/plan/history-tables.ts`),
  // the answer every backend's writers address the tables by.
  const historyTables = new Set<string>();
  const pushHistory = (t: TableShape): void => {
    const key = `${t.schema ?? ""}.${t.name}`;
    if (historyTables.has(key)) return;
    historyTables.add(key);
    tables.push(t);
  };
  for (const ctx of withContext ? module.contexts : []) {
    const ctxSchema = contextSchemaOf(ctx);
    if (keepsHistory(ctx, "audit")) {
      const t = auditTableShape(module.name);
      if (ctxSchema !== undefined) t.schema = ctxSchema;
      pushHistory(t);
    }
    if (keepsHistory(ctx, "provenance")) {
      const t = provenanceTableShape(module.name, provenanceTarget(ctx));
      if (ctxSchema !== undefined) t.schema = ctxSchema;
      pushHistory(t);
    }
  }
  // Transactional outbox (docs/channels.md): one shared table
  // when any context's channel asks for durability (`retention: log | work`).
  // The dispatcher records durable events here; the relay drains rows in
  // insert order (the serial id) through the in-process dispatcher.
  const runtimeContexts = withRuntime ? module.contexts : [];
  if (runtimeContexts.some((c) => hasOutbox(c))) {
    tables.push(outboxTableShape(module.name, systemTables));
  }
  // Consumer inbox (D-CONSUMER-INBOX): one shared table when some consumer
  // of the module claims a durably delivered event, on the plan's answer.
  // Machinery, like the outbox, so it takes no context schema.
  if (runtimeContexts.some((c) => inboxDedupes(c, receivesDurable(c)))) {
    tables.push(inboxTableShape(module.name, systemTables));
  }
  // The idempotency-key store (`src/ir/plan/effect-key.ts`): a deployable
  // another deployable calls replays the first answer to a repeated key.
  // Machinery: no context schema.
  if (withRuntime && keepsIdempotencyKeys)
    tables.push(idempotencyKeyTableShape(module.name, systemTables));
  // The results of sends to another database of the deployable
  // (`src/ir/plan/effect-key.ts`): the deployable chain goes in every
  // database, so each target database has the table.  Machinery: no context
  // schema.
  if (withRuntime && keepsSendResultTable)
    tables.push(sendResultTableShape(module.name, systemTables));
  if (withRuntime && keepsRateLimitTable)
    tables.push(rateLimitTableShape(module.name, systemTables));
  // The uploads of a deployable with file routes
  // (`src/ir/plan/upload-records.ts`).  Machinery: no context schema.
  if (withRuntime && keepsUploadTable) tables.push(uploadTableShape(module.name, systemTables));
  // `every:` timer single-fire (decision D-TIMER-SINGLE-FIRE): one claim row
  // per timer, advanced once per period by whichever replica claims it first.
  // Machinery, not domain — no context schema.
  if (withRuntime && ownsIntervalTimer)
    tables.push(timerClaimTableShape(module.name, systemTables));
  // An `X id` into another context is a foreign key only where the plan says
  // so (`crossContextForeignKeys`: the producer's tables share the writer's
  // database); the SQL renderer qualifies every other FK with the
  // referencing table's schema, so a target elsewhere would not resolve.
  // The column and its index stay either way (id-only linkage).
  const bySchemaAndName = new Set(tables.map((t) => `${t.schema ?? ""}.${t.name}`));
  const crossBySchema = new Map<string, ReadonlyMap<string, string>>();
  for (const ctx of module.contexts)
    crossBySchema.set(contextSchemaOf(ctx) ?? "", crossContextRefs(ctx));
  const schemaOfContext = new Map(
    module.contexts.map((c) => [c.name, contextSchemaOf(c)] as const),
  );
  for (const t of tables) {
    const cross = crossBySchema.get(t.schema ?? "");
    t.foreignKeys = t.foreignKeys.flatMap(({ refContext, ...fk }: FKShape & RefContext) => {
      const inSchema =
        refContext === undefined || (schemaOfContext.get(refContext) ?? "") === (t.schema ?? "");
      if (inSchema && bySchemaAndName.has(`${t.schema ?? ""}.${fk.refTable}`)) return [fk];
      const refSchema = cross?.get(`${refContext}.${fk.refTable}`);
      return refSchema === undefined ? [] : [{ ...fk, refSchema }];
    });
  }
  for (const ctx of withContext ? module.contexts : []) {
    for (const f of fileIndexesOf(ctx)) {
      const t = tables.find((x) => x.name === f.table && x.schema === f.schema);
      if (!t)
        throw new Error(`internal: no table '${f.table}' holds the file column '${f.column}'`);
      t.indexes.push({
        name: `${t.name}_${f.column}_file_idx`,
        table: t.name,
        columns: [f.column],
        unique: false,
        ...(f.events
          ? { predicate: `"type" IN (${f.events.map((e) => `'${e}'`).join(", ")})` }
          : {}),
        using: "gin",
      });
    }
  }
  for (const t of tables) t.indexes = withoutIndexesImpliedByUnique(t.indexes);
  if (withContext) stampDeclarations(module, tables);
  // The snapshot stays alphabetical (a stable, diff-friendly record);
  // `diffSchema` reorders the emitted `createTable` steps by FK
  // dependency so the SQL applies cleanly.
  tables.sort((a, b) => a.name.localeCompare(b.name));
  return {
    schemaVersion: 1,
    tables: tables.map((t) => withEnumMembers(t, enumLookup)),
    ...(storedJson.length > 0 ? { storedJson } : {}),
  };
}

/** Record on each table the declaration it is named after. */
function stampDeclarations(module: EnrichedSubdomainIR, tables: TableShape[]): void {
  const named = new Map<string, string>();
  for (const ctx of module.contexts) {
    for (const agg of ctx.aggregates) {
      if (!isTphConcrete(agg, ctx.aggregates)) named.set(tableNameFor(agg.name), agg.name);
      for (const part of agg.parts) named.set(partTableName(part), part.name);
    }
    for (const wf of ctx.workflows) {
      if (hasStateRow(wf)) named.set(workflowStateTableName(wf.name), wf.name);
    }
    for (const proj of foldTables(ctx.projections)) named.set(projectionTableName(proj), proj.name);
  }
  for (const t of tables) {
    const declaration = named.get(t.name);
    if (declaration !== undefined && !t.valueCollection) t.declaration = declaration;
  }
}

/** `renames` as the recorded columns are spelled, and the renames no step
 *  declares because the field kept its name.
 *
 *  A field's column says whether it refers to another row (`cust: Cust id` is
 *  `cust_id`, `cust: string` is `cust`; `column-name.ts`).  So a field that
 *  becomes a reference, or stops being one, moves to another column, and so does
 *  every reference of a context that changes to or from a frozen backend.  The
 *  data stays: the old column is renamed, and the diff compares it with the new
 *  one as with any other.  `prev` already carries the tables' new names. */
function withReferenceRenames(
  renames: readonly TableColumnRename[],
  prev: SchemaSnapshot,
  next: SchemaSnapshot,
): TableColumnRename[] {
  const recorded = new Map(prev.tables.map((t) => [qkey(t.schema, t.name), t]));
  const out: TableColumnRename[] = [];
  const handled = new Set<TableColumnRename>();
  for (const t of next.tables) {
    const old = recorded.get(qkey(t.schema, t.name));
    if (!old) continue;
    const had = new Map(old.columns.map((c) => [c.name, c]));
    const has = new Map(t.columns.map((c) => [c.name, c]));
    /** The recorded column the current model no longer has, under the other
     *  spelling of `column`. */
    const gone = (column: string): ColumnShape | undefined => {
      const other = /._id$/.test(column) ? column.slice(0, -"_id".length) : `${column}_id`;
      return has.has(other) ? undefined : had.get(other);
    };
    const taken = new Set<string>();
    for (const r of renames) {
      if (r.table !== t.name || r.schema !== t.schema) continue;
      handled.add(r);
      // The step names fields, and the old one's type is not in the model.
      const was = had.has(r.from) || had.has(r.to) ? undefined : gone(r.from);
      out.push(was ? { ...r, from: was.name } : r);
      taken.add(was?.name ?? r.from).add(r.to);
    }
    const refers = (table: TableShape, c: ColumnShape, beside: ColumnShape): boolean =>
      table.foreignKeys.some((fk) => fk.column === c.name) ||
      // An `unchecked` reference has no key: only its type tells.
      (c.type.kind === idColumnType().kind && beside.type.kind !== idColumnType().kind);
    for (const c of t.columns) {
      const was = had.has(c.name) || taken.has(c.name) ? undefined : gone(c.name);
      if (!was || taken.has(was.name)) continue;
      const reference = c.name.length > was.name.length ? refers(t, c, was) : refers(old, was, c);
      if (reference) out.push({ table: t.name, schema: t.schema, from: was.name, to: c.name });
    }
  }
  return [...out, ...renames.filter((r) => !handled.has(r))];
}

/** A declaration that keeps its name but changes plural keeps its rows: the
 *  table the baseline records for it is renamed to the one it has now. */
function respelledTableRenames(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
): ResolvedTableRename[] {
  if (!baseline) return [];
  const held = new Set(baseline.tables.map((t) => qkey(t.schema, t.name)));
  const live = new Set(next.tables.map((t) => qkey(t.schema, t.name)));
  return next.tables.flatMap((t) => {
    if (t.declaration === undefined || held.has(qkey(t.schema, t.name))) return [];
    const was = baseline.tables.find(
      (b) =>
        b.declaration === t.declaration &&
        b.schema === t.schema &&
        !live.has(qkey(b.schema, b.name)),
    );
    return was ? [{ from: was.name, to: t.name, schema: t.schema }] : [];
  });
}

/** Append the co-located provenance lineage columns to an aggregate's ROOT
 *  table: one nullable `<field>_provenance` jsonb per `provenanced` root field,
 *  holding the lineage of the field's current value (provenance.md).  Root
 *  fields only, because that is what every backend's ORM maps: operations (the
 *  write sites) live on the root.  They are ordinary columns, versioned, diffed
 *  and recorded in the chain, so marking a field `provenanced` on a live system
 *  adds its column in a NEW generation.
 *
 *  Each carries `lineageOf`, which makes the add-column diff render
 *  `ADD COLUMN IF NOT EXISTS`: a database deployed while these columns were
 *  still a hand-emitted per-backend migration already holds them, and the
 *  generation that first records them in the chain must apply there too. */
function withLineageColumns(agg: AggregateIR, table: TableShape): TableShape {
  for (const f of agg.fields) {
    const lineage = lineageColumn(f);
    if (!lineage) continue;
    table.columns.push({
      name: lineage.column,
      type: lineage.columnType,
      nullable: lineage.nullable,
      lineageOf: f.name,
    });
  }
  return table;
}

/** Drop a plain index a unique index already provides (D13).  A `unique (p)`
 *  on an FK column `p` used to sit beside the derived FK index on the same
 *  column (`r2s_p_uq` + `r2s_p_idx`) — two B-trees over one key, the plain one
 *  pure write overhead.  An unconditional unique index on EXACTLY the same
 *  ordered column list serves every lookup the plain one would, so the plain
 *  one goes.  Kept when either side is partial (a soft-delete `WHERE` unique
 *  covers only live rows) or the plain one carries an operator class (a
 *  `text_pattern_ops` prefix index answers `LIKE` the default opclass can't).
 *  On an existing project the delta is a plain `DROP INDEX` — not a
 *  destructive step. */
/** Stamp every enum-storing column with its enum's member list (see
 *  `ColumnShape.enumMembers`). */
function withEnumMembers(t: TableShape, enumLookup: EnumLookup): TableShape {
  if (!t.columns.some((c) => c.enumOf !== undefined)) return t;
  return {
    ...t,
    columns: t.columns.map((c) => {
      const members = c.enumOf !== undefined ? enumLookup.get(c.enumOf) : undefined;
      return members ? { ...c, enumMembers: [...members] } : c;
    }),
  };
}

function withoutIndexesImpliedByUnique(indexes: IndexShape[]): IndexShape[] {
  const key = (i: IndexShape): string => JSON.stringify([i.columns, i.using ?? null]);
  const uniqueKeys = new Set(indexes.filter((i) => i.unique && !i.predicate).map(key));
  if (uniqueKeys.size === 0) return indexes;
  return indexes.filter((i) => i.unique || !!i.predicate || !uniqueKeys.has(key(i)));
}

/** Persisted workflow-correlation state table (mirrors `tableForAggregate`):
 *  PK is the workflow's single id-shaped correlation field, the remaining
 *  state fields are saga columns mapped the same way an aggregate's fields are.
 *  Saga `X id` references are stored as plain columns without a foreign key —
 *  the workflow row is a standalone routing record, not a child of those
 *  aggregates, so it must not constrain their delete order. */
/** The transactional-outbox table (docs/channels.md) — one per
 *  module whose contexts carry any durable channel (`retention: log | work`).
 *  Fixed shape; the relay drains undispatched rows ordered by `occurred_at`. */
function outboxTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.outbox,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    columns: [
      { name: "id", type: { kind: "uuid" }, nullable: false, default: "gen_random_uuid()" },
      { name: "occurred_at", type: { kind: "datetime" }, nullable: false, default: "now()" },
      { name: "type", type: { kind: "text" }, nullable: false },
      { name: "payload", type: { kind: "json" }, nullable: false },
      { name: "dispatched_at", type: { kind: "datetime" }, nullable: true },
      { name: "attempts", type: { kind: "int" }, nullable: false, default: "0" },
      // Set by the relay when a row exhausts its attempts: a dead-lettered row
      // leaves the poll and is never purged, until an operator replays it.
      { name: "dead_at", type: { kind: "datetime" }, nullable: true },
      // The delivery columns (`src/ir/plan/delivery.ts`): each nullable or
      // defaulted, so an existing `_outbox` reaches this shape by added
      // columns alone.
      ...DELIVERY_COLUMNS.map((c) => ({
        ...(c.name === TENANT_COLUMN
          ? outboxTenantColumn(t)
          : { name: c.name, type: { kind: c.type } as ColumnType }),
        nullable: c.nullable,
      })),
    ],
    primaryKey: ["id"],
    foreignKeys: [],
    // The relay polls `WHERE <OUTBOX_PENDING_PREDICATE> ORDER BY occurred_at`;
    // dispatched rows linger until the retention purge and dead rows forever,
    // so index only the pending ones — the scan stays proportional to the
    // backlog, not the table.
    indexes: [
      {
        name: t.index.outboxPending,
        table: t.name.outbox,
        columns: ["occurred_at"],
        unique: false,
        predicate: OUTBOX_PENDING_PREDICATE,
      },
      {
        name: t.index.outboxKey,
        table: t.name.outbox,
        columns: [...DELIVERY_KEY_INDEX.columns],
        unique: false,
        predicate: DELIVERY_KEY_INDEX.predicate,
      },
    ],
  };
}

/** The outbox's tenant column: a frozen backend keeps the `tenant` text its relay
 *  spells. */
function outboxTenantColumn(t: SystemTables): Pick<ColumnShape, "name" | "type"> {
  return t === FROZEN_SYSTEM_TABLES
    ? { name: "tenant", type: { kind: "text" } }
    : { name: TENANT_COLUMN, type: idColumnType() };
}

/** The results of sends to another database: one row per effect key
 *  (`SEND_RESULT_COLUMNS`). */
function sendResultTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.sendResult,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    columns: SEND_RESULT_COLUMNS.map((c) => ({
      name: c.name,
      type: { kind: c.type } as ColumnType,
      nullable: c.nullable,
      ...(c.default === undefined ? {} : { default: c.default }),
    })),
    primaryKey: [...SEND_RESULT_PRIMARY_KEY],
    foreignKeys: [],
    indexes: [],
  };
}

/** The `rateLimited` counters: one row per (bucket, key, window). */
function rateLimitTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.rateLimit,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    columns: RATE_LIMIT_COLUMNS.map((c) => ({
      name: c.name,
      type: { kind: c.type } as ColumnType,
      nullable: c.nullable,
    })),
    primaryKey: [...RATE_LIMIT_PRIMARY_KEY],
    foreignKeys: [],
    indexes: [],
  };
}

/** The recorded uploads: one row per stored file (`UPLOAD_COLUMNS`). */
function uploadTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.upload,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    columns: UPLOAD_COLUMNS.map((c) => ({
      name: c.name,
      type: { kind: c.type } as ColumnType,
      nullable: c.nullable,
      ...(c.default === undefined ? {} : { default: c.default }),
    })),
    primaryKey: [...UPLOAD_PRIMARY_KEY],
    foreignKeys: [],
    indexes: [],
  };
}

/** The idempotency-key store: one row per `(scope, key)` (`IDEMPOTENCY_COLUMNS`). */
function idempotencyKeyTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.idempotencyKey,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    // A frozen backend's store has no tenant column: nothing there writes one.
    columns: IDEMPOTENCY_COLUMNS.filter(
      (c) => c.name !== TENANT_COLUMN || t !== FROZEN_SYSTEM_TABLES,
    ).map((c) => ({
      name: c.name,
      type: { kind: c.type } as ColumnType,
      nullable: c.nullable,
      ...(c.default === undefined ? {} : { default: c.default }),
    })),
    primaryKey: [...IDEMPOTENCY_PRIMARY_KEY],
    foreignKeys: [],
    indexes: [],
  };
}

/** The consumer inbox table — one row per `(consumer, event_id)` a consumer
 *  applied, written in the consumer's own transaction.  The inbox purge
 *  deletes rows older than the outbox retention window, the same window a
 *  redelivery can arrive in. */
function inboxTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.inbox,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    columns: [
      { name: "consumer", type: { kind: "text" }, nullable: false },
      { name: "event_id", type: { kind: "text" }, nullable: false },
      { name: "received_at", type: { kind: "datetime" }, nullable: false, default: "now()" },
    ],
    primaryKey: ["consumer", "event_id"],
    foreignKeys: [],
    indexes: [],
  };
}

/** The `every:` timer claim table — one row per timer, holding the last period it
 *  fired in.  Every
 *  backend's tick claims a period with `timerClaimSql` (`util/timer.ts`); the
 *  row needs no index beyond its primary key. */
function timerClaimTableShape(ownerModule: string, t: SystemTables): TableShape {
  return {
    name: t.name.timer,
    ...(t.schema === undefined ? {} : { schema: t.schema }),
    ownerModule,
    columns: [
      { name: "timer", type: { kind: "text" }, nullable: false },
      { name: "last_period", type: { kind: "bigint" }, nullable: false },
      { name: "fired_at", type: { kind: "datetime" }, nullable: false },
    ],
    primaryKey: ["timer"],
    foreignKeys: [],
    indexes: [],
  };
}

/** The command-audit table (audit-and-logging.md) — one per context that
 *  declares an `audited` command action, in the context's schema.  Append-only: one row per
 *  SUCCESSFUL public command, carrying who/what/when plus the before+after wire
 *  snapshots, written inside the same transaction as the aggregate save.
 *
 *  Column-for-column the shape the five backends had each hand-written, so
 *  moving it here is schema-identical for the four that emitted DDL and is a
 *  fix for Hono, which emitted none.  Indexed on `(target_type, target_id)` —
 *  the per-entity history read — and on `correlation_id` for tracing one
 *  command across aggregates. */
function auditTableShape(ownerModule: string): TableShape {
  // Derived from the SHARED descriptor (`util/audit-records-table.ts`), NOT
  // transcribed here.  Deriving only this DDL leaves each per-backend writer
  // with its own copy — they drift on `before` / `after` nullability, and the
  // descriptor is the single source both sides must read.
  return {
    name: AUDIT_RECORDS_TABLE,
    ownerModule,
    columns: AUDIT_RECORD_COLUMNS.map((c) => ({
      name: c.column,
      type: c.column === TENANT_COLUMN ? tenantColumnType() : ({ kind: c.type } as ColumnType),
      nullable: c.nullable,
    })),
    primaryKey: [AUDIT_RECORDS_PK],
    foreignKeys: [],
    indexes: AUDIT_RECORD_INDEXES.map((i) => ({
      name: i.name,
      table: AUDIT_RECORDS_TABLE,
      columns: [...i.columns],
      unique: false,
    })),
  };
}

/** Whether a lineage names its row: the frozen backends' writers do not, so a table
 *  they share with a live one admits none, and one they have alone has no column. */
type ProvenanceTarget = "required" | "nullable" | "absent";

/** The provenance history table (provenance.md) — one per context that
 *  declares a `provenanced` field, in the context's schema.  Append-only: one row per provenanced write
 *  site, carrying the rule-snapshot id, the resolved inputs and the computed
 *  value, inserted inside the same transaction as the aggregate save.  The
 *  CURRENT lineage is also stored co-located on the aggregate row's
 *  `<field>_provenance` jsonb column, derived per aggregate by
 *  `withLineageColumns`.
 *
 *  Column-for-column the shape the six hand-written copies carried (Drizzle
 *  schema + late `.sql`, .NET EF migration + the second Dapper copy, Java
 *  Flyway, Python `.sql`, Elixir Ecto), so this is schema-identical for all of
 *  them bar one drift it closes: the .NET EF migration created only the
 *  `(target_type, field)` index and silently omitted the `correlation_id` one
 *  its five siblings emit — the index that makes "show me every lineage row
 *  from one request" not a sequential scan. */
function provenanceTableShape(ownerModule: string, target: ProvenanceTarget): TableShape {
  return {
    name: "provenance_records",
    ownerModule,
    columns: [
      { name: "trace_id", type: { kind: "text" }, nullable: false },
      // The rule-snapshot id is a compile-time literal baked into the write
      // site, so it is never absent; `inputs` is always at least an empty
      // array.  Both stay NOT NULL — checked against the writers, not
      // transcribed: `computed_value` and the four request-context ids are the
      // only columns any backend's flush can leave null.
      { name: "snapshot_id", type: { kind: "text" }, nullable: false },
      { name: "target_type", type: { kind: "text" }, nullable: false },
      // The id of the written row, as `audit_records.target_id` spells it.
      ...(target === "absent"
        ? []
        : [
            {
              name: "target_id",
              type: { kind: "text" } as ColumnType,
              nullable: target === "nullable",
            },
          ]),
      { name: "field", type: { kind: "text" }, nullable: false },
      { name: "inputs", type: { kind: "json" }, nullable: false },
      { name: "computed_value", type: { kind: "json" }, nullable: true },
      { name: "at", type: { kind: "datetime" }, nullable: false },
      { name: "correlation_id", type: { kind: "text" }, nullable: true },
      { name: "scope_id", type: { kind: "text" }, nullable: true },
      { name: "actor_id", type: { kind: "text" }, nullable: true },
      { name: "parent_id", type: { kind: "text" }, nullable: true },
      // The tenant that owns the written row, null for a row no tenant owns.  The
      // frozen backends' writers leave it null (a listed difference).
      { name: TENANT_COLUMN, type: tenantColumnType(), nullable: true },
    ],
    primaryKey: ["trace_id"],
    foreignKeys: [],
    indexes: [
      {
        name: "provenance_records_target_idx",
        table: "provenance_records",
        columns:
          target === "absent" ? ["target_type", "field"] : ["target_type", "target_id", "field"],
        unique: false,
      },
      {
        name: "provenance_records_correlation_idx",
        table: "provenance_records",
        columns: ["correlation_id"],
        unique: false,
      },
    ],
  };
}

function workflowStateTableShape(
  wf: WorkflowIR,
  ownerModule: string,
  types: TypeScope,
): TableShape {
  const tableName = workflowStateTableName(wf.name);
  const corr = wf.correlationField as string;
  const columns: ColumnShape[] = [];
  for (const f of wf.stateFields ?? []) {
    if (f.name === corr) {
      columns.push({ name: columnOf(f), type: idColumnType(), nullable: false });
      continue;
    }
    for (const mapped of columnsForField(f, types, "state", wf.name)) columns.push(mapped.column);
  }
  // The instance's tenant leads its key.  An instance no tenant started has none,
  // so the key is a unique index: a primary key takes no null.
  const key = columnNamed(wf.stateFields ?? [], corr);
  const scope = workflowInstanceRowScope(wf);
  if (!scope) {
    return {
      name: tableName,
      ownerModule,
      columns,
      primaryKey: [key],
      foreignKeys: [],
      indexes: [],
    };
  }
  columns.push({
    name: scope.column,
    type: tenantColumnType(),
    nullable: true,
    requiredOfStored: `${quoteIdent(scope.column)} IS NOT NULL`,
  });
  return {
    name: tableName,
    ownerModule,
    columns,
    primaryKey: [],
    rekeyable: true,
    foreignKeys: [],
    indexes: [
      {
        name: instanceKeyIndex(tableName),
        table: tableName,
        columns: [scope.column, key],
        unique: true,
        nullsNotDistinct: true,
      },
    ],
  };
}

/** Projection read-model table (projection.md) — mirrors
 *  `workflowStateTableShape`: PK is the projection's `key:` correlation
 *  column, the remaining state fields are read-model columns.  No FK to the
 *  aggregates whose events it folds (a derived row is standalone).  No
 *  idempotent marker in v1 (in-process, at-most-once). */
function projectionTableShape(
  proj: ProjectionIR,
  ownerModule: string,
  types: TypeScope,
): TableShape {
  const tableName = projectionTableName(proj);
  const corr = proj.correlationField as string;
  const columns: ColumnShape[] = [];
  for (const f of proj.stateFields) {
    if (f.name === corr) {
      columns.push({ name: columnOf(f), type: idColumnType(), nullable: false });
      continue;
    }
    // Non-key columns are NULLABLE: a fold upserts only the fields an event
    // carries, so a row is partial until every contributing event arrives
    // (a projection is derived + eventually consistent — the fold must not
    // require all columns on the first event for a key).
    for (const mapped of columnsForField({ ...f, optional: true }, types, "state", proj.name)) {
      columns.push(mapped.column);
    }
  }
  // A tenant-scoped fold (`fold-tenancy.ts`) stamps each row with the event's
  // tenant and keys it by `(tenant_id, <key>)`: two tenants folding the same
  // business key get two rows.  `tenant_id` leads the key so the floor read
  // (`tenant_id = <claim>`) rides the primary-key index.
  const tenancy = foldTenancyFor(proj);
  if (tenancy) {
    for (const m of tenancy.metadata)
      columns.push({ name: m.column, type: tenantColumnType(), nullable: false });
  }
  const tenantKey = tenancy?.metadata.map((m) => m.column) ?? [];
  return {
    name: tableName,
    ownerModule,
    columns,
    primaryKey: [...tenantKey, columnNamed(proj.stateFields, corr)],
    foreignKeys: [],
    indexes: [],
  };
}

/** Order tables so an FK target is always created before the table that
 *  references it — otherwise the inline `REFERENCES` in `CREATE TABLE`
 *  hits a relation that doesn't exist yet and the migration aborts (a
 *  child part like `pipelines` sorts alphabetically before its parent
 *  `projects`).  Deterministic Kahn's sort with an alphabetical
 *  tiebreak.  An FK cycle (two aggregates that refer to each other) has no
 *  such order: it opens at its first table by name, and
 *  `closeForeignKeyCycles` moves the key that then points forward.  Only FKs whose target is also in this set
 *  constrain the order; references to already-existing tables (a prior
 *  migration, or another module) are treated as satisfied. */
/** Schema-qualified table key.  Two tables named `orders` in different
 *  Postgres schemas (`sales.orders` / `billing.orders`) are distinct
 *  relations, so the diff must key by (schema, name) — keying by bare name
 *  collapses them and produces the wrong delta (audit finding 16/17). */
function qkey(schema: string | undefined, name: string): string {
  return `${schema ?? ""}\0${name}`;
}

function orderTablesByFkDependency(tables: TableShape[]): TableShape[] {
  const present = new Set(tables.map((t) => qkey(t.schema, t.name)));
  const deps = new Map<string, Set<string>>();
  for (const t of tables) {
    const self = qkey(t.schema, t.name);
    const s = new Set<string>();
    // FK targets resolve within the referencing table's own schema (see
    // `renderFkConstraint` in sql-pg.ts — the reference is qualified with
    // the table's schema).
    for (const fk of t.foreignKeys) {
      const dep = qkey(t.schema, fk.refTable);
      if (dep !== self && present.has(dep)) s.add(dep);
    }
    deps.set(self, s);
  }
  const remaining = [...tables].sort((a, b) => a.name.localeCompare(b.name));
  const emitted = new Set<string>();
  const order: TableShape[] = [];
  while (remaining.length > 0) {
    let idx = remaining.findIndex((t) =>
      [...deps.get(qkey(t.schema, t.name))!].every((d) => emitted.has(d)),
    );
    // Only a cycle and the tables waiting on it are left: open the cycle at its
    // first table, so the ones waiting on it still follow their targets.
    if (idx === -1) {
      idx = remaining.findIndex((t) => {
        const self = qkey(t.schema, t.name);
        const seen = new Set<string>();
        const stack = [...deps.get(self)!];
        for (let k = stack.pop(); k !== undefined; k = stack.pop()) {
          if (k === self) return true;
          if (emitted.has(k) || seen.has(k)) continue;
          seen.add(k);
          stack.push(...deps.get(k)!);
        }
        return false;
      });
    }
    const [t] = remaining.splice(idx, 1);
    order.push(t);
    emitted.add(qkey(t.schema, t.name));
  }
  return order;
}

/** Move a new table's foreign key into a table created AFTER it (two aggregates
 *  that refer to each other) out of its `CREATE TABLE`, to an `addForeignKey`
 *  behind the last create.  No order lets both keys be inline.  The tables are
 *  created by this same generation, so the key meets no stored row. */
function closeForeignKeyCycles(steps: readonly MigrationStep[]): MigrationStep[] {
  const pending = new Set(
    steps.flatMap((s) => (s.op === "createTable" ? [qkey(s.table.schema, s.table.name)] : [])),
  );
  const closing: MigrationStep[] = [];
  const out = steps.map((s): MigrationStep => {
    if (s.op !== "createTable") return s;
    const { table } = s;
    pending.delete(qkey(table.schema, table.name));
    const isLater = (fk: FKShape) => pending.has(qkey(fk.refSchema ?? table.schema, fk.refTable));
    const later = table.foreignKeys.filter(isLater);
    if (later.length === 0) return s;
    for (const fk of later) {
      closing.push({ op: "addForeignKey", table: table.name, schema: table.schema, fk });
    }
    return {
      ...s,
      table: { ...table, foreignKeys: table.foreignKeys.filter((fk) => !isLater(fk)) },
    };
  });
  if (closing.length === 0) return out;
  const end = out.map((s) => s.op).lastIndexOf("createTable") + 1;
  return [...out.slice(0, end), ...closing, ...out.slice(end)];
}

/** Embedded-children aggregate (`shape: embedded`): the root stays a
 *  normal queryable row — `id` plus its scalar / `X id` columns and the leaf
 *  columns of its value objects, exactly like the relational root — but each
 *  containment folds into a single JSONB column (the contained parts
 *  serialised inline), reference collections fold into a JSONB id-array
 *  column and a value-object list into one `jsonb[]` column.  No part tables, no
 *  join tables.  This is the shape EF owned-types `.ToJson()`, Drizzle
 *  jsonb columns, and Phoenix embedded schemas all map to natively — one
 *  physical layout shared across every backend. */
function embeddedTableForAggregate(
  agg: AggregateIR,
  tableName: string,
  ownerModule: string,
  types: TypeScope,
  enumLookup: EnumLookup,
): TableShape {
  const columns: ColumnShape[] = [{ name: "id", type: idColumnType(), nullable: false }];
  const foreignKeys: FKShape[] = [];
  const indexes: IndexShape[] = [];
  for (const f of agg.fields) {
    // The shape has no child tables, so a list stays on the row.
    for (const mapped of columnsForField(f, types, "row", agg.name)) {
      columns.push(mapped.column);
      if (!mapped.fkRefTable) continue;
      foreignKeys.push({
        column: mapped.column.name,
        refTable: mapped.fkRefTable,
        ...refContextOf(mapped),
        onDelete: "restrict",
      });
      indexes.push({
        name: `${tableName}_${mapped.column.name}_idx`,
        table: tableName,
        columns: [mapped.column.name],
        unique: false,
      });
    }
  }
  for (const c of agg.contains) {
    // Nullable: an empty `embeds_many` on Ecto inserts
    // NULL (an empty embed is "no change", so it isn't written), which Ecto then
    // loads back as `[]` — so the column must tolerate NULL.
    columns.push({ name: valueColumn(c.name), type: { kind: "json" }, nullable: true });
  }
  // The root row carries the capability columns exactly as the relational
  // root does — `versioned`'s `DEFAULT 1` included.
  stampCapabilityColumns(agg, columns);
  return {
    name: tableName,
    ownerModule,
    columns,
    primaryKey: ["id"],
    foreignKeys,
    indexes,
    checks: finalizeChecks(
      [
        ...checksForFields(tableName, agg.fields, types),
        ...enumChecksForFields(tableName, agg.fields, types, enumLookup),
      ],
      columns,
    ),
  };
}

/** Document-shaped aggregate (`shape: document`): the whole aggregate
 *  tree is one JSON document, so the table is the canonical document
 *  triple — `id` (PK), the row's `tenant_id` on tenant data, `data` (the serialised tree, JSONB), and `row_version`
 *  (the `versioned` optimistic-concurrency counter, `ROW_VERSION_COLUMN`; invariant §2.2#1 —
 *  the document is written and concurrency-checked as one unit).  No part
 *  or join tables: contained parts live inside `data`, and cross-aggregate
 *  `X id` / `X id[]` references stay references but ride inside `data` as
 *  id strings / arrays. */
function documentTableForAggregate(
  agg: AggregateIR,
  tableName: string,
  ownerModule: string,
): TableShape {
  const tenant = columnNamingInForce() === "field-name" ? undefined : tenantField(agg);
  return {
    name: tableName,
    ownerModule,
    columns: [
      { name: "id", type: idColumnType(), nullable: false },
      // The row's tenant stands beside the document, where SQL compares it; a
      // frozen backend keeps it inside.
      ...(tenant ? [{ name: columnOf(tenant), type: idColumnType(), nullable: false }] : []),
      { name: "data", type: { kind: "json" }, nullable: false },
      // Seeded at 1 like every other table's counter, so an insert path that
      // omits it (a raw seed row) does not violate NOT NULL.
      { name: ROW_VERSION_COLUMN, type: { kind: "int" }, nullable: false, default: "1" },
    ],
    primaryKey: ["id"],
    foreignKeys: [],
    indexes: [],
  };
}

/** The tenant column of `ctx`'s event log, when a stream in it has a tenant.
 *  Nullable where the log also holds streams that belong to none.  A frozen
 *  backend's column stays nullable text. */
function eventLogTenantColumn(ctx: EnrichedBoundedContextIR): ColumnShape | undefined {
  const cls = eventLogTenantClass(ctx, { tenancy: undefined });
  if (cls === "none") return undefined;
  const live = columnNamingInForce() !== "field-name";
  const scoped = ctx.workflows
    .filter((w) => w.eventSourced && workflowInstanceRowScope(w))
    .map((w) => `'${workflowStreamType(w)}'`);
  return {
    name: TENANT_COLUMN,
    type: tenantColumnType(),
    nullable: !live || cls === "mixed",
    ...(live && scoped.length > 0
      ? {
          requiredOfStored: `${quoteIdent(TENANT_COLUMN)} IS NOT NULL OR "stream_type" NOT IN (${scoped.join(", ")})`,
        }
      : {}),
  };
}

/** The single per-context append-only event log `<ctx>_events`
 *  (event-log-architecture.md) — the shared event-sourcing store, one table per
 *  bounded context, holding every `persistedAs: eventLog` aggregate stream AND
 *  every `eventSourced` workflow stream in that context.  `stream_type`
 *  discriminates the owner (aggregate/workflow name); `stream_id` is the
 *  aggregate id or workflow correlation key; a row is keyed `(stream_type,
 *  stream_id, version)` with `version` its gap-free per-stream position (the
 *  optimistic-concurrency control).  `seq` is a context-global monotonic cursor
 *  (Marten's `mt_events` scoped to a context) that a projection replay reads in
 *  order — DB-assigned, carried inert until the rebuild reader lands.  `type`
 *  discriminates the event for the fold; `data` is the JSON payload.  A log
 *  holding a `tenantOwned` stream also carries the stream tenant metadata
 *  column `tenant_id` (`stream-tenancy.ts`). */
function eventLogTableForStream(
  snakeCtxName: string,
  ownerModule: string,
  tenant: ColumnShape | undefined,
): TableShape {
  const tableName = eventLogTable(snakeCtxName);
  return {
    name: tableName,
    ownerModule,
    columns: [
      { name: "seq", type: { kind: "bigserial" }, nullable: false },
      { name: "stream_type", type: { kind: "text" }, nullable: false },
      { name: "stream_id", type: { kind: "text" }, nullable: false },
      { name: "version", type: { kind: "int" }, nullable: false },
      { name: "type", type: { kind: "text" }, nullable: false },
      { name: "data", type: { kind: "json" }, nullable: false },
      { name: "occurred_at", type: { kind: "datetime" }, nullable: false, default: "now()" },
      ...(tenant ? [tenant] : []),
    ],
    primaryKey: ["stream_type", "stream_id", "version"],
    foreignKeys: [],
    // Unique cursor index — the replay reader scans `WHERE seq > $ckpt ORDER BY
    // seq`; `bigserial` already guarantees uniqueness, the index makes the scan
    // range-friendly.
    indexes: [{ name: `${tableName}_seq_key`, table: tableName, columns: ["seq"], unique: true }],
  };
}

/** Match prev/next tables by schema-qualified key, with a graceful fallback
 *  for OLD snapshots whose tables were written before schema-qualification:
 *  a prev table with no `schema` matches a single same-bare-name next table,
 *  so such a baseline reads as "same table, now qualified" instead of
 *  drop+recreate. */
interface TableMatch {
  pairs: [TableShape, TableShape][];
  dropped: TableShape[];
  created: TableShape[];
}

function matchTables(prev: readonly TableShape[], next: readonly TableShape[]): TableMatch {
  const nextByQ = new Map<string, TableShape>();
  for (const t of next) nextByQ.set(qkey(t.schema, t.name), t);
  const consumed = new Set<TableShape>();
  const pairs: [TableShape, TableShape][] = [];
  const dropped: TableShape[] = [];
  for (const p of prev) {
    let m = nextByQ.get(qkey(p.schema, p.name));
    if (m && consumed.has(m)) m = undefined;
    if (!m && p.schema === undefined) {
      const candidates = next.filter((t) => t.name === p.name && !consumed.has(t));
      if (candidates.length === 1) m = candidates[0];
    }
    if (m) {
      consumed.add(m);
      pairs.push([p, m]);
    } else {
      dropped.push(p);
    }
  }
  const created = next.filter((t) => !consumed.has(t));
  return { pairs, dropped, created };
}

interface DiffBuckets {
  dropIndex: MigrationStep[];
  dropCheck: MigrationStep[];
  dropColumn: MigrationStep[];
  rename: MigrationStep[];
  addColumn: MigrationStep[];
  alter: MigrationStep[];
  renameIndex: MigrationStep[];
  addIndex: MigrationStep[];
  dropForeignKey: MigrationStep[];
  addForeignKey: MigrationStep[];
  addCheck: MigrationStep[];
}

/** Drop the primary key of a surviving instance table that gains its tenant: a
 *  unique index holds the new key. */
function rekeyTableSteps(prev: TableShape, next: TableShape): MigrationStep[] {
  if (!next.rekeyable || prev.primaryKey.length === 0) return [];
  const table = qualifiedSql(next.schema, next.name);
  return [
    {
      op: "sqlExec",
      sql: `ALTER TABLE ${table} DROP CONSTRAINT ${quoteIdent(`${prev.name}_pkey`)};`,
    },
  ];
}

export function diffSchema(
  prev: SchemaSnapshot | null,
  next: SchemaSnapshot,
  renames: readonly TableColumnRename[] = [],
  tableRenames: readonly ResolvedTableRename[] = [],
): MigrationStep[] {
  // Table/aggregate renames (M-T2.1): rewrite a COPY of the baseline so a
  // renamed table carries its NEW name BEFORE `matchTables` runs — the renamed
  // relation then pairs with its new self instead of dropping + recreating.
  // Guarded on the old relation existing (and the new name being free) so a
  // ledger block that's already been baked into the snapshot, or a rename of a
  // same-generation add, is a no-op.  The actual `renameTable` DDL is emitted
  // separately (`tableRenameSteps`) and runs FIRST: every other step the diff
  // derives for a renamed table addresses it by its NEW name.
  const tableRenameSteps: MigrationStep[] = [];
  if (prev && tableRenames.length > 0) {
    const prevKeys = new Set(prev.tables.map((t) => qkey(t.schema, t.name)));
    const applied = new Map<string, ResolvedTableRename>(); // old qkey → rename
    for (const tr of tableRenames) {
      const fromSchema = tr.fromSchema === undefined ? tr.schema : (tr.fromSchema ?? undefined);
      const fromKey = qkey(fromSchema, tr.from);
      const toKey = qkey(tr.schema, tr.to);
      // Old relation must exist; new name must be free (no collision); each old
      // relation renamed at most once.
      if (!prevKeys.has(fromKey) || prevKeys.has(toKey) || applied.has(fromKey)) continue;
      applied.set(fromKey, tr);
      tableRenameSteps.push({
        op: "renameTable",
        from: tr.from,
        to: tr.to,
        schema: tr.schema,
        ...(fromSchema !== tr.schema ? { fromSchema: fromSchema ?? null } : {}),
      });
    }
    if (applied.size > 0) {
      prev = {
        ...prev,
        tables: prev.tables.map((t) => {
          // A key into a renamed table follows it: Postgres keeps it valid.
          const foreignKeys = t.foreignKeys.map((fk) => {
            const target = applied.get(qkey(fk.refSchema ?? t.schema, fk.refTable));
            return target ? { ...fk, refTable: target.to } : fk;
          });
          const tr = applied.get(qkey(t.schema, t.name));
          if (!tr) return { ...t, foreignKeys };
          const { schema: _old, ...others } = t;
          const rest = { ...others, foreignKeys };
          return tr.schema === undefined
            ? { ...rest, name: tr.to }
            : { ...rest, name: tr.to, schema: tr.schema };
        }),
      };
    }
  }

  // Index the flat rename list by the same schema-qualified key the table
  // match uses, so a rename is looked up against the exact relation it targets.
  const renamesByTable = new Map<string, TableColumnRename[]>();
  for (const r of prev ? withReferenceRenames(renames, prev, next) : renames) {
    const key = qkey(r.schema, r.table);
    (renamesByTable.get(key) ?? renamesByTable.set(key, []).get(key)!).push(r);
  }
  const { pairs, dropped, created } = prev
    ? matchTables(prev.tables, next.tables)
    : {
        pairs: [] as [TableShape, TableShape][],
        dropped: [] as TableShape[],
        created: next.tables,
      };

  const buckets: DiffBuckets = {
    dropIndex: [],
    dropCheck: [],
    dropColumn: [],
    rename: [],
    addColumn: [],
    alter: [],
    renameIndex: [],
    addIndex: [],
    dropForeignKey: [],
    addForeignKey: [],
    addCheck: [],
  };
  for (const [p, n] of pairs) {
    diffTable(p, n, buckets, renamesByTable.get(qkey(n.schema, n.name)) ?? []);
  }
  const rekeySteps = pairs.flatMap(([p, n]) => rekeyTableSteps(p, n));

  // Drops in reverse-topological (child-first) order so a parent table is
  // never dropped while a child still FK-references it (audit finding 18).
  const dropTableSteps = orderTablesByFkDependency(dropped)
    .reverse()
    .map((t): MigrationStep => ({ op: "dropTable", name: t.name, schema: t.schema }));
  // Creates in topological (parent-first) order so an inline `REFERENCES`
  // never hits a relation that doesn't exist yet.
  const createTableSteps = orderTablesByFkDependency(created).map(
    (t): MigrationStep => ({ op: "createTable", table: t }),
  );

  // A created table names its indexes inline, so an index a renamed table took
  // along gives up its old name first when the new table uses it.
  const createdIndexes = new Set(
    created.flatMap((t) => t.indexes.map((i) => qkey(t.schema, i.name))),
  );
  const freesName = (s: MigrationStep): boolean =>
    s.op === "renameIndex" && createdIndexes.has(qkey(s.schema, s.from));

  // FK-safe global order:
  //   rename tables → drop indexes/columns (unblocks table drops) → drop
  //   tables (child-first) → create tables (parent-first) → rename columns
  //   (before adds/alters so a renamed column exists under its new name for a
  //   subsequent type alter) → add columns (targets now exist) → alter columns
  //   → add indexes.
  // Table renames lead because `diffTable` pairs a renamed table with its new
  // self, so the CHECK / column / index drops it emits name the NEW relation —
  // run ahead of the rename they fail with `relation "<new>" does not exist`.
  // Leading is safe: a rename only applies when its new name is free in the
  // baseline, so it never collides with a table this generation drops, and a
  // new table can then inline-reference the renamed relation under its new
  // name (Postgres keeps FK constraints valid across the rename).
  // Checks bracket the column work: a CHECK is dropped FIRST (before the
  // columns it constrains can be dropped or renamed out from under it — a
  // Postgres constraint keeps its columns alive) and added LAST (after every
  // column it names exists under its final name).
  return [
    ...tableRenameSteps,
    ...buckets.dropIndex,
    ...buckets.dropForeignKey,
    ...buckets.dropCheck,
    ...buckets.dropColumn,
    ...dropTableSteps,
    ...buckets.renameIndex.filter(freesName),
    ...createTableSteps,
    ...buckets.rename,
    ...buckets.addColumn,
    ...buckets.alter,
    ...rekeySteps,
    ...buckets.renameIndex.filter((s) => !freesName(s)),
    ...buckets.addIndex,
    ...buckets.addForeignKey,
    ...buckets.addCheck,
  ];
}

/** Expand a rename of a value-object FIELD into the renames of its leaf
 *  columns.  A value-object field is stored as one column per leaf
 *  (`home_street`, `home_city`, all `voGroup: "home"`), so `Person.home ->
 *  residence` names no column on either side; read as a plain column rename it
 *  would match nothing and the field would fall through to drop + add.  When
 *  `from` is a value-object group of the baseline and `to` one of the next
 *  shape, each next leaf `residence_<path>` is renamed from `home_<path>` — the
 *  same leaf path under the old prefix.  A leaf with no old counterpart (the
 *  value object also grew a field) stays an add, one with no new counterpart a
 *  drop.  A rename that already names a leaf column (`Person.homeStreet ->
 *  residenceStreet`) passes through unchanged, as does every non-group rename.
 *  The json-column backends (Ecto, Dapper) collapse the leaf renames back into
 *  one rename of the group's column (`collapseVoSteps`). */
function expandValueObjectRenames(
  renames: readonly TableColumnRename[],
  prevColumns: readonly ColumnShape[],
  nextColumns: readonly ColumnShape[],
): TableColumnRename[] {
  const prevNames = new Set(prevColumns.map((c) => c.name));
  return renames.flatMap((r): TableColumnRename[] => {
    if (prevNames.has(r.from)) return [r];
    if (!prevColumns.some((c) => c.voGroup === r.from)) return [r];
    const leaves = nextColumns.filter((c) => c.voGroup === r.to);
    if (leaves.length === 0) return [r];
    return leaves.flatMap((leaf): TableColumnRename[] => {
      const from = `${r.from}${leaf.name.slice(r.to.length)}`;
      return prevColumns.some((c) => c.name === from && c.voGroup === r.from)
        ? [{ ...r, from, to: leaf.name }]
        : [];
    });
  });
}

/** True for a column the migration DIFF may act on.
 *
 *  Excludes the parent-table stand-in column a value-object *array* field
 *  contributes (`charges: Money[]` → `charges`, tagged `valueArrayChildTable`).
 *  That column is a carrier for the child-table name inside `TableShape`, not a
 *  column any backend actually creates: `renderCreateTable` (sql-pg.ts) and the
 *  Ecto initial/inline renderers all skip it, because the elements live in the
 *  id-less `<agg>_<field>` child table emitted beside the parent.  Since no
 *  CREATE TABLE ever lays it down, no ALTER may add, drop or alter it either.
 *  See `diffTable` for the failure this guards (M-T2.15 / #2864 D1). */
function isDiffableColumn(c: ColumnShape): boolean {
  return c.valueArrayChildTable === undefined;
}

/** Fail the migration on a stored row that does not meet `condition`: a check
 *  constraint reads every row as it is added, and goes again. */
function storedRowsMeet(t: TableShape, column: string, condition: string): MigrationStep[] {
  const table = qualifiedSql(t.schema, t.name);
  const name = quoteIdent(`${t.name}_${column}_known`);
  return [
    { op: "sqlExec", sql: `ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${condition});` },
    { op: "sqlExec", sql: `ALTER TABLE ${table} DROP CONSTRAINT ${name};` },
  ];
}

function diffTable(
  prev: TableShape,
  next: TableShape,
  buckets: DiffBuckets,
  renames: readonly TableColumnRename[] = [],
): void {
  // ALTER/DROP steps target the table's CURRENT schema (where it now lives).
  const schema = next.schema;
  // A value-object array's parent stand-in column (tagged `valueArrayChildTable`)
  // is not a real column on ANY backend: the elements live in the id-less child
  // table this same generation emits, so every renderer already skips it when it
  // lays the table down (`renderCreateTable` in sql-pg.ts; the Ecto initial and
  // inline paths in elixir/migrations-emit.ts).  It must therefore be invisible
  // to the DIFF as well.  Left visible, adding a `LineVO[]` field to an aggregate
  // already in the baseline emitted `ADD COLUMN lines JSONB[]` + `SET NOT NULL`
  // *alongside* the correct child table — a column no ORM maps and nothing ever
  // writes, so every later INSERT failed the NOT NULL constraint permanently (and
  // on a populated table the `SET NOT NULL` failed outright).  Removing such a
  // field was broken symmetrically: a `DROP COLUMN` for a column that was never
  // created.  Filtering both sides HERE — rather than withholding the column from
  // `TableShape` — is what keeps an already-stored baseline that carries the
  // stand-in column diffing cleanly against a freshly derived schema.
  // M-T2.15 / #2864 D1.
  const prevColumns = prev.columns.filter(isDiffableColumn);
  const nextColumns = next.columns.filter(isDiffableColumn);
  const prevCols = new Map<string, ColumnShape>();
  for (const c of prevColumns) prevCols.set(c.name, c);
  const nextCols = new Map<string, ColumnShape>();
  for (const c of nextColumns) nextCols.set(c.name, c);

  // Explicit renames (M-T2.1) — resolved BEFORE the drop/add passes so a
  // renamed column is a `renameColumn` (+ a follow-on type/nullable alter when
  // it also changed) rather than the data-losing drop+add the one-drop-one-add
  // heuristic can't collapse for two-at-once or rename+type-change.  A baseline
  // column that is a rename source and whose (chain-resolved) target is a
  // genuine new column becomes the rename; both ends are then excluded from the
  // drop/add loops.
  const renamedPrev = new Set<string>();
  const renamedNext = new Set<string>();
  // Effective per-table column renames (old column → its final new name, after
  // any chain resolution) — used below to map a dropped index's columns onto an
  // added index's when the two are the SAME index whose derived name shifted.
  const colRenameMap = new Map<string, string>();
  if (renames.length > 0) {
    const edge = new Map<string, string>();
    const kept = new Set<string>();
    for (const r of expandValueObjectRenames(renames, prevColumns, nextColumns)) {
      edge.set(r.from, r.to);
      if (r.kept) kept.add(r.from);
    }
    // A column whose name the model still declares moves only by a step resolved
    // as `kept`; the name then belongs to a new column.  Those go first, and one
    // whose target another still has to vacate goes after it, so each target is
    // free by the time a column takes it.
    const free = (name: string): boolean => !prevCols.has(name) || renamedPrev.has(name);
    const byTarget = prevColumns.filter((c) => nextCols.has(c.name) && kept.has(c.name));
    const inOrder: ColumnShape[] = [];
    while (byTarget.length > 0) {
      const waiting = new Set(byTarget.map((c) => c.name));
      const at = byTarget.findIndex((c) => !waiting.has(edge.get(c.name)!));
      if (at === -1) break; // names traded in a circle: no order frees one
      inOrder.push(...byTarget.splice(at, 1));
    }
    for (const c of [...inOrder, ...prevColumns.filter((p) => !nextCols.has(p.name))]) {
      if (!edge.has(c.name)) continue; // not renamed
      // Follow the rename chain (qty → quantity → amount) to the first hop
      // that is a real column of `next` — the actual target after any
      // intermediate renames the user stacked before regenerating.
      let cur = c.name;
      const seen = new Set<string>([cur]);
      let target: string | undefined;
      while (edge.has(cur)) {
        const nx = edge.get(cur)!;
        if (seen.has(nx)) break; // cycle guard
        seen.add(nx);
        cur = nx;
        if (nextCols.has(cur)) {
          target = cur;
          break;
        }
      }
      // Target must be a genuine ADD (in next, free of a stored column, unclaimed).
      if (!target || renamedNext.has(target) || !free(target)) continue;
      const nextCol = nextCols.get(target)!;
      buckets.rename.push({
        op: "renameColumn",
        table: next.name,
        schema,
        from: c.name,
        to: target,
        type: nextCol.type,
      });
      // A rename that also changed nullability / type carries the follow-on
      // ALTER, keyed to the NEW column name (the rename already ran).
      if (c.nullable !== nextCol.nullable) {
        buckets.rename.push({
          op: "alterColumnNullable",
          table: next.name,
          schema,
          name: target,
          type: nextCol.type,
          nullable: nextCol.nullable,
        });
      }
      if (!columnTypeEqual(c.type, nextCol.type)) {
        buckets.rename.push({
          op: "alterColumnType",
          table: next.name,
          schema,
          name: target,
          from: c.type,
          to: nextCol.type,
          ...wrapsIntoList(c.type, nextCol.type),
        });
      }
      if (c.default !== nextCol.default) {
        buckets.rename.push({
          op: "alterColumnDefault",
          table: next.name,
          schema,
          name: target,
          from: c.default,
          to: nextCol.default,
        });
      }
      renamedPrev.add(c.name);
      renamedNext.add(target);
      colRenameMap.set(c.name, target);
    }
  }

  // A name a rename vacated and `next` still declares is a NEW column: from
  // here on the old column is not one of this table's.
  const vacated = [...renamedPrev].filter((name) => nextCols.has(name) && !renamedNext.has(name));
  const persists = (name: string): boolean => prevCols.has(name) && !renamedPrev.has(name);
  // Postgres carries an index and a CHECK along with the column they name, so
  // one that keeps its name for the new column is built again.
  const followedOldColumn = (sql: string | undefined): boolean =>
    sql !== undefined && vacated.some((name) => new RegExp(`\\b${name}\\b`).test(sql));

  // Drops — iterate prev order so the op stream reads source-faithful.
  for (const c of prevColumns) {
    if (!nextCols.has(c.name) && !renamedPrev.has(c.name)) {
      buckets.dropColumn.push({ op: "dropColumn", table: next.name, schema, name: c.name });
    }
  }
  // Adds — iterate next order; attach FK if present.
  for (const c of nextColumns) {
    if (!persists(c.name) && !renamedNext.has(c.name)) {
      const fk = next.foreignKeys.find((f) => f.column === c.name);
      buckets.addColumn.push(
        fk
          ? { op: "addColumn", table: next.name, schema, column: c, fk }
          : c.lineageOf !== undefined
            ? { op: "addColumn", table: next.name, schema, column: c, ifNotExists: true }
            : { op: "addColumn", table: next.name, schema, column: c },
      );
      if (c.requiredOfStored !== undefined)
        buckets.addColumn.push(...storedRowsMeet(next, c.name, c.requiredOfStored));
    }
  }
  // Type / nullable alters — only for columns present on both sides.
  for (const c of nextColumns) {
    const p = persists(c.name) ? prevCols.get(c.name) : undefined;
    if (!p) continue;
    if (p.nullable !== c.nullable) {
      buckets.alter.push({
        op: "alterColumnNullable",
        table: next.name,
        schema,
        name: c.name,
        type: c.type,
        nullable: c.nullable,
      });
    }
    if (!columnTypeEqual(p.type, c.type)) {
      buckets.alter.push({
        op: "alterColumnType",
        table: next.name,
        schema,
        name: c.name,
        from: p.type,
        to: c.type,
        ...wrapsIntoList(p.type, c.type),
      });
    }
    if (p.default !== c.default) {
      buckets.alter.push({
        op: "alterColumnDefault",
        table: next.name,
        schema,
        name: c.name,
        from: p.default,
        to: c.default,
      });
    }
  }

  // Index diff — match by index name (deterministic, see tableForAggregate).
  // A name-only shift that is otherwise the SAME index — identical columns
  // (after mapping the old names through this table's column renames),
  // uniqueness, and partial-index predicate — is the
  // derived-name churn a table/column rename produces (the FK-index name embeds
  // the table/column stem).  Collapse it to a single `renameIndex` (M-T2.1 a)
  // instead of the non-destructive-but-noisy drop+recreate.
  const prevIdx = new Map<string, IndexShape>();
  for (const i of prev.indexes) prevIdx.set(i.name, i);
  const nextIdx = new Map<string, IndexShape>();
  for (const i of next.indexes) nextIdx.set(i.name, i);
  const droppedIdx = prev.indexes.filter((i) => !nextIdx.has(i.name));
  const addedIdx = next.indexes.filter((i) => !prevIdx.has(i.name));
  const claimedAdd = new Set<IndexShape>();
  for (const di of droppedIdx) {
    const match = addedIdx.find((ai) => !claimedAdd.has(ai) && indexRenamed(di, ai, colRenameMap));
    if (match) {
      claimedAdd.add(match);
      buckets.renameIndex.push({ op: "renameIndex", from: di.name, to: match.name, schema });
    } else {
      buckets.dropIndex.push({ op: "dropIndex", table: next.name, schema, name: di.name });
    }
  }
  for (const i of addedIdx) {
    if (!claimedAdd.has(i)) buckets.addIndex.push({ op: "addIndex", index: i, schema });
  }
  // A SAME-NAMED index whose shape changed is a rebuild, not a no-op.  The
  // derived name (`<table>_<cols>_uq`) is a function of the table and columns
  // only, so flipping `softDeletable` on an aggregate with a `unique (…)` key
  // keeps the name and changes just the partial-index predicate
  // (`WHERE is_deleted = false` appears or disappears).  Matching by name alone
  // silently kept the OLD index: the full unique still blocked re-using a
  // soft-deleted row's key, and the partial one stopped enforcing the key for
  // live rows once the capability was dropped.  Postgres cannot ALTER an
  // index's predicate, so the rebuild is a DROP + CREATE: the drop rides the
  // leading `dropIndex` bucket and the create the trailing `addIndex` one, so a
  // predicate naming a column added this generation (`is_deleted`) runs after
  // its `addColumn`, and one naming a column dropped this generation is gone
  // before its `dropColumn`.  Not destructive (no row is touched); a rebuild
  // that TIGHTENS (partial → full) is flagged by
  // `uniqueOnExistingTableWarnings` instead.
  for (const ni of next.indexes) {
    const pi = prevIdx.get(ni.name);
    if (!pi || (indexRenamed(pi, ni, colRenameMap) && !followedOldColumn(pi.predicate))) continue;
    buckets.dropIndex.push({ op: "dropIndex", table: next.name, schema, name: pi.name });
    buckets.addIndex.push({ op: "addIndex", index: ni, schema });
  }

  // FK diff — matched by column.  A column added with its FK carries it on the
  // `addColumn`; under an existing column the key changes when the reference
  // becomes checked or `unchecked`, or names another aggregate.  A baseline
  // recorded before the plan gave cross-context references a constraint reads
  // as none, so the first regen after it ADDS them.  A key that would follow its
  // column away from a name the new column takes is dropped and added again: the
  // constraint is named after the column, and the new column's needs that name.
  const sameFk = (a: FKShape, b: FKShape): boolean =>
    a.refTable === b.refTable &&
    a.refSchema === b.refSchema &&
    a.onDelete === b.onDelete &&
    a.tenantColumn === b.tenantColumn;
  for (const pf of prev.foreignKeys) {
    const column = colRenameMap.get(pf.column) ?? pf.column;
    const nf = next.foreignKeys.find((f) => f.column === column);
    if (!nextCols.has(column)) continue; // dropped with its column
    // The drop runs ahead of the column renames, so it names the old column.
    if (!(nf && sameFk(pf, nf) && !vacated.includes(pf.column)))
      buckets.dropForeignKey.push({
        op: "dropForeignKey",
        table: next.name,
        schema,
        column: pf.column,
      });
  }
  for (const nf of next.foreignKeys) {
    if (!persists(nf.column) && !renamedNext.has(nf.column)) continue; // added with its column
    const pf = prev.foreignKeys.find((f) => (colRenameMap.get(f.column) ?? f.column) === nf.column);
    if (!(pf && sameFk(pf, nf) && !vacated.includes(pf.column))) {
      buckets.addForeignKey.push({ op: "addForeignKey", table: next.name, schema, fk: nf });
    }
  }

  // CHECK diff — matched by name like the index diff (the name is a pure
  // function of the table + the value-object group, so a check that "moved"
  // is a different check).  A baseline that predates `checks` reads as none,
  // so the first regen after this lands ADDS them: correct, and safe on a
  // populated database because the ALTER renders `NOT VALID` (see the step's
  // doc comment).  A CHANGED expression under an unchanged name — the group
  // gained or lost a leaf — is a drop + re-add, which is the only way to
  // replace a constraint in Postgres.
  const prevChecks = new Map((prev.checks ?? []).map((c) => [c.name, c] as const));
  const nextChecks = new Map((next.checks ?? []).map((c) => [c.name, c] as const));
  for (const c of prevChecks.values()) {
    const n = nextChecks.get(c.name);
    if (!n || n.expression !== c.expression || followedOldColumn(c.expression)) {
      buckets.dropCheck.push({
        op: "dropCheck",
        table: next.name,
        schema,
        name: c.name,
        kind: c.kind ?? "voNullConsistent",
      });
    }
  }
  for (const c of nextChecks.values()) {
    const p = prevChecks.get(c.name);
    if (!p || p.expression !== c.expression || followedOldColumn(p.expression)) {
      buckets.addCheck.push({ op: "addCheck", check: c, schema });
    }
  }
}

/** True when a dropped and an added index are the SAME index whose DERIVED name
 *  shifted because a table/column rename this generation changed its stem: same
 *  columns (after mapping the dropped index's columns through the table's
 *  column renames), same uniqueness, same access method, same partial-index
 *  predicate.  Both indexes belong to one already-paired table, so
 *  the relation is guaranteed identical — only the name needs reconciling, and
 *  the names necessarily differ (or they'd have matched by name and never
 *  entered the drop/add lists).  A genuine drop + unrelated add never collides
 *  here: index names are a deterministic function of (table, columns, unique),
 *  so two indexes with an identical shape carry the same name. */
function indexRenamed(
  di: IndexShape,
  ai: IndexShape,
  colRename: ReadonlyMap<string, string>,
): boolean {
  if (di.unique !== ai.unique) return false;
  if ((di.predicate ?? "") !== (ai.predicate ?? "")) return false;
  if (di.nullsNotDistinct !== ai.nullsNotDistinct) return false;
  if (di.using !== ai.using) return false;
  const mapCol = (c: string): string => colRename.get(c) ?? c;
  const dCols = di.columns.map(mapCol);
  if (dCols.length !== ai.columns.length) return false;
  return dCols.every((c, k) => c === ai.columns[k]);
}

// ---------------------------------------------------------------------------
// Advisory (non-fatal) migration diagnostics.
// ---------------------------------------------------------------------------

/** One non-fatal `loom.*` diagnostic raised while deriving a module's
 *  migration (phase ⑨).
 *
 *  Every other migration diagnostic in this file is a THROW, because every
 *  other one is a refusal: the migration is not written and the operator has
 *  to decide something.  A guess the pass makes DELIBERATELY is a different
 *  animal — it must not stop the run (that would break every model relying on
 *  the rename collapse), and it must not be silent either.  So it needs a
 *  channel that carries a diagnostic out without an exception, which is what
 *  this is: the caller passes a sink, the pass appends, and `ddd generate`
 *  prints them the way it already prints the walkers' give-ups.
 *
 *  Phase ⑨ runs long after the phase-⑦ validator, and it needs a snapshot
 *  baseline no validator has, so these cannot be `LoomDiagnostic`s from
 *  `validateLoomModel` — the diff is the only thing that knows the collapse
 *  fired. */
export interface MigrationWarning {
  /** The stable `loom.*` code; its text lives in `src/diagnostics/messages.ts`. */
  readonly code: string;
  /** The module whose migration was being derived. */
  readonly module: string;
  /** Rendered via `diagMessage(code, …)` — never an inline literal. */
  readonly message: string;
  /** `suggestion` for a pure advisory that names no defect (a `migration`
   *  block that is spent and may be removed); absent means `warning`. */
  readonly severity?: "suggestion";
}

/** B-20b: a `unique (…)` index added to a table the BASELINE already has.
 *
 *  The table holds rows, and nothing guarantees they are unique over the new
 *  column set — a duplicate makes `CREATE UNIQUE INDEX` fail at boot, the
 *  migration rolls back, and every later generation is queued behind it.  A
 *  diff cannot see the data, so this is a WARNING pointing at the one fix the
 *  author controls: a `sql before "…"` dedupe in the same generation.  Declaring
 *  one (any `before` step for the module this generation) is read as "handled"
 *  and silences it.
 *
 *  Not raised for: a table created this generation (empty); a rebuild of a
 *  unique index the baseline already had over the same columns (mapped through
 *  this generation's column renames) and predicate — the derived-name churn a
 *  rename causes (or a full unique narrowed to a partial one).  A NEW partial
 *  unique (`softDeletable`'s `WHERE is_deleted = false`) is still a uniqueness
 *  claim over the existing live rows, so it warns. */
export function uniqueOnExistingTableWarnings(
  steps: readonly MigrationStep[],
  baseline: SchemaSnapshot | null,
  module: string,
  next: SchemaSnapshot,
): MigrationWarning[] {
  if (baseline === null) return [];
  const key = (schema: string | undefined, name: string): string => qualifiedName(schema, name);
  // Tables that exist in the database before this generation runs, under the
  // name they will carry once its renames apply.
  const existing = new Map<string, TableShape>();
  for (const t of baseline.tables) existing.set(key(t.schema, t.name), t);
  for (const s of steps) {
    if (s.op !== "renameTable") continue;
    const t = existing.get(key(renamedFromSchema(s), s.from));
    if (t) existing.set(key(s.schema, s.to), t);
  }
  const out: MigrationWarning[] = [];
  for (const s of steps) {
    if (s.op !== "addIndex" || !s.index.unique) continue;
    const tableKey = key(s.schema, s.index.table);
    const before = existing.get(tableKey);
    if (!before) continue;
    // Old column name → new, for this table, from this generation's renames.
    const renamed = new Map<string, string>();
    for (const r of steps) {
      if (r.op === "renameColumn" && key(r.schema, r.table) === tableKey) renamed.set(r.from, r.to);
    }
    const cols = new Set(s.index.columns);
    // A baseline unique key over a SUBSET of the new columns already proves
    // every row unique on the new ones (a per-tenant key replacing a global one,
    // or the same key rebuilt), and so does the primary key.  A baseline FULL unique proves it for a
    // partial one too.
    const holdsKey =
      before.primaryKey.length > 0 && before.primaryKey.every((c) => cols.has(renamed.get(c) ?? c));
    const rebuild =
      holdsKey ||
      before.indexes.some(
        (i) =>
          i.unique &&
          (!i.predicate || i.predicate === s.index.predicate) &&
          i.columns.every((c) => cols.has(renamed.get(c) ?? c)),
      );
    if (rebuild) continue;
    const [first] = s.index.columns;
    const ownerKey = [...renamed].find(([, to]) => to === first)?.[0] ?? first!;
    const now = next.tables.find((t) => key(t.schema, t.name) === tableKey);
    const single = clausesMadeSingle(s.index, before, now, ownerKey);
    if (single?.now.length === 0) continue;
    // A `sql before` step, and the author's query, meet the names the database
    // holds before this generation's renames.
    const stored = steps.find(
      (r): r is Extract<MigrationStep, { op: "renameTable" }> =>
        r.op === "renameTable" && key(r.schema, r.to) === tableKey,
    );
    const [storedSchema, storedName] = stored
      ? [renamedFromSchema(stored), stored.from]
      : [s.schema, s.index.table];
    const oldName = new Map([...renamed].map(([from, to]) => [to, from]));
    const holds = (c: string): boolean => before.columns.some((b) => b.name === c);
    // A column this generation adds is not there to query yet.
    const columns = s.index.columns.map((c) => oldName.get(c) ?? c).filter(holds);
    const list = columns.map(quoteIdent).join(", ");
    const table = qualifiedSql(storedSchema, storedName);
    const predicate = s.index.predicate;
    const where =
      predicate && before.columns.some((c) => predicate.includes(c.name))
        ? ` WHERE ${predicate}`
        : "";
    if (single) {
      out.push({
        code: "loom.migration-unique-on-existing-table",
        module,
        message: diagMessage("loom.migration-unique-on-existing-table#part", {
          module,
          clauses: single.now.map((c) => `'${c}'`).join(", "),
          index: s.index.name,
          table: tableKey,
          query: `SELECT ${list}, count(*) FROM ${table}${where} GROUP BY ${list} HAVING count(*) > 1;`,
          statement: keepOnePart(before, ownerKey, single.stored),
        }),
      });
      continue;
    }
    out.push({
      code: "loom.migration-unique-on-existing-table",
      module,
      message: diagMessage("loom.migration-unique-on-existing-table", {
        module,
        table: tableKey,
        columns: s.index.columns.join(", "),
        index: s.index.name,
        partial: s.index.predicate ? ` (partial: WHERE ${s.index.predicate})` : "",
        query:
          columns.length > 0
            ? `SELECT ${list}, count(*) FROM ${table}${where} GROUP BY ${list} HAVING count(*) > 1;`
            : `SELECT count(*) FROM ${table}${where};`,
        storedTable: key(storedSchema, storedName),
        storedColumn: columns.at(-1) ?? s.index.columns.at(-1)!,
      }),
    });
  }
  return out;
}

/** The member values an `enumValues` CHECK admits, read back off its
 *  expression (`"col" IN ('a', 'b')`, optionally behind `"col" IS NULL OR`).
 *  The expression is the only place a stored snapshot records the value set,
 *  so the baseline side of a narrowing can only be recovered from it.  Returns
 *  `undefined` for an expression of any other form. */
function enumCheckValues(expression: string): string[] | undefined {
  const m = /\bIN \((.*)\)$/.exec(expression);
  if (!m) return undefined;
  const values = [...m[1]!.matchAll(/'((?:[^']|'')*)'/g)].map((v) => v[1]!.replaceAll("''", "'"));
  return values.length > 0 ? values : undefined;
}

/** An enum CHECK on a table the BASELINE already has, whose value set LOST a
 *  member this generation (the member was deleted or renamed in the `enum`).
 *
 *  The re-added constraint is `NOT VALID`, so the deploy itself would succeed
 *  — but the rows already holding a removed value stay, and every backend
 *  loads an enum column by mapping the stored string onto the enum: python's
 *  pydantic, java's `@Enumerated`, EF's string conversion and `Ecto.Enum` all
 *  fail on the unknown value (a list route that reads the row errors as a
 *  whole), node serves it off-contract, and any UPDATE of the row is refused
 *  by the new CHECK.  So a narrowing is breaking-for-data: `buildMigrations`
 *  refuses it ({@link MigrationEnumNarrowedError}) unless a declared enum
 *  value rename covers the removed value or a `sql` step remaps it.
 *
 *  Matched by constraint NAME on both sides, so a check whose table or column
 *  was renamed this generation is not compared (its name changed with it), and
 *  a WIDENING (members only added) never narrows.  `enumOf` is the enum the
 *  column stores in `next` — what a declared rename is matched against. */
export interface EnumNarrowing {
  readonly table: string;
  readonly column: string;
  /** The `enumValues` CHECK that lost the member; absent for a column no
   *  CHECK constrains (see {@link uncheckedEnumChanges}). */
  readonly check?: string;
  readonly enumOf: string | undefined;
  readonly removed: readonly string[];
  readonly kept: readonly string[];
}

function enumNarrowings(
  steps: readonly MigrationStep[],
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
): EnumNarrowing[] {
  if (baseline === null) return [];
  const prevChecks = new Map<string, CheckShape>();
  for (const t of baseline.tables) {
    for (const c of t.checks ?? []) {
      if (c.kind === "enumValues") prevChecks.set(`${qkey(t.schema, t.name)}.${c.name}`, c);
    }
  }
  const out: EnumNarrowing[] = [];
  for (const s of steps) {
    if (s.op !== "addCheck" || s.check.kind !== "enumValues") continue;
    const before = prevChecks.get(`${qkey(s.schema, s.check.table)}.${s.check.name}`);
    if (!before) continue;
    const oldValues = enumCheckValues(before.expression);
    const newValues = enumCheckValues(s.check.expression);
    if (!oldValues || !newValues) continue;
    const kept = new Set(newValues);
    const removed = oldValues.filter((v) => !kept.has(v));
    if (removed.length === 0) continue;
    const column = /^"((?:[^"]|"")+)"/.exec(s.check.expression)?.[1] ?? "<column>";
    const enumOf = next.tables
      .find((t) => t.name === s.check.table && t.schema === s.schema)
      ?.columns.find((c) => c.name === column)?.enumOf;
    out.push({
      table: qualifiedName(s.schema, s.check.table),
      column,
      check: s.check.name,
      enumOf,
      removed,
      kept: newValues,
    });
  }
  return out;
}

/** The enum value-set changes on columns no `enumValues` CHECK constrains —
 *  an enum array (`TEXT[]`), a projection or workflow-state column — read off
 *  `ColumnShape.enumMembers` on both sides.  Only a column the baseline
 *  already has, with a recorded member list, is compared: a baseline recorded
 *  before member lists were kept has no value set to compare against.  A
 *  column whose next table carries an `enumValues` CHECK on it is left to
 *  {@link enumNarrowings}, which reads the CHECK itself. */
export interface EnumMemberChange {
  readonly table: string;
  readonly schema: string | undefined;
  readonly column: string;
  readonly enumOf: string | undefined;
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly kept: readonly string[];
}

function uncheckedEnumChanges(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
): EnumMemberChange[] {
  if (baseline === null) return [];
  const before = new Map(baseline.tables.map((t) => [qkey(t.schema, t.name), t]));
  const out: EnumMemberChange[] = [];
  for (const t of next.tables) {
    const prev = before.get(qkey(t.schema, t.name));
    if (!prev) continue;
    const checked = new Set(
      (t.checks ?? [])
        .filter((c) => c.kind === "enumValues")
        .map((c) => /^"((?:[^"]|"")+)"/.exec(c.expression ?? "")?.[1]),
    );
    for (const c of t.columns) {
      if (!c.enumMembers || checked.has(c.name)) continue;
      const old = prev.columns.find((p) => p.name === c.name)?.enumMembers;
      if (!old) continue;
      const kept = new Set(c.enumMembers);
      const had = new Set(old);
      const removed = old.filter((v) => !kept.has(v));
      const added = c.enumMembers.filter((v) => !had.has(v));
      if (removed.length === 0 && added.length === 0) continue;
      out.push({
        table: t.name,
        schema: t.schema,
        column: c.name,
        enumOf: c.enumOf,
        removed,
        added,
        kept: [...c.enumMembers],
      });
    }
  }
  return out;
}

/** The comment step recording a value-set change on an unchecked column: the
 *  database needs no statement, but the generation must still be recorded so
 *  the chain's baseline carries the new member list. */
function enumMemberComment(c: EnumMemberChange): MigrationStep {
  const parts = [
    c.added.length > 0 ? `adds ${c.added.join(", ")}` : undefined,
    c.removed.length > 0 ? `drops ${c.removed.join(", ")}` : undefined,
  ].filter((p) => p !== undefined);
  return {
    op: "sqlComment",
    comment: `enum ${bareValueName(c.enumOf ?? "<Enum>")} stored in ${qualifiedName(c.schema, c.table)}.${c.column} ${parts.join(" and ")}`,
  };
}

// ---------------------------------------------------------------------------
// Destructive-change gate (audit finding 19).
// ---------------------------------------------------------------------------

/** For each dropped table that a created one replaces under another plural,
 *  the term that keeps it.  Only a baseline without recorded declarations gets
 *  here: with them the change is a rename. */
function pluralChangeHints(
  offending: readonly MigrationStep[],
  created: readonly TableShape[],
): string {
  return offending
    .flatMap((s) => {
      if (s.op !== "dropTable") return [];
      const next = created.find(
        (t) =>
          t.schema === s.schema &&
          t.declaration !== undefined &&
          undeclaredEraTableName(snake(t.declaration)) === s.name,
      );
      if (!next) return [];
      const name = next.declaration!;
      return [
        `\n${diagMessage("loom.migration-destructive#plural-changed", {
          from: s.name,
          to: next.name,
          name: upperFirst(name),
          plural: undeclaredEraTableName(upperFirst(name)),
        })}`,
      ];
    })
    .join("");
}

/** Raised when a delta migration contains a destructive change and
 *  `ddd migrate add` was not given `--allow-destructive`.  Destructive =
 *  `dropColumn` / `dropTable` (irreversible data loss) or a NOT-NULL
 *  column add without a default on a previously-existing table (fails on any
 *  populated table).  First-run (Initial) migrations never raise this —
 *  nothing pre-exists to destroy. */
export class MigrationDestructiveError extends Error {
  readonly code: string = "loom.migration-destructive";
  constructor(
    readonly module: string,
    readonly offending: readonly MigrationStep[],
    /** Every step of the same delta. */
    delta: readonly MigrationStep[] = [],
  ) {
    const created = delta.flatMap((s) => (s.op === "createTable" ? [s.table] : []));
    super(
      `migration for module "${module}" contains ${offending.length} destructive change(s):\n` +
        offending.map((s) => `  - ${describeDestructive(s, delta)}`).join("\n") +
        (offending.some((s) => s.op === "dropTable")
          ? `\n${diagMessage("loom.migration-destructive#table-dropped")}`
          : "") +
        pluralChangeHints(offending, created) +
        (offending.some((s) => s.op === "addColumn" || s.op === "alterColumnNullable")
          ? `\nA migration-block backfill step makes a NOT NULL add or flip non-destructive ` +
            `with no flag needed:  migration "…" { <Agg>.<field> := <value> }`
          : "") +
        `\nOtherwise record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\`. ` +
        `Column/table drops are irreversible; a NOT NULL column add without a default fails ` +
        `on a populated table, and an optional column made required fails on a row holding NULL, ` +
        `so each needs the backfill even with the flag.`,
    );
    this.name = "MigrationDestructiveError";
  }
}

/** Raised when `migrate add` records a folded projection that is new to its
 *  chain and no migration block says what it starts with.  Not a destructive
 *  change, so `--allow-destructive` does not answer it: `empty` does. */
export class MigrationProjectionFillError extends Error {
  readonly code = "loom.migration-projection-fill";
  constructor(name: string) {
    super(diagMessage("loom.migration-projection-fill", { name }));
    this.name = "MigrationProjectionFillError";
  }
}

/** The `INSERT … SELECT` of every folded projection this generation creates,
 *  from the fill steps that name it. */
function projectionFillSteps(
  module: EnrichedSubdomainIR,
  created: readonly MigrationStep[],
  options: BuildMigrationsOptions,
  contexts: readonly EnrichedBoundedContextIR[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): MigrationStep[] {
  const out: MigrationStep[] = [];
  for (const step of created) {
    if (step.op !== "createTable") continue;
    for (const ctx of module.contexts) {
      const proj = ctx.projections.find((p) =>
        foldTables([p]).some((part) => projectionTableName(part) === step.table.name),
      );
      if (!proj) continue;
      const intent = options.projectionFillIntents?.find((i) => i.projection === proj.name);
      const { shared } = foldParts(proj);
      if (shared && projectionTableName(shared) === step.table.name) {
        // A fill copies a tenant's rows, so it never fills the shared table.
        if (options.requireProjectionFill && (!intent || intent.fill)) {
          const message = diagMessage("loom.migration-projection-column-start#shared", {
            name: proj.name,
            fields: shared.stateFields
              .map((f) => f.name)
              .filter((f) => f !== shared.correlationField)
              .join("', '"),
          });
          out.push({ op: "sqlComment", comment: message });
          options.warnings?.push({
            code: "loom.migration-projection-column-start",
            module: module.name,
            message,
          });
        }
        continue;
      }
      if (!intent) {
        if (options.requireProjectionFill) throw new MigrationProjectionFillError(proj.name);
        continue;
      }
      const res = resolveProjectionFill(contexts, intent);
      if (!res.ok || !res.plan.fill) continue; // validator reported, or `empty`
      const fill = res.plan.fill;
      const sourceCtx = fill.sourceCtx;
      const source = sourceCtx.aggregates.find((a) => a.name === fill.source)!;
      const table = (schema: string | undefined, name: string) =>
        schema ? `${qIdent(schema)}.${qIdent(name)}` : qIdent(name);
      const sql = (e: ExprIR) =>
        renderSqlScalarExpr(e, { columnFor: (n) => columnNamed(source.fields, n) });
      const columns = [
        ...fill.columns.map((c) => columnNamed(proj.stateFields, c.field)),
        ...fill.tenantColumns,
      ];
      const values = [...fill.columns.map((c) => sql(c.value)), ...fill.tenantColumns.map(qIdent)];
      out.push({
        op: "sqlExec",
        sql:
          `INSERT INTO ${table(step.table.schema, step.table.name)} (${columns.map(qIdent).join(", ")}) ` +
          `SELECT ${values.join(", ")} FROM ${table(schemaOf(source, sourceCtx), aggregateTableName(source, sourceCtx.aggregates))}` +
          (fill.filter ? ` WHERE ${sql(fill.filter)}` : ""),
      });
    }
  }
  return out;
}

/** The columns this generation adds to folded projections that already hold
 *  rows.  An old row gets what the model says it can: the value a `P := from …`
 *  step computes from the stored row under its key, else what a new row starts
 *  with (`foldRowSeeds`).  A start value is not the history the row never
 *  folded, so each column filled that way is reported. */
function projectionColumnSteps(
  module: EnrichedSubdomainIR,
  steps: readonly MigrationStep[],
  options: BuildMigrationsOptions,
  contexts: readonly EnrichedBoundedContextIR[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): MigrationStep[] {
  const table = (schema: string | undefined, name: string) =>
    schema ? `${qIdent(schema)}.${qIdent(name)}` : qIdent(name);
  const out: MigrationStep[] = [];
  for (const ctx of module.contexts) {
    const parts = ctx.projections.flatMap((p) => foldTables([p]).map((part) => [p, part] as const));
    for (const [declared, proj] of parts) {
      const added = new Map(
        steps.flatMap((s) =>
          s.op === "addColumn" && s.table === projectionTableName(proj)
            ? [[s.column.name, s] as const]
            : [],
        ),
      );
      if (added.size === 0) continue;
      const first = [...added.values()][0]!;
      const target = table(first.schema, first.table);
      const res = options.projectionFillIntents?.find((i) => i.projection === proj.name);
      const resolved = res && resolveProjectionFill(contexts, res);
      const fill = resolved?.ok ? resolved.plan.fill : undefined;
      const key = fill?.columns.find((c) => c.field === proj.correlationField);
      const seeds = new Map(foldRowSeeds(proj).map((s) => [s.field.name, s]));
      const fromStart: string[] = [];
      for (const field of proj.stateFields) {
        if (field.name === proj.correlationField) continue;
        const columns = storedColumns(field, ctx, "state").map((c) => c.column);
        const news = columns.filter((c) => added.has(c));
        if (news.length === 0) continue;
        const computed = key && fill?.columns.find((c) => c.field === field.name);
        if (computed && fill) {
          const sourceCtx = fill.sourceCtx;
          const source = sourceCtx.aggregates.find((a) => a.name === fill.source)!;
          const sql = (e: ExprIR) =>
            renderSqlScalarExpr(e, { columnFor: (n) => columnNamed(source.fields, n) });
          const from = table(
            schemaOf(source, sourceCtx),
            aggregateTableName(source, sourceCtx.aggregates),
          );
          const match = [
            `(${sql(key.value)}) = ${target}.${qIdent(columnNamed(proj.stateFields, key.field))}`,
            ...(fill.filter ? [`(${sql(fill.filter)})`] : []),
            ...fill.tenantColumns.map((c) => `"__src".${qIdent(c)} = ${target}.${qIdent(c)}`),
          ].join(" AND ");
          const row = `FROM ${from} AS "__src" WHERE ${match}`;
          out.push({
            op: "sqlExec",
            sql:
              `UPDATE ${target} SET ${qIdent(news[0]!)} = (SELECT ${sql(computed.value)} ${row} LIMIT 1) ` +
              `WHERE EXISTS (SELECT 1 ${row})`,
          });
        }
        const seed = seeds.get(field.name);
        // An optional field with no default starts null on a new row too.
        if (!seed) continue;
        // The add already carries a column default: Postgres filled the rows.
        const bare = news.filter((c) => added.get(c)!.column.default === undefined);
        if (bare.length > 0) {
          const values = startValues(
            seed,
            bare.map((c) => added.get(c)!.column),
          );
          if (!values) throw new MigrationProjectionFillError(proj.name);
          for (const [i, column] of bare.entries()) {
            out.push({
              op: "sqlExec",
              sql: `UPDATE ${target} SET ${qIdent(column)} = ${values[i]} WHERE ${qIdent(column)} IS NULL`,
            });
          }
        }
        if (!computed) fromStart.push(field.name);
      }
      if (fromStart.length > 0) {
        const fields = fromStart.join("', '");
        const message =
          proj.name === declared.name
            ? diagMessage("loom.migration-projection-column-start", { name: declared.name, fields })
            : diagMessage("loom.migration-projection-column-start#shared", {
                name: declared.name,
                fields,
              });
        out.push({ op: "sqlComment", comment: message });
        options.warnings?.push({
          code: "loom.migration-projection-column-start",
          module: module.name,
          message,
        });
      }
    }
  }
  return out;
}

/** The SQL a new row's start of one field is, per column; `undefined` when
 *  the default has no SQL form. */
function startValues(seed: FoldRowSeed, columns: readonly ColumnShape[]): string[] | undefined {
  const sql = (e: ExprIR) => renderSqlScalarExpr(e, { columnFor: () => undefined });
  if (seed.kind === "zero") {
    const zero = { int: "0", decimal: "0", money: "0", bool: "false", string: "''" } as const;
    return columns.map((c) =>
      seed.zero === "list" ? (emptyCollectionDefault(c) ?? "'[]'") : zero[seed.zero],
    );
  }
  const expr = seed.expr;
  if (columns.length === 1 && sqlRenderableExpr(expr) === true) return [sql(expr)];
  // A value object's default is a constructor: one column per argument.
  if (expr.kind === "call" && expr.args.length === columns.length) {
    if (expr.args.every((a) => sqlRenderableExpr(a) === true)) return expr.args.map(sql);
  }
  return undefined;
}

/** Raised when a generation changes a stored event so that payloads already in
 *  the log no longer read (`eventCompatibility`).  Breaking-for-data: a
 *  {@link MigrationDestructiveError}, so `ddd diff` classifies it and
 *  `--allow-destructive` acknowledges it (the author asserting no stored row
 *  holds the old shape). */
class MigrationStoredEventError extends MigrationDestructiveError {
  override readonly code = "loom.migration-stored-event";
  constructor(module: string, violations: readonly string[]) {
    super(module, []);
    this.message = diagMessage("loom.migration-stored-event", {
      module,
      changes: violations.map((v) => `  - ${v}`).join("\n"),
    });
    this.name = "MigrationStoredEventError";
  }
}

/** Raised when rows a column diff does not see stop fitting the model: JSON
 *  stored by a document or embedded aggregate, or the rows of one concrete in
 *  a shared table.  Extends {@link MigrationDestructiveError}, whose sink
 *  collects it for `ddd diff` and `migrate status`. */
class MigrationStoredRowsError extends MigrationDestructiveError {
  constructor(
    module: string,
    override readonly code:
      | "loom.migration-stored-json"
      | "loom.migration-shared-table-rows"
      | "loom.migration-contained-rows",
    changes: readonly string[],
  ) {
    super(module, []);
    const lines = changes.join("\n");
    this.message =
      code === "loom.migration-stored-json"
        ? diagMessage("loom.migration-stored-json", { module, changes: lines })
        : code === "loom.migration-shared-table-rows"
          ? diagMessage("loom.migration-shared-table-rows", { module, changes: lines })
          : diagMessage("loom.migration-contained-rows", { module, changes: lines });
    this.name = "MigrationStoredRowsError";
  }
}

/** Raised for declared renames one migration cannot make.  No flag accepts it: a step that
 *  is written and not carried out leaves its values under the wrong name. */
class MigrationRenameUnmadeError extends MigrationDestructiveError {
  override readonly code = "loom.migration-rename-unmade";
  constructor(module: string, unmade: readonly UnmadeRename[]) {
    super(module, []);
    const changes = unmade.map(({ aggregate, why }) =>
      "taken" in why
        ? `  - ${aggregate}.${why.taken.from} -> ${why.taken.to}: '${why.taken.to}' still holds values of its own`
        : `  - ${aggregate}: ${[...why.circle, why.circle[0]].join(" -> ")} trade names in a circle`,
    );
    this.message = diagMessage("loom.migration-rename-unmade", {
      module,
      changes: changes.join("\n"),
    });
    this.name = "MigrationRenameUnmadeError";
  }
}

/** Raised under `--allow-destructive` for a NOT NULL column add that no
 *  backfill and no default covers, and for an optional column made required
 *  that no backfill covers. */
export class MigrationBackfillRequiredError extends MigrationDestructiveError {
  constructor(
    module: string,
    offending: readonly MigrationStep[],
    fieldOf?: (schema: string | undefined, table: string, column: string) => string | undefined,
  ) {
    super(module, offending);
    this.name = "MigrationBackfillRequiredError";
    const blocks = offending.flatMap((s) => {
      if (s.op !== "addColumn" && s.op !== "alterColumnNullable") return [];
      const column = s.op === "addColumn" ? s.column.name : s.name;
      const field = fieldOf?.(s.schema, s.table, column);
      if (field)
        return [
          `  migration "backfill-${snake(field.split(" ")[0]!.split(".").at(-1)!)}" { ${field} }`,
        ];
      // No backfill can name the column: the author writes the statement.
      return s.op === "alterColumnNullable"
        ? [
            `  migration "backfill-${column}" { sql before "UPDATE ${qualifiedName(s.schema, s.table)} SET ${column} = <value> WHERE ${column} IS NULL" }`,
          ]
        : [];
    });
    this.message = diagMessage("loom.migration-destructive#backfill-required", {
      module,
      columns: offending.map((s) => `  - ${describeDestructive(s)}`).join("\n"),
      blocks: [...new Set(blocks)].join("\n"),
    });
  }
}

/** How a column step of a migration block names the aggregate or enum `name` of `context`:
 *  with its context where another one declares the name too, since the bare one is refused
 *  there.  An enum's unique name says its context itself. */
function stepOwner(
  contexts: readonly EnrichedBoundedContextIR[],
  context: string | undefined,
  name: string,
): string {
  const bare = bareValueName(name);
  if (bare !== name) return spelledAsDeclared(name);
  const homes = contexts.filter(
    (c) =>
      c.aggregates.some((a) => a.name === name) ||
      c.enums.some((e) => bareValueName(e.name) === name && !e.systemLevel),
  );
  const home =
    context ?? homes.find((c) => c.enums.some((e) => bareValueName(e.name) === name))?.name;
  return homes.length > 1 && home !== undefined ? `${home}.${name}` : name;
}

/** Raised when an enum CHECK on a populated table loses a member that no
 *  declared enum value rename and no `sql` step of the same generation
 *  accounts for (see {@link enumNarrowings}).  Breaking-for-data: a
 *  {@link MigrationDestructiveError}, so `ddd diff` classifies it and
 *  `--allow-destructive` acknowledges it (the author asserting no row can
 *  hold a removed value). */
export class MigrationEnumNarrowedError extends MigrationDestructiveError {
  override readonly code = "loom.migration-enum-narrowed";
  constructor(
    module: string,
    offending: readonly MigrationStep[],
    readonly narrowings: readonly EnumNarrowing[],
  ) {
    super(module, offending);
    this.name = "MigrationEnumNarrowedError";
    this.message = narrowings
      .map((n) =>
        n.check
          ? diagMessage("loom.migration-enum-narrowed", {
              module,
              enumName: n.enumOf ?? "<Enum>",
              table: n.table,
              column: n.column,
              check: n.check,
              removed: n.removed.map(sqlStringLiteral).join(", "),
              kept: n.kept.join(", "),
              firstRemoved: n.removed[0],
            })
          : diagMessage("loom.migration-enum-narrowed#unchecked", {
              module,
              enumName: n.enumOf ?? "<Enum>",
              table: n.table,
              column: n.column,
              removed: n.removed.map(sqlStringLiteral).join(", "),
              kept: n.kept.join(", "),
              firstRemoved: n.removed[0],
            }),
      )
      .join("\n");
  }
}

/** One table carrying a drop + add pair the rename heuristic could not collapse. */
export interface AmbiguousRename {
  readonly table: string;
  readonly drops: readonly string[];
  readonly adds: readonly string[];
}

/** Raised when a delta drops AND adds column(s) on the SAME table that the
 *  one-drop-one-add-same-type rename heuristic could not collapse — the two
 *  shapes it structurally can't recognise: a **rename that also changed the
 *  column's type**, and **two (or more) renames at once** on one table.
 *  Emitting those as drop+add silently destroys the renamed column's data, so
 *  — absent `--allow-destructive` — this fails fast with a dedicated
 *  `loom.migration-ambiguous-rename` code that points at the explicit
 *  rename-intent block (M-T2.1), the non-lossy remedy.  Subclasses
 *  {@link MigrationDestructiveError} so every existing catch (`src/cli/commands/`)
 *  and destructive-gate assertion keeps recognising it. */
export class MigrationAmbiguousRenameError extends MigrationDestructiveError {
  override readonly code = "loom.migration-ambiguous-rename";
  constructor(
    module: string,
    offending: readonly MigrationStep[],
    readonly renames: readonly AmbiguousRename[],
  ) {
    super(module, offending);
    this.name = "MigrationAmbiguousRenameError";
    this.message = diagMessage("loom.migration-ambiguous-rename", {
      module,
      renames: renames
        .map((r) => `  - ${r.table}: drop [${r.drops.join(", ")}] + add [${r.adds.join(", ")}]`)
        .join("\n"),
    });
  }
}

/** Raised when a declared `migration "…" { Agg.field := <expr> }` backfill
 *  targets a column this migration ADDS, yet no step consumed it — the
 *  silent-discard shape F-018 exposed (the rename heuristic swallowed the
 *  `addColumn` the weave was waiting for, so the author's declared value
 *  vanished without a word).  Deliberately NOT raised for the inert case a
 *  backfill is designed to reach: once the column is in the baseline the step
 *  matches nothing, on purpose, forever.
 *
 *  Unlike the destructive gate this is not a policy the author can opt out of
 *  — `--allow-destructive` accepts data LOSS the author asked for, never a
 *  declaration the compiler quietly dropped — so it fires under both flags. */
export class MigrationBackfillDiscardedError extends Error {
  readonly code = "loom.migration-backfill-discarded";
  constructor(
    readonly module: string,
    readonly backfills: readonly ResolvedBackfill[],
  ) {
    super(
      diagMessage("loom.migration-backfill-discarded", {
        module,
        columns: backfills
          .map((b) => `  - ${qualifiedName(b.schema, b.table)}.${b.column} = ${b.valueSql}`)
          .join("\n"),
      }),
    );
    this.name = "MigrationBackfillDiscardedError";
  }
}

/** `delta` is the whole generation: a query the message suggests runs before it,
 *  so a column the same generation renames is asked for by its old name. */
function describeDestructive(s: MigrationStep, delta: readonly MigrationStep[] = []): string {
  switch (s.op) {
    case "dropTable":
      return `DROP TABLE ${qualifiedName(s.schema, s.name)}`;
    case "dropColumn":
      return `DROP COLUMN ${qualifiedName(s.schema, s.table)}.${s.name}`;
    case "addColumn": {
      const column = `${qualifiedName(s.schema, s.table)}.${s.column.name}`;
      const why = capabilityBackfillRefusal(s.column.capability);
      return why === undefined
        ? `ADD COLUMN ${column} NOT NULL (no default)`
        : diagMessage("loom.migration-destructive#capability-column", {
            column,
            capability: s.column.capability,
            why,
          });
    }
    case "addForeignKey": {
      const column = quoteIdent(s.fk.column);
      const targetSchema = s.fk.refSchema ?? s.schema;
      return diagMessage("loom.migration-destructive#foreign-key", {
        table: qualifiedName(s.schema, s.table),
        column: s.fk.column,
        target: qualifiedName(targetSchema, s.fk.refTable),
        query:
          `SELECT * FROM ${qualifiedSql(s.schema, s.table)} ` +
          `WHERE ${column} NOT IN (SELECT "id" FROM ${qualifiedSql(targetSchema, s.fk.refTable)});`,
      });
    }
    case "alterColumnType": {
      const renamed = delta.find(
        (r) =>
          r.op === "renameColumn" &&
          r.table === s.table &&
          r.schema === s.schema &&
          r.to === s.name,
      );
      const column = quoteIdent(renamed?.op === "renameColumn" ? renamed.from : s.name);
      const to = renderPgType(s.to);
      return diagMessage("loom.migration-destructive#type-change", {
        table: qualifiedName(s.schema, s.table),
        column: s.name,
        from: renderPgType(s.from),
        to,
        query: `SELECT * FROM ${qualifiedSql(s.schema, s.table)} WHERE ${lossyCast(s.from, s.to, column)};`,
      });
    }
    case "alterColumnNullable":
      return `SET NOT NULL on ${qualifiedName(s.schema, s.table)}.${s.name} (fails on rows holding NULL)`;
    default:
      return s.op;
  }
}

/** The predicate of the stored values a type change cannot carry over.  A
 *  decimal casts to an integer by rounding, so its text (`100.0000`) says
 *  nothing: what counts is a fraction, or a value out of range. */
function lossyCast(from: ColumnType, to: ColumnType, column: string): string {
  if (from.kind === "decimal" && (to.kind === "int" || to.kind === "bigint")) {
    const bits = to.kind === "int" ? 31n : 63n;
    return `${column} <> trunc(${column}) OR ${column} NOT BETWEEN ${-(2n ** bits)} AND ${2n ** bits - 1n}`;
  }
  return `NOT pg_input_is_valid(${column}::text, '${renderPgType(to)}')`;
}

/** Why nothing can fill a capability column on a table that holds rows: which
 *  tenant owns an old row, and its real times and author, are facts Loom does
 *  not have.  Undefined for a column no such capability owns. */
function capabilityBackfillRefusal(capability: string | undefined): string | undefined {
  switch (capability) {
    case "tenantOwned":
      return diagMessage("loom.migration-destructive#capability-tenant-owned");
    case "timestamped":
      return diagMessage("loom.migration-destructive#capability-timestamped");
    case "attributed":
      return diagMessage("loom.migration-destructive#capability-attributed");
    default:
      return undefined;
  }
}

function qualifiedName(schema: string | undefined, name: string): string {
  return schema ? `${schema}.${name}` : name;
}

/** True for a NOT-NULL column add without a default.  Because `diffTable`
 *  only emits `addColumn` for tables present on BOTH sides (new tables carry
 *  their columns inline via `createTable`), such an add always targets a
 *  previously-existing table — the exact case that fails on populated data.
 *
 *  A step whose column carries a `default` is NOT blocking: Postgres fills every
 *  existing row from it as part of the ADD.  That is what makes the M-T2.16
 *  field default clear this gate without a `--allow-destructive` flag or a
 *  TODO comment. */
/** The Postgres empty-array literal for an inline collection column, or
 *  undefined for every other column.  An array-typed column that carries a
 *  `valueArrayChildTable` is a carrier no DDL path creates (its elements live
 *  in the child table), so it never gets one.  Derived from the column type at
 *  the one site that needs it rather than stamped on the column, so the
 *  rename-collapse heuristic — which treats a *declared* default as a contrary
 *  signal — keeps seeing only what the author wrote. */
function emptyCollectionDefault(c: ColumnShape): string | undefined {
  return c.type.kind === "array" && c.valueArrayChildTable === undefined ? "'{}'" : undefined;
}

/** Whether a hand-written statement names both the table and the column. */
function namesColumn(sql: string, table: string, column: string): boolean {
  return [table, column].every((name) => new RegExp(`\\b${name}\\b`, "i").test(sql));
}

function isBlockingNotNullAdd(s: MigrationStep): boolean {
  // A `bigserial` fills every existing row from its own sequence in the ADD.
  return (
    s.op === "addColumn" &&
    !s.column.nullable &&
    s.column.default === undefined &&
    s.column.type.kind !== "bigserial"
  );
}

/** Whether an added key only takes back what its column was checked against
 *  under the name this generation renames it from: every stored value already
 *  names a row of the same table. */
function keyHeldBeforeRename(
  s: Extract<MigrationStep, { op: "addForeignKey" }>,
  steps: readonly MigrationStep[],
  baseline: SchemaSnapshot,
): boolean {
  const from = steps.find(
    (r): r is Extract<MigrationStep, { op: "renameColumn" }> =>
      r.op === "renameColumn" &&
      r.table === s.table &&
      r.schema === s.schema &&
      r.to === s.fk.column,
  )?.from;
  const before = tableBefore(baseline, steps, s.schema, s.table);
  const held = before?.foreignKeys.find((f) => f.column === from);
  if (!before || !held) return false;
  const target = tableBefore(baseline, steps, s.fk.refSchema ?? s.schema, s.fk.refTable);
  return held.refTable === target?.name && (held.refSchema ?? before.schema) === target.schema;
}

/** A child table that gains the tenant of its owner's rows, and the fill that copies it. */
interface OwnerTenantFill {
  readonly fill: ResolvedBackfill;
  /** The tables its owner keys lead to: a part several entities contain has several. */
  readonly owners: readonly { readonly schema: string | undefined; readonly table: string }[];
}

/** The tenant of the rows a child table already holds is their owner's: the key to the
 *  owner says which row that is.  So a part, a value list and a join need no declared
 *  value, only the owner does. */
function ownerTenantFills(steps: readonly MigrationStep[]): OwnerTenantFill[] {
  const keysOf = (add: Extract<MigrationStep, { op: "addColumn" }>): FKShape[] =>
    steps
      .flatMap((s) =>
        (s.op === "addForeignKey" || s.op === "addColumn") &&
        s.table === add.table &&
        s.schema === add.schema &&
        s.fk
          ? [s.fk]
          : [],
      )
      .filter((fk) => fk.tenantColumn === add.column.name);
  return steps.flatMap((s) => {
    if (s.op !== "addColumn" || !isBlockingNotNullAdd(s)) return [];
    const keys = keysOf(s);
    if (keys.length === 0) return [];
    const owners = keys.map((key) => ({ schema: key.refSchema ?? s.schema, table: key.refTable }));
    const tenant = quoteIdent(s.column.name);
    const held = keys.map(
      (key, i) =>
        `(SELECT "owner".${tenant} FROM ${qualifiedSql(owners[i]!.schema, owners[i]!.table)} AS "owner" ` +
        `WHERE "owner"."id" = ${qualifiedSql(s.schema, s.table)}.${quoteIdent(key.column)})`,
    );
    // Of several keys exactly one is set, so one of the reads finds a row.
    const valueSql = held.length === 1 ? held[0]! : `COALESCE(${held.join(", ")})`;
    return [
      { owners, fill: { table: s.table, schema: s.schema, column: s.column.name, valueSql } },
    ];
  });
}

/** `steps` with the fills that read an owner's tenant after the one that sets it, the
 *  outermost owner first.  Every other step keeps its place. */
function ownersFirst(
  steps: readonly MigrationStep[],
  owners: readonly OwnerTenantFill[],
): MigrationStep[] {
  if (owners.length === 0) return [...steps];
  const of = (schema: string | undefined, table: string): OwnerTenantFill | undefined =>
    owners.find((o) => o.fill.table === table && o.fill.schema === schema);
  const depth = (o: OwnerTenantFill): number => {
    const above = o.owners.flatMap((t) => of(t.schema, t.table) ?? []);
    return 1 + Math.max(0, ...above.map(depth));
  };
  const copied = (s: MigrationStep): OwnerTenantFill | undefined => {
    if (s.op !== "backfillColumn") return undefined;
    const o = of(s.schema, s.table);
    return o?.fill.column === s.column ? o : undefined;
  };
  const copies = steps
    .flatMap((step) => {
      const o = copied(step);
      return o ? [{ step, depth: depth(o) }] : [];
    })
    .sort((a, b) => a.depth - b.depth);
  return [...steps.filter((s) => !copied(s)), ...copies.map((c) => c.step)];
}

/** Whether an added key only adds the tenant to the one the column had: every stored
 *  value names a row of the owner already, and the row's tenant is copied from it. */
function keyWidenedByTenant(
  s: Extract<MigrationStep, { op: "addForeignKey" }>,
  owners: readonly OwnerTenantFill[],
  steps: readonly MigrationStep[],
  baseline: SchemaSnapshot,
): boolean {
  const { tenantColumn: _tenant, ...before } = s.fk;
  return (
    owners.some((o) => o.fill.table === s.table && o.fill.schema === s.schema) &&
    (tableBefore(baseline, steps, s.schema, s.table)?.foreignKeys.some(
      (f) =>
        f.column === before.column &&
        f.refTable === before.refTable &&
        f.refSchema === before.refSchema &&
        f.tenantColumn === undefined,
    ) ??
      false)
  );
}

/** Classify the raw diff, collapse unambiguous renames, weave declared
 *  backfills (M-T2.3), and enforce the destructive-change policy.  A NOT-NULL
 *  add or a NULL→NOT-NULL flip WITH a matching backfill becomes the safe
 *  add-nullable → UPDATE → SET NOT NULL sequence and does NOT trip the gate
 *  (an add whose backfill is a constant becomes add-WITH-DEFAULT → DROP
 *  DEFAULT instead, which rewrites no row); without one, both are destructive (the flip fails on any row holding NULL
 *  — previously ungated).  A NOT-NULL add with NO backfill but a scalar-literal
 *  field default stays a plain add that keeps its DEFAULT; a declared backfill
 *  fills the existing rows and the model default is set after it.  Returns the final step list (possibly rewritten
 *  for the `--allow-destructive` NOT-NULL path), or throws
 *  {@link MigrationDestructiveError} when a destructive step remains and the
 *  flag is off.  First-run (baseline null) migrations are returned untouched. */
export function applyDestructivePolicy(
  steps: MigrationStep[],
  baseline: SchemaSnapshot | null,
  opts: {
    allowDestructive: boolean;
    module: string;
    backfills?: readonly ResolvedBackfill[];
    /** Columns whose NULL rows are gone before the steps run, so making them NOT NULL
     *  needs no backfill. */
    filled?: readonly { schema?: string; table: string; column: string }[];
    /** Sink for the advisory diagnostics this pass GUESSES rather than gates —
     *  today only `loom.migration-rename-inferred`.  Optional: a caller that
     *  omits it keeps the pass's return value byte-identical, which is what
     *  lets every existing unit test stay unchanged. */
    warnings?: MigrationWarning[];
    /** The model declaration behind a column, for the backfill block the
     *  refusal below spells out. */
    fieldOf?: (schema: string | undefined, table: string, column: string) => string | undefined;
    /** The `sql before` statements this generation runs ahead of its steps.  One
     *  that names a column filled its rows, which is the only way to fill one no
     *  backfill can name (an entity part's, a value object's member). */
    sqlBefore?: () => readonly string[];
    /** The caller only classifies the change (`ddd diff`): nothing is written,
     *  so a NOT NULL add without a backfill is derived rather than refused. */
    classifyOnly?: boolean;
  },
): MigrationStep[] {
  if (baseline === null) return steps; // Initial migration — nothing pre-exists.

  // Prev column-type lookup (for rename type-equality), qualified with a
  // bare-name fallback mirroring `matchTables`.
  const prevByQ = new Map<string, TableShape>();
  const prevByBare = new Map<string, TableShape[]>();
  for (const t of baseline.tables) {
    prevByQ.set(qkey(t.schema, t.name), t);
    const arr = prevByBare.get(t.name) ?? [];
    arr.push(t);
    prevByBare.set(t.name, arr);
  }
  const prevTable = (schema: string | undefined, table: string): TableShape | undefined => {
    const t = prevByQ.get(qkey(schema, table));
    if (t) return t;
    const cands = prevByBare.get(table);
    return cands && cands.length === 1 ? cands[0] : undefined;
  };
  const prevCol = (
    schema: string | undefined,
    table: string,
    col: string,
  ): ColumnShape | undefined => prevTable(schema, table)?.columns.find((c) => c.name === col);
  // The `kind` discriminator arriving on a TPH base's table is the first
  // shared-table subtype appearing.  Until then the base was childless, and a
  // childless base's table has no write path (the base is abstract and nothing
  // shares the table), so the table is empty and the NOT NULL add applies as
  // is.  It is not lent a default: a stray row would fail the add loudly rather
  // than be stamped with a subtype it never was.
  const addsFirstDiscriminator = (s: MigrationStep): boolean =>
    s.op === "addColumn" &&
    s.column.name === "kind" &&
    prevTable(s.schema, s.table)?.inheritance?.strategy === "sharedTable";

  // Index the declared backfills FIRST — the rename heuristic below has to
  // consult them (F-018), not just the weaving pass further down.  Keyed by
  // qualified table + column, exactly as the weave reads them.
  const backfillByCol = new Map<string, ResolvedBackfill>();
  for (const b of opts.backfills ?? []) {
    backfillByCol.set(`${qkey(b.schema, b.table)}.${b.column}`, b);
  }
  const owners = ownerTenantFills(steps);
  for (const { fill } of owners) {
    const key = `${qkey(fill.schema, fill.table)}.${fill.column}`;
    if (!backfillByCol.has(key)) backfillByCol.set(key, fill);
  }
  const backfillFor = (
    schema: string | undefined,
    table: string,
    column: string,
  ): ResolvedBackfill | undefined => backfillByCol.get(`${qkey(schema, table)}.${column}`);

  // Rename detection: a table with EXACTLY one dropColumn + one addColumn of
  // identical type AND nullability is an unambiguous rename → collapse to a
  // single `renameColumn` (non-destructive).  Anything else stays drop+add and
  // falls under the gate below.
  //
  // The heuristic is a GUESS, and structurally it cannot be anything else: a
  // rename (`binLocation` → `binCode`) and an unrelated drop+add (drop
  // `binCode`, add `supplierRef`) produce a byte-identical diff — one
  // dropColumn, one addColumn, same type, one table.  Guessing wrong is not a
  // failed migration, it is SILENT MISATTRIBUTION: every row's bin code
  // becomes its supplier reference, which on an audited system is worse than
  // losing the column outright.  So the collapse only fires where the author
  // has given NO contrary signal, and any contrary signal wins — the wrong
  // call in the safe direction costs one declared `migration "…" { A.old ->
  // new }` line and an exit code; the wrong call in the other direction costs
  // a corrupted production table nobody is told about.
  //
  // Three contrary signals.  The first says the two columns are not even the
  // same SHAPE; the other two are the author positively asserting the added
  // column is NEW (a renamed column arrives carrying its own data, so neither
  // statement would mean anything about it).  In source order below:
  //
  //   0. a NULLABILITY mismatch between the dropped and added columns — see
  //      the note at the check itself (it is the one that has to read the
  //      baseline column, so it sits after the type comparison);
  //
  //   1. a declared `migration "…" { Agg.newField := <expr> }` BACKFILL on the
  //      added column — the documented rule ("a backfilled add is an explicit
  //      new column, never treated as a rename", docs/migrations.md), which
  //      this pass previously did not implement at all: the weave ran AFTER
  //      the collapse and never got the chance to see the add, so the backfill
  //      was discarded on top of the misattribution (F-018);
  //   2. a scalar-literal FIELD DEFAULT on the added column (`supplierRef:
  //      string = "NO-SUPPLIER"`, M-T2.16's `addColumnDefault`) — the same
  //      assertion in the standing form. Collapsing it would both misattribute
  //      the old column's rows AND drop the declared value for them on the
  //      floor.
  //
  // Neither signal turns into data loss when the author DID mean a rename: the
  // uncollapsed dropColumn is destructive, so the run aborts and names the
  // explicit-rename remedy instead of writing anything.
  const dropByTable = new Map<string, MigrationStep[]>();
  const addByTable = new Map<string, MigrationStep[]>();
  for (const s of steps) {
    if (s.op === "dropColumn") {
      const k = qkey(s.schema, s.table);
      (dropByTable.get(k) ?? dropByTable.set(k, []).get(k)!).push(s);
    } else if (s.op === "addColumn") {
      const k = qkey(s.schema, s.table);
      (addByTable.get(k) ?? addByTable.set(k, []).get(k)!).push(s);
    }
  }
  const collapsed = new Set<MigrationStep>();
  const renameFor = new Map<MigrationStep, MigrationStep>(); // addColumn step → renameColumn step
  for (const [k, drops] of dropByTable) {
    const adds = addByTable.get(k) ?? [];
    if (drops.length !== 1 || adds.length !== 1) continue;
    const d = drops[0]!;
    const a = adds[0]!;
    if (d.op !== "dropColumn" || a.op !== "addColumn") continue;
    // Contrary signal (1): the author declared a backfill for the added column.
    if (backfillFor(a.schema, a.table, a.column.name)) continue;
    // Contrary signal (2): the added column carries a scalar-literal field
    // default, i.e. a declared value for the rows that already exist.
    if (a.column.addColumnDefault !== undefined) continue;
    const dropped = prevCol(d.schema, d.table, d.name);
    if (!dropped || !columnTypeEqual(dropped.type, a.column.type)) continue;
    // Contrary signal (3): the two columns don't even agree on NULLABILITY.
    // A rename leaves the column's shape alone, so a NOT-NULL column becoming
    // a nullable one is a shape change on top of the name change — the same
    // family the docs already refuse to guess at ("a rename that also changes
    // type").  It matters more than it looks: `drop bin_code NOT NULL` +
    // `add note NULL` needs no backfill and no default to pass the other
    // gates, so without this it was the last shape that could still collapse
    // into a silent misattribution.  The explicit block handles a renaming
    // shape change — it emits the follow-on alterColumnNullable.
    if (dropped.nullable !== a.column.nullable) continue;
    collapsed.add(d);
    collapsed.add(a);
    renameFor.set(a, {
      op: "renameColumn",
      table: a.table,
      schema: a.schema,
      from: d.name,
      to: a.column.name,
      type: a.column.type,
    });
    // ANNOUNCE THE GUESS (F-3).  Everything above is about which shapes the
    // collapse may fire on; this is about the one it does fire on.  The three
    // contrary signals narrow the guess, they cannot eliminate it — a rename
    // and an unrelated drop+add of the same shape are byte-identical here, so
    // whatever the heuristic does, one of the two authors is not being served.
    // Before this, that author heard `0 error(s), 0 warning(s)` and shipped a
    // migration that moved their old column's rows under a new name.
    //
    // A WARNING, deliberately, not an error: the inference is load-bearing (an
    // unannounced real rename would otherwise lose its column) and every model
    // relying on it would break. The warning costs the correct author one line
    // of stderr and removes the "silent" from the incorrect author's
    // misattribution — which is the whole residual.
    opts.warnings?.push({
      code: "loom.migration-rename-inferred",
      module: opts.module,
      message: diagMessage("loom.migration-rename-inferred", {
        module: opts.module,
        from: `${qualifiedName(a.schema, a.table)}.${d.name}`,
        to: a.column.name,
      }),
    });
  }

  // Rebuild the step list, dropping collapsed drop/add pairs and inserting the
  // renameColumn where its addColumn was.
  const afterRename: MigrationStep[] = [];
  for (const s of steps) {
    if (collapsed.has(s)) {
      const rename = renameFor.get(s);
      if (rename) afterRename.push(rename);
      continue;
    }
    afterRename.push(s);
  }

  // Weave declared backfills (M-T2.3) — applies whether or not anything is
  // destructive.  A matching addColumn gains an UPDATE after it (and, when
  // the add was blocking, the add is split nullable-first with a SET NOT NULL
  // after the UPDATE); a matching NULL→NOT-NULL flip gains the UPDATE before
  // it.  Flips made safe this way are exempted from the gate below.
  // (`backfillByCol` / `backfillFor` are built above — the rename heuristic
  // needs them too.)
  const safeFlips = new Set<MigrationStep>();
  // Backfills applied as an add-with-DEFAULT rather than an UPDATE — consumed
  // all the same, so the discarded-backfill gate below must count them.
  const consumedConstant = new Set<string>();
  const weaveStep = (s: MigrationStep): MigrationStep[] => {
    if (s.op === "addColumn") {
      const b = backfillFor(s.schema, s.table, s.column.name);
      // A field's declared default is the column's permanent database default.
      // A declared backfill still decides what the EXISTING rows hold, so the
      // add is woven without the default and the default is laid down after.
      if (b && s.column.addColumnDefault !== undefined && s.column.default !== undefined) {
        const declared = s.column.default;
        const { default: _kept, ...bareColumn } = s.column;
        const woven = weaveStep({ ...s, column: bareColumn });
        let restored = false;
        const out = woven.map((o): MigrationStep => {
          if (o.op === "alterColumnDefault" && o.name === s.column.name && o.to === undefined) {
            restored = true;
            return { ...o, to: declared };
          }
          return o;
        });
        if (!restored) {
          out.push({
            op: "alterColumnDefault",
            table: s.table,
            schema: s.schema,
            name: s.column.name,
            from: undefined,
            to: declared,
          });
        }
        return out;
      }
      if (b?.constant && s.column.default === undefined) {
        // A constant backfill is laid down as the column's DEFAULT for the
        // width of this migration: `ADD COLUMN … DEFAULT <c> [NOT] NULL`, then
        // `DROP DEFAULT` — the field-default pair below.  On PG11+ an ADD
        // COLUMN with a non-volatile default is a catalog-only change: every
        // existing row reads the stored default without being rewritten, so
        // the ACCESS EXCLUSIVE lock lasts milliseconds.  The UPDATE path holds
        // that lock while it writes every row of the table.  Same final
        // column, same stored value, and no `SET NOT NULL` scan either: the
        // column is NOT NULL from the moment it exists.
        consumedConstant.add(`${qkey(s.schema, s.table)}.${s.column.name}`);
        const withDefault: ColumnShape = { ...s.column, default: b.valueSql };
        const add: MigrationStep = s.fk
          ? { op: "addColumn", table: s.table, schema: s.schema, column: withDefault, fk: s.fk }
          : { op: "addColumn", table: s.table, schema: s.schema, column: withDefault };
        return [
          add,
          {
            op: "alterColumnDefault",
            table: s.table,
            schema: s.schema,
            name: s.column.name,
            from: b.valueSql,
            to: undefined,
          },
        ];
      }
      if (b) {
        const blocking = isBlockingNotNullAdd(s);
        const addCol: ColumnShape = blocking ? { ...s.column, nullable: true } : s.column;
        const add: MigrationStep = s.fk
          ? { op: "addColumn", table: s.table, schema: s.schema, column: addCol, fk: s.fk }
          : { op: "addColumn", table: s.table, schema: s.schema, column: addCol };
        // The column arrives nullable in the DDL transaction; the fill and
        // the NOT NULL proof run after it commits (`renderLockSafeBackfill`),
        // so the table's ACCESS EXCLUSIVE lock lasts only for the ADD COLUMN.
        return [
          add,
          {
            op: "backfillColumn",
            table: s.table,
            schema: s.schema,
            column: s.column.name,
            valueSql: b.valueSql,
            onlyNull: true,
            outsideTransaction: true,
            ...(blocking ? { setNotNull: true as const } : {}),
          },
        ];
      }
      // No declared backfill.  A field's `.ddd` default is already the
      // column's `default` (`columnsForField`), so the add above carries it and
      // Postgres fills every existing row in the one statement; the default
      // stays, so a writer outside Loom that omits the column takes the model's
      // value.  A declared backfill wins for the existing rows (the branch
      // above): only a block can express the per-row forms a column default
      // cannot hold.
      //
      // A NOT NULL inline-collection column (`tags: string[]`, `skills:
      // Skill[]` → a Postgres array) needs no declared default: its empty
      // value is derivable from the column type alone, and an empty
      // collection is the only value every pre-existing row can honestly
      // hold.  It rides an add-WITH-DEFAULT → DROP DEFAULT pair (as does a
      // capability's fill), so the column ends up identical to a fresh
      // `CREATE TABLE`; the empty value is not a model default.
      const addDefault = s.column.addColumnDefault ?? emptyCollectionDefault(s.column);
      if (isBlockingNotNullAdd(s) && addDefault !== undefined) {
        const lit = addDefault;
        const withDefault: ColumnShape = { ...s.column, default: lit };
        const add: MigrationStep = s.fk
          ? { op: "addColumn", table: s.table, schema: s.schema, column: withDefault, fk: s.fk }
          : { op: "addColumn", table: s.table, schema: s.schema, column: withDefault };
        return [
          add,
          {
            op: "alterColumnDefault",
            table: s.table,
            schema: s.schema,
            name: s.column.name,
            from: lit,
            to: undefined,
          },
        ];
      }
      return [s];
    }
    if (s.op === "alterColumnNullable" && !s.nullable) {
      const b = backfillFor(s.schema, s.table, s.name);
      if (b) {
        safeFlips.add(s);
        // The flip rides the backfill: filled and proved NOT NULL outside the
        // DDL transaction (`renderLockSafeBackfill`).
        return [
          {
            op: "backfillColumn",
            table: s.table,
            schema: s.schema,
            column: s.name,
            valueSql: b.valueSql,
            onlyNull: true,
            outsideTransaction: true,
            setNotNull: true,
          },
        ];
      }
      if (opts.sqlBefore?.().some((sql) => namesColumn(sql, s.table, s.name))) safeFlips.add(s);
      if (
        opts.filled?.some(
          (f) => f.schema === s.schema && f.table === s.table && f.column === s.name,
        )
      )
        safeFlips.add(s);
      return [s];
    }
    return [s];
  };
  const woven = ownersFirst(afterRename.flatMap(weaveStep), owners);

  // A declared backfill must never be silently discarded (F-018 §4).
  //
  // A backfill is LEGITIMATELY inert once its column is baked into the
  // baseline — that is the documented ledger-inert property, and the reason a
  // `migration` block can stay in the source forever without re-running.  So
  // this gate does NOT fire on "nothing matched"; it fires on the strictly
  // narrower shape that can only be a bug: the column is NOT in the baseline
  // (so it is arriving in THIS migration), it is not arriving as the target of
  // a declared rename (where the data comes with it and the backfill is a
  // deliberate no-op), and yet nothing consumed the step.  That is precisely
  // what the pre-fix rename collapse produced — the addColumn the weave was
  // waiting for had already been rewritten into a renameColumn — and it is the
  // invariant that keeps any future pass from re-opening the same hole
  // silently.
  // Only a rename the DIFF declared (an explicit `migration { A.old -> new }`
  // block) excuses a backfill on the new name — the data arrives with the
  // column, so the step is a deliberate no-op.  A rename this pass INVENTED
  // (`renameFor`) must not excuse anything: swallowing the addColumn a backfill
  // was waiting for is precisely the F-018 bug, so this stays an independent
  // backstop even if the heuristic's own guards are ever bypassed.
  const invented = new Set<MigrationStep>(renameFor.values());
  const renamedInto = new Set<string>();
  for (const s of woven) {
    if (s.op === "renameColumn" && !invented.has(s)) {
      renamedInto.add(`${qkey(s.schema, s.table)}.${s.to}`);
    }
  }
  const consumed = new Set<string>(consumedConstant);
  for (const s of woven) {
    if (s.op === "backfillColumn") consumed.add(`${qkey(s.schema, s.table)}.${s.column}`);
  }
  // Tables this migration (re)creates or renames away carry no surviving rows
  // under their baseline identity, so a backfill against them is inert for the
  // same reason a first-run one is — notably the M-T2.4 RESHAPE path, where the
  // old table becomes `<t>__pre_reshape` and the new shape is created empty
  // (the data move is the operator's TODO).  Excluding them keeps this gate on
  // the one shape that is always a bug: a table that SURVIVES, gaining a column
  // whose declared value nothing runs.
  const reborn = new Set<string>();
  for (const s of woven) {
    if (s.op === "createTable") reborn.add(qkey(s.table.schema, s.table.name));
    else if (s.op === "renameTable") reborn.add(qkey(renamedFromSchema(s), s.from));
  }
  const discarded = (opts.backfills ?? []).filter((b) => {
    const key = `${qkey(b.schema, b.table)}.${b.column}`;
    if (consumed.has(key) || renamedInto.has(key)) return false;
    if (reborn.has(qkey(b.schema, b.table))) return false;
    // Baseline must HAVE the table but NOT the column — anything else is the
    // inert case (column already there, or the whole table created this run).
    let t = prevByQ.get(qkey(b.schema, b.table));
    if (!t) {
      const cands = prevByBare.get(b.table);
      if (cands && cands.length === 1) t = cands[0];
    }
    if (!t) return false;
    return !t.columns.some((c) => c.name === b.column);
  });
  if (discarded.length > 0) throw new MigrationBackfillDiscardedError(opts.module, discarded);

  // Classify what remains.  A NULL→NOT-NULL flip without a backfill joins
  // the destructive set (it fails at apply time on any row holding NULL) —
  // M-T2.3 closes what was previously an ungated apply-time failure.
  const destructive = woven.filter(
    (s) =>
      s.op === "dropTable" ||
      s.op === "dropColumn" ||
      // A column type change is destructive: it emits `ALTER COLUMN ... TYPE t
      // USING col::t`, which fails at apply time on any row that doesn't cast
      // (`string -> int` on a non-numeric value) or silently truncates
      // (`decimal -> int`).  ONE carve-out since #2575 gave the decimal family
      // widths: a provably-total decimal widening (`decimalBoundWidens`) — the
      // cast can neither fail nor change a value, e.g. money NUMERIC(19,4) →
      // unbounded decimal.  The reverse (incl. the pre-#2575 money catch-up,
      // where an unbounded column becomes NUMERIC(19,4)) stays gated: Postgres
      // rounds >4-dp rows and errors past 15 integer digits, and pre-#2575
      // columns hold exactly such rows (#2549) — so that one-time catch-up is
      // a deliberate, reviewed `--allow-destructive` step, not a silent one.
      // Wrapping a scalar into a one-element list cannot fail either.
      (s.op === "alterColumnType" && !s.wrap && !decimalBoundWidens(s.from, s.to)) ||
      (isBlockingNotNullAdd(s) && !addsFirstDiscriminator(s)) ||
      // A foreign key on stored rows fails the migration at the first one
      // naming a row that does not exist.
      (s.op === "addForeignKey" &&
        !keyHeldBeforeRename(s, steps, baseline) &&
        !keyWidenedByTenant(s, owners, steps, baseline)) ||
      (s.op === "alterColumnNullable" && !s.nullable && !safeFlips.has(s)),
  );
  if (destructive.length > 0 && !opts.allowDestructive) {
    // Prefer the honest rename-aware diagnostic when the destructive delta is
    // rename-SHAPED: a table carrying BOTH a leftover dropColumn AND a leftover
    // (non-backfilled) addColumn is exactly what the one-drop-one-add-same-type
    // heuristic could not collapse — a rename+type-change or two-at-once.
    // Reporting it as the generic destructive listing hides the safe remedy
    // (declare the rename) and reads as an intentional drop.  A backfilled add
    // is an explicit new column, never a rename, so it is excluded.
    const byTable = new Map<string, { table: string; drops: string[]; adds: string[] }>();
    const bucketFor = (schema: string | undefined, table: string) => {
      const k = qkey(schema, table);
      let e = byTable.get(k);
      if (!e) {
        e = { table, drops: [], adds: [] };
        byTable.set(k, e);
      }
      return e;
    };
    for (const s of woven) {
      if (s.op === "dropColumn") bucketFor(s.schema, s.table).drops.push(s.name);
    }
    for (const s of woven) {
      if (s.op === "addColumn" && !backfillFor(s.schema, s.table, s.column.name)) {
        const e = byTable.get(qkey(s.schema, s.table));
        if (e && e.drops.length > 0) e.adds.push(s.column.name);
      }
    }
    const renamePairs = [...byTable.values()].filter((e) => e.adds.length > 0);
    if (renamePairs.length > 0) {
      throw new MigrationAmbiguousRenameError(opts.module, destructive, renamePairs);
    }
    throw new MigrationDestructiveError(opts.module, destructive, woven);
  }
  if (destructive.length === 0) return woven;

  // The flag accepts losing data; it cannot make SQL that fails run.  A NOT
  // NULL add with no value for the rows already there, and a flip to NOT NULL
  // over rows that may hold NULL, fail on stored rows and leave the service
  // restarting, so each needs a backfill either way.
  if (!opts.classifyOnly) {
    const unfillable = destructive.filter(
      (s) =>
        (isBlockingNotNullAdd(s) && !addsFirstDiscriminator(s)) ||
        (s.op === "alterColumnNullable" && !s.nullable && !safeFlips.has(s)),
    );
    if (unfillable.length > 0) {
      throw new MigrationBackfillRequiredError(opts.module, unfillable, opts.fieldOf);
    }
  }

  // --allow-destructive: rewrite each blocking NOT-NULL add into the safe
  // three-step sequence and prefix each unbackfilled flip with the TODO
  // marker; drops pass through unchanged.
  return woven.flatMap((s): MigrationStep[] => {
    if (s.op === "alterColumnNullable" && !s.nullable && !safeFlips.has(s)) {
      return [
        {
          op: "sqlComment",
          comment: `TODO backfill ${qualifiedName(s.schema, s.table)}.${s.name} before it is set NOT NULL (a migration-block backfill makes this non-destructive: <Agg>.<field> = <value>)`,
        },
        s,
      ];
    }
    if (!isBlockingNotNullAdd(s) || s.op !== "addColumn" || addsFirstDiscriminator(s)) return [s];
    const nullableCol: ColumnShape = { ...s.column, nullable: true };
    const add: MigrationStep = s.fk
      ? { op: "addColumn", table: s.table, schema: s.schema, column: nullableCol, fk: s.fk }
      : { op: "addColumn", table: s.table, schema: s.schema, column: nullableCol };
    return [
      add,
      {
        op: "sqlComment",
        comment: `TODO backfill ${qualifiedName(s.schema, s.table)}.${s.column.name} before it is set NOT NULL`,
      },
      {
        op: "alterColumnNullable",
        table: s.table,
        schema: s.schema,
        name: s.column.name,
        type: s.column.type,
        nullable: false,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Reshape detection (M-T2.4).
// ---------------------------------------------------------------------------

/** Suffix for the archival copy a reshape leaves behind under
 *  --allow-destructive: the old-shape table is renamed to
 *  `<table>__pre_reshape` (kept for the data move, NOT dropped). */
const RESHAPE_BACKUP_SUFFIX = "__pre_reshape";

/** Whether `name` is a reshape's backup table. */
export function isReshapeBackup(name: string): boolean {
  return /__pre_reshape(_\d+)?$/.test(name);
}

/** The backup name for `table`: numbered when an earlier reshape's backup of
 *  the same table is still held. */
function reshapeBackupName(table: TableShape, baseline: SchemaSnapshot | null): string {
  const taken = new Set((baseline?.tables ?? []).map((t) => qkey(t.schema, t.name)));
  let name = `${table.name}${RESHAPE_BACKUP_SUFFIX}`;
  for (let n = 2; taken.has(qkey(table.schema, name)); n++) {
    name = `${table.name}${RESHAPE_BACKUP_SUFFIX}_${n}`;
  }
  return name;
}

/** One detected reshape — a saving-shape or inheritance-strategy flip. */
interface ReshapeEvent {
  /** Human-readable summary for the error message: the flip, plus the owned
   *  child tables it backs up. */
  description: string;
  /** The flip alone, for the per-table TODO recipe. */
  summary: string;
  /** The BASELINE tables to preserve as `__pre_reshape` backups: the reshaped
   *  root table(s) first, then every owned child table the new shape no
   *  longer has (see {@link ownedChildBackups}). */
  backups: TableShape[];
}

/** The baseline tables OWNED by `roots` that the next schema no longer has:
 *  part tables, value-collection child tables and association join tables —
 *  every dropped table holding an `ON DELETE CASCADE` FK to a root, or
 *  (transitively) to another such child.  A reshape that folds the children
 *  into the root (`shape: document` / `embedded`) leaves them in the
 *  `dropped` set, and their rows are as much the aggregate's data as the
 *  root's, so they are backed up alongside it rather than dropped.  The
 *  cascade test is what makes a table OWNED: an `X id` cross-aggregate FK is
 *  `restrict`, so another aggregate dropped in the same generation is not
 *  swept in.  FK targets resolve within the child's own schema, matching
 *  `orderTablesByFkDependency`. */
function ownedChildBackups(
  roots: readonly TableShape[],
  dropped: readonly TableShape[],
): TableShape[] {
  const owners = new Set(roots.map((t) => qkey(t.schema, t.name)));
  const out: TableShape[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of dropped) {
      const self = qkey(t.schema, t.name);
      if (owners.has(self)) continue;
      const owned = t.foreignKeys.some(
        (fk) => fk.onDelete === "cascade" && owners.has(qkey(t.schema, fk.refTable)),
      );
      if (!owned) continue;
      owners.add(self);
      out.push(t);
      grew = true;
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Raised when a delta reshapes a table — a saving-shape flip
 *  (relational↔document↔embedded) or an inheritance-strategy flip (TPH↔TPC) —
 *  and --allow-destructive is off.  A reshape is a full-table data move the
 *  column diff can't express, so it gets this DEDICATED error (code
 *  `loom.migration-shape-change`) instead of the generic destructive listing. */
export class MigrationShapeChangeError extends Error {
  readonly code = "loom.migration-shape-change";
  constructor(
    readonly module: string,
    readonly reshapes: readonly string[],
  ) {
    super(
      `migration for module "${module}" reshapes ${reshapes.length} table(s):\n` +
        reshapes.map((r) => `  - ${r}`).join("\n") +
        `\nA shape/strategy flip is a full-table data move the column diff can't express. ` +
        `Record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\` for the safe reshape: the ` +
        `old table and every owned child table the new shape drops (parts, value collections, ` +
        `join tables) are renamed to <table>${RESHAPE_BACKUP_SUFFIX} (kept, NOT dropped) and the ` +
        `new shape is created empty, with a TODO recipe to copy the data across (INSERT … ` +
        `SELECT). The backup is dropped by a later entry of its own, once the rows are copied.`,
    );
    this.name = "MigrationShapeChangeError";
  }
}

/** Raised when a context whose chain records `rowSecurity:` no longer says it, or is
 *  handed a table of one that does.  No flag accepts it: nothing would take the
 *  policies away. */
export class MigrationRowSecurityError extends Error {
  readonly code = "loom.migration-row-security-dropped";
  constructor(module: string) {
    super(diagMessage("loom.migration-row-security-dropped", { module }));
    this.name = "MigrationRowSecurityError";
  }
}

/** The FK re-point steps for every table that survives a reshape while
 *  holding an FK into a reshaped (backed-up) table: the baseline FK of the
 *  column is dropped and the next schema's FK on the same
 *  column is added `NOT VALID`.  A column whose FK is gone from the next
 *  schema is left to the ordinary column diff. */
function reshapeFkRepoints(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
  reshapes: readonly ReshapeEvent[],
): { steps: MigrationStep[]; repointed: Set<string> } {
  const repointed = new Set<string>();
  if (!baseline) return { steps: [], repointed };
  const backedUp = new Set(reshapes.flatMap((r) => r.backups.map((b) => qkey(b.schema, b.name))));
  const out: MigrationStep[] = [];
  for (const t of baseline.tables) {
    if (backedUp.has(qkey(t.schema, t.name))) continue;
    const after = next.tables.find((n) => n.name === t.name && n.schema === t.schema);
    if (!after) continue;
    for (const fk of t.foreignKeys) {
      if (!backedUp.has(qkey(t.schema, fk.refTable))) continue;
      const nextFk = after.foreignKeys.find((f) => f.column === fk.column);
      if (!nextFk) continue;
      repointed.add(repointKey(t.schema, t.name, fk.column));
      const table = qualifiedSql(t.schema, t.name);
      const constraint = quoteIdent(`${t.name}_${fk.column}_fkey`);
      // Found by column: a key added with its column, or carried through a
      // rename, has another name.
      out.push(
        { op: "sqlExec", sql: renderDropForeignKey(t.name, t.schema, fk.column) },
        {
          op: "sqlExec",
          sql:
            `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} FOREIGN KEY (${quoteIdent(fk.column)}) ` +
            `REFERENCES ${qualifiedSql(t.schema, nextFk.refTable)} ON DELETE ` +
            `${nextFk.onDelete === "cascade" ? "CASCADE" : "RESTRICT"} NOT VALID;`,
        },
      );
    }
  }
  return { steps: out, repointed };
}

/** The ordinary diff's steps without its own key changes on the columns
 *  `reshapeFkRepoints` re-points: it would add the key validated, which the
 *  stored rows fail until the data move has run. */
function withoutRepointedKeys(
  steps: MigrationStep[],
  repointed: ReadonlySet<string>,
): MigrationStep[] {
  if (repointed.size === 0) return steps;
  return steps.filter((s) => {
    if (s.op !== "dropForeignKey" && s.op !== "addForeignKey") return true;
    const column = s.op === "addForeignKey" ? s.fk.column : s.column;
    return !repointed.has(repointKey(s.schema, s.table, column));
  });
}

const repointKey = (schema: string | undefined, table: string, column: string): string =>
  `${qkey(schema, table)}#${column}`;

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const qualifiedSql = (schema: string | undefined, name: string): string =>
  schema ? `${quoteIdent(schema)}.${quoteIdent(name)}` : quoteIdent(name);

/** Detect table reshapes between the baseline snapshot and the next schema
 *  (M-T2.4).  Two mechanisms:
 *
 *   A) **Saving-shape flip** — a table matched by name whose `savingShape`
 *      stamp changed (relational→document, …).  The columns churn wildly (a
 *      relational row becomes `(id, data, version)`), so the naive diff would
 *      drop+add half the columns.
 *   B) **Inheritance-strategy flip** (TPH↔TPC) — the table NAMES change (one
 *      shared base table ↔ one table per concrete), so there is no matched
 *      pair.  Group this generation's dropped + created inheritance tables by
 *      their ROOT-base stamp and compare strategies.
 *
 *  Both fire only when the BASELINE table carries the relevant stamp — an
 *  unstamped baseline (a pre-M-T2.4 snapshot) isn't compared, so the flip falls
 *  to the generic destructive gate exactly as before (backward-compatible
 *  grace).  Returns [] on an Initial migration (nothing pre-exists). */
export function detectReshapes(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
): ReshapeEvent[] {
  if (baseline === null) return [];
  const events: ReshapeEvent[] = [];
  const { pairs, dropped, created } = matchTables(baseline.tables, next.tables);

  // A) Saving-shape flip on a matched table.
  for (const [prev, nextT] of pairs) {
    if (
      prev.savingShape !== undefined &&
      nextT.savingShape !== undefined &&
      prev.savingShape !== nextT.savingShape
    ) {
      events.push(
        reshapeEvent(
          `${qualifiedName(prev.schema, prev.name)}: saving shape ${prev.savingShape} → ${nextT.savingShape}`,
          [prev],
          dropped,
        ),
      );
    }
  }

  // B) Inheritance-strategy flip, grouped by ROOT base (names change → no pair).
  const droppedByBase = new Map<string, { strategy: string; tables: TableShape[] }>();
  for (const t of dropped) {
    if (!t.inheritance) continue;
    const g = droppedByBase.get(t.inheritance.base) ?? {
      strategy: t.inheritance.strategy,
      tables: [],
    };
    g.tables.push(t);
    droppedByBase.set(t.inheritance.base, g);
  }
  const createdStrategyByBase = new Map<string, string>();
  for (const t of created) {
    if (t.inheritance) createdStrategyByBase.set(t.inheritance.base, t.inheritance.strategy);
  }
  for (const [base, g] of droppedByBase) {
    const toStrategy = createdStrategyByBase.get(base);
    if (toStrategy && toStrategy !== g.strategy) {
      events.push(
        reshapeEvent(`inheritance "${base}": ${g.strategy} → ${toStrategy}`, g.tables, dropped),
      );
    }
  }
  return events;
}

/** One reshape event: `roots` plus their dropped owned children, all backed
 *  up.  The description names the children so the gate's listing says every
 *  table the reshape moves aside, not just the root. */
function reshapeEvent(
  summary: string,
  roots: readonly TableShape[],
  dropped: readonly TableShape[],
): ReshapeEvent {
  const children = ownedChildBackups(roots, dropped);
  const description =
    children.length === 0
      ? summary
      : `${summary} (owned child table(s) ${children.map((c) => qualifiedName(c.schema, c.name)).join(", ")} backed up too)`;
  return { description, summary, backups: [...roots, ...children] };
}

export interface BuildMigrationsOptions {
  /** When true, destructive deltas (dropColumn / dropTable, and NOT-NULL
   *  column adds without a default on a previously-existing table) are
   *  ALLOWED — a NOT-NULL add is rewritten into the safe
   *  add-nullable / backfill-TODO / SET NOT NULL sequence, and drops pass
   *  through.  When false (the default), any such step raises a
   *  {@link MigrationDestructiveError} naming the offending steps so the
   *  operator makes the call deliberately (the CLI `--allow-destructive`
   *  flag).  First-run (Initial) migrations are always exempt — nothing
   *  pre-exists to destroy. */
  /** Keep the backup tables of earlier reshapes in the schema, so their drop
   *  is not derived.  They hold the only copy of the rows until the data move
   *  has run; `pendingMigrations` decides when their drop is asked for. */
  holdReshapeBackups?: boolean;
  allowDestructive?: boolean;
  /** Schema-evolution rename intents (M-T2.1), lowered from top-level
   *  `migration { rename ... }` blocks.  Each module filters these to its own
   *  contexts and folds them into the diff, so a renamed column produces an
   *  explicit `renameColumn` instead of the data-losing drop+add.  Empty /
   *  omitted for models with no migration block. */
  renameIntents?: readonly RenameIntentIR[];
  /** The renamed fields of the caller's stored copy; the plan's list when
   *  omitted. */
  callerCopyRenames?: readonly PrincipalCopyRename[];
  /** Table steps — `Old -> New` (rename) and `A.Old -> B.New` (move to
   *  another context).  Each resolves to the module that owns its target and
   *  folds into that module's diff as `renameTable` steps for the target's
   *  tables plus the owned-child cascade, so a rename or move is a clean set of
   *  renames instead of the data-losing drop+recreate.  Empty / omitted for
   *  models with no table step. */
  tableRenameIntents?: readonly TableRenameIntentIR[];
  /** Backfill intents (M-T2.3) — `Agg.field := <expr>`.  Each module resolves
   *  its own and weaves them into the policy pass: a NOT-NULL add (or a
   *  NULL→NOT-NULL flip) with a matching backfill becomes the safe
   *  add-nullable → UPDATE → SET NOT NULL sequence WITHOUT tripping the
   *  destructive gate.  Naturally ledger-inert (fires only when the diff
   *  carries the matching structural step). */
  backfillIntents?: readonly BackfillIntentIR[];
  /** Raw `sql "…"` steps (M-T2.3), in declaration order.  Emitted exactly
   *  once — the snapshot's `appliedDataMigrations` records each emitted
   *  `"<block>#<index>"` key — after the generation's structural steps, on
   *  the module the owning block's other intents pin (or the system's single
   *  owner module; ambiguous scope raises {@link MigrationSqlScopeError}). */
  sqlSteps?: readonly SqlStepIR[];
  /** Enum value renames (`Status.Draft -> Pending`), in declaration order.
   *  Each module whose schema stores the enum emits one data UPDATE per
   *  storing column, exactly once (ledger key `"<block>#<index>"`), after the
   *  generation's structural steps — the re-added CHECK already admits the
   *  new value — and ahead of its trailing `sql` steps.  A not-yet-applied
   *  rename also covers its old value's removal from the enum's CHECK, which
   *  is otherwise refused ({@link MigrationEnumNarrowedError}). */
  enumValueRenameIntents?: readonly EnumValueRenameIntentIR[];
  /** Sink for the non-fatal diagnostics the derivation raises — currently only
   *  `loom.migration-rename-inferred`, announcing the drop+add → RENAME guess
   *  (F-3).  A caller that omits it loses the warnings, which is why the two
   *  production callers (`src/system/index.ts`, and through it the CLI) pass
   *  one: the guess is still made either way, and being unable to hear about it
   *  was the whole defect. */
  warnings?: MigrationWarning[];
  /** Sink for the refusals the destructive gate raises with
   *  `allowDestructive` off.  When given, a module the gate refuses — a
   *  destructive step or a reshape — does not throw: its error is pushed here
   *  and that module is derived as under `allowDestructive`, so the caller
   *  learns EVERY refusing module (and still sees the steps) instead of only
   *  the first.  This is how `ddd diff` reads breaking-for-data from the gate
   *  without re-deciding it. */
  destructiveRefusals?: (MigrationDestructiveError | MigrationShapeChangeError)[];
  /** The authored initial fills of folded projections. */
  projectionFillIntents?: readonly ProjectionFillIntentIR[];
  /** Set when the derivation is being RECORDED (`migrate add`): a folded
   *  projection new to a recorded chain with no fill step is refused. */
  requireProjectionFill?: boolean;
}

/** One resolved column rename (M-T2.1).  `from`/`to` are already snake-cased
 *  column names; `table` + `schema` identify the relation it applies to so
 *  `diffSchema` can index it internally (callers never construct the builder's
 *  opaque schema-qualified key). */
export interface TableColumnRename {
  table: string;
  schema?: string;
  from: string;
  to: string;
  /** The field names as the step declares them, which is how JSON keys are
   *  spelled.  Absent on a rename no step declares. */
  fromField?: string;
  toField?: string;
  /** The model still declares the old name: its column is a new one. */
  kept?: true;
}

/** One resolved table rename (M-T2.1) — the bare (unqualified) old + new table
 *  names and the Postgres schema the table ends up in.  `fromSchema` is set on
 *  a cross-context MOVE only: the schema the table lives in before (`null` =
 *  the default search-path schema).  `diffSchema` applies it against the
 *  baseline (only when the old relation actually exists) so a renamed or
 *  moved table pairs with its new self instead of dropping + recreating. */
export interface ResolvedTableRename {
  from: string;
  to: string;
  schema?: string;
  fromSchema?: string | null;
}

/** One resolved backfill (M-T2.3): the physical target column + the
 *  pre-rendered Postgres value expression.  `table` already accounts for a
 *  TPH concrete (the root base's shared table). */
export interface ResolvedBackfill {
  table: string;
  schema?: string;
  column: string;
  valueSql: string;
  /** The value reads no column: the same for every row, so Postgres can hold
   *  it as a column DEFAULT.  An added column backfilled with a constant is
   *  laid down `ADD COLUMN … DEFAULT <c>` and the default dropped again — a
   *  catalog-only change on PG11+ — instead of the UPDATE over every row.
   *  Absent ⇒ treated as an expression (the UPDATE path). */
  constant?: boolean;
}

/** Raised when a raw `sql` migration step cannot be pinned to a single
 *  module: its block names no aggregate (so no module affinity) in a
 *  multi-module system, or its other steps span several modules.  Split the
 *  block per module (add a rename/backfill naming one of the module's
 *  aggregates, or keep one block per module) so the statement runs against
 *  the right database. */
export class MigrationSqlScopeError extends Error {
  readonly code = "loom.migration-sql-scope";
  constructor(
    readonly migration: string,
    readonly modules: readonly string[],
  ) {
    super(
      modules.length > 1
        ? diagMessage("loom.migration-sql-scope#several", {
            migration,
            contexts: modules.join(", "),
          })
        : diagMessage("loom.migration-sql-scope", { migration }),
    );
    this.name = "MigrationSqlScopeError";
  }
}

/** One module's derived generation, before the migration chain numbers it:
 *  a `MigrationsIR` without its `version`. */
export type MigrationDelta = Omit<MigrationsIR, "version">;

/** Whether a derivation has something the chain must record: a schema step, or
 *  a change to the stored events' shapes (no DDL, but the next generation's
 *  compatibility check reads it). */
export function deltaRecords(d: MigrationDelta): boolean {
  return (
    deltaPending(d) || (d.baseline !== null && storedShapes(d.baseline) !== storedShapes(d.next))
  );
}

/** Whether the chain lacks something `generate` must not render past.  A head
 *  recorded before the chain kept the shapes of JSON columns and shared tables
 *  says nothing about them: `migrate add` records them, and until then nothing
 *  is out of date. */
export function deltaPending(d: MigrationDelta): boolean {
  if (d.steps.length > 0) return true;
  if (d.baseline?.rowSecurity !== d.next.rowSecurity) return true;
  if (JSON.stringify(d.baseline?.storedEvents ?? []) !== JSON.stringify(d.next.storedEvents ?? []))
    return true;
  const kept = d.baseline === null ? [] : Object.entries(storedShapesOf(d.baseline));
  const now = storedShapesOf(d.next);
  return kept.some(([key, shape]) => shape !== now[key as keyof typeof now]);
}

/** The shapes a snapshot records beside its columns, spelled for comparison;
 *  a kind it does not record is absent. */
function storedShapesOf(s: SchemaSnapshot): {
  json?: string;
  concretes?: string;
  streams?: string;
} {
  const shared = s.tables.filter((t) => t.inheritance?.concretes !== undefined);
  return {
    ...(s.storedJson ? { json: JSON.stringify(s.storedJson) } : {}),
    ...(shared.length > 0
      ? { concretes: JSON.stringify(shared.map((t) => [t.schema, t.name, t.inheritance])) }
      : {}),
    ...(s.eventStreams ? { streams: JSON.stringify(s.eventStreams) } : {}),
  };
}

const storedShapes = (s: SchemaSnapshot): string => JSON.stringify(storedShapesOf(s));

export function buildMigrations(
  authored: EnrichedDeclaredSystemIR,
  snapshots: SnapshotStore,
  options: BuildMigrationsOptions = {},
): MigrationDelta[] {
  return inLanguageOf(authored, () => buildMigrationsIn(authored, snapshots, options)).map(
    withDeclaredEnums,
  );
}

/** `v` with every column's `enumOf` as the model spells it.  The steps are hashed
 *  into the ledger of an applied migration, so a namesake declared later in
 *  another context may not change them. */
function withDeclaredEnums<T>(v: T): T {
  if (typeof v !== "object" || v === null || v instanceof Map || v instanceof Set) return v;
  if (Array.isArray(v)) {
    const out = v.map(withDeclaredEnums);
    return out.every((x, i) => x === v[i]) ? v : (out as T);
  }
  let out: T = v;
  for (const [k, x] of Object.entries(v)) {
    const next = k === "enumOf" && typeof x === "string" ? bareValueName(x) : withDeclaredEnums(x);
    if (next !== x) out = { ...out, [k]: next };
  }
  return out;
}

function buildMigrationsIn(
  authored: EnrichedDeclaredSystemIR,
  snapshots: SnapshotStore,
  options: BuildMigrationsOptions = {},
): MigrationDelta[] {
  // The columns of a value object and the values of an enum are found by name.
  const sys = refuseTenancyRead(withUniqueValues(systemForSchema(authored)));
  const allowDestructive = options.allowDestructive ?? false;
  const out: MigrationDelta[] = [];
  // Raw-sql scope pinning (M-T2.3): a block's sql steps run on the module its
  // OTHER intents pin.  A block naming aggregates across several modules — or
  // none, in a multi-owner system — cannot be pinned and raises
  // MigrationSqlScopeError at the sql-filter below.
  const chains = migrationChains(sys);
  // Chains are keyed by `chainKey` (kind + name): a context and a deployable
  // may share a name.
  const keyOf = (u: MigrationChainUnit): string => chainKey(u.kind, u.name);
  // A chain's columns are named as the deployable that runs it names them.  One
  // chain's steps read only tables of its own database, so of its own naming.
  const inNamingOf = <T>(u: MigrationChainUnit, derive: () => T): T =>
    withColumnNaming(columnNamingOf(sys.deployables.find((d) => d.name === u.host)), derive);
  const nameOfKey = new Map(chains.map((u) => [keyOf(u), u.name]));
  const ctxModule = new Map<string, string>();
  for (const u of chains) if (u.kind === "context") ctxModule.set(u.name, keyOf(u));
  const blockModules = new Map<string, Set<string>>();
  const pin = (block: string, ctxName: string): void => {
    const mod = ctxModule.get(ctxName);
    if (!mod) return;
    (blockModules.get(block) ?? blockModules.set(block, new Set()).get(block)!).add(mod);
  };
  for (const ri of options.renameIntents ?? []) pin(ri.migration, ri.context);
  const sysContexts = sys.subdomains.flatMap((md) => md.contexts);
  for (const tr of options.tableRenameIntents ?? []) {
    const r = resolveTableStepTarget(sysContexts, tr);
    if (r.ok) pin(tr.migration, r.target.ctx.name);
  }
  for (const bi of options.backfillIntents ?? []) pin(bi.migration, bi.context);
  // A raw `sql` step with no other affinity runs on the system's one context
  // chain; a deployable chain records runtime tables, never authored sql.
  const contextKeys = chains.filter((u) => u.kind === "context").map(keyOf);
  // Per-block spent tracking for `loom.migration-block-applied`: a block is
  // spent when, in every module it touches, each of its steps is already
  // reflected in that module's BASELINE snapshot.  `judged` guards the
  // vacuous case — a block nothing resolved against is never called spent.
  const blockSpent = new Map<string, { judged: boolean; live: boolean }>();
  const markBlock = (block: string, spent: boolean): void => {
    const e = blockSpent.get(block) ?? { judged: false, live: false };
    e.judged = true;
    if (!spent) e.live = true;
    blockSpent.set(block, e);
  };
  // Binding-aware saving-shape resolver: resolve each aggregate's
  // effective shape via its (context, kind) resource binding so a
  // per-projection `shape:` override matches what the backend emitters
  // produce.  The owning context is passed in by IDENTITY from
  // `schemaFromModule` (not looked up by aggregate name), so two
  // same-named aggregates in sibling contexts resolve independently.
  const shapeOf = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): SavingShape =>
    effectiveSavingShape(agg, resolveResourceConfig(agg, ctx, sys));
  // Same binding-aware resolution for the Postgres schema each table
  // lands in — the owning context's schema (`snake(ctx.name)` default,
  // or the resource `schema:` override).  Matches what the EF /
  // Drizzle table mappings resolve, so the migration DDL creates the
  // exact schema-qualified relations the backends query at runtime.
  const schemaOf = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string | undefined =>
    resolveResourceConfig(agg, ctx, sys)?.schema;
  // Binding-aware manual-index resolver: the `index: [...]` specs on the
  // aggregate's (context, state) storage binding.
  const manualIndexesOf = (
    agg: EnrichedAggregateIR,
    ctx: EnrichedBoundedContextIR,
  ): readonly ManualIndexIR[] => [
    ...(onlyFrozenHosted(sys, ctx.name) ? frozenTenantIndexes(agg) : []),
    ...(resolveResourceForAggregate(agg, ctx, sys)?.manualIndexes ?? []),
  ];
  // Context-owned saga tables land in the context's schema (same resolver
  // the backend schema emitters use), not `public`.
  const contextSchemaOf = (ctx: EnrichedBoundedContextIR): string | undefined =>
    resolveContextSchema(ctx, sys);
  // The system as the deployable that hosts `ctx` sees it: the schema a context
  // chain records is the one that deployable's project reads.
  const hosts = contextHosts(sys);
  const hostViewOf = (ctx: EnrichedBoundedContextIR): EnrichedSystemIR => {
    const host = sys.deployables.find((d) => d.name === hosts.get(ctx.name));
    return host ? deployableView(sys, host) : contextView(sys, ctx.name);
  };
  // Every owning module's baseline and next schema, up front: a table step can
  // move tables between modules, so each module's derivation reads the others'
  // (a move finds its source tables in another module's baseline, and an event
  // log's fate depends on whether any module still declares it).
  const receivesDurable = (ctx: EnrichedBoundedContextIR): boolean =>
    contextReceivesDurable(ctx, hostViewOf(ctx));
  // The view the authored intents (renames, moves, backfills, enum renames)
  // resolve against: a context chain's own context, and nothing for a
  // deployable chain, whose runtime tables no intent names.
  const intentView = (u: MigrationChainUnit): EnrichedSubdomainIR =>
    u.kind === "context" ? u.module : { ...u.module, contexts: [] };
  const allSystemContexts = sys.subdomains.flatMap((md) => md.contexts);
  const keepsIdempotencyHost = (host: string | undefined): boolean => {
    const d = sys.deployables.find((x) => x.name === host);
    return d !== undefined && keepsIdempotencyStore(d, deployableView(sys, d));
  };
  const keepsRateLimitHost = (host: string | undefined): boolean => {
    const d = sys.deployables.find((x) => x.name === host);
    return d !== undefined && keepsRateLimits(d, sys);
  };
  const keepsSendResultHost = (host: string | undefined): boolean => {
    const d = sys.deployables.find((x) => x.name === host);
    return d !== undefined && keepsSendResults(d, deployableView(sys, d));
  };
  const keepsUploadHost = (host: string | undefined): boolean => {
    const d = sys.deployables.find((x) => x.name === host);
    return d !== undefined && recordsUploads(d, deployableView(sys, d));
  };
  // The tables a context's references hold a foreign key to in another
  // context (`crossContextForeignKeys`), as the writing deployable sees them.
  const crossContextRefs = (ctx: EnrichedBoundedContextIR): ReadonlyMap<string, string> => {
    const schemaOfTable = new Map<string, string>();
    const host = contextHosts(sys).get(ctx.name);
    const dep = sys.deployables.find((d) => d.name === host);
    if (!dep) return schemaOfTable;
    const frozen = factsFor(dep.platform)?.frozen !== false;
    for (const agg of ctx.aggregates) {
      for (const ref of crossContextForeignKeys(agg, ctx, allSystemContexts, {
        sys: deployableView(sys, dep),
        dep,
        frozen,
      })) {
        const producer = allSystemContexts.find((c) => c.name === ref.context)!;
        const target = producer.aggregates.find((a) => a.name === ref.target)!;
        const schema = schemaOf(target, producer) ?? contextSchemaOf(producer);
        if (schema !== undefined)
          schemaOfTable.set(`${ref.context}.${tableNameFor(ref.target)}`, schema);
      }
    }
    return schemaOfTable;
  };
  const fileIndexesOf = (ctx: EnrichedBoundedContextIR): readonly FileIndex[] => {
    const host = sys.deployables.find((d) => d.name === contextHosts(sys).get(ctx.name));
    if (!host) return [];
    const frozen = factsFor(host.platform)?.frozen !== false;
    return fileIndexes(ctx, { sys: deployableView(sys, host), host, frozen });
  };
  const recordedRenames = snapshots.columnRenames?.() ?? [];
  const baselineOf = new Map<string, SchemaSnapshot | null>();
  const nextOf = new Map<string, SchemaSnapshot>();
  for (const u of chains) {
    const key = keyOf(u);
    baselineOf.set(key, snapshots.read(key));
    // The `_timer` claim table sits in the database of the deployable that
    // runs the timer.
    const ownsIntervalTimer =
      u.kind === "deployable" &&
      (sys.timerSources ?? []).some(
        (ts) => ts.cadence.kind === "every" && timerOwner(sys, ts) === u.host,
      );
    nextOf.set(
      key,
      inNamingOf(u, () =>
        schemaFromModule(
          u.module,
          shapeOf,
          schemaOf,
          manualIndexesOf,
          contextSchemaOf,
          receivesDurable,
          ownsIntervalTimer,
          u.kind === "context" ? "context" : "runtime",
          u.kind === "deployable" && keepsIdempotencyHost(u.host),
          (ctx) => contextHasOutbox(ctx, hostViewOf(ctx)),
          systemTablesOfHost(sys, u.host),
          crossContextRefs,
          u.kind === "deployable" && keepsSendResultHost(u.host),
          u.kind === "deployable" && keepsRateLimitHost(u.host),
          u.kind === "deployable" && keepsUploadHost(u.host),
          fileIndexesOf,
          (ctx) => {
            if (onlyFrozenHosted(sys, ctx.name)) return "absent";
            const hosts = sys.deployables.filter((d) => d.contextNames.includes(ctx.name));
            return servedByLiveTargets(hosts.map((d) => d.platform)) ? "required" : "nullable";
          },
        ),
      ),
    );
  }
  // Enum value renames, per owning module: the ones whose enum the module
  // stores — in a column (the UPDATEs) or inside JSON (announced, not
  // rewritten).  A block's steps run on the modules its renames touch, the
  // same pinning its column and table steps get.
  const enumRenamesOf = new Map<
    string,
    { intent: EnumValueRenameIntentIR; jsonPlaces: string[] }[]
  >();
  for (const u of chains) {
    if (u.kind !== "context") continue;
    const key = keyOf(u);
    const touching: { intent: EnumValueRenameIntentIR; jsonPlaces: string[] }[] = [];
    for (const declared of options.enumValueRenameIntents ?? []) {
      const { context, enum: name } = declared;
      const intent =
        context === undefined
          ? declared
          : { ...declared, enum: uniqueValueName(sys, context, name) };
      const jsonPlaces = inNamingOf(u, () =>
        enumJsonPlaces(u.module, intent.enum, shapeOf, schemaOf, contextSchemaOf),
      );
      if (!moduleStoresEnum(nextOf.get(key)!, intent.enum) && jsonPlaces.length === 0) continue;
      touching.push({ intent, jsonPlaces });
      (
        blockModules.get(intent.migration) ??
        blockModules.set(intent.migration, new Set()).get(intent.migration)!
      ).add(key);
    }
    enumRenamesOf.set(key, touching);
  }
  const holds = (
    snap: SchemaSnapshot | null | undefined,
    schema: string | undefined,
    name: string,
  ) => snap?.tables.some((t) => t.name === name && t.schema === schema) ?? false;
  const tableStepEnv: TableStepEnv = {
    contexts: sysContexts,
    inBaseline: (schema, name) => chains.some((u) => holds(baselineOf.get(keyOf(u)), schema, name)),
    inNext: (schema, name) => chains.some((u) => holds(nextOf.get(keyOf(u)), schema, name)),
    recorded: (declaration, spellings) => {
      const tables = chains.flatMap((u) => baselineOf.get(keyOf(u))?.tables ?? []);
      return (
        tables.find((t) => t.declaration === declaration)?.name ??
        spellings.find((s) => tables.some((t) => t.name === s)) ??
        spellings[0]!
      );
    },
  };
  const tableStepPlans = new Map(
    chains.map((u) => [
      keyOf(u),
      inNamingOf(u, () =>
        resolveTableRenames(
          intentView(u),
          options.tableRenameIntents ?? [],
          schemaOf,
          contextSchemaOf,
          tableStepEnv,
        ),
      ),
    ]),
  );
  // A move whose source tables another chain's baseline records crosses
  // chains: the table's history is in the source context's chain, its future
  // in the target's.  The TARGET chain's generation records the move — the
  // one whose schema gains the table — so its baseline is given the source
  // tables (under their old names) to move, and the source chain's baseline
  // stops counting them, so it neither drops them nor diffs them again.  The
  // source chain still records a generation — one comment step per table
  // handed off — so its own schema in the chain stops listing them.  Both
  // chains are in one database only when one deployable hosts both contexts
  // (`loom.migration-move-across-databases` refuses any other move).
  const received = new Map<string, TableShape[]>();
  /** The chains that are handed a table which may carry policies. */
  const receivedSecured = new Set<string>();
  /** source chain key → (old qualified key → the hand-off comment). */
  const handedOff = new Map<string, Map<string, string>>();
  const routedFixups = new Map<string, TableStepFixup[]>();
  const chainHolding = (schema: string | undefined, name: string): string | undefined => {
    const u = chains.find((c) => holds(baselineOf.get(keyOf(c)), schema, name));
    return u ? keyOf(u) : undefined;
  };
  for (const u of chains) {
    const key = keyOf(u);
    const plan = tableStepPlans.get(key)!;
    for (const tr of plan.tableRenames) {
      if (tr.fromSchema === undefined) continue;
      const fromSchema = tr.fromSchema ?? undefined;
      if (holds(baselineOf.get(key), fromSchema, tr.from)) continue; // within the chain
      if (holds(baselineOf.get(key), tr.schema, tr.to)) continue; // already recorded
      const source = chainHolding(fromSchema, tr.from);
      if (!source) continue;
      const table = baselineOf
        .get(source)!
        .tables.find((t) => t.name === tr.from && t.schema === fromSchema)!;
      (received.get(key) ?? received.set(key, []).get(key)!).push(table);
      if (baselineOf.get(source)!.rowSecurity !== undefined) receivedSecured.add(key);
      (handedOff.get(source) ?? handedOff.set(source, new Map()).get(source)!).set(
        qkey(fromSchema, tr.from),
        `${qualifiedName(fromSchema, tr.from)} moves to context ${u.name} (${qualifiedName(tr.schema, tr.to)}), whose migration moves it`,
      );
    }
    for (const f of plan.dataFixups) {
      const home = f.withSource
        ? (chainHolding(f.withSource.schema, f.withSource.name) ?? key)
        : key;
      (routedFixups.get(home) ?? routedFixups.set(home, []).get(home)!).push(f);
    }
  }
  // The tables this generation's steps move or rename, old place → new one.  A
  // foreign key into one follows it: Postgres keeps the constraint on the
  // table, whatever schema and name the table goes to.
  const relocated = new Map<string, { schema: string | undefined; name: string }>();
  for (const u of chains) {
    for (const tr of tableStepPlans.get(keyOf(u))!.tableRenames) {
      const from = tr.fromSchema === undefined ? tr.schema : (tr.fromSchema ?? undefined);
      if (
        chainHolding(from, tr.from) === undefined ||
        holds(baselineOf.get(keyOf(u)), tr.schema, tr.to)
      )
        continue;
      relocated.set(qkey(from, tr.from), { schema: tr.schema, name: tr.to });
    }
  }
  // Each context's recorded stored events, after this generation's table
  // steps carried the moved streams with them.
  const storedBefore = movedStoredEvents(
    allSystemContexts,
    new Map(
      chains
        .filter((u) => u.kind === "context")
        .map((u) => [u.name, baselineOf.get(keyOf(u))?.storedEvents ?? []]),
    ),
    options.tableRenameIntents ?? [],
  );
  const orphaned = orphanedStreams(
    allSystemContexts,
    new Map(
      chains
        .filter((u) => u.kind === "context")
        .map((u) => [u.name, baselineOf.get(keyOf(u))?.eventStreams ?? []]),
    ),
    options.tableRenameIntents ?? [],
  );
  for (const unit of chains)
    inNamingOf(unit, () => {
      const key = keyOf(unit);
      const m = intentView(unit);
      let next = nextOf.get(key)!;
      const baseline = baselineOf.get(key) ?? null;
      // The baseline this chain's diff runs against: less the tables a move
      // hands to another chain, plus the ones a move brings in.
      const leaving = handedOff.get(key);
      const arriving = received.get(key) ?? [];
      const staying = (baseline?.tables ?? []).filter((t) => !leaving?.has(qkey(t.schema, t.name)));
      const following = followRelocations([...staying, ...arriving], relocated);
      const diffBaseline: SchemaSnapshot | null =
        leaving === undefined && arriving.length === 0 && !following.changed
          ? baseline
          : { ...(baseline ?? { schemaVersion: 1 }), tables: following.tables };
      // Reshape detection (M-T2.4): a saving-shape or inheritance-strategy flip
      // is a full-table data move the column diff can't express.  Detect it up
      // front so it raises the dedicated `loom.migration-shape-change` error (or
      // takes the safe backup path under --allow-destructive) instead of diffing
      // as a pile of dropColumn/dropTable under the generic destructive gate.
      const reshapes = detectReshapes(diffBaseline, next);
      if (options.holdReshapeBackups) {
        const held = (diffBaseline?.tables ?? []).filter((t) => isReshapeBackup(t.name));
        if (held.length > 0) {
          next = {
            ...next,
            tables: [...next.tables, ...held].sort((a, b) => a.name.localeCompare(b.name)),
          };
        }
      }
      const reshapeTableRenames: ResolvedTableRename[] = [];
      const reshapeComments: MigrationStep[] = [];
      const repointedKeys = new Set<string>();
      // Per-module, because a `destructiveRefusals` sink records a refusal and
      // derives just that module as if the flag were on.
      let moduleAllowDestructive = allowDestructive;
      if (reshapes.length > 0) {
        if (!moduleAllowDestructive) {
          const refusal = new MigrationShapeChangeError(
            m.name,
            reshapes.map((r) => r.description),
          );
          if (!options.destructiveRefusals) throw refusal;
          options.destructiveRefusals.push(refusal);
          moduleAllowDestructive = true;
        }
        // --allow-destructive: rename each old table to a `__pre_reshape` backup
        // (kept, NOT dropped) + inject it into `next` so it pairs with its renamed
        // self instead of dropping; the new shape is created fresh.  The backup
        // carries no indexes (frees the names the new shape reuses) and no reshape
        // stamp, so next generation it is a plain dropTable — its cleanup is
        // destructive-gated.  A TODO recipe marks the data move the operator runs.
        //
        // A backed-up child's FK keeps pointing at its (renamed) owner — Postgres
        // and Ecto carry an FK across a table rename — so the injected copy's
        // `refTable` names the owner's backup: the snapshot then says what the
        // database holds, and next generation's FK-ordered cleanup drops the
        // children before the root backup they reference.
        const injected: TableShape[] = [];
        for (const r of reshapes) {
          const backupOf = new Map(
            r.backups.map((b) => [qkey(b.schema, b.name), reshapeBackupName(b, diffBaseline)]),
          );
          // A backup keeps no key into a live table: it stays until its rows are
          // copied, and would refuse a delete the running app makes meanwhile.
          for (const b of r.backups) {
            const withinBackups = (fk: FKShape): boolean =>
              backupOf.has(qkey(fk.refSchema ?? b.schema, fk.refTable));
            const backupName = backupOf.get(qkey(b.schema, b.name))!;
            reshapeTableRenames.push({ from: b.name, to: backupName, schema: b.schema });
            for (const fk of b.foreignKeys) {
              if (withinBackups(fk)) continue;
              repointedKeys.add(repointKey(b.schema, backupName, fk.column));
              reshapeComments.push({
                op: "sqlExec",
                sql: renderDropForeignKey(backupName, b.schema, fk.column),
              });
            }
            injected.push({
              ...b,
              name: backupName,
              foreignKeys: b.foreignKeys.filter(withinBackups).map((fk) => ({
                ...fk,
                refTable: backupOf.get(qkey(b.schema, fk.refTable))!,
              })),
              indexes: [],
              savingShape: undefined,
              inheritance: undefined,
            });
            reshapeComments.push({
              op: "sqlComment",
              comment: `TODO reshape (${r.summary}): copy data from ${qualifiedName(b.schema, backupName)} into the new shape (e.g. INSERT … SELECT), then drop the backup with a \`ddd migrate add <name> <file.ddd> --allow-destructive\` of its own`,
            });
          }
        }
        // A SURVIVING table's FK into a reshaped table follows the rename to the
        // backup too (Postgres and Ecto carry an FK across a table rename), so
        // every new row it writes would have to reference the backup.  Re-point
        // it at the new shape's table: drop the constraint by the name Postgres
        // gives an inline FK (`<table>_<column>_fkey`, every backend's DDL) and
        // re-add it `NOT VALID` — the stored rows still reference ids the data
        // move has not copied yet, while every new write is checked against the
        // new table.  Runs after the new shape is created.
        const repoints = reshapeFkRepoints(diffBaseline, next, reshapes);
        reshapeComments.push(...repoints.steps);
        for (const k of repoints.repointed) repointedKeys.add(k);
        next = {
          ...next,
          tables: [...next.tables, ...injected].sort((a, b) => a.name.localeCompare(b.name)),
        };
      }
      const placeRenames = [
        ...tableStepPlans.get(key)!.tableRenames,
        ...respelledTableRenames(diffBaseline, next),
      ];
      const declared = pendingRenames(options.renameIntents ?? [], {
        contexts: m.contexts,
        baseline: diffBaseline,
        next,
        tableOf: (agg, ctx) => ({
          schema: schemaOf(agg, ctx),
          name: aggregateTableName(agg, ctx.aggregates),
        }),
        before: (t) => {
          const tr = placeRenames.find(
            (r) =>
              r.to === t.name &&
              r.schema === t.schema &&
              !holds(diffBaseline, t.schema, t.name) &&
              holds(diffBaseline, renamedFromSchema(r), r.from),
          );
          return tr ? { schema: renamedFromSchema(tr), name: tr.from } : t;
        },
        tableRenameIntents: options.tableRenameIntents ?? [],
        partTable: (name) => tableStepEnv.recorded(name, oldSpellings(name)),
        recorded: recordedRenames,
      });
      if (declared.unmade.length > 0) {
        const refusal = new MigrationRenameUnmadeError(m.name, declared.unmade);
        if (!options.destructiveRefusals) throw refusal;
        options.destructiveRefusals.push(refusal);
      }
      const renameIntents = declared.pending.filter((r) => r.sharedWith === undefined);
      // Resolve this module's rename intents to per-table column renames, keyed
      // by the table's schema-qualified key so the diff can fold them in.  A
      // rename whose aggregate/context isn't in THIS module is skipped here and
      // picked up on its owning module's iteration.
      const renames = resolveRenames(m, renameIntents, schemaOf);
      // Table steps (renames and moves): a `renameTable` for each of the
      // target's tables, plus the FK-column renames the cascade implies.  The
      // column renames join the column-rename list; the table renames feed
      // `diffSchema` so a renamed or moved table pairs with its new self.
      const tableRenamePlan = tableStepPlans.get(key)!;
      const partRenames = partRenamePlan(m, declared.pending, schemaOf, tableStepEnv.recorded);
      const allRenames = [
        ...renames,
        ...tableRenamePlan.columnRenames,
        ...partRenames.columnRenames,
      ];
      // Backfills (M-T2.3): woven into the policy pass so a NOT-NULL add /
      // flip with a declared backfill is the safe sequence, not a gate trip.
      const contained = containmentPlan(
        diffBaseline,
        next,
        clauseRenames(m, declared.pending, schemaOf),
        {
          tables: [
            ...tableRenamePlan.tableRenames,
            ...partRenames.tableRenames,
            ...respelledTableRenames(diffBaseline, next),
          ],
          columns: allRenames,
        },
      );
      // Ahead of the policy on the steps, which sees only the column that goes.
      if (contained.refusals.length > 0 && !moduleAllowDestructive) {
        const refusal = new MigrationStoredRowsError(
          m.name,
          "loom.migration-contained-rows",
          contained.refusals,
        );
        if (!options.destructiveRefusals) throw refusal;
        options.destructiveRefusals.push(refusal);
      }
      const backfills = [
        ...resolveBackfills(m, options.backfillIntents ?? [], schemaOf),
        ...contained.backfills,
      ];
      const rawSteps = withoutRepointedKeys(
        diffSchema(diffBaseline, next, allRenames, [
          ...tableRenamePlan.tableRenames,
          ...reshapeTableRenames,
          ...listFieldTableRenames(m, renameIntents, schemaOf),
          ...partRenames.tableRenames,
          ...namingFixTableRenames(m, next),
          ...respelledTableRenames(diffBaseline, next),
        ]),
        repointedKeys,
      );
      const fieldOf = (schema: string | undefined, table: string, column: string) => {
        for (const ctx of m.contexts) {
          for (const agg of ctx.aggregates) {
            if (aggregateTableName(agg, ctx.aggregates) !== table) continue;
            if (schemaOf(agg, ctx) !== schema) continue;
            const field = agg.fields.find((f) =>
              storedColumns(f, ctx, "tables").some((c) => c.column === column),
            );
            if (!field) continue;
            const value =
              field.type.kind === "valueobject" ? `${field.type.name} { … }` : "<value>";
            return `${stepOwner(sysContexts, ctx.name, agg.name)}.${field.name} := ${value}`;
          }
        }
        return undefined;
      };
      const sqlOfModule = () =>
        (options.sqlSteps ?? []).filter((step) => {
          const mods = blockModules.get(step.migration);
          if (mods && mods.size > 0) {
            if (mods.size > 1) {
              throw new MigrationSqlScopeError(
                step.migration,
                [...mods].map((k) => nameOfKey.get(k) ?? k),
              );
            }
            return mods.has(key);
          }
          if (contextKeys.length === 1) return contextKeys[0] === key;
          throw new MigrationSqlScopeError(step.migration, []);
        });
      const policy = (allow: boolean, warnings: MigrationWarning[] | undefined) =>
        applyDestructivePolicy(rawSteps, diffBaseline, {
          allowDestructive: allow,
          fieldOf,
          sqlBefore: () =>
            sqlOfModule()
              .filter(
                (step) =>
                  step.before === true &&
                  !baseline?.appliedDataMigrations?.includes(`${step.migration}#${step.index}`),
              )
              .map((step) => step.sql),
          classifyOnly: options.destructiveRefusals !== undefined,
          module: m.name,
          backfills,
          filled: contained.filled,
          warnings,
        });
      let structuralSteps: MigrationStep[];
      try {
        structuralSteps = policy(moduleAllowDestructive, options.warnings);
      } catch (err) {
        if (!(err instanceof MigrationDestructiveError) || !options.destructiveRefusals) throw err;
        options.destructiveRefusals.push(err);
        // The refused pass already announced its warnings; the re-derivation
        // would repeat them.
        structuralSteps = policy(true, undefined);
      }
      // After the policy pass: a key between two tables this generation creates
      // is no change to stored rows.  The frozen backends' renderers have no
      // `addForeignKey` for one, so their chains keep the inline key.
      const host = sys.deployables.find((d) => d.name === unit.host);
      if (host && factsFor(host.platform)?.frozen === false) {
        structuralSteps = closeForeignKeyCycles(structuralSteps);
      }
      // Raw sql steps + ledgered data fix-ups (M-T2.3): emitted exactly once —
      // the baseline's `appliedDataMigrations` records each emitted key — after
      // the generation's structural steps, in declaration order.  A
      // `sql before "…"` step (B-20) is emitted AHEAD of the structural steps
      // instead — the dedupe a new `unique (…)` index needs to run first.  On a
      // module's Initial generation there is nothing to precede (none of its
      // tables exist yet), so `before` keeps the trailing position there — one
      // rule for every backend, including Ecto's per-table initial layout.
      const applied = new Set(baseline?.appliedDataMigrations ?? []);
      const sqlForModule = sqlOfModule();
      const newData: { key: string; sql: string; before?: boolean }[] = [
        ...sqlForModule.map((step) => ({
          key: `${step.migration}#${step.index}`,
          sql: step.sql,
          before: step.before === true && baseline !== null,
        })),
        ...(routedFixups.get(key) ?? []).map((f) => ({
          key: f.key,
          sql: f.sql,
          before: f.before === true && diffBaseline !== null,
        })),
        ...swappedFieldFixups(m, options.renameIntents ?? [], baseline, next, schemaOf),
      ].filter((d) => !applied.has(d.key));
      // Enum value renames not yet applied to this module.  On its Initial
      // generation no row exists to remap, so the step is recorded as applied
      // with no UPDATE; afterwards it runs ahead of the trailing `sql` steps, so
      // a raw statement of the same generation already sees the new spelling.
      const enumRenames = (enumRenamesOf.get(key) ?? []).filter(
        (r) => !applied.has(enumRenameKey(r.intent)),
      );
      const enumKeys = enumRenames.map((r) => enumRenameKey(r.intent));
      if (baseline !== null) {
        const firstTrailing = newData.findIndex((d) => !d.before);
        newData.splice(
          firstTrailing === -1 ? newData.length : firstTrailing,
          0,
          ...enumValueRenameUpdates(
            next,
            enumRenames.map((r) => r.intent),
            applied,
          ),
        );
        for (const { intent, jsonPlaces } of enumRenames) {
          if (jsonPlaces.length === 0) continue;
          options.warnings?.push({
            code: "loom.migration-enum-value-unmigrated",
            module: m.name,
            message: diagMessage("loom.migration-enum-value-unmigrated", {
              module: m.name,
              enumName: stepOwner(sysContexts, intent.context, intent.enum),
              from: intent.from,
              to: intent.to,
              where: jsonPlaces.join("\n"),
            }),
          });
        }
      }
      const callerCopies =
        host && factsFor(host.platform)?.frozen === false
          ? callerCopyRenames(baseline, next, options.callerCopyRenames)
          : { steps: [], settled: [] };
      newData.push(...callerCopies.steps);
      const toExec = (d: { sql: string }): MigrationStep => ({ op: "sqlExec", sql: d.sql });
      judgeBlocksAgainstBaseline(
        m,
        baseline,
        options,
        sqlForModule,
        (enumRenamesOf.get(key) ?? []).map((r) => r.intent),
        structuralSteps,
        markBlock,
        {
          schemaOf,
          contextSchemaOf,
          tableStepEnv,
        },
      );
      // B-20b — announce a `unique (…)` landing on a populated table, unless the
      // author already declared a `sql before` step for this generation.
      if (options.warnings && !newData.some((d) => d.before)) {
        options.warnings.push(
          ...uniqueOnExistingTableWarnings(structuralSteps, baseline, m.name, next),
        );
      }
      // An enum CHECK losing a member on a populated table is breaking-for-data
      // unless something says what the stored values become: a not-yet-applied
      // rename of that value, or any `sql` step of this generation (before the
      // check or after it — the remapped row satisfies the new check either
      // way).
      const remapsBySql = sqlForModule.some((st) => !applied.has(`${st.migration}#${st.index}`));
      const memberChanges = uncheckedEnumChanges(baseline, next);
      const uncovered = remapsBySql
        ? []
        : [
            ...enumNarrowings(structuralSteps, baseline, next),
            ...memberChanges
              .filter((c) => c.removed.length > 0)
              .map(
                (c): EnumNarrowing => ({
                  table: qualifiedName(c.schema, c.table),
                  column: c.column,
                  enumOf: c.enumOf,
                  removed: c.removed,
                  kept: c.kept,
                }),
              ),
          ]
            .map((n) => ({
              ...n,
              removed: n.removed.filter(
                (v) => !enumRenames.some((r) => r.intent.enum === n.enumOf && r.intent.from === v),
              ),
            }))
            // `containmentPlan` answers for the clauses' names.
            .filter((n) => n.removed.length > 0 && n.column !== CLAUSE_COLUMN);
      if (uncovered.length > 0 && !moduleAllowDestructive) {
        const offending = structuralSteps.filter(
          (st) =>
            st.op === "addCheck" &&
            uncovered.some(
              (n) =>
                n.check === st.check.name && n.table === qualifiedName(st.schema, st.check.table),
            ),
        );
        const refusal = new MigrationEnumNarrowedError(
          m.name,
          offending,
          uncovered.map((n) =>
            n.enumOf === undefined
              ? n
              : { ...n, enumOf: stepOwner(sysContexts, undefined, n.enumOf) },
          ),
        );
        if (!options.destructiveRefusals) throw refusal;
        options.destructiveRefusals.push(refusal);
      }
      const pendingSql = sqlForModule
        .filter((st) => !applied.has(`${st.migration}#${st.index}`))
        .map((st) => st.sql);
      const jsonPlan = storedJsonPlan(
        diffBaseline,
        next,
        structuralSteps,
        renames,
        enumRenames.map((r) => r.intent),
        pendingSql,
      );
      const sharedPlan = sharedTablePlan(
        diffBaseline,
        next,
        structuralSteps,
        backfills,
        (options.tableRenameIntents ?? []).map((ri) => ({ from: ri.from, to: ri.to })),
        pendingSql,
        (name) => stepOwner(sysContexts, m.contexts[0]?.name, name),
      );
      const steps: MigrationStep[] = stampMembershipTimes(
        guardActiveMemberships(
          keysBehindTheirIndex(
            markConcurrentIndexes(
              [
                ...newData.filter((d) => d.before).map(toExec),
                ...contained.before.map((sql) => toExec({ sql })),
                ...structuralSteps,
                ...contained.after.map((sql) => toExec({ sql })),
                // A projection new to a recorded chain is filled from current rows.
                ...(baseline === null || unit.kind !== "context"
                  ? []
                  : [
                      ...projectionFillSteps(
                        m,
                        structuralSteps,
                        options,
                        allSystemContexts,
                        schemaOf,
                      ),
                      ...projectionColumnSteps(
                        m,
                        structuralSteps,
                        options,
                        allSystemContexts,
                        schemaOf,
                      ),
                    ]),
                ...sharedPlan.steps,
                ...jsonPlan.steps,
                ...reshapeComments,
                ...memberChanges.map(enumMemberComment),
                ...[...(leaving?.values() ?? [])].map(
                  (comment): MigrationStep => ({ op: "sqlComment", comment }),
                ),
                // Recorded so the chain's schema names the key's target where it
                // now is; without a generation the next diff would replace the key.
                ...following.comments.map(
                  (comment): MigrationStep => ({ op: "sqlComment", comment }),
                ),
                ...newData.filter((d) => !d.before).map(toExec),
              ],
              baseline,
            ),
          ),
        ),
      );
      const storageName = findPrimaryStorageBinding(sys, unit.module, unit.host) ?? "";
      // The version is NOT decided here: it belongs to the migration chain,
      // which numbers a generation when it is recorded (`migration-chain.ts`).
      // The derivation only says what changed.
      const name = baseline === null ? "Initial" : describeMigration(steps);
      // Applied-data ledger (M-T2.3): carry the baseline's keys and record the
      // ones this generation emits, so a `sql` step / TPH fix-up runs exactly
      // once across the chain.
      const appliedOut = [
        ...new Set([
          ...(baseline?.appliedDataMigrations ?? []),
          ...newData.map((d) => d.key),
          ...enumKeys,
          ...(unit.kind === "context" ? declared.settled : []),
          ...callerCopies.settled,
        ]),
      ];
      // Stored events: the log's rows are never rewritten, so a shape under
      // which an old payload no longer reads is breaking-for-data.
      const storedNow =
        unit.kind === "context" ? unit.module.contexts.flatMap(storedEventShapes) : [];
      const storedWas = (unit.kind === "context" && storedBefore.get(unit.name)) || [];
      const unreadable = [
        ...eventCompatibility(storedWas, storedNow),
        ...((unit.kind === "context" && orphaned.get(unit.name)) || []).map(
          (s) =>
            `${s}: its events are in the log, and nothing declared reads them. If it was renamed, add the step \`${s} -> <new name>\` to a migration block`,
        ),
      ];
      if (unreadable.length > 0 && !moduleAllowDestructive) {
        const refusal = new MigrationStoredEventError(m.name, unreadable);
        if (!options.destructiveRefusals) throw refusal;
        options.destructiveRefusals.push(refusal);
      }
      const refuse = (
        code: ConstructorParameters<typeof MigrationStoredRowsError>[1],
        changes: readonly string[],
      ): void => {
        if (changes.length === 0 || moduleAllowDestructive) return;
        const refusal = new MigrationStoredRowsError(m.name, code, changes);
        if (!options.destructiveRefusals) throw refusal;
        options.destructiveRefusals.push(refusal);
      };
      refuse("loom.migration-stored-json", jsonPlan.refusals);
      refuse("loom.migration-shared-table-rows", [
        ...sharedPlan.refusals,
        ...sharedColumnRefusals(
          m,
          declared.pending,
          diffBaseline,
          structuralSteps,
          next,
          schemaOf,
          pendingSql,
        ),
      ]);
      const stored = recordedStoredEvents(storedWas, storedNow);
      const secured =
        baseline?.rowSecurity !== undefined ||
        (unit.kind === "context" && receivedSecured.has(key));
      const declaredSecurity =
        unit.kind === "context" ? contextRowSecurity(unit.name, sys) : undefined;
      if (secured && declaredSecurity === undefined) throw new MigrationRowSecurityError(m.name);
      const rowSecurity = secured || declaredSecurity === "on" ? declaredSecurity : undefined;
      // The app that runs now sets no tenant, and the policies hold it too.  A system that
      // has no chain yet has no such app.
      const runs = [...baselineOf.values()].some((b) => b !== null && b !== undefined);
      if (runs && rowSecurity === "on" && baseline?.rowSecurity !== "on")
        options.warnings?.push({
          code: "loom.migration-row-security-on",
          module: m.name,
          message: diagMessage("loom.migration-row-security-on", { module: m.name }),
        });
      const streams = unit.kind === "context" ? unit.module.contexts.flatMap(eventStreams) : [];
      const stamped: SchemaSnapshot = {
        ...next,
        ...(appliedOut.length > 0 ? { appliedDataMigrations: appliedOut } : {}),
        ...(stored.length > 0 ? { storedEvents: stored } : {}),
        ...(streams.length > 0 ? { eventStreams: streams } : {}),
        ...(rowSecurity === undefined ? {} : { rowSecurity }),
      };
      out.push({
        chain: unit.kind,
        module: unit.name,
        storageName,
        ...(unit.kind === "context" ? { host: unit.host } : {}),
        ...(unit.kind === "context" ? contextDatabaseField(sys, unit.host, unit.name) : {}),
        baseline,
        next: stamped,
        steps,
        name,
      });
    });
  for (const [block, e] of blockSpent) {
    if (!e.judged || e.live) continue;
    options.warnings?.push({
      code: "loom.migration-block-applied",
      module: [...(blockModules.get(block) ?? [])].map((k) => nameOfKey.get(k) ?? k).join(", "),
      message: diagMessage("loom.migration-block-applied", { block }),
      severity: "suggestion",
    });
  }
  return out;
}

/** `deltas` with each foreign key another chain holds into a table that goes
 *  released by the chain that lets the table go.  A key lives in its holder's
 *  chain, which may apply after the target's, and Postgres refuses to drop a
 *  table a key still points at.  Two ways for the table to go:
 *
 *   - `dropTable`: the key is dropped ahead of it.  The holder's own diff drops
 *     its column or key too, whichever chain applies first.
 *   - renamed to a reshape's backup: Postgres carries the key along, so every
 *     new row would have to name a row of the backup.  The key is dropped and,
 *     when the holder keeps the reference, added again on the fresh table with
 *     the stored rows unchecked, as `reshapeFkRepoints` does within a chain. */
export function releaseForeignKeys(deltas: readonly MigrationDelta[]): MigrationDelta[] {
  const held = deltas.flatMap((holder) =>
    (holder.baseline?.tables ?? []).flatMap((table) =>
      table.foreignKeys.flatMap((fk) =>
        fk.refSchema === undefined ? [] : [{ holder, table, fk }],
      ),
    ),
  );
  if (held.length === 0) return [...deltas];
  const into = (delta: MigrationDelta, schema: string | undefined, name: string) =>
    held.filter((h) => h.holder !== delta && h.fk.refSchema === schema && h.fk.refTable === name);
  /** Holder → the columns whose key the reshaped chain now points elsewhere. */
  const repointed = new Map<MigrationDelta, Set<string>>();
  const released = deltas.map((delta) => {
    const steps: MigrationStep[] = [];
    const added: MigrationStep[] = [];
    for (const step of delta.steps) {
      if (step.op === "dropTable") {
        for (const { table, fk } of into(delta, step.schema, step.name)) {
          steps.push({
            op: "dropForeignKey",
            table: table.name,
            schema: table.schema,
            column: fk.column,
          });
        }
      } else if (
        step.op === "renameTable" &&
        isReshapeBackup(step.to) &&
        !isReshapeBackup(step.from)
      ) {
        for (const { holder, table, fk } of into(delta, step.schema, step.from)) {
          // The holder as its own generation leaves it: that one goes first
          // when it renames the table (`generationWaits`).
          const place = placeAfter(holder, table, fk.column);
          steps.push({ op: "dropForeignKey", ...place });
          const kept = holder.next.tables
            .find((t) => t.schema === place.schema && t.name === place.table)
            ?.foreignKeys.find((f) => f.column === place.column);
          if (!kept) continue;
          added.push({
            op: "addForeignKey",
            table: place.table,
            schema: place.schema,
            fk: kept,
            validate: false,
          });
          const keys = repointed.get(holder) ?? new Set<string>();
          repointed.set(holder, keys.add(repointKey(place.schema, place.table, place.column)));
        }
      }
      steps.push(step);
    }
    return steps.length === delta.steps.length ? delta : { ...delta, steps: [...steps, ...added] };
  });
  return released.map((delta, i) => {
    const keys = repointed.get(deltas[i]!);
    if (!keys) return delta;
    const steps = withoutRepointedKeys([...delta.steps], keys);
    return steps.length === delta.steps.length
      ? delta
      : {
          ...delta,
          steps: [
            ...steps,
            {
              op: "sqlComment" as const,
              comment: `the reshaped table's migration points the foreign key at its new shape`,
            },
          ],
        };
  });
}

/** Where `delta` leaves `column` of `table`, which its baseline holds. */
function placeAfter(
  delta: MigrationDelta,
  table: TableShape,
  column: string,
): { table: string; schema: string | undefined; column: string } {
  let at = { table: table.name, schema: table.schema, column };
  for (const s of delta.steps) {
    if (s.op === "renameTable") {
      const from = s.fromSchema === undefined ? s.schema : (s.fromSchema ?? undefined);
      if (s.from === at.table && from === at.schema) {
        at = { ...at, table: s.to, schema: s.schema };
      }
    } else if (
      s.op === "renameColumn" &&
      s.table === at.table &&
      s.schema === at.schema &&
      s.from === at.column
    ) {
      at = { ...at, column: s.to };
    }
  }
  return at;
}

/** `tables` with every foreign key into a relocated table naming the table where
 *  this generation leaves it, relative to where it leaves the key's own table.
 *  `comments` names each key of a table that stays put whose target's schema or
 *  name another chain changes: that chain's step does the work, so the key's own
 *  chain has only the fact to record. */
function followRelocations(
  tables: readonly TableShape[],
  relocated: ReadonlyMap<string, { schema: string | undefined; name: string }>,
): { tables: TableShape[]; comments: string[]; changed: boolean } {
  const comments: string[] = [];
  let changed = false;
  const out = tables.map((t) => {
    const place = relocated.get(qkey(t.schema, t.name));
    const home = place ? place.schema : t.schema;
    let moved = false;
    const foreignKeys = t.foreignKeys.map((fk) => {
      const was = { schema: fk.refSchema ?? t.schema, name: fk.refTable };
      const now = relocated.get(qkey(was.schema, was.name)) ?? was;
      const { refSchema: _was, ...rest } = fk;
      const next: FKShape = {
        ...rest,
        refTable: now.name,
        ...(now.schema === home || now.schema === undefined ? {} : { refSchema: now.schema }),
      };
      if (next.refTable === fk.refTable && next.refSchema === fk.refSchema) return fk;
      moved = true;
      if (!place && next.refSchema !== undefined) {
        comments.push(
          `${qualifiedName(t.schema, t.name)}.${fk.column} keeps its foreign key: ${qualifiedName(was.schema, was.name)} is now ${qualifiedName(now.schema, now.name)}`,
        );
      }
      return next;
    });
    if (!moved) return t;
    changed = true;
    return { ...t, foreignKeys };
  });
  return { tables: out, comments, changed };
}

/** Finds, in `baseline`, the table `next` holds now: itself, or the one this
 *  generation's `renameTable` steps turned into it. */
function tableBefore(
  baseline: SchemaSnapshot,
  steps: readonly MigrationStep[],
  schema: string | undefined,
  name: string,
): TableShape | undefined {
  const rename = steps.find(
    (s): s is Extract<MigrationStep, { op: "renameTable" }> =>
      s.op === "renameTable" && s.to === name && s.schema === schema,
  );
  const key = rename ? qkey(renamedFromSchema(rename), rename.from) : qkey(schema, name);
  return baseline.tables.find((t) => qkey(t.schema, t.name) === key);
}

/** What the shape changes of the JSON columns ask of this generation
 *  (`stored-json.ts`): the statements that fill the stored values, and the
 *  changes it cannot make.  A pending `sql` step naming the table is the
 *  author's answer for it, so nothing is derived for that table. */
function storedJsonPlan(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
  structural: readonly MigrationStep[],
  renames: readonly TableColumnRename[],
  enumRenames: readonly EnumValueRenameIntentIR[],
  pendingSql: readonly string[],
): { steps: MigrationStep[]; refusals: string[] } {
  const steps: MigrationStep[] = [];
  const refusals: string[] = [];
  const update = (s: StoredJsonShape, value: string): string =>
    `UPDATE ${s.schema ? `${s.schema}.` : ""}${s.table} SET ${s.column} = ${value} WHERE ${s.column} IS NOT NULL`;
  for (const now of next.storedJson ?? []) {
    if (!baseline) break;
    const table = tableBefore(baseline, structural, now.schema, now.table);
    if (vacatedColumn(structural, now, now.column)) continue; // a new, empty column
    const column = structural.find(
      (s): s is Extract<MigrationStep, { op: "renameColumn" }> =>
        s.op === "renameColumn" &&
        s.table === now.table &&
        s.schema === now.schema &&
        s.to === now.column,
    )?.from;
    const was = baseline.storedJson?.find(
      (b) =>
        b.table === table?.name && b.schema === table.schema && b.column === (column ?? now.column),
    );
    if (!was) continue;
    let before: StoredJsonShape = {
      ...renamedEnumValues(was, enumRenames),
      table: now.table,
      column: now.column,
      ...(now.schema !== undefined ? { schema: now.schema } : {}),
    };
    const answered = pendingSql.some((sql) => new RegExp(`\\b${now.table}\\b`).test(sql));
    // A declared rename of a document's own field moves its key.
    for (const r of renames) {
      if (r.table !== now.table || r.schema !== now.schema || !r.fromField || !r.toField) continue;
      const moved = withRenamedField(before, now, r.fromField, r.toField);
      if (!moved) continue;
      before = moved.shape;
      if (!answered) steps.push({ op: "sqlExec", sql: `${update(now, moved.value)};` });
    }
    for (const change of storedJsonChanges([before], [now])) {
      if (answered) continue;
      if (change.violations.length === 0) {
        steps.push({ op: "sqlExec", sql: `${update(now, change.value!)};` });
        continue;
      }
      refusals.push(
        ...change.violations.map((v) => `  - ${qualifiedName(now.schema, now.table)} ${v}`),
        ...(change.value === undefined
          ? []
          : [
              `    migration "fix-…" { sql "${update(now, change.value).replaceAll('"', '\\"')}" }`,
            ]),
      );
    }
  }
  return { steps, refusals };
}

/** `shape` with the enum values a pending rename replaces spelled as they will
 *  be: the rename has its own announcement for values inside JSON. */
function renamedEnumValues(
  shape: StoredJsonShape,
  renames: readonly EnumValueRenameIntentIR[],
): StoredJsonShape {
  const visit = (t: StoredTypeShape): StoredTypeShape => {
    if (t.kind === "array") return { kind: "array", element: visit(t.element) };
    if (t.kind === "record") {
      return { ...t, fields: t.fields.map((f) => ({ ...f, type: visit(f.type) })) };
    }
    if (t.kind !== "enum") return t;
    const to = new Map(renames.filter((r) => r.enum === t.name).map((r) => [r.from, r.to]));
    return { ...t, values: t.values.map((v) => to.get(v) ?? v) };
  };
  return { ...shape, type: visit(shape.type) };
}

/** Whether this generation renames `column` away and adds a new one under its
 *  name. */
function vacatedColumn(
  structural: readonly MigrationStep[],
  at: { schema?: string; table: string },
  column: string,
): boolean {
  const here = structural.filter(
    (s): s is Extract<MigrationStep, { op: "renameColumn" }> =>
      s.op === "renameColumn" && s.table === at.table && s.schema === at.schema,
  );
  return here.some((s) => s.from === column) && !here.some((s) => s.to === column);
}

/** The declared renames that would take another subtype's values along: the
 *  step names one subtype's field, and the shared table's column also stores a
 *  field of a subtype that keeps the old name.  Only that subtype's rows move,
 *  which is a statement over its `kind`, not a column rename. */
function sharedColumnRefusals(
  module: EnrichedSubdomainIR,
  pending: readonly PendingRename[],
  baseline: SchemaSnapshot | null,
  structural: readonly MigrationStep[],
  next: SchemaSnapshot,
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
  pendingSql: readonly string[],
): string[] {
  if (!baseline) return [];
  return pending.flatMap((r) => {
    if (r.sharedWith === undefined) return [];
    const [resolved] = resolveRenames(module, [r], schemaOf);
    if (!resolved) return [];
    const { schema, table } = resolved;
    const before = tableBefore(baseline, structural, schema, table);
    const now = next.tables.find((t) => t.name === table && t.schema === schema);
    if (!before || !now) return [];
    const moves = expandValueObjectRenames([resolved], before.columns, now.columns).flatMap((c) => {
      const old = before.columns.find((x) => x.name === c.from);
      return old && now.columns.some((x) => x.name === c.to) ? [{ ...c, old }] : [];
    });
    if (moves.length === 0) return [];
    const answered = (column: string): boolean =>
      pendingSql.some((sql) => namesColumn(sql, table, column));
    if (moves.every((c) => answered(c.to))) return [];
    const at = qualifiedName(schema, table);
    const keepsField = module.contexts
      .find((c) => c.name === r.context)
      ?.aggregates.find((a) => a.name === r.aggregate)
      ?.fields.some((f) => f.name === r.from);
    const set = moves.flatMap((c) => [
      `${c.to} = ${c.from}`,
      ...(c.old.nullable && !keepsField ? [`${c.from} = NULL`] : []),
    ]);
    return [
      `  - ${r.aggregate}.${r.from} -> ${r.to}: ${at} also stores ${r.sharedWith.map((n) => `${n}.${r.from}`).join(", ")} in that column, so renaming it would move those values too. Move the rows of ${r.aggregate} alone:`,
      `    migration "move-…" { sql "UPDATE ${at} SET ${set.join(", ")} WHERE kind = '${r.aggregate}'" }`,
    ];
  });
}

/** What a shared (`sharedTable`) hierarchy's change asks of its rows, which the
 *  table's own columns do not show: a concrete that is gone leaves rows no
 *  reader selects, and a column a concrete newly requires is null in its rows. */
function sharedTablePlan(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
  structural: readonly MigrationStep[],
  backfills: readonly ResolvedBackfill[],
  renamed: readonly { from: string; to: string }[],
  pendingSql: readonly string[],
  /** How a step names a concrete of this module. */
  spelled: (concrete: string) => string,
): { steps: MigrationStep[]; refusals: string[] } {
  const steps: MigrationStep[] = [];
  const refusals: string[] = [];
  for (const t of next.tables) {
    if (!baseline || t.inheritance?.concretes === undefined) continue;
    const before = tableBefore(baseline, structural, t.schema, t.name);
    const were = before?.inheritance?.concretes;
    if (!before || !were) continue;
    const at = qualifiedName(t.schema, t.name);
    const now = t.inheritance.concretes;
    const nameNow = (name: string): string =>
      renamed.find((r) => r.from === name && now.some((c) => c.name === r.to))?.to ?? name;
    const answers = (name: string): boolean =>
      pendingSql.some((sql) => new RegExp(`\\b${t.name}\\b`).test(sql) && sql.includes(name));
    for (const c of were) {
      if (now.some((n) => n.name === nameNow(c.name)) || answers(c.name)) continue;
      refusals.push(
        `  - ${c.name}: its rows in ${at} (kind = '${c.name}') would be read by nothing. If it was renamed:`,
        `    migration "rename-…" { ${c.name} -> <NewName> }`,
        "    If it is gone, delete its rows:",
        `    migration "drop-…" { sql "DELETE FROM ${at} WHERE kind = '${c.name}'" }`,
      );
    }
    for (const c of now) {
      const old = were.find((w) => nameNow(w.name) === c.name);
      if (!old) continue;
      const columnBefore = (name: string): string | undefined =>
        vacatedColumn(structural, { schema: t.schema, table: t.name }, name)
          ? undefined
          : (structural.find(
              (s): s is Extract<MigrationStep, { op: "renameColumn" }> =>
                s.op === "renameColumn" &&
                s.table === t.name &&
                s.schema === t.schema &&
                s.to === name,
            )?.from ?? name);
      for (const column of c.required) {
        const from = columnBefore(column);
        if (from !== undefined && old.required.includes(from)) continue;
        const held = before.columns.find((x) => x.name === from);
        // A column every row had to carry already has its value.
        if (held && !held.nullable) continue;
        const own = (s: { table: string; schema?: string; column: string }): boolean =>
          s.table === t.name && s.schema === t.schema && s.column === column;
        const backfill = backfills.find(own);
        if (backfill) {
          // On a column added now the add itself carries the fill.
          if (held) {
            steps.push({
              op: "backfillColumn",
              table: t.name,
              ...(t.schema !== undefined ? { schema: t.schema } : {}),
              column,
              valueSql: backfill.valueSql,
              onlyNull: true,
              outsideTransaction: true,
            });
          }
          continue;
        }
        if (answers(column)) continue;
        refusals.push(
          `  - ${c.name}: ${at}.${column} is required now, and null in the rows it has. Say what they hold:`,
          `    migration "backfill-…" { ${spelled(c.name)}.<field> := <value> }`,
        );
      }
    }
  }
  return { steps, refusals };
}

/** Build every index added to a table that already exists `CONCURRENTLY`.
 *
 *  A plain `CREATE INDEX` holds a SHARE lock on its table until the build
 *  finishes, so every write to the table waits for it — seconds per million
 *  rows — and inside a migration transaction the wait stretches to the end of
 *  the whole generation.  Concurrent builds take no lock that blocks reads or
 *  writes.  This covers every index the diff adds: a `resource … index:`, a
 *  `unique (…)` key and the covering index of a foreign key alike.  An index
 *  on a table this generation creates is inline on its `createTable` and
 *  stays plain — the table is empty and nothing can be waiting on it.  The
 *  flag is recorded with the step in the migration chain, so a generation
 *  recorded before it renders unchanged. */
function markConcurrentIndexes(
  steps: readonly MigrationStep[],
  baseline: SchemaSnapshot | null,
): MigrationStep[] {
  if (baseline === null) return [...steps];
  const existing = new Set(baseline.tables.map((t) => qkey(t.schema, t.name)));
  const created = new Set<string>();
  for (const s of steps) {
    if (s.op === "createTable") created.add(qkey(s.table.schema, s.table.name));
    // A renamed table keeps its rows: an index on its new name is one on an
    // existing table.
    else if (s.op === "renameTable" && existing.has(qkey(s.schema, s.from))) {
      existing.add(qkey(s.schema, s.to));
    }
  }
  return steps.map((s): MigrationStep => {
    if (s.op !== "addIndex") return s;
    const key = qkey(s.schema, s.index.table);
    return existing.has(key) && !created.has(key) ? { ...s, concurrently: true } : s;
  });
}

/** Put each key that names the tenant behind the index it points at: Postgres takes a
 *  foreign key only to a unique index that is there, and the owner's `(tenant_id, id)`
 *  is built concurrently, after the transaction, when the owner already holds rows. */
function keysBehindTheirIndex(steps: readonly MigrationStep[]): MigrationStep[] {
  const built = new Set(
    steps.flatMap((s) =>
      s.op === "addIndex" && s.concurrently && s.index.unique && !s.index.predicate
        ? [`${qkey(s.schema, s.index.table)} ${s.index.columns.join()}`]
        : [],
    ),
  );
  const waits = (schema: string | undefined, fk: FKShape): boolean =>
    fk.tenantColumn !== undefined &&
    built.has(`${qkey(fk.refSchema ?? schema, fk.refTable)} ${fk.tenantColumn},id`);
  const late: MigrationStep[] = [];
  const defer = (table: string, schema: string | undefined, fk: FKShape): void => {
    late.push({ op: "addForeignKey", table, schema, fk, outsideTransaction: true });
  };
  const rest = steps.flatMap((s): MigrationStep[] => {
    if (s.op === "addForeignKey" && waits(s.schema, s.fk)) {
      late.push({ ...s, outsideTransaction: true });
      return [];
    }
    if (s.op === "addColumn" && s.fk && waits(s.schema, s.fk)) {
      const { fk, ...bare } = s;
      defer(s.table, s.schema, fk!);
      return [bare];
    }
    if (s.op === "createTable") {
      const { table } = s;
      const now = table.foreignKeys.filter((fk) => !waits(table.schema, fk));
      if (now.length === table.foreignKeys.length) return [s];
      for (const fk of table.foreignKeys)
        if (waits(table.schema, fk)) defer(table.name, table.schema, fk);
      return [{ ...s, table: { ...table, foreignKeys: now } }];
    }
    return [s];
  });
  return late.length === 0 ? [...steps] : [...rest, ...late];
}

/** Ahead of the one-active-membership index (`AggregateIR.activeUniqueKey`) built on a
 *  table that already holds rows: refuse, naming the duplicated (tenant, user)
 *  pairs, instead of letting the index build fail on the first of them.  No row
 *  is changed — which membership a person keeps is the operator's call.  It runs
 *  in the ordinary migration file, ahead of the concurrent build, so a refusal
 *  rolls back and the same migration applies once the rows are repaired.  One
 *  statement on one line, so a statement splitter keeps the block whole. */
function guardActiveMemberships(steps: readonly MigrationStep[]): MigrationStep[] {
  return steps.flatMap((s): MigrationStep[] => {
    if (s.op !== "addIndex" || !s.concurrently) return [s];
    const where = s.index.predicate ?? "";
    if (!s.index.unique || !where.endsWith(MEMBERSHIP_ACTIVE_PREDICATE)) return [s];
    const table = qualifiedName(s.schema, s.index.table)
      .split(".")
      .map((part) => `"${part}"`)
      .join(".");
    const cols = s.index.columns.map((c) => `"${c}"`).join(", ");
    const pair = s.index.columns.map(() => "%s").join(", ");
    const sql =
      `DO $$ DECLARE pairs text; total bigint; BEGIN ` +
      `SELECT count(*), string_agg(format('(${pair})', ${cols}), ', ') FILTER (WHERE n <= 20) INTO total, pairs ` +
      `FROM (SELECT ${cols}, row_number() OVER (ORDER BY ${cols}) AS n FROM ${table} ` +
      `WHERE ${where} AND "${s.index.columns[1]}" IS NOT NULL GROUP BY ${cols} HAVING count(*) > 1) d; ` +
      `IF total > 0 THEN RAISE EXCEPTION 'membership: % (tenant, user) pair(s) hold more than one active row, and nothing was changed. Revoke all but one of each, then apply this migration again. Pairs: %', total, pairs; END IF; END $$;`;
    return [{ op: "sqlExec", sql }, s];
  });
}

/** The database side of the revocation rule, behind the step that first builds
 *  the one-active-membership index: the two time columns, the trigger that
 *  fills them from the database clock, and on rows already revoked or erased a
 *  revocation time of now, so an invite that predates the columns does not
 *  bind past them.  One statement per step, one line each. */
function stampMembershipTimes(steps: readonly MigrationStep[]): MigrationStep[] {
  const isActiveKey = (i: IndexShape) =>
    i.unique && (i.predicate ?? "").endsWith(MEMBERSHIP_ACTIVE_PREDICATE);
  const tables = new Map<string, { schema?: string; name: string }>();
  for (const s of steps) {
    if (s.op === "addIndex" && isActiveKey(s.index))
      tables.set(qualifiedName(s.schema, s.index.table), { schema: s.schema, name: s.index.table });
    if (s.op === "createTable" && s.table.indexes.some(isActiveKey))
      tables.set(qualifiedName(s.table.schema, s.table.name), s.table);
  }
  const out: MigrationStep[] = [...steps];
  for (const t of tables.values()) {
    const quoted = (name: string) => (t.schema ? `"${t.schema}"."${name}"` : `"${name}"`);
    const table = quoted(t.name);
    const fn = quoted(`__${t.name}_times`);
    const issued = `"${MEMBERSHIP_ISSUED_COLUMN}"`;
    const revoked = `"${MEMBERSHIP_REVOKED_COLUMN}"`;
    const revoking = MEMBERSHIP_REVOKING_STATUSES.map((v) => `'${v}'`).join(", ");
    for (const sql of [
      `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${issued} TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS ${revoked} TIMESTAMPTZ;`,
      `UPDATE ${table} SET ${revoked} = clock_timestamp() WHERE "status" IN (${revoking}) AND ${revoked} IS NULL;`,
      `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ` +
        `IF TG_OP = 'INSERT' THEN NEW.${issued} := clock_timestamp(); NEW.${revoked} := NULL; ` +
        `ELSE NEW.${issued} := OLD.${issued}; ` +
        `IF NEW."status" IN (${revoking}) AND NEW."status" IS DISTINCT FROM OLD."status" ` +
        `THEN NEW.${revoked} := clock_timestamp(); ELSE NEW.${revoked} := OLD.${revoked}; END IF; ` +
        `END IF; RETURN NEW; END $$;`,
      `DROP TRIGGER IF EXISTS "__membership_times" ON ${table};`,
      `CREATE TRIGGER "__membership_times" BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}();`,
    ])
      out.push({ op: "sqlExec", sql });
  }
  return out;
}

/** Judge each `migration` block's steps for ONE module against that module's
 *  baseline snapshot, reporting per step whether it is already spent.  What
 *  makes a step spent is read off the snapshot, never guessed:
 *
 *   - a raw `sql` step / TPH fix-up — its key is in `appliedDataMigrations`,
 *     the ledger that stops it re-running;
 *   - a column rename — the table has the new column and not the old one, or
 *     the ledger has its key (a model may declare the old name again);
 *   - a table rename — the new relation exists and the old one does not;
 *   - a backfill — the column is already in the table and this generation
 *     emits no UPDATE for it (the add or flip it rode is behind us, so the
 *     step is inert from here on).
 *
 *  A missing baseline (first run), or a table the snapshot does not have,
 *  makes the step live: the advisory stays silent rather than guess. */
function judgeBlocksAgainstBaseline(
  m: EnrichedSubdomainIR,
  baseline: SchemaSnapshot | null,
  options: BuildMigrationsOptions,
  sqlForModule: readonly { migration: string; index: number }[],
  enumRenames: readonly EnumValueRenameIntentIR[],
  structuralSteps: readonly MigrationStep[],
  mark: (block: string, spent: boolean) => void,
  resolvers: {
    schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined;
    contextSchemaOf: (ctx: EnrichedBoundedContextIR) => string | undefined;
    tableStepEnv: TableStepEnv;
  },
): void {
  const applied = new Set(baseline?.appliedDataMigrations ?? []);
  const tableOf = (schema: string | undefined, name: string): TableShape | undefined => {
    if (!baseline) return undefined;
    const exact = baseline.tables.find((t) => qkey(t.schema, t.name) === qkey(schema, name));
    if (exact) return exact;
    const bare = baseline.tables.filter((t) => t.name === name);
    return bare.length === 1 ? bare[0] : undefined;
  };
  const hasCol = (t: TableShape, col: string): boolean => t.columns.some((c) => c.name === col);
  // A backfill this very generation runs (a NULL → NOT NULL flip of a column
  // the baseline already has) is live until the NEXT generation.
  const runningNow = new Set(
    structuralSteps.flatMap((st) =>
      st.op === "backfillColumn"
        ? [`${qkey(st.schema, st.table)}.${st.column}`]
        : st.op === "addColumn"
          ? [`${qkey(st.schema, st.table)}.${st.column.name}`]
          : [],
    ),
  );
  // A value-object field rename names the field's group of leaf columns, not
  // a column (see `expandValueObjectRenames`).
  const hasColOrGroup = (t: TableShape, col: string): boolean =>
    t.columns.some((c) => c.name === col || c.voGroup === col);
  const columnRenameSpent = (r: TableColumnRename): boolean => {
    const t = tableOf(r.schema, r.table);
    return t !== undefined && hasColOrGroup(t, r.to) && !hasColOrGroup(t, r.from);
  };
  const blocks = new Set<string>([
    ...(options.renameIntents ?? []).map((i) => i.migration),
    ...(options.tableRenameIntents ?? []).map((i) => i.migration),
    ...(options.backfillIntents ?? []).map((i) => i.migration),
    ...sqlForModule.map((st) => st.migration),
    ...enumRenames.map((r) => r.migration),
  ]);
  for (const block of blocks) {
    for (const st of sqlForModule) {
      if (st.migration === block) mark(block, applied.has(`${st.migration}#${st.index}`));
    }
    for (const r of enumRenames) {
      if (r.migration === block) mark(block, applied.has(enumRenameKey(r)));
    }
    const ofBlock = <T extends { migration: string }>(xs: readonly T[] | undefined): T[] =>
      (xs ?? []).filter((x) => x.migration === block);
    for (const intent of ofBlock(options.renameIntents)) {
      const ran = applied.has(renameKey(intent, intent.aggregate));
      for (const r of resolveRenames(m, [intent], resolvers.schemaOf)) {
        mark(block, ran || columnRenameSpent(r));
      }
    }
    const plan = resolveTableRenames(
      m,
      ofBlock(options.tableRenameIntents),
      resolvers.schemaOf,
      resolvers.contextSchemaOf,
      resolvers.tableStepEnv,
    );
    for (const tr of plan.tableRenames) {
      const fromSchema = tr.fromSchema === undefined ? tr.schema : (tr.fromSchema ?? undefined);
      mark(
        block,
        tableOf(tr.schema, tr.to) !== undefined && tableOf(fromSchema, tr.from) === undefined,
      );
    }
    for (const r of plan.columnRenames) mark(block, columnRenameSpent(r));
    for (const f of plan.dataFixups) if (!f.withSource) mark(block, applied.has(f.key));
    for (const b of resolveBackfills(m, ofBlock(options.backfillIntents), resolvers.schemaOf)) {
      const t = tableOf(b.schema, b.table);
      const now = runningNow.has(`${qkey(b.schema, b.table)}.${b.column}`);
      mark(block, !now && t !== undefined && hasCol(t, b.column));
    }
  }
}

/** Resolve a model's rename intents to per-table column renames for ONE module
 *  (M-T2.1).  Filters to intents whose aggregate lives in this module, maps the
 *  aggregate to its table (`plural(snake(name))`) and Postgres schema (the same
 *  binding-aware resolver the table build uses), and snake-cases the field
 *  names to column names.  Returned as a flat list — `diffSchema` indexes it
 *  by relation internally. */
function resolveRenames(
  module: EnrichedSubdomainIR,
  intents: readonly PendingRename[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): TableColumnRename[] {
  const out: TableColumnRename[] = [];
  if (intents.length === 0) return out;
  const ctxByName = new Map<string, EnrichedBoundedContextIR>();
  for (const ctx of module.contexts) ctxByName.set(ctx.name, ctx);
  for (const ri of intents) {
    const ctx = ctxByName.get(ri.context);
    if (!ctx) continue; // aggregate's context is in another module
    const agg = ctx.aggregates.find((a) => a.name === ri.aggregate);
    if (!agg) continue;
    out.push({
      // A TPH concrete owns NO table of its own — its columns live on the TPH
      // root's shared table.  Route through `tableOwnerName` (as resolveBackfills
      // / resolveTableRenames do) so a `rename Concrete.x -> y` targets the base
      // table; `plural(snake(ri.aggregate))` would index the rename under a
      // nonexistent `concretes` table, so diffTable would never see it and the
      // declared rename would silently degrade to a drop+add (data loss).
      table: aggregateTableName(agg, ctx.aggregates),
      schema: schemaOf(agg, ctx),
      from: renamedColumn(agg, ri, ri.from),
      to: renamedColumn(agg, ri, ri.to),
      fromField: ri.from,
      toField: ri.to,
      ...(ri.kept ? { kept: true as const } : {}),
    });
    // The lineage of the old value goes with it: the column that keeps the old
    // name's lineage column belongs to a field with no history yet.
    if (ri.kept && agg.fields.some((f) => f.name === ri.to && f.provenanced)) {
      out.push({
        table: aggregateTableName(agg, ctx.aggregates),
        schema: schemaOf(agg, ctx),
        from: `${valueColumn(ri.from)}_provenance`,
        to: `${valueColumn(ri.to)}_provenance`,
        kept: true,
      });
    }
  }
  return out;
}

/** The declared renames of `contains` clauses.  A step names a clause of the aggregate, so a
 *  clause of a part keeps its name. */
function clauseRenames(
  module: EnrichedSubdomainIR,
  intents: readonly PendingRename[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): ClauseRename[] {
  return intents.flatMap((ri) => {
    const ctx = module.contexts.find((c) => c.name === ri.context);
    const agg = ctx?.aggregates.find((a) => a.name === ri.aggregate);
    const clause = agg?.contains.find((c) => c.name === ri.to);
    const part = agg?.parts.find((p) => p.name === clause?.partName);
    if (!ctx || !agg || !part) return [];
    const owner = partKeys(agg, part.name, tableOwnerName(agg, ctx.aggregates)).owners[0]!;
    const schema = schemaOf(agg, ctx);
    return [
      {
        table: partTableName(part),
        ...(schema === undefined ? {} : { schema }),
        ownerColumn: owner.column,
        from: ri.from,
        to: ri.to,
        ...(ri.kept ? { kept: true } : {}),
      },
    ];
  });
}

/** The table renames of declared field renames whose field has a table of its
 *  own: a value-object list's child table and an `X id[]` join table are named
 *  `<owner>_<field>`. */
function listFieldTableRenames(
  module: EnrichedSubdomainIR,
  intents: readonly RenameIntentIR[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): ResolvedTableRename[] {
  return intents.flatMap((ri) => {
    const ctx = module.contexts.find((c) => c.name === ri.context);
    const agg = ctx?.aggregates.find((a) => a.name === ri.aggregate);
    if (!ctx || !agg) return [];
    const tables = [
      ...valueCollectionsFor(agg).map((vc) => ({ field: vc.fieldName, table: vc.childTable })),
      ...agg.associations.map((a) => ({ field: a.fieldName, table: a.joinTable })),
    ];
    const suffix = `_${snake(ri.to)}`;
    return tables
      .filter((t) => t.field === ri.to && t.table.endsWith(suffix))
      .map((t) => ({
        from: `${t.table.slice(0, -suffix.length)}_${snake(ri.from)}`,
        to: t.table,
        schema: schemaOf(agg, ctx),
      }));
  });
}

/** A renamed entity part (`Shopper.Note -> Memo`): its table, the tables of its
 *  value-object lists, and the owner key every table below it carries. */
function partRenamePlan(
  module: EnrichedSubdomainIR,
  intents: readonly RenameIntentIR[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
  recorded: TableStepEnv["recorded"],
): { tableRenames: ResolvedTableRename[]; columnRenames: TableColumnRename[] } {
  const tableRenames: ResolvedTableRename[] = [];
  const columnRenames: TableColumnRename[] = [];
  for (const ri of intents) {
    const ctx = module.contexts.find((c) => c.name === ri.context);
    const agg = ctx?.aggregates.find((a) => a.name === ri.aggregate);
    const part = agg?.parts.find((p) => p.name === ri.to);
    if (!ctx || !agg || !part) continue;
    const schema = schemaOf(agg, ctx);
    const [oldStem, newStem] = [snake(ri.from), snake(ri.to)];
    tableRenames.push({
      from: recorded(ri.from, oldSpellings(ri.from)),
      to: partTableName(part),
      schema,
    });
    const kept = agg.parts.some((p) => p.name === ri.from);
    const ownerKey = {
      from: ownerKeyColumn(ri.from),
      to: ownerKeyColumn(ri.to),
      ...(kept ? { kept: true as const } : {}),
    };
    for (const vc of valueCollectionsFor(part)) {
      if (!vc.childTable.startsWith(`${newStem}_`)) continue;
      tableRenames.push({
        from: oldStem + vc.childTable.slice(newStem.length),
        to: vc.childTable,
        schema,
      });
      columnRenames.push({ table: vc.childTable, schema, ...ownerKey });
    }
    for (const child of agg.parts) {
      if (child !== part) columnRenames.push({ table: partTableName(child), schema, ...ownerKey });
    }
  }
  return { tableRenames, columnRenames };
}

/** Two fields that trade names in one block (`A.x -> y  A.y -> x`): both
 *  columns exist before and after, so no diff shows it, and the values change
 *  places instead.  Ledgered — nothing in the schema says it has run. */
function swappedFieldFixups(
  module: EnrichedSubdomainIR,
  intents: readonly RenameIntentIR[],
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): { key: string; sql: string }[] {
  const out: { key: string; sql: string }[] = [];
  for (const [i, a] of intents.entries()) {
    const back = intents
      .slice(i + 1)
      .find(
        (b) =>
          b.migration === a.migration &&
          b.context === a.context &&
          b.aggregate === a.aggregate &&
          b.from === a.to &&
          b.to === a.from,
      );
    if (!back) continue;
    const [r] = resolveRenames(module, [a], schemaOf);
    if (!r) continue;
    const column = (s: SchemaSnapshot | null, name: string): ColumnShape | undefined =>
      s?.tables
        .find((t) => t.name === r.table && t.schema === r.schema)
        ?.columns.find((c) => c.name === name);
    const [x, y] = [column(baseline, r.from), column(baseline, r.to)];
    const trades =
      x !== undefined &&
      y !== undefined &&
      columnTypeEqual(x.type, y.type) &&
      x.nullable === y.nullable &&
      column(next, r.from) !== undefined &&
      column(next, r.to) !== undefined;
    if (baseline !== null && !trades) continue;
    const [from, to] = [quoteIdent(r.from), quoteIdent(r.to)];
    out.push({
      key: `${a.migration}#swap:${a.aggregate}.${a.from}<->${a.to}`,
      sql: `UPDATE ${qualifiedSql(r.schema, r.table)} SET ${from} = ${to}, ${to} = ${from}`,
    });
  }
  return out;
}

/** Generator-side table-name corrections, as `renameTable`s (D13).  A saga
 *  table once spelled `plural(snake(wf))` double-pluralised an `-ies` stem
 *  (`replicate_policieses`); {@link workflowStateTableName} now keeps it
 *  (`replicate_policies`).  An existing project's baseline still records the
 *  old relation, so each corrected name is offered to `diffSchema` as a
 *  rename — which applies it only when the baseline holds the OLD relation and
 *  not the new one, so a fresh project (no baseline) or an already-renamed
 *  one is untouched, and the delta is an `ALTER TABLE … RENAME`, never a
 *  drop + create.  Skipped when the old spelling is itself a live table in
 *  `next` (it then pairs with itself). */
function namingFixTableRenames(
  module: EnrichedSubdomainIR,
  next: SchemaSnapshot,
): ResolvedTableRename[] {
  const out: ResolvedTableRename[] = [];
  const liveNames = new Set(next.tables.map((t) => t.name));
  for (const ctx of module.contexts) {
    for (const wf of ctx.workflows) {
      if (!hasStateRow(wf)) continue; // no state table
      const from = legacyWorkflowStateTableName(wf.name);
      const to = workflowStateTableName(wf.name);
      if (from === to || liveNames.has(from)) continue;
      for (const t of next.tables) {
        if (t.name === to) out.push({ from, to, schema: t.schema });
      }
    }
  }
  return out;
}

/** Resolve a model's backfill intents (M-T2.3) to physical columns + rendered
 *  SQL for ONE module.  Mirrors {@link resolveRenames}: filters to intents
 *  whose aggregate lives in this module, maps to the owning table(s) (the TPH
 *  root's shared table for a TPH concrete; every concrete's table for a TPC
 *  base) and snake-cased column, and
 *  renders the value expression with sibling scalar fields as column refs.
 *  Intents the phase-⑦ validator rejected (non-scalar target, unrenderable
 *  expression) are silently skipped — they were already reported. */
function resolveBackfills(
  module: EnrichedSubdomainIR,
  intents: readonly BackfillIntentIR[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
): ResolvedBackfill[] {
  const out: ResolvedBackfill[] = [];
  if (intents.length === 0) return out;
  const ctxByName = new Map<string, EnrichedBoundedContextIR>();
  for (const ctx of module.contexts) ctxByName.set(ctx.name, ctx);
  const isScalar = (t: TypeIR): boolean =>
    t.kind === "primitive" ||
    t.kind === "enum" ||
    t.kind === "id" ||
    (t.kind === "optional" && isScalar(t.inner));
  for (const { intent: bi, column, nullable, value } of intents.flatMap((intent) => {
    const ctx = ctxByName.get(intent.context);
    const field = ctx?.aggregates
      .find((a) => a.name === intent.aggregate)
      ?.fields.find((f) => f.name === intent.field);
    if (!ctx || !field || !(isScalar(field.type) || field.type.kind === "valueobject")) return [];
    return (backfillColumns(field, intent.value, ctx) ?? []).map((c) => ({ intent, ...c }));
  })) {
    const ctx = ctxByName.get(bi.context);
    if (!ctx) continue; // aggregate's context is in another module
    const agg = ctx.aggregates.find((a) => a.name === bi.aggregate);
    if (!agg) continue;
    // A value is a constant when rendering it never resolves a column.  The
    // renderer's vocabulary holds no volatile function (`now()` is STABLE —
    // one value per statement, the same one a column default takes), so
    // such a value is identical for every row.  A NULL constant is left on
    // the UPDATE path: it backfills nothing, and the NOT NULL it precedes
    // should fail exactly as it does there.
    let readsColumn = false;
    const columnFor = (name: string): string | undefined => {
      readsColumn = true;
      const sibling = agg.fields.find((f) => f.name === name);
      return sibling && isScalar(sibling.type) ? columnOf(sibling) : undefined;
    };
    let valueSql: string;
    try {
      valueSql = renderSqlScalarExpr(value, { columnFor });
    } catch {
      continue; // outside the SQL subset — validator reported
    }
    // An added part of a value object that is left out is null already.
    if (valueSql === "NULL" && nullable && agg.fields.every((f) => columnOf(f) !== column))
      continue;
    const constant = !readsColumn && valueSql !== "NULL";
    // A TPC base owns no table: its fields live on every concrete's own
    // table, under the same column names, so the step fans out to each of
    // them with the one rendered value.  Anything else has exactly one
    // owning table (a TPH concrete's is the root base's shared table).
    const targets: readonly EnrichedAggregateIR[] = isTpcBase(agg, ctx.aggregates)
      ? ctx.aggregates.filter((a) => tpcConcretesOf(agg, ctx.aggregates).includes(a))
      : [agg];
    for (const target of targets) {
      out.push({
        table: aggregateTableName(target, ctx.aggregates),
        schema: schemaOf(target, ctx),
        column,
        valueSql,
        ...(constant ? { constant: true } : {}),
      });
    }
  }
  return out;
}

/** Where a table step looks up relations it does not own: every module's
 *  baseline and next schema, so a move can find its source tables in another
 *  module's chain and tell whether a context's event log survives. */
interface TableStepEnv {
  /** Every context of the system — a step's target and its old context may
   *  live in any module. */
  contexts: readonly EnrichedBoundedContextIR[];
  /** True when some module's baseline records the relation. */
  inBaseline: (schema: string | undefined, name: string) => boolean;
  /** True when some module's next schema declares the relation. */
  inNext: (schema: string | undefined, name: string) => boolean;
  /** The table some baseline records for a declaration that has since been
   *  renamed: the one stamped with its name, else the first of `spellings`
   *  a baseline holds, else the first of `spellings`. */
  recorded: (declaration: string, spellings: readonly string[]) => string;
}

/** One ledgered data fix-up a table step implies.  `before` places it ahead
 *  of the generation's structural steps; `withSource` routes it to the module
 *  whose baseline holds `sourceTable` (the module that drops it), instead of
 *  the step's own (target) module. */
interface TableStepFixup {
  key: string;
  sql: string;
  before?: boolean;
  withSource?: { schema: string | undefined; name: string };
}

/** How the table of a declaration that is gone from the model may be spelled. */
function oldSpellings(name: string): string[] {
  return [tableNameFor(name), undeclaredEraTableName(snake(name))];
}

/** Resolve a module's table steps to a `renameTable` plan + the FK-column
 *  renames the cascade implies.  A step belongs to the module that owns its
 *  TARGET (the declaration as it is now); for each:
 *
 *   - an AGGREGATE — the root table `plural(snake(old))` → `plural(snake(new))`,
 *     every OWNED child table (value-collection child tables + association join
 *     tables named `snake(agg)_<field>`, whose stem swaps; contained parts and
 *     their value collections, named for the part), and the owner FK columns
 *     `snake(agg)_id` on all of them.  A TPH base carries its concretes' part
 *     and join tables along.
 *   - a WORKFLOW — its correlation-state table.
 *   - a PROJECTION — its read-model table, when it is materialized.
 *   - an event-sourced aggregate or workflow — no table of its own; its rows in
 *     the per-context `<ctx>_events` log carry `stream_type = "<Name>"`, so a
 *     rename rewrites them, and a move takes the whole log along when nothing
 *     else is left in it and the new context has no log yet, or copies its own
 *     rows across otherwise.
 *
 *  On the qualified form (`A.Old -> B.New`) every table also changes schema:
 *  from the old context's (read off the baselines when that context is gone)
 *  to the new one's.  Old names are derived by substituting the NEW snake stem
 *  back to the OLD one on the enriched (new) descriptor, so they can't drift
 *  from what the schema emitter produced.  Emission is guarded downstream by
 *  baseline existence (`diffSchema`), so a candidate whose old relation/column
 *  never existed (a same-generation add, or a nested part FK'd to a sibling
 *  not the root) is silently dropped — never a rename against a missing
 *  object. */
function resolveTableRenames(
  module: EnrichedSubdomainIR,
  intents: readonly TableRenameIntentIR[],
  schemaOf: (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR) => string | undefined,
  /** Context-schema resolver (the same one `schemaFromModule` stamps on the
   *  per-context `<ctx>_events` log and the saga / read-model tables). */
  contextSchemaOf: (ctx: EnrichedBoundedContextIR) => string | undefined,
  env: TableStepEnv,
): {
  tableRenames: ResolvedTableRename[];
  columnRenames: TableColumnRename[];
  /** Ledgered data fix-ups (M-T2.3): a renamed TPH CONCRETE or event-sourced
   *  stream changes no DDL but strands its discriminator rows, and a moved
   *  stream's rows may have to be copied between two context logs — so the
   *  step emits one-shot statements, keyed for the snapshot's
   *  `appliedDataMigrations` ledger (no structural step exists to be naturally
   *  inert against). */
  dataFixups: TableStepFixup[];
} {
  const tableRenames: ResolvedTableRename[] = [];
  const columnRenames: TableColumnRename[] = [];
  const dataFixups: TableStepFixup[] = [];
  if (intents.length === 0) return { tableRenames, columnRenames, dataFixups };
  const qualified = (schema: string | undefined, name: string) =>
    schema ? `"${schema}"."${name}"` : `"${name}"`;
  /** The renames of one table step: `fromSchema` only on a move. */
  const push = (
    from: string,
    to: string,
    schema: string | undefined,
    move: { fromSchema: string | undefined } | undefined,
  ): void => {
    if (move && (move.fromSchema !== schema || from !== to)) {
      tableRenames.push({ from, to, schema, fromSchema: move.fromSchema ?? null });
    } else if (from !== to) {
      tableRenames.push({ from, to, schema });
    }
  };
  for (const ri of intents) {
    const resolved = resolveTableStepTarget(env.contexts, ri);
    if (!resolved.ok) continue; // phase ⑦ reported it
    const { kind, ctx } = resolved.target;
    if (!module.contexts.includes(ctx)) continue; // the target's own module emits it
    const isMove = ri.fromContext !== undefined && ri.fromContext !== ctx.name;
    if (!isMove && ri.from === ri.to) continue; // no-op (validator flags)
    const oldStem = snake(ri.from);
    const newStem = snake(ri.to);
    // The schema the old tables live in.  A rename in place keeps each table's
    // own; a move reads the old context's, trying in turn its resolved schema
    // (when it is still declared), its default `snake(<ctx>)`, and the default
    // search-path schema, and takes the first the baselines hold `probe` in.
    const oldCtx = isMove ? env.contexts.find((c) => c.name === ri.fromContext) : undefined;
    const oldSchemaFor = (probe: string): string | undefined => {
      const candidates = [
        ...(oldCtx ? [contextSchemaOf(oldCtx)] : []),
        snake(ri.fromContext!),
        undefined,
      ];
      return candidates.find((s) => env.inBaseline(s, probe)) ?? candidates[0];
    };

    if (kind === "workflow" || kind === "projection") {
      const newSchema = contextSchemaOf(ctx);
      if (kind === "workflow") {
        const wf = ctx.workflows.find((w) => w.name === ri.to)!;
        if (wf.eventSourced) {
          streamFixups(ri, ctx, isMove, oldSchemaFor);
          continue;
        }
        if (!wf.correlationField) continue; // no state table
        const from = env.recorded(ri.from, [
          workflowStateTableName(ri.from),
          undeclaredEraTableName(snake(ri.from)),
        ]);
        const to = workflowStateTableName(ri.to);
        push(from, to, newSchema, isMove ? { fromSchema: oldSchemaFor(from) } : undefined);
      } else {
        const proj = ctx.projections.find((p) => p.name === ri.to)!;
        if (!isMaterializedProjection(proj)) continue; // query-time: no table
        // The old name has no node any more: read the chain.
        for (const part of foldTables([proj])) {
          const was = `${ri.from}${part.name.slice(proj.name.length)}`;
          const from = env.recorded(was, oldSpellings(was));
          // The shared table is new when the projection took its first shared event.
          const held = isMove ? oldSchemaFor(from) : newSchema;
          if (part.name !== proj.name && !env.inBaseline(held, from)) continue;
          push(
            from,
            projectionTableName(part),
            newSchema,
            isMove ? { fromSchema: oldSchemaFor(from) } : undefined,
          );
        }
      }
      continue;
    }

    const agg = ctx.aggregates.find((a) => a.name === ri.to)!;
    const schema = schemaOf(agg, ctx);
    const move = isMove
      ? { fromSchema: oldSchemaFor(aggregateTableName(agg, ctx.aggregates)) }
      : undefined;

    // TPH concrete: no owned root table — but the shared table's `kind`
    // discriminator rows still say the OLD name.  Emit the one-shot fix-up
    // (M-T2.3 ledgered sqlExec).  Its part and join tables move with the base.
    if (isTphConcrete(agg, ctx.aggregates)) {
      if (oldStem === newStem) continue;
      const baseTable = aggregateTableName(agg, ctx.aggregates);
      dataFixups.push({
        key: `${ri.migration}#tph:${ri.from}->${ri.to}`,
        sql: `UPDATE ${qualified(schema, baseTable)} SET "kind" = '${ri.to}' WHERE "kind" = '${ri.from}'`,
      });
      continue;
    }

    // Event-sourced (`persistedAs: eventLog`): no owned table — its stream
    // lives in the per-context `<ctx>_events` log.
    if (agg.persistedAs === "eventLog") {
      streamFixups(ri, ctx, isMove, oldSchemaFor);
      continue;
    }

    // Substitute the NEW snake stem prefix back to the OLD one on a derived
    // child-table / FK-column name (`snake(agg)_<suffix>`).  Undefined when the
    // name doesn't embed the aggregate stem (e.g. a self-referential
    // association's disambiguated `owner_id`), so it isn't cascaded.
    const subStem = (name: string): string | undefined => {
      if (name === newStem) return oldStem;
      if (name.startsWith(`${newStem}_`)) return oldStem + name.slice(newStem.length);
      return undefined;
    };
    const renamed = oldStem !== newStem;

    // Root table — plural, so computed directly (irregular plurals like
    // `category → categories` don't survive a bare prefix substitution).
    push(
      env.recorded(ri.from, oldSpellings(ri.from)),
      aggregateTableName(agg, ctx.aggregates),
      schema,
      move,
    );

    // Value-object collection child tables owned by the ROOT (`field: VO[]`)
    // and association join tables (`Target id[]`): table and owner FK both
    // embed the aggregate stem.
    for (const vc of valueCollectionsFor(agg)) {
      push(subStem(vc.childTable) ?? vc.childTable, vc.childTable, schema, move);
      const oldFk = subStem(vc.parentFk);
      if (renamed && oldFk) {
        columnRenames.push({ table: vc.childTable, schema, from: oldFk, to: vc.parentFk });
      }
    }
    for (const assoc of agg.associations) {
      push(subStem(assoc.joinTable) ?? assoc.joinTable, assoc.joinTable, schema, move);
      const oldFk = subStem(assoc.ownerFk);
      if (renamed && oldFk) {
        columnRenames.push({ table: assoc.joinTable, schema, from: oldFk, to: assoc.ownerFk });
      }
    }

    // Contained parts keep their own table names (and so do their value
    // collections, named for the part); they only move.  A root-level part's
    // owner FK column is `snake(agg)_id`, which the rename moves.  A nested
    // part FKs its sibling (not the root), so its `snake(agg)_id` column never
    // existed and the baseline guard drops the candidate.
    for (const part of agg.parts) {
      const table = partTableName(part);
      if (move) {
        push(table, table, schema, move);
        for (const vc of valueCollectionsFor(part))
          push(vc.childTable, vc.childTable, schema, move);
      }
      if (renamed) {
        columnRenames.push({
          table,
          schema,
          from: ownerKeyColumn(ri.from),
          to: ownerKeyColumn(ri.to),
        });
      }
    }

    // A TPH base's concretes own no root table, but their parts and join tables
    // live beside the shared table and move with it.
    if (move && isTphBase(agg, ctx.aggregates)) {
      for (const c of ctx.aggregates.filter((a) => isTphConcrete(a, ctx.aggregates))) {
        if (tableOwnerName(c, ctx.aggregates) !== agg.name) continue;
        for (const part of c.parts) {
          const table = partTableName(part);
          push(table, table, schema, move);
        }
        for (const assoc of c.associations) push(assoc.joinTable, assoc.joinTable, schema, move);
      }
    }
  }

  // Sibling reference-collection `targetFk` cascade (M-T2.1 b).  A join table
  // for `Sibling.xs: New id[]` carries a `targetFk` column named for the
  // RENAMED aggregate (`new_id`, formerly `old_id`).  That join table is owned
  // by the SIBLING, which may live in ANOTHER module, so the primary cascade
  // above (owner-scoped, `New`'s own tables) never reaches it — leaving the
  // column change to the destructive gate.  This second pass runs THIS module's
  // aggregates against the GLOBAL intent list and emits the `old_id -> new_id`
  // column rename on every join table this module owns whose association points
  // at a renamed aggregate.  Guarded downstream by baseline existence, so a
  // join table that predates the rename (or a same-generation add) is dropped.
  const intentByNewAgg = new Map<string, TableRenameIntentIR>();
  for (const ri of intents) {
    const r = resolveTableStepTarget(env.contexts, ri);
    if (r.ok && r.target.kind === "aggregate" && ri.from !== ri.to) intentByNewAgg.set(ri.to, ri);
  }
  if (intentByNewAgg.size > 0) {
    for (const ctx of module.contexts) {
      for (const agg of ctx.aggregates) {
        for (const assoc of agg.associations) {
          const ri = intentByNewAgg.get(assoc.targetAgg);
          if (!ri) continue;
          // The renamed aggregate's OWN associations are the primary cascade's
          // job (ownerFk, above); the disambiguated self-collision column
          // (`target_id`) embeds no stem, so there's nothing to cascade.
          if (assoc.ownerAgg === ri.to) continue;
          const newStem = snake(ri.to);
          if (assoc.targetFk !== ownerKeyColumn(ri.to)) continue;
          const oldStem = snake(ri.from);
          if (oldStem === newStem) continue;
          columnRenames.push({
            table: assoc.joinTable,
            schema: schemaOf(agg, ctx),
            from: ownerKeyColumn(ri.from),
            to: assoc.targetFk,
          });
        }
      }
    }
  }
  // Two streams moving out of one log share its move and its sequence rename.
  const seenFixup = new Set<string>();
  const fixups = dataFixups.filter((f) => !seenFixup.has(f.key) && seenFixup.add(f.key));
  return { tableRenames, columnRenames, dataFixups: fixups };

  /** An event-sourced aggregate's or workflow's stream: its rows in the
   *  per-context log are discriminated by `stream_type = "<Name>"` (every
   *  backend stamps the exact declaration NAME).  A rename rewrites them — the
   *  same *silent*-corruption shape as the TPH `kind` discriminator.  A move
   *  takes the whole old log along (`SET SCHEMA` + rename) when no stream is
   *  left in it and the new context has no log yet; otherwise it copies the
   *  stream's rows into the new log and deletes them from the old one — ahead
   *  of the structural steps when the old log is dropped this generation
   *  (its module runs the copy), after them otherwise (the new log may be
   *  created by them). */
  function streamFixups(
    ri: TableRenameIntentIR,
    ctx: EnrichedBoundedContextIR,
    isMove: boolean,
    oldSchemaFor: (probe: string) => string | undefined,
  ): void {
    const newLog = eventLogTable(ctx.name);
    const newSchema = contextSchemaOf(ctx);
    const target = qualified(newSchema, newLog);
    const rewrite = (key: string, table: string) =>
      dataFixups.push({
        key: `${ri.migration}#${key}:${ri.from}->${ri.to}`,
        sql: `UPDATE ${table} SET "stream_type" = '${ri.to}' WHERE "stream_type" = '${ri.from}'`,
      });
    if (!isMove) {
      if (ri.from !== ri.to) rewrite("eventlog", target);
      return;
    }
    const oldLog = eventLogTable(ri.fromContext!);
    const oldSchema = oldSchemaFor(oldLog);
    // No baseline holds the old log: there is nothing (left) to move — the
    // move is recorded already, or the stream never had a log.
    if (!env.inBaseline(oldSchema, oldLog)) return;
    const oldGone = !env.inNext(oldSchema, oldLog);
    const newIsNew = !env.inBaseline(newSchema, newLog);
    if (oldGone && newIsNew) {
      push(oldLog, newLog, newSchema, { fromSchema: oldSchema });
      // The `seq` cursor's sequence moved with the table but keeps its name;
      // renaming it leaves the log identical to one created fresh.
      if (oldLog !== newLog) {
        dataFixups.push({
          key: `${ri.migration}#eventlog-seq:${oldLog}->${newLog}`,
          sql: `ALTER SEQUENCE IF EXISTS ${qualified(newSchema, `${oldLog}_seq_seq`)} RENAME TO "${newLog}_seq_seq"`,
        });
      }
      if (ri.from !== ri.to) rewrite("eventlog", target);
      return;
    }
    const source = qualified(oldSchema, oldLog);
    const cols = `"stream_id", "version", "type", "data", "occurred_at"`;
    const placement = oldGone
      ? { before: true, withSource: { schema: oldSchema, name: oldLog } }
      : {};
    dataFixups.push({
      key: `${ri.migration}#eventlog-copy:${ri.fromContext}.${ri.from}->${ctx.name}.${ri.to}`,
      sql:
        `INSERT INTO ${target} ("stream_type", ${cols}) ` +
        `SELECT '${ri.to}', ${cols} FROM ${source} WHERE "stream_type" = '${ri.from}' ORDER BY "seq"`,
      ...placement,
    });
    dataFixups.push({
      key: `${ri.migration}#eventlog-delete:${ri.fromContext}.${ri.from}->${ctx.name}.${ri.to}`,
      sql: `DELETE FROM ${source} WHERE "stream_type" = '${ri.from}'`,
      ...placement,
    });
  }
}

// ---------------------------------------------------------------------------
// schemaFromModule helpers
// ---------------------------------------------------------------------------

interface AggCtxPair {
  agg: EnrichedAggregateIR;
  ctx: EnrichedBoundedContextIR;
}

/** Every aggregate in the module paired with its OWNING context (identity),
 *  contexts then aggregates in name order (deterministic).  The pairing is
 *  what lets the schema/shape resolvers stay identity-based rather than
 *  name-based (audit finding 16). */
function collectAggregatePairs(module: EnrichedSubdomainIR): AggCtxPair[] {
  const acc: AggCtxPair[] = [];
  const ctxs = [...module.contexts].sort((a, b) => a.name.localeCompare(b.name));
  for (const ctx of ctxs) {
    const aggs = [...ctx.aggregates].sort((a, b) => a.name.localeCompare(b.name));
    // A built-in's rows live in a runtime table: it derives no table.
    for (const agg of aggs) if (!keepsRowsInRuntimeTable(agg)) acc.push({ agg, ctx });
  }
  return acc;
}

/** Deterministic constraint name for a `unique (...)` index:
 *  `<table>_<col1>_<col2>_uq` (a TPH concrete's own key adds its discriminator:
 *  `<table>_<kind>_<cols>_uq`).  The name is the join key the backends'
 *  23505 → 409 conflict mapping resolves back to a field, so it must be a
 *  pure function of the table + columns (uniqueness-and-indexes.md §4).  Lives
 *  in `util/naming.ts` so the Ecto changeset shares it; re-exported here. */
export { uniqueIndexName };

/** The fields stored in the table of `entity`: an aggregate's (with those of
 *  the subtypes its table holds) or a contained part's. */
function storedFieldsOf(entity: string, pool: readonly AggregateIR[]): readonly FieldIR[] {
  return [
    ...pool.filter((a) => tableOwnerName(a, pool) === entity || a.name === entity),
    ...pool.flatMap((a) => a.parts).filter((p) => p.name === entity),
  ].flatMap((d) => d.fields);
}

/** Attach each manual `index: [...]` spec to its EXPLICITLY-named entity's
 *  table (uniqueness-and-indexes.md §3.2) — the entity resolves to
 *  `plural(snake(entity))`, matching an aggregate root or a contained-part
 *  table among the ones this aggregate produced.  A spec whose entity isn't in
 *  `tables` is skipped (a sibling aggregate owns it).  Non-unique, named
 *  `<table>_<cols>_idx`; deduped against an existing index of the same name. */
function applyManualIndexes(
  tables: readonly TableShape[],
  specs: readonly ManualIndexIR[],
  pool: readonly AggregateIR[],
): void {
  for (const spec of specs) {
    const target = tableNameFor(spec.entity);
    const table = tables.find((t) => t.name === target);
    if (!table) continue;
    const fields = storedFieldsOf(spec.entity, pool);
    // A pinned baseline may be a source phase ⑦ refuses: an index over a field
    // that is gone names no column, so its database never had it.
    if (!spec.columns.every((c) => c === "id" || fields.some((f) => f.name === c))) continue;
    const columns = spec.columns.map((c) => columnNamed(fields, c));
    const name = `${table.name}_${columns.join("_")}_idx`;
    if (table.indexes.some((i) => i.name === name)) continue;
    table.indexes.push({ name, table: table.name, columns, unique: false });
  }
}

/** Derived tenant read indexes (docs/tenancy.md): an aggregate whose generated
 *  reads all compare the tenant column (`tableReadsByTenant`), so any of its tables
 *  that physically carries the column gets a non-unique
 *  `<table>_tenant_id_id_idx` over `(tenant_id, <primary key>)` (the FK-index
 *  naming convention).  Applied as a
 *  post-pass over the aggregate's produced tables so every persistence shape
 *  is covered exactly when the column exists — relational root, TPH shared
 *  table, embedded root; document/eventLog tables hold the field inside the
 *  blob/stream (no column) and are skipped naturally, as are parts and join
 *  tables (the filter targets the root).  Deduped against a hand-declared
 *  index of exactly that column list only — a unique composite over other
 *  columns still benefits from the ordered prefix index.  The
 *  registry, id-keyed and NOT `tenantOwned`, is read by id and gets none. */
function withTenantIndex(
  agg: AggregateIR,
  tables: TableShape[],
  pool: readonly AggregateIR[],
): TableShape[] {
  if (!tableReadsByTenant(agg, pool)) return tables;
  for (const t of tables) {
    if (!t.columns.some((c) => c.name === "tenant_id")) continue;
    // `(tenant_id, <primary key>)`: every generated list is
    // `WHERE tenant_id = $1 ORDER BY id LIMIT …`, which only a composite can
    // serve in order — on a single-column index Postgres walks the primary key
    // and discards every other tenant's rows to fill a page.  The composite is
    // a strict superset of the single-column one for equality lookups.
    const columns = ["tenant_id", ...t.primaryKey.filter((c) => c !== "tenant_id")];
    const key = columns.join(",");
    // A unique `(tenant_id)` admits one row per tenant, so a page is one row
    // and needs no ordered index.
    const singleRow = (ix: IndexShape) =>
      ix.unique && !ix.predicate && ix.columns.length === 1 && ix.columns[0] === "tenant_id";
    if (t.indexes.some((ix) => ix.columns.join(",") === key || singleRow(ix))) continue;
    t.indexes.push({
      name: `${t.name}_${columns.join("_")}_idx`,
      table: t.name,
      columns,
      unique: false,
    });
  }
  return tables;
}

/** Puts the tenant on every row of tenant data, on a live backend: each part's, join
 *  and value-list table carries its owner's `tenant_id`, and its key to the owner
 *  includes it.  A row is found by its tenant and its id together, so each of these
 *  tables with an `id` has a unique `(tenant_id, id)`: a key to it and the conflict
 *  target of a save both need one. */
function withRowTenant(tables: TableShape[], ctx: EnrichedBoundedContextIR): TableShape[] {
  if (columnNamingInForce() === "field-name") return tables;
  const classes = contextTenantTables(ctx, { tenancy: undefined });
  for (const t of tables) {
    const tenancy = classes.get(t.name);
    if (tenancy?.class !== "tenant") continue;
    const owners = tenancy.parentTables?.length;
    if (owners !== undefined) {
      const at = t.columns.findIndex((c) => t.foreignKeys[0]?.column === c.name);
      t.columns.splice(at, 0, { name: TENANT_COLUMN, type: tenantColumnType(), nullable: false });
      t.foreignKeys = t.foreignKeys.map((fk, i) =>
        i < owners ? { ...fk, tenantColumn: TENANT_COLUMN } : fk,
      );
    }
    if (t.primaryKey.length === 1 && t.primaryKey[0] === "id") uniqueInTenant(t);
  }
  return tables;
}

/** The owner of a child table that carries the tenant has the unique key its
 *  children's point at, also where only some of its rows are a tenant's (a table
 *  two subtypes share). */
function keyOwnersByTenant(tables: readonly TableShape[]): void {
  for (const t of tables) {
    for (const fk of t.foreignKeys) {
      if (fk.tenantColumn === undefined) continue;
      const owner = tables.find((o) => o.name === fk.refTable && o.schema === t.schema);
      if (!owner) throw new Error(`internal: the owner table of '${t.name}' is missing`);
      uniqueInTenant(owner);
    }
  }
}

function uniqueInTenant(t: TableShape): void {
  const columns = [TENANT_COLUMN, "id"];
  const existing = t.indexes.find((ix) => !ix.predicate && ix.columns.join() === columns.join());
  if (existing) existing.unique = true;
  else
    t.indexes.push({
      name: `${t.name}_${columns.join("_")}_idx`,
      table: t.name,
      columns,
      unique: true,
    });
}

/** Derive the DB unique index for each `unique (...)` declaration on the
 *  aggregate (uniqueness-and-indexes.md §4.1).  Columns snake-case to their
 *  physical names (validated scalar/id/enum fields — one column each).  A
 *  `softDeletable` aggregate gets a PARTIAL index (`WHERE is_deleted =
 *  false`) so re-creating a row whose predecessor was soft-deleted is
 *  allowed.  Empty when the aggregate declares no `unique` keys. */
/** The columns each built-in capability contributes (prelude.ts), by physical
 *  name — what `stampCapabilityColumns` recognises on an aggregate's table. */
const CAPABILITY_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  softDeletable: ["is_deleted", "deleted_at"],
  tenantOwned: ["tenant_id"],
  timestamped: ["created_at", "updated_at"],
  attributed: ["created_by", "updated_by"],
  optimisticallyConcurrent: [ROW_VERSION_COLUMN],
};

/** A REAL column DEFAULT a capability column carries in every `CREATE`.  `versioned`'s counter seeds new rows at
 *  1, so `row_version INTEGER NOT NULL DEFAULT 1` — which also keeps adding the
 *  capability to a populated table non-destructive (a NOT NULL add WITH a
 *  default never trips `isBlockingNotNullAdd`).  sql-pg renders it; the Ecto
 *  emitter reads the same `default` off MigrationsIR. */
const CAPABILITY_DB_DEFAULT: Readonly<Record<string, string>> = {
  [`versioned.${ROW_VERSION_COLUMN}`]: "1",
};

/** Stamp the columns a built-in capability contributed to `columns` (see
 *  `ColumnShape.capability`) and give them their DB default.  Called for a plain / TPC table AND
 *  for the TPH shared table (with the base's capabilities), so every table
 *  layout gets the same treatment — the TPH table used to miss `versioned`'s
 *  `DEFAULT 1`, which made adding `versioned` to a populated TPH table
 *  destructive. */
function stampCapabilityColumns(agg: AggregateIR, columns: ColumnShape[]): void {
  for (const cap of agg.capabilities ?? []) {
    for (const name of CAPABILITY_COLUMNS[cap] ?? []) {
      const col = columns.find((c) => c.name === name);
      if (!col) continue;
      col.capability = cap;
      const dbDefault = CAPABILITY_DB_DEFAULT[`${cap}.${name}`];
      if (dbDefault !== undefined) col.default = dbDefault;
    }
  }
}

function isSoftDeletable(agg: AggregateIR): boolean {
  return agg.capabilities?.includes("softDeletable") ?? false;
}

function uniqueIndexesFor(agg: AggregateIR, tableName: string): IndexShape[] {
  const softDeletable = isSoftDeletable(agg);
  const member = agg.activeUniqueKey;
  const columnsOf = (fields: readonly string[]) => fields.map((c) => columnNamed(agg.fields, c));
  const active: IndexShape[] = member
    ? [
        {
          name: uniqueIndexName(tableName, columnsOf(member.fields)),
          table: tableName,
          columns: columnsOf(member.fields),
          unique: true,
          predicate: softDeletable ? `is_deleted = false AND ${member.where}` : member.where,
        },
      ]
    : [];
  const declared = (agg.uniqueKeys ?? []).map((uk) => {
    const columns = columnsOf(uniqueKeyFields(agg, uk));
    return {
      name: uniqueIndexName(tableName, columns),
      table: tableName,
      columns,
      unique: true,
      ...(softDeletable ? { predicate: "is_deleted = false" } : {}),
    };
  });
  return [...declared, ...active];
}

/** Stamp the aggregate ROOT table with its reshape-detection metadata
 *  (M-T2.4).  A TPH shared base table gets `inheritance = sharedTable`; each
 *  TPC concrete's own table gets `inheritance = ownTable` (both keyed by the
 *  ROOT-base name so a TPH↔TPC flip groups across the strategy change).  A
 *  plain relational / document / embedded root gets `savingShape`.  Tables with
 *  no reshape identity — parts, join tables, saga / event-log / outbox, a TPH
 *  concrete (owns no root), an abstract TPC base (owns none) — stay unstamped. */
function stampReshapeMetadata(
  agg: AggregateIR,
  produced: readonly TableShape[],
  pool: readonly AggregateIR[],
  shape: SavingShape,
  types: TypeScope,
): void {
  if (agg.persistedAs === "eventLog") return; // stream lives in <ctx>_events
  if (isTphConcrete(agg, pool)) return; // shares the base's table (stamped there)
  const root = produced.find((t) => t.name === aggregateTableName(agg, pool));
  if (!root) return; // no own root table (abstract TPC base owns none)
  if (isTphBase(agg, pool)) {
    root.inheritance = {
      strategy: "sharedTable",
      base: agg.name,
      concretes: tphConcretesOf(agg, pool).map((c) => ({
        name: c.name,
        required: ownFieldsOf(c, agg)
          .flatMap((f) => columnsForField(f, types, "tables", agg.name))
          .filter((m) => !m.column.nullable && m.column.default === undefined)
          .map((m) => m.column.name),
      })),
    };
    return;
  }
  if (isTpcConcrete(agg, pool)) {
    root.inheritance = { strategy: "ownTable", base: rootBaseOf(agg, pool).name };
    return;
  }
  root.savingShape = shape;
}

function tableForAggregate(
  agg: AggregateIR,
  ownerModule: string,
  /** The owning context, where a value object's leaves are looked up. */
  types: TypeScope,
  // REQUIRED, same reason: a defaulted-empty enum lookup would silently emit
  // NO `enumValues` CHECK, which is exactly the silent gap this closes.
  enumLookup: EnumLookup,
): TableShape {
  const tableName = tableNameFor(agg.name);
  const columns: ColumnShape[] = [{ name: "id", type: idColumnType(), nullable: false }];
  const foreignKeys: FKShape[] = [];
  const indexes: IndexShape[] = uniqueIndexesFor(agg, tableName);

  for (const f of agg.fields) {
    // Reference collections (`Target id[]`) lower to a separate join
    // table (see `tableForAssociation`); no column on the owner row.
    for (const mapped of columnsForField(f, types, "tables", agg.name)) {
      columns.push(mapped.column);
      if (!mapped.fkRefTable) continue;
      foreignKeys.push({
        column: mapped.column.name,
        refTable: mapped.fkRefTable,
        ...refContextOf(mapped),
        onDelete: "restrict",
      });
      indexes.push({
        name: `${tableName}_${mapped.column.name}_idx`,
        table: tableName,
        columns: [mapped.column.name],
        unique: false,
      });
    }
  }

  // Capability columns: `versioned`'s `DEFAULT 1`, `softDeletable`'s add-time
  // backfill, and the stamp the destructive gate explains (see
  // `stampCapabilityColumns` — shared with the TPH shared table).
  stampCapabilityColumns(agg, columns);

  return {
    name: tableName,
    ownerModule,
    columns,
    primaryKey: ["id"],
    foreignKeys,
    indexes,
    checks: finalizeChecks(
      [
        ...checksForFields(tableName, agg.fields, types),
        ...enumChecksForFields(tableName, agg.fields, types, enumLookup),
      ],
      columns,
    ),
  };
}

/** TPH shared table (aggregate-inheritance.md, sharedTable): mirrors the
 *  Drizzle `emitTphTable`.  Columns are `id`, the `kind` discriminator (text,
 *  not null), the abstract base's own columns (declared nullability), then
 *  every concrete subtype's own columns forced nullable, de-duplicated by
 *  column name (first wins).  v1 covers scalar / value-object / enum / id
 *  fields; reference collections lower to join tables as usual. */
function tphTableForAggregate(
  base: AggregateIR,
  pool: readonly AggregateIR[],
  ownerModule: string,
  types: TypeScope,
  // REQUIRED, same reason: a defaulted-empty enum lookup would silently emit
  // NO `enumValues` CHECK, which is exactly the silent gap this closes.
  enumLookup: EnumLookup,
): TableShape {
  const tableName = tableNameFor(base.name);
  // A childless base's table carries no `kind` column — see `isDiscriminatedTphBase`.
  const columns: ColumnShape[] = [
    { name: "id", type: idColumnType(), nullable: false },
    ...(isDiscriminatedTphBase(base, pool)
      ? [{ name: "kind", type: { kind: "text" as const }, nullable: false }]
      : []),
  ];
  const foreignKeys: FKShape[] = [];
  const indexes: IndexShape[] = uniqueIndexesFor(base, tableName);
  const seen = new Set(columns.map((c) => c.name));

  const pushField = (f: FieldIR, forceNullable: boolean): void => {
    for (const mapped of columnsForField(f, types, "tables", base.name)) {
      if (seen.has(mapped.column.name)) continue;
      seen.add(mapped.column.name);
      const column = forceNullable ? { ...mapped.column, nullable: true } : mapped.column;
      columns.push(column);
      if (!mapped.fkRefTable) continue;
      foreignKeys.push({
        column: column.name,
        refTable: mapped.fkRefTable,
        ...refContextOf(mapped),
        onDelete: "restrict",
      });
      indexes.push({
        name: `${tableName}_${column.name}_idx`,
        table: tableName,
        columns: [column.name],
        unique: false,
      });
    }
  };

  const derivedChecks: DerivedCheck[] = [];
  for (const f of base.fields) pushField(f, false);
  stampCapabilityColumns(base, columns);
  derivedChecks.push(...checksForFields(tableName, base.fields, types));
  derivedChecks.push(...enumChecksForFields(tableName, base.fields, types, enumLookup));
  for (const concrete of tphConcretesOf(base, pool)) {
    const own = ownFieldsOf(concrete, base);
    for (const f of own) pushField(f, !sharedTableRequires(base, pool, f));
    // A concrete subtype's OPTIONAL value object is still all-or-nothing: a row
    // of another `kind` leaves every leaf null (which satisfies the check), and
    // a row of THIS kind either carries the whole VO or none of it.  A REQUIRED
    // one gets no check: `forceNullable` made its leaves nullable for the shared
    // table's sake, so "all present" is not a schema-expressible invariant here
    // (only rows of this `kind` must carry it, and the check has no discriminator
    // to condition on).  `finalizeChecks` drops any check whose columns lost the
    // by-name de-duplication above.
    derivedChecks.push(...checksForFields(tableName, own, types));
    // A TPH concrete's enum column is forced nullable for the shared table's
    // sake, so the check gains its `IS NULL OR …` arm in `finalizeChecks` —
    // which is right: a row of another `kind` leaves the column null.
    derivedChecks.push(...enumChecksForFields(tableName, own, types, enumLookup));
    // A `unique (…)` the CONCRETE declares itself (not one inherited from the
    // base, which `uniqueIndexesFor(base, …)` above already emitted as one
    // hierarchy-wide index) lands on the shared table too — partial on the
    // concrete's `kind`, so it constrains exactly this concrete's rows (see
    // `uniqueKeyIndex` for why a full index would over-constrain siblings).
    const concreteSoftDeletable = isSoftDeletable(concrete) || isSoftDeletable(base);
    for (const uk of ownUniqueKeysOf(concrete, pool)) {
      const ix = uniqueKeyIndex(concrete, uk, pool);
      if (indexes.some((i) => i.name === ix.name)) continue;
      const kindPredicate = `kind = '${ix.discriminator ?? concrete.name}'`;
      indexes.push({
        name: ix.name,
        table: tableName,
        columns: ix.columns,
        unique: true,
        predicate: concreteSoftDeletable
          ? `${kindPredicate} AND is_deleted = false`
          : kindPredicate,
      });
    }
  }

  return {
    name: tableName,
    ownerModule,
    columns,
    primaryKey: ["id"],
    foreignKeys,
    indexes,
    checks: finalizeChecks(derivedChecks, columns),
  };
}

function tableForPart(
  part: EntityPartIR,
  parent: AggregateIR,
  ownerModule: string,
  types: TypeScope,
  // REQUIRED, same reason: a defaulted-empty enum lookup would silently emit
  // NO `enumValues` CHECK, which is exactly the silent gap this closes.
  enumLookup: EnumLookup,
  // The aggregate that physically owns the parent table.  For a plain
  // aggregate this is `parent.name`; for a TPH concrete it's the shared base
  // table (the concrete has no table of its own), so the part's FK targets the
  // base.  Defaults to `parent.name` so non-inheritance output is unchanged.
  ownerName: string = parent.name,
): TableShape {
  const tableName = partTableName(part);
  const { owners, clauses } = partKeys(parent, part.name, ownerName);
  const columns: ColumnShape[] = [
    { name: "id", type: idColumnType(), nullable: false },
    ...owners.map((o) => ({ name: o.column, type: idColumnType(), nullable: o.nullable })),
    ...(clauses ? [{ name: CLAUSE_COLUMN, type: { kind: "text" } as const, nullable: false }] : []),
  ];
  const foreignKeys: FKShape[] = owners.map((o) => ({
    column: o.column,
    refTable: tableNameFor(o.references),
    onDelete: "cascade",
  }));
  // A single containment (`contains label: Label`) holds at most one child
  // per parent, so its parent FK is UNIQUE: the database refuses a second
  // child instead of letting a backend that loads one part (has_one /
  // OneToOne / OwnsOne) read an arbitrary row.  A collection's FK is not.
  // Where one owner has several clauses, each single one is unique by itself.
  const indexes: IndexShape[] = owners.flatMap((o): IndexShape[] => [
    {
      name: `${tableName}_${o.column}_idx`,
      table: tableName,
      columns: [o.column],
      unique: !clauses && o.single.length > 0,
    },
    ...(clauses && o.single.length > 0
      ? [
          {
            name: `${tableName}_${o.column}_single_uq`,
            table: tableName,
            columns: [o.column, CLAUSE_COLUMN],
            unique: true,
            predicate: `${CLAUSE_COLUMN} IN (${o.single.map(sqlStringLiteral).join(", ")})`,
          },
        ]
      : []),
  ]);
  const keyChecks: DerivedCheck[] = [
    ...(owners.length > 1
      ? [
          {
            name: `${tableName}_owner`,
            table: tableName,
            columns: owners.map((o) => o.column),
            kind: "partOwner" as const,
            expression: `num_nonnulls(${owners.map((o) => `"${o.column}"`).join(", ")}) = 1`,
          },
        ]
      : []),
    ...(clauses
      ? [
          {
            name: `${tableName}_${CLAUSE_COLUMN}_enum`,
            table: tableName,
            columns: [CLAUSE_COLUMN],
            kind: "enumValues" as const,
            expression: `"${CLAUSE_COLUMN}" IN (${clauses.map(sqlStringLiteral).join(", ")})`,
          },
        ]
      : []),
  ];

  for (const f of part.fields) {
    for (const mapped of columnsForField(f, types, "tables", part.name)) {
      columns.push(mapped.column);
      if (!mapped.fkRefTable) continue;
      foreignKeys.push({
        column: mapped.column.name,
        refTable: mapped.fkRefTable,
        ...refContextOf(mapped),
        onDelete: "restrict",
      });
      indexes.push({
        name: `${tableName}_${mapped.column.name}_idx`,
        table: tableName,
        columns: [mapped.column.name],
        unique: false,
      });
    }
  }

  return {
    name: tableName,
    ownerModule,
    columns,
    containedBy: owners.map((o) => ({ column: o.column, clauses: [...o.clauses] })),
    primaryKey: ["id"],
    foreignKeys,
    indexes,
    checks: finalizeChecks(
      [
        ...keyChecks,
        ...checksForFields(tableName, part.fields, types),
        ...enumChecksForFields(tableName, part.fields, types, enumLookup),
      ],
      columns,
    ),
  };
}

function tableForAssociation(
  assoc: AssociationIR,
  ownerModule: string,
  /** Resolves the table the owner FK references — a TPH concrete owner's rows
   *  live in its base's shared table. */
  pool: readonly AggregateIR[],
): TableShape {
  const { ownerTable, targetTable } = associationTables(assoc, pool);
  const idType = idColumnType();
  return {
    name: assoc.joinTable,
    ownerModule,
    columns: [
      // `Id<T>[]` is contractually a set (membership only, no order): the
      // composite PK below IS the whole row, so the join table carries no
      // payload column.  Deterministic read-back order is a read-time
      // projection (every backend ORDERs BY the target FK id), not a stored
      // `ordinal`.  (The value-collection child table keeps its ordinal —
      // there it is part of the PK; see `valueCollectionTableShape`.)
      { name: assoc.ownerFk, type: idType, nullable: false },
      { name: assoc.targetFk, type: idType, nullable: false },
    ],
    primaryKey: [assoc.ownerFk, assoc.targetFk],
    foreignKeys: [
      { column: assoc.ownerFk, refTable: ownerTable, onDelete: "cascade" },
      // An `unchecked` collection names its targets without a constraint.
      ...(assoc.unchecked
        ? []
        : [
            {
              column: assoc.targetFk,
              refTable: targetTable,
              ...(assoc.targetContext !== undefined ? { refContext: assoc.targetContext } : {}),
              onDelete: "cascade" as const,
            },
          ]),
    ],
    indexes: [
      {
        name: `${assoc.joinTable}_${assoc.targetFk}_idx`,
        table: assoc.joinTable,
        columns: [assoc.targetFk],
        unique: false,
      },
    ],
  };
}

/** The id-less child table for a value-object array field: owner FK +
 *  `ordinal` + the value object's flattened columns, keyed by
 *  `(parentFk, ordinal)`.  Tagged `valueCollection` so Phoenix skips it
 *  (it stores the array inline as a `{:array, :map}` column). */
function valueCollectionTableShape(
  vc: ValueCollectionIR,
  parentAgg: AggregateIR,
  ownerModule: string,
  types: TypeScope,
  // REQUIRED, same reason: a defaulted-empty enum lookup would silently emit
  // NO `enumValues` CHECK, which is exactly the silent gap this closes.
  enumLookup: EnumLookup,
  partName?: string,
  /** The aggregate whose table holds the owning row, when it is not
   *  `parentAgg` itself — a TPH concrete's rows live in its base's table. */
  ownerAggName?: string,
): TableShape {
  const ownerTable = partName
    ? tableNameFor(partName)
    : tableNameFor(ownerAggName ?? parentAgg.name);
  const idType = idColumnType();
  const elementFields = findValueObjectInScope(types, vc.voName)?.fields ?? [];
  const columns: ColumnShape[] = [
    { name: vc.parentFk, type: idType, nullable: false },
    { name: "ordinal", type: { kind: "int" }, nullable: false },
    ...elementColumns(vc.voName, types).map((c) => ({
      ...columnShape(c),
      ...partDefault(c, { kind: "valueobject", name: vc.voName }, types),
    })),
  ];
  // The ELEMENT value object is never absent — a row IS an element — so the
  // root node gets no check (`nodeOptional: false`); an OPTIONAL value object
  // nested inside it flattens into the same nullable-columns shape as anywhere
  // else and does.
  const derivedChecks: DerivedCheck[] = [];
  valueObjectChecks(vc.childTable, "", elementFields, types, false, derivedChecks);
  derivedChecks.push(...enumChecksForFields(vc.childTable, elementFields, types, enumLookup));
  return {
    name: vc.childTable,
    ownerModule,
    columns,
    checks: finalizeChecks(derivedChecks, columns),
    primaryKey: [vc.parentFk, "ordinal"],
    foreignKeys: [{ column: vc.parentFk, refTable: ownerTable, onDelete: "cascade" }],
    indexes: [
      {
        name: `${vc.childTable}_${vc.parentFk}_idx`,
        table: vc.childTable,
        columns: [vc.parentFk],
        unique: false,
      },
    ],
    valueCollection: true,
  };
}

function isReferenceCollection(t: TypeIR): boolean {
  return t.kind === "array" && t.element.kind === "id";
}

interface MappedColumn {
  column: ColumnShape;
  /** Set iff this column references another aggregate's table. */
  fkRefTable?: string;
  /** The context declaring that table's aggregate, where that is not the
   *  column owner's own. */
  fkRefContext?: string;
}

/** A foreign key under derivation names the context of its target; the shape
 *  that is recorded names the schema (`FKShape.refSchema`). */
type RefContext = { refContext?: string };

const refContextOf = (m: MappedColumn): RefContext =>
  m.fkRefContext === undefined ? {} : { refContext: m.fkRefContext };

/** Enum name → its declared member list.  An enum persists as `TEXT`, so
 *  `storedColumns` erases which enum a column came from and the value set
 *  never reached the schema — which is why narrowing one produced no migration
 *  (see {@link CheckKind} `enumValues`).  This lookup is what lets the table
 *  builders turn the set back into a `CHECK`. */
type EnumLookup = ReadonlyMap<string, readonly string[]>;

/** The migration columns of a field: its stored columns (`storedColumns`), each
 *  leaf of a value object tagged with the field's column (`voGroup`), and each
 *  reference with the table it points at. */
function columnsForField(
  f: FieldIR,
  types: TypeScope,
  lists: ListPlace,
  ownerName: string,
): MappedColumn[] {
  // A list of value objects lives in its own child table: the row holds a
  // stand-in that names it, which no backend creates (`valueArrayChildTable`).
  if (lists !== "row" && isValueCollectionType(f.type)) {
    const [stored] = storedColumns(f, types, "row");
    const column = columnShape(stored!);
    return [{ column: { ...column, valueArrayChildTable: fieldTableName(ownerName, f.name) } }];
  }
  return storedColumns(f, types, lists).map((c): MappedColumn => {
    const enumOf = enumStoredBy(c.type);
    const addColumnDefault = c.path.length === 0 ? addColumnDefaultFor(f) : undefined;
    return {
      column: {
        ...columnShape(c),
        ...(c.path.length > 0 ? { voGroup: columnOf(f) } : {}),
        ...(addColumnDefault !== undefined ? { addColumnDefault, default: addColumnDefault } : {}),
        ...partDefault(c, f.type, types),
        ...(enumOf !== undefined ? { enumOf } : {}),
      },
      ...reference(c),
    };
  });
}

function columnShape(c: StoredColumn): ColumnShape {
  return { name: c.column, type: c.columnType, nullable: c.nullable };
}

/** What the declared default of a required part of `valueObject` says of the rows
 *  stored before the part was added.  Every construction writes the part, so it is
 *  no default of the database. */
function partDefault(
  c: StoredColumn,
  valueObject: TypeIR,
  types: TypeScope,
): Pick<ColumnShape, "addColumnDefault"> {
  if (c.path.length === 0 || c.nullable) return {};
  const part = valueObjectMember(valueObject, c.path, types);
  const addColumnDefault = part && addColumnDefaultFor(part);
  return addColumnDefault === undefined ? {} : { addColumnDefault };
}

/** The table a stored column refers to, and the context that declares it.  An
 *  `unchecked` reference is a plain column: no foreign key. */
function reference(c: StoredColumn): Pick<MappedColumn, "fkRefTable" | "fkRefContext"> {
  const { type } = c;
  if (type.kind !== "id" || type.unchecked) return {};
  const fkRefContext = type.context ?? c.home;
  return {
    fkRefTable: tableNameFor(type.targetName),
    ...(fkRefContext !== undefined ? { fkRefContext } : {}),
  };
}

/** `(a IS NULL AND b IS NULL AND o IS NULL) OR (a IS NOT NULL AND b IS NOT
 *  NULL)` — an optional value object is wholly absent (every leaf NULL) or
 *  present (every required leaf `a`, `b` set; an optional leaf `o` either
 *  way).  Spelled out rather than `num_nonnulls(…)` because the migration file
 *  is something an operator reads: the two arms name the two legal states
 *  directly, and it stays plain SQL every Postgres version accepts. */
function nullConsistentSql(columns: readonly string[], optional: readonly string[] = []): string {
  const allNull = [...columns, ...optional].map((c) => `${qIdent(c)} IS NULL`).join(" AND ");
  const allSet = columns.map((c) => `${qIdent(c)} IS NOT NULL`).join(" AND ");
  return `(${allNull}) OR (${allSet})`;
}

/** Derive the all-null-or-all-present CHECK constraints for ONE flattened
 *  value-object field, and return that node's REQUIRED leaf columns (the ones
 *  that must be present whenever the node is).
 *
 *  The flatten in `storedColumns` makes a VO's leaves N independent
 *  nullable columns; the backends then read the group atomically, so a
 *  partially-null row crashes java's compact constructor and silently
 *  malforms node's / python's VO (audit P9, measured on a Hibernate 7 + H2
 *  probe against the emitted mapping).  Only the schema can forbid such a row,
 *  because no application write path produces one — a hand-written UPDATE, a
 *  bad backfill or a future partial-update path is what does.
 *
 *  Which columns join a group, and why:
 *
 *  - **Optional VO nodes only.**  A REQUIRED value object's leaves are already
 *    `NOT NULL`, so the constraint would be a tautology — pure DDL noise.  The
 *    node's own optionality (`nodeOptional`) is therefore the gate.
 *  - **A subfield that is itself optional joins only the absent arm** —
 *    `valueObject Addr { line1: string  line2: string?  city: string }` may
 *    store a present address with a null `line2`, so `line2` is not required
 *    when `{line1, city}` are set, and must be NULL when they are not.
 *  - **Nested VOs are covered WHOLE-TREE, one constraint per optional node.**
 *    A required nested VO contributes its own required leaves to the parent's
 *    group (it is present exactly when the parent is), so the parent's
 *    constraint spans the whole subtree.  An OPTIONAL nested VO gets its own
 *    constraint instead and joins only the parent's absent arm — `Addr { line1,
 *    geo: Geo? }` can hold an address with no coordinates.  The two compose:
 *    when the outer node is absent every leaf is null, which satisfies the
 *    inner constraint too.
 *  - **One column, or no required leaf ⇒ nothing.**  With one column
 *    "all-null-or-all-present" is the tautology `c IS NULL OR c IS NOT NULL`;
 *    with no required leaf there is no observable difference between an
 *    absent VO and a present all-null one, so there is nothing to assert
 *    (`loom.valueobject-no-required-field` hints at that shape). */
function valueObjectChecks(
  table: string,
  prefix: string,
  voFields: readonly FieldIR[],
  types: TypeScope,
  nodeOptional: boolean,
  out: DerivedCheck[],
): { required: string[]; all: string[] } {
  const required: string[] = [];
  const all: string[] = [];
  for (const vf of voFields) {
    const name = leafColumn(prefix, vf);
    const vfOptional = vf.optional || vf.type.kind === "optional";
    const base = vf.type.kind === "optional" ? vf.type.inner : vf.type;
    const inner =
      base.kind === "valueobject" ? findValueObjectInScope(types, base.name)?.fields : undefined;
    if (inner) {
      // An optional nested VO owns its own group (it may be absent while the
      // parent is present); a required one folds into the parent's.
      const nested = valueObjectChecks(table, name, inner, types, vfOptional, out);
      if (!vfOptional) required.push(...nested.required);
      all.push(...nested.all);
      continue;
    }
    if (!vfOptional) required.push(name);
    all.push(name);
  }
  // An optional node with a required leaf: either every required leaf is set,
  // or every leaf of the node is NULL — the value object is present or wholly
  // absent, and it reads back absent exactly when its required leaves are NULL
  // (`absenceProbe`).  A node with no required leaf has nothing to anchor on.
  const optionalLeaves = all.filter((c) => !required.includes(c));
  if (nodeOptional && required.length > 0 && required.length + optionalLeaves.length >= 2) {
    out.push({
      name: `${table}_${prefix}_null_consistent`,
      table,
      columns: [...required],
      optionalColumns: optionalLeaves,
      kind: "voNullConsistent",
    });
  }
  return { required, all };
}

/** A check before it is rendered — the column list is kept alongside so
 *  {@link finalizeChecks} can verify every one of them actually landed in the
 *  table without re-parsing SQL out of the expression.
 *
 *  `expression` is set only by the `enumValues` kind, whose SQL depends on the
 *  member list rather than on the column list alone; a `voNullConsistent`
 *  check leaves it unset and `finalizeChecks` renders `nullConsistentSql`. */
interface DerivedCheck {
  name: string;
  table: string;
  columns: string[];
  /** A `voNullConsistent` group's optional leaves: NULL whenever the
   *  required `columns` are. */
  optionalColumns?: string[];
  kind: CheckKind;
  expression?: string;
}

/** Every all-null-or-all-present CHECK a field list contributes, for the
 *  flattening (relational) table builders.  A non-VO field, a VO the lookup
 *  can't resolve (it collapses to one `json` column, nothing to split), and a
 *  value-object ARRAY field (its elements live in the id-less child table —
 *  see {@link valueCollectionTableShape}, which derives its own) all
 *  contribute nothing.
 *
 *  Called from the DOMAIN tables only — the aggregate root, its TPH shared
 *  table, its contained-part tables and its value-collection child table.
 *  Those are the rows a repository hydrates back into a real value object,
 *  which is where the partial-row crash lives.  The two other builders that
 *  flatten through `columnsForField` are deliberately excluded:
 *  `projectionTableShape` makes every non-key column nullable ON PURPOSE — a
 *  fold upserts only the fields the event it is folding carries, so a
 *  half-filled read-model row is the DESIGNED state, and a constraint there
 *  could fail a fold on legitimate data — and `workflowStateTableShape` is
 *  written incrementally by the same kind of partial upsert.  Rejecting valid
 *  data is strictly worse than the gap being closed, so both stay out until
 *  someone measures that their writes really are whole-VO. */
function checksForFields(
  table: string,
  fields: readonly FieldIR[],
  types: TypeScope,
): DerivedCheck[] {
  const out: DerivedCheck[] = [];
  for (const f of fields) {
    if (isReferenceCollection(f.type) || isValueCollectionType(f.type)) continue;
    const optional = f.optional || f.type.kind === "optional";
    const base = f.type.kind === "optional" ? f.type.inner : f.type;
    if (base.kind !== "valueobject") continue;
    const voFields = findValueObjectInScope(types, base.name)?.fields;
    if (!voFields) continue;
    valueObjectChecks(table, columnOf(f), voFields, types, optional, out);
  }
  return out;
}

/** A Postgres string literal — the enum member list is author-controlled
 *  identifier text, but the quote doubling is what makes this SQL rather than
 *  interpolation. */
function sqlStringLiteral(v: string): string {
  return `'${v.replaceAll("'", "''")}'`;
}

/** Every `enumValues` CHECK a field list contributes.
 *
 *  One per ENUM-typed column: `CHECK ("skill" IN ('physio', 'gp'))`, widened
 *  with `"skill" IS NULL OR …` when the column is nullable (SQL `IN` against
 *  NULL is UNKNOWN, which a CHECK treats as satisfied — but spelling the null
 *  arm keeps the constraint readable and its intent explicit).  Recurses into
 *  FLATTENED value objects through the type scope, so an enum inside an embedded
 *  VO (`shipTo: Address?` with `Address { country: Country }` →
 *  `ship_to_country`) is covered on the same terms as a top-level one.
 *
 *  Deliberately NOT covered, and neither is silent — each is a column shape
 *  whose check is a different expression, not a missing case:
 *
 *   * an enum ARRAY (`skills: Skill[]` → `TEXT[]`), which needs `<@ ARRAY[…]`
 *     rather than `IN`;
 *   * an enum stored inside a `json` column — a VO the lookup cannot resolve
 *     collapses to one `json` cell, and there is no column to constrain;
 *   * the projection and workflow-state tables, for the same reason
 *     `checksForFields` excludes them (their rows are written by partial
 *     upserts, so a constraint could fail a fold on legitimate data).
 *
 *  An enum the lookup does not know contributes nothing — the same
 *  fail-quiet the VO lookup takes, and the only shape that reaches it is a
 *  cross-module reference the schema could not constrain anyway. */
function enumChecksForFields(
  table: string,
  fields: readonly FieldIR[],
  types: TypeScope,
  enumLookup: EnumLookup,
  prefix = "",
): DerivedCheck[] {
  const out: DerivedCheck[] = [];
  for (const f of fields) {
    if (isReferenceCollection(f.type) || isValueCollectionType(f.type)) continue;
    const base = f.type.kind === "optional" ? f.type.inner : f.type;
    const column = leafColumn(prefix, f);
    if (base.kind === "valueobject") {
      const voFields = findValueObjectInScope(types, base.name)?.fields;
      if (voFields) out.push(...enumChecksForFields(table, voFields, types, enumLookup, column));
      continue;
    }
    if (base.kind !== "enum") continue;
    const values = enumLookup.get(base.name);
    if (!values || values.length === 0) continue;
    out.push({
      name: `${table}_${column}_enum`,
      table,
      columns: [column],
      kind: "enumValues",
      expression: `"${column}" IN (${values.map(sqlStringLiteral).join(", ")})`,
    });
  }
  return out;
}

/** Render the derived checks, dropping any whose columns did not all land in
 *  the table.  The TPH builder de-duplicates columns by NAME across concrete
 *  subtypes (first field wins), so two same-named fields of DIFFERENT value
 *  object types would otherwise let the loser's check reference a column that
 *  was never created — invalid DDL from a shape the column emitter silently
 *  tolerates.  Cheap, and it makes "a check never outruns its columns" a
 *  property of the builder rather than of each call site.  Returns `undefined`
 *  when there are none, so a table with no flattened optional value object is
 *  byte-identical to what it was before this field existed (an empty array
 *  would churn every stored snapshot). */
function finalizeChecks(
  derived: readonly DerivedCheck[],
  columns: readonly ColumnShape[],
): CheckShape[] | undefined {
  // NULLABLE columns only.  A check over columns the table already declares
  // `NOT NULL` is the tautology `NOT NULL AND NOT NULL`, so it would be pure
  // DDL noise — this is the safety net under "optional VO nodes only".
  const present = new Map(columns.filter(isDiffableColumn).map((c) => [c.name, c] as const));
  const seen = new Set<string>();
  const checks: CheckShape[] = [];
  for (const d of derived) {
    // Name collision mirrors the column collision it comes from (two TPH
    // subtypes declaring the same field name): first wins, same as `pushField`.
    if (seen.has(d.name)) continue;
    const cols = d.columns.map((n) => present.get(n));
    // Both kinds require every named column to have actually landed.
    if (cols.some((c) => c === undefined)) continue;
    const optionalCols = (d.optionalColumns ?? []).filter((n) => present.has(n));
    // The NULLABLE-only rule is the `voNullConsistent` safety net (a check over
    // NOT NULL columns is the tautology `NOT NULL AND NOT NULL`).  An
    // `enumValues` check is the opposite case: it is most load-bearing exactly
    // on a NOT NULL column, so it is admitted at either nullability — and its
    // expression gains the null arm when the column allows one.
    if (d.kind === "voNullConsistent") {
      if (!cols.every((c) => c?.nullable === true)) continue;
      seen.add(d.name);
      checks.push({
        name: d.name,
        table: d.table,
        expression: nullConsistentSql(d.columns, optionalCols),
        kind: "voNullConsistent",
      });
      continue;
    }
    seen.add(d.name);
    if (d.kind === "partOwner") {
      checks.push({
        name: d.name,
        table: d.table,
        expression: d.expression as string,
        kind: "partOwner",
      });
      continue;
    }
    const nullable = cols.some((c) => c?.nullable === true);
    const column = d.columns[0] as string;
    checks.push({
      name: d.name,
      table: d.table,
      expression: nullable ? `"${column}" IS NULL OR ${d.expression}` : (d.expression as string),
      kind: "enumValues",
    });
  }
  return checks.length > 0 ? checks : undefined;
}

/** Render a field's declared default (`status: string = "pending"`) as a
 *  Postgres scalar literal for the **add-column diff**, or undefined when the
 *  field has no default or the default is outside the literal subset a column
 *  DEFAULT may hold (M-T2.16 / #2864 G1, decision D-3).
 *
 *  This is the ONLY place a `.ddd` default enters `MigrationsIR`, and it lands
 *  on both `addColumnDefault` (the add-time signal the rename and backfill gates
 *  read) and `default`, which every `CREATE TABLE` renderer reads: the column
 *  keeps the model's constant default in the database.
 *
 *  `sqlLiteralColumnDefault` is narrower than the backfill subset
 *  (`sqlRenderableExpr`) on purpose — a column default is evaluated with no row
 *  in scope, so Postgres refuses any reference to another column.  Everything it
 *  admits, `renderSqlScalarExpr` renders without ever calling `columnFor` (that
 *  path is reached only through `this-prop`, which the predicate rejects), which
 *  is why the context below can refuse outright rather than resolve a name. */
function addColumnDefaultFor(f: FieldIR): string | undefined {
  if (!f.default || !sqlLiteralColumnDefault(f.default)) return undefined;
  return renderSqlScalarExpr(f.default, {
    columnFor: () => undefined, // unreachable: the predicate admits no column ref
  });
}

function idColumnType(): ColumnType {
  return idColumn();
}

// ---------------------------------------------------------------------------
// Diff helpers
// ---------------------------------------------------------------------------

/** The `wrap` stamp of a type change from a scalar to a list of that scalar. */
function wrapsIntoList(from: ColumnType, to: ColumnType): { wrap?: true } {
  return to.kind === "array" && columnTypeEqual(from, to.inner) ? { wrap: true } : {};
}

function columnTypeEqual(a: ColumnType, b: ColumnType): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "array" && b.kind === "array") {
    return columnTypeEqual(a.inner, b.inner);
  }
  if (a.kind === "decimal" && b.kind === "decimal") {
    // Since #2575 the decimal family carries widths (`money` = NUMERIC(19,4),
    // plain `decimal` = unbounded), so bounds are part of the column's
    // identity: a bare-`DECIMAL` baseline must diff against a bounded target,
    // or the money bound never reaches an existing database (audit F15).
    return a.precision === b.precision && a.scale === b.scale;
  }
  return true;
}

/** True when a column type change is a provably-total decimal widening —
 *  every value the old column can hold fits the new column unchanged, so the
 *  `USING` cast can neither fail nor alter a value.  Anything else (including
 *  every non-decimal transition) is not a widening.
 *
 *  Bounded → unbounded is a widening.  Unbounded → bounded is NOT — the cast
 *  rounds rows with more fractional digits than the target scale and errors
 *  past the target's integer digits; pre-#2575 money columns are exactly the
 *  ones that stored "whatever scale each backend wrote" (#2549), so lossy
 *  rows are the expected case there, not a hypothetical.  Both bounds must
 *  grow measured the way Postgres allocates them: fractional digits (scale)
 *  AND integer digits (precision − scale) — `(19,4) → (19,8)` grows scale
 *  while shrinking integer digits 15 → 11, a narrowing in disguise. */
function decimalBoundWidens(from: ColumnType, to: ColumnType): boolean {
  if (from.kind === "array" && to.kind === "array") {
    return decimalBoundWidens(from.inner, to.inner);
  }
  if (from.kind !== "decimal" || to.kind !== "decimal") return false;
  if (to.precision === undefined || to.scale === undefined) return true;
  if (from.precision === undefined || from.scale === undefined) return false;
  return to.scale >= from.scale && to.precision - to.scale >= from.precision - from.scale;
}

function findPrimaryStorageBinding(
  sys: DeclaredSystemIR,
  m: SubdomainIR,
  ownerName: string,
): string | null {
  // D-STORAGE-SPLIT: the primary storage for a subdomain is the
  // physical storage referenced by the owner deployable's `state`
  // resource for any context in the subdomain.  Returns the
  // first such storage name in declaration order.
  const d = sys.deployables.find((x) => x.name === ownerName);
  if (!d) return null;
  const contextNames = new Set(m.contexts.map((c) => c.name));
  for (const dsName of d.resourceNames) {
    const ds = sys.resources.find((x) => x.name === dsName);
    if (ds?.kind !== "state") continue;
    if (contextNames.has(ds.contextName)) return ds.storageName;
  }
  return null;
}

export function describeMigration(steps: MigrationStep[]): string {
  if (steps.length === 1) {
    const s = steps[0]!;
    switch (s.op) {
      case "createTable":
        return `Create${tableToPascal(s.table.name)}`;
      case "dropTable":
        return `Drop${tableToPascal(s.name)}`;
      case "renameTable":
        return `Rename${tableToPascal(s.from)}To${tableToPascal(s.to)}`;
      case "addColumn":
        return `Add${columnToPascal(s.column.name)}To${tableToPascal(s.table)}`;
      case "dropColumn":
        return `Remove${columnToPascal(s.name)}From${tableToPascal(s.table)}`;
      case "alterColumnNullable":
      case "alterColumnType":
      case "alterColumnDefault":
        return `Alter${columnToPascal(s.name)}On${tableToPascal(s.table)}`;
      case "addIndex":
        return `AddIndex${columnToPascal(s.index.name)}`;
      case "dropIndex":
        return `DropIndex${columnToPascal(s.name)}`;
      case "addForeignKey":
        return `AddForeignKey${columnToPascal(s.fk.column)}On${tableToPascal(s.table)}`;
      case "dropForeignKey":
        return `DropForeignKey${columnToPascal(s.column)}On${tableToPascal(s.table)}`;
      case "addCheck":
        return `AddCheck${columnToPascal(s.check.name)}`;
      case "dropCheck":
        return `DropCheck${columnToPascal(s.name)}`;
      case "renameIndex":
        return `RenameIndex${columnToPascal(s.from)}To${columnToPascal(s.to)}`;
      case "backfillColumn":
        return `Backfill${columnToPascal(s.column)}On${tableToPascal(s.table)}`;
      case "sqlExec":
        return "DataMigration";
    }
  }
  return "Migrate";
}

function tableToPascal(name: string): string {
  return name.split("_").map(upperFirst).join("");
}

function columnToPascal(name: string): string {
  return tableToPascal(name);
}

/** The schema a `renameTable` step's table is in BEFORE it runs: its own, or
 *  the old one on a move. */
function renamedFromSchema(s: { schema?: string; fromSchema?: string | null }): string | undefined {
  return s.fromSchema === undefined ? s.schema : (s.fromSchema ?? undefined);
}

/** A context chain's \`database\` field: the name of its host's database it
 *  is recorded in, when the host keeps state in several. */
function contextDatabaseField(
  sys: DeclaredSystemIR,
  host: string,
  context: string,
): { database?: string } {
  const d = sys.deployables.find((x) => x.name === host);
  if (!d || databasesOf(sys, d).length < 2) return {};
  const db = contextDatabase(sys, d, context);
  return db ? { database: db.name } : {};
}
