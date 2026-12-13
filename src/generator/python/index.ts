import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import { forwardsCallerCredential } from "../../ir/enrich/hosting-facts.js";
import { type BodylessRoute, bodylessRoutes } from "../../ir/plan/bodyless-routes.js";
import { cachePlanFor } from "../../ir/plan/cache.js";
import { codeLayout } from "../../ir/plan/code-layout.js";
import { historySchemas } from "../../ir/plan/history-tables.js";
import {
  channelPlan,
  deployableNeedsInbox,
  observableWorkflows,
  QUERY_PARAM_MISMATCH_MESSAGES,
  type QueryParamMismatchKind,
  routedPolymorphicRead,
} from "../../ir/plan/index.js";
import { routeContext, routeHandler } from "../../ir/plan/route-handler.js";
import { FROZEN_SYSTEM_TABLES } from "../../ir/plan/system-tables.js";
import { testPrincipalShape } from "../../ir/plan/test-principal.js";
import { STEP_PROBLEM_MEMBER } from "../../ir/plan/workflow-steps.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  DeployableIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedSystemIR,
  EventIR,
  RouteIR,
  SystemIR,
  TimerSourceIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../../ir/types/loom-ir.js";
import type { MigrationsIR } from "../../ir/types/migrations-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import {
  aggregatesCanTripDanglingReference,
  aggregatesHaveSavePreconditions,
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../ir/util/aggregate-flags.js";
import { apiResourceBindings } from "../../ir/util/api-resource-binding.js";
import { contextStaticSubpathRoutes, deriveContextOperations } from "../../ir/util/api-surface.js";
import { realtimeEventTypes } from "../../ir/util/channels.js";
import { CONSTANT_FORBIDDEN_DETAIL } from "../../ir/util/denial-detail.js";
import { entryResult } from "../../ir/util/entry-result.js";
import { aggregateHasFileField } from "../../ir/util/file-field.js";
import {
  foreignValueTypeSeeds,
  foreignValueTypes,
  resolveForeignEvents,
  valueObjectFieldTypes,
  withForeignValueTypes,
} from "../../ir/util/foreign-event-types.js";
import {
  foreignIdBrandNames,
  hostedContextIdTypeSources,
  userClaimIdTypeSources,
} from "../../ir/util/foreign-ids.js";
import { isTphConcrete } from "../../ir/util/inheritance.js";
import { mergeContexts } from "../../ir/util/merge-contexts.js";
import { orgContextPlan } from "../../ir/util/org-context.js";
import { valueObjectPool } from "../../ir/util/reachable-types.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../../ir/util/resolve-datasource.js";
import { hasValueObjectInvariants } from "../../ir/util/value-object-invariants.js";
import {
  aggregateRouteTypes,
  fieldCode,
  fieldFixedMessage,
  fieldSentenceSuffix,
  type WireRejectionClass,
  wireCode,
  wireFixedDetail,
  wireParams,
  wireSentence,
  wireStatus,
  wireTitle,
} from "../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
} from "../../ir/util/workflow-command-route.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { lines } from "../../util/code-builder.js";
import { hatchStub } from "../../util/hatch.js";
import { snake } from "../../util/naming.js";
import { RUNTIME_TABLES } from "../../util/runtime-tables.js";
import { headerParamName, RUNTIME_ENV, RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import {
  resetTableDiscoverySql,
  TEST_RESET_ENV,
  TEST_RESET_PATH,
  TEST_RESET_TOKEN_ENV,
} from "../../util/test-reset.js";
import { UUID_WIRE_PATTERN } from "../../util/uuid-wire.js";
import { DEV_AUTH_DISABLED_LOG, DEV_AUTH_ENV, devClaimFields } from "../_auth/dev-claims.js";
import { DEBIAN_CERTS_BLOCK, NODE_CERTS_BLOCK, NPM_INSTALL_BLOCK } from "../_docker/node-stage.js";
import { embedSpaInto } from "../_frontend/embedded-spa.js";
import { hasDomainFloorMessages } from "../_i18n/domain-floor.js";
import { PY_IMPORTS, pyModule, pyModuleBody, pyRef } from "../_imports/python.js";
import { ref, spellMarkers } from "../_imports/symbol.js";
import {
  errorArmProblemJsonSchema,
  opUnionResponses,
  unionMembersJsonSchema,
} from "../_payload/union-wire.js";
import { registryTableSql } from "../_persistence/registry-walk.js";
import {
  type SavePreconditionProblem,
  savePreconditionProblems,
} from "../_persistence/save-precondition-sql.js";
import { PYTHON_RUNTIME } from "../_symbols/plan.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import { generateAngularForContexts } from "../angular/index.js";
import { generateFelizForContexts } from "../feliz/index.js";
import { generateReactForContexts } from "../react/index.js";
import { generateSvelteForContexts } from "../svelte/index.js";
import { generateVueForContexts } from "../vue/index.js";
import { emitPythonApiClients } from "./api-client.js";
import { actorIdAttr, emitPyAuthFiles, renderPyStubUserKwargs } from "./auth-emit.js";
import {
  abstractBasesOf,
  buildPyBaseReaderFile,
  buildPyBaseRoutesFile,
  buildPyBaseUnionFile,
  concretesOf,
} from "./base-reader-builder.js";
import {
  byIdCacheUsesRedis,
  PY_INSTALL_BY_ID_CACHE_EVICTION,
  renderPyByIdCacheModule,
} from "./by-id-cache-builder.js";
import { buildPyChannelsFile } from "./channels-builder.js";
import { pyIsoHelperBody, pyMoneyQuantum } from "./codec-spelling.js";
import { buildPyDispatchFile, dispatchSubscriptionsOf } from "./dispatch-builder.js";
import { type OpFragment, renderPyAggregate } from "./emit/aggregate.js";
import { emitPyAudit } from "./emit/audit.js";
import { renderPyDomainServices } from "./emit/domain-service.js";
import { errorsPy } from "./emit/errors.js";
import { renderPyEventClasses, renderPyEvents, renderPyKernelEvents } from "./emit/events.js";
import { renderPyWirePrimitives, renderPyWireVoModels } from "./emit/http-models.js";
import { renderPyIds } from "./emit/ids.js";
import { renderPyContextIntegrationTest } from "./emit/integration-tests.js";
import { renderPythonMetricsFile } from "./emit/metrics.js";
import { emitPythonMigrations, MIGRATE_PY } from "./emit/migrations.js";
import { emitNumericHelpers } from "./emit/numeric.js";
import { OBS_LOG_PY, OBS_MIDDLEWARE_PY, renderPythonTracingFile } from "./emit/obs.js";
import { emitPyProvenance } from "./emit/provenance.js";
import { renderPyPlatformSchema, renderPySchema } from "./emit/schema.js";
import { buildPySeedFile } from "./emit/seed.js";
import { renderPyServiceTestsFile, renderPyTestsFile, renderPyVoTestsFile } from "./emit/tests.js";
import { renderPyEnumsAndValueObjects } from "./emit/value-objects.js";
import {
  emitPyExplicitHandlers,
  emitPyExplicitRouteRouter,
  sentHandlerNames,
  sentRecordResolver,
} from "./explicit-handlers-emit.js";
import { buildPyExternHookModule } from "./extern-builder.js";
import { renderPyFileRefModel, renderPyFilesRoutes } from "./files-routes-builder.js";
import {
  apiFiles,
  apiModules,
  authModule,
  contextFiles,
  contextModules,
  moduleDoc,
  PY_FILES,
  PYM,
  PyLayout,
  pathOfModule,
  resourceModule,
  SHARED_PACKAGE_INITS,
  vEvent,
  vIds,
  vVo,
  vWire,
} from "./layout.js";
import { componentRef } from "./openapi-responses-py.js";
import { PYTHON_PINS } from "./pins.js";
import { buildPyProjectionsFile } from "./projections-builder.js";
import { PyOutputMap } from "./py-output.js";
import { PY, pyIdType } from "./py-symbols.js";
import { buildPyQueryProjectionsFile } from "./query-projections-builder.js";
import { buildPyReadScopeFile, PY_INSTALL_READ_SCOPE } from "./read-scope-builder.js";
import { buildPyRealtimeFile } from "./realtime-builder.js";
import { buildPyRepositoryFile } from "./repository-builder.js";
import { buildPyDocumentRepositoryFile } from "./repository-document-builder.js";
import { buildPyEmbeddedRepositoryFile } from "./repository-embedded-builder.js";
import { buildPyEventSourcedRepositoryFile } from "./repository-eventsourced-builder.js";
import {
  type RepoPortSpec as PyRepoPortSpec,
  portMembersFromSource as pyPortMembersFromSource,
  renderRepositoryPortsFile,
} from "./repository-port-builder.js";
import { emitPyResourceFiles } from "./resource-clients.js";
import { buildPyRoutesFile } from "./routes-builder.js";
import { anyPyTimerUsesCron, renderPyTimerScheduler } from "./scheduler-builder.js";
import { renderPySecurityHeaders } from "./security-headers.js";
import { pySentence } from "./wire-policy-py.js";
import { contextsHoldSteps, renderPyWorkflowSteps, STEPS_MODULE } from "./workflow-steps-emit.js";
import { buildPyWorkflowsFile, commandWorkflowsOf } from "./workflows-builder.js";
// ---------------------------------------------------------------------------
// Python / FastAPI generator orchestrator.
//
// `generatePythonForContexts` is the single entry point called by the
// platform's `emitProject` (src/platform/python.ts).  It mirrors
// dotnet/index.ts's shape: iterate contexts → call per-emitter
// functions → add the project shell.
//
// File layout (grows slice by slice — https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/python-backend-plan.md):
//   pyproject.toml                  — uv-managed project + tool config
//   Dockerfile, .dockerignore       — python:3.13-slim + uv image
//   certs/.gitkeep                  — proxy-CA escape hatch
//   app/main.py                     — FastAPI app: CORS, /health, /ready
//   app/platform/settings.py                 — DATABASE_URL from env
//   app/platform/db/engine.py                — async engine + session factory
//   app/platform/db/transaction.py           — per-request tx boundary (commit-before-send)
//   <context>/…                    — ids / VOs / events / aggregates (S3+)
//   app/platform/db/schema.py, repositories/ — SQLAlchemy models + repos (S6)
//   app/platform/http/…                      — Pydantic DTOs + APIRouters (S7)
//   migrations/…                    — Alembic over MigrationsIR (S9)
// ---------------------------------------------------------------------------

export interface GeneratePythonArgs {
  contexts: EnrichedBoundedContextIR[];
  deployable: DeployableIR;
  sys: SystemIR;
  /** Forwarded to an embedded frontend bundle. */
  frontendContract?: FrontendContract;
  /** Per-deployable slice of `buildMigrations(sys, snapshots)`.
   *  Consumed by the Alembic emitter (S9); ignored until then. */
  migrations?: MigrationsIR[];
  /** Generate-time observability switch (S17). */
  emitTrace?: boolean;
  /** Generate-time source-map recorder (`--sourcemap`) — arrives already
   *  scoped to this deployable's output folder.  Undefined by default;
   *  every `.file(...)` call is a no-op when the origin is absent, so an
   *  unset recorder never changes output. */
  sourcemap?: SourceMapRecorder;
}

export function generatePythonForContexts(args: GeneratePythonArgs): Map<string, string> {
  // Where each piece of code lives: one package per hosted context and one per
  // served api, beside host/ platform/ kernel/ (generator/python/layout.ts).
  const plan = codeLayout({
    deployable: args.deployable,
    contexts: args.contexts,
    subdomains: args.sys.subdomains,
    apis: args.sys.apis,
  });
  const layout = new PyLayout(plan, args.contexts);
  const out = new PyOutputMap("generator/python/index", layout);
  // A module several emitters contribute to is assembled from parts in this
  // order: ids, then the declarations they name, the aggregates, the ports over
  // them, the services over those.
  const RANK = {
    ids: 0,
    valueObject: 1,
    event: 2,
    aggregate: 3,
    repository: 3,
    // The polymorphic base union / reader names its concretes, so it follows them.
    baseUnion: 3.5,
    port: 4,
    domainService: 5,
  } as const;
  const addPart = (module: string, text: string | null, rank: number): void => {
    if (text !== null) out.addPart(pathOfModule(module), moduleDoc(module), text, rank);
  };
  // Source-map work that needs the final text of a merged module runs after
  // `seal`.
  const afterSeal: (() => void)[] = [];
  const sourcemapOf = args.sourcemap;
  /** Anchor one part of a merged module: the part is a fragment of the module,
   *  its statements' regions layered onto the construct's whole-part region. */
  const mapPart = (
    module: string,
    text: string,
    origin: OriginRef | undefined,
    construct: string,
    opFragments?: OpFragment[],
  ): void => {
    if (!sourcemapOf) return;
    afterSeal.push(() => {
      const path = pathOfModule(module);
      const final = out.get(path)!;
      const body = spellMarkers(pyModuleBody(text));
      sourcemapOf.fragment(path, final, body, [
        { rel: [1, body.split("\n").length], origin, construct },
      ]);
      for (const frag of opFragments ?? []) {
        sourcemapOf.fragment(path, final, spellMarkers(frag.fragmentText), frag.subRegions);
      }
    });
  };
  const slug = pythonProjectName(args.deployable.name);
  const mergedBase = mergeContexts(args.contexts);
  const sourcemap = args.sourcemap;

  // Broker bindings (channels.md; M-T4.4 slices 2b + 7a): the broker-bound
  // channelSources this deployable wires via `channels:`.  Computed up front
  // because they widen the merged vocabulary — a consumer deployable need not
  // HOST the channel's owning context to react to its events; the wired
  // binding carries the routing knowledge across deployables (mirrors the
  // Hono orchestrator).
  const chPlan = channelPlan(args.contexts, { deployable: args.deployable, sys: args.sys });
  const channelBindings = chPlan.bindings;
  // The by-id read cache (`src/ir/plan/cache.ts`): the cached reads of the
  // hosted contexts, rendered into `app/host/by_id_cache.py` and the by-id routes.
  const cachedReads = args.contexts.flatMap(
    (ctx) => cachePlanFor(args.sys, ctx, args.deployable).cached,
  );
  const byIdCacheModule = renderPyByIdCacheModule(args.sys, args.deployable, cachedReads);
  if (byIdCacheModule) out.set(PY_FILES.byIdCache, byIdCacheModule);
  // Wired-but-foreign channels join the carrier set as minimal ChannelIR
  // stubs, so the dispatch derivation routes a hosted reactor off a channel
  // declared in a non-hosted context.  The stub knobs stay pinned to
  // broadcast/ephemeral: `durableEventTypes(merged)` is the HOSTED durable set
  // the outbox captures.  Whether a consumer dedupes a foreign durable event is
  // the plan's `receivesDurable`, not this set.
  const wiredForeignChannels = chPlan.foreignChannels.map((ch) => ({
    ...ch,
    delivery: "broadcast" as const,
    retention: "ephemeral" as const,
  }));
  const mergedPre: EnrichedBoundedContextIR = {
    ...mergedBase,
    channels: [...mergedBase.channels, ...wiredForeignChannels],
  };
  // Foreign events a hosted workflow consumes through a wired channel join
  // the deployable's event vocabulary: `app/platform/events.py` needs the
  // dataclass (the reactor handler constructs/matches it) and the
  // DomainEvent union carries it.  EVERY broker-carried event joins too,
  // subscribed or not — the consumer's codec must decode a carried type it
  // has no reactor for (the dispatch no-ops), or the broker driver would
  // wrongly dead-letter it as unknown.
  const knownEventNames = new Set(mergedBase.events.map((e) => e.name));
  const mergedSubscriptions = dispatchSubscriptionsOf(mergedPre);
  const carriedEventNames = channelBindings.flatMap((b) => b.events);
  const foreignConsumedEvents = resolveForeignEvents(
    [...mergedSubscriptions.map((s) => s.event), ...carriedEventNames],
    knownEventNames,
    args.sys,
  );
  // The value objects / enums those foreign events — or the hosted contexts'
  // own declarations (D15: a sibling-context enum / VO) — reach join too:
  // `app/platform/events.py` and the aggregate modules import them from
  // `<context>/contracts.py`, which must therefore declare them (eval
  // item 11).
  const foreignValues = foreignValueTypes(
    foreignValueTypeSeeds(foreignConsumedEvents, args.contexts),
    args.sys,
    mergedPre,
  );
  const merged: EnrichedBoundedContextIR = {
    ...withForeignValueTypes(mergedPre, foreignValues),
    events: [...mergedBase.events, ...foreignConsumedEvents],
  };
  const hasChannels = channelBindings.length > 0;
  // A broker consumer runs when a hosted reactor, event-triggered create or
  // projection fold consumes an event a wired binding carries.
  const hasChannelConsumers = chPlan.consumesFromBroker;
  // Durable broker-bound events (M-T4.4): carried by a wired
  // `queue`/`work` (or future `log`) channel — the producer path for these
  // rides the outbox relay (design §5), never the inline tee.  Intersected
  // with the HOSTED durable set: only a producer that hosts the channel's
  // context owns the outbox tier (see the stub-knob pin above).
  const durableBrokerEvents = chPlan.durableBrokerEvents;
  // Realtime SSE wire (channels.md Part I): any `delivery: broadcast` channel
  // makes its carried events UI-observable at GET /realtime/events.  Gates the
  // `app/host/realtime.py` module, the dispatcher's `RealtimeDispatcher` tee, and
  // the main.py router mount; a broadcast-free deployable stays byte-identical.
  const hasRealtime = realtimeEventTypes(merged).size > 0;

  // TimerSource scheduling (scheduling.md, M-T4.1).  A timer's emit
  // owner is DERIVED (no stamp): the deployable whose subdomain
  // `migrationsOwner` owns the for-event's context — the single-fire lock owner
  // == the DB owner.  Filter the system's timers to the ones THIS deployable
  // owns; a timer-free deployable stays byte-identical (no scheduling.py, no
  // apscheduler dep, no lifespan wiring).  Mirrors the Hono owner derivation.
  const ownedTimers: TimerSourceIR[] = (args.sys.timerSources ?? []).filter((ts) => {
    const sub = args.sys.subdomains.find((s) => s.contexts.some((c) => c.name === ts.context));
    return sub?.migrationsOwner === args.deployable.name;
  });
  const hasTimers = ownedTimers.length > 0;
  // A durable (`cron:`) timer pulls the procrastinate job store; an every-only
  // deployable stays on the in-process asyncio path with no extra dependency.
  const hasDurableTimers = anyPyTimerUsesCron(ownedTimers);

  // Fullstack-python branch (dotnet parity): a `ui:` mount embeds the
  // React SPA — routers move under /api/*, main.py serves wwwroot/ with
  // an index.html fallback, the Dockerfile becomes multi-stage, and the
  // React project is generated under ClientApp/.
  const hasEmbeddedSpa = !!args.deployable.uiName;
  // Dispatch on the hosted ui's framework — every embeddable frontend
  // (react / svelte / vue / angular / feliz) embeds under ClientApp/; only the
  // SPA build output dir differs: SvelteKit's adapter-static writes `build/`,
  // Angular's `ng build` nests the browser bundle under `dist/browser/`, every
  // other Vite SPA (react / vue / feliz) writes flat `dist/`.
  const uiFw = args.deployable.uiFramework;
  const spaOutDir = uiFw === "svelte" ? "build" : uiFw === "angular" ? "dist/browser" : "dist";
  // Feliz builds via `dotnet fable` + `vite build` (not npm-only), so its
  // spa-build stage needs a .NET-SDK+Node base image instead of node:24-alpine.
  const spaBuildKind = uiFw === "feliz" ? "feliz" : "vite";
  // Resource verb clients (resources.md): async client modules for the
  // objectStore / queue / api resources this deployable wires.  Workflow
  // / saga `resource-call`s import the verb helpers from these.
  const resources = emitPyResourceFiles(args.sys, args.deployable.dataSourceNames);
  for (const [path, content] of resources.files) out.set(path, content);
  // Typed in-system api clients (M-T4.8).  Emitted alongside the sourceType
  // adapters, not through them: an api-bound resource has no `storage`, so the
  // sourceType-keyed grouping skips it by design.
  const apiClients = emitPythonApiClients(apiResourceBindings(args.deployable, args.sys), args.sys);
  if (apiClients) out.set(PY_FILES.apiClients, apiClients);
  // File upload/download (M-T1.2): when this deployable hosts a File-bearing
  // aggregate AND binds an objectStore, mount root `/files` routes over that
  // store's bytes adapter (`<res>_put_bytes` / `<res>_get_bytes`).  The IR
  // validator (`loom.file-field-needs-object-storage`) guarantees the binding,
  // so no File field → emit nothing (byte-identical).  Mounted at root (not
  // under `/api`) to match Hono + the frontend api-client (`api.upload("/files")`).
  let hasFileRoutes = false;
  {
    const hasFileField = args.contexts.some((ctx) =>
      ctx.aggregates.some((agg) => aggregateHasFileField(agg)),
    );
    // A CALLEE's `File` field crosses into this project through the typed
    // api-client's response model, which annotates it `FileRef` — so the shared
    // TypedDict has to exist even when no LOCAL aggregate declares a File
    // field.  Only the MODULE is shared: `/files` routes stay gated on
    // `hasFileField`, since this deployable hosts no File-bearing aggregate and
    // binds no object store for one.
    const clientNeedsFileRef = apiClients?.includes("FileRef") === true;
    if (hasFileField || clientNeedsFileRef) {
      // The shared FileRef TypedDict the domain / schema / wire layers import.
      out.set(PY_FILES.fileRef, renderPyFileRefModel());
    }
    if (hasFileField) {
      const wired = new Set(args.deployable.dataSourceNames);
      const storeType = new Map(args.sys.storages.map((s) => [s.name, s.type] as const));
      const objStore = args.sys.dataSources.find(
        (r) => wired.has(r.name) && r.kind === "objectStore",
      );
      const st = objStore ? storeType.get(objStore.storageName) : undefined;
      if (objStore && st) {
        hasFileRoutes = true;
        out.set(
          PY_FILES.filesRoutes,
          renderPyFilesRoutes(snake(objStore.name), resourceModule(snake(st))),
        );
      }
    }
  }
  // PyJWT (with the `crypto` extra for RS256/ES256 JWKS verification) ships
  // in pyproject only under an `auth { oidc }` block.
  const oidcDeps = args.deployable.auth?.required && args.sys.auth ? ["pyjwt[crypto]==2.15.1"] : [];
  // Durable timer store: procrastinate drives the owned `cron:` timerSources
  // (Postgres-native periodic tasks — store-coordinated single-fire + missed-run
  // catch-up).  psycopg[binary] bundles libpq so the python:3.13-slim image needs
  // no apt libpq (the domain layer's asyncpg driver doesn't ship one).  Both are
  // added ONLY when this deployable owns a cron timer; an every-only (or
  // timer-free) project stays byte-identical.
  const timerDeps = hasDurableTimers ? ["procrastinate==3.10.0", "psycopg[binary]==3.3.6"] : [];
  // Broker transports (M-T4.4 slices 2b + 7a + 8a) — redis-py (MIT, design
  // §6a) speaks RESP to the compose-provisioned Valkey sidecar; aio-pika
  // (Apache-2.0) speaks AMQP 0-9-1 to the rabbitmq sidecar; aiokafka
  // (Apache-2.0, the asyncio-native kafka client) speaks to the
  // apache/kafka sidecar.  Per-transport wiring-gated so a channel-less
  // (or single-transport) pyproject stays byte-identical.
  // `POST /files` is a MULTIPART endpoint (`file: UploadFile`), and FastAPI
  // refuses to even BUILD such a route without python-multipart — it raises at
  // import time from `ensure_multipart_is_installed`, so the app never boots.
  // `uv sync` + `ruff` + `mypy --strict` all pass regardless (the dependency is
  // a RUNTIME import inside fastapi, invisible to every static tier), which is
  // exactly why this shipped: no corpus fixture declared a `File` field until
  // `file-download.ddd` (M-T6.39), so no python leg had ever booted one.
  // Wiring-gated on the same flag that emits the routes, so a File-free project
  // stays byte-identical.
  const fileDeps = hasFileRoutes ? ["python-multipart==0.0.32"] : [];
  const channelDeps = [
    ...(channelBindings.some((b) => b.transport === "redis") || byIdCacheUsesRedis(cachedReads)
      ? ["redis==6.4.0"]
      : []),
    ...(channelBindings.some((b) => b.transport === "rabbitmq") ? ["aio-pika==9.6.2"] : []),
    ...(channelBindings.some((b) => b.transport === "kafka") ? ["aiokafka==0.12.0"] : []),
  ];
  out.set(
    PY_FILES.pyproject,
    renderPyproject(
      slug,
      // httpx for the typed in-system api client (M-T4.8).  The restApi
      // ResourceAdapter declares it too, but an api-bound resource never
      // reaches that adapter (no storage → no sourceType), so without this the
      // emitted client imports a package the project doesn't depend on and
      // `mypy --strict` fails on the missing stub.
      [
        ...resources.deps,
        ...oidcDeps,
        ...timerDeps,
        ...fileDeps,
        ...channelDeps,
        ...(apiClients ? ["httpx==0.28.1"] : []),
      ],
      [...resources.devDeps],
      channelBindings.some((b) => b.transport === "kafka") ? ["aiokafka"] : [],
    ),
  );
  out.set(
    PY_FILES.dockerfile,
    hasEmbeddedSpa ? renderPyFullstackDockerfile(spaOutDir, spaBuildKind) : DOCKERFILE_PY,
  );
  out.set(PY_FILES.dockerignore, DOCKERIGNORE_PY);
  out.set(PY_FILES.certs, "");
  for (const init of SHARED_PACKAGE_INITS) out.set(init, "");
  out.set(PY_FILES.settings, renderSettings(slug));
  out.set(PY_FILES.dbEngine, ENGINE_PY);
  out.set(PY_FILES.dbTransaction, TRANSACTION_PY);
  // The session frames of a workflow `send` / `step`.
  if (contextsHoldSteps(args.contexts)) out.set(PY_FILES.dbSteps, renderPyWorkflowSteps());
  out.set(PY_FILES.obsLog, OBS_LOG_PY);
  out.set(PY_FILES.obsMiddleware, OBS_MIDDLEWARE_PY);
  // app/platform/obs/tracing.py — OTel tracer provider (conditional OTLP export); the
  // request middleware opens a SERVER span per request and threads
  // trace_id/span_id onto the carrier (M-T7.1).
  out.set(PY_FILES.obsTracing, renderPythonTracingFile(args.deployable.name));
  // app/platform/obs/metrics.py — Prometheus registry (default process/GC collectors
  // + the catalog's HTTP counter/histogram), served at GET /metrics and
  // recorded from the observability middleware's request_end seam.
  out.set(PY_FILES.obsMetrics, renderPythonMetricsFile());
  // A routed polymorphic base read (`GET /<bases>`) mounts beside its
  // concretes' routers.
  const routedBases = args.contexts.flatMap((c) =>
    abstractBasesOf(c).filter((b) => concretesOf(b, c).length > 0 && !!routedPolymorphicRead(b, c)),
  );
  // The aggregates (and routed polymorphic bases) whose derived routes the
  // deployable serves, each filed in the api unit serving its context.
  const routedEntries = [
    ...args.contexts.flatMap((c) =>
      c.aggregates.filter((a) => !a.isAbstract).map((a) => ({ name: a.name, context: c.name })),
    ),
    ...routedBases.map((b) => ({
      name: b.name,
      context: args.contexts.find((c) => c.aggregates.includes(b))!.name,
    })),
  ];
  const apiOfRoutes = (aggName: string): string => {
    const e = routedEntries.find((r) => r.name === aggName)!;
    return layout.routesApi(e.context);
  };
  // The api units holding derived routes, in the order main mounts them: the
  // served apis first, then the implicit one.
  const derivedApis = [...new Set(routedEntries.map((e) => layout.routesApi(e.context)))].sort(
    (x, y) => {
      const rank = (n: string): number => {
        const i = args.deployable.serves.indexOf(n);
        return i < 0 ? args.deployable.serves.length : i;
      };
      return rank(x) - rank(y);
    },
  );
  // A command workflow gets a POST route; an observable (correlation-bearing)
  // workflow gets read-only instance endpoints — either means `workflows_routes`
  // exists and `main` mounts it (an event-triggered-only saga is still
  // observable, parity with Hono / .NET).
  const hasWorkflows =
    commandWorkflowsOf(merged).length > 0 || observableWorkflows(merged.workflows).length > 0;
  // FOLDED projections drive projections_routes.py; query-time projections
  // (read-path-architecture.md rev.13) get their own query_projections_routes.py.
  const hasProjections = merged.projections.some(isMaterializedProjection);
  const hasQueryProjections = merged.projections.some(isQueryTimeProjection);
  const resolveDs = (agg: import("../../ir/types/loom-ir.js").AggregateIR) => {
    const owning = args.contexts.find((c) => c.aggregates.some((a) => a.name === agg.name));
    return owning
      ? resolveDataSourceConfig(agg as EnrichedAggregateIR, owning, args.sys)
      : undefined;
  };
  // The read-scope hook (`app/host/read_scope.py`): every declared read
  // restriction rides one ORM `do_orm_execute` listener.  It names every
  // context's row classes, so it lives in the host and the entrypoint installs
  // it before the first request, ahead of every session a route, seed, timer or
  // consumer of the process opens.
  const readScopeFile = buildPyReadScopeFile(
    args.contexts,
    (agg) =>
      agg.persistedAs !== "eventLog" &&
      (isTphConcrete(
        agg,
        args.contexts.find((c) => c.aggregates.includes(agg))?.aggregates ?? [],
      ) ||
        effectiveSavingShape(agg, resolveDs(agg)) !== "document"),
  );
  // Per-workflow saga-table schema — resolved from the workflow's OWNING
  // context (map-back by name, since `merged` unions several), so its
  // correlation-state / event-log table lands in the context schema.
  const resolveWorkflowSchema = (wf: import("../../ir/types/loom-ir.js").WorkflowIR) => {
    const owning = args.contexts.find((c) => c.workflows.some((w) => w.name === wf.name));
    return owning ? resolveContextSchema(owning, args.sys) : undefined;
  };
  // Per-projection read-model-table schema — same owning-context map-back.
  const resolveProjectionSchema = (proj: import("../../ir/types/loom-ir.js").ProjectionIR) => {
    const owning = args.contexts.find((c) => c.projections.some((p) => p.name === proj.name));
    return owning ? resolveContextSchema(owning, args.sys) : undefined;
  };
  // Per-stream OWNING-context name — maps an event-sourced aggregate / workflow
  // to the context that declares it, so the merged multi-context schema names
  // each `<ctx>_events` model after its owner (matching the per-aggregate
  // repository + migrations), not the merged context name.
  const resolveStreamContext = (streamName: string): string | undefined =>
    args.contexts.find(
      (c) =>
        c.aggregates.some((a) => a.name === streamName) ||
        c.workflows.some((w) => w.name === streamName),
    )?.name;
  // The models first: every module that names a row class resolves it against
  // what these declare.  A context's rows sit in its own `models.py` under its
  // own `Base`; the runtime tables no context owns sit in the platform's.
  for (const ctx of args.contexts) {
    const view: EnrichedBoundedContextIR = {
      ...merged,
      name: ctx.name,
      aggregates: ctx.aggregates,
      workflows: ctx.workflows,
      projections: ctx.projections,
    };
    const models = renderPySchema(
      view,
      resolveDs,
      resolveWorkflowSchema,
      resolveProjectionSchema,
      resolveStreamContext,
    );
    if (models === null) continue;
    layout.declareRows(ctx.name, models.rows);
    out.set(contextFiles(ctx.name).models, models.text);
  }
  const platformModels = renderPyPlatformSchema(merged);
  layout.declareRows("platform", platformModels.rows);
  out.set(PY_FILES.dbSchema, platformModels.text);
  out.set(PY_FILES.dbInit, "");
  if (readScopeFile) out.set(PY_FILES.readScope, readScopeFile);
  // Auth scaffolding (docs/auth.md): only an `auth: required` deployable
  // (whose system declares a `user { ... }` block) carries the verifier
  // registry + middleware — anonymous deployables stay byte-identical.
  const authRequired = !!(args.deployable.auth?.required && args.sys.user);
  // The principal's id attribute — a bare `currentUser` lifecycle-stamp value
  // resolves to `current_user.<attr>`.  Only meaningful under auth; principal
  // stamps without auth are gated upstream (loom.stamp-principal-without-auth).
  const principalIdAttr = authRequired && args.sys.user ? actorIdAttr(args.sys.user) : undefined;
  // An `auth { oidc }` block drives the generated OIDC verifier + handshake;
  // absent it, the dev stub keeps a fresh stack callable out of the box.
  const oidc = authRequired ? args.sys.auth : undefined;
  if (authRequired && args.sys.user)
    emitPyAuthFiles(
      args.sys.user,
      out,
      oidc,
      args.sys.tenancy?.claimField,
      orgContextPlan(args.sys, args.deployable.contextNames),
      registryTableSql(args.sys),
    );
  // First-boot seeding (database-seeding.md): emitted only when a
  // dataset survives filtering (rows on concrete aggregates); the
  // lifespan runs seeds right after migrations (Hono/.NET boot order).
  const seedFile = buildPySeedFile(merged, (aggName) => {
    const agg = merged.aggregates.find((a) => a.name === aggName);
    return agg ? resolveDs(agg)?.schema : undefined;
  });
  const hasSeeds = seedFile != null;
  // Durable-channel outbox relay (docs/channels.md): when a
  // durable channel carries a *subscribed* event, `app/host/dispatch.py` ships
  // `start_outbox_relay`, which the lifespan kicks off as a background
  // task. adds the workflow-less durable-broker PRODUCER
  // (design §5): no subscription, but the relay must still drain the outbox
  // to publish.  No durable channel → byte-identical boot.
  const startsRelay = chPlan.hasOutbox;
  // A consumer claims in the consumer inbox (`src/ir/plan/consumer-inbox.ts`):
  // the lifespan runs the inbox purge.
  const consumerDedupes = deployableNeedsInbox(args.contexts, chPlan);
  const inboxPurge = consumerDedupes;
  // Explicit transport layer (unfoldable-api-derivation.md, A2): one APIRouter
  // per served api whose `route` list resolves to a hosted handler, dispatching
  // each route to its `<context>/service.py` function.  Emitted before
  // renderMain so main can `include_router` the ones that landed (the router
  // files themselves need no dispatcher — only the handler modules do, emitted
  // below once `hasDispatch` is known).  Routes to non-hosted contexts skip.
  const explicitRouteApis: string[] = [];
  for (const apiName of args.deployable.serves) {
    const api = args.sys.apis.find((a) => a.name === apiName);
    if (
      api &&
      emitPyExplicitRouteRouter(api, api.routes, args.contexts, out, {
        deployable: args.deployable,
        sys: args.sys,
      })
    ) {
      explicitRouteApis.push(api.name);
    }
  }
  out.set(
    PY_FILES.main,
    renderMain(
      args.sys.name,
      derivedApis,
      hasWorkflows,
      hasProjections,
      hasQueryProjections,
      authRequired ? args.sys.user : undefined,
      hasSeeds,
      hasEmbeddedSpa,
      startsRelay,
      !!oidc,
      explicitRouteApis,
      hasTimers,
      hasChannels,
      hasChannelConsumers,
      hasRealtime,
      hasFileRoutes,
      contextStaticSubpathRoutes(args.contexts),
      forwardsCallerCredential(args.deployable, args.sys),
      byIdCacheModule !== null,
      inboxPurge,
      !!readScopeFile,
    ),
  );
  if (hasEmbeddedSpa) {
    // Dispatch on the hosted ui's framework — every embeddable frontend
    // (react / svelte / vue / angular / feliz) embeds under ClientApp/ hitting
    // `/api` on its own origin; only the SPA build output dir differs (see
    // spaOutDir above, consumed by the multi-stage Dockerfile's COPY).
    const embedOpts = {
      apiBaseUrl: "/api",
      pathPrefix: "ClientApp/",
      frontendContract: args.frontendContract,
    } as const;
    const spaFiles =
      uiFw === "svelte"
        ? generateSvelteForContexts(args.contexts, args.sys, args.deployable, embedOpts)
        : uiFw === "vue"
          ? generateVueForContexts(args.contexts, args.sys, args.deployable, embedOpts)
          : uiFw === "angular"
            ? generateAngularForContexts(args.contexts, args.sys, args.deployable, embedOpts)
            : uiFw === "feliz"
              ? generateFelizForContexts(args.contexts, args.sys, args.deployable, embedOpts)
              : generateReactForContexts(args.contexts, args.sys, args.deployable, embedOpts);
    // Drop the SPA pack's host-owned root files (Dockerfile / .dockerignore /
    // certs / e2e) and emit ClientApp/.gitignore — shared with the dotnet /
    // java embed hosts (see embedded-spa.ts).
    embedSpaInto(out, spaFiles, uiFw);
  }

  // Foreign id brands (M-T4.4): id targets referenced by broker-consumed
  // foreign events (and the correlating workflow state fields) whose owning
  // aggregate this deployable doesn't host.
  const hostedIdNames = new Set(
    merged.aggregates.flatMap((a) => [a.name, ...a.parts.map((p) => p.name)]),
  );
  const foreignIdNames = foreignIdBrandNames(hostedIdNames, [
    ...foreignConsumedEvents.flatMap((e) => e.fields.map((f) => f.type)),
    ...valueObjectFieldTypes(foreignValues.valueObjects),
    ...hostedContextIdTypeSources([merged]),
    ...userClaimIdTypeSources(args.sys.user),
  ]);
  // Ids: each aggregate's and part's brand is filed with its context's
  // published declarations; the brands of contexts hosted elsewhere in the kernel.
  const idNamesBy = new Map<string, string[]>();
  const fileId = (name: string): void => {
    const m = layout.resolve(vIds(name));
    idNamesBy.set(m, [...(idNamesBy.get(m) ?? []), name]);
  };
  for (const a of merged.aggregates) {
    fileId(a.name);
    for (const p of a.parts) fileId(p.name);
  }
  for (const n of foreignIdNames) fileId(n);
  for (const [m, names] of idNamesBy) addPart(m, renderPyIds(names), RANK.ids);
  // `ConcurrencyError` (+ its 409 handler) rides on either the `versioned`
  // guarded write's stale-write rejection or an event-sourced aggregate's
  // append-time `(stream_id, version)` 23505 collision — a concurrency-free app
  // omits both and stays byte-identical.
  const hasConcurrency = aggregatesNeedConcurrency(merged.aggregates);
  out.set(
    PY_FILES.errors,
    errorsPy(
      hasConcurrency,
      hasValueObjectInvariants(merged),
      hasDomainFloorMessages(merged),
      hasExternOperation(merged),
      aggregatesHaveSavePreconditions(merged.aggregates),
    ),
  );
  // Enums, value objects and events, each in the module the layout files it in.
  const enumsBy = groupBy(merged.enums, (e) => layout.resolve(vVo(e.name)));
  const valueObjectsBy = groupBy(merged.valueObjects, (v) => layout.resolve(vVo(v.name)));
  for (const m of new Set([...enumsBy.keys(), ...valueObjectsBy.keys()])) {
    addPart(
      m,
      renderPyEnumsAndValueObjects(enumsBy.get(m) ?? [], valueObjectsBy.get(m) ?? []),
      RANK.valueObject,
    );
  }
  for (const [m, events] of groupBy(merged.events, (e) => layout.resolve(vEvent(e.name)))) {
    addPart(m, renderPyEventClasses(events), RANK.event);
  }
  out.set(PY_FILES.kernelEvents, renderPyKernelEvents());
  out.set(PY_FILES.events, renderPyEvents(merged));

  out.set(PY_FILES.dbWire, WIRE_PY);
  out.set(PY_FILES.dbMigrate, MIGRATE_PY);
  const hasPaged =
    routedBases.length > 0 ||
    merged.repositories.some((r) => r.finds.some((f) => pagedReturn(f.returnType) != null));
  // The paged carrier lives in the DOMAIN layer (not app.platform.db) so the ORM-neutral
  // repository Protocol can reference it without importing the db package.
  if (hasPaged) out.set(PY_FILES.paging, PAGING_PY);
  // The runner reads migrations/chains.json at boot; .gitkeep keeps the
  // Docker COPY valid for a deployable with no chain to apply.
  out.set(PY_FILES.migrationsKeep, "");
  emitPythonMigrations(args.migrations ?? [], out, args.sys);
  // Provenance runtime (provenance.md): the SDK modules.  Its DDL (the
  // co-located `<field>_provenance` columns + `provenance_records`) is
  // ordinary MigrationsIR, rendered above.  No-op when no aggregate declares a
  // provenanced field, so non-provenance projects stay byte-identical.
  emitPyProvenance(args.contexts, out, historySchemas(args.contexts, args.sys, "provenance")[0]);
  // Per-operation audit runtime (audit-and-logging.md): the AuditRecordRow
  // model (its `audit_records` DDL is MigrationsIR too).  No-op when no
  // aggregate declares an `audited` op, so non-audit projects stay
  // byte-identical.  The per-op capture + the record_audit helper are wired by
  // routes-builder.ts / repository-builder.ts.
  emitPyAudit(
    args.contexts,
    out,
    args.deployable.auth?.required && args.sys.user ? args.sys.user : undefined,
    historySchemas(args.contexts, args.sys, "audit")[0],
  );
  if (seedFile != null) out.set(PY_FILES.seed, seedFile);

  // In-process event dispatch (channels.md): only when a channel routes
  // a subscribed event does `app/host/dispatch.py` exist — and then every
  // repository constructed by routes/workflows takes the live
  // dispatcher instead of the Noop (mirrors Hono's createApp default).
  // Only collected when a recorder is actually threaded in — a
  // no-sourcemap run pays no per-statement bookkeeping cost.
  // `app/host/dispatch.py` pools every reactor / event-create handler, so it
  // never gets a whole-file region — only these fragment-only statement
  // regions (mirrors `workflows_routes.py` at).
  const dispatchOpFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
  // The request a workflow `send` constructs, and the handlers it reaches.
  const sentRecord = sentRecordResolver(args.contexts, {
    deployable: args.deployable,
    sys: args.sys,
  });
  const sentHandlers = sentHandlerNames(args.contexts);
  const dispatchFile = buildPyDispatchFile(
    merged,
    args.sys,
    dispatchOpFragments,
    resolveStreamContext,
    hasChannels,
    durableBrokerEvents,
    hasRealtime,
    authRequired,
    chPlan.hasOutbox,
    chPlan.receivesDurable,
    sentRecord,
  );
  const hasDispatch = dispatchFile != null;
  // Broker transport module (M-T4.4 slices 2b + 7a): the redis.asyncio /
  // aio-pika drivers, CloudEvents envelope codec, publish half of the tee,
  // and — where a hosted reactor subscribes — the consumer side.
  // Channel-less projects stay byte-identical.
  if (hasChannels) {
    out.set(
      PY_FILES.channels,
      buildPyChannelsFile(
        channelBindings,
        merged.events,
        hasChannelConsumers,
        durableBrokerEvents.size > 0,
        valueObjectPool(merged),
        authRequired,
        durableBrokerEvents.size > 0 || consumerDedupes,
      ),
    );
  }
  if (hasRealtime) {
    const realtimeFile = buildPyRealtimeFile(merged, args.sys);
    if (realtimeFile) out.set(PY_FILES.realtime, realtimeFile);
  }
  if (dispatchFile != null) {
    out.set(PY_FILES.dispatch, dispatchFile);
    if (sourcemap && dispatchOpFragments) {
      for (const frag of dispatchOpFragments) {
        sourcemap.fragment(
          PY_FILES.dispatch,
          out.get(PY_FILES.dispatch)!,
          spellMarkers(frag.fragmentText),
          frag.subRegions,
        );
      }
    }
  }

  // TimerSource scheduler (scheduling.md, M-T4.1): one APScheduler job
  // per owned timer, dispatching each tick through the same in-process
  // dispatcher the sagas use.  Emitted only when this deployable owns a timer
  // (see `ownedTimers` above); the lifespan wiring in `renderMain` is gated on
  // the same `hasTimers`.
  if (hasTimers) {
    const eventByName = new Map<string, EventIR>(merged.events.map((e) => [e.name, e]));
    out.set(PY_FILES.scheduling, renderPyTimerScheduler(ownedTimers, eventByName, hasDispatch));
  }

  // The server never translates a response: every refusal carries the catalog
  // `code` a client localizes it by, so there is no backend message catalog.
  out.set(PY_FILES.httpSecurityHeaders, renderPySecurityHeaders());
  out.set(
    PY_FILES.httpProblem,
    renderProblemPy(
      collectOpUnions(
        [merged],
        args.deployable.serves.flatMap(
          (n) => args.sys.apis.find((a) => a.name === n)?.routes ?? [],
        ),
      ),
      aggregatesHaveUniqueKeys(merged.aggregates),
      hasConcurrency,
      // The dangling-reference arm's own gate — a project with no cross-aggregate
      // `X id` field cannot trip 23503 on a write, so it stays byte-identical.
      aggregatesCanTripDanglingReference(merged.aggregates),
      // App-wide structural-conflict statuses (M-T3.4a): the enriched system
      // carries the map folded across every api's `httpStatus`. The global
      // exception handlers have no per-context tag, so they read it here.
      (args.sys as EnrichedSystemIR).structuralErrorStatuses,
      // M-T5.1: the value-object-invariant handler rides on a hosted value
      // object declaring an invariant; a project without one is byte-identical.
      hasValueObjectInvariants(merged),
      // M-T1.11 (c): the domain-floor code answer rides on a named
      // aggregate rule the same way.
      hasDomainFloorMessages(merged),
      // An unfilled `extern` operation hook answers 501.
      hasExternOperation(merged),
      aggregateRouteTypes(args.contexts),
      savePreconditionProblems(args.contexts),
      // A failure inside a named workflow step answers with the step's name.
      contextsHoldSteps(args.contexts, true),
      bodylessRoutes(
        args.contexts,
        args.deployable.serves.flatMap((n) => args.sys.apis.filter((a) => a.name === n)),
      ),
    ),
  );
  out.set(PY_FILES.httpWire, renderPyWirePrimitives(merged));
  for (const [m, vos] of groupBy(merged.valueObjects, (v) => layout.resolve(vWire(v.name)))) {
    addPart(m, renderPyWireVoModels(vos, merged), RANK.valueObject);
  }
  const projectionsFile = buildPyProjectionsFile(merged);
  if (projectionsFile != null) out.set(PY_FILES.projectionsRoutes, projectionsFile);
  const queryProjectionsFile = buildPyQueryProjectionsFile(merged, hasDispatch);
  if (queryProjectionsFile != null) out.set(PY_FILES.queryProjectionsRoutes, queryProjectionsFile);
  // Only collected when a recorder is actually threaded in — a
  // no-sourcemap run pays no per-statement bookkeeping cost.
  // `app/host/workflows_routes.py` pools every command workflow, so it
  // never gets a whole-file region — only these fragment-only statement
  // regions.
  const workflowOpFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
  const workflowsFile = buildPyWorkflowsFile(
    merged,
    hasDispatch,
    args.sys,
    workflowOpFragments,
    sentRecord,
  );
  if (workflowsFile != null) {
    out.set(PY_FILES.workflowsRoutes, workflowsFile);
    if (sourcemap && workflowOpFragments) {
      for (const frag of workflowOpFragments) {
        sourcemap.fragment(
          PY_FILES.workflowsRoutes,
          out.get(PY_FILES.workflowsRoutes)!,
          spellMarkers(frag.fragmentText),
          frag.subRegions,
        );
      }
    }
  }

  // Domain services (domain-services.md): the stateless pure functions of each
  // `domainService`, filed with the domain of the context declaring it.
  for (const ctx of args.contexts) {
    const view: EnrichedBoundedContextIR = { ...merged, domainServices: ctx.domainServices };
    for (const svc of renderPyDomainServices(view)) {
      addPart(contextModules(ctx.name).domain, svc.content, RANK.domainService);
    }
  }

  // Value-object / domain-service unit tests (test-placement.md) —
  // colocated pytest modules under tests/<context>/, emitted off the merged
  // context; only when the subject declares a `test`.
  for (const vo of merged.valueObjects) {
    const voTests = renderPyVoTestsFile(vo, merged, testPrincipalShape(args.sys));
    if (!voTests) continue;
    const home = plan.homeOf("value-object", vo.name);
    out.set(
      home?.unit === "context"
        ? contextFiles(home.context).test(vo.name)
        : `${PY_FILES.testsRoot}/test_${snake(vo.name)}.py`,
      voTests,
    );
  }
  for (const ctx of args.contexts) {
    for (const svc of ctx.domainServices) {
      const svcTests = renderPyServiceTestsFile(svc, merged, testPrincipalShape(args.sys));
      if (svcTests) out.set(contextFiles(ctx.name).test(svc.name), svcTests);
    }
  }

  // Context INTEGRATION test (test-placement.md) — an in-process,
  // repository-backed cross-aggregate test module reading TEST_DATABASE_URL, no HTTP.
  // Python merges the deployable's contexts into one app, so this is one
  // combined module (`merged.tests` carries every context's integration tests).
  // Its dispatcher is the one the host's dispatch module actually defines: that
  // module exists only under a dispatch condition, and its pure-producer shape
  // has no `InProcessDispatcher` — so the test reads the class off the emitted file.
  const integrationTests = renderPyContextIntegrationTest(merged, {
    inProcessDispatcher: /^class InProcessDispatcher\b/m.test(dispatchFile ?? ""),
    // The auth layer ships under the same condition.
    ...(authRequired && args.sys.user
      ? {
          principal: {
            user: testPrincipalShape(args.sys),
          },
        }
      : {}),
  });
  if (integrationTests) {
    out.set(`${PY_FILES.testsRoot}/test_${snake(merged.name)}_integration.py`, integrationTests);
  }

  // Per-aggregate emission stays per-context — each aggregate is emitted in
  // the context that owns it.  An abstract base owns no instantiable domain
  // class; it gets the polymorphic union alias + read-only reader instead.
  for (const ctx of args.contexts) {
    const files = contextFiles(ctx.name);
    const mods = contextModules(ctx.name);
    // Domain-side repository PORTS (audit S7) — the `<Agg>RepositoryPort`
    // Protocols the domain services depend on (in place of the concrete
    // repository class).  Members are DERIVED from each concrete repo's own
    // public async method headers as it is emitted.
    const pyPortSpecs: PyRepoPortSpec[] = [];
    for (const base of abstractBasesOf(ctx)) {
      const concretes = concretesOf(base, ctx);
      if (concretes.length === 0) continue;
      const baseConstruct = `${ctx.name}.${base.name}`;
      const baseDomain = buildPyBaseUnionFile(base, concretes);
      addPart(mods.domain, baseDomain, RANK.baseUnion);
      mapPart(mods.domain, baseDomain, base.origin, baseConstruct);
      const baseRepo = buildPyBaseReaderFile(base, concretes, ctx);
      addPart(mods.repository, baseRepo, RANK.baseUnion);
      mapPart(mods.repository, baseRepo, base.origin, baseConstruct);
      if (routedBases.includes(base)) {
        const baseRoutesPath = apiFiles(apiOfRoutes(base.name)).aggregateRoutes(base.name);
        out.set(baseRoutesPath, buildPyBaseRoutesFile(base, ctx));
        sourcemap?.file(baseRoutesPath, out.get(baseRoutesPath)!, base.origin, baseConstruct);
      }
    }
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      const construct = `${ctx.name}.${agg.name}`;
      // Only collected when a recorder is actually threaded in — a
      // no-sourcemap run pays no per-statement bookkeeping cost.
      const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
      const domainContent = renderPyAggregate(
        agg,
        ctx,
        args.emitTrace,
        principalIdAttr,
        opFragments,
      );
      addPart(mods.domain, domainContent, RANK.aggregate);
      mapPart(mods.domain, domainContent, agg.origin, construct, opFragments);
      // Extern (b) (docs/extern.md): the scaffold-once, user-owned hook
      // module the aggregate's extern-op bodies delegate to.  It carries the
      // `loom:scaffold-once` marker, so the CLI writer PRESERVES the filled-in
      // copy on regen (the sourcemap deliberately does NOT anchor it — it is
      // user-owned, not regenerated).
      const externHook = buildPyExternHookModule(agg, ctx.name);
      if (externHook != null) {
        out.set(files.externInit, "");
        out.set(files.extern(agg.name), hatchStub(externHook, `${ctx.name}.${agg.name}`));
      }
      const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
      // TPH (`sharedTable`) BEATS the saving-shape modifier — see the ordering
      // comment in `emit/schema.ts`: a TPH concrete owns no table of its own, so
      // the shared DDL gives it the base's row plus RELATIONAL child tables for
      // its containments and no jsonb column anywhere.  The embedded repository
      // would write a jsonb root to a table that does not exist (pairwise F13),
      // so a TPH concrete takes the relational builder whatever its `shape:`
      // says.  (`document` / `eventLog` can never reach a `sharedTable` base —
      // `loom.es-tph-forced-own-table` — so only `embedded` is re-routed here.)
      const tphConcrete = isTphConcrete(agg, ctx.aggregates);
      const repoContent =
        agg.persistedAs === "eventLog"
          ? buildPyEventSourcedRepositoryFile(agg, repo, ctx)
          : !tphConcrete && effectiveSavingShape(agg, resolveDs(agg)) === "document"
            ? buildPyDocumentRepositoryFile(agg, repo, ctx)
            : !tphConcrete && effectiveSavingShape(agg, resolveDs(agg)) === "embedded"
              ? buildPyEmbeddedRepositoryFile(agg, repo, ctx)
              : buildPyRepositoryFile(agg, repo, ctx);
      addPart(mods.repository, repoContent, RANK.repository);
      mapPart(mods.repository, repoContent, repo?.origin ?? agg.origin, construct);
      pyPortSpecs.push({ aggName: agg.name, members: pyPortMembersFromSource(repoContent) });
      const routesPath = apiFiles(apiOfRoutes(agg.name)).aggregateRoutes(agg.name);
      // The id-import candidate pool is `ctx.aggregates` + these.  An `X id`
      // field pointing at an aggregate in ANOTHER CONTEXT of the SAME
      // deployable is in neither: not in `ctx.aggregates` (different context),
      // and not in `foreignIdNames` (that set is the NON-hosted brands).  So
      // `Thing.create(owner=OwnerId(body.owner))` emitted a call to a name the
      // module never imported — `mypy` name-defined, and a `NameError` 500 on
      // the first create request at runtime, since the reference only evaluates
      // inside the handler.  Hosted siblings join the pool; `refersTo` still
      // gates each one, so an aggregate that references none is byte-identical.
      const routesContent = buildPyRoutesFile(
        agg,
        repo,
        ctx,
        hasDispatch,
        [...foreignIdNames, ...merged.aggregates.map((a) => a.name)],
        cachedReads.find((c) => c.context === ctx.name && c.aggregate === agg.name),
      );
      out.set(routesPath, routesContent);
      sourcemap?.file(routesPath, out.get(routesPath)!, agg.origin, construct);
      const tests = renderPyTestsFile(agg, ctx, testPrincipalShape(args.sys));
      if (tests != null) {
        const testsPath = files.test(agg.name);
        out.set(testsPath, tests);
        sourcemap?.file(testsPath, out.get(testsPath)!, agg.origin, construct);
      }
    }
    addPart(mods.domain, renderRepositoryPortsFile(pyPortSpecs) ?? null, RANK.port);
    out.set(files.init, "");
  }
  // Explicit application layer (unfoldable-api-derivation.md, A2): commandHandler
  // / queryHandler → the context's `service.py`.  Per-context (handlers live on a
  // context); no-op for a deployable with none.  The served-api routers that
  // call these were emitted before renderMain.
  for (const ctx of args.contexts)
    emitPyExplicitHandlers(
      ctx,
      out,
      hasDispatch,
      args.sys,
      { deployable: args.deployable, sys: args.sys },
      sentHandlers,
    );
  // The api units: each holds every derived route of the contexts it exposes
  // behind one router, beside its explicit routes.
  for (const api of new Set([...derivedApis, ...explicitRouteApis])) {
    out.set(apiFiles(api).init, "");
  }
  for (const api of derivedApis) {
    out.set(
      apiFiles(api).router,
      renderPyApiRouter(
        api,
        routedEntries.filter((e) => layout.routesApi(e.context) === api).map((e) => e.name),
      ),
    );
  }
  // The shared units' packages.
  out.set(PY_FILES.hostInit, "");
  out.set(PY_FILES.kernelInit, "");
  // Every merged module is complete: write them, then anchor the source map.
  out.seal();
  for (const task of afterSeal) task();
  // LAST — once every module is written, emit the numeric helper module if any
  // of them referenced it (see emit/numeric.ts).
  emitNumericHelpers(out);
  // The ids the shared units name were resolved while their files were
  // written; the facade re-exporting them is the one place a platform module
  // reaches a context's published ids.
  const claimIds = layout.platformIdNames;
  if (claimIds.length > 0) out.set(PY_FILES.hostIds, renderHostIds(claimIds));
  return out.assertFinal();
}

