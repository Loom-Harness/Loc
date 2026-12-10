// Auto-generated.
using Mediator;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Products.Application.Products.Responses;

namespace Api.Products.Application.Products.Queries;

public sealed record GetProductByIdQuery(ProductId Id) : IQuery<ProductResponse?>;
