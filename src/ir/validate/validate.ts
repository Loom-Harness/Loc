import type { DesignPackInspector } from "../../util/design-pack-defects.js";
import { liveHostedContexts, withReadsBeforeWrites } from "../enrich/builtin-hosting.js";
import type { BoundedContextIR, EnrichedLoomModel, SystemIR } from "../types/loom-ir.js";
import { allContexts } from "../types/loom-ir.js";
import { membershipAggregateOf } from "../util/membership-aggregate.js";
import {
  pathAsDeclared,
  spelledAsDeclared,
  withDeclaredNames,
  withUniqueNames,
} from "../util/renamed-declarations.js";
import { refuseTenancyRead } from "../util/tenancy-view.js";
import { validateAbsentStateWrites } from "./checks/absent-state-write-checks.js";
import { validateAggregateConstructible } from "./checks/aggregate-constructible-checks.js";
import { validateAnonymousPrincipalReads } from "./checks/anonymous-principal-checks.js";
import { validateAnonymousRoutes } from "./checks/anonymous-route-checks.js";
import {
  validateApiHttpStatuses,
  validateApplicationHandlers,
  validateDeployableOrigins,
  validateRoutes,
  validateServedApiContexts,
  validateServedRouteDuplicates,
  validateUnlistedContexts,
  validateUnservedApis,
} from "./checks/api-checks.js";
import { validateAppendOnlyWrites } from "./checks/append-only-checks.js";
import { validateAuditActorReads } from "./checks/audit-actor-checks.js";
import { validateBaseReads } from "./checks/base-read-checks.js";
import {
  validateApplierBodies,
  validatePartConstructionOwner,
} from "./checks/body-stmt-vocabulary.js";
import { validateCacheReads, validateCacheTopology } from "./checks/cache-checks.js";
import { validateCalledOperations } from "./checks/called-operation-checks.js";
import { validateCallerAnswers } from "./checks/caller-answer-checks.js";
import { validateCanWriteScope } from "./checks/can-write-scope-checks.js";
import { validateStampReadsBeforeFlush } from "./checks/capability-checks.js";
import { validateCapabilitiesOnEventSourced } from "./checks/capability-event-sourced-checks.js";
import { validateColumnNameCollisions } from "./checks/column-name-checks.js";
import {
  validateEventLogStarts,
  validateServerInitialisedFields,
  validateWorkflowStarts,
} from "./checks/constructibility-checks.js";
import { validateContextRootNames } from "./checks/context-root-name-checks.js";
import { validateContractNames } from "./checks/contract-name-checks.js";
import { validateCreateCallSites } from "./checks/create-call-checks.js";
import { validateDeclaredCreateParams } from "./checks/create-params-checks.js";
import { validateCrossTenantWrites } from "./checks/cross-tenant-write-checks.js";
import { validateCrudishHardDelete } from "./checks/crud-hard-delete-checks.js";
import { validateCustomDesignPacks } from "./checks/design-pack-checks.js";
import type { LoomDiagnostic } from "./checks/diagnostic.js";
import { validateDomainServices } from "./checks/domain-service-checks.js";
import { validateE2ECalls } from "./checks/e2e-call-checks.js";
import { validateE2EUiCalls } from "./checks/e2e-ui-call-checks.js";
import { validateElixirMatchStatements } from "./checks/elixir-match-stmt-checks.js";
import { validateEntityPartParams } from "./checks/entity-part-param-checks.js";
import { validateEnumValuesNeverSet } from "./checks/enum-value-never-set-checks.js";
import { validateEventKeys } from "./checks/event-key-checks.js";
import { validateEventDefaults, validateEventStreamReads } from "./checks/event-stream-checks.js";
import { validateExistsQuantifiers } from "./checks/exists-checks.js";
import { validateForeignAnswers } from "./checks/foreign-answer-checks.js";
import { validateFrozenTargets, warnExperimentalTargets } from "./checks/frozen-target-checks.js";
import { validateGatewayParts } from "./checks/gateway-checks.js";
import { validateOneHandlerPerRecord } from "./checks/handler-bus-checks.js";
import { validateHandlerUnionAnswer } from "./checks/handler-union-answer-checks.js";
import { validateUnreachableHandlers } from "./checks/handler-unreachable-checks.js";
import {
  validateHistoryReads,
  validateTrailReadable,
  validateUnpagedListReads,
} from "./checks/history-read-checks.js";
import { validateHostedTypeNames } from "./checks/hosted-type-name-checks.js";
import { validateMemberThroughId } from "./checks/id-member-checks.js";
import { validateIfStatementPlacement } from "./checks/if-stmt-checks.js";
import { validateIndexSuggestions } from "./checks/index-suggestion-checks.js";
import { validateLambdaBodies } from "./checks/lambda-block-checks.js";
import { validateLateWidenedReads } from "./checks/late-widened-read-checks.js";
import { validateLoopGateImplication } from "./checks/loop-gate-implication-checks.js";
import { validateLostPartWrites } from "./checks/lost-part-checks.js";
import {
  validateBrokerEventMasks,
  validateExposures,
  validateHiddenRowFields,
  validateMaskedRefusals,
  validateMaskedRowPredicates,
  validateMaskedRowReads,
  validateMaskSinks,
  validateMigrationMasks,
  validateProjectionMaskReads,
  validateSecretFilters,
  validateStateMasks,
} from "./checks/mask-sink-checks.js";
import { validateMemberResolution } from "./checks/member-resolution-checks.js";
import {
  validateMigrationDataSteps,
  validateProjectionFills,
  validateTableSteps,
} from "./checks/migration-checks.js";
import { validateModelTextOwners } from "./checks/model-text-owner-checks.js";
import { validateObservers } from "./checks/observe-checks.js";
import { validateOptionalBindings } from "./checks/optional-binding-checks.js";
import { validateOrglessGates } from "./checks/orgless-gate-checks.js";
import { validatePagedParamNames } from "./checks/paged-param-checks.js";
import { validatePartListOrder } from "./checks/part-order-checks.js";
import { validatePermissionRefs } from "./checks/permission-ref-checks.js";
import { validatePersistedCollectionPositions } from "./checks/persisted-collection-checks.js";
import { validatePlatformPaths } from "./checks/platform-path-checks.js";
import { validatePortBindings, validatePortContext } from "./checks/port-checks.js";
import { validateProjections } from "./checks/projection-checks.js";
import { validateProjectionForeignSources } from "./checks/projection-foreign-source-checks.js";
import { validateProjectionReadGates } from "./checks/projection-read-gate-checks.js";
import { validatePublicPages } from "./checks/public-page-checks.js";
import {
  validateLettersListed,
  validatePolicyReadGates,
  validateProjectionGates,
  validateQueryableWheres,
  validateRawSeedColumns,
  validateRetrievals,
  validateSeedFieldNames,
  validateWorkflowInstanceReadGates,
} from "./checks/query-checks.js";
import { validateRateLimitReach } from "./checks/rate-limit-checks.js";
import {
  reactorReach,
  validateObserverGates,
  validateReactorGates,
  validateSeedGates,
  validateTimerTenantReads,
} from "./checks/reactor-principal-checks.js";
import { validateDisclosures, validateReadObservers } from "./checks/read-observe-checks.js";
import { validateRemoteCallArgs } from "./checks/remote-call-args-checks.js";
import { validateMemberRepositoryAccess } from "./checks/repo-access-checks.js";
import { validateReservedFieldNames } from "./checks/reserved-field-name-checks.js";
import { validateReservedSurfaces } from "./checks/reserved-surfaces.js";
import { validateResourceOpPlacement } from "./checks/resource-op-positions.js";
import { validateResourceReadGates } from "./checks/resource-read-gate-checks.js";
import { validateResponseRecords } from "./checks/response-record-checks.js";
import { validateRoleCompares } from "./checks/role-compare-checks.js";
import { validateRootTypeNames } from "./checks/root-type-name-checks.js";
import { validateRowRuledEvents } from "./checks/row-ruled-event-checks.js";
import { validateSavePreconditions } from "./checks/save-precondition-checks.js";
import { validateSeedRequiredFields } from "./checks/seed-required-checks.js";
import { validateSendAnswers } from "./checks/send-answer-checks.js";
import { validateSensitiveFlow } from "./checks/sensitive-flow-checks.js";
import {
  validateSensitiveCommandResults,
  validateSensitiveCopies,
  validateSensitiveMigrationCopies,
  validateSensitiveServed,
  validateSensitiveValues,
  validateSensitivityCatalogue,
} from "./checks/sensitivity-checks.js";
import { validateServicePrincipalGates } from "./checks/service-principal-gate-checks.js";
import { validateSessionEffectAuth } from "./checks/session-effect-checks.js";
import { validateSharedNames } from "./checks/shared-name-checks.js";
import { validateSnapshotCalls } from "./checks/snapshot-checks.js";
import { validateStateGates } from "./checks/state-gate-checks.js";
import { validateStores } from "./checks/store-checks.js";
import {
  validateContainmentCycles,
  validateCurrentUserScope,
  validateDuplicateTables,
  validateEventSourcedDiscipline,
  validateExprIntegrity,
  validateExternOperations,
  validateFieldDefaults,
  validateFunctionBlockBodies,
  validateLifecycleBodyDropped,
  validateNamedLifecycleDropped,
  validateReservedStructuralErrorNames,
  validateUniqueColumns,
  validateUniqueTpcBase,
  validateUnmappedErrorStatuses,
  validateVariantMatch,
  validateWorkspaceUniqueness,
} from "./checks/structural-checks.js";
import {
  backendPlatformsHostingEachContext,
  validateAbstractProjectionSources,
  validateApiResourceBindings,
  validateAuth,
  validateAuthUiFramework,
  validateBrowserBackplane,
  validateChannelWiring,
  validateColumnlessProjectionSources,
  validateComponentChildrenSupport,
  validateComposeUniqueness,
  validateContextFilterSupport,
  validateContextSingleHost,
  validateCrossContextRepositoryProjections,
  validateCurrentUserNeedsAuthUi,
  validateDapperSupport,
  validateDefaultDeny,
  validateDocumentAggregationFilters,
  validateDotnetNameCollisions,
  validateElixirInvariantCoverage,
  validateElixirOpSelfCallPosition,
  validateEventSourcedStorage,
  validateFieldMask,
  validateFileFieldObjectStorage,
  validateFilterBypassSupport,
  validateFlutterActionBodies,
  validateFlutterPrimitiveSupport,
  validateFormLocalCollisions,
  validateFrontendPropTypes,
  validateGuardPrincipalWithoutAuth,
  validateInheritanceStorage,
  validateLambdaParamTypes,
  validateLiveViewHoisting,
  validateNeedCapabilities,
  validatePagedQueryHandlerShape,
  validatePageGateExprs,
  validatePermissions,
  validateProvenancedStorage,
  validateReactIdReferences,
  validateRedeclaredFields,
  validateRelayTargetNotSubscribed,
  validateResourceConfig,
  validateResourceCoverage,
  validateRowSecurity,
  validateSavingShapeSupport,
  validateSingleStoragePerType,
  validateStampSupport,
  validateSystem,
  validateTenancyFilterBypass,
  validateUiBodyStatementKinds,
  validateUiOneFramework,
  validateUiProjectionReadFramework,
  validateUiRealtimeSupport,
  validateUiThisUnbound,
  validateVanillaDocumentScope,
} from "./checks/system-checks.js";
import { validateDefaultsWithoutUser } from "./checks/system-default-checks.js";
import {
  validateHostedTableCollisions,
  validatePersistedTableCollisions,
  validateReservedTableNames,
} from "./checks/table-name-checks.js";
import { validateTargetCapabilities } from "./checks/target-capability-checks.js";
import { validateTenancy } from "./checks/tenancy-checks.js";
import { validateTenantCompares } from "./checks/tenant-compare-checks.js";
import { validateTenantMoves } from "./checks/tenant-moved-checks.js";
import { validateTenantScopes } from "./checks/tenant-scope-checks.js";
import {
  validateAggregateTestBodies,
  validateContextIntegrationTests,
  validateTestForeignAggregates,
  validateTestStatementVocabulary,
} from "./checks/test-checks.js";
import { validateTestClock } from "./checks/test-clock-checks.js";
import { validateTestDelivery } from "./checks/test-delivery-checks.js";
import { validateTestTenantContexts } from "./checks/test-org-context-checks.js";
import { validateTestPrincipals } from "./checks/test-principal-checks.js";
import { validateTestThrowShapes } from "./checks/test-throw-checks.js";
import { validateThemeTokens } from "./checks/theme-token-checks.js";
import { validateTimerSources } from "./checks/timer-checks.js";
import { validateTransactionHints } from "./checks/transaction-hint-checks.js";
import { validateUiReadsServed } from "./checks/ui-backend-binding-checks.js";
import {
  validateUiBodyRules,
  validateUiBodyVocabulary,
} from "./checks/ui-body-vocabulary-checks.js";
import { validateUiBodies, validateUiPageIdentity } from "./checks/ui-checks.js";
import { validatePageGates } from "./checks/ui-gate-checks.js";
import { validateUnionReads } from "./checks/union-read-checks.js";
import { validateUnionReturnMatch } from "./checks/union-return-match-checks.js";
import { validateUnknownRepositoryReads } from "./checks/unknown-repo-read-checks.js";
import { validateUnusedLets } from "./checks/unused-let-checks.js";
import { validateUpdateGateSuggestions } from "./checks/update-gate-suggestion-checks.js";
import { validateUrlState } from "./checks/url-state-checks.js";
import { validateValueObjectAccess } from "./checks/value-object-access-checks.js";
import { validateValueObjectNoRequiredField } from "./checks/valueobject-no-required-field-checks.js";
import { validateWalkedLists } from "./checks/walked-list-checks.js";
import { validateWithOrg } from "./checks/with-tenant-checks.js";
import { validateWordSearch } from "./checks/word-search-checks.js";
import { validateWorkflowChanges } from "./checks/workflow-changes-checks.js";
import {
  validateBareListReads,
  validateEventChannelAmbiguous,
  validateHandlerCreateCalls,
  validateHandlerInlineRepoCalls,
  validateHandlerStatements,
  validateListenersAtMostOnce,
  validateWorkflows,
} from "./checks/workflow-checks.js";
import { validateWorkflowSends } from "./checks/workflow-send-checks.js";
import { validateWorkflowUnusedParams } from "./checks/workflow-unused-param-checks.js";

