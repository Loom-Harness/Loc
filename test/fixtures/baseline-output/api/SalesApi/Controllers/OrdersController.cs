// Auto-generated.
using System;
using System.Linq;
using System.Threading.Tasks;
using Api.Kernel;
using System.Globalization;
using Mediator;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using Api.Orders.Application.Orders.Commands;
using Api.Orders.Application.Orders.Queries;
using Api.Orders.Application.Orders.Requests;
using Api.Orders.Application.Orders.Responses;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;
using Api.Platform.Observability;

using Api.Platform.Http;
namespace Api.SalesApi.Controllers;

[ApiController]
[Route("api/orders")]
public sealed class OrdersController : ControllerBase
{
    private readonly IMediator _mediator;
    private readonly ILogger<OrdersController> _log;
    public OrdersController(IMediator mediator, ILogger<OrdersController> log) { _mediator = mediator; _log = log; }

    [HttpPost]
    [ProducesResponseType(typeof(CreateOrderResponse), 201)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<CreateOrderResponse>> CreateOrder([FromBody] CreateOrderRequest request)
    {
        var cmd = new CreateOrderCommand(
            request.CustomerId,
            request.Status,
            DateTime.TryParse(request.PlacedAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var __wp_request_PlacedAt)
                ? __wp_request_PlacedAt.AddTicks(-(__wp_request_PlacedAt.Ticks % TimeSpan.TicksPerMillisecond))
                : throw new global::Api.Kernel.WireFormatException("/placedAt", $"Invalid datetime: \"{request.PlacedAt}\"", "field.rule")
        );
        var id = await _mediator.Send(cmd);
        _log.LogInformation("{Event} aggregate={Aggregate} id={Id}", "aggregate_created", "Order", id.Value);
        HttpMetrics.RecordDomainOperation("Order", "create");
        return CreatedAtAction(nameof(GetOrderById), new { id = id.Value }, new CreateOrderResponse(id.Value));
    }

    [HttpGet("{id}")]
    [ProducesResponseType(typeof(OrderResponse), 200)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<OrderResponse>> GetOrderById([FromRoute] Guid id)
    {
        var response = await _mediator.Send(new GetOrderByIdQuery(new OrderId(id)));
        if (response is null) throw new global::Api.Kernel.AggregateNotFoundException($"Order {id} not found");
        return Ok(response);
    }

    [HttpDelete("{id}")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> DestroyOrder([FromRoute] Guid id)
    {
        try
        {
            await _mediator.Send(new DestroyOrderCommand(new OrderId(id)));
        }
        catch (Microsoft.EntityFrameworkCore.DbUpdateException)
        {
            return Conflict(new ProblemDetails { Title = "Conflict", Status = 409, Detail = "Order is still referenced and cannot be deleted.", Type = "about:blank", Instance = HttpContext.Request.Path, Extensions = { ["code"] = "problem.referenced-in-use", ["params"] = new System.Collections.Generic.Dictionary<string, object?> { ["type"] = "Orders.Order" } } });
        }
        return NoContent();
    }

    [HttpPost("{id}/add_line")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> AddLineOrder([FromRoute] Guid id, [FromBody] AddLineOrderRequest request)
    {
        _log.LogInformation("{Event} aggregate={Aggregate} op={Op} id={Id}", "operation_invoked", "Order", "addLine", id);
        HttpMetrics.RecordDomainOperation("Order", "addLine");
        var cmd = new AddLineCommand(
            new OrderId(id),
            new ProductId(request.ProductId),
            request.Qty
        );
        await _mediator.Send(cmd);
        return NoContent();
    }

    [HttpPost("{id}/confirm")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> ConfirmOrder([FromRoute] Guid id)
    {
        _log.LogInformation("{Event} aggregate={Aggregate} op={Op} id={Id}", "operation_invoked", "Order", "confirm", id);
        HttpMetrics.RecordDomainOperation("Order", "confirm");
        var cmd = new ConfirmCommand(
            new OrderId(id)
        );
        await _mediator.Send(cmd);
        return NoContent();
    }

    [HttpPost("{id}/update")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> UpdateOrder([FromRoute] Guid id, [FromBody] UpdateOrderRequest request)
    {
        _log.LogInformation("{Event} aggregate={Aggregate} op={Op} id={Id}", "operation_invoked", "Order", "update", id);
        HttpMetrics.RecordDomainOperation("Order", "update");
        var cmd = new UpdateCommand(
            new OrderId(id),
            (request.CustomerId is null ? default! : request.CustomerId!),
            (request.Status is null ? default! : request.Status!.Value),
            (request.PlacedAt is null ? default! : DateTime.TryParse(request.PlacedAt!, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var __wp_request_PlacedAt_)
                ? __wp_request_PlacedAt_.AddTicks(-(__wp_request_PlacedAt_.Ticks % TimeSpan.TicksPerMillisecond))
                : throw new global::Api.Kernel.WireFormatException("/placedAt", $"Invalid datetime: \"{request.PlacedAt!}\"", "field.rule")),
            request.PatchedKeys()
        );
        await _mediator.Send(cmd);
        return NoContent();
    }

    [HttpGet]
    [ProducesResponseType(typeof(Paged<OrderResponse>), 200)]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<Paged<OrderResponse>>> AllOrder([FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 1000000)] int page = 1, [FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 500)] int pageSize = 20, [FromQuery] string sort = "id", [FromQuery] string dir = "asc")
    {
        var result = await _mediator.Send(new AllQuery(page, pageSize, sort, dir));
        return Ok(result);
    }

}
