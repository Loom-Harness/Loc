// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;
using Api.Orders.Domain.Orders;

namespace Api.Orders.Application.Orders.Queries;

public sealed class ListOrdersByCustomerHandler : IQueryHandler<ListOrdersByCustomerQuery, List<Order>>
{
    private readonly IOrderRepository _orders;
    public ListOrdersByCustomerHandler(IOrderRepository orders)
    {
        _orders = orders;
    }

    public async ValueTask<List<Order>> Handle(ListOrdersByCustomerQuery command, CancellationToken cancellationToken)
    {
        var r = await _orders.RunFindAllByOrdersByCustomerAsync(command.CustomerId, cancellationToken: cancellationToken);
        return r.ToList();
    }
}
