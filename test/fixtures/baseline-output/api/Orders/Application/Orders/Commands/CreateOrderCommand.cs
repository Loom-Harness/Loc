// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;
using Api.Kernel;

namespace Api.Orders.Application.Orders.Commands;

public sealed record CreateOrderCommand(string CustomerId, OrderStatus Status, DateTime PlacedAt) : ICommand<OrderId>;