// Public surface kept stable: LoomDiagnostic (now defined in checks/diagnostic)
// and firstNonQueryableNode (in checks/shared) are re-exported here so existing
// importers of "./validate.js" are unaffected.
export {
  irDiagnosticSourceRef,
  type LoomDiagnostic,
  offsetToPosition,
} from "./checks/diagnostic.js";
export { firstNonQueryableNode } from "./checks/shared.js";

import { inLanguageOf } from "../../util/naming.js";
import { runSteps, type Steps, scopedSteps } from "../../util/steps.js";
import { contextView } from "../util/tenancy-view.js";
import { validateCreatePosition } from "./checks/create-position-checks.js";
import { validateFilterControls } from "./checks/filter-control-checks.js";
import { validateInstanceViews } from "./checks/instance-view-checks.js";
import { validateLoweringViolations } from "./checks/lowering-checks.js";
import { validateOrgSwitch } from "./checks/org-switch-checks.js";
import { validatePageCalls } from "./checks/page-call-checks.js";
import { validateUnlinkedPages } from "./checks/page-unlinked.js";
import { perTenancy } from "./checks/per-tenancy.js";
import { validateRequiredContainments } from "./checks/required-containment-checks.js";
import { validateSeveralTenancies } from "./checks/several-tenancies-checks.js";
import { validateStampReads } from "./checks/stamp-order-checks.js";
import { validateUnresolvedTypes } from "./checks/unresolved-type-checks.js";

