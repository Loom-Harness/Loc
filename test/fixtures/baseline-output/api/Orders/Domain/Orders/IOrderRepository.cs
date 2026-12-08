// Auto-generated.
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Domain.Orders;

public interface IOrderRepository
{
    Task<Order?> GetByIdAsync(OrderId id, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<Order>> FindManyByIdsAsync(IReadOnlyList<OrderId> ids, CancellationToken cancellationToken = default);
    Task SaveAsync(Order aggregate, CancellationToken cancellationToken = default);
    Task SaveAsync(Order aggregate, int? expectedVersion, CancellationToken cancellationToken = default);
    Task DeleteAsync(Order aggregate, CancellationToken cancellationToken = default);
    Task<Paged<Order>> All(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<Order>> RunFindAllByOrdersByCustomerAsync(string customerId, (int? offset, int? limit)? page = null, FilterBypass bypass = default, CancellationToken cancellationToken = default);
}
