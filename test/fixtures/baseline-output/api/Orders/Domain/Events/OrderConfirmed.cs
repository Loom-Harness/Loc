// Auto-generated.
using System;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Domain.Events;

public sealed record OrderConfirmed(OrderId Order, DateTime At) : IDomainEvent;
