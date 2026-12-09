import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import type { BoundedContextIR, FieldIR } from "../../../ir/types/loom-ir.js";
import { contextStaticSubpathRoutes } from "../../../ir/util/api-surface.js";
import { readPortsForOperation } from "../../../ir/util/domain-service-read-ports.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import { wireStatus } from "../../../ir/util/wire-policy.js";
import { AUTH_BASE_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import { DEV_AUTH_DISABLED_LOG, DEV_AUTH_ENV } from "../../../util/dev-claims.js";
import { plural, upperFirst } from "../../../util/naming.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import {
  BASELINE_SECURITY_HEADERS,
  HSTS_HEADER,
  SECURE_TRANSPORT_ENV,
  SECURE_TRANSPORT_OFF_VALUES,
} from "../../../util/security-headers.js";
import {
  resetTableDiscoverySql,
  TEST_RESET_ENV,
  TEST_RESET_HEADER,
  TEST_RESET_PATH,
  TEST_RESET_TOKEN_ENV,
} from "../../../util/test-reset.js";
import type { BootRequiredSetting } from "../../_auth/boot-required.js";
import {
  DEBIAN_CERTS_BLOCK,
  NODE_CERTS_BLOCK,
  NPM_INSTALL_BLOCK,
} from "../../_docker/node-stage.js";
import { csNsRef, csUsing } from "../../_imports/dotnet.js";
import { BOOT_DB_RETRY } from "../../_obs/boot-db-retry.js";
import { renderDotnetLogCall, renderDotnetLogCallWithException } from "../../_obs/render-dotnet.js";
import { OTEL_ENDPOINT_ENV, OTEL_SERVICE_NAME_ENV } from "../../_obs/tracing.js";
import { DOTNET_RUNTIME } from "../../_symbols/plan.js";
import { csInstantWire } from "../codec-spelling.js";
import { CS, CS_NAME } from "../cs-symbols.js";
import { hatchActivitySource } from "../hatch-wrapper.js";
import { HOST_CSPROJ, ROLE_ROOT } from "../layout.js";
import type { SchemaIdOverride } from "../schema-ids.js";
import { csFixedDetail, csSentence } from "../wire-policy-cs.js";
import { emitsBaseReader } from "./base-reader.js";
import { cachedRepositoryTypes, renderCacheRepositoryRegistration } from "./by-id-cache.js";
import { DAPPER_PROJECT_DEPS, renderDapperConnectionSetup } from "./dapper.js";
import type { EfMigrationChain } from "./migrations.js";
import { handlersUseUnitOfWork } from "./persistence-ports.js";

// Program.cs is top-level statements, not a class — so the renderer's
// `_log.` prefix becomes `lifecycleLog.`.  When the call sits inside a
// `Register(() => ...)` lambda body the trailing `;` would close the
// lambda too early; `asLifecycleExpr` strips it.
function asLifecycleStmt(rendered: string): string {
  return rendered.replace("_log.", "lifecycleLog.");
}
function asLifecycleExpr(rendered: string): string {
  return asLifecycleStmt(rendered).replace(/;\s*$/, "");
}
// Inside the migration scope the catalog renderer's `_log.` field
// becomes the locally-created `migrationLog.`.
function asMigrationStmt(rendered: string): string {
  return rendered.replace("_log.", "migrationLog.");
}

/** The `error` field of the boot `migration_failed` line.  A failing
 *  migration statement surfaces as an Npgsql `PostgresException` (directly or
 *  one level wrapped); its SQLSTATE, server message and constraint name say
 *  WHICH statement broke and why, so they are spelled out rather than left to
 *  the stack trace.  `Detail` is included as-is: Npgsql redacts it unless the
 *  connection string opts into `Include Error Detail`, and the redaction notice
 *  names that switch. */
const DOTNET_MIGRATION_ERROR_EXPR =
  '(migrationError as Npgsql.PostgresException ?? migrationError.InnerException as Npgsql.PostgresException) is { } pgError ? $"{pgError.SqlState}: {pgError.MessageText} detail: {pgError.Detail} constraint: {pgError.ConstraintName}" : migrationError.Message';

/** The model binds these auth settings to env(…), so there is no fallback:
 *  the service refuses to boot without them rather than answer every request
 *  with a 401.  Logged before the host exists, so the catalog line is written
 *  straight to stdout in the shared envelope. */
function dotnetBootRequiredAuth(required: readonly BootRequiredSetting[]): string {
  if (required.length === 0) return "";
  const rows = required
    .map(
      (r) =>
        `    (${JSON.stringify(r.setting)}, new[] { ${r.vars.map((v) => JSON.stringify(v)).join(", ")} }),`,
    )
    .join("\n");
  return `
// The model binds these auth settings to env(…), so there is no fallback:
// refuse to boot without them rather than answer every request with a 401.
foreach (var (setting, vars) in new (string, string[])[]
{
${rows}
})
{
    if (!vars.Any(v => !string.IsNullOrEmpty(Environment.GetEnvironmentVariable(v))))
    {
        Console.Out.WriteLine(System.Text.Json.JsonSerializer.Serialize(new Dictionary<string, string>
        {
            ["ts"] = ${csInstantWire(`${CS_NAME.DateTime}.UtcNow`)},
            ["level"] = "error",
            ["event"] = "config_missing",
            ["setting"] = setting,
            ["vars"] = string.Join(", ", vars),
        }));
        Console.Out.Flush();
        Environment.Exit(1);
    }
}
`;
}

/** The boot-time DB-connect wait (`BOOT_DB_RETRY`) — a local function of
 *  Program.cs's statement block.  It retries the caller's connect
 *  probe with capped exponential backoff while Npgsql reports the failure as
 *  transient (connection refused / DNS / "starting up"); anything else, and
 *  the last attempt, rethrow.  The probe opens a RAW connection so EF's
 *  execution strategy never re-wraps the transient error, but the inner chain
 *  is walked regardless. */
function renderDotnetBootDbWait(): string {
  const { maxAttempts, baseDelayMs, maxDelayMs } = BOOT_DB_RETRY;
  return lines(
    "// Boot-time DB-connect retry: a database that is not reachable YET is",
    `// retried up to ${maxAttempts} attempts with capped exponential backoff before the`,
    "// schema step, so a late db no longer kills the container on first boot.",
    `static async Task ${DOTNET_RUNTIME.waitForDatabase}(Func<Task> probe, Microsoft.Extensions.Logging.ILogger _log)`,
    "{",
    `    const int maxAttempts = ${maxAttempts};`,
    "    for (var attempt = 1; ; attempt++)",
    "    {",
    "        try",
    "        {",
    "            await probe();",
    "            return;",
    "        }",
    "        catch (Exception dbError) when (attempt < maxAttempts && IsTransientDbError(dbError))",
    "        {",
    `            var delayMs = Math.Min(${baseDelayMs} * (1 << (attempt - 1)), ${maxDelayMs});`,
    `            ${renderDotnetLogCall("dbConnectRetry", [
      { name: "attempt", valueExpr: "attempt" },
      { name: "max_attempts", valueExpr: "maxAttempts" },
      { name: "delay_ms", valueExpr: "delayMs" },
      { name: "error", valueExpr: "dbError.Message" },
    ])}`,
    "            await Task.Delay(delayMs);",
    "        }",
    "    }",
    "",
    "    static bool IsTransientDbError(Exception error)",
    "    {",
    "        for (var e = error; e is not null; e = e.InnerException)",
    "        {",
    "            if (e is Npgsql.NpgsqlException { IsTransient: true } || e is System.Net.Sockets.SocketException)",
    "            {",
    "                return true;",
    "            }",
    "        }",
    "        return false;",
    "    }",
    "}",
  );
}

// Program.cs hosting + DI registration, plus the project + Dockerfile +
// .dockerignore boilerplate.  Pure substitution templates — no
// iteration tricks.

