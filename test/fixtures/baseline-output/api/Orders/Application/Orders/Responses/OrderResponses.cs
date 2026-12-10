// Auto-generated.
using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;
using Api.Kernel;
using Api.Orders.Domain.Enums;


namespace Api.Orders.Application.Orders.Responses;

public sealed record OrderLineResponse([property: Required] Guid Id, [property: Required] Guid ProductId, [property: Required] int Quantity);

public sealed record OrderResponse([property: Required] Guid Id, [property: Required(AllowEmptyStrings = true)] string CustomerId, [property: Required] OrderStatus Status, [property: Required(AllowEmptyStrings = true)] string PlacedAt, [property: Required] int RowVersion, [property: Required] IReadOnlyList<OrderLineResponse> Lines);

public sealed record CreateOrderResponse([property: Required] Guid Id);

