// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Orders.Domain.Orders;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;
using Api.Orders.Application.Orders.Responses;
using Api.Kernel;

namespace Api.Orders.Application.Orders.Queries;

public sealed class AllHandler : IQueryHandler<AllQuery, Paged<OrderResponse>>
{
    private readonly IOrderRepository _repo;
    public AllHandler(IOrderRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<Paged<OrderResponse>> Handle(AllQuery query, CancellationToken cancellationToken)
    {
        var domain = await _repo.All(query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
        return new Paged<OrderResponse>(domain.Items.Select(d => new OrderResponse(d.Id.Value, d.CustomerId, d.Status, d.PlacedAt.ToUniversalTime().ToString("yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fff'Z'", System.Globalization.CultureInfo.InvariantCulture).Replace(".000Z", "Z"), d.RowVersion, d.Lines.Select(__e => new OrderLineResponse(__e.Id.Value, __e.ProductId.Value, __e.Quantity)).ToList())).ToList(), domain.Page, domain.PageSize, domain.Total, domain.TotalPages);
    }
}