export function renderProgram(
  ctx: BoundedContextIR,
  ns: string,
  options?: {
    /** The deployable's declared port: a `dotnet run` with no URL configured
     *  listens there.  Absent (the per-context legacy mode) leaves Kestrel's
     *  own default. */
    nativePort?: number;
    authRequired?: boolean;
    /** Declared `user { … }` fields, in declaration order — the shape
     *  `/auth/me` projects (#2548).  Empty/absent when the deployable has no
     *  auth. */
    userFields?: readonly FieldIR[];
    usesValidators?: boolean;
    /** True when the project emits `Api/ValueObjectSchemaMergeFilter.cs` (one
     *  published component per value object); registers it LAST. */
    voMergeFilter?: boolean;
    /** When true, at least one aggregate carries `flags.isAuditable`
     *  (any aggregate has contextStamps from one or more macros).
     *  Program.cs registers the `AuditableInterceptor` and attaches
     *  it to DbContextOptions so stamping happens at SaveChanges
     *  time without per-aggregate handler code. */
    usesStamping?: boolean;
    /** Each hosted context's runtime `DbContext`, registered beside the
     *  platform's on the storage session. */
    runtimeDbContexts?: readonly string[];
    /** The marker type of each context and api assembly (`layout.ts`). */
    assemblyMarkers?: { contexts: readonly string[]; apis: readonly string[] };
    /** Fullstack-dotnet flag: when true, the deployable hosts an
     *  embedded React SPA from `wwwroot/`.  Adds `UseDefaultFiles` +
     *  `UseStaticFiles` middleware and a `MapFallbackToFile` so SPA
     *  client-side routes load `index.html` while controller routes
     *  (now under `/api/*`, see `routePrefix` in the api template)
     *  match first.  Off for backend-only .NET. */
    hasEmbeddedSpa?: boolean;
    /** When true, the deployable's `Migrations/` directory carries
     *  EF Core Migration classes (one per `MigrationsIR`).  Program.cs
     *  adds a `Database.Migrate()` call at startup (idempotent — EF
     *  tracks applied versions in `__EFMigrationsHistory`) and
     *  configures the DbContext to suppress the
     *  `PendingModelChangesWarning` that fires because our
     *  ModelSnapshot stub is intentionally empty. */
    hasMigrations?: boolean;
    /** The migration chains' DbContexts, in apply order (`emitDotnetMigrations`):
     *  each is registered through its extension and migrated at boot, against
     *  its own `__EFMigrationsHistory`. */
    efMigrationChains?: readonly EfMigrationChain[];
    /** When true (a `seed` block is present), adds a `Seed.RunSeeds(...)`
     *  startup call after `Database.Migrate()` (database-seeding.md). */
    hasSeeds?: boolean;
    /** When true, register `ExecutionContextBehavior` (a Mediator
     *  pipeline behaviour) so the request-scoped ILogger reaches the
     *  domain layer via `DomainLog.Current` (the RequestContext logger
     *  slice) — used by --trace-injected trace calls in aggregate
     *  methods.  Off keeps Program.cs free of the registration entirely. */
    emitTrace?: boolean;
    /** When true, the deployable has channel-routed event subscriptions, so
     *  Program.cs registers the in-process Mediator-notification dispatcher
     *  (instead of the no-op) and `IDomainEvent` is a Mediator notification. */
    hasSubscriptions?: boolean;
    /** The cached by-id reads of the deployable: each one's repository is
     *  registered behind its eviction decorator. */
    byIdCaches?: readonly CachedByIdRead[];
    /** Transactional outbox (docs/channels.md): registers the
     *  outbox-wrapping dispatcher + the relay BackgroundService.  Implies
     *  hasSubscriptions. */
    hasOutbox?: boolean;
    /** Some workflow handler claims in the consumer inbox: registers
     *  `IConsumerInbox` (`src/ir/plan/consumer-inbox.ts`). */
    consumerInbox?: boolean;
    /** The deployable carries the consumer inbox: registers its
     *  `InboxPurgeService`. */
    inboxPurge?: boolean;
    /** Realtime SSE wire (channels.md Part I): registers the RealtimeHub
     *  singleton, wraps the registered dispatcher in the RealtimeDomainEvent
     *  Dispatcher tee, and maps GET /api/realtime/events. */
    hasRealtime?: boolean;
    /** Rooms + policy-derived routing v1 (channels.md): the realtime context is
     *  tenant-owned, so the SSE endpoint derives the connecting principal's
     *  tenant (off the ambient RequestContext, never a client value) and joins
     *  its room via `hub.Subscribe(tenant)`.  Off ⇒ the broadcast `Subscribe()`. */
    realtimeRoomScoped?: boolean;
    /** The `User` property the room key is read from — the bound `tenancy by
     *  user.<claim>`, Pascal-cased.  Read only under `realtimeRoomScoped`; the
     *  ROW column `TenantId` is NOT a valid default here (the two names differ
     *  whenever the claim is not called `tenantId`). */
    realtimeTenantClaim?: string;
    /** Persistence selection (D-REALIZATION-AXES `persistence:`): when true,
     *  the deployable uses Dapper — Program.cs registers an `NpgsqlDataSource`
     *  (not a `DbContext`) and applies its versioned migrations via `DbSchema` at
     *  startup instead of EF migrations. */
    usingDapper?: boolean;
    /** Per-operation audit (audit-and-logging.md): registers the scoped
     *  `IAuditWriter` → `AuditWriter` the audited command handlers depend on
     *  to stage audit rows onto the request unit of work. */
    hasAudit?: boolean;
    /** Entity history (docs/audit.md): registers the scoped
     *  `IAuditHistoryReader` → `AuditHistoryReader` the derived
     *  `Get<Agg>HistoryQuery` handlers read the trail through. */
    hasHistory?: boolean;
    /** OIDC turnkey auth (D-AUTH-OIDC): the system declares an `auth { oidc }`
     *  block, so register the generated `OidcUserVerifier` (last-wins over the
     *  dev stub).  Implies `authRequired`. */
    oidc?: boolean;
    /** The env(…)-bound auth settings the service refuses to boot without. */
    bootRequiredAuth?: readonly BootRequiredSetting[];
    /** Field-level provenance (provenance.md): like `hasAudit`, its history
     *  rows stamp the per-dispatch frame's scope / parent ids, so it also
     *  forces the `ExecutionContextBehavior` frame-opener to be registered. */
    hasProvenance?: boolean;
    /** A typed in-system call to an `auth: required` callee forwards the
     *  caller's credential: hand `ApiClients` the request accessor at startup.
     *  Implies `authRequired`. */
    forwardCallerCredential?: boolean;
    /** TimerSource scheduling (scheduling.md, M-T4.1): fully-qualified
     *  `<Pascal>TimerService` type names to register as hosted services (one
     *  `AddHostedService<…>()` per owned timer).  Empty ⇒ no registration, so
     *  a timer-free deployable's Program.cs stays byte-identical. */
    timerServices?: string[];
    /** Broker channels (M-T4.4): the deployable wires a broker-bound
     *  channelSource — register the ChannelTransports singleton and wrap the
     *  dispatcher chain in the publish tee (design §4 delivery uniformity). */
    hasChannels?: boolean;
    /** M-T4.4: the workflow-less durable-broker producer shape — the
     *  outbox dispatcher wraps the Noop (no in-process dispatcher exists), so
     *  register the Noop concretely instead of the InProcess scoped line. */
    outboxNoopInner?: boolean;
    /** A hosted reactor subscribes to a carried event — start the consumer
     *  BackgroundService feeding envelopes into the in-process dispatch. */
    hasChannelConsumers?: boolean;
    /** TimerSource durable scheduling (scheduling.md): the deployable
     *  owns at least one `cron:` timer, so wire Hangfire (`AddHangfire` +
     *  `AddHangfireServer`, Hangfire.PostgreSql storage) + register its recurring
     *  jobs.  `every:`-only + timer-free deployables leave this false — no
     *  Hangfire, byte-identical. */
    hangfireCronTimers?: boolean;
    /** The `AddScoped<…Job>()` DI lines for the Hangfire cron-job classes. */
    hangfireJobDiRegistrations?: string[];
    /** The `RecurringJob.AddOrUpdate<…>(…)` lines (run after `app.Build()`). */
    hangfireRecurringRegistrations?: string[];
    /** Dapper persistence-port DI (M-T6.9): the CLOSED `AddScoped<…>` binding
     *  lines for the workflow / projection / event-store adapters.  Computed in
     *  index.ts (it holds the pre-merge context names the event stores key
     *  off).  Consumed only when `usingDapper` — the EF path uses open generics. */
    dapperPortRegistrations?: string[];
    /** Dapper connection `search_path` — `public` then every schema the
     *  migrations put this deployable's tables in (`dapperSearchPath`).
     *  Consumed only when `usingDapper`. */
    dapperSearchPath?: string[];
    /** File upload/download (M-T1.2): fully-qualified raw-bytes helper method
     *  references for the bound objectStore, so Program.cs maps root
     *  `POST /files` + `GET /files/{key}` over them.  Undefined ⇒ no File field,
     *  no routes (byte-identical). */
    fileUpload?: { putBytes: string; getBytes: string };
    /** OpenAPI schema-id overrides for the wire DTO short names that collide
     *  across this project's per-aggregate namespaces (F14, `schema-ids.ts`).
     *  Empty/absent ⇒ Program.cs keeps the bare `return t.Name;` fallback and
     *  emits no dictionary (byte-identical to a collision-free project). */
    schemaIdOverrides?: readonly SchemaIdOverride[];
  },
): string {
  // Schema-id collision guard (F14).  Two aggregates each emit their own
  // `Application.<Aggregates>.Requests` / `.Responses` namespace, so a value
  // object used by both produces two CLR types with the same SHORT name.
  // Swashbuckle's default schemaId selector is that short name and a collision
  // THROWS — `GET /openapi.json` 500s and the deployable publishes no contract
  // at all.  Only the genuinely colliding types are re-mapped (keyed by CLR
  // full name, computed at emit time in `schema-ids.ts`); every other type
  // keeps its short name so the component set stays comparable with the four
  // other backends.  No collision ⇒ both fragments are empty.
  const schemaOverrides = options?.schemaIdOverrides ?? [];
  const schemaIdDictionary =
    schemaOverrides.length === 0
      ? ""
      : `    // Wire DTO short names this project emits in more than one namespace
    // (a value object shared by two aggregates).  Swashbuckle would throw on
    // the duplicate schemaId and fail the WHOLE document, so each colliding
    // type publishes its owning namespace's qualified id instead.
    var collidingSchemaIds = new Dictionary<string, string>(StringComparer.Ordinal)
    {
${schemaOverrides.map((o) => `        ["${o.clrFullName}"] = "${o.schemaId}",\n`).join("")}    };
`;
  const schemaIdLookup =
    schemaOverrides.length === 0
      ? ""
      : `        if (t.FullName is not null && collidingSchemaIds.TryGetValue(t.FullName, out var qualified))
        {
            return qualified;
        }
`;
  const authRequired = !!options?.authRequired;
  const oidc = !!options?.oidc;
  const usesValidators = !!options?.usesValidators;
  const usesStamping = !!options?.usesStamping;
  const markerContexts = options?.assemblyMarkers?.contexts ?? [];
  const markerApis = options?.assemblyMarkers?.apis ?? [];
  const hasEmbeddedSpa = !!options?.hasEmbeddedSpa;
  const hasMigrations = !!options?.hasMigrations;
  const efChains = options?.efMigrationChains ?? [];
  // Each migration chain's DbContext, registered through its own extension.
  const efChainRegistrations =
    !options?.usingDapper && efChains.length > 0
      ? `\n\n// The migration chains: each DbContext migrates one chain against its own\n// __EFMigrationsHistory (a context's in the context's schema).\n${efChains
          .map(
            (c) =>
              `${ns}.${ROLE_ROOT.Migrations}.${c.contextClass}Registration.${c.register}(builder.Services, builder.Configuration.GetConnectionString("Default"));`,
          )
          .join("\n")}`
      : "";
  const efChainResolves = efChains
    .map(
      (c) =>
        `        migrationScope.ServiceProvider.GetRequiredService<global::${ns}.${ROLE_ROOT.Migrations}.${c.contextClass}>(),`,
    )
    .join("\n");
  // In-process dispatch (channels.md): when the deployable has channel-routed
  // subscriptions, register the Mediator-notification dispatcher (Scoped — it
  // depends on the scoped IMediator) so emitted events reach their reactor /
  // starter handlers.  Otherwise the default no-op stands (byte-identical).
  // Realtime SSE wire (channels.md Part I): the RealtimeDomainEventDispatcher
  // tee wraps whichever core dispatcher is outermost, so every dispatched
  // event also reaches GET /api/realtime/events.  The hub singleton is shared
  // with the SSE endpoint.  With broker channels wired the chain is
  // ChannelPublishTee → Realtime → [Outbox →] InProcess/Noop — the broker tee
  // stays outermost, the realtime tee sees each event exactly once (an
  // outbox-durable broadcast event streams at dispatch time; the relay
  // redelivers only to handlers).
  const hasRealtime = !!options?.hasRealtime;
  const realtimeRoomScoped = !!options?.realtimeRoomScoped;
  const realtimeHubRegistration = hasRealtime
    ? `\nbuilder.Services.AddSingleton<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>();`
    : "";
  // Rooms + policy-derived routing v1 (channels.md): a tenant-owned realtime
  // context scopes delivery per tenant, so the connection joins the verified
  // principal's tenant room (off the ambient RequestContext — never a
  // client-supplied value; an unauthenticated connection joins no room).  The
  // untenanted wire keeps the broadcast `Subscribe()`.
  const realtimeTenantClaim = options?.realtimeTenantClaim ?? "";
  const realtimeSubscribe = realtimeRoomScoped
    ? `var tenant = ${ns}.${ROLE_ROOT.Domain}.Common.RequestContext.Current?.CurrentUser is { } __rtUser ? __rtUser.${realtimeTenantClaim}.ToString() : null;
    var (id, reader) = hub.Subscribe(tenant);`
    : "var (id, reader) = hub.Subscribe();";
  // The SSE endpoint — one long-lived text/event-stream per browser connection,
  // with a 15s keep-alive ping.  Reads frames off the hub's per-client channel;
  // `WhenAny` a 15s timer so an idle stream still pings.
  const realtimeEndpoint = hasRealtime
    ? `// Realtime SSE wire (channels.md Part I): GET /api/realtime/events streams
// broadcast-channel events to connected browsers (\${API_BASE_URL}/realtime/events).
app.MapGet("/api/realtime/events", async (HttpContext http, ${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub hub, CancellationToken cancellationToken) =>
{
    http.Response.Headers.ContentType = "text/event-stream";
    http.Response.Headers.CacheControl = "no-cache";
    ${realtimeSubscribe}
    try
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            var readTask = reader.ReadAsync(cancellationToken).AsTask();
            var completed = await Task.WhenAny(readTask, Task.Delay(TimeSpan.FromSeconds(15), cancellationToken));
            if (completed == readTask)
            {
                await http.Response.WriteAsync(await readTask, cancellationToken);
            }
            else
            {
                await http.Response.WriteAsync("event: ping\\ndata: \\n\\n", cancellationToken);
            }
            await http.Response.Body.FlushAsync(cancellationToken);
        }
    }
    catch (OperationCanceledException) { }
    finally { hub.Unsubscribe(id); }
}).ExcludeFromDescription();
`
    : "";
  // File upload/download (M-T1.2): root POST /files (multipart) stores the raw
  // bytes via the bound objectStore's adapter and returns a FileRef; GET streams
  // it back with its contentType.  Root-mounted (not /api) to match the frontend
  // api-client (`api.upload("/files")`, `FileRef.url = "/files/<key>"`) and Hono.
  const fileUpload = options?.fileUpload;
  const fileRoutesEndpoint = fileUpload
    ? `// File upload/download — root /files over the bound objectStore.
app.MapPost("/files", async (IFormFile? file, HttpContext http, ILogger<${ns}.${ROLE_ROOT.Api}.DomainExceptionFilter> log) =>
{
    if (file is null) return ${ns}.${ROLE_ROOT.Api}.DomainExceptionFilter.MissingFilePartProblem(http, log);
    var key = Guid.NewGuid().ToString();
    using var ms = new MemoryStream();
    await file.CopyToAsync(ms);
    var bytes = ms.ToArray();
    var contentType = string.IsNullOrEmpty(file.ContentType) ? "application/octet-stream" : file.ContentType;
    await ${fileUpload.putBytes}(key, bytes, contentType);
    return Results.Json(new { url = "/files/" + key, key, contentType, size = bytes.Length }, statusCode: 201);
}).DisableAntiforgery();
app.MapGet("/files/{key}", async (string key, HttpContext http, ILogger<${ns}.${ROLE_ROOT.Api}.DomainExceptionFilter> log) =>
{
    var obj = await ${fileUpload.getBytes}(key);
    // An absent object answers the app's ONE 404 envelope.  A minimal
    // API is outside MVC, so a throw here would never reach
    // DomainExceptionFilter; NotFoundProblem is that filter's own responder,
    // called directly, so the body, the status (incl. the httpStatus NotFound
    // override), the x-request-id header, the catalog event and the fault
    // counter are all the ones every other absent read produces.
    return obj is null
        ? ${ns}.${ROLE_ROOT.Api}.DomainExceptionFilter.NotFoundProblem(http, log, ${csSentence("not-found", "File {key}")})
        : Results.File(obj.Value.Bytes, obj.Value.ContentType);
});
`
    : "";
  // Non-channel, non-realtime core registration (byte-identical to the
  // pre-realtime output for systems using neither feature).
  const innerRegistration = options?.hasOutbox
    ? `// Domain event dispatch — durable events (channels with retention: log | work)\n// are recorded in ${RUNTIME_TABLES.outbox} by the outbox dispatcher and delivered by the\n// relay BackgroundService (at-least-once); ephemeral events dispatch inline.\n${
        options?.outboxNoopInner
          ? "builder.Services.AddSingleton<NoopDomainEventDispatcher>();"
          : "builder.Services.AddScoped<InProcessDomainEventDispatcher>();"
      }\nbuilder.Services.AddScoped<IDomainEventDispatcher, OutboxDomainEventDispatcher>();\nbuilder.Services.AddHostedService<OutboxRelayService>();`
    : options?.hasSubscriptions
      ? `// Domain event dispatch — in-process Mediator-notification dispatcher.\nbuilder.Services.AddScoped<IDomainEventDispatcher, InProcessDomainEventDispatcher>();`
      : `// Domain event dispatch — default no-op; replace in tests / production.\nbuilder.Services.AddSingleton<IDomainEventDispatcher, NoopDomainEventDispatcher>();`;
  // Realtime-teed core registration: the realtime tee is registered as the
  // IDomainEventDispatcher over the concrete core (byte-identical to the
  // realtime slice's output for channel-less systems).
  const realtimeRegistration = options?.hasOutbox
    ? `// Domain event dispatch — durable events (channels with retention: log | work)\n// are recorded in ${RUNTIME_TABLES.outbox} by the outbox dispatcher and delivered by the\n// relay BackgroundService (at-least-once); ephemeral events dispatch inline.\nbuilder.Services.AddScoped<InProcessDomainEventDispatcher>();\nbuilder.Services.AddScoped<OutboxDomainEventDispatcher>();\nbuilder.Services.AddScoped<IDomainEventDispatcher>(sp =>\n    new RealtimeDomainEventDispatcher(sp.GetRequiredService<OutboxDomainEventDispatcher>(), sp.GetRequiredService<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>()));\nbuilder.Services.AddHostedService<OutboxRelayService>();`
    : options?.hasSubscriptions
      ? `// Domain event dispatch — in-process Mediator-notification dispatcher, teed to the realtime wire.\nbuilder.Services.AddScoped<InProcessDomainEventDispatcher>();\nbuilder.Services.AddScoped<IDomainEventDispatcher>(sp =>\n    new RealtimeDomainEventDispatcher(sp.GetRequiredService<InProcessDomainEventDispatcher>(), sp.GetRequiredService<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>()));`
      : `// Domain event dispatch — no-op inner, teed to the realtime SSE wire.\nbuilder.Services.AddSingleton<NoopDomainEventDispatcher>();\nbuilder.Services.AddSingleton<IDomainEventDispatcher>(sp =>\n    new RealtimeDomainEventDispatcher(sp.GetRequiredService<NoopDomainEventDispatcher>(), sp.GetRequiredService<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>()));`;
  // Channels + realtime: every dispatcher registers as its CONCRETE type (the
  // realtime tee via factory), and the ChannelPublishTeeDispatcher — whose
  // typed inner is the realtime tee — is the sole IDomainEventDispatcher.
  const realtimeConcreteRegistration = options?.hasOutbox
    ? `// Domain event dispatch — durable events relay via the outbox; the realtime\n// tee wraps the outbox dispatcher; the broker tee (below) is outermost.\n${
        options?.outboxNoopInner
          ? "builder.Services.AddSingleton<NoopDomainEventDispatcher>();"
          : "builder.Services.AddScoped<InProcessDomainEventDispatcher>();"
      }\nbuilder.Services.AddScoped<OutboxDomainEventDispatcher>();\nbuilder.Services.AddScoped<RealtimeDomainEventDispatcher>(sp =>\n    new RealtimeDomainEventDispatcher(sp.GetRequiredService<OutboxDomainEventDispatcher>(), sp.GetRequiredService<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>()));\nbuilder.Services.AddHostedService<OutboxRelayService>();`
    : options?.hasSubscriptions
      ? `// Domain event dispatch — in-process Mediator-notification dispatcher, teed\n// to the realtime wire; the broker tee (below) is outermost.\nbuilder.Services.AddScoped<InProcessDomainEventDispatcher>();\nbuilder.Services.AddScoped<RealtimeDomainEventDispatcher>(sp =>\n    new RealtimeDomainEventDispatcher(sp.GetRequiredService<InProcessDomainEventDispatcher>(), sp.GetRequiredService<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>()));`
      : `// Domain event dispatch — no-op inner, teed to the realtime SSE wire; the\n// broker tee (below) is outermost.\nbuilder.Services.AddSingleton<NoopDomainEventDispatcher>();\nbuilder.Services.AddSingleton<RealtimeDomainEventDispatcher>(sp =>\n    new RealtimeDomainEventDispatcher(sp.GetRequiredService<NoopDomainEventDispatcher>(), sp.GetRequiredService<${ns}.${ROLE_ROOT.Infrastructure}.Realtime.RealtimeHub>()));`;
  const channelTeeSuffix = `\n// Broker channel transport (channels.md): the publish tee routes\n// broker-bound events to the broker (design §4 — co-located consumers\n// receive them via the subscription, not a local shortcut).\nbuilder.Services.AddSingleton<ChannelTransports>();\nbuilder.Services.AddScoped<IDomainEventDispatcher, ChannelPublishTeeDispatcher>();${
    options?.hasChannelConsumers
      ? "\nbuilder.Services.AddHostedService<ChannelConsumerService>();"
      : ""
  }`;
  // Broker channels (M-T4.4): the publish tee becomes the outermost
  // IDomainEventDispatcher (its ctor takes the concrete inner), the shared
  // transports register once, and — where reactors live — the consumer loop
  // runs as a hosted service feeding the in-process dispatch.
  const dispatcherRegistration = options?.hasChannels
    ? hasRealtime
      ? `${realtimeConcreteRegistration}${channelTeeSuffix}`
      : `${innerRegistration
          .split("\n")
          .map((l) =>
            l.startsWith("builder.Services.AddScoped<IDomainEventDispatcher") ||
            l.startsWith("builder.Services.AddSingleton<IDomainEventDispatcher")
              ? l
                  .replace("AddScoped<IDomainEventDispatcher, ", "AddScoped<")
                  .replace("AddSingleton<IDomainEventDispatcher, ", "AddSingleton<")
                  .replace(">();", ">();")
              : l,
          )
          .join("\n")}${channelTeeSuffix}`
    : hasRealtime
      ? realtimeRegistration
      : innerRegistration;
  const hasSeeds = !!options?.hasSeeds;
  const usingDapper = !!options?.usingDapper;
  // TimerSource scheduling (scheduling.md, M-T4.1): one hosted
  // `<Pascal>TimerService` per owned timer, each ticking on its cadence and
  // dispatching through the in-process dispatcher above.  Empty ⇒ no lines, so
  // a timer-free deployable's Program.cs stays byte-identical.
  const timerServices = options?.timerServices ?? [];
  const timerRegistrations =
    timerServices.length > 0
      ? `\n// TimerSource \`every:\` schedulers (scheduling.md) — one hosted BackgroundService\n// per sub-minute timer; each takes a transaction-scoped advisory lock (single-fire\n// across replicas) and dispatches its tick through the in-process dispatcher.\n${timerServices
          .map((fqn) => `builder.Services.AddHostedService<${fqn}>();`)
          .join("\n")}`
      : "";
  // TimerSource `cron:` schedulers (scheduling.md) run on Hangfire with
  // Hangfire.PostgreSql storage: the recurring-job scheduler is store-coordinated
  // (single-fire across replicas), retries a failed job with backoff, and fires an
  // overdue recurring job on server start (native missed-run replay).
  const hangfireCronTimers = !!options?.hangfireCronTimers;
  const hangfireJobDiRegistrations = options?.hangfireJobDiRegistrations ?? [];
  const hangfireRecurringRegistrations = options?.hangfireRecurringRegistrations ?? [];
  const hangfireDiBlock = hangfireCronTimers
    ? `\n// Durable cron timers (scheduling.md) — Hangfire + Hangfire.PostgreSql.\n// The storage schema is created automatically on first use.\nbuilder.Services${csNsRef("Hangfire")}.AddHangfire(cfg => cfg\n    .SetDataCompatibilityLevel(CompatibilityLevel.Version_180)\n    .UseSimpleAssemblyNameTypeSerializer()\n    .UseRecommendedSerializerSettings()\n    ${csNsRef("Hangfire.PostgreSql")}.UsePostgreSqlStorage(o => o.UseNpgsqlConnection(builder.Configuration.GetConnectionString("Default"))));\nbuilder.Services.AddHangfireServer();\n${hangfireJobDiRegistrations.join("\n")}`
    : "";
  const hangfireRecurringBlock = hangfireCronTimers
    ? `\n// Register the durable cron timerSources as Hangfire recurring jobs (standard\n// 5-field cron).  Uses the service-based IRecurringJobManager (the static\n// RecurringJob API needs JobStorage.Current, unset on the DI path).  AddOrUpdate\n// is idempotent per stable id — re-registers on boot.\nusing (var hangfireScope = app.Services.CreateScope())\n{\n    var recurring = hangfireScope.ServiceProvider.GetRequiredService<IRecurringJobManager>();\n${hangfireRecurringRegistrations.join("\n")}\n}\n`
    : "";
  // Dapper resolves the singleton NpgsqlDataSource directly (no per-request
  // scope needed); the EF path scopes an AppDbContext.  The domain-`Create`
  // seed path resolves its repositories off the same provider either way.
  const seedBlock = hasSeeds
    ? usingDapper
      ? `
// Apply first-boot seed data after the schema is ensured (database-seeding.md).
// Ship-once per dataset via the ${RUNTIME_TABLES.seed} marker; idempotent across boots.
// A scope resolves the domain path's scoped I<Agg>Repository (the singleton
// NpgsqlDataSource resolves off it too).
using (var seedScope = app.Services.CreateScope())
{
    var seedDb = seedScope.ServiceProvider.GetRequiredService<${CS.NpgsqlDataSource}>();
    await ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Seed.RunSeeds(seedDb, seedScope.ServiceProvider);
}
`
      : `
// Apply first-boot seed data after migrations (database-seeding.md).
// Ship-once per dataset via the ${RUNTIME_TABLES.seed} marker; idempotent across boots.
using (var seedScope = app.Services.CreateScope())
{
    var seedDb = seedScope.ServiceProvider.GetRequiredService<AppDbContext>();
    await ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Seed.RunSeeds(seedDb, seedScope.ServiceProvider);
}
`
    : "";
  // Dev-only state reset for the emitted e2e suite (`src/util/test-reset.ts`).
  //
  // The endpoint is mapped inside a runtime `if`, so unless an operator sets
  // BOTH TEST_RESET=1 and a TEST_RESET_TOKEN the route does not exist
  // and a request falls through to ASP.NET's own not-found handling having
  // touched nothing.  Nothing is inferred from ASPNETCORE_ENVIRONMENT (finding
  // H-30: an implied default exposed an unauthenticated truncate), and the
  // generated compose file does not opt in.  Each request must carry the token
  // in `x-test-reset-token`, compared with FixedTimeEquals; otherwise 403.
  //
  // Both persistence adapters reach the same ADO.NET connection: EF Core hands
  // one over through `Database.GetDbConnection()`, the Dapper path opens one
  // off the NpgsqlDataSource.  Only those two lines diverge, so the handler
  // body below is shared.
  const testResetBlock = `// Dev-only state reset for the emitted e2e suite.  Mapped ONLY with an
// explicit ${TEST_RESET_ENV}=1 AND a ${TEST_RESET_TOKEN_ENV}, so this surface
// does not exist in a real deployment.  See docs/tools.md.
var ${DOTNET_RUNTIME.testResetToken} = System.Environment.GetEnvironmentVariable("${TEST_RESET_TOKEN_ENV}") ?? "";
if (System.Environment.GetEnvironmentVariable("${TEST_RESET_ENV}") == "1" && ${DOTNET_RUNTIME.testResetToken}.Length == 0)
{
    app.Logger.LogWarning("${TEST_RESET_ENV}=1 but ${TEST_RESET_TOKEN_ENV} is unset; ${TEST_RESET_PATH} is NOT mapped.");
}
if (System.Environment.GetEnvironmentVariable("${TEST_RESET_ENV}") == "1" && ${DOTNET_RUNTIME.testResetToken}.Length > 0)
{
    app.MapPost("${TEST_RESET_PATH}", async (HttpRequest request, ${
      usingDapper ? "NpgsqlDataSource db" : "AppDbContext db"
    }, IServiceProvider sp, CancellationToken cancellationToken) =>
    {
        if (!System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(
                System.Text.Encoding.UTF8.GetBytes(request.Headers["${TEST_RESET_HEADER}"].ToString()),
                System.Text.Encoding.UTF8.GetBytes(${DOTNET_RUNTIME.testResetToken})))
        {
            return Results.Json(
                new { status = "forbidden", detail = "missing or wrong reset token" },
                statusCode: 403);
        }
${
  usingDapper
    ? "        await using var conn = await db.OpenConnectionAsync(cancellationToken);"
    : `        var conn = db.Database.GetDbConnection();
        if (conn.State != System.Data.ConnectionState.Open)
        {
            await conn.OpenAsync(cancellationToken);
        }`
}
        // Tables are discovered at runtime, so the reset also reaches what the
        // model does not describe but the backend creates (the outbox,
        // materialized projections, the seed marker) and cannot drift from a
        // migration chain that has moved on.  Every backend's migration ledger
        // is excluded — losing one replays the whole chain on the next boot.
        var targets = new System.Collections.Generic.List<string>();
        await using (var find = conn.CreateCommand())
        {
            find.CommandText = ${JSON.stringify(resetTableDiscoverySql())};
            await using var reader = await find.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                targets.Add($"\\"{reader.GetString(0)}\\".\\"{reader.GetString(1)}\\"");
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
${
  hasSeeds
    ? `        // The truncate took ${RUNTIME_TABLES.seed} with it, so this re-applies the
        // declared seed data: a reset restores the just-migrated-AND-seeded
        // state, not an empty database.
        using (var seedScope = sp.CreateScope())
        {
            var seedDb = seedScope.ServiceProvider.GetRequiredService<${
              usingDapper ? "NpgsqlDataSource" : "AppDbContext"
            }>();
            await ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Seed.RunSeeds(
                seedDb, seedScope.ServiceProvider, cancellationToken);
        }`
    : "        _ = sp;"
}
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
`;
  const emitTrace = !!options?.emitTrace;
  const repoRegistrations = ctx.aggregates
    // An abstract base registers its polymorphic reader exactly when one is
    // emitted (`emitsBaseReader`): every TPC base and every TPH root.
    .filter((a) => !a.isAbstract || emitsBaseReader(a, ctx.aggregates))
    .map((a) => {
      const cached = options?.byIdCaches?.find((r) => r.aggregate === a.name);
      if (cached) {
        const { iface, impl } = cachedRepositoryTypes(cached, ns);
        return renderCacheRepositoryRegistration(cached, ns, iface, impl);
      }
      return `builder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.${plural(a.name)}.I${a.name}Repository, ${ns}.${ROLE_ROOT.Infrastructure}.Repositories.${a.name}Repository>();`;
    })
    .join("\n");

  // Reading-tier domain services (domain-services.md rev. 4): a
  // `reading` service is a DI'd `sealed class` (it injects an
  // I<Aggregate>Repository per read-port), so it must be registered as a scoped
  // service the orchestrating workflow handler can inject.  A `pure` service is
  // a static class — nothing to register.  Leading newline keeps Program.cs
  // byte-identical when no reading service is present.
  const readingServiceRegistrations = (ctx.domainServices ?? [])
    .filter((svc) => svc.operations.some((op) => readPortsForOperation(op).length > 0))
    .map(
      (svc) =>
        `builder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Services.${upperFirst(svc.name)}>();`,
    );
  const readingServicesDi =
    readingServiceRegistrations.length > 0
      ? `\n// Reading-tier domain services — DI'd read facades (domain-services.md rev. 4).\n${readingServiceRegistrations.join("\n")}`
      : "";

  // Per-operation audit (audit-and-logging.md): the audited command handlers
  // depend on IAuditWriter to stage audit rows onto the request-scoped unit of
  // work (the same AppDbContext the repository saves through).
  // Leading newline so an empty audit registration leaves Program.cs
  // byte-identical (the template emits
  // `${repoRegistrations}${readingServicesDi}${auditDi}`).
  const auditDi = options?.hasAudit
    ? `\n// Per-operation audit — stages audit_records onto the request unit of work.\nbuilder.Services.AddScoped<${ns}.${ROLE_ROOT.Application}.Common.IAuditWriter, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.AuditWriter>();`
    : "";

  // Entity history (docs/audit.md) — the READ port over the same table.  Its
  // own flag, not `hasAudit`: an audited aggregate can serve no history at all
  // (every diffable field excluded), and then no reader is emitted to bind.
  const historyDi = options?.hasHistory
    ? `\n// Entity history — the read port over audit_records (GET /<agg>/{id}/history).\nbuilder.Services.AddScoped<${ns}.${ROLE_ROOT.Application}.Common.IAuditHistoryReader, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.AuditHistoryReader>();`
    : "";

  // Domain persistence-port adapters: the orchestration
  // handlers (transactional workflow command, saga reactors, projection fold)
  // depend on IUnitOfWork / IWorkflowEventStore / ISagaStateStore /
  // IReadModelStore instead of the concrete AppDbContext.  All scoped over the
  // SAME request-scoped AppDbContext (identical transaction/flush semantics).
  // Emitted when the deployable hosts a workflow or projection (the port users)
  // — the exact gate PersistencePorts.cs is emitted under (index.ts).
  const usesPersistencePorts =
    (ctx.workflows?.length ?? 0) > 0 ||
    (ctx.projections?.length ?? 0) > 0 ||
    handlersUseUnitOfWork(ctx);
  // The Dapper path binds CLOSED port implementations (one per workflow /
  // projection / event-log context — no open-generic AppDbContext adapter),
  // computed in index.ts (it has the pre-merge context names the closed event
  // stores key off) and threaded in.  The EF path keeps the open generics.
  const inboxDi = `${
    options?.consumerInbox
      ? `\n// Consumer inbox — a durably delivered event applies once per workflow.\nbuilder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Common.IConsumerInbox, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.${usingDapper ? "Dapper" : "Ef"}ConsumerInbox>();`
      : ""
  }${options?.inboxPurge ? `\nbuilder.Services.AddHostedService<${ns}.${ROLE_ROOT.Infrastructure}.Events.InboxPurgeService>();` : ""}`;
  const portsDi = usesPersistencePorts
    ? usingDapper
      ? `\n// Domain persistence ports — Dapper adapters over NpgsqlDataSource (closed bindings).\n${(options?.dapperPortRegistrations ?? []).join("\n")}`
      : `\n// Domain persistence ports — EF adapters over the scoped AppDbContext.\nbuilder.Services.AddScoped<${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork, ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.EfUnitOfWork>();\nbuilder.Services.AddScoped(typeof(${ns}.${ROLE_ROOT.Domain}.Common.IWorkflowEventStore<>), typeof(${ns}.${ROLE_ROOT.Infrastructure}.Persistence.EfWorkflowEventStore<>));\nbuilder.Services.AddScoped(typeof(${ns}.${ROLE_ROOT.Domain}.Common.ISagaStateStore<>), typeof(${ns}.${ROLE_ROOT.Infrastructure}.Persistence.EfSagaStateStore<>));\nbuilder.Services.AddScoped(typeof(${ns}.${ROLE_ROOT.Domain}.Common.IReadModelStore<>), typeof(${ns}.${ROLE_ROOT.Infrastructure}.Persistence.EfReadModelStore<>));`
    : "";

  // Extern application-layer handlers ([ExternHandler] scan targets).  Since
  // extern (b), an extern aggregate OPERATION is a domain partial-method
  // hook (no injected handler, no `[ExternHandler]`, no DI registration — a
  // missing implementation is a COMPILE error), so ONLY the extern
  // commandHandler / queryHandler application members (case-2 home)
  // register through the Scrutor scan.  Their user impl carries `[ExternHandler]`;
  // the same scan registers it under `I<Name>Handler` and the startup verify
  // fails fast when the user hasn't supplied one.
  const externHandlers = [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
    .filter((h) => h.extern)
    .map((h) => ({
      ifaceFqn: `${ns}.${ROLE_ROOT.Application}.Handlers.I${upperFirst(h.name)}Handler`,
      opName: h.name,
      aggName: ctx.name,
    }));
  // Only emit the Scrutor scan when at least one extern application handler
  // exists — otherwise the project pulls in a Scrutor reference for nothing.
  const externScan =
    externHandlers.length === 0
      ? ""
      : `// Extern application handlers — user implements the [ExternHandler]-decorated
// class for each I<Name>Handler port in Application/Handlers/.  Scrutor picks
// them up by attribute.
builder.Services.Scan(s => s
    .FromAssembliesOf(${["Program", ...markerContexts].map((t) => `typeof(${t})`).join(", ")})
    .AddClasses(c => c.WithAttribute<ExternHandlerAttribute>())
    .AsImplementedInterfaces()
    .WithScopedLifetime());`;
  const externVerify =
    externHandlers.length === 0
      ? ""
      : `
// Verify every extern operation has a registered [ExternHandler].
// Fails fast at startup so a missing user implementation surfaces here
// instead of as a 500 on the first request.
using (var scope = app.Services.CreateScope())
{
${externHandlers
  .map(
    (h) =>
      `    if (scope.ServiceProvider.GetService<${h.ifaceFqn}>() is null)\n` +
      `        throw new InvalidOperationException(\n` +
      `            "Missing [ExternHandler] for ${h.ifaceFqn} (operation '${h.opName}' on aggregate '${h.aggName}'). " +\n` +
      `            "Add a class decorated with [ExternHandler] that implements this interface.");`,
  )
  .join("\n")}
}
`;
  // Auth middleware mount — pinned BETWEEN UseSwagger and MapControllers
  // so that JWT verification happens after the framework's static-asset
  // pipeline (which serves /swagger UI) but before any business route
  // executes.  Bypass list lives in UserMiddleware.cs.
  const authUsing = authRequired ? `\nusing ${ns}.Auth;` : "";
  const authDi = authRequired
    ? `
// Auth — JWT decode middleware + scoped accessor.  Exactly one
// IUserVerifier translates inbound credentials into the User claim record.${
        oidc
          ? `
// OIDC verifier — validates the IdP's tokens against its JWKS and maps
// claims onto User; configure the issuer / client via the env vars the
// \`auth { oidc }\` block referenced.  No dev stub exists in this build.
builder.Services.AddScoped<IUserVerifier, OidcUserVerifier>();`
          : `
// Dev stub — a development login, answering only when ${DEV_AUTH_ENV}=1
// (every request is 401 otherwise).  REPLACE it for production with your own
// IUserVerifier, or declare an \`auth { oidc }\` block.
builder.Services.AddScoped<IUserVerifier, DevStubUserVerifier>();`
      }
builder.Services.AddHttpContextAccessor();
builder.Services.AddScoped<ICurrentUserAccessor, HttpContextCurrentUserAccessor>();
`
    : "";
  const authVerify = authRequired
    ? `
// A hand-edited Program.cs that drops the verifier registration would fail
// every request at the middleware with a confusing 500; refuse to boot instead.${
        oidc
          ? ""
          : `
// One startup line says whether the dev-stub login is on.
if (DevStubUserVerifier.Enabled)
    ${renderDotnetLogCall("authDevStubRegistered").replace("_log.", "app.Logger.")}
else
    ${renderDotnetLogCall("authDevStubDisabled", [
      { name: "reason", valueExpr: JSON.stringify(DEV_AUTH_DISABLED_LOG) },
    ]).replace("_log.", "app.Logger.")}`
      }
using (var scope = app.Services.CreateScope())
{
    if (scope.ServiceProvider.GetService<IUserVerifier>() is null)
        throw new InvalidOperationException(
            "Missing IUserVerifier registration. Register an implementation that " +
            "decodes inbound JWTs into the generated User record (e.g. " +
            "builder.Services.AddScoped<IUserVerifier, MyJwtVerifier>()).");
}
`
    : "";
  // A STATIC one-segment sub-path (`GET /api/customers/by_email`) is captured by
  // the sibling `{id}` route under any verb it does not itself serve: ASP.NET's
  // endpoint selection sees `DELETE /api/customers/{id}` as a full candidate and
  // never reaches the method-mismatch policy that would answer 405, so the
  // `{id}` binder answers `422 Invalid UUID` for a path with no DELETE at all
  // (schemathesis F18).  405 is the honest answer, and the only one that can
  // carry an `Allow` the caller can act on (RFC 9110 15.5.6).
  //
  // Mounted just before `MapControllers`, and INSIDE `UseStatusCodePages` (which
  // sits above it): the guard sets the status and the `Allow` header and writes
  // NO body, so the existing status-code responder fills in the same RFC 7807
  // envelope — with its own `method X is not supported for Y` detail — that a
  // framework-originated 405 already gets.  One 405 shape, not two.
  const staticSubpaths = contextStaticSubpathRoutes([ctx]);
  const staticSubpathEntries = Object.entries(staticSubpaths).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const staticSubpathGuard =
    staticSubpathEntries.length === 0
      ? ""
      : `// Static sub-paths that a sibling \`{id}\` route would otherwise swallow under a
// verb they do not serve.  Answers 405 + Allow; the body is left to
// UseStatusCodePages above, so this shares the framework 405's exact envelope.
var staticSubpathMethods = new Dictionary<string, string[]>(StringComparer.Ordinal)
{
${staticSubpathEntries
  .map(
    ([path, methods]) =>
      `    [${JSON.stringify(path)}] = new[] { ${methods.map((m) => JSON.stringify(m)).join(", ")} },`,
  )
  .join("\n")}
};
app.Use(async (HttpContext http, RequestDelegate next) =>
{
    if (staticSubpathMethods.TryGetValue(http.Request.Path.Value ?? string.Empty, out var allow)
        && !allow.Contains(http.Request.Method, StringComparer.Ordinal))
    {
        http.Response.StatusCode = ${wireStatus("method-not-allowed")};
        http.Response.Headers["Allow"] = string.Join(", ", allow);
        return;
    }
    await next(http);
});
`;
  const authMount = authRequired
    ? `app.UseMiddleware<UserMiddleware>();
`
    : "";
  // Session probe for the frontend `auth: ui` guard — NOT in the bypass
  // list, so UserMiddleware has already resolved (or rejected) the
  // principal by the time this runs.  Returns the verified User as JSON.
  // `ExcludeFromDescription()` keeps it out of the OpenAPI contract — it's
  // an internal probe, not a business operation, and the Hono `/auth/me`
  // lives outside its OpenAPI doc too (cross-backend parity).
  // The body is the DECLARED `user { … }` shape, BY DECLARED NAME.
  // Serialising the `User` record itself would also ship its derived members
  // (the operating org is a public property, so System.Text.Json would emit
  // it) — per-request scoping state that is not part of the declared
  // principal.  A `Dictionary` keeps
  // the declared spelling verbatim (the web defaults' camelCase policy applies
  // to PROPERTY names, not dictionary keys) and sidesteps C# identifier rules.
  const meProjection = (options?.userFields ?? [])
    .map((f) => `            [${JSON.stringify(f.name)}] = ${meClaimValue(f)},`)
    .join("\n");
  const authMe = authRequired
    ? `app.MapGet("${AUTH_BASE_PATH}/me", (ICurrentUserAccessor accessor) =>
    Results.Json(
        new Dictionary<string, object?>
        {
${meProjection}
        })).ExcludeFromDescription();
`
    : "";
  // OIDC redirect handshake (/auth/login|callback|logout) — mounted under an
  // `auth { oidc }` block.  Excluded from the OpenAPI contract inside
  // MapAuthHandshake; the middleware bypasses these three paths.
  const authHandshake = oidc ? "app.MapAuthHandshake();\n" : "";
  return `// Auto-generated.
using System.Text.Json;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
${csUsing("Npgsql")}
${csUsing("Microsoft.EntityFrameworkCore")}
${csUsing("FluentValidation")}
${csUsing("Hangfire")}
${csUsing("Hangfire.PostgreSql")}
using ${ns}.Api;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;
using ${ns}.${ROLE_ROOT.Infrastructure}.Events;${options?.hasChannels ? `\nusing ${ns}.${ROLE_ROOT.Infrastructure}.Channels;` : ""}${authUsing}
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using Prometheus;

// Every statement sits in this one block, so nothing it declares is a
// top-level local: C# puts a top-level local in scope in every unit of the
// project, where a model type of the same name would resolve to it (CS8801).
{
var builder = WebApplication.CreateBuilder(args);
${dotnetBootRequiredAuth(options?.bootRequiredAuth ?? [])}${
  options?.nativePort !== undefined
    ? `
// A native \`dotnet run\` listens on the deployable's declared port.  The image
// sets ASPNETCORE_URLS, and --urls / ASPNETCORE_HTTP_PORTS still win here.
if (string.IsNullOrEmpty(builder.Configuration["urls"]) && string.IsNullOrEmpty(builder.Configuration["http_ports"]))
{
    builder.WebHost.UseUrls("http://localhost:${options.nativePort}");
}
`
    : ""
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

// Structured JSON logs in the shared envelope (${DOTNET_RUNTIME.jsonLineFormatter}): one line
// per inbound request from RequestLoggingMiddleware, with the request frame's
// ids (request_id/scope_id/trace_id/span_id) read off the log scope.
builder.Logging.ClearProviders();
builder.Logging.AddConsole(opts => opts.FormatterName = global::${ns}.${ROLE_ROOT.Observability}.${DOTNET_RUNTIME.jsonLineFormatter}.FormatterName)
    .AddConsoleFormatter<global::${ns}.${ROLE_ROOT.Observability}.${DOTNET_RUNTIME.jsonLineFormatter}, Microsoft.Extensions.Logging.Console.ConsoleFormatterOptions>();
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
        System.Environment.GetEnvironmentVariable("${OTEL_SERVICE_NAME_ENV}") ?? "${ns}"))
    .WithTracing(t =>
    {
        t.AddAspNetCoreInstrumentation();${
          externHandlers.length > 0
            ? `
        // The span each hand-written handler opens around its body.
        t.AddSource("${hatchActivitySource(ns)}");`
            : ""
        }
        var otlpEndpoint = System.Environment.GetEnvironmentVariable("${OTEL_ENDPOINT_ENV}");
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

${
  usingDapper
    ? `// Dapper persistence: a single Npgsql data source, no DbContext.
${renderDapperConnectionSetup(options?.dapperSearchPath ?? []).join("\n")}`
    : renderRuntimeContexts(ns, options?.runtimeDbContexts ?? [], usesStamping)
}${efChainRegistrations}

// Mediator (martinothamar/Mediator) — source-generated, free to use.
builder.Services.AddMediator(opts =>
{
    opts.ServiceLifetime = ServiceLifetime.Scoped;
    opts.Assemblies = [${["HostAssemblyMarker", ...markerContexts].map((t) => `typeof(${t})`).join(", ")}];
});
${
  usesValidators
    ? `
// FluentValidation — wire-boundary validators emitted per command in
// Application/<Aggregate>/Commands/<Cmd>CommandValidator.cs.  The
// pipeline behavior runs them before each handler; failures throw
// FluentValidation.ValidationException, which DomainExceptionFilter
// converts to a 400 with a structured \`failures\` array.  The
// existing domain-layer AssertInvariants() stays as the floor.
builder.Services${csNsRef("FluentValidation")}.AddValidatorsFromAssemblies([${["Program", ...markerContexts].map((t) => `typeof(${t}).Assembly`).join(", ")}]);
builder.Services.AddScoped(
    typeof(Mediator.IPipelineBehavior<,>),
    typeof(${ns}.${ROLE_ROOT.Application}.Common.ValidationBehavior<,>));
`
    : ""
}${
  emitTrace || options?.hasAudit || options?.hasProvenance
    ? `
// ExecutionContextBehavior — Mediator pipeline behaviour that opens a
// per-dispatch frame on the ambient RequestContext for the duration of each
// dispatch, so audit / provenance rows stamp a real per-dispatch scope id +
// a parent id chaining to the caller (and, under --trace, the request logger
// reaches domain code via DomainLog → the frame's logger slice).  Registered
// whenever trace / audit / provenance is present; otherwise Program.cs stays
// free of the registration entirely.
builder.Services.AddScoped(
    typeof(Mediator.IPipelineBehavior<,>),
    typeof(${ns}.${ROLE_ROOT.Application}.Common.ExecutionContextBehavior<,>));
`
    : ""
}
${dispatcherRegistration}${realtimeHubRegistration}${timerRegistrations}${hangfireDiBlock}

${repoRegistrations}${readingServicesDi}${auditDi}${historyDi}${portsDi}${inboxDi}
${authDi}
${externScan}

builder.Services.AddControllers(opts =>
{
    // The unparseable-\`{id}\` guard (F22) — a RESOURCE filter, so it runs after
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
        new ${ns}.${ROLE_ROOT.Serialization}.CanonicalInstantJsonConverter());
    opts.JsonSerializerOptions.Converters.Add(
        new ${ns}.${ROLE_ROOT.Serialization}.CanonicalInstantOffsetJsonConverter());
    // An int literal past Int32 names itself (RS-42), so ValidationProblem
    // answers it as a 422 at the field instead of a 400 for the body.
    opts.JsonSerializerOptions.Converters.Add(
        new ${ns}.${ROLE_ROOT.Serialization}.Int32RangeJsonConverter());
})${markerApis.map((t) => `\n.AddApplicationPart(typeof(${t}).Assembly)`).join("")};

// Model binding + DataAnnotations run BEFORE any controller action, so a
// request they reject never reaches DomainExceptionFilter and MVC answers it
// with its OWN ValidationProblemDetails — a different \`type\`, a different
// title, \`errors\` as an object-of-arrays, \`traceId\` on the body, and 400
// where the sibling backends answer 422.  Route it through the emitted
// contract instead (Api/ValidationProblem.cs), so one validation shape reaches
// the wire no matter which layer rejected the request.
builder.Services.Configure<ApiBehaviorOptions>(opts =>
{
    opts.InvalidModelStateResponseFactory = ${ns}.${ROLE_ROOT.Api}.ValidationProblem.FromModelState;
});

// The framework produces ProblemDetails of its own for the faults it answers
// without reaching a controller at all — 415 being the common one.  Those
// carry the rfc9110 \`type\` URI (not \`about:blank\`), no \`detail\`, no
// \`instance\`, and a \`traceId\` on the body that every backend here moved to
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
        if (status == ${wireStatus("unsupported-media-type")}) ctx.ProblemDetails.Detail = ${csFixedDetail("unsupported-media-type")};
        ctx.ProblemDetails.Detail ??= ctx.ProblemDetails.Title;
        ctx.ProblemDetails.Instance ??= ctx.HttpContext.Request.Path;
        ctx.ProblemDetails.Extensions["code"] = ${ns}.${ROLE_ROOT.Api}.ProblemCodes.ForStatus(status);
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
        new ${ns}.${ROLE_ROOT.Serialization}.CanonicalInstantJsonConverter());
    opts.SerializerOptions.Converters.Add(
        new ${ns}.${ROLE_ROOT.Serialization}.CanonicalInstantOffsetJsonConverter());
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
${
  authRequired
    ? "            // Auth-bearing system: no origins configured, so no\n            // Access-Control-Allow-Origin is emitted and cross-origin is\n            // denied unless CORS_ORIGIN pins an explicit allowlist.\n            p.AllowAnyHeader().AllowAnyMethod();"
    : "            p.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();"
}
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
    c.SwaggerDoc("openapi", new() { Title = "${ns}", Version = "v1" });
${
  options?.voMergeFilter
    ? `    // One component per value object (\`Dims\`, not DimsRequest + DimsResponse),
    // as the other backends publish.
    c.DocumentFilter<ValueObjectSchemaMergeFilter>();
`
    : ""
}    // Required members come from source metadata: a response record's
    // \`[property: Required]\`, a \`[JsonRequired]\` member, and a request
    // record's class-level \`[SwaggerSchema(Required = …)]\` (a positional
    // record's \`[Required]\` sits on the constructor parameter, which the
    // schema generator does not read).  Non-nullable reference types publish as
    // non-nullable.
    c.SupportNonNullableReferenceTypes();
    c.EnableAnnotations();
    // A union is a \`[JsonPolymorphic]\` record family: it publishes as \`oneOf\`
    // over its \`[JsonDerivedType]\` arms, discriminated by the \`type\` tag the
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
${schemaIdDictionary}    // Schema-name parity for the paged carrier: the generic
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
        // \`ProblemDetails\` component every backend names.
        if (t == typeof(global::${ns}.${ROLE_ROOT.Api}.ProblemResponse)) return "ProblemDetails";
${schemaIdLookup}        // A success arm of a union whose error arms answer as problems is
        // published under the success union's name: \`<Union>Success_<Tag>\`.
        if (t.BaseType is { IsAbstract: true } success && success.BaseType is { } union
            && success.Name == union.Name + "Success" && t.Name.StartsWith(union.Name + "_", StringComparison.Ordinal))
            return string.Concat(success.Name, t.Name.AsSpan(union.Name.Length));
        return t.Name;
    });
});

var app = builder.Build();
${
  options?.forwardCallerCredential
    ? `
// Typed in-system calls to an auth-required service forward the caller's own
// credential (docs/auth.md § Calls between deployables).
${ns}.Resources.ApiClients.CallerContext = app.Services.GetRequiredService<Microsoft.AspNetCore.Http.IHttpContextAccessor>();
`
    : ""
}${hangfireRecurringBlock}${
  usingDapper
    ? `
${renderDotnetBootDbWait()}
await ${DOTNET_RUNTIME.waitForDatabase}(
    async () =>
    {
        await using var probe = await app.Services.GetRequiredService<${CS.NpgsqlDataSource}>().OpenConnectionAsync();
    },
    app.Services.GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>().CreateLogger("Migrations"));

// Dapper persistence: apply the pending versioned migrations (Migrations/)
// before serving traffic, chain by chain.  Idempotent — applied ids are
// recorded in each chain's "<schema>".${RUNTIME_TABLES.migrations} (see DbSchema.cs).
await ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.DbSchema.EnsureAsync(
    app.Services.GetRequiredService<${CS.NpgsqlDataSource}>(),
    app.Services.GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>().CreateLogger("Migrations"));
`
    : hasMigrations
      ? `
${renderDotnetBootDbWait()}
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
    var db = migrationScope.ServiceProvider.GetRequiredService<AppDbContext>();
    var migrationLog = migrationScope.ServiceProvider
        .GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>()
        .CreateLogger("Migrations");
    await ${DOTNET_RUNTIME.waitForDatabase}(
        async () =>
        {
            var probe = db.Database.GetDbConnection();
            await probe.OpenAsync();
            await probe.CloseAsync();
        },
        migrationLog);
    var migrationChains = new Microsoft.EntityFrameworkCore.DbContext[]
    {
${efChainResolves}
    };
    var pendingMigrations = migrationChains.SelectMany(chain => chain.Database.GetPendingMigrations()).ToList();
    ${asMigrationStmt(
      renderDotnetLogCall("migrationsStarting", [
        { name: "count", valueExpr: "pendingMigrations.Count" },
      ]),
    )}
    try
    {
        foreach (var chain in migrationChains)
        {
            chain.Database.Migrate();
        }
        foreach (var migrationId in pendingMigrations)
        {
            ${asMigrationStmt(
              renderDotnetLogCall("migrationApplied", [
                { name: "id", valueExpr: "migrationId" },
                { name: "name", valueExpr: "migrationId" },
              ]),
            )}
        }
        ${asMigrationStmt(
          renderDotnetLogCall("migrationsComplete", [
            { name: "applied", valueExpr: "pendingMigrations.Count" },
          ]),
        )}
    }
    catch (Exception migrationError)
    {
        ${asMigrationStmt(
          renderDotnetLogCallWithException("migrationFailed", "migrationError", [
            { name: "error", valueExpr: DOTNET_MIGRATION_ERROR_EXPR },
          ]),
        )}
        throw;
    }
}
`
      : ""
}${seedBlock}
// Catalog server-lifecycle events.  Same event names + level Hono and
// Phoenix emit so a cross-backend dashboard pivots on one identity.
// A separate logger keeps these lines distinct from per-request
// middleware lines in the structured stream.
var lifecycleLog = app.Services.GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>()
    .CreateLogger("Lifecycle");
var ${DOTNET_RUNTIME.listenPort} = builder.Configuration["PORT"]
    ?? System.Environment.GetEnvironmentVariable("PORT")
    ?? "8080";
var ${DOTNET_RUNTIME.appEnv} = app.Environment.EnvironmentName ?? "Production";
${asLifecycleStmt(
  renderDotnetLogCall("serverStarting", [
    { name: "port", valueExpr: DOTNET_RUNTIME.listenPort },
    { name: "env", valueExpr: DOTNET_RUNTIME.appEnv },
  ]),
)}
{
    var lifetime = app.Services.GetRequiredService<Microsoft.Extensions.Hosting.IHostApplicationLifetime>();
    lifetime.ApplicationStarted.Register(() =>
        ${asLifecycleExpr(
          renderDotnetLogCall("serverListening", [
            { name: "port", valueExpr: DOTNET_RUNTIME.listenPort },
          ]),
        )});
    lifetime.ApplicationStopping.Register(() =>
        ${asLifecycleExpr(
          renderDotnetLogCall("serverShutdown", [{ name: "signal", valueExpr: '"SIGTERM"' }]),
        )});
    lifetime.ApplicationStopped.Register(() =>
        ${asLifecycleExpr(renderDotnetLogCall("serverDrained"))});
}

${testResetBlock}// Liveness probe — cheap, no I/O.  K8s livenessProbe / docker-compose
// healthcheck use this to decide "is the process alive?".  A DB blip
// must NOT mark the pod not-alive (that restarts the container and
// amplifies the outage), which is why DB-touching checks live on
// /ready instead.
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
// Readiness probe — pings the DB.  K8s readinessProbe uses this to
// decide "should I send traffic to this pod?".  Returns 503 with a
// one-line cause when the DB is unreachable so operators see the
// reason in the probe log instead of having to exec into the pod.
${
  usingDapper
    ? `app.MapGet("/ready", async (${CS.NpgsqlDataSource} db, CancellationToken cancellationToken) =>
{
    try
    {
        await using var conn = await db.OpenConnectionAsync(cancellationToken);
        return Results.Ok(new { status = "ready" });
    }
    catch (Exception ex)
    {
        return Results.Json(
            new { status = "not_ready", error = ex.Message },
            statusCode: 503);
    }
});`
    : `app.MapGet("/ready", async (AppDbContext db, CancellationToken cancellationToken) =>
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
});`
}
// Prometheus scrape target — prometheus-net's MapMetrics serves the default
// registry (the .NET runtime + process metrics it auto-collects, plus the
// http_requests_total / http_request_duration_seconds recorded by
// RequestLoggingMiddleware) as the text exposition at /metrics.
app.MapMetrics();
${renderDotnetSecurityHeaders()}
// Ambient execution context — births the RequestContext (correlation id,
// locale, start time, scope id) and opens the root frame.  Mounted FIRST so
// the frame covers the entire pipeline: the request log below rides its
// scope_id (the cross-backend observability envelope — every backend carries
// scope_id on the request bracket), and bypassed (/health) + unauthenticated
// paths are covered too.  See Middleware/RequestContextMiddleware.cs.
app.UseMiddleware<${ns}.${ROLE_ROOT.Middleware}.RequestContextMiddleware>();
// Catalog-identity request log — emits the cross-backend
// request_start / request_end events (same envelope shape Hono
// and Phoenix produce).  Mounted FIRST so its Stopwatch covers the
// full pipeline (auth, routing, controller body, serialization).
// See Middleware/RequestLoggingMiddleware.cs.
app.UseMiddleware<${ns}.${ROLE_ROOT.Middleware}.RequestLoggingMiddleware>();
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
    // RFC 7807 asks \`detail\` for an explanation specific to THIS occurrence.
    // The reason phrase just repeats \`title\`; the cross-backend wire golden
    // showed it as the one member still diverging once the statuses converged.
    var detail = status switch
    {
        ${wireStatus("no-route")} => ${csSentence("no-route", "{http.Request.Method} {http.Request.Path}")},
        ${wireStatus("method-not-allowed")} => $"method {http.Request.Method} is not supported for {http.Request.Path}",
        _ => title,
    };
    ${asLifecycleStmt(
      renderDotnetLogCall("clientError", [
        { name: "error", valueExpr: "title" },
        { name: "status", valueExpr: "status" },
      ]),
    )}
    await http.Response.WriteAsJsonAsync(new ${CS_NAME.ProblemDetails}
    {
        Type = "about:blank",
        Title = title,
        Status = status,
        Detail = detail,
        Instance = http.Request.Path,
        Extensions = { ["code"] = ${ns}.${ROLE_ROOT.Api}.ProblemCodes.ForStatus(status) },
    }, (JsonSerializerOptions?)null, "application/problem+json");
});
app.UseCors();
// An EMPTY request body is the empty JSON object (RS-39) — see
// Middleware/EmptyJsonBodyMiddleware.cs.  Ahead of routing's endpoints so
// model binding sees the normalised body.
app.UseMiddleware<${ns}.${ROLE_ROOT.Middleware}.EmptyJsonBodyMiddleware>();
// Serve the spec at /openapi.json (documentName "openapi" → "{documentName}.json").
app.UseSwagger(c => c.RouteTemplate = "{documentName}.json");
${staticSubpathGuard}${authMount}app.MapControllers();
${fileRoutesEndpoint}${realtimeEndpoint}${authMe}${authHandshake}${
  hasEmbeddedSpa
    ? `
