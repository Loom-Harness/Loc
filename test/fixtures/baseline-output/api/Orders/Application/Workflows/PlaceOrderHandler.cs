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


namespace Api.Orders.Application.Workflows;

public sealed class PlaceOrderHandler : ICommandHandler<PlaceOrderCommand, Unit>
{
    private readonly global::Api.Kernel.IUnitOfWork _unitOfWork;
    private readonly ILogger<PlaceOrderHandler> _log;
    private readonly ISender _sender;
    public PlaceOrderHandler(global::Api.Kernel.IUnitOfWork unitOfWork, ILogger<PlaceOrderHandler> log, ISender sender)
    {
        _unitOfWork = unitOfWork; _log = log; _sender = sender;
    }

    public async ValueTask<Unit> Handle(PlaceOrderCommand command, CancellationToken cancellationToken)
    {
        _log.LogInformation("{Event} workflow={Workflow}", "workflow_started", "placeOrder");
        using var deferral = DomainEventDeferral.Begin();
        await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);
        try
        {
            if (!(command.Quantity > 0)) throw new DomainException("Quantity must be positive", DomainErrorKind.Precondition, "Orders.placeOrder.rule.quantityMustBePositive", "/quantity", new System.Collections.Generic.Dictionary<string, object?> { ["quantity"] = command.Quantity });
            var order = await _sender.Send(new global::Api.Orders.Application.Orders.Commands.CreateOrderCommand(command.CustomerId, OrderStatus.Draft, DateTime.UtcNow), cancellationToken);
            await _sender.Send(new global::Api.Orders.Application.Orders.Commands.AddLineOrderCommand(order, command.ProductId, command.Quantity), cancellationToken);
            await tx.CommitAsync(cancellationToken);
        }
        catch
        {
            await tx.RollbackAsync(cancellationToken);
            throw;
        }
        await deferral.FlushAsync(cancellationToken);
        _log.LogInformation("{Event} workflow={Workflow}", "workflow_completed", "placeOrder");
        return Unit.Value;
    }
}
