// Auto-generated.
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
namespace Api.Platform.Persistence;

/// <summary>The runtime context types of the deployable, in registration order.</summary>
public sealed class SessionContextTypes(IReadOnlyList<Type> types)
{
    public IReadOnlyList<Type> Types { get; } = types;
}

/// <summary>One request's (or one background scope's) storage: the connection every
/// runtime context runs on, and the transaction they all share while one is open.</summary>
public sealed class StorageSession : IDisposable, IAsyncDisposable
{
    private readonly IServiceProvider _services;
    private readonly SessionContextTypes _types;
    private readonly List<SessionDbContext> _enlisted = new();

    public StorageSession(IConfiguration configuration, IServiceProvider services, SessionContextTypes types)
    {
        Connection = new NpgsqlConnection(configuration.GetConnectionString("Default"));
        _services = services;
        _types = types;
    }

    public NpgsqlConnection Connection { get; }

    /// <summary>The transaction every enlisted context runs in, while one is open.</summary>
    public DbTransaction? Transaction { get; private set; }

    /// <summary>True while <see cref="SaveAllAsync"/> runs: a context's save is its own.</summary>
    public bool Saving { get; private set; }

    internal void Enlist(SessionDbContext db)
    {
        _enlisted.Add(db);
        if (Transaction is not null) db.Database.UseTransaction(Transaction);
    }

    internal void Started(DbContext? source, DbTransaction transaction)
    {
        Transaction = transaction;
        foreach (var db in _enlisted)
            if (!ReferenceEquals(db, source) && db.Database.CurrentTransaction is null)
                db.Database.UseTransaction(transaction);
    }

    internal void Ended(DbContext? source)
    {
        Transaction = null;
        foreach (var db in _enlisted)
            if (!ReferenceEquals(db, source) && db.Database.CurrentTransaction is not null)
                db.Database.UseTransaction(null);
    }

    /// <summary>The runtime context whose model maps <typeparamref name="T"/>.</summary>
    public DbContext For<T>() where T : class
    {
        foreach (var db in _enlisted)
            if (db.Model.FindEntityType(typeof(T)) is not null) return db;
        foreach (var type in _types.Types)
        {
            var db = (DbContext)_services.GetRequiredService(type);
            if (db.Model.FindEntityType(typeof(T)) is not null) return db;
        }
        throw new InvalidOperationException($"No runtime context maps {typeof(T).Name}.");
    }

    /// <summary>Drops every enlisted context's tracked entities (after a rollback).</summary>
    public void ClearTrackers()
    {
        foreach (var db in _enlisted) db.ChangeTracker.Clear();
    }

    /// <summary>Drops every enlisted context's uncommitted changes (a failed reactor's).</summary>
    public void DetachPending()
    {
        foreach (var db in _enlisted)
            foreach (var entry in db.ChangeTracker.Entries().Where(e => e.State != EntityState.Unchanged).ToList())
                entry.State = EntityState.Detached;
    }

    /// <summary>Saves every enlisted context's changes as one transaction.</summary>
    public async Task<int> SaveAllAsync(CancellationToken cancellationToken)
    {
        Saving = true;
        try
        {
            var dirty = _enlisted.Where(d => d.ChangeTracker.HasChanges()).ToList();
            if (dirty.Count == 0) return 0;
            if (dirty.Count == 1 || Transaction is not null)
            {
                var saved = 0;
                foreach (var db in dirty) saved += await db.SaveChangesAsync(cancellationToken);
                return saved;
            }
            await using var tx = await dirty[0].Database.BeginTransactionAsync(cancellationToken);
            var total = 0;
            foreach (var db in dirty) total += await db.SaveChangesAsync(cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return total;
        }
        finally
        {
            Saving = false;
        }
    }

    public void Dispose() => Connection.Dispose();

    public ValueTask DisposeAsync() => Connection.DisposeAsync();
}

/// <summary>A runtime context on the storage session.  A context built outside one
/// (a fork) saves only itself.</summary>
public abstract class SessionDbContext : DbContext
{
    protected SessionDbContext(DbContextOptions options, StorageSession? session) : base(options)
    {
        Session = session;
        session?.Enlist(this);
    }

    public StorageSession? Session { get; }

    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
        => Session is null || Session.Saving
            ? base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken)
            : Session.SaveAllAsync(cancellationToken);
}

/// <summary>Joins every enlisted context to a transaction one of them begins, and
/// releases them when it ends.</summary>
public sealed class SessionTransactionInterceptor : DbTransactionInterceptor
{
    public override DbTransaction TransactionStarted(DbConnection connection, TransactionEndEventData eventData, DbTransaction result)
    {
        (eventData.Context as SessionDbContext)?.Session?.Started(eventData.Context, result);
        return result;
    }

    public override ValueTask<DbTransaction> TransactionStartedAsync(DbConnection connection, TransactionEndEventData eventData, DbTransaction result, CancellationToken cancellationToken = default)
    {
        (eventData.Context as SessionDbContext)?.Session?.Started(eventData.Context, result);
        return ValueTask.FromResult(result);
    }

    public override void TransactionCommitted(DbTransaction transaction, TransactionEndEventData eventData)
        => (eventData.Context as SessionDbContext)?.Session?.Ended(eventData.Context);

    public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
    {
        (eventData.Context as SessionDbContext)?.Session?.Ended(eventData.Context);
        return Task.CompletedTask;
    }

    public override void TransactionRolledBack(DbTransaction transaction, TransactionEndEventData eventData)
        => (eventData.Context as SessionDbContext)?.Session?.Ended(eventData.Context);

    public override Task TransactionRolledBackAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
    {
        (eventData.Context as SessionDbContext)?.Session?.Ended(eventData.Context);
        return Task.CompletedTask;
    }
}