// Fullstack mode — host the embedded React SPA from wwwroot/.
// UseDefaultFiles rewrites GET / to /index.html before UseStaticFiles
// serves the bundle; MapFallbackToFile catches client-side router
// paths (e.g. /orders/123) that don't match a controller route,
// returning index.html so the SPA can deep-link.  Controller routes
// live under /api/* — the routePrefix passed to renderController
// keeps them disambiguated from the SPA's path namespace.
app.UseDefaultFiles();
app.UseStaticFiles();
app.MapFallbackToFile("index.html");
`
    : ""
}
${
  usingDapper || hasMigrations
    ? // Dapper applied its migrations via DbSchema.EnsureAsync at startup; a
      // migrations-bearing deployable applied them via Database.Migrate().
      // Either way EnsureCreated must NOT also run: mixing it with
      // Migrate() is the classic EF trap — whichever runs first creates
      // *a* table, and the other then sees a non-empty database and
      // no-ops, leaving the schema half-built with no error.
      ""
    : `// Dev-friendly schema bootstrap: create the schema from the model on
// first boot.  No other deployable migrates this database, so
// EnsureCreated runs cleanly without racing peers.  For production, replace this with
// 'dotnet ef database update' and remove the block.
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    db.Database.EnsureCreated();
}
`
}${authVerify}${externVerify}
app.Run();
}

/// <summary>Names the host assembly to Mediator's handler scan: the synthesized
/// <c>Program</c> type is not a stable anchor for the host's own handlers.</summary>
public sealed class HostAssemblyMarker
{
}
`;
}

