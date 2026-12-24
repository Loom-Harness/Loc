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

public sealed class GetOrderByIdHandler : IQueryHandler<GetOrderByIdQuery, OrderResponse?>
{
    private readonly IOrderRepository _orders;
    public GetOrderByIdHandler(IOrderRepository orders)
    {
        _orders = orders;
    }

    public async ValueTask<OrderResponse?> Handle(GetOrderByIdQuery query, CancellationToken cancellationToken)
    {
        var found = await _orders.GetByIdAsync(query.Id, cancellationToken);
        return found is null ? null : new OrderResponse(found.Id.Value, found.CustomerId, found.Status, found.PlacedAt.ToUniversalTime().ToString("yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fff'Z'", System.Globalization.CultureInfo.InvariantCulture).Replace(".000Z", "Z"), found.RowVersion, found.Lines.Select(item => new OrderLineResponse(item.Id.Value, item.ProductId.Value, item.Quantity)).ToList());
    }
}
