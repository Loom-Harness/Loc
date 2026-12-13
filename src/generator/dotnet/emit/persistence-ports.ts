import { bodyIsolation, handlerScope, inboxClaimSql } from "../../../ir/plan/index.js";
import { FROZEN_SYSTEM_TABLES } from "../../../ir/plan/system-tables.js";
import type { BoundedContextIR } from "../../../ir/types/loom-ir.js";
import { answersEntryResults } from "../../../ir/util/entry-result.js";
import { ROLE_ROOT } from "../layout.js";

// ---------------------------------------------------------------------------
// EF Core adapters for the domain persistence ports.
//
// The orchestration/application handlers (workflow command, saga reactors,
// projection fold) depend on the domain-termed ports declared in
// `Domain.Common` (IUnitOfWork / IWorkflowEventStore<TRow> / ISagaStateStore<TRow>
// / IReadModelStore<TRow>) instead of the concrete EF `AppDbContext`.  These
// adapters delegate 1:1 to the SAME scoped `AppDbContext`, so:
//   - the unit-of-work transaction still wraps the repositories' `SaveAsync`
//     (they share the scoped context) — identical atomicity + isolation;
//   - `Set<TRow>()` resolves the SAME DbSet as the named property, so load /
//     max-version / append / flush are byte-equivalent;
//   - the saga-state / read-model `FindAsync` returns the EF change-TRACKED
//     entity, so a subsequent `state.Prop = …; SaveChangesAsync()` persists
//     exactly as the pre-port `_db.<Set>.FirstOrDefaultAsync(...)` did.
//
// EF-only — the Dapper persistence path is validator-gated away from
// workflows / sagas / projections, so these ports have no Dapper adapter.
// ---------------------------------------------------------------------------

/** True when the deployable's routed handlers need the unit of work: every
 *  command handler, hand-written or with a body, runs in one transaction
 *  (`bodyIsolation`), and a handler answering an expected failure
 *  rolls one back. */
export function handlersUseUnitOfWork(ctx: BoundedContextIR): boolean {
  return (
    (ctx.commandHandlers ?? []).some(
      (h) => bodyIsolation(handlerScope(h, "command")).holdsTransaction,
    ) || answersEntryResults(ctx)
  );
}

