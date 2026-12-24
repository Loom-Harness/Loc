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

public sealed class AddLineHandler : ICommandHandler<AddLineCommand, Unit>
{
    private readonly IOrderRepository _orders;
    public AddLineHandler(IOrderRepository orders)
    {
        _orders = orders;
    }

    public async ValueTask<Unit> Handle(AddLineCommand command, CancellationToken cancellationToken)
    {
        var order = await _orders.GetByIdAsync(command.Id, cancellationToken)
            ?? throw new AggregateNotFoundException($"Order {command.Id} not found");
        order.AddLine(command.ProductId, command.Qty);
        await _orders.SaveAsync(order, RequestContext.Current?.ExpectedVersion, cancellationToken);
        return Unit.Value;
    }
}
