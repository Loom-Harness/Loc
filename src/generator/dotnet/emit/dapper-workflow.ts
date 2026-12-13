// ---------------------------------------------------------------------------
// Dapper (raw Npgsql) workflow / saga / outbox / event-store adapters
// (M-T6.9 — draining the last `persistence: dapper` gate).
//
// The default EF path weaves the concrete `AppDbContext` through the workflow
// surface: the saga handlers inject EF-tracked `ISagaStateStore<>` /
// `IWorkflowEventStore<>` / `IReadModelStore<>` (PersistencePorts.cs, EF), the
// outbox relay is an EF-querying BackgroundService, and the saga / event /
// outbox tables are EF-migration-owned.  A Dapper deployable emits none of
// that.  This module supplies the raw-Npgsql equivalents behind the dapper
// branch, so the SAME persistence-neutral orchestration handlers (which depend
// only on the `Domain.Common` port interfaces) run unchanged:
//
//   - closed-generic Dapper `ISagaStateStore<<Wf>State>` / `IReadModelStore<
//     <Proj>Row>` implementations (load-all + in-memory predicate + upsert),
//   - a per-context `IWorkflowEventStore<<Ctx>EventRecord>` over `<ctx>_events`,
//   - a `DapperUnitOfWork` (the ambient Npgsql transaction the repositories
//     enlist in — dapper-session.ts),
//   - an Npgsql-querying outbox dispatcher + relay BackgroundService,
//   - (the saga / projection / outbox tables come from the shared migration chain),
//
// while keeping the EF output byte-identical when `persistence: efcore`
// (everything here is gated on the dapper branch in index.ts / program.ts).
// ---------------------------------------------------------------------------