/** The single Infrastructure.Persistence file carrying every EF port adapter. */
export function renderPersistencePortAdapters(ns: string): string {
  return `// Auto-generated.  EF Core adapters for the domain persistence ports.
using System;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using System.Linq.Expressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;

namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;

/// <summary>EF adapter for <see cref="IUnitOfWork"/>.  Opens the transaction on
/// the scoped <c>AppDbContext</c> the repositories share, so a repository
/// <c>SaveAsync</c> inside the transaction commits atomically — identical to the
/// pre-port <c>_db.Database.BeginTransactionAsync(...)</c>.</summary>
public sealed class EfUnitOfWork : IUnitOfWork
{
    private readonly AppDbContext _db;
    public EfUnitOfWork(AppDbContext db) => _db = db;

    // A transaction already open on this scope (a workflow step block, a
    // transactional workflow) is joined through a savepoint: the handle's commit
    // releases it and its rollback undoes the joiner's part only, the owner
    // commits, and the events its saves raise go out with the owner's commit.
    private async Task<EfDomainTransaction?> JoinAsync(CancellationToken cancellationToken)
    {
        var open = _db.Database.CurrentTransaction;
        if (open is null) return null;
        DomainEventDeferral.MarkJoined();
        var savepoint = "sp_" + Guid.NewGuid().ToString("N");
        await open.CreateSavepointAsync(savepoint, cancellationToken);
        return new EfDomainTransaction(null, _db, savepoint);
    }

    public async Task<IDomainTransaction> BeginTransactionAsync(CancellationToken cancellationToken = default)
        => await JoinAsync(cancellationToken) ?? new EfDomainTransaction(await _db.Database.BeginTransactionAsync(cancellationToken), _db);

    public async Task<IDomainTransaction> BeginTransactionAsync(IsolationLevel isolationLevel, CancellationToken cancellationToken = default)
        => await JoinAsync(cancellationToken) ?? new EfDomainTransaction(await _db.Database.BeginTransactionAsync(isolationLevel, cancellationToken), _db);

    public Task RunInTransactionAsync(Func<Task> body, CancellationToken cancellationToken = default)
        => RunAsync(null, body, cancellationToken);

    public Task RunInTransactionAsync(IsolationLevel isolationLevel, Func<Task> body, CancellationToken cancellationToken = default)
        => RunAsync(isolationLevel, body, cancellationToken);

    private async Task RunAsync(IsolationLevel? isolationLevel, Func<Task> body, CancellationToken cancellationToken)
    {
        if (_db.Database.CurrentTransaction is not null)
        {
            await body();
            return;
        }
        using var deferral = DomainEventDeferral.Begin();
        await using (var tx = isolationLevel is { } level
            ? await _db.Database.BeginTransactionAsync(level, cancellationToken)
            : await _db.Database.BeginTransactionAsync(cancellationToken))
        {
            try
            {
                await body();
                await tx.CommitAsync(cancellationToken);
            }
            catch
            {
                // The rollback leaves the failed body's entities tracked in the
                // scoped context, where a later save in the same scope would
                // write them.
                _db.Session!.ClearTrackers();
                throw;
            }
        }
        await deferral.FlushAsync(cancellationToken);
    }
}

/// <summary>Wraps an EF <see cref="IDbContextTransaction"/> as an <see cref="IDomainTransaction"/>.</summary>
public sealed class EfDomainTransaction : IDomainTransaction
{
    private readonly IDbContextTransaction? _tx;
    private readonly AppDbContext _db;
    private readonly string? _savepoint;
    /// <summary>A null transaction with a savepoint is a joined handle: the owner of
    /// the open transaction commits and rolls back, this handle only releases or
    /// rolls back to its savepoint.</summary>
    public EfDomainTransaction(IDbContextTransaction? tx, AppDbContext db, string? savepoint = null)
    {
        _tx = tx;
        _db = db;
        _savepoint = savepoint;
    }
    public Task CommitAsync(CancellationToken cancellationToken = default)
        => _savepoint is null
            ? _tx?.CommitAsync(cancellationToken) ?? Task.CompletedTask
            : _db.Database.CurrentTransaction!.ReleaseSavepointAsync(_savepoint, cancellationToken);
    public Task RollbackAsync(CancellationToken cancellationToken = default)
        => _savepoint is null
            ? _tx?.RollbackAsync(cancellationToken) ?? Task.CompletedTask
            : _db.Database.CurrentTransaction!.RollbackToSavepointAsync(_savepoint, cancellationToken);
    public ValueTask DisposeAsync() => _tx?.DisposeAsync() ?? ValueTask.CompletedTask;

    /// <summary>The dispatcher stages the outbox rows on the shared change
    /// tracker; one SaveChangesAsync writes them inside this transaction.</summary>
    public async Task<IReadOnlyList<IDomainEvent>> CaptureDurableAsync(
        IDomainEventDispatcher dispatcher,
        IReadOnlyList<IDomainEvent> events,
        CancellationToken cancellationToken = default)
    {
        var rest = await dispatcher.RecordDurableAsync(events, null, cancellationToken);
        await _db.SaveChangesAsync(cancellationToken);
        return rest;
    }
}

/// <summary>EF adapter for <see cref="IWorkflowEventStore{TRow}"/> — 1:1 over the
/// scoped <c>AppDbContext</c>; <c>Set&lt;TRow&gt;()</c> resolves the shared per-context
/// <c>Events</c> DbSet.  Every read scopes to <c>streamType</c> as well as
/// <c>streamId</c> — the shared <c>&lt;ctx&gt;_events</c> log holds every stream in the
/// context, so a stream_type filter is the correctness guard.</summary>
public sealed class EfWorkflowEventStore<TRow> : IWorkflowEventStore<TRow> where TRow : class, IWorkflowEventRow
{
    private readonly AppDbContext _db;
    public EfWorkflowEventStore(AppDbContext db) => _db = db;

    public Task<List<TRow>> LoadStreamAsync(string streamType, string streamId, CancellationToken cancellationToken = default)
        => _db.Session!.For<TRow>().Set<TRow>().Where(e => e.StreamType == streamType && e.StreamId == streamId).OrderBy(e => e.Version).ToListAsync(cancellationToken);

    public async Task<int> MaxVersionAsync(string streamType, string streamId, CancellationToken cancellationToken = default)
        => await _db.Session!.For<TRow>().Set<TRow>().Where(e => e.StreamType == streamType && e.StreamId == streamId).Select(e => (int?)e.Version).MaxAsync(cancellationToken) ?? 0;

    public void Append(TRow row) => _db.Session!.For<TRow>().Set<TRow>().Add(row);
    public Task SaveChangesAsync(CancellationToken cancellationToken = default) => _db.SaveChangesAsync(cancellationToken);
}

/// <summary>EF adapter for <see cref="ISagaStateStore{TRow}"/> — <c>FindAsync</c>
/// returns the change-TRACKED entity so a later mutation + <c>SaveChangesAsync</c>
/// persists unchanged.</summary>
public sealed class EfSagaStateStore<TRow> : ISagaStateStore<TRow> where TRow : class
{
    private readonly AppDbContext _db;
    public EfSagaStateStore(AppDbContext db) => _db = db;

    public Task<TRow?> FindAsync(Expression<Func<TRow, bool>> predicate, CancellationToken cancellationToken = default)
        => _db.Session!.For<TRow>().Set<TRow>().FirstOrDefaultAsync(predicate, cancellationToken);
    public void Add(TRow row) => _db.Session!.For<TRow>().Set<TRow>().Add(row);
    public Task SaveChangesAsync(CancellationToken cancellationToken = default) => _db.SaveChangesAsync(cancellationToken);
}

/// <summary>EF adapter for <see cref="IReadModelStore{TRow}"/> — same
/// TRACKED-load + upsert + flush as <see cref="EfSagaStateStore{TRow}"/>.</summary>
public sealed class EfReadModelStore<TRow> : IReadModelStore<TRow> where TRow : class
{
    private readonly AppDbContext _db;
    public EfReadModelStore(AppDbContext db) => _db = db;

    public Task<TRow?> FindAsync(Expression<Func<TRow, bool>> predicate, CancellationToken cancellationToken = default)
        => _db.Session!.For<TRow>().Set<TRow>().FirstOrDefaultAsync(predicate, cancellationToken);
    public void Add(TRow row) => _db.Session!.For<TRow>().Set<TRow>().Add(row);
    public Task SaveChangesAsync(CancellationToken cancellationToken = default) => _db.SaveChangesAsync(cancellationToken);

    // The claim runs first, so a skipped event leaves nothing tracked for a
    // later SaveChanges on the same scope to write.
    public async Task FoldOnceAsync(string consumer, string? eventId, Func<Task> fold, CancellationToken cancellationToken = default)
    {
        if (eventId is null)
        {
            await fold();
            await _db.SaveChangesAsync(cancellationToken);
            return;
        }
        await using var tx = _db.Database.CurrentTransaction is null
            ? await _db.Database.BeginTransactionAsync(cancellationToken)
            : null;
        try
        {
            var claimed = await _db.Database.ExecuteSqlInterpolatedAsync(
                $"${inboxClaimSql("{consumer}", "{eventId}", false, FROZEN_SYSTEM_TABLES)}",
                cancellationToken);
            if (claimed == 0) return;
            await fold();
            await _db.SaveChangesAsync(cancellationToken);
            if (tx is not null) await tx.CommitAsync(cancellationToken);
        }
        catch when (tx is not null)
        {
            // A rolled-back fold's row stays tracked otherwise, and the next
            // handler of the same delivery would save it.
            _db.Session!.ClearTrackers();
            throw;
        }
    }
}
`;
}
