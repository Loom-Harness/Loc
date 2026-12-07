// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;
using Mediator;
using Api.Kernel;
using Api.Orders.Domain.Events;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;
using Api.Orders.Domain.Orders;

namespace Api.Orders.Application.Workflows;

public sealed class PlaceOrderHandler : ICommandHandler<PlaceOrderCommand, Unit>
{
    private readonly IOrderRepository _orders;
    private readonly ILogger<PlaceOrderHandler> _log;
    public PlaceOrderHandler(IOrderRepository orders, ILogger<PlaceOrderHandler> log)
    {
        _orders = orders; _log = log;
    }

    public async ValueTask<Unit> Handle(PlaceOrderCommand command, CancellationToken cancellationToken)
    {
        _log.LogInformation("{Event} workflow={Workflow}", "workflow_started", "placeOrder");
        if (!(command.Quantity > 0)) throw new DomainException("Quantity must be positive", DomainErrorKind.Precondition, "Orders.placeOrder.rule.quantityMustBePositive", "/quantity", new System.Collections.Generic.Dictionary<string, object?> { ["quantity"] = command.Quantity });
        var order = Order.Create(customerId: command.CustomerId, status: OrderStatus.Draft, placedAt: DateTime.UtcNow);
        order.AddLine(command.ProductId, command.Quantity);
        await _orders.SaveAsync(order, cancellationToken);
        _log.LogInformation("{Event} workflow={Workflow}", "workflow_completed", "placeOrder");
        return Unit.Value;
    }
}
