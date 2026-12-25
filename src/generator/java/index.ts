import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import { aggregateTableName, partTableName } from "../../ir/enrich/storage-names.js";
import { isTenantScopedStream } from "../../ir/enrich/stream-tenancy.js";
import { anyRouteReadsIfMatch } from "../../ir/enrich/version-check.js";
import { createInputFields } from "../../ir/enrich/wire-projection.js";
import { type CachedByIdRead, cachePlanFor } from "../../ir/plan/cache.js";
import { codeLayout } from "../../ir/plan/code-layout.js";
import { historySchemas } from "../../ir/plan/history-tables.js";
import {
  channelPlan,
  deployableNeedsInbox,
  eventSourcedWorkflows,
  observableWorkflows,
  polymorphicReadMasked,
  polymorphicReadOperations,
  readLadder,
  readLadderGates,
  routedPolymorphicRead,
  stateRowWorkflows,
} from "../../ir/plan/index.js";
import { queryMethodName, withPageMethodNames } from "../../ir/plan/query-method.js";
import { testPrincipalShape } from "../../ir/plan/test-principal.js";
import { unionInstanceName } from "../../ir/stdlib/unions.js";
import type {
  DeployableIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  FieldIR,
  ProjectionIR,
  RepositoryIR,
  SystemIR,
  TimerSourceIR,
  WorkflowIR,
} from "../../ir/types/loom-ir.js";
import {
  exprUsesCurrentUser,
  isMaterializedProjection,
  isQueryTimeProjection,
  PLAIN_FIND_FLAGS,
  workflowEmitsCommandRoute,
} from "../../ir/types/loom-ir.js";
import type { MigrationsIR } from "../../ir/types/migrations-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import {
  aggregatesCanTripDanglingReference,
  aggregatesCanTripReferencedDelete,
  aggregatesHaveSavePreconditions,
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../ir/util/aggregate-flags.js";
import { apiResourceBindings } from "../../ir/util/api-resource-binding.js";
import { contextStaticSubpathRoutes } from "../../ir/util/api-surface.js";
import { directParentOf } from "../../ir/util/containment-parent.js";
import { tenantContextPlan } from "../../ir/util/current-tenant.js";
import { discardedAggregates } from "../../ir/util/discards.js";
import { aggregateHasFileField } from "../../ir/util/file-field.js";
import {
  foreignValueTypeSeeds,
  foreignValueTypes,
  NO_FOREIGN_VALUE_TYPES,
  resolveForeignEvents,
  valueObjectFieldTypes,
} from "../../ir/util/foreign-event-types.js";
import {
  foreignIdBrandNames,
  hostedContextIdTypeSources,
  userClaimIdTypeSources,
} from "../../ir/util/foreign-ids.js";
import {
  isDiscriminatedTphBase,
  isTpcBase,
  isTphBase,
  isTphConcrete,
  tableOwnerName,
} from "../../ir/util/inheritance.js";
import { mergeContexts } from "../../ir/util/merge-contexts.js";
import {
  enumPool,
  valueObjectFieldLookup,
  valueObjectPool,
} from "../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../../ir/util/resolve-datasource.js";
import { hasValueObjectInvariants } from "../../ir/util/value-object-invariants.js";
import { aggregateRouteTypes } from "../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { hatchStub } from "../../util/hatch.js";
import { lowerFirst, plural, snake, upperFirst } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import type { EmitCtx, StyleAdapter } from "../_adapters/index.js";
import { bootRequiredAuthEnv } from "../_auth/boot-required.js";
import { embedSpaInto } from "../_frontend/embedded-spa.js";
import { hasDomainFloorMessages } from "../_i18n/domain-floor.js";
import { javaProjectRef } from "../_imports/java.js";
import { spellMarkers } from "../_imports/symbol.js";
import {
  type RequestComponentOwner,
  requestComponentNamerFor,
} from "../_openapi/request-component-names.js";
import { opUnionResponses, unionMembers } from "../_payload/union-wire.js";
import { savePreconditionProblems } from "../_persistence/save-precondition-sql.js";
import { authoredNames } from "../_symbols/java-names.js";
import { JAVA_RUNTIME, SCHEMA_NAMES } from "../_symbols/plan.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import { generateAngularForContexts } from "../angular/index.js";
import { generateFelizForContexts } from "../feliz/index.js";
import { generateReactForContexts } from "../react/index.js";
import { generateSvelteForContexts } from "../svelte/index.js";
import { generateVueForContexts } from "../vue/index.js";
import { emitJavaApiClients } from "./adapters/api-client.js";
import { emitJavaResourceFiles, javaResourceClassName } from "./adapters/resource-clients.js";
import {
  bypassFilterNames,
  hasStaticRestriction,
  inlineRunBypassesByRetrieval,
  promotedCapabilities,
  restrictionHostFor,
} from "./capability-filter.js";
import { javaProvWireClass } from "./codec-spelling.js";
import {
  renderApiExceptionAdvice,
  renderIfMatchHeaderParser,
  renderJavaController,
  renderNoNulCharConstraint,
  renderStaticSubpathMethodFilter,
} from "./emit/api.js";
import {
  contextsHaveAudit,
  renderAuditRecordEntity,
  renderAuditRecordRepository,
} from "./emit/audit.js";
import {
  contextsServeHistory,
  renderJavaAuditEntry,
  renderJavaAuditFieldChange,
  renderJavaAuditHistorySupport,
} from "./emit/audit-history.js";
import { renderAuthFiles } from "./emit/auth.js";
import { renderJavaBaseReadController } from "./emit/base-read.js";
import { BY_ID_CACHES_CLASS, cachesOnRedis, renderJavaByIdCaches } from "./emit/by-id-cache.js";
import {
  AMQP_CLIENT_VERSION,
  type ChannelConsumerHandler,
  KAFKA_CLIENTS_VERSION,
  LETTUCE_CORE_VERSION,
  renderJavaChannelFiles,
  renderJavaInboxPurgeService,
  renderJavaOutboxDelivery,
  renderJavaOutboxFiles,
  renderJavaStandaloneOutboxFiles,
} from "./emit/channels.js";
import {
  renderAggregateNotFoundException,
  renderAuditableInterface,
  renderDisallowedException,
  renderDomainEventInterface,
  renderDomainException,
  renderFileRefRecord,
  renderForbiddenException,
  renderNotImplementedException,
  renderPagedRecord,
  renderSavePreconditionException,
  renderValueObjectInvariantException,
  renderWireFormatException,
  renderWireNumberStrictness,
} from "./emit/common.js";
import {
  criterionEligible,
  criterionFactoryName,
  renderJavaCriteriaClasses,
} from "./emit/criteria.js";
import { renderJavaDispatcher } from "./emit/dispatch.js";
import { renderJavaDocumentRepositoryImpl } from "./emit/document-store.js";
import { renderJavaDomainServices } from "./emit/domain-service.js";
import { renderDtoFiles, renderReadModelVoResponseDtos } from "./emit/dto.js";
import { renderEmptyJsonBodyFilter } from "./emit/empty-body-filter.js";
import { type OpFragment, renderJavaAbstractBaseEntity, renderJavaEntity } from "./emit/entity.js";
import { renderJavaEnum, renderJavaValueObject } from "./emit/enums-vos.js";
import { renderJavaEventSourcedRepositoryImpl } from "./emit/event-store.js";
import { renderJavaEvent } from "./emit/events.js";
import { renderJavaExternHook } from "./emit/extern.js";
import { renderJavaId, renderJavaIdListConverter } from "./emit/ids.js";
import { renderJavaContextIntegrationTest } from "./emit/integration-tests.js";
import { renderJpaAuditingConfig } from "./emit/jpa-auditing-config.js";
import { renderHttpMetrics } from "./emit/metrics.js";
import { emitJavaMigrations } from "./emit/migrations.js";
import {
  renderCatalogLogger,
  renderLifecycleLogger,
  renderLogbackConfig,
  renderMigrationLoggingCallback,
  renderRequestLoggingFilter,
} from "./emit/observability.js";
import {
  javaContractPkg,
  javaEmptyRequestNames,
  renderJavaEmptyRequestFile,
  renderJavaProblemDetailsFiles,
  renderJavaUnionDocFiles,
} from "./emit/openapi-docs.js";
import {
  renderApplication,
  renderApplicationYml,
  renderDockerfile,
  renderDockerignore,
  renderFilesController,
  renderGradleBuild,
  renderGradleSettings,
  renderHealthController,
  renderJsonFormatMapperConfig,
  renderSpaWebConfig,
  renderTestResetController,
} from "./emit/program.js";
import { renderJavaProjectionReads } from "./emit/projection-reads.js";
import {
  projectionRowClass,
  renderProjectionRowEntity,
  renderProjectionRowRepository,
} from "./emit/projection-state.js";
import {
  contextsHaveProvenance,
  provenancedFieldsOf,
  renderProvenancedCarrier,
  renderProvenanceRecordEntity,
  renderProvenanceRecordRepository,
  renderProvInput,
  renderProvLineage,
  renderProvLineageRecord,
} from "./emit/provenance.js";
import {
  queryProjectionFindsFor,
  renderJavaQueryProjections,
} from "./emit/query-projection-reads.js";
import { renderJavaRealtimeController } from "./emit/realtime.js";
import {
  declaredFinds,
  isPagedAutoAll,
  isPagedFind,
  type JavaRepoCtx,
  renderJavaRepositoryImpl,
  renderJavaRepositoryInterface,
  renderJavaSpringDataRepository,
  renderOffsetLimitPageRequest,
} from "./emit/repository.js";
import {
  renderExecutionContextFilter,
  renderRequestContext,
  renderTracing,
} from "./emit/request-context.js";
import {
  anyTimerUsesCron,
  cronTimers,
  javaTimerJobPath,
  javaTimerSchedulerPath,
  jobRunrConfigPath,
  renderJavaTimerJob,
  renderJavaTimerScheduler,
  renderJobRunrConfig,
} from "./emit/scheduler.js";
import { renderSecurityHeadersFilter } from "./emit/security-headers-filter.js";
import { renderJavaSeedRunner } from "./emit/seed.js";
import { renderJavaService } from "./emit/service.js";
import {
  renderJavaServiceTestsFile,
  renderJavaTestsFile,
  renderJavaVoTestsFile,
} from "./emit/tests.js";
import {
  aggregateReturnUnions,
  renderJavaDomainUnionFiles,
  renderJavaUnionWireFiles,
} from "./emit/unions.js";
import { renderJavaCommandValidators, renderJavaVoValidators } from "./emit/validator.js";
import { referencedValueObjects } from "./emit/wire.js";
import { renderJavaWorkflows } from "./emit/workflow.js";
import { esWorkflowStateClass, renderEsWorkflowFoldClass } from "./emit/workflow-eventsourced.js";
import { renderJavaWorkflowInstanceReads } from "./emit/workflow-instances.js";
import { renderJavaTxSavepoint } from "./emit/workflow-send.js";
import {
  renderWorkflowStateEntity,
  renderWorkflowStateRepository,
  workflowStateClass,
} from "./emit/workflow-state.js";
import {
  emitExplicitHandlers,
  emitExplicitRouteController,
  sentHandlerNames,
  sentRecordResolver,
} from "./explicit-handlers-emit.js";
import { collectMangledNames, mangledEnumNames } from "./java-ident.js";
import { JavaOutputMap } from "./java-output.js";
import {
  authPkg,
  hostPkg,
  type JavaArtifact,
  type JavaArtifactCategory,
  javaPathFor,
  javaPlacer,
  webPkg,
} from "./layout.js";
import { basePackageFor, javaPackageSegment, mainSourcePath } from "./naming.js";
import { API_CLIENT_CLASS as JAVA_API_CLIENT_CLASS } from "./render-expr.js";
import { javaRequestComponentOwners } from "./request-component-owners.js";

