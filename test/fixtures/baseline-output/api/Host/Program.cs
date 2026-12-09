// Auto-generated.
using System.Text.Json;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using FluentValidation;
using Api.CatalogApi.Controllers;
using Api.SalesApi.Controllers;
using Api.CustomerMgmtApi.Controllers;
using Api.Platform.Http;
using Api.Kernel;
using Api.Products.Infrastructure;
using Api.Orders.Infrastructure;
using Api.Customers.Infrastructure;
using Api.Platform.Persistence;
using Api.Platform.Events;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using Prometheus;

// Every statement sits in this one block, so nothing it declares is a
// top-level local: C# puts a top-level local in scope in every unit of the
// project, where a model type of the same name would resolve to it (CS8801).
{
var builder = WebApplication.CreateBuilder(args);

// A native `dotnet run` listens on the deployable's declared port.  The image
// sets ASPNETCORE_URLS, and --urls / ASPNETCORE_HTTP_PORTS still win here.
if (string.IsNullOrEmpty(builder.Configuration["urls"]) && string.IsNullOrEmpty(builder.Configuration["http_ports"]))
{
    builder.WebHost.UseUrls("http://localhost:8080");
}

// Fail fast on a missing connection string.  Without this an unset
// ConnectionStrings__Default surfaces as a confusing
// "Cannot open connection" mid-request; we'd rather die at boot
// with a clear pointer to the env var.
{
    var connectionString = builder.Configuration.GetConnectionString("Default");
    if (string.IsNullOrWhiteSpace(connectionString))
    {
        throw new InvalidOperationException(
            "Missing connection string 'Default'. Set ConnectionStrings__Default " +
            "in the environment or appsettings.Development.json.");
    }
}

// Structured JSON logs in the shared envelope (JsonLineFormatter): one line
// per inbound request from RequestLoggingMiddleware, with the request frame's
// ids (request_id/scope_id/trace_id/span_id) read off the log scope.
builder.Logging.ClearProviders();
builder.Logging.AddConsole(opts => opts.FormatterName = global::Api.Platform.Observability.JsonLineFormatter.FormatterName)
    .AddConsoleFormatter<global::Api.Platform.Observability.JsonLineFormatter, Microsoft.Extensions.Logging.Console.ConsoleFormatterOptions>();
// The catalog request_end line is the per-request record; the framework's
// own per-request chatter stays at Warning and above.
builder.Logging.AddFilter("Microsoft.AspNetCore", Microsoft.Extensions.Logging.LogLevel.Warning);
// Runtime log-level knob — read LOG_LEVEL (default "info") and map the
// catalog levels (trace/debug/info/warn/error) onto ASP.NET Core's
// LogLevel.  Distinct from the generate-time --trace switch.
builder.Logging.SetMinimumLevel((System.Environment.GetEnvironmentVariable("LOG_LEVEL") ?? "info").ToLowerInvariant() switch
{
    "trace" => Microsoft.Extensions.Logging.LogLevel.Trace,
    "debug" => Microsoft.Extensions.Logging.LogLevel.Debug,
    "warn" => Microsoft.Extensions.Logging.LogLevel.Warning,
    "error" => Microsoft.Extensions.Logging.LogLevel.Error,
    _ => Microsoft.Extensions.Logging.LogLevel.Information,
});

// OpenTelemetry tracing.  AspNetCore instrumentation gives a SERVER
// span per request (so Activity.Current.TraceId is populated on every request
// — RequestContextMiddleware stamps the loom.* ids onto it and threads
// trace_id/span_id onto the log scope).  The span is EXPORTED via OTLP/HTTP
// only when OTEL_EXPORTER_OTLP_ENDPOINT is set (the compose stack points it at
// the bundled jaeger collector); no endpoint, no exporter.
builder.Services.AddOpenTelemetry()
    .ConfigureResource(r => r.AddService(
        System.Environment.GetEnvironmentVariable("OTEL_SERVICE_NAME") ?? "Api"))
    .WithTracing(t =>
    {
        t.AddAspNetCoreInstrumentation();
        var otlpEndpoint = System.Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT");
        if (!string.IsNullOrWhiteSpace(otlpEndpoint))
        {
            t.AddOtlpExporter(o =>
            {
                o.Endpoint = new System.Uri($"{otlpEndpoint.TrimEnd('/')}/v1/traces");
                o.Protocol = OpenTelemetry.Exporter.OtlpExportProtocol.HttpProtobuf;
            });
        }
    });

// Per-request HTTP log.  ASP.NET Core's built-in middleware records
// method/path on entry and status/duration on exit.  Combined with
// the JSON formatter above, every request shows up as a structured
// log line with the framework's TraceId field for correlation.
builder.Services.AddHttpLogging(opts =>
{
    opts.LoggingFields =
        Microsoft.AspNetCore.HttpLogging.HttpLoggingFields.RequestMethod |
        Microsoft.AspNetCore.HttpLogging.HttpLoggingFields.RequestPath |
        Microsoft.AspNetCore.HttpLogging.HttpLoggingFields.ResponseStatusCode |
        Microsoft.AspNetCore.HttpLogging.HttpLoggingFields.Duration;
});

// Every runtime context runs on the request's one storage session: one
// connection, one transaction, one commit.
builder.Services.AddScoped<Api.Platform.Persistence.StorageSession>();
builder.Services.AddSingleton(new Api.Platform.Persistence.SessionContextTypes([typeof(Api.Products.Infrastructure.ProductsDbContext), typeof(Api.Orders.Infrastructure.OrdersDbContext), typeof(Api.Customers.Infrastructure.CustomersDbContext), typeof(PlatformDbContext)]));
builder.Services.AddSingleton<Api.Platform.Persistence.SessionTransactionInterceptor>();
builder.Services.AddDbContext<Api.Products.Infrastructure.ProductsDbContext>((sp, opts) =>
{
    opts.UseNpgsql(sp.GetRequiredService<Api.Platform.Persistence.StorageSession>().Connection);
    opts.AddInterceptors(sp.GetRequiredService<Api.Platform.Persistence.SessionTransactionInterceptor>());
});
builder.Services.AddDbContext<Api.Orders.Infrastructure.OrdersDbContext>((sp, opts) =>
{
    opts.UseNpgsql(sp.GetRequiredService<Api.Platform.Persistence.StorageSession>().Connection);
    opts.AddInterceptors(sp.GetRequiredService<Api.Platform.Persistence.SessionTransactionInterceptor>());
});
builder.Services.AddDbContext<Api.Customers.Infrastructure.CustomersDbContext>((sp, opts) =>
{
    opts.UseNpgsql(sp.GetRequiredService<Api.Platform.Persistence.StorageSession>().Connection);
    opts.AddInterceptors(sp.GetRequiredService<Api.Platform.Persistence.SessionTransactionInterceptor>());
});
builder.Services.AddDbContext<PlatformDbContext>((sp, opts) =>
{
    opts.UseNpgsql(sp.GetRequiredService<Api.Platform.Persistence.StorageSession>().Connection);
    opts.AddInterceptors(sp.GetRequiredService<Api.Platform.Persistence.SessionTransactionInterceptor>());
});

// The migration chains: each DbContext migrates one chain against its own
// __EFMigrationsHistory (a context's in the context's schema).
Api.Products.Infrastructure.Migrations.ProductsContextMigrationsRegistration.AddProductsContextMigrations(builder.Services, builder.Configuration.GetConnectionString("Default"));
Api.Orders.Infrastructure.Migrations.OrdersContextMigrationsRegistration.AddOrdersContextMigrations(builder.Services, builder.Configuration.GetConnectionString("Default"));
Api.Customers.Infrastructure.Migrations.CustomersContextMigrationsRegistration.AddCustomersContextMigrations(builder.Services, builder.Configuration.GetConnectionString("Default"));

// Mediator (martinothamar/Mediator) — source-generated, free to use.
builder.Services.AddMediator(opts =>
{
    opts.ServiceLifetime = ServiceLifetime.Scoped;
    opts.Assemblies = [typeof(HostAssemblyMarker), typeof(global::Api.Products.ProductsModule), typeof(global::Api.Orders.OrdersModule), typeof(global::Api.Customers.CustomersModule)];
});

// FluentValidation — wire-boundary validators emitted per command in
// Application/<Aggregate>/Commands/<Cmd>CommandValidator.cs.  The
// pipeline behavior runs them before each handler; failures throw
// FluentValidation.ValidationException, which DomainExceptionFilter
// converts to a 400 with a structured `failures` array.  The
// existing domain-layer AssertInvariants() stays as the floor.
builder.Services.AddValidatorsFromAssemblies([typeof(Program).Assembly, typeof(global::Api.Products.ProductsModule).Assembly, typeof(global::Api.Orders.OrdersModule).Assembly, typeof(global::Api.Customers.CustomersModule).Assembly]);
builder.Services.AddScoped(
    typeof(Mediator.IPipelineBehavior<,>),
    typeof(Api.Platform.Application.ValidationBehavior<,>));

// Domain event dispatch — default no-op; replace in tests / production.
builder.Services.AddSingleton<IDomainEventDispatcher, NoopDomainEventDispatcher>();

builder.Services.AddScoped<Api.Products.Domain.Products.IProductRepository, Api.Products.Infrastructure.Repositories.ProductRepository>();
builder.Services.AddScoped<Api.Orders.Domain.Orders.IOrderRepository, Api.Orders.Infrastructure.Repositories.OrderRepository>();
builder.Services.AddScoped<Api.Customers.Domain.Customers.ICustomerRepository, Api.Customers.Infrastructure.Repositories.CustomerRepository>();
// Domain persistence ports — EF adapters over the scoped PlatformDbContext.
builder.Services.AddScoped<Api.Kernel.IUnitOfWork, Api.Platform.Persistence.EfUnitOfWork>();
builder.Services.AddScoped(typeof(Api.Kernel.IWorkflowEventStore<>), typeof(Api.Platform.Persistence.EfWorkflowEventStore<>));
builder.Services.AddScoped(typeof(Api.Kernel.ISagaStateStore<>), typeof(Api.Platform.Persistence.EfSagaStateStore<>));
builder.Services.AddScoped(typeof(Api.Kernel.IReadModelStore<>), typeof(Api.Platform.Persistence.EfReadModelStore<>));



builder.Services.AddControllers(opts =>
{
    // The unparseable-`{id}` guard (F22) — a RESOURCE filter, so it runs after
    // routing but BEFORE model binding, which is the only window in which the
    // path parameter can be judged ahead of the media-type check that otherwise
    // answers 415 and never looks at it.  FIRST, ahead of DomainExceptionFilter:
    // an identifier that cannot be parsed is not a domain outcome, and there is
    // nothing for the later filter to map.
    opts.Filters.Add<MalformedPathIdFilter>();
    opts.Filters.Add<DomainExceptionFilter>();
}).AddJsonOptions(opts =>
{
    // camelCase property names match the Hono backend's wire shape;
    // the cross-platform OpenAPI cross-check would diff otherwise.
    opts.JsonSerializerOptions.PropertyNamingPolicy =
        JsonNamingPolicy.CamelCase;
    opts.JsonSerializerOptions.DictionaryKeyPolicy =
        JsonNamingPolicy.CamelCase;
    // Enums cross the wire as their member name ("Public"), not the
    // ordinal — matching Hono/Phoenix.  Swashbuckle detects this
    // converter and emits a named string-enum schema for each enum type.
    opts.JsonSerializerOptions.Converters.Add(
        new System.Text.Json.Serialization.JsonStringEnumConverter());
    // Canonical ISO-8601 UTC instants: trim trailing zero fractional
    // seconds so an instant with no sub-second part serializes as "…00Z" (not
    // System.Text.Json's fixed 7-digit "…00.0000000Z"), matching the node /
    // Python / Java backends.  Business DTOs carry datetime as a pre-formatted
    // wire string; this covers any raw DateTime a controller serializes.
    opts.JsonSerializerOptions.Converters.Add(
        new Api.Platform.Serialization.CanonicalInstantJsonConverter());
    opts.JsonSerializerOptions.Converters.Add(
        new Api.Platform.Serialization.CanonicalInstantOffsetJsonConverter());
    // An int literal past Int32 names itself (RS-42), so ValidationProblem
    // answers it as a 422 at the field instead of a 400 for the body.
    opts.JsonSerializerOptions.Converters.Add(
        new Api.Platform.Serialization.Int32RangeJsonConverter());
})
.AddApplicationPart(typeof(global::Api.CatalogApi.CatalogApiModule).Assembly)
.AddApplicationPart(typeof(global::Api.SalesApi.SalesApiModule).Assembly)
.AddApplicationPart(typeof(global::Api.CustomerMgmtApi.CustomerMgmtApiModule).Assembly);

// Model binding + DataAnnotations run BEFORE any controller action, so a
// request they reject never reaches DomainExceptionFilter and MVC answers it
// with its OWN ValidationProblemDetails — a different `type`, a different
// title, `errors` as an object-of-arrays, `traceId` on the body, and 400
// where the sibling backends answer 422.  Route it through the emitted
// contract instead (Api/ValidationProblem.cs), so one validation shape reaches
// the wire no matter which layer rejected the request.
builder.Services.Configure<ApiBehaviorOptions>(opts =>
{
    opts.InvalidModelStateResponseFactory = Api.Platform.Http.ValidationProblem.FromModelState;
});

// The framework produces ProblemDetails of its own for the faults it answers
// without reaching a controller at all — 415 being the common one.  Those
// carry the rfc9110 `type` URI (not `about:blank`), no `detail`, no
// `instance`, and a `traceId` on the body that every backend here moved to
// the x-request-id header.  Normalise them to the emitted envelope; the
// customizer is a no-op on responses already built in that shape.
builder.Services.AddProblemDetails(opts =>
{
    opts.CustomizeProblemDetails = ctx =>
    {
        var status = ctx.ProblemDetails.Status ?? ctx.HttpContext.Response.StatusCode;
        ctx.ProblemDetails.Type = "about:blank";
        ctx.ProblemDetails.Status = status;
        ctx.ProblemDetails.Title ??= ReasonPhrases.GetReasonPhrase(status);
        // A 415 carries the one sentence every backend sends for it (RS-39).
        if (status == 415) ctx.ProblemDetails.Detail = "Content-Type must be application/json";
        ctx.ProblemDetails.Detail ??= ctx.ProblemDetails.Title;
        ctx.ProblemDetails.Instance ??= ctx.HttpContext.Request.Path;
        ctx.ProblemDetails.Extensions["code"] = Api.Platform.Http.ProblemCodes.ForStatus(status);
        ctx.ProblemDetails.Extensions.Remove("traceId");
    };
});

// Minimal-API JSON options — the /health + /ready probes (and the /auth/me
// session probe when auth is on) and any raw datetime a minimal endpoint
// returns serialize through ConfigureHttpJsonOptions rather than the MVC
// AddJsonOptions above.  Register the canonical instant converters here too so
// their wire matches the controllers' (temporal round-trip parity).
builder.Services.ConfigureHttpJsonOptions(opts =>
{
    opts.SerializerOptions.Converters.Add(
        new Api.Platform.Serialization.CanonicalInstantJsonConverter());
    opts.SerializerOptions.Converters.Add(
        new Api.Platform.Serialization.CanonicalInstantOffsetJsonConverter());
});

// CORS: the compose stack sets CORS_ORIGIN to the frontend origin(s) — a
// comma-separated allowlist (env vars are a Configuration source).  When set,
// only those origins are allowed (with credentials, so the session cookie
// flows cross-origin).  When unset, the fallback is permissive AllowAnyOrigin
// ONLY for an auth-less system; an auth-bearing system configures no origins
// (denies cross-origin) by default.  Pin Program.cs in .loomignore to tighten.
var corsOrigins = (builder.Configuration["CORS_ORIGIN"] ?? "")
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
builder.Services.AddCors(opts =>
{
    opts.AddDefaultPolicy(p =>
    {
        if (corsOrigins.Length > 0)
        {
            p.WithOrigins(corsOrigins).AllowCredentials().AllowAnyHeader().AllowAnyMethod();
        }
        else
        {
            p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();
        }
    });
});

// OpenAPI spec generation — Swashbuckle reflects over controllers and
// emits the spec at /openapi.json (aligned across every backend so the
// cross-platform contract check diffs a single well-known path).
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(c =>
{
    // Document name "openapi" + the UseSwagger RouteTemplate below place the
    // spec at /openapi.json (not Swashbuckle's default /swagger/v1/swagger.json).
    c.SwaggerDoc("openapi", new() { Title = "Api", Version = "v1" });
    // One component per value object (`Dims`, not DimsRequest + DimsResponse),
    // as the other backends publish.
    c.DocumentFilter<ValueObjectSchemaMergeFilter>();
    // Required members come from source metadata: a response record's
    // `[property: Required]`, a `[JsonRequired]` member, and a request
    // record's class-level `[SwaggerSchema(Required = …)]` (a positional
    // record's `[Required]` sits on the constructor parameter, which the
    // schema generator does not read).  Non-nullable reference types publish as
    // non-nullable.
    c.SupportNonNullableReferenceTypes();
    c.EnableAnnotations();
    // A union is a `[JsonPolymorphic]` record family: it publishes as `oneOf`
    // over its `[JsonDerivedType]` arms, discriminated by the `type` tag the
    // serializer writes.  Only the declared arms are subtypes, so an ordinary
    // class hierarchy is not published as a union.
    c.UseOneOfForPolymorphism();
    c.SelectSubTypesUsing(t => t
        .GetCustomAttributes(typeof(System.Text.Json.Serialization.JsonDerivedTypeAttribute), false)
        .Cast<System.Text.Json.Serialization.JsonDerivedTypeAttribute>()
        .Select(a => a.DerivedType));
    c.SelectDiscriminatorNameUsing(t => (t
        .GetCustomAttributes(typeof(System.Text.Json.Serialization.JsonPolymorphicAttribute), false)
        .FirstOrDefault() as System.Text.Json.Serialization.JsonPolymorphicAttribute)?.TypeDiscriminatorPropertyName);
    c.SelectDiscriminatorValueUsing(sub => sub.BaseType?
        .GetCustomAttributes(typeof(System.Text.Json.Serialization.JsonDerivedTypeAttribute), false)
        .Cast<System.Text.Json.Serialization.JsonDerivedTypeAttribute>()
        .FirstOrDefault(a => a.DerivedType == sub)?.TypeDiscriminator?.ToString());
    // operationId parity: the generated controller action method names are
    // the PascalCase of the shared operationId (createProject, allProject,
    // getProjectById, …).  Lower-casing the first char yields the exact
    // camelCase operationId Hono/Phoenix emit, so client codegen function
    // names line up.  Returns null for framework endpoints with no action.
    c.CustomOperationIds(apiDesc =>
    {
        var action = apiDesc.ActionDescriptor.RouteValues.TryGetValue("action", out var a) ? a : null;
        return string.IsNullOrEmpty(action)
            ? null
            : char.ToLowerInvariant(action[0]) + action.Substring(1);
    });
    // Schema-name parity for the paged carrier: the generic
    // Paged<XResponse> return would otherwise get Swashbuckle's default
    // "PagedXResponse" component name — but Hono/Phoenix/Java/Python all name
    // the envelope "<Agg>Paged" (e.g. EngineerPaged).  Map the generic back to
    // that canonical name so the OpenAPI schema set matches cross-backend
    // (conformance-parity).  Every other type keeps its short type name.
    c.CustomSchemaIds(t =>
    {
        if (t.IsGenericType && t.GetGenericTypeDefinition().Name.StartsWith("Paged", StringComparison.Ordinal))
        {
            var inner = t.GetGenericArguments()[0].Name;
            var stem = inner.EndsWith("Response", StringComparison.Ordinal) ? inner.Substring(0, inner.Length - "Response".Length) : inner;
            return stem + "Paged";
        }
        // The documented problem body is published as the RFC 7807
        // `ProblemDetails` component every backend names.
        if (t == typeof(global::Api.Platform.Http.ProblemResponse)) return "ProblemDetails";
        // A success arm of a union whose error arms answer as problems is
        // published under the success union's name: `<Union>Success_<Tag>`.
        if (t.BaseType is { IsAbstract: true } success && success.BaseType is { } union
            && success.Name == union.Name + "Success" && t.Name.StartsWith(union.Name + "_", StringComparison.Ordinal))
            return string.Concat(success.Name, t.Name.AsSpan(union.Name.Length));
        return t.Name;
    });
});

var app = builder.Build();

// Boot-time DB-connect retry: a database that is not reachable YET is
// retried up to 10 attempts with capped exponential backoff before the
// schema step, so a late db no longer kills the container on first boot.
static async Task WaitForDatabaseAsync(Func<Task> probe, Microsoft.Extensions.Logging.ILogger _log)
{
    const int maxAttempts = 10;
    for (var attempt = 1; ; attempt++)
    {
        try
        {
            await probe();
            return;
        }
        catch (Exception dbError) when (attempt < maxAttempts && IsTransientDbError(dbError))
        {
            var delayMs = Math.Min(500 * (1 << (attempt - 1)), 10000);
            _log.LogWarning("{Event} attempt={Attempt} max_attempts={MaxAttempts} delay_ms={DelayMs} error={Error}", "db_connect_retry", attempt, maxAttempts, delayMs, dbError.Message);
            await Task.Delay(delayMs);
        }
    }

    static bool IsTransientDbError(Exception error)
    {
        for (var e = error; e is not null; e = e.InnerException)
        {
            if (e is Npgsql.NpgsqlException { IsTransient: true } || e is System.Net.Sockets.SocketException)
            {
                return true;
            }
        }
        return false;
    }
}
// Apply pending EF Core migrations before serving traffic, chain by chain:
// the deployable's own chain, then each context's.  Idempotent — EF tracks
// each chain's applied versions in that chain's __EFMigrationsHistory.  Runs
// synchronously at startup so the schema is current on first request.
// Bracketed with the catalog migration-lifecycle events (observability.md)
// — same event names + level Hono/Python emit.  EF exposes the pending
// migration ids before applying them, so we can emit migration_applied
// per id (no cheap per-migration duration, so duration_ms is omitted).
using (var migrationScope = app.Services.CreateScope())
{
    var db = migrationScope.ServiceProvider.GetRequiredService<PlatformDbContext>();
    var migrationLog = migrationScope.ServiceProvider
        .GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>()
        .CreateLogger("Migrations");
    await WaitForDatabaseAsync(
        async () =>
        {
            var probe = db.Database.GetDbConnection();
            await probe.OpenAsync();
            await probe.CloseAsync();
        },
        migrationLog);
    var migrationChains = new Microsoft.EntityFrameworkCore.DbContext[]
    {
        migrationScope.ServiceProvider.GetRequiredService<global::Api.Products.Infrastructure.Migrations.ProductsContextMigrations>(),
        migrationScope.ServiceProvider.GetRequiredService<global::Api.Orders.Infrastructure.Migrations.OrdersContextMigrations>(),
        migrationScope.ServiceProvider.GetRequiredService<global::Api.Customers.Infrastructure.Migrations.CustomersContextMigrations>(),
    };
    var pendingMigrations = migrationChains.SelectMany(chain => chain.Database.GetPendingMigrations()).ToList();
    migrationLog.LogInformation("{Event} count={Count}", "migrations_starting", pendingMigrations.Count);
    try
    {
        foreach (var chain in migrationChains)
        {
            chain.Database.Migrate();
        }
        foreach (var migrationId in pendingMigrations)
        {
            migrationLog.LogInformation("{Event} id={Id} name={Name}", "migration_applied", migrationId, migrationId);
        }
        migrationLog.LogInformation("{Event} applied={Applied}", "migrations_complete", pendingMigrations.Count);
    }
    catch (Exception migrationError)
    {
        migrationLog.LogError(migrationError, "{Event} error={Error}", "migration_failed", (migrationError as Npgsql.PostgresException ?? migrationError.InnerException as Npgsql.PostgresException) is { } pgError ? $"{pgError.SqlState}: {pgError.MessageText} detail: {pgError.Detail} constraint: {pgError.ConstraintName}" : migrationError.Message);
        throw;
    }
}

// Catalog server-lifecycle events.  Same event names + level Hono and
// Phoenix emit so a cross-backend dashboard pivots on one identity.
// A separate logger keeps these lines distinct from per-request
// middleware lines in the structured stream.
var lifecycleLog = app.Services.GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>()
    .CreateLogger("Lifecycle");
var listenPort = builder.Configuration["PORT"]
    ?? System.Environment.GetEnvironmentVariable("PORT")
    ?? "8080";
var appEnv = app.Environment.EnvironmentName ?? "Production";
lifecycleLog.LogInformation("{Event} port={Port} env={Env}", "server_starting", listenPort, appEnv);
{
    var lifetime = app.Services.GetRequiredService<Microsoft.Extensions.Hosting.IHostApplicationLifetime>();
    lifetime.ApplicationStarted.Register(() =>
        lifecycleLog.LogInformation("{Event} port={Port}", "server_listening", listenPort));
    lifetime.ApplicationStopping.Register(() =>
        lifecycleLog.LogInformation("{Event} signal={Signal}", "server_shutdown", "SIGTERM"));
    lifetime.ApplicationStopped.Register(() =>
        lifecycleLog.LogInformation("{Event}", "server_drained"));
}

// Dev-only state reset for the emitted e2e suite.  Mapped ONLY with an
// explicit TEST_RESET=1 AND a TEST_RESET_TOKEN, so this surface
// does not exist in a real deployment.  See docs/tools.md.
var testResetToken = System.Environment.GetEnvironmentVariable("TEST_RESET_TOKEN") ?? "";
if (System.Environment.GetEnvironmentVariable("TEST_RESET") == "1" && testResetToken.Length == 0)
{
    app.Logger.LogWarning("TEST_RESET=1 but TEST_RESET_TOKEN is unset; /__test/reset is NOT mapped.");
}
if (System.Environment.GetEnvironmentVariable("TEST_RESET") == "1" && testResetToken.Length > 0)
{
    app.MapPost("/__test/reset", async (HttpRequest request, PlatformDbContext db, IServiceProvider sp, CancellationToken cancellationToken) =>
    {
        if (!System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(
                System.Text.Encoding.UTF8.GetBytes(request.Headers["x-test-reset-token"].ToString()),
                System.Text.Encoding.UTF8.GetBytes(testResetToken)))
        {
            return Results.Json(
                new { status = "forbidden", detail = "missing or wrong reset token" },
                statusCode: 403);
        }
        var conn = db.Database.GetDbConnection();
        if (conn.State != System.Data.ConnectionState.Open)
        {
            await conn.OpenAsync(cancellationToken);
        }
        // Tables are discovered at runtime, so the reset also reaches what the
        // model does not describe but the backend creates (the outbox,
        // materialized projections, the seed marker) and cannot drift from a
        // migration chain that has moved on.  Every backend's migration ledger
        // is excluded — losing one replays the whole chain on the next boot.
        var targets = new System.Collections.Generic.List<string>();
        await using (var find = conn.CreateCommand())
        {
            find.CommandText = "select schemaname, tablename from pg_tables where schemaname not in ('pg_catalog', 'information_schema', 'pgboss') and tablename not in ('_timer_runs', '_timer', '_migrations', '__drizzle_migrations', '__EFMigrationsHistory', 'schema_migrations', 'flyway_schema_history')";
            await using var reader = await find.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                targets.Add($"\"{reader.GetString(0)}\".\"{reader.GetString(1)}\"");
            }
        }
        if (targets.Count > 0)
        {
            // One statement for the whole set: CASCADE must see every table at
            // once or a foreign key makes the order significant, and RESTART
            // IDENTITY puts sequences back so a generated id is stable across
            // runs.
            await using var truncate = conn.CreateCommand();
            truncate.CommandText =
                $"truncate table {string.Join(", ", targets)} restart identity cascade";
            await truncate.ExecuteNonQueryAsync(cancellationToken);
        }
        _ = sp;
        return Results.Ok(new { status = "reset", tables = targets.Count });
    // ExcludeFromDescription() keeps this out of the OpenAPI contract.  ASP.NET
    // documents a MapPost by default, and that document is what the 5-way
    // parity cross-check compares — so without this the reset shows up as an
    // operation only .NET has, which is exactly how it was caught.  The other
    // backends spell the same exclusion their own way (FastAPI
    // include_in_schema=False, springdoc @Hidden); node and elixir derive their
    // documents from the model, so neither ever sees this route.
    }).ExcludeFromDescription();
}
// Liveness probe — cheap, no I/O.  K8s livenessProbe / docker-compose
// healthcheck use this to decide "is the process alive?".  A DB blip
// must NOT mark the pod not-alive (that restarts the container and
// amplifies the outage), which is why DB-touching checks live on
// /ready instead.
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
// Readiness probe — pings the DB.  K8s readinessProbe uses this to
// decide "should I send traffic to this pod?".  Returns 503 with a
// one-line cause when the DB is unreachable so operators see the
// reason in the probe log instead of having to exec into the pod.
app.MapGet("/ready", async (PlatformDbContext db, CancellationToken cancellationToken) =>
{
    try
    {
        var ok = await db.Database.CanConnectAsync(cancellationToken);
        return ok
            ? Results.Ok(new { status = "ready" })
            : Results.Json(
                new { status = "not_ready", error = "database unreachable" },
                statusCode: 503);
    }
    catch (Exception ex)
    {
        return Results.Json(
            new { status = "not_ready", error = ex.Message },
            statusCode: 503);
    }
});
// Prometheus scrape target — prometheus-net's MapMetrics serves the default
// registry (the .NET runtime + process metrics it auto-collects, plus the
// http_requests_total / http_request_duration_seconds recorded by
// RequestLoggingMiddleware) as the text exposition at /metrics.
app.MapMetrics();
// Baseline security headers on every response (API answers, problem
// documents, the OpenAPI document, the embedded SPA).  Strict-Transport-
// Security only while SECURE_TRANSPORT is on (the default); the local compose
// stack serves plain http and turns it off.
var secureTransport = (Environment.GetEnvironmentVariable("SECURE_TRANSPORT") ?? "").Trim().ToLowerInvariant()
    is not ("false" or "0" or "off" or "no");
