// Auto-generated.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Products.Domain.Products;

public sealed class Product
{
    public ProductId Id { get; private set; }
    public string Sku { get; private set; } = default!;
    public Money Price { get; private set; } = default!;
    public int RowVersion { get; private set; } = default!;

    private readonly List<IDomainEvent> _domainEvents = new();
    public IReadOnlyList<IDomainEvent> DomainEvents => _domainEvents.AsReadOnly();
    private Product()
    {
        Id = default!;
        Sku = default!;
        Price = default!;
        RowVersion = default!;
    }

    public string Display => this.Sku;
    public string Inspect => "Product(" + "id: " + this.Id.ToString() + ", " + "sku: " + "'" + this.Sku + "'" + ", " + "price: " + "Money(" + "amount: " + this.Price.Amount.ToString(System.Globalization.CultureInfo.InvariantCulture) + ", " + "currency: " + this.Price.Currency.ToString() + ")" + ", " + "rowVersion: " + this.RowVersion.ToString(System.Globalization.CultureInfo.InvariantCulture) + ")";
    public override string ToString() => Inspect;
    public void Update(string sku, Money price)
    {
        Sku = sku;
        Price = price;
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
        if (!(this.Sku.Trim().EnumerateRunes().Count() > 0)) throw new DomainException("Sku is required", DomainErrorKind.Invariant, "Products.Product.rule.skuIsRequired", "", new System.Collections.Generic.Dictionary<string, object?> { ["sku"] = this.Sku });
        if (!(Regex.IsMatch(this.Sku, "^[A-Z0-9][A-Z0-9-]*$") && this.Sku.EnumerateRunes().Count() <= 40)) throw new DomainException("Sku must be up to forty uppercase letters digits or dashes", DomainErrorKind.Invariant, "Products.Product.rule.skuMustBeUpToFortyUppercaseLettersDigitsOrDashes", "", new System.Collections.Generic.Dictionary<string, object?> { ["sku"] = this.Sku });
    }

    public sealed class State
    {
        public ProductId Id { get; init; } = default!;
        public string Sku { get; init; } = default!;
        public Money Price { get; init; } = default!;
        public int RowVersion { get; init; } = default!;
    }

    public static Product Restore(State state)
    {
        var product = new Product();
        product.Id = state.Id;
        product.Sku = state.Sku;
        product.Price = state.Price;
        product.RowVersion = state.RowVersion;
        product.AssertInvariants();
        return product;
    }
    public static Product Create(string sku, Money price)
    {
        var product = new Product();
        product.Id = new ProductId(Guid.CreateVersion7());
        product.Sku = sku;
        product.Price = price;
        product.RowVersion = 1;
        product.AssertInvariants();
        return product;
    }
}
