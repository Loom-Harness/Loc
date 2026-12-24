// Auto-generated.
using System;
using System.Threading.Tasks;
using Mediator;
using Microsoft.AspNetCore.Mvc;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;
using Api.Orders.Application.Orders.Queries;
using Api.Orders.Application.Orders.Responses;

using Api.Platform.Http;
namespace Api.SalesApi.Controllers;

[ApiController]
public sealed class SalesApiRoutesController : ControllerBase
{
    private readonly IMediator _mediator;
    public SalesApiRoutesController(IMediator mediator) => _mediator = mediator;

    [HttpGet("/api/orders/by_customer/{customerId}")]
    [ProducesResponseType(200)]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> ListOrdersByCustomer(string customerId)
    {
        var result = await _mediator.Send(new ListOrdersByCustomerQuery(customerId));
        return Ok(result.Select(item => new OrderResponse(item.Id.Value, item.CustomerId, item.Status, item.PlacedAt.ToUniversalTime().ToString("yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fff'Z'", System.Globalization.CultureInfo.InvariantCulture).Replace(".000Z", "Z"), item.RowVersion, item.Lines.Select(item => new OrderLineResponse(item.Id.Value, item.ProductId.Value, item.Quantity)).ToList())).ToList());
    }
}
