// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Products.Domain.Products;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Products.Application.Products.Responses;

namespace Api.Products.Application.Products.Queries;

public sealed class GetProductByIdHandler : IQueryHandler<GetProductByIdQuery, ProductResponse?>
{
    private readonly IProductRepository _products;
    public GetProductByIdHandler(IProductRepository products)
    {
        _products = products;
    }

    public async ValueTask<ProductResponse?> Handle(GetProductByIdQuery query, CancellationToken cancellationToken)
    {
        var found = await _products.GetByIdAsync(query.Id, cancellationToken);
        return found is null ? null : new ProductResponse(found.Id.Value, found.Sku, new MoneyResponse(global::System.Math.Round(found.Price.Amount, 4, global::System.MidpointRounding.ToEven).ToString("F4", System.Globalization.CultureInfo.InvariantCulture), found.Price.Currency), found.RowVersion, found.Display);
    }
}
