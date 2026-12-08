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

public sealed class GetCustomerByIdHandler : IQueryHandler<GetCustomerByIdQuery, CustomerResponse?>
{
    private readonly ICustomerRepository _repo;
    public GetCustomerByIdHandler(ICustomerRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<CustomerResponse?> Handle(GetCustomerByIdQuery query, CancellationToken cancellationToken)
    {
        var found = await _repo.GetByIdAsync(query.Id, cancellationToken);
        return found is null ? null : new CustomerResponse(found.Id.Value, found.Username, found.Email, found.Age, found.RowVersion, found.Display);
    }
}
