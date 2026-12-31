// ---------------------------------------------------------------------------
// The node backend's one layout module: where every generated file of a Hono
// deployable lives, and the project-root module name (`~/…`) every emitter
// imports it by.  The finalizer (`finalizeTsModule`) spells a `~/` module
// relative to the importing file, so no emitter knows a folder or a distance.
//
// Context-first (`src/ir/plan/code-layout.ts`): the shared units beside one
// folder per hosted context and one per served api.
//
//   host/       boot, the app shell that mounts every api unit, wiring of the
//               pooled cross-context runtime (workflows, channels,
//               projections, timers, seeds), and the deployable-wide model
//               barrels (`host/ids.ts`, …) code outside a context reads
//   platform/   technical runtime: problem details, the database type and
//               migration runner, obs/, auth/, audit/, cache/, resources/, lib/
//   kernel/     domain base types: errors, the event base and dispatcher, the
//               root-level value objects and enums, foreign id brands
//   <context>/  the context's aggregates, ids, value objects, events,
//               repositories, schema, command bus — flat feature files, with
//               `public.ts` naming its published part
//   <api>/      every route of one served api
//   migrations/ the migration chains (`contexts/<Context>/`,
//               `deployables/<deployable>/`, `chains.json`), mirroring the
//               committed chains beside the model
//   <root>      package.json, tsconfig, tsup/vitest/drizzle config, Dockerfile
// ---------------------------------------------------------------------------

import type { CodeLayout } from "../../ir/plan/code-layout.js";
import { BUILTIN_AGGREGATES } from "../../util/builtin-aggregates.js";
import { lowerFirst, snake } from "../../util/naming.js";
import type { EmitCtx, EmittedArtifact } from "../_adapters/index.js";

/** A context or api folder: the name in kebab case (`CustomerMgmt` →
 *  `customer-mgmt`, `SalesApi` → `sales-api`). */
export function unitFolder(name: string): string {
  return snake(name).replace(/_/g, "-");
}

const mod = (path: string): string => `~/${path.replace(/\.ts$/, "")}`;

