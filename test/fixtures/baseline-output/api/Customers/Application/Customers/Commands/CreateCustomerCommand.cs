// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Customers.Application.Customers.Commands;

public sealed record CreateCustomerCommand(string Username, string Email, int Age) : ICommand<CustomerId>;