// ---------------------------------------------------------------------------
// Loom IR validator — semantic checks that need the full IR (not just
// the AST).  Runs after `enrichLoomModel`; abort generation on
// non-empty `errors`.
//
// This module is the orchestrator: `validateLoomModel` drives the
// per-theme check modules under `./checks/` (system / query / test /
// workflow / structural), each an independent fan-out leaf that pushes
// into the shared `diags` array.  Adding a check means adding a function
// to the relevant module and one call below.
//
// What this catches today: `test e2e` bodies calling an operation no
// served api routes, or a page the ui has no object for.  Catching them here, rather than
// letting the e2e renderers throw lazily during generation, means:
//
//   - Errors are collected up-front (one pass over the model), not
//     surfaced one-by-one as the renderer hits them.
//   - The CLI can decide whether to print all of them and abort,
//     vs. continuing past warnings.
//   - Renderers can assume the input is valid and stop carrying
//     defensive try/catch + descriptive-error logic.
// ---------------------------------------------------------------------------

/** What the HOST can offer phase ⑦ beyond the model itself.  Every field is
 *  optional, and a check that needs one skips when it is absent — so the
 *  browser playground and the in-memory `src/api/` toolkit validate the same
 *  model the CLI does, minus only what they cannot see. */
export interface ValidateLoomModelOptions {
  /** Reads a custom `design:` pack (the CLI passes the fs-backed
   *  `fsDesignPackInspector`).  Absent ⇒ custom packs are not inspected. */
  designPacks?: DesignPackInspector;
}

