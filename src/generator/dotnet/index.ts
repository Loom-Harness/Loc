import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import { forwardsCallerCredential } from "../../ir/enrich/hosting-facts.js";
import { aggregateTableName } from "../../ir/enrich/storage-names.js";
import { eventLogCarriesTenant, eventsKeepOriginFrame } from "../../ir/enrich/stream-tenancy.js";
import { anyRouteReadsIfMatch } from "../../ir/enrich/version-check.js";
import { type CachedByIdRead, cachePlanFor } from "../../ir/plan/cache.js";
import { historySchemas } from "../../ir/plan/history-tables.js";
import {
  channelPlan,
  deployableNeedsInbox,
  foldsDedupe,
  hasDurableEvents,
  workflowsDedupe,
} from "../../ir/plan/index.js";
import { chainHistories } from "../../ir/plan/migration-chains.js";
import { projectionQueryParams } from "../../ir/plan/projection-params.js";
import { rowScopeWriteGuard } from "../../ir/plan/row-scope.js";
import { testPrincipalShape } from "../../ir/plan/test-principal.js";
import { unionInstanceName } from "../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  DeployableIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  FieldIR,
  RepositoryIR,
  SystemIR,
  TimerSourceIR,
  TypeIR,
  WorkflowIR,
} from "../../ir/types/loom-ir.js";
import {
  isMaterializedProjection,
  isQueryTimeProjection,
  PLAIN_FIND_FLAGS,
} from "../../ir/types/loom-ir.js";
import type { MigrationsIR } from "../../ir/types/migrations-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import {
  aggregatesCanTripDanglingReference,
  aggregatesHaveSavePreconditions,
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../ir/util/aggregate-flags.js";
import { apiResourceBindings } from "../../ir/util/api-resource-binding.js";
import { aggHasAuditedTarget } from "../../ir/util/audit-capability.js";
import { directParentName } from "../../ir/util/containment-parent.js";
import { tenantContextPlan } from "../../ir/util/current-tenant.js";
import { discardedAggregates } from "../../ir/util/discards.js";
import { aggregateHasFileField } from "../../ir/util/file-field.js";
import {
  foreignValueTypeSeeds,
  foreignValueTypes,
  resolveForeignEvents,
  valueObjectFieldTypes,
} from "../../ir/util/foreign-event-types.js";
import {
  foreignIdBrandNames,
  hostedContextIdTypeSources,
  userClaimIdTypeSources,
} from "../../ir/util/foreign-ids.js";
import {
  isTpcBase,
  isTphBase,
  isTphConcrete,
  tableOwnerName,
  tphConcretesOf,
} from "../../ir/util/inheritance.js";
import { mergeContexts } from "../../ir/util/merge-contexts.js";
import { valueObjectPool } from "../../ir/util/reachable-types.js";
import {
  effectiveSavingShape,
  isDocumentShaped,
  isEmbeddedShaped,
  resolveContextSchema,
  resolveDataSourceConfig,
} from "../../ir/util/resolve-datasource.js";
import { hasValueObjectInvariants } from "../../ir/util/value-object-invariants.js";
import { aggregateRouteTypes } from "../../ir/util/wire-policy.js";
import { hatchStub } from "../../util/hatch.js";
import { type BootRequiredSetting, bootRequiredAuthEnv } from "../_auth/boot-required.js";
import { DOTNET_RUNTIME } from "../_symbols/plan.js";

/** True when some aggregate declares an `extern` operation or the context
 *  declares an `extern` command/query handler — the seams whose scaffold-once
 *  stub raises `ExternNotImplementedException` (answered 501). */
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

import { withPageMethodNames } from "../../ir/plan/query-method.js";
import { apiRoutePrefix } from "../../util/api-base.js";
import { rewrite } from "../../util/emission-sink.js";
import { plural, upperFirst } from "../../util/naming.js";
import type { EmitCtx, StyleAdapter } from "../_adapters/index.js";
import { embedSpaInto } from "../_frontend/embedded-spa.js";
import { hasDomainFloorMessages } from "../_i18n/domain-floor.js";
import { finalizeCsUnit } from "../_imports/dotnet.js";
import { spellMarkers } from "../_imports/symbol.js";
import { renderJsonLineFormatter } from "../_obs/render-dotnet.js";
import { unionMembers } from "../_payload/union-wire.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { lineCount, SourceMapRecorder } from "../_trace/sourcemap.js";
import { generateAngularForContexts } from "../angular/index.js";
import { generateFelizForContexts } from "../feliz/index.js";
import { generateReactForContexts } from "../react/index.js";
import { generateSvelteForContexts } from "../svelte/index.js";
import { generateVueForContexts } from "../vue/index.js";
import { emitDotnetApiClients } from "./adapters/api-client.js";
import {
  byLayerLayoutAdapter,
  type DotnetArtifact,
  type DotnetArtifactCategory,
} from "./adapters/by-layer-layout.js";
import { cqrsStyleAdapter } from "./adapters/cqrs-style.js";
import { emitDotnetResourceFiles, resourceClassName } from "./adapters/resource-clients.js";
import { emitAuthFiles } from "./auth-emit.js";
import {
  clashFreeRootNamespace,
  declaredTypeNames,
  dedupeUsings,
  layerClashAliases,
} from "./bcl-collision.js";
import {
  emitBaseReaders,
  emitCommon,
  emitDispatcher,
  emitEnums,
  emitIds,
  emitStampingInterceptor,
  emitValueObjects,
  pruneUnreferencedAmbientKernel,
} from "./context-scaffolding-emit.js";
import { domainUnionFiles } from "./cqrs/dtos.js";
import { canEmitToExpressionFor, emitCriteria } from "./criteria-emit.js";
import {
  renameCsBindings,
  reservedLocal,
  spellCsLocals,
  spellCsMembers,
  spellCsSqlParams,
  underscoredModelNames,
} from "./cs-names.js";
import { DotnetOutputMap } from "./cs-output.js";
import { projectEntityArgs, projectToResponse } from "./dto-mapping.js";
import {
  renderAuditRecord,
  renderAuditRecordConfiguration,
  renderAuditWriter,
  renderAuditWriterInterface,
  renderDapperAuditWriter,
} from "./emit/audit.js";
import {
  renderAuditHistoryReaderInterface,
  renderAuditHistoryTypes,
  renderDapperAuditHistoryReader,
  renderEfAuditHistoryReader,
} from "./emit/audit-history.js";
import { BY_ID_CACHE_PATH, renderByIdCacheModule } from "./emit/by-id-cache.js";
import { renderDotnetChannels } from "./emit/channels.js";
import {
  renderConsumerInboxPort,
  renderDapperConsumerInbox,
  renderEfConsumerInbox,
  renderInboxPurgeService,
} from "./emit/consumer-inbox.js";
import {
  renderDapperDocumentRepository,
  renderDapperEventSourcedRepository,
  renderDapperRepository,
  wireDapperDateOnlyHandler,
} from "./emit/dapper.js";
import {
  dapperSearchPath,
  emitDapperMigrations,
  renderDapperMigrationRunner,
} from "./emit/dapper-migrations.js";
import { renderDapperConnectionLease } from "./emit/dapper-session.js";
import {
  dapperPortRegistrations,
  emitDapperWorkflowPorts,
  emitDapperWorkflowRows,
  renderDapperOutboxDispatcher,
  renderDapperOutboxRelay,
} from "./emit/dapper-workflow.js";
import { renderDomainLog, renderExecutionContextBehavior } from "./emit/domain-log.js";
import { emitDomainServices } from "./emit/domain-service.js";
import { renderEmptyJsonBodyMiddleware } from "./emit/empty-body-middleware.js";
import type { OpFragment } from "./emit/entity.js";
import { renderExternHookImpl } from "./emit/extern.js";
import { renderId } from "./emit/ids.js";
import { renderHttpMetrics } from "./emit/metrics.js";
import {
  type EfMigrationChain,
  efMigrationChainsOf,
  emitDotnetMigrations,
} from "./emit/migrations.js";
import {
  renderOutboxDelivery,
  renderOutboxDispatcher,
  renderOutboxMessage,
  renderOutboxRelay,
} from "./emit/outbox.js";
import { handlersUseUnitOfWork, renderPersistencePortAdapters } from "./emit/persistence-ports.js";
import {
  contextsHaveProvenance,
  renderProvenanceRecord,
  renderProvenanceRecordConfiguration,
  renderProvLineage,
} from "./emit/provenance.js";
import {
  realtimeRoomPlanOf,
  realtimeTenantClaimProperty,
  realtimeTypesOf,
  renderRealtimeDispatcher,
  renderRealtimeHub,
} from "./emit/realtime.js";
import { renderRequestContext } from "./emit/request-context.js";
import { renderRequestContextMiddleware } from "./emit/request-context-middleware.js";
import { renderRequestLoggingMiddleware } from "./emit/request-logging.js";
import { emitDotnetSeeds } from "./emit/seed.js";
import { renderStorageSession } from "./emit/storage-session.js";
import {
  anyTimerUsesCron,
  hangfireJobDiRegistrations,
  hangfireRecurringRegistrations,
  renderTimerScheduler,
  timerServiceFqns,
} from "./emit/timer.js";
import {
  aggregateHasTableValueArray,
  joinEntityName,
  renderAbstractBaseEntity,
  renderConfiguration,
  renderContextIntegrationTest,
  renderCsproj,
  renderDbContext,
  renderDockerfile,
  renderDockerignore,
  renderDocumentConfiguration,
  renderDocumentPoco,
  renderDocumentRepositoryImpl,
  renderEntity,
  renderEnum,
  renderEvent,
  renderEventRecordConfiguration,
  renderEventRecordPoco,
  renderEventSourcedRepositoryImpl,
  renderExceptionFilter,
  renderIDomainEvent,
  renderJoinEntity,
  renderJoinEntityConfiguration,
  renderMalformedPathIdFilter,
  renderNoNulCharAttribute,
  renderOrdinalGenerator,
  renderProblemResponse,
  renderProgram,
  renderRepositoryImpl,
  renderRepositoryInterface,
  renderServiceTestsFile,
  renderSnapshots,
  renderTestCsproj,
  renderTestsFile,
  renderValidationProblem,
  renderValueObject,
  renderValueObjectSchemaMergeFilter,
  renderVoTestsFile,
  VO_MERGE_FILTER_PATH,
} from "./emit.js";
import {
  emitExplicitHandlers,
  emitExplicitRouteController,
  sentRecordResolver,
} from "./explicit-handlers-emit.js";
import {
  buildFindBodies,
  buildRetrievalBodies,
  collectFindBodyUsings,
  collectRetrievalBodyUsings,
} from "./find-emit.js";
import { csNamedRetrievals } from "./find-method-name.js";
import {
  DotnetLayout,
  PLATFORM_DB_CONTEXT,
  ROLE,
  ROLE_ROOT,
  relocate,
  runtimeDbContext,
} from "./layout.js";
import { emitProjectionDispatch, emitProjectionReads } from "./projection-emit.js";
import { emitProjectionRowPersistence } from "./projection-state-emit.js";
import { emitQueryProjections } from "./query-projection-emit.js";
import { collectCsExprUsings } from "./render-expr.js";
import { savePreconditionProblems } from "./save-precondition-arm.js";
import { dotnetSchemaIdOverrides, valueObjectSchemaMerges } from "./schema-ids.js";
import { emitRetrievalSpecs, renderPagingExtension } from "./spec-emit.js";
import { hasAnyWireValidator, renderValidationBehavior } from "./validator-emit.js";
import { emitDispatchHandlers, emitWorkflowInstanceReads, emitWorkflows } from "./workflow-emit.js";
import { emitEventSourcedWorkflowFiles, type OwnerOf } from "./workflow-eventsourced-emit.js";
import { emitWorkflowStatePersistence } from "./workflow-state-emit.js";

// ---------------------------------------------------------------------------
// .NET backend entry point.
//
// `generateDotnetForContexts(…)` returns a Map of relative paths → file
// contents.  Per deployable project it produces:
//
//   Domain/Ids/                    — record-struct ID types
//   Domain/Enums/                  — enums
//   Domain/ValueObjects/           — immutable record-classes
//   Domain/Events/                 — IDomainEvent + per-event records
//   Domain/Common/                 — DomainException, IDomainEventDispatcher
//   Domain/<Plural>/               — aggregate root, parts, repo interface
//   Application/<Plural>/Requests/ — wire-shape request DTOs
//   Application/<Plural>/Responses/— wire-shape response DTOs
//   Application/<Plural>/Commands/ — Mediator commands + handlers
//   Application/<Plural>/Queries/  — Mediator queries + handlers
//   Infrastructure/Persistence/    — AppDbContext + EF configurations
//   Infrastructure/Repositories/   — EF-backed repositories
//   Infrastructure/Events/         — NoopDomainEventDispatcher
//   Api/                           — controllers + DomainExceptionFilter
//   Tests/<Plural>/                — xUnit test classes (when `test` blocks
//                                    are declared in the .ddd source)
//   Program.cs, <ns>.csproj        — hosting entry + project file
// ---------------------------------------------------------------------------

/**
 * The .NET backend entry: emits one deployable's project from its hosted
 * contexts under `namespace` (the pascal-cased deployable name).
 *
 * `system` carries the deployable and its system — the user-claim shape, the
 * auth setting, the migrations and the resolved style adapter.
 */
