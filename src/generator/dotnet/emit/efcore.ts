import { aggregateTableName, partTableName } from "../../../ir/enrich/storage-names.js";
import { hasSavePreconditions, stateRowWorkflows } from "../../../ir/plan/index.js";
import {
  ignoringDrops,
  readFilterRestrictions,
  rowScopeRestrictions,
} from "../../../ir/plan/row-scope.js";
import type {
  AggregateIR,
  AssociationIR,
  BoundedContextIR,
  ContainmentIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  FieldIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { aggregateHasFileField } from "../../../ir/util/file-field.js";
import { fkIndexedFields } from "../../../ir/util/fk-index-fields.js";
import {
  type AggPool,
  discriminatorValue,
  inheritedFilterCount,
  isDiscriminatedTphBase,
  isTphBase,
  isTphConcrete,
  ownFieldsOf,
  rootBaseOf,
  tphConcretesOf,
} from "../../../ir/util/inheritance.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import { isDenyFilter } from "../../../ir/util/tenant-stance.js";
import { isValueCollectionType, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { aggregateIsVersioned } from "../../../ir/util/versioned-capability.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { plural, snake, upperFirst } from "../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { csUsing } from "../../_imports/dotnet.js";
import { BCL_COLLIDING_TYPE_NAMES, collidingNamesOfAggregate } from "../bcl-collision.js";
import { csJsonSqlType } from "../codec-spelling.js";
import { CS } from "../cs-symbols.js";
import { ROLE_ROOT } from "../layout.js";
import { projectionRowClass, projectionRowDbSet } from "../projection-state-emit.js";
import { renderCsExpr } from "../render-expr.js";
import { workflowStateClass, workflowStateDbSet } from "../workflow-state-emit.js";
import { joinDbSetName, joinEntityName } from "./join-entities.js";

// AppDbContext + per-aggregate IEntityTypeConfiguration<T>.  The
// configuration walks each aggregate's fields/contains and emits the
// matching `HasConversion` / `OwnsOne` / `OwnsMany` calls.  Reference
// collections (`Id<T>[]` aggregate fields, populated by enrichment as
// `agg.associations`) get their own per-join-table entity + DbSet +
// IEntityTypeConfiguration; the aggregate config additionally calls
// `builder.Ignore(...)` on each reference-collection property so EF doesn't
// try to map the `List<TargetId>` to a column on the root.

/** Every association declared across an entire context's aggregates,
 *  in stable order (matches Drizzle schema emission). */
function contextAssociations(ctx: EnrichedBoundedContextIR): AssociationIR[] {
  return ctx.aggregates.flatMap((a) => a.associations);
}

export function renderDbContext(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  /** Names of document-shaped (`shape: document`) aggregates in this
   *  context.  Each contributes a `DbSet<<Agg>Document>` + the document
   *  configuration instead of the normalised entity DbSet/config, and
   *  its reference-collection join tables are skipped (they fold into
   *  the JSON document).  Empty / omitted ⇒ byte-identical with the
   *  all-normalised output. */
  documentAggs: ReadonlySet<string> = new Set(),
  /** Names of event-sourced (`persistedAs: eventLog`) aggregates.  Each
   *  contributes a `DbSet<<Agg>EventRecord>` + the event-record
   *  configuration (the append-only `<agg>_events` stream) instead of the
   *  normalised entity DbSet/config; its reference-collection join tables
   *  are skipped (state lives in the stream).  Empty ⇒ byte-identical. */
  eventSourcedAggs: ReadonlySet<string> = new Set(),
  /** Names of embedded-shaped (`shape: embedded`) aggregates.  Each is a
   *  queryable root row whose reference-collections fold into a JSONB
   *  column on the row (mapped by `<Agg>Configuration` via a value-
   *  converter), NOT a join table — so its associations are dropped from
   *  the join-entity DbSet/configuration set here.  Empty ⇒ byte-identical. */
  embeddedAggs: ReadonlySet<string> = new Set(),
  /** Transactional outbox (docs/channels.md): when the
   *  context carries any durable channel (`retention: log | work`), the
   *  AppDbContext maps the shared `_outbox` table (OutboxMessage
   *  entity + configuration).  False ⇒ byte-identical. */
  hasOutbox = false,
  /** Provenance (provenance.md): when the context declares any `provenanced`
   *  field, AppDbContext maps the append-only `provenance_records` history
   *  table (ProvenanceRecord entity + configuration).  False ⇒ byte-identical. */
  hasProvenance = false,
  /** Per-operation audit (audit-and-logging.md): when the context declares any
   *  `audited` operation, AppDbContext maps the append-only `audit_records`
   *  table (AuditRecord entity + configuration).  False ⇒ byte-identical. */
  hasAudit = false,
  /** Per-context event log (event-log-architecture.md): the NAMES of the
   *  bounded contexts that own any event-sourced stream (`persistedAs: eventLog`
   *  aggregate or `eventSourced` workflow).  Each maps a distinct
   *  `DbSet<<Ctx>EventRecord> <Ctx>Events` + applies its
   *  `<Ctx>EventRecordConfiguration` — one entity type per `<ctx>_events` table,
   *  since EF Core maps each CLR entity to a single table.  Empty ⇒
   *  byte-identical (no event log). */
  eventLogContexts: readonly string[] = [],
  /** The class: a context's runtime context (`OrdersDbContext`), or the
   *  platform's (`PlatformDbContext`) over the deployable-wide tables. */
  className = "AppDbContext",
): string {
  return renderSessionDbContext(
    ctx,
    ns,
    documentAggs,
    eventSourcedAggs,
    embeddedAggs,
    hasOutbox,
    hasProvenance,
    hasAudit,
    eventLogContexts,
  ).replaceAll("AppDbContext", className);
}

function renderSessionDbContext(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  documentAggs: ReadonlySet<string>,
  eventSourcedAggs: ReadonlySet<string>,
  embeddedAggs: ReadonlySet<string>,
  hasOutbox: boolean,
  hasProvenance: boolean,
  hasAudit: boolean,
  eventLogContexts: readonly string[],
): string {
  const isDoc = (name: string) => documentAggs.has(name);
  const isEs = (name: string) => eventSourcedAggs.has(name);
  const isEmbedded = (name: string) => embeddedAggs.has(name);
  // Abstract bases split by layout.  A TPC (`ownTable`) base owns no table —
  // it is excluded from the EF model via `modelBuilder.Ignore<Base>()` so each
  // concrete maps standalone (its own table carrying the inherited base columns
  // flattened).  A TPH (`sharedTable`) base, by contrast, IS mapped: it owns the
  // single shared table + `kind` discriminator (configured in its
  // `<Base>Configuration`, via `HasDiscriminator`), so it gets a `DbSet<Base>`
  // (the set every read of the hierarchy starts from) and is NOT ignored.  Its
  // concrete subtypes get an own-fields-only configuration and no `DbSet`.
  const entityAggs = ctx.aggregates.filter((a) => !a.isAbstract);
  const tphBases = ctx.aggregates.filter((a) => a.isAbstract && isTphBase(a, ctx.aggregates));
  const tpcBases = ctx.aggregates.filter((a) => a.isAbstract && !isTphBase(a, ctx.aggregates));
  const anyDoc = entityAggs.some((a) => isDoc(a.name));
  // Per-context event log: the ONE shared `Events` DbSet is mapped when any
  // bounded context owns an event-sourced stream (aggregate OR workflow) — the
  // config-class list is the signal (an event-sourced workflow with no ES
  // aggregate still contributes one).
  const hasEventLog = eventLogContexts.length > 0;
  const aggUsings = ctx.aggregates.map((a) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(a.name)};`);
  // A domain type whose name is also a BCL type reachable from this file's
  // implicit usings (`aggregate Task` vs `System.Threading.Tasks.Task`) is
  // CS0104-ambiguous in `DbSet<Task> Tasks => Set<Task>()`. A file-scoped alias
  // outranks the wildcard import and binds the bare name to the DOMAIN type;
  // being non-generic it leaves `Task<…>` alone. No-op without a collision.
  for (const a of ctx.aggregates) {
    if (BCL_COLLIDING_TYPE_NAMES.has(a.name)) {
      aggUsings.push(`using ${a.name} = ${ns}.${ROLE_ROOT.Domain}.${plural(a.name)}.${a.name};`);
    }
  }
  if (anyDoc) aggUsings.push(`using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Documents;`);
  if (hasEventLog) aggUsings.push(`using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events;`);
  // Event-sourced aggregates contribute NO per-aggregate DbSet (their stream
  // lives in the shared `Events` log below), so drop them here.
  // A TPH concrete gets no `DbSet` of its own: every read of it starts from
  // the root (`Vehicles.OfType<Car>()`, ef-read-source.ts), where its
  // type-guarded filters translate, so a read that names a concrete set
  // does not compile.
  const dbSets = entityAggs.flatMap((a) =>
    isEs(a.name) || isTphConcrete(a, ctx.aggregates)
      ? []
      : isDoc(a.name)
        ? [
            `    public DbSet<${a.name}Document> ${plural(upperFirst(a.name))} => Set<${a.name}Document>();`,
          ]
        : [`    public DbSet<${a.name}> ${plural(upperFirst(a.name))} => Set<${a.name}>();`],
  );
  // The TPH base's polymorphic DbSet — `find all <Base>` queries it and EF
  // returns every concrete in the shared table.
  const tphBaseDbSets = tphBases.map(
    (a) => `    public DbSet<${a.name}> ${plural(upperFirst(a.name))} => Set<${a.name}>();`,
  );
  const ignoreBases = tpcBases.map((a) => `        modelBuilder.Ignore<${a.name}>();`);
  // Event-sourced aggregates apply no per-aggregate configuration — the shared
  // per-context event-log config(s) are applied once, below.
  const applyConfigs = entityAggs.flatMap((a) =>
    isEs(a.name)
      ? []
      : isDoc(a.name)
        ? [
            `        modelBuilder.ApplyConfiguration(new Configurations.${a.name}DocumentConfiguration());`,
          ]
        : [`        modelBuilder.ApplyConfiguration(new Configurations.${a.name}Configuration());`],
  );
  // One per-context event log per event-sourced context: `DbSet<<Ctx>EventRecord>
  // <Ctx>Events` + `ApplyConfiguration(new Configurations.<Ctx>EventRecordConfiguration())`.
  // A distinct entity type per `<ctx>_events` table (aggregates AND workflows in
  // that context share it) — EF maps each CLR entity to a single table.
  const eventLogDbSets = eventLogContexts.map((c) => {
    const rec = `${upperFirst(c)}EventRecord`;
    return `    public DbSet<${rec}> ${upperFirst(c)}Events => Set<${rec}>();`;
  });
  const eventLogApplyConfigs = eventLogContexts.map(
    (c) =>
      `        modelBuilder.ApplyConfiguration(new Configurations.${upperFirst(c)}EventRecordConfiguration());`,
  );
  // The TPH base's configuration owns the shared table + `HasDiscriminator`;
  // apply it FIRST so EF sees the discriminator mapping before the derived
  // concrete configurations refine their own columns.
  const tphBaseConfigs = tphBases.map(
    (a) => `        modelBuilder.ApplyConfiguration(new Configurations.${a.name}Configuration());`,
  );
  // Join-entity DbSets + their ApplyConfiguration entries.  Each
  // reference-collection field on an aggregate produces one join
  // entity (the join table lives outside any single aggregate's
  // configuration so it can serve queries against either side).
  // Document aggregates fold their reference collections into the JSON
  // document — no join table, so drop their associations here.
  const joinAssocs = contextAssociations(ctx).filter(
    (a) => !isDoc(a.ownerAgg) && !isEs(a.ownerAgg) && !isEmbedded(a.ownerAgg),
  );
  const joinUsings =
    joinAssocs.length > 0
      ? [`using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.JoinTables;`]
      : [];
  const joinDbSets = joinAssocs.map((a) => {
    const cls = joinEntityName(a);
    return `    public DbSet<${cls}> ${joinDbSetName(a)} => Set<${cls}>();`;
  });
  const joinApplyConfigs = joinAssocs.map(
    (a) =>
      `        modelBuilder.ApplyConfiguration(new Configurations.${joinEntityName(a)}Configuration());`,
  );
  // Persisted workflow-correlation state (channels.md / workflow-and-applier.md
  // A2-S2): one DbSet + configuration per correlation-bearing workflow, keyed
  // by its correlation field.  Empty (byte-identical) when the context declares
  // no saga.  Requires `using <ns>.Infrastructure.Persistence.Workflows;` for
  // the state POCO type.
  const corrWfs = stateRowWorkflows(ctx.workflows);
  const wfStateUsings =
    corrWfs.length > 0 ? [`using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows;`] : [];
  const wfStateDbSets = corrWfs.map(
    (wf) =>
      `    public DbSet<${workflowStateClass(wf)}> ${workflowStateDbSet(wf)} => Set<${workflowStateClass(wf)}>();`,
  );
  const wfStateApplyConfigs = corrWfs.map(
    (wf) =>
      `        modelBuilder.ApplyConfiguration(new Configurations.${workflowStateClass(wf)}Configuration());`,
  );
  // Projection read models (projection.md): one DbSet + configuration per
  // projection, keyed by its correlation column, non-key columns nullable.
  // Empty (byte-identical) when the context declares no projection.  The
  // `<Proj>Row` POCO lives in the Persistence.Projections namespace.
  // FOLDED (materialized) projections only — query-time projections
  // (read-path-architecture.md rev.13) have no read-model table / EF entity.
  const projRows = (ctx.projections ?? []).filter(isMaterializedProjection);
  const projRowUsings =
    projRows.length > 0 ? [`using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Projections;`] : [];
  const projRowDbSets = projRows.map(
    (p) =>
      `    public DbSet<${projectionRowClass(p)}> ${projectionRowDbSet(p)} => Set<${projectionRowClass(p)}>();`,
  );
  const projRowApplyConfigs = projRows.map(
    (p) =>
      `        modelBuilder.ApplyConfiguration(new Configurations.${projectionRowClass(p)}Configuration());`,
  );
  // Event-sourced workflows (workflow-and-applier.md A2-S5b) persist to the
  // SAME per-context `<ctx>_events` log as the aggregates (discriminated by
  // `stream_type`), so they contribute no per-workflow DbSet/configuration —
  // the shared `Events` DbSet + `<Ctx>EventRecordConfiguration` cover them
  // (`eventLogConfigs` is derived from ES aggregates ∪ ES workflows).
  const outboxDbSets = hasOutbox
    ? ["    public DbSet<OutboxMessage> LoomOutbox => Set<OutboxMessage>();"]
    : [];
  const outboxApplyConfigs = hasOutbox
    ? [
        `        modelBuilder.ApplyConfiguration(new ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.OutboxMessageConfiguration());`,
      ]
    : [];
  // Provenance history + per-operation audit sinks — append-only tables, one
  // shared per database, mapped when the served contexts use the feature.
  const provenanceDbSets = hasProvenance
    ? ["    public DbSet<ProvenanceRecord> ProvenanceRecords => Set<ProvenanceRecord>();"]
    : [];
  const provenanceApplyConfigs = hasProvenance
    ? [
        `        modelBuilder.ApplyConfiguration(new ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Configurations.ProvenanceRecordConfiguration());`,
      ]
    : [];
  const auditDbSets = hasAudit
    ? ["    public DbSet<AuditRecord> AuditRecords => Set<AuditRecord>();"]
    : [];
  const auditApplyConfigs = hasAudit
    ? [
        `        modelBuilder.ApplyConfiguration(new ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Configurations.AuditRecordConfiguration());`,
      ]
    : [];
  // Principal-referencing query filters (tenancy) are installed HERE, on the
  // DbContext, not in the stateless per-entity configurations.  An EF query
  // filter that references the STATIC ambient (`RequestContext.Current`) is
  // evaluated once at model build and baked into the cached per-query-shape
  // plan — it does not track the per-request principal, so it fails to isolate
  // (confirmed at runtime).  Referencing the injected scoped
  // `ICurrentUserAccessor` instance field (`_currentUser`) instead makes EF
  // parameterize it and RE-EVALUATE per query execution against this
  // request-scoped context — the standard EF Core multi-tenancy pattern.
  // Principal-free filters (softDelete) stay in the per-entity config.
  // A self-scope registry filter compares the strongly-typed key `x.Id` to the
  // principal claim lifted into `new <Agg>Id(Guid.Parse(claim))`.  EF CANNOT
  // translate a value-converted-key comparison whose right side still holds the
  // `new <Agg>Id(...)` CONSTRUCTOR (it parameterizes only the inner claim access
  // — `new <Agg>Id(@ef_filter__p)` — then fails: "could not be translated",
  // confirmed at runtime).  So the constructed id is HOISTED to a private
  // context member (`this.<member>`), which EF funcletizes whole into a single
  // `<Agg>Id?` query parameter — exactly the shape `GetByIdAsync`'s `x.Id == id`
  // translates.  The member `TryParse`s the claim and yields `null` for a
  // non-guid / claim-less principal, so the filter fails CLOSED (id = NULL → no
  // rows) instead of throwing `FormatException`.
  //
  // TPH: a principal filter, like a static one, is registered on the ROOT
  // entity type (EF accepts a filter there only), and a concrete's own filter
  // is hosted there type-guarded (`hostedQueryFilters`).  A TPH concrete
  // hosts nothing itself.
  const filterHostAggs = [
    ...entityAggs.filter((a) => !isDoc(a.name) && !isEs(a.name)),
    ...tphBases,
  ];
  const principalFilterMembers: string[] = [];
  const principalFilterLines = filterHostAggs.flatMap((host) => {
    return hostedQueryFilters(host, ctx.aggregates)
      .filter((h) => needsDbContextFilter(h.predicate))
      .map(({ owner: a, index: i, name, predicate, guard }) => {
        let body = renderCsExpr(predicate, {
          thisName: guard ? `((${guard})x)` : "x",
          currentUserExpr: "_currentUser.User",
          efQuery: true,
          dbContextExpr: "this",
        });
        // Hoist a `new <Agg>Id(...)` self-scope construction out of the filter
        // expression (EF can't translate the constructor in-tree).
        const guidCtor = new RegExp(`new ${a.name}Id\\(Guid\\.Parse\\((.+?)\\)\\)`);
        const directCtor = new RegExp(`new ${a.name}Id\\(((?:(?!Guid\\.Parse).)+?)\\)`);
        const guidMatch = body.match(guidCtor);
        const directMatch = guidMatch ? null : body.match(directCtor);
        if (guidMatch || directMatch) {
          const member = `__SelfScopeId_${a.name}_${i}`;
          if (guidMatch) {
            principalFilterMembers.push(
              `    private ${a.name}Id? ${member} => Guid.TryParse(${guidMatch[1]}, out var __parsed) ? new ${a.name}Id(__parsed) : (${a.name}Id?)null;`,
            );
            body = body.replace(guidCtor, member);
          } else if (directMatch) {
            principalFilterMembers.push(
              `    private ${a.name}Id? ${member} => new ${a.name}Id(${directMatch[1]});`,
            );
            body = body.replace(directCtor, member);
          }
        }
        return `        modelBuilder.Entity<${host.name}>().HasQueryFilter(${JSON.stringify(name)}, x => ${guard ? typeGuarded(guard, body) : body});`;
      });
  });
  const anyPrincipalFilter = principalFilterLines.length > 0;
  return (
    lines(
      "// Auto-generated.",
      "using Microsoft.EntityFrameworkCore;",
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      ...aggUsings,
      ...joinUsings,
      ...wfStateUsings,
      ...projRowUsings,
      // The scoped principal accessor the per-request tenancy query filters read,
      // plus the id namespace (a registry self-scope filter constructs an `<Agg>Id`).
      anyPrincipalFilter ? `using ${ns}.Auth;` : null,
      anyPrincipalFilter ? `using ${ns}.${ROLE_ROOT.Domain}.Ids;` : null,
      // A principal filter comparing an enum column (`s.kind ==
      // ShareGranteeKind.Org` in a policy row rule) names the enum type.
      anyPrincipalFilter &&
        principalFilterLines.some((l) => enumPool(ctx).some((en) => l.includes(`${en.name}.`)))
        ? `using ${ns}.${ROLE_ROOT.Domain}.Enums;`
        : null,
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      "",
      "public sealed class AppDbContext : SessionDbContext",
      "{",
      // Tenancy query filters resolve the current principal through this
      // injected scoped accessor so EF re-evaluates them per request (see
      // OnModelCreating).  AddDbContext resolves the ctor arg from the app
      // service provider; the context is not pooled, so scoped injection is safe.
      ...(anyPrincipalFilter
        ? [
            "    private readonly ICurrentUserAccessor _currentUser;",
            "",
            "    public AppDbContext(DbContextOptions<AppDbContext> options, ICurrentUserAccessor currentUser, StorageSession? session = null) : base(options, session)",
            "    {",
            "        _currentUser = currentUser;",
            "    }",
          ]
        : [
            "    public AppDbContext(DbContextOptions<AppDbContext> options, StorageSession? session = null) : base(options, session) { }",
          ]),
      "",
      ...renderHandleForkMembers(
        anyPrincipalFilter,
        new Set(ctx.aggregates.flatMap((a) => collidingNamesOfAggregate(a))),
      ),
      // Hoisted self-scope registry ids (see principalFilterLines) — private
      // funcletizable members the query filters compare `x.Id` against.
      ...(principalFilterMembers.length > 0 ? [...principalFilterMembers, ""] : []),
      ...dbSets,
      ...tphBaseDbSets,
      ...joinDbSets,
      ...wfStateDbSets,
      ...projRowDbSets,
      ...eventLogDbSets,
      ...outboxDbSets,
      ...provenanceDbSets,
      ...auditDbSets,
      "    protected override void OnModelCreating(ModelBuilder modelBuilder)",
      "    {",
      ...ignoreBases,
      ...tphBaseConfigs,
      ...applyConfigs,
      ...joinApplyConfigs,
      ...wfStateApplyConfigs,
      ...projRowApplyConfigs,
      ...eventLogApplyConfigs,
      ...outboxApplyConfigs,
      ...provenanceApplyConfigs,
      ...auditApplyConfigs,
      // Per-request tenancy filters (after the entities are configured).
      ...principalFilterLines,
      "    }",
      "}",
    ) + "\n"
  );
}

/** Independent aggregate handles (M-T6.90).  Two repository loads of one row
 *  are two handles, each carrying the `version` it read — the node reference
 *  semantics, which a `transactional` workflow's stale-handle conflict rests on
 *  (`transactional-workflow-event-rollback`'s `debitTwice`).  EF's identity map
 *  hands a second `FirstOrDefaultAsync` of a tracked row the SAME instance, so
 *  both handles were one object, the second save had nothing to write, and no
 *  version guard could fail.  A relational `GetByIdAsync` of a row this context
 *  already tracks therefore loads into a FORK: a sibling context on the same
 *  connection (and transaction) with its own change tracker.  The handle stays
 *  a fully tracked graph there — owned containments included, so child adds and
 *  removes persist exactly as on the primary context — and `SaveAsync` writes it
 *  through that fork, version-guarded like any tracked update.  The repository
 *  still stages its outbox / provenance / join rows on THIS context, so
 *  `SaveChangesWithAsync` commits the fork's write and those rows as one
 *  transaction. */
function renderHandleForkMembers(
  withCurrentUser: boolean,
  domainNames: ReadonlySet<string>,
): string[] {
  const ctorArgs = withCurrentUser ? "__options, _currentUser" : "__options";
  // A BCL name the context's domain also declares is spelled fully qualified
  // (the domain wins it through the file's aggregate usings / aliases); every
  // other name stays bare, so a non-colliding model's output carries no
  // qualification.
  const bcl = (name: string, ns: string): string =>
    domainNames.has(name) ? `global::${ns}.${name}` : name;
  const list = bcl("List", "System.Collections.Generic");
  const task = bcl("Task", "System.Threading.Tasks");
  const valueTask = bcl("ValueTask", "System.Threading.Tasks");
  const ct = bcl("CancellationToken", "System.Threading");
  return [
    `    private ${list}<AppDbContext>? _forks;`,
    "",
    "    /// <summary>A sibling context on this context's connection and transaction — the change",
    "    /// tracker for a second handle on a row this context already tracks.</summary>",
    "    public AppDbContext Fork()",
    "    {",
    `        var __options = (DbContextOptions<AppDbContext>)global::Microsoft.EntityFrameworkCore.${ROLE_ROOT.Infrastructure}.AccessorExtensions`,
    `            .GetService<global::Microsoft.EntityFrameworkCore.${ROLE_ROOT.Infrastructure}.IDbContextOptions>(this);`,
    `        var fork = new AppDbContext(${ctorArgs});`,
    "        fork.Database.SetDbConnection(Database.GetDbConnection());",
    "        if (Database.CurrentTransaction is { } __tx)",
    "            fork.Database.UseTransaction(global::Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(__tx));",
    "        (_forks ??= new()).Add(fork);",
    "        return fork;",
    "    }",
    "",
    '    /// <summary>The context tracking <paramref name="entity"/>: the fork that loaded it, else this one.</summary>',
    "    public AppDbContext TrackerOf(object entity)",
    "    {",
    "        if (_forks != null)",
    "            foreach (var __f in _forks)",
    "                if (__f.Entry(entity).State != EntityState.Detached) return __f;",
    "        return this;",
    "    }",
    "",
    '    /// <summary>Saves <paramref name="tracker"/>\'s changes (a fork, or this context) together',
    "    /// with the rows staged on this context, as one transaction.</summary>",
    `    public async ${task} SaveChangesWithAsync(AppDbContext tracker, ${ct} cancellationToken)`,
    "    {",
    "        if (ReferenceEquals(tracker, this))",
    "        {",
    "            await SaveChangesAsync(cancellationToken);",
    "            return;",
    "        }",
    "        var __owned = Database.CurrentTransaction == null ? await Database.BeginTransactionAsync(cancellationToken) : null;",
    "        try",
    "        {",
    "            var __tx = global::Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(Database.CurrentTransaction!);",
    "            var __forkTx = tracker.Database.CurrentTransaction;",
    "            if (__forkTx == null || global::Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(__forkTx) != __tx)",
    "            {",
    "                if (__forkTx != null) tracker.Database.UseTransaction(null);",
    "                tracker.Database.UseTransaction(__tx);",
    "            }",
    "            await tracker.SaveChangesAsync(cancellationToken);",
    "            await SaveChangesAsync(cancellationToken);",
    "            if (__owned != null) await __owned.CommitAsync(cancellationToken);",
    "        }",
    "        finally",
    "        {",
    "            if (__owned != null)",
    "            {",
    "                tracker.Database.UseTransaction(null);",
    "                await __owned.DisposeAsync();",
    "            }",
    "        }",
    "    }",
    "",
    "    public override void Dispose()",
    "    {",
    "        if (_forks != null) foreach (var __f in _forks) __f.Dispose();",
    "        base.Dispose();",
    "    }",
    "",
    `    public override async ${valueTask} DisposeAsync()`,
    "    {",
    "        if (_forks != null) foreach (var __f in _forks) await __f.DisposeAsync();",
    "        await base.DisposeAsync();",
    "    }",
    "",
  ];
}

export function renderConfiguration(
  agg: EnrichedAggregateIR,
  ns: string,
  ctx: BoundedContextIR,
  /** Per-aggregate dataSource config — `schema` flows into a two-arg
   *  `builder.ToTable("orders", "tenant_a")`; `tablePrefix` prepends the
   *  snake-case plural ("tenant_a_orders").  Absent today on systems
   *  that don't declare any dataSource bindings — output stays
   *  byte-identical when both fields are undefined. */
  options: {
    schema?: string;
    tablePrefix?: string;
    embedded?: boolean;
    /** TPH (aggregate-inheritance.md, `sharedTable`).  `base`: this aggregate
     *  is the abstract base owning the shared table — emit `ToTable` + `HasKey`
     *  + a `HasDiscriminator<string>("kind")` over `concretes` (value = each
     *  concrete's name, matching the Hono/Drizzle wire).  `concrete`: this is a
     *  subtype sharing the base's table — configure only its OWN columns
     *  (`ownFieldsOf`); `ToTable`/`HasKey`/`Id` are inherited from the base
     *  config, so EF maps the own columns as the shared table's nullable
     *  columns and auto-filters reads by the discriminator. */
    tph?:
      | { role: "base"; concretes: readonly AggregateIR[] }
      | { role: "concrete"; base: AggregateIR };
  } = {},
): string {
  const tph = options.tph;
  const isTphConcreteCfg = tph?.role === "concrete";
  const voLookup: VoLookup = new Map(valueObjectPool(ctx).map((v) => [v.name, v.fields] as const));
  // A TPH concrete configures only its OWN columns (the base columns belong to
  // the base config); a base / standalone aggregate configures all its fields.
  const cfgFields = tph?.role === "concrete" ? ownFieldsOf(agg, tph.base) : agg.fields;
  // Reference-collection (`X id[]`) fields are persisted out-of-band — a join
  // table on the relational/TPH path, a JSONB column on the embedded path
  // (see `refCollectionLines` below).  Either way they must NOT flow through
  // the scalar `fieldConfigLines` (whose primitive-collection arm would pin a
  // stray `.Property(x => x.Tags).HasColumnName("tags")` that the join path
  // immediately `.Ignore`s and the embedded path replaces).
  // Optimistic concurrency (`versioned`): the synthetic `version` token field
  // is configured as EF's native concurrency token, so every UPDATE/DELETE
  // guards on the loaded value (`... WHERE id = @id AND version = @orig`) and a
  // stale write raises DbUpdateConcurrencyException → 409.  Gated on
  // `aggregateIsVersioned` — a non-versioned aggregate is byte-identical.
  // A save-time precondition owns the guarded write of an aggregate that
  // declares one (a lock-and-check statement in the repository), so the
  // name-gated token steps aside on it.
  const versioned = aggregateIsVersioned(agg) && !hasSavePreconditions(agg);
  const fieldConfigs = cfgFields
    .filter((f) => !isRefCollectionType(f.type))
    .flatMap((f) =>
      fieldConfigLines(
        f,
        "        ",
        "builder",
        voLookup,
        false,
        agg.name,
        versioned && f.name === ROW_VERSION_FIELD,
        options.schema,
      ),
    );
  // Table + key + id-conversion live on the table-owning config: a standalone
  // aggregate or a TPH base.  A TPH concrete inherits all three from the base.
  const tableKeyLines = isTphConcreteCfg
    ? []
    : [
        // dataSource-driven table mapping.  `tablePrefix` lands first (it
        // shifts the local table name); `schema` is the second arg when set.
        // Both default to undefined → byte-identical single-arg `ToTable`.
        `        builder.ToTable(${renderTableArgs(aggregateTableName(agg, ctx.aggregates), options)});`,
        "        builder.HasKey(x => x.Id);",
        // ValueGeneratedNever: the id is always minted app-side (Guid.CreateVersion7
        // in the aggregate factory), so tell EF not to treat the Guid key as
        // store-/client-generated on Add — its own value is authoritative.
        `        builder.Property(x => x.Id).HasConversion(v => v.Value, v => new ${agg.name}Id(v)).HasColumnName("id").ValueGeneratedNever();`,
      ];
  // The TPH base maps the hierarchy: a `kind` discriminator column whose value
  // for each concrete is that concrete's name (the cross-backend contract —
  // see Hono's `emitTphTable` / `discriminatorValue`).  A `sharedTable` base
  // with NO shared-table concrete (`isDiscriminatedTphBase` false — reachable
  // when `loom.es-tph-forced-own-table` forces the only concrete to `ownTable`)
  // maps a plain table with no discriminator, matching the migration, which
  // gives that table no `kind` column.
  const discriminatorLines =
    tph?.role === "base" && isDiscriminatedTphBase(agg, ctx.aggregates)
      ? [
          `        builder.HasDiscriminator<string>("kind")`,
          ...tph.concretes.map(
            (c, i) =>
              `            .HasValue<${c.name}>(${JSON.stringify(c.name)})${i === tph.concretes.length - 1 ? ";" : ""}`,
          ),
        ]
      : [];
  // Containment / join-collection / index / filter config attach to the
  // table-owning, non-inheritance configs.  TPH hierarchies are flat in v1
  // (`contains` on a TPH concrete is gated `loom.tph-contains-unsupported`),
  // so a TPH base/concrete configures scalar columns + the discriminator only.
  const containmentLines = tph
    ? []
    : agg.contains.flatMap((c) =>
        containmentConfigLines(c, agg, options, "builder", "        ", 0, voLookup),
      );
  // Reference-collection (`X id[]`) fields persist out-of-band.  Two shapes:
  //
  //   • relational / TPH (default): a separate join entity owns the link, so
  //     the public `List<TargetId>` accessor is `.Ignore`d (else EF Core's
  //     primitive-collection support would pin it as a JSON column AND the
  //     repository's join-sync would double-write).
  //
  //   • embedded (`shape: embedded`): the migration folds the collection into
  //     a single `<field> JSONB` column on the root row (no join table — the
  //     node backend stores it identically), so we map `List<TargetId>` to
  //     that column via a value-converter that (de)serialises a bare JSON
  //     array of the underlying id values (`["<uuid>", ...]`), matching the
  //     cross-backend wire.  A `ValueComparer` is required for EF to track
  //     the mutable collection.
  const refCollectionLines = tph
    ? []
    : agg.associations.flatMap((a) =>
        options.embedded
          ? embeddedRefCollectionLines(a)
          : [`        builder.Ignore(x => x.${upperFirst(a.fieldName)});`],
      );
  // HasIndex for exactly the FK covering indexes the shared migration creates
  // (`fkIndexedFields`) — the same set the Drizzle schema declares.  A find's
  // filter columns get no index (D-INDEX-SUGGEST), so the EF model never names
  // an index the migrated database lacks.
  const indexLines = tph
    ? []
    : fkIndexedFields(agg, !options.embedded).map(
        (f) => `        builder.HasIndex(x => x.${pascalCol(f.name, agg)});`,
      );
  // Context filters: one NAMED `builder.HasQueryFilter("<Name>", ...)` per
  // propagated predicate (EF Core 10 named query filters — efcore10.md).
  // Pre-EF-10 only ONE filter per entity was allowed; a second
  // `HasQueryFilter(...)` silently OVERWROTE the first, so an aggregate
  // carrying two capability filters (e.g. `softDelete` + a tenancy `filter`)
  // would lose one at runtime.  Naming each filter makes them additive again —
  // every predicate applies — and lets a query selectively bypass a single one
  // via `IgnoreQueryFilters(["<Name>"])` instead of dropping them all.
  // A capability `filter this.x == currentUser.x` (tenancy) references the
  // principal.  An EF query filter is a STATIC lambda built once in
  // `OnModelCreating`, so it cannot close over a request-scoped `currentUser`
  // local the way an operation body can — resolve it through the same ambient
  // accessor the read side uses (`AMBIENT_CURRENT_USER`), so the whole backend
  // resolves `currentUser` one way (shared with the reified retrieval spec).
  // Principal-referencing capability filters (tenancy `filter this.x ==
  // currentUser.x`) are NOT emitted here.  An EF query filter defined in a
  // stateless IEntityTypeConfiguration cannot reach a per-request principal:
  // referencing the STATIC ambient (`RequestContext.Current`) makes EF evaluate
  // it ONCE at model build and bake it into the cached per-query-shape plan — a
  // stale filter that fails to isolate (confirmed at runtime: a cross-tenant
  // read leak AND empty results for the owner).  Those filters move to
  // `AppDbContext.OnModelCreating` (see `renderDbContext`), where they reference
  // the injected scoped `ICurrentUserAccessor` so EF re-evaluates per request.
  // Only genuinely-static, principal-free filters (e.g. softDelete
  // `!isDeleted`) stay here.
  //
  // Under TPH the filters do not all belong to the config they were declared
  // on.  EF applies a query filter to the ROOT entity type of a hierarchy only
  // ("A filter may only be applied to the root entity type 'Vehicle'"), so the
  // BASE config hosts them all — its own unguarded, each concrete's own
  // type-guarded so it narrows that concrete's rows only — and a concrete's
  // config hosts none (`hostedQueryFilters`).
  const filterLines = staticQueryFilterLines(agg, ctx.aggregates);
  // The config class never references the principal — those filters live on
  // AppDbContext — so it needs no ambient `RequestContext` import.
  const filterRefsCurrentUser = false;
  // Co-located provenance (provenance.md): each `provenanced` field's
  // `<Field>Provenance` lineage maps to a `<field>_provenance` jsonb column via
  // a System.Text.Json value-converter (ProvJson.Options → the same Web-default
  // shape the history flush serialises).  The CLR property is nullable, so EF
  // stores null verbatim and only runs the converter for a non-null lineage;
  // the `!` on Deserialize keeps the converter warning-clean under /warnaserror.
  const provFields = tph ? [] : agg.fields.filter((f) => f.provenanced);
  const provColumnLines = provFields.map(
    (f) =>
      `        builder.Property(x => x.${upperFirst(f.name)}Provenance).HasColumnName("${snake(f.name)}_provenance").HasColumnType("${csJsonSqlType()}")` +
      ".HasConversion(" +
      "v => System.Text.Json.JsonSerializer.Serialize(v, ProvJson.Options), " +
      "v => System.Text.Json.JsonSerializer.Deserialize<ProvLineage>(v, ProvJson.Options)!);",
  );
  // The abstract TPH base carries no `_domainEvents` list (only concrete roots
  // do), so it has nothing to ignore; every other config ignores it.
  const domainEventsIgnore =
    tph?.role === "base" ? [] : ["        builder.Ignore(x => x.DomainEvents);"];
  // A DERIVED member typed as a contained entity (`derived byPriceDesc:
  // LineItem[] = lines.sortBy(…)`) is a get-only `List<LineItem>` computed from
  // the real containment.  EF's convention discovers read-only NAVIGATIONS, so
  // it tried to map it as a second relationship to `LineItem` and refused to
  // build the model at startup ("Unable to determine the relationship
  // represented by navigation 'Order.ByPriceDesc'", wave C3 D1).  It is not
  // persisted state, so it is ignored like `DomainEvents`.
  const entityDerivedIgnores = agg.derived
    .filter((d) => derivedHoldsEntity(d.type))
    .map((d) => `        builder.Ignore(x => x.${upperFirst(d.name)});`);
  // The base config references each concrete type in its `HasValue<C>` chain,
  // so it imports every concrete's namespace.
  const concreteUsings =
    tph?.role === "base"
      ? tph.concretes
          .filter((c) => c.name !== agg.name)
          .map((c) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(c.name)};`)
      : [];
  return (
    lines(
      "// Auto-generated.",
      // The embedded ref-collection value-converter uses LINQ (`Select`/
      // `SequenceEqual`/`Aggregate`) over the `List<TargetId>` ⇄ JSON mapping.
      csUsing("System.Linq"),
      "using Microsoft.EntityFrameworkCore;",
      "using Microsoft.EntityFrameworkCore.Metadata.Builders;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      // Same BCL-collision alias as the DbContext above — this file names the
      // aggregate in `IEntityTypeConfiguration<Agg>` and each part in its
      // `OwnsMany<Part>` mapping.
      ...collidingNamesOfAggregate(agg).map(
        (t) => `using ${t} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${t};`,
      ),
      ...concreteUsings,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      // Provenance lineage type + its shared JSON options for the co-located
      // `<field>_provenance` value-converter; FileRef for a `File` field's jsonb
      // value-converter (M-T1.2).
      provColumnLines.length > 0 || filterRefsCurrentUser || aggregateHasFileField(agg)
        ? `using ${ns}.${ROLE_ROOT.Domain}.Common;`
        : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Configurations;`,
      "",
      `public sealed class ${agg.name}Configuration : IEntityTypeConfiguration<${agg.name}>`,
      "{",
      `    public void Configure(EntityTypeBuilder<${agg.name}> builder)`,
      "    {",
      ...tableKeyLines,
      ...fieldConfigs,
      ...provColumnLines,
      ...discriminatorLines,
      ...containmentLines,
      ...refCollectionLines,
      ...indexLines,
      ...filterLines,
      ...domainEventsIgnore,
      ...entityDerivedIgnores,
      "    }",
      "}",
    ) + "\n"
  );
}

