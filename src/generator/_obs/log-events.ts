// ---------------------------------------------------------------------------
// Platform-neutral log-event catalog — the single source of truth for every
// structured log line the generated backends emit.
//
// Each entry pins:
//   - the machine-stable `event` name (the value of the `event` envelope key
//     on every emitted line),
//   - its level (= concept, not verbosity tier: see
//     https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/observability.md),
//   - the structured-field names it carries beyond the envelope
//     (envelope = ts, level, event, request_id — auto-supplied by the
//     per-request child logger).
//
// Per-backend renderers consume this catalog — Hono/pino in
// `render-hono.ts`, .NET (`ILogger`) in `render-dotnet.ts`, Phoenix
// (`Logger`) in `render-phoenix.ts`, Java (the emitted `StructuredLog`
// facade) in `render-java.ts` — so the same event surfaces with
// the same level + fields on every backend.  A log consumer (dashboard,
// alert, `jq` query) sees one schema.  This is the `wireShape` pattern
// applied to logs.
//
// Python is the one backend with no renderer here: its emitters spell
// `log("<level>", "<event>", …)` inside template strings, and the
// name/level pair is held to the catalog by the regex scan in
// `test/generator/_obs/catalog-parity.test.ts` instead.
//
// Stability: treat the catalog like a wire contract — additive changes
// (new events, new optional fields) are safe; renaming / removing
// requires a downstream-consumer migration.
// ---------------------------------------------------------------------------

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error";

export interface LogEvent {
  /** Machine-stable name; the value of the `event` envelope key. */
  event: string;
  level: LogLevel;
  /** Field names beyond the envelope (ts/level/event/request_id). */
  fields: readonly string[];
  /** Trace-only entries that may be injected into domain methods — the
   *  one level allowed to do so, gated by the generate-time `--trace`
   *  switch.  Always paired with `level: "trace"`. */
  domain?: boolean;
}