export function generateDotnetForContexts(
  contexts: EnrichedBoundedContextIR[],
  namespace: string,
  system: {
    deployable: DeployableIR;
    sys: SystemIR;
    frontendContract?: FrontendContract;
    migrations?: MigrationsIR[];
    styleAdapter?: StyleAdapter;
  },
  options: {
    emitTrace?: boolean;
    sourcemap?: SourceMapRecorder;
    /** `.ddd` source text keyed by `OriginRef` source path —
     *  forwarded verbatim into the root `renderEntity` call so the REGULAR
     *  named-operation body loop can weave `#line` directives.  Gated on
     *  `sourcemap` also being present (same honest-skip convention as the
     *  v3 sidecars; enforced at the `renderEntity` call site): no recorder
     *  or no text → no directives, never guessed. */
    sourceTexts?: ReadonlyMap<string, string>;
  } = {},
): Map<string, string> {
  const root = clashFreeRootNamespace(namespace, contexts);
  const out = new DotnetOutputMap(undefined, { root, projectTypes: declaredTypeNames(contexts) });
  const emitTrace = !!options.emitTrace;
  // Regions are recorded against the role paths, then moved with their files.
  const flatMap = options.sourcemap ? SourceMapRecorder.create() : undefined;
  emitProjectFromContexts(contexts, root, out, system, emitTrace, flatMap, options.sourceTexts);
  // Dapper cannot bind `DateOnly` on its own; the handler rides in only when
  // the finished project uses the `date` scalar.
  if (system.deployable.persistence === "dapper") wireDapperDateOnlyHandler(out, namespace);
  out.assertFinal();
  // Every file to its project (`layout.ts`), then the solution's project files.
  const layout = new DotnetLayout({
    root,
    contexts,
    deployable: system.deployable,
    sys: system.sys,
  });
  const placed = new DotnetOutputMap(undefined, {
    root,
    projectTypes: declaredTypeNames(contexts),
  });
  for (const [path, src] of relocate(layout, out, out.owners)) placed.set(path, src);
  const hostCsproj = placed.get("Host/Host.csproj") ?? "";
  const hasTests = [...placed.keys()].some((p) => p.endsWith(".Tests.csproj"));
  for (const [path, src] of [
    ...layout.projectFiles(hostCsproj, hasTests),
    ...layout.markerFiles(),
  ]) {
    if (placed.has(path)) rewrite(placed, path, src);
    else placed.set(path, src);
  }
  for (const [path, src] of layerClashAliases(placed, root, contexts, (a, b) =>
    layout.reaches(a, b),
  ))
    rewrite(placed, path, src);
  for (const [path, src] of dedupeUsings(placed)) rewrite(placed, path, src);
  // The names the emitters reserve are spelled as words (`cs-names.ts`); text
  // moves within its line only.
  const modelNames = underscoredModelNames(contexts);
  for (const [path, src] of spellCsMembers(placed, modelNames)) rewrite(placed, path, src);
  for (const [path, src] of spellCsSqlParams(placed, modelNames)) rewrite(placed, path, src);
  for (const [path, src] of [...placed]) {
    if (!path.endsWith(".cs")) continue;
    const spelled = spellCsLocals(src, modelNames);
    if (spelled !== src) rewrite(placed, path, spelled);
  }
  // Relocation only rewrites a file's header (namespace and usings), so a
  // body region moves by the header's change in line count.
  options.sourcemap?.adopt(flatMap!, (from) => {
    const to = layout.place(from, out.owners.get(from))?.path;
    const was = out.get(from);
    const now = to === undefined ? undefined : placed.get(to);
    if (to === undefined || was === undefined || now === undefined) return undefined;
    const lines = lineCount(now);
    const wasLines = lineCount(was);
    return { path: to, shift: lines - wasLines, lines, wasLines };
  });
  return placed.assertFinal();
}

