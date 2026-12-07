// Auto-generated.
using Api.Kernel;
using Api.Customers.Domain.Customers;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using System.Linq;
using System.Linq.Expressions;

namespace Api.Customers.Domain.Criteria;

public sealed class CustomersByEmailCriterion : Criterion<Customer>
{
    private readonly string email;
    public CustomersByEmailCriterion(string email)
    {
        this.email = email;
    }

    public override bool IsSatisfiedBy(Customer candidate) => candidate.Email == email;

    public Expression<Func<Customer, bool>> ToExpression() => candidate => candidate.Email == email;
}