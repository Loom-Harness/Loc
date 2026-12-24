// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Orders.Domain.Orders;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;
using Api.Orders.Application.Orders.Responses;

namespace Api.Orders.Application.Orders.Queries;

public sealed class AllHandler : IQueryHandler<AllQuery, Paged<OrderResponse>>
{
    private readonly IOrderRepository _orders;
    public AllHandler(IOrderRepository orders)
    {
        _orders = orders;
    }

    public async ValueTask<Paged<OrderResponse>> Handle(AllQuery query, CancellationToken cancellationToken)
    {
        var page = await _orders.AllAsync(query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
        return new Paged<OrderResponse>(page.Items.Select(d => new OrderResponse(d.Id.Value, d.CustomerId, d.Status, d.PlacedAt.ToUniversalTime().ToString("yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fff'Z'", System.Globalization.CultureInfo.InvariantCulture).Replace(".000Z", "Z"), d.RowVersion, d.Lines.Select(item => new OrderLineResponse(item.Id.Value, item.ProductId.Value, item.Quantity)).ToList())).ToList(), page.Page, page.PageSize, page.Total, page.TotalPages);
    }
}