function emitProjectFromContexts(
  contexts: EnrichedBoundedContextIR[],
  ns: string,
  out: DotnetOutputMap,
  system: {
    deployable: DeployableIR;
    sys: SystemIR;
    frontendContract?: FrontendContract;
    migrations?: MigrationsIR[];
    styleAdapter?: StyleAdapter;
  },
  emitTrace = false,
  sourcemap?: SourceMapRecorder,
  sourceTexts?: ReadonlyMap<string, string>,
): void {
  // Fullstack-dotnet branch — when the deployable declares a `ui:`
  // mount, the .NET project hosts an embedded React SPA from
  // `wwwroot/`.  Controllers move to `/api/*` so the SPA's path
  // namespace stays free for client-side routing; `Program.cs` adds
  // `UseStaticFiles` + `MapFallbackToFile`; the Dockerfile becomes
  // multi-stage and copies the SPA bundle into `wwwroot/`.  See
  // `src/platform/dotnet.ts:mountsUi` + `src/ir/lower/lower.ts` for the
  // upstream wiring.
  const hasEmbeddedSpa = !!system.deployable.uiName;
  // Domain controllers always live under `/api/*` (the shared API base
  // path); `hasEmbeddedSpa` separately drives SPA static-file embedding.
  const routePrefix = apiRoutePrefix();
  // Common files written once per project, regardless of how many
  // contexts contribute their domain code.
  // In-process dispatch (channels.md): does any hosted context have a
  // channel-routed event subscription?  Gates the Mediator-notification
  // dispatcher, the `IDomainEvent : INotification` upgrade, the reactor /
  // starter `INotificationHandler`s, and the Program.cs registration.
  // Projections (projection.md) subscribe like reactors but are omitted from the
  // enricher-stored `eventSubscriptions`; OR them in so a projection-only context
  // still gets the Mediator dispatcher + IDomainEvent notification plumbing (the
  // fold handlers, discovered by assembly scan, otherwise never run).
  // The deployable's channel plan (channels.md "Event routing"): its broker
  // bindings, and the subscriptions routed off its hosted channels plus the
  // wired channels it does not host.  The outbox and dedupe machinery still
  // key off the HOSTED durable channels.
  const chPlan = channelPlan(contexts, system);
  const channelBindings = chPlan.bindings;
  const mergedSubscriptions = chPlan.subscriptions;
  const hasChannels = channelBindings.length > 0;
  // A broker consumer runs when a hosted reactor, event-triggered create or
  // projection fold consumes an event a wired binding carries.
  const hasChannelConsumers = chPlan.consumesFromBroker;
  const hasSubscriptions =
    contexts.some((c) => c.eventSubscriptions.length > 0 || (c.projections?.length ?? 0) > 0) ||
    hasChannelConsumers;
  // Durable broker-bound events (M-T4.4): HOSTED durable events
  // carried by a wired `queue`/`work` (or future `log`) channel — their
  // producer path rides the outbox relay (design §5), never the inline tee.
  const durableBrokerEvents = chPlan.durableBrokerEvents;
  // The outbox tier (channels.md "Event routing"): a hosted durable event is
  // consumed here or carried by a wired binding.  A producer with no local
  // consumer still relays, to publish.
  const hasOutboxTier = chPlan.hasOutbox;
  // Persistence-neutral `ConcurrencyConflictException` — only the Dapper
  // adapter needs it (its version-CAS `SaveAsync` throws it; the EF path keys
  // its 409 arm on `DbUpdateConcurrencyException` instead), so gate the emit on
  // `persistence: dapper` AND some in-scope aggregate needing concurrency so the
  // default EF output stays byte-identical.
  const emitsConcurrencyException =
    system.deployable.persistence === "dapper" &&
    aggregatesNeedConcurrency(contexts.flatMap((c) => c.aggregates));
  // File upload/download (M-T1.2): does a hosted aggregate declare a File field
  // (⇒ emit the shared FileRef record), and which objectStore does this
  // deployable bind (⇒ mount root `/files` over its raw-bytes adapter)?  The IR
  // validator (`loom.file-field-needs-object-storage`) guarantees the binding.
  // File-free ⇒ nothing below fires and the output stays byte-identical.
  const hasFileField = contexts.some((c) => c.aggregates.some((a) => aggregateHasFileField(a)));
  let fileUpload: { putBytes: string; getBytes: string } | undefined;
  if (hasFileField) {
    const wired = new Set(system.deployable.dataSourceNames);
    const storeType = new Map(system.sys.storages.map((s) => [s.name, s.type] as const));
    const objStore = system.sys.dataSources.find(
      (r) => wired.has(r.name) && r.kind === "objectStore",
    );
    const st = objStore ? storeType.get(objStore.storageName) : undefined;
    if (objStore && st) {
      // Fully qualified — Program.cs carries no `using <ns>.Resources`.
      const call = `${ns}.Resources.${resourceClassName(st)}.${upperFirst(objStore.name)}`;
      fileUpload = { putBytes: `${call}_PutBytes`, getBytes: `${call}_GetBytes` };
    }
  }
  // Union the hosted contexts into one synthetic context (ambient enums / VOs
  // deduped by name — see src/ir/util/merge-contexts.ts).
  const mergedBase = mergeContexts(contexts);
  // Foreign events a hosted workflow consumes through a wired channel join
  // the deployable's event vocabulary (record class + DomainEvent routing).
  // EVERY broker-carried event joins too, subscribed or not — the consumer's
  // codec must decode a carried type it has no reactor for (the dispatch
  // no-ops), or the broker driver would wrongly dead-letter it as unknown
  // (the 8a python fix, applied here for parity).
  const knownEventNames = new Set(mergedBase.events.map((e) => e.name));
  const foreignConsumedEvents = resolveForeignEvents(
    [...mergedSubscriptions.map((sub) => sub.event), ...channelBindings.flatMap((b) => b.events)],
    knownEventNames,
    system.sys,
  );
  // The value objects / enums those foreign events — or the hosted contexts'
  // own declarations (D15: a sibling-context enum / VO) — reach: the event
  // record / aggregate names them, so the deployable must declare them (eval
  // item 11) — derived ahead of `emitCommon` because a foreign VO's invariant
  // needs the `ValueObjectInvariantException` it throws.
  const foreignValues = foreignValueTypes(
    foreignValueTypeSeeds(foreignConsumedEvents, contexts),
    system.sys,
    mergedBase,
  );
  emitCommon(ns, out, {
    concurrencyException: emitsConcurrencyException,
    savePrecondition: aggregatesHaveSavePreconditions(contexts.flatMap((c) => c.aggregates)),
    file: hasFileField,
    valueObjectInvariant:
      contexts.some(hasValueObjectInvariants) ||
      foreignValues.valueObjects.some((v) => v.invariants.length > 0),
    domainFloorCodes: contexts.some(hasDomainFloorMessages),
    extern: contexts.some(hasExternOperation),
    deferralKeepsFrame: contexts.some(eventsKeepOriginFrame),
  });
  emitDispatcher(ns, out, hasSubscriptions, system.deployable.persistence !== "dapper");
  out.set(`${ROLE_ROOT.Domain}/Events/IDomainEvent.cs`, renderIDomainEvent(ns, hasSubscriptions));
  // Adapter dispatch context — built once per system-mode emit so
  // every per-aggregate call dispatches through the same EmitCtx
  // (deployable, contexts, sys, migrations).  Threaded into
  // `emitAggregate` only; helpers that don't yet route through
  // adapters keep the existing direct emit-fn calls.
  //
  // The dotnet generator dispatches through the deployable's RESOLVED
  // style adapter, threaded in via `system.styleAdapter`.
  // The system orchestrator resolves it through
  // `platform/resolve-adapters.ts`; the generator never imports
  // `src/platform/` itself, so the backend-packages layering invariant
  // (no `src/generator/* → src/platform/*` edges) holds.  When unresolved,
  // the call sites fall back to the OWN sibling adapter (`./adapters/cqrs-style.js`)
  // — byte-identical under the size-1 real menu, since the resolved adapter IS
  // that sibling.
  const emitCtx: EmitCtx = {
    deployable: system.deployable,
    contexts,
    sys: system.sys,
    migrations: system.migrations,
    emitTrace,
    styleAdapter: system.styleAdapter,
  };
  // Maps each event-sourced stream to its OWNING context so the merged
  // AppDbContext, the workflow handlers, and the instance readers all name the
  // same per-context `<ctx>_events` entity/DbSet.
  const ownerOf = makeOwnerOf(contexts);
  /** Runs an emission once per hosted context, each owned by its context. */
  const perContext = (emit: (c: EnrichedBoundedContextIR) => void): void => {
    for (const c of contexts) out.within({ context: c.name }, () => emit(c));
  };
  // Each context contributes its enums / VOs / events / aggregates.
  for (const ctx of contexts) {
    out.within({ context: ctx.name }, () => {
      emitIds(ctx, ns, out);
      emitEnums(ctx, ns, out);
      emitValueObjects(ctx, ns, out);
      for (const ev of ctx.events) {
        const evPath = `${ROLE_ROOT.Domain}/Events/${ev.name}.cs`;
        const evContent = renderEvent(ev, ns);
        out.set(evPath, evContent);
        sourcemap?.file(evPath, finalizeCsUnit(evContent), ev.origin, `${ctx.name}.${ev.name}`);
      }
      for (const agg of ctx.aggregates) {
        emitAggregate(agg, ctx, ns, out, emitTrace, emitCtx, sourcemap, sourceTexts);
      }
      emitBaseReaders(ctx, ns, out, sourcemap, {
        dapper: system.deployable.persistence === "dapper",
        routePrefix,
        emitCtx,
      });
      // Domain services (domain-services.md) — stateless pure calculators, one
      // `public static class` per `domainService` + its `or`-union return records.
      emitDomainServices(ctx, ns, out);
      // Value-object / domain-service unit tests (test-placement.md) —
      // colocated xUnit classes, emitted only when the subject declares a `test`.
      for (const vo of ctx.valueObjects) {
        const voTests = renderVoTestsFile(vo, ctx, ns, testPrincipalShape(system.sys));
        if (voTests) out.set(`Tests/${ns}.Tests/ValueObjects/${vo.name}Tests.cs`, voTests);
      }
      for (const svc of ctx.domainServices) {
        const svcTests = renderServiceTestsFile(svc, ctx, ns, testPrincipalShape(system.sys));
        if (svcTests) out.set(`Tests/${ns}.Tests/Services/${svc.name}Tests.cs`, svcTests);
      }
      emitWorkflows(ctx, ns, out, {
        routePrefix,
        sys: system.sys,
        sourcemap,
        sentRecord: sentRecordResolver(contexts, ns, out),
      });
      // Explicit application layer (unfoldable-api-derivation.md, A1): emit the
      // `commandHandler` / `queryHandler` Mediator records + handlers.  A no-op
      // for a context that declares none.
      emitExplicitHandlers(ctx, ns, out, system.sys, system.deployable.persistence === "dapper", {
        deployable: system.deployable,
        sys: system.sys,
      });
      emitWorkflowInstanceReads(ctx, ns, out, ownerOf, {
        routePrefix,
        usingDapper: system.deployable.persistence === "dapper",
      });
      // Projection read routes (projection.md) — GET /<prefix>projections/<snake>
      // [/{key}] + the `<Proj>Response` DTOs, over the read-model row DbSet (EF) or
      // raw Npgsql (dapper — decoupled from AppDbContext).
      emitProjectionReads(ctx, ns, out, {
        routePrefix,
        usingDapper: system.deployable.persistence === "dapper",
      });
      // Query-time projections (read-path-architecture.md rev.13) — a live read
      // (source find + join bulk-loads + select) with no folded read-model table.
      emitQueryProjections(ctx, ns, out, {
        routePrefix,
        sourcemap,
        usingDapper: system.deployable.persistence === "dapper",
        contexts,
      });
    });
  }
  // Explicit transport layer (unfoldable-api-derivation.md, A1): one
  // ControllerBase per served api whose `route` list is non-empty, dispatching
  // each route through Mediator.  Routes to non-hosted contexts are skipped.
  for (const apiName of system.deployable.serves) {
    const api = system.sys.apis.find((a) => a.name === apiName);
    if (api)
      out.within({ api: apiName }, () =>
        emitExplicitRouteController(api, api.routes, contexts, ns, out),
      );
  }
  // DbContext + project shell are emitted once, with all aggregates
  // collected from the union of contexts (`mergedBase`, derived above).
  const merged: EnrichedBoundedContextIR = {
    ...mergedBase,
    name: ns,
    events: [...mergedBase.events, ...foreignConsumedEvents],
    eventSubscriptions: mergedSubscriptions,
  };
  // Some consumer here claims in the consumer inbox
  // (`src/ir/plan/consumer-inbox.ts`): the deployable carries the table and
  // runs its purge.  A claiming workflow handler needs the `IConsumerInbox`
  // port (`consumerInbox`).
  const consumerDedupes = deployableNeedsInbox(contexts, chPlan);
  const consumerInbox = workflowsDedupe(merged, chPlan.receivesDurable);

  // Foreign vocabulary emission (M-T4.4): the consumed foreign events' record
  // classes + the id brands they (and correlating workflow state) reference.
  for (const ev of foreignConsumedEvents) {
    out.set(`${ROLE_ROOT.Domain}/Events/${ev.name}.cs`, renderEvent(ev, ns));
  }
  for (const e of foreignValues.enums) {
    out.set(`${ROLE_ROOT.Domain}/Enums/${e.name}.cs`, renderEnum(e, ns));
  }
  for (const vo of foreignValues.valueObjects) {
    out.set(`${ROLE_ROOT.Domain}/ValueObjects/${vo.name}.cs`, renderValueObject(vo, ns));
  }
  const hostedIdNames = new Set(
    contexts.flatMap((c) => c.aggregates.flatMap((a) => [a.name, ...a.parts.map((pt) => pt.name)])),
  );
  const foreignIdNames = foreignIdBrandNames(hostedIdNames, [
    ...foreignConsumedEvents.flatMap((e) => e.fields.map((f) => f.type)),
    ...valueObjectFieldTypes(foreignValues.valueObjects),
    ...hostedContextIdTypeSources([merged]),
    ...userClaimIdTypeSources(system.sys.user),
  ]);
  for (const name of foreignIdNames) {
    out.set(`${ROLE_ROOT.Domain}/Ids/${name}Id.cs`, renderId(name, ns));
  }
  // Broker transport module (M-T4.4) — channel-less projects stay
  // byte-identical.
  // Realtime SSE wire (channels.md Part I): computed before the broker
  // channels emit because the channel tee's typed inner becomes the realtime
  // dispatcher when both are wired (chain: ChannelTee → Realtime → core).
  const realtimeTypes = realtimeTypesOf(merged);
  const hasRealtime = realtimeTypes.length > 0;
  // Rooms + policy-derived routing v1 (channels.md): a tenant-owned context's
  // SSE wire scopes delivery per tenant (never cross-tenant); an untenanted
  // one keeps the broadcast-to-all hub (byte-identical).
  const realtimeRoomPlan = realtimeRoomPlanOf(merged, system.sys);
  const realtimeRoomScoped = hasRealtime && realtimeRoomPlan.tenantScoped;
  // The `User` property the SSE endpoint reads the room key off — the bound
  // `tenancy by user.<claim>`, never the row column `TenantId`.
  const realtimeTenantClaim = realtimeTenantClaimProperty(realtimeRoomPlan);
  // The deployable carries auth: durable events record their EVENT ORIGIN on
  // the outbox row, every envelope carries it, and the relay / consumer
  // deliver inside its system principal (ruling D1, `Auth/EventOrigin.cs`).
  const deployableCarriesAuth = !!(system.deployable.auth?.required && system.sys.user);
  // The by-id read cache (`src/ir/plan/cache.ts`): one module per deployable —
  // the stores, a `ByIdCache` per cached aggregate and the eviction decorator
  // Program.cs wraps each cached repository with.
  const byIdCaches = contexts.flatMap((c) => cachePlanFor(system.sys, c, system.deployable).cached);
  const byIdCacheModule = renderByIdCacheModule(system.sys, system.deployable, byIdCaches, ns);
  if (byIdCacheModule) out.set(BY_ID_CACHE_PATH, byIdCacheModule);
  if (hasChannels) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Channels/ChannelTransport.cs`,
      renderDotnetChannels(
        ns,
        channelBindings,
        merged.events,
        hasChannelConsumers,
        hasRealtime
          ? "RealtimeDomainEventDispatcher"
          : hasOutboxTier
            ? "OutboxDomainEventDispatcher"
            : hasSubscriptions
              ? "InProcessDomainEventDispatcher"
              : "NoopDomainEventDispatcher",
        {
          hasOutbox: hasOutboxTier,
          parksEventId: hasOutboxTier || consumerDedupes,
          durableBroker: durableBrokerEvents.size > 0,
          valueObjects: [...valueObjectPool(mergedBase), ...foreignValues.valueObjects],
          carriesOrigin: deployableCarriesAuth,
        },
      ),
    );
  }
  // In-process dispatch (channels.md): one `INotificationHandler<TEvent>` per
  // channel-routed reactor / event-create, derived over the merged context so
  // a reactor in one hosted context can route off another's channel.
  if (hasSubscriptions) {
    emitDispatchHandlers(
      merged,
      ns,
      out,
      system.sys,
      ownerOf,
      sourcemap,
      chPlan.receivesDurable,
      sentRecordResolver(contexts, ns, out),
    );
    // Projection fold handlers (one INotificationHandler<TEvent> per fold),
    // derived over the merged context so a fold can route off another hosted
    // context's channel — mirrors the reactor derivation above.
    emitProjectionDispatch(
      merged,
      ns,
      out,
      foldsDedupe(merged, chPlan.receivesDurable),
      system.sys,
    );
  }
  // Transactional outbox (docs/channels.md): durable channels
  // (`retention: log | work`) record their events in _outbox and a relay
  // BackgroundService delivers them at-least-once.  BOTH persistence adapters
  // now emit it (M-T6.9): efcore maps the EF `OutboxMessage` entity onto the
  // MigrationsIR-owned table; dapper INSERTs/UPDATEs the same _outbox
  // (migration-chain DDL) through raw Npgsql.  The `OutboxDelivery` AsyncLocal
  // carrier + the dispatcher/relay class NAMES are identical, so Program.cs's
  // registration lines are shared.
  const durableTypes = [...chPlan.hostedDurable].sort();
  const outboxUsesDapper = system.deployable.persistence === "dapper";
  const hasOutbox = hasOutboxTier;
  // The ambient delivery id: the relay and the broker consumer set it, and
  // every consumer that claims in the inbox reads it.
  if (hasOutbox || consumerDedupes) {
    out.set(`${ROLE_ROOT.Domain}/Common/OutboxDelivery.cs`, renderOutboxDelivery(ns));
  }
  if (consumerInbox) {
    out.set(`${ROLE_ROOT.Domain}/Common/IConsumerInbox.cs`, renderConsumerInboxPort(ns));
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/ConsumerInbox.cs`,
      outboxUsesDapper ? renderDapperConsumerInbox(ns) : renderEfConsumerInbox(ns),
    );
  }
  if (consumerDedupes) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Events/InboxPurgeService.cs`,
      renderInboxPurgeService(ns, outboxUsesDapper),
    );
  }
  if (hasOutbox) {
    // The workflow-less durable-broker producer wraps the Noop (no in-process
    // dispatcher exists); the relay publishes broker-bound rows on drain
    // (design §5) instead of redelivering them locally.
    const outboxInner = hasSubscriptions
      ? "InProcessDomainEventDispatcher"
      : "NoopDomainEventDispatcher";
    const relayOpts = {
      durableBroker: durableBrokerEvents.size > 0,
      hasSubscriptions,
      carriesOrigin: deployableCarriesAuth,
    };
    if (outboxUsesDapper) {
      out.set(
        `${ROLE_ROOT.Infrastructure}/Events/OutboxDomainEventDispatcher.cs`,
        renderDapperOutboxDispatcher(ns, durableTypes, outboxInner, deployableCarriesAuth),
      );
      out.set(
        `${ROLE_ROOT.Infrastructure}/Events/OutboxRelayService.cs`,
        renderDapperOutboxRelay(ns, durableTypes, relayOpts),
      );
    } else {
      out.set(`${ROLE_ROOT.Infrastructure}/Persistence/OutboxMessage.cs`, renderOutboxMessage(ns));
      out.set(
        `${ROLE_ROOT.Infrastructure}/Events/OutboxDomainEventDispatcher.cs`,
        renderOutboxDispatcher(ns, durableTypes, outboxInner, deployableCarriesAuth),
      );
      out.set(
        `${ROLE_ROOT.Infrastructure}/Events/OutboxRelayService.cs`,
        renderOutboxRelay(ns, durableTypes, relayOpts),
      );
    }
  }
  // Realtime SSE wire (channels.md Part I): any `delivery: broadcast` channel
  // makes its carried events UI-observable at GET /api/realtime/events.  The
  // hub + dispatcher decorator emit here; Program.cs registers the hub, wraps
  // the dispatcher in the tee, and maps the SSE endpoint.  A broadcast-free
  // deployable emits nothing (byte-identical).
  if (hasRealtime) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Realtime/RealtimeHub.cs`,
      renderRealtimeHub(ns, realtimeTypes, realtimeRoomPlan),
    );
    out.set(
      `${ROLE_ROOT.Infrastructure}/Events/RealtimeDomainEventDispatcher.cs`,
      renderRealtimeDispatcher(ns),
    );
  }
  // Auth files — emitted only when the deployable opts in
  // via `auth: required` AND the system declares a user block (the
  // validator already rejects the half-state).  Computed first
  // because the capability-interface emitter needs to know whether
  // the auditable interceptor can rely on ICurrentUserAccessor.
  const authRequired = !!(system.deployable.auth?.required && system.sys.user);
  if (authRequired) {
    emitAuthFiles(
      system.sys,
      ns,
      out,
      tenantContextPlan(system.sys, system.deployable.contextNames),
    );
  }
  // The principal's id property on the User record (PascalCased; the claim
  // named `id`, else the first field).  Drives the carrier's ActorId accessor
  // (audit/provenance "who computed") AND `currentUser` lifecycle stamps, which
  // resolve the principal id from the ambient RequestContext.  Undefined
  // without auth.
  const userFields = authRequired ? system.sys.user?.fields : undefined;
  const actorIdField = userFields?.find((f) => f.name === "id") ?? userFields?.[0];
  const actorIdProp = actorIdField ? upperFirst(actorIdField.name) : undefined;
  // SaveChangesInterceptor — emitted only when at least one
  // aggregate has stamping rules contributed by macros.  Driven by
  // a per-entity-type switch built from each aggregate's
  // `contextStamps` IR; a `currentUser` stamp resolves the principal
  // id from the ambient RequestContext (so `actorIdProp` is threaded).
  // Skipped for `persistence: dapper` — the EF SaveChangesInterceptor references
  // Microsoft.EntityFrameworkCore (unavailable on the Dapper deployable) and
  // Program.cs never registers it there; the Dapper repository applies the same
  // stamps inline on save (onUpdate mutate / onCreate INSERT-only local).
  if (system.deployable.persistence !== "dapper") {
    emitStampingInterceptor(merged, ns, out, actorIdProp);
  }
  // Reified `criterion` specifications (evaluate face) — additive, not yet
  // wired into invariants/preconditions (see criteria-emit.ts).
  emitCriteria(merged, ns, out);
  const usesStamping = merged.aggregates.some((a) => (a.contextStamps?.length ?? 0) > 0);
  // Persistence selection (D-REALIZATION-AXES `persistence:`): `dapper` replaces
  // the EF Core DbContext + model-derived migrations with an Npgsql/Dapper
  // connection + versioned migrations applied by `DbSchema.EnsureAsync`.  The
  // validator gates dapper to the supported subset, so the EF-only branches
  // below stay byte-identical for the default `efcore`.
  const usingDapper = system.deployable.persistence === "dapper";
  // Provenance (provenance.md) + per-operation audit (audit-and-logging.md)
  // runtimes.  `hasProvenance` drives the lineage SDK + history table +
  // co-located columns; `hasAudit` drives the audit table + writer +
  // per-handler instrumentation.  Provenance is supported on BOTH persistence
  // adapters — the shared ProvLineage SDK + the co-located `<field>_provenance`
  // columns + the append-only `provenance_records` flush; the Dapper repository
  // flushes via raw Npgsql (the migration chain creates the history table) instead of
  // the EF ProvenanceRecord POCO/configuration.  Audit follows exactly that
  // shape, on BOTH adapters — gating it EF-only (`!usingDapper && …`) leaves
  // the handler emitters referencing `IAuditWriter` under Dapper with no
  // runtime emitted: a dangling CS0246 on every audited operation, and
  // create/destroy audit silently dropped.  Dapper stages
  // into a request-scoped buffer the repository drains onto its open
  // transaction, so the atomicity guarantee is the same on both.
  const hasProvenance = contextsHaveProvenance(contexts);
  // Audit table/writer/DbSet emission is gated on the SHARED predicate
  // (operations ∪ creates ∪ destroys) so a lifecycle-only-audited aggregate
  // — `create(...) audited` / `destroy audited` with no audited operation —
  // still gets the audit_records table + IAuditWriter seam.
  const hasAudit = merged.aggregates.some(aggHasAuditedTarget);
  // Entity history (docs/audit.md) — read off the enrichment-derived
  // `historyFind` rather than re-deriving "which aggregates serve history";
  // that derivation is `aggServesHistory` and enrichment already ran it.
  const hasHistory = merged.repositories.some((r) => r.historyFind !== undefined);
  if (usingDapper) {
    // The boot-time migration runner (DbSchema.EnsureAsync).  The migrations it
    // applies are the shared MigrationsIR chain, emitted below beside EF's
    // (`emitDapperMigrations`) — every table the repositories and the workflow /
    // saga / outbox / projection / audit / provenance surfaces read is in that
    // chain, so this adapter keeps no DDL of its own.
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/DbSchema.cs`,
      renderDapperMigrationRunner(ns, chainHistories(system.sys, system.migrations ?? [])),
    );
    // The connection lease every Dapper repository opens + the ambient
    // unit-of-work transaction it enlists in, so a `transactional` workflow's
    // saves share ONE connection + transaction (dapper-session.ts).
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/DapperConnectionLease.cs`,
      renderDapperConnectionLease(ns),
    );
    // Workflow / saga / event-store / projection port adapters + the reused
    // persistence-neutral row POCOs (M-T6.9) — the raw-Npgsql siblings of the
    // EF PersistencePorts.cs; the EF configs / AppDbContext are NOT emitted.
    const eventLogNames = new Set(eventLogContexts(contexts).map((c) => c.name));
    perContext((c) =>
      emitDapperWorkflowRows(
        ns,
        c.workflows,
        c.projections ?? [],
        eventLogNames.has(c.name) ? [c.name] : [],
        out,
      ),
    );
    emitDapperWorkflowPorts(
      ns,
      merged.workflows,
      merged.projections,
      [...eventLogNames],
      merged,
      out,
      handlersUseUnitOfWork(merged),
    );
    // Event-sourced workflow fold classes (Application/Workflows/<Wf>State.cs)
    // are persistence-neutral (JSON codec over the event stream) — reused
    // verbatim on the Dapper path, driven by the same `<ctx>_events` log.
    perContext((c) => emitEventSourcedWorkflowFiles(c.workflows, ns, out, ownerOf));
    // The shared provenance lineage SDK (ProvLineage) — the entity's co-located
    // `<Field>Provenance` property is typed by it.  The EF ProvenanceRecord POCO
    // / EntityTypeConfiguration are NOT emitted (EF-only); the Dapper repository
    // flushes history rows via raw Npgsql and the migration chain owns the
    // `provenance_records` DDL (renderDapperSchema, above).
    if (hasProvenance) {
      out.set(`${ROLE_ROOT.Domain}/Common/ProvLineage.cs`, renderProvLineage(ns));
    }
  } else {
    // Per-context event log (event-log-architecture.md): the shared `EventRecord`
    // POCO + one `<Ctx>EventRecordConfiguration` per event-sourced context, and
    // the matching config-class list threaded into the DbContext so it maps the
    // single `Events` DbSet.  The event table lives in the context's dataSource
    // schema (map-back over `contexts`, since `merged` unions several).
    const resolveEventLogSchema = (c: EnrichedBoundedContextIR): string | undefined =>
      resolveContextSchema(c, system.sys);
    perContext((c) => emitEventLogFiles([c], ns, out, resolveEventLogSchema));
    const docSet = documentAggNames(contexts, system.sys);
    const esSet = eventSourcedAggNames(contexts);
    const embSet = embeddedAggNames(contexts, system.sys);
    // One runtime context per hosted context, over its own tables, and the
    // platform's over the deployable-wide ones; all on one storage session
    // (`emit/storage-session.ts`).  Each maps the deployable-wide tables too,
    // so a repository stages its outbox / provenance / audit rows on its own
    // context, as one save.
    const logged = new Set(eventLogContexts(contexts).map((c) => c.name));
    for (const c of contexts) {
      out.within({ context: c.name }, () =>
        out.set(
          `${ROLE.persistence}/${runtimeDbContext(c.name)}.cs`,
          renderDbContext(
            c,
            ns,
            docSet,
            esSet,
            embSet,
            hasOutbox,
            hasProvenance,
            hasAudit,
            logged.has(c.name) ? [c.name] : [],
            runtimeDbContext(c.name),
          ),
        ),
      );
    }
    out.set(
      `${ROLE.persistence}/${PLATFORM_DB_CONTEXT}.cs`,
      renderDbContext(
        { ...merged, aggregates: [], workflows: [], projections: [] },
        ns,
        docSet,
        esSet,
        embSet,
        hasOutbox,
        hasProvenance,
        hasAudit,
        [],
        PLATFORM_DB_CONTEXT,
      ),
    );
    out.set(`${ROLE.persistence}/StorageSession.cs`, renderStorageSession(ns));
    // The shared owned-collection ordinal value generator — one per project,
    // emitted only when some aggregate maps a value-object array (`Money[]`) to
    // a child table (the owned-collection persistence path in efcore.ts).
    if (
      contexts.some((c) =>
        c.aggregates.some((a) =>
          aggregateHasTableValueArray(a, {
            isDoc: docSet.has(a.name),
            isEmbedded: embSet.has(a.name),
            isEs: esSet.has(a.name),
          }),
        ),
      )
    ) {
      out.set(
        `${ROLE_ROOT.Infrastructure}/Persistence/OwnedCollectionOrdinalGenerator.cs`,
        renderOrdinalGenerator(ns),
      );
    }
    // Provenance runtime shared files — the lineage SDK + the append-only
    // history POCO/configuration.  The co-located columns + per-write capture +
    // flush are emitted per aggregate (entity.ts / efcore.ts / repository.ts).
    if (hasProvenance) {
      // EF path: the lineage SDK + the append-only history POCO + its
      // EntityTypeConfiguration (the Dapper branch above emits only ProvLineage
      // — it flushes history via raw Npgsql, no EF POCO/config).
      out.set(`${ROLE_ROOT.Domain}/Common/ProvLineage.cs`, renderProvLineage(ns));
      out.set(
        `${ROLE_ROOT.Infrastructure}/Persistence/ProvenanceRecord.cs`,
        renderProvenanceRecord(ns),
      );
      out.set(
        `${ROLE_ROOT.Infrastructure}/Persistence/Configurations/ProvenanceRecordConfiguration.cs`,
        renderProvenanceRecordConfiguration(
          ns,
          historySchemas(contexts, system.sys, "provenance")[0],
        ),
      );
    }
    // Persisted workflow-correlation state POCOs + EF configs (one per
    // correlation-bearing workflow); the DbSet/ApplyConfiguration wiring is
    // inside renderDbContext above.  The saga tables live in the workflow's
    // OWNING-context schema (map-back by name over `contexts`, since `merged`
    // unions several), matching the migration DDL.
    const resolveWorkflowSchema = (wf: WorkflowIR): string | undefined => {
      const owningCtx = contexts.find((c) => c.workflows.some((w) => w.name === wf.name));
      return owningCtx ? resolveContextSchema(owningCtx, system.sys) : undefined;
    };
    perContext((c) => emitWorkflowStatePersistence(c.workflows, ns, out, resolveWorkflowSchema));
    // Projection read-model row POCOs + EF configs (one per projection); the
    // DbSet/ApplyConfiguration wiring is inside renderDbContext above.  Rows
    // land in their projection's OWNING-context schema (map-back by name over
    // `contexts`, since `merged` unions several), matching the migration DDL.
    const resolveProjectionSchema = (
      proj: (typeof merged.projections)[number],
    ): string | undefined => {
      const owningCtx = contexts.find((c) =>
        (c.projections ?? []).some((p) => p.name === proj.name),
      );
      return owningCtx ? resolveContextSchema(owningCtx, system.sys) : undefined;
    };
    perContext((c) =>
      emitProjectionRowPersistence(
        (c.projections ?? []).filter(isMaterializedProjection),
        ns,
        out,
        resolveProjectionSchema,
      ),
    );
    // Event-sourced workflows (workflow-and-applier.md A2-S5b): the `<Wf>State`
    // fold class.  Its stream shares the per-context `<ctx>_events` log (shared
    // `EventRecord` POCO + `<Ctx>EventRecordConfiguration`, emitted once per
    // context above), so no per-workflow POCO/config here.
    perContext((c) => emitEventSourcedWorkflowFiles(c.workflows, ns, out, ownerOf));
    // Domain persistence-port adapters: the EF
    // implementations of IUnitOfWork / IWorkflowEventStore / ISagaStateStore /
    // IReadModelStore the orchestration handlers depend on INSTEAD of the
    // concrete AppDbContext.  Emitted when the deployable hosts a workflow or a
    // projection (the port users); byte-identical (no file) otherwise.
    if (
      merged.workflows.length > 0 ||
      merged.projections.length > 0 ||
      handlersUseUnitOfWork(merged)
    ) {
      out.set(
        `${ROLE_ROOT.Infrastructure}/Persistence/PersistencePorts.cs`,
        renderPersistencePortAdapters(ns),
      );
    }
  }
  // Context INTEGRATION tests (test-placement.md) — an in-process,
  // repository-backed cross-aggregate xUnit class reading TEST_DATABASE_URL,
  // bringing the schema up (EF migrations, or the Dapper DbSchema), wiring
  // the repos, and persisting→reading.  Rendered after the persistence branch
  // (AppDbContext) and the auth layer: the test constructs the context with the accessor its
  // constructor takes, and adds the save interceptor the app registers.
  for (const ctx of contexts) {
    const dbContextSrc =
      out.get(`${ROLE_ROOT.Infrastructure}/Persistence/${runtimeDbContext(ctx.name)}.cs`) ?? "";
    const integrationTests = renderContextIntegrationTest(
      ctx,
      ns,
      system.deployable.persistence === "dapper",
      {
        dbContextTakesUser: /DbContext\(DbContextOptions<\w+> options, ICurrentUserAccessor/.test(
          dbContextSrc,
        ),
        interceptor: out.has(`${ROLE_ROOT.Infrastructure}/Persistence/AuditableInterceptor.cs`),
        efChains:
          system.deployable.persistence === "dapper"
            ? []
            : efMigrationChainsOf(system.migrations ?? [], system.sys),
        ...(authRequired && system.sys.user ? { user: testPrincipalShape(system.sys) } : {}),
      },
    );
    if (integrationTests) {
      out.within({ context: ctx.name }, () =>
        out.set(`Tests/${ns}.Tests/${upperFirst(ctx.name)}IntegrationTests.cs`, integrationTests),
      );
    }
  }
  // Per-operation audit shared files — the append-only audit POCO + the
  // IAuditWriter staging seam.  Per-handler before/after capture is emitted in
  // cqrs/commands.ts.  Emitted OUTSIDE the persistence if/else because both
  // adapters need the port and the record: EF stages onto AppDbContext, Dapper
  // buffers and lets the repository drain onto its transaction.
  if (hasAudit) {
    out.set(`${ROLE_ROOT.Infrastructure}/Persistence/AuditRecord.cs`, renderAuditRecord(ns));
    // The EntityTypeConfiguration is EF-only — under Dapper the table's DDL is
    // owned by the migration chain, exactly as it is for provenance_records.
    if (!usingDapper) {
      out.set(
        `${ROLE_ROOT.Infrastructure}/Persistence/Configurations/AuditRecordConfiguration.cs`,
        renderAuditRecordConfiguration(ns, historySchemas(contexts, system.sys, "audit")[0]),
      );
    }
    out.set(
      `${ROLE_ROOT.Application}/Common/IAuditWriter.cs`,
      renderAuditWriterInterface(ns, usingDapper),
    );
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/AuditWriter.cs`,
      usingDapper ? renderDapperAuditWriter(ns) : renderAuditWriter(ns),
    );
  }
  // Entity history shared files (docs/audit.md) — the READ side of the same
  // trail: the `AuditEntry` wire shape + the persistence-neutral read port.
  // Gated on the enrichment-derived `historyFind` rather than on `hasAudit`,
  // because an aggregate can be audited and still serve NO history (every
  // diffable field excluded — see `aggServesHistory`), and a project with no
  // history read must stay byte-identical.
  if (hasHistory) {
    out.set(`${ROLE_ROOT.Application}/Common/AuditHistory.cs`, renderAuditHistoryTypes(ns));
    out.set(
      `${ROLE_ROOT.Application}/Common/IAuditHistoryReader.cs`,
      renderAuditHistoryReaderInterface(ns),
    );
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/AuditHistoryReader.cs`,
      usingDapper ? renderDapperAuditHistoryReader(ns) : renderEfAuditHistoryReader(ns),
    );
  }
  // FluentValidation pipeline — emit the generic
  // ValidationBehavior + the csproj package ref + the
  // Program.cs registrations only when at least one aggregate
  // has wire-translatable invariants / preconditions.  Computed
  // before the exception filter render so its FluentValidation
  // arm is gated on the same flag.
  const usesValidators = merged.aggregates.some((a) =>
    hasAnyWireValidator(a, merged.valueObjects, merged.payloads),
  );
  // Only emit the 23505 → 409 arm when some aggregate declares a `unique (...)`
  // key — a unique-free project stays byte-identical (strict additivity).
  const hasUniqueKeys = aggregatesHaveUniqueKeys(merged.aggregates);
  // Only emit the optimistic-concurrency (DbUpdateConcurrencyException → 409)
  // arm when some in-scope aggregate declares the `versioned` capability OR is
  // event-sourced — the EF event-store append translates a `(stream_id,
  // version)` 23505 collision into DbUpdateConcurrencyException, the same
  // exception the guarded write's stale-write raises.  A project with neither
  // stays byte-identical.
  const hasConcurrency = aggregatesNeedConcurrency(merged.aggregates);
  // The server never translates a response: every refusal carries the catalog
  // `code` a client localizes it by, so there is no backend message catalog.
  out.set(
    `${ROLE_ROOT.Api}/DomainExceptionFilter.cs`,
    renderExceptionFilter(ns, {
      usesValidators,
      usingDapper,
      hasUniqueKeys,
      hasVersioned: hasConcurrency,
      savePreconditionProblems: savePreconditionProblems(contexts),
      // Only emit the 23503 → domain-floor arm when some aggregate carries a
      // cross-aggregate `X id` field — a reference-free project cannot trip a
      // foreign-key violation on a write, so it stays byte-identical.
      hasDanglingRef: aggregatesCanTripDanglingReference(merged.aggregates),
      valueObjectInvariants: contexts.some(hasValueObjectInvariants),
      domainFloorCodes: contexts.some(hasDomainFloorMessages),
      hasExtern: contexts.some(hasExternOperation),
      // App-wide structural-conflict `httpStatus` overrides (M-T3.4a) — the
      // resolved statuses are identical across every hosted context (folded
      // app-wide in enrichment), so any context carries the same map.
      structuralStatuses: contexts[0]?.structuralErrorStatuses,
      aggregateRouteTypes: aggregateRouteTypes(contexts),
    }),
  );
  // Shared RFC 6901 pointer helper + the replacement for MVC's built-in
  // invalid-model-state response (see renderValidationProblem).
  out.set(`${ROLE_ROOT.Api}/ValidationProblem.cs`, renderValidationProblem(ns));
  out.set(`${ROLE_ROOT.Api}/NoNulCharAttribute.cs`, renderNoNulCharAttribute(ns));
  // The unparseable-`{id}` guard (F22).  Unconditional, like every other file
  // in this block: every identity is a guid (the IR has no id value-type
  // axis), so an emit-time gate on it would be an always-true branch nothing
  // could exercise.  The narrowing that matters is inside the filter and is a
  // RUNTIME one — it acts only on an action that actually binds a `Guid id`.
  out.set(`${ROLE_ROOT.Api}/MalformedPathIdFilter.cs`, renderMalformedPathIdFilter(ns));
  // The documented RFC 7807 body every declared 4xx/5xx names.
  out.set(`${ROLE_ROOT.Api}/ProblemResponse.cs`, renderProblemResponse(ns));
  if (usesValidators) {
    out.set(`${ROLE_ROOT.Application}/Common/ValidationBehavior.cs`, renderValidationBehavior(ns));
  }
  // Per-module Postgres migrations — empty `migrations` (non-system
  // entry points) → no-op.  Emitted before the project shell so
  // Program.cs sees `hasMigrations` and adds the
  // `Database.Migrate()` startup call.
  //
  // Dapper applies the SAME chain (D-DAPPER-ALTER / M-T2.17): one versioned
  // `Migrations/<slug>.cs` per MigrationsIR generation, projected onto the
  // Dapper column layout and run by `DbSchema.EnsureAsync` instead of
  // `Database.Migrate()` (Program.cs branches on `usingDapper` first).
  if (usingDapper && system.migrations && system.migrations.length > 0) {
    emitDapperMigrations(system.migrations, ns, out, system.sys);
  }
  // The co-located `<field>_provenance` columns are ordinary MigrationsIR
  // columns, so both runners pick them up from the chain's own generations.
  const hasMigrations = !usingDapper && !!(system.migrations && system.migrations.length > 0);
  const efMigrationChains = hasMigrations
    ? emitDotnetMigrations(system.migrations!, ns, out, system.sys)
    : [];
  // First-boot seed data (database-seeding.md) — emits
  // Infrastructure/Persistence/Seed.cs when the served contexts declare any
  // `seed` block.  Through the domain `Create` (D-SEED-PATH), ship-once per
  // dataset (D-SEED-IDEMPOTENCY).  Program.cs gets `hasSeeds` below so it
  // adds the `Seed.RunSeeds(...)` startup call after `Database.Migrate()`.
  if (merged.seeds.length > 0) {
    // RAW seed rows are hand-built SQL, so they need the same dataSource schema
    // the EF model routes the tables into (the DOMAIN path is qualified by the
    // model mapping itself).
    //
    // …EXCEPT under `persistence: dapper`, whose every statement names tables
    // UNQUALIFIED and resolves them through the connection's `search_path`
    // (`public` + the context schemas the migration chain creates the tables
    // in — `dapperSearchPath`).  The raw seed rides the same connection, so it
    // stays unqualified too.  (Before the chain, F2-ADP-2: qualifying it threw
    // `3F000 schema "catalog" does not exist`, because the old bootstrap never
    // created that schema.)
    emitDotnetSeeds(merged, ns, out, usingDapper, (aggName) => {
      if (usingDapper) return undefined;
      // Resolve through the aggregate's OWNING context, not `merged`: the
      // dataSource bindings name the real contexts, so a merged pseudo-context
      // resolves to nothing and the qualifier would silently go missing again.
      const owning = contexts.find((c) => c.aggregates.some((a) => a.name === aggName));
      const agg = owning?.aggregates.find((a) => a.name === aggName);
      return agg && owning ? resolveDataSourceConfig(agg, owning, system.sys)?.schema : undefined;
    });
  }
  const hasSeeds = out.has(`${ROLE_ROOT.Infrastructure}/Persistence/Seed.cs`);
  // Resource client classes (objectStore / queue / api) + their NuGet
  // deps.  Empty when the deployable wires no consumable
  // resources — the csproj stays byte-identical.
  const resourceEmission = emitDotnetResourceFiles(system.sys, ns);
  for (const [path, content] of resourceEmission.files) out.set(path, content);
  // Typed in-system api clients (M-T4.8).  Separate from the sourceType-routed
  // resource adapters above on purpose: an api-bound resource has no `storage`,
  // so it never reaches a ResourceAdapter at all.  Undefined — hence no file —
  // when this deployable binds no in-system api.
  const apiClients = emitDotnetApiClients(
    apiResourceBindings(system.deployable, system.sys),
    system.sys,
    ns,
  );
  if (apiClients) out.set("Resources/ApiClients.cs", apiClients);
  // TimerSource scheduling (scheduling.md, M-T4.1).  A timer's emit owner is
  // DERIVED: the deployable whose subdomain `migrationsOwner` owns the
  // for-event's context (single-fire lock owner == DB owner).  Filter the
  // system's timers to the ones THIS deployable owns; a timer-free deployable
  // stays byte-identical (no TimerScheduler.cs, no registration, no Hangfire dep).
  // The `every:` tick's advisory lock rides the persistence adapter's own
  // connection (`AppDbContext.Database` on EF, `NpgsqlDataSource` on Dapper);
  // `cron:` jobs need only the dispatcher and Hangfire's own store.
  const ownedTimers: TimerSourceIR[] = (system.sys.timerSources ?? []).filter((ts) => {
    const sub = system.sys.subdomains.find((s) => s.contexts.some((c) => c.name === ts.context));
    return sub?.migrationsOwner === system.deployable.name;
  });
  const hasTimers = ownedTimers.length > 0;
  if (hasTimers) {
    const eventByName = new Map<string, EventIR>(merged.events.map((e) => [e.name, e]));
    out.set(
      `${ROLE_ROOT.Infrastructure}/Scheduling/TimerScheduler.cs`,
      renderTimerScheduler(ownedTimers, eventByName, ns, usingDapper),
    );
  }
  emitProject(merged, ns, out, {
    nativePort: system.deployable.port,
    timers: hasTimers ? ownedTimers : [],
    hasChannels,
    hasChannelConsumers,
    outboxNoopInner: hasOutbox && !hasSubscriptions,
    byIdCaches,
    channelTransports: {
      redis:
        channelBindings.some((b) => b.transport === "redis") ||
        byIdCaches.some((r) => r.storageType === "redis"),
      rabbit: channelBindings.some((b) => b.transport === "rabbitmq"),
      kafka: channelBindings.some((b) => b.transport === "kafka"),
    },
    authRequired,
    userFields: userFields ?? [],
    actorIdProp,
    usesValidators,
    usesStamping,
    runtimeDbContexts: contexts.map((c) => runtimeDbContext(c.name)),
    assemblyMarkers: new DotnetLayout({
      root: ns,
      contexts,
      deployable: system.deployable,
      sys: system.sys,
    }).assemblyMarkers(),
    hasEmbeddedSpa,
    spaOutDir:
      system.deployable.uiFramework === "svelte"
        ? "build"
        : system.deployable.uiFramework === "angular"
          ? "dist/browser"
          : "dist",
    // Feliz builds via `dotnet fable` + `vite build`, so its embedded spa-build
    // Dockerfile stage needs a .NET-SDK+Node image (not the npm-only node base
    // the other four frameworks use).  Every non-feliz framework stays `vite`.
    spaBuildKind: system.deployable.uiFramework === "feliz" ? "feliz" : "vite",
    hasMigrations,
    efMigrationChains,
    hasSeeds,
    emitTrace,
    usingDapper,
    hasSubscriptions,
    hasOutbox,
    consumerInbox,
    inboxPurge: consumerDedupes,
    hasRealtime,
    realtimeRoomScoped,
    realtimeTenantClaim,
    hasAudit,
    hasHistory,
    hasProvenance,
    // Dapper persistence-port DI (M-T6.9): closed bindings keyed off the
    // pre-merge event-log context names — computed here (index has `contexts`)
    // and threaded to Program.cs.  Empty on the EF path (it uses open generics).
    dapperSearchPath: usingDapper ? dapperSearchPath(system.migrations ?? []) : undefined,
    dapperPortRegistrations: usingDapper
      ? dapperPortRegistrations(
          ns,
          merged.workflows,
          merged.projections,
          eventLogContexts(contexts).map((c) => c.name),
        )
      : [],
    resourceNugetDeps: resourceEmission.nugetDeps,
    fileUpload,
    oidc: !!(authRequired && system.sys.auth),
    bootRequiredAuth: authRequired && system?.sys.auth ? bootRequiredAuthEnv(system.sys.auth) : [],
    forwardCallerCredential:
      authRequired && !!system && forwardsCallerCredential(system.deployable, system.sys),
  });
  emitTestProject(merged, ns, out, resourceEmission.nugetDeps);
  // Fullstack mode — generate the React project under ClientApp/.
  // The SPA hits `/api/*` on its own origin (apiBaseUrl: ""), so
  // `api/config.ts` produces `fetch("/api/...")`-shaped calls that
  // line up with the .NET controllers' new route prefix.  Filter
  // out files the .NET project owns (Dockerfile, .dockerignore,
  // certs, e2e suite — the .NET project ships its own equivalents
  // at the root).
  if (hasEmbeddedSpa && system) {
    // Frontend dispatch by the ui's framework — `framework: svelte` /
    // `framework: vue` / `framework: angular` embed their static SPAs
    // under ClientApp/ exactly like the React embed (same /api origin,
    // same wwwroot serving; only the SPA build output dir differs —
    // `build` for svelte, `dist/browser` for angular — see
    // renderDockerfile).
    const embedOpts = {
      apiBaseUrl: "/api",
      pathPrefix: "ClientApp/",
      frontendContract: system.frontendContract,
    };
    const uiFw = system.deployable.uiFramework;
    const spaFiles =
      uiFw === "svelte"
        ? generateSvelteForContexts(contexts, system.sys, system.deployable, embedOpts)
        : uiFw === "vue"
          ? generateVueForContexts(contexts, system.sys, system.deployable, embedOpts)
          : uiFw === "angular"
            ? generateAngularForContexts(contexts, system.sys, system.deployable, embedOpts)
            : uiFw === "feliz"
              ? generateFelizForContexts(contexts, system.sys, system.deployable, embedOpts)
              : generateReactForContexts(contexts, system.sys, system.deployable, embedOpts);
    // Drop the SPA pack's host-owned root files (Dockerfile / .dockerignore /
    // certs / e2e) and emit ClientApp/.gitignore — shared with the java /
    // python embed hosts (see embedded-spa.ts).
    embedSpaInto(out, spaFiles, uiFw);
  }
  // Ambient kernel: root-level enums / value objects are in scope for every
  // context, so every deployable emitted every one of them.  Drop the ones no
  // other file in THIS project names (see `pruneUnreferencedAmbientKernel`).
  // Runs after the last emitter, so it reads the complete project.
  pruneUnreferencedAmbientKernel(out);
}