/** True when a derived member's type is (an optional / array of) a contained
 *  entity — the shape EF's convention mistakes for a navigation. */
function derivedHoldsEntity(t: TypeIR): boolean {
  if (t.kind === "optional") return derivedHoldsEntity(t.inner);
  if (t.kind === "array") return derivedHoldsEntity(t.element);
  return t.kind === "entity";
}

/** The underlying CLR type a strongly-typed id wraps (a guid) — the type the
 *  JSON array of id values (de)serialises as. */
function idValueClrType(): string {
  return "Guid";
}

/** EF mapping for an EMBEDDED aggregate's reference-collection (`X id[]`):
 *  a `<field> JSONB` column on the root row whose value-converter
 *  (de)serialises `List<TargetId>` ⇄ a bare JSON array of the underlying id
 *  values (`["<uuid>", ...]`), matching the migration's `<field> JSONB` and
 *  the node backend's identical storage.  A `ValueComparer` lets EF track the
 *  mutable list (required for value-converted reference-type collections). */
function embeddedRefCollectionLines(a: AssociationIR): string[] {
  const prop = upperFirst(a.fieldName);
  const idClass = `${a.targetAgg}Id`;
  const inner = idValueClrType();
  const listOfId = `System.Collections.Generic.List<${idClass}>`;
  const listOfInner = `System.Collections.Generic.List<${inner}>`;
  return [
    `        builder.Property(x => x.${prop})`,
    `            .HasColumnName("${snake(a.fieldName)}")`,
    `            .HasColumnType("${csJsonSqlType()}")`,
    `            .HasConversion(`,
    `                v => System.Text.Json.JsonSerializer.Serialize(v${CS.Linq}.Select(__e => __e.Value).ToList(), (System.Text.Json.JsonSerializerOptions?)null),`,
    `                v => System.Text.Json.JsonSerializer.Deserialize<${listOfInner}>(v, (System.Text.Json.JsonSerializerOptions?)null)!.Select(__v => new ${idClass}(__v)).ToList(),`,
    `                new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<${listOfId}>(`,
    `                    (__left, __right) => __left!.SequenceEqual(__right!),`,
    `                    v => v.Aggregate(0, (__acc, __e) => System.HashCode.Combine(__acc, __e.GetHashCode())),`,
    `                    v => v.ToList()));`,
  ];
}

