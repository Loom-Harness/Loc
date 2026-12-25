// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Orders.Domain.Orders;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Orders.Commands;

public sealed class DestroyOrderHandler : ICommandHandler<DestroyOrderCommand, Unit>
{
    private readonly IOrderRepository _orders;
    public DestroyOrderHandler(IOrderRepository orders)
    {
        _orders = orders;
    }

    public async ValueTask<Unit> Handle(DestroyOrderCommand command, CancellationToken cancellationToken)
    {
        var order = await _orders.GetByIdAsync(command.Id, cancellationToken)
            ?? throw new AggregateNotFoundException($"Order {command.Id} not found");
        if (RequestContext.Current?.ExpectedVersion is int expectedVersion && expectedVersion != order.RowVersion)
            throw new Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException($"Order {order.Id.Value} was modified by another request");
        await _orders.DeleteAsync(order, cancellationToken);
        return Unit.Value;
    }
}
