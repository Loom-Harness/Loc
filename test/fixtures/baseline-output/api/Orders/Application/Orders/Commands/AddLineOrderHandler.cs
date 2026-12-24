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

public sealed class AddLineOrderHandler : ICommandHandler<AddLineOrderCommand, Unit>
{
    private readonly IOrderRepository _orders;
    private readonly ILogger<AddLineOrderHandler> _log;
    private readonly global::Api.Kernel.IUnitOfWork _uow;
    public AddLineOrderHandler(IOrderRepository orders, ILogger<AddLineOrderHandler> log, global::Api.Kernel.IUnitOfWork uow)
    {
        _orders = orders; _log = log; _uow = uow;
    }

    public async ValueTask<Unit> Handle(AddLineOrderCommand command, CancellationToken cancellationToken)
    {
        using var __deferral = DomainEventDeferral.Begin();
        await using var tx = await _uow.BeginTransactionAsync(cancellationToken);
        try
        {
            var order = await _orders.GetByIdAsync(command.Id, cancellationToken)
                ?? throw new AggregateNotFoundException($"Order {command.Id} not found");
            if (RequestContext.Current?.ExpectedVersion is int __ifMatch && __ifMatch != order.RowVersion)
                throw new Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException($"Order {order.Id.Value} was modified by another request");
            _log.LogInformation("{Event} aggregate={Aggregate} op={Op} id={Id}", "operation_invoked", "Order", "addLine", order.Id.Value);
            global::Api.Platform.Observability.HttpMetrics.RecordDomainOperation("Order", "addLine");
            order.AddLine(command.ProductId, command.Qty);
            await _orders.SaveAsync(order, cancellationToken);
            await tx.CommitAsync(cancellationToken);
        }
        catch
        {
            await tx.RollbackAsync(cancellationToken);
            throw;
        }
        await __deferral.FlushAsync(cancellationToken);
        return Unit.Value;
    }
}