/** The FINAL, disambiguated EF named-query-filter names for an aggregate,
 *  index-aligned with `agg.contextFilters`.  This is the single source of truth
 *  for filter identity: the `OnModelCreating` config emits
 *  `HasQueryFilter("<name>", …)` from it, and the read emitters resolve an
 *  `ignoring <Cap>` clause to the same names via `agg.contextFilterOrigins`
 *  (named-filter-bypass.md §11).  Disambiguation (the rare two-filters-one-name
 *  case) MUST stay in lockstep between the config and the reads, so it lives
 *  here once.
 *
 *  A TPH concrete's names are prefixed with its own name.  EF hosts every
 *  filter in a hierarchy on the ROOT entity type (see `filterLines`), where two
 *  concretes carrying the same capability would otherwise register the same
 *  key twice — and a second registration under one key OVERWRITES the first,
 *  so one subtype's read restriction would vanish.  The prefix is derived here,
 *  in the one function both the registration and the `ignoring` bypass read, so
 *  the two cannot drift.  `pool` is required for exactly that reason: an
 *  optional one would let a call site silently resolve a TPH concrete as a
 *  plain aggregate and emit bypass names that match nothing. */
export function queryFilterNames(agg: AggregateIR, pool: AggPool): string[] {
  const prefix = isTphConcrete(agg, pool) ? `${agg.name}_` : "";
  const rootHosted = rootHostedFilterCount(agg, pool);
  const rootNames = rootHosted > 0 ? queryFilterNames(rootBaseOf(agg, pool), pool) : [];
  const seen = new Set<string>();
  return readFilterRestrictions(rowScopeRestrictions(agg, pool)).map((restriction) => {
    const i = restriction.slot!;
    if (i < rootHosted) {
      seen.add(rootNames[i]!);
      return rootNames[i]!;
    }
    let name = `${prefix}${queryFilterName(restriction.predicate, restriction.criterionRef, i)}`;
    if (seen.has(name)) {
      let n = 2;
      while (seen.has(`${name}${n}`)) n++;
      name = `${name}${n}`;
    }
    seen.add(name);
    return name;
  });
}

