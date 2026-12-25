// Auto-generated.
using Api.Kernel;
using Api.Orders.Domain.Orders;
using Api.Orders.Domain.Enums;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using System.Linq;
using System.Linq.Expressions;

namespace Api.Orders.Domain.Criteria;

public sealed class OrdersByCustomerCriterion : Criterion<Order>
{
    private readonly string _customerId;
    public OrdersByCustomerCriterion(string customerId)
    {
        _customerId = customerId;
    }

    public override bool IsSatisfiedBy(Order candidate) => candidate.CustomerId == _customerId;

    public Expression<Func<Order, bool>> ToExpression() => candidate => candidate.CustomerId == _customerId;
}