export function validateLoomModel(
  loom: EnrichedLoomModel,
  options: ValidateLoomModelOptions = {},
): LoomDiagnostic[] {
  return runSteps(validateLoomModelSteps(loom, options));
}

/** `validateLoomModel`, a few checks per step (`src/util/steps.ts`). */
export function* validateLoomModelSteps(
  loom: EnrichedLoomModel,
  options: ValidateLoomModelOptions = {},
): Steps<LoomDiagnostic[]> {
  const found = yield* scopedSteps(
    (step) => inLanguageOf(loom, step),
    validateLoomModelIn(loom, options),
  );
  return inLanguageOf(loom, () => found.map(asDeclared));
}

/** A check finds an enum, a value object or an event by its name, so two contexts'
 *  namesakes are told apart for it. */
const withUniqueSystems = (loom: EnrichedLoomModel): EnrichedLoomModel => ({
  ...loom,
  systems: loom.systems.map((s) => {
    const view = withUniqueNames(s);
    return view === s ? s : refuseTenancyRead(view);
  }),
});

/** `d`, its text spelling each declaration as the model does. */
const asDeclared = (d: LoomDiagnostic): LoomDiagnostic => ({
  ...d,
  message: spelledAsDeclared(d.message),
  source: pathAsDeclared(d.source),
});

