// Auto-generated.
using FluentValidation;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;
using Api.Orders.Domain.Enums;

namespace Api.Orders.Application.Orders.Commands;

public sealed class UpdateCommandValidator : AbstractValidator<UpdateCommand>
{
    public UpdateCommandValidator()
    {
        RuleFor(x => x).Must(x => !x.PatchedKeys.Contains("customerId") || (x.CustomerId.Trim().EnumerateRunes().Count() > 0))
            .WithName("CustomerId")
            .WithMessage("Customer id is required")
            .WithErrorCode("Orders.Order.rule.customerIdIsRequired")
            .WithState(x => new System.Collections.Generic.Dictionary<string, object?> { ["customerId"] = x.CustomerId });
    }
}
