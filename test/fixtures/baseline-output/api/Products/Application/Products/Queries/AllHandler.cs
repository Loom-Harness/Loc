// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Products.Domain.Products;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Products.Domain.ValueObjects;
using Api.Products.Application.Products.Responses;
using Api.Kernel;

namespace Api.Products.Application.Products.Queries;

public sealed class AllHandler : IQueryHandler<AllQuery, Paged<ProductResponse>>
{
    private readonly IProductRepository _repo;
    public AllHandler(IProductRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<Paged<ProductResponse>> Handle(AllQuery query, CancellationToken cancellationToken)
    {
        var domain = await _repo.All(query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
        return new Paged<ProductResponse>(domain.Items.Select(d => new ProductResponse(d.Id.Value, d.Sku, new MoneyResponse(double.Parse(d.Price.Amount.ToString(System.Globalization.CultureInfo.InvariantCulture), System.Globalization.CultureInfo.InvariantCulture), d.Price.Currency), d.RowVersion, d.Display)).ToList(), domain.Page, domain.PageSize, domain.Total, domain.TotalPages);
    }
}