import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
import { eventLogTable, inboxClaimSql, stateRowWorkflows } from "../../../ir/plan/index.js";
import { FROZEN_SYSTEM_TABLES } from "../../../ir/plan/system-tables.js";
import type { ValueObjectScope } from "../../../ir/plan/value-object-columns.js";
import {
  isMaterializedProjection,
  isSingletonProjection,
  type ProjectionIR,
  type TypeIR,
  type WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { OUTBOX_PENDING_PREDICATE, OUTBOX_PURGE_BATCH } from "../../../util/channels.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { OUTBOX_RELAY } from "../../_channels/delivery-policy.js";
import { DOMAIN_NAMES, DOTNET_RUNTIME } from "../../_symbols/plan.js";
import { csSqlType } from "../codec-spelling.js";
import { ROLE_ROOT } from "../layout.js";
import {
  projectionRowClass,
  projectionRowTable,
  renderProjectionRowEntity,
} from "../projection-state-emit.js";
import {
  renderWorkflowStateEntity,
  workflowStateClass,
  workflowStateTable,
} from "../workflow-state-emit.js";
import { type DapperColumn, fieldColumns, sqlIdent, stateInits } from "./dapper.js";
import {
  DAPPER_BEGIN_TX,
  DAPPER_COMMIT_TX,
  dapperAmbientTxClassFq,
  dapperJoinedTxClassFq,
  dapperOpenConn,
} from "./dapper-session.js";
import { eventRecordClass, renderEventRecordPoco } from "./event-store.js";
import {
  DOTNET_RELAY_HALT_ON_BROKER_DOWN,
  outboxDeadLetteredLog,
  outboxExecuteLoop,
  outboxOriginFrame,
  outboxPayloadExpr,
  outboxRetentionMembers,
} from "./outbox.js";

/** A projection that persists a KEYED read-model row (the IReadModelStore /
 *  DbSchema-table users) — materialized + keyed.  Query-time / singleton
 *  projections carry no stored row table in v1. */
function projectionNeedsRowStore(proj: ProjectionIR): boolean {
  return isMaterializedProjection(proj) && !isSingletonProjection(proj);
}

/** The Dapper saga-state store class name for a workflow. */
function sagaStoreClass(wf: WorkflowIR): string {
  return `Dapper${workflowStateClass(wf)}Store`;
}

/** The Dapper read-model store class name for a projection. */
function readModelStoreClass(proj: ProjectionIR): string {
  return `Dapper${projectionRowClass(proj)}Store`;
}

/** The Dapper per-context event-store class name. */
function eventStoreClass(ctxName: string): string {
  return `Dapper${eventRecordClass(ctxName)}Store`;
}

/** The saga-state columns for a workflow, in declaration order (correlation
 *  field first as the PK).  The
 *  column shape mirrors `fieldColumns` (the aggregate repositories' mapper) so
 *  the DDL types + JSON casts match the rest of the Dapper output exactly. */
export function dapperWorkflowStateColumns(wf: WorkflowIR, vos: ValueObjectScope): DapperColumn[] {
  return stateColumns(wf, vos);
}

function stateColumns(wf: WorkflowIR, vos: ValueObjectScope, accBase = "s"): DapperColumn[] {
  return (wf.stateFields ?? []).flatMap((f) => fieldColumns(f, vos, accBase));
}

/** The read-model columns for a projection.
 *  Non-key columns are NULLABLE (a fold upserts only the fields an
 *  event carries — projectionTableShape). */
export function dapperProjectionColumns(proj: ProjectionIR, vos: ValueObjectScope): DapperColumn[] {
  return projectionColumns(proj, vos);
}

/** The read-model columns for a projection.  Non-key columns are NULLABLE (a
 *  fold upserts only the fields an event carries — projectionTableShape).  A
 *  non-key field is lowered AS IF optional so the whole `DapperColumn` is
 *  consistently nullable — nullable DDL, a nullable `rowCs` (else the Row DTO's
 *  non-null reference-type field trips CS8618), and a null-safe `save`/`hydrate`
 *  — matching the nullable `<Proj>Row` POCO the fold upserts. */
function projectionColumns(
  proj: ProjectionIR,
  vos: ValueObjectScope,
  accBase = "s",
): DapperColumn[] {
  const corr = proj.correlationField;
  const cols = proj.stateFields.flatMap((f) => {
    if (f.name === corr) return fieldColumns(f, vos, accBase);
    const optionalType: TypeIR =
      f.type.kind === "optional" ? f.type : { kind: "optional", inner: f.type };
    return fieldColumns({ ...f, type: optionalType }, vos, accBase);
  });
  // A tenant-scoped fold (`fold-tenancy.ts`): the event's tenant, part of the
  // key.
  for (const m of foldTenancyFor(proj)?.metadata ?? []) {
    const prop = DOMAIN_NAMES.csharp.prop(m.field);
    cols.push({
      col: m.column,
      sql: csSqlType("string"),
      nullable: false,
      rowCs: "string",
      cast: "",
      save: `${accBase}.${prop}`,
      stateProp: prop,
      hydrate: `r.${m.column}`,
    });
  }
  return cols;
}

/** The key columns of a projection's read-model row: `(tenant_id, <key>)` for a
 *  tenant-scoped fold, the correlation column otherwise. */
function dapperProjectionKeyColumns(proj: ProjectionIR): string[] {
  const tenancy = foldTenancyFor(proj);
  return [
    ...(tenancy?.metadata ?? []).map((m) => m.column),
    snake(proj.correlationField as string),
  ];
}

/** The store's nested row class (`DOTNET_RUNTIME.rowClass`). */
const ROW = DOTNET_RUNTIME.rowClass;

/** A private row DTO + a row-mapper builder producing the closed row/POCO type
 *  from a Dapper-read row.  Shared by the store's `FindAsync` and the
 *  instances controller's Dapper read. */
function rowClassAndMap(pocoClass: string, cols: DapperColumn[]): string[] {
  const rowProps = cols.map(
    (c) => `        public ${c.rowCs} ${c.col} { get; set; }${c.nullable ? "" : " = default!;"}`,
  );
  const inits = stateInits(cols, "            ");
  return [
    `    private sealed class ${ROW}`,
    "    {",
    ...rowProps,
    "    }",
    "",
    `    private static ${pocoClass} ${DOTNET_RUNTIME.rowMapper}(${ROW} r) => new()`,
    "    {",
    ...inits,
    "    };",
  ];
}

/** The SELECT column list + INSERT-upsert SQL fragments shared by the store. */
function selectList(cols: DapperColumn[]): string {
  return cols.map((c) => sqlIdent(c.col)).join(", ");
}

/** A closed-generic Dapper store implementing `ISagaStateStore<TRow>` /
 *  `IReadModelStore<TRow>` — load-all + in-memory predicate + buffered upsert.
 *  `FindAsync` materialises every row and applies the compiled predicate
 *  (correctness over scale — v1, the raw-SQL mirror of the document-shape
 *  in-memory find); `Add` / a found row are both buffered and upserted on
 *  `SaveChangesAsync`. */
function renderRowStore(
  storeClass: string,
  iface: string,
  pocoClass: string,
  table: string,
  pkCols: readonly string[],
  cols: DapperColumn[],
  ns: string,
): string[] {
  const nonPk = cols.filter((c) => !pkCols.includes(c.col));
  const conflict = pkCols.map(sqlIdent).join(", ");
  const insertCols = cols.map((c) => sqlIdent(c.col)).join(", ");
  const insertVals = cols.map((c) => `@${c.col}${c.cast}`).join(", ");
  const setClause = nonPk.map((c) => `${sqlIdent(c.col)} = excluded.${sqlIdent(c.col)}`).join(", ");
  const bind = cols.map((c) => `${c.col} = ${c.save}`).join(", ");
  const upsert =
    setClause.length > 0
      ? `INSERT INTO ${table} (${insertCols}) VALUES (${insertVals}) ON CONFLICT (${conflict}) DO UPDATE SET ${setClause}`
      : `INSERT INTO ${table} (${insertCols}) VALUES (${insertVals}) ON CONFLICT (${conflict}) DO NOTHING`;
  return [
    `public sealed class ${storeClass} : ${iface}<${pocoClass}>`,
    "{",
    "    private readonly NpgsqlDataSource _db;",
    `    private readonly List<${pocoClass}> _pending = new();`,
    `    public ${storeClass}(NpgsqlDataSource db) => _db = db;`,
    "",
    `    public async Task<${pocoClass}?> FindAsync(Expression<Func<${pocoClass}, bool>> predicate, CancellationToken cancellationToken = default)`,
    "    {",
    `        ${dapperOpenConn(ns)}`,
    `        var rows = await conn.QueryAsync<${ROW}>(new CommandDefinition("SELECT ${selectList(cols)} FROM ${table}", cancellationToken: cancellationToken));`,
    `        var match = rows.Select(${DOTNET_RUNTIME.rowMapper}).AsQueryable().FirstOrDefault(predicate);`,
    "        if (match is not null) _pending.Add(match);",
    "        return match;",
    "    }",
    "",
    `    public void Add(${pocoClass} row) => _pending.Add(row);`,
    "",
    "    public async Task SaveChangesAsync(CancellationToken cancellationToken = default)",
    "    {",
    "        if (_pending.Count == 0) return;",
    `        ${dapperOpenConn(ns)}`,
    "        foreach (var s in _pending)",
    `            await conn.ExecuteAsync(new CommandDefinition("${upsert}", new { ${bind} }, cancellationToken: cancellationToken));`,
    "        _pending.Clear();",
    "    }",
    "",
    ...(iface === "IReadModelStore" ? foldOnce(upsert, bind, ns) : []),
    ...rowClassAndMap(pocoClass, cols),
    "}",
  ];
}

/** `IReadModelStore.FoldOnceAsync`: the fold only buffers into `_pending`, so
 *  it runs first; the inbox claim and the row upserts then share one
 *  transaction, and an event already claimed drops the buffer unwritten. */
function foldOnce(upsert: string, bind: string, ns: string): string[] {
  const claim = inboxClaimSql("@consumer", "@eventId", false, FROZEN_SYSTEM_TABLES);
  return [
    "    public async Task FoldOnceAsync(string consumer, string? eventId, Func<Task> fold, CancellationToken cancellationToken = default)",
    "    {",
    "        await fold();",
    "        if (eventId is null)",
    "        {",
    "            await SaveChangesAsync(cancellationToken);",
    "            return;",
    "        }",
    `        ${dapperOpenConn(ns)}`,
    `        ${DAPPER_BEGIN_TX}`,
    `        var claimed = await conn.ExecuteAsync(new CommandDefinition("${claim}", new { consumer, eventId }, __tx, cancellationToken: cancellationToken));`,
    "        if (claimed == 0)",
    "        {",
    "            _pending.Clear();",
    "            return;",
    "        }",
    "        foreach (var s in _pending)",
    `            await conn.ExecuteAsync(new CommandDefinition("${upsert}", new { ${bind} }, __tx, cancellationToken: cancellationToken));`,
    "        _pending.Clear();",
    `        ${DAPPER_COMMIT_TX}`,
    "    }",
    "",
  ];
}

/** A per-context Dapper `IWorkflowEventStore<<Ctx>EventRecord>` over the shared
 *  `<ctx>_events` log — the raw-Npgsql mirror of `EfWorkflowEventStore`. */
function renderEventStore(ns: string, ctxName: string): string[] {
  const cls = eventStoreClass(ctxName);
  const rec = `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events.${eventRecordClass(ctxName)}`;
  const table = eventLogTable(ctxName);
  return [
    `public sealed class ${cls} : IWorkflowEventStore<${rec}>`,
    "{",
    "    private readonly NpgsqlDataSource _db;",
    `    private readonly List<${rec}> _pending = new();`,
    `    public ${cls}(NpgsqlDataSource db) => _db = db;`,
    "",
    `    public async Task<List<${rec}>> LoadStreamAsync(string streamType, string streamId, CancellationToken cancellationToken = default)`,
    "    {",
    `        ${dapperOpenConn(ns)}`,
    `        var rows = await conn.QueryAsync<${rec}>(new CommandDefinition(`,
    `            "SELECT seq AS Seq, stream_type AS StreamType, stream_id AS StreamId, version AS Version, type AS Type, data AS Data, occurred_at AS OccurredAt FROM ${table} WHERE stream_type = @streamType AND stream_id = @streamId ORDER BY version",`,
    "            new { streamType, streamId }, cancellationToken: cancellationToken));",
    "        return rows.ToList();",
    "    }",
    "",
    "    public async Task<int> MaxVersionAsync(string streamType, string streamId, CancellationToken cancellationToken = default)",
    "    {",
    `        ${dapperOpenConn(ns)}`,
    "        return await conn.ExecuteScalarAsync<int?>(new CommandDefinition(",
    `            "SELECT MAX(version) FROM ${table} WHERE stream_type = @streamType AND stream_id = @streamId",`,
    "            new { streamType, streamId }, cancellationToken: cancellationToken)) ?? 0;",
    "    }",
    "",
    `    public void Append(${rec} row) => _pending.Add(row);`,
    "",
    "    public async Task SaveChangesAsync(CancellationToken cancellationToken = default)",
    "    {",
    "        if (_pending.Count == 0) return;",
    `        ${dapperOpenConn(ns)}`,
    "        foreach (var r in _pending)",
    "            await conn.ExecuteAsync(new CommandDefinition(",
    `                "INSERT INTO ${table} (stream_type, stream_id, version, type, data, occurred_at) VALUES (@StreamType, @StreamId, @Version, @Type, @Data::jsonb, @OccurredAt)",`,
    "                r, cancellationToken: cancellationToken));",
    "        _pending.Clear();",
    "    }",
    "}",
  ];
}

/** The single `Infrastructure/Persistence/DapperPersistencePorts.cs` carrying
 *  every Dapper port adapter for the deployable's workflow / projection surface. */
function renderDapperPersistencePorts(
  ns: string,
  workflows: readonly WorkflowIR[],
  projections: readonly ProjectionIR[],
  eventLogContextNames: readonly string[],
  vos: ValueObjectScope,
): string {
  const blocks: string[] = [];
  // Unit of work — the ambient Npgsql transaction every Dapper repository and
  // port adapter enlists in while it is open (dapper-session.ts), so a
  // `transactional` workflow commits or rolls back as ONE unit.  Delegating,
  // not `async`: the ambient registration must happen in the caller's flow.
  const ambientTx = dapperAmbientTxClassFq(ns);
  blocks.push(
    [
      "public sealed class DapperUnitOfWork : IUnitOfWork",
      "{",
      "    private readonly NpgsqlDataSource _db;",
      "    public DapperUnitOfWork(NpgsqlDataSource db) => _db = db;",
      "",
      "    // A transaction already open on this flow (a workflow step block, a",
      "    // `transactional` workflow) is joined through a savepoint: the handle's commit",
      "    // releases it and its rollback undoes the joiner's part only, the owner",
      "    // commits, and the events its saves raise go out with the owner's commit.",
      "    private static Task<IDomainTransaction>? Join(CancellationToken cancellationToken)",
      "    {",
      `        var open = ${ambientTx}.Current;`,
      "        if (open is null) return null;",
      "        DomainEventDeferral.MarkJoined();",
      `        return ${dapperJoinedTxClassFq(ns)}.JoinAsync(open, cancellationToken);`,
      "    }",
      "",
      "    public Task<IDomainTransaction> BeginTransactionAsync(CancellationToken cancellationToken = default)",
      `        => Join(cancellationToken) ?? ${ambientTx}.BeginAsync(_db, null, cancellationToken);`,
      "",
      "    public Task<IDomainTransaction> BeginTransactionAsync(System.Data.IsolationLevel isolationLevel, CancellationToken cancellationToken = default)",
      `        => Join(cancellationToken) ?? ${ambientTx}.BeginAsync(_db, isolationLevel, cancellationToken);`,
      "",
      "    public Task RunInTransactionAsync(Func<Task> body, CancellationToken cancellationToken = default)",
      "        => RunAsync(null, body, cancellationToken);",
      "",
      "    public Task RunInTransactionAsync(System.Data.IsolationLevel isolationLevel, Func<Task> body, CancellationToken cancellationToken = default)",
      "        => RunAsync(isolationLevel, body, cancellationToken);",
      "",
      "    private async Task RunAsync(System.Data.IsolationLevel? isolationLevel, Func<Task> body, CancellationToken cancellationToken)",
      "    {",
      `        if (${ambientTx}.Current is not null)`,
      "        {",
      "            await body();",
      "            return;",
      "        }",
      "        using var deferral = DomainEventDeferral.Begin();",
      "        await using (var tx = isolationLevel is { } level",
      "            ? await BeginTransactionAsync(level, cancellationToken)",
      "            : await BeginTransactionAsync(cancellationToken))",
      "        {",
      "            await body();",
      "            await tx.CommitAsync(cancellationToken);",
      "        }",
      "        await deferral.FlushAsync(cancellationToken);",
      "    }",
      "}",
    ].join("\n"),
  );
  for (const wf of stateRowWorkflows(workflows)) {
    const cls = sagaStoreClass(wf);
    const poco = workflowStateClass(wf);
    blocks.push(
      renderRowStore(
        cls,
        "ISagaStateStore",
        `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows.${poco}`,
        workflowStateTable(wf),
        [snake(wf.correlationField as string)],
        stateColumns(wf, vos),
        ns,
      ).join("\n"),
    );
  }
  for (const proj of projections) {
    if (!projectionNeedsRowStore(proj)) continue;
    const cls = readModelStoreClass(proj);
    const poco = projectionRowClass(proj);
    blocks.push(
      renderRowStore(
        cls,
        "IReadModelStore",
        `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Projections.${poco}`,
        projectionRowTable(proj),
        dapperProjectionKeyColumns(proj),
        projectionColumns(proj, vos),
        ns,
      ).join("\n"),
    );
  }
  for (const ctxName of eventLogContextNames) {
    blocks.push(renderEventStore(ns, ctxName).join("\n"));
  }
  return (
    lines(
      "// Auto-generated.  Dapper (raw Npgsql) adapters for the domain persistence",
      "// ports (the raw-SQL siblings of PersistencePorts.cs's EF adapters).",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      "using System.Linq.Expressions;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      "using Dapper;",
      "using Npgsql;",
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      "",
      blocks.join("\n\n"),
    ) + "\n"
  );
}

/** Emit the persistence-neutral row POCOs of ONE context on the dapper branch
 *  (workflow-state, projection-row, event-record — reused verbatim from the EF
 *  emitters, minus their `IEntityTypeConfiguration`): they name the context's
 *  types, so they live with it. */
export function emitDapperWorkflowRows(
  ns: string,
  workflows: readonly WorkflowIR[],
  projections: readonly ProjectionIR[],
  eventLogContextNames: readonly string[],
  out: Map<string, string>,
): void {
  for (const ctxName of eventLogContextNames) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Events/${eventRecordClass(ctxName)}.cs`,
      renderEventRecordPoco(ns, ctxName),
    );
  }
  for (const wf of stateRowWorkflows(workflows)) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Workflows/${workflowStateClass(wf)}.cs`,
      renderWorkflowStateEntity(wf, ns),
    );
  }
  for (const proj of projections) {
    if (!projectionNeedsRowStore(proj)) continue;
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Projections/${projectionRowClass(proj)}.cs`,
      renderProjectionRowEntity(proj, ns),
    );
  }
}

/** Emit the deployable's Dapper port adapters (one closed adapter per
 *  workflow / projection / event-log context, plus the unit of work).  The EF-
 *  only configs / AppDbContext are NOT emitted. */
export function emitDapperWorkflowPorts(
  ns: string,
  workflows: readonly WorkflowIR[],
  projections: readonly ProjectionIR[],
  eventLogContextNames: readonly string[],
  vos: ValueObjectScope,
  out: Map<string, string>,
  /** A routed handler answers an expected failure, so it needs the unit of
   *  work the ports file provides even with no workflow or projection. */
  entryResults = false,
): void {
  if (workflows.length > 0 || projections.length > 0 || entryResults) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/DapperPersistencePorts.cs`,
      renderDapperPersistencePorts(ns, workflows, projections, eventLogContextNames, vos),
    );
  }
}

