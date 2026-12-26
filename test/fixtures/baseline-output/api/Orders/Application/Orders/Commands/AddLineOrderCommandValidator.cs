// Auto-generated.
using FluentValidation;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Orders.Commands;

public sealed class AddLineOrderCommandValidator : AbstractValidator<AddLineOrderCommand>
{
    public AddLineOrderCommandValidator()
    {
        RuleFor(x => x).Must(x => x.Qty > 0)
            .WithName("Qty")
            .WithMessage("Quantity must be positive")
            .WithErrorCode("Orders.Order.addLine.rule.quantityMustBePositive")
            .WithState(x => new System.Collections.Generic.Dictionary<string, object?> { ["qty"] = x.Qty });
    }
}