// ---------------------------------------------------------------------------
// Java backend entry point — Spring Boot 3 / Spring Data JPA / Postgres.
//
// `generateJavaForContexts(...)` returns a Map of relative paths → file
// contents for one deployable's Gradle project:
//
//   build.gradle.kts, settings.gradle.kts    — Gradle (Kotlin DSL) shell
//   src/main/java/<base>/Application.java    — @SpringBootApplication entry
//   src/main/java/<base>/api/...             — controllers (+ health/ready)
//   src/main/java/<base>/domain/...          — ids, enums, VOs, events,
//                                              aggregates + parts
//   src/main/java/<base>/infrastructure/...  — JPA repositories, persistence
//   src/main/resources/application.yml       — config (datasource via env)
//   src/main/resources/db/migration/         — Flyway-style versioned SQL
//   Dockerfile, .dockerignore                — multi-stage Gradle build
//
// `<base>` is `com.loom.<deployable>` (see naming.ts).  Per-aggregate file
// placement routes through the package-by-feature layout, which owns BOTH
// the package and the path so they can't drift.  See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/java-backend-implementation.md.
// ---------------------------------------------------------------------------

interface SystemArgs {
  deployable: DeployableIR;
  sys: SystemIR;
  /** Forwarded to an embedded frontend bundle. */
  frontendContract?: FrontendContract;
  migrations?: MigrationsIR[];
  styleAdapter?: StyleAdapter;
}

/**
 * System-mode entry: emits a single Gradle project from a pre-filtered
 * list of contexts under the deployable's name (`ns`).
 */
export function generateJavaForContexts(
  contexts: EnrichedBoundedContextIR[],
  ns: string,
  system?: SystemArgs,
  options: { emitTrace?: boolean; sourcemap?: SourceMapRecorder } = {},
): Map<string, string> {
  const out = new JavaOutputMap("generator/java/index", authoredNames(contexts));
  // The source map records each unit's FINAL text, which exists only once the
  // whole project is written (a unit's imports depend on the project's type
  // index), so the recordings run after `finalizeUnits`.
  const recordings: Array<() => void> = [];
  emitProjectFromContexts(
    contexts,
    ns,
    out,
    system,
    !!options.emitTrace,
    options.sourcemap,
    recordings,
  );
  out.finalizeUnits();
  for (const record of recordings) record();
  return out.assertFinal();
}

