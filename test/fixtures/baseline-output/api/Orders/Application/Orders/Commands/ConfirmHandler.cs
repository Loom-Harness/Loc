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

public sealed class ConfirmHandler : ICommandHandler<ConfirmCommand, Unit>
{
    private readonly IOrderRepository _repo;
    public ConfirmHandler(IOrderRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<Unit> Handle(ConfirmCommand command, CancellationToken cancellationToken)
    {
        var aggregate = await _repo.GetByIdAsync(command.Id, cancellationToken)
            ?? throw new AggregateNotFoundException($"Order {command.Id} not found");
        aggregate.Confirm();
        await _repo.SaveAsync(aggregate, RequestContext.Current?.ExpectedVersion, cancellationToken);
        return Unit.Value;
    }
}
