// `src/ir/plan/` — derived views over the enriched IR.
//
// A plan is a backend-neutral fact about the model that more than one
// consumer needs: the IR validators (phase ⑦) and the per-platform
// generators (phase ⑧).  This directory is a library of pure functions, not
// a pipeline phase; the compiler still runs ten phases.
//
// Rules every module here keeps:
//
//   - Computed on demand.  A plan is a pure function of IR nodes.  It is
//     never written back onto an IR node or cached on one ("Derive, don't
//     stamp").  Callers ask for it where they need it.
//   - Platform-neutral.  A plan never branches on a backend, frontend or
//     framework name.  A fact that differs per target belongs to that
//     target's emitter or its platform descriptor, not here.
//   - Downstream of enrichment.  A module here imports only `ir/types/`,
//     `ir/util/`, `ir/enrich/`, `src/util/` and its siblings in `ir/plan/`.
//     It never imports `generator/`, `platform/`, `system/` or `language/`,
//     and `ir/lower/` / `ir/enrich/` never import it.
//   - One implementation per fact.  A generator that needs a fact this
//     layer provides imports it instead of recomputing it.
//
// `test/platform/pipeline-layering.test.ts` enforces the import rules.

export { type AccessRecordPlan, accessRecord, switchLeavesHomeTenant } from "./access-record.js";
export { type AnnouncementPlan, type AnnouncingSave, announcementPlan } from "./after-save.js";
export { awaitedAnswer, awaitedWrite, writeAnswersNothing } from "./awaited-result.js";
export {
  assignsOwnState,
  carriedInto,
  changedIn,
  isReadAfter,
  readAfter,
  type ThreadedOut,
  threadedOut,
  unreadBindings,
} from "./binding-flow.js";
export { CHANGE_KIND, isChangeAudited } from "./change-audit.js";
export {
  type BrokerBinding,
  type BrokerTransport,
  brokerChannelBindings,
  channelTransportStorageNames,
  uniqueBindings,
} from "./channel-bindings.js";
export {
  type ChannelPlan,
  type ChannelPlanSystem,
  channelPlan,
  contextHasOutbox,
  contextReceivesDurable,
  deliversLocally,
  type EventRoute,
  eventRoute,
  fansOutToReplicas,
  listenerDurableEvents,
} from "./channel-plan.js";
export {
  type AskedRegistry,
  type ClosableRegistry,
  closableRegistry,
  entersUnseenTenant,
  hostedAskedRegistry,
  hostedClosableRegistry,
  servesClosableTenancy,
  servesUnseenClosing,
} from "./closed-org.js";
export {
  type CodeLayout,
  type CodeRole,
  codeLayout,
  type Home,
  type HostedContext,
  type Placement,
  type PublishedGroup,
  type ServedApi,
  type SharedRole,
  type SharedUnit,
  sharedPlace,
} from "./code-layout.js";
export {
  busEntries,
  type CommandBusContext,
  type HandlerBinding,
  type HandlerRef,
  handlerFor,
  handlersOf,
  type RecordKind,
} from "./command-bus.js";
export {
  deployableNeedsInbox,
  foldConsumerKey,
  type InboxConsumerKind,
  inboxClaimSql,
  inboxConsumerKey,
  inboxDedupes,
  inboxPurgeSql,
  workflowClaims,
  workflowConsumerKey,
  workflowStartKey,
  workflowsDedupe,
} from "./consumer-inbox.js";
export { hasDurableEvents } from "./context-events.js";
export {
  type DerivedSurface,
  derivedSurfaceOf,
  mountedSurfaceView,
  servesDerivedRoute,
} from "./derived-surface.js";
export {
  ENTRY_KINDS,
  type Entry,
  type EntryKind,
  type EntryOwner,
  type EntryPrincipal,
  type EntryRole,
  type EntrySurface,
  type EntrySurfaceArgs,
  type EntryTenancy,
  type EntryTrigger,
  entrySurface,
  type HttpMethod,
  httpEntries,
} from "./entry-surface.js";
export { eventLogTable, foldedEventNames, workflowStreamType } from "./event-log.js";
export { eventStreamReadAggregates, eventStreamUnionAggregate } from "./event-stream.js";
export { startDefault } from "./first-value.js";
export {
  type AddressedWriteOpts,
  addressedReadGate,
  type BodyEntry,
  type BodyGate,
  type BodyGateCtx,
  type BodyGatePlan,
  bodyCallGatesUseCurrentUser,
  bodyGatePlan,
  bodyRequires,
  byIdReadGates,
  type CallDoor,
  type CanCheck,
  callGates,
  callGatesUseCurrentUser,
  canOpLadder,
  destroyLadder,
  GATE_ORDER,
  GATE_STEPS,
  type GateCheck,
  type GateStep,
  gateRank,
  gateReadsParam,
  gateReadsRow,
  type HoistedGate,
  ladderGates,
  mergePatchUpdateLadder,
  operationLadder,
  probeUndecided,
  READ_FIRST_GATE_ORDER,
  type ReadCheck,
  readLadder,
  readLadderGates,
  routedGates,
  routedRefusals,
} from "./gate-ladder.js";
export {
  type AuditedWrite,
  auditedHandlerWrite,
  leavesLineage,
  writesAudited,
} from "./handler-audit.js";
export {
  type HandlerHatch,
  type HatchContextSurface,
  type HatchGateIR,
  type HatchHost,
  type HatchRequest,
  type HatchStep,
  handlerHatch,
} from "./handler-hatch.js";
export {
  type ObservedOperation,
  observedOperation,
  observesOperations,
} from "./handler-observation.js";
export {
  HISTORY_ACTOR_KINDS,
  HISTORY_ACTOR_MEMBER_STATUSES,
  HISTORY_PSEUDONYM,
  type HistoryActorHosts,
  type HistoryActorPlan,
  historyActor,
  historyActorHosts,
  historyActorsOn,
  historyActorTenant,
  resolvesHistoryActors,
} from "./history-actor.js";
export { type ByIdLoadScopes, byIdLoadScope } from "./load-scope.js";
export {
  type MembershipRolePlan,
  membershipAdmitsSwitch,
  membershipFeedRoutes,
  membershipRole,
  membershipRoleExemptRoutes,
  orglessEntryRoutes,
} from "./membership-role.js";
export {
  type AppendStmtIR,
  hasObservers,
  type ObserverAppend,
  observerAppends,
  observerAppendTargets,
  observersAt,
  observersOf,
  observersReadPersisted,
  observesAt,
} from "./observers.js";
export { lookupOp } from "./operation-lookup.js";
export {
  hostedMembershipRole,
  type OrgAdmission,
  type OrgAdmissionRule,
  orgAdmission,
} from "./org-admission.js";
export { type CallParameter, callParameters, type PageApiCall, pageCallsOf } from "./page-calls.js";
export {
  type AdapterSetting,
  adapterBaseUrl,
  adapterSettings,
  bodyPorts,
  type OutsideCall,
  outsideCallClass,
  PORT_CALL_TIMEOUT_MS,
  PORT_EFFECT_KEY_BASES,
  type PortBinding,
  portBinding,
  portCallOf,
  portContract,
  portEffectStep,
  UPSTREAM_FAILED,
} from "./ports.js";
export { type ProbeSubject, requirementsForProbe } from "./probe-requirements.js";
export {
  assignsFoldKey,
  type FoldRowSeed,
  type FoldRowZero,
  type FoldStart,
  type FoldStep,
  foldRowHoldsValue,
  foldRowSeeds,
  foldRowUnseeded,
  foldStart,
  foldSteps,
  foldsDedupe,
} from "./projection-fold.js";
export {
  type ProjectionQueryParam,
  projectionQueryParams,
  QUERY_PARAM_MISMATCH_MESSAGES,
  type QueryParamCheck,
  type QueryParamMismatchKind,
  queryParamCheck,
} from "./projection-params.js";
export {
  isProved,
  MAX_FENCE_DAYS,
  PROMISE_OF_RULE_KIND,
  PROMISES,
  type ProbeRuleKind,
  type PromiseDef,
  type PromiseFence,
  type PromiseId,
  promiseDef,
  promisesUsed,
} from "./promises.js";
export { isPublishedDecl, type PublishableDeclIR } from "./published-part.js";
export {
  admittedReferences,
  type ContainStep,
  type RefScope,
  refScopeOf,
  type ScopedReference,
  scopedReferences,
  unkeyedReferences,
} from "./ref-scope.js";
export {
  bodyReachesDelete,
  handlerDeletes,
  handlersDeleteRows,
  type ReferencedDeleteAnswer,
  referencedDeleteAnswer,
  workflowReachesDelete,
  workflowsReachDelete,
} from "./referenced-delete.js";
export { domainFindShape } from "./repo-find-shape.js";
export {
  contextOperations,
  mountedOperations,
  type PolymorphicReadGate,
  polymorphicReadGates,
  polymorphicReadMasked,
  polymorphicReadOperations,
  routedContextOperations,
  routedPolymorphicRead,
} from "./repo-polymorphic.js";
export { clientSortTieBreak, singleReadOrder } from "./repo-read.js";
export { type RepoNeed, reposNeeded } from "./repos-needed.js";
export {
  handlerConcurrency,
  type RouteConcurrency,
  routeConcurrency,
} from "./route-concurrency.js";
export {
  answersIdOf,
  idResultOf,
  ROUTE_CREATED_STATUS,
  type RouteBodyShape,
  type RouteSuccess,
  routeSuccess,
} from "./route-success.js";
export { type RoutedOperation, routedOperations } from "./routed-operations.js";
export {
  alwaysRefusedError,
  hasSavePreconditions,
  refusesAlways,
  type SaveWrite,
  savePreconditionsOf,
  savePreconditionTokenField,
  savePreconditionTokenFields,
} from "./save-preconditions.js";
export {
  domainServiceReadRepos,
  type ReadRepo,
  serviceOpReadRepos,
  serviceReadRepos,
  servicesCalled,
  withReadRepoRepos,
} from "./service-read-repos.js";
export {
  type SnapshotMember,
  type SnapshotMemberForm,
  snapshotMemberForm,
  snapshotMembers,
  snapshottedAggregates,
} from "./snapshot.js";
export {
  codePointSortFields,
  orderingCollatesByCodePoint,
  type SortKey,
  type SortKeyClass,
  sortCollatesByCodePoint,
  sortKeyOf,
} from "./sort-order.js";
export { isStateZero, requiredStateFields, type StateZero, stateZero } from "./state-zero.js";
export {
  FROZEN_SYSTEM_TABLES,
  type SystemIndexRole,
  type SystemTableRole,
  type SystemTables,
  systemTablesOf,
  systemTablesOfHost,
} from "./system-tables.js";
export { valueObjectBorne, valueObjectParams } from "./value-object-params.js";
export { type WaitingCall, waitingCall } from "./waiting-call.js";
export {
  type RemoteApiOpRef,
  type ResourceCalls,
  type ResourceOpRef,
  resourceCalls,
} from "./workflow-calls.js";
export { namesBound, namesUsed, paramsRead, refsRead } from "./workflow-names.js";
export {
  auditedOpCallAggregates,
  callsAuditedOp,
  handlerNeedsCurrentUser,
  workflowNeedsCurrentUser,
} from "./workflow-needs.js";
export {
  type DeferredCreate,
  deferredCreates,
  FROZEN_SAVES,
  LIVE_SAVES,
  type ParentFirstSaves,
  parentFirstSaves,
  type SaveRules,
  savesOwedAtExit,
  withParentFirstSaves,
} from "./workflow-parent-saves.js";
export {
  commandStartAppends,
  POST_BODY_ORDER,
  type PostBodyStep,
  type PostBodyStepKind,
  postBodySteps,
  provenancedExitSaves,
  workflowPostBody,
} from "./workflow-post-body.js";
export { commandCreateReturnsSelf, isWorkflowSelfType } from "./workflow-result.js";
export {
  routeStatusResolver,
  workflowEntryErrorStatuses,
  workflowRouteErrorStatuses,
} from "./workflow-route-status.js";
export {
  liveLetNames,
  nestedSaveScopes,
  nestedSaves,
  type SaveEntry,
  type SaveScope,
} from "./workflow-saves.js";
export {
  keepsSendResults,
  type SendDelivery,
  type SendIR,
  type StoreReason,
  sendDelivery,
  sendEffectStep,
  sendPrincipal,
  sendStores,
  sendsIn,
} from "./workflow-sends.js";
export {
  eventSourcedWorkflows,
  hasStateRow,
  observableWorkflows,
  stateRowWorkflows,
} from "./workflow-sets.js";
export { isStatelessWorkflow } from "./workflow-stateless.js";
export {
  continuations,
  esStarterSharesEvent,
  isContinuation,
  type SubscriptionHandler,
  starterSharesEvent,
  subscriptionHandler,
  subscriptionOrdinal,
} from "./workflow-subscriptions.js";
export {
  type BodyIsolation,
  bodyIsolation,
  handlerScope,
  type ReactionBoundary,
  reactionBoundary,
  type TransactionBody,
  type TransactionScope,
  workflowCapturesDurableEmits,
  workflowEmitsDurable,
  workflowRollsBackAsOne,
  workflowRunsInTransaction,
  workflowTransactionBodies,
} from "./workflow-transaction.js";
export {
  type WritePoint,
  workflowCommitBodies,
  workflowWritePoint,
} from "./workflow-write-point.js";