/** Files of the shared units and the project root. */
export const NODE_FILES = {
  hostIndex: "host/index.ts",
  fetchOutside: "platform/fetch-outside.ts",
  hostBoot: "host/boot.ts",
  hostApp: "host/app.ts",
  testClock: "platform/test-clock.ts",
  testFaults: "platform/test-faults.ts",
  scheduler: "host/scheduler.ts",
  workflows: "host/workflows.ts",
  outbox: "host/outbox.ts",
  workflowStore: "host/workflows.store.ts",
  idempotency: "host/idempotency.ts",
  requestTransaction: "platform/request-transaction.ts",
  routeIsolation: "platform/route-isolation.ts",
  refusedCommit: "platform/refused-commit.ts",
  errorAnswers: "platform/error-answers.ts",
  sqlState: "platform/sqlstate.ts",
  recordingReads: "platform/recording-reads.ts",
  projections: "host/projections.ts",
  projectionWires: "host/projections.wire.ts",
  workflowWires: "host/workflows.wire.ts",
  projectionStore: "host/projections.store.ts",
  queryProjections: "host/query-projections.ts",
  queryProjectionStore: "host/query-projections.store.ts",
  queryProjectionWires: "host/query-projections.wire.ts",
  batch: "platform/batch.ts",
  changes: "platform/changes.ts",
  keptRows: "platform/kept-rows.ts",
  channels: "host/channels.ts",
  realtime: "host/realtime.ts",
  realtimeWire: "host/realtime.wire.ts",
  purgeTenant: "host/purge-tenant.ts",
  purgeAudit: "host/purge-audit.ts",
  deadLettersJob: "host/dead-letters.ts",
  closedOrgDelivery: "host/closed-orgs.ts",
  seed: "host/seed.ts",
  filesStore: "host/files.store.ts",
  fileEvents: "host/files.events.ts",
  filesWire: "host/files.wire.ts",
  seedCli: "host/seed-cli.ts",
  hostIds: "host/ids.ts",
  hostValueObjects: "host/value-objects.ts",
  hostEvents: "host/events.ts",
  hostSchema: "host/schema.ts",
  hostEntities: "host/entities.ts",
  hostServices: "host/services.ts",
  hostRepositoryPorts: "host/repository-ports.ts",
  hostReadScopes: "host/read-scopes.ts",
  problemDetails: "platform/problem-details.ts",
  fileAddress: "platform/file-address.ts",
  wire: "platform/wire.ts",
  writeOnly: "platform/write-only.ts",
  jsonValue: "platform/json-value.ts",
  reply: "platform/reply.ts",
  route: "platform/route.ts",
  knownInput: "platform/known-input.ts",
  probeWires: "platform/probes.wire.ts",
  store: "platform/store.ts",
  row: "platform/row.ts",
  gate: "platform/gate.ts",
  work: "platform/work.ts",
  callerFilters: "platform/caller-filters.ts",
  refusedParams: "platform/refused-params.ts",
  maskedPayload: "platform/masked-payload.ts",
  lateStoreCalls: "platform/late-store-calls.ts",
  testWork: "test/work.ts",
  callerLookups: "platform/caller-lookups.ts",
  delivery: "platform/delivery.ts",
  reactions: "host/reactions.ts",
  idempotencyStore: "platform/idempotency.store.ts",
  rateLimit: "platform/rate-limit.ts",
  rateLimitStore: "platform/rate-limit.store.ts",
  timerStore: "platform/timers.store.ts",
  orgStore: "platform/orgs.store.ts",
  everyTenant: "platform/every-tenant.ts",
  membershipStore: "platform/memberships.store.ts",
  partnerStore: "platform/partners.store.ts",
  purgeStore: "platform/purge.store.ts",
  jobDatabases: "platform/job-databases.ts",
  parkedStore: "platform/parked.store.ts",
  db: "platform/db.ts",
  databases: "platform/databases.ts",
  migrate: "platform/migrate.ts",
  migrateCli: "platform/migrate-cli.ts",
  platformSchema: "platform/schema.ts",
  platformEntities: "platform/entities.ts",
  inboxPurge: "platform/inbox-purge.ts",
  inboxStore: "platform/inbox.store.ts",
  claimDelivery: "platform/claim-delivery.ts",
  uploadStore: "platform/uploads.store.ts",
  uploadCleanup: "host/upload-cleanup.ts",
  outboxStore: "platform/outbox.store.ts",
  awaitDatabase: "platform/await-database.ts",
  sendOnce: "platform/send-once.ts",
  effectKeys: "platform/effect-keys.ts",
  sendResultPurge: "platform/send-results-purge.ts",
  sendResultStore: "platform/send-results.store.ts",
  auditStamp: "platform/audit-stamp.ts",
  entityHistory: "platform/audit/history.ts",
  historyActors: "platform/audit/actors.store.ts",
  byIdCache: "platform/cache/by-id-cache.ts",
  libSchemas: "platform/lib/schemas.ts",
  long: "platform/lib/long.ts",
  decimalSetup: "platform/lib/decimal-setup.ts",
  errors: "kernel/errors.ts",
  storedNumbers: "kernel/stored-numbers.ts",
  integers: "kernel/integers.ts",
  problemParamsType: "kernel/problem-params.ts",
  kernelEvents: "kernel/events.ts",
  kernelIds: "kernel/ids.ts",
  kernelValueObjects: "kernel/value-objects.ts",
  provenance: "kernel/provenance.ts",
  mikroConfig: "mikro-orm.config.ts",
  migrations: "migrations",
  chains: "migrations/chains.json",
} as const;

/** `platform/obs/<name>.ts`. */
export const obsFile = (name: string): string => `platform/obs/${name}.ts`;
/** `platform/scheduler/<name>.ts`. */
export const schedulerFile = (name: string): string => `platform/scheduler/${name}.ts`;
/** `platform/outbox/<name>.ts`. */
export const outboxFile = (name: string): string => `platform/outbox/${name}.ts`;
/** `platform/auth/<name>.ts`. */
export const authFile = (name: string): string => `platform/auth/${name}.ts`;
/** `platform/resources/<name>.ts`. */
export const resourceFile = (name: string): string => `platform/resources/${name}.ts`;

