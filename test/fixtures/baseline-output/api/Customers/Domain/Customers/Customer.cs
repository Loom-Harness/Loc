// Auto-generated.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using Api.Products.Contracts;
using Api.Orders.Contracts;
using Api.Customers.Contracts;
using Api.Kernel;

namespace Api.Customers.Domain.Customers;

public sealed class Customer
{
    public CustomerId Id { get; private set; }
    public string Username { get; private set; } = default!;
    public string Email { get; private set; } = default!;
    public int Age { get; private set; } = default!;
    public int RowVersion { get; private set; } = default!;

    private readonly List<IDomainEvent> _domainEvents = new();
    public IReadOnlyList<IDomainEvent> DomainEvents => _domainEvents.AsReadOnly();
    private Customer()
    {
        Id = default!;
        Username = default!;
        Email = default!;
        Age = default!;
        RowVersion = default!;
    }

    public string Display => this.Username;
    public string Inspect => "Customer(" + "id: " + this.Id.ToString() + ", " + "username: " + "'" + this.Username + "'" + ", " + "email: " + "'" + this.Email + "'" + ", " + "age: " + this.Age.ToString(System.Globalization.CultureInfo.InvariantCulture) + ", " + "rowVersion: " + this.RowVersion.ToString(System.Globalization.CultureInfo.InvariantCulture) + ")";
    public override string ToString() => Inspect;
    public void Update(string username, string email, int age)
    {
        Username = username;
        Email = email;
        Age = age;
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
        if (!(this.Username != this.Email)) throw new DomainException("Username must differ from email", DomainErrorKind.Invariant, "Customers.Customer.rule.usernameMustDifferFromEmail", "", new System.Collections.Generic.Dictionary<string, object?> { ["email"] = this.Email, ["username"] = this.Username });
        if (!(Regex.IsMatch(this.Username, "^[a-z][a-z0-9_]*$"))) throw new DomainException("Username must be lowercase starting with letter", DomainErrorKind.Invariant, "Customers.Customer.rule.usernameMustBeLowercaseStartingWithLetter", "/username", new System.Collections.Generic.Dictionary<string, object?> { ["username"] = this.Username });
        if (!(this.Username.EnumerateRunes().Count() >= 3 && this.Username.EnumerateRunes().Count() <= 32)) throw new DomainException("Username must be three to thirty two characters", DomainErrorKind.Invariant, "Customers.Customer.rule.usernameMustBeThreeToThirtyTwoCharacters", "/username", new System.Collections.Generic.Dictionary<string, object?> { ["username"] = this.Username });
        if (!(Regex.IsMatch(this.Email, "^[^@]+@[^@]+\\.[^@]+$") && this.Email.EnumerateRunes().Count() <= 120)) throw new DomainException("Email must be valid", DomainErrorKind.Invariant, "Customers.Customer.rule.emailMustBeValid", "", new System.Collections.Generic.Dictionary<string, object?> { ["email"] = this.Email });
        if (!(this.Age >= 18 && this.Age <= 150)) throw new DomainException("Customer must be an adult of realistic age", DomainErrorKind.Invariant, "Customers.Customer.rule.customerMustBeAnAdultOfRealisticAge", "/age", new System.Collections.Generic.Dictionary<string, object?> { ["age"] = this.Age });
    }

    public sealed class State
    {
        public CustomerId Id { get; init; } = default!;
        public string Username { get; init; } = default!;
        public string Email { get; init; } = default!;
        public int Age { get; init; } = default!;
        public int RowVersion { get; init; } = default!;
    }

    public static Customer Restore(State state)
    {
        var customer = new Customer();
        customer.Id = state.Id;
        customer.Username = state.Username;
        customer.Email = state.Email;
        customer.Age = state.Age;
        customer.RowVersion = state.RowVersion;
        customer.AssertInvariants();
        return customer;
    }
    public static Customer Create(string username, string email, int age)
    {
        var customer = new Customer();
        customer.Id = new CustomerId(Guid.CreateVersion7());
        customer.Username = username;
        customer.Email = email;
        customer.Age = age;
        customer.RowVersion = 1;
        customer.AssertInvariants();
        return customer;
    }
}
