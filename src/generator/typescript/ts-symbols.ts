// ---------------------------------------------------------------------------
// The node backend's importable symbols, as `ref()` markers.  Interpolate one
// — `new ${T.PgBoss}(…)` — and the module's finalizer (`TsOutputMap` →
// `finalizeTsModule`) spells it and derives its import.  A project module is
// named from the project root (`~/domain/ids`); the finalizer makes the
// specifier relative to the importing file.  `TT` holds the same symbols for
// a type position.
//
// A library or runtime name a model type can also take is referenced ONLY
// through its symbol here: the finalizer imports it under an alias in the
// module that also binds the model's type (`finalizeTsModule`), so no emitter
// spells such a name bare.
// ---------------------------------------------------------------------------

import { ref } from "../_imports/symbol.js";
import { refType, tsDefault, tsNamed, tsNamespace } from "../_imports/ts.js";

const TS_SYM = {
  PgBoss: tsNamed("pg-boss", "PgBoss"),
  CronExpressionParser: tsNamed("cron-parser", "CronExpressionParser"),
  Ids: tsNamespace("~/domain/ids", "Ids"),
  AuditEntry: tsNamed("~/audit/history", "AuditEntry"),
  AuditEntryResponse: tsNamed("~/audit/history", "AuditEntryResponse"),
  Decimal: tsDefault("decimal.js", "Decimal"),
  amqp: tsDefault("amqplib", "amqp"),
  Redis: tsNamed("ioredis", "Redis"),
  Kafka: tsNamed("kafkajs", "Kafka"),
  logLevel: tsNamed("kafkajs", "logLevel"),
  Consumer: tsNamed("kafkajs", "Consumer"),
  Producer: tsNamed("kafkajs", "Producer"),
  currentEventOrigin: tsNamed("~/auth/middleware", "currentEventOrigin"),
  requireCurrentUser: tsNamed("~/auth/middleware", "requireCurrentUser"),
  EventOrigin: tsNamed("~/auth/middleware", "EventOrigin"),
  runAsEventOrigin: tsNamed("~/auth/middleware", "runAsEventOrigin"),
  systemPrincipalFor: tsNamed("~/auth/middleware", "systemPrincipalFor"),
  runInRowTenant: tsNamed("~/auth/middleware", "runInRowTenant"),
  withOpenApiSecurity: tsNamed("~/auth/openapi-security", "withOpenApiSecurity"),
  registerOidcVerifier: tsNamed("~/auth/oidc", "registerOidcVerifier"),
  registerDevStubVerifier: tsNamed("~/auth/dev-stub", "registerDevStubVerifier"),
  devStubClaims: tsNamed("~/auth/dev-stub", "devStubClaims"),
  runAsUser: tsNamed("~/auth/middleware", "runAsUser"),
  User: tsNamed("~/auth/user-types", "User"),
  actAsUser: tsNamed("~/auth/middleware", "actAsUser"),
  migrate: tsNamed("~/db/migrate", "migrate"),
  runSeeds: tsNamed("~/db/seed", "runSeeds"),
  eq: tsNamed("drizzle-orm", "eq"),
  and: tsNamed("drizzle-orm", "and"),
  AsyncLocalStorage: tsNamed("node:async_hooks", "AsyncLocalStorage"),
  NoopDomainEventDispatcher: tsNamed("~/domain/events", "NoopDomainEventDispatcher"),
  createInProcessDispatcher: tsNamed("~/http/workflows", "createInProcessDispatcher"),
  createOutboxDispatcher: tsNamed("~/http/workflows", "createOutboxDispatcher"),
  startOutboxRelay: tsNamed("~/http/workflows", "startOutboxRelay"),
  startRunSweep: tsNamed("~/http/workflows", "startRunSweep"),
  realtimeTee: tsNamed("~/http/realtime", "realtimeTee"),
  startTimerScheduler: tsNamed("~/scheduler", "startTimerScheduler"),
  channelPublishTee: tsNamed("~/http/channels", "channelPublishTee"),
  createChannelTransports: tsNamed("~/http/channels", "createChannelTransports"),
  startChannelConsumers: tsNamed("~/http/channels", "startChannelConsumers"),
  closeChannelTransports: tsNamed("~/http/channels", "closeChannelTransports"),
  createInProcessTransport: tsNamed("~/http/channels", "createInProcessTransport"),
  baseLogger: tsNamed("~/obs/log", "baseLogger"),
  ChannelTransport: tsNamed("~/http/channels", "ChannelTransport"),
  ChannelBinding: tsNamed("~/http/channels", "ChannelBinding"),
  DomainEventDispatcher: tsNamed("~/domain/events", "DomainEventDispatcher"),
  workflowsRoutes: tsNamed("~/http/workflows", "workflowsRoutes"),
  realtimeRoutes: tsNamed("~/http/realtime", "realtimeRoutes"),
  projectionsRoutes: tsNamed("~/http/projections", "projectionsRoutes"),
  projectionTee: tsNamed("~/http/projections", "projectionTee"),
  startInboxPurge: tsNamed("~/http/inbox-purge", "startInboxPurge"),
  queryProjectionsRoutes: tsNamed("~/http/query-projections", "queryProjectionsRoutes"),
  authMiddleware: tsNamed("~/auth/middleware", "authMiddleware"),
  membershipRoleMiddleware: tsNamed("~/auth/middleware", "membershipRoleMiddleware"),
  assertUserVerifierRegistered: tsNamed("~/auth/verifier", "assertUserVerifierRegistered"),
  authRoutes: tsNamed("~/auth/handshake", "authRoutes"),
  randomUUID: tsNamed("node:crypto", "randomUUID"),
  requestLog: tsNamed("~/obs/als", "requestLog"),
  recordDomainOperation: tsNamed("~/obs/metrics", "recordDomainOperation"),
  recordDomainFault: tsNamed("~/obs/metrics", "recordDomainFault"),
  requestContext: tsNamed("~/obs/als", "requestContext"),
  tracer: tsNamed("~/obs/tracing", "tracer"),
  SpanStatusCode: tsNamed("@opentelemetry/api", "SpanStatusCode"),
  auditActor: tsNamed("~/audit/actor", "auditActor"),
  auditSnapshots: tsNamed("~/audit/actor", "auditSnapshots"),
  auditOperatingOrg: tsNamed("~/audit/actor", "auditOperatingOrg"),
  resolveHistoryActors: tsNamed("~/audit/actors", "resolveHistoryActors"),
  auditRecordRowOf: tsNamed("~/db/entities", "auditRecordRowOf"),
  provenanceRecordRowOf: tsNamed("~/db/entities", "provenanceRecordRowOf"),
  sql: tsNamed("drizzle-orm", "sql"),
  SQL: tsNamed("drizzle-orm", "SQL"),
  schema: tsNamespace("~/db/schema", "schema"),
  NodePgDatabase: tsNamed("drizzle-orm/node-postgres", "NodePgDatabase"),
  AnyPgColumn: tsNamed("drizzle-orm/pg-core", "AnyPgColumn"),
  HTTPException: tsNamed("hono/http-exception", "HTTPException"),
  OpenAPIHono: tsNamed("@hono/zod-openapi", "OpenAPIHono"),
  DomainError: tsNamed("~/domain/errors", "DomainError"),
  AggregateNotFoundError: tsNamed("~/domain/errors", "AggregateNotFoundError"),
  ConcurrencyError: tsNamed("~/domain/errors", "ConcurrencyError"),
  SavePreconditionError: tsNamed("~/domain/errors", "SavePreconditionError"),
  ReferencedInUseError: tsNamed("~/domain/errors", "ReferencedInUseError"),
  ValueObjectInvariantError: tsNamed("~/domain/errors", "ValueObjectInvariantError"),
  DisallowedError: tsNamed("~/domain/errors", "DisallowedError"),
  ForbiddenError: tsNamed("~/domain/errors", "ForbiddenError"),
  ExternHandlerError: tsNamed("~/domain/errors", "ExternHandlerError"),
  ProblemDetails: tsNamed("~/http/problem-details", "ProblemDetails"),
  UuidString: tsNamed("~/http/problem-details", "UuidString"),
  EntityManager: tsNamed("@mikro-orm/postgresql", "EntityManager"),
} as const;

type Name = keyof typeof TS_SYM;

const map = <R>(f: (s: (typeof TS_SYM)[Name]) => R): Record<Name, R> =>
  Object.fromEntries(Object.entries(TS_SYM).map(([k, s]) => [k, f(s)])) as Record<Name, R>;

/** Value-position references. */
export const T: Readonly<Record<Name, string>> = map(ref);
/** Type-position references. */
export const TT: Readonly<Record<Name, string>> = map(refType);

/** True when `text` references the symbol `name`, in a value or a type
 *  position.  A hand-written import of a library name keys on this, never on
 *  the spelled name, so a model type that shares the name does not mint the
 *  library's import beside its own. */
export function refsTsSymbol(text: string, name: Name): boolean {
  return text.includes(T[name]) || text.includes(TT[name]);
}
