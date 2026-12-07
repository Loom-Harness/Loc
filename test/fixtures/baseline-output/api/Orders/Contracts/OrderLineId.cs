// Auto-generated.
namespace Api.Orders.Contracts;

public readonly record struct OrderLineId(Guid Value)
{
    public static OrderLineId New() => new(Guid.CreateVersion7());
    public override string ToString() => Value.ToString()!;
}
