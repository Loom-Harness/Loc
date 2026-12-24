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
    Task SaveAsync(Order order, CancellationToken cancellationToken = default);
    Task SaveAsync(Order order, int? expectedVersion, CancellationToken cancellationToken = default);
    Task DeleteAsync(Order order, CancellationToken cancellationToken = default);
    Task<Paged<Order>> AllAsync(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<Order>> FindByCustomerAsync(string customerId, (int? offset, int? limit)? page = null, FilterBypass bypass = default, CancellationToken cancellationToken = default);
}
