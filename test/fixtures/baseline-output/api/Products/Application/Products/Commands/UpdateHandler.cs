// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Products.Domain.Products;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;

namespace Api.Products.Application.Products.Commands;

public sealed class UpdateHandler : ICommandHandler<UpdateCommand, Unit>
{
    private readonly IProductRepository _products;
    public UpdateHandler(IProductRepository products)
    {
        _products = products;
    }

    public async ValueTask<Unit> Handle(UpdateCommand command, CancellationToken cancellationToken)
    {
        var product = await _products.GetByIdAsync(command.Id, cancellationToken)
            ?? throw new AggregateNotFoundException($"Product {command.Id} not found");
        product.Update((command.PatchedKeys.Contains("sku") ? command.Sku : product.Sku), (command.PatchedKeys.Contains("price") ? command.Price : product.Price));
        await _products.SaveAsync(product, RequestContext.Current?.ExpectedVersion, cancellationToken);
        return Unit.Value;
    }
}
