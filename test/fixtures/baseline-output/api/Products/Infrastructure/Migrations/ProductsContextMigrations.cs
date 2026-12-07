// Auto-generated.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Api.Products.Infrastructure.Migrations
{
    // The migration chain of context Products's tables.  It maps no entity: it owns the
    // chain's migrations (each names it in its [DbContext] attribute) and the
    // chain's own history, "products"."__EFMigrationsHistory".
    public sealed class ProductsContextMigrations(DbContextOptions<ProductsContextMigrations> options) : DbContext(options)
    {
        public const string HistorySchema = "products";
    }

    public static class ProductsContextMigrationsRegistration
    {
        public static IServiceCollection AddProductsContextMigrations(this IServiceCollection services, string? connectionString) =>
            services.AddDbContext<ProductsContextMigrations>(opts =>
                opts.UseNpgsql(connectionString, npgsql =>
                    npgsql.MigrationsHistoryTable("__EFMigrationsHistory", ProductsContextMigrations.HistorySchema)));
    }
}
