// Auto-generated.
using System;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Orders.Domain.Enums;

using Api.Kernel;
namespace Api.Orders.Domain.Events;

public sealed record OrderConfirmed(OrderId Order, DateTime At) : IDomainEvent;
