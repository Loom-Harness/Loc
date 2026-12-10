// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Workflows;

public sealed record PlaceOrderCommand(string CustomerId, ProductId ProductId, int Quantity) : ICommand;
