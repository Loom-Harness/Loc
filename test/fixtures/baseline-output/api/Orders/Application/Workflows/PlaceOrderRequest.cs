// Auto-generated.
using System.ComponentModel.DataAnnotations;
using Api.Kernel;
using Api.Orders.Domain.Enums;
using Api.Platform.Http;

namespace Api.Orders.Application.Workflows;

[global::Swashbuckle.AspNetCore.Annotations.SwaggerSchema(Required = new[] { "customerId", "productId", "quantity" })]
public sealed record PlaceOrderRequest([NoNulChar] [Required(AllowEmptyStrings = true)] string CustomerId, [Required] Guid ProductId, [Required] int Quantity);
