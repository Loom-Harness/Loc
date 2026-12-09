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
    private readonly IOrderRepository _repo;
    public GetOrderByIdHandler(IOrderRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<OrderResponse?> Handle(GetOrderByIdQuery query, CancellationToken cancellationToken)
    {
        var found = await _repo.GetByIdAsync(query.Id, cancellationToken);
        return found is null ? null : new OrderResponse(found.Id.Value, found.CustomerId, found.Status, found.PlacedAt.ToUniversalTime().ToString("yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fff'Z'", System.Globalization.CultureInfo.InvariantCulture).Replace(".000Z", "Z"), found.RowVersion, found.Lines.Select(__e => new OrderLineResponse(__e.Id.Value, __e.ProductId.Value, __e.Quantity)).ToList());
    }
}
