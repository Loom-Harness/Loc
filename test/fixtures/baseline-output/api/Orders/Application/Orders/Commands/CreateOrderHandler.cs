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

public sealed class CreateOrderHandler : ICommandHandler<CreateOrderCommand, OrderId>
{
    private readonly IOrderRepository _repo;
    public CreateOrderHandler(IOrderRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<OrderId> Handle(CreateOrderCommand command, CancellationToken cancellationToken)
    {
        var aggregate = Order.Create(customerId: command.CustomerId, status: command.Status, placedAt: command.PlacedAt);
        await _repo.SaveAsync(aggregate, cancellationToken);
        return aggregate.Id;
    }
}