/** How many of a TPH concrete's leading filters it inherited from the ROOT
 *  base.  The root config registers those once, unguarded and under the root's
 *  own names, and they already constrain every concrete's rows — so the
 *  concrete neither re-registers them nor prefixes their names, and its
 *  `ignoring <baseCap>` resolves to the root's name.  A filter inherited from
 *  an intermediate abstract base (which hosts no config) is the concrete's to
 *  register, like its own.  0 for anything that is not a TPH concrete. */
function rootHostedFilterCount(agg: AggregateIR, pool: AggPool): number {
  return isTphConcrete(agg, pool) ? inheritedFilterCount(agg, rootBaseOf(agg, pool)) : 0;
}

/** One named query filter an entity type registers. */
interface HostedQueryFilter {
  /** The EF filter name (`queryFilterNames` of `owner`). */
  name: string;
  predicate: ExprIR;
  /** The aggregate that carries the filter, and its index in
   *  `owner.contextFilters` — what `ignoring` resolves against. */
  owner: AggregateIR;
  index: number;
  /** The capability that contributed the filter, the target of an
   *  `ignoring <Cap>`; absent for a bare filter. */
  capability?: string;
  /** The concrete CLR type the filter is guarded to, for a TPH concrete's own
   *  filter hosted on its root. */
  guard?: string;
}

