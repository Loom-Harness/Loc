// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Api.Products.Domain.Products;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Products.Domain.ValueObjects;
using Api.Products.Infrastructure;
using Api.Platform.Persistence;

namespace Api.Products.Infrastructure.Repositories;

public sealed class ProductRepository : IProductRepository
{
    private readonly ProductsDbContext _db;
    private readonly IDomainEventDispatcher _events;
    private readonly ILogger<ProductRepository> _log;

    public ProductRepository(ProductsDbContext db, IDomainEventDispatcher events, ILogger<ProductRepository> log)
    {
        _db = db;
        _events = events;
        _log = log;
    }

    public async Task<Product?> GetByIdAsync(ProductId id, CancellationToken cancellationToken = default)
    {
        var __db = _db.Products.Local.Any(x => x.Id == id) ? _db.Fork() : _db;
        var found = await __db.Products.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id} found={Found}", "aggregate_loaded", "Product", id.Value, found != null);
        return found;
    }

    public async Task<IReadOnlyList<Product>> FindManyByIdsAsync(IReadOnlyList<ProductId> ids, CancellationToken cancellationToken = default)
    {
        if (ids.Count == 0) return Array.Empty<Product>();
        return await _db.Products.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken);
    }

    public Task SaveAsync(Product aggregate, CancellationToken cancellationToken = default)
        => SaveAsync(aggregate, null, cancellationToken);

    public async Task SaveAsync(Product aggregate, int? expectedVersion, CancellationToken cancellationToken = default)
    {
        var __db = _db.TrackerOf(aggregate);
        var entry = __db.Entry(aggregate);
        if (entry.State == EntityState.Detached)
        {
            _db.Products.Add(aggregate);
        }
        if (entry.State != EntityState.Added && entry.State != EntityState.Detached)
        {
            var __version = entry.Property(x => x.RowVersion);
            var __expected = expectedVersion;
            if (__expected.HasValue) __version.OriginalValue = __expected.Value;
            __version.CurrentValue = __version.OriginalValue + 1;
        }
        var __pending = aggregate.PullEvents();
        var __deferred = await _events.RecordDurableAsync(__pending, null, cancellationToken);
        await _db.SaveChangesWithAsync(__db, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id}", "repository_save", "Product", aggregate.Id.Value);
        foreach (var ev in __deferred)
        {
            _log.LogInformation("{Event} event_type={EventType} aggregate={Aggregate} id={Id}", "event_dispatched", ev.GetType().Name, "Product", aggregate.Id.Value);
            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);
        }
    }

    public async Task DeleteAsync(Product aggregate, CancellationToken cancellationToken = default)
    {
        var __db = _db.TrackerOf(aggregate);
        __db.Products.Remove(aggregate);
        await _db.SaveChangesWithAsync(__db, cancellationToken);
    }
    public async Task<Paged<Product>> All(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default)
    {
        var offset = (page - 1) * pageSize;
        var sortColumn = sort switch { "sku" => "Sku", _ => "Id" };
        var total = await _db.Products.CountAsync(cancellationToken);
        var totalPages = pageSize > 0 ? (int)System.Math.Ceiling((double)total / pageSize) : 0;
        var ordered = dir == "desc" ? (sort switch { "sku" => dir == "desc" ? _db.Products.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Sku, "C")).ThenBy(e => e.Id) : _db.Products.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Sku, "C")).ThenBy(e => e.Id), _ => _db.Products.OrderByDescending(e => EF.Property<object>(e, sortColumn)).ThenBy(e => e.Id) }) : (sort switch { "sku" => dir == "desc" ? _db.Products.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Sku, "C")).ThenBy(e => e.Id) : _db.Products.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Sku, "C")).ThenBy(e => e.Id), _ => _db.Products.OrderBy(e => EF.Property<object>(e, sortColumn)).ThenBy(e => e.Id) });
        var items = await ordered.Skip(offset).Take(pageSize).ToListAsync(cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} find={Find} rows={Rows}", "find_executed", "Product", "all", items.Count);
        return new Paged<Product>(items, page, pageSize, total, totalPages);
    }
}