/** Target framework moniker the generated projects build against.  Exported
 *  so the coreclr debug-launch config (`src/platform/dotnet.ts`'s
 *  `debugLaunch`) can point at the same `bin/Debug/<TFM>/` output directory
 *  `dotnet build` produces, without a second hardcoded copy. */
export const DOTNET_TFM = "net10.0";

/** The storage session and every runtime context on it: each hosted
 *  context's, then the platform's (`AppDbContext` here). */
function renderRuntimeContexts(
  ns: string,
  contexts: readonly string[],
  usesStamping: boolean,
): string {
  const P = `${ns}.${ROLE_ROOT.Infrastructure}.Persistence`;
  const types = [...contexts.map((c) => `${P}.${c}`), "AppDbContext"];
  const interceptors = [
    `sp.GetRequiredService<${P}.SessionTransactionInterceptor>()`,
    ...(usesStamping ? [`sp.GetRequiredService<${P}.AuditableInterceptor>()`] : []),
  ].join(", ");
  return [
    "// Every runtime context runs on the request's one storage session: one",
    "// connection, one transaction, one commit.",
    `builder.Services.AddScoped<${P}.StorageSession>();`,
    `builder.Services.AddSingleton(new ${P}.SessionContextTypes([${types.map((t) => `typeof(${t})`).join(", ")}]));`,
    `builder.Services.AddSingleton<${P}.SessionTransactionInterceptor>();`,
    ...(usesStamping ? [`builder.Services.AddScoped<${P}.AuditableInterceptor>();`] : []),
    ...types.map(
      (t) => `builder.Services.AddDbContext<${t}>((sp, opts) =>
{
    opts${CS.EfCore}.UseNpgsql(sp.GetRequiredService<${P}.StorageSession>().Connection);
    opts.AddInterceptors(${interceptors});
});`,
    ),
  ].join("\n");
}

