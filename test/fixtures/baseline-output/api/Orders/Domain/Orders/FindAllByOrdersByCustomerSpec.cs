// Auto-generated.
using Ardalis.Specification;
using Api.Kernel;
using Api.Orders.Domain.Enums;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Criteria;

namespace Api.Orders.Domain.Orders;

public sealed class FindAllByOrdersByCustomerSpec : Specification<Order>
{
    public FindAllByOrdersByCustomerSpec(string customerId)
    {
        Query.Where(new OrdersByCustomerCriterion(customerId).ToExpression()).OrderBy(x => x.Id);
    }
}