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

public sealed class AllHandler : IQueryHandler<AllQuery, Paged<ProductResponse>>
{
    private readonly IProductRepository _products;
    public AllHandler(IProductRepository products)
    {
        _products = products;
    }

    public async ValueTask<Paged<ProductResponse>> Handle(AllQuery query, CancellationToken cancellationToken)
    {
        var page = await _products.AllAsync(query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
        return new Paged<ProductResponse>(page.Items.Select(d => new ProductResponse(d.Id.Value, d.Sku, new MoneyResponse(global::System.Math.Round(d.Price.Amount, 4, global::System.MidpointRounding.ToEven).ToString("F4", System.Globalization.CultureInfo.InvariantCulture), d.Price.Currency), d.RowVersion, d.Display)).ToList(), page.Page, page.PageSize, page.Total, page.TotalPages);
    }
}