/** The DI registration lines binding the Dapper port adapters — closed
 *  bindings (one per workflow / projection / event-log context), unlike the EF
 *  path's open generics. */
export function dapperPortRegistrations(
  ns: string,
  workflows: readonly WorkflowIR[],
  projections: readonly ProjectionIR[],
  eventLogContextNames: readonly string[],
): string[] {
  const regs: string[] = [
    `builder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.DapperUnitOfWork>();`,
  ];
  for (const wf of stateRowWorkflows(workflows)) {
    const poco = `${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows.${workflowStateClass(wf)}`;
    regs.push(
      `builder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Common.ISagaStateStore<${poco}>, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.${sagaStoreClass(wf)}>();`,
    );
  }
  for (const proj of projections) {
    if (!projectionNeedsRowStore(proj)) continue;
    const poco = `${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Projections.${projectionRowClass(proj)}`;
    regs.push(
      `builder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Common.IReadModelStore<${poco}>, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.${readModelStoreClass(proj)}>();`,
    );
  }
  for (const ctxName of eventLogContextNames) {
    const rec = `${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events.${eventRecordClass(ctxName)}`;
    regs.push(
      `builder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Common.IWorkflowEventStore<${rec}>, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.${eventStoreClass(ctxName)}>();`,
    );
  }
  return regs;
}

