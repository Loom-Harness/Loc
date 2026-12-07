// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Products.Domain.Products;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Products.Domain.ValueObjects;

namespace Api.Products.Application.Products.Commands;

public sealed class CreateProductHandler : ICommandHandler<CreateProductCommand, ProductId>
{
    private readonly IProductRepository _repo;
    public CreateProductHandler(IProductRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<ProductId> Handle(CreateProductCommand command, CancellationToken cancellationToken)
    {
        var aggregate = Product.Create(sku: command.Sku, price: command.Price);
        await _repo.SaveAsync(aggregate, cancellationToken);
        return aggregate.Id;
    }
}
