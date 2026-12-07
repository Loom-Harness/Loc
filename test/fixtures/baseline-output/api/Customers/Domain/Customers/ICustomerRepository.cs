// Auto-generated.
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Customers.Domain.Customers;

public interface ICustomerRepository
{
    Task<Customer?> GetByIdAsync(CustomerId id, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<Customer>> FindManyByIdsAsync(IReadOnlyList<CustomerId> ids, CancellationToken cancellationToken = default);
    Task SaveAsync(Customer aggregate, CancellationToken cancellationToken = default);
    Task SaveAsync(Customer aggregate, int? expectedVersion, CancellationToken cancellationToken = default);
    Task DeleteAsync(Customer aggregate, CancellationToken cancellationToken = default);
    Task<Paged<Customer>> All(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default);
}
