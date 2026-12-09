// Auto-generated.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Api.Customers.Infrastructure.Migrations
{
    // The migration chain of context Customers's tables.  It maps no entity: it owns the
    // chain's migrations (each names it in its [DbContext] attribute) and the
    // chain's own history, "customers"."__EFMigrationsHistory".
    public sealed class CustomersContextMigrations(DbContextOptions<CustomersContextMigrations> options) : DbContext(options)
    {
        public const string HistorySchema = "customers";
    }

    public static class CustomersContextMigrationsRegistration
    {
        public static IServiceCollection AddCustomersContextMigrations(this IServiceCollection services, string? connectionString) =>
            services.AddDbContext<CustomersContextMigrations>(opts =>
                opts.UseNpgsql(connectionString, npgsql =>
                    npgsql.MigrationsHistoryTable("__EFMigrationsHistory", CustomersContextMigrations.HistorySchema)));
    }
}
