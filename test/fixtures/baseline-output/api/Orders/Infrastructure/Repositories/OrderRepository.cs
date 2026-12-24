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
        var tracker = _db.Orders.Local.Any(x => x.Id == id) ? _db.Fork() : _db;
        var found = await tracker.Orders.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id} found={Found}", "aggregate_loaded", "Order", id.Value, found != null);
        return found;
    }

    public async Task<IReadOnlyList<Order>> FindManyByIdsAsync(IReadOnlyList<OrderId> ids, CancellationToken cancellationToken = default)
    {
        if (ids.Count == 0) return Array.Empty<Order>();
        return await _db.Orders.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken);
    }

    public Task SaveAsync(Order order, CancellationToken cancellationToken = default)
        => SaveAsync(order, null, cancellationToken);

    public async Task SaveAsync(Order order, int? expectedVersion, CancellationToken cancellationToken = default)
    {
        var tracker = _db.TrackerOf(order);
        var entry = tracker.Entry(order);
        if (entry.State == EntityState.Detached)
        {
            _db.Orders.Add(order);
        }
        if (entry.State != EntityState.Added && entry.State != EntityState.Detached)
        {
            var versionProperty = entry.Property(x => x.RowVersion);
            if (expectedVersion.HasValue) versionProperty.OriginalValue = expectedVersion.Value;
            versionProperty.CurrentValue = versionProperty.OriginalValue + 1;
        }
        var pendingEvents = order.PullEvents();
        var deferredEvents = await _events.RecordDurableAsync(pendingEvents, null, cancellationToken);
        await _db.SaveChangesWithAsync(tracker, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id}", "repository_save", "Order", order.Id.Value);
        foreach (var ev in deferredEvents)
        {
            _log.LogInformation("{Event} event_type={EventType} aggregate={Aggregate} id={Id}", "event_dispatched", ev.GetType().Name, "Order", order.Id.Value);
            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);
        }
    }

    public async Task DeleteAsync(Order order, CancellationToken cancellationToken = default)
    {
        var tracker = _db.TrackerOf(order);
        tracker.Orders.Remove(order);
        await _db.SaveChangesWithAsync(tracker, cancellationToken);
    }
    public async Task<Paged<Order>> AllAsync(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default)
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
    public async Task<IReadOnlyList<Order>> FindByCustomerAsync(string customerId, (int? offset, int? limit)? page = null, FilterBypass bypass = default, CancellationToken cancellationToken = default)
    {
        var query = _db.Orders.AsQueryable();
        if (bypass.All) query = query.IgnoreQueryFilters();
        var result = await query.WithSpecification(new OrdersByCustomerSpec(customerId)).ApplyPaging(page).ToListAsync(cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} find={Find} rows={Rows}", "find_executed", "Order", "FindByCustomer", result.Count);
        return result;
    }
}