/** The project-root module (`~/kernel/errors`) of a shared file. */
export const NODE_MODULES: { readonly [K in keyof typeof NODE_FILES]: string } = Object.fromEntries(
  Object.entries(NODE_FILES).map(([k, p]) => [k, mod(p)]),
) as never;
export const obsModule = (name: string): string => mod(obsFile(name));
export const schedulerModule = (name: string): string => mod(schedulerFile(name));
export const outboxModule = (name: string): string => mod(outboxFile(name));
export const authModule = (name: string): string => mod(authFile(name));
export const resourceModule = (name: string): string => mod(resourceFile(name));

/** A serializer module: the only kind that may mark a value as serialized.  The
 *  record file is hyphenated, so no aggregate's file can take its name. */
const SERIALIZER_SUFFIX = ".wire.ts";
const RECORD_WIRES = "record-wires.ts";
export function isSerializerFile(path: string): boolean {
  return path.endsWith(SERIALIZER_SUFFIX) || path.endsWith(`/${RECORD_WIRES}`);
}

/** A store module: the only kind that reads or writes rows. */
const STORE_SUFFIX = ".store.ts";
const REPOSITORY_SUFFIX = ".repository.ts";
export function isStoreFile(path: string): boolean {
  return path.endsWith(STORE_SUFFIX) || path.endsWith(REPOSITORY_SUFFIX);
}

/** A gates module: the only kind that acts on an aggregate's row. */
const GATES_SUFFIX = ".gates.ts";
export function isGatesFile(path: string): boolean {
  return path.endsWith(GATES_SUFFIX);
}

/** The files one context owns. */
export const contextFiles = (context: string) => {
  const dir = unitFolder(context);
  const agg = (a: string, suffix: string): string => `${dir}/${lowerFirst(a)}${suffix}`;
  return {
    dir,
    aggregate: (a: string) => agg(a, ".ts"),
    aggregateBase: (a: string) => agg(a, ".base.ts"),
    aggregateExtern: (a: string) => agg(a, ".extern.ts"),
    domainTest: (subject: string) => agg(subject, ".test.ts"),
    repository: (a: string) => agg(a, REPOSITORY_SUFFIX),
    aggregateWire: (a: string) => agg(a, SERIALIZER_SUFFIX),
    historyWire: (a: string) => agg(a, `.history${SERIALIZER_SUFFIX}`),
    historyQuery: (a: string) => agg(a, ".history.query.ts"),
    baseQuery: (a: string) => agg(a, ".query.ts"),
    /** The bodies of workflow `w`: what an event, a send or a request runs. */
    workflow: (w: string) => agg(w, ".workflow.ts"),
    eventStreamWire: (a: string) => agg(a, `.events${SERIALIZER_SUFFIX}`),
    aggregateGates: (a: string) => agg(a, GATES_SUFFIX),
    recordWires: `${dir}/${RECORD_WIRES}`,
    /** What the context's read observers record of a served row. */
    readRecorder: `${dir}/read-recorder.ts`,
    handlerImpl: (slug: string) => `${dir}/${slug}-handler-impl.ts`,
    /** The generated types of the handler's hand-written body. */
    handlerContract: (slug: string) => `${dir}/${slug}-handler-contract.ts`,
    /** The record types those contracts name.  Hyphenated, so no
     *  aggregate's file can take the name. */
    recordTypes: `${dir}/record-types.ts`,
    ids: `${dir}/ids.ts`,
    published: `${dir}/public.ts`,
    valueObjects: `${dir}/value-objects.ts`,
    events: `${dir}/events.ts`,
    services: `${dir}/services.ts`,
    repositoryPorts: `${dir}/repository-ports.ts`,
    schema: `${dir}/schema.ts`,
    entities: `${dir}/entities.ts`,
    readScopes: `${dir}/read-scopes.ts`,
    historyStore: `${dir}/history${STORE_SUFFIX}`,
    readPort: `${dir}/read-port${STORE_SUFFIX}`,
    dispatch: `${dir}/dispatch.ts`,
    bus: `${dir}/bus.ts`,
  };
};

