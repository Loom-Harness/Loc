// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Orders.Commands;

public sealed record AddLineOrderCommand(OrderId Id, ProductId ProductId, int Qty) : ICommand;

file static class AddLineOrderCommandHandlerCheck
{
    private static void Requires<THandler>() where THandler : ICommandHandler<AddLineOrderCommand, Unit> { }

    private static void Check() => Requires<AddLineOrderHandler>();
}