function* validateLoomModelIn(
  declared: EnrichedLoomModel,
  options: ValidateLoomModelOptions,
): Steps<LoomDiagnostic[]> {
  const loom = withUniqueSystems(declared);
  const diags: LoomDiagnostic[] = [];
  // Workspace-scope uniqueness checks — only meaningful once a
  // project may span multiple `.ddd` files (Stage A multi-file).
  // Harmless for single-file projects: every collection is small
  // and the checks short-circuit when there are no duplicates.
  validateWorkspaceUniqueness(loom, diags);
  // …and the model root's type names across kinds (value object / enum /
  // payload), wherever each file declares them.
  validateRootTypeNames(loom, diags);
  // It compares the names themselves, of the model's root and of each context.
  validateContextRootNames(
    { ...loom, systems: loom.systems.map((s) => refuseTenancyRead(withDeclaredNames(s))) },
    diags,
  );
  // Several tenancies: what may not cross from one to another.  Until nothing
  // does, a tenancy's view is not a complete system, and the checks below that
  // read one would report what the crossing causes.
  const separate = loom.systems.map((sys) => validateSeveralTenancies(sys, diags));
  if (separate.includes(false)) return diags;
  // `unique (...)` value-object column rejection (needs the resolved IR type).
  validateUniqueColumns(loom, diags);
  // TPC base `unique (...)`: per-table, not hierarchy-wide (warning).
  validateUniqueTpcBase(loom, diags);
  // System-wide: warn when a workflow event consumer subscribes to an event no
  // channel carries (it can't be dispatched in-process).  Needs every
  // context's channels, so it runs once over the whole model, not per-context.
  // System-wide: warn when a consumer's event is carried by more than one
  // channel in its context (ambiguous in-process routing; first-by-declaration
  // wins).  Per-context internally, but gathered here alongside the carried check.
  validateEventChannelAmbiguous([...allContexts(loom)], diags);
  validateListenersAtMostOnce([...allContexts(loom)], diags);
  // The `as { … }` test principals, against each system's `user { … }` block.
  validateTestPrincipals(loom, diags);
  validateRoleCompares(loom, diags);
  validateCallerAnswers(loom, diags);
  validateTestTenantContexts(loom, diags);
  validateTestClock(loom, diags);
  validateTestDelivery(loom, diags);
  validateTestThrowShapes(loom, diags);
  validateE2ECalls(loom, diags);
  yield;
  validateE2EUiCalls(loom, diags);
  for (const sys of loom.systems) {
    validateSystem(sys, diags);
    yield;
    perTenancy(sys, diags, validateTenantCompares);
    validateUnservedApis(sys, diags);
    validateServedApiContexts(sys, diags);
    validateUnlistedContexts(sys, diags);
    validateServedRouteDuplicates(sys, diags);
    validateRateLimitReach(sys, diags);
    // A custom `design:` pack is loaded and checked here, when the host can
    // read it — the loader would otherwise be the first to find its defects.
    validateCustomDesignPacks(sys, options.designPacks, diags);
    validateThemeTokens(sys, diags);
    validateComposeUniqueness(sys, diags);
    validateGatewayParts(sys, diags);
    perTenancy(sys, diags, validateDuplicateTables);
    validateResourceCoverage(sys, diags);
    validateRowSecurity(sys, diags);
    validateSingleStoragePerType(sys, diags);
    validateContextSingleHost(sys, diags);
    perTenancy(sys, diags, validateCacheReads);
    perTenancy(sys, diags, validateCacheTopology);
    validateFileFieldObjectStorage(sys, diags);
    validateChannelWiring(sys, diags);
    perTenancy(sys, diags, validateBrowserBackplane);
    perTenancy(sys, diags, validateSavingShapeSupport);
    perTenancy(sys, diags, validateVanillaDocumentScope);
    validateElixirInvariantCoverage(sys, diags);
    validateElixirOpSelfCallPosition(sys, diags);
    validateContextFilterSupport(sys, diags);
    // F-005: dropping a TENANCY filter with `ignoring` is loud on its own
    // merits, in every `auth { enforcement: }` mode.
    perTenancy(sys, diags, validateTenancyFilterBypass);
    validateDotnetNameCollisions(sys, diags);
    validateHostedTypeNames(sys, diags);
    validateSharedNames(sys, diags);
    validateContractNames(sys, diags);
    yield;
    validateModelTextOwners(withDeclaredNames(sys), diags);
    validateReservedFieldNames(sys, diags);
    perTenancy(sys, diags, validateStampSupport);
    validateGuardPrincipalWithoutAuth(sys, diags);
    perTenancy(sys, diags, validateDapperSupport);
    validateNeedCapabilities(sys, diags);
    validateResourceConfig(sys, diags);
    perTenancy(sys, diags, validateApiResourceBindings);
    validateReservedSurfaces(sys, diags);
    validateReactIdReferences(sys, diags);
    validateAuthUiFramework(sys, diags);
    validateUiOneFramework(sys, diags);
    validateCurrentUserNeedsAuthUi(sys, diags);
    // UI ↔ backend wiring: a frontend is generated against the ONE backend in
    // `targets:`, so a ui whose api handles fan out across several is refused
    // rather than emitted half-wired.
    // …and a page reading an aggregate the `targets:` backend does not serve
    // (typically a `pages(of: …)` selecting an unserved subdomain)
    // is refused here rather than failing on a generated page.
    validateUiReadsServed(sys, diags);
    validatePageCalls(sys, diags);
    perTenancy(sys, diags, validateOrgSwitch);
    validateInstanceViews(sys, diags);
    validateFilterControls(sys, diags);
    validateUnlinkedPages(sys, diags);
    // Every construct × position a deployable's target cannot render, read off
    // the capability table (`src/util/target-capabilities.ts`).
    perTenancy(sys, diags, validateTargetCapabilities);
    yield;
    perTenancy(sys, diags, validateFrozenTargets);
    warnExperimentalTargets(sys, diags);
    perTenancy(sys, diags, validateBrokerEventMasks);
    perTenancy(sys, diags, validateAnonymousRoutes);
    validatePlatformPaths(sys, diags);
    perTenancy(sys, diags, validateDisclosures);
    perTenancy(sys, diags, validateAnonymousPrincipalReads);
    validateLiveViewHoisting(sys, diags);
    validateFrontendPropTypes(sys, diags);
    validateFlutterActionBodies(sys, diags);
    validateSessionEffectAuth(sys, diags);
    validatePublicPages(sys, diags);
    validateUiBodyStatementKinds(sys, diags);
    validateUiBodyRules(sys, diags);
    yield;
    validateUiBodyVocabulary(sys, diags);
    validateUiThisUnbound(sys, diags);
    validateLambdaParamTypes(sys, diags);
    validatePageGateExprs(sys, diags);
    validateFormLocalCollisions(sys, diags);
    validateComponentChildrenSupport(sys, diags);
    validateUiRealtimeSupport(sys, diags);
    validateUiProjectionReadFramework(sys, diags);
    // Flutter defers the interactive input / form primitive family; a page
    // using one on a `platform: flutter` target compiles to a silent
    // `// flutter pack: no renderer` comment.  Fail fast instead.
    validateFlutterPrimitiveSupport(sys, diags);
    validateRelayTargetNotSubscribed(sys, diags);
    validatePagedQueryHandlerShape(sys, diags);
    validateUnpagedListReads(sys, diags);
    validateAbstractProjectionSources(sys, diags);
    validateBaseReads(sys, diags);
    perTenancy(sys, diags, validateColumnlessProjectionSources);
    perTenancy(sys, diags, validateDocumentAggregationFilters);
    validateCrossContextRepositoryProjections(sys, diags);
    validateProjectionForeignSources(sys, diags);
    validateProjectionReadGates(sys, diags);
    validateDefaultDeny(sys, diags);
    yield;
    validateAuth(sys, diags);
    validatePermissions(sys, diags);
    // Tenancy (tenancy.md): registry existence, the explicit-
    // stance lint, marker-without-declaration, conflicting markers.
    perTenancy(sys, diags, (view, out) => validateTenancy(view, out, sys));
    perTenancy(sys, diags, validateOrglessGates);
    // Timer sources (scheduling.md, M-T4.1): cadence well-formedness, the
    // infra-emitted tick-event shape, single-fire state requirement, and the
    // dead-config unbound warning.
    perTenancy(sys, diags, validateTimerSources);
    // Reactors run as the tenant-scoped system principal (ruling D1): a timer
    // tick has no tenant, so its tenant-owned reads must opt out explicitly.
    perTenancy(sys, diags, validateTimerTenantReads);
    // Tenant-less bodies do tenant work only inside `with currentTenant = o.tenantId { … }`, and
    // `crossTenant` events stay in platform places.
    perTenancy(sys, diags, validateTenantScopes);
    perTenancy(sys, diags, validateWithOrg);
    // The switch outside the caller's top tenant leaves an access record.
    // Advisory index-suggestion lint (uniqueness-and-indexes.md §11,
    // D-INDEX-SUGGEST) — WARNING-severity `loom.index-suggestion` for a
    // query-filtered column with no covering index.  Never auto-derives; rides
    // the normal IR-warning channel (api → LSP / playground / `parse --json`).
    // Warning-only, so it can't flip `ok` or block generation (both error-gated).
    perTenancy(sys, diags, validateIndexSuggestions);
    yield;
    // Update-gate bypass lint (audit D3, helpdesk H-01) — a counted WARNING
    // `loom.update-gate-suggestion` for a field that a gated operation
    // (`requires`, `when`, or a `precondition` reading the field) assigns AND
    // `crud`'s generic `update` mass-assigns, so the gate is bypassable
    // through `update`.  The remedy is a hand-written `create` and `update`.
    validateUpdateGateSuggestions(sys, diags);
    // A hand-written handler no route and no `send` reaches (a warning).
    validateUnreachableHandlers(sys, diags);
    // An operation called by another body of its row: a gate nothing could judge
    // there, and one the caller's `can` query does not answer.
    for (const mod of sys.subdomains) {
      for (const ctx of mod.contexts) validateCalledOperations(ctx, diags);
      for (const ctx of mod.contexts) validateStateGates(ctx, diags);
    }
    // Advisory `loom.loop-gate-not-implied`: a loop over a list read calls a
    // `when`-gated operation whose gate the read's predicate does not carry.
    for (const mod of sys.subdomains) {
      for (const ctx of mod.contexts) validateLoopGateImplication(ctx, diags);
    }
    // Advisory `loom.effect-in-transaction` (an outside effect inside a
    // database transaction) and error `loom.effect-in-query` (one in a query
    // handler).
    for (const mod of sys.subdomains) {
      for (const ctx of mod.contexts) validateTransactionHints(ctx, diags);
    }
    // `loom.port-unbound`: a hosted port with no adapter in `adapters:`.
    perTenancy(sys, diags, validatePortBindings);
    // Advisory `loom.crud-hard-delete`: a `softDeletable` aggregate whose
    // `crud`-synthesised `destroy` is a hard DELETE (documented; the remedy
    // is `crud(updateOnly: true)` + `softDelete`).  Same advisory channel.
    validateCrudishHardDelete(sys, diags);
    validateValueObjectNoRequiredField(sys, diags);
    // Scaffold expansion now runs at the AST level
    // (`src/language/ddd-scaffold-ast-expander.ts`).  Duplicate-page
    // detection happens through Langium's standard scope-walking
    // (every synthesised page is a real AST node, so two scaffolds
    // producing the same name surface as duplicate-symbol errors
    // from the linker).  The IR-level shim is gone.
    // Theme validation lives in the Langium-side validator
    // (`ddd-validator.ts:checkTheme`) where the raw AST is in
    // scope — unknown property names, duplicates, and the radius
    // enum are easier to catch there since lowering loses that
    // information by design.
  }
  // Which backend (needsDb) platforms host each context — drives the TPH
  // storage gate (sharedTable is implemented for Hono only, v1).
  const backendPlatformsByContext = backendPlatformsHostingEachContext(loom);
  const systemOfContext = new Map<BoundedContextIR, SystemIR>();
  /** The whole system a context is declared in, every other context included. */
  const rawSystemOf = new Map<BoundedContextIR, EnrichedLoomModel["systems"][number]>();
  for (const sys of loom.systems) {
    for (const m of sys.subdomains)
      for (const c of m.contexts) {
        systemOfContext.set(c, contextView(sys, c.name));
        rawSystemOf.set(c, sys);
      }
  }
  // Per-context checks apply uniformly whether the context is
  // bundled in a system's modules or sits at the top level.
  validateEventKeys(loom, diags);
  // An enum value nothing writes to an aggregate field callers cannot write.
  validateEnumValuesNeverSet(loom, diags);
  yield;
  const contexts = [...allContexts(loom)];
  for (const c of contexts) {
    validateQueryableWheres(c, diags);
    validateFilterBypassSupport(c, contexts, diags);
    validatePolicyReadGates(c, diags, systemOfContext.get(c));
    validateLettersListed(c, diags, systemOfContext.get(c));
    validateResourceReadGates(c, diags);
    validateProjectionGates(c, diags);
    validateWorkflowInstanceReadGates(c, diags);
    validateRetrievals(c, diags);
    validateRawSeedColumns(c, diags);
    validateSeedFieldNames(c, diags);
    validateSeedRequiredFields(c, diags);
    validateRemoteCallArgs(c, diags);
    validatePagedParamNames(c, diags);
    validateUnknownRepositoryReads(c, diags);
    validateHistoryReads(c, diags);
    validateTrailReadable(c, diags);
    validateAuditActorReads(c, diags);
    validateEventStreamReads(c, diags);
    validateEventDefaults(c, diags);
    validateSnapshotCalls(c, diags);
    validateWordSearch(c, diags);
    validatePersistedTableCollisions(c, diags);
    yield;
    validateReservedTableNames(c, diags);
    validateEntityPartParams(c, diags);
    validatePartListOrder(c, diags);
    validateResponseRecords(c, diags);
    validateAggregateTestBodies(c, diags);
    validateTestForeignAggregates(c, diags, [...allContexts(loom)]);
    validateTestStatementVocabulary(c, diags);
    validateContextIntegrationTests(c, diags);
    // The cross-context-repository gate needs the sibling contexts, so this
    // check takes the model's full context list (like `validateWorkflows`
    // below, which takes every context's events).
    validateDomainServices(c, diags, [...allContexts(loom)]);
    // A repository named from an aggregate / part / value-object member body —
    // no backend binds one there.  Takes the model's full context list so a
    // cross-context repository (equally dangling) is caught as well.
    validateMemberRepositoryAccess(c, diags, [...allContexts(loom)]);
    validateFunctionBlockBodies(c, diags);
    validateExternOperations(c, diags);
    validateStampReadsBeforeFlush(c, diags);
    validateStampReads(c, diags);
    validateServerInitialisedFields(c, diags);
    validateDeclaredCreateParams(c, diags);
    validateEventSourcedDiscipline(c, diags);
    validateApplierBodies(c, diags);
    validateLambdaBodies(c, diags);
    validateEventLogStarts(c, diags);
    validateWorkflowStarts(c, diags);
    validatePartConstructionOwner(c, diags);
    validateProjections(c, diags, systemOfContext.get(c));
    yield;
    validateAggregateConstructible(c, diags);
    validateWorkflowUnusedParams(c, diags);
    validateUnusedLets(c, diags);
    validateWalkedLists(c, diags);
    validateLostPartWrites(c, diags);
    validateWorkflows(
      c,
      diags,
      allContexts(loom).flatMap((x) => x.events),
      // The cross-context-repository gate needs the sibling contexts, like
      // `validateDomainServices` above.
      [...allContexts(loom)],
      [...loom.rootValueObjects, ...loom.rootEnums, ...loom.rootPayloads].map((d) => d.name),
    );
    // Explicit application-layer handlers (unfoldable-api-derivation.md, Layer 3):
    // queryHandler-read-only + commandHandler-single-aggregate layering contracts.
    validateApplicationHandlers(c, diags);
    // A `command` / `query` record has at most one handler, sent or not.
    validateOneHandlerPerRecord(c, diags);
    validateForeignAnswers(c, diags);
    // A repository read a handler body runs only on some paths, which lowering
    // cannot hoist into a `let` (the workflow bodies get it inside
    // `validateWorkflows`).
    validateHandlerInlineRepoCalls(c, diags);
    validateBareListReads(c, diags);
    validateHandlerCreateCalls(c, diags);
    validateHandlerStatements(c, diags);
    validateHandlerUnionAnswer(c, diags);
    validateOptionalBindings(c, diags);
    // Ruling D1: a reactor's gates are evaluated against the system principal;
    // warn on one it can never satisfy.  A live backend also runs the read gate
    // of each row a sent handler loads.
    const host = systemOfContext.get(c);
    const live = host !== undefined && liveHostedContexts(host).has(c.name);
    const member = host && membershipAggregateOf(host);
    const reach = reactorReach(rawSystemOf.get(c));
    validateReactorGates(
      withReadsBeforeWrites(c, live),
      diags,
      host,
      reach,
      member?.context === c ? member.aggregate.name : undefined,
    );
    validateServicePrincipalGates(withReadsBeforeWrites(c, live), host, reach, diags);
    validateDefaultsWithoutUser(c, host, reach, diags);
    validateSeedGates(c, diags);
    yield;
    validateObserverGates(c, diags);
    // `ignoring tenantOwned` widens a read; it admits no write outside a
    // tenant block.
    validateCrossTenantWrites(c, diags);
    validateTenantMoves(c, diags);
    // Such a read sees committed rows only, so it comes before the first write.
    validateLateWidenedReads(c, host, diags);
    validateCurrentUserScope(c, diags);
    validateFieldDefaults(c, diags);
    validateContainmentCycles(c, diags);
    validateResourceOpPlacement(c, [...allContexts(loom)], diags);
    validatePortContext(c, diags);
    validateLifecycleBodyDropped(c, diags, backendPlatformsByContext.get(c.name) ?? new Set());
    validateNamedLifecycleDropped(c, diags);
    validateUnmappedErrorStatuses(c, systemOfContext.get(c), diags);
    validateReservedStructuralErrorNames(c, diags);
    validateCapabilitiesOnEventSourced(c, diags);
    validateSavePreconditions(c, loom, diags);
    validateAppendOnlyWrites(c, diags);
    validateObservers(c, systemOfContext.get(c), diags);
    validateReadObservers(c, systemOfContext.get(c), diags);
    validatePersistedCollectionPositions(c, diags, systemOfContext.get(c));
    validateRedeclaredFields(c, diags);
    validateInheritanceStorage(
      c,
      diags,
      backendPlatformsByContext.get(c.name) ?? new Set(),
      systemOfContext.get(c),
    );
    validateEventSourcedStorage(c, diags, backendPlatformsByContext.get(c.name) ?? new Set());
    validateProvenancedStorage(c, diags, backendPlatformsByContext.get(c.name) ?? new Set());
    validateFieldMask(c, diags, backendPlatformsByContext.get(c.name) ?? new Set());
    yield;
    validateMaskSinks(c, systemOfContext.get(c), diags);
    yield;
    validateSensitiveValues(c, systemOfContext.get(c), diags);
    validateMaskedRefusals(c, systemOfContext.get(c), diags);
    yield;
    validateMaskedRowPredicates(c, systemOfContext.get(c), diags);
    validateSecretFilters(c, systemOfContext.get(c), diags);
    validateProjectionMaskReads(c, systemOfContext.get(c), diags);
    validateMaskedRowReads(c, diags);
    validateStateMasks(c, diags);
    validateHiddenRowFields(c, diags);
    validateExposures(c, systemOfContext.get(c), diags);
    yield;
    validateSensitiveFlow(c, diags);
  }
  validatePermissionRefs(
    contexts,
    loom.systems.flatMap((s) => s.uis),
    diags,
  );
  validateExprIntegrity(loom, diags);
  yield;
  validateMemberResolution(loom, diags);
  validateMemberThroughId(loom, diags);
  // `Agg.create(…)` CALL SITES against the factory the emitters actually
  // emit — `isConstructible` (no factory at all) + the required create-input
  // set.  Whole-model: the call sites live in tests, workflow bodies, handlers
  // and page actions alike, and `forEachModelExpr` reaches all of them.
  validateCreateCallSites(loom, diags);
  yield;
  // Migration-block data steps (M-T2.3): expression renderability / target /
  // type fit.
  validateMigrationDataSteps(loom, diags);
  // Migration table steps: the target resolves, unambiguously, and a move
  // between modules stays within one database.
  validateTableSteps(loom, diags);
  validateRowRuledEvents(loom, diags);
  validateProjectionFills(loom, diags);
  validateMigrationMasks(loom, diags);
  validateSensitiveMigrationCopies(loom, diags);
  // A declared migration block on a SELF-PROVISIONING persistence adapter
  // (dapper / mikroorm): both skip the phase-⑨ chain entirely, so the step
  // would silently no-op (dapper) or drop+add the column (mikroorm).
  validateHostedTableCollisions(loom, diags);
  yield;
  validateColumnNameCollisions(loom, diags);
  // `sensitive(...)` redacts the DEBUG surface (the synthesized `inspect`) and
  // nothing else — the response DTO serves the value in cleartext.  Say so at
  // the declaration until the wire masking lands (M-T3.8 phases 2-4).
  validateSensitiveServed(loom, diags);
  for (const sys of loom.systems)
    validateSensitiveCopies(
      sys.subdomains.flatMap((sd) => sd.contexts),
      diags,
    );
  for (const ctx of loom.contexts) validateSensitiveCopies([ctx], diags);
  validateValueObjectAccess(loom, diags);
  validateSensitiveCommandResults(loom, diags);
  validateSensitivityCatalogue(loom, diags);
  // Explicit transport bindings (unfoldable-api-derivation.md, Layer 4): every
  // `route … send Context.Record` must reach one handler.  Whole-model (routes are
  // system-level, their targets cross-context).
  validateRoutes(loom, diags);
  yield;
  validateApiHttpStatuses(loom, diags);
  validateDeployableOrigins(loom, diags);
  validateWorkflowSends(loom, diags);
  validateSendAnswers(loom, diags);
  for (const ctx of allContexts(loom)) validateWorkflowChanges(ctx, diags);
  validateVariantMatch(loom, diags);
  // A find's `X or NotFound` / `X option` (and an `or`-returning operation's
  // result) must be discriminated by a variant `match` before it is read
  // (M-T5.1 A4) — a straight read is an unguarded dereference on all five.
  validateUnionReads(loom, diags);
  yield;
  validateUnionReturnMatch(loom, diags);
  validateCanWriteScope(loom, diags);
  validateExistsQuantifiers(loom, diags);
  yield;
  validateUiBodies(loom, diags);
  yield;
  // Page `requires` gates (audit D2) — the client-evaluable subset, refused
  // here so the six frontend gate renderers' throws stay internal invariants.
  validatePageGates(loom, diags);
  // Page EMIT IDENTITY — two pages resolving to one emit path / one scaffold
  // archetype slot.  IR-level so it covers every frontend at once.
  validateUiPageIdentity(loom, diags);
  validateStores(loom, diags);
  validateUrlState(loom, diags);
  validateAbsentStateWrites(loom, diags);
  // `if` STATEMENT placement (M-FT.11): the four spine backends render it; an
  // elixir-hosted context and every ui body are refused here rather than
  // silently dropped by an emitter.
  validateIfStatementPlacement(loom, diags);
  validateElixirMatchStatements(loom, diags);
  yield;
  validateRequiredContainments(loom, diags);
  yield;
  validateCreatePosition(loom, diags);
  // Last: it speaks only when no check above refused the model.
  validateUnresolvedTypes(loom, diags);
  validateLoweringViolations(loom, diags);
  return dropCascadedWarnings(diags);
}