/** The project-root modules of one context's files. */
export const contextModules = (context: string) => {
  const f = contextFiles(context);
  return {
    aggregate: (a: string) => mod(f.aggregate(a)),
    aggregateBase: (a: string) => mod(f.aggregateBase(a)),
    aggregateExtern: (a: string) => mod(f.aggregateExtern(a)),
    repository: (a: string) => mod(f.repository(a)),
    aggregateWire: (a: string) => mod(f.aggregateWire(a)),
    aggregateGates: (a: string) => mod(f.aggregateGates(a)),
    historyWire: (a: string) => mod(f.historyWire(a)),
    historyQuery: (a: string) => mod(f.historyQuery(a)),
    baseQuery: (a: string) => mod(f.baseQuery(a)),
    workflow: (w: string) => mod(f.workflow(w)),
    eventStreamWire: (a: string) => mod(f.eventStreamWire(a)),
    recordWires: mod(f.recordWires),
    readRecorder: mod(f.readRecorder),
    handlerImpl: (slug: string) => mod(f.handlerImpl(slug)),
    handlerContract: (slug: string) => mod(f.handlerContract(slug)),
    recordTypes: mod(f.recordTypes),
    ids: mod(f.ids),
    published: mod(f.published),
    valueObjects: mod(f.valueObjects),
    events: mod(f.events),
    services: mod(f.services),
    repositoryPorts: mod(f.repositoryPorts),
    schema: mod(f.schema),
    entities: mod(f.entities),
    readScopes: mod(f.readScopes),
    readPort: mod(f.readPort),
    dispatch: mod(f.dispatch),
    bus: mod(f.bus),
  };
};

/** The files of one served api's unit. */
export const apiFiles = (api: string) => {
  const dir = unitFolder(api);
  return {
    dir,
    /** The request and response schemas of one aggregate, which the api's
     *  written routes name. */
    aggregateSchemas: (a: string) => `${dir}/${lowerFirst(a)}.schemas.ts`,
    /** The paged read of one abstract base of a context the api exposes. */
    baseRoutes: (a: string) => `${dir}/${lowerFirst(a)}.routes.ts`,
    /** The api's explicit `route`s. */
    routes: `${dir}/routes.ts`,
  };
};

export const apiModules = (api: string) => {
  const f = apiFiles(api);
  return {
    aggregateSchemas: (a: string) => mod(f.aggregateSchemas(a)),
    baseRoutes: (a: string) => mod(f.baseRoutes(a)),
    routes: mod(f.routes),
  };
};

/** The unit of a deployable that serves no declared api: the routes it
 *  derives for its contexts still form one api. */
const IMPLICIT_API = "Api";

/** The api whose unit holds the routes derived for `context`'s aggregates
 *  (`codeLayout(...).derivedRoutesApi`), or the implicit api of a deployable
 *  that serves none. */
export function routesApiOf(layout: CodeLayout, context: string): string {
  return layout.derivedRoutesApi(context) ?? IMPLICIT_API;
}

/** Categories every hono artifact placed through `pathFor` carries. */
export type HonoArtifactCategory =
  | "domain-aggregate"
  | "domain-aggregate-base"
  | "domain-aggregate-extern"
  | "domain-test"
  | "drizzle-repository"
  | "aggregate-wire"
  | "history-wire"
  | "history-query"
  | "base-query"
  | "event-stream-wire"
  | "aggregate-gates"
  | "aggregate-schemas"
  | "base-routes";

/** An artifact placed per aggregate: its context, and for its routes the api
 *  unit that serves them. */
export interface HonoArtifact extends EmittedArtifact {
  category: HonoArtifactCategory;
  aggregateName: string;
  context: string;
  api?: string;
}

function pathForCategory(a: HonoArtifact): string {
  const ctx = contextFiles(a.context);
  switch (a.category) {
    case "domain-aggregate":
      return ctx.aggregate(a.aggregateName);
    case "domain-aggregate-base":
      return ctx.aggregateBase(a.aggregateName);
    case "domain-aggregate-extern":
      return ctx.aggregateExtern(a.aggregateName);
    case "domain-test":
      return ctx.domainTest(a.aggregateName);
    case "drizzle-repository":
      return ctx.repository(a.aggregateName);
    case "aggregate-wire":
      return ctx.aggregateWire(a.aggregateName);
    case "history-wire":
      return ctx.historyWire(a.aggregateName);
    case "history-query":
      return ctx.historyQuery(a.aggregateName);
    case "base-query":
      return ctx.baseQuery(a.aggregateName);
    case "event-stream-wire":
      return ctx.eventStreamWire(a.aggregateName);
    case "aggregate-gates":
      return ctx.aggregateGates(a.aggregateName);
    case "aggregate-schemas":
    case "base-routes": {
      if (!a.api)
        throw new Error(`context layout: ${a.category} of '${a.aggregateName}' has no api unit`);
      const api = apiFiles(a.api);
      return a.category === "base-routes"
        ? api.baseRoutes(a.aggregateName)
        : api.aggregateSchemas(a.aggregateName);
    }
    default: {
      const unknown: never = a.category;
      throw new Error(`context layout: artifact '${a.name}' has an unknown category '${unknown}'.`);
    }
  }
}

