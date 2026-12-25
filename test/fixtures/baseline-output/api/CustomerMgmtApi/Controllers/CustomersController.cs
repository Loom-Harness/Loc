// Auto-generated.
using System;
using System.Linq;
using System.Threading.Tasks;
using Api.Kernel;
using Mediator;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using Api.Customers.Application.Customers.Commands;
using Api.Customers.Application.Customers.Queries;
using Api.Customers.Application.Customers.Requests;
using Api.Customers.Application.Customers.Responses;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Platform.Observability;

using Api.Platform.Http;
namespace Api.CustomerMgmtApi.Controllers;

[ApiController]
[Route("api/customers")]
public sealed class CustomersController : ControllerBase
{
    private readonly IMediator _mediator;
    private readonly ILogger<CustomersController> _log;
    public CustomersController(IMediator mediator, ILogger<CustomersController> log) { _mediator = mediator; _log = log; }

    [HttpPost]
    [ProducesResponseType(typeof(CreateCustomerResponse), 201)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<CreateCustomerResponse>> CreateCustomer([FromBody] CreateCustomerRequest request)
    {
        var command = new CreateCustomerCommand(
            request.Username,
            request.Email,
            request.Age
        );
        var id = await _mediator.Send(command);
        _log.LogInformation("{Event} aggregate={Aggregate} id={Id}", "aggregate_created", "Customer", id.Value);
        HttpMetrics.RecordDomainOperation("Customer", "create");
        return CreatedAtAction(nameof(GetCustomerById), new { id = id.Value }, new CreateCustomerResponse(id.Value));
    }

    [HttpGet("{id}")]
    [ProducesResponseType(typeof(CustomerResponse), 200)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<CustomerResponse>> GetCustomerById([FromRoute] Guid id)
    {
        var response = await _mediator.Send(new GetCustomerByIdQuery(new CustomerId(id)));
        if (response is null) throw new global::Api.Kernel.AggregateNotFoundException($"Customer {id} not found");
        return Ok(response);
    }

    [HttpDelete("{id}")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> DestroyCustomer([FromRoute] Guid id)
    {
        try
        {
            await _mediator.Send(new DestroyCustomerCommand(new CustomerId(id)));
        }
        catch (Microsoft.EntityFrameworkCore.DbUpdateException)
        {
            return Conflict(new ProblemDetails { Title = "Conflict", Status = 409, Detail = "Customer is still referenced and cannot be deleted.", Type = "about:blank", Instance = HttpContext.Request.Path, Extensions = { ["code"] = "problem.referenced-in-use", ["params"] = new System.Collections.Generic.Dictionary<string, object?> { ["type"] = "Customers.Customer" } } });
        }
        return NoContent();
    }

    [HttpPost("{id}/update")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> UpdateCustomer([FromRoute] Guid id, [FromBody] UpdateCustomerRequest request)
    {
        _log.LogInformation("{Event} aggregate={Aggregate} op={Op} id={Id}", "operation_invoked", "Customer", "update", id);
        HttpMetrics.RecordDomainOperation("Customer", "update");
        var command = new UpdateCommand(
            new CustomerId(id),
            (request.Username is null ? default! : request.Username!),
            (request.Email is null ? default! : request.Email!),
            (request.Age is null ? default! : request.Age!.Value),
            request.PatchedKeys()
        );
        await _mediator.Send(command);
        return NoContent();
    }

    [HttpGet]
    [ProducesResponseType(typeof(Paged<CustomerResponse>), 200)]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<Paged<CustomerResponse>>> AllCustomer([FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 1000000)] int page = 1, [FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 500)] int pageSize = 20, [FromQuery] string sort = "id", [FromQuery] string dir = "asc")
    {
        var result = await _mediator.Send(new AllQuery(page, pageSize, sort, dir));
        return Ok(result);
    }

}
