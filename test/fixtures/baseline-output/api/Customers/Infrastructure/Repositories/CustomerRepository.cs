// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Api.Customers.Domain.Customers;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Customers.Infrastructure;
using Api.Platform.Persistence;

namespace Api.Customers.Infrastructure.Repositories;

public sealed class CustomerRepository : ICustomerRepository
{
    private readonly CustomersDbContext _db;
    private readonly IDomainEventDispatcher _events;
    private readonly ILogger<CustomerRepository> _log;

    public CustomerRepository(CustomersDbContext db, IDomainEventDispatcher events, ILogger<CustomerRepository> log)
    {
        _db = db;
        _events = events;
        _log = log;
    }

    public async Task<Customer?> GetByIdAsync(CustomerId id, CancellationToken cancellationToken = default)
    {
        var tracker = _db.Customers.Local.Any(x => x.Id == id) ? _db.Fork() : _db;
        var found = await tracker.Customers.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id} found={Found}", "aggregate_loaded", "Customer", id.Value, found != null);
        return found;
    }

    public async Task<IReadOnlyList<Customer>> FindManyByIdsAsync(IReadOnlyList<CustomerId> ids, CancellationToken cancellationToken = default)
    {
        if (ids.Count == 0) return Array.Empty<Customer>();
        return await _db.Customers.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken);
    }

    public Task SaveAsync(Customer customer, CancellationToken cancellationToken = default)
        => SaveAsync(customer, null, cancellationToken);

    public async Task SaveAsync(Customer customer, int? expectedVersion, CancellationToken cancellationToken = default)
    {
        var tracker = _db.TrackerOf(customer);
        var entry = tracker.Entry(customer);
        if (entry.State == EntityState.Detached)
        {
            _db.Customers.Add(customer);
        }
        if (entry.State != EntityState.Added && entry.State != EntityState.Detached)
        {
            var versionProperty = entry.Property(x => x.RowVersion);
            if (expectedVersion.HasValue) versionProperty.OriginalValue = expectedVersion.Value;
            versionProperty.CurrentValue = versionProperty.OriginalValue + 1;
        }
        var pendingEvents = customer.PullEvents();
        var deferredEvents = await _events.RecordDurableAsync(pendingEvents, null, cancellationToken);
        await _db.SaveChangesWithAsync(tracker, cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} id={Id}", "repository_save", "Customer", customer.Id.Value);
        foreach (var ev in deferredEvents)
        {
            _log.LogInformation("{Event} event_type={EventType} aggregate={Aggregate} id={Id}", "event_dispatched", ev.GetType().Name, "Customer", customer.Id.Value);
            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);
        }
    }

    public async Task DeleteAsync(Customer customer, CancellationToken cancellationToken = default)
    {
        var tracker = _db.TrackerOf(customer);
        tracker.Customers.Remove(customer);
        await _db.SaveChangesWithAsync(tracker, cancellationToken);
    }
    public async Task<Paged<Customer>> AllAsync(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default)
    {
        var offset = (page - 1) * pageSize;
        var sortColumn = sort switch { "username" => "Username", "email" => "Email", "age" => "Age", _ => "Id" };
        var total = await _db.Customers.CountAsync(cancellationToken);
        var totalPages = pageSize > 0 ? (int)System.Math.Ceiling((double)total / pageSize) : 0;
        var ordered = dir == "desc" ? (sort switch { "username" => dir == "desc" ? _db.Customers.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Username, "C")).ThenBy(e => e.Id) : _db.Customers.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Username, "C")).ThenBy(e => e.Id), "email" => dir == "desc" ? _db.Customers.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Email, "C")).ThenBy(e => e.Id) : _db.Customers.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Email, "C")).ThenBy(e => e.Id), _ => _db.Customers.OrderByDescending(e => EF.Property<object>(e, sortColumn)).ThenBy(e => e.Id) }) : (sort switch { "username" => dir == "desc" ? _db.Customers.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Username, "C")).ThenBy(e => e.Id) : _db.Customers.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Username, "C")).ThenBy(e => e.Id), "email" => dir == "desc" ? _db.Customers.OrderByDescending(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Email, "C")).ThenBy(e => e.Id) : _db.Customers.OrderBy(e => global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, e.Email, "C")).ThenBy(e => e.Id), _ => _db.Customers.OrderBy(e => EF.Property<object>(e, sortColumn)).ThenBy(e => e.Id) });
        var items = await ordered.Skip(offset).Take(pageSize).ToListAsync(cancellationToken);
        _log.LogDebug("{Event} aggregate={Aggregate} find={Find} rows={Rows}", "find_executed", "Customer", "all", items.Count);
        return new Paged<Customer>(items, page, pageSize, total, totalPages);
    }
}