export const contextLayoutAdapter = {
  pathFor(artifact: EmittedArtifact, _ctx: EmitCtx): string {
    if (!(artifact as HonoArtifact).category) {
      throw new Error(
        `context layout: artifact '${artifact.name}' is missing a category (HonoArtifactCategory).`,
      );
    }
    return pathForCategory(artifact as HonoArtifact);
  },
};

// ---------------------------------------------------------------------------
// The modules a piece of model code imports, named by WHAT they are and
// resolved by WHERE the importing file lives (`nodeModuleResolver`, applied
// by the finalizer):
//
//   `~@ids`, `~@value-objects`, `~@events`, `~@schema`, `~@entities`,
//   `~@services`, `~@repository-ports`, `~@read-scopes`
//       a file inside a context folder reads its context's barrel (the
//       context's own declarations, re-exporting the kernel's and the other
//       hosted contexts'); any other file reads the host's deployable-wide
//       barrel.
//   `~@aggregate/<Name>`, `~@repository/<Name>`
//       the class / repository module of an aggregate or entity part, in
//       the context declaring it.  A built-in several contexts hold is the
//       importing file's own; elsewhere the module names the context
//       (`~@repository/AuditEntry/Sales`, `inContext`).
//   `~@resource/<name>`
//       the module holding a resource's client helpers (`<name>$<verb>`).  The
//       helpers of every resource kept in one type of storage share a module,
//       `platform/resources/<storage type>`; `storageOf` answers the type.  A
//       name no resource has stops generation: no import is written for it.
//   `~@history-store/<Context>`, `~@dispatch/<Context>`, `~@bus/<Context>`
//       a context's history store, command dispatch and bus.
// ---------------------------------------------------------------------------

export type ModelBarrel =
  | "ids"
  | "value-objects"
  | "events"
  | "schema"
  | "entities"
  | "services"
  | "repository-ports"
  | "read-scopes";

/** The virtual module of a model barrel. */
export const barrel = (b: ModelBarrel): string => `~@${b}`;
/** Whether a module's exports are named by the model: its value objects and
 *  enums (the barrel, or one unit's own module), its domain services, an
 *  aggregate's class.  The other barrels
 *  also export names the runtime owns (`DomainEventDispatcher`). */
export const isModelModule = (module: string): boolean =>
  module === barrel("value-objects") ||
  module === barrel("services") ||
  /^~\/[^/]+\/value-objects$/.test(module) ||
  /^~@aggregate(-base|-extern)?\//.test(module);
/** The virtual module of aggregate (or part) `name`'s class. */
export const aggregateModule = (name: string): string => `~@aggregate/${name}`;
/** The virtual module of extern aggregate `name`'s generated base. */
export const aggregateBaseModule = (name: string): string => `~@aggregate-base/${name}`;
/** The virtual module of extern aggregate `name`'s hand-written subclass. */
export const aggregateExternModule = (name: string): string => `~@aggregate-extern/${name}`;
/** The virtual module of aggregate `name`'s repository. */
export const repositoryModule = (name: string): string => `~@repository/${name}`;
export const aggregateWireModule = (name: string): string => `~@aggregate-wire/${name}`;
/** The virtual module of aggregate `name`'s gated functions and row types. */
export const aggregateGatesModule = (name: string): string => `~@aggregate-gates/${name}`;
/** The virtual module of the serializer of aggregate `name`'s history. */
export const historyWireModule = (name: string): string => `~@history-wire/${name}`;
/** The virtual module of the reads of aggregate `name`'s history. */
export const historyQueryModule = (name: string): string => `~@history-query/${name}`;
/** The virtual module of the polymorphic reads of abstract base `name`. */
export const baseQueryModule = (name: string): string => `~@base-query/${name}`;
/** The virtual module of aggregate `name`'s event-stream serializer. */
export const eventStreamWireModule = (name: string): string => `~@event-stream-wire/${name}`;
/** The virtual module of aggregate `name`'s request and response schemas, in
 *  the api unit that serves its context. */
