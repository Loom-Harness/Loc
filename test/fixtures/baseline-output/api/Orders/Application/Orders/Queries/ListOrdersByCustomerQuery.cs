// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;
using Api.Orders.Domain.Orders;

namespace Api.Orders.Application.Orders.Queries;

public sealed record ListOrdersByCustomerQuery(string CustomerId) : IQuery<List<Order>>;

file static class ListOrdersByCustomerQueryHandlerCheck
{
    private static void Requires<THandler>() where THandler : IQueryHandler<ListOrdersByCustomerQuery, List<Order>> { }

    private static void Check() => Requires<ListOrdersByCustomerHandler>();
}