// ---------------------------------------------------------------------------
// Per-aggregate emission
// ---------------------------------------------------------------------------

function emitAggregate(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
  emitTrace: boolean,
  /** Adapter-dispatch context — the CQRS step routes through the
   *  deployable's resolved style adapter (`cqrsStyleAdapter` by default) and
   *  the byLayer layout's `pathFor`. */
  emitCtx: EmitCtx,
  /** Source-map recorder (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/source-map-debug-kickoff.md) — present
   *  only under `--sourcemap`.  No-op when absent, so output stays
   *  byte-identical. */
  sourcemap?: SourceMapRecorder,
  /** `.ddd` source text keyed by `OriginRef` source path —
   *  forwarded into the root `renderEntity` call only (entity parts carry
   *  no operations, so weaving would be a no-op there anyway). */
  sourceTexts?: ReadonlyMap<string, string>,
): void {
  const aggFolder = plural(agg.name);
  const construct = `${ctx.name}.${agg.name}`;
  // Persistence selection (needed as early as the abstract-base branch below —
  // a Dapper TPH base's shared table comes from the migration chain, not an EF config).
  const usingDapperEarly = emitCtx.deployable.persistence === "dapper";
  // Per-aggregate placement: route the aggregate's domain + persistence files
  // through the byLayer layout, the one layout this backend emits.
  const layout = byLayerLayoutAdapter;
  const place = (
    name: string,
    category: DotnetArtifactCategory,
    content: string,
    origin?: OriginRef,
    opFragments?: OpFragment[],
  ): void => {
    const path = layout.pathFor(
      { name, content, category, aggregateName: agg.name } as DotnetArtifact,
      emitCtx,
    );
    out.set(path, content);
    sourcemap?.file(path, finalizeCsUnit(content), origin, construct);
    // Statement-granular sub-regions (source-map) — layered onto
    // the whole-file region just recorded above, anchored by exact-text
    // search against this SAME final content, so they land at the right
    // absolute lines.
    if (sourcemap && opFragments) {
      for (const frag of opFragments) {
        sourcemap.fragment(
          path,
          finalizeCsUnit(content),
          spellMarkers(frag.fragmentText),
          frag.subRegions,
        );
      }
    }
  };
  // An abstract base owns no repository / routes.  A TPC (`ownTable`) base owns
  // no table either — emit just the class (Ignore<Base>()d at the DbContext) so
  // the polymorphic reader + concretes have a C# base.  A TPH (`sharedTable`)
  // base, by contrast, IS the table owner: emit the mapped class (owns the
  // shared Id) + its EF configuration (ToTable + HasDiscriminator over the
  // concretes).  Either way, stop — everything below is per concrete aggregate.
  if (agg.isAbstract) {
    if (isTphBase(agg, ctx.aggregates)) {
      // The TPH base owns the single shared table.  Emit the mapped abstract
      // entity (owns the shared `<Base>Id`) on every persistence axis.
      place(
        `${agg.name}.cs`,
        "entity",
        renderAbstractBaseEntity(agg, ns, { tph: true }),
        agg.origin,
      );
      // EF path: the base's EntityTypeConfiguration owns the table (`ToTable` +
      // `HasDiscriminator`) — it must carry the SAME dataSource schema/tablePrefix
      // the migration stamps on that table (the owning context's Postgres schema),
      // else EF issues `INSERT INTO "vehicles"` while the migration created
      // `"fleet"."vehicles"` → `relation "vehicles" does not exist` at runtime.
      // Dapper path: the migration chain owns the shared-table DDL (id +
      // `kind` + base + nullable union of concrete columns), so no EF config is
      // emitted (it would reference Microsoft.EntityFrameworkCore, absent here).
      if (!usingDapperEarly) {
        const baseDs = emitCtx ? resolveDataSourceConfig(agg, ctx, emitCtx.sys) : undefined;
        place(
          `${agg.name}Configuration.cs`,
          "ef-configuration",
          renderConfiguration(agg, ns, ctx, {
            schema: baseDs?.schema,
            tablePrefix: baseDs?.tablePrefix,
            tph: { role: "base", concretes: tphConcretesOf(agg, ctx.aggregates) },
          }),
          agg.origin,
        );
      }
    } else {
      place(`${agg.name}.cs`, "entity", renderAbstractBaseEntity(agg, ns), agg.origin);
    }
    return;
  }
  // A concrete subtype inherits the abstract base's fields from the base class
  // instead of re-declaring them; thread the base name + its field set through
  // so renderEntity emits `: <Base>` and skips the inherited fields.  A TPH
  // concrete additionally shares the base's single-table Id (`sharesIdentity`),
  // so it declares no `Id` of its own and mints the inherited `<Base>Id`.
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
      }
    : undefined;
  // The strongly-typed id class for this aggregate's key.  `tableOwnerName`
  // resolves a TPH concrete to its base (the shared single-table key it
  // inherits); a standalone aggregate / TPC concrete keeps its own `<Agg>Id`,
  // so this is byte-identical off the TPH path.  Threaded through the
  // repository + CQRS emitters so every id surface names the right class.
  const idClass = `${tableOwnerName(agg, ctx.aggregates)}Id`;
  const repo = findRepoFor(ctx, agg.name);
  // Repository-shaped artifacts (interface + impl) prefer the RepositoryIR's
  // own origin (the `repository X for Y { }` declaration) when the model has
  // one, falling back to the owning aggregate's origin otherwise.
  const repoOrigin = repo?.origin ?? agg.origin;
  // dataSource resolution drives BOTH the table-mapping knobs (schema /
  // tablePrefix) and the saving SHAPE.  `isDoc` (shape: document)
  // switches this aggregate onto the document-persistence path: a
  // single JSONB column + STJ round-trip, no normalised entity table,
  // no join tables.  With no binding config, resolution falls back to the
  // aggregate header's `normalised(…)` (the default).
  const ds = resolveDataSourceConfig(agg, ctx, emitCtx.sys);
  const shape = effectiveSavingShape(agg, ds);
  // Event-sourced (`persistedAs: eventLog`) wins over the saving-shape axis:
  // the aggregate persists to a `<agg>_events` stream (an EF event-record
  // entity), folded on load — no state table, no document, no join tables.
  const isEs = agg.persistedAs === "eventLog";
  const isDoc = !isEs && shape === "document";
  const isEmbedded = !isEs && shape === "embedded";
  // The `ToSnapshot()` / `FromSnapshot(...)` round-trip seam on the entity (+
  // its `<Agg>Snapshot` DTOs) is emitted for document shape on every backend AND
  // for the Dapper embedded path (which serialises each containment's part
  // snapshots into a JSONB column — EF embedded uses owned-type `.ToJson()`
  // instead, so it doesn't need the seam).
  const usingDapperPersistence = emitCtx.deployable.persistence === "dapper";
  const snapshotSeam = isDoc || (usingDapperPersistence && isEmbedded);

  for (const part of agg.parts) {
    place(
      `${part.name}.cs`,
      "entity",
      renderEntity(
        part,
        false,
        ns,
        agg.name,
        directParentName(agg, part.name, agg.name),
        emitTrace,
        snapshotSeam,
      ),
      agg.origin,
    );
  }
  // Exception-less operation returns (exception-less.md): precompute opName →
  // Domain union name + variant members where the bounded context is in scope,
  // so the entity emitter can type the method + thread the variant order.
  const operationReturnUnions = new Map<
    string,
    {
      name: string;
      members: ReturnType<typeof unionMembers>;
      selfArgs?: string;
      encode: (domainExpr: string, t: TypeIR) => string;
    }
  >();
  for (const op of agg.operations) {
    if (op.returnType?.kind !== "union") continue;
    const members = unionMembers(op.returnType.variants, ctx);
    // The aggregate's own arm (`return this`) is built from the aggregate's
    // wire projection, unmasked: a domain method has no request principal.
    const selfArm = members.some((m) => m.tag === agg.name && m.shape === "record");
    operationReturnUnions.set(op.name, {
      name: unionInstanceName(op.returnType.variants),
      members,
      // The aggregate's union records are typed at their RESPONSE wire shape
      // (`cqrs/dtos.ts`), so every field is encoded with the DTO mapper's
      // codec as the variant is built — money/decimal, datetime, a value
      // object's `<VO>Response`, a part's projection — not only the numerics.
      encode: (domainExpr, t) =>
        projectToResponse(
          domainExpr,
          t,
          ctx,
          undefined,
          `${ns}.${ROLE_ROOT.Application}.${plural(agg.name)}.Responses`,
        ),
      ...(selfArm
        ? { selfArgs: projectEntityArgs("this", agg, ctx, { unionVariant: true, unmasked: true }) }
        : {}),
    });
  }
  // Only collected when a recorder is actually threaded in — a no-sourcemap
  // run pays no per-statement bookkeeping cost.
  const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
  place(
    `${agg.name}.cs`,
    "entity",
    renderEntity(
      agg,
      true,
      ns,
      agg.name,
      // A root aggregate has no ParentId; pass its own name for the unused slot.
      agg.name,
      emitTrace,
      snapshotSeam,
      superType,
      operationReturnUnions,
      opFragments,
      construct,
      // C5 (M-T6.75): `#line` weaving is a `--sourcemap` feature — without a
      // recorder the output must stay byte-identical to a plain generate,
      // even though the CLI always hands `sourceTexts` down.
      sourcemap ? sourceTexts : undefined,
    ),
    agg.origin,
    opFragments,
  );
  // Extern (b): an aggregate with any `extern` op is emitted `partial`;
  // the user supplies the implementing half of each `<Op>Core` hook in a
  // co-located SCAFFOLD-ONCE partial (`<Agg>.Extern.cs`) that regeneration
  // preserves (the `loom:scaffold-once` marker → CLI writer keeps the on-disk
  // copy).  Routed through `place`, beside the entity file.
  const externHookImpl = renderExternHookImpl(agg, ns);
  if (externHookImpl) {
    place(
      `${agg.name}.Extern.cs`,
      "entity",
      hatchStub(externHookImpl, `${ctx.name}.${agg.name}`),
      agg.origin,
    );
  }
  // Pure Domain union types for exception-less operation returns — Domain-layer
  // artifacts (the aggregate method produces them), placed alongside the entity.
  for (const f of domainUnionFiles(agg, ctx, ns)) {
    place(f.name, "entity", f.content, agg.origin);
  }
  // Views whose source is this aggregate become parameterless,
  // filtered, list-returning finds on the repository.  Synthesised
  // here so all the existing find emission paths (interface,
  // implementation, EF Core configuration) pick them up uniformly.
  const mergedRepo = mergeViewsAsFinds(agg, repo, ctx);
  const repoWithViews = mergedRepo && withPageMethodNames(mergedRepo);
  // Context retrievals (retrieval.md) targeting this aggregate emit a
  // `<Query>Async` repository method on every saving shape — a criterion
  // read calls it whatever the shape.  The relational and embedded
  // repositories run it as a query (an Ardalis spec on EF, SQL on Dapper); the
  // document and event-sourced ones have no queryable state columns and answer
  // it in memory (`inMemoryRunMethodLines`), so only `queryRetrievals` reach
  // the spec / query-body emitters.
  const aggRetrievals = csNamedRetrievals(ctx, agg.name);
  // The emitters call the instance `aggregate`; the file calls it after its
  // type, unless a read's parameter already is an `aggregate`.
  const readParams = [...(repoWithViews?.finds ?? []), ...aggRetrievals].flatMap((r) => r.params);
  const nameInstance = (src: string): string =>
    readParams.some((p) => p.name === "aggregate")
      ? src
      : renameCsBindings(src, {
          aggregate: reservedLocal(DOMAIN_NAMES.csharp.stem(agg.name), "aggregate"),
        });
  const queryRetrievals = isDoc || isEs ? [] : aggRetrievals;
  // Some body drops a tentative change to this aggregate → its repository
  // carries `Discard`.
  const discards = discardedAggregates(ctx).has(agg.name);
  place(
    `I${agg.name}Repository.cs`,
    "repository-interface",
    nameInstance(
      renderRepositoryInterface(agg, repoWithViews, ns, aggRetrievals, idClass, discards),
    ),
    repoOrigin,
  );
  // Each retrieval emits an Ardalis `Specification<T>` (where + sort) the
  // EF repository's `<Query>Async` consumes via `.WithSpecification(...)`.
  // EF-only: the Dapper repository renders retrievals as parameterised SQL
  // (no Ardalis dependency on that persistence axis).
  if (emitCtx.deployable.persistence !== "dapper") {
    emitRetrievalSpecs(agg, queryRetrievals, ctx, ns, out);
  }
  // A find with a `where` expression that lowers to `Regex.IsMatch`
  // declares its System.Text.RegularExpressions dependency; the
  // repository impl emitter then adds the using.  Retrieval `where`
  // predicates contribute the same way.
  const repoImplUsings = collectFindBodyUsings(repoWithViews, new Set<string>(), ns);
  collectRetrievalBodyUsings(aggRetrievals, repoImplUsings, ns);
  // The command load renders the write scope too (`GetByIdForWriteAsync`), and
  // an `exists` there names the quantified aggregate's type.
  const writeGuard = rowScopeWriteGuard(agg);
  if (writeGuard) collectCsExprUsings(writeGuard.predicate, repoImplUsings, ns);
  // A retrieval/find whose `where` is a reified criterion consumes its
  // `Criterion` class's `ToExpression` → needs Domain.Criteria.
  const consumesCriterion =
    queryRetrievals.some(
      (r) => r.criterionRef && canEmitToExpressionFor(r.criterionRef.name, ctx, agg.name),
    ) ||
    (repoWithViews?.finds ?? []).some(
      (f) => f.criterionRef && canEmitToExpressionFor(f.criterionRef.name, ctx, agg.name),
    );
  if (consumesCriterion) {
    repoImplUsings.add(`${ns}.${ROLE_ROOT.Domain}.Criteria`);
  }
  const findBodies = buildFindBodies(agg, repoWithViews, ctx);
  const retrievalBodies = buildRetrievalBodies(agg, queryRetrievals, ctx);
  // Persistence selection (D-REALIZATION-AXES `persistence:`): `dapper`
  // emits an Npgsql/Dapper repository (and no EF configuration / document /
  // join-table files — the validator gates those features out for dapper);
  // `efcore` (default) keeps the EF Core repository + configuration path
  // byte-identical.
  const usingDapper = emitCtx.deployable.persistence === "dapper";
  if (usingDapper) {
    // The request principal's id property (PascalCased) — present only when the
    // deployable carries auth.  Threaded to the Dapper repository so a bare
    // `currentUser` lifecycle stamp resolves the principal id from the ambient
    // RequestContext, exactly as the EF AuditableInterceptor does (index.ts's
    // `actorIdProp` for the interceptor).  Undefined without auth (a principal
    // stamp is then rejected upstream by loom.stamp-principal-without-auth).
    const authed = !!(emitCtx.deployable.auth?.required && emitCtx.sys.user);
    const userFields = authed ? emitCtx.sys.user?.fields : undefined;
    const actorIdField = userFields?.find((f) => f.name === "id") ?? userFields?.[0];
    const actorIdProp = actorIdField ? upperFirst(actorIdField.name) : undefined;
    // Dapper event store (persistedAs: eventLog) reuses the persistence-agnostic
    // domain fold + CQRS create chain; only the repository is Dapper-specific.
    // The `<ctx>_events` table ships in the migration chain.
    place(
      `${agg.name}Repository.cs`,
      "repository-impl",
      nameInstance(
        isEs
          ? renderDapperEventSourcedRepository(
              agg,
              repoWithViews,
              ns,
              findBodies,
              ctx.name,
              [...repoImplUsings].sort(),
              ctx.aggregates,
              aggRetrievals,
              hasDurableEvents(ctx),
            )
          : isDoc
            ? renderDapperDocumentRepository(
                agg,
                repoWithViews,
                ns,
                findBodies,
                [...repoImplUsings].sort(),
                ctx.aggregates,
                aggRetrievals,
              )
            : renderDapperRepository(
                agg,
                repoWithViews,
                ns,
                aggRetrievals,
                actorIdProp,
                isEmbedded,
                // TPH concrete: persist to the shared base table, discriminated by
                // `kind = '<Concrete>'`, threading the shared `<Base>Id`.
                tphBase ? { baseName: tphBase.name, discriminator: agg.name } : undefined,
                ctx.aggregates,
                ctx,
              ),
      ),
      repoOrigin,
    );
    if (isDoc || isEmbedded) {
      // Document / embedded shape (Dapper): the containment sub-graph serialises
      // through the `<Agg>Snapshot` DTOs (the entity's `ToSnapshot`/`FromSnapshot`
      // methods, emitted under the snapshot seam, do the mapping).  Document
      // folds the WHOLE aggregate into one JSONB blob; embedded folds each
      // containment into its own JSONB column beside the flat root columns.  No
      // `<Agg>Document` EF POCO / configuration — the migration chain owns the table DDL.
      place(`${agg.name}Snapshots.cs`, "entity", renderSnapshots(agg, ns), agg.origin);
    }
  } else if (isEs) {
    // Event-sourced: the repository folds the per-context `<ctx>_events` log
    // (filtered by `stream_type = "<Agg>"`) on load and appends on save.  The
    // shared `EventRecord` POCO + the per-context `<Ctx>EventRecordConfiguration`
    // are emitted ONCE per project/context (event-log-architecture.md), not per
    // aggregate — see `emitEventLogFiles`.  No normalised entity configuration,
    // no document, no join tables.
    place(
      `${agg.name}Repository.cs`,
      "repository-impl",
      nameInstance(
        renderEventSourcedRepositoryImpl(agg, repoWithViews, ns, findBodies, ctx.name, {
          extraUsings: [...repoImplUsings].sort(),
          idClass,
          pool: ctx.aggregates,
          retrievals: aggRetrievals,
          durable: hasDurableEvents(ctx),
        }),
      ),
      repoOrigin,
    );
  } else {
    place(
      `${agg.name}Repository.cs`,
      "repository-impl",
      nameInstance(
        isDoc
          ? renderDocumentRepositoryImpl(agg, repoWithViews, ns, findBodies, {
              extraUsings: [...repoImplUsings].sort(),
              idClass,
              retrievals: aggRetrievals,
              pool: ctx.aggregates,
            })
          : renderRepositoryImpl(agg, repoWithViews, ns, ctx.aggregates, findBodies, {
              extraUsings: [...repoImplUsings].sort(),
              emitTrace,
              discards,
              retrievals: aggRetrievals,
              retrievalBodies,
              idClass,
              embedded: isEmbedded,
            }),
      ),
      repoOrigin,
    );
    if (isDoc) {
      // Document-shaped persistence: a `<Agg>Document` record (one JSONB
      // column) + its EF configuration + the snapshot DTOs the repository
      // (de)serialises.  No normalised entity configuration, no join
      // tables — contained parts + references fold into the document.
      place(`${agg.name}Document.cs`, "document-poco", renderDocumentPoco(agg, ns), agg.origin);
      place(
        `${agg.name}DocumentConfiguration.cs`,
        "ef-configuration",
        renderDocumentConfiguration(agg, ns, {
          table: aggregateTableName(agg, ctx.aggregates),
          schema: ds?.schema,
          tablePrefix: ds?.tablePrefix,
        }),
        agg.origin,
      );
      place(`${agg.name}Snapshots.cs`, "entity", renderSnapshots(agg, ns), agg.origin);
    } else {
      // Relational (default) AND embedded both use the normal entity +
      // repository + DbSet<Agg>; they differ only in the EF configuration:
      // `embedded` folds each containment into a JSONB column via owned-
      // types `.ToJson(...)` (no child table), so its `OwnsMany/OwnsOne`
      // calls carry `.ToJson()` and the join tables are skipped.
      // dataSource-driven schema / tablePrefix knobs flow through both.
      place(
        `${agg.name}Configuration.cs`,
        "ef-configuration",
        renderConfiguration(agg, ns, ctx, {
          schema: ds?.schema,
          tablePrefix: ds?.tablePrefix,
          embedded: isEmbedded,
          // A TPH concrete configures only its OWN columns; ToTable/HasKey/Id
          // are inherited from the base config (the shared table owner).
          ...(tphBase ? { tph: { role: "concrete" as const, base: tphBase } } : {}),
        }),
        agg.origin,
      );
      // One file per reference-collection association: the join entity
      // class + its EF Core configuration (composite PK, FK converters).
      // Skipped for embedded (reference collections fold into a JSONB
      // column) and when the aggregate has no `Id<T>[]` fields.
      if (!isEmbedded) {
        for (const assoc of agg.associations) {
          const cls = joinEntityName(assoc);
          place(`${cls}.cs`, "join-entity", renderJoinEntity(assoc, ns), agg.origin);
          place(
            `${cls}Configuration.cs`,
            "join-entity-configuration",
            renderJoinEntityConfiguration(assoc, ns, ds?.schema),
            agg.origin,
          );
        }
      }
    }
  }
  // CQRS emission — adapter-dispatched: the resolved selection
  // (D-REALIZATION-AXES) when the orchestrator threaded one in, the sibling
  // default otherwise.  Size-1 menus → the same object → byte-identical.
  const style = emitCtx.styleAdapter ?? cqrsStyleAdapter;
  const artifacts = style.emitForAggregate?.(agg, emitCtx) ?? [];
  for (const artifact of artifacts) {
    const path = layout.pathFor(artifact, emitCtx);
    out.set(path, artifact.content);
    sourcemap?.file(path, finalizeCsUnit(artifact.content), agg.origin, construct);
  }
  const testsFile = renderTestsFile(agg, ctx, ns, testPrincipalShape(emitCtx.sys));
  if (testsFile) {
    const testsPath = `Tests/${ns}.Tests/${aggFolder}/${agg.name}Tests.cs`;
    out.set(testsPath, testsFile);
    sourcemap?.file(testsPath, finalizeCsUnit(testsFile), agg.origin, construct);
  }
}