export const schemasModule = (name: string): string => `~@schemas/${name}`;
/** The virtual module of abstract base `name`'s paged read, in the same unit. */
export const baseRoutesModule = (name: string): string => `~@base-routes/${name}`;
/** The virtual module of `context`'s extern handler implementation `slug`. */
export const handlerImplModule = (context: string, slug: string): string =>
  `~@handler-impl/${context}/${slug}`;
/** The virtual module of the bodies of `context`'s workflow `name`. */
export const workflowModule = (context: string, name: string): string =>
  `~@workflow/${context}/${name}`;
/** `text` with each module of a built-in several contexts can hold
 *  (`BuiltinAggregate.perContext`) named as `context`'s own: `~@repository/AuditEntry`
 *  → `~@repository/AuditEntry/Sales`.  Code outside every context folder that
 *  serves one context's rows is written through it; a file inside one needs no
 *  help, its folder says whose it reads. */
export const inContext = (text: string, context: string): string =>
  text.replace(HELD_MODULE, (module) => `${module}/${context}`);

/** The virtual module of resource `name`'s client helpers. */
export const resourceClientModule = (name: string): string => `~@resource/${name}`;
/** The virtual module of `context`'s history store. */
export const historyStoreModule = (context: string): string => `~@history-store/${context}`;
/** The virtual module of `context`'s command dispatch. */
export const dispatchModule = (context: string): string => `~@dispatch/${context}`;
/** The virtual module of `context`'s command bus. */
export const busModule = (context: string): string => `~@bus/${context}`;

const HELD_MODULE = new RegExp(
  `~@(?:aggregate(?:-base|-extern|-wire|-gates)?|repository|schemas|history-(?:wire|query)|event-stream-wire)/(?:${BUILTIN_AGGREGATES.filter(
    (b) => b.perContext,
  )
    .map((b) => b.name)
    .join("|")})(?![\\w$/-])`,
  "g",
);

const KERNEL_BARRELS: ReadonlySet<ModelBarrel> = new Set<ModelBarrel>([
  "ids",
  "value-objects",
  "events",
]);

const BARREL_FILE: Readonly<Record<ModelBarrel, string>> = {
  ids: "ids",
  "value-objects": "value-objects",
  events: "events",
  schema: "schema",
  entities: "entities",
  services: "services",
  "repository-ports": "repository-ports",
  "read-scopes": "read-scopes",
};

const AGGREGATE_MODULE = {
  aggregate: "aggregate",
  "aggregate-base": "aggregateBase",
  "aggregate-extern": "aggregateExtern",
  repository: "repository",
  "aggregate-wire": "aggregateWire",
  "aggregate-gates": "aggregateGates",
  "history-wire": "historyWire",
  "history-query": "historyQuery",
  "base-query": "baseQuery",
  "event-stream-wire": "eventStreamWire",
} as const;

/** Resolves virtual modules for files of a deployable hosting `contexts`
 *  (aggregates and parts by name). */
