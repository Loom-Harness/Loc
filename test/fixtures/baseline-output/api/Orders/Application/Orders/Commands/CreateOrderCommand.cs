// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Orders.Commands;

public sealed record CreateOrderCommand(string CustomerId, OrderStatus Status, DateTime PlacedAt) : ICommand<OrderId>;

file static class CreateOrderCommandHandlerCheck
{
    private static void Requires<THandler>() where THandler : ICommandHandler<CreateOrderCommand, OrderId> { }

    private static void Check() => Requires<CreateOrderHandler>();
}
