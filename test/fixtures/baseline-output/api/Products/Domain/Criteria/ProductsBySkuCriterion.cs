// Auto-generated.
using Api.Kernel;
using Api.Products.Domain.Products;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using System.Linq;
using System.Linq.Expressions;

namespace Api.Products.Domain.Criteria;

public sealed class ProductsBySkuCriterion : Criterion<Product>
{
    private readonly string _sku;
    public ProductsBySkuCriterion(string sku)
    {
        _sku = sku;
    }

    public override bool IsSatisfiedBy(Product candidate) => candidate.Sku == _sku;

    public Expression<Func<Product, bool>> ToExpression() => candidate => candidate.Sku == _sku;
}