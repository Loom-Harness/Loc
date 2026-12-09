// Auto-generated.
using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;
using Api.Kernel;


namespace Api.Products.Application.Products.Responses;

public sealed record MoneyResponse([property: Required(AllowEmptyStrings = true)] string Amount, [property: Required] Currency Currency);

public sealed record ProductResponse([property: Required] Guid Id, [property: Required(AllowEmptyStrings = true)] string Sku, [property: Required] MoneyResponse Price, [property: Required] int RowVersion, [property: Required(AllowEmptyStrings = true)] string Display);

public sealed record CreateProductResponse([property: Required] Guid Id);

