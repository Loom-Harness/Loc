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

public sealed class DestroyCustomerHandler : ICommandHandler<DestroyCustomerCommand, Unit>
{
    private readonly ICustomerRepository _customers;
    public DestroyCustomerHandler(ICustomerRepository customers)
    {
        _customers = customers;
    }

    public async ValueTask<Unit> Handle(DestroyCustomerCommand command, CancellationToken cancellationToken)
    {
        var customer = await _customers.GetByIdAsync(command.Id, cancellationToken)
            ?? throw new AggregateNotFoundException($"Customer {command.Id} not found");
        if (RequestContext.Current?.ExpectedVersion is int expectedVersion && expectedVersion != customer.RowVersion)
            throw new Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException($"Customer {customer.Id.Value} was modified by another request");
        await _customers.DeleteAsync(customer, cancellationToken);
        return Unit.Value;
    }
}
