import { BUILD_HASH_FILE } from "../../../generator/typescript/emit/build-info.js";
import {
  BY_ID_CACHE_PATH,
  renderByIdCacheModule,
} from "../../../generator/typescript/emit/by-id-cache.js";
import { historyTargets } from "../../../generator/typescript/emit/history-tables.js";
import { renderCommandModule } from "../../../generator/typescript/emit/observe.js";
import { attachCheckLines } from "../../../generator/typescript/file-keys.js";
import type { ForeignProbe } from "../../../generator/typescript/ref-admission.js";
import { cachePlanFor } from "../../../ir/plan/cache.js";
import {
  aggregateCrossOrgEmits,
  hostedPartnerLink,
  systemHasCrossOrgEmits,
} from "../../../ir/plan/cross-org-emit.js";
import { deliveryRows } from "../../../ir/plan/delivery.js";
import { keepsIdempotencyStore } from "../../../ir/plan/effect-key.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import { gatheredRead, subdomainLookup } from "../../../ir/plan/gathered-read.js";
import {
  bodyIsolation,
  channelPlan,
  deployableNeedsInbox,
  fansOutToReplicas,
  foldsDedupe,
  keepsSendResults,
  type MembershipRolePlan,
  membershipFeedRoutes,
  membershipRole,
  membershipRoleExemptRoutes,
  orglessEntryRoutes,
  polymorphicReadMasked,
  QUERY_PARAM_MISMATCH_MESSAGES,
  routedPolymorphicRead,
  workflowsDedupe,
} from "../../../ir/plan/index.js";
import {
  contextReadsCommand,
  observerAppendTargets,
  observersRead,
} from "../../../ir/plan/observers.js";
import { principalCopy, systemPrincipalIdValue } from "../../../ir/plan/principal-copy.js";
import { readPorts } from "../../../ir/plan/read-port.js";
import { foreignReferences } from "../../../ir/plan/ref-scope.js";
import {
  handlersDeleteRows,
  referencedDeleteAnswer,
  workflowsReachDelete,
} from "../../../ir/plan/referenced-delete.js";
import { principalIdType } from "../../../ir/plan/row-scope.js";
import { testPrincipalShape } from "../../../ir/plan/test-principal.js";
import { contextsCallUpstream } from "../../../ir/plan/upstream-answer.js";
import { IF_MATCH_ANY, IF_MATCH_PATTERN } from "../../../ir/plan/version-rung.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { hatchStub } from "../../../util/hatch.js";
import { NODE_RUNTIME_IMAGE } from "../../../util/node-image.js";
import { projectPackageName } from "../../../util/system-namespace.js";
import { nodeHasDomainFloorMessages } from "./domain-floor.js";
// This orchestrator (project assembly: which files, framework wiring,
// package.json/Dockerfile) is backend-specific, so it lives with the
// Hono platform surface and drives the shared neutral emitter library
// under `src/generator/typescript/` by ordinary import (package →
// shared).  Over time the remaining Hono-framework builders
// (routes/workflow/auth/observability) move in here too, leaving
// only the framework-neutral helpers (render-expr/stmt, templates,
// zod-refine) in core.