// ---------------------------------------------------------------------------
// Outbox — the Dapper dispatcher + relay (the raw-Npgsql siblings of
// emit/outbox.ts's `renderOutboxDispatcher` / `renderOutboxRelay`).
// `OutboxDelivery` (the AsyncLocal id carrier) is persistence-neutral and
// reused from emit/outbox.ts unchanged; the `OutboxMessage` EF POCO is NOT
// emitted (the Dapper path reads/writes _outbox with raw SQL).
// ---------------------------------------------------------------------------

/** The outbox-recording dispatcher (Dapper): durable events INSERT into
 *  _outbox (the relay delivers); everything else delegates to the
 *  in-process Mediator dispatcher. */
export function renderDapperOutboxDispatcher(
  ns: string,
  durableTypes: readonly string[],
  inner = "InProcessDomainEventDispatcher",
  /** The deployable carries auth: the row records the EVENT ORIGIN (D1). */
  carriesOrigin = false,
): string {
  const set = durableTypes.map((t) => `"${t}"`).join(", ");
  const payload = outboxPayloadExpr(ns, carriesOrigin);
  return `// Auto-generated.
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Dapper;
using Npgsql;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;

namespace ${ns}.${ROLE_ROOT.Infrastructure}.Events;

/// <summary>Records durable events (channels with retention: log | work) in
/// the ${RUNTIME_TABLES.outbox} table instead of dispatching inline; the
/// OutboxRelayService delivers them at-least-once.  Ephemeral events
/// delegate to the inner dispatcher unchanged.  Raw-Npgsql sibling of the
/// EF OutboxDomainEventDispatcher (persistence: dapper).</summary>
public sealed class OutboxDomainEventDispatcher : IDomainEventDispatcher
{
    private static readonly HashSet<string> DurableEventTypes = new() { ${set} };
    private readonly NpgsqlDataSource _db;
    private readonly ${inner} _inner;

    public OutboxDomainEventDispatcher(NpgsqlDataSource db, ${inner} inner)
    {
        _db = db;
        _inner = inner;
    }

    public async Task DispatchAsync(IDomainEvent ev, CancellationToken cancellationToken = default)
    {
        var type = ev.GetType().Name;
        if (DurableEventTypes.Contains(type))
        {
            await using var conn = await _db.OpenConnectionAsync(cancellationToken);
            await conn.ExecuteAsync(new CommandDefinition(
                "INSERT INTO ${RUNTIME_TABLES.outbox} (type, payload) VALUES (@type, @payload::jsonb)",
                new { type, payload = ${payload} }, cancellationToken: cancellationToken));
            return; // the relay delivers
        }
        await _inner.DispatchAsync(ev, cancellationToken);
    }

    /// <summary>Transactional capture (design §1): INSERTs the durable events'
    /// outbox rows on the caller's OPEN write transaction, so they commit
    /// atomically with the aggregate rows instead of on a second, separately
    /// pooled connection.  Returns the ephemeral remainder for post-commit
    /// dispatch.  A null transaction (no enclosing write tx — relay re-entry,
    /// timer emits) falls back to a dedicated connection.</summary>
    public async Task<IReadOnlyList<IDomainEvent>> RecordDurableAsync(
        IReadOnlyList<IDomainEvent> events,
        System.Data.Common.DbTransaction? transaction = null,
        CancellationToken cancellationToken = default)
    {
        var deferred = new List<IDomainEvent>();
        var durable = new List<IDomainEvent>();
        foreach (var ev in events)
        {
            if (DurableEventTypes.Contains(ev.GetType().Name)) durable.Add(ev);
            else deferred.Add(ev);
        }
        if (durable.Count > 0)
        {
            if (transaction?.Connection is { } txConn)
            {
                foreach (var ev in durable)
                {
                    await txConn.ExecuteAsync(new CommandDefinition(
                        "INSERT INTO ${RUNTIME_TABLES.outbox} (type, payload) VALUES (@type, @payload::jsonb)",
                        new { type = ev.GetType().Name, payload = ${payload} },
                        transaction: transaction, cancellationToken: cancellationToken));
                }
            }
            else
            {
                await using var conn = await _db.OpenConnectionAsync(cancellationToken);
                foreach (var ev in durable)
                {
                    await conn.ExecuteAsync(new CommandDefinition(
                        "INSERT INTO ${RUNTIME_TABLES.outbox} (type, payload) VALUES (@type, @payload::jsonb)",
                        new { type = ev.GetType().Name, payload = ${payload} },
                        cancellationToken: cancellationToken));
                }
            }
        }
        return deferred;
    }
}
`;
}