/** Every named query filter `host`'s entity type registers, from the read
 *  fact (`rowScopeRestrictions`): its own restrictions, and for a TPH root each
 *  concrete's own restrictions (`subtypeRestrictions`), type-guarded.  A TPH
 *  concrete registers none — EF accepts a filter on the root entity type only.
 *  The discriminator restriction carries no predicate; EF applies it itself. */
function hostedQueryFilters(host: AggregateIR, pool: AggPool): HostedQueryFilter[] {
  if (isTphConcrete(host, pool)) return [];
  const scope = rowScopeRestrictions(host, pool);
  const ownNames = queryFilterNames(host, pool);
  const own = readFilterRestrictions(scope).map((r): HostedQueryFilter => {
    const index = r.slot!;
    return {
      name: ownNames[index]!,
      predicate: r.predicate,
      owner: host,
      index,
      ...(r.capability !== undefined ? { capability: r.capability } : {}),
    };
  });
  const concretes = isTphBase(host, pool) ? tphConcretesOf(host, pool) : [];
  const subtype = scope.subtypeRestrictions.flatMap((g): HostedQueryFilter[] => {
    const owner = concretes.find((c) => discriminatorValue(c, pool) === g.discriminator);
    const predicate = g.restriction.predicate;
    if (!owner || !predicate) return [];
    const index = g.restriction.slot!;
    const capability = g.restriction.capability;
    return [
      {
        name: queryFilterNames(owner, pool)[index]!,
        predicate,
        owner,
        index,
        ...(capability !== undefined ? { capability } : {}),
        guard: owner.name,
      },
    ];
  });
  return [...own, ...subtype];
}

/** The type guard that scopes a root-hosted query filter to one concrete's
 *  rows: `!(x is Car) || (<pred over ((Car)x)>)`.
 *
 *  EF translates the guard (to `kind <> 'Car' OR …`) and the cast inside it
 *  when the query's source is the ROOT set or `OfType<C>()` of it, which is
 *  the only way a TPH concrete is read (ef-read-source.ts).  Over a sibling's
 *  own `DbSet<Truck>` the cast fails to build ("No coercion operator is
 *  defined between types 'Truck' and 'Car'") — which is why no such set is
 *  exposed. */
function typeGuarded(concrete: string, body: string): string {
  return `!(x is ${concrete}) || (${body})`;
}

/** One `builder.HasQueryFilter("<Name>", x => …)` line per NON-principal
 *  filter `agg`'s configuration hosts (`hostedQueryFilters`). */
function staticQueryFilterLines(agg: AggregateIR, pool: AggPool): string[] {
  return hostedQueryFilters(agg, pool)
    .filter((h) => !needsDbContextFilter(h.predicate))
    .map(({ name, predicate, guard }) => {
      const body = renderCsExpr(predicate, {
        thisName: guard ? `((${guard})x)` : "x",
        efQuery: true,
      });
      return `        builder.HasQueryFilter(${JSON.stringify(name)}, x => ${
        guard ? typeGuarded(guard, body) : body
      });`;
    });
}

/** Every named query filter a read of `agg` is subject to: a TPH concrete's
 *  whole merged list (its root-hosted inherited filters under the root's
 *  names, its own under its prefixed ones), otherwise what `agg`'s entity type
 *  hosts — for a TPH root, its subtypes' guarded filters too. */
function readQueryFilters(agg: AggregateIR, pool: AggPool): HostedQueryFilter[] {
  if (!isTphConcrete(agg, pool)) return hostedQueryFilters(agg, pool);
  const names = queryFilterNames(agg, pool);
  return readFilterRestrictions(rowScopeRestrictions(agg, pool)).map((r) => ({
    name: names[r.slot!]!,
    predicate: r.predicate,
    owner: agg,
    index: r.slot!,
    ...(r.capability !== undefined ? { capability: r.capability } : {}),
  }));
}