app.Use(async (HttpContext http, RequestDelegate next) =>
{
    http.Response.OnStarting(() =>
    {
        var headers = http.Response.Headers;
        headers["X-Content-Type-Options"] = "nosniff";
        headers["X-Frame-Options"] = "DENY";
        headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
        headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()";
        if (secureTransport) headers["Strict-Transport-Security"] = "max-age=31536000";
        return Task.CompletedTask;
    });
    await next(http);
});
// Ambient execution context — births the RequestContext (correlation id,
// locale, start time, scope id) and opens the root frame.  Mounted FIRST so
// the frame covers the entire pipeline: the request log below rides its
// scope_id (the cross-backend observability envelope — every backend carries
// scope_id on the request bracket), and bypassed (/health) + unauthenticated
// paths are covered too.  See Middleware/RequestContextMiddleware.cs.
app.UseMiddleware<Api.Platform.Middleware.RequestContextMiddleware>();
// Catalog-identity request log — emits the cross-backend
// request_start / request_end events (same envelope shape Hono
// and Phoenix produce).  Mounted FIRST so its Stopwatch covers the
// full pipeline (auth, routing, controller body, serialization).
// See Middleware/RequestLoggingMiddleware.cs.
app.UseMiddleware<Api.Platform.Middleware.RequestLoggingMiddleware>();
// HTTP logging middleware — pairs with AddHttpLogging above.
// Mounted before the auth + business pipelines so every request is
// logged regardless of whether it reached a controller.  Coexists
// with the catalog middleware above (the framework line and the
// catalog line are both useful; dashboards filter on the catalog).
app.UseHttpLogging();
// FRAMEWORK-originated client faults — an unmatched route (404), an
// a method the route does not serve (405), a media type it cannot read
// (415).  Routing
// refuses these before any controller runs, so DomainExceptionFilter's RFC
// 7807 responder never sees them and ASP.NET Core answers with an EMPTY
// body: a bodiless second error contract on a wire that already committed to
// application/problem+json.  UseStatusCodePages fills ONLY responses that
// have no body of their own, so every domain answer above passes through
// untouched.  Mounted before routing so it wraps the whole downstream
// pipeline.
// (The lambda's parameter is typed explicitly: UseStatusCodePages also has an
// Action<IApplicationBuilder> overload, which an untyped lambda binds to.)
app.UseStatusCodePages(async (StatusCodeContext statusCodeContext) =>
{
    var http = statusCodeContext.HttpContext;
    var status = http.Response.StatusCode;
    var title = ReasonPhrases.GetReasonPhrase(status);
    // RFC 7807 asks `detail` for an explanation specific to THIS occurrence.
    // The reason phrase just repeats `title`; the cross-backend wire golden
    // showed it as the one member still diverging once the statuses converged.
    var detail = status switch
    {
        404 => $"no route for {http.Request.Method} {http.Request.Path}",
        405 => $"method {http.Request.Method} is not supported for {http.Request.Path}",
        _ => title,
    };
    lifecycleLog.LogWarning("{Event} error={Error} status={Status}", "client_error", title, status);
    await http.Response.WriteAsJsonAsync(new ProblemDetails
    {
        Type = "about:blank",
        Title = title,
        Status = status,
        Detail = detail,
        Instance = http.Request.Path,
        Extensions = { ["code"] = Api.Platform.Http.ProblemCodes.ForStatus(status) },
    }, (JsonSerializerOptions?)null, "application/problem+json");
});
app.UseCors();
// An EMPTY request body is the empty JSON object (RS-39) — see
// Middleware/EmptyJsonBodyMiddleware.cs.  Ahead of routing's endpoints so
// model binding sees the normalised body.
app.UseMiddleware<Api.Platform.Middleware.EmptyJsonBodyMiddleware>();
// Serve the spec at /openapi.json (documentName "openapi" → "{documentName}.json").
app.UseSwagger(c => c.RouteTemplate = "{documentName}.json");
app.MapControllers();


app.Run();
}

/// <summary>Names the host assembly to Mediator's handler scan: the synthesized
/// <c>Program</c> type is not a stable anchor for the host's own handlers.</summary>
public sealed class HostAssemblyMarker
{
}
