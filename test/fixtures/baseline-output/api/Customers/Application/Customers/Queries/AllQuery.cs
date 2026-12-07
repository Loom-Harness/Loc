// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Customers.Application.Customers.Responses;
using Api.Kernel;

namespace Api.Customers.Application.Customers.Queries;

public sealed record AllQuery(int Page, int PageSize, string Sort, string Dir) : IQuery<Paged<CustomerResponse>>;