export function renderCsproj(
  ns: string,
  hasExtern: boolean = false,
  usesValidators: boolean = false,
  resourceNugetDeps: Record<string, string> = {},
  usingDapper: boolean = false,
  usesSpecifications: boolean = false,
  oidc: boolean = false,
  withCronTimers: boolean = false,
  channelTransports: { redis: boolean; rabbit: boolean; kafka?: boolean } = {
    redis: false,
    rabbit: false,
  },
): string {
  // OIDC token validation (D-AUTH-OIDC) — JWKS discovery + JWT validation
  // for the generated OidcUserVerifier.  Only ships under an `auth { oidc }`
  // block.
  // Broker channel transports (M-T4.4 slices 6a + 7b) — StackExchange.Redis
  // (MIT, design §6a) speaks RESP to the compose-provisioned Valkey sidecar;
  // RabbitMQ.Client (Apache-2.0, §6a) speaks AMQP 0-9-1 to the rabbitmq
  // sidecar.  Per-transport wiring-gated.
  const redisChannelRef = channelTransports.redis
    ? `\n    <!-- Redis channel transport (channels.md) -->\n    <PackageReference Include="StackExchange.Redis" Version="2.8.16" />`
    : "";
  const kafkaChannelRef = channelTransports.kafka
    ? `\n    <!-- Kafka channel transport (channels.md; Confluent.Kafka, Apache 2.0) -->\n    <PackageReference Include="Confluent.Kafka" Version="2.6.1" />`
    : "";
  const rabbitChannelRef = channelTransports.rabbit
    ? `\n    <!-- RabbitMQ channel transport (channels.md) -->\n    <PackageReference Include="RabbitMQ.Client" Version="7.1.2" />`
    : "";
  const oidcRefs = oidc
    ? `\n    <!-- OIDC token validation (generated OidcUserVerifier) -->\n    <PackageReference Include="Microsoft.IdentityModel.JsonWebTokens" Version="8.19.2" />\n    <PackageReference Include="Microsoft.IdentityModel.Protocols.OpenIdConnect" Version="8.19.2" />`
    : "";
  // Persistence package set — Dapper + raw Npgsql for `persistence: dapper`,
  // otherwise the EF Core 10 + Npgsql.EntityFrameworkCore stack.
  const persistenceRefs = usingDapper
    ? DAPPER_PROJECT_DEPS.join("\n")
    : `    <PackageReference Include="Microsoft.EntityFrameworkCore" Version="10.0.10" />
    <!-- Pin Relational to the same version as the base package: the Design/Tools
         refs below are PrivateAssets (build-time only, not flowed to the sibling
         Tests project), so without an explicit ref the Relational version floats
         to the transitive floor of Npgsql.EFCore / Ardalis.Specification.EFCore
         (< the base), splitting the EF Core set and breaking the Tests project's
         reference unification (MSB3277). -->
    <PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="10.0.10" />
    <PackageReference Include="Microsoft.EntityFrameworkCore.Design" Version="10.0.10">
      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>
      <PrivateAssets>all</PrivateAssets>
    </PackageReference>
    <PackageReference Include="Microsoft.EntityFrameworkCore.Tools" Version="10.0.10">
      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>
      <PrivateAssets>all</PrivateAssets>
    </PackageReference>
    <PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" Version="10.0.3" />`;
  // Resource-client NuGet refs — AWSSDK.S3 / RabbitMQ.Client
  // etc., one row per package the deployable's consumed resources need.
  const resourceRefs = Object.entries(resourceNugetDeps)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, version]) => `\n    <PackageReference Include="${id}" Version="${version}" />`)
    .join("");
  // Scrutor only ships when the project actually scans for
  // [ExternHandler]-decorated classes.
  const scrutorRef = hasExtern
    ? `\n    <!-- Scrutor — assembly scan for [ExternHandler]-decorated classes -->\n    <PackageReference Include="Scrutor" Version="7.0.0" />`
    : "";
  // FluentValidation only ships when at least one wire-translatable
  // invariant or precondition exists.  AspNetCore meta-package gives
  // `AddValidatorsFromAssembly` + DI integration in one ref.
  const validatorRef = usesValidators
    ? `\n    <!-- FluentValidation — wire-boundary validators (Mediator pipeline) -->\n    <PackageReference Include="FluentValidation" Version="12.1.1" />\n    <PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="12.1.1" />`
    : "";
  // Ardalis Specification — reified `criterion`/`retrieval` query objects.
  // EF-Core-only: the evaluator runs against `IQueryable`, which the Dapper
  // persistence axis doesn't have (it renders SQL fragments instead), so the
  // dependency ships only for the EF Core path with at least one retrieval.
  const specRef =
    usesSpecifications && !usingDapper
      ? `\n    <!-- Ardalis.Specification — reified retrieval/criterion query objects -->\n    <PackageReference Include="Ardalis.Specification" Version="9.3.1" />\n    <PackageReference Include="Ardalis.Specification.EntityFrameworkCore" Version="9.3.1" />`
      : "";
  // Hangfire — durable `timerSource … cron:` scheduling (scheduling.md)
  // on Hangfire.PostgreSql storage.  Ships only when an owned timer uses a real
  // cron cadence (an `every:`-only deployable uses PeriodicTimer and needs no
  // dep).  Newtonsoft.Json is pinned to 13.x to override the vulnerable 11.0.1
  // Hangfire pulls transitively (NU1903 under /warnaserror).
  const cronosRef = withCronTimers
    ? `\n    <!-- Hangfire — durable cron timerSource scheduler (Postgres storage) -->\n    <PackageReference Include="Hangfire.AspNetCore" Version="1.8.21" />\n    <PackageReference Include="Hangfire.PostgreSql" Version="1.20.12" />\n    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />`
    : "";
  const mailkitAuditSuppress = nugetAuditSuppressItemGroup(resourceNugetDeps);
  return `<!-- Auto-generated. -->
<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>${DOTNET_TFM}</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <RootNamespace>${ns}</RootNamespace>
    <!-- Roslyn analyzer level: latest-recommended brings in ~200 high-signal CA-prefixed rules
         on top of the compiler warnings the existing CI /warnaserror gates. -->
    <AnalysisLevel>latest-recommended</AnalysisLevel>
    <!-- CA1707: \`_Create\` factory uses an underscore prefix intentionally
         to signal "internal builder, not public API" — a long-standing DDD
         convention this generator follows uniformly.  Renaming would force
         every emitted aggregate / part to invent a new public name and
         break the established pattern.
         CA1848 + CA1873: LoggerMessage source-generator delegates +
         IsEnabled gate are high-perf optimizations for hot-path logging.
         For the request-tier / domain-narrative logging this generator
         emits (handful of events per request), the overhead is negligible
         and the LoggerMessage boilerplate would dominate the file.
         ASP.NET project templates routinely suppress these. -->
    <!-- CA1862 + CA1847: idiomatic-alternative suggestions the scalar-
         intrinsic contract can't take (src/util/intrinsics.ts).  CA1862
         wants \`string.Equals(x, StringComparison)\` instead of
         \`a.ToLowerInvariant() == b\` — but the == form is what EF Core
         translates to SQL lower() in the same expression, and the domain
         semantics are the catalogue's, not C#'s.  CA1847 wants
         \`Contains(char)\` for single-character literals — the intrinsic
         is string-typed by contract on every backend.
         CA1304 + CA1311: the EF-query position MUST spell case mapping as
         the parameterless ToUpper()/ToLower() (the only forms EF Core
         translates — the Invariant forms throw at query compile); they
         execute as SQL upper()/lower(), so no culture ever applies.
         CA1310: same bargain for the queryable \`startsWith\` prefix operator —
         only the one-argument StartsWith(string) overload is EF-translatable
         (the StringComparison overloads throw at query compile), and it runs
         as an anchored SQL prefix test where the collation decides, so the
         catalogue's ordinal contract holds.
         CA1866: the same queryable \`startsWith\` with a ONE-character literal
         prefix (\`startsWith("w")\`) — the analyzer wants StartsWith(char), but
         EF Core 10 / Npgsql does NOT translate the char overloads (measured via
         ToQueryString: StartsWith/EndsWith/Contains(char) all throw "could not
         be translated"; StartsWith("w") lowers to LIKE 'w%').  The DOMAIN
         position does take the char overload (its CA1865 twin is not
         suppressed — render-expr.ts \`csSingleCharLiteral\`).
         MSG0005: Mediator 3's source generator warns on any IMessage with no
         registered handler.  Loom emits domain-event notifications that have
         no in-process subscriber by design (they exist for the outbox / event
         log / external consumers), so this fires on every such event — it's a
         false positive for this codegen model, not a missing handler.
         CA1827: a .ddd string \`.length\` is a CODE-POINT count
         (src/generator/_expr/code-point.ts), emitted as
         \`s.EnumerateRunes().Count()\`.  \`invariant name.length > 0\` is one
         of the most common rules in the language, and CA1827 reads that
         \`Count() > 0\` as "use Any()" — which would answer a different
         question.  The alternative spelling that dodges the rule
         (\`s.Length - s.Count(char.IsLowSurrogate)\`) evaluates the receiver
         twice, duplicating the whole sub-expression on a composed receiver.
         CA1711: reserved type-name SUFFIXES (Exception, Collection, Queue,
         Stack, Dictionary, Permission, Flags, EventArgs, Delegate, …).  Every
         type name this generator emits comes from the author's DOMAIN
         vocabulary — an \`entity AvailabilityException\` in a scheduling model,
         an \`aggregate WorkQueue\`, a \`valueobject AccessPermission\` — and the
         generator neither chooses those names nor may rewrite them: the name is
         the wire contract and the table name on four sibling backends.  So the
         rule polices a decision Loom does not own, and it fires on a model that
         compiles clean everywhere else.  The C#-suffix conventions it protects
         (a type ending \`Exception\` should derive from Exception) describe
         hand-written libraries, not a mapped domain model.
         CA1716: a type or member named after a keyword of ANOTHER .NET
         language (\`Event\`, \`Module\`, \`Property\` are Visual Basic
         keywords).  The same bargain as CA1711: \`aggregate Event\` is a
         domain noun the generator neither chooses nor may rename, and C#
         consumers — the only ones this project has — are unaffected.
         CA1720: "identifier contains type name" — the same bargain for MEMBER
         names.  A field \`Guid: string\` or \`single: bool\` (→ \`Single\`)
         is legal .ddd on every backend, and its C# property name
         is the wire field (and the column) on all five, so the generator may
         not rename it and refusing it would reject a valid model for a C#
         naming guideline.  The rule fires on the property, the request /
         response record parameters and the command — every surface of it.
         CA1716: "identifiers should not match keywords" — of ANY .NET
         language, so Visual Basic's too.  The same bargain for TYPE and
         parameter names: \`aggregate Module\`, \`aggregate Case\` (a legal-case
         model), \`aggregate Step\`, \`entity Event\` are domain vocabulary
         that compiles clean on the other four backends, and the C# type name
         is the wire / table name the generator may not rewrite.  It also
         rejects a keyword-named parameter of an interface member even when
         verbatim-escaped (\`@static\` in \`find byLevel(static: int)\`). -->
    <NoWarn>CA1707;CA1711;CA1716;CA1720;CA1848;CA1873;CA1862;CA1847;CA1304;CA1310;CA1311;CA1827;CA1866;MSG0005</NoWarn>
  </PropertyGroup>
  <ItemGroup>
    <!-- Test files live in the sibling Tests/${ns}.Tests project -->
    <Compile Remove="Tests/**" />
    <None Remove="Tests/**" />
  </ItemGroup>
  <ItemGroup>
${persistenceRefs}
    <!-- Source-generated Mediator (https://github.com/martinothamar/Mediator) -->
    <PackageReference Include="Mediator.SourceGenerator" Version="3.0.2">
      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>
      <PrivateAssets>all</PrivateAssets>
    </PackageReference>
    <PackageReference Include="Mediator.Abstractions" Version="3.0.2" />
    <!-- OpenAPI spec emitted at /openapi.json -->
    <PackageReference Include="Swashbuckle.AspNetCore" Version="10.2.3" />
    <PackageReference Include="Swashbuckle.AspNetCore.Annotations" Version="10.2.3" />
    <!-- Prometheus metrics at /metrics (prometheus-net) -->
    <PackageReference Include="prometheus-net.AspNetCore" Version="8.2.1" />
    <!-- OpenTelemetry tracing: AspNetCore instrumentation gives a
         SERVER span per request; exported via OTLP/HTTP only when a collector
         endpoint is set (Program.cs).  1.17.x clears the NU1902 advisories on
         the older 1.10/1.12 lines. -->
    <PackageReference Include="OpenTelemetry.Extensions.Hosting" Version="1.17.0" />
    <PackageReference Include="OpenTelemetry.Instrumentation.AspNetCore" Version="1.17.0" />
    <PackageReference Include="OpenTelemetry.Exporter.OpenTelemetryProtocol" Version="1.17.0" />${scrutorRef}${validatorRef}${specRef}${cronosRef}${redisChannelRef}${rabbitChannelRef}${kafkaChannelRef}${oidcRefs}${resourceRefs}
  </ItemGroup>${mailkitAuditSuppress}
</Project>
`;
}

