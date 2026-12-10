// Auto-generated.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Api.Orders.Infrastructure.Migrations
{
    // The migration chain of context Orders's tables.  It maps no entity: it owns the
    // chain's migrations (each names it in its [DbContext] attribute) and the
    // chain's own history, "orders"."__EFMigrationsHistory".
    public sealed class OrdersContextMigrations(DbContextOptions<OrdersContextMigrations> options) : DbContext(options)
    {
        public const string HistorySchema = "orders";
    }

    public static class OrdersContextMigrationsRegistration
    {
        public static IServiceCollection AddOrdersContextMigrations(this IServiceCollection services, string? connectionString) =>
            services.AddDbContext<OrdersContextMigrations>(opts =>
                opts.UseNpgsql(connectionString, npgsql =>
                    npgsql.MigrationsHistoryTable("__EFMigrationsHistory", OrdersContextMigrations.HistorySchema)));
    }
}