// ---------------------------------------------------------------------------
// Infrastructure & project shell
// ---------------------------------------------------------------------------

function emitProject(
  ctx: BoundedContextIR,
  ns: string,
  out: Map<string, string>,
  options?: {
    /** The deployable's declared port — what a bare `dotnet run` listens on. */
    nativePort?: number;
    authRequired?: boolean;
    /** Declared `user { … }` field names in declaration order — the shape
     *  `/auth/me` projects (#2548).  Empty without auth. */
    userFields?: readonly FieldIR[];
    usesValidators?: boolean;
    usesStamping?: boolean;
    runtimeDbContexts?: readonly string[];
    assemblyMarkers?: { contexts: string[]; apis: string[] };
    hasEmbeddedSpa?: boolean;
    spaOutDir?: "dist" | "build" | "dist/browser";
    /** SPA build toolchain for the Dockerfile spa-build stage: `vite` (the
     *  npm-only node base, for react/vue/svelte/angular) or `feliz` (a
     *  .NET-SDK+Node stage, since Feliz builds via `dotnet fable` + `vite`). */
    spaBuildKind?: "vite" | "feliz";
    hasMigrations?: boolean;
    efMigrationChains?: readonly EfMigrationChain[];
    hasSeeds?: boolean;
    emitTrace?: boolean;
    usingDapper?: boolean;
    hasSubscriptions?: boolean;
    /** Broker channels (M-T4.4) — see renderProgram/renderCsproj. */
    hasChannels?: boolean;
    hasChannelConsumers?: boolean;
    /** M-T4.4: which broker drivers the wired bindings need — drives
     *  the per-transport csproj package refs (StackExchange.Redis /
     *  RabbitMQ.Client). */
    channelTransports?: { redis: boolean; rabbit: boolean; kafka?: boolean };
    /** The cached by-id reads of this deployable (`src/ir/plan/cache.ts`):
     *  Program.cs wraps each cached repository with its eviction. */
    byIdCaches?: readonly CachedByIdRead[];
    /** M-T4.4: the workflow-less durable-broker producer shape — the
     *  outbox dispatcher wraps the Noop, so Program.cs registers it concretely
     *  instead of the InProcess scoped line. */
    outboxNoopInner?: boolean;
    /** Transactional outbox (docs/channels.md): registers the
     *  outbox-wrapping dispatcher + the relay BackgroundService. */
    hasOutbox?: boolean;
    /** Realtime SSE wire (channels.md Part I): registers the RealtimeHub
     *  singleton, wraps the dispatcher in the tee, and maps GET
     *  /api/realtime/events. */
    hasRealtime?: boolean;
    /** Rooms + policy-derived routing v1 (channels.md): the realtime context is
     *  tenant-owned, so the SSE endpoint derives the connecting principal's
     *  tenant room (never a client value) and passes it to `hub.Subscribe`. */
    realtimeRoomScoped?: boolean;
    /** The `User` property the SSE endpoint reads the room key off — the bound
     *  `tenancy by user.<claim>`, Pascal-cased (see `realtimeTenantClaimProperty`). */
    realtimeTenantClaim?: string;
    /** Per-operation audit (audit-and-logging.md): registers the scoped
     *  `IAuditWriter` → `AuditWriter` the audited command handlers depend on. */
    hasAudit?: boolean;
    /** Entity history (docs/audit.md): registers the scoped
     *  `IAuditHistoryReader` → `AuditHistoryReader` the derived
     *  `Get<Agg>HistoryQuery` handlers read the trail through. */
    hasHistory?: boolean;
    /** Field-level provenance (provenance.md): the lineage history table +
     *  co-located columns.  Together with `hasAudit` it forces the ambient
     *  RequestContext to exist so audit/provenance rows can stamp the request
     *  correlation id + scope id. */
    hasProvenance?: boolean;
    /** The `User` record's id property (PascalCased), so the carrier's
     *  `ActorId` accessor can project the principal's id for audit/provenance
     *  "who computed".  Undefined when the deployable has no auth. */
    actorIdProp?: string;
    resourceNugetDeps?: Record<string, string>;
    /** File upload/download (M-T1.2): the bound objectStore's raw-bytes helper
     *  method references (`S3Resources.Foo_PutBytes` / `_GetBytes`), so
     *  Program.cs maps root `POST /files` + `GET /files/{key}` over them.
     *  Undefined ⇒ no File field, no `/files` routes (byte-identical). */
    fileUpload?: { putBytes: string; getBytes: string };
    /** OIDC turnkey auth (D-AUTH-OIDC): the system declares `auth { oidc }`,
     *  so emit the generated verifier registration + its NuGet refs. */
    oidc?: boolean;
    /** The env(…)-bound auth settings the service refuses to boot without. */
    bootRequiredAuth?: readonly BootRequiredSetting[];
    /** Typed calls to an `auth: required` callee forward the caller's credential. */
    forwardCallerCredential?: boolean;
    /** TimerSource scheduling (scheduling.md, M-T4.1): the owned timers this
     *  deployable emits `<Pascal>TimerService` BackgroundServices for.  Drives
     *  the `AddHostedService<…>()` registrations (Program.cs) and — when any
     *  uses `cron:` — the Hangfire NuGet refs (csproj).  Empty ⇒ byte-identical. */
    timers?: TimerSourceIR[];
    /** Dapper persistence-port DI (M-T6.9): the closed `AddScoped<…>` binding
     *  lines for the workflow / projection / event-store adapters (empty on the
     *  EF path). */
    dapperPortRegistrations?: string[];
    /** Dapper connection `search_path` (`dapperSearchPath`). */
    dapperSearchPath?: string[];
    /** See the Program.cs option of the same name. */
    consumerInbox?: boolean;
    /** See the Program.cs option of the same name. */
    inboxPurge?: boolean;
  },
): void {
  // Scrutor scan (+ package ref) is needed when the project emits any
  // `[ExternHandler]` class.  For an extern (b) aggregate, an extern aggregate
  // OPERATION is a domain partial-method hook (no injected handler, no
  // `[ExternHandler]`), so only the extern application-layer commandHandler /
  // queryHandler (case-2 home) still registers through the scan.
  const hasExtern = [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].some(
    (h) => h.extern,
  );
  const usesValidators = !!options?.usesValidators;
  const usesStamping = !!options?.usesStamping;
  const hasEmbeddedSpa = !!options?.hasEmbeddedSpa;
  const hasMigrations = !!options?.hasMigrations;
  const hasSeeds = !!options?.hasSeeds;
  const emitTrace = !!options?.emitTrace;
  const usingDapper = !!options?.usingDapper;
  const timers = options?.timers ?? [];
  // OpenAPI schema-id collisions (F14): read off the DTO files this project has
  // ALREADY emitted (every caller populates `out` with the per-aggregate
  // Requests/Responses before reaching here), so a value object shared by two
  // aggregates does not take the whole `/openapi.json` document down with a
  // duplicate schemaId.  Collision-free ⇒ empty ⇒ byte-identical Program.cs.
  const schemaIdOverrides = dotnetSchemaIdOverrides(out);
  // One component per value object (cross-backend parity): fold the
  // `<Vo>Request` / `<Vo>Response` records into `<Vo>` on the finished document.
  const voMerges = valueObjectSchemaMerges(
    valueObjectPool(ctx).map((v) => v.name),
    out,
    schemaIdOverrides,
  );
  if (voMerges.length > 0) {
    out.set(VO_MERGE_FILTER_PATH, renderValueObjectSchemaMergeFilter(ns, voMerges));
  }
  out.set(
    "Program.cs",
    renderProgram(ctx, ns, {
      nativePort: options?.nativePort,
      schemaIdOverrides,
      // Read off the emitted files, like `schemaIdOverrides` above.
      voMergeFilter: out.has(VO_MERGE_FILTER_PATH),
      authRequired: !!options?.authRequired,
      userFields: options?.userFields ?? [],
      usesValidators,
      usesStamping,
      runtimeDbContexts: options?.runtimeDbContexts,
      assemblyMarkers: options?.assemblyMarkers,
      hasEmbeddedSpa,
      hasMigrations,
      efMigrationChains: options?.efMigrationChains,
      hasSeeds,
      emitTrace,
      usingDapper,
      hasSubscriptions: !!options?.hasSubscriptions,
      hasChannels: !!options?.hasChannels,
      hasChannelConsumers: !!options?.hasChannelConsumers,
      byIdCaches: options?.byIdCaches,
      hasOutbox: !!options?.hasOutbox,
      outboxNoopInner: !!options?.outboxNoopInner,
      hasRealtime: !!options?.hasRealtime,
      realtimeRoomScoped: !!options?.realtimeRoomScoped,
      realtimeTenantClaim: options?.realtimeTenantClaim,
      hasAudit: !!options?.hasAudit,
      hasHistory: !!options?.hasHistory,
      fileUpload: options?.fileUpload,
      oidc: !!options?.oidc,
      bootRequiredAuth: options?.bootRequiredAuth ?? [],
      forwardCallerCredential: !!options?.forwardCallerCredential,
      hasProvenance: !!options?.hasProvenance,
      timerServices: timerServiceFqns(timers, ns),
      hangfireCronTimers: anyTimerUsesCron(timers),
      hangfireJobDiRegistrations: hangfireJobDiRegistrations(timers, ns),
      hangfireRecurringRegistrations: hangfireRecurringRegistrations(timers, ns),
      dapperPortRegistrations: options?.dapperPortRegistrations,
      dapperSearchPath: options?.dapperSearchPath,
      consumerInbox: !!options?.consumerInbox,
      inboxPurge: !!options?.inboxPurge,
    }),
  );
  // Ardalis.Specification ships only when a retrieval exists (EF Core path;
  // gated against dapper inside renderCsproj) — reified retrieval specs.
  const usesSpecifications = (ctx.retrievals ?? []).length > 0;
  // Shared paging extension consumed by every `<Query>Async`.
  if (usesSpecifications && !usingDapper) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/QueryablePagingExtensions.cs`,
      renderPagingExtension(ns),
    );
  }
  out.set(
    `${ns}.csproj`,
    renderCsproj(
      ns,
      hasExtern,
      usesValidators,
      options?.resourceNugetDeps,
      usingDapper,
      usesSpecifications,
      !!options?.oidc,
      // Hangfire packages ship only when an owned timerSource uses a real `cron:`
      // expression (an `every:`-only deployable uses PeriodicTimer, no dep).
      anyTimerUsesCron(timers),
      options?.channelTransports ?? {
        redis: !!options?.hasChannels,
        rabbit: false,
      },
    ),
  );
  out.set(
    "Dockerfile",
    renderDockerfile(ns, {
      hasEmbeddedSpa,
      spaOutDir: options?.spaOutDir,
      spaBuildKind: options?.spaBuildKind,
    }),
  );
  out.set(".dockerignore", renderDockerignore());
  out.set("certs/.gitkeep", "");
  // Catalog-identity request log — always-on.  Cross-backend parity
  // with Phoenix's <App>.Platform.Telemetry and Hono's pino access log.
  out.set(
    `${ROLE_ROOT.Middleware}/RequestLoggingMiddleware.cs`,
    renderRequestLoggingMiddleware(ns),
  );
  // RS-39 — an empty request body reads as `{}` (mounted in Program.cs).
  out.set(`${ROLE_ROOT.Middleware}/EmptyJsonBodyMiddleware.cs`, renderEmptyJsonBodyMiddleware(ns));
  // Prometheus HTTP metrics — catalog-driven, served at /metrics (Program.cs
  // MapMetrics), recorded from RequestLoggingMiddleware's request_end seam.
  out.set(`${ROLE_ROOT.Observability}/HttpMetrics.cs`, renderHttpMetrics(ns));
  out.set(
    `${ROLE_ROOT.Observability}/${DOTNET_RUNTIME.jsonLineFormatter}.cs`,
    renderJsonLineFormatter(ns),
  );
  // Ambient execution context (docs/architecture/request-context.md) — the one
  // AsyncLocal carrier the principal slice (auth), the request-logger slice
  // (--trace), and the audit/provenance correlation stamps all ride.  ALWAYS
  // emitted: the request log (RequestLoggingMiddleware, always mounted) carries
  // `scope_id` from the root frame, matching the cross-backend observability
  // envelope (Hono/Python/Java/Elixir all ride scope_id by default).  The auth
  // / logger slices are layered on via the render options below; the bare
  // carrier (no auth, no --trace) still compiles with `ActorId => null`.
  const authRequired = !!options?.authRequired;
  // Optimistic concurrency (`versioned`): the ambient carrier grows a settable
  // `ExpectedVersion` (from the request's `If-Match` header) that the versioned
  // repository save reads.  Gated so a version-free project is byte-identical.
  const hasVersioned = anyRouteReadsIfMatch(ctx.aggregates);
  out.set(
    `${ROLE_ROOT.Domain}/Common/RequestContext.cs`,
    renderRequestContext(ns, {
      hasAuth: authRequired,
      hasLogger: emitTrace,
      actorIdProp: options?.actorIdProp,
      hasVersioned,
      userFields: (options?.userFields ?? []).map((f) => f.name),
    }),
  );
  out.set(
    `${ROLE_ROOT.Middleware}/RequestContextMiddleware.cs`,
    renderRequestContextMiddleware(ns, { hasVersioned }),
  );
  if (emitTrace) {
    // Domain-layer logger plumbing — emitted only on --trace so the
    // default artefact stays free of the DomainLog shim.
    out.set(`${ROLE_ROOT.Domain}/Common/DomainLog.cs`, renderDomainLog(ns));
  }
  // The per-dispatch frame opener is needed whenever a consumer reads the
  // frame's scope / parent ids: --trace (logger slice) OR audit / provenance
  // (the call-structure stamp on each row).  Without it those rows would all
  // read the root frame (degenerate scope id, null parent id).  The logger
  // binding stays trace-gated inside the behaviour.
  const opensFrames = emitTrace || !!options?.hasAudit || !!options?.hasProvenance;
  if (opensFrames) {
    out.set(
      `${ROLE_ROOT.Application}/Common/ExecutionContextBehavior.cs`,
      renderExecutionContextBehavior(ns, { hasLogger: emitTrace }),
    );
  }
}

function emitTestProject(
  ctx: BoundedContextIR,
  ns: string,
  out: Map<string, string>,
  resourceNugetDeps: Record<string, string> = {},
): void {
  // Only emit a test csproj when at least one subject (aggregate / value object
  // / domain service) declares a `test` block — otherwise the project would
  // have nothing to compile.
  const anyTests =
    ctx.aggregates.some((a) => a.tests.length > 0) ||
    ctx.valueObjects.some((v) => v.tests.length > 0) ||
    ctx.domainServices.some((s) => s.tests.length > 0) ||
    ctx.tests.length > 0;
  if (!anyTests) return;
  out.set(`Tests/${ns}.Tests/${ns}.Tests.csproj`, renderTestCsproj(ns, resourceNugetDeps));
}

function findRepoFor(ctx: BoundedContextIR, name: string): RepositoryIR | undefined {
  return ctx.repositories.find((r) => r.aggregateName === name);
}

/** Names of document-shaped (`shape: document`) aggregates across the
 *  given contexts, resolved the same way `emitAggregate` does (binding
 *  wins, aggregate header is the default).  With no `sys`, resolution
 *  falls back to the header.  Consumed by `renderDbContext` to route each aggregate's
 *  DbSet + configuration. */
function documentAggNames(contexts: EnrichedBoundedContextIR[], sys?: SystemIR): Set<string> {
  const names = new Set<string>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.persistedAs === "eventLog") continue; // event sourcing wins over the shape axis
      const ds = sys ? resolveDataSourceConfig(agg, ctx, sys) : undefined;
      if (isDocumentShaped(agg, ds)) names.add(agg.name);
    }
  }
  return names;
}

/** Names of event-sourced (`persistedAs: eventLog`) aggregates across the
 *  given contexts.  Consumed by `renderDbContext` to route each to a
 *  `DbSet<<Agg>EventRecord>` + the event-record configuration (the
 *  `<agg>_events` stream) instead of the normalised entity DbSet. */
function eventSourcedAggNames(contexts: EnrichedBoundedContextIR[]): Set<string> {
  const names = new Set<string>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.persistedAs === "eventLog") names.add(agg.name);
    }
  }
  return names;
}

/** Bounded contexts (of the given set) that own any event-sourced stream — a
 *  `persistedAs: eventLog` aggregate OR an `eventSourced` workflow.  Each owns
 *  one shared `<ctx>_events` log (event-log-architecture.md) holding every such
 *  stream, discriminated by `stream_type`. */
function eventLogContexts(contexts: EnrichedBoundedContextIR[]): EnrichedBoundedContextIR[] {
  return contexts.filter(
    (c) =>
      c.aggregates.some((a) => a.persistedAs === "eventLog") ||
      c.workflows.some((w) => w.eventSourced),
  );
}

/** Maps an event-sourced aggregate / workflow name to its OWNING bounded-context
 *  name, so a merged multi-context deployable names each `<ctx>_events`
 *  entity/DbSet after the stream's owner (matching the schema + migrations), not
 *  the merged context.  Falls back to the name itself if unresolved (never
 *  happens for a real stream). */
function makeOwnerOf(contexts: EnrichedBoundedContextIR[]): OwnerOf {
  return (name) =>
    contexts.find(
      (c) => c.aggregates.some((a) => a.name === name) || c.workflows.some((w) => w.name === name),
    )?.name ?? name;
}

/** Emit the ONE shared `EventRecord` POCO + one `<Ctx>EventRecordConfiguration`
 *  per event-sourced context (EF path only — dapper reads the table the migration chain creates).
 *  No-op when no context owns an event log. */
function emitEventLogFiles(
  contexts: EnrichedBoundedContextIR[],
  ns: string,
  out: Map<string, string>,
  resolveSchema: (c: EnrichedBoundedContextIR) => string | undefined = () => undefined,
): void {
  const esCtxs = eventLogContexts(contexts);
  if (esCtxs.length === 0) return;
  // One `<Ctx>EventRecord` entity + `<Ctx>EventRecordConfiguration` per
  // event-sourced context — a distinct EF entity per `<ctx>_events` table (EF
  // maps each CLR type to one table), so co-hosting several event-sourced
  // contexts in one deployable maps each stream to its own table.
  for (const c of esCtxs) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Events/${upperFirst(c.name)}EventRecord.cs`,
      renderEventRecordPoco(ns, c.name, eventLogCarriesTenant(c)),
    );
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Configurations/${upperFirst(c.name)}EventRecordConfiguration.cs`,
      renderEventRecordConfiguration(c.name, ns, resolveSchema(c), eventLogCarriesTenant(c)),
    );
  }
}

/** Names of embedded-shaped (`shape: embedded`) aggregates across the given
 *  contexts, resolved the same way `emitAggregate` does (binding wins, header
 *  default).  Consumed by `renderDbContext` to drop their reference-collection
 *  associations from the join-entity DbSet/configuration set — an embedded
 *  ref-collection folds into a JSONB column on the root, not a join table. */
function embeddedAggNames(contexts: EnrichedBoundedContextIR[], sys?: SystemIR): Set<string> {
  const names = new Set<string>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.persistedAs === "eventLog") continue; // event sourcing wins over the shape axis
      const ds = sys ? resolveDataSourceConfig(agg, ctx, sys) : undefined;
      if (isEmbeddedShaped(agg, ds)) names.add(agg.name);
    }
  }
  return names;
}

/** Synthesise a repository that includes the user-declared finds
 *  PLUS one parameterless filtered find per query-time projection sourced
 *  from this aggregate.  Lets every downstream emitter (interface,
 *  implementation, find-emit, CQRS) treat those reads uniformly with
 *  declared finds. */
function mergeViewsAsFinds(
  agg: import("../../ir/types/loom-ir.js").AggregateIR,
  repo: RepositoryIR | undefined,
  ctx: BoundedContextIR,
): RepositoryIR | undefined {
  // Query-time projections (read-path-architecture.md rev.13) sourced from this
  // aggregate ride a synthesized parameterless find over the projection's `where`.
  const matchingQp = (ctx.projections ?? []).filter(
    (p) => isQueryTimeProjection(p) && p.query?.source === agg.name,
  );
  if (matchingQp.length === 0) return repo;
  const arrayReturn: import("../../ir/types/loom-ir.js").TypeIR = {
    kind: "array",
    element: { kind: "entity", name: agg.name, declKind: "aggregate" },
  };
  const synthesised = [
    ...matchingQp.map((p) => ({
      ...PLAIN_FIND_FLAGS,
      name: p.name,
      // The projection's OWN parameters — its inlined `where` references them,
      // so a parameterless read emitted a LINQ predicate over a free variable.
      // See `synthProjectionFinds` (typescript) for the full note.
      params: [...projectionQueryParams(p, ctx)],
      returnType: arrayReturn,
      ...(p.query?.filter ? { filter: p.query.filter } : {}),
      ...(p.query?.bypassAll ? { bypassAll: true } : {}),
      ...(p.query?.bypassCaps ? { bypassCaps: p.query.bypassCaps } : {}),
    })),
  ];
  if (!repo) {
    return {
      name: `${agg.name}Repository`,
      aggregateName: agg.name,
      finds: synthesised,
    };
  }
  return { ...repo, finds: [...repo.finds, ...synthesised] };
}