/** The `<NuGetAuditSuppress>` item group a csproj needs for the resource
 *  packages it restores, or `""` when it needs none.
 *
 *  MailKit (smtp mailer, kind: mailer) and its transitive MimeKit carry a
 *  moderate BouncyCastle advisory present on every published version; the
 *  generated code only uses the SMTP send path.  Suppressing the two audit
 *  entries keeps `dotnet build /warnaserror` (NU1902) green with MailKit present.
 *
 *  Both the API csproj and the xUnit csproj carry it: NuGet audits a project's
 *  whole transitive graph, MailKit reaches the test project through its
 *  `ProjectReference`, and an audit suppression is a per-project item that a
 *  reference does not carry across. */
export function nugetAuditSuppressItemGroup(resourceNugetDeps: Record<string, string>): string {
  if (!("MailKit" in resourceNugetDeps)) return "";
  return `\n  <ItemGroup>
    <!-- MailKit/MimeKit: moderate transitive (BouncyCastle) advisory on every
         version; SMTP send path only. -->
    <NuGetAuditSuppress Include="https://github.com/advisories/GHSA-9j88-vvj5-vhgr" />
    <NuGetAuditSuppress Include="https://github.com/advisories/GHSA-g7hc-96xr-gvvx" />
  </ItemGroup>`;
}