import type { EmitCtx, StyleAdapter } from "../../../generator/_adapters/index.js";
import { DEV_AUTH_DISABLED_LOG, DEV_AUTH_ENV } from "../../../generator/_auth/dev-claims.js";
import { ref, spellMarkers } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { kitFile } from "../../../generator/_kit/kit.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { BOOT_DB_RETRY } from "../../../generator/_obs/boot-db-retry.js";
import { renderHonoBaseLogCall } from "../../../generator/_obs/render-hono.js";
import { searchPathSchemas } from "../../../generator/_persistence/search-path.js";
import { TS_RUNTIME } from "../../../generator/_symbols/plan.js";
import type { SourceMapRecorder } from "../../../generator/_trace/sourcemap.js";
import { buildAggregateWireFile } from "../../../generator/typescript/aggregate-wire.js";
import {
  buildBaseReaderFile,
  buildBaseRoutesFile,
  buildBaseUnionFile,
  buildBaseWireFile,
  buildMikroBaseReaderFile,
  buildTpcBaseReaderFile,
} from "../../../generator/typescript/base-reader-builder.js";
import {
  TS_MONEY_GRAMMAR,
  tsMoneyColumnLabel,
  tsMoneyIntegerDigits,
} from "../../../generator/typescript/codec-spelling.js";
import { addTsExtensionsForNodeDebug } from "../../../generator/typescript/debug-imports.js";
import {
  renderAuditHistoryModule,
  renderHistoryWire,
} from "../../../generator/typescript/emit/audit-history.js";
import {
  aggregateIsAudited,
  renderAuditStampHelper,
} from "../../../generator/typescript/emit/audit-stamp.js";
import { renderChannelsModule } from "../../../generator/typescript/emit/channels.js";
import { renderDomainServices } from "../../../generator/typescript/emit/domain-service.js";
import { renderHistoryActorsModule } from "../../../generator/typescript/emit/history-actors.js";
import { renderHistoryQuery } from "../../../generator/typescript/emit/history-query.js";
import { renderHistoryStore } from "../../../generator/typescript/emit/history-store.js";
import { emitTypescriptMigrations } from "../../../generator/typescript/emit/migrations.js";
import {
  MIKRO_INDEX_IMPORTS,
  MIKRO_ORM_VERSION,
  mikroConnectionSetup,
  renderMikroConfig,
  renderMikroDocumentRepository,
  renderMikroEmbeddedRepository,
  renderMikroEntities,
  renderMikroEventSourcedRepository,
  renderMikroRepository,
} from "../../../generator/typescript/emit/mikroorm.js";
import {
  type PortSourceRead,
  renderReadPort,
} from "../../../generator/typescript/emit/read-port.js";
import {
  type DatasetOrder,
  emitMikroSeeds,
  emitTypescriptSeeds,
} from "../../../generator/typescript/emit/seed.js";
import {
  type OpFragment,
  renderAggregate,
  renderContextIntegrationTest,
  renderHttpIndex,
  renderRuntimeSchema,
  renderSchema,
  renderServiceTestsFile,
  renderTestsFile,
  renderVoTestsFile,
} from "../../../generator/typescript/emit.js";
import { buildEventStreamWireFile } from "../../../generator/typescript/event-stream-read.js";
import {
  buildExternSubclassFile,
  externReexportFile,
} from "../../../generator/typescript/extern-builder.js";
import { renderGatesModule } from "../../../generator/typescript/gates-builder.js";
import {
  nameRepositoryInstances,
  nameRouteInstances,
} from "../../../generator/typescript/instance-names.js";
import { renderInstanceWire } from "../../../generator/typescript/instance-wire.js";
import {
  apiFiles,
  apiModules,
  authModule,
  contextFiles,
  contextLayoutAdapter,
  contextModules,
  dispatchModule,
  type HonoArtifact,
  type HonoArtifactCategory,
  NODE_FILES,
  NODE_MODULES,
  nodeModuleResolver,
  obsFile,
  obsModule,
  outboxFile,
  resourceFile,
  resourceModule,
  routesApiOf,
  schedulerFile,
} from "../../../generator/typescript/layout.js";
import { portRowTypes } from "../../../generator/typescript/marked-rows.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { renderReadRecorder } from "../../../generator/typescript/read-record.js";
import {
  type ReadScopeSpec,
  renderReadScopesFile,
  wantsReadScope,
} from "../../../generator/typescript/read-scopes-builder.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { buildRepositoryFile } from "../../../generator/typescript/repository-builder.js";
import { buildDocumentRepositoryFile } from "../../../generator/typescript/repository-document-builder.js";
import { buildEmbeddedRepositoryFile } from "../../../generator/typescript/repository-embedded-builder.js";
import { buildEventSourcedRepositoryFile } from "../../../generator/typescript/repository-eventsourced-builder.js";
import {
  aggregateHasStreamScope,
  hostContexts,
} from "../../../generator/typescript/repository-find-predicate.js";
import {
  portMembersFromSource,
  type RepoPortSpec,
  renderRepositoryPortsFile,
} from "../../../generator/typescript/repository-port-builder.js";
import { TsOutputMap } from "../../../generator/typescript/ts-output.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  brokerBoundChannelsCarrying,
  forwardsCallerCredential,
} from "../../../ir/enrich/hosting-facts.js";
import { polymorphicReadFor } from "../../../ir/enrich/read-scope.js";
import { eventsKeepOriginFrame } from "../../../ir/enrich/stream-tenancy.js";
import { anyRouteReadsIfMatch } from "../../../ir/enrich/version-check.js";
import { auditEntryActorTenant } from "../../../ir/plan/audit-entry-actors.js";
import { declaredBytesAllowance } from "../../../ir/plan/body-limit.js";
import { hostedClosableRegistry } from "../../../ir/plan/closed-org.js";
import { codeLayout, isKernelDecl } from "../../../ir/plan/code-layout.js";
import { busEntries, handlerFor, sentRecord } from "../../../ir/plan/command-bus.js";
import { callsOtherSystems } from "../../../ir/plan/database-unavailable.js";
import { anonymousRoutes, entrySurface } from "../../../ir/plan/entry-surface.js";
import { servesFiles } from "../../../ir/plan/file-columns.js";
import { historyActorsOn, resolvesHistoryActors } from "../../../ir/plan/history-actor.js";
import { linkOnlyRoutes } from "../../../ir/plan/link-tenant.js";
import { chainHistories } from "../../../ir/plan/migration-chains.js";
import { agedTables, tenantPurge, uncoveredPlaces } from "../../../ir/plan/ops-jobs.js";
import {
  hostedMembershipRole,
  type OrgAdmission,
  orgAdmission,
} from "../../../ir/plan/org-admission.js";
import { recordsOverrides } from "../../../ir/plan/override-record.js";
import { withPageMethodNames } from "../../../ir/plan/query-method.js";
import { keepsRateLimits } from "../../../ir/plan/rate-limit.js";
import {
  announcedReadModels,
  noticeBackplane,
  readModelNotices,
  workflowNotices,
} from "../../../ir/plan/read-model-notices.js";
import { hasReadObservers } from "../../../ir/plan/read-observers.js";
import { reachedWorkflowStarts } from "../../../ir/plan/route-handler.js";
import { seedOrder } from "../../../ir/plan/seed-order.js";
import { type SystemTables, systemTablesOf } from "../../../ir/plan/system-tables.js";
import { tenantSourceOf } from "../../../ir/plan/tenant-source.js";
import { usesTestClock } from "../../../ir/plan/test-clock.js";
import { usesSendFaults, usesSettle } from "../../../ir/plan/test-delivery.js";
import { startAnswer } from "../../../ir/plan/workflow-start.js";
import {
  type BoundedContextIR,
  contextUsesMoney,
  type DataSourceIR,
  type DeployableIR,
  type EnrichedAggregateIR,
  type EnrichedBoundedContextIR,
  type EventIR,
  isMaterializedProjection,
  isQueryTimeProjection,
  type RepositoryIR,
  type StmtIR,
  type SystemIR,
  type TimerSourceIR,
  type UserIR,
} from "../../../ir/types/loom-ir.js";
import type { MigrationsIR } from "../../../ir/types/migrations-ir.js";
import type { OriginRef } from "../../../ir/types/origin.js";
import {
  aggregatesHaveSavePreconditions,
  aggregatesNeedConcurrency,
} from "../../../ir/util/aggregate-flags.js";
import { apiResourceBindings } from "../../../ir/util/api-resource-binding.js";
import { realtimeEventTypes } from "../../../ir/util/channels.js";
import { tenantContextPlan } from "../../../ir/util/current-tenant.js";
import {
  contextDatabase,
  type DatabaseBinding,
  databaseEnvs,
  databasesOf,
} from "../../../ir/util/databases.js";
import { CONSTANT_FORBIDDEN_DETAIL } from "../../../ir/util/denial-detail.js";
import {
  foreignValueTypeSeeds,
  foreignValueTypes,
  resolveForeignEvents,
  valueObjectFieldTypes,
  withForeignValueTypes,
} from "../../../ir/util/foreign-event-types.js";
import {
  foreignIdBrandNames,
  hostedContextIdTypeSources,
  userClaimIdTypeSources,
} from "../../../ir/util/foreign-ids.js";
import {
  isTpcBase,
  isTphBase,
  tpcConcretesOf,
  tphConcretesOf,
} from "../../../ir/util/inheritance.js";
import { mergeContexts } from "../../../ir/util/merge-contexts.js";
import { pagesHistoryOf } from "../../../ir/util/paged-run.js";
import { contextsHaveProvenancedField } from "../../../ir/util/prov-id.js";
// Hono-framework builders now live in this package (P2b) — siblings.
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import {
  effectiveSavingShape,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../../../ir/util/resolve-datasource.js";
import {
  apisServedBy,
  RAW_BODY_TOO_LARGE,
  RAW_BODY_TOO_LARGE_CODE,
  REDIRECT_NOT_ALLOWED_CODE,
  routeTakesRawBody,
} from "../../../ir/util/routed-handler.js";
import { hasValueObjectInvariants } from "../../../ir/util/value-object-invariants.js";
import {
  aggregateRouteTypes,
  fieldCode,
  fieldFixedMessage,
  fieldSentenceSuffix,
  fieldValuePrefix,
  frameworkReasonPhrase,
  INTEGER_RANGE_PARAMS,
  REASON_PHRASE_STATUSES,
  reasonPhrase,
  WIRE_REJECTION_CLASSES,
  wireCode,
  wireFixedDetail,
  wireParams,
  wireSentence,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { facadeCreate } from "../../../ir/util/workflow-own-state.js";
import { API_BASE_PATH, FILES_PATH } from "../../../util/api-base.js";
import { keepsRowsInRuntimeTable } from "../../../util/builtin-aggregates.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { PRINCIPAL_OPERATING_TENANT } from "../../../util/principal.js";
import { RUNTIME_HEADERS } from "../../../util/runtime-wire-names.js";
import { serviceSlug } from "../../../util/service-slug.js";
import { UUID_WIRE_REGEX_LITERAL } from "../../../util/uuid-wire.js";
import { emitApiClientModule } from "./adapters/api-client.js";
import { DRIZZLE_CONNECTION_SETUP, drizzlePool } from "./adapters/drizzle-persistence.js";
import { layeredStyleAdapter } from "./adapters/layered-style.js";
import { emitPortsRuntime, portKitSource } from "./adapters/ports-runtime.js";
import { resourceAdapterFor } from "./adapters/resource-clients.js";
import { emitWorkFiles } from "./ambient-work.js";
import { actorIdField, emitAuthFiles } from "./auth-emit.js";
import { bindClosedOrgsLine, renderClosedOrgDelivery } from "./closed-org-builder.js";
import { asModule, renderContextBarrels, withReexports } from "./context-barrels.js";
import { renderDatabasesModule } from "./databases-builder.js";
import { renderEffectKeys } from "./effect-key-builder.js";
import { raisesNotImplemented } from "./error-ladder.js";
import {
  buildContextBusFile,
  buildContextDispatchFile,
  buildExplicitRoutesFile,
  emitExternHandlerImpls,
} from "./explicit-handlers-builder.js";
import { renderFileAddress } from "./file-address.js";
import { buildFilesStore, buildFilesWire } from "./files-store-builder.js";
import { answeredParts, answersInstance, contextRecordWires } from "./handler-answer.js";
import { renderIdempotencyModule, renderIdempotencyStore } from "./idempotency-builder.js";
import { renderClaimDelivery, renderInboxPurge, renderInboxStore } from "./inbox-builder.js";
import { instanceRecord, servedInstance } from "./instance-answer.js";
import { renderMembershipsStore } from "./memberships-store-builder.js";
import { emitObservabilityFiles } from "./observability-builder.js";
import {
  jobEntries,
  type OpsJobs,
  renderJobDatabases,
  renderPurgeAuditJob,
  renderPurgeStore,
  renderPurgeTenantJob,
} from "./ops-jobs-builder.js";
import { renderOrgsStore } from "./orgs-store-builder.js";
import { renderPartnersStore } from "./partners-store-builder.js";
import { buildProjectionsFile } from "./projection-builder.js";
import { buildQueryProjectionsFile } from "./projection-query-routes-builder.js";
import { buildProjectionStoreFile } from "./projection-store-builder.js";
import { renderCountCall, renderRateLimitStore } from "./rate-limit-builder.js";
import { buildRealtimeFile } from "./realtime-builder.js";
import { anyTimerUsesCron, renderTimerScheduler, renderTimerStore } from "./scheduler-builder.js";
import {
  renderSendOnce,
  renderSendResultPurge,
  renderSendResultStore,
} from "./send-result-store-builder.js";
import { buildWorkflowsFile, type SentRecord, startUsesUser } from "./workflow-builder.js";
import { resultRevival, structuralResultTs } from "./workflow-send-builder.js";
import { buildWorkflowStoreFile, workflowStateType } from "./workflow-store-builder.js";

/** The member of the principal naming the tenant it works in: the operating
 *  tenant where a request may work in another than its token names (a header or
 *  path source names no other), else the tenancy claim. */
function tenantMemberOf(sys: SystemIR, d: DeployableIR): string | undefined {
  const source = tenantSourceOf(sys, d);
  if (tenantContextPlan(sys, d.contextNames, source).gate) return PRINCIPAL_OPERATING_TENANT;
  return source?.kind === "claim" ? source.claim : undefined;
}

/** A value object's invariant refused a value — see
 *  `src/generator/typescript/value-object-problem.ts`.  With the domain-floor
 *  code carriage on the base `DomainError` owns `code`/`pointer`,
 *  so the subclass hands them up instead of declaring its own. */
function valueObjectInvariantErrorTs(domainFloorCodes: boolean): string {
  return domainFloorCodes
    ? `/** A value object's invariant refused a value.  A DomainError, so
 *  every catch still classifies it; the routers answer it with the domain-floor
 *  status PLUS one RFC 7807 errors[] entry carrying the rule's message and, for
 *  a named rule, its identity-key code. */
export class ValueObjectInvariantError extends DomainError {
  readonly valueObject: string;
  constructor(valueObject: string, message: string, code?: string, params?: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))}) {
    super(message, "invariant", code, "", params);
    this.name = "ValueObjectInvariantError";
    this.valueObject = valueObject;
  }
}
`
    : `/** A value object's invariant refused a value.  A DomainError, so
 *  every catch still classifies it; the routers answer it with the domain-floor
 *  status PLUS one RFC 7807 errors[] entry carrying the rule's message and, for
 *  a named rule, its identity-key code. */
export class ValueObjectInvariantError extends DomainError {
  readonly valueObject: string;
  readonly code: string | undefined;
  readonly params: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))} | undefined;
  constructor(valueObject: string, message: string, code?: string, params?: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))}) {
    super(message, "invariant");
    this.name = "ValueObjectInvariantError";
    this.valueObject = valueObject;
    this.code = code;
    this.params = params;
  }
}
`;
}

/** `DomainErrorKind` — which rung of the domain floor refused a call, carried
 *  apart from the message text because a rule's own text replaces the
 *  derived sentence. */
const DOMAIN_ERROR_KIND_TS = `/** Which rung of the domain floor refused a call: a \`precondition\` of the
 *  operation, or an \`invariant\` of the aggregate / part / value object.  It is
 *  carried apart from the message, which a rule's own text replaces. */
export type DomainErrorKind = "precondition" | "invariant";

`;

/** The base `DomainError`.  It carries the refusing rung as `kind`; with the
 *  domain-floor code carriage on a named invariant / field
 *  check / precondition also throws its wire `<Ctx>.<Owner>.rule.<name>` code and RFC 6901
 *  pointer along with the text. */
function domainErrorTs(domainFloorCodes: boolean): string {
  return domainFloorCodes
    ? `${DOMAIN_ERROR_KIND_TS}export class DomainError extends Error {
  /** The rung that refused; undefined for a DomainError thrown outside the
   *  precondition / invariant floor. */
  readonly kind: DomainErrorKind | undefined;
  /** A named rule's \`<Ctx>.<Owner>.rule.<name>\` code — the same one the wire rung carries —
   *  and the RFC 6901 pointer its domain-floor \`errors[]\` entry names.
   *  Undefined for an unnamed rule. */
  readonly code: string | undefined;
  readonly pointer: string | undefined;
  /** The values of the identifiers the rule reads — the wire \`params\` a
   *  client fills the rule's message placeholders from. */
  readonly params: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))} | undefined;
  /** The refusal's wire class code: the domain floor, or the
   *  arithmetic-overflow class a checked integer result raises. */
  readonly problemCode: string;
  constructor(message: string, kind?: DomainErrorKind, code?: string, pointer?: string, params?: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))}, problemCode: string = ${JSON.stringify(wireCode("domain-floor"))}) {
    super(message);
    this.name = "DomainError";
    this.kind = kind;
    this.code = code;
    this.pointer = pointer;
    this.params = params;
    this.problemCode = problemCode;
  }
  /** Integer arithmetic in domain code left its declared range. */
  static arithmeticOverflow(): DomainError {
    return new DomainError(${JSON.stringify(wireFixedDetail("arithmetic-overflow"))}, undefined, undefined, undefined, undefined, ${JSON.stringify(wireCode("arithmetic-overflow"))});
  }
  /** Two Money values of different currencies met (\`currency-mismatch\`). */
  static currencyMismatch(): DomainError {
    return new DomainError(${JSON.stringify(wireFixedDetail("currency-mismatch"))}, undefined, undefined, undefined, undefined, ${JSON.stringify(wireCode("currency-mismatch"))});
  }
}
`
    : `${DOMAIN_ERROR_KIND_TS}export class DomainError extends Error {
  /** The rung that refused; undefined for a DomainError thrown outside the
   *  precondition / invariant floor. */
  readonly kind: DomainErrorKind | undefined;
  /** The refusal's wire class code: the domain floor, or the
   *  arithmetic-overflow class a checked integer result raises. */
  readonly problemCode: string;
  constructor(message: string, kind?: DomainErrorKind, problemCode: string = ${JSON.stringify(wireCode("domain-floor"))}) {
    super(message);
    this.name = "DomainError";
    this.kind = kind;
    this.problemCode = problemCode;
  }
  /** Integer arithmetic in domain code left its declared range. */
  static arithmeticOverflow(): DomainError {
    return new DomainError(${JSON.stringify(wireFixedDetail("arithmetic-overflow"))}, undefined, ${JSON.stringify(wireCode("arithmetic-overflow"))});
  }
  /** Two Money values of different currencies met (\`currency-mismatch\`). */
  static currencyMismatch(): DomainError {
    return new DomainError(${JSON.stringify(wireFixedDetail("currency-mismatch"))}, undefined, ${JSON.stringify(wireCode("currency-mismatch"))});
  }
}
`;
}

/** `domainFloorProblem` — the domain-floor `errors[]` answer: a value object's
 *  invariant refused inside a body and, with the code carriage on, a
 *  NAMED invariant / check / precondition tripped at the domain floor.
 *  ONE serializer for both — the entry shape is the same. */
function domainFloorProblemTs(valueObjectInvariants: boolean, domainFloorCodes: boolean): string {
  const guard = domainFloorCodes
    ? valueObjectInvariants
      ? "if (!(err instanceof DomainError) || (!(err instanceof ValueObjectInvariantError) && err.code === undefined)) return undefined;"
      : "if (!(err instanceof DomainError) || err.code === undefined) return undefined;"
    : "if (!(err instanceof ValueObjectInvariantError)) return undefined;";
  const pointer = domainFloorCodes ? 'err.pointer ?? ""' : '""';
  return `
/** The domain-floor answer with ONE RFC 7807 errors[] entry — the shape the
 *  wire rung gives a request member, for a refusal the wire could not see:
 *  a value object a domain BODY built (an operation, a workflow, a handler —
 *  not the request body, whose value objects the request schema already
 *  checked)${domainFloorCodes ? ", or a NAMED invariant / check / precondition tripped at the domain\n *  floor" : ""}.  The entry carries the rule's message, the same code the wire
 *  rung carries (its identity key, or the generic key of an unnamed rule) and
 *  the values the rule read as \`params\`; the body's own \`code\` is the
 *  rule's too, since its \`detail\` is the rule's text.  The pointer is the
 *  rule's ("/<field>" for a single-field rule) or "" — the whole request.
 *  Anything else answers undefined and the caller's own arm runs. */
export function domainFloorProblem(c: Context, err: unknown, status: number, title: string): Response | undefined {
  ${guard}
  const traceId = c.get("requestId") ?? "";
  const code = err.code ?? ${JSON.stringify(wireCode("domain-floor"))};
  const params = err.params;
  const entry = { pointer: ${pointer}, message: err.message, code, ...(params ? { params } : {}) };
  return ${ref(tsNamed(NODE_MODULES.wire, "answerProblem"))}(c, status as ${wireStatus("field-invalid")}, { title, detail: err.message, code, params, errors: [entry] }, { "x-request-id": traceId });
}
`;
}

/** `emitConcurrency` is true when some aggregate in scope declares the
 *  `versioned` capability (optimistic concurrency) — only then does the
 *  repository save's guarded write have anything to throw, so a
 *  concurrency-free project's `domain/errors.ts` stays byte-identical.
 *  `emitNotImplemented` is the same kind of gate for `NotImplementedError`:
 *  only an `extern` operation's or `extern` handler's scaffold-once stub raises it.
 *  `emitValueObjectInvariant` gates `ValueObjectInvariantError` the same way. */
function errorsTs(
  emitConcurrency: boolean,
  emitNotImplemented: boolean,
  emitValueObjectInvariant = false,
  emitDomainFloorCodes = false,
  emitSavePrecondition = false,
  emitReferencedInUse = false,
): string {
  // `message` names the failed gate and feeds the `forbidden` log line every
  // onError arm writes; `detail` is what the 403 BODY says.  The gate is DSL
  // source, so the body never carries it, under any verifier.
  const forbiddenDetailInit = JSON.stringify(CONSTANT_FORBIDDEN_DETAIL);
  return `// Auto-generated.
${domainErrorTs(emitDomainFloorCodes)}${emitValueObjectInvariant ? valueObjectInvariantErrorTs(emitDomainFloorCodes) : ""}export class AggregateNotFoundError extends Error {
  constructor(message: string) { super(message); this.name = "AggregateNotFoundError"; }
}
/** Authorization failure — raised by \`requires\` expressions in
 *  operation / workflow bodies when the resolved currentUser
 *  doesn't satisfy the gate.  The per-route catch maps this to
 *  HTTP 403 (Forbidden).
 *
 *  \`message\` names the failed gate and goes to the \`forbidden\` log line;
 *  \`detail\` is the 403 body's \`detail\` — the constant \`Forbidden\`: the
 *  predicate is internal and stays in the server log. */
export class ForbiddenError extends Error {
  readonly detail: string;
  constructor(message: string) { super(message); this.name = "ForbiddenError"; this.detail = ${forbiddenDetailInit}; }
}
/** State-gate failure — raised when an operation's 'when' predicate
 *  (the canCommand gate, criterion.md use site 2) evaluates false
 *  against the loaded aggregate.  The per-route catch maps this to
 *  HTTP 409 (Conflict — the request is well-formed and authorized,
 *  but the aggregate's current state disallows it). */
export class DisallowedError extends Error {
  constructor(message: string) { super(message); this.name = "DisallowedError"; }
}
${
  emitNotImplemented
    ? `/** An \`extern\` seam whose hand-written body was never filled in — the
 *  scaffold-once stub in \`domain/<agg>.ts\` still throws.  That is not a server
 *  FAULT: the request was fine and the route exists, the implementation is
 *  simply absent, which is exactly what RFC 9110 §15.6.2 reserves 501 for.  The
 *  per-router catch maps it to 501 carrying this message (the file to fill in),
 *  instead of the generic 500 \`"internal"\` that told the operator nothing. */
export class NotImplementedError extends Error {
  constructor(message: string) { super(message); this.name = "NotImplementedError"; }
}
`
    : ""
}/** Wraps an exception thrown by a user-supplied extern handler.  The
 *  per-router \`app.onError\` maps this to a 500 envelope that names
 *  the offending op + aggregate, instead of the bare
 *  \`{ "error": "internal" }\` operators see when the same throw
 *  bubbles unwrapped.  Domain-layer errors raised by the user
 *  handler (DomainError, ForbiddenError, AggregateNotFoundError)
 *  are NOT wrapped — they bubble through and the router maps them
 *  to their usual status codes. */
export class ExternHandlerError extends Error {
  readonly opName: string;
  readonly aggName: string;
  readonly cause: unknown;
  constructor(opName: string, aggName: string, cause: unknown) {
    const inner = cause instanceof Error ? cause.message : String(cause);
    super(\`Extern handler '\${opName}' on '\${aggName}' threw: \${inner}\`);
    this.name = "ExternHandlerError";
    this.opName = opName;
    this.aggName = aggName;
    this.cause = cause;
  }
}
${
  emitConcurrency
    ? `/** Optimistic-concurrency conflict — raised by the repository's guarded
 *  write when a \`versioned\` aggregate's expected version no longer
 *  matches the stored row (another request won the race).  The per-router
 *  catch maps this to HTTP 409 (Conflict), distinct from the \`disallowed\`
 *  state-gate 409 — a dashboard can tell "stale write" from "state gate"
 *  apart via the \`conflict\` vs \`disallowed\` log event. */
export class ConcurrencyError extends Error {
  constructor(aggregate: string, id: string) {
    super(\`\${aggregate} \${id} ${wireSentence("version-conflict").suffix}\`);
    this.name = "ConcurrencyError";
  }
}
`
    : ""
}${
  emitSavePrecondition
    ? `/** A save-time precondition failed — raised by the repository's guarded
 *  write when its \`UPDATE … WHERE\` / \`DELETE … WHERE\` matched no row, so
 *  the stored row no longer satisfies the declared predicate.  \`error\` is
 *  the declared error's name; the per-router catch answers it with that
 *  error's resolved status. */
export class SavePreconditionError extends Error {
  readonly error: string;
  constructor(error: string, aggregate: string, id: string) {
    super(\`\${aggregate} \${id} failed its save-time precondition (\${error})\`);
    this.name = "SavePreconditionError";
    this.error = error;
  }
}
`
    : ""
}${
  emitReferencedInUse
    ? `/** A delete the request asked for hit a row another row still names (its
 *  foreign key is \`ON DELETE RESTRICT\`) — raised by a command handler's
 *  \`Repo.remove(o)\`.  The per-router catch answers it with the resolved
 *  \`ReferencedInUse\` status; \`message\` is the problem detail. */
export class ReferencedInUseError extends Error {
  constructor(aggregate: string) {
    super(\`${referencedDeleteAnswer().detail("${aggregate}")}\`);
    this.name = "ReferencedInUseError";
  }
}
`
    : ""
}`;
}

/** Shared HTTP error shape — RFC 7807 ProblemDetails with the §3.2 `errors[]`
 *  extension for per-field validation failures.  See
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/validation-error-extension.md.
 *
 *  Emitted once per project at `http/problem-details.ts`; the three router
 *  files (`http/<agg>.ts`, `http/workflows.ts`) import the
 *  `ProblemDetails` Zod schema (for OpenAPI declarations) and the
 *  `defaultHook` (passed to `new OpenAPIHono({ defaultHook })` so Zod parse
 *  failures translate to 422 ProblemDetails with per-field `errors[]`
 *  consumed by the frontend ACL's `applyServerErrors`). */
export function problemDetailsTs(
  versioned: boolean,
  valueObjectInvariants = false,
  domainFloorCodes = false,
  /** The `[route segment, params.type]` pairs of the aggregates served here
   *  (`aggregateRouteTypes`): a refusal answered on one's routes carries its
   *  identity key. */
  routeTypes: readonly (readonly [string, string])[] = [],
  /** A served `send` route binds a field to the raw body (`readRawBody`). */
  rawBody = false,
  /** A served route has a `reply { … }` block (`replyWith`). */
  reply = false,
  /** The app limits request bodies (`limitBody`). */
  limits = rawBody,
): string {
  // The codes whose body carries `params.type` (`wireParams`).
  const typedCodes = WIRE_REJECTION_CLASSES.filter((cls) => wireParams(cls).includes("type")).map(
    (cls) => JSON.stringify(wireCode(cls)),
  );
  const errorImports = [
    domainFloorCodes ? "DomainError" : null,
    valueObjectInvariants ? "ValueObjectInvariantError" : null,
  ].filter((n): n is string => n !== null);
  return `// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
${errorImports.length > 0 ? `import { ${errorImports.join(", ")} } from "${NODE_MODULES.errors}";\n` : ""}${valueObjectInvariants || domainFloorCodes ? domainFloorProblemTs(valueObjectInvariants, domainFloorCodes) : ""}
/** The wire schema for a \`guid\`-valued id — the canonical dashed-hex uuid
 *  form, and nothing more.
 *
 *  This is the SHARED cross-backend shape, not a Hono choice: Python's
 *  \`Path(pattern=…)\`, .NET's \`Guid\` binding, Java's \`UUID.fromString\` and
 *  Phoenix's \`Ecto.UUID.cast\` all accept exactly these 32 hex digits in this
 *  layout, and so does Postgres's \`uuid\` type — which is the point, since the
 *  reason this is validated at the edge at all is to keep a non-uuid from
 *  reaching the driver as a 500.
 *
 *  It replaces \`z.string().uuid()\`, which additionally enforced RFC 4122's
 *  VERSION and VARIANT nibbles.  Those nibbles are meaningless to every
 *  consumer above — Postgres stores and compares the id either way — so the
 *  only ids the stricter form rejected were ones that would have produced a
 *  correct 404, turned into a 422 instead.  That made the documented
 *  \`toThrow(404)\` contract depend on which placeholder uuid the author happened
 *  to type: \`ffffffff-…\` answered 404 while \`00000000-0000-0000-0000-0000000000ff\`
 *  and \`deadbeef-dead-beef-dead-beefdeadbeef\` answered 422 — on Hono only.
 *
 *  \`format: uuid\` is preserved for the spec (the paramTypeDiffs parity
 *  dimension compares \`type\` + \`format\`); the regex additionally publishes
 *  \`pattern\`, which is what Python already published, so the two specs now
 *  agree where they previously differed.
 *
 *  A miss answers \`${fieldFixedMessage("malformed-id")}\` — the regex itself never
 *  reaches the client. */
export const UuidString = z
  .string()
  .regex(${UUID_WIRE_REGEX_LITERAL}, ${JSON.stringify(fieldFixedMessage("malformed-id"))})
  .openapi({ format: "uuid" });

/** RFC 7807 ProblemDetails body — the base 5 spec fields plus the §3.2
 *  \`errors[]\` extension (per-field \`{ pointer, message, code, params }\`
 *  array) that the runtime emits on 422 validation responses, plus the
 *  \`code\` / \`params\` extension members every refusal carries: \`code\` is
 *  the catalog key a client localizes the refusal by, \`params\` the values
 *  its message names.  \`title\` / \`detail\` / \`message\` stay English.
 *  Consumed by the frontend ACL's \`applyServerErrors\`.
 *  All fields nullable / optional — base 5 per the spec core; \`errors\` is
 *  only present on 422 validation responses. */
export const ProblemDetails = z.object({
  type: z.string().nullish(),
  title: z.string().nullish(),
  status: z.number().int().nullish(),
  detail: z.string().nullish(),
  instance: z.string().nullish(),
  code: z.string().nullish(),
  params: z.record(z.string(), z.unknown()).nullish(),
  errors: z.array(z.object({ pointer: z.string(), message: z.string(), code: z.string().nullish(), params: z.record(z.string(), z.unknown()).nullish() })).nullish(),
}).openapi("ProblemDetails");

/** RFC 6901 JSON pointer from a Zod issue path.  Empty path → empty
 *  pointer (\`""\`, "the whole document").  Segments are slash-joined;
 *  literal \`~\` and \`/\` inside a segment are escaped to \`~0\` / \`~1\`. */
function pointerOf(path: ReadonlyArray<PropertyKey>): string {
  if (path.length === 0) return "";
  return "/" + path.map((segment) =>
    typeof segment === "string"
      ? segment.replace(/~/g, "~0").replace(/\\//g, "~1")
      : String(segment),
  ).join("/");
}

/** Is the issue a MISSING required field — its key absent from the request
 *  input, or present as \`null\` where the type refuses null (a merge-patch
 *  update cannot remove a required field)?  Either answers the sentence
 *  every backend sends for it instead of zod's type-mismatch sentence
 *  ("expected string, received undefined"). */
function isMissing(input: unknown, issue: { path: ReadonlyArray<PropertyKey>; code?: string }): boolean {
  const path = issue.path;
  if (path.length === 0) return false;
  // A rule's own \`refine\` issue (\`label != null when op == Equals\`) names the
  // field it points at, not a missing key: it keeps the rule's code, as on the
  // other four backends, even when the key was left out.
  if (issue.code === "custom") return false;
  let node: unknown = input;
  for (const segment of path.slice(0, -1)) {
    if (node === null || typeof node !== "object") return false;
    node = (node as Record<PropertyKey, unknown>)[segment];
  }
  if (node === null || typeof node !== "object") return false;
  const key = path[path.length - 1]!;
  if (!(key in node)) return true;
  return issue.code === "invalid_type" && (node as Record<PropertyKey, unknown>)[key] === null;
}

/** \`"<field> ${fieldSentenceSuffix("missing")}"\` for a missing key — the field is the
 *  path's last segment, the key \`isMissing\` found missing. */
function missingFieldMessage(path: ReadonlyArray<PropertyKey>): string {
  return \`\${String(path[path.length - 1])} ${fieldSentenceSuffix("missing")}\`;
}


/** The zod issue \`params\` the app's own checks attach: the catalog code of the
 *  refusal (\`${TS_RUNTIME.issueCode}\`), the values its message names (\`${TS_RUNTIME.issueValues}\`), or —
 *  for a named rule — the request members it reads (\`${TS_RUNTIME.issueReads}\`), read off
 *  the object the rule judged (the issue's parent when \`${TS_RUNTIME.issuePointed}\`). */
interface IssueParams {
  ${TS_RUNTIME.issueCode}?: string;
  ${TS_RUNTIME.issueValues}?: Record<string, unknown>;
  ${TS_RUNTIME.issueReads}?: readonly string[];
  ${TS_RUNTIME.issuePointed}?: boolean;
}

interface ZodIssueLike {
  path: ReadonlyArray<PropertyKey>;
  code?: string;
  message: string;
  params?: IssueParams;
}

/** The zod issue codes that mean the JSON value has the wrong type or shape. */
const TYPE_MISMATCH_ISSUES: ReadonlySet<string> = new ${jsGlobal("Set")}(["invalid_type", "invalid_value", "invalid_union", "unrecognized_keys"]);

/** The ruled sentences a query/path value that does not parse as its declared
 *  type answers with — set on the query schemas, read back here as the code. */
const QUERY_MISMATCH_MESSAGES: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(Object.values(QUERY_PARAM_MISMATCH_MESSAGES))});

/** The value at \`path\` in the request input, or undefined. */
function valueAt(input: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let node: unknown = input;
  for (const segment of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<PropertyKey, unknown>)[segment];
  }
  return node;
}

/** The \`errors[].code\` of an issue — the catalog key a client localizes it
 *  by: the code a check attached, else the field reason read off what
 *  zod found.  A declared field limit carries its own (\`field.min\`, …). */
function issueCode(issue: ZodIssueLike): string {
  if (issue.params?.${TS_RUNTIME.issueCode}) return issue.params.${TS_RUNTIME.issueCode};
  if (issue.message === ${JSON.stringify(fieldFixedMessage("malformed-id"))}) return ${JSON.stringify(fieldCode("malformed-id"))};
  if (issue.message === ${JSON.stringify(fieldFixedMessage("integer-range"))}) return ${JSON.stringify(fieldCode("integer-range"))};
  if (QUERY_MISMATCH_MESSAGES.has(issue.message)) return ${JSON.stringify(fieldCode("type-mismatch"))};
  if (TYPE_MISMATCH_ISSUES.has(issue.code ?? "")) return ${JSON.stringify(fieldCode("type-mismatch"))};
  return ${JSON.stringify(fieldCode("rule"))};
}

/** The \`errors[].params\` of an issue — the values its message names.  They are
 *  read off the parsed request, so they pass \`echoedParams\`. */
function issueParams(input: unknown, issue: ZodIssueLike): ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))} | undefined {
  const params = issue.params;
  if (params?.${TS_RUNTIME.issueValues}) return ${ref(tsNamed(NODE_MODULES.problemParamsType, "echoedParams"))}(params.${TS_RUNTIME.issueValues});
  if (issue.message === ${JSON.stringify(fieldFixedMessage("integer-range"))}) return ${JSON.stringify(INTEGER_RANGE_PARAMS)};
  if (!params?.${TS_RUNTIME.issueReads} || params.${TS_RUNTIME.issueReads}.length === 0) return undefined;
  const owner = valueAt(input, params.${TS_RUNTIME.issuePointed} ? issue.path.slice(0, -1) : issue.path);
  if (owner === null || typeof owner !== "object") return undefined;
  const named: Record<string, unknown> = {};
  for (const name of params.${TS_RUNTIME.issueReads}) named[name] = (owner as Record<string, unknown>)[name];
  return ${ref(tsNamed(NODE_MODULES.problemParamsType, "echoedParams"))}(named);
}

/** Default Zod-validation hook.  When a route's request validator
 *  rejects input, this fires before the handler runs and produces a 422
 *  ProblemDetails with the per-field \`errors[]\` extension.  The shape
 *  is the contract consumed by the frontend ACL — see
 *  apply-server-errors.ts in the generated React project.
 *
 *  Validation failures get 422 (Unprocessable Entity, RFC 7807 standard
 *  for input-shape errors).  Domain-rule violations carried by
 *  DomainError ALSO emit 422 via the router's \`app.onError\` catch-all:
 *  both are well-formed requests the
 *  server refuses on SEMANTIC grounds, which is what RFC 9110 reserves 422
 *  for, and it makes the denial ladder identical on all five backends.  400
 *  stays for a genuinely malformed/unparseable request.
 *
 *  Each entry's \`message\` stays English; its \`code\` (and \`params\`) is what
 *  a client localizes it by. */
export function defaultHook(result: { success: boolean; data?: unknown; error?: { issues: ReadonlyArray<ZodIssueLike> } }, c: Context): Response | undefined {
  if (result.success) return undefined;
  const traceId = c.get("requestId") ?? "";
  const errors = (result.error?.issues ?? []).map((issue) => {
    const pointer = pointerOf(issue.path);
    if (isMissing(result.data, issue)) {
      return { pointer, message: missingFieldMessage(issue.path), code: ${JSON.stringify(fieldCode("missing"))} };
    }
    const params = issueParams(result.data, issue);
    return { pointer, message: issue.message, code: issueCode(issue), ...(params ? { params } : {}) };
  });
  return ${ref(tsNamed(NODE_MODULES.wire, "answerProblem"))}(
    c,
    ${wireStatus("field-invalid")},
    {
      title: ${JSON.stringify(wireTitle("field-invalid"))},
      detail: ${JSON.stringify(wireFixedDetail("field-invalid"))},
      code: ${JSON.stringify(wireCode("field-invalid"))},
      errors,
    },
    { "x-request-id": traceId },
  );
}

${
  versioned
    ? `/** The entity-tag for a versioned aggregate's current state (RFC 9110 §8.8.3).
 *  A strong tag, quoted — an ETag is a QUOTED string, and the quotes are part
 *  of the value on the wire. */
export function versionETag(version: number): string {
  return \`"\${version}"\`;
}

/** The client's expected version from an \`If-Match\` request header (RFC 9110
 *  §13.1.1), or \`current\` when the header is absent.
 *
 *  An entity-tag is a QUOTED string, so \`Number(ifMatch)\` cannot read one:
 *  \`If-Match: "3"\` would be NaN, match no row, and answer a client that sent
 *  back its own ETag with a spurious 409.
 *
 *  Accepted: \`*\` (RFC: "any current representation" — no precondition, so the
 *  just-loaded version stands), a strong tag \`"3"\`, a weak tag \`W/"3"\`, and
 *  a bare \`3\`.  Anything else is a client error. */
export function parseIfMatch(header: string | undefined, current: number): number {
  if (header === undefined) return current;
  const raw = header.trim();
  if (raw === ${JSON.stringify(IF_MATCH_ANY)}) return current;
  const match = /${IF_MATCH_PATTERN}/.exec(raw);
  if (match === null) {
    throw new HTTPException(${wireStatus("malformed-if-match")}, {
      message: \`${wireSentence("malformed-if-match").prefix}\${header}\`,
    });
  }
  return Number(match[1] ?? match[2]);
}
`
    : ""
}
/** Factory: \`new OpenAPIHono()\` with the validation \`defaultHook\` pre-wired.
 *  Routers import this instead of constructing OpenAPIHono directly so the
 *  hook is always installed without per-router boilerplate. */
export function newApp(): OpenAPIHono {
  return new OpenAPIHono({ defaultHook });
}

/** Reason phrases (RFC 9110 §15 / the IANA registry) for the statuses THIS
 *  layer raises: 404 and 500 directly, plus the ones a hono \`HTTPException\`
 *  carries through \`frameworkProblem\` (a malformed body, a method mismatch)
 *  and the authz ladder's 401/403/409/422.
 *
 *  Not node's \`STATUS_CODES\`: the same bundle also runs in a browser worker,
 *  where \`node:http\` resolves to an empty module.
 *
 *  The values are node's verbatim.  A status outside this set falls back to
 *  "Error", as node's own table does for a code it doesn't carry. */
const REASON_PHRASES: Record<number, string> = {
${REASON_PHRASE_STATUSES.map((st) => `  ${st}: ${JSON.stringify(frameworkReasonPhrase(st))},`).join("\n")}${limits ? `\n  ${RAW_BODY_TOO_LARGE}: ${JSON.stringify(reasonPhrase(RAW_BODY_TOO_LARGE))},` : ""}
};

/** RFC 7807 body for a fault the FRAMEWORK raised — one no domain error class
 *  describes: an unmatched route, a body hono itself refused to parse, an
 *  aborted request.  Without it such a fault leaves the wire two ways: never
 *  reaching a router (hono's default \`text/plain\` 404), or reaching one and
 *  falling past every domain arm into the generic 500 — reporting a CLIENT
 *  fault as a server fault.  Both are a second error contract on a wire that
 *  already committed to \`application/problem+json\`.  Shared by host/app.ts's
 *  root handlers and every router's \`HTTPException\` arm so they can't drift. */
export function frameworkProblemFields(status: number, detail: string): { title: string; detail: string; code: string } {
  const title = REASON_PHRASES[status] ?? "Error";
  // A 415 reads the same whether hono's own media-type gate or
  // \`requireJsonContentType\` raised it.
  const said = status === ${wireStatus("unsupported-media-type")} ? ${JSON.stringify(wireFixedDetail("unsupported-media-type"))} : detail;
  return { title, detail: said, code: frameworkCode(status, detail) };
}

/** The same refusal as a body, for a middleware that has no route to answer on. */
export function frameworkProblemBody(status: number, detail: string, instance: string): string {
  const { title, detail: said, code } = frameworkProblemFields(status, detail);
  return JSON.stringify({ type: "about:blank", title, status, detail: said, instance, code });
}

/** The aggregate each \`/api/<segment>\` route serves: a refusal answered for one
 *  carries its identity key as \`params.type\`. */
const AGGREGATE_TYPES: ReadonlyMap<string, string> = new Map<string, string>([${routeTypes.map(([seg, type]) => `\n  [${JSON.stringify(seg)}, ${JSON.stringify(type)}],`).join("")}${routeTypes.length > 0 ? "\n" : ""}]);

/** The codes of the refusals that concern one aggregate. */
const TYPED_CODES: ReadonlySet<string> = new ${jsGlobal("Set")}([${typedCodes.join(", ")}]);

/** A refusal body's \`params\` member: the values given, else — for a refusal
 *  that concerns one aggregate — the identity key of the aggregate the request
 *  path addresses; absent when there is neither. */
export function problemParams(code: string, path: string, params?: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))}): { params?: ${refType(tsNamed(NODE_MODULES.problemParamsType, "ProblemParams"))} } {
  if (params) return { params };
  if (!TYPED_CODES.has(code)) return {};
  const segments = path.split("/").filter((s) => s !== "");
  const at = segments[0] === "api" ? 1 : 0;
  const type = segments.length > at ? AGGREGATE_TYPES.get(segments[at]!) : undefined;
  return type === undefined ? {} : { params: { type } };
}

/** The wire \`code\` of a fault the framework raised, by its status — the one
 *  400 a header raises is told apart from a malformed body by its sentence. */
function frameworkCode(status: number, detail: string): string {
  if (status === ${wireStatus("malformed-body")}) {
    return detail.startsWith(${JSON.stringify(wireSentence("malformed-if-match").prefix)}) ? ${JSON.stringify(wireCode("malformed-if-match"))} : ${JSON.stringify(wireCode("malformed-body"))};
  }
  return FRAMEWORK_CODES[status] ?? ${JSON.stringify(wireCode("internal"))};
}

const FRAMEWORK_CODES: Record<number, string> = {
${(["no-route", "method-not-allowed", "unsupported-media-type", "unauthenticated", "forbidden", "field-invalid"] as const).map((cls) => `  ${wireStatus(cls)}: ${JSON.stringify(wireCode(cls))},`).join("\n")}${limits ? `\n  ${RAW_BODY_TOO_LARGE}: ${JSON.stringify(RAW_BODY_TOO_LARGE_CODE)},` : ""}
};

/** Hono's OWN \`json\` media-type predicate (\`hono/validator/validator.ts\`'s
 *  \`jsonRegex\`), mirrored character-for-character apart from two redundant
 *  escapes Biome rejects (\`[a-z-\\.]\` → \`[a-z-.]\`, \`\\=\` → \`=\`; both match
 *  identically).  It has to be the SAME test: the zod validator runs only when
 *  this matches, so any wider guard would wave through a request whose body was
 *  never validated — which is exactly the fault below.  Re-check it when the
 *  pinned hono minor moves. */
const JSON_MEDIA_TYPE = /^application\\/([a-z-.]+\\+)?json(;\\s*[a-zA-Z0-9\\-]+=([^;]+))*$/;

/** Media-type gate for a body-carrying route — RFC 9110 §15.5.16.
 *
 *  Hono's zod validator is CONTENT-TYPE GATED: with an absent or foreign
 *  \`Content-Type\` it silently skips validation instead of failing it, so the
 *  shared 422 \`defaultHook\` never fires and \`c.req.valid("json")\` hands the
 *  handler \`undefined\` — which then dereferences it and 500s.  A skipped validator must therefore be an explicit refusal, not a
 *  fall-through: every body-carrying handler calls this FIRST.
 *
 *  415 is the declared answer (\`src/ir/util/openapi-errors.ts\` puts it in the
 *  create / operation / workflow response set on all five backends, matching
 *  what ASP.NET, Spring and Plug.Parsers already answer), so the published
 *  contract covers it.  Thrown rather than returned so the router's existing
 *  \`HTTPException\` arm renders it as the same \`application/problem+json\` body
 *  every other framework fault uses. */
export function requireJsonContentType(c: Context): void {
  const contentType = c.req.header("Content-Type");
  if (contentType && JSON_MEDIA_TYPE.test(contentType)) return;
  throw new HTTPException(${wireStatus("unsupported-media-type")}, { message: ${JSON.stringify(wireFixedDetail("unsupported-media-type"))} });
}

/** Does this request carry no content at all?  Read from the framing headers
 *  when they answer it (\`Content-Length: 0\`, or a non-zero length), and from
 *  the body itself otherwise — a chunked request and an in-process
 *  \`app.fetch(new Request(…))\` both arrive without a length. */
async function hasNoContent(raw: Request): Promise<boolean> {
  if (raw.body === null) return true;
  const length = raw.headers.get("Content-Length");
  if (length !== null) return Number(length) === 0;
  return (await raw.clone().arrayBuffer()).byteLength === 0;
}

/** An EMPTY request body is the empty JSON object — on every body-carrying
 *  route, before any validator runs.
 *
 *  A command with no parameters has nothing to send, so a client that sends
 *  nothing (\`curl -X POST …/confirm\`, a \`fetch\` with no \`body\`) must be
 *  answered exactly as \`{}\` would be: 2xx for \`operation confirm()\`, the
 *  same 422 \`errors[]\` a \`{}\` earns where a field is required.  Without
 *  this the media-type gate refuses the header-less request with 415 and the
 *  JSON validator refuses \`Content-Type: application/json\` with zero bytes
 *  as malformed (400) — two different answers for one request that carries
 *  no defect.
 *
 *  Only an absent or JSON \`Content-Type\` is normalised.  A foreign media type
 *  is still the caller's declared intent, and keeps its 415 whether or not
 *  any bytes follow it — the answer hono's own media-type gate, Spring and
 *  ASP.NET give. */
export const emptyBodyAsEmptyObject: MiddlewareHandler = async (c, next) => {
  const method = c.req.method;
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    const contentType = c.req.header("Content-Type");
    const raw = c.req.raw;
    if ((!contentType || JSON_MEDIA_TYPE.test(contentType)) && (await hasNoContent(raw))) {
      const headers = new Headers(raw.headers);
      headers.set("Content-Type", "application/json");
      headers.delete("Content-Length");
      c.req.raw = new Request(raw.url, { method, headers, body: "{}", signal: raw.signal });${rawBody ? "\n      emptiedBodies.add(c.req.raw);" : ""}
    }
  }
  await next();
};
${limits ? LIMIT_BODY_TS : ""}${rawBody ? RAW_BODY_TS : ""}${reply ? REPLY_TS : ""}`;
}

/** The answer of a route with a \`reply { … }\` block: the result record laid on
 *  the response by its reply plan (\`routeReplyPlan\`).  A header-bound field
 *  absent from the record sends no header.  The attachment's file name is
 *  quoted with the characters a quoted string cannot carry replaced, and also
 *  sent percent-encoded (RFC 6266). */
const REPLY_TS = `
/** A same-origin path, or an absolute URL on the request's origin or a
 *  declared one.  A scheme-relative \`//host\` is another origin. */
function redirectAllowed(c: Context, target: string, origins: string[]): boolean {
  if (target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/\\\\")) return true;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  return url.origin === new URL(c.req.url).origin || origins.includes(url.origin);
}

export function replyWith(
  c: Context,
  answer: ${refType(tsNamed(NODE_MODULES.wire, "Wire"))}<object>,
  status: number,
  spec: {
    raw?: { field: string; mediaType: string; bytes: boolean };
    headers: [field: string, header: string][];
    attachment?: string;
    /** A redirect: the origins its Location may name beyond the request's own. */
    redirect?: { origins: string[] };
  },
): Response {
  const value = answer as unknown as Record<string, unknown>;
  const headers: Record<string, string> = {};
  const rest: Record<string, unknown> = { ...value };
  for (const [field, header] of spec.headers) {
    const v = value[field];
    if (v != null) headers[header] = String(v);
    delete rest[field];
  }
  if (spec.attachment) {
    const name = String(value[spec.attachment] ?? "");
    headers["content-disposition"] = \`attachment; filename="\${name.replace(/["\\\\\\r\\n]/g, "_")}"; filename*=UTF-8''\${encodeURIComponent(name)}\`;
    delete rest[spec.attachment];
  }
  if (spec.redirect) {
    // A Location outside the allowed origins is an open redirect: refused.
    if (!redirectAllowed(c, headers["location"] ?? "", spec.redirect.origins)) {
      c.get("log")?.error({ event: "redirect_not_allowed", status: ${wireStatus("internal")} });
      return ${ref(tsNamed(NODE_MODULES.wire, "answerProblem"))}(c, ${wireStatus("internal")}, { title: ${JSON.stringify(wireTitle("internal"))}, detail: ${JSON.stringify(wireFixedDetail("internal"))}, code: ${JSON.stringify(REDIRECT_NOT_ALLOWED_CODE)} });
    }
    return c.body(null, status as never, headers);
  }
  if (spec.raw) {
    const body = value[spec.raw.field];
    headers["content-type"] = spec.raw.bytes ? spec.raw.mediaType : \`\${spec.raw.mediaType}; charset=utf-8\`;
    const bytes =
      body instanceof Uint8Array ? body : spec.raw.bytes ? Uint8Array.from(Buffer.from(String(body ?? ""), "base64")) : String(body ?? "");
    return c.body(bytes as never, status as never, headers);
  }
  return c.json(rest, status as never, headers);
}
`;

/** The ceiling every request body stands under (`src/ir/plan/body-limit.ts`). */
const LIMIT_BODY_TS = `
/** Refuses a body over \`maxFor(path)\` bytes with ${RAW_BODY_TOO_LARGE}: by its Content-Length, or by
 *  counting where it has none, and then no more than the maximum is held.
 *  It stands before every reader of the body, the ones ahead of sign-in included. */
export function limitBody(maxFor: (path: string) => number): MiddlewareHandler {
  return async (c, next) => {
    const raw = c.req.raw;
    if (raw.body === null) return next();
    const max = maxFor(c.req.path);
    const tooLarge = (): HTTPException =>
      new HTTPException(${RAW_BODY_TOO_LARGE}, { message: \`The request body is larger than \${max} bytes.\` });
    const length = raw.headers.get("Content-Length");
    if (length !== null) {
      if (Number(length) > max) throw tooLarge();
      return next();
    }
    const reader = raw.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
    c.req.raw = new Request(raw.url, { method: raw.method, headers: raw.headers, body: Buffer.concat(chunks), signal: raw.signal });
    return next();
  };
}
`;

/** The raw-body reader of a route whose binding block binds the body to a
 *  `bytes(max: N)` field.  It reads at most `max` bytes and stops there with
 *  `RAW_BODY_TOO_LARGE` (413), so an over-size body is never buffered whole.  A
 *  body `emptyBodyAsEmptyObject` stood in `{}` for is the empty body it
 *  was, and any media type is accepted: the bytes are the handler's to read. */
const RAW_BODY_TS = `
/** Requests whose empty body \`emptyBodyAsEmptyObject\` replaced with \`{}\`. */
const emptiedBodies = new WeakSet<Request>();

/** The raw request body, read up to \`max\` bytes; one byte more answers
 *  ${RAW_BODY_TOO_LARGE} without reading the rest. */
export async function readRawBody(c: Context, max: number): Promise<Uint8Array> {
  const raw = c.req.raw;
  if (raw.body === null || emptiedBodies.has(raw)) return new Uint8Array(0);
  const tooLarge = (): HTTPException =>
    new HTTPException(${RAW_BODY_TOO_LARGE}, { message: \`The request body is larger than \${max} bytes.\` });
  const length = raw.headers.get("Content-Length");
  if (length !== null && Number(length) > max) throw tooLarge();
  const reader = raw.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/** A multipart part's bytes, read up to \`max\`; a larger file answers
 *  ${RAW_BODY_TOO_LARGE}.  A text part is its UTF-8 bytes. */
export async function readPart(part: unknown, max: number): Promise<Uint8Array> {
  // A file part arrives as a file object (\`size\`, \`arrayBuffer()\`).
  const file = part as { size?: number; arrayBuffer?: () => Promise<ArrayBuffer> };
  const bytes =
    typeof file.arrayBuffer === "function"
      ? (file.size ?? 0) > max
        ? undefined
        : new Uint8Array(await file.arrayBuffer())
      : new TextEncoder().encode(String(part));
  if (bytes === undefined || bytes.byteLength > max)
    throw new HTTPException(${RAW_BODY_TOO_LARGE}, { message: \`The part is larger than \${max} bytes.\` });
  return bytes;
}
`;

/** Provenance lineage types — emitted only when the model declares at
 *  least one `provenanced` field that is actually written.  Each
 *  provenanced write builds a `ProvLineage` referencing the compile-time
 *  rule snapshot `ddd snapshot` writes under `provenance/`; it is stored co-located on the
 *  aggregate row (the `<field>_provenance` jsonb column) and appended to
 *  the `provenance_records` history table inside the operation's save
 *  transaction (see routes-builder). */
const PROVENANCE_TS = `// Auto-generated.
export interface ProvInput { path: string; value: unknown; }

export interface ProvLineage {
  /** Points at the per-write-site rule snapshot \`ddd snapshot\` writes under \`provenance/\`. */
  snapshotId: string;
  target: { type: string; field: string };
  inputs: ProvInput[];
  computedValue: unknown;
}
`;

/** Does a route this deployable serves have a `reply { … }` block? */
function servesReply(system: { deployable: DeployableIR; sys: SystemIR }): boolean {
  return apisServedBy(system.deployable, system.sys.apis).some((api) =>
    api.routes.some((r) => r.binding.kind === "send" && r.binding.reply.length > 0),
  );
}

/** Does a route this deployable serves read bytes off the body (a raw body or
 *  a multipart part)? */
function servesRawBody(system: { deployable: DeployableIR; sys: SystemIR }): boolean {
  return apisServedBy(system.deployable, system.sys.apis).some((api) =>
    api.routes.some(routeTakesRawBody),
  );
}

/** Does this deployable OWN at least one timerSource?  Ownership is derived (the
 *  subdomain's `migrationsOwner`), and it decides two things that must agree: the
 *  `scheduler.ts` emit and — on mikroorm — the `_timer_runs` watermark
 *  entity.  Shared so the two cannot drift. */
function ownsTimers(system: { deployable: DeployableIR; sys: SystemIR }): boolean {
  return ownedTimerSources(system).length > 0;
}

/** Does this deployable own an `every:` timer — the condition for the
 *  `_timer` claim entity on mikroorm (the same module-level condition
 *  under which `buildMigrations` adds the table). */
function ownsIntervalTimers(system: { deployable: DeployableIR; sys: SystemIR }): boolean {
  return ownedTimerSources(system).some((ts) => ts.cadence.kind === "every");
}

/** The timer bookkeeping tables a clock reset clears: a period claimed in the
 *  moved clock's future would otherwise hold the timer back. */
function claimedTimerTables(
  system: { deployable: DeployableIR; sys: SystemIR },
  tables: SystemTables,
): string[] {
  const timers = ownedTimerSources(system);
  return [
    ...(timers.some((t) => t.cadence.kind !== "cron") ? [tables.ref("timer")] : []),
    ...(anyTimerUsesCron(timers) ? [tables.ref("timerRuns")] : []),
  ];
}

function ownedTimerSources(system: { deployable: DeployableIR; sys: SystemIR }): TimerSourceIR[] {
  return (system.sys.timerSources ?? []).filter((ts) => {
    const sub = system.sys.subdomains.find((s) => s.contexts.some((c) => c.name === ts.context));
    return sub?.migrationsOwner === system.deployable.name;
  });
}

/**
 * The Hono backend entry: emits one deployable's project from its hosted
 * contexts.  `system` carries the deployable and its system — the user-claim
 * shape and auth setting (an `auth: required` deployable in a system with a
 * `user` block gets the auth/* package + middleware), the migrations and the
 * resolved style adapter.
 */
export function generateTypeScriptForContexts(
  contexts: EnrichedBoundedContextIR[],
  pins: BackendPins,
  system: {
    deployable: DeployableIR;
    sys: SystemIR;
    migrations?: MigrationsIR[];
    styleAdapter?: StyleAdapter;
  },
  options: { emitTrace?: boolean; sourcemap?: SourceMapRecorder } = {},
): Map<string, string> {
  const emitTrace = !!options.emitTrace;
  const sourcemap = options.sourcemap;
  // An `exists` may quantify an aggregate of another hosted context.
  hostContexts(contexts);
  // Where this deployable keeps its system tables — read by every emitter that
  // names one.
  const systemTables = systemTablesOf(system.deployable);
  // Where each piece of code lives: one folder per hosted context, one per
  // served api, beside host/ platform/ kernel/ (generator/typescript/layout.ts).
  const layout = codeLayout({
    deployable: system.deployable,
    contexts,
    subdomains: system.sys.subdomains,
    apis: system.sys.apis,
  });
  // The storage type each resource is kept in: the client module its helpers
  // are imported from.
  const storeType = new Map(system.sys.storages.map((s) => [s.name, s.type] as const));
  const resourceSourceTypes = new Map<string, string>();
  for (const r of system.sys.dataSources) {
    const st = storeType.get(r.storageName);
    if (st) resourceSourceTypes.set(r.name, st);
  }
  const out = new TsOutputMap(
    "hono/shared/emit",
    nodeModuleResolver(
      contexts,
      (c) => routesApiOf(layout, c),
      (r) => resourceSourceTypes.get(r),
    ),
  );
  const authRequired = !!(system.deployable.auth?.required && system.sys.user);
  // A hand-written handler's plan reads the host to decide whether the caller
  // is on its `ctx`.
  const hatchHost = { deployable: system.deployable, sys: system.sys };
  // OIDC turnkey auth (D-AUTH-OIDC): present when the system declares an
  // `auth { oidc { … } }` block AND this deployable opts in.  Drives the
  // generated verifier + `/auth/*` handshake + the `jose` dep, replacing
  // the hand-registered dev stub.
  const oidcAuth = authRequired ? system.sys.auth : undefined;
  // Emission is forced by presence: any written `provenanced` field turns
  // on the lineage types + co-located `<field>_provenance` columns + the
  // `provenance_records` history table.  Threaded as a flag (rather than
  // read off presence at each call site) so a future build-level switch
  // can force emission for other consumers.
  const emitProvenance = contextsHaveProvenancedField(contexts);
  // The aggregates whose provenance rows this deployable writes, each against
  // its context's schema — the tables the schema module declares.
  const provenanceTargets = historyTargets(contexts, system.sys);

  // Multi-context Hono deployables (e.g. acme's catalogWeb spanning
  // Catalog + CustomerMgmt) need the shared domain files to UNION
  // every context's content rather than overwrite per-context.  The
  // .NET path already merges this way via a synthetic `merged`
  // context; we mirror that here so `domain/ids.ts`,
  // `domain/value-objects.ts`, `domain/events.ts`, `db/schema.ts`,
  // `host/workflows.ts` and `host/app.ts` all
  // reflect the FULL aggregate / VO / enum / event set.
  // Union the hosted contexts into one synthetic context (ambient enums / VOs
  // deduped by name — see src/ir/util/merge-contexts.ts) so the shared domain /
  // schema modules reflect the FULL set.
  // The deployable's channel plan (channels.md "Event routing"): its broker
  // bindings, and the subscriptions routed off its hosted channels plus the
  // wired channels it does not host.  Computed up front because the bindings
  // widen the merged vocabulary below — a consumer deployable need not HOST
  // the channel's owning context to react to its events.
  const chPlan = channelPlan(contexts, system);
  const channelBindings = chPlan.bindings;
  const mergedBase = mergeContexts(contexts);
  const mergedSubscriptions = chPlan.subscriptions;
  // Foreign events a hosted workflow consumes through a wired channel join
  // the deployable's event vocabulary: `domain/events.ts` needs the type
  // (the reactor handler references it) and the DomainEvent union carries it.
  //
  // EVERY broker-carried event joins too, subscribed or not.  A wired channel
  // delivers everything it `carries:` to every subscriber, so the consumer's
  // codec must be able to decode a carried type it has no reactor for — the
  // dispatch then no-ops, which is the correct outcome.  Without it the
  // consumer loop reads "no decoder" as "malformed envelope" and refuses the
  // message at `error` level, which is both a lie and a silent loss of the
  // `channel_consumed` record downstream readers count.  The other four
  // backends have unioned the carried set since the 8a python fix; node got
  // its codec later (F-019, #2944) and inherited the subscribed-only
  // vocabulary with it, which is what made `channels-e2e-kafka (node)` red on
  // every push to `main` between #2944 and this change.
  const knownEventNames = new Set(mergedBase.events.map((e) => e.name));
  const foreignConsumedEvents = resolveForeignEvents(
    [...mergedSubscriptions.map((s) => s.event), ...channelBindings.flatMap((b) => b.events)],
    knownEventNames,
    system.sys,
  );
  // …and the value objects / enums those foreign events' fields — or the
  // hosted contexts' own declarations (D15: a sibling-context enum / VO) —
  // reach, which the deployable does not host: `domain/value-objects.ts` must
  // DECLARE them, because `domain/events.ts` and the aggregate modules import
  // them from it (eval item 11).
  const foreignValues = foreignValueTypes(
    foreignValueTypeSeeds(foreignConsumedEvents, contexts),
    system.sys,
    mergedBase,
  );
  const merged: EnrichedBoundedContextIR = {
    ...withForeignValueTypes(mergedBase, foreignValues),
    events: [...mergedBase.events, ...foreignConsumedEvents],
    // Re-derive over the merged union so a reactor in one hosted context can
    // route off a channel declared in another — cross-context choreography
    // within a single deployable (in-process dispatch slice), extended by the
    // wired broker channels for the cross-deployable case.
    eventSubscriptions: mergedSubscriptions,
  };
  // Some consumer here claims in the consumer inbox: the deployable maps the
  // table and its boot runs the inbox purge.
  const inboxPurge = deployableNeedsInbox(contexts, chPlan);
  const sendResultPurge = !!system && keepsSendResults(system.deployable, system.sys);

  // Foreign id brands: id targets referenced by broker-consumed
  // foreign events (and the correlating workflow state fields) whose owning
  // aggregate this deployable doesn't host.
  const hostedIdNames = new Set(
    merged.aggregates.flatMap((a) => [a.name, ...a.parts.map((p) => p.name)]),
  );
  const foreignIdNames = foreignIdBrandNames(hostedIdNames, [
    ...foreignConsumedEvents.flatMap((e) => e.fields.map((f) => f.type)),
    ...valueObjectFieldTypes(foreignValues.valueObjects),
    ...hostedContextIdTypeSources([merged]),
    ...userClaimIdTypeSources(system.sys.user),
  ]);
  for (const [path, content] of renderContextBarrels({
    contexts,
    merged,
    foreignIdNames,
    foreignEvents: foreignConsumedEvents,
    keepEventFrame: eventsKeepOriginFrame(merged),
    ormTransactionContext: system.deployable.persistence === "mikroorm",
    layout,
  })) {
    out.set(path, content);
  }
  const servicesOf = contexts.flatMap((c) => {
    const file = renderDomainServices(c);
    return file ? [{ c, file }] : [];
  });
  for (const { c, file } of servicesOf) out.set(contextFiles(c.name).services, file);
  if (servicesOf.length > 0) {
    // The built-in parse service is declared in each context that parses; an
    // explicit export picks the first copy, where two `export *` would clash.
    const shared = new Map<string, string[]>();
    for (const { c } of servicesOf)
      for (const s of c.domainServices ?? [])
        shared.set(s.name, [...(shared.get(s.name) ?? []), contextModules(c.name).services]);
    const picks = [...shared].flatMap(([name, [first, ...rest]]) =>
      rest.length > 0 ? [`export { ${name} } from "${first}";`] : [],
    );
    const stars = servicesOf.map(({ c }) => `export * from "${contextModules(c.name).services}";`);
    out.set(NODE_FILES.hostServices, `// Auto-generated.\n${[...stars, ...picks].join("\n")}\n`);
  }
  // `ConcurrencyError` only when some aggregate in this deployable declares
  // `versioned` OR is event-sourced — mirrors the emitProvenance / emitAudit
  // presence-gating above so a concurrency-free project's errors file stays
  // byte-identical.  An event-sourced aggregate's append site throws
  // `ConcurrencyError` on a `(stream_id, version)` 23505 collision, so it needs
  // the same error class + 409 arm the `versioned` guarded write does.
  const emitConcurrency = aggregatesNeedConcurrency(merged.aggregates);
  // The 501 arm + its error class ride on the presence of an `extern` operation or
  // handler — the only seams whose generated stub throws it.  A project with none stays
  // byte-identical.
  const emitNotImplemented = raisesNotImplemented(merged.aggregates, [
    ...(merged.commandHandlers ?? []),
    ...(merged.queryHandlers ?? []),
  ]);
  // `ValueObjectInvariantError` + its `domainFloorProblem` answer ride on a
  // hosted value object declaring an invariant — nothing else raises
  // it, so a project without one stays byte-identical.  The domain-floor code
  // carriage rides on a named aggregate rule the same way.
  const emitVoInvariant = hasValueObjectInvariants(merged);
  const emitDomainFloorCodes = nodeHasDomainFloorMessages(merged);
  out.set(NODE_FILES.problemParamsType, kitFile("node", NODE_FILES.problemParamsType));
  out.set(
    NODE_FILES.errors,
    errorsTs(
      emitConcurrency,
      emitNotImplemented,
      emitVoInvariant,
      emitDomainFloorCodes,
      aggregatesHaveSavePreconditions(merged.aggregates),
      // A command handler's delete, or a workflow's that a command reaches,
      // raises the still-referenced refusal; a project where neither deletes
      // stays byte-identical.
      handlersDeleteRows([merged]) || workflowsReachDelete([merged]),
    ),
  );
  // The server never translates a response: every refusal carries the
  // catalog `code` a client localizes it by, so there is no backend message
  // catalog.
  out.set(
    NODE_FILES.problemDetails,
    problemDetailsTs(
      anyRouteReadsIfMatch(merged.aggregates),
      emitVoInvariant,
      emitDomainFloorCodes,
      aggregateRouteTypes(contexts),
      servesRawBody(system),
      servesReply(system),
      true,
    ),
  );
  out.set(NODE_FILES.wire, kitFile("node", NODE_FILES.wire));
  out.set(NODE_FILES.probeWires, kitFile("node", NODE_FILES.probeWires));
  if (emitProvenance) out.set(NODE_FILES.provenance, PROVENANCE_TS);
  // Per-aggregate dataSource lookup — feeds `pgSchema(...)` /
  // `<schema>.table(...)` / `tablePrefix` routing in `renderSchema`.
  // Returns `undefined` for systems without a matching binding, which
  // falls back to the existing plain `pgTable(...)` shape.
  const resolveDataSource = (agg: import("../../../ir/types/loom-ir.js").AggregateIR) => {
    const owningCtx = contexts.find((c) => c.aggregates.some((a) => a.name === agg.name));
    return owningCtx
      ? resolveDataSourceConfig(
          agg as import("../../../ir/types/loom-ir.js").EnrichedAggregateIR,
          owningCtx,
          system.sys,
        )
      : undefined;
  };
  // Per-workflow saga-table schema — resolved from the workflow's OWNING
  // context (map-back by name, mirroring `resolveDataSource`), so its
  // correlation-state / event-log table lands in the same schema as that
  // context's aggregate tables instead of `public`.
  const resolveWorkflowSchema = (wf: import("../../../ir/types/loom-ir.js").WorkflowIR) => {
    const owningCtx = contexts.find((c) => c.workflows.some((w) => w.name === wf.name));
    return owningCtx ? resolveContextSchema(owningCtx, system.sys) : undefined;
  };
  // Per-workflow transaction isolation — resolved against the workflow's
  // OWNING context, whose state dataSource supplies the default level.
  const resolveWorkflowIsolationLevel = (wf: import("../../../ir/types/loom-ir.js").WorkflowIR) => {
    const owningCtx = contexts.find((c) => c.workflows.some((w) => w.name === wf.name));
    return bodyIsolation({ kind: "workflow", wf }, owningCtx, system.sys).level;
  };
  // Per-projection read-model-table schema — same owning-context map-back.
  const resolveProjectionSchema = (proj: import("../../../ir/types/loom-ir.js").ProjectionIR) => {
    const owningCtx = contexts.find((c) => c.projections.some((p) => p.name === proj.name));
    return owningCtx ? resolveContextSchema(owningCtx, system.sys) : undefined;
  };
  // Per-stream OWNING-context name — maps an event-sourced aggregate / workflow
  // to the context that declares it, so the merged multi-context schema names
  // each `<ctx>_events` log after its owner (matching the per-aggregate
  // repository + migrations), not the merged context name.
  const resolveStreamContext = (streamName: string): string | undefined =>
    contexts.find(
      (c) =>
        c.aggregates.some((a) => a.name === streamName) ||
        c.workflows.some((w) => w.name === streamName),
    )?.name;
  // Persistence selection (D-REALIZATION-AXES `persistence:`): `mikroorm`
  // replaces the drizzle schema + per-aggregate drizzle repositories + drizzle
  // repositories with an EntitySchema persistence model + MikroORM
  // repositories over the same migrations.  The validator
  // gates mikroorm to the supported subset, so the drizzle-only branches below
  // stay byte-identical for the default `drizzle`.
  const usingMikro = system.deployable.persistence === "mikroorm";
  // A deployable keeping state in several databases opens one connection
  // each (`platform/databases.ts`); with one, its one handle goes everywhere.
  const allDatabases = databasesOf(system.sys, system.deployable);
  const databases = allDatabases.length > 1 ? allDatabases : undefined;
  /** The database context `name`'s code runs on, on a deployable with several. */
  const databaseOfContext = (name: string | undefined): string | undefined =>
    databases && name !== undefined
      ? contextDatabase(system.sys, system.deployable, name)?.name
      : undefined;
  /** A request or a delivery may leave a write that survives its rollback. */
  const settles = contexts.some(recordsOverrides);
  /** The name of the context declaring the item `name` of a kind. */
  const owningContextOf = (
    items: (c: (typeof contexts)[number]) => readonly { name: string }[],
    name: string,
  ): string | undefined => contexts.find((c) => items(c).some((i) => i.name === name))?.name;
  // The rows each durable event's commit writes (`deliveryRows`), by event —
  // the outbox capture, the relay and each listener's destination guard read
  // this one table.  Drizzle only: the mikroorm relay delivers per event.
  const delivery = new Map(
    usingMikro
      ? []
      : [...chPlan.outboxEvents].map(
          (ev) => [ev, deliveryRows(chPlan, contexts, system.sys, ev)] as const,
        ),
  );
  // Some hosted event is durable (a hosted channel carries it, or a listener
  // consumes it): the deployable maps the outbox table.
  const durableEvents = chPlan.hostedDurable.size > 0;
  const mikroShapeOf = (agg: import("../../../ir/types/loom-ir.js").EnrichedAggregateIR) =>
    effectiveSavingShape(agg, resolveDataSource(agg));
  if (usingMikro) {
    // The MikroORM persistence model stays one deployable-wide module; each
    // context's `entities` barrel re-exports it.
    for (const c of contexts) {
      out.set(
        contextFiles(c.name).entities,
        withReexports("// Auto-generated.\n", [NODE_MODULES.hostEntities]),
      );
    }
    out.set(
      NODE_FILES.hostEntities,
      renderMikroEntities(merged.aggregates, merged, mikroShapeOf, {
        systemTables,
        provenance: provenanceTargets,
        // Transactional-outbox Row — the mikro twin of the drizzle
        // `_outbox` table, on the same condition the drizzle schema
        // emitter uses (any durable channel in the deployable).
        outbox: durableEvents,
        resolveStreamContext,
        declaredEventsOf: (name) =>
          contexts.find((c) => c.aggregates.some((a) => a.name === name))?.events,
        // Timer-scheduler watermark Row — same condition as `scheduler.ts`
        // below (this deployable OWNS a timerSource).
        timerRuns: ownsTimers(system),
        // The `every:` claim table of the migrations.
        timerClaim: ownsIntervalTimers(system),
        // The consumer inbox — the MigrationsIR table the drizzle path gets
        // from its migrations, on the plan's answer.
        inbox: inboxPurge,
      }),
    );
    out.set(
      NODE_FILES.mikroConfig,
      renderMikroConfig(
        searchPathSchemas(system.migrations ?? []),
        databases !== undefined,
        merged.aggregates.some(keepsRowsInRuntimeTable),
      ),
    );
  } else {
    // One schema per context (its own tables), the platform's (the
    // deployable's runtime and history tables, the values of enums no hosted
    // context declares), and the host's namespace of all of them.
    const enumOwner = new Map(
      contexts.flatMap((c) =>
        c.enums.filter((e) => !isKernelDecl(e)).map((e) => [e.name, c.name] as const),
      ),
    );
    const ownEnums = new Set(enumOwner.keys());
    const contextSchemas = contexts.map((c) => {
      const text = renderSchema(c, {
        systemTables,
        resolveDataSource,
        resolveWorkflowSchema,
        resolveProjectionSchema,
        resolveStreamContext,
        context: {
          ownEnum: (n) => enumOwner.get(n) === c.name,
          enumModule: (n) => {
            const owner = enumOwner.get(n);
            return owner ? contextModules(owner).schema : NODE_MODULES.platformSchema;
          },
        },
      });
      return { c, text };
    });
    const sharedEnums = enumPool(merged).filter(
      (e) =>
        !ownEnums.has(e.name) &&
        contextSchemas.some(({ text }) =>
          new RegExp(`\\b${lowerFirst(e.name)}Values\\b`).test(text),
        ),
    );
    out.set(
      NODE_FILES.platformSchema,
      asModule(
        renderRuntimeSchema({
          systemTables,
          enums: sharedEnums,
          outbox: durableEvents,
          provenance: provenanceTargets,
        }),
      ),
    );
    for (const { c, text } of contextSchemas) {
      out.set(
        contextFiles(c.name).schema,
        withReexports(text, [
          NODE_MODULES.platformSchema,
          ...contexts.filter((o) => o !== c).map((o) => contextModules(o.name).schema),
        ]),
      );
    }
    out.set(
      NODE_FILES.hostSchema,
      withReexports("// Auto-generated.\n", [
        NODE_MODULES.platformSchema,
        ...contexts.map((c) => contextModules(c.name).schema),
      ]),
    );
  }
  // The typed command bus: one dispatch module and one bus per hosted context
  // whose request records have a handler.  Built ahead of the workflows file,
  // whose `send` dispatches through these entries.
  // The database a sent record's context keeps its state in, on a deployable
  // with several: a send from a workflow on another database goes there by
  // itself (`sendDelivery` → `own-database`).
  const databaseOfRecord = (context: string): { database?: string } => {
    const database = databaseOfContext(context);
    return database === undefined ? {} : { database };
  };
  const sentRecords = new Map<string, SentRecord>();
  const recordEntry = (
    ctx: EnrichedBoundedContextIR,
    record: string,
    fn: string,
    usesUser: boolean,
  ): void => {
    const payload = ctx.payloads.find((p) => p.name === record);
    const returnType = handlerFor(ctx, record)?.returnType;
    sentRecords.set(`${ctx.name}.${record}`, {
      module: dispatchModule(ctx.name),
      fn,
      usesUser,
      fields: payload?.fields ?? [],
      ...databaseOfRecord(ctx.name),
      ...(payload?.kind === "query" ? { query: true } : {}),
      ...(returnType ? { resultTs: structuralResultTs(returnType, ctx.payloads) } : {}),
      ...resultRevival(returnType, contexts),
    });
  };
  // A handler sends queries, so a dispatch entry's body names other entries,
  // and takes the caller's user when one it sends does.  Query sends form no
  // cycle (`loom.query-send-cycle`), so the rounds settle.
  for (const ctx of contexts)
    for (const b of busEntries(ctx))
      if (b.handler.form !== "workflow-create")
        recordEntry(ctx, b.record, `dispatch${b.record}`, false);
  const buildDispatchFiles = () =>
    contexts.map((ctx) => ({
      ctx,
      dispatch: buildContextDispatchFile(
        ctx,
        contexts,
        usingMikro,
        hatchHost,
        databaseOfContext(ctx.name),
        sentRecords,
      ),
    }));
  let dispatchFiles = buildDispatchFiles();
  for (let changed = true; changed; ) {
    changed = false;
    for (const { ctx, dispatch } of dispatchFiles)
      for (const e of dispatch?.entries ?? []) {
        if (sentRecords.get(`${ctx.name}.${e.record}`)?.usesUser === e.usesUser) continue;
        recordEntry(ctx, e.record, e.fn, e.usesUser);
        changed = true;
      }
    if (changed) dispatchFiles = buildDispatchFiles();
  }
  // A record whose one catcher is a workflow `create` dispatches by starting
  // the workflow: its `dispatch<Record>` lives beside the workflow routes.
  // Only the starts a send or a served route reaches are rendered.
  const workflowStarts = reachedWorkflowStarts(
    contexts,
    system.sys.apis
      .filter((a) => system.deployable.serves.includes(a.name))
      .flatMap((a) => a.routes),
  );
  for (const start of workflowStarts) {
    const ctx = contexts.find((c) => c.name === start.context)!;
    const answer = startAnswer(start);
    sentRecords.set(`${start.context}.${start.record}`, {
      module: NODE_MODULES.workflows,
      fn: `dispatch${start.record}`,
      usesUser: false,
      fields: sentRecord(ctx, start.record)?.fields ?? [],
      ...(facadeCreate(start.body)?.rateLimit ? { counted: true } : {}),
      ...databaseOfRecord(start.context),
      ...(answer.kind === "result"
        ? {
            resultTs: structuralResultTs(answer.type, ctx.payloads),
            ...resultRevival(answer.type, contexts),
          }
        : answer.kind === "instance-id"
          ? { resultTs: renderTsType(answer.type) }
          : {}),
    });
  }
  // A start takes the caller's user when its body, or a start it sends, reads
  // one: settled once no start changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const start of workflowStarts) {
      const key = `${start.context}.${start.record}`;
      const entry = sentRecords.get(key)!;
      const ctx = contexts.find((c) => c.name === start.context)!;
      if (entry.usesUser || !startUsesUser(start, ctx, sentRecords)) continue;
      sentRecords.set(key, { ...entry, usesUser: true });
      changed = true;
    }
  }
  // `fail send`: each send asks the fault switch under its record's name.
  if (usesSendFaults(system.sys)) {
    for (const [key, entry] of sentRecords) sentRecords.set(key, { ...entry, fault: key });
  }
  const callerTenant = system.sys && tenantMemberOf(system.sys, system.deployable);
  // `http/workflows.ts` also carries the outbox machinery, so a deployable
  // with an outbox tier and no workflow still emits it.
  if (merged.workflows.length > 0 || chPlan.hasOutbox) {
    // Only collected when a recorder is actually threaded in — a
    // no-sourcemap run pays no per-statement bookkeeping cost.
    // `http/workflows.ts` pools every workflow, so it never gets a
    // whole-file region — only these fragment-only statement regions.
    const workflowOpFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
    const workflowsContent = buildWorkflowsFile(
      merged,
      systemTables,
      workflowOpFragments,
      resolveStreamContext,
      usingMikro,
      authRequired,
      resolveWorkflowIsolationLevel,
      chPlan.receivesDurable,
      system.sys,
      sentRecords,
      delivery,
      chPlan.hostedDurable,
      workflowStarts,
      (wf) => databaseOfContext(owningContextOf((c) => c.workflows, wf.name)),
      new Set(workflowNotices(merged, system.sys).map((w) => w.name)),
      settles,
      callerTenant,
    );
    out.set(NODE_FILES.workflows, workflowsContent);
    // The instances a workflow's own routes answer, where no record says the same.
    const wires = merged.workflows
      .filter((wf) => answersInstance(wf, merged) && !instanceRecord(wf, merged))
      .map((wf) =>
        renderInstanceWire(
          wf,
          merged,
          workflowStateType(wf),
          servedInstance(wf, merged, wf.instanceWireShape ?? [], callerTenant),
        ),
      );
    if (wires.length > 0)
      out.set(
        NODE_FILES.workflowWires,
        `// Auto-generated.  Do not edit by hand.\n${wires.join("\n\n")}\n`,
      );
    // The relay's schedule ships as kit source (`kit/node/platform/outbox`).
    if (workflowsContent.includes("export function startOutboxRelay(")) {
      out.set(outboxFile("relay-loop"), kitFile("node", outboxFile("relay-loop")));
    }
    if (sourcemap && workflowOpFragments) {
      const spelling = out.spellingOf(NODE_FILES.workflows);
      for (const frag of workflowOpFragments) {
        sourcemap.fragment(
          NODE_FILES.workflows,
          spelling.reserved,
          spellMarkers(frag.fragmentText),
          frag.subRegions,
          undefined,
          spelling,
        );
      }
    }
  }
  // A store module, and the vocabulary it is opened with once per project.
  const writeStore = (path: string, text: string): void => {
    out.set(path, text);
    if (!out.has(NODE_FILES.store)) out.set(NODE_FILES.store, kitFile("node", NODE_FILES.store));
  };
  const workflowStore = buildWorkflowStoreFile(merged, {
    usingMikro,
    streamContextOf: resolveStreamContext,
    databaseOf: (wf) => databaseOfContext(owningContextOf((c) => c.workflows, wf.name)),
  });
  if (workflowStore) writeStore(NODE_FILES.workflowStore, workflowStore);
  if (merged.projections.some(isMaterializedProjection)) {
    const noticed = new Set(readModelNotices(merged, system.sys).map((p) => p.name));
    writeStore(
      NODE_FILES.projectionStore,
      buildProjectionStoreFile(merged, {
        usingMikro,
        tables: systemTables,
        dedupe: foldsDedupe(merged, chPlan.receivesDurable),
        databaseOf: (p) => databaseOfContext(owningContextOf((c) => c.projections, p.name)),
        noticed,
      }),
    );
    const folds = buildProjectionsFile(
      merged,
      chPlan.receivesDurable,
      system.sys,
      delivery,
      chPlan.runsBrokerConsumer,
      !!system.sys &&
        tenantContextPlan(
          system.sys,
          system.deployable.contextNames,
          tenantSourceOf(system.sys, system.deployable),
        ).gate,
      noticed,
    );
    if (folds) {
      out.set(NODE_FILES.projections, folds.routes);
      out.set(NODE_FILES.projectionWires, folds.wires);
    }
  }
  // The consumer inbox's retention purge, wherever the deployable carries it.
  if (inboxPurge) {
    if (workflowsDedupe(merged, chPlan.receivesDurable))
      out.set(NODE_FILES.claimDelivery, renderClaimDelivery());
    out.set(NODE_FILES.inboxPurge, renderInboxPurge());
    writeStore(NODE_FILES.inboxStore, renderInboxStore(usingMikro, systemTables));
  }
  // What the sends to another database stored: written by `sendOnce`, and purged.
  if (sendResultPurge) {
    out.set(NODE_FILES.sendOnce, renderSendOnce());
    out.set(NODE_FILES.sendResultPurge, renderSendResultPurge());
    writeStore(NODE_FILES.sendResultStore, renderSendResultStore(systemTables));
  }
  // Query-time projections (read-path-architecture.md rev.13) — the always-
  // current read model of the query-time projection read.  Emitted to a distinct
  // file (`http/query-projections.ts`, mounted under `/projections`) since the
  // folded read model owns `http/projections.ts` with a different signature.
  // Persistence-neutral since M-T6.23: the aggregation / raw-table
  // shapes read through the mikro QueryBuilder, and the repository-sourced shape
  // was adapter-neutral already (`synthProjectionFinds` emits the same find).
  // The queries a read port runs for a projection of another database's context.
  const portSources: PortSourceRead[] = [];
  if (merged.projections.some(isQueryTimeProjection)) {
    // Each projection's gathered read, resolved against the contexts that
    // declare its sources: the merged context has lost which context a
    // source belongs to, and with it the producer's read contract.
    const sysContexts = system.sys.subdomains.flatMap((sd) => sd.contexts);
    const subdomainOf = subdomainLookup(system.sys);
    const readsOf = (p: import("../../../ir/types/loom-ir.js").ProjectionIR) => {
      const host = contexts.find((c) => (c.projections ?? []).some((q) => q.name === p.name));
      return host
        ? gatheredRead(p, host, {
            contexts: sysContexts,
            subdomainOf,
            deployment: { sys: system.sys, dep: system.deployable },
          })
        : [];
    };
    const built = buildQueryProjectionsFile(
      merged,
      usingMikro,
      readsOf,
      (p) => databaseOfContext(owningContextOf((c) => c.projections ?? [], p.name)),
      portSources,
    );
    if (built) out.set(NODE_FILES.queryProjections, built.readers);
    if (built?.wires) out.set(NODE_FILES.queryProjectionWires, built.wires);
  }
  // Explicit transport layer (unfoldable-api-derivation.md, A2): one router
  // file per served api whose `route <M> <p> -> <Ctx>.<Handler>` list resolves
  // to a hosted commandHandler / queryHandler.  A no-op (byte-identical) when
  // the deployable serves no api with explicit routes.
  for (const { ctx, dispatch } of dispatchFiles) {
    if (!dispatch) continue;
    out.set(dispatch.path, dispatch.content);
    const bus = buildContextBusFile(ctx, dispatch.entries, usingMikro);
    out.set(bus.path, bus.content);
  }
  const explicitRouters: { fn: string; module: string; mountPath: string }[] = [];
  for (const apiName of system.deployable.serves) {
    const api = system.sys.apis.find((a) => a.name === apiName);
    if (!api || api.routes.length === 0) continue;
    const content = buildExplicitRoutesFile(
      api,
      api.routes,
      contexts,
      usingMikro,
      hatchHost,
      { sys: system.sys, deployable: system.deployable },
      emitTrace,
      sentRecords,
    );
    if (!content) continue;
    const slug = lowerFirst(api.name);
    out.set(apiFiles(api.name).routes, content);
    explicitRouters.push({
      fn: `${slug}Routes`,
      module: apiModules(api.name).routes,
      mountPath: API_BASE_PATH,
    });
  }
  // File upload/download wiring: when this deployable hosts a
  // File-bearing aggregate AND binds an objectStore, `createApp` mounts the
  // global `/files` routes over that store's bytes adapter.  The IR validator
  // (`loom.file-field-needs-object-storage`) guarantees the binding exists, so
  // a missing objectStore here means simply no File field — emit nothing.
  let fileUpload: { resource: string; sourceType: string } | undefined;
  if (servesFiles(system.deployable, contexts, system.sys)) {
    const wired = new Set(system.deployable.dataSourceNames);
    const storeType = new Map(system.sys.storages.map((s) => [s.name, s.type] as const));
    const objStore = system.sys.dataSources.find(
      (r) => wired.has(r.name) && r.kind === "objectStore",
    );
    const st = objStore ? storeType.get(objStore.storageName) : undefined;
    if (objStore && st) fileUpload = { resource: objStore.name, sourceType: st };
  }
  if (fileUpload && system) {
    const tenantMember = tenantMemberOf(system.sys, system.deployable);
    writeStore(
      NODE_FILES.filesStore,
      buildFilesStore({
        contexts,
        sys: system.sys,
        ...fileUpload,
        databaseOf: databaseOfContext,
        usingMikro,
        authRequired,
        ...(authRequired && tenantMember ? { tenantMember } : {}),
        principalHasId: authRequired && !!system.sys.user && !!actorIdField(system.sys.user),
      }),
    );
    out.set(NODE_FILES.filesWire, buildFilesWire());
  }
  // The by-id read cache (`src/ir/plan/cache.ts`): one module per deployable,
  // imported by `host/app.ts` so its eviction wraps every repository.
  const cachedReads = system
    ? contexts.flatMap(
        (ctx) => cachePlanFor(system.sys, ctx, system.deployable, { split: true }).cached,
      )
    : [];
  const byIdCacheModule = system
    ? renderByIdCacheModule(system.sys, system.deployable, cachedReads)
    : null;
  if (byIdCacheModule) out.set(BY_ID_CACHE_PATH, byIdCacheModule);
  // The api unit holding each aggregate's derived routes.
  const routesApi = (ctxName: string): string => routesApiOf(layout, ctxName);
  // A deployable another deployable calls keeps the idempotency-key store.
  const keepsKeys = !!system && keepsIdempotencyStore(system.deployable, system.sys);
  // A tenant of this deployable's registry can be closed.
  const closable =
    authRequired && system
      ? hostedClosableRegistry(system.sys, system.deployable.contextNames)
      : undefined;
  out.set(
    NODE_FILES.hostApp,
    renderHttpIndex(merged, {
      systemTables,
      apiTitle: system ? `${system.sys.name} ${system.deployable.name}` : "API",
      ...(databases ? { severalDatabases: true } : {}),
      ...(system && !system.migrations?.length ? { noMigrator: true } : {}),
      ...(system && usesTestClock(system.sys)
        ? { testClock: { timerTables: claimedTimerTables(system, systemTables) } }
        : {}),
      ...(system && (usesSettle(system.sys) || usesSendFaults(system.sys))
        ? {
            testDelivery: {
              settle: usesSettle(system.sys) || usesSendFaults(system.sys),
              faults: usesSendFaults(system.sys),
              outbox: chPlan.hasOutbox,
            },
          }
        : {}),
      byIdCache: byIdCacheModule !== null,
      settledWrites: settles,
      authRequired,
      cookieSession: !!oidcAuth,
      ...(authRequired && tenantSourceOf(system.sys, system.deployable)?.kind === "path"
        ? { tenantPath: true }
        : {}),
      persistence: usingMikro ? "mikroorm" : "drizzle",
      // The condition `emitTypescriptMigrations` runs on, below.
      checkSchema: !!(system?.migrations && system.migrations.length > 0),
      explicitRouters,
      fileUpload,
      // The outbox tier (channels.md "Event routing"): durable events are
      // captured on the request path exactly when the relay runs.
      outbox: chPlan.hasOutbox,
      notices: announcedReadModels(merged, system?.sys).length > 0,
      forwardCallerCredential: !!system && forwardsCallerCredential(system.deployable, system.sys),
      idempotencyKeys: keepsKeys,
      bytesAllowance: declaredBytesAllowance(contexts),
      // `currentUser.role` reads the caller's membership row; the lookup is
      // bound to this deployable's db, so it is wired only where the
      // membership's context is hosted (elsewhere a role reads as absent).
      membershipRole:
        authRequired && system
          ? hostedMembershipRole(system.sys, system.deployable.contextNames)
          : undefined,
      membershipDatabase: databaseOfContext(membershipRole(system.sys)?.context.name),
      // A cross-tenant emit's partner check reads the partner rows where they are
      // hosted; elsewhere it has none to read and refuses (fail-closed).
      partnerLink:
        authRequired && system && systemHasCrossOrgEmits(system.sys)
          ? hostedPartnerLink(system.sys, system.deployable.contextNames)
          : undefined,
      ...(closable && system
        ? {
            bindClosedOrgs: bindClosedOrgsLine(databaseOfContext(closable.context.name)),
          }
        : {}),
    }),
  );
  // Realtime SSE wire (channels.md Part I): any `delivery: broadcast`
  // channel makes its carried events UI-observable at GET /realtime/events;
  // createApp's dispatcher tee (see routes emit) copies dispatched events
  // onto the stream.
  // Persistence-neutral: the SSE
  // module reads no `db` at all — `realtimeTee(inner)` decorates a dispatcher and
  // `realtimeRoutes()` takes no handle — so the wire is adapter-independent.
  {
    const realtimeFile = buildRealtimeFile(
      merged,
      system.sys,
      !!noticeBackplane(channelBindings, system.deployable.name),
      channelBindings.some((b) => fansOutToReplicas(b, chPlan.streamedFromBroker)),
    );
    if (realtimeFile) {
      out.set(NODE_FILES.realtime, realtimeFile.routes);
      out.set(NODE_FILES.realtimeWire, realtimeFile.frames);
    }
  }

  // Adapter dispatch context — routes-file emission routes through the
  // layered StyleAdapter, and every per-aggregate file through the byLayer
  // layout.
  const emitCtx: EmitCtx = {
    deployable: system.deployable,
    contexts,
    sys: system.sys,
    migrations: system.migrations,
    emitTrace,
    styleAdapter: system.styleAdapter,
  };
  // Per-aggregate placement: every per-aggregate file routes through the
  // byLayer layout, the one layout this backend emits.
  const placeArtifact = (
    ctxName: string,
    placed: HonoArtifact,
    origin?: OriginRef,
    construct?: string,
    opFragments?: OpFragment[],
  ): void => {
    const artifact: HonoArtifact = {
      ...placed,
      context: placed.context ?? ctxName,
      ...(placed.category === "http-routes" ? { api: placed.api ?? routesApi(ctxName) } : {}),
    };
    const finalPath = contextLayoutAdapter.pathFor(artifact, emitCtx);
    out.set(finalPath, artifact.content);
    const content = out.get(finalPath)!;
    sourcemap?.file(finalPath, content, origin, construct);
    // Statement-granular sub-regions (source-map) — layered onto
    // the whole-file region just recorded above, anchored by exact-text
    // search in the text the emitter wrote for this file, so they land at the right
    // absolute lines regardless of what the layout adapter did to the path.
    if (sourcemap && opFragments) {
      const spelling = out.spellingOf(finalPath);
      for (const frag of opFragments) {
        sourcemap.fragment(
          finalPath,
          spelling.reserved,
          spellMarkers(frag.fragmentText),
          frag.subRegions,
          undefined,
          spelling,
        );
      }
    }
  };
  // The `rateLimited` counter, on the deployable that counts.
  if (system && keepsRateLimits(system.deployable, system.sys)) {
    out.set(NODE_FILES.rateLimit, renderCountCall());
    out.set(
      NODE_FILES.rateLimitStore,
      renderRateLimitStore(usingMikro ? "mikroorm" : "drizzle", systemTables, databases?.[0]?.name),
    );
    out.set(NODE_FILES.store, kitFile("node", NODE_FILES.store));
  }
  // The callee's key store, beside the app shell that mounts it.
  if (keepsKeys) {
    out.set(NODE_FILES.idempotency, renderIdempotencyModule(usingMikro ? "mikroorm" : "drizzle"));
    writeStore(
      NODE_FILES.idempotencyStore,
      renderIdempotencyStore(usingMikro ? "mikroorm" : "drizzle", systemTables),
    );
  }
  // Who may enter a tenant a request names, where callers sign in.
  const admission =
    authRequired && system
      ? orgAdmission(
          system.sys,
          system.deployable.contextNames,
          tenantSourceOf(system.sys, system.deployable),
        )
      : undefined;
  if (system && (closable || admission)) {
    writeStore(
      NODE_FILES.orgStore,
      renderOrgsStore({ sys: system.sys, usingMikro, closable, admission }),
    );
  }
  const membership =
    authRequired && system
      ? hostedMembershipRole(system.sys, system.deployable.contextNames)
      : undefined;
  if (system && membership) {
    writeStore(
      NODE_FILES.membershipStore,
      renderMembershipsStore({
        sys: system.sys,
        plan: membership,
        usingMikro,
        admits: admission?.membership !== undefined,
      }),
    );
  }
  const partnerLink =
    authRequired && system
      ? hostedPartnerLink(system.sys, system.deployable.contextNames)
      : undefined;
  if (partnerLink) {
    writeStore(NODE_FILES.partnerStore, renderPartnersStore(partnerLink, usingMikro));
  }
  if (closable && system) {
    out.set(NODE_FILES.closedOrgDelivery, renderClosedOrgDelivery(system.sys));
  }
  const place = (
    ctxName: string,
    category: HonoArtifactCategory,
    aggregateName: string,
    content: string,
    origin?: OriginRef,
    construct?: string,
    opFragments?: OpFragment[],
  ): void => {
    placeArtifact(
      ctxName,
      { name: "", content, category, aggregateName, context: ctxName } as HonoArtifact,
      origin,
      construct,
      opFragments,
    );
  };
  // Per-aggregate emission stays per-context — each aggregate file
  // and its repository / routes are emitted in the context that
  // owns the aggregate.
  //
  // Each concrete repository `implements` a domain-side `<Agg>RepositoryPort`
  // (audit S7 — hexagonal ports); the port members are DERIVED from the
  // concrete's own emitted public method headers (so `implements` always
  // type-checks) and pooled into one `domain/repository-ports.ts`.
  const portSpecs: RepoPortSpec[] = [];
  // Aggregates whose drizzle repository (or polymorphic base reader) calls a
  // generated scope helper — pooled into `db/read-scopes.ts` below.
  const scopeSpecs: ReadScopeSpec[] = [];
  // The references into another hosted context a save checks
  // (`foreignReferences`): on the writer's storage by a probe in its own
  // transaction, on another one through the producer's read port.
  const sysContexts = system.sys.subdomains.flatMap((sd) => sd.contexts);
  // The membership table's repository guards a new pending row
  // (`invite-guard.ts`).
  const members = membershipRole(system.sys);
  const membershipTable = (agg: EnrichedAggregateIR): MembershipRolePlan | undefined =>
    members?.aggregate.name === agg.name ? members : undefined;
  const foreignProbesFor = (
    agg: EnrichedAggregateIR,
    ctx: EnrichedBoundedContextIR,
  ): ForeignProbe[] =>
    foreignReferences(agg, ctx, sysContexts, { sys: system.sys, dep: system.deployable })
      .filter((ref) => ref.reach === "checked" || ref.reach === "port")
      .flatMap((ref) => {
        const producer = contexts.find((c) => c.name === ref.context);
        const target = producer?.aggregates.find((a) => a.name === ref.target);
        return producer && target ? [{ ref, target, producer }] : [];
      });
  // The operation emits that raise their event in another tenant: tagged with
  // that tenant by the aggregate, checked and dispatched there by its save.
  const actorHosts = historyActorsOn(system.sys, system.deployable);
  const crossOrgOf = (agg: EnrichedAggregateIR): ReadonlySet<StmtIR> =>
    system ? aggregateCrossOrgEmits(system.sys, agg) : new Set();
  // The read port of each context another database's context reads.
  const readsInProcess = (agg: EnrichedAggregateIR): boolean =>
    agg.persistedAs === "eventLog" ||
    effectiveSavingShape(agg, resolveDataSource(agg)) === "document";
  // `readPorts` finds none on a deployable with one database.
  const ports = databases ? readPorts(contexts, { sys: system.sys, dep: system.deployable }) : [];
  for (const port of ports) {
    const database = databaseOfContext(port.context.name)!;
    out.set(
      contextFiles(port.context.name).readPort,
      renderReadPort(port, portSources, { database, usingMikro, inProcess: readsInProcess }),
    );
  }
  // What the gates modules are written in.
  if (contexts.some((ctx) => ctx.aggregates.some((agg) => !agg.isAbstract))) {
    for (const file of [NODE_FILES.row, NODE_FILES.gate, NODE_FILES.work, NODE_FILES.store])
      out.set(file, kitFile("node", file));
  }
  for (const ctx of contexts) {
    // Scaffold-once impl modules for any extern commandHandler / queryHandler.
    // No-op (byte-identical) for a context with none.
    emitExternHandlerImpls(ctx, out, hatchHost);
    // What the context's read observers write for a served row.
    const recorder = renderReadRecorder(ctx, authRequired, databaseOfContext(ctx.name));
    if (recorder) out.set(contextFiles(ctx.name).readRecorder, recorder);
    // The serializers of the records the context's handlers answer.
    const recordWires = contextRecordWires(ctx, callerTenant);
    if (recordWires)
      out.set(
        contextFiles(ctx.name).recordWires,
        `// Auto-generated.  Do not edit by hand.\n${recordWires}`,
      );
    for (const agg of ctx.aggregates) {
      // A TPH abstract base owns the shared table (emitted in db/schema.ts)
      // but is never instantiated — no domain module, repository, routes, or
      // tests.  Concrete subtypes carry all of that; their repository targets
      // the shared table filtered by `kind` (see the repository builders).
      if (agg.isAbstract) continue;
      const repo = findRepoFor(ctx, agg.name);
      const construct = `${ctx.name}.${agg.name}`;
      // Only collected when a recorder is actually threaded in — a
      // no-sourcemap run pays no per-statement bookkeeping cost.
      const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
      const aggContent = renderAggregate(
        agg,
        ctx,
        emitProvenance,
        emitTrace,
        opFragments,
        crossOrgOf(agg),
      );
      // Extern operations (docs/extern.md): the aggregate is emitted as an
      // abstract `<Agg>Base` (`<agg>.base.ts`, generated) plus the user's
      // concrete `<Agg>` subclass (`<agg>.extern.ts`, a hatch file) that
      // implements each op's hook.  `<agg>.ts` is generated either way — the
      // full class, or a re-export of the user's subclass — so everyone keeps
      // importing `<Agg>` from `domain/<agg>`, and no path is generated under
      // one model and the user's under another.
      if (agg.operations.some((o) => o.extern)) {
        place(
          ctx.name,
          "domain-aggregate-base",
          agg.name,
          aggContent,
          agg.origin,
          construct,
          opFragments,
        );
        place(
          ctx.name,
          "domain-aggregate-extern",
          agg.name,
          hatchStub(buildExternSubclassFile(agg, ctx), `${ctx.name}.${agg.name}`),
          agg.origin,
          construct,
        );
        place(
          ctx.name,
          "domain-aggregate",
          agg.name,
          externReexportFile(agg),
          agg.origin,
          construct,
        );
      } else {
        place(
          ctx.name,
          "domain-aggregate",
          agg.name,
          aggContent,
          agg.origin,
          construct,
          opFragments,
        );
      }
      // Persistence routing.  Event-sourced (`persistedAs: eventLog`) wins
      // over the saving-shape axis — its repository appends to / folds the
      // event stream rather than reading a state table.  Otherwise the
      // saving-shape routing applies: `document` → one jsonb blob + JSON
      // round-trip via `_create`; `embedded` → queryable root columns +
      // containments in jsonb columns; `relational` (default) → the
      // normalised table-per-entity hydrate.
      place(
        ctx.name,
        "aggregate-wire",
        agg.name,
        buildAggregateWireFile(agg, ctx, answeredParts(ctx)),
        agg.origin,
        construct,
      );
      if (repo?.historyFind) {
        const put = (category: "history-wire" | "history-query", text: string): void =>
          place(ctx.name, category, agg.name, text, agg.origin, construct);
        put("history-wire", renderHistoryWire(ctx, agg));
        put("history-query", renderHistoryQuery(ctx, agg, usingMikro, databaseOfContext(ctx.name)));
      }
      const eventStreamWire = buildEventStreamWireFile(agg, ctx);
      if (eventStreamWire)
        place(ctx.name, "event-stream-wire", agg.name, eventStreamWire, agg.origin, construct);
      place(
        ctx.name,
        "aggregate-gates",
        agg.name,
        renderGatesModule(agg, ctx),
        agg.origin,
        construct,
      );
      const shape = effectiveSavingShape(agg, resolveDataSource(agg));
      const attach = fileUpload ? attachCheckLines(agg, ctx) : [];
      const paramNames = new Set(
        [
          ...(repo?.finds ?? []),
          ...ctx.retrievals,
          ...ctx.criteria,
          ...agg.operations,
          ...(agg.creates ?? []),
        ].flatMap((d) => d.params.map((p) => p.name)),
      );
      const repoContent = usingMikro
        ? // mikroorm: event-sourced aggregates use the EntityManager event
          // store (appliers, MikroORM edition); `shape: document` folds the
          // whole tree into one jsonb blob; `shape: embedded` folds only the
          // containments into jsonb columns.
          agg.persistedAs === "eventLog"
          ? renderMikroEventSourcedRepository(agg, repo, ctx, databaseOfContext(ctx.name), attach)
          : shape === "document"
            ? renderMikroDocumentRepository(agg, repo, ctx, databaseOfContext(ctx.name), attach)
            : shape === "embedded"
              ? renderMikroEmbeddedRepository(agg, repo, ctx, databaseOfContext(ctx.name), attach)
              : renderMikroRepository(
                  agg,
                  repo,
                  ctx,
                  foreignProbesFor(agg, ctx),
                  databaseOfContext(ctx.name),
                  auditEntryActorTenant(actorHosts, agg)?.field,
                  attach,
                  membershipTable(agg),
                )
        : agg.persistedAs === "eventLog"
          ? buildEventSourcedRepositoryFile(
              agg,
              repo,
              ctx,
              emitTrace,
              databaseOfContext(ctx.name),
              attach,
            )
          : shape === "document"
            ? buildDocumentRepositoryFile(
                agg,
                repo,
                ctx,
                emitTrace,
                databaseOfContext(ctx.name),
                attach,
              )
            : shape === "embedded"
              ? buildEmbeddedRepositoryFile(
                  agg,
                  repo,
                  ctx,
                  emitTrace,
                  databaseOfContext(ctx.name),
                  attach,
                )
              : buildRepositoryFile(
                  agg,
                  repo,
                  ctx,
                  emitTrace,
                  foreignProbesFor(agg, ctx),
                  databaseOfContext(ctx.name),
                  crossOrgOf(agg).size > 0,
                  attach,
                  auditEntryActorTenant(actorHosts, agg)?.field,
                  membershipTable(agg),
                );
      place(
        ctx.name,
        "drizzle-repository",
        agg.name,
        nameRepositoryInstances(repoContent, agg, paramNames),
        repo?.origin ?? agg.origin,
        construct,
      );
      // Relational / embedded reads are SQL over the aggregate's table, so they scope
      // through the generated helper; a document or event-sourced read evaluates
      // in-process and never calls one.
      if (
        !usingMikro &&
        agg.persistedAs !== "eventLog" &&
        shape !== "document" &&
        wantsReadScope(agg, ctx)
      ) {
        scopeSpecs.push({ agg, ctx });
      }
      // A tenant-scoped event stream scopes its SQL stream loads through its
      // own helper, over the event log's tenant metadata (`stream-tenancy.ts`).
      if (!usingMikro && agg.persistedAs === "eventLog" && aggregateHasStreamScope(agg, ctx)) {
        scopeSpecs.push({ agg, ctx, stream: true });
      }
      // Derive this aggregate's repository PORT from the concrete just emitted
      // (audit S7) — pooled into `domain/repository-ports.ts` below.
      portSpecs.push({
        aggName: agg.name,
        members: portMembersFromSource(repoContent, portRowTypes(agg, ctx)),
      });
      // Routes file — dispatched through the deployable's resolved style
      // adapter (the layered StyleAdapter by default; size-1 menu, so the
      // same object).
      const style = emitCtx.styleAdapter ?? layeredStyleAdapter;
      const artifacts = style.emitForAggregate?.(agg, emitCtx) ?? [];
      for (const artifact of artifacts) {
        const routes = artifact as HonoArtifact;
        placeArtifact(
          ctx.name,
          { ...routes, content: nameRouteInstances(routes.content, agg, paramNames) },
          agg.origin,
          construct,
        );
      }
      const testsFile = renderTestsFile(agg, ctx, testPrincipalShape(system.sys));
      if (testsFile) {
        place(ctx.name, "domain-test", agg.name, testsFile, agg.origin, construct);
      }
    }
    // Value-object and domain-service unit tests (test-placement.md) —
    // colocated `domain/<subject>.test.ts` files, picked up by the same
    // behavioral-unit glob as aggregate tests.  Emitted only when the subject
    // declares a `test`, so a test-free project stays byte-identical.
    for (const vo of ctx.valueObjects) {
      const voTests = renderVoTestsFile(vo, ctx, testPrincipalShape(system.sys));
      if (voTests)
        place(ctx.name, "domain-test", vo.name, voTests, vo.origin, `${ctx.name}.${vo.name}`);
    }
    for (const svc of ctx.domainServices) {
      const svcTests = renderServiceTestsFile(svc, ctx, testPrincipalShape(system.sys));
      if (svcTests)
        place(ctx.name, "domain-test", svc.name, svcTests, undefined, `${ctx.name}.${svc.name}`);
    }
    // Context INTEGRATION test (test-placement.md) — an in-process,
    // repository-backed cross-aggregate test file reading a PG_URL, no HTTP.
    // Its dispatcher is the one `http/workflows.ts` actually exports: that file
    // emits `createInProcessDispatcher` only for a deployable with event
    // subscriptions or durable events, not for every workflow-hosting one.
    const integrationTests = renderContextIntegrationTest(ctx, {
      database:
        contextDatabase(system.sys, system.deployable, ctx.name)?.name ??
        serviceSlug(system.deployable.name),
      inProcessDispatcher: /^export function createInProcessDispatcher\(/m.test(
        out.get(NODE_FILES.workflows) ?? "",
      ),
      // The project's own runner whenever it ships one (see `hasMigrations`).
      ...(!usingMikro && (system.migrations?.length ?? 0) > 0
        ? { migrator: NODE_MODULES.migrate }
        : {}),
      // The auth layer is emitted below under the same condition.
      ...(authRequired && system.sys.user ? { user: testPrincipalShape(system.sys) } : {}),
    });
    if (integrationTests) {
      out.set(`test/${lowerFirst(ctx.name)}.integration.test.ts`, integrationTests);
    }
    // TPH (aggregate-inheritance.md): each `sharedTable` base owns the shared
    // table but has no per-concrete repo/routes.  Emit its polymorphic read
    // home — the `<Base>` discriminated union + a read-only `<Base>Repository`
    // (one select over the shared table, dispatching on `kind`) — so `find all
    // <Base>` and polymorphic `<Base> id` dereferences resolve to a tagged
    // union, and on drizzle the paged `GET /api/<bases>` route that serves it.
    for (const base of ctx.aggregates) {
      if (!isTphBase(base, ctx.aggregates)) continue;
      const concretes = tphConcretesOf(base, ctx.aggregates) as typeof ctx.aggregates;
      const read = polymorphicReadFor(base, ctx.aggregates);
      if (!read) continue;
      const masked = new Set(polymorphicReadMasked(base, ctx));
      if (!usingMikro && wantsReadScope(base, ctx)) scopeSpecs.push({ agg: base, ctx });
      const baseConstruct = `${ctx.name}.${base.name}`;
      place(
        ctx.name,
        "domain-aggregate",
        base.name,
        buildBaseUnionFile(base, concretes),
        base.origin,
        baseConstruct,
      );
      place(
        ctx.name,
        "drizzle-repository",
        base.name,
        usingMikro
          ? buildMikroBaseReaderFile(base, concretes, ctx, read, databaseOfContext(ctx.name))
          : buildBaseReaderFile(base, concretes, ctx, read, databaseOfContext(ctx.name)),
        base.origin,
        baseConstruct,
      );
      place(
        ctx.name,
        "aggregate-wire",
        base.name,
        buildBaseWireFile(base, read, masked, ctx),
        base.origin,
        baseConstruct,
      );
      if (routedPolymorphicRead(base, ctx)) {
        place(
          ctx.name,
          "http-routes",
          base.name,
          buildBaseRoutesFile(base, read, masked, ctx),
          base.origin,
          baseConstruct,
        );
      }
    }
    // TPC (aggregate-inheritance.md, ownTable): the base owns no table, but is
    // the read home for the polymorphic `find all <Base>`.  Emit the `<Base>`
    // discriminated union + a read-only `<Base>Repository` that merges each
    // concrete repository's own read in the one global order (findById tries
    // each), and on drizzle the paged `GET /api/<bases>` route.
    for (const base of ctx.aggregates) {
      if (!isTpcBase(base, ctx.aggregates)) continue;
      const concretes = tpcConcretesOf(base, ctx.aggregates) as typeof ctx.aggregates;
      const read = polymorphicReadFor(base, ctx.aggregates);
      if (!read) continue;
      const masked = new Set(polymorphicReadMasked(base, ctx));
      const baseConstruct = `${ctx.name}.${base.name}`;
      place(
        ctx.name,
        "domain-aggregate",
        base.name,
        buildBaseUnionFile(base, concretes, "ownTable"),
        base.origin,
        baseConstruct,
      );
      place(
        ctx.name,
        "drizzle-repository",
        base.name,
        buildTpcBaseReaderFile(base, concretes, ctx, usingMikro ? "mikroorm" : "drizzle"),
        base.origin,
        baseConstruct,
      );
      place(
        ctx.name,
        "aggregate-wire",
        base.name,
        buildBaseWireFile(base, read, masked, ctx),
        base.origin,
        baseConstruct,
      );
      if (routedPolymorphicRead(base, ctx)) {
        place(
          ctx.name,
          "http-routes",
          base.name,
          buildBaseRoutesFile(base, read, masked, ctx),
          base.origin,
          baseConstruct,
        );
      }
    }
  }

  // Every repository works through a `work`.
  const usesWork = merged.aggregates.length > 0;
  // MikroORM's row filters stand on the tables and ask the manager for the caller.
  if (usesWork && usingMikro)
    out.set(NODE_FILES.callerFilters, kitFile("node", NODE_FILES.callerFilters));
  if (usesWork)
    emitWorkFiles(out, {
      signIn: authRequired,
      crossTenant: authRequired && systemHasCrossOrgEmits(system.sys),
      several: allDatabases.length > 1,
    });
  if (authRequired) {
    const surface = entrySurface({ deployable: system.deployable, contexts, sys: system.sys });
    emitAuthFiles(
      system.sys,
      out,
      system.deployable.contextNames,
      anonymousRoutes(surface),
      membershipRoleExemptRoutes(surface, system.sys),
      tenantSourceOf(system.sys, system.deployable),
      orglessEntryRoutes(surface, system.sys),
      [
        ...linkOnlyRoutes(system.sys.apis, contexts, system.sys.subdomains).map((r) => r.path),
        // A stored file is opened as a link too, at the address `fileAddress` gives.
        ...(servesFiles(system.deployable, contexts, system.sys) ? [`${FILES_PATH}/{key}`] : []),
      ],
      membershipFeedRoutes(surface, system.sys),
      usesWork,
    );
  }
  // The OTel `service.name` resource attribute default — the deployable's
  // name (compose/k8s override it via OTEL_SERVICE_NAME per service).
  emitObservabilityFiles(
    out,
    system.deployable.name,
    system.deployable.persistence === "mikroorm",
    channelBindings.length > 0 ||
      callsOtherSystems(contexts, {
        resourceKinds: system.sys.dataSources
          .filter((r) => system.deployable.dataSourceNames.includes(r.name))
          .map((r) => r.kind),
        apiClients: apiResourceBindings(system.deployable, system.sys).length > 0,
      }),
  );
  // Persist-time audit-stamp helper (node-persist-time-auditing): emitted once
  // per project when any served aggregate carries lifecycle stamps, so the
  // backend `save()` can stamp the audit columns from the ambient request
  // principal.  Adapter-agnostic — both drizzle (`.values(stampInsert(row))` /
  // `set: stampUpdate(row)`) and mikroorm (`em.upsert(row, stampInsert(...))`
  // + `onConflictExcludeFields`) consume it; it imports `requestContext` from
  // `obs/als`, present on every node adapter.
  {
    const audited = merged.aggregates.filter((a) => !a.isAbstract && aggregateIsAudited(a));
    if (audited.length > 0) {
      out.set(
        NODE_FILES.auditStamp,
        renderAuditStampHelper(
          audited,
          JSON.stringify(systemPrincipalIdValue(principalIdType(system.sys))),
          usesWork,
        ),
      );
    }
  }
  // Entity history (docs/audit.md) — the shape + helpers the per-aggregate
  // history mappers call.  Carries no aggregate knowledge, so one copy serves
  // every audited aggregate; emitted whenever any served repository carries the
  // enrichment-derived history read, which is the same condition the route
  // builder gates its import on.
  if (contexts.some(servesHistoryModule)) {
    out.set(
      NODE_FILES.entityHistory,
      renderAuditHistoryModule(
        contexts.some((c) => c.aggregates.some((a) => pagesHistoryOf(c, a.name))),
      ),
    );
  }
  // Each entry's actor as the viewed tenant may see it, resolved when a trail
  // (`src/ir/plan/history-actor.ts`) or the audit store
  // (`src/ir/plan/audit-entry-actors.ts`) is read.
  const servesEntries = contexts.some((c) =>
    c.aggregates.some((a) => auditEntryActorTenant(actorHosts, a) !== undefined),
  );
  if (
    actorHosts &&
    (servesEntries ||
      contexts.some((c) => c.aggregates.some((a) => resolvesHistoryActors(actorHosts, c, a))))
  ) {
    writeStore(
      NODE_FILES.historyActors,
      renderHistoryActorsModule(system.sys, actorHosts, usingMikro, servesEntries),
    );
  }
  // The rows behind it: each context's audit and provenance history.
  for (const c of contexts) {
    const registry = system.sys.tenancy?.registryName;
    const text = renderHistoryStore(
      c,
      usingMikro,
      actorHosts,
      registry !== undefined && recordsOverrides(c)
        ? { registry, database: databaseOfContext(c.name) }
        : undefined,
    );
    if (text !== undefined) writeStore(contextFiles(c.name).historyStore, text);
  }
  if (settles) out.set(NODE_FILES.settledWrites, kitFile("node", NODE_FILES.settledWrites));
  const recordsReads = contexts.some(hasReadObservers);
  if (recordsReads) out.set(NODE_FILES.recordingReads, kitFile("node", NODE_FILES.recordingReads));
  // The command frame and caller copy an observer or an `override` entry reads
  // (`command`, `currentUser.copy`).
  if (
    contextReadsCommand(merged) ||
    contexts.some((c) =>
      c.aggregates.some(
        (a) =>
          observersRead(a, "command") ||
          observersRead(a, "principal-copy") ||
          observerAppendTargets(a).includes(AUDIT_ENTRY_AGGREGATE),
      ),
    ) ||
    recordsReads
  ) {
    out.set(
      obsFile("command"),
      renderCommandModule(authRequired && principalCopy(system.sys) !== undefined, recordsReads),
    );
  }
  // Per-module Postgres migrations + journal — emitted whenever the system
  // orchestrator hands us a migrations slice, on both persistence adapters
  // (D-ONE-SCHEMA).  Empty slice → no-op.
  const hasMigrations = !!(system.migrations && system.migrations.length > 0);
  // The co-located `<field>_provenance` columns are ordinary MigrationsIR
  // columns (`withLineageColumns` in migrations-builder.ts), so they ride the
  // chain's own generations like any other column.
  if (hasMigrations) {
    emitTypescriptMigrations(
      system.migrations ?? [],
      out,
      systemTables,
      usingMikro ? "mikroorm" : "drizzle",
      system.sys,
      databases !== undefined,
    );
  }
  // The operator jobs: entry points beside the server, over the tables the
  // chains leave.
  const jobs: OpsJobs | undefined = (() => {
    if (!hasMigrations) return undefined;
    const histories = chainHistories(system.sys, system.migrations ?? []);
    const all = databasesOf(system.sys, system.deployable);
    const aged = agedTables(histories);
    if (!closable && aged.length === 0) return undefined;
    return {
      persistence: usingMikro ? "mikroorm" : "drizzle",
      databases: all,
      aged,
      ...(closable
        ? {
            tenant: {
              ...tenantPurge(system.sys, contexts, histories, systemTables),
              registryDatabase: databaseOfContext(closable.context.name) ?? all[0]!.name,
              ...(fileUpload ? { files: fileUpload } : {}),
              notCovered: uncoveredPlaces(system.sys, system.deployable, histories, systemTables, [
                ...new Set(channelBindings.map((b) => b.channelName)),
              ]),
            },
          }
        : {}),
    };
  })();
  if (jobs) {
    writeStore(NODE_FILES.purgeStore, renderPurgeStore(jobs));
    out.set(NODE_FILES.jobDatabases, renderJobDatabases(jobs));
    if (jobs.tenant) out.set(NODE_FILES.purgeTenant, renderPurgeTenantJob(jobs.tenant));
    if (jobs.aged.length > 0) out.set(NODE_FILES.purgeAudit, renderPurgeAuditJob());
  }
  // First-boot seed data (database-seeding.md) — emits `db/seed.ts`
  // when the served contexts declare any `seed` block.  Through the domain
  // `create` (D-SEED-PATH), ship-once per dataset (D-SEED-IDEMPOTENCY).  The
  // mikroorm variant threads the same dataset functions through the
  // EntityManager (raw INSERTs + the `_seed` marker via
  // `em.getConnection().execute`); the domain-`create` path is identical.
  if (merged.seeds.length > 0) {
    // The RAW seed rows are hand-built SQL, so they need the same dataSource
    // schema `renderSchema` routes the drizzle tables into — `resolveDataSource`
    // is the one already resolved above.
    const seedSchemaFor = (aggName: string): string | undefined => {
      const agg = merged.aggregates.find((a) => a.name === aggName);
      return agg && resolveDataSource ? resolveDataSource(agg)?.schema : undefined;
    };
    // …drizzle only: the mikroorm adapter maps its tables with no schema and
    // creates them itself, so its raw INSERT stays unqualified (see
    // `emitMikroSeeds`).
    const order: DatasetOrder = (datasets) =>
      seedOrder(datasets, sysContexts, { sys: system.sys, dep: system.deployable });
    if (usingMikro) emitMikroSeeds(merged, out, systemTables, databaseOfContext, order);
    else emitTypescriptSeeds(merged, out, systemTables, seedSchemaFor, databaseOfContext, order);
  }
  const hasSeeds = out.has(NODE_FILES.seed);
  // decimal.js is conditional: only depended on when at least one
  // aggregate in any of the served contexts uses a `money` field.
  // Server bundle size matters; client-side React always ships the
  // dep.  Detected by walking the IR rather than scanning the rendered
  // strings.
  // Resource clients (objectStore / queue / api) — boot-time client
  // modules for the new infrastructure kinds the deployable wires
  // (RFC §).  Additive + gated: a deployable with
  // no such resources emits nothing, so existing models stay
  // byte-identical.  No call-sites — those land with the workflow-level
  // consumption surface.
  const resourceDeps: Record<string, string> = {};
  const resourceImports: string[] = [];
  const wired = new Set(system.deployable.dataSourceNames);
  const bySourceType = new Map<string, DataSourceIR[]>();
  for (const r of system.sys.dataSources) {
    if (!wired.has(r.name)) continue;
    if (r.kind !== "objectStore" && r.kind !== "queue" && r.kind !== "api" && r.kind !== "mailer")
      continue;
    const st = storeType.get(r.storageName);
    if (!st) continue;
    const group = bySourceType.get(st);
    if (group) group.push(r);
    else bySourceType.set(st, [r]);
  }
  const resourceCtx: EmitCtx = {
    deployable: system.deployable,
    contexts,
    sys: system.sys,
  };
  for (const [sourceType, group] of bySourceType) {
    const adapter = resourceAdapterFor(sourceType);
    if (!adapter) continue;
    out.set(
      resourceFile(sourceType),
      `${adapter.emitClientModule(group, system.sys.storages, resourceCtx).join("\n")}\n`,
    );
    Object.assign(resourceDeps, adapter.emitProjectDeps(resourceCtx));
    resourceImports.push(`import "${resourceModule(sourceType)}";`);
  }
  // Typed in-system api clients.  Emitted alongside the
  // sourceType-keyed adapters above, NOT through them: an api-bound resource
  // has no `storage`, so `storeType.get(r.storageName)` misses by design and
  // the loop above skips it.
  const apiBindings = apiResourceBindings(system.deployable, system.sys);
  const apiClient = emitApiClientModule(apiBindings, system.sys);
  if (apiClient.length > 0) {
    out.set(resourceFile("api-clients"), `${apiClient.join("\n")}\n`);
  }
  // Ports (target-language.md §10): the port interfaces, the bound adapters,
  // `callPort` and the boot-time settings check; imported at boot so a missing
  // setting stops the process before it serves.
  const portFiles = emitPortsRuntime(system.sys, system.deployable, contexts);
  for (const [path, content] of portFiles) out.set(path, content);
  if (portFiles.size > 0) resourceImports.push(`import "${resourceModule("ports")}";`);
  // What effect keys start with, where the request-key check or a body reads it.
  if ([...out.values()].some((text) => text.includes('/effect-keys"')))
    out.set(NODE_FILES.effectKeys, renderEffectKeys());
  const wiresMailer = [...bySourceType.values()].flat().some((r) => r.kind === "mailer");
  if (portFiles.size > 0 || wiresMailer || contextsCallUpstream(contexts)) {
    out.set(resourceFile("port-kit"), portKitSource());
  }

  // The send-fault switch, only for a model whose tests fail a send.
  if (system && usesSendFaults(system.sys)) {
    out.set(NODE_FILES.testFaults, kitFile("node", NODE_FILES.testFaults));
  }

  // The request transaction ships as kit source wherever something imports it:
  // the key middleware, and a route that declares its isolation level.
  const requestModule = `/${NODE_FILES.requestTransaction.replace(/\.ts$/, "")}"`;
  if ([...out.values()].some((text) => text.includes(requestModule))) {
    out.set(NODE_FILES.requestTransaction, kitFile("node", NODE_FILES.requestTransaction));
  }

  // The write-only marks ship where a schema has such a member.
  const writeOnlyModule = `/${NODE_FILES.writeOnly.replace(/\.ts$/, "")}"`;
  if ([...out.values()].some((text) => text.includes(writeOnlyModule))) {
    out.set(NODE_FILES.writeOnly, kitFile("node", NODE_FILES.writeOnly));
  }

  // The test clock ships as kit source, only for a model whose tests move time.
  if (system && usesTestClock(system.sys)) {
    out.set(NODE_FILES.testClock, kitFile("node", NODE_FILES.testClock));
  }

  // TimerSource scheduling (scheduling.md, M-T4.1).  A timer's emit owner is
  // DERIVED: the deployable whose subdomain `migrationsOwner` owns the
  // for-event's context (single-fire lock owner == DB owner).  Filter the
  // system's timers to the ones THIS deployable owns; a timer-free deployable
  // stays byte-identical (no scheduler.ts, no import, no dep, no boot block).
  // The same filter the mikro entity opts above read, so the scheduler and the
  // watermark / claim entities cannot disagree.  Persistence-neutral: the
  // watermark and the period claim run on the EntityManager under
  // `persistence: mikroorm` (`renderTimerStore`).
  const ownedTimers: TimerSourceIR[] = ownedTimerSources(system);
  const hasTimers = ownedTimers.length > 0;
  if (hasTimers) {
    const eventByName = new Map<string, EventIR>(merged.events.map((e) => [e.name, e]));
    out.set(
      NODE_FILES.scheduler,
      renderTimerScheduler(ownedTimers, eventByName, systemTables, usesTestClock(system.sys)),
    );
    writeStore(NODE_FILES.timerStore, renderTimerStore(ownedTimers, usingMikro, systemTables));
    // The model-independent halves ship as kit source (`kit/node/platform/scheduler`).
    if (anyTimerUsesCron(ownedTimers)) {
      out.set(schedulerFile("cron-boss"), kitFile("node", schedulerFile("cron-boss")));
    }
    if (ownedTimers.some((t) => t.cadence.kind !== "cron")) {
      out.set(schedulerFile("interval-tick"), kitFile("node", schedulerFile("interval-tick")));
    }
  }

  // Broker transport (channels.md; M-T4.4).  A deployable that wires
  // a redis-bound broadcast channelSource via `channels:` gets the transport
  // module (ChannelTransport seam + ioredis driver + producer tee + consumer
  // loop); index.ts composes the tee into the dispatcher chain and starts the
  // consumers.  A deployable with no wired bindings stays byte-identical.
  const hasChannels = channelBindings.length > 0;
  if (hasChannels) {
    out.set(
      NODE_FILES.channels,
      renderChannelsModule(
        channelBindings,
        merged.events,
        valueObjectPool(merged),
        authRequired,
        orglessEventNames(system.sys),
        chPlan?.outboxEvents,
        chPlan.streamedFromBroker,
      ),
    );
  }
  // A broker consumer runs when a hosted reactor, event-triggered create or
  // projection fold consumes an event a wired binding carries; a pure
  // producer skips the loop and the in-process dispatcher import.
  // A deployable that streams a broker-carried event to browsers consumes it
  // too: its own replicas' browsers get it through the consumer, as every
  // other replica's do.
  const hasChannelConsumers = chPlan.runsBrokerConsumer;
  // A tick whose channel this deployable binds to a broker is published
  // through the tee like any other event, so a consumer on another deployable
  // receives it; otherwise the scheduler keeps dispatching in-process.
  const timerTicksOverBroker =
    hasChannels &&
    !!system &&
    ownedTimers.some(
      (ts) => brokerBoundChannelsCarrying(system.sys, system.deployable, ts.event).length > 0,
    );

  // A typed api client reading a callee's money imports the schema helper too.
  const projectUsesMoney =
    contexts.some(contextUsesMoney) || apiClient.some((l) => l.includes('from "../lib/schemas"'));
  // `decimal.js` is also the exact-`decimal` arithmetic runtime: a
  // money-free project whose domain computes a `decimal` imports it too.  The
  // dependency follows the invariant that matters — an emitted module imports
  // it ⇒ `package.json` declares it — rather than a second IR predicate that
  // would have to re-derive every expression site the renderers reach.
  // The shared schema module follows its importers the same way: money can reach
  // a wire schema through a position `contextUsesMoney` does not walk (a
  // workflow or handler parameter).
  if (system && [...out.values()].some((c) => c.includes("fileAddress"))) {
    const source = tenantSourceOf(system.sys, system.deployable);
    const switches =
      authRequired && tenantContextPlan(system.sys, system.deployable.contextNames, source).gate;
    out.set(NODE_FILES.fileAddress, renderFileAddress(switches ? source : undefined));
  }
  const importsMoneySchema = [...out.values()].some((c) => c.includes("import { moneySchema }"));
  const projectImportsDecimalJs =
    projectUsesMoney ||
    importsMoneySchema ||
    [...out.values()].some((c) => c.includes('from "decimal.js"'));
  out.set(
    "package.json",
    projectPackageJson(pins, {
      name: system ? projectPackageName(system.sys.name, system.deployable.name) : "api",
      withMoney: projectImportsDecimalJs,
      withOidc: !!oidcAuth,
      withCronTimers: hasTimers && anyTimerUsesCron(ownedTimers),
      withRedisChannels:
        (hasChannels && channelBindings.some((b) => b.transport === "redis")) ||
        cachedReads.some((r) => r.storageType === "redis"),
      withRabbitChannels: hasChannels && channelBindings.some((b) => b.transport === "rabbitmq"),
      withKafkaChannels: hasChannels && channelBindings.some((b) => b.transport === "kafka"),
      resourceDeps,
      hasSeeds,
      hasMigrations: out.has(NODE_FILES.migrateCli),
      jobs: jobEntries(jobs),
      persistence: usingMikro ? "mikroorm" : "drizzle",
      // (Node debug wiring): a `debug` script only when
      // `--sourcemap` is on — see the `addTsExtensionsForNodeDebug` call
      // below for why this needs the sibling import rewrite to actually run.
      debugScript: !!sourcemap,
    }),
  );
  // Shared primitive-schema helpers — one home for non-trivial wire
  // shapes (today: `moneySchema`).  Emitted only when something in
  // the project uses money so non-money projects' tsc surface stays
  // identical.
  if (projectUsesMoney || importsMoneySchema) {
    out.set(NODE_FILES.libSchemas, LIB_SCHEMAS_MONEY_TS);
  }
  out.set("tsconfig.json", projectTsconfigJson(!!sourcemap));
  out.set("tsup.config.ts", renderTsupConfig(jobEntries(jobs).map((j) => j.file)));
  // The project's OWN vitest config.  `package.json` ships `"test": "vitest
  // run"` and the project emits colocated `domain/<agg>.test.ts` (plus a
  // `test/<ctx>.integration.test.ts`), but with no config file vitest walks
  // UPWARD out of the project looking for one — and an output tree lives
  // exactly where there is something above it.  Run from inside a repo that has
  // a vitest config at its root, `npm test` here loaded the ANCESTOR's config,
  // took the ancestor's `include` globs, matched none of the emitted tests, and
  // reported **0 tests with exit 0** — which reads as a pass.  (The sibling
  // `<out>/e2e/` project had the same hole; there it at least exited 1.)
  //
  // Deliberately root-only: no `include`, so vitest's DEFAULT include still
  // decides what runs and the set of tests `npm test` executes is unchanged.
  // The single job of this file is to stop the upward search.
  out.set("vitest.config.ts", renderVitestConfig(projectImportsDecimalJs));
  const entryConfig: ProjectEntryConfig = {
    systemTables,
    runMigrationsAtBoot: hasMigrations,
    userShape: authRequired ? system.sys.user : undefined,
    resourceImports,
    runSeedsAtBoot: hasSeeds,
    usingMikro,
    // Outbox relay (channels.md "Event routing"): started whenever the
    // deployable has an outbox tier — a hosted durable event some hosted
    // reactor or fold consumes (in any hosted context), or a wired binding
    // carries (the relay publishes it).  Persistence-neutral.
    outboxRelay: chPlan.hasOutbox,
    // The consumer inbox's retention purge, wherever a consumer claims.
    inboxPurge,
    sendResultPurge,
    // Realtime tee: the relay's inner dispatcher rides through it so
    // relayed (durable) events reach the SSE wire too.  Persistence-neutral.
    hasRealtime: contexts.some(
      (c) => realtimeEventTypes(c).size > 0 || announcedReadModels(c, system.sys).length > 0,
    ),
    // OIDC turnkey auth: register the generated verifier instead of the
    // dev stub.
    oidc: !!oidcAuth,
    // Timer scheduler (scheduling.md): boot wires startTimerScheduler
    // into the same in-process dispatcher the outbox relay uses.
    hasTimers,
    // Broker transport: boot creates the broker transports, wraps the app
    // dispatcher in the publish tee, and starts the consumer loop feeding
    // the in-process dispatcher.
    hasChannels,
    hasChannelConsumers,
    noticeBackplane: contexts.some((c) => announcedReadModels(c, system.sys).length > 0)
      ? noticeBackplane(channelBindings, system.deployable.name)
      : undefined,
    // A native run (`npm run dev`) listens on the deployable's declared
    // port; the image sets PORT to its container port.
    nativePort: system.deployable.port,
    timerTicksOverBroker,
    // `http/workflows.ts` exports `createInProcessDispatcher` only when a
    // hosted context reacts to an event; a timer owner whose only consumer
    // sits on another deployable has none, and boot takes the Noop instead.
    inProcessDispatcherEmitted: /^export function createInProcessDispatcher\(/m.test(
      out.get(NODE_FILES.workflows) ?? "",
    ),
    // `http/projections.ts` exports `projectionTee` when a hosted context has a
    // folded projection; every dispatcher boot builds must fold through it.
    projectionTeeEmitted: /^export function projectionTee\(/m.test(
      out.get(NODE_FILES.projections) ?? "",
    ),
    orgAdmission: admission,
    dropsClosedOrgs: closable !== undefined,
    ...(databases ? { databases } : {}),
  };
  if (databases) out.set(NODE_FILES.databases, renderDatabasesModule(databases, usingMikro));
  out.set(NODE_FILES.hostBoot, renderProjectBootTs(entryConfig));
  out.set(NODE_FILES.hostIndex, renderProjectIndexTs(entryConfig));
  // Exact-`decimal` arithmetic precision: configured once at boot (and in the
  // vitest setup) so every module's `Decimal` sees it.
  if (projectImportsDecimalJs) {
    out.set(NODE_FILES.decimalSetup, DECIMAL_SETUP_TS);
    // Both entry modules import it: the deployed server loads index.ts, the
    // browser playground loads boot.ts without it.
    for (const entry of [NODE_FILES.hostIndex, NODE_FILES.hostBoot]) {
      out.replace(
        entry,
        (out.get(entry) as string).replace(
          "// Auto-generated.\n",
          `// Auto-generated.\nimport "${NODE_MODULES.decimalSetup}";\n`,
        ),
      );
    }
  }
  if (!usingMikro) out.set("drizzle.config.ts", DRIZZLE_CONFIG);
  out.set("Dockerfile", renderDockerfileTs(hasMigrations));
  out.set(".dockerignore", DOCKERIGNORE_TS);
  out.set("certs/.gitkeep", "");
  // Pooled domain-side repository PORTS (audit S7) — the `<Agg>RepositoryPort`
  // interfaces the concrete repositories `implements` and the domain services
  // depend on (in place of the concrete class).  A raw `out.set` at a fixed
  // `domain/` path (like `domain/ids.ts`).
  //
  // Each context's ports and drizzle read-scope helpers (`<agg>Scope`, which
  // every repository read and write site, the polymorphic base readers and
  // the projection routes call), re-exporting the other contexts'; the host
  // re-exports them all.
  const portsOf = contexts.flatMap((c) => {
    const names = new Set(c.aggregates.map((a) => a.name));
    const file = renderRepositoryPortsFile(
      portSpecs.filter((p) => names.has(p.aggName)),
      c,
    );
    return file ? [{ c, file }] : [];
  });
  const scopesOf = contexts.flatMap((c) => {
    const file = renderReadScopesFile(scopeSpecs.filter((p) => p.ctx === c));
    return file ? [{ c, file }] : [];
  });
  const pooled = (
    list: readonly { c: EnrichedBoundedContextIR; file: string }[],
    kind: "repositoryPorts" | "readScopes",
    host: string,
    extra: readonly string[] = [],
  ): void => {
    const module = (c: EnrichedBoundedContextIR): string => contextModules(c.name)[kind];
    for (const { c, file } of list) {
      out.set(
        contextFiles(c.name)[kind],
        withReexports(
          file,
          list.filter((o) => o.c !== c).map((o) => module(o.c)),
        ),
      );
    }
    if (list.length > 0) {
      out.set(
        host,
        withReexports(
          `// Auto-generated.\n${extra.map((l) => `${l}\n`).join("")}`,
          list.map((o) => module(o.c)),
        ),
      );
    }
  };
  pooled(portsOf, "repositoryPorts", NODE_FILES.hostRepositoryPorts);
  // Every context's helpers declare the same `ScopeUse`; the host names one.
  pooled(
    scopesOf,
    "readScopes",
    NODE_FILES.hostReadScopes,
    scopesOf.length > 1
      ? [`export type { ScopeUse } from "${contextModules(scopesOf[0]!.c.name).readScopes}";`]
      : [],
  );
  // (Node debug wiring, https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md):
  // ONLY under `--sourcemap` — suffix every relative import with its real
  // `.ts`/`.tsx` extension so plain `node --enable-source-maps index.ts`
  // (no tsx/tsup loader) can resolve the whole module graph, chaining
  // through the phase-5 `.ts.map` sidecars straight to `.ddd` coordinates.
  // Flag-off keeps today's extensionless (Bundler-style) imports untouched.
  if (sourcemap) addTsExtensionsForNodeDebug(out);
  return out.assertFinal();
}

function findRepoFor(ctx: BoundedContextIR, name: string): RepositoryIR | undefined {
  const repo = ctx.repositories.find((r) => r.aggregateName === name);
  return repo && withPageMethodNames(repo);
}

// The shared TypeScript/Hono emitter is version-agnostic.  Dep pins
// are owned by the active backend
// *package* (`src/platform/hono/<vN>/pins.ts`) and threaded in as a
// parameter; the emitter never imports a package (no shared→package
// edge), so it stays usable by any backend version — a new version
// just passes different pins.
export interface BackendPins {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

/** The `decimal.js` pin a project carrying `money` (or exact `decimal`
 *  arithmetic) depends on. */
export const DECIMAL_JS_VERSION = "10.6.0";

/** The `jose` pin a project verifying OIDC tokens depends on. */
export const JOSE_VERSION = "5.10.0";

function projectPackageJson(
  pins: BackendPins,
  opts: {
    name: string;
    withMoney: boolean;
    withOidc?: boolean;
    /** scheduling.md, M-T4.1 — a `node-cron` dep, added only when an owned
     *  timerSource uses a real `cron:` expression (an `every:`-only deployable
     *  uses a bare setInterval and needs no dep). */
    withCronTimers?: boolean;
    /** M-T4.4 — the `ioredis` broker-client dep, added only when the
     *  deployable wires a redis-bound channelSource via `channels:`. */
    withRedisChannels?: boolean;
    /** M-T4.4 — the `amqplib` broker-client dep (+ its types), added
     *  only when the deployable wires a rabbitmq-bound channelSource. */
    withRabbitChannels?: boolean;
    /** M-T4.4 — the `kafkajs` broker-client dep (MIT, ships its own
     *  types), added only when the deployable wires a kafka-bound
     *  channelSource. */
    withKafkaChannels?: boolean;
    resourceDeps?: Record<string, string>;
    hasSeeds?: boolean;
    /** The project ships `platform/migrate-cli.ts` (a migration chain). */
    hasMigrations?: boolean;
    /** The operator jobs the project ships (`jobEntries`). */
    jobs?: readonly { script: string; file: string }[];
    persistence?: "drizzle" | "mikroorm";
    /** (Node debug wiring) — a `debug` script that runs
     *  the project under plain Node (no tsx/tsup loader), chaining Node's
     *  own `--enable-source-maps` through the phase-5 `.ts.map` sidecars
     *  straight to `.ddd` coordinates.  Requires the sibling
     *  `addTsExtensionsForNodeDebug` import rewrite (this file's caller) —
     *  both are gated on the SAME `--sourcemap` flag, so they always ship
     *  together.  Targets the docker image's node:24 (unflagged type
     *  stripping); see https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md for why
     *  `--experimental-strip-types` is deliberately NOT included. */
    debugScript?: boolean;
  },
): string {
  const mikro = opts.persistence === "mikroorm";
  // mikroorm applies the migration chain with its own runner (no drizzle-kit),
  // so it drops the drizzle dep/devDep + the `db:*` CLI scripts; @mikro-orm
  // packages take their place.  Default `drizzle` keeps the existing shape byte-identical.
  const { "drizzle-orm": _drizzleOrm, ...depsNoDrizzle } = pins.dependencies as Record<
    string,
    string
  >;
  const { "drizzle-kit": _drizzleKit, ...devDepsNoDrizzle } = pins.devDependencies as Record<
    string,
    string
  >;
  const dependencies = mikro
    ? {
        ...depsNoDrizzle,
        "@mikro-orm/core": MIKRO_ORM_VERSION,
        "@mikro-orm/postgresql": MIKRO_ORM_VERSION,
      }
    : { ...pins.dependencies };
  const devDependencies = {
    ...(mikro ? { ...devDepsNoDrizzle } : { ...pins.devDependencies }),
    // pg-boss (the durable cron-timer store, scheduling.md) ships its
    // own types, so no @types devDep is needed for the timer path.
    // Types for the amqplib broker dep — devDep so the
    // generated project's `tsc --noEmit` resolves `import amqp from "amqplib"`.
    ...(opts.withRabbitChannels ? { "@types/amqplib": "0.10.8" } : {}),
  };
  // `db:migrate` runs the generated runner (`platform/migrate-cli.ts`, over the
  // `migrate` the boot path calls); absent without a migration chain to apply.
  const migrateScript = opts.hasMigrations ? { "db:migrate": `tsx ${NODE_FILES.migrateCli}` } : {};
  const dbScripts = mikro
    ? migrateScript
    : {
        // Loom owns the SQL generation end-to-end; `drizzle-kit` stays for
        // introspection (`generate`, `push`, `studio`).  `db:migrate` is never
        // `drizzle-kit migrate`: that wraps every pending file in one
        // transaction and cannot apply a no-transaction-marked `CREATE INDEX
        // CONCURRENTLY` file.
        "db:generate": "drizzle-kit generate",
        ...migrateScript,
        "db:push": "drizzle-kit push",
        "db:studio": "drizzle-kit studio",
      };
  return (
    JSON.stringify(
      {
        name: opts.name,
        version: "0.0.0",
        type: "module",
        private: true,
        scripts: {
          dev: `tsx ${NODE_FILES.hostIndex}`,
          build: "tsup",
          typecheck: "tsc --noEmit",
          test: "vitest run",
          ...dbScripts,
          ...Object.fromEntries((opts.jobs ?? []).map((j) => [j.script, `tsx ${j.file}`])),
          // First-boot seed runner (database-seeding.md) — emitted only when
          // the model declares a `seed` block, else `db/seed-cli.ts` doesn't
          // exist.  A separate CLI file: the importable db/seed.ts must carry
          // no self-executing entry (a run-directly guard misfires once tsup
          // bundles it into dist/index.js, seeding before migrations).
          ...(opts.hasSeeds ? { "db:seed": `tsx ${NODE_FILES.seedCli}` } : {}),
          // (Node debug wiring, --sourcemap only): plain
          // Node, no tsx/tsup loader — see the `debugScript` jsdoc above.
          ...(opts.debugScript
            ? { debug: `node --enable-source-maps ${NODE_FILES.hostIndex}` }
            : {}),
        },
        dependencies: {
          ...dependencies,
          ...(opts.withMoney ? { "decimal.js": DECIMAL_JS_VERSION } : {}),
          // OIDC token verification (D-AUTH-OIDC) — jose owns JWKS fetch +
          // signature/claims validation in the generated verifier.
          ...(opts.withOidc ? { jose: JOSE_VERSION } : {}),
          // Durable timer scheduler (scheduling.md) — pg-boss runs
          // cron: timers as Postgres-backed durable jobs (single-fire + retry);
          // cron-parser computes the previous boundary for the coalesce-once
          // catch-up.  An `every:`-only deployable needs neither (in-process).
          ...(opts.withCronTimers ? { "pg-boss": "12.38.0", "cron-parser": "5.10.2" } : {}),
          // Broker transport — ioredis (MIT, design §6a)
          // speaks RESP to the compose-provisioned Valkey sidecar.
          ...(opts.withRedisChannels ? { ioredis: "5.11.1" } : {}),
          // Broker transport — amqplib (MIT, design §6a)
          // speaks AMQP 0-9-1 to the compose-provisioned RabbitMQ sidecar.
          ...(opts.withRabbitChannels ? { amqplib: "0.10.9" } : {}),
          // Broker transport — kafkajs (MIT, design §6a)
          // only when a kafka-bound channelSource is wired.
          ...(opts.withKafkaChannels ? { kafkajs: "2.2.4" } : {}),
          ...(opts.resourceDeps ?? {}),
        },
        devDependencies,
      },
      null,
      2,
    ) + "\n"
  );
}

const DRIZZLE_CONFIG = `// Auto-generated.  Drizzle Kit configuration — adjust to taste.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./${NODE_FILES.hostSchema}",
  out: "./${NODE_FILES.migrations}",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres",
  },
});
`;

// Shared primitive-schema helpers — emitted to `lib/schemas.ts` when
// the project uses money.  Single canonical wire-shape for the
// money primitive: parses a decimal-formatted string, surfaces parse
// failures as typed Zod issues (so bad input becomes a typed 400, not
// an uncaught throw → 500), and exposes the parsed `Decimal`
// instance to route handlers.  Routes reference `moneySchema` rather
// than redeclaring the chain at every field site.
export const LIB_SCHEMAS_MONEY_TS = `// Auto-generated.  Do not edit by hand.
import Decimal from "decimal.js";
import { z } from "@hono/zod-openapi";

/**
 * Wire schema for the \`money\` primitive.
 *
 * Inbound JSON: a decimal-formatted string (\`"123.4500"\`).  Parses
 * to a \`decimal.js\` Decimal instance.  Format violations and parse
 * failures both surface as typed Zod issues — invalid input becomes
 * a 400 with the field name attached, not an uncaught throw.
 */
export const moneySchema = z.string().transform((s: string, ctx: any) => {
  if (!${TS_MONEY_GRAMMAR}.test(s)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: \`${fieldValuePrefix("money-grammar")}: \${JSON.stringify(s)}\`,
      params: { ${TS_RUNTIME.issueCode}: ${JSON.stringify(fieldCode("money-grammar"))}, ${TS_RUNTIME.issueValues}: { value: s } },
    });
    return z.NEVER;
  }
  // RANGE, not format: the grammar above already passed, and what is left is a
  // magnitude question the COLUMN answers.  Without this a 40-digit price is a
  // well-formed decimal string every parser accepts, so it reached
  // ${tsMoneyColumnLabel()} and the DATABASE refused it
  // — a 500 for a client fault.  Counted on the digits
  // rather than computed, so a value too large to hold is never constructed.
  if (s.replace(/^-/, "").split(".")[0]!.replace(/^0+(?=\\d)/, "").length > ${tsMoneyIntegerDigits()}) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: \`${fieldValuePrefix("money-range")}: \${JSON.stringify(s)}\`,
      params: { ${TS_RUNTIME.issueCode}: ${JSON.stringify(fieldCode("money-range"))}, ${TS_RUNTIME.issueValues}: { value: s } },
    });
    return z.NEVER;
  }
  try {
    return ${numericEncode(TS_NUMERIC, "money", "find-param", "s")};
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: \`${fieldValuePrefix("money-grammar")}: \${JSON.stringify(s)}\`,
      params: { ${TS_RUNTIME.issueCode}: ${JSON.stringify(fieldCode("money-grammar"))}, ${TS_RUNTIME.issueValues}: { value: s } },
    });
    return z.NEVER;
  }
});
`;

/** `debugImports` — (Node debug wiring, `--sourcemap`
 *  only): once `addTsExtensionsForNodeDebug` suffixes relative imports with
 *  their real `.ts`/`.tsx` extension, plain `tsc --noEmit` (the project's
 *  own `typecheck` script) rejects them with TS5097 ("An import path can
 *  only end with a '.ts' extension when 'allowImportingTsExtensions' is
 *  enabled") unless that option is set — confirmed empirically, see
 *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md. `noEmit` (already set below) is the other
 *  half of that flag's precondition. Flag-off keeps this field absent, so
 *  the emitted tsconfig.json is byte-identical to before. */
export function projectTsconfigJson(debugImports: boolean): string {
  return (
    JSON.stringify(
      {
        compilerOptions: {
          // ES2022 is the highest target drizzle-kit's bundled
          // @esbuild-kit/esm-loader accepts; tsup's own `target: "node24"`
          // (in tsup.config.ts) is what governs the prod bundle.
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          // tsup handles emit (single bundled `dist/index.js`); tsc is
          // type-check only via `npm run typecheck`.
          noEmit: true,
          // Node's type stripping (the debug run path) rejects `namespace`,
          // `enum` and parameter properties; docs/debugging.md.
          erasableSyntaxOnly: true,
          // `Bundler` resolution lets relative imports omit the `.js`
          // extension — esbuild (via tsup at build time, tsx at dev
          // time, vite-node at test time) resolves them.
          ...(debugImports ? { allowImportingTsExtensions: true } : {}),
        },
        include: ["**/*.ts"],
        exclude: ["node_modules", "dist"],
      },
      null,
      2,
    ) + "\n"
  );
}

/** Significant digits `Decimal` computes with.  decimal.js defaults to 20, which
 *  rounds a product/quotient that .NET (`decimal`, 28-29 digits) and Python
 *  (`decimal` context, 28) keep exact; 28 is the floor all backends agree on. */
const DECIMAL_PRECISION = 28;
const DECIMAL_SETUP_TS = `// Auto-generated.  Do not edit by hand.
// decimal.js computes with 20 significant digits by default; the other
// backends keep 28, so configure the shared Decimal constructor to match.
import Decimal from "decimal.js";

Decimal.set({ precision: ${DECIMAL_PRECISION} });
`;

function renderVitestConfig(withDecimalSetup: boolean): string {
  return `// Auto-generated.  Pins the test root to THIS project so
// vitest never walks up into an enclosing repo's config — without this file a
// generated tree dropped inside such a repo ran zero of its own tests and still
// exited 0.  No \`include\`: vitest's default globs decide what runs.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: fileURLToPath(new URL(".", import.meta.url)),${
      withDecimalSetup ? `\n    setupFiles: ["./${NODE_FILES.decimalSetup}"],` : ""
    }
  },
});
`;
}

/** `tsup.config.ts`: one bundle per entry point, the server's first. */
function renderTsupConfig(jobs: readonly string[]): string {
  return TSUP_CONFIG.replace(
    `entry: ["${NODE_FILES.hostIndex}"]`,
    `entry: ${JSON.stringify([NODE_FILES.hostIndex, ...jobs]).replaceAll(",", ", ")}`,
  );
}

export const TSUP_CONFIG = `// Auto-generated.  tsup bundles index.ts → dist/index.js for
// production.  Externals match runtime deps from package.json so
// pg's native bindings + drizzle's heavy modules stay outside the
// bundle (loaded from node_modules at runtime).
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["${NODE_FILES.hostIndex}"],
  format: ["esm"],
  target: "node24",
  outDir: "dist",
  sourcemap: true,
  clean: true,
  splitting: false,
  // \`tsc --noEmit\` (npm run typecheck) is the type-check; tsup is
  // build-only, no .d.ts emit needed.
  dts: false,
});
`;

/** The boot-time drizzle migrate call, retried with capped exponential backoff
 *  while the database is unreachable (`BOOT_DB_RETRY`, eval item #24).  Only a
 *  connection-shaped failure is retried — drizzle 0.45 wraps driver errors in
 *  `DrizzleQueryError`, so the code is read off `err` or its `cause` chain; a
 *  migration whose SQL fails logs `migration_failed` — carrying every link of
 *  that chain with the driver's Postgres `code`/`detail`/`constraint` — and
 *  aborts boot at once. */
function renderHonoBootMigrate(
  tables: SystemTables,
  usingMikro: boolean,
  databases?: readonly DatabaseBinding[],
): string {
  const { maxAttempts, baseDelayMs, maxDelayMs } = BOOT_DB_RETRY;
  const folder = `"./${NODE_FILES.migrations}"`;
  // On a deployable with several databases each one gets the chains that go in
  // it, as its own migrator.
  const migrateCalls = usingMikro
    ? databases === undefined
      ? [`    await ${T.migrate}(db, { migrationsFolder: ${folder} });`]
      : databases.map(
          (dbase, i) =>
            `    await ${T.migrate}(${i === 0 ? "db" : `db${i}`}, { migrationsFolder: ${folder}, database: ${JSON.stringify(dbase.name)} });`,
        )
    : databases === undefined
      ? [
          `    await ${T.asMigrator}(db, (owner) => ${T.migrate}(owner, { migrationsFolder: "./${NODE_FILES.migrations}" }));`,
        ]
      : databases.map(
          (dbase, i) =>
            `    await ${T.asMigrator}(${i === 0 ? "db" : `db${i}`}, (owner) => ${T.migrate}(owner, { migrationsFolder: ${folder}, database: ${JSON.stringify(dbase.name)} }), ${JSON.stringify(databaseEnvs(dbase).migratorUrl)});`,
        );
  return lines(
    "",
    "// Apply pending schema migrations before serving traffic.  The runtime",
    `// migrator (${NODE_FILES.migrate}) applies each chain ${NODE_FILES.chains}`,
    `// lists, tracking each in its own \`<schema>.${tables.name.migrations}\`;`,
    "// idempotent across boots.  Bracketed with the catalog migration",
    "// lifecycle events (observability.md) — the migrator runs the",
    "// whole batch in one opaque call, so there's no per-migration",
    "// `migration_applied` seam (Hono limitation; Python/.NET emit it).",
    "// A database that is not reachable YET (refused / DNS / starting up) is",
    `// retried up to ${maxAttempts} attempts with capped exponential backoff, so a`,
    "// late db no longer kills the container on first boot.",
    `const BOOT_DB_RETRYABLE = new ${jsGlobal("Set")}([`,
    '  "ECONNREFUSED",',
    '  "ECONNRESET",',
    '  "ENOTFOUND",',
    '  "EAI_AGAIN",',
    '  "ETIMEDOUT",',
    '  "EHOSTUNREACH",',
    '  "57P03", // cannot_connect_now — "the database system is starting up"',
    "]);",
    "// The connection-shaped link of the error chain (drizzle wraps the driver",
    "// error as `cause`), rendered for the retry log — undefined when none is.",
    "function bootDbUnreachableReason(err: unknown): string | undefined {",
    "  for (let cause: unknown = err; cause instanceof Error; cause = cause.cause) {",
    "    const code = (cause as { code?: unknown }).code;",
    '    if (typeof code === "string" && BOOT_DB_RETRYABLE.has(code)) {',
    "      return `${code}: ${cause.message}`;",
    "    }",
    "    if (/Connection terminated|timeout exceeded when trying to connect/i.test(cause.message)) return cause.message;",
    "  }",
    "  return undefined;",
    "}",
    "// Every link of the error chain, with the Postgres fields the driver",
    "// carries (`code`, `detail`, `constraint`).  drizzle's message is",
    "// `Failed query: <sql>: <reason>`; the detail — e.g. `Key (number)=(T-1) is",
    "// duplicated` on a unique index over existing rows — lives on the wrapped",
    "// driver error, so the migration_failed line must walk to it.",
    "function bootMigrationError(err: unknown): string {",
    "  const parts: string[] = [];",
    "  for (let cause: unknown = err; cause instanceof Error; cause = cause.cause) {",
    "    const pg = cause as { code?: unknown; detail?: unknown; constraint?: unknown };",
    "    let part = cause.message;",
    '    if (typeof pg.code === "string") part += ` [${pg.code}]`;',
    '    if (typeof pg.detail === "string") part += ` detail: ${pg.detail}`;',
    '    if (typeof pg.constraint === "string") part += ` constraint: ${pg.constraint}`;',
    "    parts.push(part);",
    "  }",
    '  return parts.length > 0 ? parts.join(" | caused by: ") : String(err);',
    "}",
    renderHonoBaseLogCall("migrationsStarting"),
    `for (let attempt = 1, maxAttempts = ${maxAttempts}; ; attempt++) {`,
    "  try {",
    "    await underBootLock(async () => {",
    ...migrateCalls.map((l) => `  ${l}`),
    "    });",
    `    ${renderHonoBaseLogCall("migrationsComplete")}`,
    "    break;",
    "  } catch (err) {",
    "    const reason = bootDbUnreachableReason(err);",
    "    if (attempt < maxAttempts && reason !== undefined) {",
    `      const delayMs = Math.min(${baseDelayMs} * 2 ** (attempt - 1), ${maxDelayMs});`,
    `      ${renderHonoBaseLogCall("dbConnectRetry", "attempt, max_attempts: maxAttempts, delay_ms: delayMs, error: reason")}`,
    "      await new Promise((resolve) => setTimeout(resolve, delayMs));",
    "      continue;",
    "    }",
    `    ${renderHonoBaseLogCall("migrationFailed", "error: bootMigrationError(err)")}`,
    "    throw err;",
    "  }",
    "}",
    "",
  );
}

/** `underBootLock`, the boot entry's one-replica-at-a-time door.  Replicas of a
 *  deployable start together, and neither the migrator nor the `CREATE … IF NOT
 *  EXISTS` of the start-up sequence is safe to run twice at once.  The lock is a
 *  transaction's, so a connection pooler cannot strand it, and it is polled:
 *  a replica blocked inside a lock call would hold a snapshot, which a
 *  `CREATE INDEX CONCURRENTLY` in the lock holder's migration waits for. */
function renderBootLock(usingMikro: boolean): string {
  const attempt = "select pg_try_advisory_xact_lock(hashtext('boot')) as locked";
  const wait = "await new Promise((resolve) => setTimeout(resolve, 200));";
  return lines(
    "",
    "// One replica starts at a time: the statements a boot runs to create and",
    "// fill its tables are not safe to run twice at once.",
    "function underBootLock<T>(run: () => Promise<T>): Promise<T> {",
    ...(usingMikro
      ? [
          "  const connection = db.getConnection();",
          "  return connection.transactional(async (trx) => {",
          `    while (!((await connection.execute(${JSON.stringify(attempt)}, [], "all", trx)) as { locked: boolean }[])[0]?.locked) {`,
        ]
      : [
          "  return db.transaction(async (tx) => {",
          `    while (!(await tx.execute(${T.sql}\`${attempt}\`)).rows[0]?.locked) {`,
        ]),
    `      ${wait}`,
    "    }",
    "    return run();",
    "  });",
    "}",
    "",
  );
}

/** What the deployable's start-up sequence wires — the inputs of both
 *  `boot.ts` (the sequence itself) and `index.ts` (the server around it). */
interface ProjectEntryConfig {
  /** Where the deployable keeps its system tables. */
  readonly systemTables: SystemTables;
  readonly runMigrationsAtBoot: boolean;
  readonly userShape?: UserIR;
  readonly resourceImports: readonly string[];
  readonly runSeedsAtBoot: boolean;
  readonly usingMikro: boolean;
  readonly outboxRelay: boolean;
  readonly inboxPurge: boolean;
  /** Some body sends to another database (`keepsSendResults`). */
  readonly sendResultPurge: boolean;
  readonly hasRealtime: boolean;
  readonly oidc: boolean;
  readonly hasTimers: boolean;
  readonly hasChannels: boolean;
  /** The replicas pass completion notices over this binding (`noticeBackplane`). */
  readonly noticeBackplane?: { csName: string; subject: string };
  readonly hasChannelConsumers: boolean;
  readonly nativePort: number;
  /** A timer tick carried by a channel this deployable binds to a broker is
   *  published through the tee, so a consumer on another deployable sees it. */
  readonly timerTicksOverBroker: boolean;
  readonly inProcessDispatcherEmitted: boolean;
  /** `http/projections.ts` exports `projectionTee`. */
  readonly projectionTeeEmitted: boolean;
  /** What admits a tenant other than the caller's own on this deployable, when it
   *  signs callers in: boot binds the gate's reads to the db. */
  readonly orgAdmission?: OrgAdmission;
  /** A tenant can be closed (`hostedClosableRegistry`): every delivery path runs
   *  behind `dropClosedOrgs`. */
  readonly dropsClosedOrgs: boolean;
  /** Every database, first one first, when the deployable keeps state in
   *  more than one (`databasesOf`): one connection and one migration run
   *  each, registered in `platform/databases.ts`. */
  readonly databases?: readonly DatabaseBinding[];
}

/** Indent every non-empty line of `text` by two spaces. */
function indentBlock(text: string): string {
  return text.replace(/^(?=.)/gm, "  ");
}

/**
 * `boot.ts` — the deployable's whole start-up sequence as one function,
 * `bootApp(db, opts) → { app, stop }`: first-boot seeds, the user verifier,
 * the event dispatchers, the channel transports + publish tee + consumer loop,
 * the outbox relay and the timer scheduler.  Two hosts run it: the generated `index.ts` (pool, migrations,
 * `serve`, shutdown around it) and the browser playground's runtime worker
 * (PGlite, no `serve`).  One function is what keeps the two from drifting —
 * `test/generator/typescript/boot-entry-census.test.ts` fails when `index.ts`
 * grows start-up logic outside it.
 *
 * `opts` carries the browser's answers, each defaulting to the deployed
 * behaviour: `verifier: "dev-stub"` (no IdP is reachable from the preview),
 * `infra: "in-process"` (no broker and no second Postgres connection — the
 * brokers become one in-memory transport and `cron:` timers run in-process),
 * and `channelTransport` (the seam an emulated broker plugs into).
 */
function renderProjectBootTs(cfg: ProjectEntryConfig): string {
  const {
    usingMikro,
    userShape,
    runSeedsAtBoot,
    outboxRelay,
    inboxPurge,
    sendResultPurge,
    hasRealtime,
    oidc,
    hasTimers,
    hasChannels,
    hasChannelConsumers,
    noticeBackplane: backplane,
    timerTicksOverBroker,
    inProcessDispatcherEmitted,
    projectionTeeEmitted,
  } = cfg;
  // On a deployable with several databases each database seeds its own
  // contexts' datasets, as its own migrator, with its own marker.
  const seedRun = usingMikro
    ? cfg.databases === undefined
      ? `await ${T.runSeeds}(db);`
      : cfg.databases
          .map(
            (dbase) =>
              `await ${T.runSeeds}(${T.databaseHandle}(${JSON.stringify(dbase.name)}), ${JSON.stringify(dbase.name)});`,
          )
          .join("\n")
    : cfg.databases === undefined
      ? `await ${T.asMigrator}(db, ${T.runSeeds});`
      : cfg.databases
          .map(
            (dbase) =>
              `await ${T.asMigrator}(${T.databaseHandle}(${JSON.stringify(dbase.name)}), (owner) => ${T.runSeeds}(owner, ${JSON.stringify(dbase.name)}), ${JSON.stringify(databaseEnvs(dbase).migratorUrl)});`,
          )
          .join("\n");
  const seedCall = runSeedsAtBoot
    ? `\n// Apply first-boot seed data after migrations (database-seeding.md).\n// Ship-once per dataset via the ${cfg.systemTables.name.seed} marker; idempotent across boots.\n${seedRun}\n`
    : "";
  // Boot asserts a verifier is registered (below) when auth is required.
  // With an `auth { oidc }` block (D-AUTH-OIDC) we register the generated
  // OIDC verifier — unless the host asks for the dev stub (the playground,
  // which reaches no IdP); otherwise we register a permissive dev stub so the
  // stack boots out of the box (replace in production with a real verifier).
  const devStubDoc = `// Dev-stub verifier (platform/auth/dev-stub.ts) — when on, accepts every request as a\n// built-in identity filling every field the \`user { … }\` block declares.\n// Dev-only: the Loom playground (or curl) can override the claims by\n// sending a base64-encoded JSON object in \`${RUNTIME_HEADERS.devClaims}\`; absent the\n// header the built-in identity is used.  REPLACE for production by calling\n// registerUserVerifier(...) with a real JWT-decoding implementation.\n`;
  const devStubRegistration = `${T.registerDevStubVerifier}(true);\n${T.baseLogger}.warn({ event: "auth_dev_stub_registered" });\n`;
  // Without an `auth { oidc }` block the dev stub answers only when the host
  // asks for it (the playground) or ${DEV_AUTH_ENV}=1 is set (the generated dev
  // compose sets it); otherwise it refuses every request and says so once.
  const devStubGated = [
    `// The dev stub is a development login: it answers only under`,
    `// \`verifier: "dev-stub"\` (the playground) or ${DEV_AUTH_ENV}=1, and refuses`,
    `// every request (401) otherwise.`,
    `const devAuth = opts.verifier === "dev-stub" || process.env.${DEV_AUTH_ENV} === "1";`,
    `${T.registerDevStubVerifier}(devAuth);`,
    `if (devAuth) {`,
    `  ${T.baseLogger}.warn({ event: "auth_dev_stub_registered" });`,
    `} else {`,
    `  ${T.baseLogger}.error({ event: "auth_dev_stub_disabled", reason: ${JSON.stringify(DEV_AUTH_DISABLED_LOG)} });`,
    `}`,
    ``,
  ].join("\n");
  const authStubCall = !userShape
    ? ""
    : oidc
      ? `\n// OIDC verifier — validates the IdP's tokens against its\n// JWKS and maps claims onto the typed User.  Configure the issuer /\n// client via the env vars the \`auth { oidc }\` block referenced.\n// \`verifier: "dev-stub"\` registers the dev stub instead: the browser\n// playground reaches no IdP.\nif (opts.verifier === "dev-stub") {\n${indentBlock(devStubRegistration)}} else {\n  ${T.registerOidcVerifier}();\n  ${T.baseLogger}.info({ event: "auth_oidc_verifier_registered" });\n}\n`
      : `\n${devStubDoc}${devStubGated}`;
  // The tenant gate's reads (`src/ir/plan/org-admission.ts`), asked while the ambient
  // frame holds the caller's home principal.
  const admission = cfg.orgAdmission;
  const orgsStore = (name: string): string => ref(tsNamed(NODE_MODULES.orgStore, name));
  const middleware = (name: string): string => ref(tsNamed(authModule("middleware"), name));
  const orgRegistryRegistration = !admission
    ? ""
    : [
        "",
        "// The tenant gate asks the tenancy registry whether the caller can read the",
        "// requested tenant's row.",
        `${middleware("registerOrgRegistry")}({`,
        usingMikro
          ? `  canRead: (org) => ${orgsStore("orgReadable")}(db, org),`
          : `  canRead: (org, handle) => ${orgsStore("orgReadable")}((handle ?? db) as typeof db, org),`,
        ...(admission.membership
          ? [
              `  isMember: (user, org) => ${ref(tsNamed(NODE_MODULES.membershipStore, "openMemberships"))}(db, ${T.systemScope}("tenant gate")).isActive(user, org),`,
            ]
          : []),
        "});",
        ...(admission.recorded
          ? [
              "",
              "// A switch to a tenant other than the home tenant writes the access record.",
              `${middleware("registerAccessRecorder")}({`,
              `  record: (actor, org, reason) => ${orgsStore("openOrgs")}(db, ${T.systemScope}("access record")).recordEntry(actor, org, reason),`,
              "});",
            ]
          : []),
        "",
      ].join("\n");
  // Every dispatcher boot builds folds the projections on the way through, as
  // `createApp`'s default chain does: an event reaching the in-process
  // dispatcher by the relay, a broker consumer or the scheduler folds too.
  const folding = (inner: string, handle = "db", options = ""): string =>
    projectionTeeEmitted ? `${T.projectionTee}(${handle}, ${inner}${options})` : inner;
  // The in-process chain over one database handle: the relay builds it over
  // the transaction each delivery row runs in.
  const inProcessChain = (handle: string): string =>
    withInProcess
      ? hasRealtime
        ? `${T.realtimeTee}(${folding(`${inProcessOpts(handle)}`, handle)})`
        : folding(`${inProcessOpts(handle)}`, handle)
      : hasRealtime
        ? `${T.realtimeTee}(${folding(`${T.NoopDomainEventDispatcher}`, handle)})`
        : folding(`${T.NoopDomainEventDispatcher}`, handle);
  // The in-process dispatcher is constructed once and shared by the outbox
  // relay and/or the timer scheduler (scheduling.md).
  const needsDispatcher = outboxRelay || hasTimers || hasChannels;
  // `createInProcessDispatcher` exists in http/workflows.ts only when the
  // deployable has channel-routed workflow subscriptions.  A pure-producer
  // deployable (wires a broker channel, hosts no reactors) falls back to the
  // always-exported Noop as the tee's inner dispatcher.
  const withInProcess =
    (outboxRelay || hasTimers || hasChannelConsumers) && inProcessDispatcherEmitted;
  // The dispatcher `createApp` gets on the request path — the isolating twin
  // when there are reactors to isolate, else the shared instance.
  const requestEventsVar = withInProcess ? "requestEvents" : "inProcessEvents";
  // The shared instance is declared only where something reads it: the
  // request path without a twin, the broker consumers, the timers, or the
  // mikroorm relay (the drizzle relay builds its own chain per handle).
  // A consumed message whose fold failed is retried and parked, so the broker
  // consumer's instance lets the failure through (the request path isolates it).
  const consumerTwin = hasChannelConsumers && projectionTeeEmitted;
  const consumerEventsVar = consumerTwin ? "consumedEvents" : "inProcessEvents";
  const readsInProcessEvents =
    !withInProcess ||
    (hasChannelConsumers && !consumerTwin) ||
    hasTimers ||
    (outboxRelay && usingMikro);
  // A reactor's own events leave it as a command's do: published to their
  // channel, captured in the outbox, streamed and folded.
  const raises =
    withInProcess && (outboxRelay || hasChannels || hasRealtime || projectionTeeEmitted);
  const raisedOn = (handle: string): string => (raises ? `raise: raisedOn(${handle})` : "");
  const inProcessOpts = (handle: string, extra = ""): string => {
    const opts = [extra, raisedOn(handle)].filter((o) => o !== "").join(", ");
    return `${T.createInProcessDispatcher}(${handle}${opts === "" ? "" : `, { ${opts} }`})`;
  };
  const raisedChain = (): string => {
    const local = hasRealtime
      ? `${T.realtimeTee}(${folding("self", "handle")})`
      : folding("self", "handle");
    const captured = outboxRelay ? `${T.createOutboxDispatcher}(handle, ${local})` : local;
    return hasChannels ? `${T.channelPublishTee}(channelTransports, ${captured})` : captured;
  };
  const sharedExpr = (options = ""): string => {
    const base = withInProcess ? inProcessOpts("db") : `${T.NoopDomainEventDispatcher}`;
    const folded = folding(base, "db", options);
    return hasRealtime ? `${T.realtimeTee}(${folded})` : folded;
  };
  // Every path an event is delivered on drops a closed tenant's events.
  const guarded = (dispatcher: string, handle?: string): string =>
    cfg.dropsClosedOrgs
      ? `${T.dropClosedOrgs}(${dispatcher}${handle === undefined ? "" : `, ${handle}`})`
      : dispatcher;
  const raisedDecl = raises
    ? `// What a reactor raises goes out the way a command's events do.
const raisedOn = (handle: typeof db) => (self: ${TT.DomainEventDispatcher}) =>
  ${raisedChain()};
`
    : "";
  const wiring = !needsDispatcher
    ? "const app = createApp(db);\n"
    : `${
        outboxRelay
          ? `// Transactional outbox (docs/channels.md): durable events (carried by a
// channel with retention: log | work, or consumed by an in-process listener)
// are recorded in ${cfg.systemTables.name.outbox} by the app's dispatcher; the relay
// drains them through the in-process dispatcher at-least-once.  Consumers
// must tolerate redelivery.
`
          : `// In-process event dispatcher — shared with the timer scheduler
// (scheduling.md): tick events dispatch through the same routing sagas use.
`
      }${raisedDecl}${readsInProcessEvents ? `const inProcessEvents = ${guarded(sharedExpr())};\n` : ""}${
        consumerTwin
          ? `// The broker consumer's instance: a failing fold fails the delivery.
const consumedEvents = ${guarded(sharedExpr(", { propagateFailures: true }"))};
`
          : ""
      }${
        withInProcess
          ? `// The request path's twin (workflow.md § Reactor failures): its reactors
// run after the command committed, so a reactor failure is retried, then
// logged \`reactor_failed\` — it never fails the committed command.  ${
              readsInProcessEvents
                ? "The\n// instance above keeps throwing: the relay / consumers / scheduler retry on it."
                : "The\n// relay's own chain keeps throwing, so the relay retries on it."
            }
const requestEvents = ${guarded(
              hasRealtime
                ? `${T.realtimeTee}(${folding(inProcessOpts("db", "isolateReactorFailures: true"))})`
                : folding(inProcessOpts("db", "isolateReactorFailures: true")),
            )};
`
          : ""
      }${
        hasChannels
          ? `// Broker transport (channels.md): one shared connection set per
// CHANNEL_*_URL.  The publish tee routes broker-bound events to the
// broker (co-located consumers receive them via the subscription, not a
// local shortcut); the consumer loop feeds received envelopes into the same
// in-process dispatcher local reactors use.  \`infra: "in-process"\` puts
// every binding on one in-memory transport instead — the browser has no
// broker — and \`channelTransport\` plugs any other transport into the seam.
const inProcessBroker = opts.infra === "in-process" ? ${T.createInProcessTransport}() : undefined;
const channelTransports = ${T.createChannelTransports}(
  opts.channelTransport ?? (inProcessBroker && (() => inProcessBroker)),
);
${
  backplane
    ? // Before the port opens: a notice published ahead of the subscription
      // would not come back to this replica.
      `await ${ref(tsNamed(NODE_MODULES.realtime, "connectNoticeBackplane"))}(channelTransports.get(${JSON.stringify(backplane.csName)})!, ${JSON.stringify(backplane.subject)});\n`
    : ""
}`
          : ""
      }const app = ${
        hasChannels
          ? `createApp(db, ${T.channelPublishTee}(channelTransports, ${
              outboxRelay
                ? `${T.createOutboxDispatcher}(db, ${requestEventsVar})`
                : requestEventsVar
            }))`
          : outboxRelay
            ? `createApp(db, ${T.createOutboxDispatcher}(db, ${requestEventsVar}))`
            : "createApp(db)"
      };
${
  hasChannelConsumers
    ? // Awaited before `bootApp` resolves, so before `serve()`: the port
      // opens — and /ready answers 200 — only once every binding is
      // subscribed.  An envelope published into the gap is dropped by the
      // broker on an ephemeral channel and never redelivered.
      `const stopChannelConsumers = await ${T.startChannelConsumers}(channelTransports, ${consumerEventsVar});\n`
    : ""
}${
  outboxRelay
    ? hasChannels
      ? `// The relay's dispatcher rides the publish tee in RELAY mode: drained
// durable events whose channel is broker-bound publish to the broker
// (design §5 — outbox-drain → broker publish); the rest re-enter the
// local chain.
const stopOutboxRelay = ${T.startOutboxRelay}(db, ${
          usingMikro
            ? guarded(
                `${T.channelPublishTee}(channelTransports, inProcessEvents, { fromRelay: true })`,
              )
            : `(handle) => ${guarded(`${T.channelPublishTee}(channelTransports, ${inProcessChain("handle")}, { fromRelay: true })`, "handle")}`
        });
`
      : cfg.databases
        ? `// One relay per database, each draining that database's outbox.  A
// relayed event reaches a context of another database on that context's own
// connection (\`onDatabase\`).
const relayStops = ${T.DATABASES}.map(({ name }) =>
  ${
    usingMikro
      ? // The mikroorm relay dispatches after its pass commits, on the
        // database's own connection.
        `${T.startOutboxRelay}(${T.databaseHandle}(name), ${guarded(inProcessChain(`${T.databaseHandle}(name)`))})`
      : `${T.startOutboxRelay}(${T.databaseHandle}(name), (handle) => ${guarded(inProcessChain(`${T.ownedBy}(name, handle)`), "handle")})`
  },
);
const stopOutboxRelay = (): void => {
  for (const stopRelay of relayStops) stopRelay();
};\n`
        : `const stopOutboxRelay = ${T.startOutboxRelay}(db, ${
            usingMikro
              ? "inProcessEvents"
              : `(handle) => ${guarded(inProcessChain("handle"), "handle")}`
          });\n`
    : ""
}${
  hasTimers
    ? `// Timer sources (scheduling.md): infrastructure fires tick events on a
// wall-clock cadence.  cron: timers run on pg-boss (durable, retried,
// single-fire across replicas); every: timers run in-process under an
// advisory lock.  \`infra: "in-process"\` runs both in this process alone:
// no pg-boss (it opens its own Postgres connection) and no lock.
const stopTimers = await ${T.startTimerScheduler}(db, ${
        timerTicksOverBroker
          ? `${T.channelPublishTee}(channelTransports, inProcessEvents)`
          : "inProcessEvents"
      }, { infra: opts.infra });
`
    : ""
}`;
  // Teardown, in the order the deployed server always ran it: the relay, the
  // timers, then the consumers (which close the transports they share with
  // the publisher) — or the transports alone for a producer-only deployable.
  const stopLines = [
    outboxRelay ? "stopOutboxRelay();" : null,
    inboxPurge ? "stopInboxPurge();" : null,
    sendResultPurge ? "stopSendResultPurge();" : null,
    hasTimers ? "await stopTimers();" : null,
    hasChannelConsumers
      ? "await stopChannelConsumers();"
      : hasChannels
        ? `await ${T.closeChannelTransports}(channelTransports);`
        : null,
  ].filter((l): l is string => l !== null);
  const stopBody =
    stopLines.length === 0
      ? "  async stop() {},\n"
      : `  async stop() {\n${stopLines.map((l) => `    ${l}\n`).join("")}  },\n`;
  // The verifier assertion belongs to the boot path, not the app factory:
  // `createApp` stays constructible with no verifier (document extraction), and
  // a server that boots without one still fails here, before it serves.
  const authAssert = userShape
    ? `${T.assertUserVerifierRegistered}();\n${renderHonoBaseLogCall("authEnabled", "required: true")}\n`
    : "";
  // Each database's connection, registered before anything runs on one: the
  // first is \`db\`, each further one the host passes.
  const registration = cfg.databases
    ? lines(
        "// The connection of each database (platform/databases.ts): the first is",
        "// `db`, the host passes the rest.",
        `${T.registerDatabase}(${T.DATABASES}[0].name, db);`,
        `for (const { name } of ${T.DATABASES}.slice(1)) {`,
        "  const handle = opts.databases?.[name];",
        "  if (!handle) throw new Error(`database '${name}' has no connection`);",
        `  ${T.registerDatabase}(name, handle);`,
        "}",
        "",
      )
    : "";
  const preamble =
    `${registration}${seedCall}${authStubCall}${authAssert}${orgRegistryRegistration}`.replace(
      /^\n/,
      "",
    );
  // A platform table's purge runs on every database the deployable keeps it in.
  const purges = lines(
    ...(
      [
        [inboxPurge, "InboxPurge", "inboxPurges", T.startInboxPurge],
        [sendResultPurge, "SendResultPurge", "sendResultPurges", T.startSendResultPurge],
      ] as const
    ).flatMap(([on, name, stops, start]) => {
      if (!on) return [];
      if (!cfg.databases) return [`const stop${name} = ${start}(db);`];
      return [
        `const ${stops} = ${T.DATABASES}.map(({ name }) => ${start}(${T.databaseHandle}(name)));`,
        `const stop${name} = (): void => {`,
        `  for (const stopPurge of ${stops}) stopPurge();`,
        "};",
      ];
    }),
  );
  const purge = purges ? `${purges}\n` : "";
  const body = `${preamble}${preamble ? "\n" : ""}${wiring}${purge}return {\n  app,\n${stopBody}};\n`;
  // A deployable that wires nothing option-driven (no auth, no channels, no
  // timers) never reads `opts`.
  const optsParam = /\bopts\./.test(body) ? "opts" : "_opts";
  return `// Auto-generated.
// The deployable's start-up sequence.  The deployed server (index.ts) runs it
// between migrations and \`serve()\`; the browser playground's runtime worker
// runs the same function against PGlite.  Start-up wiring belongs here, never
// in index.ts, so the two hosts cannot drift apart.
import { createApp } from "${NODE_MODULES.hostApp}";

/** How the host wants the app booted.  Every option defaults to the deployed
 *  behaviour; the browser playground sets them because it has no IdP, no
 *  broker and no second Postgres connection. */
export interface BootOptions {
  /** \`"configured"\` (default): the verifier the model declares — OIDC for an
   *  \`auth { oidc }\` block, otherwise the dev stub, which answers only when
   *  ${DEV_AUTH_ENV}=1.  \`"dev-stub"\`: always the dev stub, switched on. */
  verifier?: "configured" | "dev-stub";
  /** \`"external"\` (default): broker drivers from CHANNEL_*_URL and
   *  pg-boss for \`cron:\` timers.  \`"in-process"\`: one in-memory transport for
   *  every channel binding and an in-process \`cron:\` loop — no durability,
   *  no retry, no cross-replica single-fire. */
  infra?: "external" | "in-process";${
    cfg.databases
      ? `
  /** The connection of each database after the first, by name. */
  databases?: Partial<Record<${TT.DatabaseName}, Parameters<typeof createApp>[0]>>;`
      : ""
  }${
    hasChannels
      ? `
  /** The transport behind each channel binding, overriding both of the above
   *  (an emulated broker plugs in here). */
  channelTransport?: (binding: ${TT.ChannelBinding}) => ${TT.ChannelTransport};`
      : ""
  }
}

/** The booted app and the teardown of everything boot started. */
export interface BootedApp {
  app: ReturnType<typeof createApp>;
  /** Stop the relay, the timers and the channel consumers / transports. */
  stop(): Promise<void>;
}

export async function bootApp(
  db: Parameters<typeof createApp>[0],
  ${optsParam}: BootOptions = {},
): Promise<BootedApp> {
${indentBlock(body)}}
`;
}

/** `index.ts` — the deployed server around `bootApp`: the database
 *  connection, migrations, `serve()` and graceful shutdown.  Nothing else:
 *  start-up wiring lives in `boot.ts`, which the playground runs too. */
function renderProjectIndexTs(cfg: ProjectEntryConfig): string {
  const { runMigrationsAtBoot, resourceImports, usingMikro, nativePort } = cfg;
  // Side-effect imports for the resource-client modules (objectStore /
  // queue / api) so their clients instantiate at boot.  Empty for
  // deployables with no such resources.
  const resourceImportBlock = resourceImports.length > 0 ? `${resourceImports.join("\n")}\n` : "";
  // `db/migrate.ts` — Drizzle's migrator plus the non-transactional files a
  // `CREATE INDEX CONCURRENTLY` needs (`emitTypescriptMigrations`).
  const migImport = `${tsImportSlot(NODE_MODULES.migrate)}\n`;
  const migCall = runMigrationsAtBoot
    ? renderHonoBootMigrate(cfg.systemTables, usingMikro, cfg.databases)
    : "";
  const extra = (cfg.databases ?? []).slice(1);
  const extraConnections = extra
    .map((dbase, i) => {
      const env = databaseEnvs(dbase).url;
      if (usingMikro)
        return lines(
          "",
          `// Database '${dbase.name}': its own MikroORM, for the contexts that keep state there.`,
          `if (!process.env.${env}) {`,
          `  throw new Error("${env} is required: the connection of database '${dbase.name}'.");`,
          "}",
          `const orm${i + 1} = await MikroORM.init(mikroConfigFor(process.env.${env}, ${JSON.stringify(dbase.name)}));`,
          `const db${i + 1} = orm${i + 1}.em;`,
        );
      return lines(
        "",
        `// Database '${dbase.name}': its own pool, for the contexts that keep state there.`,
        `if (!process.env.${env}) {`,
        `  throw new Error("${env} is required: the connection of database '${dbase.name}'.");`,
        "}",
        `const pool${i + 1} = ${drizzlePool(env)};`,
        `pool${i + 1}.on("error", (err) => {`,
        "  baseLogger.warn({",
        '    event: "db_disconnected",',
        "    reason: err instanceof Error ? err.message : String(err),",
        "  });",
        "});",
        `const db${i + 1} = drizzle(pool${i + 1}, { schema });`,
      );
    })
    .join("");
  const bootArgs =
    extra.length === 0
      ? "db"
      : `db, { databases: { ${extra.map((dbase, i) => `${JSON.stringify(dbase.name)}: db${i + 1}`).join(", ")} } }`;
  const endPools = ["await pool.end();", ...extra.map((_, i) => `await pool${i + 1}.end();`)].join(
    "\n  ",
  );
  const closeOrms = [
    "await orm.close();",
    ...extra.map((_, i) => `await orm${i + 1}.close();`),
  ].join("\n  ");
  // Persistence wiring (D-REALIZATION-AXES `persistence:`) — drizzle (pg pool +
  // boot-time migrate) vs mikroorm (MikroORM.init + the same boot-time migrate).
  const importHeader = usingMikro
    ? `import { serve } from "@hono/node-server";
import { bootApp } from "${NODE_MODULES.hostBoot}";
${MIKRO_INDEX_IMPORTS.join("\n")}${extra.length > 0 ? `\nimport { mikroConfigFor } from "${NODE_MODULES.mikroConfig}";` : ""}
${migImport}import { baseLogger } from "${obsModule("log")}";
import { shutdownTracing } from "${obsModule("tracing")}";`
    : `import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { serve } from "@hono/node-server";
import * as schema from "${NODE_MODULES.hostSchema}";
import { bootApp } from "${NODE_MODULES.hostBoot}";
${migImport}import { watchDatabase } from "${obsModule("database")}";
import { baseLogger } from "${obsModule("log")}";
import { shutdownTracing } from "${obsModule("tracing")}";`;
  const connectionBlock = usingMikro
    ? `// Persistence connection — owned by the mikroorm PersistenceAdapter\n// (MikroORM.init → EntityManager as \`db\`).\n${mikroConnectionSetup().join("\n")}`
    : `// Persistence connection — owned by the drizzle PersistenceAdapter\n// (DATABASE_URL guard → pg pool → pool-error logging → drizzle db).\n${DRIZZLE_CONNECTION_SETUP.join("\n")}`;
  return `// Auto-generated.
${importHeader}
${resourceImportBlock}
${connectionBlock}${extraConnections}
${renderBootLock(usingMikro)}
const port = Number(process.env.PORT ?? ${nativePort});
baseLogger.info({ event: "server_starting", port, env: process.env.NODE_ENV ?? "development" });
${migCall}
// Start-up sequence (boot.ts): seeds, verifier, dispatchers, channel
// consumers, outbox relay, timers — resolved before the port opens.
const { app, stop } = await underBootLock(() => bootApp(${bootArgs}));
const server = serve({ fetch: app.fetch, port });
baseLogger.info({ event: "server_listening", port });

// Graceful shutdown — stop what boot started, close the HTTP server (stops
// accepting, drains in-flight), then close the database.  Without this
// SIGTERM drops in-flight work and leaves connections lingering.  Both
// SIGTERM (orchestrator) and SIGINT (Ctrl-C) are handled.
async function shutdown(signal: string): Promise<void> {
  baseLogger.info({ event: "server_shutdown", signal });
  await stop();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  baseLogger.info({ event: "server_drained" });
  // Flush buffered OTel spans to the collector before exit (no-op when no
  // OTLP endpoint is configured).
  await shutdownTracing();
  ${usingMikro ? closeOrms : endPools}
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
`;
}

// Multi-stage Dockerfile: build stage installs all deps and compiles
// TypeScript; runtime stage uses a smaller production-only image.
/** The runtime stage's copy of the drizzle migration folder.  Present iff the
 *  project emits `migrations/` — the same `hasMigrations` predicate that
 *  emits the boot-time `migrate(...)` call in index.ts.  A node deployable that
 *  owns no module's migrations emits none, and an unconditional `COPY` of a missing
 *  path fails `docker build` outright (`"/app/migrations": not found`). */
const MIGRATIONS_COPY = `# The runtime migrator reads chains.json, each chain's meta/_journal.json
# and its migration SQL from disk; without these the process crashes on boot.
COPY --from=build /app/${NODE_FILES.migrations} ./${NODE_FILES.migrations}
`;

/** The generated Dockerfile; `copyMigrations` mirrors `hasMigrations`. */
function renderDockerfileTs(copyMigrations: boolean): string {
  return DOCKERFILE_TS_TEMPLATE.replace(
    "__MIGRATIONS_COPY__",
    copyMigrations ? MIGRATIONS_COPY : "",
  );
}

/** Fails the build at once when the registry's TLS certificate cannot be
 *  verified, which is what a TLS-intercepting proxy with no CA in `certs/`
 *  looks like.  npm retries that error like a network fault, so the retry flags
 *  turn it into a silent wait of many minutes.  Any other outcome (an HTTP
 *  status, a refused connection, a timeout) passes: npm rides those out.
 *  `NODE_USE_ENV_PROXY` sends the probe through the proxy npm uses.
 *  `docker/dockerfile.hbs` carries the same step (`test/system/npm-tls-check.test.ts`). */
const NPM_TLS_CHECK_BLOCK = `# npm retries a TLS certificate error like a network fault, which looks like a
# hang.  Check the registry's certificate first, so a build behind a
# TLS-intercepting proxy fails at once and says what to do.
RUN NODE_USE_ENV_PROXY=1 node -e "const url = process.argv[1]; setTimeout(() => process.exit(0), 20000); fetch(url).then(() => process.exit(0), (e) => { const code = String(e.cause?.code); if (!/CERT|ISSUER|SIGNATURE/.test(code)) process.exit(0); console.error('npm cannot verify the TLS certificate of ' + url + ' (' + code + '). Behind a TLS-intercepting proxy, copy its CA certificate (*.crt) into certs/ and build again.'); process.exit(1); })" "$(npm config get registry)"
`;

const DOCKERFILE_TS_TEMPLATE = `# syntax=docker/dockerfile:1
# Auto-generated.

FROM ${NODE_RUNTIME_IMAGE} AS build
WORKDIR /app
# Optional proxy CAs — drop *.crt files into ./certs/ to make npm
# trust them.  The directory always exists (with a .gitkeep), so
# this COPY is a no-op when no CAs are configured.
COPY certs/ /usr/local/share/ca-certificates/
RUN cat /usr/local/share/ca-certificates/*.crt 2>/dev/null >> /etc/ssl/cert.pem || true
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem NPM_CONFIG_CAFILE=/etc/ssl/cert.pem
COPY package.json ./
${NPM_TLS_CHECK_BLOCK}# Use plain "npm install" rather than "npm ci": the generator emits no
# package-lock.json so npm ci exits with EUSAGE.  --no-audit --no-fund
# keeps the build log clean and skips two registry round-trips.  The fetch-retry flags ride out a transient
# ECONNRESET from the registry instead of failing the whole image build.
RUN npm install --no-audit --no-fund --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
COPY . .
# Type-check before bundling: tsup strips types without checking them, so
# without this step a type error in the generated (or hand-edited) sources
# ships in an image that builds green and fails only at runtime.
RUN npm run typecheck
RUN npm run build
# The build's identity, served by GET /info: one hash over every file of the
# generated project as copied in (paths sorted; dependencies and the build
# output left out), so the same generated tree always builds the same hash.
RUN find . -type f ! -path './node_modules/*' ! -path './dist/*' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-64 > dist/${BUILD_HASH_FILE}

FROM ${NODE_RUNTIME_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
__MIGRATIONS_COPY__# Run unprivileged: the base image's \`node\` user (uid 1000), by number so a
# k8s \`runAsNonRoot\` check can verify it.  The app tree stays root-owned and
# read-only to it; data/ is the one directory the process writes (local
# object-store resources default there).
RUN mkdir -p /app/data && chown 1000:1000 /app/data
USER 1000:1000
EXPOSE 3000
# --enable-source-maps: the runtime entry is the BUNDLE (dist/index.js), so
# without it every stack-trace frame names dist/index.js and \`ddd trace\`
# resolves none of them ("no frame matched the sourcemap").  With it, V8 reads
# the emitted dist/index.js.map and frames come back as the real \`api/<context>/
# <agg>.ts:<line>\`, which is what the debug/sourcemap.json keys are cut
# against.  The flag costs a one-off map parse on first throw.
CMD ["node", "--enable-source-maps", "dist/index.js"]
`;

/** The drizzle (migrations-shipping) Dockerfile — the common case. */
export const DOCKERFILE_TS = renderDockerfileTs(true);

const DOCKERIGNORE_TS = `# Auto-generated.
node_modules
out
.git
.env
.env.*
*.log
`;

/** Whether `ctx` serves a history read this deployable emits: a repository
 *  with the derived history read, over the built-in `audit_entries` store of a
 *  change-audited aggregate.  The same condition the route builder gates each
 *  read on. */
function servesHistoryModule(ctx: EnrichedBoundedContextIR): boolean {
  return ctx.repositories.some((r) => r.historyFind !== undefined);
}
