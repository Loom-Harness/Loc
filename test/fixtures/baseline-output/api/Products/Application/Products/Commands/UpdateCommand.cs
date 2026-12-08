// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Products.Application.Products.Commands;

public sealed record UpdateCommand(ProductId Id, string Sku, Money Price, IReadOnlySet<string> PatchedKeys) : ICommand;
