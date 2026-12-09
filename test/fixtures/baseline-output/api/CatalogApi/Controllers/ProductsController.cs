// Auto-generated.
using System;
using System.Linq;
using System.Threading.Tasks;
using Api.Kernel;
using System.Globalization;
using Mediator;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using Api.Products.Application.Products.Commands;
using Api.Products.Application.Products.Queries;
using Api.Products.Application.Products.Requests;
using Api.Products.Application.Products.Responses;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Platform.Observability;

using Api.Platform.Http;
namespace Api.CatalogApi.Controllers;

[ApiController]
[Route("api/products")]
public sealed class ProductsController : ControllerBase
{
    private readonly IMediator _mediator;
    private readonly ILogger<ProductsController> _log;
    public ProductsController(IMediator mediator, ILogger<ProductsController> log) { _mediator = mediator; _log = log; }

    [HttpPost]
    [ProducesResponseType(typeof(CreateProductResponse), 201)]
    [ProducesResponseType(typeof(ProblemResponse), 400, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<CreateProductResponse>> CreateProduct([FromBody] CreateProductRequest request)
    {
        var cmd = new CreateProductCommand(
            request.Sku,
            new Money(global::Api.Kernel.WireFormatException.IsMoneyGrammar(request.Price.Amount) && decimal.TryParse(request.Price.Amount, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var __wp_request_Price_Amount)
                ? (System.Math.Abs(__wp_request_Price_Amount) < 1000000000000000m
                    ? __wp_request_Price_Amount
                    : throw new global::Api.Kernel.WireFormatException("/price/amount", $"Money out of range: \"{request.Price.Amount}\"", "field.money-range", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price.Amount }))
                : throw (global::Api.Kernel.WireFormatException.IsMoneyGrammar(request.Price.Amount)
                    ? new global::Api.Kernel.WireFormatException("/price/amount", $"Money out of range: \"{request.Price.Amount}\"", "field.money-range", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price.Amount })
                    : new global::Api.Kernel.WireFormatException("/price/amount", $"Invalid decimal: \"{request.Price.Amount}\"", "field.money-grammar", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price.Amount })), request.Price.Currency)
        );
        var id = await _mediator.Send(cmd);
        _log.LogInformation("{Event} aggregate={Aggregate} id={Id}", "aggregate_created", "Product", id.Value);
        HttpMetrics.RecordDomainOperation("Product", "create");
        return CreatedAtAction(nameof(GetProductById), new { id = id.Value }, new CreateProductResponse(id.Value));
    }

    [HttpGet("{id}")]
    [ProducesResponseType(typeof(ProductResponse), 200)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<ProductResponse>> GetProductById([FromRoute] Guid id)
    {
        var response = await _mediator.Send(new GetProductByIdQuery(new ProductId(id)));
        if (response is null) throw new global::Api.Kernel.AggregateNotFoundException($"Product {id} not found");
        return Ok(response);
    }

    [HttpDelete("{id}")]
    [ProducesResponseType(204)]
    [ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 409, "application/problem+json")]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<IActionResult> DestroyProduct([FromRoute] Guid id)
    {
        try
        {
            await _mediator.Send(new DestroyProductCommand(new ProductId(id)));
        }
        catch (Microsoft.EntityFrameworkCore.DbUpdateException)
        {
            return Conflict(new ProblemDetails { Title = "Conflict", Status = 409, Detail = "Product is still referenced and cannot be deleted.", Type = "about:blank", Instance = HttpContext.Request.Path, Extensions = { ["code"] = "problem.referenced-in-use", ["params"] = new System.Collections.Generic.Dictionary<string, object?> { ["type"] = "Products.Product" } } });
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
    public async Task<IActionResult> UpdateProduct([FromRoute] Guid id, [FromBody] UpdateProductRequest request)
    {
        _log.LogInformation("{Event} aggregate={Aggregate} op={Op} id={Id}", "operation_invoked", "Product", "update", id);
        HttpMetrics.RecordDomainOperation("Product", "update");
        var cmd = new UpdateCommand(
            new ProductId(id),
            (request.Sku is null ? default! : request.Sku!),
            (request.Price is null ? default! : new Money(global::Api.Kernel.WireFormatException.IsMoneyGrammar(request.Price!.Amount) && decimal.TryParse(request.Price!.Amount, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var __wp_request_Price__Amount)
                ? (System.Math.Abs(__wp_request_Price__Amount) < 1000000000000000m
                    ? __wp_request_Price__Amount
                    : throw new global::Api.Kernel.WireFormatException("/price/amount", $"Money out of range: \"{request.Price!.Amount}\"", "field.money-range", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price!.Amount }))
                : throw (global::Api.Kernel.WireFormatException.IsMoneyGrammar(request.Price!.Amount)
                    ? new global::Api.Kernel.WireFormatException("/price/amount", $"Money out of range: \"{request.Price!.Amount}\"", "field.money-range", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price!.Amount })
                    : new global::Api.Kernel.WireFormatException("/price/amount", $"Invalid decimal: \"{request.Price!.Amount}\"", "field.money-grammar", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price!.Amount })), request.Price!.Currency)),
            request.PatchedKeys()
        );
        await _mediator.Send(cmd);
        return NoContent();
    }

    [HttpGet]
    [ProducesResponseType(typeof(Paged<ProductResponse>), 200)]
    [ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]
    public async Task<ActionResult<Paged<ProductResponse>>> AllProduct([FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 1000000)] int page = 1, [FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 500)] int pageSize = 20, [FromQuery] string sort = "id", [FromQuery] string dir = "asc")
    {
        var result = await _mediator.Send(new AllQuery(page, pageSize, sort, dir));
        return Ok(result);
    }

}
