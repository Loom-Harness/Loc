// Auto-generated.
using System;
using System.Collections.Generic;
using System.Linq;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Events;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Domain.Orders;

public sealed class OrderLine
{
    public OrderLineId Id { get; private set; }
    public OrderId ParentId { get; private set; }
    public ProductId ProductId { get; private set; } = default!;
    public int Quantity { get; private set; } = default!;

    private OrderLine()
    {
        Id = default!;
        ParentId = default!;
        ProductId = default!;
        Quantity = default!;
    }


    private void AssertInvariants()
    {
        if (!(this.Quantity > 0)) throw new DomainException("Line quantity must be positive", DomainErrorKind.Invariant, "Orders.Order.rule.lineQuantityMustBePositive", "/quantity", new System.Collections.Generic.Dictionary<string, object?> { ["quantity"] = this.Quantity });
    }

    public sealed class __State
    {
        public OrderLineId Id { get; init; } = default!;
        public OrderId ParentId { get; init; } = default!;
        public ProductId ProductId { get; init; } = default!;
        public int Quantity { get; init; } = default!;
    }

    public static OrderLine _Create(__State s)
    {
        var e = new OrderLine();
        e.Id = s.Id;
        e.ParentId = s.ParentId;
        e.ProductId = s.ProductId;
        e.Quantity = s.Quantity;
        e.AssertInvariants();
        return e;
    }
}
