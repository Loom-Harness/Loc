// Auto-generated.
using Api.Kernel;
using Api.Products.Domain.Products;
using Api.Products.Domain.ValueObjects;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using System.Linq;
using System.Linq.Expressions;

namespace Api.Products.Domain.Criteria;

public sealed class ProductsBySkuCriterion : Criterion<Product>
{
    private readonly string sku;
    public ProductsBySkuCriterion(string sku)
    {
        this.sku = sku;
    }

    public override bool IsSatisfiedBy(Product candidate) => candidate.Sku == sku;

    public Expression<Func<Product, bool>> ToExpression() => candidate => candidate.Sku == sku;
}