// -------------------------------------------------------------------------
// System-level checks — thin barrel.  Packet 2.6 (wave-2) split the former
// 4.3k-line monolith into per-theme leaves below, the way validate.ts fans
// out to checks/; every name this module exported before the split is
// re-exported here unchanged, so `from "./checks/system-checks.js"` call
// sites (validate.ts, tests) needed no edits.
// -------------------------------------------------------------------------

export {
  validateAuth,
  validatePermissions,
} from "./auth-permission-checks.js";
export {
  validateDotnetNameCollisions,
  validateElixirInvariantCoverage,
  validateElixirOpSelfCallPosition,
} from "./backend-syntax-checks.js";
export {
  validateContextFilterSupport,
  validateFilterBypassSupport,
  validateTenancyFilterBypass,
} from "./context-filter-checks.js";
export { validateDefaultDeny } from "./default-deny-checks.js";
export { validateDapperSupport } from "./orm-adapter-checks.js";
export {
  validateGuardPrincipalWithoutAuth,
  validateStampSupport,
} from "./principal-guard-checks.js";
export {
  validateAbstractProjectionSources,
  validateColumnlessProjectionSources,
  validateCrossContextRepositoryProjections,
  validateDocumentAggregationFilters,
  validatePagedQueryHandlerShape,
} from "./projection-backend-checks.js";
export { validateReactIdReferences } from "./react-id-reference-checks.js";
export {
  validateApiResourceBindings,
  validateNeedCapabilities,
  validateResourceConfig,
} from "./resource-capability-checks.js";
export {
  validateContextSingleHost,
  validateFileFieldObjectStorage,
  validateResourceCoverage,
  validateRowSecurity,
  validateSavingShapeSupport,
  validateSingleStoragePerType,
  validateVanillaDocumentScope,
} from "./resource-coverage-checks.js";
export {
  backendPlatformsHostingEachContext,
  validateEventSourcedStorage,
  validateFieldMask,
  validateInheritanceStorage,
  validateProvenancedStorage,
  validateRedeclaredFields,
} from "./storage-inheritance-checks.js";
export {
  validateBrowserBackplane,
  validateChannelWiring,
  validateComposeUniqueness,
  validateRelayTargetNotSubscribed,
  validateSystem,
} from "./system-compose-channel-checks.js";
export {
  validateAuthUiFramework,
  validateComponentChildrenSupport,
  validateCurrentUserNeedsAuthUi,
  validateFlutterActionBodies,
  validateFlutterPrimitiveSupport,
  validateFormLocalCollisions,
  validateFrontendPropTypes,
  validateLambdaParamTypes,
  validateLiveViewHoisting,
  validatePageGateExprs,
  validateUiBodyStatementKinds,
  validateUiOneFramework,
  validateUiProjectionReadFramework,
  validateUiRealtimeSupport,
  validateUiThisUnbound,
} from "./ui-framework-checks.js";