export function renderTestCsproj(
  ns: string,
  resourceNugetDeps: Record<string, string> = {},
): string {
  return `<!-- Auto-generated. -->
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${DOTNET_TFM}</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <IsPackable>false</IsPackable>
    <IsTestProject>true</IsTestProject>
    <RootNamespace>${ns}.Tests</RootNamespace>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="18.8.1" />
    <PackageReference Include="xunit" Version="2.9.3" />
    <PackageReference Include="xunit.runner.visualstudio" Version="3.1.5">
      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>
      <PrivateAssets>all</PrivateAssets>
    </PackageReference>
    <!-- AwesomeAssertions: OSS continuation of FluentAssertions; backs the
         generated Should().Be / BeGreaterThan / etc. test matchers. -->
    <PackageReference Include="AwesomeAssertions" Version="9.4.0" />
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="../../${HOST_CSPROJ}" />
  </ItemGroup>${nugetAuditSuppressItemGroup(resourceNugetDeps)}
</Project>
`;
}

/** The runtime stage's switch to an unprivileged user — the aspnet image's
 *  `app` user, named by its numeric `$APP_UID` so a k8s `runAsNonRoot` check can
 *  verify it.  The published tree stays root-owned and read-only to it; data/
 *  is the one directory the process writes (local object-store resources
 *  default there). */