/** Can `ignoring` drop this filter?  Only a capability-contributed one: a bare
 *  `filter <expr>` carries no capability to name, and the `policy { deny on X }`
 *  always-false sentinel is a carve-out (deny-wins) — an authored `ignoring *`
 *  must not lift it, or a read-denied aggregate serves every row. */
function isBypassable(h: HostedQueryFilter): boolean {
  return h.capability != null && !isDenyFilter(h.predicate);
}

/** Does a read of this aggregate carry a query filter no `ignoring` clause may
 *  drop?  Then `ignoring *` must name the filters it drops instead of calling
 *  the parameterless `IgnoreQueryFilters()`, which drops every one.  Always
 *  true for a TPH participant, whose root hosts filters this read does not
 *  own. */
export function hasNonBypassableFilter(agg: AggregateIR, pool: AggPool): boolean {
  if (isTphConcrete(agg, pool) || isTphBase(agg, pool)) return true;
  return readQueryFilters(agg, pool).some((h) => !isBypassable(h));
}

/** The EF named-filter names an `ignoring *` clause may drop on a read of
 *  this aggregate — every bypassable one (see {@link isBypassable}). */
export function bypassableFilterNames(agg: AggregateIR, pool: AggPool): string[] {
  return bypassedFilterNames(agg, pool, { bypassAll: true });
}

/** The EF named-filter names an `ignoring` clause bypasses on a read of this
 *  aggregate (named-filter-bypass.md §11): `bypassAll` drops every bypassable
 *  filter, `bypassCaps` the ones its capabilities contributed — on a TPH
 *  concrete including the ones its root hosts, and on a TPH root each
 *  subtype's.  [] when nothing matches. */
export function bypassedFilterNames(
  agg: AggregateIR,
  pool: AggPool,
  bypass: { bypassAll?: boolean; bypassCaps?: readonly string[] },
): string[] {
  return [
    ...new Set(
      readQueryFilters(agg, pool)
        .filter((h) => isBypassable(h) && ignoringDrops(h.capability, bypass))
        .map((h) => h.name),
    ),
  ];
}

/** Stable, human-readable name for an EF Core 10 named query filter.
 *  Prefers the criterion's own name when the filter reifies a named
 *  `criterion` (`activeOnly` → `ActiveOnlyFilter`); otherwise derives it
 *  from the single column the predicate touches (`!this.isDeleted` →
 *  `IsDeletedFilter`), falling back to a positional `Filter<n>` when the
 *  predicate spans zero or several columns. */
function queryFilterName(
  predicate: ExprIR,
  ref: { name: string } | undefined,
  index: number,
): string {
  if (ref) return `${upperFirst(ref.name)}Filter`;
  const cols = new Set<string>();
  collectColumnRefs(predicate, cols);
  if (cols.size === 1) {
    const [col] = [...cols];
    return `${upperFirst(col!)}Filter`;
  }
  return `Filter${index + 1}`;
}

/** Does a query-filter predicate reference the `currentUser` principal?
 *  Tenancy filters (`filter this.x == currentUser.x`) do; structural filters
 *  (`softDelete`) don't.  Drives the conditional `Domain.Common` using for the
 *  ambient accessor.  Walks only the expr shapes a capability filter can take. */
/** A filter registered in the DbContext's `OnModelCreating` rather than on the
 *  per-entity configuration: one that reads the request principal (the
 *  context's `_currentUser`), or one with an `exists` subquery, which reads
 *  another entity set through the context (`this.Set<Agg>()`). */
function needsDbContextFilter(e: ExprIR): boolean {
  if (exprRefsCurrentUser(e)) return true;
  let quantifies = false;
  walkExprDeep(e, (n) => {
    if (n.kind === "exists") quantifies = true;
  });
  return quantifies;
}

function exprRefsCurrentUser(e: ExprIR): boolean {
  // Delegates to the shared derivation instead of mirroring it.  The
  // hand-rolled twin this replaces SAID it had to mirror `exprUsesCurrentUser`
  // and did not: it had no arm for `convert` / `match` / `list` / `new` /
  // `object` / `duration` / `i18nFormat` / `lambda`, so a principal read in
  // any of those routed the filter to the STATIC per-entity config path, where
  // no `currentUser` is in scope.  One extra behaviour is deliberately kept
  // below: this predicate also answers true for a principal spelled as a bare
  // `ref` NAMED `currentUser` whose `refKind` did not resolve, which the
  // shared helper (refKind-only) does not.
  if (exprUsesCurrentUser(e)) return true;
  let byName = false;
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && n.name === "currentUser") byName = true;
  });
  return byName;
}

function collectColumnRefs(e: ExprIR, out: Set<string>): void {
  switch (e.kind) {
    case "binary":
      collectColumnRefs(e.left, out);
      collectColumnRefs(e.right, out);
      return;
    case "paren":
      collectColumnRefs(e.inner, out);
      return;
    case "unary":
      collectColumnRefs(e.operand, out);
      return;
    case "ref":
      if (e.refKind === "this-prop" || e.refKind === "this-vo-prop") {
        out.add(e.name);
      }
      return;
    case "member":
      if (e.receiver.kind === "this") {
        out.add(e.member);
      }
      return;
    // Contribute no column.  Narrowing this set can only fall a filter's
    // derived NAME back to the positional `Filter<n>` — the caller
    // (`queryFilterName`) is advisory and never changes what the query DOES.
    // Named rather than left to a
    // `default:` so a new `ExprIR` kind is a decision rather than a silent
    // omission.
    case "exists":
    case "action-ref":
    case "authz-filter":
    case "call":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "match":
    case "method-call":
    case "new":
    case "object":
    case "coalesce":
    case "ternary":
    case "this":
      return;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      return;
    }
  }
}

/** EF Core's HasIndex takes a property selector — column names map
 * to PascalCase property names (matching the `upperFirst(...)` casing
 * applied when the property is emitted on the entity class). */
function pascalCol(name: string, _agg: AggregateIR): string {
  return name.length === 0 ? name : name[0]!.toUpperCase() + name.slice(1);
}

type VoLookup = ReadonlyMap<string, readonly FieldIR[]>;

function fieldConfigLines(
  f: FieldIR,
  indent: string,
  builder: string,
  voLookup?: VoLookup,
  embedded = false,
  ownerName?: string,
  /** Mark this (plain-scalar) property as EF's native concurrency token —
   *  set only for the `versioned` capability's synthetic `version` field. */
  concurrencyToken = false,
  /** The owning aggregate's Postgres schema (the owning context's schema, from
   *  the resolved dataSource).  Threaded so the owned VO-array child table's
   *  `ToTable` is schema-qualified to match the migration DDL — an unqualified
   *  `ToTable("invoice_line_items")` while the migration created
   *  `"invoicing"."invoice_line_items"` yields `relation … does not exist`. */
  schema?: string,
): string[] {
  // Value-object array (`charges: Money[]`): an owned collection mapped to
  // the id-less child table — the migration's `order_charges` (owner FK +
  // `ordinal` + flattened VO columns).  EF maps `List<Money>` into that
  // table rather than inventing a convention-named one.
  if (voLookup && ownerName && !embedded && isValueCollectionType(f.type)) {
    return ownedVoArrayLines(f, ownerName, voLookup, indent, builder, schema);
  }
  // Column name = the migration's snake_case (`created_at`, `external_id`).
  // EF's default is the PascalCase CLR property name, which does NOT match
  // the migration DDL → 42703 on every INSERT/SELECT.  Suppressed in the
  // embedded (`ToJson`) shape, where members are JSON keys, not columns.
  const col = snake(f.name);
  const colName = embedded ? "" : `.HasColumnName("${col}")`;
  // A nullable strongly-typed id / enum (`supersededBy: Self id?`) is an
  // `optional` wrapping the id/enum — peel it so the value converter is still
  // emitted.  Without a converter EF can't map `EngineerId?` (throws at model
  // build: "could not be mapped because the database provider does not support
  // this type").
  const isOptional = f.type.kind === "optional";
  const leaf = f.type.kind === "optional" ? f.type.inner : f.type;
  if (leaf.kind === "id") {
    const conv = idConversion(leaf.targetName, isOptional);
    return [`${indent}${builder}.Property(x => x.${upperFirst(f.name)})${conv}${colName};`];
  }
  if (leaf.kind === "enum") {
    return [
      `${indent}${builder}.Property(x => x.${upperFirst(f.name)}).HasConversion<string>()${colName};`,
    ];
  }
  // An enum COLLECTION (`skills: Skill[]` → `List<Skill>`) stores member NAMES
  // in a `text[]` column, exactly as the scalar arm above stores one.  EF maps
  // `List<Skill>` as a primitive collection whose ELEMENT defaults to the
  // enum's int, so every read 500'd ("Reading as 'System.Int32[]' is not
  // supported for fields having DataTypeName 'text[]'", wave C3 D3); the
  // element converter is the scalar arm's `HasConversion<string>()`.
  if (leaf.kind === "array" && leaf.element.kind === "enum") {
    return [
      `${indent}${builder}.PrimitiveCollection(x => x.${upperFirst(f.name)}).ElementType(e => e.HasConversion<string>())${colName};`,
    ];
  }
  if (leaf.kind === "valueobject") {
    // Relational root: the value object flattens into the owner table's
    // columns (the migration emits `price_amount`, `price_currency`), so the
    // owned type's columns must be named to match — EF's default
    // (`Price_Amount`) would not line up with the migration.  In the
    // embedded shape the VO rides inside a JSONB blob, so no column names.
    //
    // An OPTIONAL VO field (`office: Addr?`) takes the SAME owned path: it
    // flattens to the same leaf columns, merely nullable ones.  This arm used
    // to test `f.type.kind`, so an optional VO fell through to the scalar
    // `Property(x => x.Office).HasColumnName("office")` below — a column the
    // migration never creates, and a complex type EF cannot map as a scalar
    // without a converter, so the model failed to build and every read and
    // write of the aggregate died.  EF reads the optionality off the CLR
    // navigation's nullability (`Addr? Office` under `<Nullable>enable</Nullable>`)
    // and makes exactly those leaf columns nullable — the same inference the
    // required side already relies on for its NOT NULL columns.
    if (voLookup && !embedded) {
      return ownedVoLines(leaf.name, upperFirst(f.name), snake(f.name), voLookup, indent, builder);
    }
    return [`${indent}${builder}.OwnsOne<${leaf.name}>(x => x.${upperFirst(f.name)});`];
  }
  // Plain scalar (string / int / bool / datetime / decimal / primitive
  // collection): EF needs an explicit column-name mapping to the migration's
  // snake_case, otherwise it defaults to the PascalCase property name.  In the
  // embedded shape the field is a JSON key, so emit nothing (the default).
  if (embedded) return [];
  // A `File` field's FileRef persists as jsonb (M-T1.2) — a System.Text.Json
  // value converter round-trips FileRef ⇄ string, on a `.HasColumnType("jsonb")`
  // column (the same shape as the provenance / embedded-ref-collection jsonb
  // converters below).
  if (leaf.kind === "primitive" && leaf.name === "File") {
    const opts = "(System.Text.Json.JsonSerializerOptions?)null";
    const conv = isOptional
      ? `.HasConversion(v => v == null ? null : System.Text.Json.JsonSerializer.Serialize(v, ${opts}), v => v == null ? null : System.Text.Json.JsonSerializer.Deserialize<FileRef>(v, ${opts}))`
      : `.HasConversion(v => System.Text.Json.JsonSerializer.Serialize(v, ${opts}), v => System.Text.Json.JsonSerializer.Deserialize<FileRef>(v, ${opts})!)`;
    return [
      `${indent}${builder}.Property(x => x.${upperFirst(f.name)})${colName}.HasColumnType("${csJsonSqlType()}")${conv};`,
    ];
  }
  const tokenSuffix = concurrencyToken ? ".IsConcurrencyToken()" : "";
  return [
    `${indent}${builder}.Property(x => x.${upperFirst(f.name)}).HasColumnName("${col}")${tokenSuffix};`,
  ];
}