/** `app/host/ids.py`: the published id brands platform modules name. */
function renderHostIds(names: readonly string[]): string {
  const refs = [...names].sort().map((n) => pyIdType(n));
  return lines(
    '"""Ids of contexts that the shared units name.  Auto-generated."""',
    "",
    PY_IMPORTS,
    "",
    `__all__ = [${refs.map((r) => `"${r}"`).join(", ")}]`,
    "",
  );
}

/** The module text of an api unit's router: every derived route of the api. */
function renderPyApiRouter(api: string, aggregates: readonly string[]): string {
  return lines(
    `"""${api} router.  Auto-generated."""`,
    "",
    "from fastapi import APIRouter",
    ...aggregates.map(
      (name) =>
        `from ${apiModules(api).aggregateRoutes(name)} import router as ${snake(name)}_router`,
    ),
    "",
    "router = APIRouter()",
    ...aggregates.map((name) => `router.include_router(${snake(name)}_router)`),
    "",
  );
}

/** PEP 508-safe project name — same camelCase→snake folding the system
 *  orchestrator's `serviceSlug` applies to the deployable folder /
 *  database name, so the three stay aligned. */
export function pythonProjectName(deployableName: string): string {
  return deployableName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function renderPyproject(
  slug: string,
  extraDeps: readonly string[] = [],
  extraDevDeps: readonly string[] = [],
  /** Untyped third-party modules to exempt from `mypy --strict`'s
   *  import-untyped gate (e.g. aiokafka ships no py.typed marker). */
  untypedModules: readonly string[] = [],
): string {
  const dep = (r: string) => `  "${r}",`;
  return lines(
    "# Auto-generated by Loom.  Pin via .loomignore to customise.",
    "[project]",
    `name = "${slug}"`,
    `version = "0.1.0"`,
    `requires-python = ">=3.13"`,
    "dependencies = [",
    [...PYTHON_PINS.dependencies, ...extraDeps].map(dep),
    "]",
    "",
    "[dependency-groups]",
    "dev = [",
    [...PYTHON_PINS.devDependencies, ...extraDevDeps].map(dep),
    "]",
    "",
    "# A pip editable install (`pip install -e .`) builds the project, so it",
    "# needs a backend and the one package to ship: `app`.  Automatic",
    "# discovery refuses the flat layout, which also holds `migrations/` and",
    "# `tests/` beside it.",
    "[build-system]",
    `requires = ["setuptools==84.2.1"]`,
    `build-backend = "setuptools.build_meta"`,
    "",
    "[tool.setuptools.packages.find]",
    `include = ["app*"]`,
    "",
    "# Application project, not a distributable package — uv installs the",
    "# dependency set without building/installing the project itself.",
    "[tool.uv]",
    "package = false",
    "",
    "[tool.ruff]",
    "line-length = 100",
    `target-version = "py313"`,
    "",
    "# E741: DSL-authored lambda params (idiomatically `l` for lines) flow",
    "# into the generated source verbatim.  E711/E712: DSL equality against",
    "# null/true renders structurally — and in SQLAlchemy predicates",
    "# `== True` / `!= None` are the operator-overloaded forms, not style",
    "# slips.",
    "[tool.ruff.lint]",
    "# Pin the rule set to ruff's long-standing default families (pycodestyle",
    "# errors E4/E7/E9 + Pyflakes F).  ruff 0.16 EXPANDED its implicit default",
    "# to also enable isort (I), flake8-blind-except (BLE), pyupgrade (UP) and",
    "# RUF rules — which flag generated-code idioms (import grouping, the broad",
    "# `except Exception` boot/migrate guards, PEP-695 generic opinions) and",
    "# red-lined the whole Python backend on a linter bump alone.  An explicit",
    "# `select` freezes the scope the emitter's output is designed against, so a",
    "# future ruff default expansion can't silently break generated projects.",
    `select = ["E4", "E7", "E9", "F"]`,
    `ignore = ["E711", "E712", "E741"]`,
    "",
    "[tool.mypy]",
    `python_version = "3.13"`,
    "strict = true",
    "",
    ...untypedModules.flatMap((m) => [
      `# ${m} ships no py.typed marker — silence the import-untyped gate for`,
      "# it alone; the generated call sites still typecheck strictly.",
      "[[tool.mypy.overrides]]",
      `module = "${m}.*"`,
      "ignore_missing_imports = true",
      "",
    ]),
    "[tool.pytest.ini_options]",
    `asyncio_mode = "auto"`,
    `pythonpath = ["."]`,
    "",
  );
}

function renderSettings(slug: string): string {
  return lines(
    `"""Application settings, sourced from the environment.`,
    "",
    "Auto-generated by Loom.  Pin via .loomignore to customise.",
    `"""`,
    "",
    "import os",
    "",
    "DATABASE_URL = os.environ.get(",
    `    "DATABASE_URL",`,
    `    "postgresql+asyncpg://postgres:postgres@localhost:5432/${slug}",`,
    ")",
    "",
  );
}

const ENGINE_PY = lines(
  `"""Async SQLAlchemy engine + per-request session factory."""`,
  "",
  "from collections.abc import AsyncIterator",
  "from contextvars import ContextVar",
  "",
  "from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine",
  "",
  `from ${PYM.settings} import DATABASE_URL`,
  "",
  "engine = create_async_engine(DATABASE_URL)",
  "session_factory = async_sessionmaker(engine, expire_on_commit=False)",
  "",
  "# The request-scoped session, owned + committed by TransactionMiddleware",
  `# (${PY_FILES.dbTransaction}) BEFORE the response starts, so a client that reads`,
  "# its own write (read-after-create) can't race the commit.",
  "request_session: ContextVar[AsyncSession | None] = ContextVar(",
  `    "${PYTHON_RUNTIME.requestSessionVar}", default=None`,
  ")",
  "",
  "",
  "async def get_session() -> AsyncIterator[AsyncSession]:",
  `    """One session — and exactly one transaction — per request.`,
  "",
  "    Repositories flush; the commit is done by TransactionMiddleware just",
  "    before the response starts — NOT in this dependency's teardown, which",
  "    FastAPI runs AFTER the response is sent (the read-after-create race).",
  "    Off the request path (seeds, CLI) there is no middleware, so fall back",
  "    to owning the session and committing on exit.",
  `    """`,
  "    existing = request_session.get()",
  "    if existing is not None:",
  "        yield existing",
  "        return",
  "    async with session_factory() as session:",
  "        yield session",
  "        await session.commit()",
  "",
);

const TRANSACTION_PY = `"""Per-request transaction boundary (pure-ASGI).  Auto-generated.

Owns exactly one session/transaction per HTTP request and commits it
*before* the response starts — not in a FastAPI \`yield\`-dependency
teardown, which runs AFTER the response is sent and lets a client racing
a read against its own just-committed write see a 404 / stale FK.

On a success status (< 400) the session is committed before the first
response byte leaves; on an error status (or an exception) it is rolled
back.  Repositories/handlers pull this session via \`get_session\`
(${PY_FILES.dbEngine}) off the \`request_session\` ContextVar.

Events drained during the request are NOT fanned out inside that
transaction (D-WRITE-TX): \`PostCommitDispatcher\` queues them on the
request's \`post_commit\` list, which runs only AFTER the commit — still
before the response starts, so a client reading right after sees the
reactors' effects — and is dropped on a rollback.  The deferred work runs
in a fresh transaction on the same session, committed once it is done.
"""

from collections.abc import Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ${PYM.dbEngine} import request_session, session_factory
from ${PYM.events} import post_commit


async def _run_post_commit(
    session: AsyncSession, deferred: list[Callable[[], Awaitable[None]]]
) -> None:
    # Closed first: anything this work dispatches in turn runs inline.
    post_commit.set(None)
    if not deferred:
        return
    for work in deferred:
        await work()
    deferred.clear()
    await session.commit()


async def commit_save(session: AsyncSession) -> None:
    """Commit one save of a workflow that is not \`transactional\`.

    Such a workflow commits each save on its own, so a later failure keeps the
    rows saved before it.  The events those saves owe are delivered now, as
    they would be after the request's own commit; the request's list stays
    open for the saves after this one.
    """
    await session.commit()
    deferred = post_commit.get()
    if not deferred:
        return
    pending = list(deferred)
    deferred.clear()
    token = post_commit.set(None)
    try:
        for work in pending:
            await work()
    finally:
        post_commit.reset(token)
    await session.commit()


class TransactionMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async with session_factory() as session:
            token = request_session.set(session)
            deferred: list[Callable[[], Awaitable[None]]] = []
            deferred_token = post_commit.set(deferred)
            finalized = False

            async def send_wrapper(message: Message) -> None:
                nonlocal finalized
                if message["type"] == "http.response.start" and not finalized:
                    finalized = True
                    if message["status"] < 400:
                        await session.commit()
                        await _run_post_commit(session, deferred)
                    else:
                        deferred.clear()
                        await session.rollback()
                await send(message)

            try:
                await self.app(scope, receive, send_wrapper)
            except BaseException:
                if not finalized:
                    deferred.clear()
                    await session.rollback()
                raise
            finally:
                post_commit.reset(deferred_token)
                request_session.reset(token)
`;

/** The guard that turns a wrong verb on a STATIC sub-path into the honest 405 +
 *  `Allow`, instead of the `/{id}` route's `422 Invalid UUID`.
 *
 *  Starlette resolves (path, method) in registration order and returns the
 *  FIRST full match, so `DELETE /api/customers/by_email` skips the GET-only
 *  find (a PARTIAL match) and lands on `DELETE /api/customers/{id}` with
 *  `id="by_email"` — whose path validator answers 422 for a path that has no
 *  DELETE at all (schemathesis F18). The check has to run BEFORE routing, which
 *  is why it is middleware rather than a dependency.
 *
 *  Added FIRST, so it is the INNERMOST middleware (Starlette runs later-added
 *  outermost): auth, CORS and observability still see the request exactly as
 *  they did, and the guard sits immediately in front of the router — the same
 *  position hono's has inside its aggregate router.
 *
 *  The HEAD arm is defensive, not a fix: raw Starlette adds HEAD to a GET
 *  route implicitly, FastAPI's `APIRoute` does not (measured — `HEAD
 *  /api/customers` answers 405 on a path the table never sees). It costs a
 *  branch to guarantee the guard is never STRICTER than the router behind it. */
function staticSubpathGuardLines(statics: Record<string, string[]>): string[] {
  const entries = Object.entries(statics).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return [];
  return [
    "# A STATIC sub-path is swallowed by the sibling `/{id}` route under any verb",
    "# it does not itself serve, and the `{id}` validator then answers 422 for a",
    "# path that has no such method at all.  405 is the honest answer and the only",
    "# one that can carry an `Allow` the caller can act on (RFC 9110 15.5.6).",
    "_STATIC_SUBPATH_METHODS: dict[str, list[str]] = {",
    ...entries.map(
      ([path, methods]) =>
        `    ${JSON.stringify(path)}: [${methods.map((m) => JSON.stringify(m)).join(", ")}],`,
    ),
    "}",
    "",
    "",
    "# Added FIRST => innermost => runs immediately before routing, after auth.",
    '@app.middleware("http")',
    "async def _static_subpath_method_guard(",
    `    request: ${M.Request},`,
    `    call_next: ${M.Callable}[[${M.Request}], ${M.Awaitable}[Response]],`,
    ") -> Response:",
    "    allow = _STATIC_SUBPATH_METHODS.get(request.url.path)",
    "    # Defensive: raw Starlette `Route` adds HEAD to any GET route implicitly.",
    "    # FastAPI's `APIRoute` does NOT (measured: `HEAD /api/customers` answers 405,",
    "    # on a path this table never sees), so today the arm changes nothing — it is",
    "    # here so the guard can never be STRICTER than the router it fronts.",
    "    served = allow is None or request.method in allow or (",
    '        request.method == "HEAD" and "GET" in allow',
    "    )",
    "    if not served:",
    "        # `served` is False only on the `allow is not None` branch, but mypy",
    "        # cannot see through the local, so the list is re-read under a guard.",
    "        methods = allow or []",
    `        return ${M.problem}(`,
    "            request,",
    `            ${wireStatus("method-not-allowed")},`,
    `            ${JSON.stringify(wireTitle("method-not-allowed"))},`,
    '            f"method {request.method} is not supported for {request.url.path}",',
    '            headers={"Allow": ", ".join(methods)},',
    `            code=${JSON.stringify(wireCode("method-not-allowed"))},`,
    "        )",
    "    return await call_next(request)",
    "",
    "",
  ];
}

/** The symbols `app/main.py` references only under a feature — written as
 *  markers so each import is derived from its use. */
const M = {
  base64: ref(pyModule("base64")),
  replace: pyRef("dataclasses", "replace"),
  FilePath: pyRef("pathlib", "Path", "FilePath"),
  Awaitable: pyRef("collections.abc", "Awaitable"),
  Callable: pyRef("collections.abc", "Callable"),
  Request: pyRef("fastapi", "Request"),
  FileResponse: pyRef("fastapi.responses", "FileResponse"),
  AuthMiddleware: pyRef(PYM.authMiddleware, "AuthMiddleware"),
  ForwardCallerCredential: pyRef(PYM.apiClients, "ForwardCallerCredential"),
  auth_router: pyRef(authModule("routes"), "router", "auth_router"),
  User: pyRef(authModule("user"), "User"),
  assert_user_verifier_registered: pyRef(authModule("verifier"), "assert_user_verifier_registered"),
  register_user_verifier: pyRef(authModule("verifier"), "register_user_verifier"),
  MalformedDevClaimsError: pyRef(authModule("verifier"), "MalformedDevClaimsError"),
  register_oidc_verifier: pyRef(authModule("oidc"), "register_oidc_verifier"),
  auth_oidc_router: pyRef(authModule("oidc"), "router", "auth_oidc_router"),
  close_channel_transports: pyRef(PYM.channels, "close_channel_transports"),
  init_channel_transports: pyRef(PYM.channels, "init_channel_transports"),
  start_channel_consumers: pyRef(PYM.channels, "start_channel_consumers"),
  run_seeds: pyRef(PYM.seed, "run_seeds"),
  run_migrations: pyRef(PYM.dbMigrate, "run_migrations"),
  start_outbox_relay: pyRef(PYM.dispatch, "start_outbox_relay"),
  start_inbox_purge: pyRef(PYM.dispatch, "start_inbox_purge"),
  start_timer_scheduler: pyRef(PYM.scheduling, "start_timer_scheduler"),
  problem: pyRef(PYM.httpProblem, "problem"),
  workflows_router: pyRef(PYM.workflowsRoutes, "router", "workflows_router"),
  projections_router: pyRef(PYM.projectionsRoutes, "router", "projections_router"),
  query_projections_router: pyRef(PYM.queryProjectionsRoutes, "router", "query_projections_router"),
  realtime_router: pyRef(PYM.realtime, "realtime_router"),
  files_router: pyRef(PYM.filesRoutes, "router", "files_router"),
} as const;

function renderMain(
  systemName: string,
  derivedApis: string[],
  hasWorkflows = false,
  hasProjections = false,
  hasQueryProjections = false,
  authUser: import("../../ir/types/loom-ir.js").UserIR | undefined = undefined,
  hasSeeds = false,
  hasEmbeddedSpa = false,
  startsRelay = false,
  oidc = false,
  explicitRouteApis: string[] = [],
  hasTimers = false,
  hasChannels = false,
  hasChannelConsumers = false,
  hasRealtime = false,
  hasFileRoutes = false,
  // Static one-segment sub-paths (`GET /api/customers/by_email`) keyed by
  // ABSOLUTE path — the guard below needs the whole path because it sits in
  // the application pipeline, not in a per-aggregate router.
  staticSubpaths: Record<string, string[]> = {},
  // A typed call to an `auth: required` callee forwards the caller's
  // credential, captured per request by this middleware.
  forwardCallerCredential = false,
  // A cache resource caches a by-id read: the lifespan installs its eviction.
  installsByIdCache = false,
  // Some consumer claims in the inbox: the lifespan runs `start_inbox_purge`.
  inboxPurge = false,
  // Some aggregate carries a read restriction: the hook lives in the host
  // (it names every context's rows), so the entrypoint installs it.
  installsReadScope = false,
): string {
  // Every router mounts under the shared API base path (`/api/*`) so the
  // SPA's root path namespace stays free for client-side routing.
  const routerArgs = `, prefix="${API_BASE_PATH}"`;
  const staticSubpathGuard = staticSubpathGuardLines(staticSubpaths);
  const hasStaticSubpathGuard = staticSubpathGuard.length > 0;
  const authRequired = authUser != null;
  // Dev-stub verifier (Hono index.ts parity): accepts every request as
  // a built-in admin user with EMPTY permissions so the generated
  // stack boots out of the box, while permission-guarded surfaces
  // still deny.  REPLACE in production via register_user_verifier.
  const stubKwargs = authUser ? renderPyStubUserKwargs(authUser) : "";
  // Dev-claims override (x-dev-claims): keyed by the DECLARED field name
  // (e.g. `tenantId`), written onto the User's snake_case attribute
  // (`tenant_id`) — the header contract is the declared name, matching the
  // node/java (camelCase) and dotnet/elixir (explicit-map) stubs.  Carryable
  // shapes come from the shared classifier, not a local filter; skipped
  // entirely when the user declares no carryable field.
  const pyClaimFields = devClaimFields(authUser?.fields);
  const pyDevClaims = authRequired && !oidc && pyClaimFields.length > 0;
  const pyDecodeDevClaims = [
    `def _decode_dev_claims(injected: str) -> dict[str, ${PY.Any}]:`,
    '    """Decode the header as a base64 JSON OBJECT, or raise',
    "    MalformedDevClaimsError (the auth middleware answers it 400).",
    '    """',
    "    try:",
    `        claims = ${PY.json}.loads(${M.base64}.b64decode(injected))`,
    "    except ValueError as err:",
    `        raise ${M.MalformedDevClaimsError}() from err`,
    "    if not isinstance(claims, dict):",
    `        raise ${M.MalformedDevClaimsError}()`,
    "    return claims",
    "",
    "",
  ];
  return lines(
    `"""FastAPI application entrypoint.`,
    "",
    "Auto-generated by Loom.  Pin via .loomignore to customise.",
    `"""`,
    "",
    "import hmac",
    "import os",
    "import sys",
    "from collections.abc import AsyncIterator",
    "from contextlib import asynccontextmanager",
    "",
    "from fastapi import FastAPI",
    "from fastapi import Header, HTTPException",
    "from fastapi import Response",
    "from fastapi.middleware.cors import CORSMiddleware",
    "from sqlalchemy import text",
    "",
    `from ${PYM.dbEngine} import engine`,
    `from ${PYM.dbTransaction} import TransactionMiddleware`,
    ...derivedApis.map(
      (name) => `from ${apiModules(name).router} import router as ${snake(name)}_router`,
    ),
    `from ${PYM.httpProblem} import JsonBodyMiddleware, install_error_handlers${hasStaticSubpathGuard ? ", problem" : ""}`,
    `from ${PYM.httpSecurityHeaders} import SecurityHeadersMiddleware`,
    ...explicitRouteApis.map(
      (name) => `from ${apiModules(name).routes} import router as ${snake(name)}_routes_router`,
    ),
    `from ${PYM.obsLog} import log`,
    `from ${PYM.obsMetrics} import render_metrics`,
    `from ${PYM.obsMiddleware} import ObservabilityMiddleware`,
    `from ${PYM.obsTracing} import shutdown_tracing`,
    "",
    "",
    ...(installsReadScope
      ? [
          "# Every ORM read applies the declared read restrictions.",
          `${PY_INSTALL_READ_SCOPE}()`,
          "",
          "",
        ]
      : []),
    ...(oidc
      ? [
          "# OIDC verifier — validates the IdP's tokens against its",
          "# JWKS and maps the configured claims onto User.  Auto-registered here.",
          `${M.register_oidc_verifier}()`,
          'log("info", "auth_oidc_verifier_registered")',
          "",
          "",
        ]
      : authRequired
        ? [
            `# Dev-stub verifier — with ${DEV_AUTH_ENV}=1, accepts every request as a`,
            "# built-in admin user (EMPTY permissions, so permission-guarded surfaces",
            "# still deny); without it, refuses every request (401).  A development",
            "# login, never a production one.",
            `_DEV_AUTH = os.environ.get("${DEV_AUTH_ENV}") == "1"`,
            "",
            "",
            ...(pyDevClaims
              ? [
                  "# Dev-only: override string claims (e.g. tenantId) by sending a",
                  `# base64-encoded JSON object in \`${RUNTIME_HEADERS.devClaims}\` — the same`,
                  "# injection the Hono dev stub honours (dotnet/java/elixir parity).",
                  "# REPLACE for production by calling register_user_verifier(...) with a",
                  "# JWT-decoding implementation, ideally from a non-regenerated module.",
                  ...pyDecodeDevClaims,
                  `async def _dev_stub_verifier(request: ${M.Request}) -> ${M.User} | None:`,
                  "    if not _DEV_AUTH:",
                  "        return None",
                  `    user = ${M.User}(${stubKwargs})`,
                  `    injected = request.headers.get("${RUNTIME_HEADERS.devClaims}")`,
                  "    if not injected:",
                  "        return user",
                  "    claims = _decode_dev_claims(injected)",
                  `    overrides: dict[str, ${PY.Any}] = {}`,
                  // Header key = declared field name; attr = its snake_case form.
                  // A list claim is element-checked too: a mixed array would
                  // otherwise land non-str items in a `list[str]` field.
                  // A JSON null is the claim ABSENT (src/util/dev-claims.ts):
                  // an optional claim becomes None, a required one leaves the
                  // header describing no principal (→ 401, as OIDC answers a
                  // token that lacks it).
                  ...pyClaimFields.flatMap(({ field: f, kind, optional }) => [
                    `    if "${f.name}" in claims and claims["${f.name}"] is None:`,
                    optional
                      ? `        overrides["${snake(f.name)}"] = None`
                      : "        return None",
                    ...(kind === "stringList"
                      ? [
                          `    elif isinstance((_v := claims.get("${f.name}")), list) and all(`,
                          "        isinstance(_e, str) for _e in _v",
                          "    ):",
                          `        overrides["${snake(f.name)}"] = list(_v)`,
                        ]
                      : [
                          `    elif isinstance((_v := claims.get("${f.name}")), str):`,
                          `        overrides["${snake(f.name)}"] = _v`,
                        ]),
                  ]),
                  `    return ${M.replace}(user, **overrides) if overrides else user`,
                ]
              : [
                  "# REPLACE for production by calling register_user_verifier(...) with a",
                  "# JWT-decoding implementation, ideally from a non-regenerated module.",
                  ...pyDecodeDevClaims,
                  `async def _dev_stub_verifier(request: ${M.Request}) -> ${M.User} | None:`,
                  "    if not _DEV_AUTH:",
                  "        return None",
                  "    # No declared claim is carryable, but a malformed header still refuses.",
                  `    injected = request.headers.get("${RUNTIME_HEADERS.devClaims}")`,
                  "    if injected:",
                  "        _decode_dev_claims(injected)",
                  `    return ${M.User}(${stubKwargs})`,
                ]),
            "",
            "",
            `${M.register_user_verifier}(_dev_stub_verifier)`,
            "if _DEV_AUTH:",
            '    log("warn", "auth_dev_stub_registered")',
            "else:",
            `    log("error", "auth_dev_stub_disabled", reason=${JSON.stringify(DEV_AUTH_DISABLED_LOG)})`,
            "",
            "",
          ]
        : []),
    '_PORT = int(os.environ.get("PORT", "8000"))',
    "",
    "",
    "@asynccontextmanager",
    "async def lifespan(_: FastAPI) -> AsyncIterator[None]:",
    '    log("info", "server_starting", port=_PORT)',
    // A missing verifier registration surfaces as a clear boot error
    // instead of a 401 storm on the first request.
    authRequired ? `    ${M.assert_user_verifier_registered}()` : null,
    `    await ${M.run_migrations}()`,
    hasSeeds ? `    await ${M.run_seeds}()` : null,
    installsByIdCache ? `    ${PY_INSTALL_BY_ID_CACHE_EVICTION}()` : null,
    // Broker transport (channels.md; M-T4.4): one shared redis connection set
    // per CHANNEL_*_URL.  The publish tee inside make_dispatcher routes
    // broker-bound events to the broker; the consumer loop feeds received
    // envelopes into the same in-process dispatcher local reactors use.
    hasChannels ? `    ${M.init_channel_transports}()` : null,
    // Awaited, not fired-and-forgotten: the lifespan reaches `yield` — which is
    // what makes uvicorn start accepting requests — only once every binding is
    // subscribed.  See the note in the channels module.
    hasChannelConsumers ? `    _channel_consumers = await ${M.start_channel_consumers}()` : null,
    // Durable-channel relay: at-least-once redelivery of `_outbox`
    // rows, drained on a background task for the process lifetime.
    startsRelay ? `    _outbox_relay = ${M.start_outbox_relay}()` : null,
    startsRelay ? '    log("info", "outbox_relay_started")' : null,
    inboxPurge ? `    _inbox_purge = ${M.start_inbox_purge}()` : null,
    // Timer sources (scheduling.md): infrastructure fires tick events on a
    // wall-clock cadence.  `cron:` timers run as durable procrastinate periodic
    // jobs (store-coordinated single-fire + missed-run catch-up); `every:` timers
    // run in-process, single-fire across replicas via a pg advisory lock.
    hasTimers ? `    _timer_scheduler = await ${M.start_timer_scheduler}()` : null,
    '    log("info", "server_listening", port=_PORT)',
    "    yield",
    hasTimers ? "    await _timer_scheduler.stop()" : null,
    startsRelay ? "    _outbox_relay.cancel()" : null,
    inboxPurge ? "    _inbox_purge.cancel()" : null,
    hasChannelConsumers ? "    _channel_consumers.cancel()" : null,
    hasChannels ? `    await ${M.close_channel_transports}()` : null,
    '    log("info", "server_shutdown", signal="SIGTERM")',
    '    log("info", "server_drained")',
    // Flush buffered OTel spans to the collector before exit (no-op when no
    // OTLP endpoint is configured).
    "    shutdown_tracing()",
    "",
    "",
    "# Interactive API docs (/docs, /redoc) are gated OFF in production via",
    `# ${RUNTIME_ENV.openapiUi}=false (the k8s chart sets it); the machine-readable`,
    "# /openapi.json spec stays available either way.",
    `_openapi_ui = os.getenv("${RUNTIME_ENV.openapiUi}", "true").strip().lower() not in ("false", "0", "off", "no")`,
    "app = FastAPI(",
    `    title=${JSON.stringify(systemName)},`,
    '    version="0.1.0",',
    "    lifespan=lifespan,",
    '    docs_url="/docs" if _openapi_ui else None,',
    '    redoc_url="/redoc" if _openapi_ui else None,',
    ")",
    "install_error_handlers(app)",
    "# Innermost: the request-body media-type contract (RS-39) runs closest to",
    "# the routes, so every outer middleware still brackets a 415 it answers.",
    "app.add_middleware(JsonBodyMiddleware)",
    "",
    ...staticSubpathGuard,
    // Starlette runs later-added middleware first, so AuthMiddleware is
    // added BEFORE CORS to keep CORS outermost (auth after CORS — the
    // same ordering the Hono/.NET pipelines mount).
    authRequired ? `app.add_middleware(${M.AuthMiddleware})` : null,
    forwardCallerCredential ? `app.add_middleware(${M.ForwardCallerCredential})` : null,
    `# ${hasStaticSubpathGuard ? "Just outside the sub-path guard" : "Innermost (added first)"}: owns the per-request DB transaction and commits`,
    "# it BEFORE the response starts, so a client's read-after-create can't race",
    "# the commit (a FastAPI yield-dependency commit runs after the response is",
    "# sent).  Inside auth/CORS/obs so their teardown still brackets it.",
    "app.add_middleware(TransactionMiddleware)",
    "# CORS: the compose stack sets CORS_ORIGIN to the frontend origin(s) — a",
    "# comma-separated allowlist.  When set, only those origins are allowed",
    "# (with credentials, so the session cookie flows cross-origin).  When",
    "# unset, the fallback is permissive '*' ONLY for an auth-less system; an",
    `# auth-bearing system denies cross-origin by default.  Pin ${PY_FILES.main} in`,
    "# .loomignore to override.",
    '_cors_allowlist = [o.strip() for o in os.environ.get("CORS_ORIGIN", "").split(",") if o.strip()]',
    "app.add_middleware(",
    "    CORSMiddleware,",
    `    allow_origins=_cors_allowlist or ${authRequired ? "[]" : '["*"]'},`,
    "    allow_credentials=bool(_cors_allowlist),",
    `    allow_methods=["*"],`,
    `    allow_headers=["*"],`,
    ")",
    "# Added last so it runs first (Starlette: later-added is outermost) —",
    "# every request is bracketed, including 401s from the auth middleware.",
    "app.add_middleware(ObservabilityMiddleware)",
    "# Outermost of all: the baseline security headers ride every response the",
    "# middlewares above and the routes produce.",
    "app.add_middleware(SecurityHeadersMiddleware)",
    // Explicit routes first: FastAPI answers with the first registered match,
    // so an aggregate's `GET /api/orders/{id}` would otherwise take a routed
    // handler's `GET /api/orders/order_by_code` (`id = "order_by_code"`).
    ...explicitRouteApis.map(
      (name) => `app.include_router(${snake(name)}_routes_router${routerArgs})`,
    ),
    ...derivedApis.map((name) => `app.include_router(${snake(name)}_router${routerArgs})`),
    hasWorkflows ? `app.include_router(${M.workflows_router}${routerArgs})` : null,
    hasProjections ? `app.include_router(${M.projections_router}${routerArgs})` : null,
    hasQueryProjections ? `app.include_router(${M.query_projections_router}${routerArgs})` : null,
    // Realtime SSE wire (channels.md Part I): GET /api/realtime/events streams
    // broadcast-channel events to connected browsers (mounted under the shared
    // API base so `${API_BASE_URL}/realtime/events` lines up).
    hasRealtime ? `app.include_router(${M.realtime_router}${routerArgs})` : null,
    // File upload/download (M-T1.2): mounted at ROOT `/files` (no `/api` prefix)
    // so `${API_BASE_URL}/files` + the `FileRef.url = "/files/<key>"` anchor line
    // up with the Hono backend and the frontend api-client.
    hasFileRoutes ? `app.include_router(${M.files_router})` : null,
    // Auth routers mount under the shared API base (`/api/auth`, set by each
    // router's prefix): the frontend guard probes `${API_BASE_URL}/auth/me`
    // and the handshake redirect lands at `/api/auth/callback`.
    authRequired ? `app.include_router(${M.auth_router})` : null,
    oidc ? `app.include_router(${M.auth_oidc_router})` : null,
    "",
    "",
    `@app.get("/health")`,
    "async def health() -> dict[str, str]:",
    `    """Liveness probe — no dependencies.  Body is the cross-backend`,
    `    contract ({"status": "ok"}) the e2e health poll asserts."""`,
    '    log("debug", "health_ok", checks=["app"])',
    `    return {"status": "ok"}`,
    "",
    "",
    `@app.get("/ready")`,
    "async def ready() -> dict[str, str]:",
    `    """Readiness probe — verifies database connectivity."""`,
    "    async with engine.connect() as conn:",
    `        await conn.execute(text("SELECT 1"))`,
    `    return {"status": "ready"}`,
    "",
    "",
    // include_in_schema=False: /metrics is an infra scrape target, not part of
    // the API surface — keeping it out of the OpenAPI doc preserves the
    // cross-backend parity contract (no other backend lists it).
    // Dev-only state reset for the emitted e2e suite (`src/util/test-reset.ts`).
    //
    // The route is only DEFINED when an operator sets BOTH `TEST_RESET=1`
    // and a `TEST_RESET_TOKEN`, so otherwise the path does not exist and a
    // request 404s through FastAPI's own not-found handler having touched
    // nothing.  The generated compose file does not opt in (finding H-30).
    // Each request must carry the token in `x-test-reset-token`, compared with
    // `hmac.compare_digest`; otherwise 403.
    //
    // `include_in_schema=False` for the same reason `/metrics` has it: this is
    // infra, and the cross-backend OpenAPI parity check compares documented
    // surfaces.
    `_TEST_RESET_TOKEN = os.environ.get(${JSON.stringify(TEST_RESET_TOKEN_ENV)}, "")`,
    `_TEST_RESET_ENABLED = os.environ.get(${JSON.stringify(TEST_RESET_ENV)}) == "1" and _TEST_RESET_TOKEN != ""`,
    `if os.environ.get(${JSON.stringify(TEST_RESET_ENV)}) == "1" and not _TEST_RESET_TOKEN:`,
    "    print(",
    `        "${TEST_RESET_ENV}=1 but ${TEST_RESET_TOKEN_ENV} is unset; ${TEST_RESET_PATH} is NOT defined.",`,
    "        file=sys.stderr,",
    "    )",
    "",
    "",
    "if _TEST_RESET_ENABLED:",
    "",
    `    @app.post(${JSON.stringify(TEST_RESET_PATH)}, include_in_schema=False)`,
    `    async def test_reset(${headerParamName(RUNTIME_HEADERS.testResetToken)}: str = Header(default="")) -> dict[str, object]:`,
    '        """Truncate every application table and re-apply seed data.',
    "",
    "        Tables are discovered at runtime, so this also reaches what the",
    "        model does not describe but the backend creates (the outbox,",
    "        materialized projections, the seed marker) and cannot drift from a",
    "        migration chain that has moved on.  The migration ledger, the timer",
    '        watermark and the pg-boss job store are preserved."""',
    `        if not hmac.compare_digest(${headerParamName(RUNTIME_HEADERS.testResetToken)}.encode(), _TEST_RESET_TOKEN.encode()):`,
    '            raise HTTPException(status_code=403, detail="missing or wrong reset token")',
    "        async with engine.begin() as conn:",
    `            found = (await conn.execute(text(${JSON.stringify(resetTableDiscoverySql(FROZEN_SYSTEM_TABLES))}))).all()`,
    '            targets = [f\'"{r[0]}"."{r[1]}"\' for r in found]',
    "            if targets:",
    "                # One statement for the whole set: CASCADE must see every",
    "                # table at once or a foreign key makes the order",
    "                # significant, and RESTART IDENTITY puts sequences back so a",
    "                # generated id is stable across runs.",
    "                await conn.execute(text(f\"truncate table {', '.join(targets)} restart identity cascade\"))",
    ...(hasSeeds
      ? [
          `        # The truncate took \`${RUNTIME_TABLES.seed}\` with it, so this re-applies`,
          "        # the declared seed data: a reset restores the",
          "        # just-migrated-AND-seeded state, not an empty database.",
          `        await ${M.run_seeds}()`,
        ]
      : []),
    '        return {"status": "reset", "tables": len(targets)}',
    "",
    "",
    `@app.get("/metrics", include_in_schema=False)`,
    "async def metrics() -> Response:",
    `    """Prometheus scrape target — the text exposition of the default`,
    "    registry (process/GC collectors + the HTTP counter/histogram recorded",
    '    by the observability middleware)."""',
    "    body, content_type = render_metrics()",
    "    return Response(content=body, media_type=content_type)",
    "",
    ...(hasEmbeddedSpa
      ? [
          "",
          `_WWWROOT = ${M.FilePath}(__file__).resolve().parent.parent / "wwwroot"`,
          "",
          "",
          "# Embedded SPA (wwwroot/, copied in by the Dockerfile's spa-build",
          "# stage).  Registered last so every API route wins; unknown paths",
          "# fall back to index.html for client-side routing.",
          '@app.get("/{spa_path:path}", include_in_schema=False)',
          `async def spa(spa_path: str) -> ${M.FileResponse}:`,
          "    candidate = (_WWWROOT / spa_path).resolve()",
          "    if candidate.is_file() and candidate.is_relative_to(_WWWROOT):",
          `        return ${M.FileResponse}(candidate)`,
          `    return ${M.FileResponse}(_WWWROOT / "index.html")`,
          "",
        ]
      : []),
  );
}

// Single-stage image: uv installs the pinned dependency set into a
// project venv, uvicorn serves.  `uv sync` (not `pip install`): the
// pyproject is the manifest, and uv resolves fast enough that a
// lockfile-less build stays deterministic via the within-major pins.
/** The runtime image's switch to an unprivileged user, by number so a k8s
 *  `runAsNonRoot` check can verify it.  The app tree and the venv stay
 *  root-owned and read-only to it; data/ is the one directory the process
 *  writes (local object-store resources default there). */
const PY_NON_ROOT_BLOCK = `# Run unprivileged, by number.  data/ is the one directory the process
# writes (local object-store resources default there).
RUN groupadd --system --gid 10001 app \\
    && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /app app \\
    && mkdir -p /app/data && chown 10001:10001 /app/data
USER 10001:10001
`;

export const DOCKERFILE_PY = `# syntax=docker/dockerfile:1
# Auto-generated.

FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/
WORKDIR /app
# wget backs the compose healthcheck (debian-slim ships neither wget
# nor curl); ca-certificates backs the proxy-CA escape hatch below.
RUN apt-get update \\
    && apt-get install -y --no-install-recommends wget ca-certificates \\
    && rm -rf /var/lib/apt/lists/*
# Optional proxy CAs — drop *.crt files into ./certs/ to make uv/pip
# trust them.  The directory always exists (with a .gitkeep), so this
# COPY is a no-op when no CAs are configured.
COPY certs/ /usr/local/share/ca-certificates/
RUN update-ca-certificates 2>/dev/null || true
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \\
    UV_PROJECT_ENVIRONMENT=/app/.venv
COPY pyproject.toml ./
RUN uv sync --no-dev
COPY app/ ./app/
COPY migrations/ ./migrations/
ENV PATH="/app/.venv/bin:$PATH"
${PY_NON_ROOT_BLOCK}EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
`;

// Fullstack image: stage 1 builds the embedded SPA under ClientApp/,
// stage 2 is the standard python image with the bundle copied into
// wwwroot/ for main.py's FileResponse fallback (dotnet parity).  The SPA
// build output dir varies by framework (svelte `build/`, angular
// `dist/browser/`, vite `dist/`) — hence the `spaOutDir` parameter on the
// stage-2 COPY.  The spa-build STAGE also varies: a plain-Vite frontend
// (react / vue / svelte / angular) builds with npm alone on node:24-alpine,
// but Feliz compiles F#→JS via `dotnet fable` first, so its stage needs a
// .NET-SDK+Node base + `dotnet tool restore` (mirrors the feliz standalone
// Dockerfile) — hence the `spaBuildKind` parameter.
export function renderPyFullstackDockerfile(
  spaOutDir: string,
  spaBuildKind: "vite" | "feliz" = "vite",
): string {
  // Feliz spa-build stage: the .NET SDK runs Fable, Node runs vite — so the
  // stage carries both (dotnet/sdk base + nodesource Node), restores the
  // dotnet CLI tools (fable), then the same npm install + build.
  const spaBuildStage =
    spaBuildKind === "feliz"
      ? `FROM mcr.microsoft.com/dotnet/sdk:8.0 AS spa-build
WORKDIR /spa
${DEBIAN_CERTS_BLOCK}RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \\
  && apt-get install -y --no-install-recommends nodejs \\
  && rm -rf /var/lib/apt/lists/*
COPY ClientApp/ ./
RUN dotnet tool restore
${NPM_INSTALL_BLOCK}RUN npm run build`
      : `FROM node:24-alpine AS spa-build
WORKDIR /spa
${NODE_CERTS_BLOCK}COPY ClientApp/package.json ./
${NPM_INSTALL_BLOCK}COPY ClientApp/ ./
RUN npm run build`;
  return `# syntax=docker/dockerfile:1
# Auto-generated — fullstack Python + embedded SPA.

${spaBuildStage}

FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/
WORKDIR /app
RUN apt-get update \\
    && apt-get install -y --no-install-recommends wget ca-certificates \\
    && rm -rf /var/lib/apt/lists/*
COPY certs/ /usr/local/share/ca-certificates/
RUN update-ca-certificates 2>/dev/null || true
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \\
    UV_PROJECT_ENVIRONMENT=/app/.venv
COPY pyproject.toml ./
RUN uv sync --no-dev
COPY app/ ./app/
COPY migrations/ ./migrations/
COPY --from=spa-build /spa/${spaOutDir} ./wwwroot
ENV PATH="/app/.venv/bin:$PATH"
${PY_NON_ROOT_BLOCK}EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
`;
}

const DOCKERIGNORE_PY = `# Auto-generated.
.venv
__pycache__
*.pyc
.git
.env
.env.*
*.log
.pytest_cache
.mypy_cache
.ruff_cache
`;

// Shared wire-format helpers consumed by every repository's
// `to_wire` projection.
const WIRE_PY = `"""Wire-format helpers shared by repositories.  Auto-generated."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import TypeVar

_T = TypeVar("_T")


def required(value: _T | None) -> _T:
    """Unwrap a flattened value-object leaf that the guard above already
    proved present.  An OPTIONAL value-object field makes EVERY one of its
    leaf columns nullable, but the \`is not None\` probe narrows only the ONE
    column it reads — the rest stay \`X | None\` against a constructor wanting
    \`X\`.  This is the python spelling of the node backend's \`!\`, with a
    runtime guard rather than a bare type assertion: reaching \`None\` here
    means the leaf group is half-written, which is a corrupt row, not a
    representable state."""
    if value is None:
        raise ValueError("value-object leaf is unexpectedly NULL")
    return value


def iso(dt: datetime) -> str:
    """ISO-8601 UTC in MILLISECONDS with a Z suffix (RS-4 + RS-38) — exactly
    three fractional digits when the instant has a sub-second part, none on a
    whole second, the form every backend ships.  \`isoformat\` alone printed
    six digits (\`.120000Z\`); \`timespec="milliseconds"\` TRUNCATES, so
    \`.9996\` cannot carry into the next second."""
${pyIsoHelperBody()}


def money_str(amount: Decimal) -> str:
    """Money → wire string at the FIXED NUMERIC(19,4) scale: the same
    canonical scale every backend serializes money at (node \`.toFixed(4)\`,
    .NET \`ToString("F4")\`, Java \`setScale(4)\`, Elixir \`Decimal.round(_, 4)\`).
    \`quantize\` pins the scale (a value/derived money carries its own scale
    otherwise); \`format(d, "f")\` then avoids the scientific notation bare
    \`str(Decimal)\` can emit (e.g. \`1E+2\`)."""
    return format(amount.quantize(Decimal("${pyMoneyQuantum()}"), rounding="ROUND_HALF_EVEN"), "f")
`;

/** One response body whose JSON schema `problem.py` declares on a pydantic
 *  model (`DeclaredSchema`): an op-return union's 200 body or an error arm's
 *  problem body.  Routes return these as plain dicts; the model is what a
 *  route's `responses=` names, so FastAPI publishes the component. */
interface PyDeclaredSchema {
  name: string;
  schema: unknown;
}

/** The declared-schema bodies of every routed op-return union across the
 *  deployable's contexts: each union's success body and each error arm's
 *  problem body (`opUnionResponses`), one per component name.  The routes
 *  name them in their own `responses=` (`pyResponseEntries`). */
function collectOpUnions(
  contexts: readonly EnrichedBoundedContextIR[],
  entryRoutes: readonly RouteIR[] = [],
): PyDeclaredSchema[] {
  const out = new Map<string, unknown>();
  const add = (variants: TypeIR[], ctx: EnrichedBoundedContextIR): void => {
    const split = opUnionResponses(variants, ctx);
    out.set(split.successName, unionMembersJsonSchema(split.success));
    for (const a of split.errors) {
      out.set(a.problemName, errorArmProblemJsonSchema(a, componentRef("ProblemDetails")));
    }
  };
  for (const ctx of contexts) {
    // Only an operation the derivation lifts onto a route has a body to
    // declare (a private / abstract host's operation has none).
    const routed = new Set<unknown>(
      deriveContextOperations(ctx)
        .filter((o) => o.kind === "operation")
        .map((o) => o.operation),
    );
    for (const agg of ctx.aggregates) {
      for (const op of agg.operations) {
        if (op.returnType?.kind === "union" && routed.has(op)) add(op.returnType.variants, ctx);
      }
    }
    // The routed command entry points whose result is an expected failure
    // (`T or E`) split their union exactly as an operation does.
    for (const wf of ctx.workflows) {
      const r = commandCreateResult(wf);
      if (r?.type.kind === "union" && commandCreateEntryResult(wf)) add(r.type.variants, ctx);
    }
    for (const r of entryRoutes) {
      if (routeContext(r) !== ctx.name) continue;
      const h = routeHandler(r, ctx)?.handler;
      if (!h || h.extern || h.returnType?.kind !== "union" || !entryResult(h)) continue;
      add(h.returnType.variants, ctx);
    }
  }
  return [...out].map(([name, schema]) => ({ name, schema }));
}

/** True when some aggregate declares an `extern` operation or the context
 *  declares an `extern` command/query handler — the seams whose scaffold-once
 *  stub raises `ExternNotImplementedError` (answered 501). */
function hasExternOperation(ctx: {
  aggregates: readonly EnrichedAggregateIR[];
  commandHandlers?: readonly { extern?: boolean }[];
  queryHandlers?: readonly { extern?: boolean }[];
}): boolean {
  return (
    ctx.aggregates.some((a) => a.operations.some((o) => o.extern)) ||
    [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].some((h) => h.extern)
  );
}

// RFC 7807 problem responder + exception handlers — DomainError → 422
// (RS-15, owner decision 2026-07-29: a domain-floor rejection is a well-formed
// request refused on SEMANTIC grounds, which is what RFC 9110 reserves 422
// for; 400 stays for a malformed/unparseable one), ForbiddenError → 403,
// AggregateNotFoundError → 404, and FastAPI's RequestValidationError → 422
// with the §3.2 `errors[]` extension (RFC 6901 pointers), matching the other
// backends' ProblemDetails.
function renderProblemPy(
  opUnions: PyDeclaredSchema[],
  hasUniqueKeys = false,
  hasVersioned = false,
  /** True when a write here can name a reference row that does not exist — the
   *  integrity handler then carries the 23503 → domain-floor arm.  See
   *  `aggregatesCanTripDanglingReference`. */
  hasDanglingRef = false,
  /** App-wide resolved HTTP status per structural-conflict built-in
   *  (M-T3.4a). The global exception handlers have no per-context tag, so
   *  their hardcoded 409s resolve through this map (`httpStatus <Conflict>
   *  <Code>` override, defaulting to 409 → byte-identical). */
  structuralErrorStatuses?: Record<string, number>,
  /** True when a hosted value object declares an invariant — the module then
   *  carries the `ValueObjectInvariantError` handler (M-T5.1). */
  valueObjectInvariants = false,
  domainFloorCodes = false,
  /** True when an `extern` operation exists — the module then carries the 501
   *  handler for its unfilled hook. */
  hasExtern = false,
  /** The `[route segment, params.type]` pairs of the aggregates served here
   *  (`aggregateRouteTypes`): a refusal answered on one's routes carries its
   *  identity key. */
  routeTypes: ReadonlyArray<readonly [string, string]> = [],
  /** The problem document each save-time precondition error answers — the
   *  module then carries the `SavePreconditionError` handler. */
  savePreconditionProblemDocs: readonly SavePreconditionProblem[] = [],
  /** True when a workflow body holds a `step` block: a refusal answered after a
   *  named step failed then carries the step's name. */
  hasSteps = false,
  /** The routes that read no body (`bodylessRoutes`): the media-type contract
   *  lets a request to one through whatever its content type. */
  bodyless: readonly BodylessRoute[] = [],
): string {
  // The 403 body is the constant `Forbidden` under every verifier: the failed
  // gate is DSL source, which stays in the `forbidden` log line only.
  const forbiddenDetail = JSON.stringify(CONSTANT_FORBIDDEN_DETAIL);
  const code = (cls: WireRejectionClass): string => JSON.stringify(wireCode(cls));
  // A class whose body carries `params.type` (`wireParams`) reads the addressed
  // aggregate off the request path (`_type_params`).
  const typeArg = (cls: WireRejectionClass): string =>
    wireParams(cls).includes("type") ? ", params=_type_params(request)" : "";
  // Structural-conflict statuses resolved through the `httpStatus` mapper: the
  // 23505 unique-violation handler → UniquenessConflict, the ConcurrencyError
  // handler → ConcurrencyConflict, the DisallowedError (`when`-gate) handler →
  // Disallowed. With no override every value is 409 (byte-identical).
  const uniquenessStatus = wireStatus("unique-conflict", structuralErrorStatuses);
  const concurrencyStatus = wireStatus("version-conflict", structuralErrorStatuses);
  const disallowedStatus = wireStatus("state-gate", structuralErrorStatuses);
  // M-T5.20 — the rest of the denial ladder resolves the same way: the domain
  // floor (`DomainError`) and the `requires` denial (`Forbidden`) were literals
  // with a hardcoded RFC 7807 title beside them, so remapping either was an
  // N-place edit and `httpStatus DomainError -> 400` was inexpressible. The
  // title now derives from the RESOLVED status's IANA reason phrase, so the two
  // cannot disagree. Defaults: 422 "Unprocessable Entity" / 403 "Forbidden" —
  // byte-identical.  The `NotFound` rung joined them in the follow-up slice; the
  // FRAMEWORK 404 (`StarletteHTTPException` with `status_code == 404` — an
  // unmatched path) is a different concern and stays literal.
  const domainStatus = wireStatus("domain-floor", structuralErrorStatuses);
  const forbiddenStatus = wireStatus("forbidden", structuralErrorStatuses);
  const notFoundStatus = wireStatus("not-found", structuralErrorStatuses);
  const title = (cls: WireRejectionClass): string =>
    JSON.stringify(wireTitle(cls, structuralErrorStatuses));
  // The op-return union bodies, each a model whose JSON schema is declared.
  // JSON literals are valid Python for the value kinds a schema uses here
  // (strings, arrays, objects — no booleans/nulls cross).  The base class is
  // always present; only a model a route names becomes a component.
  const declaredModels = `


class DeclaredSchema(RootModel[Any]):
    """A response body whose JSON schema is declared rather than derived from
    fields: an op-return union's tagged 200 body, or an error arm's problem
    body (ProblemDetails plus the arm's fields).  The route returns a plain
    dict; naming one of these in its \`responses=\` publishes the schema as a
    component.  A pydantic Union would publish a component per arm, which no
    other backend does."""

    wire_schema: ClassVar[dict[str, Any]] = {}

    @classmethod
    def __get_pydantic_json_schema__(
        cls, core_schema: CoreSchema, handler: GetJsonSchemaHandler
    ) -> JsonSchemaValue:
        return copy.deepcopy(cls.wire_schema)${opUnions
          .map(
            (u) => `


class ${u.name}(DeclaredSchema):
    wire_schema: ClassVar[dict[str, Any]] = ${JSON.stringify(u.schema)}`,
          )
          .join("")}`;
  // One IntegrityError handler, two SQLSTATE arms — emitted when EITHER can
  // fire, so an app that can trip neither stays byte-identical (the proposal's
  // strict-additivity guarantee).  Each arm carries its own gate, so a
  // unique-only app's handler is byte-identical to the pre-23503 one.
  const hasIntegrityHandler = hasUniqueKeys || hasDanglingRef;
  const integrityImport = hasIntegrityHandler ? "\nfrom sqlalchemy.exc import IntegrityError" : "";
  // 23503 foreign_key_violation reaching the APP-WIDE handler is the
  // dangling-reference case: a write named a well-formed id for a row that is
  // not there.  The still-referenced DELETE trips the same SQLSTATE but is
  // caught and answered locally on the destroy route, so it never arrives here.
  // A reference that is absent is a well-formed request refused on semantic
  // grounds — the domain floor (422 by default), which every write route already
  // declares — not a conflict with state that exists.
  const danglingRefArm = hasDanglingRef
    ? `        if sqlstate == "23503":
            log("warn", "domain_error", message=str(err), status=${domainStatus})
            record_domain_fault("domain_error")
            return problem(
                request, ${wireStatus("dangling-reference", structuralErrorStatuses)}, ${title("dangling-reference")}, ${JSON.stringify(wireFixedDetail("dangling-reference"))},
                code=${code("dangling-reference")}${typeArg("dangling-reference")},
            )
`
    : "";
  const uniqueArm = hasUniqueKeys
    ? `        if sqlstate == "23505":
            log("warn", "disallowed", message=str(err), status=${uniquenessStatus})
            record_domain_fault("disallowed")
            return problem(
                request, ${uniquenessStatus}, ${title("unique-conflict")}, ${JSON.stringify(wireFixedDetail("unique-conflict"))},
                code=${code("unique-conflict")}${typeArg("unique-conflict")},
            )
`
    : "";
  const integrityHandler = hasIntegrityHandler
    ? `    @app.exception_handler(IntegrityError)
    async def _integrity(request: Request, err: IntegrityError) -> JSONResponse:
        # A DB constraint tripped.  Discriminate by Postgres SQLSTATE so a
        # dangling cross-aggregate reference (23503 foreign_key_violation) is not
        # conflated with a \`unique (...)\` breach (23505 unique_violation), which
        # is a conflict with state that DOES exist.  Any other SQLSTATE is not a
        # client conflict: it takes the sanitized 500 catch-all.  asyncpg exposes
        # \`.sqlstate\` on the driver error SQLAlchemy wraps in \`.orig\`.
        sqlstate = getattr(getattr(err, "orig", None), "sqlstate", None)
${danglingRefArm}${uniqueArm}        return await _internal(request, err)

`
    : "";
  // The `versioned` optimistic-concurrency guard raises ConcurrencyError from
  // the repository save when the row's version no longer matches the caller's
  // expected version; it maps to a 409 Conflict (+ its import + a distinct
  // `conflict` catalog event).  Emitted only when some aggregate is versioned,
  // so a concurrency-free app stays byte-identical.
  const versionedImport = hasVersioned ? "    ConcurrencyError,\n" : "";
  const versionedHandler = hasVersioned
    ? `    @app.exception_handler(ConcurrencyError)
    async def _conflict(request: Request, err: ConcurrencyError) -> JSONResponse:
        # An optimistic-concurrency guard (the \`versioned\` capability) found the
        # row's version no longer matched the caller's expected version — a
        # competing write won the race.  Surface a friendly 409 so the client
        # reloads and retries instead of clobbering the newer state.
        # RS-40: the raise site names the aggregate and the row
        # ("<Aggregate> <id> was modified by another request") — that is the detail.
        log("warn", "conflict", message=str(err), status=${concurrencyStatus})
        record_domain_fault("conflict")
        return problem(request, ${concurrencyStatus}, ${title("version-conflict")}, str(err), code=${code("version-conflict")}${typeArg("version-conflict")})

`
    : "";
  // A guarded write that matched no row answers the declared error's own
  // problem document: its \`type\` URI, title and catalog code, at the status
  // the api's \`httpStatus\` map resolved.
  const savePreconditionImport =
    savePreconditionProblemDocs.length > 0 ? "    SavePreconditionError,\n" : "";
  const savePreconditionHandler =
    savePreconditionProblemDocs.length > 0
      ? `    @app.exception_handler(SavePreconditionError)
    async def _save_precondition(request: Request, err: SavePreconditionError) -> JSONResponse:
        status, type_, title, detail, code = _SAVE_PRECONDITION_PROBLEMS[err.error]
        log("warn", "conflict", message=str(err), status=status)
        record_domain_fault("conflict")
        return JSONResponse(
            {
                "type": type_,
                "title": title,
                "status": status,
                "detail": detail,
                "instance": request.url.path,
                "code": code,
            },
            status_code=status,
            media_type="application/problem+json",
        )

`
      : "";
  const savePreconditionTable =
    savePreconditionProblemDocs.length > 0
      ? `

# The problem document each save-time precondition error answers:
# (status, type, title, detail, code).
_SAVE_PRECONDITION_PROBLEMS: dict[str, tuple[int, str, str, str, str]] = {${savePreconditionProblemDocs
          .map(
            (p) =>
              `\n    ${JSON.stringify(p.error)}: (${p.status}, ${JSON.stringify(p.type)}, ${JSON.stringify(p.title)}, ${JSON.stringify(p.detail)}, ${JSON.stringify(p.code)}),`,
          )
          .join("")}
}
`
      : "";
  // A value object refused INSIDE a domain body, and a NAMED invariant / check /
  // precondition tripped at the domain floor: the domain-floor status plus one
  // RFC 7807 errors[] entry.  One helper both handlers call, so the two
  // refusals cannot drift into different bodies.  The entry's `code` is the
  // rule's (its identity key, or the generic key of an unnamed one) and is also
  // the body's, since the body's `detail` is the rule's text; `params` are the
  // values the rule read.  Pointer "" is the whole request (the body computed
  // the value, so it names no request member).  Starlette dispatches on the
  // exception's MRO, so the VO subclass handler wins over \`_domain\`.
  const voImport = valueObjectInvariants ? "    ValueObjectInvariantError,\n" : "";
  const domainFloorEntryFn =
    domainFloorCodes || valueObjectInvariants
      ? `    def _domain_floor_with_entry(request: Request, err: DomainError, pointer: str) -> JSONResponse:
        log("warn", "domain_error", message=str(err), status=${domainStatus})
        record_domain_fault("domain_error")
        code = cast(str | None, getattr(err, "code", None)) or ${code("domain-floor")}
        params = cast(dict[str, object] | None, getattr(err, "params", None))
        entry: dict[str, Any] = {"pointer": pointer, "message": str(err), "code": code}
        if params:
            entry["params"] = params
        return problem(request, ${domainStatus}, ${title("domain-floor")}, str(err), [entry], code=code, params=params)

`
      : "";
  const voHandler = valueObjectInvariants
    ? `    @app.exception_handler(ValueObjectInvariantError)
    async def _value_object_invariant(request: Request, err: ValueObjectInvariantError) -> JSONResponse:
        return _domain_floor_with_entry(request, err, "")

`
    : "";
  // An unfilled \`extern\` operation hook: 501 naming the file to write.
  const externImport = hasExtern ? "    ExternNotImplementedError,\n" : "";
  const externHandler = hasExtern
    ? `    @app.exception_handler(ExternNotImplementedError)
    async def _not_implemented(request: Request, err: ExternNotImplementedError) -> JSONResponse:
        log("error", "internal_error", error=str(err), status=${wireStatus("not-implemented")})
        return problem(request, ${wireStatus("not-implemented")}, ${title("not-implemented")}, ${JSON.stringify(wireFixedDetail("not-implemented"))}, code=${code("not-implemented")})

`
    : "";
  // A versioned aggregate's mutating route reads its expected version through
  // this parser (RFC 9110 13.1.1): \`*\`, a strong tag, a weak tag or a bare
  // integer; anything else is a client error.
  const ifMatchParser =
    hasVersioned || savePreconditionProblemDocs.length > 0
      ? `

_IF_MATCH = re.compile(r'^(?:W/)?(?:"(\\d+)"|(\\d+))$')


def parse_if_match(request: Request) -> int | None:
    """The client's expected row_version from \`If-Match\`, or None (absent or
    \`*\`: no precondition, so the just-loaded row_version stands).  Anything
    that is not a numeric entity-tag is a malformed request."""
    header = request.headers.get("if-match")
    if header is None:
        return None
    raw = header.strip()
    if raw == "*":
        return None
    match = _IF_MATCH.match(raw)
    if match is None:
        raise StarletteHTTPException(
            ${wireStatus("malformed-if-match")}, f"${wireSentence("malformed-if-match").prefix}{header}"
        )
    return int(match.group(1) or match.group(2))
`
      : "";
  return `"""RFC 7807 problem responses + exception handlers.  Auto-generated."""

import copy
import re
from http import HTTPStatus
from typing import Any, ClassVar, cast

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, GetJsonSchemaHandler, RootModel
from pydantic.json_schema import JsonSchemaValue
from pydantic_core import CoreSchema
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send${integrityImport}

from ${PYM.errors} import (
    AggregateNotFoundError,
    ArithmeticOverflowError,
${versionedImport}    DisallowedError,
    DomainError,
${externImport}    ForbiddenError,
${voImport}${savePreconditionImport})
${hasSteps ? `from ${STEPS_MODULE} import failed_step\n` : ""}from ${PYM.httpSecurityHeaders} import with_security_headers
from ${PYM.obsLog} import correlation_id, log, new_id
from ${PYM.obsMetrics} import record_domain_fault


class ProblemDetailsError(BaseModel):
    """One RFC 7807 §3.2 \`errors[]\` entry: the RFC 6901 pointer to the
    offending request member, its message, and the catalog key + values a
    client localizes it by."""

    pointer: str
    message: str
    code: str | None = None
    params: dict[str, Any] | None = None


class ProblemDetails(BaseModel):
    """RFC 7807 body (+ the §3.2 errors[] extension on 422) — the shared
    cross-backend error component the conformance gate compares."""

    type: str | None = None
    title: str | None = None
    status: int | None = None
    detail: str | None = None
    instance: str | None = None
    # The catalog key a client localizes the refusal by, and the values its
    # message names; \`title\` / \`detail\` stay English for API callers and logs.
    code: str | None = None
    params: dict[str, Any] | None = None
    errors: list[ProblemDetailsError] | None = None


# The body every error status a route declares carries, under the media type
# the problem responder answers with.  A route's \`responses=\` entry names
# ProblemDetails as its \`model\` too, which publishes the component (FastAPI
# also lists that model under the route's own media type, application/json).
PROBLEM_JSON: dict[str, Any] = {
    "application/problem+json": {"schema": {"$ref": "#/components/schemas/ProblemDetails"}}
}${declaredModels}


# The one wording every backend sends for a body it could not read.  Shared as
# a constant because the cross-backend wire golden compares it byte-for-byte.
MALFORMED_BODY = ${JSON.stringify(wireFixedDetail("malformed-body"))}


def problem(
    request: Request,
    status: int,
    title: str,
    detail: str,
    errors: list[dict[str, Any]] | None = None,
    headers: dict[str, str] | None = None,
    *,
    code: str,
    params: dict[str, object] | None = None,
) -> JSONResponse:
    body: dict[str, object] = {
        "type": "about:blank",
        "title": title,
        "status": status,
        "detail": detail,
        "instance": request.url.path,
        "code": code,
    }
    if params:
        body["params"] = jsonable_encoder(params)${
          hasSteps
            ? `
    step = failed_step.get()
    if step is not None:
        body["${STEP_PROBLEM_MEMBER}"] = step`
            : ""
        }
    if errors is not None:
        body["errors"] = jsonable_encoder(errors)
    return JSONResponse(
        body,
        status_code=status,
        media_type="application/problem+json",
        headers=headers,
    )


# The aggregate each \`/api/<segment>\` route serves: a refusal answered for one
# carries its identity key as \`params.type\`.
_AGGREGATE_TYPES: dict[str, str] = {${routeTypes.map(([seg, type]) => `\n    ${JSON.stringify(seg)}: ${JSON.stringify(type)},`).join("")}${routeTypes.length > 0 ? "\n" : ""}}


def _type_params(request: Request) -> dict[str, object] | None:
    segments = [s for s in request.url.path.split("/") if s]
    at = 1 if segments and segments[0] == "api" else 0
    agg_type = _AGGREGATE_TYPES.get(segments[at]) if len(segments) > at else None
    return {"type": agg_type} if agg_type is not None else None


# The JSON media types a body-carrying route reads — the predicate hono's
# validator applies: \`application/json\`, \`application/<x>+json\`, with params.
_JSON_MEDIA_TYPE = re.compile(
    r"^application/([a-z-.]+\\+)?json(;\\s*[a-zA-Z0-9\\-]+=([^;]+))*$", re.IGNORECASE
)
_BODY_METHODS = frozenset({"POST", "PUT", "PATCH"})
UNSUPPORTED_MEDIA_TYPE = ${JSON.stringify(wireFixedDetail("unsupported-media-type"))}
MISSING_FIELD_SUFFIX = ${JSON.stringify(fieldSentenceSuffix("missing"))}


_BODYLESS_ROUTES: tuple[tuple[str, re.Pattern[str]], ...] = (${bodyless
    .map(
      (r) =>
        `\n    (${JSON.stringify(r.method)}, re.compile(${JSON.stringify(`^${r.path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+")}/?$`)})),`,
    )
    .join("")}${bodyless.length > 0 ? "\n" : ""})


def _reads_no_body(scope: Scope) -> bool:
    """A route that declares no request body answers any request, whatever its
    content type: the media-type contract below covers the routes that read one."""
    path = str(scope["path"])
    return any(scope["method"] == method and pattern.match(path) for method, pattern in _BODYLESS_ROUTES)


class JsonBodyMiddleware:
    """The request-body media-type contract every backend shares (RS-39).

    - An EMPTY body with no \`Content-Type\` (or a JSON one) is read as \`{}\` —
      so a parameterless command (\`operation confirm()\`) answers a body-less
      POST exactly as it answers \`{}\`, and a command WITH required fields
      earns the same 422 \`errors[]\` a \`{}\` would.
    - A route that declares no request body (a parameterless operation) answers
      any request, whatever its content type or body.
    - A body under a foreign \`Content-Type\` — or content with none — is
      refused with the declared 415, not handed to pydantic as a 422.  An
      empty body does not excuse a foreign media type: the caller declared it.

    Multipart is the file-upload transport and passes through untouched.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] not in _BODY_METHODS
            or not str(scope["path"]).startswith("/api/")
        ):
            await self.app(scope, receive, send)
            return
        content_type = Headers(scope=scope).get("content-type")
        if (content_type is not None and content_type.lower().startswith("multipart/")) or _reads_no_body(scope):
            await self.app(scope, receive, send)
            return
        chunks: list[bytes] = []
        while True:
            message = await receive()
            if message["type"] != "http.request":
                return
            chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                break
        body = b"".join(chunks)
        is_json = content_type is not None and _JSON_MEDIA_TYPE.match(content_type) is not None
        if (content_type is not None and not is_json) or (content_type is None and body):
            log("warn", "client_error", error=UNSUPPORTED_MEDIA_TYPE, status=${wireStatus("unsupported-media-type")})
            response = problem(
                Request(scope),
                ${wireStatus("unsupported-media-type")},
                ${title("unsupported-media-type")},
                UNSUPPORTED_MEDIA_TYPE,
                code=${code("unsupported-media-type")},
            )
            await response(scope, receive, send)
            return
        if not body:
            body = b"{}"
            headers = [
                (k, v)
                for k, v in scope["headers"]
                if k.lower() not in (b"content-type", b"content-length")
            ]
            headers += [(b"content-type", b"application/json"), (b"content-length", b"2")]
            scope = {**scope, "headers": headers}
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type": "http.request", "body": body, "more_body": False}

        await self.app(scope, replay, send)


def _pointer(loc: tuple[object, ...]) -> str:
    """RFC 6901 pointer from a validation-error location (the leading
    source segment — body/query/path — is dropped)."""
    segments = [str(p).replace("~", "~0").replace("/", "~1") for p in loc[1:]]
    return "/" + "/".join(segments) if segments else ""


_UUID_PATTERN = r"${UUID_WIRE_PATTERN}"


def _wire_message(e: dict[str, object]) -> str:
    """The errors[] message for one validation error.  A value that misses the
    shared uuid pattern (a path {id}, a body \`X id\` field) answers the same
    sentence as the other backends rather than pydantic's default, which would
    put the server's regex on the wire."""
    ctx = e.get("ctx")
    if (
        e.get("type") == "string_pattern_mismatch"
        and isinstance(ctx, dict)
        and ctx.get("pattern") == _UUID_PATTERN
    ):
        return ${JSON.stringify(fieldFixedMessage("malformed-id"))}
    mismatch = _query_mismatch(e)
    if mismatch is not None:
        return mismatch
    return str(e.get("msg", ""))


# A query / path value that does not parse as its declared type answers its
# kind's ruled sentence on every backend, keyed here by pydantic's error type.
_QUERY_MISMATCH: dict[str, str] = {
${pyQueryMismatchRows()}
}


def _query_mismatch(e: dict[str, object]) -> str | None:
    """The ruled type-mismatch sentence of a query/path value, else None."""
    loc = e.get("loc")
    if not isinstance(loc, (tuple, list)) or not loc or loc[0] not in ("query", "path"):
        return None
    return _QUERY_MISMATCH.get(str(e.get("type", "")))


# pydantic error types that mean the JSON value has the wrong type or shape.
_TYPE_MISMATCH_SUFFIXES = ("_type", "_parsing")
_TYPE_MISMATCH_TYPES = frozenset(
    {"enum", "literal_error", "union_tag_invalid", "union_tag_not_found", "extra_forbidden", "int_from_float"}
)


def _wire_code(e: dict[str, object]) -> str:
    """The errors[] code of one validation error — the catalog key a client
    localizes it by.  A Loom check names its own (\`field.*\` / a rule's identity
    key / \`problem.domain-floor\` as the pydantic error TYPE); otherwise the
    field reason is read off what pydantic found.  A declared field limit is
    re-raised under its own \`field.<limit>\` type by the model's
    \`_wire_messages\` validator."""
    kind = str(e.get("type", ""))
    if kind == "missing":
        return ${JSON.stringify(fieldCode("missing"))}
    if kind.startswith(("field.", "problem.")) or ".rule." in kind:
        return kind
    ctx = e.get("ctx")
    if (
        kind == "string_pattern_mismatch"
        and isinstance(ctx, dict)
        and ctx.get("pattern") == _UUID_PATTERN
    ):
        return ${JSON.stringify(fieldCode("malformed-id"))}
    if _query_mismatch(e) is not None or kind.endswith(_TYPE_MISMATCH_SUFFIXES) or kind in _TYPE_MISMATCH_TYPES:
        return ${JSON.stringify(fieldCode("type-mismatch"))}
    return ${JSON.stringify(fieldCode("rule"))}


def _wire_params(e: dict[str, object]) -> dict[str, object] | None:
    """The errors[] params of one validation error: the values its message
    names, which a Loom check hands over as the pydantic context \`${PYTHON_RUNTIME.ruleParamsKey}\`."""
    ctx = e.get("ctx")
    if isinstance(ctx, dict):
        params = ctx.get("${PYTHON_RUNTIME.ruleParamsKey}")
        if isinstance(params, dict) and params:
            return cast(dict[str, object], params)
    return None
${ifMatchParser}${savePreconditionTable}

# The wire code of a fault the framework raised, by its status.
_FRAMEWORK_CODES: dict[int, str] = {
${(["no-route", "method-not-allowed", "unsupported-media-type", "unauthenticated", "forbidden", "field-invalid"] as const).map((cls) => `    ${wireStatus(cls)}: ${JSON.stringify(wireCode(cls))},`).join("\n")}
}


def _framework_code(status: int, detail: str) -> str:
    """The one 400 a header raises is told apart from a malformed body by its
    sentence."""
    if status == ${wireStatus("malformed-body")}:
        if detail.startswith(${JSON.stringify(wireSentence("malformed-if-match").prefix)}):
            return ${JSON.stringify(wireCode("malformed-if-match"))}
        return ${JSON.stringify(wireCode("malformed-body"))}
    return _FRAMEWORK_CODES.get(status, ${JSON.stringify(wireCode("internal"))})


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ForbiddenError)
    async def _forbidden(request: Request, err: ForbiddenError) -> JSONResponse:
        log("warn", "forbidden", message=str(err), status=${forbiddenStatus})
        record_domain_fault("forbidden")
        return problem(request, ${forbiddenStatus}, ${title("forbidden")}, ${forbiddenDetail}, code=${code("forbidden")})

    # The 7807 title on the when-gate rung is the ERROR NAME
    # (errorTitle humanises Disallowed), not the 409 reason phrase.  The
    # sibling 409 rungs (UniquenessConflict / ConcurrencyConflict) keep
    # "Conflict"; this one does not.
    @app.exception_handler(DisallowedError)
    async def _disallowed(request: Request, err: DisallowedError) -> JSONResponse:
        log("warn", "disallowed", message=str(err), status=${disallowedStatus})
        record_domain_fault("disallowed")
        return problem(request, ${disallowedStatus}, ${title("state-gate")}, str(err), code=${code("state-gate")}${typeArg("state-gate")})

${domainFloorEntryFn}    # Integer arithmetic past its declared range (RS-48): the domain floor's
    # status, its own class code and fixed detail, no errors[].  Starlette
    # dispatches on the most specific class, so this wins over \`_domain\`.
    @app.exception_handler(ArithmeticOverflowError)
    async def _arithmetic_overflow(request: Request, err: ArithmeticOverflowError) -> JSONResponse:
        log("warn", "domain_error", message=str(err), status=${wireStatus("arithmetic-overflow", structuralErrorStatuses)})
        record_domain_fault("domain_error")
        return problem(request, ${wireStatus("arithmetic-overflow", structuralErrorStatuses)}, ${title("arithmetic-overflow")}, ${JSON.stringify(wireFixedDetail("arithmetic-overflow"))}, code=${code("arithmetic-overflow")})

    @app.exception_handler(DomainError)
    async def _domain(request: Request, err: DomainError) -> JSONResponse:${
      domainFloorCodes
        ? `
        if err.code is not None:
            return _domain_floor_with_entry(request, err, err.pointer if err.pointer is not None else "")`
        : ""
    }
        log("warn", "domain_error", message=str(err), status=${domainStatus})
        record_domain_fault("domain_error")
        return problem(request, ${domainStatus}, ${title("domain-floor")}, str(err), code=${code("domain-floor")})

${voHandler}${externHandler}${integrityHandler}${versionedHandler}${savePreconditionHandler}    @app.exception_handler(AggregateNotFoundError)
    async def _not_found(request: Request, err: AggregateNotFoundError) -> JSONResponse:
        log("warn", "not_found", message=str(err), status=${notFoundStatus})
        record_domain_fault("not_found")
        return problem(request, ${notFoundStatus}, ${title("not-found")}, str(err), code=${code("not-found")}${typeArg("not-found")})

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, err: RequestValidationError) -> JSONResponse:
        # The 400/422 split: an UNREADABLE body is malformed, not invalid —
        # no field-level pointer describes it, and hono/.NET/Spring all answer
        # 400.  FastAPI funnels it into RequestValidationError anyway (pydantic
        # tags it \`json_invalid\`), which is why python was the one backend
        # answering 422 with a nonsense \`/1\` byte-offset pointer.
        if any(str(e.get("type", "")) == "json_invalid" for e in err.errors()):
            log("warn", "client_error", error=MALFORMED_BODY, status=${wireStatus("malformed-body")})
            return problem(request, ${wireStatus("malformed-body")}, ${title("malformed-body")}, MALFORMED_BODY, code=${code("malformed-body")})
        errors: list[dict[str, Any]] = []
        for e in err.errors():
            entry: dict[str, Any] = {
                "pointer": _pointer(tuple(e["loc"])),
                # An absent required field reads "<field> is required" on every
                # backend (RS-39); the field is the last key of the pointer.
                "message": (
                    f"{e['loc'][-1]} {MISSING_FIELD_SUFFIX}"
                    if e.get("type") == "missing"
                    else _wire_message(e)
                ),
                "code": _wire_code(e),
            }
            params = _wire_params(e)
            if params:
                entry["params"] = params
            errors.append(entry)
        # The WIRE-VALIDATION rung's title/detail, byte-identical to the
        # other four backends.  Deliberately NOT the status reason phrase: the
        # domain floor above already answers 422 with "Unprocessable Entity", and
        # a client that sees only a status + reason phrase cannot tell a malformed
        # BODY from a rejected DOMAIN operation.  "Validation failed" plus the
        # \`errors[]\` pointer array is what distinguishes them, and python was
        # the one backend collapsing the two.
        return problem(request, ${wireStatus("field-invalid")}, ${title("field-invalid")}, ${JSON.stringify(wireFixedDetail("field-invalid"))}, errors, code=${code("field-invalid")})

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, err: StarletteHTTPException) -> JSONResponse:
        # FRAMEWORK-originated client faults — an unmatched route (404), an
        # a method the route does not serve (405), a media type it cannot
        # read (415).  These
        # never reach a route body, so none of the domain handlers above ever
        # sees them, and Starlette's default answers \`{"detail": "..."}\` as
        # plain application/json: a SECOND error envelope on a wire that has
        # already committed to RFC 7807.  Route them through \`problem\` so a
        # client parses ONE shape regardless of which layer refused.
        #
        # \`err.headers\` is forwarded because the framework puts semantics
        # there — a 405 carries \`Allow\`, a 401 carries \`WWW-Authenticate\`;
        # dropping them would trade one contract break for another.
        # RFC 7807 asks \`detail\` for "an explanation specific to THIS
        # occurrence".  Starlette's is the reason phrase, which just repeats
        # \`title\` and tells a caller nothing — and the cross-backend wire
        # golden showed it as the one member still diverging once the statuses
        # converged.  The two framework misses get the occurrence-specific
        # wording the oracle (node) sends; anything else keeps starlette's,
        # which for a hand-raised HTTPException is genuinely specific.
        title = HTTPStatus(err.status_code).phrase
        path = request.url.path
        if err.status_code == ${wireStatus("no-route")}:
            detail = ${pySentence("no-route", "{request.method} {path}")}
        elif err.status_code == ${wireStatus("method-not-allowed")}:
            detail = f"method {request.method} is not supported for {path}"
        else:
            detail = err.detail if isinstance(err.detail, str) else title
        log("warn", "client_error", error=detail, status=err.status_code)
        return problem(
            request,
            err.status_code,
            title,
            detail,
            headers=dict(err.headers) if err.headers else None,
            code=_framework_code(err.status_code, detail),
        )

    @app.exception_handler(Exception)
    async def _internal(request: Request, err: Exception) -> JSONResponse:
        # Catch-all fallback for any unhandled exception — logs the catalog
        # internal_error event (matching Hono/.NET/Java/vanilla) and returns a
        # sanitized 500 so the real message stays in the log stream, not on the
        # wire.  The specific handlers above still win via the exception MRO
        # (Starlette looks each exception's type up most-specific-first).
        #
        # The detail is the literal "internal", not a prose sentence:
        # this arm's body is byte-identical to the other four backends'.
        # Nothing about the fault may reach the wire, so the string
        # carries no information and there is no cost to matching.
        log("error", "internal_error", error=str(err), status=${wireStatus("internal")})
        # The id the fault was logged under: what a user quotes to support.
        request_id = correlation_id() or request.headers.get("x-request-id") or new_id()
        # Starlette answers an unhandled exception from ServerErrorMiddleware,
        # which wraps every user middleware, so SecurityHeadersMiddleware never
        # sees this response; the handler stamps the headers itself.
        return with_security_headers(
            problem(
                request,
                ${wireStatus("internal")},
                ${title("internal")},
                ${JSON.stringify(wireFixedDetail("internal"))},
                code=${code("internal")},
                params={"requestId": request_id},
            )
        )
`;
}

// Shared paged-result carrier (P3b) — the domain-side mirror of the
// wire `<Arg>Paged` payload, generic over the item type (PEP 695).
const PAGING_PY = `"""Paged-result carrier shared by repositories.  Auto-generated."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PagedResult[T]:
    items: list[T]
    page: int
    page_size: int
    total: int
    total_pages: int
`;

/** The `_QUERY_MISMATCH` rows: each pydantic error type a query / path value
 *  that does not parse raises, mapped to its kind's ruled sentence
 *  (`QUERY_PARAM_MISMATCH_MESSAGES`). */
function pyQueryMismatchRows(): string {
  const kinds: readonly [QueryParamMismatchKind, readonly string[]][] = [
    ["integer", ["int_parsing", "int_from_float", "int_type"]],
    [
      "decimal",
      ["decimal_parsing", "decimal_type", "float_parsing", "float_type", "finite_number"],
    ],
    ["bool", ["bool_parsing", "bool_type"]],
    ["datetime", ["datetime_parsing", "datetime_from_date_parsing", "datetime_type"]],
    [
      "date",
      ["date_parsing", "date_from_datetime_parsing", "date_from_datetime_inexact", "date_type"],
    ],
  ];
  return kinds
    .flatMap(([kind, types]) =>
      types.map(
        (t) => `    ${JSON.stringify(t)}: ${JSON.stringify(QUERY_PARAM_MISMATCH_MESSAGES[kind])},`,
      ),
    )
    .join("\n");
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    out.set(k, [...(out.get(k) ?? []), item]);
  }
  return out;
}
