// Auto-generated.
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Products.Domain.Products;

public interface IProductRepository
{
    Task<Product?> GetByIdAsync(ProductId id, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<Product>> FindManyByIdsAsync(IReadOnlyList<ProductId> ids, CancellationToken cancellationToken = default);
    Task SaveAsync(Product aggregate, CancellationToken cancellationToken = default);
    Task SaveAsync(Product aggregate, int? expectedVersion, CancellationToken cancellationToken = default);
    Task DeleteAsync(Product aggregate, CancellationToken cancellationToken = default);
    Task<Paged<Product>> All(int page, int pageSize, string sort, string dir, CancellationToken cancellationToken = default);
}