function emitProjectFromContexts(
  contexts: EnrichedBoundedContextIR[],
  ns: string,
  out: JavaOutputMap,
  system?: SystemArgs,
  emitTrace = false,
  sourcemap?: SourceMapRecorder,
  recordings: Array<() => void> = [],
): void {
  const basePkg = basePackageFor(ns);
  const slug = javaPackageSegment(ns);

  // Where each class lives: one package per hosted context and per served api,
  // beside host / platform / kernel (layout.ts).
  const codePlan = codeLayout({
    deployable: system?.deployable ?? { contextNames: contexts.map((c) => c.name), serves: [] },
    contexts,
    subdomains: system?.sys.subdomains ?? [],
    apis: system?.sys.apis ?? [],
  });
  const placer = javaPlacer(basePkg, codePlan);
  const emitCtx: EmitCtx = system
    ? {
        deployable: system.deployable,
        contexts,
        sys: system.sys,
        migrations: system.migrations,
        emitTrace,
        styleAdapter: system.styleAdapter,
      }
    : ({ deployable: { name: ns } } as EmitCtx);
  // The context whose code is being emitted: what a category with no subject
  // (a workflow service, a criterion) is filed under.
  let currentContext: string | undefined;
  const place = (
    name: string,
    category: JavaArtifactCategory,
    content: string,
    aggregateName?: string,
    origin?: OriginRef,
    construct?: string,
    opFragments?: OpFragment[],
  ): void => {
    const artifact = { name, content, category, aggregateName } as JavaArtifact;
    const path = javaPathFor(artifact, emitCtx, placer, currentContext);
    out.set(path, content);
    if (aggregateName && (category === "service" || category.startsWith("repository"))) {
      out.nameVariables(path, { aggregate: lowerFirst(aggregateName) });
    }
    if (!sourcemap) return;
    recordings.push(() => {
      sourcemap.file(path, out.get(path)!, origin, construct);
      // Statement-granular sub-regions (source-map) — layered onto
      // the whole-file region just recorded above, anchored by exact-text
      // search against this SAME final content.
      for (const frag of opFragments ?? []) {
        const spelling = out.spellingOf(path);
        sourcemap.fragment(
          path,
          spelling.reserved,
          spellMarkers(frag.fragmentText),
          frag.subRegions,
          undefined,
          spelling,
        );
      }
    });
  };
  const pkgFor = (category: JavaArtifactCategory, aggregateName?: string): string =>
    placer.packageFor(category, aggregateName, currentContext);

  const authRequired = !!(system?.deployable.auth?.required && system.sys.user);
  // OIDC turnkey auth (D-AUTH-OIDC): the generated verifier + handshake +
  // Nimbus dep land only when an `auth { oidc }` block targets this
  // (auth: required) deployable.
  const oidc = authRequired && !!system?.sys.auth;
  const javaBootRequired = oidc ? bootRequiredAuthEnv(system?.sys.auth) : [];
  // Resource client classes (objectStore / queue / api) + their Gradle
  // deps — empty when the deployable wires no consumable
  // resources, leaving build.gradle.kts byte-identical.
  const resourceEmission = emitJavaResourceFiles(
    system?.sys,
    new Set(system?.deployable.dataSourceNames ?? []),
    pkgFor("resource-client"),
  );
  for (const [name, content] of resourceEmission.files) {
    place(name, "resource-client", content);
  }
  // Typed in-system api clients (M-T4.8).  Separate from the sourceType-routed
  // resource adapters above on purpose: an api-bound resource has no `storage`,
  // so it never reaches a ResourceAdapter at all.  Undefined — hence no file —
  // when this deployable binds no in-system api.
  if (system) {
    const apiClients = emitJavaApiClients(
      apiResourceBindings(system.deployable, system.sys),
      system.sys,
      pkgFor("resource-client"),
    );
    if (apiClients) place(`${JAVA_API_CLIENT_CLASS}.java`, "resource-client", apiClients);
  }
  // Broker bindings (channels.md; M-T4.4): the redis-bound broadcast
  // channelSources this deployable wires via `channels:`.  A wired-but-foreign
  // channel joins the per-context dispatcher derivation as a stub with its
  // REAL semantics knobs, so a hosted reactor routes off a channel declared in
  // a non-hosted context (mirrors the Hono/Python/.NET orchestrators).  Every
  // broker-carried event type is broker-routed: its dispatcher handlers drop
  // the local @EventListener (design §4 delivery uniformity) and are invoked
  // by the ChannelConsumerService on delivery instead.
  const chPlan = channelPlan(contexts, system);
  const channelBindings = chPlan.bindings;
  const hasChannels = channelBindings.length > 0;
  // Durable broker-bound events (M-T4.4): HOSTED durable events carried by a
  // wired `queue`/`work` (or future `log`) channel — their producer path rides
  // the outbox relay (design §5), never the inline tee.
  // Some consumer claims in the consumer inbox (`src/ir/plan/consumer-inbox.ts`):
  // the deployable runs the inbox purge.
  const consumerDedupes = deployableNeedsInbox(contexts, chPlan);
  // The delivery-id carrier: the relays and the broker consumer set it, every
  // claiming consumer reads it.
  if (chPlan.hasOutbox || consumerDedupes) {
    place("OutboxDelivery.java", "kernel", renderJavaOutboxDelivery(basePkg));
  }
  const durableBrokerEvents = chPlan.durableBrokerEvents;
  const wiredForeignChannels = chPlan.foreignChannels;
  const brokerEvents = new Set(channelBindings.flatMap((b) => b.events));
  // Local outbox tier (channels.md "Event routing"): the outbox events no wired
  // binding carries are recorded by the LoomEventOutbox tee and redelivered
  // in-process by the LocalOutboxRelay — on a broker-wired deployable too.
  // When the broker relay also drains broker-routed rows from the same table,
  // the two relays partition it by event type, so each row has one relay.
  const localDurable: ReadonlySet<string> = new Set(
    [...chPlan.outboxEvents].filter((ev) => !brokerEvents.has(ev)),
  );
  const standaloneOutbox = localDurable.size > 0;
  const partitionedOutbox = standaloneOutbox && durableBrokerEvents.size > 0;
  // Dispatcher handler methods for broker-routed events, collected across the
  // per-context loop below — the ChannelConsumerService's dispatch table.
  const consumerHandlers: ChannelConsumerHandler[] = [];
  // The same, for standalone-durable events → LocalOutboxRelay's dispatch table.
  const localOutboxHandlers: ChannelConsumerHandler[] = [];
  // Fullstack mode (`ui:` on a java deployable): the SPA owns the
  // un-prefixed route space; controllers move under /api (the .NET
  // embedded-SPA shape).
  const hasEmbeddedSpa = !!system?.deployable.uiName;
  // Domain controllers always live under `/api/*` (the shared API base
  // path); `hasEmbeddedSpa` separately drives SPA static-file embedding.
  const routePrefix = API_BASE_PATH;

  // Shared domain types + the package markers that keep the entity files'
  // wildcard imports valid even when a package would otherwise be empty.
  place(
    "DomainException.java",
    "kernel",
    renderDomainException(basePkg, contexts.some(hasDomainFloorMessages)),
  );
  // M-T5.1 — only when a hosted value object declares an invariant (nothing
  // else raises it); a project without one is byte-identical.
  if (contexts.some(hasValueObjectInvariants)) {
    place(
      "ValueObjectInvariantException.java",
      "kernel",
      renderValueObjectInvariantException(basePkg),
    );
  }
  // The wire-format tier (M-T6.48): a malformed money string is a 422 with a
  // pointer, not the 500 a bare `new BigDecimal` produced.
  place("WireFormatException.java", "kernel", renderWireFormatException(basePkg));
  place("ForbiddenException.java", "kernel", renderForbiddenException(basePkg));
  place("DisallowedException.java", "kernel", renderDisallowedException(basePkg));
  place("NotImplementedException.java", "kernel", renderNotImplementedException(basePkg));
  place("AggregateNotFoundException.java", "kernel", renderAggregateNotFoundException(basePkg));
  // A guarded write that matches no row raises it; only an aggregate declaring a
  // save-time precondition carries one.
  if (aggregatesHaveSavePreconditions(contexts.flatMap((c) => c.aggregates))) {
    place("SavePreconditionException.java", "kernel", renderSavePreconditionException(basePkg));
  }
  // F19 — money and datetime cross the wire as STRINGS and were parsed bare in
  // the service, so a malformed one threw past every advice arm as a 500. This
  // carries the guarded parses AND the exception they raise; the advice's own
  // arm renders it as the 422 + errors[] envelope the other backends send.
  place("WireFormatException.java", "kernel", renderWireFormatException(basePkg));
  // F20 — a NUL is a legal JSON string character and an illegal Postgres `text`
  // byte, so without a guard the driver's refusal escapes as a 500. Emitted
  // unconditionally: every project has request DTOs with strings.
  place("NoNulChar.java", "web", renderNoNulCharConstraint(basePkg));
  // F-023 — the `If-Match` optimistic-concurrency precondition parser.  Only a
  // route the `checksVersion` fact marks `if-match` binds the header, so the
  // class is emitted only then (a project without one is byte-identical).
  if (contexts.some((c) => anyRouteReadsIfMatch(c.aggregates))) {
    place("IfMatch.java", "web", renderIfMatchHeaderParser(basePkg));
  }
  place("Paged.java", "kernel", renderPagedRecord(basePkg));
  // File upload/download (M-T1.2): a hosted File field ⇒ emit the shared FileRef
  // record; the bound objectStore ⇒ mount root POST /files / GET /files/{key}
  // over its raw-bytes adapter.  The IR validator guarantees the objectStore
  // binding.  File-free ⇒ nothing here fires (byte-identical).
  if (contexts.some((c) => c.aggregates.some((a) => aggregateHasFileField(a)))) {
    place("FileRef.java", "kernel", renderFileRefRecord(basePkg));
    const wired = new Set(system?.deployable.dataSourceNames ?? []);
    const storeType = new Map((system?.sys.storages ?? []).map((s) => [s.name, s.type] as const));
    const objStore = system?.sys.dataSources.find(
      (r) => wired.has(r.name) && r.kind === "objectStore",
    );
    const st = objStore ? storeType.get(objStore.storageName) : undefined;
    if (objStore && st) {
      place(
        "FilesController.java",
        "web",
        renderFilesController(basePkg, javaResourceClassName(st), objStore.name),
      );
    }
  }
  place("DomainEvent.java", "event", renderDomainEventInterface(basePkg));
  // The `DataIntegrityViolationException` advice carries BOTH integrity arms —
  // 23503 (still referenced → `ReferencedInUse`) and 23505 (unique breach →
  // `UniquenessConflict`) — so it must be emitted when EITHER can fire.  Gating
  // the whole handler on `unique (...)` keys alone is what made a model with a
  // cross-aggregate reference and no unique key answer 500 on a still-referenced
  // delete, against the 409 the other four backends (and this project's own
  // OpenAPI) declare.  A project that can trip neither stays byte-identical.
  const hasUniqueKeys = contexts.some((c) => aggregatesHaveUniqueKeys(c.aggregates));
  const hasReferencedDelete = contexts.some((c) => aggregatesCanTripReferencedDelete(c.aggregates));
  // The optimistic-lock → 409 arm is emitted when some aggregate is `versioned`
  // OR event-sourced: the `versioned` service raises
  // ObjectOptimisticLockingFailureException on a stale write, and an
  // event-sourced append rethrows the SAME exception on a `(stream_id, version)`
  // 23505 collision.  A project with neither stays byte-identical.
  const hasConcurrency = contexts.some((c) => aggregatesNeedConcurrency(c.aggregates));
  // App-wide `httpStatus` overrides for the structural-conflict built-ins
  // (M-T3.4a) — folded across every api by enrichment and stamped identically
  // on every enriched context. The advice is app-global (no per-context tag), so
  // any context's copy is the same map; undefined ⇒ every conflict defaults to
  // 409 (byte-identical output).
  const structuralErrorStatuses = contexts.find(
    (c) => c.structuralErrorStatuses,
  )?.structuralErrorStatuses;
  place(
    "ApiExceptionAdvice.java",
    "web",
    renderApiExceptionAdvice(
      basePkg,
      hasUniqueKeys,
      hasConcurrency,
      structuralErrorStatuses,
      hasReferencedDelete,
      // The 23503 → domain-floor arm's own gate: a write can name a reference row
      // that does not exist.  A reference-free project stays byte-identical.
      contexts.some((c) => aggregatesCanTripDanglingReference(c.aggregates)),
      // M-T6.36: the mangled-identifier → wire-name inverse, unioned over every
      // context this deployable hosts (the advice is app-global).
      [...new Set(contexts.flatMap((c) => collectMangledNames(c)))].sort(),
      // M-T5.1: the value-object-invariant handler rides on a hosted value
      // object declaring an invariant; a project without one is byte-identical.
      contexts.some(hasValueObjectInvariants),
      // M-T1.11 (c): the domain-floor code answer rides on a named aggregate
      // rule the same way.
      contexts.some(hasDomainFloorMessages),
      contexts
        .flatMap((c) => c.aggregates)
        .map((a): readonly [string, string] => [routeSegmentFor(a.name), a.name]),
      contexts.some((c) => anyRouteReadsIfMatch(c.aggregates)),
      aggregateRouteTypes(contexts),
      savePreconditionProblems(contexts),
    ),
  );
  // F18 — a wrong verb on a static sub-path (`DELETE /api/customers/by_email`)
  // is swallowed by the sibling `{id}` route and answered 422 by its converter.
  // The guard runs before handler mapping and answers the honest 405 + `Allow`.
  // Emitted only when the model HAS such a path, so a system with no declared
  // find keeps its file set byte-identical.
  const staticSubpaths = contextStaticSubpathRoutes(contexts);
  if (Object.keys(staticSubpaths).length > 0) {
    place(
      "StaticSubpathMethodFilter.java",
      "web",
      renderStaticSubpathMethodFilter(basePkg, staticSubpaths),
    );
  }
  // Observability catalog — always-on, like dotnet's request log +
  // Hono's pino lines (the obs e2e suites assert this envelope).
  place("StructuredLog.java", "config", renderCatalogLogger(basePkg));
  // The by-id read cache (`src/ir/plan/cache.ts`): one class per deployable.
  const cachedReads = system
    ? contexts.flatMap((c) => cachePlanFor(system.sys, c, system.deployable).cached)
    : [];
  const byIdCaches = system
    ? renderJavaByIdCaches(system.sys, system.deployable, cachedReads, basePkg)
    : null;
  if (byIdCaches) place(`${BY_ID_CACHES_CLASS}.java`, "config", byIdCaches);
  place("LifecycleLogger.java", "config", renderLifecycleLogger(basePkg));
  place("RequestLoggingFilter.java", "config", renderRequestLoggingFilter(basePkg));
  // RS-39 — an empty request body reads as `{}`.
  place("EmptyJsonBodyFilter.java", "config", renderEmptyJsonBodyFilter(basePkg));
  place("SecurityHeadersFilter.java", "config", renderSecurityHeadersFilter(basePkg));
  // Prometheus HTTP metrics — catalog-driven Micrometer meters, served at
  // /metrics (Actuator), recorded from RequestLoggingFilter's request_end seam.
  place("HttpMetrics.java", "config", renderHttpMetrics(basePkg));
  // Numeric request fields are strict (M-T6.48): no silent float→int
  // truncation, no stringified numbers — both MEASURED as accepted before.
  place("WireNumberStrictness.java", "config", renderWireNumberStrictness(basePkg));
  // Ambient execution-context carrier (correlation_id / scope_id / actor_id in
  // MDC) — always-on, the cross-backend RequestContext (docs/architecture/
  // request-context.md).  The principal's actor_id is stamped by UserFilter.
  place("RequestContext.java", "config", renderRequestContext(basePkg));
  place("ExecutionContextFilter.java", "config", renderExecutionContextFilter(basePkg));
  // OpenTelemetry tracing (M-T7.1) — the process-wide OpenTelemetrySdk holder;
  // ExecutionContextFilter opens a SERVER span per request from Tracing.TRACER
  // and threads trace_id/span_id onto MDC.
  place("Tracing.java", "config", renderTracing(basePkg, ns));

  // Provenance runtime (provenance.md) — the shared lineage SDK + the
  // append-only history table.  Emitted only when a context declares a
  // `provenanced` field (gated on the field, not a backend allowlist).  The
  // co-located column + per-write capture + flush are wired per aggregate
  // (entity.ts / render-stmt.ts / repository.ts); the column itself is an
  // ordinary MigrationsIR column.  The lineage records ride a jsonb column, so
  // the Hibernate JSON FormatMapper config is forced on too.
  const hasProvenance = contextsHaveProvenance(contexts);
  if (hasProvenance) {
    place("ProvTarget.java", "kernel", renderProvLineage(basePkg));
    place("ProvInput.java", "kernel", renderProvInput(basePkg));
    place("ProvLineage.java", "kernel", renderProvLineageRecord(basePkg));
    place("ProvWire.java", "kernel", javaProvWireClass(basePkg));
    place("Provenanced.java", "kernel", renderProvenancedCarrier(basePkg));
    place(
      "ProvenanceRecord.java",
      "platform-persistence",
      renderProvenanceRecordEntity(
        basePkg,
        system ? historySchemas(contexts, system.sys, "provenance")[0] : undefined,
      ),
    );
    place(
      "ProvenanceRecordRepository.java",
      "platform-persistence",
      renderProvenanceRecordRepository(basePkg),
    );
    place(
      `${JAVA_RUNTIME.jsonFormatMapperConfig}.java`,
      "wiring",
      renderJsonFormatMapperConfig(basePkg),
    );
  }

  // Per-operation audit runtime (audit-and-logging.md) — the append-only
  // `audit_records` JPA entity + its Spring Data port.  Emitted only when a
  // served context declares an `audited` public operation (gated on the op,
  // not a backend allowlist).  The per-op capture + the AuditRecord persist
  // are wired by service.ts; the late DDL lands in the migrations block below.
  // The actor / before / after blobs ride jsonb columns, so the Hibernate JSON
  // FormatMapper config is forced on too (idempotent with provenance).
  const hasAudit = contextsHaveAudit(contexts);
  // Entity history (docs/audit.md §3) — the READ side of that trail.  Driven by
  // the enrichment-derived `historyFind` (which sits BESIDE `finds`, carrying
  // the inherited `requires` gate + `ignoring` stance) rather than by
  // re-deriving "is this audited" here, so the endpoint's authorization cannot
  // drift from the aggregate's list read.
  const servesHistory = contextsServeHistory(contexts);
  if (hasAudit) {
    place(
      "AuditRecord.java",
      "platform-persistence",
      renderAuditRecordEntity(
        basePkg,
        servesHistory,
        system ? historySchemas(contexts, system.sys, "audit")[0] : undefined,
      ),
    );
    place(
      "AuditRecordRepository.java",
      "platform-persistence",
      renderAuditRecordRepository(basePkg, servesHistory),
    );
    if (!hasProvenance) {
      place(
        `${JAVA_RUNTIME.jsonFormatMapperConfig}.java`,
        "wiring",
        renderJsonFormatMapperConfig(basePkg),
      );
    }
  }
  // The shared history wire records + read-time helpers.  Shape-only: no
  // aggregate knowledge, so one copy serves every audited aggregate.
  if (servesHistory) {
    place("AuditFieldChange.java", "web", renderJavaAuditFieldChange(basePkg));
    place("AuditEntry.java", "web", renderJavaAuditEntry(basePkg));
    place("AuditHistory.java", "web", renderJavaAuditHistorySupport(basePkg));
  }

  // Lifecycle-stamp auditing (capability-stamp-dedup-simulation.md §5): any
  // aggregate carrying `contextStamps` (`with auditable` / a context `stamp`)
  // is auditable — its stamp fields are filled at persist time by the Spring
  // Data AuditingEntityListener, so once per app we emit the pure `Auditable`
  // marker interface (§5a) and the `JpaAuditingConfig` (§5d: @EnableJpaAuditing
  // + an AuditorAware<UUID> over the request-scoped principal for the
  // @CreatedBy / @LastModifiedBy fields).  The auditor provider is wired only
  // when a stamp references currentUser AND the deployable is authed (else
  // CurrentUserAccessor doesn't exist); a purely `now()`-stamped system still
  // gets @EnableJpaAuditing so @CreatedDate / @LastModifiedDate fire.
  const auditableAggregates = contexts.flatMap((c) =>
    c.aggregates.filter((a) => (a.contextStamps ?? []).length > 0),
  );
  const hasAuditable = auditableAggregates.length > 0;
  if (hasAuditable) {
    place("Auditable.java", "kernel", renderAuditableInterface(basePkg));
    const stampsUsePrincipal = auditableAggregates.some((a) =>
      (a.contextStamps ?? []).some((r) => r.assignments.some((x) => exprUsesCurrentUser(x.value))),
    );
    place(
      "JpaAuditingConfig.java",
      "wiring",
      renderJpaAuditingConfig(
        basePkg,
        system?.sys.user?.fields ?? [],
        stampsUsePrincipal && authRequired,
      ),
    );
  }

  // The seeded contexts' ApplicationRunner classes, collected as they are
  // emitted and handed to the reset controller so it can re-apply seed data.
  //
  // The FULLY-QUALIFIED name is captured here rather than rebuilt in the
  // renderer: the package comes from `pkgFor(...)`, which the directory
  // layout decides, so a hand-built `<basePkg>.infra…` would compile for a
  // system with no seeds — there is no import to be wrong — and fail the
  // moment one has them.
  const seedRunnerClasses: Array<{ fqn: string; cls: string }> = [];
  // Request-component names, resolved ONCE over the whole deployable (F-026).
  // springdoc names a schema after the short CLASS name, so two request records
  // in different packages that share one short name collapse onto a single
  // published component -- exactly the collision .NET already qualifies via
  // `CustomSchemaIds`.  The owner list comes from the one shared derivation the
  // OpenAPI-contract builder also uses, so the records and the `RequiredSet`
  // patch table keyed by their names cannot disagree.
  const reqNameFor = requestComponentNamerFor(javaRequestComponentOwners(contexts));
  for (const ctx of contexts) {
    currentContext = ctx.name;
    // This context's Postgres schema — the workflow saga tables (JPA `@Table`
    // + native-SQL ES stream) land here to match the migration DDL.
    const ctxSchema = system?.sys ? resolveContextSchema(ctx, system.sys) : undefined;
    // Ids — an abstract TPC base keeps no identity (each concrete owns a
    // typed id); a TPH base owns the shared single-table key.
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract && !isTphBase(agg, ctx.aggregates)) continue;
      // Ids carry no origin of their own — attribute to the owning aggregate.
      const idConstruct = `${ctx.name}.${agg.name}`;
      place(
        `${agg.name}Id.java`,
        "id",
        renderJavaId(agg.name, pkgFor("id", agg.name)),
        agg.name,
        agg.origin,
        idConstruct,
      );
      for (const part of agg.parts) {
        place(
          `${part.name}Id.java`,
          "id",
          renderJavaId(part.name, pkgFor("id", part.name)),
          part.name,
          agg.origin,
          idConstruct,
        );
      }
      // `shape: embedded` reference collections fold into a jsonb id-array
      // column, mapped via a per-target `AttributeConverter` (domain.ids) so
      // the FormatMapper serialises the bare id `value`s.  Emitted once per
      // distinct target id type across the project (identical content dedups
      // in `out`).
      const aggShape = effectiveSavingShape(
        agg,
        system?.sys ? resolveDataSourceConfig(agg, ctx, system.sys) : undefined,
      );
      if (aggShape === "embedded" && agg.persistedAs !== "eventLog") {
        for (const assoc of (agg as EnrichedAggregateIR).associations ?? []) {
          place(
            `${assoc.targetAgg}IdJsonListConverter.java`,
            "id",
            renderJavaIdListConverter(assoc.targetAgg, pkgFor("id", assoc.targetAgg)),
            assoc.targetAgg,
            agg.origin,
            idConstruct,
          );
        }
      }
    }
    for (const e of ctx.enums) {
      // EnumIR carries no origin — never recorded.
      place(`${e.name}.java`, "enum", renderJavaEnum(e, pkgFor("enum", e.name)), e.name);
    }
    for (const vo of ctx.valueObjects) {
      place(
        `${vo.name}.java`,
        "valueobject",
        renderJavaValueObject(
          vo,
          basePkg,
          pkgFor("valueobject", vo.name),
          mangledEnumNames(enumPool(ctx)),
        ),
        vo.name,
        vo.origin,
        `${ctx.name}.${vo.name}`,
      );
    }
    for (const ev of ctx.events) {
      place(
        `${ev.name}.java`,
        "event",
        renderJavaEvent(ev, basePkg, pkgFor("event", ev.name)),
        ev.name,
        ev.origin,
        `${ctx.name}.${ev.name}`,
      );
    }
    for (const agg of ctx.aggregates) {
      emitAggregate(
        agg,
        ctx,
        basePkg,
        place,
        pkgFor,
        emitTrace,
        system?.sys,
        authRequired,
        routePrefix,
        sourcemap,
        reqNameFor,
        contexts,
        cachedReads.find((r) => r.context === ctx.name && r.aggregate === agg.name),
      );
    }
    // Value-object / domain-service unit tests (test-placement.md) —
    // JUnit classes colocated in each subject's test package; emitted only when
    // the subject declares a `test`.
    for (const vo of ctx.valueObjects) {
      const voTests = renderJavaVoTestsFile(
        vo,
        ctx,
        basePkg,
        pkgFor("test-class", vo.name),
        system?.sys?.user ? testPrincipalShape(system.sys) : undefined,
      );
      if (voTests)
        place(
          `${vo.name}Tests.java`,
          "test-class",
          voTests,
          vo.name,
          vo.origin,
          `${ctx.name}.${vo.name}`,
        );
    }
    for (const svc of ctx.domainServices) {
      const svcTests = renderJavaServiceTestsFile(
        svc,
        ctx,
        basePkg,
        pkgFor("test-class", svc.name),
        system?.sys?.user ? testPrincipalShape(system.sys) : undefined,
      );
      if (svcTests)
        place(
          `${svc.name}Tests.java`,
          "test-class",
          svcTests,
          svc.name,
          undefined,
          `${ctx.name}.${svc.name}`,
        );
    }
    // Context INTEGRATION test (test-placement.md) — a @SpringBootTest
    // that autowires the JPA repositories, applies the Flyway migrations on boot
    // (TEST_DATABASE_URL → spring.datasource.*), and persists→reads cross-aggregate.
    // Placed at the base package so component scan finds the @SpringBootApplication.
    const integrationTest = renderJavaContextIntegrationTest(
      ctx,
      basePkg,
      (a) => pkgFor("entity", a),
      (a) => pkgFor("repository-interface", a),
      // The auth layer (`auth/CurrentUserAccessor`) ships under this condition.
      authRequired && system?.sys?.user ? testPrincipalShape(system.sys) : undefined,
    );
    if (integrationTest) {
      out.set(integrationTest.path, integrationTest.content);
    }
    // Workflows + views — per-context controllers under /workflows and
    // query-projection reads, services in the shared application packages.
    //
    // VO → application-package map: a `<Vo>Request` record is emitted into
    // the service package of every aggregate that references the VO (see
    // `emitAggregate` → `renderDtoFiles`).  A VO-typed workflow param needs
    // that record imported, so map each referenced VO to one such package
    // (any works — the record content is identical across aggregates).
    const voRequestPkg = new Map<string, string>();
    for (const agg of ctx.aggregates) {
      const voNames = new Set<string>();
      referencedValueObjects(
        createInputFields(agg).map((f) => f.type),
        voNames,
      );
      for (const op of agg.operations) {
        referencedValueObjects(
          op.params.map((p) => p.type),
          voNames,
        );
      }
      for (const vo of voNames) {
        if (!voRequestPkg.has(vo)) voRequestPkg.set(vo, pkgFor("request-dto", agg.name));
      }
    }
    // Only collected when a recorder is actually threaded in — a
    // no-sourcemap run pays no per-statement bookkeeping cost.
    // the merged `<Ctx>Workflows.java` service pools every command
    // workflow's method, so it never gets a whole-file region — only these
    // fragment-only statement regions, attached below via `place`'s
    // `opFragments` (already forwarded for aggregates).
    const workflowOpFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
    const workflowFiles = renderJavaWorkflows(
      ctx,
      {
        basePkg,
        pkg: pkgFor("workflow-service"),
        controllerPkg: pkgFor("controller"),
        statePkg: pkgFor("infra-persistence"),
        stateRepoPkg: pkgFor("spring-data-repository"),
        routePrefix,
        resourceClasses: resourceEmission.classes,
        // Derived from the SAME binding query the client emitter uses, so the
        // import and the emitted file cannot disagree.
        usesRemoteApiOp: system
          ? apiResourceBindings(system.deployable, system.sys).length > 0
          : false,
        resourcesPkg: pkgFor("resource-client"),
        entityPkgOf: (a) => pkgFor("entity", a),
        repoPkgOf: (a) => pkgFor("repository-interface", a),
        domainServicePkg: pkgFor("domain-service"),
        voRequestPkgOf: (vo) => voRequestPkg.get(vo) ?? null,
        sentRecord: sentRecordResolver(contexts),
      },
      authRequired,
      system?.sys,
      workflowOpFragments,
      reqNameFor,
    );
    if (workflowFiles) {
      // Per-workflow Request DTOs are individually attributable; the combined
      // per-context `<Ctx>Workflows` service and `<Ctx>WorkflowsController`
      // merge every command workflow's method/route, so those stay unmapped
      // rather than pinned to one workflow's origin.
      const wfRequestOrigin = new Map<string, WorkflowIR>(
        ctx.workflows
          .filter((wf) => workflowEmitsCommandRoute(wf) && wf.params.length > 0)
          .map((wf) => [`${upperFirst(wf.name)}Request.java`, wf]),
      );
      const workflowServiceFileName = `${ctx.name}Workflows.java`;
      for (const [name, f] of workflowFiles) {
        const wf = wfRequestOrigin.get(name);
        place(
          name,
          f.category === "controller" ? "controller" : "workflow-service",
          f.content,
          undefined,
          wf?.origin,
          wf ? `${ctx.name}.${wf.name}` : undefined,
          name === workflowServiceFileName ? workflowOpFragments : undefined,
        );
      }
    }
    // Explicit application-layer handlers (unfoldable-api-derivation.md, A2):
    // `commandHandler` / `queryHandler` context members → plain `@Service`
    // beans in the shared application package.  A no-op for a context with none.
    for (const f of emitExplicitHandlers(
      ctx,
      basePkg,
      pkgFor("workflow-service"),
      (a) => pkgFor("entity", a),
      (a) => pkgFor("repository-interface", a),
      { classes: resourceEmission.classes, pkg: pkgFor("resource-client") },
      pkgFor("domain-service"),
      (a) => pkgFor("service", a),
      (a) => pkgFor("response-dto", a),
      system ? { deployable: system.deployable, sys: system.sys } : undefined,
      sentHandlerNames(contexts),
      authRequired ? (system?.sys.user?.fields ?? []).map((f) => f.name) : undefined,
    )) {
      place(f.name, "workflow-service", f.content);
      // A handler a send reaches that answers an expected failure rolls back
      // through the savepoint helper.
      if (f.content.includes("TxSavepoint.")) {
        place("TxSavepoint.java", "config", renderJavaTxSavepoint(basePkg));
      }
    }
    // Saga-state persistence (workflow-debt-backend-parity.md, Java saga slice
    // 1): a correlation-bearing workflow gets a JPA `@Entity` bound to the
    // Flyway-owned saga table + a Spring Data repository over it — the
    // foundation the in-process dispatcher and instance reads build on.
    // A state row's reference collection (`refs: Order id[]`) is one jsonb
    // id-array column mapped through the same per-target converter as a
    // `shape: embedded` aggregate's (identical content dedups in `out`).
    const placeStateRefConverters = (
      fields: readonly FieldIR[],
      origin: OriginRef | undefined,
      construct: string,
    ): void => {
      for (const f of fields) {
        if (!isRefCollectionType(f.type)) continue;
        place(
          `${f.type.element.targetName}IdJsonListConverter.java`,
          "id",
          renderJavaIdListConverter(
            f.type.element.targetName,
            pkgFor("id", f.type.element.targetName),
          ),
          f.type.element.targetName,
          origin,
          construct,
        );
      }
    };
    // An `eventSourced` workflow persists as an append-only `<wf>_events`
    // stream (the saga analogue of a `persistedAs: eventLog` aggregate), not a
    // mutable JPA state row — it gets the in-memory fold class below instead,
    // in the dispatcher's package so the handler body reaches its
    // package-private state fields (workflow-and-applier.md A2-S5b).
    for (const wf of stateRowWorkflows(ctx.workflows)) {
      const wfConstruct = `${ctx.name}.${wf.name}`;
      place(
        `${workflowStateClass(wf)}.java`,
        "infra-persistence",
        renderWorkflowStateEntity(wf, ctx, basePkg, pkgFor("infra-persistence"), ctxSchema),
        undefined,
        wf.origin,
        wfConstruct,
      );
      placeStateRefConverters(wf.stateFields ?? [], wf.origin, wfConstruct);
      place(
        `${workflowStateClass(wf)}Repository.java`,
        "spring-data-repository",
        renderWorkflowStateRepository(
          wf,
          pkgFor("spring-data-repository"),
          pkgFor("infra-persistence"),
        ),
        undefined,
        wf.origin,
        wfConstruct,
      );
    }
    for (const wf of eventSourcedWorkflows(ctx.workflows)) {
      place(
        `${esWorkflowStateClass(wf)}.java`,
        "workflow-service",
        renderEsWorkflowFoldClass(wf, ctx, basePkg, pkgFor("workflow-service")),
        undefined,
        wf.origin,
        `${ctx.name}.${wf.name}`,
      );
    }
    // Projection read-model persistence (projection.md): each projection gets a
    // `<Proj>Row` JPA @Entity bound to the Flyway-owned read-model table + a
    // Spring Data repository over it — the foundation the dispatcher fold and
    // the read routes build on (the saga-state analogue with the command side
    // removed).  Placed in the same packages as the saga state.
    for (const proj of ctx.projections.filter(isMaterializedProjection)) {
      const projConstruct = `${ctx.name}.${proj.name}`;
      place(
        `${projectionRowClass(proj)}.java`,
        "infra-persistence",
        renderProjectionRowEntity(proj, ctx, basePkg, pkgFor("infra-persistence"), ctxSchema),
        undefined,
        proj.origin,
        projConstruct,
      );
      placeStateRefConverters(proj.stateFields, proj.origin, projConstruct);
      place(
        `${projectionRowClass(proj)}Repository.java`,
        "spring-data-repository",
        renderProjectionRowRepository(
          proj,
          pkgFor("spring-data-repository"),
          pkgFor("infra-persistence"),
        ),
        undefined,
        proj.origin,
        projConstruct,
      );
    }
    // In-process saga dispatcher (workflow-debt-backend-parity.md): a
    // @Component whose @EventListener handlers react to
    // channel-carried events — load-or-allocate / route-or-drop the saga row,
    // run the handler body, re-publish so choreography chains re-enter.
    // Only collected when a recorder is actually threaded in — a
    // no-sourcemap run pays no per-statement bookkeeping cost.
    // `<Ctx>EventListener.java` pools every reactor / event-create handler, so
    // it never gets a whole-file region (origin/construct stay undefined on
    // the `place()` call below) — only these fragment-only statement
    // regions, mirroring the workflow-service `place` above.
    const dispatcherOpFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
    const dispatcher = renderJavaDispatcher(
      ctx,
      {
        basePkg,
        pkg: pkgFor("workflow-service"),
        domainServicePkg: pkgFor("domain-service"),
        entityPkgOf: (a) => pkgFor("entity", a),
        repoPkgOf: (a) => pkgFor("repository-interface", a),
        statePkg: pkgFor("infra-persistence"),
        stateRepoPkg: pkgFor("spring-data-repository"),
        contextSchema: ctxSchema,
        extraChannels: hasChannels ? wiredForeignChannels : undefined,
        brokerEvents: hasChannels ? brokerEvents : undefined,
        deployableDurable: chPlan.receivesDurable,
        sys: system?.sys,
        localDurableEvents: standaloneOutbox ? localDurable : undefined,
        resources: { classes: resourceEmission.classes, pkg: pkgFor("resource-client") },
        sentRecord: sentRecordResolver(contexts),
      },
      dispatcherOpFragments,
    );
    if (dispatcher) {
      place(
        dispatcher.name,
        "workflow-service",
        dispatcher.content,
        undefined,
        undefined,
        undefined,
        dispatcherOpFragments,
      );
      consumerHandlers.push(
        ...dispatcher.handlers
          .filter((h) => brokerEvents.has(h.event))
          .map((h) => ({
            dispatcherClass: `${ctx.name}EventListener`,
            dispatcherPkg: pkgFor("workflow-service"),
            method: h.method,
            event: h.event,
          })),
      );
      if (standaloneOutbox) {
        localOutboxHandlers.push(
          ...dispatcher.handlers
            .filter((h) => localDurable.has(h.event))
            .map((h) => ({
              dispatcherClass: `${ctx.name}EventListener`,
              dispatcherPkg: pkgFor("workflow-service"),
              method: h.method,
              event: h.event,
            })),
        );
      }
    }
    // Read-only instance endpoints (workflow-debt-backend-parity.md): every
    // observable (correlation-bearing) saga gets
    // GET /workflows/<wf>/instances[/{id}] over its persisted state row.
    const instanceReads = renderJavaWorkflowInstanceReads(ctx, {
      basePkg,
      pkg: pkgFor("workflow-service"),
      controllerPkg: pkgFor("controller"),
      routePrefix,
      stateRepoPkg: pkgFor("spring-data-repository"),
      contextSchema: ctxSchema,
    });
    if (instanceReads) {
      // Per-workflow InstanceResponse DTOs are individually attributable;
      // the combined `<Ctx>WorkflowInstancesController` merges every
      // observable saga's routes, so it stays unmapped.
      const instanceResponseOrigin = new Map<string, WorkflowIR>(
        observableWorkflows(ctx.workflows).map((wf) => [
          `${SCHEMA_NAMES.instanceResponse(wf.name)}.java`,
          wf,
        ]),
      );
      for (const [name, f] of instanceReads) {
        const wf = instanceResponseOrigin.get(name);
        place(
          name,
          f.category,
          f.content,
          undefined,
          wf?.origin,
          wf ? `${ctx.name}.${wf.name}` : undefined,
        );
      }
    }
    // Read-only projection endpoints (projection.md): every projection gets
    // GET /projections/<snake>[/{key}] over its persisted read-model row.  The
    // read-side analogue of the workflow instance reads above.
    const projectionReads = renderJavaProjectionReads(ctx, {
      basePkg,
      pkg: pkgFor("workflow-service"),
      controllerPkg: pkgFor("controller"),
      routePrefix,
      rowRepoPkg: pkgFor("spring-data-repository"),
      rowPkg: pkgFor("infra-persistence"),
    });
    if (projectionReads) {
      // Per-projection Response DTOs are individually attributable; the combined
      // `<Ctx>ProjectionsController` merges every projection's routes, so it
      // stays unmapped.
      const projResponseOrigin = new Map<string, ProjectionIR>(
        ctx.projections.map((p) => [`${upperFirst(p.name)}Response.java`, p]),
      );
      for (const [name, f] of projectionReads) {
        const p = projResponseOrigin.get(name);
        place(
          name,
          f.category,
          f.content,
          undefined,
          p?.origin,
          p ? `${ctx.name}.${p.name}` : undefined,
        );
      }
    }
    // `<Vo>Response` records for value objects surfaced on a workflow-instance
    // or projection read-model wire shape — co-located in `application.workflows`
    // with the InstanceResponse / ProjectionResponse DTOs that reference them
    // (and wildcard-imported by their controllers).  Placed with the
    // `workflow-service` category so the file path matches that package.
    for (const dto of renderReadModelVoResponseDtos(ctx, pkgFor("workflow-service"), basePkg)) {
      place(dto.name, "workflow-service", dto.content);
    }
    // Query-time projections (read-path-architecture.md rev.13): a live read
    // (source find + join bulk-loads + select) with no folded read-model table —
    // its own `<Ctx>QueryProjections` service + `GET /projections/<slug>`
    // controller, sibling of the folded ProjectionsController above.
    const queryProjectionFiles = renderJavaQueryProjections(ctx, {
      basePkg,
      pkg: pkgFor("view-service"),
      controllerPkg: pkgFor("controller"),
      routePrefix,
      enumPkgOf: (n) => pkgFor("enum", n),
      entityPkgOf: (a) => pkgFor("entity", a),
      repoPkgOf: (a) => pkgFor("repository-interface", a),
      stateRepoPkg: pkgFor("spring-data-repository"),
      // M-T4.2 — a `shape: document` source's `(id, data, version)` table, the
      // one thing an aggregation over it CAN name: there is no JPA entity, so
      // the query runs native.  Mirrors the document repository's own table
      // resolution (`renderJavaDocumentRepositoryImpl`).
      documentTableOf: (aggName, home) => {
        const a = home.aggregates.find((x) => x.name === aggName);
        if (!a) return undefined;
        const cfg = system?.sys ? resolveDataSourceConfig(a, home, system.sys) : undefined;
        if (effectiveSavingShape(a, cfg) !== "document" || a.persistedAs === "eventLog") {
          return undefined;
        }
        const bare = aggregateTableName(a, ctx.aggregates);
        return cfg?.schema ? `${cfg.schema}.${bare}` : bare;
      },
      contexts,
    });
    if (queryProjectionFiles) {
      const qpRowOrigin = new Map<string, ProjectionIR>(
        ctx.projections
          .filter(isQueryTimeProjection)
          .map((p) => [`${upperFirst(p.name)}Row.java`, p]),
      );
      for (const [name, f] of queryProjectionFiles) {
        const p = qpRowOrigin.get(name);
        place(
          name,
          f.category,
          f.content,
          undefined,
          p?.origin,
          p ? `${ctx.name}.${p.name}` : undefined,
        );
      }
    }
    // Reified criteria → Specification<T> factories (java consumes the
    // CriterionIR directly — the proposal's headline differentiator).
    const voLookupCtx = valueObjectFieldLookup(ctx);
    for (const file of renderJavaCriteriaClasses(
      ctx,
      voLookupCtx,
      pkgFor("criteria"),
      basePkg,
      (a) => pkgFor("entity", a),
    )) {
      place(file.name, "criteria", file.content);
    }
    // Stateless pure-calculator domain services → a `public final class`
    // of `public static` methods in `<base>.domain.services` (the
    // `<Agg>Criteria` envelope); `or`-union returns reuse the shipped
    // exception-less sealed-union machinery.
    for (const file of renderJavaDomainServices(
      ctx,
      pkgFor("domain-service"),
      basePkg,
      (a) => pkgFor("entity", a),
      (a) => pkgFor("repository-interface", a),
    )) {
      place(file.name, "domain-service", file.content);
    }
    // Offset/limit Pageable behind the call-site `page:` on `Repo.run`.
    if ((ctx.retrievals ?? []).length > 0) {
      place(
        "OffsetLimitPageRequest.java",
        "platform-persistence",
        renderOffsetLimitPageRequest(pkgFor("platform-persistence")),
      );
    }
    // `shape: embedded` anywhere → the field-visibility Hibernate JSON
    // FormatMapper (once per project; the second place() is a no-op).
    if (
      ctx.aggregates.some(
        (a) =>
          effectiveSavingShape(
            a,
            system?.sys ? resolveDataSourceConfig(a, ctx, system.sys) : undefined,
          ) === "embedded" && a.persistedAs !== "eventLog",
      )
    ) {
      place(
        `${JAVA_RUNTIME.jsonFormatMapperConfig}.java`,
        "wiring",
        renderJsonFormatMapperConfig(basePkg),
      );
    }
    // First-boot seed datasets → an ApplicationRunner per seeded context.
    const seedRunner = renderJavaSeedRunner(ctx, {
      basePkg,
      pkg: pkgFor("infra-persistence"),
      entityPkgOf: (a) => pkgFor("entity", a),
      repoPkgOf: (a) => pkgFor("repository-interface", a),
      schemaOf: (a) => {
        const agg = ctx.aggregates.find((x) => x.name === a);
        return agg && system?.sys
          ? resolveDataSourceConfig(agg, ctx, system.sys)?.schema
          : undefined;
      },
    });
    if (seedRunner) {
      place(`${ctx.name}SeedRunner.java`, "infra-persistence", seedRunner);
      seedRunnerClasses.push({
        fqn: `${pkgFor("infra-persistence")}.${ctx.name}SeedRunner`,
        cls: `${ctx.name}SeedRunner`,
      });
    }
  }

  currentContext = undefined;

  // Standalone (no-broker) transactional-outbox tier
  // (docs/channels.md): a durable channel with no
  // `channelSource` gets the _outbox entity/repo + the LoomEventOutbox tee
  // (records durable events in the tx) + the LocalOutboxRelay (redelivers to the
  // dropped-@EventListener reactors post-commit).  OutboxDelivery is already
  // emitted above (hostedDurable > 0).  Broker-wired projects take the broker
  // path below instead; channel-less projects emit none of this.
  if (standaloneOutbox) {
    // The shared _outbox entity + repository, unless the broker path
    // below emits them (partitioned, with the per-type claim queries).
    if (!partitionedOutbox) {
      for (const f of renderJavaOutboxFiles({
        configPkg: pkgFor("config"),
        entityPkg: pkgFor("platform-persistence"),
        basePkg,
        repoPkg: pkgFor("platform-persistence"),
      })) {
        // The broker relay (OutboxRelayService) is replaced by LocalOutboxRelay.
        if (f.name === "OutboxRelayService.java") continue;
        place(f.name, f.category, f.content);
      }
    }
    for (const f of renderJavaStandaloneOutboxFiles(basePkg, {
      durableEvents: [...localDurable],
      handlers: localOutboxHandlers,
      configPkg: pkgFor("config"),
      entityPkg: pkgFor("platform-persistence"),
      repoPkg: pkgFor("platform-persistence"),
      carriesOrigin: authRequired,
      partitioned: partitionedOutbox,
    })) {
      place(f.name, f.category, f.content);
    }
  }

  // Broker transport (M-T4.4) — channel-less projects stay
  // byte-identical.  Foreign vocabulary first (Hono/Python/.NET parity): a
  // consumed foreign event's record class + the id brands it (and correlating
  // workflow state) reference join the deployable's domain packages.
  // Foreign consumed events — channel vocabulary, so genuinely channel-gated.
  const foreignConsumedEvents =
    hasChannels && system
      ? resolveForeignEvents(
          consumerHandlers.map((h) => h.event),
          new Set(contexts.flatMap((c) => c.events).map((e) => e.name)),
          system.sys,
        )
      : [];
  // The value objects / enums those foreign events — or the hosted contexts'
  // own declarations (D15: a sibling-context enum / VO) — reach: the event
  // record / entity names them, so the deployable must declare them (eval
  // item 11).  NOT channel-gated: the hosted half reaches a sibling type in a
  // channel-less project, exactly as the foreign id brands below do.
  const foreignValues = system
    ? foreignValueTypes(foreignValueTypeSeeds(foreignConsumedEvents, contexts), system.sys, {
        valueObjects: contexts.flatMap((c) => c.valueObjects),
        enums: contexts.flatMap((c) => c.enums),
      })
    : NO_FOREIGN_VALUE_TYPES;

  // Foreign id brands are NOT channel vocabulary, and gating them on
  // `hasChannels` was a latent bug: a workflow starter param naming an
  // aggregate this deployable does not host (`create(orderId: Order id)`)
  // emitted `new OrderId(...)` with no `OrderId.java` anywhere, in any
  // channel-less java project.  Valid model, emitter reports success, javac
  // says "cannot find symbol".  The SOURCES are all here; the gate is what
  // decides which of them get an id class.
  if (system) {
    const hostedIdNames = new Set(
      contexts.flatMap((c) =>
        c.aggregates.flatMap((a) => [a.name, ...a.parts.map((pt) => pt.name)]),
      ),
    );
    const foreignIdNames = foreignIdBrandNames(hostedIdNames, [
      ...foreignConsumedEvents.flatMap((e) => e.fields.map((f) => f.type)),
      ...valueObjectFieldTypes(foreignValues.valueObjects),
      ...hostedContextIdTypeSources(contexts),
      ...userClaimIdTypeSources(system.sys.user),
    ]);
    for (const name of foreignIdNames) {
      place(`${name}Id.java`, "id", renderJavaId(name, pkgFor("id", name)), name);
    }
  }

  for (const e of foreignValues.enums) {
    place(`${e.name}.java`, "enum", renderJavaEnum(e, pkgFor("enum", e.name)), e.name);
  }
  for (const vo of foreignValues.valueObjects) {
    place(
      `${vo.name}.java`,
      "valueobject",
      renderJavaValueObject(
        vo,
        basePkg,
        pkgFor("valueobject", vo.name),
        mangledEnumNames([...foreignValues.enums, ...contexts.flatMap((c) => enumPool(c))]),
      ),
      vo.name,
    );
  }
  // A foreign VO's compact constructor throws the invariant exception the
  // hosted-VO gate above only emits for a HOSTED invariant.
  if (
    !contexts.some(hasValueObjectInvariants) &&
    foreignValues.valueObjects.some((v) => v.invariants.length > 0)
  ) {
    place(
      "ValueObjectInvariantException.java",
      "kernel",
      renderValueObjectInvariantException(basePkg),
    );
  }

  if (hasChannels && system) {
    for (const ev of foreignConsumedEvents) {
      place(
        `${ev.name}.java`,
        "event",
        renderJavaEvent(ev, basePkg, pkgFor("event", ev.name)),
        ev.name,
      );
    }
    const carriedEvents = [...contexts.flatMap((c) => c.events), ...foreignConsumedEvents];
    for (const [name, content] of renderJavaChannelFiles(
      basePkg,
      channelBindings,
      carriedEvents,
      consumerHandlers,
      {
        durableBroker: durableBrokerEvents.size > 0,
        parksEventId: durableBrokerEvents.size > 0 || consumerDedupes,
        outboxEntityPkg: pkgFor("platform-persistence"),
        outboxRepoPkg: pkgFor("platform-persistence"),
        valueObjects: [
          ...contexts.flatMap((c) => valueObjectPool(c)),
          ...foreignValues.valueObjects,
        ],
        carriesOrigin: authRequired,
      },
    )) {
      place(name, "config", content);
    }
    // Transactional-outbox tier (design §5): the JPA entity
    // over the MigrationsIR-owned _outbox + its repository + the
    // polling relay that publishes drained rows to the broker.  Only where
    // HOSTED durable events ride a broker-bound channel.
    if (durableBrokerEvents.size > 0) {
      for (const f of renderJavaOutboxFiles({
        configPkg: pkgFor("config"),
        entityPkg: pkgFor("platform-persistence"),
        repoPkg: pkgFor("platform-persistence"),
        carriesOrigin: authRequired,
        basePkg,
        partitioned: partitionedOutbox,
      })) {
        place(f.name, f.category, f.content);
      }
    }
  }

  // The consumer inbox's purge, wherever the deployable carries the inbox.
  if (consumerDedupes) {
    place("InboxPurgeService.java", "config", renderJavaInboxPurgeService(pkgFor("config")));
  }

  // Explicit transport bindings (unfoldable-api-derivation.md, A2): one
  // `@RestController` per served api, dispatching each `route <M> "<path>" ->
  // <Ctx>.<Handler>` to its handler bean.  Routes to non-hosted contexts are
  // skipped.  Only reachable in system mode (an api + its routes live on the
  // system, not a bare context).
  if (system) {
    for (const apiName of system.deployable.serves) {
      const api = system.sys.apis.find((a) => a.name === apiName);
      if (!api) continue;
      const controller = emitExplicitRouteController(
        api,
        api.routes,
        contexts,
        basePkg,
        (c) => placer.packageFor("workflow-service", undefined, c),
        (a) => pkgFor("response-dto", a),
      );
      if (controller) place(controller.name, "route-controller", controller.content, api.name);
    }
  }

  // Auth surface — only when the deployable opts in via auth: required
  // and the system declares a user block.
  if (authRequired && system?.sys) {
    const plan = tenantContextPlan(system.sys, system.deployable.contextNames);
    const registry = plan.registry
      ? {
          name: plan.registry.name,
          repoPkg: pkgFor("repository-interface", plan.registry.name),
        }
      : undefined;
    for (const [name, content] of renderAuthFiles(
      system.sys,
      basePkg,
      routePrefix,
      plan,
      registry,
    )) {
      out.set(mainSourcePath(authPkg(basePkg), name), content);
    }
  }

  // Per-module Flyway migrations — empty (non-system entry points) → no-op.
  // The flyway deps stay as long as ANY migration history exists: a regen with
  // an unchanged schema emits no new steps, but the already-emitted V*.sql
  // files still need Flyway to run them.
  const allMigrations = system?.migrations ?? [];
  const flywayChains = emitJavaMigrations(allMigrations, out, system?.sys);
  // The provenance and audit DDL (the `<field>_provenance` columns, the
  // `provenance_records` / `audit_records` tables) is ordinary MigrationsIR, so
  // it rides the chain's own generations; a provenance or audit runtime keeps
  // Flyway wired either way.
  const hasMigrations =
    allMigrations.some((m) => m.steps.length > 0 || m.baseline !== null) ||
    hasProvenance ||
    hasAudit;

  // Migration-lifecycle catalog (observability.md) — hangs a Flyway Callback
  // off the in-process boot run so migrations_starting / migration_applied /
  // migrations_complete / migration_failed surface through StructuredLog, sharing
  // the cross-backend envelope.  Emitted only when the project ships migrations
  // (Flyway is wired) — otherwise the FlywayConfigurationCustomizer bean would
  // reference an auto-config type that isn't on the classpath.
  if (hasMigrations) {
    place(
      "MigrationLoggingConfig.java",
      "wiring",
      renderMigrationLoggingCallback(basePkg, flywayChains),
    );
  }

  // TimerSource scheduling (scheduling.md, M-T4.1).  A timer's emit owner is
  // DERIVED: the deployable whose subdomain `migrationsOwner` owns the
  // for-event's context (single-fire lock owner == DB owner).  Filter the
  // system's timers to the ones THIS deployable owns; a timer-free deployable
  // stays byte-identical (no TimerScheduler.java, no @EnableScheduling, no new
  // dep — spring-context / spring-tx / spring-jdbc are already on the classpath).
  const ownedTimers: TimerSourceIR[] = system
    ? (system.sys.timerSources ?? []).filter((ts) => {
        const sub = system.sys.subdomains.find((s) =>
          s.contexts.some((c) => c.name === ts.context),
        );
        return sub?.migrationsOwner === system.deployable.name;
      })
    : [];
  const ownsCronTimer = anyTimerUsesCron(ownedTimers);
  if (ownedTimers.length > 0) {
    const eventByName = new Map<string, EventIR>(
      contexts.flatMap((c) => c.events).map((e) => [e.name, e]),
    );
    // `every:` timers → in-process @Scheduled in TimerScheduler.java (emitted
    // only when there is at least one; the renderer returns "" otherwise).
    const scheduler = renderJavaTimerScheduler(ownedTimers, eventByName, basePkg);
    if (scheduler) out.set(javaTimerSchedulerPath(basePkg), scheduler);
    // `cron:` timers → a durable JobRunr recurring job each, wired by JobRunrConfig.
    for (const ts of cronTimers(ownedTimers)) {
      out.set(javaTimerJobPath(basePkg, ts), renderJavaTimerJob(ts, eventByName, basePkg));
    }
    if (ownsCronTimer) {
      out.set(jobRunrConfigPath(basePkg), renderJobRunrConfig(ownedTimers, basePkg));
    }
  }

  // Project shell — stable from S1 on.
  out.set(
    "build.gradle.kts",
    renderGradleBuild({
      flyway: hasMigrations,
      oidc,
      // Durable cron timerSources (scheduling.md) add the JobRunr core dep.
      jobrunr: ownsCronTimer,
      extraDeps: {
        ...resourceEmission.deps,
        // Broker channel drivers (M-T4.4 slices 6b + 7c) — per-transport
        // wiring-gated so a channel-less (or single-transport)
        // build.gradle.kts stays byte-identical.
        ...(channelBindings.some((b) => b.transport === "redis") || cachesOnRedis(cachedReads)
          ? { "io.lettuce:lettuce-core": LETTUCE_CORE_VERSION }
          : {}),
        ...(channelBindings.some((b) => b.transport === "rabbitmq")
          ? { "com.rabbitmq:amqp-client": AMQP_CLIENT_VERSION }
          : {}),
        ...(channelBindings.some((b) => b.transport === "kafka")
          ? { "org.apache.kafka:kafka-clients": KAFKA_CLIENTS_VERSION }
          : {}),
      },
      // The recorder's PRESENCE alone gates the emitted
      // `injectSmap` task — this generator never sees `sourceTexts` (the
      // `.smap` sidecars themselves are rendered later, system-side, from
      // the SAME recorder — see src/system/index.ts).
      sourcemap: !!sourcemap,
    }),
  );
  out.set("settings.gradle.kts", renderGradleSettings(slug));
  out.set(
    "src/main/resources/application.yml",
    renderApplicationYml(slug, system?.deployable.port ?? 8080),
  );
  // logback.xml behind the observability catalog (StructuredLog logs through
  // SLF4J; logstash-logback-encoder renders the JSON envelope).
  out.set("src/main/resources/logback.xml", renderLogbackConfig());
  out.set(
    mainSourcePath(basePkg, "Application.java"),
    renderApplication(basePkg, javaBootRequired),
  );
  out.set(
    mainSourcePath(webPkg(basePkg), "HealthController.java"),
    renderHealthController(basePkg),
  );
  // Dev-only state reset for the emitted e2e suite (`src/util/test-reset.ts`).
  // Beside the probes because it is the same class of surface: infra, not part
  // of the domain contract.  It answers 404 unless TEST_RESET=1 AND
  // TEST_RESET_TOKEN are set (the generated compose file sets neither),
  // and 403 to a request without that token.
  //
  // Seed runners are injected so the reset can re-apply declared seed data
  // after truncating — a reset restores the just-migrated-AND-seeded state,
  // not an empty database.  Collected from the same `place(...)` calls that
  // emitted them, so the constructor can never name a class that was not
  // emitted.
  out.set(
    mainSourcePath(webPkg(basePkg), "TestResetController.java"),
    renderTestResetController(basePkg, seedRunnerClasses),
  );
  // Realtime SSE wire (channels.md Part I): any `delivery: broadcast` channel
  // makes its carried events UI-observable at GET /api/realtime/events.  The
  // controller tees off the always-present ApplicationEventPublisher bus; a
  // broadcast-free deployable emits nothing (byte-identical).  Derived over the
  // union of hosted contexts so a channel declared in one is served here.
  const realtimeController = renderJavaRealtimeController(
    mergeContexts(contexts),
    basePkg,
    system?.sys,
  );
  if (realtimeController) {
    out.set(mainSourcePath(webPkg(basePkg), "RealtimeController.java"), realtimeController);
  }
  // OpenAPI contract types springdoc reads through `@ApiResponse` /
  // `@RequestBody` (openapi-docs.ts): the RFC 7807 body, and the named empty
  // request of each param-less command a route serves.
  const contractPkg = javaContractPkg(basePkg);
  const hasApiSurface = contexts.some(
    (c) => c.aggregates.some((a) => !a.isAbstract) || c.workflows.some(workflowEmitsCommandRoute),
  );
  if (hasApiSurface) {
    for (const f of renderJavaProblemDetailsFiles(basePkg)) {
      out.set(mainSourcePath(contractPkg, `${f.name}.java`), f.content);
    }
    for (const name of javaEmptyRequestNames(contexts, reqNameFor)) {
      const f = renderJavaEmptyRequestFile(basePkg, name);
      out.set(mainSourcePath(contractPkg, `${f.name}.java`), f.content);
    }
  }
  // SvelteKit's adapter-static writes `build/`; Angular's `ng build`
  // (@angular/build:application) nests the browser bundle under
  // `dist/browser/`; every other Vite SPA writes `dist/`.
  const spaFw = system?.deployable.uiFramework;
  const spaOutDir = spaFw === "svelte" ? "build" : spaFw === "angular" ? "dist/browser" : "dist";
  // Feliz (F#/Fable) builds via `dotnet fable` + `vite build`, so its spa-build
  // stage needs a .NET SDK + Node image, not `node:24-alpine`.  Every other
  // hosted frontend is npm-only ("vite").  Its vite output is still flat `dist/`.
  const spaBuildKind = spaFw === "feliz" ? "feliz" : "vite";
  out.set("Dockerfile", renderDockerfile({ embeddedSpa: hasEmbeddedSpa, spaOutDir, spaBuildKind }));
  // Proxy-CA escape hatch (see renderDockerfile) — always present so the
  // Dockerfile's `COPY certs/` never fails and CA injection has a target.
  out.set("certs/.gitkeep", "");
  out.set(
    ".dockerignore",
    renderDockerignore({ embeddedSpa: hasEmbeddedSpa, spaOutDir, spaBuildKind }),
  );
  // Proxy-CA escape hatch (see the Dockerfile's COPY certs/) — mirrors
  // every other backend so the dir always exists for the docker build.
  out.set("certs/.gitkeep", "");

  // Fullstack: the same-origin SPA host (resource handler + index.html
  // fallback) and the embedded React project under ClientApp/.
  if (hasEmbeddedSpa && system) {
    out.set(mainSourcePath(hostPkg(basePkg), "SpaWebConfig.java"), renderSpaWebConfig(basePkg));
    // Dispatch on the hosted ui's framework — every embeddable frontend
    // (react / svelte / vue / angular + feliz) embeds under ClientApp/;
    // the SPA build output dir differs (svelte `build/`, angular
    // `dist/browser/`, vite `dist/` — see renderDockerfile's spaOutDir), as
    // does feliz's spa-build stage (dotnet-fable, not node-only — spaBuildKind).
    const uiFw = system.deployable.uiFramework;
    const spaFiles =
      uiFw === "svelte"
        ? generateSvelteForContexts(contexts, system.sys, system.deployable, {
            apiBaseUrl: "/api",
            pathPrefix: "ClientApp/",
            frontendContract: system.frontendContract,
          })
        : uiFw === "vue"
          ? generateVueForContexts(contexts, system.sys, system.deployable, {
              apiBaseUrl: "/api",
              pathPrefix: "ClientApp/",
              frontendContract: system.frontendContract,
            })
          : uiFw === "angular"
            ? generateAngularForContexts(contexts, system.sys, system.deployable, {
                apiBaseUrl: "/api",
                pathPrefix: "ClientApp/",
                frontendContract: system.frontendContract,
              })
            : uiFw === "feliz"
              ? generateFelizForContexts(contexts, system.sys, system.deployable, {
                  apiBaseUrl: "/api",
                  pathPrefix: "ClientApp/",
                  frontendContract: system.frontendContract,
                })
              : generateReactForContexts(contexts, system.sys, system.deployable, {
                  apiBaseUrl: "/api",
                  pathPrefix: "ClientApp/",
                  frontendContract: system.frontendContract,
                });
    // Drop the SPA pack's host-owned root files (Dockerfile / .dockerignore /
    // certs / e2e) and emit ClientApp/.gitignore — shared with the dotnet /
    // python embed hosts (see embedded-spa.ts).
    embedSpaInto(out, spaFiles, uiFw);
  }
}

