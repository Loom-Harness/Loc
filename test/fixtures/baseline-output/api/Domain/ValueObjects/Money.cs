// Auto-generated.
using System;
using Api.Domain.Enums;
using Api.Domain.Common;

namespace Api.Domain.ValueObjects;

public sealed record Money
{
    public decimal Amount { get; init; }
    [System.Text.Json.Serialization.JsonConverter(typeof(System.Text.Json.Serialization.JsonStringEnumConverter<Currency>))]
    public Currency Currency { get; init; }
    public Money(decimal amount, Currency currency)
    {
        Amount = amount;
        Currency = currency;
    }

    /// <summary>Parameterless constructor reserved for EF Core / serializers.</summary>
    private Money()
    {
        Amount = default!;
        Currency = default!;
    }

    /// <summary>The value as stored, composed without re-running its invariants.</summary>
    public static Money FromStored(decimal amount, Currency currency) => new()
    {
        Amount = amount,
        Currency = currency,
    };

}