/** The `.HasConversion(...)` clause for a strongly-typed id property.  The id
 *  is a `readonly record struct`, so `Id?` is `Nullable<Id>` and the plain
 *  inline lambdas bind `v` as the nullable type — `v.Value`/`new Id(v)` then
 *  don't type-check.  The optional form maps `Id?` ⇆ `Provider?` explicitly,
 *  guarding on `HasValue` (an expression-tree lambda can't use the `?.`
 *  null-propagating operator — CS8072).  Shared by the root, owned-VO and
 *  owned-VO-collection property paths. */
function idConversion(targetName: string, optional: boolean): string {
  const idType = `${targetName}Id`;
  const provider = idValueClrType();
  return optional
    ? `.HasConversion(v => v.HasValue ? v.Value.Value : (${provider}?)null, v => v.HasValue ? (${idType}?)new ${idType}(v.Value) : (${idType}?)null)`
    : `.HasConversion(v => v.Value, v => new ${idType}(v))`;
}

/** Configure an owned value object so its (recursively-flattened) columns
 *  are named to the migration's snake convention (`<prefix>_<field>`),
 *  keeping EF's runtime schema in step with the canonical migration. */
function ownedVoLines(
  voName: string,
  nav: string,
  prefix: string,
  voLookup: VoLookup,
  indent: string,
  builder: string,
): string[] {
  const fields = voLookup.get(voName) ?? [];
  const inner = indent + "    ";
  const body = fields.flatMap((vf) => {
    const col = `${prefix}_${snake(vf.name)}`;
    const base = vf.type.kind === "optional" ? vf.type.inner : vf.type;
    if (base.kind === "valueobject") {
      return ownedVoLines(base.name, upperFirst(vf.name), col, voLookup, inner, "o");
    }
    const sel = `o.Property(x => x.${upperFirst(vf.name)})`;
    if (base.kind === "id") {
      const conv = idConversion(base.targetName, vf.type.kind === "optional");
      return [`${inner}${sel}${conv}.HasColumnName("${col}");`];
    }
    if (base.kind === "enum") {
      return [`${inner}${sel}.HasConversion<string>().HasColumnName("${col}");`];
    }
    return [`${inner}${sel}.HasColumnName("${col}");`];
  });
  return [`${indent}${builder}.OwnsOne<${voName}>(x => x.${nav}, o => {`, ...body, `${indent}});`];
}

/** Does this aggregate (root or entity part) persist any value-object array
 *  (`Money[]`) to a child table — i.e. the owned-collection path that needs the `ordinal` value
 *  generator?  True only off the JSONB shapes (embedded/document) and event
 *  sourcing, which fold or replace the collection instead of mapping a table. */
export function aggregateHasTableValueArray(
  agg: EnrichedAggregateIR,
  opts: { isDoc?: boolean; isEmbedded?: boolean; isEs?: boolean } = {},
): boolean {
  if (opts.isDoc || opts.isEmbedded || opts.isEs) return false;
  return [agg, ...agg.parts].some((o) => o.fields.some((f) => isValueCollectionType(f.type)));
}

/** The shared `OwnedCollectionOrdinalGenerator` — one per project, emitted only
 *  when some aggregate maps a value-object array to a child table.  See
 *  `ownedVoArrayLines` for why table-mapped owned collections need it. */
export function renderOrdinalGenerator(ns: string): string {
  return (
    lines(
      "// Auto-generated.",
      "using Microsoft.EntityFrameworkCore.ChangeTracking;",
      "using Microsoft.EntityFrameworkCore.ValueGeneration;",
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      "",
      "/// <summary>",
      "/// Assigns the positional `ordinal` key for a value-object array persisted",
      "/// as an EF owned collection to its own child table (`Money[]` →",
      "/// `<owner>_<field>` with composite PK `(<owner>_id, ordinal)`).  EF Core has",
      "/// no positional key for a table-mapped owned collection, so this generator",
      "/// numbers each owner's items 1,2,3… from their order in the owning",
      "/// navigation, at track time — before the shared CLR-default 0 keys collide.",
      "/// 1-based so no value equals the int default (which `ValueGeneratedOnAdd`",
      "/// treats as unset and omits from the INSERT).",
      "/// </summary>",
      "public sealed class OwnedCollectionOrdinalGenerator : ValueGenerator<int>",
      "{",
      "    public override bool GeneratesTemporaryValues => false;",
      "",
      "    public override int Next(EntityEntry entry)",
      "    {",
      "        var ownership = entry.Metadata.FindOwnership();",
      "        var nav = ownership?.GetNavigation(pointsToPrincipal: false);",
      "        if (nav is not null)",
      "        {",
      "            foreach (var principal in entry.Context.ChangeTracker.Entries())",
      "            {",
      "                if (principal.Metadata != ownership!.PrincipalEntityType) continue;",
      "                var items = principal.Collection(nav.Name).CurrentValue;",
      "                if (items is null) continue;",
      "                var idx = 0;",
      "                foreach (var item in items)",
      "                {",
      "                    if (ReferenceEquals(item, entry.Entity)) return idx + 1;",
      "                    idx++;",
      "                }",
      "            }",
      "        }",
      "        return 1;",
      "    }",
      "}",
    ) + "\n"
  );
}

/** Map a value-object array field to its id-less child table as an EF owned
 *  collection: FK to the owner, a shadow `ordinal` key column, and the value
 *  object's columns named bare (matching the migration's `order_charges`). */
function ownedVoArrayLines(
  f: FieldIR,
  ownerName: string,
  voLookup: VoLookup,
  indent: string,
  builder: string,
  /** Owning aggregate's Postgres schema — qualifies the child table's
   *  `ToTable(...)` so it matches the migration's `<schema>.<childTable>`. */
  schema?: string,
): string[] {
  const vc = valueCollectionsFor({ name: ownerName, fields: [f] })[0];
  if (!vc) return [];
  const inner = indent + "    ";
  // The owned-collection lambda parameter: `o` under the root builder, else
  // named for the enclosing part builder so it never shadows it (CS0136).
  const ov = builder === "builder" ? "o" : `${builder}v`;
  const props = (voLookup.get(vc.voName) ?? []).flatMap((vf) => {
    const col = snake(vf.name);
    const base = vf.type.kind === "optional" ? vf.type.inner : vf.type;
    if (base.kind === "valueobject") {
      return ownedVoLines(base.name, upperFirst(vf.name), col, voLookup, inner, ov);
    }
    const sel = `${ov}.Property(x => x.${upperFirst(vf.name)})`;
    if (base.kind === "id") {
      const conv = idConversion(base.targetName, vf.type.kind === "optional");
      return [`${inner}${sel}${conv}.HasColumnName("${col}");`];
    }
    if (base.kind === "enum") {
      return [`${inner}${sel}.HasConversion<string>().HasColumnName("${col}");`];
    }
    return [`${inner}${sel}.HasColumnName("${col}");`];
  });
  const childTableArgs = schema ? `"${vc.childTable}", "${schema}"` : `"${vc.childTable}"`;
  return [
    `${indent}${builder}.OwnsMany<${vc.voName}>(x => x.${upperFirst(f.name)}, ${ov} => {`,
    `${inner}${ov}.ToTable(${childTableArgs});`,
    `${inner}${ov}.WithOwner().HasForeignKey("${vc.parentFk}");`,
    // The `ordinal` shadow key positions the array items in the id-less child
    // table.  EF Core has no positional key for a table-mapped owned collection
    // (its convention key is a store-generated identity), so a plain
    // `Property<int>("ordinal")` leaves every item at CLR-default 0 → a
    // duplicate-key tracking conflict on Add.  A value generator numbers each
    // owner's items 1,2,3… from the owning navigation at track time (1-based so
    // no value equals the int default, which `ValueGeneratedOnAdd` would treat
    // as store-generated and omit from the INSERT → a NOT NULL violation).
    `${inner}${ov}.Property<int>("ordinal").HasValueGenerator<OwnedCollectionOrdinalGenerator>().ValueGeneratedOnAdd();`,
    `${inner}${ov}.HasKey("${vc.parentFk}", "ordinal");`,
    ...props,
    `${indent}});`,
  ];
}