export const LogEvents = {
  // ─── infrastructure ──────────────────────────────────────────────────
  requestStart: { event: "request_start", level: "info", fields: ["method", "path"] },
  requestEnd: {
    event: "request_end",
    level: "info",
    fields: ["method", "path", "status", "duration_ms"],
  },
  serverStarting: { event: "server_starting", level: "info", fields: ["port", "env"] },
  serverListening: { event: "server_listening", level: "info", fields: ["port"] },
  serverShutdown: { event: "server_shutdown", level: "info", fields: ["signal"] },
  serverDrained: { event: "server_drained", level: "info", fields: [] },
  // `dbConnecting` / `dbConnected` are reserved for a future eager-connect
  // path.  Today's emitted backend uses pg's lazy pool (no connect until
  // the first query), so a one-shot "connected" event would either lie
  // or block boot.  Kept in the catalog so a future emitter can light
  // them up without breaking the additive contract.
  dbConnecting: { event: "db_connecting", level: "debug", fields: ["host"] },
  dbConnected: { event: "db_connected", level: "info", fields: ["host", "pool_size"] },
  dbDisconnected: { event: "db_disconnected", level: "warn", fields: ["reason"] },
  // `dbPoolExhausted` is reserved.  pg.Pool doesn't expose an exhaustion
  // event directly; detecting it reliably means polling
  // `pool.waitingCount` vs `pool.options.max` with debouncing, which is
  // out of scope for v1.  The catalog entry stays so a future pool
  // wrapper can fire it without a schema change.
  dbPoolExhausted: { event: "db_pool_exhausted", level: "warn", fields: ["waiters"] },
  dbError: { event: "db_error", level: "error", fields: ["error", "query"] },
  // The migrator put these tables under row-level security: a version of the app without
  // `rowSecurity: on` reads no tenant's rows of them from here on.
  rowSecurityTurnedOn: { event: "row_security_turned_on", level: "info", fields: ["tables"] },
  // A policy the migrator did not write stands on a table of `rowSecurity: on`: it lets
  // through more rows than the model says, or fewer.
  // The database refused a statement under row-level security (SQLSTATE 42501).
  rowSecurityRefused: { event: "row_security_refused", level: "error", fields: ["error"] },
  rowPolicyForeign: { event: "row_policy_foreign", level: "warn", fields: ["policies"] },
  // The boot-time migration runner could not reach the database (connection
  // refused, DNS not yet resolvable, "the database system is starting up") and
  // will try again after `delay_ms`.  Every backend bounds the retry the same
  // way (`BOOT_DB_RETRY` in `src/generator/_obs/boot-db-retry.ts`), so a
  // database that comes up a few seconds late no longer kills the container on
  // first boot — and one that never comes up still fails boot, loudly.
  dbConnectRetry: {
    event: "db_connect_retry",
    level: "warn",
    fields: ["attempt", "max_attempts", "delay_ms", "error"],
  },
  // Migration-runner events are reserved for when the generated backend
  // gains an in-process runner (drizzle-orm's `migrate(db, …)`).  Today's
  // emitted project ships migrations via the drizzle-kit CLI as a build
  // step (`npm run db:migrate`), so there's no in-process seam to emit
  // them from — the catalog entries stay so the future runner can light
  // them up without breaking the additive contract.
  migrationsStarting: { event: "migrations_starting", level: "info", fields: ["count"] },
  migrationApplied: {
    event: "migration_applied",
    level: "info",
    fields: ["id", "name", "duration_ms"],
  },
  migrationsComplete: { event: "migrations_complete", level: "info", fields: ["applied"] },
  migrationFailed: { event: "migration_failed", level: "error", fields: ["id", "name", "error"] },
  healthOk: { event: "health_ok", level: "debug", fields: ["checks"] },
  healthDegraded: { event: "health_degraded", level: "debug", fields: ["checks"] },
  authEnabled: { event: "auth_enabled", level: "info", fields: ["required"] },
  // Emitted once at boot by a backend that verifies tokens (auth.md).
  authOidcVerifierRegistered: {
    event: "auth_oidc_verifier_registered",
    level: "info",
    fields: [],
  },
  // The OIDC verifier refused a presented token (bad signature / iss / exp /
  // aud, or a discovery / JWKS failure) and answers 401.  Every verifier
  // swallows the exception to keep the 401 a 401 (never a 500), which used to
  // leave a misconfigured `aud` / issuer with no trace in the log at all —
  // `debug`, because an expired token is routine traffic, not an incident.
  authTokenRejected: { event: "auth_token_rejected", level: "debug", fields: ["reason"] },
  // A token carries a claim in another type than the model declares, or lacks a
  // required one: that provider's callers get 401 until the mapping is fixed.
  // Logged once per claim and arrived type, and never with the value.
  authClaimMismatch: {
    event: "auth_claim_mismatch",
    level: "warn",
    fields: ["claim", "declared", "arrived"],
  },
  // A sign-in came back from the IdP and could not be finished: an unknown
  // state, a refusal by the IdP, a failed exchange, or a token no cookie holds.
  authSignInFailed: { event: "auth_sign_in_failed", level: "warn", fields: ["reason"] },
  // The IdP gave no answer, a late one or a 5xx; the request was answered 503.
  // `reason` is the innermost cause (ENOTFOUND, an untrusted certificate, …).
  identityProviderUnavailable: {
    event: "identity_provider_unavailable",
    level: "error",
    fields: ["host", "path", "reason"],
  },
  // `fetchOutside` did not fetch an address a user gave; `reason` is the refusal
  // the adapter reads, `host` is absent when the address named none.
  outsideFetchRefused: {
    event: "outside_fetch_refused",
    level: "warn",
    fields: ["reason", "host"],
  },
  // Sign-out could not revoke the refresh token at the IdP (unreachable, slow or
  // refused).  The browser is signed out; the token lives until it expires.
  authRevokeFailed: { event: "auth_revoke_failed", level: "warn", fields: ["reason"] },

  // ─── domain — info (business narrative) ──────────────────────────────
  // A hand-written (`extern`) handler's body is about to run, inside the
  // wrapper that owns its transaction (`handlerHatch`); `handler` is the
  // hatch's owner key (`Ctx.Handler`), also the span's name.
  externHandlerInvoked: { event: "extern_handler_invoked", level: "info", fields: ["handler"] },
  // A port call failed in a way its operation does not declare (it threw or
  // timed out); the request answers 502 (`UPSTREAM_FAILED`).
  portCallFailed: { event: "port_call_failed", level: "error", fields: ["port", "op", "error"] },
  aggregateCreated: { event: "aggregate_created", level: "info", fields: ["aggregate", "id"] },
  operationInvoked: {
    event: "operation_invoked",
    level: "info",
    fields: ["aggregate", "op", "id"],
  },
  eventDispatched: {
    // `event_type` rather than `event` so the domain-event type name
    // doesn't collide with the envelope's `event` key (the log-event
    // name).  A line for an OrderPlaced dispatch reads:
    //   { event: "event_dispatched", event_type: "OrderPlaced", … }
    event: "event_dispatched",
    level: "info",
    fields: ["event_type", "aggregate", "id"],
  },
  // A seed dataset (declared `seed …`) was applied to the database — one
  // line per dataset, emitted by the boot-time seed runner.  `dataset` is
  // the seed's stable name.
  seedApplied: { event: "seed_applied", level: "info", fields: ["dataset"] },
  workflowStarted: { event: "workflow_started", level: "info", fields: ["workflow"] },
  workflowCompleted: { event: "workflow_completed", level: "info", fields: ["workflow"] },
  // The TERMINAL event of a failed run — the counterpart `workflow_started`
  // needs to be readable at all.  Without it a workflow that threw logged
  // `workflow_started` and then nothing, so "started but never finished" was
  // indistinguishable from "still running" in the log stream, and every
  // started/completed pairing in a dashboard leaked one row per failure.
  // `error` is the failure's message (a domain refusal, a guard, or an
  // unexpected throw alike — the workflow did not reach its terminal state,
  // which is what this event asserts; the response status is carried by the
  // request_end / internal_error line the router already emits).
  workflowFailed: { event: "workflow_failed", level: "error", fields: ["workflow", "error"] },
  // An inbound event reached an `on(...)` reactor but no persisted workflow
  // instance existed for its correlation key — the continuation is dropped
  // (channels.md drop+log policy).  `event_type` mirrors `event_dispatched`.
  // A start event for a key that already has an instance.
  instanceStartSkipped: {
    event: "workflow_start_skipped",
    level: "info",
    fields: ["workflow", "event_type", "key"],
  },
  eventUnrouted: {
    event: "event_unrouted",
    level: "warn",
    fields: ["workflow", "event_type", "key"],
  },
  /** An in-process reactor / event-triggered starter threw on the REQUEST
   *  path, after the command that raised its event had committed (H-28).  The
   *  command still answers its 2xx: the failure is isolated and logged here,
   *  not retried (a durable channel's outbox relay is the retrying path).
   *  `handler` names the generated reactor (or the dispatch, where a backend
   *  fans out per event); `event_id` is a fresh correlation id for the line. */
  reactorFailed: {
    event: "reactor_failed",
    level: "error",
    fields: ["handler", "event_type", "event_id", "error"],
  },
  /** The outbox relay exhausted its retries for a durable event — the row is
   *  stamped `dead_at`, leaves the poll and stays in _outbox (never
   *  purged) until an operator replays it by `id` (channels.md, dead letters).
   *  Logged once per row. */
  eventDeadLettered: {
    event: "event_dead_lettered",
    level: "warn",
    fields: ["id", "type", "attempts", "error"],
  },
  /** The relay deleted the dead letters older than `DEAD_LETTER_RETENTION_DAYS`:
   *  how many, and how many of each event (node). */
  deadLettersExpired: {
    event: "dead_letters_expired",
    level: "warn",
    fields: ["count", "events"],
  },
  // Outbox relay lifecycle (docs/channels.md).  The background
  // relay that drains _outbox announces its start, and logs a recoverable
  // error (warn) when a drain pass throws — the relay keeps running.
  /** A required setting (an \`env(…)\`-bound auth value) is missing at boot:
   *  the service exits non-zero instead of serving without it. */
  configMissing: { event: "config_missing", level: "error", fields: ["setting", "vars"] },
  outboxRelayStarted: { event: "outbox_relay_started", level: "info", fields: [] },
  outboxRelayError: { event: "outbox_relay_error", level: "warn", fields: ["error"] },
  // The hourly deletion of uploads no row holds (docs/resources.md).
  uploadsCleaned: { event: "uploads_cleaned", level: "info", fields: ["files"] },
  uploadCleanupFailed: { event: "upload_cleanup_failed", level: "warn", fields: ["error"] },

  // Timer sources (scheduling.md §8, M-T4.1).  The infrastructure scheduler
  // that fires tick events on a wall-clock cadence.  Cross-backend parity —
  // every backend that emits a scheduler logs the same four events.
  // Broker channel transport (channels.md; M-T4.4).  The producer
  // tee announces each envelope handed to the broker; the consumer loop
  // announces each envelope delivered into the in-process dispatcher, and
  // logs a recoverable warn when a handler (or a malformed envelope) fails —
  // the subscription keeps running.
  channelPublished: {
    event: "channel_published",
    level: "info",
    fields: ["address", "type", "id"],
  },
  /** An ephemeral (at-most-once) publish failed after its command committed:
   *  the envelope is lost, the command's answer is not. */
  channelPublishFailed: {
    event: "channel_publish_failed",
    level: "warn",
    fields: ["address", "type", "id", "error"],
  },
  /** A broker client redialled after the broker dropped and re-attached its
   *  subscriptions. */
  channelReconnected: {
    event: "channel_reconnected",
    level: "info",
    fields: ["transport", "attempts"],
  },
  channelConsumed: { event: "channel_consumed", level: "info", fields: ["address", "type", "id"] },
  channelConsumeFailed: {
    event: "channel_consume_failed",
    level: "warn",
    fields: ["address", "type", "error"],
  },
  // / M-T4.3 dead-letter surface: a poisoned message exhausts
  // its bounded retries (or is malformed beyond parsing) and parks in the
  // transport's dead-letter spot (`<namespace>.dlq.<address>` on RabbitMQ) — kept,
  // not lost, and announced once.
  channelDeadLettered: {
    event: "channel_dead_lettered",
    level: "warn",
    fields: ["address", "type", "id", "attempts", "error"],
  },
  /** A Kafka consumer joined its group but the broker assigned it no
   *  partition inside the bounded wait — logged once, never fatal (the
   *  subscriber keeps retrying).  Emitted by the java / dotnet / elixir
   *  Kafka subscribers; catalogued here so the name is not re-spelled
   *  per backend. */
  channelSubscribeSlow: {
    event: "channel_subscribe_slow",
    level: "warn",
    fields: ["address", "error"],
  },

  timerFired: { event: "timer_fired", level: "info", fields: ["timer"] },
  timerSkippedOverlap: { event: "timer_skipped_overlap", level: "info", fields: ["timer"] },
  timerLockContended: { event: "timer_lock_contended", level: "debug", fields: ["timer"] },
  timerEmitFailed: { event: "timer_emit_failed", level: "error", fields: ["timer", "error"] },
  // A boundary missed while every replica was down, replayed once on recovery
  // (coalesce-once catch-up — the durable-driver missed-run path, M-T4.1).
  timerCatchup: { event: "timer_catchup", level: "info", fields: ["timer", "boundary"] },

  // ─── domain — warn (client/domain fault, recoverable) ────────────────
  domainError: {
    event: "domain_error",
    level: "warn",
    fields: ["aggregate", "op", "message", "status"],
  },
  forbidden: {
    event: "forbidden",
    level: "warn",
    fields: ["aggregate", "op", "message", "status"],
  },
  /** The auth middleware's fail-closed OPERATING-scope switch gate refused a
   *  request (`currentTenant`, docs/tenancy.md): its `x-tenant-context`
   *  header named a tenant the caller may not operate in
   *  (`reason: "outside_scope"`), or the caller has no home tenant to anchor a
   *  switch on (`reason: "no_principal_scope"`).  Answered 403 before any
   *  handler runs.  `tenant_context` is the requested tenant id as submitted. */
  tenantContextDenied: {
    event: "tenant_context_denied",
    level: "warn",
    fields: ["tenant_context", "reason", "status"],
  },
  /** A request, or a `with` block, named a tenant whose registry row is
   *  soft-deleted (docs/tenancy.md → "Closing a tenant").  Answered 403 before
   *  the body runs in it. */
  orgClosedDenied: {
    event: "org_closed_denied",
    level: "warn",
    fields: ["tenant_context", "status"],
  },
  /** A `with` block named a tenant that has no registry row.  Answered 403 before
   *  the body runs in it, in the words a closed tenant gets: only this line says
   *  which it was. */
  orgUnknownDenied: {
    event: "org_unknown_denied",
    level: "warn",
    fields: ["tenant_context", "status"],
  },
  /** Delivery dropped an event raised in a tenant that is closed: no listener,
   *  fold, stream or channel gets it, and it is not retried. */
  deliveryDropped: {
    event: "delivery_dropped",
    level: "warn",
    fields: ["event_type", "tenant_context", "reason"],
  },
  /** A tenant event's envelope names no sending tenant (`sentfrom`): its
   *  `causedby` is not taken on trust.  Logged once for each source; the metric
   *  `domain_faults_total{kind}` counts every one. */
  envelopeSenderUnknown: {
    event: "envelope_sender_unknown",
    level: "warn",
    fields: ["tenant_context", "source", "type", "id"],
  },
  /** A delivery parked because its reaction was refused entry to a tenant
   *  (closed, or no registry row).  A person's erasure owed there is one: the
   *  operator reads this before answering them.  No payload is in it. */
  deliveryTenantBlocked: {
    event: "delivery_tenant_blocked",
    level: "warn",
    fields: ["tenant_context", "delivery_id", "event_type"],
  },
  /** The operator put a parked delivery with no tenant back for the relay. */
  parkedDeliveryRetried: {
    event: "parked_delivery_retried",
    level: "warn",
    fields: ["delivery_id", "database", "event_type", "listener"],
  },
  /** The operator discarded a parked delivery with no tenant, for good. */
  parkedDeliveryDiscarded: {
    event: "parked_delivery_discarded",
    level: "warn",
    fields: ["delivery_id", "database", "event_type", "listener"],
  },
  /** The tenant purge job ran without `--confirm`: what it would delete from one
   *  database.  Fields as on `tenantPurged`. */
  tenantPurgePlanned: {
    event: "tenant_purge_planned",
    level: "info",
    fields: [
      "tenant_context",
      "database",
      "rows",
      "files",
      "files_kept",
      "kept",
      "unattributed",
      "blocked_by",
      "not_covered",
    ],
  },
  /** The tenant purge job deleted a closed tenant's rows from one database and the
   *  files they held.  `rows` counts them by table, `files_kept` the files a row
   *  outside the purge holds too, `kept` the rows left that still name the tenant,
   *  `unattributed` the lineage rows that name none, and `not_covered` names what the job does not reach. */
  tenantPurged: {
    event: "tenant_purged",
    level: "info",
    fields: [
      "tenant_context",
      "database",
      "rows",
      "files",
      "files_kept",
      "kept",
      "unattributed",
      "not_covered",
    ],
  },
  /** The audit purge job deleted one database's audit entries and access records
   *  older than `cutoff`: `rows` counts them by table. */
  auditPurged: {
    event: "audit_purged",
    level: "info",
    fields: ["cutoff", "database", "rows"],
  },
  /** A `when` canCommand gate rejected the operation — the aggregate's
   *  current state disallows it (criterion.md use site 2; HTTP 409). */
  disallowed: {
    event: "disallowed",
    level: "warn",
    fields: ["aggregate", "message", "status"],
  },
  /** An optimistic-concurrency guard (a `versioned` aggregate's
   *  `optimistic_lock`) found the row changed since the client read it — the
   *  stale write is rejected (HTTP 409).  Distinct from `disallowed` (a
   *  state-gate rejection) so a dashboard can tell a concurrency conflict from
   *  a business-rule refusal. */
  conflict: {
    event: "conflict",
    level: "warn",
    fields: ["aggregate", "message", "status"],
  },
  notFound: { event: "not_found", level: "warn", fields: ["aggregate", "id", "status"] },
  /** A FRAMEWORK-originated client fault — the request never reached the
   *  domain: an unmatched route, an unsupported method, an unreadable body.
   *  Deliberately distinct from `domain_error` (which always names an
   *  aggregate): these carry no aggregate because none was resolved, and a
   *  dashboard wants to tell "the client called something that isn't there"
   *  apart from "the client called something that refused". */
  clientError: { event: "client_error", level: "warn", fields: ["error", "status"] },

  // ─── domain — error (system fault) ───────────────────────────────────
  externHandlerThrew: {
    event: "extern_handler_threw",
    level: "error",
    fields: ["aggregate", "op", "error"],
  },
  internalError: { event: "internal_error", level: "error", fields: ["error", "status"] },
  /** Boot, once: no key is set for the opaque ids of another tenant's actors in
   *  a history, so those actors are hidden without one. */
  historyPseudonymsOff: { event: "history_pseudonyms_off", level: "warn", fields: ["reason"] },
  /** The by-id read cache's store refused a call (`kind: cache`).  A read
   *  falls back to the database; a failed eviction leaves an entry that
   *  expires at its ttl. */
  cacheUnavailable: {
    event: "cache_unavailable",
    level: "warn",
    fields: ["aggregate", "op", "error"],
  },

  // ─── domain — debug (mechanism, live prod diagnosis) ─────────────────
  aggregateLoaded: {
    event: "aggregate_loaded",
    level: "debug",
    fields: ["aggregate", "id", "found"],
  },
  repositorySave: {
    event: "repository_save",
    level: "debug",
    fields: ["aggregate", "id", "children"],
  },
  findExecuted: {
    event: "find_executed",
    level: "debug",
    fields: ["aggregate", "find", "rows"],
  },
  auditRecorded: {
    event: "audit_recorded",
    level: "debug",
    fields: ["action", "target", "actor"],
  },
  provenanceRecorded: {
    event: "provenance_recorded",
    level: "debug",
    fields: ["aggregate", "field", "snapshot_id", "count"],
  },

  // ─── domain — trace (generate-time opt-in via --trace) ───────────────
  // Seam-level trace (no domain injection):
  txBegin: { event: "tx_begin", level: "trace", fields: ["aggregate", "id"] },
  txCommit: { event: "tx_commit", level: "trace", fields: ["aggregate", "id"] },
  txRollback: { event: "tx_rollback", level: "trace", fields: ["aggregate", "id", "error"] },
  childSynced: {
    event: "child_synced",
    level: "trace",
    fields: ["parent", "part", "id", "action"],
  },
  wireIn: { event: "wire_in", level: "trace", fields: ["keys"] },
  wireOut: { event: "wire_out", level: "trace", fields: ["keys"] },
  // Domain-injected trace — only emitted when --trace is on; never present
  // in the default artefact, keeping the domain layer pure by default.
  invariantEvaluated: {
    event: "invariant_evaluated",
    level: "trace",
    fields: ["aggregate", "op", "expr", "passed"],
    domain: true,
  },
  preconditionEvaluated: {
    event: "precondition_evaluated",
    level: "trace",
    fields: ["aggregate", "op", "expr", "passed"],
    domain: true,
  },
  valueComputed: {
    event: "value_computed",
    level: "trace",
    fields: ["aggregate", "field", "value"],
    domain: true,
  },
} as const satisfies Record<string, LogEvent>;

/** Lookup key for any catalog entry — used by per-backend renderers so a
 *  typo at a generator call site is a typecheck error, not a runtime
 *  missing-event surprise. */
export type LogEventKey = keyof typeof LogEvents;
