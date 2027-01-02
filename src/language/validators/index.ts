// Barrel: re-exports the themed validator entry points so the
// dispatcher in `ddd-validator.ts` (and any future direct caller)
// can pull them from a single import.

export { checkIconOnlyButtonName, checkImageAltText, checkThemeContrast } from "./a11y.js";
export {
  checkClaimTypeNames,
  checkExistsNames,
  checkMigrationOwnerNames,
  checkUiIdNames,
} from "./ambiguous-names.js";
export { checkApiRoutes } from "./api-routes.js";
export { checkAuthBlock } from "./auth.js";
export { checkBindingLayout } from "./binding-layout.js";
export { checkBlockKeys } from "./block-keys.js";
export {
  checkBindableInputArgs,
  checkBuilderCallType,
  checkConstructionFields,
  checkDropdownShape,
  checkFactoryCreateFields,
  checkFactoryCreateFieldTypes,
  checkFileUploadBinding,
  checkRecordTypeCalls,
  checkTableKeys,
  checkUnpagedTables,
} from "./builder-call.js";
export { checkBypassPlacement } from "./bypass-placement.js";
export { checkCallStatements } from "./call-statement.js";
export { checkCallableBodies } from "./callable-bodies.js";
export { checkCallableSites } from "./callable-sites.js";
export { checkCanExprs } from "./can-expr.js";
export { checkChannels } from "./channel.js";
export { checkProjectSingletons, checkTopLevelDomainComposition } from "./composition.js";
export { checkCreateArgs } from "./create-args.js";
export { checkCriteria } from "./criterion.js";
export {
  checkDeployable,
  checkDeployableDesignPack,
  checkDeployablePlatform,
  checkDeployableResources,
  checkDeployableServes,
  checkDeployableUiCompose,
} from "./deployable.js";
export { checkDuplicateSiblings } from "./duplicate-siblings.js";
export { checkDuplicateNames } from "./duplicates.js";
export { checkEnumMatches } from "./enum-match.js";
export { checkEventStreamNames } from "./event-stream.js";
export { checkFailStatements } from "./fail-statement.js";
export { checkFieldAccessLines } from "./field-access-line.js";
export { checkForeignNames } from "./foreign-names.js";
export { checkFrames } from "./frame.js";
export { checkAppsPrimitive } from "./gateway.js";
export { checkGenericCarriers, checkSelfType } from "./generics.js";
export { checkHandlerBodies } from "./handlers.js";
export { checkHostedRecords } from "./hosted-records.js";
export { checkUserVisibleConcat } from "./i18n-strings.js";
export { checkImmutableFields } from "./immutable-fields.js";
export { checkInheritance } from "./inheritance.js";
export { checkLetAnnotations } from "./let-annotation.js";
export { checkLetRebindings } from "./let-rebinding.js";
export { checkMacroExpansion } from "./macros.js";
export {
  checkExpectMatcher,
  checkMatchExpressions,
  checkMatcherArgTypes,
  checkMatcherArity,
  checkMatchesCalls,
  checkThrowKindPlacement,
} from "./match.js";
export { checkMigrations } from "./migration.js";
export { checkModelText } from "./model-text.js";
export { checkUnknownNameRefs } from "./names.js";
export { checkNullableReceivers } from "./nullable-receiver.js";
export { checkIntegerLiteralPrecision } from "./numeric-literals.js";
export { checkObserveJoinPoints } from "./observe.js";
export { checkPageElements } from "./page-elements.js";
export { checkPageLinks } from "./page-link.js";
export { checkPageMacroRecords } from "./page-macros.js";
export { checkPageRoutes } from "./page-route.js";
export { checkPartOperations } from "./part-operations.js";
export { checkPayloads } from "./payload.js";
export { checkPermissionImplies } from "./permissions.js";
export { checkPolicyFns } from "./policy-fn.js";
export { checkPortOperationKinds } from "./port.js";
export { checkPrimitiveTargets } from "./primitive-target.js";
export { checkForeignInternal, checkPublished } from "./published.js";
export { checkRateLimits } from "./rate-limit.js";
export { checkRemovedForms } from "./removed-forms.js";
export { checkRemovedScaffold } from "./removed-scaffold.js";
export { checkRepoKeyLookups } from "./repo-key-lookup.js";
export { checkRepoVerbs } from "./repo-verbs.js";
export { checkReadGates } from "./repository.js";
export { checkRepositoryNames } from "./repository-name.js";
export { checkRequiresPlacement } from "./requires-placement.js";
export { checkReservedMemberNames } from "./reserved-member-names.js";
export { checkReservedAggregateVerbs, checkReservedBuiltinNames } from "./reserved-names.js";
export { checkReservedTypeNames } from "./reserved-type-names.js";
export { checkResource, checkStorageType } from "./resource.js";
export { checkRoles } from "./roles.js";
export { checkSavePreconditions } from "./save-precondition.js";
export { checkSeeds } from "./seed.js";
export { checkStampFields } from "./stamp-fields.js";
export { checkStampedFields } from "./stamped-fields.js";
export { checkStatePersist } from "./state-persist.js";
export {
  checkAssignOrCall,
  checkCallStmt,
  checkComponentPropTypes,
  checkOperation,
  checkStatement,
  checkStoreActionCallArgs,
  checkTestBodyCallArgs,
} from "./statements.js";
export { checkStatementPlacement } from "./stmt-placement.js";
export { checkStringPlaceholders } from "./string-interpolation.js";
export {
  checkActionTypePosition,
  checkAggregate,
  checkAmbiguousPartRefs,
  checkContainment,
  checkContext,
  checkEntityPart,
  checkIdTargets,
  checkSlotTypePosition,
  checkTypeReferences,
  checkUncheckedPlacement,
  checkValueObject,
} from "./structural.js";
export { checkTemplateHoles } from "./template.js";
export { checkDurationConstructors } from "./temporal.js";
export {
  checkTenancyDecls,
  checkTenantContextSurface,
} from "./tenancy.js";
export { checkTestPlacement } from "./test-placement.js";
export { checkTimers } from "./timer.js";
export { checkTopLevelFunctions } from "./toplevel-function.js";
export { checkTraceability } from "./traceability.js";
export {
  checkAuditEntryPositions,
  checkBytesTypes,
  checkDecimalSizes,
  checkEventStreamUnionPositions,
  checkTransportTypePositions,
} from "./type-positions.js";
export {
  checkAvgProjection,
  checkBinaryOperands,
  checkDerived,
  checkFunction,
  checkIntrinsicCalls,
  checkInvariant,
  checkPrimitiveConversions,
  checkPropertyCheck,
  checkSingleBinaryOperands,
  checkSinglePrimitiveConversion,
  checkSingleTernary,
  checkSlotMemberAccess,
  checkTernaryExprs,
  checkUnknownMemberAccess,
} from "./types.js";
export {
  checkApiBodyRefs,
  checkComponent,
  checkI18nBlock,
  checkPage,
  checkTheme,
  checkUi,
} from "./ui.js";
export { checkUiAggregateCalls } from "./ui-aggregate-calls.js";
export { checkUiForeignTypes } from "./ui-foreign-types.js";
export { checkUnhandledResults } from "./unhandled-result.js";
export { checkUnions } from "./unions.js";
export { checkUseHandles } from "./use-handle.js";
export { checkValueMenus } from "./value-menus.js";
export { checkDefaultCycles, checkValueObjectCycles } from "./value-object-cycle.js";
export { checkValueSites } from "./value-sites.js";
export { checkWordSearch } from "./word-search.js";
export { checkWorkflowExplicitSave } from "./workflow-explicit-save.js";
