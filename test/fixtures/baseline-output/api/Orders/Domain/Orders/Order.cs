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

public sealed class Order
{
    public OrderId Id { get; private set; }
    public string CustomerId { get; private set; } = default!;
    public OrderStatus Status { get; private set; } = default!;
    public DateTime PlacedAt { get; private set; } = default!;
    public int RowVersion { get; private set; } = default!;
    private readonly List<OrderLine> _lines = new();
    public IReadOnlyList<OrderLine> Lines => _lines.AsReadOnly();

    private readonly List<IDomainEvent> _domainEvents = new();
    public IReadOnlyList<IDomainEvent> DomainEvents => _domainEvents.AsReadOnly();
    private Order()
    {
        Id = default!;
        CustomerId = default!;
        Status = default!;
        PlacedAt = default!;
        RowVersion = default!;
    }

    public string Inspect => "Order(" + "id: " + this.Id.ToString() + ", " + "customerId: " + "'" + this.CustomerId + "'" + ", " + "status: " + this.Status.ToString() + ", " + "placedAt: " + this.PlacedAt.ToString("O", System.Globalization.CultureInfo.InvariantCulture) + ", " + "rowVersion: " + this.RowVersion.ToString(System.Globalization.CultureInfo.InvariantCulture) + ", " + "lines: " + "[OrderLine[]]" + ")";
    public override string ToString() => Inspect;
    public bool IsMutable() => this.Status == OrderStatus.Draft;
    public void AddLine(ProductId productId, int qty)
    {
        if (!(this.IsMutable())) throw new DomainException("Lines can only be added to draft orders", DomainErrorKind.Precondition, "Orders.Order.addLine.rule.linesCanOnlyBeAddedToDraftOrders", "");
        if (!(qty > 0)) throw new DomainException("Quantity must be positive", DomainErrorKind.Precondition, "Orders.Order.addLine.rule.quantityMustBePositive", "/qty", new System.Collections.Generic.Dictionary<string, object?> { ["qty"] = qty });
        _lines.Add(OrderLine.Restore(new OrderLine.State { Id = OrderLineId.New(), ParentId = this.Id, ProductId = productId, Quantity = qty }));
        AssertInvariants();
    }

    public void Confirm()
    {
        if (!(this.IsMutable())) throw new DomainException("Only draft orders can be confirmed", DomainErrorKind.Precondition, "Orders.Order.confirm.rule.onlyDraftOrdersCanBeConfirmed", "");
        if (!(this.Lines.Count > 0)) throw new DomainException("Order must have at least one line", DomainErrorKind.Precondition, "Orders.Order.confirm.rule.orderMustHaveAtLeastOneLine", "");
        Status = OrderStatus.Confirmed;
        _domainEvents.Add(new OrderConfirmed(Order: this.Id, At: DateTime.UtcNow));
        AssertInvariants();
    }

    public void Update(string customerId, OrderStatus status, DateTime placedAt)
    {
        CustomerId = customerId;
        Status = status;
        PlacedAt = placedAt;
        AssertInvariants();
    }


    public IReadOnlyList<IDomainEvent> PullEvents()
    {
        var copy = _domainEvents.ToArray();
        _domainEvents.Clear();
        return copy;
    }

    private void AssertInvariants()
    {
        if ((this.Status == OrderStatus.Confirmed) && !(this.Lines.Count > 0)) throw new DomainException("Confirmed order must have lines", DomainErrorKind.Invariant, "Orders.Order.rule.confirmedOrderMustHaveLines", "", new System.Collections.Generic.Dictionary<string, object?> { ["status"] = this.Status });
        if (!(this.CustomerId.Trim().EnumerateRunes().Count() > 0)) throw new DomainException("Customer id is required", DomainErrorKind.Invariant, "Orders.Order.rule.customerIdIsRequired", "", new System.Collections.Generic.Dictionary<string, object?> { ["customerId"] = this.CustomerId });
    }

    public sealed class State
    {
        public OrderId Id { get; init; } = default!;
        public string CustomerId { get; init; } = default!;
        public OrderStatus Status { get; init; } = default!;
        public DateTime PlacedAt { get; init; } = default!;
        public int RowVersion { get; init; } = default!;
        public IReadOnlyList<OrderLine>? Lines { get; init; }
    }

    public static Order Restore(State state)
    {
        var order = new Order();
        order.Id = state.Id;
        order.CustomerId = state.CustomerId;
        order.Status = state.Status;
        order.PlacedAt = state.PlacedAt;
        order.RowVersion = state.RowVersion;
        if (state.Lines != null) order._lines.AddRange(state.Lines);
        order.AssertInvariants();
        return order;
    }
    public static Order Create(string customerId, OrderStatus status, DateTime placedAt)
    {
        var order = new Order();
        order.Id = new OrderId(Guid.CreateVersion7());
        order.CustomerId = customerId;
        order.Status = status;
        order.PlacedAt = placedAt;
        order.RowVersion = 1;
        order.AssertInvariants();
        return order;
    }
}
