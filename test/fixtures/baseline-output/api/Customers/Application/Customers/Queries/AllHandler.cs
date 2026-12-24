// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Customers.Domain.Customers;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Customers.Application.Customers.Responses;

namespace Api.Customers.Application.Customers.Queries;

public sealed class AllHandler : IQueryHandler<AllQuery, Paged<CustomerResponse>>
{
    private readonly ICustomerRepository _customers;
    public AllHandler(ICustomerRepository customers)
    {
        _customers = customers;
    }

    public async ValueTask<Paged<CustomerResponse>> Handle(AllQuery query, CancellationToken cancellationToken)
    {
        var page = await _customers.AllAsync(query.Page, query.PageSize, query.Sort, query.Dir, cancellationToken);
        return new Paged<CustomerResponse>(page.Items.Select(d => new CustomerResponse(d.Id.Value, d.Username, d.Email, d.Age, d.RowVersion, d.Display)).ToList(), page.Page, page.PageSize, page.Total, page.TotalPages);
    }
}
