// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Api.Customers.Domain.Customers;
using Api.Kernel;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;

namespace Api.Customers.Application.Customers.Commands;

public sealed class CreateCustomerHandler : ICommandHandler<CreateCustomerCommand, CustomerId>
{
    private readonly ICustomerRepository _repo;
    public CreateCustomerHandler(ICustomerRepository repo)
    {
        _repo = repo;
    }

    public async ValueTask<CustomerId> Handle(CreateCustomerCommand command, CancellationToken cancellationToken)
    {
        var aggregate = Customer.Create(username: command.Username, email: command.Email, age: command.Age);
        await _repo.SaveAsync(aggregate, cancellationToken);
        return aggregate.Id;
    }
}
