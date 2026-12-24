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

public sealed class UpdateHandler : ICommandHandler<UpdateCommand, Unit>
{
    private readonly ICustomerRepository _customers;
    public UpdateHandler(ICustomerRepository customers)
    {
        _customers = customers;
    }

    public async ValueTask<Unit> Handle(UpdateCommand command, CancellationToken cancellationToken)
    {
        var customer = await _customers.GetByIdAsync(command.Id, cancellationToken)
            ?? throw new AggregateNotFoundException($"Customer {command.Id} not found");
        customer.Update((command.PatchedKeys.Contains("username") ? command.Username : customer.Username), (command.PatchedKeys.Contains("email") ? command.Email : customer.Email), (command.PatchedKeys.Contains("age") ? command.Age : customer.Age));
        await _customers.SaveAsync(customer, RequestContext.Current?.ExpectedVersion, cancellationToken);
        return Unit.Value;
    }
}
