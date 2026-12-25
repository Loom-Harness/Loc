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

public sealed class CreateProductHandler : ICommandHandler<CreateProductCommand, ProductId>
{
    private readonly IProductRepository _products;
    public CreateProductHandler(IProductRepository products)
    {
        _products = products;
    }

    public async ValueTask<ProductId> Handle(CreateProductCommand command, CancellationToken cancellationToken)
    {
        var product = Product.Create(sku: command.Sku, price: command.Price);
        await _products.SaveAsync(product, cancellationToken);
        return product.Id;
    }
}