function emitAggregate(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  basePkg: string,
  place: (
    name: string,
    category: JavaArtifactCategory,
    content: string,
    aggregateName?: string,
    origin?: OriginRef,
    construct?: string,
    opFragments?: OpFragment[],
  ) => void,
  pkgFor: (category: JavaArtifactCategory, aggregateName?: string) => string,
  emitTrace: boolean,
  sys?: SystemIR,
  authRequired = false,
  routePrefix?: string,
  sourcemap?: SourceMapRecorder,
  /** Deployable-wide request-component name lookup (F-026). */
  reqNameFor?: (owner: RequestComponentOwner) => string,
  /** The deployable's hosted contexts — query-time projections declared in
   *  any of them may read this aggregate. */
  contexts: readonly EnrichedBoundedContextIR[] = [ctx],
  /** The aggregate's cached by-id read (`src/ir/plan/cache.ts`), when a
   *  `kind: cache` resource on this deployable caches it. */
  cache?: CachedByIdRead,
): void {
  const eventFields = new Map(ctx.events.map((e) => [e.name, e.fields.map((f) => f.name)]));
  // The JPA mapping mirrors `schemaFromModule`: binding-resolved schema +
  // flattened-VO column names (voLookup covers ambient VOs — enrichment
  // folds them into every context).
  const voLookup = valueObjectFieldLookup(ctx);
  // M-T6.36: enums whose java constants are mangled map through their generated
  // `<Enum>.Codec` converter rather than `@Enumerated(STRING)`, so the stored
  // value keeps the `.ddd` spelling.  Empty for every keyword-free model.
  const mangledEnums = mangledEnumNames(enumPool(ctx));
  const schema = sys ? resolveDataSourceConfig(agg, ctx, sys)?.schema : undefined;
  // Effective saving shape (D-DOCUMENT-AXIS): document aggregates are
  // plain domain classes round-tripping one jsonb column.
  const shape = effectiveSavingShape(agg, sys ? resolveDataSourceConfig(agg, ctx, sys) : undefined);
  const isDocument = shape === "document" && agg.persistedAs !== "eventLog";
  const isEmbedded = shape === "embedded" && agg.persistedAs !== "eventLog";
  // §11.6 triage: the non-principal capabilities some read of `agg` `ignoring`s.
  // These leave the always-on @SQLRestriction (which is unbypassable by design)
  // for a bypassable Hibernate named @Filter on the entity; the repository impl
  // wraps a bypassing read with disableFilter/enableFilter.  Derived per
  // aggregate from the context's read-decls — never stamped (capability-filter.ts).
  const promotedCaps = new Set(promotedCapabilities(agg, ctx, contexts));
  const construct = `${ctx.name}.${agg.name}`;
  // Only collected when a recorder is actually threaded in — a no-sourcemap
  // run pays no per-statement bookkeeping cost.  Regular (non-extern) op
  // bodies only; entity parts never carry operations, so this collector is
  // only ever populated by the ROOT `renderJavaEntity` call below.
  const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;

  // Abstract bases: TPC (`ownTable`) emits a @MappedSuperclass (columns
  // flatten into each concrete's table); a TPH (`sharedTable`) base owns
  // the hierarchy's table — its mapping lands with the inheritance slice.
  if (agg.isAbstract) {
    const tph = isTphBase(agg, ctx.aggregates);
    place(
      `${agg.name}.java`,
      "entity",
      renderJavaAbstractBaseEntity(agg, basePkg, pkgFor("entity", agg.name), {
        tph,
        discriminated: isDiscriminatedTphBase(agg, ctx.aggregates),
        persistence: {
          tableName: aggregateTableName(agg, ctx.aggregates),
          schema,
          voLookup,
          mangledEnums,
        },
        restrictionHost: restrictionHostFor(agg, ctx, (n) => pkgFor("enum", n), contexts, schema),
      }),
      agg.name,
      agg.origin,
      construct,
    );
    // The polymorphic base read (`GET /api/<bases>`, TPH `/{id}`).
    const read = routedPolymorphicRead(agg, ctx);
    if (read) {
      place(
        `${plural(agg.name)}Controller.java`,
        "controller",
        renderJavaBaseReadController(agg, read, {
          basePkg,
          pkg: pkgFor("controller", agg.name),
          routePrefix,
          entityPkg: (name) => pkgFor("entity", name),
          responsePkg: (name) => pkgFor("response-dto", name),
          repositoryPkg: (name) => pkgFor("repository-interface", name),
          gates: readLadderGates(readLadder(agg, ctx)),
          masked: new Set(polymorphicReadMasked(agg, ctx)),
          operations: polymorphicReadOperations(agg, ctx),
        }),
        agg.name,
        agg.origin,
        construct,
      );
    }
    return;
  }

  const tpcBase = agg.extendsAggregate
    ? ctx.aggregates.find((a) => a.name === agg.extendsAggregate && isTpcBase(a, ctx.aggregates))
    : undefined;
  // TPH identity is a property of THIS concrete, not of the base alone: a
  // `shape: document` / `persistedAs: eventLog` concrete is forced to
  // `inheritanceUsing: ownTable` under a `sharedTable` base (the sanctioned
  // mixed hierarchy, `loom.es-tph-forced-own-table`), so the base stays a TPH
  // base while this subtype owns its own table AND its own `<Agg>Id`.  Asking
  // `isTphBase(base)` alone answered "shares identity" for such a concrete
  // while `tableOwnerName(agg)` — which asks `isTphConcrete(agg)` — resolved
  // the id class to `<Agg>Id`, so the entity minted a `<Base>Id` the service
  // and repository refused (java: "incompatible types: ThingBaseId cannot be
  // converted to ThingId").  Both questions now route through the same
  // predicate; byte-identical for every hierarchy whose members agree.
  const tphBase =
    agg.extendsAggregate && isTphConcrete(agg, ctx.aggregates)
      ? ctx.aggregates.find((a) => a.name === agg.extendsAggregate && isTphBase(a, ctx.aggregates))
      : undefined;
  const inheritedBase = tpcBase ?? tphBase;
  const superType = inheritedBase
    ? {
        name: inheritedBase.name,
        fieldNames: new Set(inheritedBase.fields.map((f) => f.name)),
        derivedNames: new Set(inheritedBase.derived.map((d) => d.name)),
        sharesIdentity: !!tphBase,
        pkg: pkgFor("entity", inheritedBase.name),
      }
    : undefined;

  // Exception-less operation returns: opName → domain union + member
  // order, so tagged returns construct the right variant record.
  const operationReturnUnions = new Map<
    string,
    { name: string; members: ReturnType<typeof unionMembers> }
  >();
  for (const op of agg.operations) {
    if (op.returnType?.kind !== "union") continue;
    operationReturnUnions.set(op.name, {
      name: unionInstanceName(op.returnType.variants),
      members: unionMembers(op.returnType.variants, ctx),
    });
  }

  // The aggregate that physically owns the parent table (the TPH base
  // for shared-table concretes) names containment / part FK columns.
  const ownerName = tableOwnerName(agg, ctx.aggregates);
  for (const part of agg.parts) {
    // A nested part (declared inside a sibling part) FKs to that sibling's
    // table; a root-level part keeps the root / TPH-base owner.  Shared source
    // of truth with `migrations-builder.ts` so the JPA join column and the
    // Flyway DDL agree.
    const dp = directParentOf(agg, part.name);
    const fkOwner = dp?.nested ? dp.name : ownerName;
    place(
      `${part.name}.java`,
      "entity",
      renderJavaEntity(part, false, basePkg, pkgFor("entity", agg.name), agg.name, {
        emitTrace,
        eventFields,
        // Document / embedded aggregates fold their parts into jsonb —
        // the part is a plain class (no part table, no JPA bindings).
        persistence:
          isDocument || isEmbedded
            ? undefined
            : {
                tableName: partTableName(part),
                schema,
                // `_parent` @OneToOne (single only) + the `parentId` mirror both
                // reference the DIRECT parent, so JPA navigates the real
                // hierarchy and the join column matches the Flyway DDL.
                parentFkColumn: `${snake(fkOwner)}_id`,
                parentEntityName: dp?.nested ? dp.name : undefined,
                oneToOneParentOf: dp?.single ? dp.name : undefined,
                voLookup,
                mangledEnums,
              },
      }),
      agg.name,
      agg.origin,
      construct,
    );
  }
  place(
    `${agg.name}.java`,
    "entity",
    renderJavaEntity(agg, true, basePkg, pkgFor("entity", agg.name), agg.name, {
      emitTrace,
      superType,
      operationReturnUnions,
      eventFields,
      restrictionHost: restrictionHostFor(agg, ctx, (n) => pkgFor("enum", n), contexts, schema),
      construct,
      opFragments,
      // Event-sourced / document aggregates have no normalised state
      // tables — the entity is a plain domain class (no JPA bindings;
      // ES folds the stream, document round-trips one jsonb column).
      // A document root's claim stamps emit as plain methods the service calls
      // — there is no JPA persistence context to fire an @PrePersist hook.
      documentClaimStamps:
        (isDocument && agg.persistedAs !== "eventLog") || isTenantScopedStream(agg),
      documentRoot: isDocument,
      persistence:
        agg.persistedAs === "eventLog" || isDocument
          ? undefined
          : {
              tableName: aggregateTableName(agg, ctx.aggregates),
              schema,
              containmentOwnerName: ownerName,
              embedded: isEmbedded,
              voLookup,
              mangledEnums,
            },
    }),
    agg.name,
    agg.origin,
    construct,
    opFragments,
  );

  // Repository triple: domain port + Spring Data JPA interface + impl.
  // Views sourced from this aggregate ride synthesized parameterless
  // finds (the mergeViewsAsFinds analog) — repository-level only; the
  // aggregate controller doesn't route them (the views controller does).
  const declaredRepo = ctx.repositories.find((r) => r.aggregateName === agg.name);
  const repo = declaredRepo && withPageMethodNames(declaredRepo);
  // Retrievals targeting this aggregate; a retrieval whose `where` is
  // exactly an eligible criterion reference consumes the reified
  // Specification factory instead of a JPQL query.
  const aggRetrievals = (ctx.retrievals ?? []).filter(
    (r) => r.targetType.kind === "entity" && r.targetType.name === agg.name,
  );
  const isReified = (r: (typeof aggRetrievals)[number]): boolean => {
    if (!r.criterionRef) return false;
    const crit = ctx.criteria.find((c) => c.name === r.criterionRef?.name);
    return !!crit && criterionEligible(crit, ctx)?.name === agg.name;
  };
  // Views + query-time projections sourced from this aggregate both ride
  // synthesized parameterless finds (the mergeViewsAsFinds analog).
  const viewFinds: RepositoryIR["finds"] = queryProjectionFindsFor(agg.name, ctx, contexts).map(
    (f) => ({ ...PLAIN_FIND_FLAGS, ...f }),
  );
  const repoWithViews: RepositoryIR =
    viewFinds.length > 0
      ? repo
        ? { ...repo, finds: [...repo.finds, ...viewFinds] }
        : { name: `${agg.name}Repository`, aggregateName: agg.name, finds: viewFinds }
      : (repo ?? { name: `${agg.name}Repository`, aggregateName: agg.name, finds: [] });
  const idClass = javaProjectRef(`${ownerName}Id`);
  const repoCtx: JavaRepoCtx = {
    basePkg,
    enumPkgOf: (n: string) => pkgFor("enum", n),
    domainPkg: pkgFor("repository-interface", agg.name),
    infraPkg: pkgFor("repository-impl", agg.name),
    entityPkg: pkgFor("entity", agg.name),
    criteriaPkg: pkgFor("criteria"),
    persistencePkg: pkgFor("platform-persistence"),
    retrievals: aggRetrievals,
    queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
    criterionFactory: (criterion) => criterionFactoryName(criterion, ctx),
    isReified,
    provenance: provenancedFieldsOf(agg).length > 0,
    promotedCaps,
    bypassFilters: bypassFilterNames(agg, ctx, contexts),
    staticRestriction: hasStaticRestriction(agg, ctx),
    bypassByRetrieval: inlineRunBypassesByRetrieval(ctx, agg.name),
    discards: discardedAggregates(ctx).has(agg.name),
    schema,
    mangledEnums,
    pool: ctx.aggregates,
    ...(cache ? { cache } : {}),
    payloads: ctx.payloads,
  };
  const repoOrigin = repo?.origin ?? agg.origin;
  place(
    `${agg.name}Repository.java`,
    "repository-interface",
    renderJavaRepositoryInterface(agg, repoWithViews, repoCtx, idClass),
    agg.name,
    repoOrigin,
    construct,
  );
  if (agg.persistedAs === "eventLog") {
    // Event-sourced: no Spring Data interface — the impl reads/appends
    // the <agg>_events stream via JdbcTemplate and folds via appliers.
    place(
      `${agg.name}RepositoryImpl.java`,
      "repository-impl",
      renderJavaEventSourcedRepositoryImpl(
        agg,
        repoWithViews,
        repoCtx,
        idClass,
        schema,
        ctx.name,
        ctx.aggregates,
      ),
      agg.name,
      repoOrigin,
      construct,
    );
  } else if (isDocument) {
    // Document shape: no Spring Data interface — the impl round-trips
    // the whole aggregate through one jsonb column via JdbcTemplate.
    place(
      `${agg.name}RepositoryImpl.java`,
      "repository-impl",
      renderJavaDocumentRepositoryImpl(
        agg,
        aggregateTableName(agg, ctx.aggregates),
        repoWithViews,
        repoCtx,
        idClass,
        schema,
      ),
      agg.name,
      repoOrigin,
      construct,
    );
  } else {
    place(
      `${agg.name}JpaRepository.java`,
      "spring-data-repository",
      renderJavaSpringDataRepository(agg, repoWithViews, repoCtx, idClass),
      agg.name,
      repoOrigin,
      construct,
    );
    place(
      `${agg.name}RepositoryImpl.java`,
      "repository-impl",
      renderJavaRepositoryImpl(agg, repoWithViews, repoCtx, idClass),
      agg.name,
      repoOrigin,
      construct,
    );
  }

  // API layer: DTO records, wire validators, the layered service, and
  // the controller.
  const applicationPkg = pkgFor("service", agg.name);
  const esCreateParams = agg.persistedAs === "eventLog" ? agg.creates?.[0]?.params : undefined;
  for (const dto of renderDtoFiles(
    agg,
    voLookup,
    { request: pkgFor("request-dto", agg.name), response: pkgFor("response-dto", agg.name) },
    basePkg,
    pkgFor("entity", agg.name),
    esCreateParams,
    ctx.payloads,
    // F2-W-07 — a DECLARED `find … : T paged` returns the same envelope, so it
    // needs the same concrete record.  `isPagedAutoAll` alone left a
    // document/embedded/event-sourced aggregate (non-paged auto-all) with a
    // declared paged find and no `<Agg>Paged` to return.
    isPagedAutoAll(repo) || declaredFinds(repo).some(isPagedFind),
    reqNameFor,
    ctx,
  )) {
    place(dto.name, dto.category, dto.content, agg.name, agg.origin, construct);
  }
  // Wire-boundary validators — one Spring Validator per command shape, run at
  // the controller's `@Valid` seam (registered via @InitBinder in api.ts).
  const validatorPkg = pkgFor("validator", agg.name);
  for (const v of renderJavaCommandValidators(
    agg,
    validatorPkg,
    basePkg,
    valueObjectPool(ctx),
    ctx.payloads,
  )) {
    place(`${v.className}.java`, "validator", v.content, agg.name, agg.origin, construct);
  }
  // VO-invariant → 422: the `<VO>Validator`s the command validators nest-invoke
  // over each VO-typed wire request field (before the service builds domain VOs).
  for (const v of renderJavaVoValidators(
    agg,
    valueObjectPool(ctx),
    validatorPkg,
    basePkg,
    ctx.payloads,
  )) {
    place(`${v.className}.java`, "validator", v.content, agg.name, agg.origin, construct);
  }
  place(
    `${agg.name}Service.java`,
    "service",
    renderJavaService(agg, repo, voLookup, {
      basePkg,
      pkg: applicationPkg,
      entityPkg: pkgFor("entity", agg.name),
      domainRepoPkg: pkgFor("repository-interface", agg.name),
      repoPkgOf: (name: string) => pkgFor("repository-interface", name),
      authed: authRequired,
      userFields: authRequired ? (sys?.user?.fields ?? []).map((f) => f.name) : [],
      boundedContext: ctx,
      idClass,
      esCreateParams,
    }),
    agg.name,
    agg.origin,
    construct,
  );
  // Exception-less operation returns: the domain union (sealed interface
  // + variant records, entity package) and its Jackson-polymorphic wire
  // twin (response-dto package).
  const emittedUnionNames = new Set<string>();
  for (const spec of aggregateReturnUnions(agg, ctx).values()) {
    emittedUnionNames.add(spec.name);
    for (const f of renderJavaDomainUnionFiles(spec, pkgFor("entity", agg.name), basePkg)) {
      place(f.name, "entity", f.content, agg.name, agg.origin, construct);
    }
    for (const f of renderJavaUnionWireFiles(spec, pkgFor("response-dto", agg.name), basePkg)) {
      place(f.name, "response-dto", f.content, agg.name, agg.origin, construct);
    }
  }
  // The OpenAPI split of each operation-return union (openapi-docs.ts): the
  // schema-only 200 body and error-arm problem types the controller's
  // `@ApiResponse`s name.
  const docUnions = new Set<string>();
  for (const op of agg.operations) {
    if (op.returnType?.kind !== "union") continue;
    const split = opUnionResponses(op.returnType.variants, ctx);
    if (docUnions.has(split.successName)) continue;
    docUnions.add(split.successName);
    for (const f of renderJavaUnionDocFiles(split, pkgFor("response-dto", agg.name), basePkg)) {
      place(`${f.name}.java`, "response-dto", f.content, agg.name, agg.origin, construct);
    }
  }
  // Single-success union finds (`Order or NotFound` / `Order option`) emit no
  // tagged wire DTO: the service returns the success variant's `<Agg>Response`
  // and the controller returns it directly at 200, with the error/absent
  // variant at its own status (exception-less.md §4).  A tagged union DTO is
  // needed only for a genuine multi-success union, which IR validation rejects
  // for finds.
  // Extern operations (extern-domain-extension-point.md §3a): the
  // aggregate op delegates to a co-located, scaffold-once `<Agg>Extern` hook
  // class — same package as the entity, so it reaches the aggregate's
  // package-private fields natively.  Placed under the `entity` category so it
  // lands in that package; the CLI writer preserves it on regen (the
  // `loom:scaffold-once` marker on line 1).
  const externOps = agg.operations.filter((o) => o.extern);
  if (externOps.length > 0) {
    place(
      `${agg.name}Extern.java`,
      "entity",
      hatchStub(
        renderJavaExternHook(agg, externOps, pkgFor("entity", agg.name), basePkg),
        `${ctx.name}.${agg.name}`,
      ),
      agg.name,
    );
  }
  place(
    `${plural(agg.name)}Controller.java`,
    "controller",
    renderJavaController(agg, repo, {
      basePkg,
      pkg: pkgFor("controller", agg.name),
      applicationPkg,
      entityPkg: pkgFor("entity", agg.name),
      boundedContext: ctx,
      idClass,
      routePrefix,
      responseDtoPkg: pkgFor("response-dto", agg.name),
      ...(reqNameFor ? { requestComponentName: reqNameFor } : {}),
      ...(cache ? { cache } : {}),
    }),
    agg.name,
    agg.origin,
    construct,
  );

  // `test "name"` blocks → JUnit classes (pure domain, `mvn test`).
  const testsFile = renderJavaTestsFile(
    agg,
    ctx,
    basePkg,
    pkgFor("test-class", agg.name),
    sys?.user ? testPrincipalShape(sys) : undefined,
    (siblingName) => pkgFor("entity", siblingName),
  );
  if (testsFile) {
    place(`${agg.name}Tests.java`, "test-class", testsFile, agg.name, agg.origin, construct);
  }
}