const DOTNET_NON_ROOT_BLOCK = `# Run unprivileged (the image's \`app\` user, by number).  data/ is the one
# directory the process writes (local object-store resources default there).
RUN mkdir -p /app/data && chown $APP_UID /app/data
USER $APP_UID
`;

export function renderDockerfile(
  ns: string,
  options?: {
    hasEmbeddedSpa?: boolean;
    /** SPA build output dir relative to ClientApp/ — `dist` for the
     *  React/Vite embed, `build` for the SvelteKit adapter-static
     *  embed, `dist/browser` for the Angular `ng build` embed.
     *  Defaults to `dist`. */
    spaOutDir?: "dist" | "build" | "dist/browser";
    /** SPA build toolchain for the spa-build stage.  `vite` (default) uses the
     *  npm-only `node:*-alpine` base — react/vue/svelte/angular all bundle with
     *  a plain `npm run build`.  `feliz` needs the F# → JS Fable step first
     *  (`dotnet fable`), so its stage runs on a .NET-SDK image with Node layered
     *  on and `dotnet tool restore` ahead of the `npm run build`. */
    spaBuildKind?: "vite" | "feliz";
  },
): string {
  if (options?.hasEmbeddedSpa && options.spaBuildKind === "feliz") {
    // Fullstack mode — Feliz (Fable/F#) embed.  The spa-build stage carries
    // BOTH the .NET SDK (for `dotnet fable`, which compiles the F# view to JS)
    // and Node (for `vite build`, which bundles the Fable output), so it starts
    // from the .NET SDK image and layers Node on — the npm-only `node:*-alpine`
    // base the other four frameworks use can't run Fable.  Mirrors the Feliz
    // standalone Dockerfile (src/generator/feliz/from-contract.ts DOCKERFILE).  Vite
    // output is flat `dist/`, so the wwwroot COPY is unchanged.
    return `# syntax=docker/dockerfile:1
# Auto-generated — fullstack .NET + Feliz (embedded Fable/F# SPA).

FROM mcr.microsoft.com/dotnet/sdk:8.0 AS spa-build
WORKDIR /spa
${DEBIAN_CERTS_BLOCK}RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \\
  && apt-get install -y --no-install-recommends nodejs \\
  && rm -rf /var/lib/apt/lists/*
COPY ClientApp/ ./
RUN dotnet tool restore
${NPM_INSTALL_BLOCK}RUN npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS dotnet-build
WORKDIR /src
COPY certs/ /usr/local/share/ca-certificates/
RUN update-ca-certificates 2>&1 | tail -1 || true
COPY . .
RUN dotnet restore ${HOST_CSPROJ}
RUN dotnet publish ${HOST_CSPROJ} -c Release -o /app/publish --no-restore /p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
# wget for the compose healthcheck (see the other dockerfile branch).
RUN apt-get update -y && apt-get install -y --no-install-recommends wget \\
    && apt-get clean && rm -rf /var/lib/apt/lists/*
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080
COPY --from=dotnet-build /app/publish ./
# SPA bundle lands under wwwroot/ so UseStaticFiles + MapFallbackToFile
# can serve it on the same origin as the /api/* controller routes.
COPY --from=spa-build /spa/${options?.spaOutDir ?? "dist"} ./wwwroot
${DOTNET_NON_ROOT_BLOCK}ENTRYPOINT ["dotnet", "${ns}.dll"]
`;
  }
  if (options?.hasEmbeddedSpa) {
    // Fullstack mode — multi-stage build.  Stage 1 builds the React
    // SPA under ClientApp/, stage 2 builds the .NET project, stage 3
    // ships the runtime image with the .NET publish output AND the
    // SPA bundle copied into wwwroot/ so `app.UseStaticFiles()` +
    // `app.MapFallbackToFile("index.html")` can serve it on the same
    // origin as the API.  Two SDK images instead of one — costs a bit
    // of cache bandwidth but keeps the runtime image small.
    return `# syntax=docker/dockerfile:1
# Auto-generated — fullstack .NET + React (embedded SPA).

FROM node:24-alpine AS spa-build
WORKDIR /spa
${NODE_CERTS_BLOCK}COPY ClientApp/package.json ./
${NPM_INSTALL_BLOCK}COPY ClientApp/ ./
RUN npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS dotnet-build
WORKDIR /src
COPY certs/ /usr/local/share/ca-certificates/
RUN update-ca-certificates 2>&1 | tail -1 || true
COPY . .
RUN dotnet restore ${HOST_CSPROJ}
RUN dotnet publish ${HOST_CSPROJ} -c Release -o /app/publish --no-restore /p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
# wget for the compose healthcheck (see the other dockerfile branch).
RUN apt-get update -y && apt-get install -y --no-install-recommends wget \\
    && apt-get clean && rm -rf /var/lib/apt/lists/*
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080
COPY --from=dotnet-build /app/publish ./
# SPA bundle lands under wwwroot/ so UseStaticFiles + MapFallbackToFile
# can serve it on the same origin as the /api/* controller routes.
COPY --from=spa-build /spa/${options?.spaOutDir ?? "dist"} ./wwwroot
${DOTNET_NON_ROOT_BLOCK}ENTRYPOINT ["dotnet", "${ns}.dll"]
`;
  }
  return `# syntax=docker/dockerfile:1
# Auto-generated.

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
# Optional proxy CAs — drop *.crt files into ./certs/ to make the
# build trust them.  The directory always exists (with a .gitkeep),
# so this COPY is a no-op when no CAs are configured.
COPY certs/ /usr/local/share/ca-certificates/
RUN update-ca-certificates 2>&1 | tail -1 || true
COPY . .
RUN dotnet restore ${HOST_CSPROJ}
RUN dotnet publish ${HOST_CSPROJ} -c Release -o /app/publish --no-restore /p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
# wget is here so the compose healthcheck (which shells out to wget) works
# inside the aspnet image — without it the container reports unhealthy
# even though the API is responding on /health.
RUN apt-get update -y && apt-get install -y --no-install-recommends wget \\
    && apt-get clean && rm -rf /var/lib/apt/lists/*
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080
COPY --from=build /app/publish ./
${DOTNET_NON_ROOT_BLOCK}ENTRYPOINT ["dotnet", "${ns}.dll"]
`;
}

export function renderDockerignore(): string {
  return `# Auto-generated.
**/bin
**/obj
**/out
.git
.vs
.vscode
*.user
*.log
`;
}

/** One `/auth/me` value: the declared claim, with an `X id` (or `X id[]`)
 *  claim projected onto its raw value.  The strong-id record struct has no
 *  JSON converter (the wire DTOs carry the raw `Guid`), so serialising it
 *  shipped `{"value": "…"}` where node / python / elixir answer the bare id
 *  string the token carried. */
function meClaimValue(f: FieldIR): string {
  const access = `accessor.User.${upperFirst(f.name)}`;
  const optional = f.optional || f.type.kind === "optional";
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  if (t.kind === "id") return `${access}${optional ? "?" : ""}.Value`;
  if (isRefCollectionType(t)) {
    return `${access}${optional ? "?" : ""}.Select(v => v.Value).ToList()`;
  }
  return access;
}

/** The Program.cs block that puts the shared baseline security headers
 *  (`src/util/security-headers.ts`) on every response.  `Response.OnStarting`
 *  rather than a header write before `next`: a response produced further down
 *  (UseStatusCodePages, an exception handler that clears the response) still
 *  carries them.  Not `UseHsts`: it skips plain-http requests, which is every
 *  request behind a TLS-terminating proxy. */
function renderDotnetSecurityHeaders(): string {
  const offValues = SECURE_TRANSPORT_OFF_VALUES.map((v) => JSON.stringify(v)).join(" or ");
  return lines(
    `// Baseline security headers on every response (API answers, problem`,
    `// documents, the OpenAPI document, the embedded SPA).  Strict-Transport-`,
    `// Security only while ${SECURE_TRANSPORT_ENV} is on (the default); the local compose`,
    `// stack serves plain http and turns it off.`,
    `var ${DOTNET_RUNTIME.secureTransport} = (Environment.GetEnvironmentVariable(${JSON.stringify(SECURE_TRANSPORT_ENV)}) ?? "").Trim().ToLowerInvariant()`,
    `    is not (${offValues});`,
    `app.Use(async (HttpContext http, RequestDelegate next) =>`,
    `{`,
    `    http.Response.OnStarting(() =>`,
    `    {`,
    `        var headers = http.Response.Headers;`,
    ...BASELINE_SECURITY_HEADERS.map(
      ([name, value]) => `        headers[${JSON.stringify(name)}] = ${JSON.stringify(value)};`,
    ),
    `        if (${DOTNET_RUNTIME.secureTransport}) headers[${JSON.stringify(HSTS_HEADER[0])}] = ${JSON.stringify(HSTS_HEADER[1])};`,
    `        return Task.CompletedTask;`,
    `    });`,
    `    await next(http);`,
    `});`,
  );
}
