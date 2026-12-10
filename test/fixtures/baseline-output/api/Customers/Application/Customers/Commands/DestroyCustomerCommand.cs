// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Customers.Application.Customers.Commands;

public sealed record DestroyCustomerCommand(CustomerId Id) : ICommand;
