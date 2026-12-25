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
    private readonly string _email;
    public CustomersByEmailCriterion(string email)
    {
        _email = email;
    }

    public override bool IsSatisfiedBy(Customer candidate) => candidate.Email == _email;

    public Expression<Func<Customer, bool>> ToExpression() => candidate => candidate.Email == _email;
}