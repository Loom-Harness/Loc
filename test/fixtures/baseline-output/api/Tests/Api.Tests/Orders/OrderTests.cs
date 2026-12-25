// Auto-generated.  Do not edit by hand.
using System;
using Xunit;
using AwesomeAssertions;
using Api.Orders.Domain.Orders;
using Api.Kernel;
using Api.Orders.Domain.Enums;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;

namespace Api.Tests.Orders;

public sealed class OrderTests
{
    [Fact(DisplayName = "confirming an order with no lines is rejected")]
    public void Confirming_an_order_with_no_lines_is_rejected()
    {
        var order = Order.Create(customerId: "cust-001", status: OrderStatus.Draft, placedAt: DateTime.UtcNow);
        var exception = Assert.ThrowsAny<Exception>(() => { order.Confirm(); });
        Assert.True(exception is DisallowedException or DomainException or ForbiddenException,
            $"expected the domain to reject this call, but it threw: {exception}");
    }

}