function containmentConfigLines(
  c: ContainmentIR,
  agg: AggregateIR,
  options: { schema?: string; tablePrefix?: string; embedded?: boolean } = {},
  // The EF builder variable this containment is configured against — `builder`
  // (the aggregate root config) at the top level, the enclosing owned-nav
  // builder (`o`, `o1`, …) for a nested part.  `indent` places the emitted
  // lines; `depth` uniquifies the child lambda parameter (C# forbids a nested
  // lambda param shadowing an outer one).  Defaults reproduce the historical
  // top-level, single-level output byte-for-byte.
  builderVar = "builder",
  indent = "        ",
  depth = 0,
  /** The system's value objects, keyed by name — threaded so a part's OWN
   *  value-object field gets its columns NAMED to the migration's snake
   *  convention, exactly as an aggregate-root field does.
   *
   *  Without it `fieldConfigLines` fell to the unnamed
   *  `OwnsOne<Money>(x => x.UnitPrice)`, EF applied its default owned-type
   *  naming (`UnitPrice_Amount`), and the migration had written
   *  `unit_price_amount` — so EVERY read touching the part 500s with
   *  `column o0.UnitPrice_Amount does not exist`.  The aggregate-root path
   *  has always passed this; only the containment path did not (schemathesis:
   *  the whole `Order` route family, list / detail / destroy alike). */
  voLookup?: VoLookup,
): string[] {
  const part = agg.parts.find((p) => p.name === c.partName);
  const partTable = partTableName(part ?? { name: c.partName });
  const partFields = part?.fields ?? [];
  // Embedded (`shape: embedded`) fold: the containment serialises into a
  // single JSONB column on the root via EF owned-types `.ToJson(...)` —
  // no child table.  The nested owned entities need no key/FK/table;
  // `HasConversion` on their id/enum/VO fields still applies inside JSON.
  // The owned-nav lambda parameter for this level's child config.  Distinct per
  // depth so a nested `OwnsMany` doesn't shadow the enclosing one (CS0136).
  const childVar = depth === 0 ? "o" : `o${depth}`;
  const inner = `${indent}    `;
  if (options.embedded) {
    const jsonCol = snake(c.name);
    // embedded=true: members are JSON keys inside the ToJson document, not
    // table columns, so HasColumnName must not be emitted here.
    const partFieldLines = partFields.flatMap((f) =>
      fieldConfigLines(f, inner, childVar, undefined, true),
    );
    // The contained part entity carries a strongly-typed `<Part>Id` key plus a
    // `ParentId` back-reference (type `<Owner>Id`).  Even folded into a JSON
    // document, EF must be told how to handle both CLR types or model
    // validation fails at boot ("property 'Id'/'ParentId' could not be mapped
    // because it is of type '<…>Id'").  The key gets the same value-converter
    // the relational path uses (no HasColumnName — inside ToJson it is a JSON
    // key); the parent back-reference is redundant inside the owner's own JSON
    // column (the fold IS the ownership), so it is ignored — the relational
    // path maps it as the owner FK via `WithOwner().HasForeignKey(...)`, which
    // ToJson has no equivalent for.
    const idSetupLines = [
      `${inner}${childVar}.Property(x => x.Id).HasConversion(v => v.Value, v => new ${c.partName}Id(v));`,
      `${inner}${childVar}.Ignore(x => x.ParentId);`,
    ];
    if (!c.collection) {
      return [
        `${indent}${builderVar}.OwnsOne<${c.partName}>(x => x.${upperFirst(c.name)}, ${childVar} => {`,
        `${inner}${childVar}.ToJson("${jsonCol}");`,
        ...idSetupLines,
        ...partFieldLines,
        `${indent}});`,
        // An OPTIONAL single containment folds into a NULLABLE jsonb column
        // (unset at create, filled by an operation).  Without `IsRequired(false)`
        // EF treats the non-nullable CLR nav as a required owned entity and
        // throws materialising the null JSON cell.  Mirrors the relational path.
        ...(c.optional
          ? [`${indent}${builderVar}.Navigation(x => x.${upperFirst(c.name)}).IsRequired(false);`]
          : []),
      ];
    }
    return [
      `${indent}${builderVar}.Ignore(x => x.${upperFirst(c.name)});`,
      `${indent}${builderVar}.OwnsMany<${c.partName}>("_${c.name}", ${childVar} => {`,
      `${inner}${childVar}.ToJson("${jsonCol}");`,
      ...idSetupLines,
      ...partFieldLines,
      `${indent}});`,
    ];
  }
  // The part's name owns its value-object arrays: their child table and FK are
  // named for the part (`rule_conditions` / `rule_id`), as the migration has them.
  const partFieldLines = partFields.flatMap((f) =>
    fieldConfigLines(f, inner, childVar, voLookup, false, part?.name, false, options.schema),
  );
  // A nested part FKs to (and its shadow `ParentId` column is named for) its
  // DIRECT parent — a sibling part for a part-in-part, else the aggregate root
  // — matching the shared migration DDL (`tableForPart`).
  const fkColumn = `${snake(directParentName(agg, c.partName, agg.name))}_id`;
  if (!c.collection) {
    // A single (non-collection) `contains` is NOT stored inline on the owner —
    // `tableForPart` (migrations-builder) gives EVERY part its OWN table
    // (`shipments`: `id` PK + `<parent>_id` FK + flattened columns) regardless
    // of cardinality.  So the owned reference needs the same explicit
    // table/key/FK/id-conversion config as the collection path below.  A bare
    // `OwnsOne<Part>(x => x.Part)` instead table-splits the part onto the owner
    // AND leaves the strongly-typed `<Part>Id` key + `ParentId` back-reference
    // unmapped — EF model validation aborts at boot (exit 134).  The owned nav
    // is a public property here (entity.ts emits `public <Part> <Name> { get;
    // private set; }`, not a private backing list), so map it directly — no
    // `Ignore` + `"_<name>"` backing-field indirection.
    return [
      `${indent}${builderVar}.OwnsOne<${c.partName}>(x => x.${upperFirst(c.name)}, ${childVar} => {`,
      `${inner}${childVar}.ToTable(${renderTableArgs(partTable, options)});`,
      `${inner}${childVar}.WithOwner().HasForeignKey("ParentId");`,
      `${inner}${childVar}.Property("ParentId").HasColumnName("${fkColumn}");`,
      `${inner}${childVar}.HasKey(x => x.Id);`,
      `${inner}${childVar}.Property(x => x.Id).HasConversion(v => v.Value, v => new ${c.partName}Id(v)).HasColumnName("id");`,
      ...partFieldLines,
      // Recurse into this part's OWN nested containments, configured against
      // THIS child builder so EF nests the owned graph (Order → Shipment → …).
      ...(part?.contains ?? []).flatMap((nc) =>
        containmentConfigLines(nc, agg, options, childVar, inner, depth + 1, voLookup),
      ),
      `${indent}});`,
      // The owned reference is OPTIONAL: a single containment starts unset
      // (`public <Part> <Name> { get; private set; } = default!;`) and is filled
      // by an operation, so the aggregate can be created — and loaded — before
      // the dependent row exists.  Without this, EF treats the non-nullable CLR
      // nav as a required dependent, INNER-JOINs `shipments`, and throws
      // `InvalidCastException` reading the NULL `id` of an absent row.
      // `IsRequired(false)` makes EF LEFT-JOIN and null the nav when absent.
      `${indent}${builderVar}.Navigation(x => x.${upperFirst(c.name)}).IsRequired(false);`,
    ];
  }
  return [
    `${indent}// Ignore the public read-accessor and tell EF to map the`,
    `${indent}// private backing field instead.`,
    `${indent}${builderVar}.Ignore(x => x.${upperFirst(c.name)});`,
    `${indent}${builderVar}.OwnsMany<${c.partName}>("_${c.name}", ${childVar} => {`,
    // Containment part tables inherit the aggregate's dataSource
    // schema + prefix — both halves of the parent / part live in
    // the same physical store.
    `${inner}${childVar}.ToTable(${renderTableArgs(partTable, options)});`,
    `${inner}${childVar}.WithOwner().HasForeignKey("ParentId");`,
    // The owner FK column is the migration's `<direct-parent>_id` (tableForPart
    // in migrations-builder), not EF's default `ParentId` — map the shadow
    // property's column so the child INSERT/SELECT lines up with the DDL.
    `${inner}${childVar}.Property("ParentId").HasColumnName("${fkColumn}");`,
    `${inner}${childVar}.HasKey(x => x.Id);`,
    `${inner}${childVar}.Property(x => x.Id).HasConversion(v => v.Value, v => new ${c.partName}Id(v)).HasColumnName("id");`,
    ...partFieldLines,
    // Recurse: this part's OWN nested containments, configured against THIS
    // child builder so EF nests the owned graph (Order → Shipment → Label).
    ...(part?.contains ?? []).flatMap((nc) =>
      containmentConfigLines(nc, agg, options, childVar, inner, depth + 1, voLookup),
    ),
    `${indent}});`,
  ];
}

/** Compose the argument list for an EF Core `.ToTable(...)` call.
 *  Pure — does not touch the IR; takes the local table name (caller
 *  already plural-cased it) and the optional `schema` / `tablePrefix`
 *  from a resolved dataSource binding.  Output forms:
 *
 *    no options       → `"orders"`
 *    schema only      → `"orders", "tenant_a"`
 *    tablePrefix only → `"tenant_a_orders"`
 *    both             → `"tenant_a_orders", "shared"`
 *
 *  Byte-identical with the legacy single-arg ToTable when no
 *  options are supplied. */
function renderTableArgs(
  baseTable: string,
  options: { schema?: string; tablePrefix?: string },
): string {
  const tableName = options.tablePrefix ? `${options.tablePrefix}${baseTable}` : baseTable;
  if (options.schema) {
    return `"${tableName}", "${options.schema}"`;
  }
  return `"${tableName}"`;
}