export function nodeModuleResolver(
  contexts: readonly {
    name: string;
    aggregates: readonly { name: string; parts: readonly { name: string }[] }[];
  }[],
  /** The api unit serving a context's schemas. */
  routesApi: (context: string) => string = () => IMPLICIT_API,
  /** The storage type a resource is kept in, which names its client module. */
  storageOf: (resource: string) => string | undefined = () => undefined,
): (module: string, fromFile: string | undefined) => string {
  const holdersOf = new Map<string, string[]>();
  const folders = new Map<string, string>();
  for (const c of contexts) {
    folders.set(unitFolder(c.name), c.name);
    for (const a of c.aggregates)
      for (const { name } of [a, ...a.parts])
        holdersOf.set(name, [...(holdersOf.get(name) ?? []), c.name]);
  }
  const contextOf = (file: string | undefined): string | undefined =>
    file?.includes("/") ? folders.get(file.split("/")[0]!) : undefined;
  /** The context whose `name` a module stands for: the one the module names
   *  (`inContext`), the importing file's own, or the only one holding it. */
  const held = (
    module: string,
    fromFile: string | undefined,
  ): { readonly context: string; readonly name: string } => {
    const [name, named] = module.split("/") as [string, string | undefined];
    const holders = holdersOf.get(name) ?? [];
    const own = contextOf(fromFile);
    const context =
      named ??
      (holders.length > 1 && own !== undefined && holders.includes(own) ? own : holders[0]);
    if (context === undefined)
      throw new Error(`context layout: no hosted context declares '${name}'`);
    if (named === undefined && holders.length > 1 && context !== own)
      throw new Error(
        `context layout: '${fromFile}' reads '${name}' of ${holders.join(" or ")} without saying whose`,
      );
    return { context, name };
  };
  return (module, fromFile) => {
    const m = /^~@([a-z-]+)(?:\/(.+))?$/.exec(module);
    if (!m) return module;
    const [, kind, name] = m;
    switch (kind) {
      case "schemas": {
        const h = held(name!, fromFile);
        return apiModules(routesApi(h.context)).aggregateSchemas(h.name);
      }
      case "base-routes": {
        const h = held(name!, fromFile);
        return apiModules(routesApi(h.context)).baseRoutes(h.name);
      }
      case "resource": {
        const type = storageOf(name!);
        if (type === undefined) throw new Error(`context layout: resource '${name}' has no client`);
        return resourceModule(type);
      }
      case "workflow": {
        const [ctx, workflow] = name!.split("/");
        return contextModules(ctx!).workflow(workflow!);
      }
      case "handler-impl": {
        const [ctx, slug] = name!.split("/");
        return contextModules(ctx!).handlerImpl(slug!);
      }
      case "aggregate":
      case "aggregate-base":
      case "aggregate-extern":
      case "repository":
      case "aggregate-wire":
      case "aggregate-gates":
      case "history-wire":
      case "history-query":
      case "base-query":
      case "event-stream-wire": {
        const h = held(name!, fromFile);
        return contextModules(h.context)[AGGREGATE_MODULE[kind]](h.name);
      }
      case "history-store":
        return mod(contextFiles(name!).historyStore);
      case "dispatch":
        return contextModules(name!).dispatch;
      case "bus":
        return contextModules(name!).bus;
    }
    const file = BARREL_FILE[kind as ModelBarrel];
    if (file === undefined) throw new Error(`context layout: unknown module '${module}'`);
    const top = fromFile?.split("/")[0];
    const ctx = contextOf(fromFile);
    if (ctx !== undefined) return mod(`${unitFolder(ctx)}/${file}`);
    // The kernel reads only itself: its value objects and events name its
    // own ids, value objects and events.
    if (top === "kernel" && KERNEL_BARRELS.has(kind as ModelBarrel)) return mod(`kernel/${file}`);
    return mod(`host/${file}`);
  };
}

/** What {@link entityModule} reads of a context. */
interface TypeOwner {
  readonly name: string;
  readonly aggregates: readonly {
    readonly name: string;
    readonly parts: readonly { readonly name: string }[];
    readonly operations: readonly { readonly extern?: boolean }[];
  }[];
  readonly events: readonly { readonly name: string }[];
  readonly payloads: readonly { readonly name: string }[];
  readonly projections: readonly { readonly name: string }[];
}

/** The module that declares the entity-shaped model type `name`: an aggregate, a part,
 *  an event, or a record of the context, which has no domain class on this backend. */
export function entityModule(name: string, ctx: TypeOwner): string {
  if (ctx.aggregates.some((a) => a.name === name)) return aggregateModule(name);
  const root = ctx.aggregates.find((a) => a.parts.some((p) => p.name === name));
  // A part is declared in its root's module: the generated base of an `extern` root.
  if (root) {
    return root.operations.some((o) => o.extern)
      ? aggregateBaseModule(root.name)
      : aggregateModule(root.name);
  }
  if (ctx.events.some((e) => e.name === name)) return barrel("events");
  if ([...ctx.payloads, ...ctx.projections].some((r) => r.name === name))
    return contextModules(ctx.name).recordTypes;
  throw new Error(`no module of context '${ctx.name}' declares the type '${name}'`);
}
