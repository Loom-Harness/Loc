// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Api.Orders.Domain.Criteria;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Ardalis.Specification.EntityFrameworkCore;
using Api.Orders.Domain.Orders;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;
using Api.Orders.Infrastructure;
using Api.Platform.Persistence;

namespace Api.Orders.Infrastructure.Repositories;

public sealed class OrderRepository : IOrderRepository
{
    private readonly OrdersDbContext _db;
    private readonly IDomainEventDispatcher _events;
    private readonly ILogger<OrderRepository> _log;

    public OrderRepository(OrdersDbContext db, IDomainEventDispatcher events, ILogger<OrderRepository> log)
    {
        _db = db;
        _events = events;
        _log = log;
    }

    public async Task<Order?> GetByIdAsync(OrderId id, CancellationToken cancellationToken = default)
    {
        var __db = _db.Orders.Local.Any(x => x.Id == id) ? _db.Fork() : _db;
        var found = await __db.Orders.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id} found={Found}", "aggregate_loaded", "Order", id.Value, found != null);
        return found;
    }

    public async Task<IReadOnlyList<Order>> FindManyByIdsAsync(IReadOnlyList<OrderId> ids, CancellationToken cancellationToken = default)
    {
        if (ids.Count == 0) return Array.Empty<Order>();
        return await _db.Orders.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken);
    }

    public Task SaveAsync(Order aggregate, CancellationToken cancellationToken = default)
        => SaveAsync(aggregate, null, cancellationToken);

    public async Task SaveAsync(Order aggregate, int? expectedVersion, CancellationToken cancellationToken = default)
    {
        var __db = _db.TrackerOf(aggregate);
        var entry = __db.Entry(aggregate);
        if (entry.State == EntityState.Detached)
        {
            _db.Orders.Add(aggregate);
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
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id}", "repository_save", "Order", aggregate.Id.Value);
        foreach (var ev in __deferred)
        {
            _log.LogInformation("{Event} event_type={EventType} aggregate={Aggregate} id={Id}", "event_dispatched", ev.GetType().Name, "Order", aggregate.Id.Value);
            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);
        }
    }

    public async Task DeleteAsync(Order aggregate, CancellationToken cancellationToken = default)
    {
        var __db = _db.TrackerOf(aggregate);
        __db.Orders.Remove(aggregate);
        await _db.SaveChangesWithAsync(__db, cancellationToken);
    }
    public async Task<Paged<Order>> All(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default)
    {
        var offset = (page - 1) * pageSize;
        var sortColumn = sort switch { "customerId" => "CustomerId", "status" => "Status", "placedAt" => "PlacedAt", _ => "Id" };
        var total = await _db.Orders.CountAsync(cancellationToken);
        var totalPages = pageSize > 0 ? (int)System.Math.Ceiling((double)total / pageSize) : 0;
        var ordered = dir == "desc" ? (sort switch { "customerId" => dir == "desc" ? _db.Orders.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.CustomerId, "C")).ThenBy(e => e.Id) : _db.Orders.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.CustomerId, "C")).ThenBy(e => e.Id), "status" => dir == "desc" ? _db.Orders.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Status, "C")).ThenBy(e => e.Id) : _db.Orders.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Status, "C")).ThenBy(e => e.Id), _ => _db.Orders.OrderByDescending(e => EF.Property<object>(e, sortColumn)).ThenBy(e => e.Id) }) : (sort switch { "customerId" => dir == "desc" ? _db.Orders.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.CustomerId, "C")).ThenBy(e => e.Id) : _db.Orders.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.CustomerId, "C")).ThenBy(e => e.Id), "status" => dir == "desc" ? _db.Orders.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Status, "C")).ThenBy(e => e.Id) : _db.Orders.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Status, "C")).ThenBy(e => e.Id), _ => _db.Orders.OrderBy(e => EF.Property<object>(e, sortColumn)).ThenBy(e => e.Id) });
        var items = await ordered.Skip(offset).Take(pageSize).ToListAsync(cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} find={Find} rows={Rows}", "find_executed", "Order", "all", items.Count);
        return new Paged<Order>(items, page, pageSize, total, totalPages);
    }
    public async Task<IReadOnlyList<Order>> RunFindAllByOrdersByCustomerAsync(string customerId, (int? offset, int? limit)? page = null, FilterBypass bypass = default, CancellationToken cancellationToken = default)
    {
        var __q = _db.Orders.AsQueryable();
        if (bypass.All) __q = __q.IgnoreQueryFilters();
        var result = await __q.WithSpecification(new FindAllByOrdersByCustomerSpec(customerId)).ApplyPaging(page).ToListAsync(cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} find={Find} rows={Rows}", "find_executed", "Order", "RunFindAllByOrdersByCustomer", result.Count);
        return result;
    }
}