/** `loom.workflow-param-unused` reads a BODY'S SHAPE, so an error that dropped
 *  part of that body makes it lie.
 *
 *  `workflow-cross-context-repository.test.ts` is the witness: a cross-context
 *  `let tech = Technicians.get(assignTo)` is refused, the statement never
 *  lowers, and the `assignTo` read vanishes with it — so `assignTo` reads as
 *  an unused parameter when the author's only mistake was the boundary. That
 *  test's own name is "the misleading cascade is gone", and adding a second
 *  cascade under it would have been the same defect wearing a new code.
 *
 *  So: the diagnostic is suppressed when an ERROR names the same source. The
 *  narrowing to same-`source` matters — a cross-context error on one workflow
 *  must not silence the warning on the workflow beside it. Once the error is
 *  fixed the warning reappears on the next run, which is the right order to
 *  read them in anyway.
 *
 *  `loom.aggregate-not-constructible` is deliberately NOT in this set even
 *  though it is the sibling gate: it reads DECLARATIONS (does a create exist,
 *  does anything call one), not a body an error could have truncated, and
 *  same-source suppression there silenced it under an unrelated
 *  `loom.tph-backend-unsupported` on the very same aggregate. */
function dropCascadedWarnings(diags: LoomDiagnostic[]): LoomDiagnostic[] {
  const CASCADABLE = new Set(["loom.workflow-param-unused"]);
  const errored = new Set(diags.filter((d) => d.severity === "error").map((d) => d.source));
  if (errored.size === 0) return diags;
  return diags.filter((d) => !CASCADABLE.has(d.code ?? "") || !errored.has(d.source));
}
