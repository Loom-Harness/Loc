// Auto-generated.
using System.Threading.Tasks;
using Mediator;
using Microsoft.AspNetCore.Mvc;
using Api.Orders.Application.Workflows;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

using Api.Platform.Http;
namespace Api.SalesApi.Controllers;

[ApiController]
[Route("api/workflows")]
public sealed class OrdersWorkflowsController : ControllerBase
{
    private readonly IMediator _mediator;
    public OrdersWorkflowsController(IMediator mediator) => _mediator = mediator;

    [HttpPost("place_order")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> PlaceOrderWorkflow([FromBody] PlaceOrderRequest request)
    {
        var command = new PlaceOrderCommand(
            request.CustomerId,
            new ProductId(request.ProductId),
            request.Quantity);
        global::Api.Kernel.RequestContext.Current!.ExpectedVersion = null;
        await _mediator.Send(command);
        return NoContent();
    }

}
