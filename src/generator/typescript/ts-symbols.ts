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
import { refType, tsDefault, tsNamed, tsNamespace, tsPrivate } from "../_imports/ts.js";
import {
  authModule,
  barrel,
  NODE_MODULES,
  obsModule,
  outboxModule,
  resourceModule,
  schedulerModule,
} from "./layout.js";

const TS_SYM = {
  PgBoss: tsNamed("pg-boss", "PgBoss"),
  startRelayLoop: tsNamed(outboxModule("relay-loop"), "startRelayLoop"),
  backoffMs: tsNamed(outboxModule("relay-loop"), "backoffMs"),
  CronBoss: tsNamed(schedulerModule("cron-boss"), "CronBoss"),
  createInProcessCronBoss: tsNamed(schedulerModule("cron-boss"), "createInProcessCronBoss"),
  installTestClock: tsNamed(NODE_MODULES.testClock, "installTestClock"),
  advanceTestClock: tsNamed(NODE_MODULES.testClock, "advanceTestClock"),
  resetTestClock: tsNamed(NODE_MODULES.testClock, "resetTestClock"),
  onClockAdvance: tsNamed(NODE_MODULES.testClock, "onClockAdvance"),
  checkSend: tsNamed(NODE_MODULES.testFaults, "checkSend"),
  failSends: tsNamed(NODE_MODULES.testFaults, "failSends"),
  clearSendFaults: tsNamed(NODE_MODULES.testFaults, "clearSendFaults"),
  createIntervalTick: tsNamed(schedulerModule("interval-tick"), "createIntervalTick"),
  CronExpressionParser: tsNamed("cron-parser", "CronExpressionParser"),
  Ids: tsNamespace(barrel("ids"), "Ids"),
  AuditEntry: tsNamed(NODE_MODULES.entityHistory, "AuditEntry"),
  AuditEntryResponse: tsNamed(NODE_MODULES.entityHistory, "AuditEntryResponse"),
  Decimal: tsDefault("decimal.js", "Decimal"),
  amqp: tsDefault("amqplib", "amqp"),
  Redis: tsNamed("ioredis", "Redis"),
  Kafka: tsNamed("kafkajs", "Kafka"),
  logLevel: tsNamed("kafkajs", "logLevel"),
  Consumer: tsNamed("kafkajs", "Consumer"),
  Producer: tsNamed("kafkajs", "Producer"),
  currentEventOrigin: tsNamed(authModule("middleware"), "currentEventOrigin"),
  requireCurrentUser: tsNamed(authModule("middleware"), "requireCurrentUser"),
  EventOrigin: tsNamed(authModule("middleware"), "EventOrigin"),
  runAsEventOrigin: tsNamed(authModule("middleware"), "runAsEventOrigin"),
  orglessOrigin: tsNamed(authModule("middleware"), "orglessOrigin"),
  systemPrincipalFor: tsNamed(authModule("middleware"), "systemPrincipalFor"),
  runInRowTenant: tsNamed(authModule("middleware"), "runInRowTenant"),
  withOpenApiSecurity: tsNamed(authModule("openapi-security"), "withOpenApiSecurity"),
  registerOidcVerifier: tsNamed(authModule("oidc"), "registerOidcVerifier"),
  registerDevStubVerifier: tsNamed(authModule("dev-stub"), "registerDevStubVerifier"),
  devStubClaims: tsNamed(authModule("dev-stub"), "devStubClaims"),
  sessionToken: tsNamed(authModule("session-cookie"), "sessionToken"),
  setSessionCookie: tsNamed(authModule("session-cookie"), "setSessionCookie"),
  clearSessionCookie: tsNamed(authModule("session-cookie"), "clearSessionCookie"),
  fitsSessionCookie: tsNamed(authModule("session-cookie"), "fitsSessionCookie"),
  askProvider: tsNamed(authModule("provider"), "askProvider"),
  discover: tsNamed(authModule("provider"), "discover"),
  providerUnavailable: tsNamed(authModule("provider"), "providerUnavailable"),
  ProviderUnavailable: tsNamed(authModule("provider"), "ProviderUnavailable"),
  cookieOriginGuard: tsNamed(authModule("cookie-origin"), "cookieOriginGuard"),
  runAsUser: tsNamed(authModule("middleware"), "runAsUser"),
  User: tsNamed(authModule("user-types"), "User"),
  actAsUser: tsNamed(authModule("middleware"), "actAsUser"),
  migrate: tsNamed(NODE_MODULES.migrate, "migrate"),
  asMigrator: tsNamed(NODE_MODULES.migrate, "asMigrator"),
  schemaGaps: tsNamed(NODE_MODULES.migrate, "schemaGaps"),
  runSeeds: tsNamed(NODE_MODULES.seed, "runSeeds"),
  eq: tsNamed("drizzle-orm", "eq"),
  desc: tsNamed("drizzle-orm", "desc"),
  inArray: tsNamed("drizzle-orm", "inArray"),
  isNull: tsNamed("drizzle-orm", "isNull"),
  and: tsNamed("drizzle-orm", "and"),
  AsyncLocalStorage: tsNamed("node:async_hooks", "AsyncLocalStorage"),
  MikroLockMode: tsNamed("@mikro-orm/core", "LockMode"),
  MikroTransactionContext: tsNamed(
    "@mikro-orm/core",
    "TransactionContext",
    "OrmTransactionContext",
  ),
  NoopDomainEventDispatcher: tsNamed(barrel("events"), "NoopDomainEventDispatcher"),
  createInProcessDispatcher: tsNamed(NODE_MODULES.workflows, "createInProcessDispatcher"),
  createOutboxDispatcher: tsNamed(NODE_MODULES.workflows, "createOutboxDispatcher"),
  startOutboxRelay: tsNamed(NODE_MODULES.workflows, "startOutboxRelay"),
  dropClosedOrgs: tsNamed(NODE_MODULES.closedOrgDelivery, "dropClosedOrgs"),
  realtimeTee: tsNamed(NODE_MODULES.realtime, "realtimeTee"),
  Db: tsNamed(NODE_MODULES.store, "Db"),
  SystemScope: tsNamed(NODE_MODULES.store, "SystemScope"),
  sqlOf: tsNamed(NODE_MODULES.store, "sqlOf"),
  systemScope: tsNamed(NODE_MODULES.store, "systemScope"),
  PrincipalScope: tsNamed(NODE_MODULES.store, "PrincipalScope"),
  principalScope: tsNamed(NODE_MODULES.store, "principalScope"),
  reactionScope: tsNamed(NODE_MODULES.store, "reactionScope"),
  TenantScope: tsNamed(NODE_MODULES.store, "TenantScope"),
  tenantScope: tsNamed(NODE_MODULES.store, "tenantScope"),
  admitFiles: tsNamed(NODE_MODULES.filesStore, "admitFiles"),
  openTimers: tsNamed(NODE_MODULES.timerStore, "openTimers"),
  startTimerScheduler: tsNamed(NODE_MODULES.scheduler, "startTimerScheduler"),
  channelPublishTee: tsNamed(NODE_MODULES.channels, "channelPublishTee"),
  createChannelTransports: tsNamed(NODE_MODULES.channels, "createChannelTransports"),
  startChannelConsumers: tsNamed(NODE_MODULES.channels, "startChannelConsumers"),
  closeChannelTransports: tsNamed(NODE_MODULES.channels, "closeChannelTransports"),
  createInProcessTransport: tsNamed(NODE_MODULES.channels, "createInProcessTransport"),
  baseLogger: tsNamed(obsModule("log"), "baseLogger"),
  ChannelTransport: tsNamed(NODE_MODULES.channels, "ChannelTransport"),
  ChannelBinding: tsNamed(NODE_MODULES.channels, "ChannelBinding"),
  DomainEventDispatcher: tsNamed(barrel("events"), "DomainEventDispatcher"),
  deferredDispatcher: tsNamed(barrel("events"), "deferredDispatcher"),
  workflowsRoutes: tsNamed(NODE_MODULES.workflows, "workflowsRoutes"),
  realtimeRoutes: tsNamed(NODE_MODULES.realtime, "realtimeRoutes"),
  projectionsRoutes: tsNamed(NODE_MODULES.projections, "projectionsRoutes"),
  projectionTee: tsNamed(NODE_MODULES.projections, "projectionTee"),
  openInbox: tsNamed(NODE_MODULES.inboxStore, "openInbox"),
  callerDigest: tsNamed(NODE_MODULES.effectKeys, "callerDigest"),
  requestKeyBase: tsNamed(NODE_MODULES.effectKeys, "requestKeyBase"),
  messageKeyBase: tsNamed(NODE_MODULES.effectKeys, "messageKeyBase"),
  openSendResults: tsNamed(NODE_MODULES.sendResultStore, "openSendResults"),
  startSendResultPurge: tsNamed(NODE_MODULES.sendResultPurge, "startSendResultPurge"),
  startInboxPurge: tsNamed(NODE_MODULES.inboxPurge, "startInboxPurge"),
  DATABASES: tsNamed(NODE_MODULES.databases, "DATABASES"),
  registerDatabase: tsNamed(NODE_MODULES.databases, "registerDatabase"),
  databaseHandle: tsNamed(NODE_MODULES.databases, "databaseHandle"),
  ownedBy: tsNamed(NODE_MODULES.databases, "ownedBy"),
  onDatabase: tsNamed(NODE_MODULES.databases, "onDatabase"),
  DatabaseName: tsNamed(NODE_MODULES.databases, "DatabaseName"),
  queryProjectionsRoutes: tsNamed(NODE_MODULES.queryProjections, "queryProjectionsRoutes"),
  authMiddleware: tsNamed(authModule("middleware"), "authMiddleware"),
  membershipRoleMiddleware: tsNamed(authModule("middleware"), "membershipRoleMiddleware"),
  assertUserVerifierRegistered: tsNamed(authModule("verifier"), "assertUserVerifierRegistered"),
  authRoutes: tsNamed(authModule("handshake"), "authRoutes"),
  randomUUID: tsNamed("node:crypto", "randomUUID"),
  requestLog: tsNamed(obsModule("als"), "requestLog"),
  recordDomainOperation: tsNamed(obsModule("metrics"), "recordDomainOperation"),
  recordDroppedDelivery: tsNamed(obsModule("metrics"), "recordDroppedDelivery"),
  recordDomainFault: tsNamed(obsModule("metrics"), "recordDomainFault"),
  trackParkedDeliveries: tsNamed(obsModule("metrics"), "trackParkedDeliveries"),
  requestContext: tsNamed(obsModule("als"), "requestContext"),
  tracer: tsNamed(obsModule("tracing"), "tracer"),
  SpanStatusCode: tsNamed("@opentelemetry/api", "SpanStatusCode"),
  resolveHistoryActors: tsNamed(NODE_MODULES.historyActors, "resolveHistoryActors"),
  resolveRowActors: tsNamed(NODE_MODULES.historyActors, "resolveRowActors"),
  provenanceRecordRowOf: tsNamed(barrel("entities"), "provenanceRecordRowOf"),
  sql: tsNamed("drizzle-orm", "sql"),
  SQL: tsNamed("drizzle-orm", "SQL"),
  schema: tsNamespace(barrel("schema"), "schema"),
  NodePgDatabase: tsNamed("drizzle-orm/node-postgres", "NodePgDatabase"),
  AnyPgColumn: tsNamed("drizzle-orm/pg-core", "AnyPgColumn"),
  HTTPException: tsNamed("hono/http-exception", "HTTPException"),
  OpenAPIHono: tsNamed("@hono/zod-openapi", "OpenAPIHono"),
  DomainError: tsNamed(NODE_MODULES.errors, "DomainError"),
  AggregateNotFoundError: tsNamed(NODE_MODULES.errors, "AggregateNotFoundError"),
  ConcurrencyError: tsNamed(NODE_MODULES.errors, "ConcurrencyError"),
  SavePreconditionError: tsNamed(NODE_MODULES.errors, "SavePreconditionError"),
  NotImplementedError: tsNamed(NODE_MODULES.errors, "NotImplementedError"),
  ReferencedInUseError: tsNamed(NODE_MODULES.errors, "ReferencedInUseError"),
  ValueObjectInvariantError: tsNamed(NODE_MODULES.errors, "ValueObjectInvariantError"),
  DisallowedError: tsNamed(NODE_MODULES.errors, "DisallowedError"),
  ForbiddenError: tsNamed(NODE_MODULES.errors, "ForbiddenError"),
  ExternHandlerError: tsNamed(NODE_MODULES.errors, "ExternHandlerError"),
  callPort: tsNamed(resourceModule("ports"), "callPort"),
  ports: tsNamed(resourceModule("ports"), "ports"),
  beginPortKeys: tsNamed(resourceModule("ports"), "beginPortKeys"),
  portCalls: tsNamed(resourceModule("ports"), "portCalls"),
  currentKeyBase: tsNamed(resourceModule("ports"), "currentKeyBase"),
  UpstreamFailed: tsNamed(resourceModule("port-kit"), "UpstreamFailed"),
  PortCallsOf: tsNamed(resourceModule("port-kit"), "PortCallsOf"),
  ProblemDetails: tsNamed(NODE_MODULES.problemDetails, "ProblemDetails"),
  UuidString: tsNamed(NODE_MODULES.problemDetails, "UuidString"),
  frameworkProblemBody: tsNamed(NODE_MODULES.problemDetails, "frameworkProblemBody"),
  newApp: tsNamed(NODE_MODULES.problemDetails, "newApp"),
  problemParams: tsNamed(NODE_MODULES.problemDetails, "problemParams"),
  domainFloorProblem: tsNamed(NODE_MODULES.problemDetails, "domainFloorProblem"),
  requireJsonContentType: tsNamed(NODE_MODULES.problemDetails, "requireJsonContentType"),
  versionETag: tsNamed(NODE_MODULES.problemDetails, "versionETag"),
  readRawBody: tsNamed(NODE_MODULES.problemDetails, "readRawBody"),
  readPart: tsNamed(NODE_MODULES.problemDetails, "readPart"),
  replyWith: tsNamed(NODE_MODULES.problemDetails, "replyWith"),
  moneySchema: tsNamed(NODE_MODULES.libSchemas, "moneySchema"),
  Events: tsNamespace(barrel("events"), "Events"),
  raw: tsNamed("@mikro-orm/core", "raw"),
  EntityManager: tsNamed("@mikro-orm/postgresql", "EntityManager"),
  LockMode: tsNamed("@mikro-orm/postgresql", "LockMode"),
  Caller: tsNamed(NODE_MODULES.store, "Caller"),
  Actor: tsNamed(NODE_MODULES.row, "Actor"),
  storedRow: tsNamed(NODE_MODULES.row, "storedRow"),
  isStored: tsNamed(NODE_MODULES.row, "isStored"),
  Loaded: tsNamed(NODE_MODULES.row, "Loaded"),
  Changed: tsNamed(NODE_MODULES.row, "Changed"),
  Acted: tsNamed(NODE_MODULES.row, "Acted"),
  New: tsNamed(NODE_MODULES.row, "New"),
  Removed: tsNamed(NODE_MODULES.row, "Removed"),
  ReadOnlyRow: tsNamed(NODE_MODULES.row, "ReadOnlyRow"),
  CreateInput: tsNamed(NODE_MODULES.row, "CreateInput"),
  ResultOf: tsNamed(NODE_MODULES.row, "ResultOf"),
  gatedAsync: tsNamed(NODE_MODULES.gate, "gatedAsync"),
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

/** The database handle type, and a transaction on it, as a module that opens
 *  its own names them. */
export const DB = tsPrivate("Db");
export const TX = tsPrivate("Tx");
