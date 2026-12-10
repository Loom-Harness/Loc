// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Customers.Application.Customers.Commands;

public sealed record UpdateCommand(CustomerId Id, string Username, string Email, int Age, IReadOnlySet<string> PatchedKeys) : ICommand;