/** The polling relay (Dapper): a BackgroundService draining undispatched
 *  outbox rows (ordered by occurred_at) through the in-process dispatcher;
 *  failures bump `attempts` and dead-letter (log only) after MaxAttempts.
 *
 *  `durableBroker` (design §5): drained rows whose channel
 *  is broker-bound publish via `ChannelRelayPublisher` (envelope id = row
 *  id) instead of redelivering locally.  `hasSubscriptions: false` is the
 *  workflow-less durable-broker producer — no in-process dispatcher exists,
 *  so unpublishable rows simply complete. */
export function renderDapperOutboxRelay(
  ns: string,
  durableTypes: readonly string[],
  opts: {
    durableBroker: boolean;
    hasSubscriptions: boolean;
    carriesOrigin?: boolean;
  } = {
    durableBroker: false,
    hasSubscriptions: true,
  },
): string {
  const originFrame = outboxOriginFrame(ns, opts.carriesOrigin ?? false, "row.payload");
  const arms = durableTypes
    .map((t) => `            "${t}" => (IDomainEvent?)JsonSerializer.Deserialize<${t}>(payload),`)
    .join("\n");
  const channelsUsing = opts.durableBroker
    ? `using ${ns}.${ROLE_ROOT.Infrastructure}.Channels;\n`
    : "";
  const transportsField = opts.durableBroker
    ? "\n    private readonly ChannelTransports _transports;"
    : "";
  const ctorParams = opts.durableBroker
    ? "IServiceScopeFactory scopes, NpgsqlDataSource db, ChannelTransports transports, ILogger<OutboxRelayService> log"
    : "IServiceScopeFactory scopes, NpgsqlDataSource db, ILogger<OutboxRelayService> log";
  const ctorAssign = opts.durableBroker ? "\n        _transports = transports;" : "";
  const innerResolve = opts.hasSubscriptions
    ? "\n            var inner = scope.ServiceProvider.GetRequiredService<InProcessDomainEventDispatcher>();\n            // The relay retries / dead-letters on a reactor throw — never isolate here.\n            inner.IsolateReactorFailures = false;"
    : "";
  const localDispatch = `// The row id rides on an AsyncLocal as the event id, so each
                // consumer's inbox claim no-ops on redelivery (D-CONSUMER-INBOX).
                OutboxDelivery.CurrentEventId = row.id.ToString();
                try
                {
                    if (ev is not null) await inner.DispatchAsync(ev, cancellationToken);
                }
                finally
                {
                    OutboxDelivery.CurrentEventId = null;
                }`;
  const dispatchBlock = opts.durableBroker
    ? opts.hasSubscriptions
      ? `// Design §5: a broker-bound durable row publishes on drain (the
                // envelope carries the row id — the consumer-side idempotency
                // key); the rest redeliver through the local dispatcher.
                if (ev is null || !await ChannelRelayPublisher.TryPublishAsync(_transports, ev, row.id.ToString(), _log))
                {
                    ${localDispatch.split("\n").join("\n    ")}
                }`
      : `// Design §5: broker-bound durable rows publish on drain (the
                // envelope carries the row id — the consumer-side idempotency
                // key).  A non-broker durable row has no subscriber in this
                // shape; either way the row completes.
                if (ev is not null)
                {
                    await ChannelRelayPublisher.TryPublishAsync(_transports, ev, row.id.ToString(), _log);
                }`
    : localDispatch;
  return `// Auto-generated.
using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Dapper;
using Npgsql;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;
${channelsUsing}
namespace ${ns}.${ROLE_ROOT.Infrastructure}.Events;

/// <summary>Drains the pending ${RUNTIME_TABLES.outbox} rows through the in-process
/// dispatcher (at-least-once — consumers must tolerate redelivery).  A row
/// that exhausts MaxAttempts is stamped dead_at (it leaves the poll) and logs
/// event_dead_lettered once; dispatched rows older than the retention window
/// are purged in bounded batches.  Raw-Npgsql
/// sibling of the EF OutboxRelayService (persistence: dapper).</summary>
public sealed class OutboxRelayService : BackgroundService
{
    private const int MaxAttempts = ${OUTBOX_RELAY.maxAttempts};
    private const int BatchSize = ${OUTBOX_RELAY.batchSize};
    private static readonly TimeSpan Interval = TimeSpan.FromMilliseconds(${OUTBOX_RELAY.intervalMs});
${outboxRetentionMembers(`            await using var conn = await _db.OpenConnectionAsync(cancellationToken);
            await conn.ExecuteAsync(new CommandDefinition(
                "DELETE FROM ${RUNTIME_TABLES.outbox} WHERE id IN (SELECT id FROM ${RUNTIME_TABLES.outbox} WHERE dispatched_at < @cutoff LIMIT ${OUTBOX_PURGE_BATCH})",
                new { cutoff }, cancellationToken: cancellationToken));`)}

    private readonly IServiceScopeFactory _scopes;
    private readonly NpgsqlDataSource _db;${transportsField}
    private readonly ILogger<OutboxRelayService> _log;

    public OutboxRelayService(${ctorParams})
    {
        _scopes = scopes;
        _db = db;${ctorAssign}
        _log = log;
    }

${outboxExecuteLoop()}

    private sealed class OutboxRow
    {
        public Guid id { get; set; }
        public string type { get; set; } = "";
        public string payload { get; set; } = "";
        public int attempts { get; set; }
    }

    private async Task DrainAsync(CancellationToken cancellationToken)
    {
        // The pass claims its batch: one transaction locks the rows it takes
        // and skips the ones another relay holds, so competing replicas never
        // publish the same row.  Reactors run on their own connections.
        await using var conn = await _db.OpenConnectionAsync(cancellationToken);
        await using var claim = await conn.BeginTransactionAsync(cancellationToken);
        var rows = (await conn.QueryAsync<OutboxRow>(new CommandDefinition(
            "SELECT id, type, payload, attempts FROM ${RUNTIME_TABLES.outbox} WHERE ${OUTBOX_PENDING_PREDICATE} ORDER BY occurred_at LIMIT @take ${OUTBOX_RELAY.claimLock}",
            new { take = BatchSize }, claim, cancellationToken: cancellationToken))).ToList();
        Exception? halted = null;
        foreach (var row in rows)
        {
            await using var scope = _scopes.CreateAsyncScope();${innerResolve}
            try
            {
                var ev = Deserialize(row.type, row.payload);${originFrame}
                ${dispatchBlock}
                await conn.ExecuteAsync(new CommandDefinition(
                    "UPDATE ${RUNTIME_TABLES.outbox} SET dispatched_at = now() WHERE id = @id",
                    new { id = row.id }, claim, cancellationToken: cancellationToken));
            }
            catch (OperationCanceledException)
            {
                throw;
            }${opts.durableBroker ? DOTNET_RELAY_HALT_ON_BROKER_DOWN : ""}
            catch (Exception ex)
            {
                var attempts = row.attempts + 1;
                var dead = attempts >= MaxAttempts;
                await conn.ExecuteAsync(new CommandDefinition(
                    "UPDATE ${RUNTIME_TABLES.outbox} SET attempts = @attempts, dead_at = CASE WHEN @dead THEN now() END WHERE id = @id",
                    new { attempts, dead, id = row.id }, claim, cancellationToken: cancellationToken));
                if (dead)
                {
                    ${outboxDeadLetteredLog({ id: "row.id", type: "row.type", attempts: "attempts" })}
                }
            }
        }
        await claim.CommitAsync(cancellationToken);
        if (halted is not null) throw halted;
    }

    private static IDomainEvent? Deserialize(string type, string payload) =>
        type switch
        {
${arms}
            _ => null,
        };
}
`;
}
