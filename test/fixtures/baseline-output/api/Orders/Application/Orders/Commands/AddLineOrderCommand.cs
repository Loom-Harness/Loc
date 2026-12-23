// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Orders.Commands;

public sealed record AddLineOrderCommand(OrderId Id, ProductId ProductId, int Qty) : ICommand;

file static class AddLineOrderCommandBinding
{
    private static void Handler<THandler>() where THandler : ICommandHandler<AddLineOrderCommand, Unit> { }

    private static void Check() => Handler<AddLineOrderHandler>();
}
