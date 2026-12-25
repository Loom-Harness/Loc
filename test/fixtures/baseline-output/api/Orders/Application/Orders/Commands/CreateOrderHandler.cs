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
using Microsoft.Extensions.Logging;

namespace Api.Orders.Application.Orders.Commands;

public sealed class CreateOrderHandler : ICommandHandler<CreateOrderCommand, OrderId>
{
    private readonly IOrderRepository _orders;
    private readonly ILogger<CreateOrderHandler> _log;
    private readonly global::Api.Kernel.IUnitOfWork _unitOfWork;
    public CreateOrderHandler(IOrderRepository orders, ILogger<CreateOrderHandler> log, global::Api.Kernel.IUnitOfWork unitOfWork)
    {
        _orders = orders; _log = log; _unitOfWork = unitOfWork;
    }

    public async ValueTask<OrderId> Handle(CreateOrderCommand command, CancellationToken cancellationToken)
    {
        OrderId handlerResult = default!;
        using var deferral = DomainEventDeferral.Begin();
        await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);
        try
        {
            var order = Order.Create(customerId: command.CustomerId, status: command.Status, placedAt: command.PlacedAt);
            await _orders.SaveAsync(order, cancellationToken);
            _log.LogInformation("{Event} aggregate={Aggregate} id={Id}", "aggregate_created", "Order", order.Id.Value);
            global::Api.Platform.Observability.HttpMetrics.RecordDomainOperation("Order", "create");
            handlerResult = order.Id;
            await tx.CommitAsync(cancellationToken);
        }
        catch
        {
            await tx.RollbackAsync(cancellationToken);
            throw;
        }
        await deferral.FlushAsync(cancellationToken);
        return handlerResult;
    }
}
