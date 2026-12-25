// Auto-generated.
using Microsoft.EntityFrameworkCore;
using Api.Platform.Persistence;
using Api.Customers.Domain.Customers;
namespace Api.Customers.Infrastructure;

public sealed class CustomersDbContext : SessionDbContext
{
    public CustomersDbContext(DbContextOptions<CustomersDbContext> options, StorageSession? session = null) : base(options, session) { }

    private List<CustomersDbContext>? _forks;

    /// <summary>A sibling context on this context's connection and transaction — the change
    /// tracker for a second handle on a row this context already tracks.</summary>
    public CustomersDbContext Fork()
    {
        var options = (DbContextOptions<CustomersDbContext>)global::Microsoft.EntityFrameworkCore.Infrastructure.AccessorExtensions
            .GetService<global::Microsoft.EntityFrameworkCore.Infrastructure.IDbContextOptions>(this);
        var fork = new CustomersDbContext(options);
        fork.Database.SetDbConnection(Database.GetDbConnection());
        if (Database.CurrentTransaction is { } transaction)
            fork.Database.UseTransaction(global::Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(transaction));
        (_forks ??= new()).Add(fork);
        return fork;
    }

    /// <summary>The context tracking <paramref name="entity"/>: the fork that loaded it, else this one.</summary>
    public CustomersDbContext TrackerOf(object entity)
    {
        if (_forks != null)
            foreach (var fork in _forks)
                if (fork.Entry(entity).State != EntityState.Detached) return fork;
        return this;
    }

    /// <summary>Saves <paramref name="tracker"/>'s changes (a fork, or this context) together
    /// with the rows staged on this context, as one transaction.</summary>
    public async Task SaveChangesWithAsync(CustomersDbContext tracker, CancellationToken cancellationToken)
    {
        if (ReferenceEquals(tracker, this))
        {
            await SaveChangesAsync(cancellationToken);
            return;
        }
        var ownTransaction = Database.CurrentTransaction == null ? await Database.BeginTransactionAsync(cancellationToken) : null;
        try
        {
            var transaction = global::Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(Database.CurrentTransaction!);
            var forkTransaction = tracker.Database.CurrentTransaction;
            if (forkTransaction == null || global::Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(forkTransaction) != transaction)
            {
                if (forkTransaction != null) tracker.Database.UseTransaction(null);
                tracker.Database.UseTransaction(transaction);
            }
            await tracker.SaveChangesAsync(cancellationToken);
            await SaveChangesAsync(cancellationToken);
            if (ownTransaction != null) await ownTransaction.CommitAsync(cancellationToken);
        }
        finally
        {
            if (ownTransaction != null)
            {
                tracker.Database.UseTransaction(null);
                await ownTransaction.DisposeAsync();
            }
        }
    }

    public override void Dispose()
    {
        if (_forks != null) foreach (var fork in _forks) fork.Dispose();
        base.Dispose();
    }

    public override async ValueTask DisposeAsync()
    {
        if (_forks != null) foreach (var fork in _forks) await fork.DisposeAsync();
        await base.DisposeAsync();
    }

    public DbSet<Customer> Customers => Set<Customer>();
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.ApplyConfiguration(new Configurations.CustomerConfiguration());
    }
}
