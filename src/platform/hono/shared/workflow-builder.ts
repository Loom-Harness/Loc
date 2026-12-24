import { OUTBOX_RELAY } from "../../../generator/_channels/delivery-policy.js";
import {
  nodeRulePointer,
  workflowPreconditionThrowArgs,
} from "../../../generator/_i18n/domain-floor.js";
import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoLogCall, renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { requestComponentNamer } from "../../../generator/_openapi/request-component-names.js";
import {
  discriminatedUnionZod,
  opUnionResponses,
  type UnionMemberField,
  unionMemberObjects,
} from "../../../generator/_payload/union-wire.js";
import {
  recordPayloadOf,
  workflowParamPayloads,
} from "../../../generator/_payload/workflow-param-payloads.js";
import { PG_FOREIGN_KEY_VIOLATION } from "../../../generator/_persistence/pg-sqlstate.js";
import {
  camelId,
  DOMAIN_NAMES,
  opWorkflow,
  opWorkflowInstanceById,
  opWorkflowInstances,
  SCHEMA_NAMES,
  TS_RUNTIME,
} from "../../../generator/_symbols/plan.js";
import { statementSubRegions } from "../../../generator/_trace/sourcemap.js";
import {
  commandCreateCorrelationParam,
  commandCreateKeyParam,
} from "../../../generator/_workflow/create-state.js";
import {
  type PostBodyLeaves,
  renderPostBody,
  splitPostBody,
} from "../../../generator/_workflow/post-body.js";
import {
  type LiveWorkflowStmtTarget,
  type PresenceSide,
  presenceSides,
  renderWorkflowStmtChunks,
} from "../../../generator/_workflow/stmt-target.js";
import { aggregateWireRef } from "../../../generator/typescript/aggregate-wire-names.js";
import { tsTodayCalendarDate } from "../../../generator/typescript/codec-spelling.js";
import type { OpFragment } from "../../../generator/typescript/emit/aggregate.js";
import {
  historyNeedsPrincipal,
  historyReaderArgs,
  historyReaderName,
} from "../../../generator/typescript/emit/audit-history.js";
import {
  HISTORY_ROWS_OF,
  historyRowOf,
  historyTableOf,
} from "../../../generator/typescript/emit/history-tables.js";
import {
  eventRowClassOf,
  MIKRO_OUTBOX_ROW_CLASS,
  mikroWorkflowRowClass,
} from "../../../generator/typescript/emit/mikroorm.js";
import { storedValueObject } from "../../../generator/typescript/emit/value-objects.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import {
  needsWireProjection,
  RAW_INSTANT_FN,
  rawDecimalFields,
  rawInstantFields,
  rawRowWireExpr,
  rawRowWireObject,
  renderRawInstantHelper,
} from "../../../generator/typescript/raw-row-wire.js";
import {
  answerHeld,
  heldRead,
  heldType,
  type ReadsOn,
  readHeld,
  recordedAnswer,
  recordsRow,
  servedArg,
  servedParam,
  servedStateLines,
} from "../../../generator/typescript/read-record.js";
import {
  renderTsExpr,
  renderTsType,
  type TsRenderContext,
} from "../../../generator/typescript/render-expr.js";
import { renderTsStatements } from "../../../generator/typescript/render-stmt.js";
import { hydrateFieldExpr } from "../../../generator/typescript/repository-find-hydrate.js";
import { deletesByRowVersion } from "../../../generator/typescript/repository-guarded-write.js";
import { projectFieldEntries } from "../../../generator/typescript/repository-save-builder.js";
import { wireProjectionValue } from "../../../generator/typescript/repository-wire-builder.js";
import { savePreconditionArmLines } from "../../../generator/typescript/save-precondition-arm.js";
import { refsTsSymbol, T, T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import { domainFloorAnswer } from "../../../generator/typescript/value-object-problem.js";
import {
  tsErrorVariantExt,
  tsNotFoundThrow,
  tsRuleParams,
} from "../../../generator/typescript/wire-policy-ts.js";
import { type BranchAnswer, branchAnswer } from "../../../ir/plan/branch-answer.js";
import { crossOrgEmits, systemHasCrossOrgEmits } from "../../../ir/plan/cross-org-emit.js";
import { crossTenantWrites } from "../../../ir/plan/cross-tenant-writes.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import { apiCallSteps, EFFECT_KEY_HEADER } from "../../../ir/plan/effect-key.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import {
  type BodyEntry,
  type BodyGatePlan,
  bodyCallGatesUseCurrentUser,
  bodyGatePlan,
  type HoistedGate,
  instanceLadder,
  ladderPredicates,
} from "../../../ir/plan/gate-ladder.js";
import { importedStampFields } from "../../../ir/plan/imported-stamps.js";
import {
  type ByIdLoadScopes,
  bodyIsolation,
  bodyPorts,
  byIdLoadScope,
  callsAuditedOp,
  commandCreateReturnsSelf,
  contextReceivesDurable,
  continuations,
  eventSourcedWorkflows,
  hasStateRow,
  inboxClaimSql,
  isContinuation,
  isStatelessWorkflow,
  lookupOp,
  nestedSaves,
  ownCopyAggregates,
  type PostBodyStep,
  provenancedExitSaves,
  reactionBoundary,
  reposNeeded,
  requiredStateFields,
  resourceCalls,
  type SendIR,
  savesOwedAtExit,
  sendPrincipal,
  sendsIn,
  serviceOpReadRepos,
  serviceReadRepos,
  starterSharesEvent,
  stateZero,
  subscriptionHandler,
  subscriptionOrdinal,
  withReadRepoRepos,
  workflowConsumerKey,
  workflowNeedsCurrentUser,
  workflowRouteErrorStatuses,
  workflowWritePoint,
} from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { UPSTREAM_FAILED } from "../../../ir/plan/ports.js";
import { queryMethodName } from "../../../ir/plan/query-method.js";
import { gatesAheadOfCount, RATE_LIMITED_STATUS } from "../../../ir/plan/rate-limit.js";
import { workflowInstanceRouteStatuses } from "../../../ir/plan/read-route-status.js";
import {
  referencedDeleteAnswer,
  workflowsReachDelete,
} from "../../../ir/plan/referenced-delete.js";
import { mergePatchArgs, patchGatePresenceArg } from "../../../ir/plan/request-slot.js";
import {
  INSTANCE_NO_TENANT,
  INSTANCE_UNKNOWN_TENANT,
  workflowInstanceRowScope,
} from "../../../ir/plan/route-scope.js";
import { gateForAnyPrincipal } from "../../../ir/plan/row-scope.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { contextsCallUpstream } from "../../../ir/plan/upstream-answer.js";
import { isFlattenedValueObject } from "../../../ir/plan/value-object-columns.js";
import { namesBound } from "../../../ir/plan/workflow-names.js";
import { workflowRequestParams, workflowStartRecord } from "../../../ir/plan/workflow-request.js";
import {
  type StartAnswer,
  startAnswer,
  type WorkflowStart,
} from "../../../ir/plan/workflow-start.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import { isScalarVariant, variantTag } from "../../../ir/stdlib/unions.js";
import {
  type BoundedContextIR,
  type EnrichedBoundedContextIR,
  type EventSubscriptionIR,
  type ExprIR,
  exprUsesCurrentUser,
  type FieldIR,
  type IsolationLevel,
  isQueryTimeProjection,
  type PayloadIR,
  type RateLimitIR,
  type SystemIR,
  type TypeIR,
  type WorkflowIR,
  type WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../../ir/types/wire-types.js";
import {
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../../ir/util/aggregate-flags.js";
import { durableEventTypes } from "../../../ir/util/channels.js";
import { commandBodyOptional } from "../../../ir/util/command-body.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import {
  answersPerArm,
  type EntryResult,
  type EntryResultLeaf,
  entryErrorTags,
} from "../../../ir/util/entry-result.js";
import { readsRepository } from "../../../ir/util/in-app-exists.js";
import { declarerIn } from "../../../ir/util/merge-contexts.js";
import { provenancedPatchFields } from "../../../ir/util/merge-patch.js";
import {
  bodyCreatesNeedCurrentUser,
  createBodyUsesCurrentUser,
  operationBodyUsesCurrentUser,
  type RequiresStmtIR,
} from "../../../ir/util/op-gates.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import {
  collectReachableTypes,
  enumPool,
  findValueObjectInScope,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import { wholeRecord } from "../../../ir/util/request-record.js";
import { reactorNeedsPrincipal } from "../../../ir/util/system-principal.js";
import { TENANT_OWNED_TENANT_ID_FIELD as TENANT_ROW_FIELD } from "../../../ir/util/tenant-stance.js";
import { walkExprDeep, walkWorkflowStmtsDeep, workflowEmits } from "../../../ir/util/walk.js";
import { isNeverRead } from "../../../ir/util/wire-access.js";
import {
  errorVariantResponse,
  notFoundStmtDetail,
  reasonPhrase,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  commandStarts,
  emitsCommandRoute,
  workflowRunPath,
} from "../../../ir/util/workflow-command-route.js";
import { facadeCreate } from "../../../ir/util/workflow-own-state.js";
import { type WriteScopeContext, writeScopeContext } from "../../../ir/util/write-scope-guards.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../util/channels.js";
import { dedupeByName } from "../../../util/dedupe.js";
import { plural, repositoryName, snake, workflowFnCamel } from "../../../util/naming.js";
import { noticeType } from "../../../util/read-model-notice.js";
import {
  REPOSITORY_CONTRACT,
  type RepoOp,
  repoOpVerb,
  repoVerbMethod,
} from "../../../util/repository-contract.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { commandMiddlewareLines, commandNameIn, pgIsolationLevel } from "./command-entry.js";
import { writesCanTripDanglingReference } from "./dangling-reference.js";
import { nodeHasDomainFloorAnswer } from "./domain-floor.js";
import { rateLimitArmLines } from "./error-ladder.js";
import { heldLocal, recordsHistory, recordsInstances } from "./handler-reads.js";
import { reviveTs } from "./json-revive.js";
import { projectionRowReaderName, projectionRowsReaderName } from "./projection-builder.js";
import {
  holdsProjectionRows,
  queryProjectionReaderName,
} from "./projection-query-routes-builder.js";
import { bodyZod, recordFieldSeeds, recordSchemaDecl } from "./record-body.js";
import { referencedDeleteArmLines } from "./referenced-delete.js";
import {
  emitWireSchema,
  txWrapperCall,
  wireToDomainExpr,
  zodFor,
  zodForResponse,
  zodForResponseInner,
} from "./routes-builder.js";
import { voSchemaFields } from "./wire-schema-decls.js";

/** The `db` handle's TS type in an emitted workflow function signature —
 *  `EntityManager` under the MikroORM adapter (`persistence: mikroorm`), the
 *  Drizzle `NodePgDatabase` otherwise.  Threaded from `buildWorkflowsFile`. */
const wfDbType = (usingMikro: boolean): string =>
  usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof schema>`;

import { spellMarkers } from "../../../generator/_imports/symbol.js";
import {
  aggregateModule,
  authModule,
  barrel,
  NODE_MODULES,
  obsModule,
  repositoryModule,
  resourceModule,
  routesModule,
} from "../../../generator/typescript/layout.js";
import {
  DELIVERY_ENVELOPE,
  type DeliveryRow,
  deliveryClaimByIdSql,
  deliveryPickSql,
  frameDestination,
  type ListenerOrderKey,
  parkedCountSql,
  parkUndestinedSql,
  workflowOrderKey,
} from "../../../ir/plan/delivery.js";
import {
  emitWorkflowFoldHelpers,
  emitWorkflowStreamSerializers,
  esHelperNames,
} from "./workflow-eventsourced-builder.js";
import {
  crossesDatabase,
  honoSendLeaf,
  type SendRendering,
  type SendScope,
  type SentRecord,
  sendKeyLines,
  sendOnDatabaseLines,
  structuralResultTs,
} from "./workflow-send-builder.js";

export type { SentRecord } from "./workflow-send-builder.js";

/** True when a body holds a workflow `send`. */
function hasSend(statements: readonly WorkflowStmtIR[]): boolean {
  return sendsIn(statements).length > 0;
}

/** True when a body sends a record whose dispatch takes the caller's user. */
export function sendsNeedUser(
  statements: readonly WorkflowStmtIR[],
  records: ReadonlyMap<string, SentRecord>,
): boolean {
  return sendsIn(statements).some((s: SendIR) => records.get(`${s.context}.${s.record}`)?.usesUser);
}

/** The send rendering of one body: the scope its sends run on, or `undefined`
 *  when it sends nothing. */
export function bodySends(
  statements: readonly WorkflowStmtIR[],
  scope: SendScope,
  records: ReadonlyMap<string, SentRecord>,
  database?: string,
  answered?: SendRendering["answered"],
): SendRendering | undefined {
  return hasSend(statements)
    ? {
        body: scope,
        records,
        ...(database === undefined ? {} : { database }),
        ...(answered ? { answered } : {}),
      }
    : undefined;
}

/** `json` (an event a reaction run saved) as the event `event`: its fields
 *  revived by type, its `type` tag kept. */
function reviveEventTs(event: string, json: string, contexts: readonly BoundedContextIR[]): string {
  const ev = contexts.flatMap((c) => c.events).find((e) => e.name === event);
  const o = `(${json} as Record<string, unknown>)`;
  const fields = (ev?.fields ?? []).map(
    (f) =>
      `${f.name}: ${reviveTs(f.optional ? { kind: "optional", inner: f.type } : f.type, `${o}[${JSON.stringify(f.name)}]`, contexts)}`,
  );
  return `({ ...${o}${fields.map((f) => `, ${f}`).join("")} } as Events.${event})`;
}

/** The value objects the relay's reviver constructs for `durable`'s events:
 *  the names its revived fields spell as `new <Name>(`. */
function relayRevivedValueObjects(
  durable: ReadonlySet<string>,
  contexts: readonly BoundedContextIR[],
): string[] {
  const text = [...durable].map((t) => reviveEventTs(t, "payload", contexts)).join("\n");
  return contexts
    .flatMap((c) => c.valueObjects)
    .map((v) => v.name)
    .filter((n, i, all) => all.indexOf(n) === i && text.includes(`new ${n}(`))
    .sort();
}

/** The principal a sent command's gate is checked against: the caller's user
 *  for a body a command starts, the system principal for a reaction
 *  (`sendPrincipal`).  Spelled as the `currentUser` binding of that body. */
function principalBinding(body: { reaction: boolean }, indent: string): string {
  return sendPrincipal(body) === "system"
    ? `${indent}const currentUser = systemPrincipal();`
    : `${indent}const currentUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`;
}

/** How a start's body renders as its record's `dispatch<Record>`. */
interface StartDispatch {
  readonly fn: string;
  /** The record's TypeScript type. */
  readonly recordTs: string;
  /** The create's parameter when it takes the record whole (`create(cmd: X)`);
   *  absent when its parameters are the record's fields. */
  readonly whole?: string;
  readonly usesUser: boolean;
  readonly answer: StartAnswer;
}

/** True when the start's create takes its record whole (`create(cmd: X)`),
 *  not its fields as parameters (an implicit `Start<W>`). */
function startTakesRecord(start: WorkflowStart): boolean {
  const only = start.create.params.length === 1 ? start.create.params[0] : undefined;
  return only?.type.kind === "entity" && only.type.name === start.record;
}

/** Whether a start's `dispatch<Record>` takes the caller's user: its body
 *  reads one, or sends a record whose dispatch does. */
export function startUsesUser(
  start: WorkflowStart,
  ctx: BoundedContextIR,
  records: ReadonlyMap<string, SentRecord>,
): boolean {
  const wf = start.body;
  return (
    limitReadsUser(wf) ||
    workflowNeedsCurrentUser(wf, ctx) ||
    bodyCallGatesUseCurrentUser(wf.statements, ctx, "start") ||
    bodyCreatesNeedCurrentUser(wf.statements, ctx) ||
    sendsNeedUser(wf.statements, records)
  );
}

/** The drizzle const of the transactional outbox (`schema.<const>`). */
const OUTBOX = TS_RUNTIME.outboxTable;

// ---------------------------------------------------------------------------
// Hono workflow emission.
//
// Per context with at least one workflow, emits `http/workflows.ts`:
//   - one `app.openapi(createRoute({...}), async (c) => { ... })`
//     per workflow, mounted at POST `/<snake_workflow>` (the /workflows
//     prefix is added by `http/index.ts:createApp` via `app.route`).
//   - the handler:
//       * validates body via the per-workflow Zod request schema
//       * runs preconditions → DomainError
//       * loads / creates aggregates, invokes ops in declaration order
//       * collects workflow events into a local list
//       * for non-transactional: instantiates repos on `db`, awaits
//         each save in declaration order, then dispatches events
//       * for transactional: wraps body+saves in
//         `db.transaction(async (tx) => {...})`; the repositories get a
//         `deferredDispatcher` so aggregate events buffer instead of
//         dispatching per save, and both they and the workflow's own
//         events dispatch after the callback returns successfully (so
//         rollbacks discard them)
//
// Repositories are constructed inline (`new XRepository(db, events)`)
// rather than passed in — keeps the route function self-contained
// and matches how aggregate-routes wire their own repos.
// ---------------------------------------------------------------------------

export function buildWorkflowsFile(
  ctx: EnrichedBoundedContextIR,
  /** Where the deployable keeps its system tables. */
  tables: SystemTables,
  /** resourceName → sourceType, so resource-op verb helpers can be
   *  imported from `../resources/<sourceType>`. */
  resourceSourceTypes: Map<string, string> = new Map(),
  /** Source-map (workflow-body statement regions) — allocated by
   *  the caller (`src/platform/hono/shared/emit.ts`) ONLY when a recorder is
   *  present, so a no-`--sourcemap` run pays no per-statement bookkeeping
   *  cost.  `http/workflows.ts` pools every workflow's command route AND its
   *  reactor/starter handlers, so it never gets a `sourcemap.file(...)`
   *  whole-file region (mirrors the Elixir pooled-file precedent) — these
   *  fragment-only statement regions are the only mapping this file gets. */
  opFragments?: OpFragment[],
  /** Maps an event-sourced workflow name to its OWNING context name, so the
   *  shared `<ctx>_events` log const is named after the owner in a merged
   *  multi-context deployable.  Absent → the merged `ctx.name` (byte-identical
   *  for single-context systems). */
  resolveStreamContext?: (name: string) => string | undefined,
  /** `persistence: mikroorm` — emit the workflow correlation-state store
   *  (load/save/list) against the MikroORM EntityManager + Row entities instead
   *  of Drizzle.  Default false keeps the Drizzle output byte-identical. */
  usingMikro = false,
  /** The deployable carries auth: durable events record their EVENT ORIGIN
   *  (ruling D1) on the outbox row, and the relay delivers each one inside
   *  the system principal of that origin (`auth/middleware.ts`
   *  `runAsEventOrigin`).  Auth-less output is unchanged. */
  carriesOrigin = false,
  /** The isolation level a `transactional` workflow opens its transaction
   *  with: its own `transactional(<level>)`, else its OWNING context's state
   *  dataSource `isolationLevel` (`bodyIsolation`).  The caller
   *  resolves it because a merged multi-context deployable's `ctx` is not the
   *  workflow's owning context.  Absent → the workflow's own level only. */
  resolveIsolation: (wf: WorkflowIR) => IsolationLevel | undefined = (wf) =>
    bodyIsolation({ kind: "workflow", wf }).level,
  /** The deployable's consumers run the redelivery dedupe
   *  (`channelPlan(...).receivesDurable`): it hosts a durable channel or
   *  consumes a durable foreign one.  Absent → this context hosts one. */
  receivesDurable: boolean = contextReceivesDurable(ctx),
  /** The system: the consumer inbox keys name each handler's declaring
   *  context (`workflowConsumerKey`). */
  sys?: SystemIR,
  /** The records a workflow `send` can dispatch (`<context>.<record>`), each
   *  with its dispatch entry. */
  sentRecords: ReadonlyMap<string, SentRecord> = new Map(),
  /** The delivery rows each durable event writes (`deliveryRows`), by event. */
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  /** The deployable's durable events (`channelPlan(...).hostedDurable`): the
   *  channel-carried ones plus the events an in-process listener consumes.
   *  Absent → the context's own durable channels. */
  durable: ReadonlySet<string> = durableEventTypes(ctx),
  /** The workflow starts a send or a route reaches (`workflowStartFor`),
   *  each rendered as its record's `dispatch<Record>`. */
  starts: readonly WorkflowStart[] = [],
  /** The database a workflow's code runs on, on a deployable keeping state in
   *  several (`ownHandle`); absent with one. */
  databaseOf: (wf: WorkflowIR) => string | undefined = () => undefined,
  /** Workflows whose completion notice a ui listens to (\`workflowNotices\`):
   *  each handler that saves an instance announces its key. */
  noticed: ReadonlySet<string> = new Set(),
): string {
  if (ctx.workflows.length === 0)
    return buildProducerOutboxFile(ctx, tables, usingMikro, carriesOrigin, delivery, durable);
  // Build the body first; imports are derived from what the body actually
  // references (keeps the generated import line free of dead names per the
  // generated-code Biome gate). Aggregate / repository / VO / enum imports
  // are all conditional on appearing in the body text.
  // Import candidates are gathered from the facade body PLUS the reactor /
  // event-create handler bodies (which this file now also emits).  The final
  // import list is still the intersection with the emitted text below, so a
  // candidate that isn't actually referenced is dropped — keeping a
  // subscription-free project byte-identical.
  const usedVOs = [
    ...new Set([
      ...valueObjectPool(ctx).map((v) => v.name),
      ...relayRevivedValueObjects(durable, [ctx]),
    ]),
  ];
  const usedEnums = enumPool(ctx).map((e) => e.name);
  const valueObjectImport = [...usedVOs, ...usedEnums];

  const body: string[] = [];

  // Wire-schema declarations for every VO / enum a workflow param
  // references.  Without these, `zodFor(p.type)` below emits a bare
  // `MoneySchema` reference that's not in scope — esbuild bundles
  // the file anyway (it doesn't fail on undefined identifiers) but
  // module evaluation throws `ReferenceError: MoneySchema is not
  // defined` at runtime Boot.  Each per-aggregate routes file emits
  // its own copies independently; the bundle ends up with renamed
  // duplicates (`MoneySchema`, `MoneySchema2`) which is fine —
  // they're scoped per emitted file.
  const workflowVOs = collectUsedValueObjects(ctx);
  const workflowEnumsUsed = collectUsedEnums(ctx);
  for (const e of workflowEnumsUsed) {
    const values = e.values.map((v) => `"${v}"`).join(", ");
    body.push(`const ${e.name}Schema = z.enum([${values}]).openapi("${e.name}");`);
  }
  for (const vo of workflowVOs) {
    body.push(
      ...emitWireSchema(
        `const ${vo.name}Schema`,
        `${vo.name}`,
        voSchemaFields(vo),
        vo.invariants,
        new Set(voSchemaFields(vo).map((f) => f.name)),
        // Exact decimal refines: this file's decimal.js import is body-scanned.
        "exact",
      ),
    );
  }
  // Wire schemas for every declared record PAYLOAD a workflow param names —
  // the `create(c: FileClaim)` explicit-command form (`docs/workflow.md`,
  // `docs/payloads.md` §1).  A payload lowers to an `entity` TypeIR, whose
  // request-side zod arm is `z.unknown()`; without a real schema here the
  // request body carried NO contract and every downstream `c.<field>` read was
  // `TS18046: 'c' is of type 'unknown'` (#2864 D7/T2).  The component is named
  // `<Payload>Response` because that is the spelling .NET / java / python /
  // elixir already reference from their own request DTOs (their shared
  // wire-type mappers render an `entity` as `<Name>Response`), so all five
  // backends publish ONE component name for this shape.
  const workflowPayloads = requestPayloads(ctx);
  for (const pl of workflowPayloads) {
    body.push(
      ...emitWireSchema(
        `const ${pl.name}Response`,
        `${pl.name}Response`,
        pl.fields.map((f) => ({ name: f.name, base: zodFor(f.type), optional: f.optional })),
        [],
        new Set(pl.fields.map((f) => f.name)),
      ),
    );
  }
  const workflowUnions = requestUnions(ctx);
  for (const u of workflowUnions) body.push(recordSchemaDecl(u, ctx));
  if (
    workflowVOs.length +
      workflowEnumsUsed.length +
      workflowPayloads.length +
      workflowUnions.length >
    0
  ) {
    body.push("");
  }

  // Per-workflow request schema — only for workflows with an HTTP command
  // surface.  An event-triggered-only workflow is invoked by the dispatcher,
  // not POSTed, and its facade param is an event type (no wire/zod form), so
  // it gets neither a request schema nor a route.
  // Resolved ONCE per file: the request-component namespace is a per-document
  // property, so the collision set has to be decided over the whole context
  // rather than per call site.
  const reqNameFor = requestComponentNamer(ctx);
  const starting = ctx.workflows.flatMap(commandStarts);
  for (const { wf, beside } of starting) {
    // Collision-aware: an aggregate operation mints `<Op><Agg>Request` by the
    // other half of this contract, and `scheduleWorkOrder` spells the same
    // string as `schedule` on `WorkOrder`.  The shared minter owner-qualifies
    // both halves when — and only when — they genuinely collide (F-026).
    const reqName = reqNameFor({ kind: "workflow", workflow: wf.name, create: beside });
    body.push(`const ${reqName} = z.object({`);
    for (const p of workflowRequestParams(wf, ctx)) {
      body.push(`  ${p.name}: ${zodForWorkflowParam(p.type, ctx)},`);
    }
    body.push(`}).openapi("${reqName}");`);
  }
  // Per-workflow instance response DTOs (workflow-instance-visibility.md):
  // the persisted correlation-state row's wire shape + its list carrier.
  // Emitted for every correlation-bearing workflow (`instanceWireShape` set
  // by enrichment) — independent of whether the workflow has a command route.
  for (const wf of ctx.workflows) {
    if (!wf.instanceWireShape) continue;
    body.push(...emitInstanceResponseSchemas(wf));
  }
  // The OpenAPI split of each expected-failure create result (`T or E`): the
  // 200 body is the success arms, and each error arm publishes its problem
  // body — the components an operation route's union declares.
  {
    const seen = new Set<string>();
    const fieldZod = (f: UnionMemberField): string =>
      f.isId ? "z.string()" : zodForResponse(f.type, f.optional);
    for (const { wf } of starting) {
      const r = commandCreateResult(wf);
      if (r?.type.kind !== "union" || !commandCreateEntryResult(wf)) continue;
      const split = opUnionResponses(r.type.variants, ctx);
      if (!seen.has(split.successName)) {
        seen.add(split.successName);
        const members = unionMemberObjects(split.success, fieldZod, zodForResponseInner);
        body.push(
          `const ${split.successName} = ${discriminatedUnionZod(members)}.openapi("${split.successName}");`,
        );
      }
      for (const arm of split.errors) {
        if (seen.has(arm.problemName)) continue;
        seen.add(arm.problemName);
        const fields = arm.fields.map((f) => `${f.name}: ${fieldZod(f)}`).join(", ");
        body.push(
          `const ${arm.problemName} = ${T.ProblemDetails}.extend({ ${fields} }).openapi("${arm.problemName}");`,
        );
      }
    }
  }
  // RFC 7807 ProblemDetails (with §3.2 `errors[]` extension for validation
  // failures) lives in `http/problem-details.ts` — imported at the top of
  // this file.  Same Zod schema instance referenced in every router so
  // OpenAPI dedupes the component definition.
  body.push("");

  // Event-sourced workflows whose instance-LIST/byId read routes fold the
  // `<wf>_events` stream need the per-workflow fold machinery (fold / apply /
  // load / loadAll) + the shared stream (de)serialisers in scope.  When such a
  // workflow is ALSO subscribed, `emitSubscriptionHandlers` would emit them; to
  // avoid duplicate declarations we emit them once here (before the router) and
  // pass the done-set down so the subscription block skips them.  `helperDone`
  // tracks per-workflow fold-helper emission; serialisers are emitted once.
  const esInstanceWorkflows = ctx.workflows.filter((w) => w.eventSourced && !!w.instanceWireShape);
  const helperDone = new Set<string>();
  if (esInstanceWorkflows.length > 0) {
    body.push(...emitWorkflowStreamSerializers(ctx));
    body.push("");
    for (const wf of esInstanceWorkflows) {
      body.push(...emitWorkflowFoldHelpers(wf, ctx, { resolveStreamContext, usingMikro }));
      body.push("");
      helperDone.add(wf.name);
    }
  }
  // F58 — a command route that load-or-allocates its saga row needs the same
  // `load<Wf>` / `save<Wf>` helpers the reactor path uses.  Emitted here (and
  // recorded in `helperDone`) so a workflow that is BOTH command-routed and
  // subscribed declares them exactly once.  Unsubscribed, stateless and
  // event-sourced workflows add nothing (byte-identical).
  for (const { wf } of starting) {
    if (helperDone.has(wf.name)) continue;
    if (!commandCreateCorrelationParam(wf)) continue;
    body.push(...emitWorkflowStateHelpers(wf, ctx, usingMikro));
    body.push("");
    helperDone.add(wf.name);
  }

  // A context whose only workflows are event-sourced sagas (invoked via the
  // dispatcher, never an HTTP route) emits an empty `workflowsRoutes` router
  // when none expose instance reads.  Underscore the then-unused `db` /
  // `events` params so the generated-code lint stays clean; a context with any
  // route keeps them (and stays byte-identical).
  // Workflow `function` helpers — a workflow body is not a class, so each
  // helper is a module-scoped function namespaced by its workflow (workflows
  // share this file).  Pure over its params (the IR validator forbids `this`),
  // called from any of the workflow's handler bodies as `<wf><fn>(args)`.
  for (const wf of ctx.workflows) {
    const helpers = emitWorkflowFnHelpers(wf);
    if (helpers.length > 0) {
      body.push(...helpers);
      body.push("");
    }
  }

  // The instance readers — module scope, so the instance routes below and a
  // query handler's `W.instances()` / `W.instance(k)` read through one body.
  for (const wf of ctx.workflows) {
    if (!wf.instanceWireShape) continue;
    body.push(...emitInstanceReaders(wf, ctx, usingMikro, databaseOf(wf)), "");
  }

  // A derived workflow route is mounted only where the deployable serves it
  // (`servesDerivedRoute`): an api covers the context and no explicit route
  // owns the slot.
  const served = (wf: WorkflowIR, method: string, sub: string): boolean =>
    servesDerivedRoute(ctx, method, `${API_BASE_PATH}/workflows/${snake(wf.name)}${sub}`);
  const commandRouted = (wf: WorkflowIR): boolean =>
    emitsCommandRoute(wf) &&
    servesDerivedRoute(ctx, "post", `${API_BASE_PATH}${workflowRunPath(wf)}`);
  const instanceRoutes = (wf: WorkflowIR) => ({
    list: !!wf.instanceWireShape && served(wf, "get", "/instances"),
    byId: !!wf.instanceWireShape && served(wf, "get", "/instances/{id}"),
  });
  const hasHttpRoutes =
    starting.some((s) => commandRouted(s.wf)) ||
    ctx.workflows.some((w) => {
      const inst = instanceRoutes(w);
      return inst.list || inst.byId;
    });
  // Where `ownCopies` goes, once a route is known to read through it.
  const ownCopiesAt = body.length;
  // Each start a send or a route reaches: the create's body as its record's
  // `dispatch<Record>`, run on the caller's handle.
  for (const start of starts) {
    const sent = sentRecords.get(`${start.context}.${start.record}`);
    if (!sent) {
      throw new Error(`workflow start ${start.context}.${start.record} has no dispatch entry`);
    }
    body.push(
      ...emitWorkflowRoute(
        start.body,
        ctx,
        "",
        undefined,
        usingMikro,
        resolveIsolation,
        sentRecords,
        (agg) => resolveStreamContext?.(agg) ?? ctx.name,
        durable,
        {
          fn: sent.fn,
          recordTs: `{ ${sent.fields.map((f) => `${f.name}: ${renderTsType(f.type)}`).join("; ")} }`,
          ...(startTakesRecord(start) ? { whole: start.create.params[0]!.name } : {}),
          usesUser: sent.usesUser,
          answer: startAnswer(start),
        },
        databaseOf(start.body),
        sys,
        noticed.has(start.body.name),
      ),
      "",
    );
  }
  body.push(`export function workflowsRoutes(`);
  body.push(`  ${hasHttpRoutes ? "db" : "_db"}: ${wfDbType(usingMikro)},`);
  body.push(`  ${hasHttpRoutes ? "events" : "_events"}: ${TT.DomainEventDispatcher},`);
  body.push(`): ${T.OpenAPIHono} {`);
  // `newApp()` from `./problem-details` pre-wires the validation hook
  // that maps Zod parse failures to 422 ProblemDetails with `errors[]`.
  body.push(`  const app = newApp();`);
  body.push("");

  for (const { wf, beside } of starting) {
    if (!commandRouted(wf)) continue;
    const route = emitWorkflowRoute(
      wf,
      ctx,
      reqNameFor({ kind: "workflow", workflow: wf.name, create: beside }),
      opFragments,
      usingMikro,
      resolveIsolation,
      sentRecords,
      (agg) => resolveStreamContext?.(agg) ?? ctx.name,
      durable,
      undefined,
      databaseOf(wf),
      sys,
      noticed.has(wf.name),
      beside,
    ).map((l) => `  ${l}`);
    const database = databaseOf(wf);
    // On a deployable with several databases the route runs on its workflow's
    // own: its handle parameter shadows the router's, taken through
    // `onDatabase`.
    body.push(
      ...(database === undefined
        ? route
        : [`  ((db) => {`, ...route.map((l) => `  ${l}`), `  })(${ownHandle(database, "db")});`]),
    );
    body.push("");
  }

  if (body.some((l) => l.includes("ownCopies(new ")))
    body.splice(ownCopiesAt, 0, ...ownCopiesHelperLines(), "");

  // Read-only instance routes (workflow-instance-visibility.md): GET the
  // running instances + GET one by correlation id, over the saga-state table.
  // Driven off `instanceWireShape` independently of the command route — an
  // event-triggered-only saga still has instances to observe.
  for (const wf of ctx.workflows) {
    const routes = instanceRoutes(wf);
    if (!routes.list && !routes.byId) continue;
    body.push(
      ...emitInstanceRoutes(
        wf,
        workflowInstanceRouteStatuses(wf, ctx),
        routes,
        recordsInstances(wf, ctx),
      ).map((l) => `  ${l}`),
    );
    body.push("");
  }

  body.push(`  app.onError((err, c) => {`);
  body.push(`    const traceId = c.get("requestId") ?? "";`);
  // The TERMINAL half of the workflow narrative.  A command route logs
  // `workflow_started` at entry, and every success path logs
  // `workflow_completed` — but a run that threw logged NEITHER a terminal
  // event nor anything else structured: the failure fell through to a bare
  // `console.error(err)` on raw stderr, outside the pino/OTel pipeline every
  // other line in this file rides.  So a failed workflow was invisible in the
  // log stream except as an unexplained `workflow_started` with no partner,
  // and a started/completed dashboard leaked one row per failure forever.
  //
  // The workflow name comes off the context (`c.set("workflow", …)` at the
  // command route's entry — see `emitWorkflowRoute`) rather than being closed
  // over here, because ONE `onError` serves every command + instance-read
  // route in the file.  Absent on the instance reads, which are not workflow
  // runs and correctly emit nothing.
  body.push(`    const failedWorkflow = c.get("workflow");`);
  body.push(
    `    if (failedWorkflow !== undefined) {`,
    `      ${renderHonoLogCall("workflowFailed", "workflow: failedWorkflow, error: err instanceof Error ? err.message : String(err)")}`,
    `    }`,
  );
  // M-T5.20 — the workflow router's denial ladder resolves through the api's
  // `httpStatus` map, exactly like the aggregate router's. Defaults 422 / 403
  // (with the reason-phrase titles the literals used) ⇒ byte-identical.
  const wfDomainStatus = wireStatus("domain-floor", ctx.structuralErrorStatuses);
  const wfForbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  // ── the CONFLICT rungs (M-T6.28) ──────────────────────────────────────
  // A workflow step loads an aggregate, invokes an operation and `save`s it, so
  // this router raises exactly the conflicts the aggregate router does — and
  // could not express any of them: the `problem` signature was typed
  // `400 | 403 | 404 | 422 | 500`, and the file imported neither
  // `ConcurrencyError` nor `DisallowedError`.  A saga step that lost an
  // optimistic-lock race, or tripped a `unique (…)` index, therefore answered
  // `500 / "internal"` on `POST /api/workflows/<wf>` while the same conflict on
  // `/api/<agg>/…` answered 409.
  //
  // Presence-gated exactly as the aggregate router gates them, so a project with
  // neither a versioned/event-sourced aggregate nor a `unique` key emits a
  // byte-identical file.
  const wfNeedsConcurrency = aggregatesNeedConcurrency(ctx.aggregates);
  const wfHasUniqueKeys = aggregatesHaveUniqueKeys(ctx.aggregates);
  const wfDisallowedStatus = wireStatus("state-gate", ctx.structuralErrorStatuses);
  const wfUniquenessStatus = wireStatus("unique-conflict", ctx.structuralErrorStatuses);
  const wfConcurrencyStatus = wireStatus("version-conflict", ctx.structuralErrorStatuses);
  // A workflow step's `Repo.getById(...)` miss and an instance-by-id miss are
  // both the domain `NotFound` rung, so both follow the api's override.
  const wfNotFoundStatus = wireStatus("not-found", ctx.structuralErrorStatuses);
  const wfStatuses = new Set<number>([
    wireStatus("malformed-body"),
    wfForbiddenStatus,
    wfNotFoundStatus,
    wireStatus("field-invalid"),
    wfDomainStatus,
    wireStatus("internal"),
    wfDisallowedStatus,
  ]);
  if (wfHasUniqueKeys) wfStatuses.add(wfUniquenessStatus);
  if (wfNeedsConcurrency) wfStatuses.add(wfConcurrencyStatus);
  // A command create that sends to a deleting handler answers its
  // still-referenced refusal, as the handler's own route does.
  const wfReferenced = workflowsReachDelete([ctx]) ? referencedDeleteAnswer(ctx) : undefined;
  if (wfReferenced) wfStatuses.add(wfReferenced.status);
  // A port call or a mail that failed.
  const wfCallsUpstream = contextsCallUpstream([ctx]);
  if (wfCallsUpstream) wfStatuses.add(UPSTREAM_FAILED.status);
  const wfRateLimited = ctx.workflows.some((w) => w.creates.some((c) => c.rateLimit));
  if (wfRateLimited) wfStatuses.add(RATE_LIMITED_STATUS);
  const wfProblemUnion = [...wfStatuses].sort((a, b) => a - b).join(" | ");
  // RFC 7807 responder — application/problem+json + x-request-id header.
  body.push(
    `    const problem = (status: ${wfProblemUnion}, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params) }), status, { "content-type": "application/problem+json", "x-request-id": traceId });`,
  );
  body.push(
    // Ruling D4 (#20): the gate's source text goes to the `forbidden` log line;
    // the body carries `err.detail` (the constant `Forbidden`, never the gate source).
    `    if (err instanceof ${T.ForbiddenError}) { ${renderHonoLogCall("forbidden", `message: err.message, status: ${wfForbiddenStatus}`)} return problem(${wfForbiddenStatus}, ${JSON.stringify(wireTitle("forbidden", ctx.structuralErrorStatuses))}, err.detail, ${JSON.stringify(wireCode("forbidden"))}); }`,
  );
  body.push(
    // The state-gate rung, ordered before `DomainError` as in the aggregate
    // router.  Reachability: the `when` gate is emitted at the DOMAIN-METHOD
    // entry (`_expr`-rendered in `typescript/emit/aggregate.ts`) as well as at
    // the route, so an operation invoked from a workflow step DOES evaluate it
    // and this arm answers that refusal — plus any `DisallowedError` raised
    // from user-authored code.  (Before M-T6.38 the gate was route-only and a
    // workflow-step write landed unrefused; this arm was then unreachable from
    // generated code.)
    `    if (err instanceof ${T.DisallowedError}) return problem(${wfDisallowedStatus}, ${JSON.stringify(wireTitle("state-gate"))}, err.message, ${JSON.stringify(wireCode("state-gate"))});`,
  );
  body.push(
    `    if (err instanceof ${T.DomainError}) return ${domainFloorAnswer(nodeHasDomainFloorAnswer(ctx), wfDomainStatus, wireTitle("domain-floor", ctx.structuralErrorStatuses), `problem(${wfDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, err.message, err.problemCode)`)};`,
  );
  body.push(
    `    if (err instanceof ${T.AggregateNotFoundError}) return problem(${wfNotFoundStatus}, ${JSON.stringify(wireTitle("not-found", ctx.structuralErrorStatuses))}, err.message, ${JSON.stringify(wireCode("not-found"))});`,
  );
  // PG foreign_key_violation — a write named a reference that does not resolve
  // (a missing row, or one outside the row's tenant: ref-admission).  Answered
  // as the aggregate router answers it: the domain floor, dangling-reference.
  if (writesCanTripDanglingReference(ctx.aggregates)) {
    body.push(
      `    if (err && typeof err === "object" && (((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === ${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)})) return problem(${wfDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, ${JSON.stringify(wireFixedDetail("dangling-reference"))}, ${JSON.stringify(wireCode("dangling-reference"))});`,
    );
  }
  if (wfHasUniqueKeys) {
    body.push(
      // PG unique_violation — SQLSTATE read off `err` AND `err.cause` (drizzle
      // v5 wraps the driver error), same as the aggregate router.
      `    if (err && typeof err === "object" && (((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "23505")) return problem(${wfUniquenessStatus}, ${JSON.stringify(wireTitle("unique-conflict"))}, ${JSON.stringify(wireFixedDetail("unique-conflict"))}, ${JSON.stringify(wireCode("unique-conflict"))});`,
    );
  }
  if (wfReferenced) body.push(...referencedDeleteArmLines(wfReferenced));
  if (wfRateLimited) body.push(...rateLimitArmLines(""));
  if (wfNeedsConcurrency) {
    body.push(
      `    if (err instanceof ${T.ConcurrencyError}) return problem(${wfConcurrencyStatus}, ${JSON.stringify(wireTitle("version-conflict"))}, err.message, ${JSON.stringify(wireCode("version-conflict"))});`,
    );
  }
  body.push(...savePreconditionArmLines([ctx]));
  if (wfCallsUpstream) {
    body.push(
      `    if (err instanceof ${T.UpstreamFailed}) return problem(${UPSTREAM_FAILED.status}, ${JSON.stringify(UPSTREAM_FAILED.title)}, ${JSON.stringify(UPSTREAM_FAILED.detail)}, ${JSON.stringify(UPSTREAM_FAILED.code)});`,
    );
  }
  body.push(
    // RS-28 — sanitized; the inner exception reaches the log, not the wire.
    // The aggregate router logs this arm through the catalog
    // (`extern_handler_threw`); this one used to `console.error` the whole
    // exception object to raw stderr instead — same fault class, two different
    // log surfaces on the same backend.
    `    if (err instanceof ${T.ExternHandlerError}) { ${renderHonoLogCall("externHandlerThrew", "aggregate: err.aggName, op: err.opName, error: err.message")} return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId }); }`,
  );
  body.push(
    // FRAMEWORK fault, not a domain one — hono raises `HTTPException` for the
    // faults it detects itself (a malformed JSON body is the common one, at
    // 400).  Without this arm it falls past every domain check into the
    // generic 500 below, reporting a CLIENT fault as a server fault.
    `    if (err instanceof ${T.HTTPException}) { ${renderHonoLogCall("clientError", "error: err.message, status: err.status")} return c.body(frameworkProblemBody(err.status, err.message, c.req.path), err.status, { "content-type": "application/problem+json", "x-request-id": traceId }); }`,
  );
  // The unhandled tail — the same catalog event, at the same level, as the
  // aggregate router's (`internal_error`), so both routers' 500s land in one
  // stream with one schema rather than one structured line and one raw dump.
  body.push(
    `    ${renderHonoLogCall("internalError", `error: err instanceof Error ? err.message : String(err), status: ${wireStatus("internal")}`)}`,
  );
  body.push(
    `    return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
  );
  body.push(`  });`);
  body.push("");
  body.push(`  return app;`);
  body.push(`}`);

  // In-process event dispatch (channels.md): for every channel-routed
  // `on(e: Event)` reactor / event-triggered `create(e: Event) by` starter
  // (`ctx.eventSubscriptions`, the enrich join), emit a handler function plus
  // a `createInProcessDispatcher(db)` factory that routes each emitted
  // `DomainEvent` to its subscribers.  Absent any subscription this block is
  // skipped entirely, so a channel-less project's `http/workflows.ts` stays
  // byte-identical (and `createApp` keeps the Noop dispatcher).
  if (ctx.eventSubscriptions.length > 0) {
    body.push("");
    body.push(
      ...emitSubscriptionHandlers(
        ctx,
        tables,
        helperDone,
        esInstanceWorkflows.length > 0,
        opFragments,
        resolveStreamContext,
        usingMikro,
        carriesOrigin,
        receivesDurable,
        sys,
        sentRecords,
        delivery,
        durable,
        databaseOf,
        noticed,
      ),
    );
  } else if (durable.size > 0) {
    // PRODUCER-ONLY, but this context HAS a workflow — so the early return to
    // `buildProducerOutboxFile` above did not fire, and the branch that would
    // have emitted the machinery (`emitSubscriptionHandlers`) is skipped
    // because there is no reactor.  Neither path ran, while `index.ts` and
    // `http/index.ts` import and call all three factories unconditionally:
    // both key off "this context has durable events", not "it has a reactor"
    // (`emit.ts` ~L1794, `routes.ts` ~L255).  Emitter condition ≠ reference
    // condition, so `tsc` failed with TS2304 + three TS2305 on a model that
    // validated `0 error(s)` — the ordinary "this service publishes, that one
    // consumes" saga, which is uncompilable the moment the producer also owns
    // one workflow.
    //
    // Same two emissions `buildProducerOutboxFile` makes for the workflow-LESS
    // shape, in the same order: an empty in-process fan-out plus the outbox.
    // The file's imports are derived from the body text below, so they pick
    // these up without a second hard-coded import list.
    body.push("");
    body.push(...emitDispatcherFactory(new Map(), usingMikro));
    body.push("");
    body.push(
      ...emitOutboxMachinery(tables, durable, usingMikro, carriesOrigin, delivery, [ctx], sys),
    );
  }
  // A body that sends to another database runs each such send through
  // `sendOnDatabase`.
  if (body.some((l) => /(?<!\.)\bsendOnDatabase\(/.test(l)))
    body.push("", ...sendOnDatabaseLines(tables), "");
  // Now derive imports from what the body actually references.
  const rawBodyStr = body.join("\n");
  // Strip string contents before scanning so symbols mentioned only in
  // string literals (e.g. .openapi("Name")) don't count as references.
  const stripLiterals = (src: string): string => blankTsLiterals(src);
  const bodyStr = stripLiterals(rawBodyStr);
  const hasRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(bodyStr);
  // The names a model type can also take are referenced through their symbols
  // (`ts-symbols.ts`): an import scan reads them off the spelled text.
  const symbolStr = stripLiterals(spellMarkers(rawBodyStr));
  const hasSymbolRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(symbolStr);
  const errorClasses = [
    "DomainError",
    "AggregateNotFoundError",
    "DisallowedError",
    "ForbiddenError",
    "ExternHandlerError",
    "ConcurrencyError",
    "SavePreconditionError",
    "ReferencedInUseError",
  ].filter(hasSymbolRef);
  const usesEvents = /\bEvents\.\w/.test(bodyStr);
  const usesSchema = /\bschema\.\w/.test(bodyStr) || hasSymbolRef("NodePgDatabase");
  const usesDb = hasSymbolRef("NodePgDatabase");
  const usesDispatcher = hasSymbolRef("DomainEventDispatcher");
  // Candidate aggregate / repository imports: EVERY aggregate in the
  // (possibly multi-context) merged deployable, filtered to what the body
  // actually references.  `aggsTouched` only captures factory-let /
  // repo-let statements, so a retrieval-driven repo from another hosted
  // context (`new StockItemRepository(...)` for a `runItemsToRecount`
  // spec) was never imported — `tsc` then fails with "Cannot find name
  // 'StockItemRepository'".  Scanning the full aggregate set keeps the
  // import line correct across context boundaries; the body-text filter
  // still drops anything not referenced so the file stays dead-import-free.
  const allAggNames = ctx.aggregates.map((a) => a.name);
  const aggsReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}\\(|\\b${n}\\.\\w|\\binstanceof\\s+${n}\\b`).test(bodyStr),
  );
  const reposReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}Repository\\(`).test(bodyStr),
  );
  const voEnumReferenced = valueObjectImport.filter(hasRef);

  const imports: string[] = [];
  imports.push("// Auto-generated.  Do not edit by hand.");
  // `OpenAPIHono` (the router return type) and `newApp` (the validation-hooked
  // factory) are always referenced; `createRoute` / `z` / `ProblemDetails` only
  // when the router actually emits HTTP routes (an event-sourced-only context
  // emits none).  Conditional on body reference so a routed context stays
  // byte-identical while an ES-only one drops the now-unused names.
  const honoNamed = [
    "OpenAPIHono",
    /(?<!\.)\bcreateRoute\(/.test(bodyStr) ? "createRoute" : null,
    /(?<!\.)\bz\./.test(bodyStr) ? "z" : null,
  ].filter((n): n is string => n !== null);
  imports.push(`import { ${honoNamed.join(", ")} } from "@hono/zod-openapi";`);
  const problemNamed = [
    /\bframeworkProblemBody\b/.test(bodyStr) ? "frameworkProblemBody" : null,
    /(?<!\.)\bProblemDetails\b/.test(symbolStr) ? "ProblemDetails" : null,
    /\bUuidString\b/.test(symbolStr) ? "UuidString" : null,
    "newApp",
    /\bproblemParams\(/.test(bodyStr) ? "problemParams" : null,
    /\brequireJsonContentType\(/.test(bodyStr) ? "requireJsonContentType" : null,
    /\bdomainFloorProblem\(/.test(bodyStr) ? "domainFloorProblem" : null,
  ].filter((n): n is string => n !== null);
  imports.push(`import { ${problemNamed.join(", ")} } from "${NODE_MODULES.problemDetails}";`);
  if (hasSymbolRef("HTTPException"))
    imports.push(`import { HTTPException } from "hono/http-exception";`);
  // A `money` field inside a workflow param's VO / payload wire schema renders
  // as the shared `moneySchema` (the string-encoded decimal every backend
  // publishes).  It lives in `lib/schemas` and every per-aggregate routes file
  // imports it; this file never did, so the schema referenced a free name.
  // Body-scan-gated like every other import here, so a workflow file without a
  // money-carrying param stays byte-identical.
  if (/(?<!\.)\bmoneySchema\b/.test(bodyStr))
    imports.push(`import { moneySchema } from "${NODE_MODULES.libSchemas}";`);
  imports.push(tsImportSlot(barrel("ids")));
  if (errorClasses.length > 0) {
    imports.push(`import { ${errorClasses.join(", ")} } from "${NODE_MODULES.errors}";`);
  }
  if (usesDispatcher)
    imports.push(
      /(?<!\.)\bdeferredDispatcher\(/.test(bodyStr)
        ? `import { deferredDispatcher, type DomainEventDispatcher } from "${barrel("events")}";`
        : `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    );
  if (usesEvents) imports.push(`import type * as Events from "${barrel("events")}";`);
  imports.push(tsImportSlot(NODE_MODULES.realtime));
  // An event-sourced workflow's folded state may carry a money field, whose
  // typed default (`new Decimal(0)`) and arithmetic need decimal.js.
  if (refsTsSymbol(bodyStr, "Decimal")) imports.push(`import Decimal from "decimal.js";`);
  if (usesDb) imports.push(`import type { NodePgDatabase } from "drizzle-orm/node-postgres";`);
  // MikroORM store branch (usingMikro): the workflow correlation store runs on
  // the EntityManager over the generated Row entities (db/entities.ts) instead
  // of Drizzle.  Both imports are body-scan-gated so a drizzle build never sees
  // them (byte-identical) and a mikro build with no state store drops them.
  const mikroNames = [/(?<!\.)\bLockMode\./.test(bodyStr) ? "LockMode" : ""].filter(
    (n) => n !== "",
  );
  if (mikroNames.length > 0)
    imports.push(`import { ${mikroNames.join(", ")} } from "@mikro-orm/postgresql";`);
  const workflowRowsReferenced = ctx.workflows
    .filter(hasStateRow)
    .map(mikroWorkflowRowClass)
    .filter((n) => new RegExp(`\\b${n}\\b`).test(bodyStr));
  // An event-sourced workflow's fold helpers read/append the shared
  // `<Ctx>EventRow` stream entity of its OWNING context under the mikro branch
  // (the fold helpers name it the same way) — same body-scan gate, so a
  // drizzle build never sees it.
  const eventRowsReferenced = ctx.workflows
    .map((w) => eventRowClassOf(resolveStreamContext?.(w.name) ?? ctx.name))
    .filter((n, i, a) => a.indexOf(n) === i)
    .filter((n) => new RegExp(`\\b${n}\\b`).test(bodyStr));
  // The mikro outbox tier's capture + drain read/write the `_outbox` Row
  // entity (M-T6.23); same body-scan gate.
  const outboxRowReferenced = new RegExp(`\\b${MIKRO_OUTBOX_ROW_CLASS}\\b`).test(bodyStr)
    ? [MIKRO_OUTBOX_ROW_CLASS]
    : [];
  // The provenance flush's row entity lookup under MikroORM.
  const provenanceRowReferenced = new RegExp(`\\b${HISTORY_ROWS_OF.provenance}\\b`).test(bodyStr)
    ? [HISTORY_ROWS_OF.provenance]
    : [];
  const entityImports = [
    ...workflowRowsReferenced,
    ...eventRowsReferenced,
    ...outboxRowReferenced,
    ...provenanceRowReferenced,
  ];
  if (entityImports.length > 0)
    imports.push(`import { ${entityImports.join(", ")} } from "${barrel("entities")}";`);
  // The persisted-workflow load helper filters by the correlation column.
  const drizzleOps = ["and", "asc", "eq", "isNull", "lt"].filter((op) =>
    new RegExp(`(?<!\\.)\\b${op}\\(`).test(bodyStr),
  );
  // The inbox claim is a raw `sql` template; the delivery relay's pick is `sql.raw`.
  if (/(?<!\.)\bsql(`|\.raw\()/.test(bodyStr)) drizzleOps.push("sql");
  if (drizzleOps.length > 0)
    imports.push(`import { ${drizzleOps.join(", ")} } from "drizzle-orm";`);
  // The outbox relay logs event_dead_lettered on the module-scope logger.
  if (/\bbaseLogger\./.test(bodyStr))
    imports.push(`import { baseLogger } from "${obsModule("log")}";`);
  // ALS accessors used by the reactor drop+log path (`requestLog`), the
  // workflow provenance flush (`requestContext`), and the per-workflow child
  // frame that gives those rows their call-structure scope (`runInChildContext`).
  const alsImports = [
    /(?<!\.)\brequestContext\(/.test(bodyStr) ? "requestContext" : null,
    /(?<!\.)\brequestLog\(/.test(bodyStr) ? "requestLog" : null,
    /(?<!\.)\brunInChildContext\(/.test(bodyStr) ? "runInChildContext" : null,
  ].filter((x): x is string => x !== null);
  if (alsImports.length > 0)
    imports.push(`import { ${alsImports.join(", ")} } from "${obsModule("als")}";`);
  // A reactor that reads the principal binds the system principal (ruling D1).
  const authImports = [
    /(?<!\.)\bcurrentEventOrigin\(/.test(bodyStr) ? "currentEventOrigin" : null,
    /\bEventOrigin\b/.test(bodyStr) ? "type EventOrigin" : null,
    /(?<!\.)\brunAsEventOrigin\(/.test(bodyStr) ? "runAsEventOrigin" : null,
    /(?<!\.)\bsystemPrincipal\(/.test(bodyStr) ? "systemPrincipal" : null,
  ].filter((x): x is string => x !== null);
  if (authImports.length > 0)
    imports.push(`import { ${authImports.join(", ")} } from "${authModule("middleware")}";`);
  // The provenance flush stamps a fresh per-row trace id.
  if (/(?<!\.)\brandomUUID\(/.test(bodyStr))
    imports.push(`import { randomUUID } from "node:crypto";`);
  // `schema` is used as a runtime value (`db.select().from(schema.x)`) only by
  // the persisted-workflow helpers; otherwise it's `typeof schema` (a type).
  // `import * as schema` still satisfies `typeof schema`, so the value form is
  // a superset — but stick to `import type` when there are no value uses to
  // keep subscription-free files byte-identical.
  if (usesSchema) {
    const schemaAsValue = /(?:db|tx)\.(?:select|insert|update)\(/.test(bodyStr);
    imports.push(
      schemaAsValue
        ? `import * as schema from "${barrel("schema")}";`
        : `import type * as schema from "${barrel("schema")}";`,
    );
  }
  for (const aggName of aggsReferenced) {
    imports.push(`import { ${aggName} } from "${aggregateModule(aggName)}";`);
  }
  for (const aggName of reposReferenced) {
    imports.push(`import { ${aggName}Repository } from "${repositoryModule(aggName)}";`);
  }
  if (voEnumReferenced.length > 0) {
    imports.push(`import { ${voEnumReferenced.join(", ")} } from "${barrel("value-objects")}";`);
  }
  // Domain-service namespaces a workflow body calls (`Registration.…`,
  // `Pricing.…`) — imported from the generated `domain/services.ts`.  Filtered
  // to those actually referenced in the body text (a pure-service call already
  // rendered as `Service.op(…)` will match; a reading-service call renders
  // `(await Service.op(handle, …))` which also matches).
  const servicesReferenced = ctx.domainServices
    .map((s) => s.name)
    .filter((n) => new RegExp(`\\b${n}\\.\\w`).test(bodyStr));
  if (servicesReferenced.length > 0) {
    imports.push(
      `import { ${servicesReferenced.sort().join(", ")} } from "${barrel("services")}";`,
    );
  }
  // Resource-op verb helpers: `<resource>$<verb>` exported by
  // the client module at `../resources/<sourceType>`.  Group the
  // imports by sourceType module; one named import per (resource, verb)
  // pair the body uses.
  const helperByModule = new Map<string, Set<string>>();
  for (const wf of ctx.workflows) {
    for (const op of resourceCalls(workflowBodyStmts(wf)).resourceOps) {
      const sourceType = resourceSourceTypes.get(op.resourceName);
      if (!sourceType) continue;
      const mod = resourceModule(sourceType);
      const set = helperByModule.get(mod) ?? new Set<string>();
      set.add(`${op.resourceName}$${op.verb}`);
      helperByModule.set(mod, set);
    }
  }
  for (const [mod, helpers] of helperByModule) {
    imports.push(`import { ${[...helpers].sort().join(", ")} } from "${mod}";`);
  }
  // Typed in-system api helpers: `<resource>$<operationId>` from the single
  // generated client module.
  const apiHelpers = new Set<string>();
  for (const wf of ctx.workflows) {
    for (const op of resourceCalls(workflowBodyStmts(wf)).remoteApiOps) {
      apiHelpers.add(`${op.resourceName}$${op.operationId}`);
    }
  }
  // A create body that calls another deployable keys its calls
  // (`src/ir/plan/effect-key.ts`).
  if (
    ctx.workflows.some((wf) => apiCallSteps(createBodyStmts(wf)).length > 0) ||
    body.some((l) => l.includes("beginEffectKeys("))
  )
    apiHelpers.add("beginEffectKeys");
  if (apiHelpers.size > 0) {
    imports.push(
      `import { ${[...apiHelpers].sort().join(", ")} } from "${resourceModule("api-clients")}";`,
    );
  }

  // The raw-row canonical-instant helper the instance-read routes call — module
  // level, and only when a route actually references it (an unused function is an
  // error under the generated-project Biome config, like every import above).
  const instantHelper = hasRef(RAW_INSTANT_FN) ? [...renderRawInstantHelper(), ""] : [];
  return [...imports, "", ...instantHelper, ...body].join("\n") + "\n";
}

/** Every statement list a workflow renders into this file: each `create`
 *  (command- AND event-triggered — `wf.statements` is only a facade over the
 *  primary) and each `on(e)` reactor. */
/** The statements of a workflow's command bodies. */
function createBodyStmts(wf: WorkflowIR): WorkflowStmtIR[] {
  const creates = wf.creates ?? [];
  return creates.length > 0 ? creates.flatMap((c) => c.statements) : wf.statements;
}

function workflowBodyStmts(wf: WorkflowIR): WorkflowStmtIR[] {
  const creates = wf.creates ?? [];
  return [
    ...(creates.length > 0 ? creates.flatMap((c) => c.statements) : wf.statements),
    ...(wf.subscriptions ?? []).flatMap((o) => o.statements),
  ];
}

/** True when `aggName` has an operation with a provenance write-site, so its
 *  instances carry `drainLineage()`; every flush gates on this. */
function aggHasProvSite(ctx: BoundedContextIR, aggName: string): boolean {
  const agg = ctx.aggregates.find((a) => a.name === aggName);
  return !!agg && agg.operations.some((o) => opHasProvSite(o));
}

/** True when a body saves a provenanced aggregate INSIDE a block — a `for-each`
 *  iteration, an `if let` branch or a `match` arm.  Those saves flush their
 *  lineage where the binding is in scope, so the body needs the child frame
 *  the flushed rows record their scope from. */
function hasNestedProvSave(ctx: BoundedContextIR, stmts: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const top of stmts) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (!found && nestedSaves(s).some((sv) => aggHasProvSite(ctx, sv.aggName))) found = true;
    });
  }
  return found;
}

/** Drain each provenanced aggregate's accumulated lineage into
 *  `provenance_records`, stamping the carrier ids.  Shared by the workflow
 *  command route and the event reactor — both invoke ops inline, so the
 *  per-operation route's flush would otherwise be missed and the writes lost.
 *  The caller wraps this in a child frame (`runInChildContext`) so each row
 *  records its call-structure scope.  Empty when no saved aggregate has a
 *  provenance write-site (gated identically to the aggregate's `drainLineage`). */
/** The context whose history table an aggregate's rows go to.  This file
 *  pools every hosted context's workflows, so the owning context is resolved
 *  by aggregate name (`buildWorkflowsFile`'s `resolveStreamContext`). */
type HistoryContextOf = (aggregate: string) => string;

function renderProvFlush(
  provSaves: readonly { name: string; aggName: string }[],
  indent: string,
  dbHandle: string,
  /** `persistence: mikroorm`: the EntityManager inserts the Row entity. */
  usingMikro: boolean,
  historyContextOf: HistoryContextOf,
): string[] {
  if (provSaves.length === 0) return [];
  const ls: string[] = [`${indent}const reqCtx = requestContext();`];
  for (const save of provSaves) {
    ls.push(`${indent}for (const __entry of ${save.name}.drainLineage()) {`);
    ls.push(
      usingMikro
        ? `${indent}  await ${dbHandle}.insert(${historyRowOf("provenance", historyContextOf(save.aggName), save.aggName)}, {`
        : `${indent}  await ${dbHandle}.insert(${historyTableOf("provenance", historyContextOf(save.aggName), save.aggName, "schema")}).values({`,
    );
    ls.push(`${indent}    traceId: randomUUID(),`);
    ls.push(`${indent}    snapshotId: __entry.snapshotId,`);
    ls.push(`${indent}    targetType: __entry.target.type,`);
    ls.push(`${indent}    field: __entry.target.field,`);
    ls.push(`${indent}    inputs: __entry.inputs,`);
    ls.push(`${indent}    computedValue: __entry.computedValue,`);
    ls.push(`${indent}    at: new Date(),`);
    ls.push(`${indent}    correlationId: reqCtx?.correlationId ?? null,`);
    ls.push(`${indent}    scopeId: reqCtx?.scopeId ?? null,`);
    ls.push(`${indent}    actorId: reqCtx?.actorId ?? null,`);
    ls.push(`${indent}    parentId: reqCtx?.parentId ?? null,`);
    ls.push(`${indent}  });`);
    ls.push(`${indent}}`);
  }
  return ls;
}

// Emit a workflow's `function` helpers as module-scoped, workflow-namespaced
// functions.  Pure over params (the IR validators reject `this` + impurity), so
// a plain `renderTsExpr` / `renderTsStatements` with the default `this`-context
// renders the body safely.  Both the expression form and the pure block form
// (domain-services.md rev. 4) are supported — same shape the aggregate emitter uses.
function emitWorkflowFnHelpers(wf: WorkflowIR): string[] {
  const out: string[] = [];
  for (const fn of wf.functions ?? []) {
    const params = fn.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderTsType(p.type)}`)
      .join(", ");
    const name = workflowFnCamel(wf.name, fn.name);
    const head = `function ${name}(${params}): ${renderTsType(fn.returnType)}`;
    if ("expr" in fn.body) {
      out.push(`${head} { return ${renderTsExpr(fn.body.expr)}; }`);
    } else {
      out.push(`${head} {`, renderTsStatements(fn.body.stmts), `}`);
    }
  }
  return out;
}

/** Whether the count of the workflow's command create reads the caller. */
function limitReadsUser(wf: WorkflowIR): boolean {
  return exprUsesCurrentUser(facadeCreate(wf)?.rateLimit?.key);
}

export interface CountedEntry {
  readonly lines: string[];
  /** How many of the body's leading statements `lines` runs, which the body
   *  then leaves out. */
  readonly gates: number;
  /** Whether `lines` also runs the request-only gates of the operations the
   *  body calls, which its loads then leave out (`gatesTakenAhead`). */
  readonly counts: boolean;
}

/** The header gates of a counted entry and then its count, both ahead of the
 *  body's transaction: a caller the gates refuse uses no quota, and a body
 *  that fails keeps its count.  Nothing for an entry with no limit. */
export function countedEntryLines(
  h: {
    readonly statements: WorkflowStmtIR[];
    readonly params: readonly { name: string }[];
    readonly limits: readonly RateLimitIR[];
  },
  ctx: BoundedContextIR,
  env: {
    readonly paramExprs: Map<string, string>;
    readonly door: "request" | "start";
    readonly entry?: BodyEntry;
    readonly crossOrg: ReadonlySet<WorkflowStmtIR>;
    readonly principal: boolean;
    readonly inDispatch: boolean;
  },
): CountedEntry {
  if (h.limits.length === 0) return { lines: [], gates: 0, counts: false };
  const gates = gatesAheadOfCount(h.statements);
  const handleOf = repoHandles([gates], h.params);
  const repos = mergeHandlerReadRepoRepos(
    collectReposForWorkflow({ statements: gates, savesAtExit: [] }),
    gates,
    [],
    ctx,
  );
  const pad = repos.length > 0 ? "      " : "    ";
  const plan = bodyGatePlan(h.statements, ctx, env.door, env.entry);
  const target = honoWorkflowStmtTarget(
    ctx,
    plan,
    env.paramExprs,
    byIdLoadScope({ statements: gates, savesAtExit: [] }, ctx),
    "db",
    "this",
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    env.principal,
    env.crossOrg,
    handleOf,
  );
  const rendered = [
    ...renderWorkflowStmtChunks(gates, target, pad).flat(),
    ...h.statements
      .flatMap((s) => [...plan.beforeLoad(s)])
      .map((g) => target.hoistedGateLine(g, pad)),
  ];
  const own = repos.map(
    (r) => `${pad}const ${handleOf(r.repoName)} = new ${r.aggName}Repository(db, events);`,
  );
  return {
    gates: gates.length,
    counts: true,
    lines: [
      ...(own.length > 0 ? ["    {", ...own, ...rendered, "    }"] : rendered),
      ...h.limits.map((l) => takeLine(l, ctx, env.paramExprs, "    ", env.inDispatch)),
    ],
  };
}

/** The count of a `rateLimited` clause.  A `dispatch<Record>` counts only when
 *  the route calls it (`__entry`): a body that sends the record is itself the
 *  entry of its request. */
export function takeLine(
  limit: RateLimitIR,
  ctx: BoundedContextIR,
  paramExprs: Map<string, string>,
  pad: string,
  inDispatch = false,
): string {
  const open = ref(tsNamed(NODE_MODULES.rateLimitStore, "openRateLimits"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  const key = renderExprWithParams(limit.key, paramExprs, "this", readScopeOf(ctx));
  return `${pad}${inDispatch ? "if (__entry) " : ""}await ${open}(db, ${scope}("rate limits")).take(${JSON.stringify(limit.bucket)}, String(${key}), ${limit.max}, ${limit.windowMs});`;
}

function emitWorkflowRoute(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  /** The published request-component name — resolved over the WHOLE context by
   *  `buildWorkflowsFile`, because a collision is a per-document property (F-026). */
  reqName: string,
  /** Source-map (workflow-body statement regions) — when passed,
   *  pushes ONE `OpFragment` covering this route's workflow-body chunk list.
   *  `http/workflows.ts` is a POOLED file (every workflow + reactor shares
   *  it), so it never gets a whole-file region — only these fragment-only
   *  statement regions (mirroring the Elixir pooled-file precedent: pooled
   *  files stay unmapped at the whole-file grain, but a fragment anchors by
   *  exact text regardless of what else shares the file). */
  opFragments?: OpFragment[],
  /** `persistence: mikroorm` — the saga row this route load-or-allocates is
   *  the Row ENTITY class (F58). */
  usingMikro = false,
  resolveIsolation: (wf: WorkflowIR) => IsolationLevel | undefined = (wf) =>
    bodyIsolation({ kind: "workflow", wf }).level,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  historyContextOf: HistoryContextOf = () => ctx.name,
  durable?: ReadonlySet<string>,
  /** Render the body as the `dispatch<Record>` function a record whose one
   *  catcher is this create starts the workflow through, not as the route. */
  dispatch?: StartDispatch,
  /** The workflow's database, on a deployable with several: a dispatch takes
   *  its handle through `onDatabase` at entry. */
  database?: string,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  tenancy?: Pick<SystemIR, "tenancy">,
  /** A ui listens to this workflow's completion notice. */
  announced = false,
  /** A named create routed beside the workflow's own start (`commandStarts`). */
  beside?: string,
): string[] {
  // The body's emits that raise their event across tenants (`crossOrgEmits`).
  const routeCrossOrg = tenancy ? crossOrgEmits(tenancy, wf.statements) : NO_CROSS_ORG;
  const out: string[] = [];
  if (dispatch) {
    out.push(
      `export async function ${dispatch.fn}(${database === undefined ? "db" : "__given"}: ${wfDbType(usingMikro)}, events: ${TT.DomainEventDispatcher}, __record: ${dispatch.recordTs}${dispatch.usesUser ? `, __currentUser?: import("${authModule("user-types")}").User` : ""}${facadeCreate(wf)?.rateLimit ? ", __entry = false" : ""}): Promise<unknown> {`,
    );
    if (database !== undefined) out.push(`  const db = ${ownHandle(database, "__given")};`);
  }
  // `create(…): T { … return <expr> }` — the route answers 200 with the value
  // (the commandHandler twin); no declared result keeps the 204, byte-identical.
  const result = commandCreateResult(wf);
  // An expected-failure result (`T or E`): 200 declares the success arms and
  // each error arm's status its problem body, as on an operation route.
  const er = commandCreateEntryResult(wf);
  const split =
    er && result?.type.kind === "union" ? opUnionResponses(result.type.variants, ctx) : null;
  if (!dispatch) {
    out.push(`app.openapi(`);
    out.push(`  createRoute({`);
    out.push(`    method: "post",`);
    out.push(`    path: "${workflowRunPath(wf).slice("/workflows".length)}",`);
    out.push(`    tags: ["workflows"],`);
    out.push(`    operationId: "${camelId(opWorkflow(wf.name, beside))}",`);
    out.push(
      ...commandMiddlewareLines(
        ctx,
        { kind: "workflowStart", owner: { workflow: wf.name } },
        "    ",
        resolveIsolation(wf),
      ),
    );
    out.push(`    request: {`);
    // RS-39 — a workflow started with no input has an optional body.
    out.push(
      `      body: { content: { "application/json": { schema: ${reqName} } }${commandBodyOptional(workflowRequestParams(wf, ctx)) ? ", required: false" : ""} },`,
    );
    out.push(`    },`);
    out.push(`    responses: {`);
    if (result && split) {
      out.push(
        `      200: { description: "OK", content: { "application/json": { schema: ${split.successName} } } },`,
      );
      for (const s of split.errorStatuses) {
        out.push(
          `      ${s.status}: { description: ${JSON.stringify(reasonPhrase(s.status))}, content: { "application/problem+json": { schema: z.union([${T.ProblemDetails}, ${s.arms.map((a) => a.problemName).join(", ")}]) } } },`,
        );
      }
    } else if (result && commandCreateReturnsSelf(wf)) {
      out.push(
        `      200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceResponse(wf.name)} } } },`,
      );
    } else if (result) {
      out.push(
        `      200: { description: "OK", content: { "application/json": { schema: ${zodForResponse(result.type, false)} } } },`,
      );
    } else {
      out.push(`      204: { description: "No content" },`);
    }
    // The declared non-2xx set is the plan's (`workflowRouteErrorStatuses`); a
    // status an error arm answers is declared once, above, with the arm's
    // problem body.  Only the line idiom is Hono's.
    const armStatuses = new Set(split?.errorStatuses.map((s) => s.status) ?? []);
    for (const s of workflowRouteErrorStatuses(wf, ctx)) {
      if (armStatuses.has(s)) continue;
      out.push(
        `      ${s}: { description: ${JSON.stringify(reasonPhrase(s))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
      );
    }
    out.push(`    },`);
    out.push(`  }),`);
    out.push(`  async (__c) => {`);
    // A foreign Content-Type SKIPS hono's zod body validator, leaving `body`
    // undefined for the param bindings below — refuse it explicitly with the
    // declared 415 instead (schemathesis F1).
    out.push(`    requireJsonContentType(__c);`);
    out.push(`    const body = __c.req.valid("json");`);
  }
  // Workflow narrative — `workflow_started` at the command-route entry; the
  // shared catalog identity (field `workflow`) means a dashboard pivots on one
  // event name across every backend.  ALS-backed (`renderHonoStoreLogCall`)
  // since the handler param is `__c`, not the `c` the per-request renderer
  // hardcodes; the request-bound child logger still resolves via ALS.
  out.push(`    ${renderHonoStoreLogCall("workflowStarted", `workflow: "${wf.name}"`)}`);
  // The name this run is announced under, parked on the request context so the
  // file's single `onError` can close the narrative with `workflow_failed`
  // whichever arm answers (see the `failedWorkflow` read there).  One
  // `onError` serves every command + instance-read route in the file, so it
  // cannot close over `wf` — and an instance READ is not a run, which is why
  // only the command route sets this.  Typed by the emitted
  // `ContextVariableMap` augmentation in `obs/log.ts`.
  if (!dispatch) out.push(`    __c.set("workflow", ${JSON.stringify(wf.name)});`);
  // Param-name → domain expression; precomputed so factory/repo/op-call
  // and emit references all resolve to the wire-converted body field.
  // A record start reads its one parameter from the whole (flat) body.  A
  // dispatch takes the record already in domain values: the record itself
  // when the create takes it whole, else one field per parameter.
  const paramExprs = new Map<string, string>();
  const startRecord = workflowStartRecord(wf, ctx);
  for (const p of wf.params) {
    paramExprs.set(
      p.name,
      !dispatch
        ? wireToDomainExpr(startRecord ? "body" : `body.${p.name}`, p.type, ctx, true)
        : dispatch.whole === p.name
          ? "__record"
          : `__record.${p.name}`,
    );
  }
  // Map param names to local consts at the top of the route handler.
  // Avoids re-computing brand conversions on every reference.
  for (const p of wf.params) {
    out.push(`    const ${DOMAIN_NAMES.ts.binding(p.name)} = ${paramExprs.get(p.name)};`);
  }
  // Bind the request-scoped current user when the workflow body
  // references `currentUser` (in a guard / precondition / expr).  The
  // renderer emits the bare token `currentUser`; without this binding
  // it's an unbound identifier and the handler throws a ReferenceError
  // (→ 500) before a `requires` guard can deny (→ 403).  Mirrors the
  // per-operation route binding in routes-builder and the .NET handler's
  // `var currentUser = _currentUser.User`.  `auth: required` on the
  // deployable is validated upstream, so the value is present.
  // The binding is also required when the workflow calls a currentUser-gated
  // operation — the op's method signature takes a trailing `currentUser`
  // argument that the op-call renderer threads through (see the `op-call`
  // case), so `currentUser` must be in scope even if the workflow body
  // itself never names it.
  const limit = facadeCreate(wf)?.rateLimit;
  if (
    limitReadsUser(wf) ||
    workflowNeedsCurrentUser(wf, ctx) ||
    bodyCallGatesUseCurrentUser(wf.statements, ctx, "start") ||
    bodyCreatesNeedCurrentUser(wf.statements, ctx) ||
    sendsNeedUser(wf.statements, records)
  ) {
    out.push(
      dispatch
        ? `    const currentUser = __currentUser as import("${authModule("user-types")}").User;`
        : principalBinding({ reaction: false }, "    "),
    );
  }
  const counted = countedEntryLines(
    { statements: wf.statements, params: wf.params, limits: limit ? [limit] : [] },
    ctx,
    {
      paramExprs,
      door: "start",
      crossOrg: routeCrossOrg,
      principal: true,
      inDispatch: !!dispatch,
    },
  );
  out.push(...counted.lines);
  // Repos used by this workflow.  Construct on the request `db` for
  // non-transactional; deferred construction inside the tx callback
  // for transactional.  Includes the read-repo repos any `reading`-tier
  // domain-service call needs (domain-services.md rev. 4): the workflow
  // constructs `new <Agg>Repository(...)` for them so the service is handed a
  // live handle even when the workflow body never reads that repo itself.
  const reposNeeded = mergeReadRepoRepos(collectReposForWorkflow(wf), wf, ctx);
  const handleOf = repoHandles([wf.statements], wf.params);
  // A body that re-checks a held row's write scope runs in one transaction,
  // so a row outside the scope fails the whole command and rolls back the
  // rows it already changed.
  const writeScope = writeScopeContext(wf.statements, ctx);
  const hasEmit = workflowEmits(wf.statements).length > 0;
  if (hasEmit) {
    out.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
  }
  // F58 — a state-bearing workflow's COMMAND route must load-or-allocate the
  // same persisted saga row its event-triggered starter does (`emitHandlerFn`),
  // and render the body against it.  Without this the body's own-state writes
  // rendered `this.<field>` inside an arrow function (TS2683) and the
  // correlation row was never created, so a later `on` reactor for the same key
  // logged `event_unrouted` forever.  The key is the create param that
  // name-matches the correlation field — the command-side twin of the reactor's
  // omitted-`by` rule.  Stateless / event-sourced / key-less workflows keep the
  // `this` receiver and emit nothing here (byte-identical).
  const corrParam = commandCreateCorrelationParam(wf);
  // An event-sourced start addresses its stream the same way: it folds what
  // the stream holds into `state` and appends the events it folds.
  const streamParam = wf.eventSourced ? commandCreateKeyParam(wf) : undefined;
  const wfThis = corrParam || streamParam ? "state" : "this";
  // Provenanced writes accumulated during the workflow's steps are flushed to
  // provenance_records by the post-body's `provenance-flush` step — the
  // per-operation route flushes them, but a workflow calls ops inline.
  const provSaves = provenancedExitSaves(wf, ctx);
  // When the workflow flushes provenance, run its body inside a CHILD frame so
  // those rows record their call-structure position — a distinct scope under
  // the request (parentId = the request's root scope), distinguishing a
  // workflow's lineage from a direct operation's.  Off when there's no
  // provenance, keeping provenance-free workflows byte-identical.
  // An `audited` operation invoked inline in a step likewise produces an
  // audit_records row (the per-operation route audits it; a workflow calling
  // it inline used to skip it — an audit-completeness gap).  Those rows also
  // want the child frame's scope / parent ids, so the frame opens for either.
  const auditsOps = callsAuditedOp(ctx, wf.statements);
  const wrapsFrame = provSaves.length > 0 || auditsOps || hasNestedProvSave(ctx, wf.statements);
  // aggregate name → its repo variable, so an inline audited op-call can take
  // the before/after wire snapshots through the repo (`repo.toWire(agg)`).
  const repoVarByAgg = new Map(reposNeeded.map((r) => [r.aggName, handleOf(r.repoName)]));
  const bi = wrapsFrame ? "      " : "    ";
  // The result is computed where the body's lets are in scope (inside the
  // transaction / child frame callbacks) and answered after they complete — so
  // a transactional workflow's value is read inside the tx and sent after
  // commit.  `!`: assigned in a callback TS's flow analysis cannot see into.
  if (result) {
    out.push(
      `    let workflowResult!: ${er ? "{ type: string } & Record<string, unknown>" : commandCreateReturnsSelf(wf) ? "unknown" : workflowResultTsType(result.type)};`,
    );
  }
  const renderValue = (e: ExprIR) =>
    renderExprWithParams(e, paramExprs, wfThis, readScopeOf(ctx, handleOf));
  // `return this` answers the row the state is stored as.
  const selfRow =
    corrParam && codecStateFields(wf, ctx).length > 0
      ? `((row) => (${instanceRowWire(wf, ctx, "row")}))(${stateHelper("rowOf", wf)}(state))`
      : instanceRowWire(wf, ctx, "state");
  // A row the start answers is recorded on the transaction that wrote it.
  const home = declarerIn(ctx, "workflows", wf);
  const answersOn = (): ReadsOn => (handle === "tx" ? "transaction" : "request");
  const selfAnswer = (): string =>
    recordsInstances(wf, ctx)
      ? recordedAnswer(
          `{ ${serveInstanceName(wf)}(state${servedArg}); return ${selfRow}; }`,
          wf.name,
          answersOn(),
        )
      : selfRow;
  const answersRow = (name: string): AnsweredRow => {
    const agg = home.aggregates.find((a) => a.name === name);
    if (!agg || !recordsRow(agg, home)) return {};
    return { recorded: (answer) => recordedAnswer(answer, wf.name, answersOn()) };
  };
  const resultAssign = (ind: string): string[] =>
    er
      ? [
          ...entryResultLines(er, renderValue, ind, (leaf, rendered, pad) => [
            `${pad}workflowResult = ${taggedEntryValue(leaf, rendered, repoVarByAgg, selfAnswer(), maskedAggregates(ctx), answersRow)};`,
          ]),
          // An error rolls the whole command back: leave the transaction by
          // throwing the request's rollback marker.
          `${ind}if (${entryErrorTest(er)}) throw __rollback;`,
        ]
      : result
        ? [
            `${ind}workflowResult = ${commandCreateReturnsSelf(wf) ? selfAnswer() : renderValue(result.value)};`,
          ]
        : [];
  // The body's one write point (`workflowWritePoint`): a `transactional`
  // workflow holds its transaction from the first read; a body that sends a
  // command opens it at that send; any other body works in memory, stages the
  // writes it reaches, and writes everything in one short transaction at its
  // end.
  const writePoint = workflowWritePoint(
    wf,
    ctx,
    undefined,
    durable,
    (send) => !crossesDatabase(records.get(`${send.context}.${send.record}`), database),
  );
  const holdsTx = writePoint.transaction === "held";
  const { opensAt } = writePoint;
  const sendsOn = (inTransaction: boolean) =>
    bodySends(
      wf.statements,
      inTransaction ? { handle: "tx", events: "__deferred" } : { handle: "db", events: "events" },
      records,
      database,
    );
  const sendsOfBody = sendsOn(writePoint.transaction !== "end");
  // The body's calls to other deployables are keyed under the request's own
  // key, else this execution (`EFFECT_KEY_BASES`).
  if (apiCallSteps(wf.statements).length > 0)
    out.push(
      `    beginEffectKeys(${dispatch ? "randomUUID()" : `__c.req.header(${JSON.stringify(EFFECT_KEY_HEADER)}) ?? randomUUID()`});`,
    );
  // A send to another database is keyed under the request's own key first
  // (`SEND_EFFECT_KEY_BASES`).
  if (sendsOfBody)
    out.push(
      ...sendKeyLines(
        wf.statements,
        sendsOfBody,
        dispatch
          ? "randomUUID()"
          : `__c.req.header(${JSON.stringify(EFFECT_KEY_HEADER)}) ?? randomUUID()`,
        "    ",
      ),
    );
  if (wrapsFrame) {
    out.push(`    await runInChildContext(async () => {`);
  }
  // Chunked (one lines-array per top-level statement) rather than the
  // pre-flattened `renderWorkflowStmts` — byte-identical either way
  // (`renderWorkflowStmts` IS `chunks.flat()` by construction), but the
  // per-chunk list lets us surface per-statement sub-regions to the caller
  // that owns the recorder + this file's final content (source-map).
  // Both branches render directly at their final indent (no
  // post-hoc re-indent transform like the .NET transactional path), so the
  // chunk texts collected here are already the exact text that lands in
  // `http/workflows.ts`.
  const pushFragment = (stmtChunks: string[][], statements = wf.statements): void => {
    if (!opFragments) return;
    // CAREFUL: `buildWorkflowsFile`'s single call site wraps this function's
    // ENTIRE return value in a uniform +2-space indent
    // (`.map((l) => \`  ${l}\`)`) before it lands in the final file — the
    // fragment text must reflect that FINAL text, so re-apply the identical
    // per-line transform here (mirrors the .NET transactional re-indent).
    const chunkTexts = stmtChunks.map((ls) => ls.map((l) => `  ${l}`).join("\n"));
    if (chunkTexts.length === 0) return;
    opFragments.push({
      fragmentText: chunkTexts.join("\n"),
      subRegions: statementSubRegions(statements, chunkTexts, `${ctx.name}.${wf.name}`),
    });
  };
  // The saga-row load / save run on the SAME handle the body's repositories do
  // (`tx` inside a transactional workflow), so the instance write commits or
  // rolls back with the aggregates it orchestrates.
  const tenantArg = workflowInstanceRowScope(wf) ? ", __tenant" : "";
  const stream = esHelperNames(wf);
  const streamKey = `${DOMAIN_NAMES.ts.binding(streamParam?.name ?? "")} as string`;
  const stateLoad = (handle: string, ind: string): string[] =>
    corrParam
      ? [
          ...(tenantArg ? [`${ind}const __tenant = ${instanceTenantExpr()};`] : []),
          `${ind}const state: ${DOMAIN_NAMES.ts.type(wf.name)}State = (await ${stateHelper("load", wf)}(${handle}, ${corrParam.name}${tenantArg})) ?? ${allocateLiteral(
            wf,
            ctx,
            { keyExpr: corrParam.name, usingMikro },
          )};`,
        ]
      : streamParam
        ? [
            ...(tenantArg ? [`${ind}const __tenant = ${instanceTenantExpr()};`] : []),
            `${ind}const state = ${stream.fold}(${streamKey}, await ${stream.load}(${handle}, ${streamKey}${tenantArg}));`,
            `${ind}void state;`,
          ]
        : [];
  const stateSave = (handle: string, ind: string): string[] =>
    corrParam
      ? [`${ind}await ${stateHelper("save", wf)}(${handle}, state);`]
      : [
          `${ind}await ${stream.append}(${handle}, ${streamKey}, workflowEvents.filter((e) => ${stream.foldedSet}.has(e.type))${tenantArg});`,
        ];
  // An `error` answer leaves the body, and the transaction open at that point,
  // by throwing the request's rollback marker.
  if (er) out.push(`${bi}const __rollback = new Error("expected failure");`);
  // The steps from the write point on, in the plan's order.  The transaction
  // callback closes at the commit and the child frame before the error answer;
  // only the spelling of each step is Hono's.  A body that writes at its end
  // opens its transaction after the body, writes its staged rows first, then
  // the rest of the write.
  const steps = writePoint.steps.filter((st): st is PostBodyStep => st.kind !== "staged-writes");
  const staged = writePoint.steps.some((st) => st.kind === "staged-writes");
  const [inner, outer] = splitPostBody(steps, "commit");
  const [committed, afterFrame] = splitPostBody(outer, "entry-error-answer");
  const inTx = holdsTx;
  const commits = steps.some((st) => st.kind === "commit");
  const endTx = writePoint.transaction === "end" && commits;
  const handle = commits ? "tx" : "db";
  // The body's own indent, and the write point's.
  const bodyInd = inTx ? `${bi}  ` : bi;
  const ind = commits ? `${bi}  ` : bi;
  const isolation = resolveIsolation(wf);
  // The adapter's transaction seam (shared with the audited / provenanced
  // routes): drizzle `db.transaction`, mikroorm `db.transactional` — an
  // EntityManager has no `transaction` (TS2551).
  // Only a `transactional` workflow pins a level (`bodyIsolation`).
  const txOpts = transactionOpts(isolation, usingMikro);
  const caughtRollback = [
    `${bi}} catch (err) {`,
    `${bi}  if (err !== __rollback) throw err;`,
    `${bi}}`,
  ];
  const leaves: PostBodyLeaves = {
    exitSaves: (st) =>
      st.saves.map((save) =>
        endTx
          ? `${ind}await new ${save.aggName}Repository(tx, __deferred).save(${DOMAIN_NAMES.ts.binding(save.name)});`
          : `${ind}await ${handleOf(save.repoName)}.save(${DOMAIN_NAMES.ts.binding(save.name)});`,
      ),
    // The plan owes an after-save audit flush to a command-audited write only,
    // which node never sees (`changeAudited` records through observers).
    auditFlush: () => [],
    stateRowSave: () => stateSave(handle, ind),
    provenanceFlush: (st) => renderProvFlush(st.saves, ind, handle, usingMikro, historyContextOf),
    // A durable workflow emit is owed with the workflow's writes: its outbox
    // row commits with `tx`, and only the remaining events dispatch after.
    durableCapture: () => [
      `${ind}workflowEvents.splice(0, workflowEvents.length, ...((await events.recordDurable?.(workflowEvents, tx)) ?? workflowEvents));`,
    ],
    result: () => resultAssign(ind),
    commit: (st) => [`${bi}}${txOpts});`, ...(st.entry ? caughtRollback : [])],
    // A rolled-back command announces nothing: the buffered aggregate events
    // are dropped with it (and the workflow's own emits, below).
    aggregateEventsFlush: (st) => [
      st.entry && er
        ? `${bi}if (!(${entryErrorTest(er)})) await __deferred.flush();`
        : `${bi}await __deferred.flush();`,
    ],
    // A dispatch hands an error variant back to its caller, which answers it.
    entryErrorAnswer: () => (er && !dispatch ? entryErrorAnswer(er, ctx, "    ") : []),
    emitDispatch: () => [dispatchWorkflowEvents("    ", routeCrossOrg.size > 0)],
  };
  if (commits && !inTx) {
    // The write point's repositories buffer the operations' events, flushed
    // once its transaction has committed; a throw skips the flush.
    out.push(`${bi}const __deferred = deferredDispatcher(events);`);
  }
  if (staged) {
    out.push(`${bi}const ${STAGED_WRITES}: ((tx: typeof db) => Promise<void>)[] = [];`);
  }
  if (inTx) {
    // Aggregate events (an operation's `emit`) drain at each repository
    // `save()`, which here runs on the OUTER `tx` — its own
    // `this.db.transaction` is only a savepoint, so a per-save dispatch would
    // announce writes a later statement rolls back (banking-eval B-04).  Hand
    // every repository a buffering dispatcher and flush it only once the
    // workflow transaction has committed; a throw skips the flush, so a
    // rollback discards the buffer.  Durable capture (`recordDurable`) is
    // delegated straight through, so the outbox row still commits with `tx`.
    out.push(`${bi}const __deferred = deferredDispatcher(events);`);
  }
  // The `try` spans the body, so a `fail` before the transaction opens leaves
  // through the same catch.
  if (er) out.push(`${bi}try {`);
  if (inTx) out.push(`${bi}await ${txWrapperCall(usingMikro)}`);
  // An `end` body reads the aggregates it changes through its own copies
  // (`ownCopyAggregates`): a later read returns the row as the body changed it.
  const ownCopies = ownCopyAggregates(wf, ctx);
  const ownCopyRepos = new Map<string, string>();
  for (const r of reposNeeded) {
    const stem = handleOf(r.repoName);
    if (inTx) {
      out.push(`${bodyInd}const ${stem} = new ${r.aggName}Repository(tx, __deferred);`);
    } else if (ownCopies.has(r.aggName)) {
      ownCopyRepos.set(r.aggName, stem);
      out.push(
        `${bodyInd}const ${stem} = ownCopies(new ${r.aggName}Repository(db, events), (row): row is ${r.aggName} => row instanceof ${r.aggName});`,
      );
    } else {
      out.push(`${bodyInd}const ${stem} = new ${r.aggName}Repository(db, events);`);
    }
  }
  out.push(...stateLoad(inTx ? "tx" : "db", bodyInd));
  const answer = branchAnswer(wf.statements, result?.value);
  const carried = carriedLetLines(answer, ctx.payloads, bodyInd);
  out.push(...carried.head);
  const renderBody = (on: "db" | "tx", sends: SendRendering | undefined, pad: string) => {
    const chunks = renderWorkflowStmtChunks(
      wf.statements,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(wf.statements, ctx, "start"),
        paramExprs,
        byIdLoadScope(wf, ctx),
        on,
        wfThis,
        { dbHandle: on, repoVarByAgg, usingMikro },
        writeScope,
        on,
        sends,
        endTx,
        historyContextOf,
        ownCopyRepos,
        true,
        routeCrossOrg,
        handleOf,
        undefined,
        answer,
      ),
      pad,
      wf.savesAtExit,
    );
    return chunks.map((chunk, i) => (i < counted.gates ? [] : chunk));
  };
  // A `from-send` body runs its statements up to `opensAt` on the request's
  // handle and the rest inside the transaction.
  const reads = opensAt === undefined ? [] : renderBody("db", sendsOn(false), bi).slice(0, opensAt);
  const body = renderBody(handle, sendsOfBody, opensAt === undefined ? bodyInd : ind);
  const stmtChunks = [...reads, ...body.slice(reads.length)];
  // The transaction a body opens after its reads binds the repositories the
  // rest of it uses over its own handle; the names shadow the request's.
  const openLate = (used: readonly string[]): string[] => [
    `${bi}await ${txWrapperCall(usingMikro)}`,
    ...reposNeeded
      .filter((r) => used.includes(handleOf(r.repoName)))
      .map(
        (r) => `${ind}const ${handleOf(r.repoName)} = new ${r.aggName}Repository(tx, __deferred);`,
      ),
  ];
  // An aggregate answer reads the saved row back, over the same transaction.
  const answerRepos = (er?.arms ?? []).flatMap((a) =>
    a.kind === "aggregate" ? [repoVarByAgg.get(a.name) ?? handleOf(plural(a.name))] : [],
  );
  if (opensAt === undefined) {
    out.push(...stmtChunks.flat());
  } else {
    const rest = body.slice(opensAt).flat();
    const used = reposNeeded
      .map((r) => handleOf(r.repoName))
      .filter((stem) => rest.some((l) => new RegExp(`\\b${stem}\\b`).test(l)));
    out.push(...reads.flat(), ...openLate([...used, ...answerRepos]), ...rest);
  }
  out.push(...carried.tail);
  // The transaction opens between the reads and the rest, so each half is its
  // own contiguous text.
  if (!dispatch) {
    // Gates that ran ahead of a count are not part of either.
    const from = counted.gates;
    const mid = Math.max(from, reads.length);
    pushFragment(stmtChunks.slice(from, mid), wf.statements.slice(from, mid));
    pushFragment(stmtChunks.slice(mid), wf.statements.slice(mid));
  }
  if (endTx) {
    // The write point: one short transaction for everything the body wrote.
    out.push(...openLate(answerRepos));
    if (staged) out.push(`${ind}for (const __write of ${STAGED_WRITES}) await __write(tx);`);
  }
  out.push(...renderPostBody(inner, leaves));
  out.push(...renderPostBody(committed, leaves));
  if (er && !commits) out.push(...caughtRollback);
  if (wrapsFrame) {
    out.push(`    });`);
  }
  out.push(...renderPostBody(afterFrame, leaves));
  // `workflow_completed` on the success path — emits / a thrown guard / a domain
  // error short-circuit before reaching here, so the line fires only when the
  // body ran to its terminal 204.
  out.push(`    ${renderHonoStoreLogCall("workflowCompleted", `workflow: "${wf.name}"`)}`);
  if (announced && corrParam) {
    const announce = announceInstance(wf, "events", corrParam.name, instanceTenantExpr());
    // A failed start wrote no instance.
    out.push(er ? `    if (!(${entryErrorTest(er)})) ${announce.trim()}` : `  ${announce}`);
  }
  if (dispatch) {
    // What the start answers (`startAnswer`): the create's result, else the
    // started instance's id, else nothing.
    const a = dispatch.answer;
    if (a.kind === "result") out.push(`    return workflowResult;`);
    else if (a.kind === "instance-id")
      out.push(`    return ${DOMAIN_NAMES.ts.binding(a.param.name)};`);
    else out.push(`    return undefined;`);
    // The route's body sits two deeper than a module function's.
    const fnBody = out.slice(1).map((l) => (l.startsWith("  ") ? l.slice(2) : l));
    return [out[0]!, ...fnBody, `}`];
  }
  const answered =
    split && result
      ? `workflowResult as unknown as z.infer<typeof ${split.successName}>`
      : result && commandCreateReturnsSelf(wf)
        ? `workflowResult as z.infer<typeof ${SCHEMA_NAMES.instanceResponse(wf.name)}>`
        : "workflowResult";
  out.push(result ? `    return __c.json(${answered}, 200);` : `    return __c.body(null, 204);`);
  out.push(`  },`);
  out.push(`);`);
  return out;
}

/** Announce an instance's key through the dispatcher, which holds it until the
 *  write commits (`workflowNotice`, `http/realtime.ts`). */
function announceInstance(wf: WorkflowIR, events: string, key: string, tenant: string): string {
  const org = workflowInstanceRowScope(wf) ? `, ${tenant}` : "";
  return `  await ${events}.dispatch(${ref(tsNamed(NODE_MODULES.realtime, "workflowNotice"))}(${JSON.stringify(noticeType(wf.name))}, String(${key})${org}));`;
}

/** The TS test that the answered `workflowResult` is an `error` variant. */
function entryErrorTest(er: EntryResult, v = "workflowResult"): string {
  return entryErrorTags(er)
    .map((t) => `${v}.type === ${JSON.stringify(t)}`)
    .join(" || ");
}

/** A payload / error variant's tagged answer: its fields beside `type`.  A
 *  bound union arm (`NotFound e => { fail e }`) already carries its own `type`,
 *  the same tag. */
export function taggedRecord(tag: string, rendered: string): string {
  return `{ ...${rendered}, type: ${JSON.stringify(tag)} }`;
}

/** An answered aggregate, read back after the body's saves: the saved row carries
 *  the version the save advanced to, which the in-memory one does not.  The id is
 *  re-branded: a bound union arm of an operation's result carries the aggregate's
 *  wire projection, whose id is a plain string. */
export function savedRow(aggregate: string, rendered: string, repo: string): string {
  return `await ${repo}.getById(${T.Ids}.${aggregate}Id(String(${rendered}.id)))`;
}

/** How an answered aggregate leaves: through `recorded` where its reads are. */
interface AnsweredRow {
  readonly recorded?: (answer: string) => string;
}

/** One answered value, tagged with the declared variant it produces: a scalar
 *  wraps `value`, a payload / error spreads its fields, an aggregate spreads
 *  its wire projection (`toWire`, read after the body's saves), and the
 *  workflow itself spreads its saved instance row. */
function taggedEntryValue(
  leaf: EntryResultLeaf,
  rendered: string,
  repoVarByAgg: ReadonlyMap<string, string>,
  selfRow: string,
  masked: ReadonlySet<string>,
  answersRow: (aggregate: string) => AnsweredRow,
): string {
  const tag = JSON.stringify(leaf.arm.tag);
  switch (leaf.arm.kind) {
    case "value":
      return `{ type: ${tag}, value: ${rendered} }`;
    case "payload":
    case "error":
      return taggedRecord(leaf.arm.tag, rendered);
    case "aggregate": {
      const repo =
        repoVarByAgg.get(leaf.arm.name) ?? `${DOMAIN_NAMES.ts.stem(repositoryName(leaf.arm.name))}`;
      // It is the response body, so a masked aggregate goes out redacted for
      // the ambient caller.
      const read = savedRow(leaf.arm.name, rendered, repo);
      const { recorded } = answersRow(leaf.arm.name);
      const caller = masked.has(leaf.arm.name) ? `, ${TS.requireCurrentUser}()` : "";
      if (recorded)
        return `{ type: ${tag}, ...(${recorded(`${aggregateWireRef(leaf.arm.name)}(${read}${caller}${servedArg})`)}) }`;
      const wire = masked.has(leaf.arm.name)
        ? `${repo}.toWireMasked(${read}, ${TS.requireCurrentUser}())`
        : `${repo}.toWire(${read})`;
      return `{ type: ${tag}, ...(${wire} as Record<string, unknown>) }`;
    }
    case "workflow":
      return `{ type: ${tag}, ...(${selfRow} as Record<string, unknown>) }`;
  }
}

/** The aggregates of `ctx` whose response wire redacts. */
function maskedAggregates(ctx: BoundedContextIR): ReadonlySet<string> {
  return new Set(ctx.aggregates.filter(aggregateWireMasked).map((a) => a.name));
}

/** Answer an expected-failure result's leaves, each through `answer`, which
 *  assigns, returns or throws what it is given: the tail
 *  value, or a re-dispatch on the terminal `match`'s subject whose arms bind
 *  as the statement `match`'s did and answer that arm's value.  A `notFound`
 *  arm has no value (it answered already), so it has no case. */
export function entryResultLines(
  er: EntryResult,
  render: (e: ExprIR) => string,
  ind: string,
  answer: (leaf: EntryResultLeaf, rendered: string, pad: string) => string[],
  /** The variants of `subject` an enclosing `match` answered already. */
  taken: { readonly subject: string; readonly tags: ReadonlySet<string> } = {
    subject: "",
    tags: new Set(),
  },
): string[] {
  const assign = (leaf: EntryResultLeaf, pad: string, rest = taken): string[] =>
    leaf.nested
      ? entryResultLines(leaf.nested, render, pad, answer, rest)
      : answer(leaf, render(leaf.value), pad);
  /** The `break` after a leaf's lines, unless they leave the function. */
  const breaks = (lines: string[], pad: string): string[] =>
    /^\s*(return|throw)\b/.test(lines.at(-1) ?? "") ? lines : [...lines, `${pad}break;`];
  const m = er.match;
  if (answersPerArm(er)) {
    // A predicate `match`: the first true condition answers its own variant.
    return er.leaves.flatMap((leaf, i) => {
      const head = leaf.cond
        ? `${ind}${i === 0 ? "" : "} else "}if (${render(leaf.cond)}) {`
        : `${ind}} else {`;
      return [
        head,
        ...assign(leaf, `${ind}  `),
        ...(i === er.leaves.length - 1 ? [`${ind}}`] : []),
      ];
    });
  }
  if (!m?.subject) return er.leaves.flatMap((l) => assign(l, ind));
  const subject = render(m.subject);
  const out: string[] = [];
  if (m.subjectShape === "absence") {
    const present = er.leaves.find(
      (l) => l.subjectArm && l.subjectArm.varType.kind !== "none" && !l.subjectArm.isError,
    );
    const absent = er.leaves.find((l) => l !== present);
    out.push(`${ind}if (${subject} != null) {`);
    if (present) out.push(...assign(present, `${ind}  `));
    if (absent) out.push(`${ind}} else {`, ...assign(absent, `${ind}  `));
    out.push(`${ind}}`);
    return out;
  }
  const answered = taken.subject === subject ? taken.tags : new Set<string>();
  const arms = er.leaves.flatMap((l) => (l.subjectArm ? [variantTag(l.subjectArm.varType)] : []));
  const rest = { subject, tags: new Set([...answered, ...arms]) };
  out.push(`${ind}switch (${subject}.type) {`);
  for (const leaf of er.leaves) {
    const arm = leaf.subjectArm;
    if (arm && answered.has(variantTag(arm.varType))) continue;
    if (!arm) {
      out.push(
        `${ind}  default: {`,
        ...breaks(assign(leaf, `${ind}    `, rest), `${ind}    `),
        `${ind}  }`,
      );
      continue;
    }
    const scalar = isScalarVariant(arm.varType);
    out.push(
      `${ind}  case ${JSON.stringify(variantTag(arm.varType))}: {`,
      ...(arm.binding
        ? [`${ind}    const ${arm.binding} = ${scalar ? `${subject}.value` : subject};`]
        : []),
      ...breaks(assign(leaf, `${ind}    `), `${ind}    `),
      `${ind}  }`,
    );
  }
  out.push(`${ind}}`);
  return out;
}

/** After a rolled-back command: answer the error variant at its mapped status
 *  as problem+json, its fields beside the RFC 7807 members — the operation
 *  route's translation. */
export function entryErrorAnswer(
  er: EntryResult,
  ctx: BoundedContextIR,
  ind: string,
  v = "workflowResult",
  c = "__c",
): string[] {
  const out: string[] = [];
  for (const tag of entryErrorTags(er)) {
    const r = errorVariantResponse(tag, ctx.errorStatusOverrides);
    const d = errorVariantResponse(tag);
    out.push(`${ind}if (${v}.type === ${JSON.stringify(tag)}) {`);
    out.push(
      `${ind}  return ${c}.json({ ...${v}, type: ${JSON.stringify(d.type)}, title: ${JSON.stringify(d.title)}, status: ${r.status}, detail: ${JSON.stringify(d.detail)}, instance: ${c}.req.path, ${tsErrorVariantExt(ctx, tag, (f) => `${v}.${f}`)} }, ${r.status}, { "content-type": "application/problem+json" });`,
    );
    out.push(`${ind}}`);
  }
  return out;
}

/** The TS type of a workflow route's declared result local — the WIRE type the
 *  200 schema publishes (a branded id is a `string` subtype, so the domain
 *  value assigns to it directly).  Only the result kinds phase ④ admits
 *  (`loom.workflow-return-type-unsupported`) reach here. */
function workflowResultTsType(t: TypeIR): string {
  if (t.kind === "id") return "string";
  if (t.kind === "primitive") {
    if (t.name === "int" || t.name === "long") return "number";
    if (t.name === "bool") return "boolean";
    return "string";
  }
  throw new Error(`internal: unsupported workflow result type '${t.kind}'. Please file a bug.`);
}

/** The instance-response Zod DTO + its list carrier for an observable
 *  workflow (workflow-instance-visibility.md).  Walks `instanceWireShape` the
 *  same way `routes-builder.emitResponseDtoSchema` walks an aggregate's
 *  `wireShape` — id-source rows are `z.string()`, the rest go through the
 *  shared `zodForResponse`.  Exported: the scaffolded instance-read routes name the response schema. */
export function emitInstanceResponseSchemas(wf: WorkflowIR): string[] {
  const out: string[] = [];
  out.push(`export const ${SCHEMA_NAMES.instanceResponse(wf.name)} = z.object({`);
  for (const f of wf.instanceWireShape ?? []) {
    if (f.source === "id") {
      out.push(`  ${f.name}: z.string(),`);
    } else {
      out.push(`  ${f.name}: ${zodForResponse(f.type, f.optional)},`);
    }
  }
  out.push(`}).openapi("${SCHEMA_NAMES.instanceResponse(wf.name)}");`);
  out.push(
    `export const ${SCHEMA_NAMES.instanceListResponse(wf.name)} = z.array(${SCHEMA_NAMES.instanceResponse(wf.name)}).openapi("${SCHEMA_NAMES.instanceListResponse(wf.name)}");`,
  );
  return out;
}

/** The two read-only instance routes for an observable workflow:
 *    GET /<snake>/instances        → list every running instance
 *    GET /<snake>/instances/{id}   → one instance by correlation id (404 if absent)
 *  The route paths + operationIds are identical across state-based and
 *  event-sourced workflows (they come from `opWorkflowInstances` /
 *  `opWorkflowInstanceById`, so cross-backend OpenAPI parity holds); only the
 *  READ BODY diverges on `wf.eventSourced`:
 *    - state-based  → select the `<wf>` correlation-state Drizzle table directly
 *      (the same table `emitWorkflowStateHelpers` loads/upserts).
 *    - event-sourced → fold the per-correlation `<wf>_events` stream
 *      (`loadAll<T>` group-fold for LIST; `load<T>Events` + `fold<T>` for byId),
 *      mirroring the event-sourced aggregate repository's group-fold.
 *  Rows / folded state are cast to the response type: `c.json` JSON-serialises
 *  them (Date → ISO string, branded ids → string), so the value matches the
 *  wire shape.  The route prefix nests under the already-mounted `/workflows`
 *  router, so `/<snake>/instances` does not collide with the bare-path POST
 *  command. */
/** `read<Wf>Instances` / `read<Wf>Instance` — the module-scope readers both
 *  instance routes and a query handler's instance read call.  The body diverges
 *  on `wf.eventSourced`: a state-based workflow selects its correlation-state
 *  table; an event-sourced one folds its per-correlation stream.  RS-4: an
 *  instance row goes out raw (no repository `toWire`), so a `datetime` state
 *  column is rewritten to the canonical instant spelling. */
/** `row` — a stored instance, or an event-sourced one's folded state — as its
 *  response: a value object nested from its columns, an instant in its wire
 *  spelling, a `decimal` as a number. */
function instanceRowWire(wf: WorkflowIR, ctx: EnrichedBoundedContextIR, row: string): string {
  const shape = wf.instanceWireShape;
  if (wf.eventSourced && shape && codecStateFields(wf, ctx).length > 0) {
    // The folded state is in the domain form a record's values are.
    const entries = shape.map(
      (f) => `${f.name}: ${wireProjectionValue(`${row}.${f.name}`, f.type, ctx, f.optional)}`,
    );
    return `{ ${entries.join(", ")} }`;
  }
  if (shape && needsWireProjection(shape, ctx)) return rawRowWireObject(row, shape, ctx);
  return withoutMembers(
    rawRowWireExpr(row, rawInstantFields(shape), wf.eventSourced ? [] : rawDecimalFields(shape)),
    (wf.stateFields ?? []).filter(isNeverRead).map((f) => f.name),
  );
}

/** The lines binding `name` to the read `call`.  A held one is unwrapped for
 *  the body; the answer takes the held rows (`answerHeld`). */
function boundRead(
  name: string,
  call: string,
  held: boolean,
  indent: string,
  absent?: (v: string) => string,
): string[] {
  const local = DOMAIN_NAMES.ts.binding(held ? heldLocal(name) : name);
  return [
    `${indent}const ${local} = ${call};`,
    ...(absent ? [`${indent}${absent(local)}`] : []),
    ...(held ? [`${indent}const ${DOMAIN_NAMES.ts.binding(name)} = ${readHeld(local)};`] : []),
  ];
}

/** The function naming an instance of `wf` to the answer it goes into. */
const serveInstanceName = (wf: { readonly name: string }): string =>
  `serve${DOMAIN_NAMES.ts.type(wf.name)}`;

function emitInstanceReaders(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
  database?: string,
): string[] {
  const table = `schema.${DOMAIN_NAMES.ts.stem(plural(wf.name))}`;
  const rowClass = mikroWorkflowRowClass(wf);
  const corr = wf.correlationField as string;
  const helpers = esHelperNames(wf);
  const db = wfDbType(usingMikro);
  // On a deployable with several databases a reader takes its handle through
  // `onDatabase` before it reads.
  const param = database === undefined ? "db" : "__given";
  const swap = database === undefined ? [] : [`  const db = ${ownHandle(database, "__given")};`];
  // The instance reads apply the tenant floor, the one a `tenantOwned` row
  // read applies.  The row's tenant never leaves on the wire.
  const scope = workflowInstanceRowScope(wf);
  // The tenants whose rows the caller reads: their own, and no tenant when the
  // header gate reads token permissions alone.  The two stored markers never
  // match a caller's tenant claim.  The caller's tenant is the one their frame
  // raises events in, as for the writes: the principal carries no
  // `operatingTenant` unless something else in the system reads it.
  const none = JSON.stringify(INSTANCE_NO_TENANT);
  const unknown = JSON.stringify(INSTANCE_UNKNOWN_TENANT);
  const own = instanceTenantExpr();
  const orgLines = scope
    ? [
        // No principal, no read.
        `  ${TS.requireCurrentUser}();`,
        scope.tenantlessReadable
          ? `  const __orgs = [${none}, ${own}].filter((o) => o !== ${unknown});`
          : `  const __orgs = [${own}].filter((o) => o !== ${none} && o !== ${unknown});`,
      ]
    : [];
  const wireRow = (row: string): string => {
    const expr = instanceRowWire(wf, ctx, row);
    return withoutMembers(expr, scope && !wf.eventSourced ? [scope.field] : []);
  };
  const list = wf.eventSourced
    ? `  const rows = await ${helpers.loadAll}(db${scope ? ", __orgs" : ""});`
    : usingMikro
      ? `  const rows = await db.find(${rowClass}, {${scope ? ` ${scope.field}: { $in: __orgs } ` : ""}});`
      : `  const rows = await db.select().from(${table})${scope ? `.where(${TS.inArray}(${table}.${scope.field}, __orgs))` : ""};`;
  const recorded = recordsInstances(wf, ctx);
  const listType = `z.infer<typeof ${SCHEMA_NAMES.instanceListResponse(wf.name)}>`;
  const oneType = `z.infer<typeof ${SCHEMA_NAMES.instanceResponse(wf.name)}>`;
  /** `value`, held with the rows `serve` names where they are recorded. */
  const handed = (value: string, serve: string): string =>
    recorded ? heldRead(`{ ${serve} return ${value}; }`) : value;
  const serveRow = serveInstanceName(wf);
  const served = recorded
    ? [
        "/** Names an instance to the answer it goes into. */",
        `function ${serveRow}(r: { ${corr}: string${scope && !wf.eventSourced ? `; ${scope.field}: string` : ""} }${servedParam()}): void {`,
        ...servedStateLines({ kind: "workflow", name: wf.name }, declarerIn(ctx, "workflows", wf), {
          row: "r",
          key: corr,
          // An event-sourced instance is folded from its stream, which holds
          // the tenant; the entry then takes the reader's.
          tenant: wf.eventSourced ? undefined : scope?.field,
          fields: (wf.instanceWireShape ?? []).map((f) => f.name),
          passes: () => undefined,
          nullable: () => true,
        }),
        "}",
        "",
      ]
    : [];
  const rowsExpr = wireRow("r") === "r" ? "rows" : `rows.map((r) => (${wireRow("r")}))`;
  // A key can name the caller's own instance and a tenant-less one; their own
  // is read.
  const one = wf.eventSourced
    ? [
        ...(scope
          ? [
              `  let __stream: Events.DomainEvent[] = [];`,
              `  for (const __org of [...__orgs].reverse()) {`,
              `    __stream = await ${helpers.load}(db, id, __org);`,
              `    if (__stream.length > 0) break;`,
              `  }`,
            ]
          : [`  const __stream = await ${helpers.load}(db, id);`]),
        `  if (__stream.length === 0) return null;`,
        `  const row = ${helpers.fold}(id, __stream);`,
      ]
    : usingMikro
      ? [
          scope
            ? `  const [row] = await db.find(${rowClass}, { ${corr}: id, ${scope.field}: { $in: __orgs } }, { orderBy: { ${scope.field}: "desc" }, limit: 1 });`
            : `  const row = await db.findOne(${rowClass}, { ${corr}: id });`,
          `  if (!row) return null;`,
        ]
      : [
          `  const rows = await db.select().from(${table}).where(${
            scope
              ? `${TS.and}(${TS.eq}(${table}.${corr}, id), ${TS.inArray}(${table}.${scope.field}, __orgs))).orderBy(${TS.desc}(${table}.${scope.field})`
              : `eq(${table}.${corr}, id)`
          }).limit(1);`,
          `  const row = rows[0];`,
          `  if (!row) return null;`,
        ];
  return [
    ...served,
    `export async function ${instancesReaderName(wf)}(${param}: ${db}): Promise<${recorded ? heldType(listType) : listType}> {`,
    ...swap,
    ...orgLines,
    list,
    `  return ${handed(`${rowsExpr} as unknown as ${listType}`, `for (const r of rows) ${serveRow}(r${servedArg});`)};`,
    `}`,
    ``,
    `export async function ${instanceReaderName(wf)}(${param}: ${db}, id: string): Promise<${recorded ? heldType(oneType) : oneType} | null> {`,
    ...swap,
    ...orgLines,
    ...one,
    `  return ${handed(`${wireRow("row")} as unknown as ${oneType}`, `${serveRow}(row${servedArg});`)};`,
    `}`,
  ];
}

/** `row` as a wire object without `names`: JSON leaves an undefined member out. */
const withoutMembers = (row: string, names: readonly string[]): string =>
  names.length === 0 ? row : `{ ...${row}, ${names.map((n) => `${n}: undefined`).join(", ")} }`;

/** `read<Wf>Instances` — the instance list reader. */
export function instancesReaderName(wf: { name: string }): string {
  return `read${DOMAIN_NAMES.ts.type(wf.name)}Instances`;
}

/** `read<Wf>Instance` — the by-correlation-id instance reader. */
export function instanceReaderName(wf: { name: string }): string {
  return `read${DOMAIN_NAMES.ts.type(wf.name)}Instance`;
}

function emitInstanceRoutes(
  wf: WorkflowIR,
  /** The declared statuses of the two reads (`read-route-status.ts`). */
  statuses: { readonly list: readonly number[]; readonly byId: readonly number[] },
  /** Which of the two reads the deployable serves (`servesDerivedRoute`). */
  routes: { readonly list: boolean; readonly byId: boolean },
  recorded: boolean,
): string[] {
  const T = DOMAIN_NAMES.ts.type(wf.name);
  // The instance-READ gate (`workflow X requires <expr>`).  Both routes below
  // evaluate it before touching the store, and the router's existing `onError`
  // already maps `ForbiddenError` to the resolved Forbidden rung — the same arm
  // the COMMAND route's body gate uses.
  const gate = ladderPredicates(instanceLadder(wf))[0];
  const gateLines = (pad: string): string[] => {
    if (!gate) return [];
    const gl: string[] = [];
    if (exprUsesCurrentUser(gate)) {
      gl.push(
        `${pad}const currentUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`,
      );
    }
    gl.push(
      `${pad}if (!(${renderTsExpr(gate)})) throw new ${TS.ForbiddenError}(${JSON.stringify(
        `Forbidden: workflow ${wf.name} instances`,
      )});`,
    );
    return gl;
  };
  const problemLine = (status: number): string =>
    `      ${status}: { description: ${JSON.stringify(reasonPhrase(status))}, content: { "application/problem+json": { schema: ${TS.ProblemDetails} } } },`;
  const slug = snake(wf.name);
  const all: string[] = [];
  let out: string[] = [];
  // List.
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "get",`);
  out.push(`    path: "/${slug}/instances",`);
  out.push(`    tags: ["workflows"],`);
  out.push(`    operationId: "${camelId(opWorkflowInstances(wf.name))}",`);
  out.push(`    responses: {`);
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceListResponse(wf.name)} } } },`,
  );
  out.push(...statuses.list.map(problemLine));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  out.push(...gateLines("    "));
  const list = `await ${instancesReaderName(wf)}(db)`;
  out.push(
    `    return __c.json(${recorded ? recordedAnswer(answerHeld(`(${list})`), wf.name, "request") : list}, 200);`,
  );
  out.push(`  },`);
  out.push(`);`);
  if (routes.list) all.push(...out);
  out = [];
  // By correlation id.
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "get",`);
  out.push(`    path: "/${slug}/instances/{id}",`);
  out.push(`    tags: ["workflows"],`);
  out.push(`    operationId: "${camelId(opWorkflowInstanceById(wf.name))}",`);
  // The correlation id is a guid — a uuid-format string — so the parity
  // gate's path-param dimension agrees with .NET / Java / Python / Phoenix.
  out.push(`    request: { params: z.object({ id: ${TS.UuidString} }) },`);
  out.push(`    responses: {`);
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceResponse(wf.name)} } } },`,
  );
  out.push(...statuses.byId.map(problemLine));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  out.push(`    const { id } = __c.req.valid("param");`);
  // Gate BEFORE the lookup: a denied caller must not be able to tell an
  // existing correlation id from an absent one.
  out.push(...gateLines("    "));
  out.push(`    const row = await ${instanceReaderName(wf)}(db, id);`);
  // RS-27: an instance read is addressed by id, so its 404 carries the same
  // sentence the aggregate getById route does.
  out.push(`    if (!row) ${tsNotFoundThrow(T, "id")}`);
  out.push(
    `    return __c.json(${recorded ? recordedAnswer(answerHeld("row"), wf.name, "request") : "row"}, 200);`,
  );
  out.push(`  },`);
  out.push(`);`);
  if (routes.byId) all.push(...out);
  return all;
}

/** Deterministic handler-function name for an event subscription —
 *  `<workflow>On<Event>` for reactors, `<workflow>Start<Event>` for
 *  event-triggered creates. */
/** A reactor has no request principal: it runs as the SYSTEM principal
 *  (ruling D1) — `auth/middleware.ts`'s `systemPrincipal()`, which carries the
 *  dispatching request's tenant and records its user as `causedBy`.  Bound only
 *  when the body (or an operation it calls, gate included) reads
 *  `currentUser`; before this the reactor referenced a `currentUser` nothing
 *  declared (tsc TS2304). */
function bindSystemPrincipal(
  statements: WorkflowStmtIR[],
  ctx: BoundedContextIR,
  records: ReadonlyMap<string, SentRecord>,
): string[] {
  return reactorNeedsPrincipal(statements, ctx) ||
    bodyCallGatesUseCurrentUser(statements, ctx, "in-process") ||
    bodyCreatesNeedCurrentUser(statements, ctx) ||
    sendsNeedUser(statements, records)
    ? [principalBinding({ reaction: true }, "  ")]
    : [];
}

function handlerName(
  workflow: string,
  trigger: "on" | "create",
  event: string,
  /** Its position among the workflow's handlers of the same trigger and event
   *  (`subscriptionOrdinal`); the first is unsuffixed. */
  ordinal = 0,
): string {
  const suffix = ordinal > 0 ? String(ordinal + 1) : "";
  return `${DOMAIN_NAMES.ts.stem(workflow)}${trigger === "on" ? "On" : "Start"}${DOMAIN_NAMES.ts.type(event)}${suffix}`;
}

/** Emit the in-process subscription handlers + the `createInProcessDispatcher`
 *  factory for a context that has channel-routed subscriptions. */
function emitSubscriptionHandlers(
  ctx: EnrichedBoundedContextIR,
  tables: SystemTables,
  /** Workflows whose fold helpers were already emitted (by the instance-route
   *  prelude in `buildWorkflowsFile`); skip re-emitting to avoid duplicate
   *  declarations. */
  helperDone: Set<string> = new Set<string>(),
  /** Whether the stream (de)serialisers were already emitted by the prelude. */
  serializersDone = false,
  /** Source-map — forwarded into each reactor/starter handler
   *  body (see `emitHandlerFn` / `emitEventSourcedHandlerFn`). */
  opFragments?: OpFragment[],
  /** Owning-context resolver for the shared `<ctx>_events` log const — see
   *  `buildWorkflowsFile`. */
  resolveStreamContext?: (name: string) => string | undefined,
  /** `persistence: mikroorm` — emit the correlation-state store + `db` param
   *  types against the MikroORM EntityManager.  Default false → drizzle. */
  usingMikro = false,
  /** Durable events carry their event origin through the outbox (ruling D1)
   *  — see `buildWorkflowsFile`. */
  carriesOrigin = false,
  receivesDurable: boolean = contextReceivesDurable(ctx),
  sys?: SystemIR,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  durable: ReadonlySet<string> = durableEventTypes(ctx),
  /** The database a workflow's reactors run on, on a deployable with several. */
  databaseOf: (wf: WorkflowIR) => string | undefined = () => undefined,
  noticed: ReadonlySet<string> = new Set(),
): string[] {
  const subs = ctx.eventSubscriptions;
  const out: string[] = [];
  // Stream (de)serialisers shared by every event-sourced workflow's fold —
  // emitted once when any ES workflow is subscribed (workflow-and-applier.md
  // A2-S5b).  Reuses the aggregate event store's `eventToData` / `rowToEvent`.
  // Skipped when the instance-route prelude already emitted them.
  if (eventSourcedWorkflows(ctx.workflows).length > 0 && !serializersDone) {
    out.push(...emitWorkflowStreamSerializers(ctx));
    out.push("");
  }
  // Per-workflow persistence helpers, once per correlation-bearing workflow any
  // handler loads from: an `eventSourced` workflow gets its fold-from-stream
  // helpers (fold / apply / load / append); a state-based saga gets its
  // load/save row helpers.
  for (const sub of subs) {
    const wf = ctx.workflows.find((w) => w.name === sub.workflow);
    if (wf?.correlationField && !helperDone.has(wf.name)) {
      out.push(
        ...(wf.eventSourced
          ? emitWorkflowFoldHelpers(wf, ctx, { resolveStreamContext, usingMikro })
          : emitWorkflowStateHelpers(wf, ctx, usingMikro)),
      );
      out.push("");
      helperDone.add(wf.name);
    }
  }
  // Group handler names by event type for the dispatcher switch.
  const byEvent = new Map<string, string[]>();
  // The delivery row each handler is the listener of, by handler name.
  const destinations = new Map<string, string>();
  // The command each handler runs in, by handler name (`command-entry.ts`).
  const commands = new Map<string, string>();
  const handlerOf = (s: EventSubscriptionIR): string =>
    handlerName(s.workflow, s.trigger, s.event, subscriptionOrdinal(s, subs));
  const commandOf = (s: EventSubscriptionIR): string | undefined =>
    commandNameIn(ctx, {
      kind: s.trigger === "on" ? "reactor" : "workflowEventStart",
      owner: { workflow: s.workflow },
      trigger: { via: "event", event: s.event },
    });
  for (const sub of subs) {
    const wf = ctx.workflows.find((w) => w.name === sub.workflow);
    if (!wf) continue;
    // A reactor its workflow's starter runs (`continuations`) is a body of
    // that listener: no transaction, claim or dispatch of its own.
    const continues = isContinuation(wf, sub, subs);
    const started: StartedInstance = {
      guarded: sub.trigger === "create" && starterSharesEvent(wf, sub.event),
      reactors: continuations(wf, sub, subs).map((s) => ({
        fn: handlerOf(s),
        command: commandOf(s),
      })),
    };
    const handler = subscriptionHandler(wf, sub, subscriptionOrdinal(sub, subs, true));
    if (!handler) continue;
    const { statements, saves, correlation } = handler;
    const fn = handlerOf(sub);
    const isolation = bodyIsolation({ kind: "reaction", wf }, ctx, sys).level;
    out.push(
      ...(wf.eventSourced
        ? emitEventSourcedHandlerFn(
            fn,
            tables,
            wf,
            sub.trigger,
            sub.event,
            sub.param,
            correlation,
            statements,
            saves,
            ctx,
            started,
            continues,
            opFragments,
            usingMikro,
            reactionBoundary(wf, receivesDurable).claimsInbox
              ? workflowConsumerKey(sys, ctx, sub, subs)
              : undefined,
            records,
            isolation,
            (agg) => resolveStreamContext?.(agg) ?? ctx.name,
            databaseOf(wf),
            sys,
            noticed.has(wf.name),
          )
        : emitHandlerFn(
            fn,
            tables,
            wf,
            sub.trigger,
            sub.event,
            sub.param,
            correlation,
            statements,
            saves,
            ctx,
            started,
            continues,
            reactionBoundary(wf, receivesDurable).claimsInbox
              ? workflowConsumerKey(sys, ctx, sub, subs)
              : undefined,
            opFragments,
            usingMikro,
            records,
            isolation,
            (agg) => resolveStreamContext?.(agg) ?? ctx.name,
            databaseOf(wf),
            sys,
            noticed.has(wf.name),
          )),
    );
    out.push("");
    if (continues) continue;
    const list = byEvent.get(sub.event) ?? [];
    list.push(fn);
    byEvent.set(sub.event, list);
    const command = commandOf(sub);
    if (command !== undefined) commands.set(fn, command);
    const row = (delivery.get(sub.event) ?? []).find((r) => r.subscription === sub);
    if (row) destinations.set(fn, row.destination);
  }
  out.push(
    ...emitDispatcherFactory(
      byEvent,
      usingMikro,
      delivery.size > 0 ? destinations : undefined,
      // Every reactor the dispatcher runs inline runs as the system principal.
      // On drizzle a durable event reaches it only from the relay, which
      // already opened that frame; an event carried only by ephemeral
      // channels is dispatched inline and needs its own.
      carriesOrigin ? (event) => usingMikro || !durable.has(event) : () => false,
      commands,
      carriesOrigin && sys !== undefined ? orglessEventNames(sys) : new Set(),
    ),
  );
  if (durable.size > 0) {
    out.push("");
    out.push(
      ...emitOutboxMachinery(tables, durable, usingMikro, carriesOrigin, delivery, [ctx], sys),
    );
  }
  return out;
}

/** The relay's knobs, defaulting to the shared relay policy. */
function relayOptionLines(): string[] {
  return [
    `  const intervalMs = opts.intervalMs ?? ${OUTBOX_RELAY.intervalMs};`,
    `  const maxAttempts = opts.maxAttempts ?? ${OUTBOX_RELAY.maxAttempts};`,
    `  const batchSize = opts.batchSize ?? ${OUTBOX_RELAY.batchSize};`,
  ];
}

/** A row whose publish found the broker unreachable is not at fault: the
 *  pass halts there without spending the row's attempt (the shared relay
 *  policy), and the pass's failure backs the relay off. */
const RELAY_HALT_ON_BROKER_DOWN = [
  `            if (err instanceof Error && err.name === "BrokerUnavailableError") {`,
  `              halted = err;`,
  `              break;`,
  `            }`,
].join("\n");

/** The pass's end and the relay's schedule: a failed pass (database or
 *  broker unreachable) is logged, and the next one waits the policy's capped
 *  exponential backoff; a clean pass resets it. */
function relayPassTail(): string[] {
  return [
    `      return true;`,
    `    } catch (err) {`,
    `      ${OUTBOX_RELAY_ERROR_LOG}`,
    `      return false;`,
    `    } finally {`,
    `      draining = false;`,
    `    }`,
    `  };`,
    `  return ${T.startRelayLoop}(drain, intervalMs);`,
  ];
}

/** `outboxRetentionDays()` — the retention window read from the environment,
 *  falling back to the default on a missing, non-numeric or non-positive value. */
function emitOutboxRetention(): string[] {
  return [
    `/** Days a dispatched outbox row is kept before the relay purge deletes it. */`,
    `function outboxRetentionDays(): number {`,
    `  const days = Number.parseInt(process.env.${OUTBOX_RETENTION_ENV} ?? "", 10);`,
    `  return Number.isFinite(days) && days > 0 ? days : ${OUTBOX_RETENTION_DEFAULT_DAYS};`,
    `}`,
  ];
}

/** The relay's per-tick failure log: a DB error anywhere in a drain pass is
 *  logged and retried next interval, never an unhandled rejection. */
const OUTBOX_RELAY_ERROR_LOG =
  'baseLogger.warn({ event: "outbox_relay_error", error: err instanceof Error ? err.message : String(err) });';

/** The drain pass's retention step: at most once per purge interval, delete
 *  the dispatched rows older than the retention window (`del` is the store's
 *  delete over `cutoff`).  A failed purge is logged and retried next interval
 *  — it never blocks delivery. */
function outboxPurgeStep(del: string): string[] {
  return [
    `      if (Date.now() - lastPurge >= ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000}) {`,
    `        lastPurge = Date.now();`,
    `        const cutoff = new Date(lastPurge - retentionMs);`,
    `        try {`,
    `          await ${del};`,
    `        } catch (err) {`,
    `          ${OUTBOX_RELAY_ERROR_LOG}`,
    `        }`,
    `      }`,
  ];
}

/** Transactional-outbox tier (docs/channels.md): events carried
 *  by a channel with `retention: log | work` are recorded in `_outbox`
 *  (same control-flow point the inline dispatch sat at) instead of being
 *  dispatched in-process; `startOutboxRelay` drains the pending rows
 *  (undispatched, not dead) through the in-process dispatcher — at-least-once,
 *  so consumers must tolerate redelivery.  A row whose attempts reach
 *  maxAttempts is stamped `deadAt` (it leaves the poll) and logs
 *  `event_dead_lettered` once; dispatched rows older than the retention window
 *  are purged every few minutes, dead ones never.
 *
 *  `usingMikro` swaps the store for the EntityManager + `LoomOutboxRow`
 *  EntitySchema (M-T6.23) — same table, same at-least-once contract,
 *  same `__eventId` marker threaded onto the redelivered event. */
function emitOutboxMachinery(
  tables: SystemTables,
  durable: ReadonlySet<string>,
  usingMikro = false,
  carriesOrigin = false,
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  contexts: readonly BoundedContextIR[] = [],
  sys?: SystemIR,
): string[] {
  // The outbox row payload: the event, plus its origin under the reserved
  // key when the deployable carries auth (ruling D1).  An event raised across
  // tenants keeps the origin it was raised with (`crossOrgEmits`).
  const crossOrg = carriesOrigin && sys !== undefined && systemHasCrossOrgEmits(sys);
  const raised = crossOrg
    ? `${ref(tsNamed(authModule("middleware"), "raisedOrigin"))}(event)`
    : "currentEventOrigin()";
  // A tenant-less event carries no tenant: its relayed reaction runs tenant-less.
  const orgless = carriesOrigin && sys !== undefined ? orglessEventNames(sys) : new Set<string>();
  const shared = [...durable].filter((t) => orgless.has(t)).sort();
  const originOf =
    shared.length === 0
      ? raised
      : `(${JSON.stringify(shared)}.includes(event.type) ? ${ref(tsNamed(authModule("middleware"), "orglessOrigin"))}(${raised}) : ${raised})`;
  const captured = carriesOrigin
    ? `{ ...event, ${DELIVERY_ENVELOPE.originKey}: ${originOf} }`
    : "event";
  // The relay's delivery of one drained row: the origin is split back off the
  // payload and the dispatch runs inside its system principal's frame.
  const redeliver = (indent: string): string[] =>
    carriesOrigin
      ? [
          `${indent}const { ${DELIVERY_ENVELOPE.originKey}: origin, ...payload } = row.payload as Record<string, unknown> & {`,
          `${indent}  ${DELIVERY_ENVELOPE.originKey}?: EventOrigin | null;`,
          `${indent}};`,
          `${indent}await runAsEventOrigin(origin, () =>`,
          `${indent}  inner.dispatch({ ...reviveRelayed(row.type, payload), ${DELIVERY_ENVELOPE.eventIdKey}: row.id } as unknown as Events.DomainEvent),`,
          `${indent});`,
        ]
      : [
          `${indent}await inner.dispatch({ ...reviveRelayed(row.type, row.payload as Record<string, unknown>), ${DELIVERY_ENVELOPE.eventIdKey}: row.id } as unknown as Events.DomainEvent);`,
        ];
  const types = [...durable].sort().map((t) => JSON.stringify(t));
  const out: string[] = [];
  // A drained row's payload is the event as JSON: its datetimes, money and
  // value objects come back as their wire form, so each durable event is
  // revived to its declared field types before a listener sees it.
  out.push(
    `function reviveRelayed(type: string, payload: Record<string, unknown>): Record<string, unknown> {`,
    `  switch (type) {`,
    ...[...durable]
      .sort()
      .map(
        (t) =>
          `    case ${JSON.stringify(t)}: return ${reviveEventTs(t, "payload", contexts)} as unknown as Record<string, unknown>;`,
      ),
    `    default: return payload;`,
    `  }`,
    `}`,
    "",
  );
  out.push(
    `export const DURABLE_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${types.join(", ")}]);`,
  );
  out.push(``);
  out.push(...emitOutboxRetention());
  out.push(``);
  if (usingMikro) {
    out.push(...emitMikroOutboxMachinery(captured, redeliver));
    return out;
  }
  out.push(...emitDeliveryTable(delivery, carriesOrigin, originOf));
  out.push(``);
  out.push(`export function createOutboxDispatcher(`);
  out.push(`  db: ${TT.NodePgDatabase}<typeof schema>,`);
  out.push(`  inner: ${TT.DomainEventDispatcher},`);
  out.push(`): ${TT.DomainEventDispatcher} {`);
  out.push(`  return {`);
  out.push(`    async dispatch(event: Events.DomainEvent): Promise<void> {`);
  out.push(`      if (DURABLE_EVENT_TYPES.has(event.type)) {`);
  out.push(`        const rows = deliveryRowsOf(event);`);
  out.push(`        if (rows.length > 0) await db.insert(schema.${OUTBOX}).values(rows);`);
  out.push(`        return; // the relay delivers`);
  out.push(`      }`);
  out.push(`      await inner.dispatch(event);`);
  out.push(`    },`);
  // The TRANSACTIONAL capture seam: the repository calls this from inside its
  // save transaction with that transaction's handle, so the delivery rows
  // commit with the aggregate rows and roll back with them.  The `dispatch`
  // arm above is the non-transactional fallback.
  out.push(
    `    async recordDurable(events: readonly Events.DomainEvent[], tx: unknown): Promise<Events.DomainEvent[]> {`,
  );
  out.push(
    `      const rows = events.filter((e) => DURABLE_EVENT_TYPES.has(e.type)).flatMap((e) => deliveryRowsOf(e));`,
  );
  out.push(`      if (rows.length > 0) {`);
  out.push(`        const txDb = tx as ${TT.NodePgDatabase}<typeof schema>;`);
  out.push(`        await txDb.insert(schema.${OUTBOX}).values(rows);`);
  out.push(`      }`);
  out.push(`      return events.filter((e) => !DURABLE_EVENT_TYPES.has(e.type));`);
  out.push(`    },`);
  out.push(`  };`);
  out.push(`}`);
  out.push(``);
  out.push(...emitDeliveryRelay(tables, carriesOrigin, relayIsolations(delivery, contexts, sys)));
  return out;
}

/** The capture half of the delivery plan: per durable event type, the rows
 *  `deliveryRows` (`src/ir/plan/delivery.ts`) says its commit writes — one
 *  per listener or channel, with the listener's order key read off the event
 *  — and the destination whose row also streams the browser frame.  Every row
 *  of one raise shares one message id: the inbox claim key. */
function emitDeliveryTable(
  delivery: ReadonlyMap<string, readonly DeliveryRow[]>,
  carriesOrigin: boolean,
  /** The expression reading a captured event's origin. */
  originOf = "currentEventOrigin()",
): string[] {
  const out: string[] = [];
  out.push(`type DeliveryTarget = {`);
  out.push(`  kind: "listener" | "channel";`);
  out.push(`  destination: string;`);
  out.push(`  key?: (event: Events.DomainEvent) => unknown;`);
  out.push(`};`);
  out.push(``);
  out.push(`/** The rows each durable event writes, one per listener or channel. */`);
  out.push(`const DELIVERY_TARGETS: Readonly<Record<string, readonly DeliveryTarget[]>> = {`);
  for (const [event, rows] of [...delivery].sort(([a], [b]) => a.localeCompare(b))) {
    if (rows.length === 0) continue;
    out.push(`  ${event}: [`);
    for (const r of rows) {
      const key = r.orderKey ? `, key: ${renderDeliveryKey(r.orderKey, event)}` : "";
      out.push(
        `    { kind: ${JSON.stringify(r.kind)}, destination: ${JSON.stringify(r.destination)}${key} },`,
      );
    }
    out.push(`  ],`);
  }
  out.push(`};`);
  out.push(``);
  out.push(`/** The destination whose row also streams the browser frame. */`);
  out.push(`const FRAME_DESTINATION: Readonly<Record<string, string>> = {`);
  for (const [event, rows] of [...delivery].sort(([a], [b]) => a.localeCompare(b))) {
    const frame = frameDestination(rows);
    if (frame !== undefined) out.push(`  ${event}: ${JSON.stringify(frame)},`);
  }
  out.push(`};`);
  out.push(``);
  out.push(`function deliveryRowsOf(event: Events.DomainEvent) {`);
  out.push(`  const messageId = randomUUID();`);
  if (carriesOrigin) {
    out.push(`  const origin = ${originOf};`);
    out.push(`  const payload = { ...event, ${DELIVERY_ENVELOPE.originKey}: origin };`);
  } else {
    out.push(`  const payload = event;`);
  }
  out.push(`  return (DELIVERY_TARGETS[event.type] ?? []).map((t) => {`);
  out.push(`    const key = t.key?.(event);`);
  out.push(`    return {`);
  out.push(`      type: event.type,`);
  out.push(`      payload,`);
  out.push(`      messageId,`);
  out.push(`      kind: t.kind,`);
  out.push(`      destination: t.destination,`);
  out.push(`      orderKey: key === undefined || key === null ? null : String(key),`);
  if (carriesOrigin) {
    out.push(`      tenant: origin?.tenant ?? null,`);
    out.push(`      origin,`);
  }
  out.push(`    };`);
  out.push(`  });`);
  out.push(`}`);
  return out;
}

/** A listener's order key as a function of the raised event. */
function renderDeliveryKey(key: ListenerOrderKey, event: string): string {
  const param = key.kind === "field" ? key.param : "e";
  const body =
    key.kind === "field" ? `${param}.${key.field}` : renderExprWithParams(key.expr, new Map());
  const bound = key.kind === "expr" ? exprParamNames(key.expr) : [param];
  return `(__e) => { ${bound.map((b) => `const ${b} = __e as Events.${event};`).join(" ")} return ${body}; }`;
}

/** The parameter names an order-key expression reads (the listener's event
 *  binding), each bound to the raised event. */
function exprParamNames(e: ExprIR): string[] {
  const names = new Set<string>();
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "param") names.add(x.name);
  });
  return [...names];
}

/** The isolation level each listener destination's workflow pins, as the pg
 *  spelling, read through the same `bodyIsolation` the inline reactor opens
 *  its transaction with; destinations on the connection default are absent. */
function relayIsolations(
  delivery: ReadonlyMap<string, readonly DeliveryRow[]>,
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
): Map<string, string> {
  const levels = new Map<string, string>();
  for (const rows of delivery.values()) {
    for (const row of rows) {
      const name = row.kind === "listener" ? row.subscription?.workflow : undefined;
      if (!name) continue;
      const ctx = contexts.find((c) => c.workflows.some((w) => w.name === name));
      const wf = ctx?.workflows.find((w) => w.name === name);
      if (!ctx || !wf) continue;
      const level = bodyIsolation({ kind: "reaction", wf }, ctx, sys).level;
      if (level) levels.set(row.destination, pgIsolationLevel(level));
    }
  }
  return levels;
}

/** The relay: one row per transaction, claimed with the plan's per-key pick
 *  (`deliveryPickSql`), delivered inside a savepoint to the one listener or
 *  channel the row names, and marked done in the same transaction — so a
 *  listener's effects, its inbox claim and the done mark commit together.  A
 *  failure rolls the savepoint back, spends an attempt and backs the row off;
 *  at `maxAttempts` the row parks (`dead_at`), holding back later rows of its
 *  key for that destination only.  A row with no destination (written before
 *  the delivery columns) parks at once.  `chain` builds the in-process
 *  dispatcher over the transaction handle the row is delivered in.
 *
 *  A listener whose workflow pins an isolation level cannot run in the pick's
 *  transaction (a level is fixed when a transaction begins), so that pick ends
 *  without delivering and the one row is re-claimed by id in a transaction
 *  opened at the level, where it is delivered and settled the same way. */
function emitDeliveryRelay(
  tables: SystemTables,
  carriesOrigin: boolean,
  isolations: ReadonlyMap<string, string>,
): string[] {
  const out: string[] = [];
  out.push(`type OutboxClaim = {`);
  out.push(`  id: string;`);
  out.push(`  type: string;`);
  out.push(`  payload: Record<string, unknown>;`);
  out.push(`  message_id: string;`);
  out.push(`  destination: string;`);
  out.push(`  attempts: number;`);
  out.push(`};`);
  out.push(``);
  out.push(`const PICK_DELIVERY = ${JSON.stringify(deliveryPickSql("1", tables))};`);
  out.push(`const PARK_UNDESTINED = ${JSON.stringify(parkUndestinedSql(tables))};`);
  const pinned = [...isolations].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  if (pinned.length > 0) {
    out.push(
      `const [CLAIM_HEAD, CLAIM_TAIL] = ${JSON.stringify(deliveryClaimByIdSql(tables))}.split("$1");`,
    );
    out.push(`/** The isolation level the workflow of a listener destination pins. */`);
    out.push(
      `const DESTINATION_ISOLATION: Record<string, "read uncommitted" | "read committed" | "repeatable read" | "serializable"> = {`,
    );
    for (const [dest, level] of pinned)
      out.push(`  ${JSON.stringify(dest)}: ${JSON.stringify(level)},`);
    out.push(`};`);
  }
  out.push(``);
  out.push(`export function startOutboxRelay(`);
  out.push(`  db: ${TT.NodePgDatabase}<typeof schema>,`);
  out.push(
    `  chain: ${TT.DomainEventDispatcher} | ((handle: ${TT.NodePgDatabase}<typeof schema>) => ${TT.DomainEventDispatcher}),`,
  );
  out.push(`  opts: { intervalMs?: number; maxAttempts?: number; batchSize?: number } = {},`);
  out.push(`): () => void {`);
  out.push(...relayOptionLines());
  out.push(`  const retentionMs = outboxRetentionDays() * 86_400_000;`);
  out.push(`  let lastPurge = Date.now();`);
  out.push(`  let draining = false;`);
  out.push(`  const chainOver = typeof chain === "function" ? chain : () => chain;`);
  out.push(`  type Handle = ${TT.NodePgDatabase}<typeof schema>;`);
  out.push(
    `  /** Delivers one claimed row inside the given transaction and settles it; resolves to the`,
  );
  out.push(`   *  broker outage that halts the pass, if any. */`);
  out.push(`  const deliver = async (tx: Handle, row: OutboxClaim): Promise<unknown> => {`);
  out.push(`    try {`);
  out.push(`      await tx.transaction(async (sp) => {`);
  const fields = [
    `${DELIVERY_ENVELOPE.eventIdKey}: row.message_id`,
    `${DELIVERY_ENVELOPE.destinationKey}: row.destination`,
    `${DELIVERY_ENVELOPE.frameKey}: FRAME_DESTINATION[row.type] === row.destination`,
  ].join(", ");
  if (carriesOrigin) {
    out.push(
      `        const { ${DELIVERY_ENVELOPE.originKey}: origin, ...payload } = row.payload as Record<string, unknown> & {`,
    );
    out.push(`          ${DELIVERY_ENVELOPE.originKey}?: EventOrigin | null;`);
    out.push(`        };`);
    out.push(`        await runAsEventOrigin(origin, () =>`);
    out.push(
      `          chainOver(sp as unknown as Handle).dispatch({ ...reviveRelayed(row.type, payload), ${fields} } as unknown as Events.DomainEvent),`,
    );
    out.push(`        );`);
  } else {
    out.push(
      `        await chainOver(sp as unknown as Handle).dispatch({ ...reviveRelayed(row.type, row.payload as Record<string, unknown>), ${fields} } as unknown as Events.DomainEvent);`,
    );
  }
  out.push(`      });`);
  out.push(
    `      await tx.update(schema.${OUTBOX}).set({ dispatchedAt: new Date() }).where(eq(schema.${OUTBOX}.id, row.id));`,
  );
  out.push(`    } catch (err) {`);
  out.push(`      if (err instanceof Error && err.name === "BrokerUnavailableError") return err;`);
  out.push(`      const attempts = row.attempts + 1;`);
  out.push(`      const dead = attempts >= maxAttempts;`);
  out.push(`      const retryDelayMs = ${T.backoffMs}(intervalMs, attempts);`);
  out.push(`      const error = err instanceof Error ? err.message : String(err);`);
  out.push(
    `      await tx.update(schema.${OUTBOX}).set({ attempts, deadAt: dead ? new Date() : null, nextAttemptAt: dead ? null : new Date(Date.now() + retryDelayMs), lastError: error }).where(eq(schema.${OUTBOX}.id, row.id));`,
  );
  out.push(`      if (dead) {`);
  out.push(
    `        baseLogger.warn({ event: "event_dead_lettered", id: row.id, type: row.type, destination: row.destination, attempts, error });`,
  );
  out.push(`      }`);
  out.push(`    }`);
  out.push(`    return undefined;`);
  out.push(`  };`);
  out.push(`  const drain = async (): Promise<boolean> => {`);
  out.push(`    if (draining) return true;`);
  out.push(`    draining = true;`);
  out.push(`    try {`);
  out.push(
    ...outboxPurgeStep(
      `db.delete(schema.${OUTBOX}).where(lt(schema.${OUTBOX}.dispatchedAt, cutoff))`,
    ),
  );
  out.push(`      await db.execute(sql.raw(PARK_UNDESTINED));`);
  out.push(`      for (let taken = 0; taken < batchSize; taken++) {`);
  out.push(`        let halted: unknown;`);
  out.push(`        let more = true;`);
  if (pinned.length > 0)
    out.push(
      `        let pinnedRow: { id: string; level: (typeof DESTINATION_ISOLATION)[string] } | undefined;`,
    );
  out.push(`        await db.transaction(async (tx) => {`);
  out.push(`          const picked = await tx.execute(sql.raw(PICK_DELIVERY));`);
  out.push(`          const row = picked.rows[0] as OutboxClaim | undefined;`);
  out.push(`          if (row === undefined) {`);
  out.push(`            more = false;`);
  out.push(`            return;`);
  out.push(`          }`);
  if (pinned.length > 0) {
    out.push(`          const level = DESTINATION_ISOLATION[row.destination];`);
    out.push(`          if (level !== undefined) {`);
    out.push(`            pinnedRow = { id: row.id, level };`);
    out.push(`            return;`);
    out.push(`          }`);
  }
  out.push(`          halted = await deliver(tx as unknown as Handle, row);`);
  out.push(`        });`);
  if (pinned.length > 0) {
    out.push(`        if (pinnedRow) {`);
    out.push(`          const { id, level } = pinnedRow;`);
    out.push(`          await db.transaction(async (tx) => {`);
    out.push(
      `            const claimed = await tx.execute(sql.join([sql.raw(CLAIM_HEAD), sql.param(id), sql.raw(CLAIM_TAIL)], sql.raw("")));`,
    );
    out.push(`            const row = claimed.rows[0] as OutboxClaim | undefined;`);
    out.push(
      `            if (row !== undefined) halted = await deliver(tx as unknown as Handle, row);`,
    );
    out.push(`          }, { isolationLevel: level });`);
    out.push(`        }`);
  }
  out.push(`        if (halted) throw halted;`);
  out.push(`        if (!more) break;`);
  out.push(`      }`);
  // While the relay runs, its parked rows are counted on each scrape.
  const tail = relayPassTail();
  tail.pop();
  out.push(
    ...tail,
    `  const untrackParked = ${T.trackParkedDeliveries}(async () => {`,
    `    const parked = await db.execute(sql.raw(${JSON.stringify(parkedCountSql(tables))}));`,
    `    return parked.rows as unknown as { listener: string; count: number }[];`,
    `  });`,
    `  const stop = ${T.startRelayLoop}(drain, intervalMs);`,
    `  return () => {`,
    `    untrackParked();`,
    `    stop();`,
    `  };`,
  );
  out.push(`}`);
  return out;
}

/** The `persistence: mikroorm` half of the outbox tier (M-T6.23).
 *
 *  Same two exports, same signatures modulo the `db` handle (EntityManager),
 *  same wire contract — only the store differs:
 *    - capture: `em.nativeInsert(LoomOutboxRow, …)` on a fork that KEEPS the
 *      ambient transaction context, so the row commits with the aggregate save
 *      when the route opened one (the drizzle path gets this by inserting on
 *      the same `db` handle).  The id / occurredAt / attempts are filled here
 *      because the mikro-owned schema carries no column defaults.
 *    - drain: `em.find` on the same undispatched-and-not-exhausted predicate,
 *      `occurredAt` ascending, `nativeUpdate` to mark dispatched / bump the
 *      attempt counter.  A FRESH fork per drain — the relay outlives every
 *      request, so a reused EntityManager's identity map would grow unbounded. */
function emitMikroOutboxMachinery(
  captured: string,
  redeliver: (indent: string) => string[],
): string[] {
  const ROW = MIKRO_OUTBOX_ROW_CLASS;
  return [
    `export function createOutboxDispatcher(`,
    `  db: ${TT.EntityManager},`,
    `  inner: ${TT.DomainEventDispatcher},`,
    `): ${TT.DomainEventDispatcher} {`,
    `  return {`,
    `    async dispatch(event: Events.DomainEvent): Promise<void> {`,
    `      if (DURABLE_EVENT_TYPES.has(event.type)) {`,
    `        await db.fork({ keepTransactionContext: true }).insert(${ROW}, {`,
    `          id: randomUUID(),`,
    `          occurredAt: new Date(),`,
    `          type: event.type,`,
    `          payload: ${captured},`,
    `          dispatchedAt: null,`,
    `          attempts: 0,`,
    `          deadAt: null,`,
    `        });`,
    `        return; // the relay delivers`,
    `      }`,
    `      await inner.dispatch(event);`,
    `    },`,
    // The TRANSACTIONAL capture seam — the mikro twin of the drizzle
    // `recordDurable` above.  The `dispatch` arm's `keepTransactionContext`
    // fork only JOINS an AMBIENT transaction, and an ordinary mutation route
    // opens none (only the audited / provenanced routes do), so the outbox row
    // committed on its own: a crash between the aggregate's commit and that
    // insert dropped a durable event with no trace, while the drizzle sibling
    // has always written the row on the save transaction's own handle.  `tx` is
    // the forked EntityManager `em.transactional(...)` hands its callback, so
    // the insert lands in the same transaction as the aggregate rows.
    `    async recordDurable(events: readonly Events.DomainEvent[], tx: unknown): Promise<Events.DomainEvent[]> {`,
    `      const durable = events.filter((e) => DURABLE_EVENT_TYPES.has(e.type));`,
    `      const txEm = tx as ${TT.EntityManager};`,
    `      for (const event of durable) {`,
    `        await txEm.insert(${ROW}, {`,
    `          id: randomUUID(),`,
    `          occurredAt: new Date(),`,
    `          type: event.type,`,
    `          payload: ${captured},`,
    `          dispatchedAt: null,`,
    `          attempts: 0,`,
    `          deadAt: null,`,
    `        });`,
    `      }`,
    `      return events.filter((e) => !DURABLE_EVENT_TYPES.has(e.type));`,
    `    },`,
    `  };`,
    `}`,
    ``,
    `export function startOutboxRelay(`,
    `  db: ${TT.EntityManager},`,
    `  inner: ${TT.DomainEventDispatcher},`,
    `  opts: { intervalMs?: number; maxAttempts?: number; batchSize?: number } = {},`,
    `): () => void {`,
    ...relayOptionLines(),
    `  const retentionMs = outboxRetentionDays() * 86_400_000;`,
    `  let lastPurge = Date.now();`,
    `  let draining = false;`,
    `  const drain = async (): Promise<boolean> => {`,
    `    if (draining) return true;`,
    `    draining = true;`,
    `    try {`,
    `      const em = db.fork();`,
    ...outboxPurgeStep(`em.nativeDelete(${ROW}, { dispatchedAt: { $lt: cutoff } })`),
    // The pass claims its batch (FOR UPDATE SKIP LOCKED) inside one
    // transaction, exactly like the drizzle relay above.
    `      let halted: unknown;`,
    `      await em.transactional(async (tx) => {`,
    `        const rows = await tx.find(`,
    `          ${ROW},`,
    `          { dispatchedAt: null, deadAt: null },`,
    `          { orderBy: { occurredAt: "asc" }, limit: batchSize, lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE },`,
    `        );`,
    `        for (const row of rows) {`,
    `          try {`,
    // The outbox row id rides on the dispatched event as its event id, so
    // every consumer's inbox claim no-ops on redelivery — identical to the
    // drizzle relay above.
    ...redeliver("            "),
    `            await tx.nativeUpdate(${ROW}, { id: row.id }, { dispatchedAt: new Date() });`,
    `          } catch (err) {`,
    RELAY_HALT_ON_BROKER_DOWN,
    `            const attempts = row.attempts + 1;`,
    `            const dead = attempts >= maxAttempts;`,
    `            const error = err instanceof Error ? err.message : String(err);`,
    `            await tx.nativeUpdate(${ROW}, { id: row.id }, { attempts, deadAt: dead ? new Date() : null, lastError: error });`,
    `            if (dead) {`,
    `              baseLogger.warn({ event: "event_dead_lettered", id: row.id, type: row.type, attempts, error });`,
    `            }`,
    `          }`,
    `        }`,
    `      });`,
    `      if (halted) throw halted;`,
    ...relayPassTail(),
    `}`,
  ];
}

/** How `loadX` / `saveX` address one instance row: by the correlation key, or
 *  by (tenant, correlation key) when the rows are tenant-scoped. */
function instanceKey(
  wf: WorkflowIR,
  table: string,
): { param: string[]; where: string; mikro: string; target: string } {
  const corr = wf.correlationField as string;
  const scope = workflowInstanceRowScope(wf);
  if (!scope) {
    return {
      param: [],
      where: `eq(${table}.${corr}, key)`,
      mikro: `{ ${corr}: key }`,
      target: `${table}.${corr}`,
    };
  }
  return {
    param: [`  tenant: string,`],
    where: `${TS.and}(${TS.eq}(${table}.${corr}, key), ${TS.eq}(${table}.${scope.field}, tenant))`,
    mikro: `{ ${corr}: key, ${scope.field}: tenant }`,
    target: `[${table}.${scope.field}, ${table}.${corr}]`,
  };
}

/** The tenant a body starts or continues an instance in: the dispatching
 *  frame's, the request's for a command and the event's for a trigger. */
function instanceTenantExpr(): string {
  return `${TS.currentEventOrigin}()?.tenant ?? ${JSON.stringify(INSTANCE_NO_TENANT)}`;
}

/** The name of a workflow's `loadX` / `saveX` helper, or of `rowOfX`, its state
 *  in domain form as the row it is stored as.  A body that binds the
 *  helper's own name would shadow it at the call, so there the helper gives way. */
function stateHelper(verb: "load" | "save" | "rowOf", wf: WorkflowIR): string {
  const name = `${verb}${DOMAIN_NAMES.ts.type(wf.name)}`;
  const entries = [...wf.creates, ...wf.subscriptions];
  const taken = new Set([
    ...namesBound([wf.statements, ...entries.map((e) => e.statements)]),
    ...[wf, ...wf.creates].flatMap((e) => e.params.map((p) => p.name)),
    ...wf.subscriptions.map((o) => o.param),
  ]);
  return taken.has(name) ? `__${name}` : name;
}

/** `loadX` / `saveX` for a workflow's persisted correlation row, plus the row
 *  type.  `loadX` reads by the correlation column; `saveX` upserts on it.
 *  Keyed off the Drizzle table the schema emitter produces (PR #991). */
function emitWorkflowStateHelpers(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  usingMikro = false,
): string[] {
  const T = DOMAIN_NAMES.ts.type(wf.name);
  const table = `schema.${DOMAIN_NAMES.ts.stem(plural(wf.name))}`;
  const dbType = wfDbType(usingMikro);
  const codec = codecStateFields(wf, ctx);
  if (codec.length > 0) return emitCodecStateHelpers(wf, codec, usingMikro, ctx);
  const key = instanceKey(wf, table);
  if (usingMikro) {
    // MikroORM store: the correlation Row IS the state type; load reads by the
    // correlation PK (`findOne`), save upserts on it (`em.upsert`).
    const rowClass = mikroWorkflowRowClass(wf);
    return [
      `type ${T}State = ${rowClass};`,
      `async function ${stateHelper("load", wf)}(`,
      `  db: ${dbType},`,
      `  key: string,`,
      ...key.param,
      `): Promise<${T}State | undefined> {`,
      `  const row = await db.findOne(${rowClass}, ${key.mikro});`,
      `  return row ?? undefined;`,
      `}`,
      `async function ${stateHelper("save", wf)}(db: ${dbType}, state: ${T}State): Promise<void> {`,
      `  await db.upsert(${rowClass}, state);`,
      `}`,
    ];
  }
  return [
    `type ${T}State = typeof ${table}.$inferInsert;`,
    `async function ${stateHelper("load", wf)}(`,
    `  db: ${dbType},`,
    `  key: string,`,
    ...key.param,
    `): Promise<${T}State | undefined> {`,
    `  const rows = await db.select().from(${table}).where(${key.where}).limit(1);`,
    `  return rows[0];`,
    `}`,
    `async function ${stateHelper("save", wf)}(db: ${dbType}, state: ${T}State): Promise<void> {`,
    `  await db.insert(${table}).values(state).onConflictDoUpdate({ target: ${key.target}, set: state });`,
    `}`,
  ];
}

/** A state field whose STORED form differs from its DOMAIN form: a `numeric`
 *  column reads back as a string while a `money` is a `Decimal` and a `decimal`
 *  a number, and a value object is its leaf columns.  The body computes on the
 *  domain form (`state.credit.minus(…)`), so a row loaded raw breaks the first
 *  handler that touches the field. */
function isCodecState(t: TypeIR, ctx: BoundedContextIR): boolean {
  if (t.kind === "optional") return isCodecState(t.inner, ctx);
  const scalar = t.kind === "array" ? t.element : t;
  if (scalar.kind === "primitive") return scalar.name === "money" || scalar.name === "decimal";
  return isFlattenedValueObject(t, ctx);
}

function codecStateFields(wf: WorkflowIR, ctx: BoundedContextIR): FieldIR[] {
  return (wf.stateFields ?? []).filter(
    (f) => f.name !== wf.correlationField && isCodecState(f.type, ctx),
  );
}

/** `loadX` / `saveX` for a state row holding fields whose stored form differs
 *  (`isCodecState`): the in-memory state is the DOMAIN form, converted at the
 *  persistence boundary exactly as a repository converts an aggregate's row.
 *  Load builds a fresh object rather than mutating the row: under MikroORM the
 *  row is the managed entity, and a `Decimal` written into it would ride the
 *  identity map into every later read of the instance. */
function emitCodecStateHelpers(
  wf: WorkflowIR,
  codec: readonly FieldIR[],
  usingMikro: boolean,
  ctx: BoundedContextIR,
): string[] {
  const T = DOMAIN_NAMES.ts.type(wf.name);
  const table = `schema.${DOMAIN_NAMES.ts.stem(plural(wf.name))}`;
  const dbType = wfDbType(usingMikro);
  const rowType = usingMikro ? mikroWorkflowRowClass(wf) : `typeof ${table}.$inferInsert`;
  const domainType = (f: FieldIR): string =>
    f.type.kind === "optional"
      ? `${renderTsType(f.type.inner)} | null`
      : `${renderTsType(f.type)}${f.optional ? " | null" : ""}`;
  const key = instanceKey(wf, table);
  const stored = codec.flatMap((f) => projectFieldEntries(f, "state", ctx));
  const names = codec.map((f) => f.name);
  const omitted = stored.map((e) => JSON.stringify(e.fieldName)).join(" | ");
  const loadEntries = codec.map((f) => `${f.name}: ${hydrateFieldExpr(f, "row", ctx)}`).join(", ");
  // A value object's own key names no column.
  const objects = names.filter((n) => !stored.some((e) => e.fieldName === n));
  const rest =
    objects.length > 0
      ? [`  const { ${objects.map((n) => `${n}: _${n}`).join(", ")}, ...rest } = state;`]
      : [];
  const read = usingMikro
    ? [`  const row = await db.findOne(${mikroWorkflowRowClass(wf)}, ${key.mikro});`]
    : [
        `  const rows = await db.select().from(${table}).where(${key.where}).limit(1);`,
        `  const row = rows[0];`,
      ];
  const write = usingMikro
    ? [`  await db.upsert(${mikroWorkflowRowClass(wf)}, row);`]
    : [
        `  await db.insert(${table}).values(row).onConflictDoUpdate({ target: ${key.target}, set: row });`,
      ];
  return [
    `type ${T}State = Omit<${rowType}, ${omitted}> & { ${codec.map((f) => `${f.name}: ${domainType(f)}`).join("; ")} };`,
    `async function ${stateHelper("load", wf)}(`,
    `  db: ${dbType},`,
    `  key: string,`,
    ...key.param,
    `): Promise<${T}State | undefined> {`,
    ...read,
    `  return row ? { ...row, ${loadEntries} } : undefined;`,
    `}`,
    `function ${stateHelper("rowOf", wf)}(state: ${T}State): ${rowType} {`,
    ...rest,
    `  return { ...${rest.length > 0 ? "rest" : "state"}, ${stored.map((e) => `${e.fieldName}: ${e.expr}`).join(", ")} };`,
    `}`,
    `async function ${stateHelper("save", wf)}(db: ${dbType}, state: ${T}State): Promise<void> {`,
    `  const row = ${stateHelper("rowOf", wf)}(state);`,
    ...write,
    `}`,
  ];
}

/** The object literal that allocates a fresh workflow instance: the correlation
 *  key plus a typed default for each required (non-optional) non-key saga state
 *  field, so the literal satisfies the state's type.  An optional field is
 *  omitted (a nullable column), or `null` when the state holds its domain form. */
function allocateLiteral(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  opts: { keyExpr?: string; usingMikro?: boolean } = {},
): string {
  const corr = wf.correlationField as string;
  // `__key` on the reactor path (it binds one); the command route allocates
  // straight off the correlation param local, which is already domain-typed.
  const parts = [`${corr}: ${opts.keyExpr ?? "__key"}`];
  const required = requiredStateFields(wf);
  for (const f of required) {
    parts.push(`${f.name}: ${defaultLiteralFor(f.type, ctx)}`);
  }
  // `__tenant` is the tenant the load was keyed by.
  const scope = workflowInstanceRowScope(wf);
  if (scope) parts.push(`${scope.field}: __tenant`);
  // An absent value is null in the domain form, and in the Row class a MikroORM
  // state is, which declares its nullable columns.
  const nullable = opts.usingMikro ? (wf.stateFields ?? []) : codecStateFields(wf, ctx);
  for (const f of nullable) {
    if (f.name !== corr && f.name !== scope?.field && !required.includes(f))
      parts.push(`${f.name}: null`);
  }
  return `{ ${parts.join(", ")} }`;
}

/** A backend-zero literal for a required saga-state field, matching the
 *  in-memory state type: numeric integers and `decimal` → `0`, money → a zero
 *  `Decimal`, bool → `false`, datetime → `new Date()`, json → `{}`, everything
 *  textual (string / guid / id) → `""`, arrays → `[]`.
 *
 *  An ENUM column is the one case `""` gets wrong.  Drizzle types a pg enum as
 *  the literal union of its members, so `""` is not assignable to it and the
 *  allocate literal fails to type-check (TS2345) the moment a saga's state
 *  carries an enum — the same `.ddd` shape that used to fail earlier, at
 *  TS2304, for the unbound `<Enum>Schema` (#2864 D4).  The FIRST declared
 *  member is the zero: an enum's declaration order is its author-stated
 *  ordering, and the allocate literal is immediately overwritten by the
 *  `create` body's own assignment (`claimState := Filed`) before the row is
 *  ever saved, so this is a type-level placeholder, not a persisted default. */
function defaultLiteralFor(t: TypeIR, ctx: BoundedContextIR): string {
  const z = stateZero(t, ctx);
  switch (z.kind) {
    case "int":
    case "long":
    // The saga state holds the DOMAIN form (`emitCodecStateHelpers`).
    case "decimal":
      return "0";
    case "money":
      return numericEncode(TS_NUMERIC, "money", "repo-read", `"0"`);
    case "bool":
      return "false";
    case "datetime":
      return "new Date()";
    case "date":
      return tsTodayCalendarDate();
    case "json":
      return "{}";
    case "array":
      return "[]";
    case "enum":
      return z.first !== undefined ? JSON.stringify(z.first) : `""`;
    case "valueobject": {
      // Built as a stored one is: a zero need not satisfy its invariants.
      const vo = findValueObjectInScope(ctx, z.name);
      const args = (vo?.fields ?? []).map((f) =>
        f.optional || f.type.kind === "optional" ? "null" : defaultLiteralFor(f.type, ctx),
      );
      return storedValueObject(vo, z.name, args.join(", "));
    }
    default:
      return `""`;
  }
}

/** The exported handler of a reaction (`reactionBoundary`): it runs
 *  `<fn>Apply` in one transaction, so a failure part-way through the body —
 *  after a loop saved a row, say — rolls every effect back.  The events the
 *  body's saves raise buffer in a deferred dispatcher and go out once the
 *  transaction has committed.  When the workflow claims in the consumer inbox
 *  and the event carries an id, the claim `(workflow:<name>, event_id)` runs
 *  first in the same transaction; a claim that inserts no row is a delivery
 *  already applied, here or on another replica. */
function emitReactionWrapper(
  fn: string,
  tables: SystemTables,
  consumerKey: string | undefined,
  eventName: string,
  paramName: string,
  usingMikro: boolean,
  /** The level the reaction's transaction pins (`bodyIsolation`). */
  isolation?: IsolationLevel,
  /** The workflow's database, on a deployable with several: the reaction takes
   *  its handle through `onDatabase` at entry, so the inbox claim and the body
   *  run on it. */
  database?: string,
): string[] {
  const txOpts = transactionOpts(isolation, usingMikro);
  const out = [
    `export async function ${fn}(`,
    `  ${database === undefined ? "db" : "__given"}: ${wfDbType(usingMikro)},`,
    `  events: ${TT.DomainEventDispatcher},`,
    `  ${paramName}: Events.${eventName},`,
    `): Promise<void> {`,
    ...(database === undefined ? [] : [`  const db = ${ownHandle(database, "__given")};`]),
  ];
  if (consumerKey !== undefined) {
    out.push(
      `  const __eventId = (${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey};`,
    );
  }
  out.push(`  const __deferred = deferredDispatcher(events);`);
  const key = consumerKey !== undefined ? JSON.stringify(consumerKey) : "";
  if (usingMikro) {
    out.push(`  await db.transactional(async (__tx) => {`);
    if (consumerKey !== undefined) {
      out.push(
        `    if (__eventId !== undefined) {`,
        `      const __claimed = await __tx.execute(${JSON.stringify(inboxClaimSql("?", "?", true, tables))}, [${key}, __eventId]);`,
        `      if (__claimed.length === 0) return;`,
        `    }`,
      );
    }
    out.push(`    await ${fn}Apply(__tx, __deferred, ${paramName});`, `  }${txOpts});`);
  } else {
    out.push(
      `  await db.transaction(async (__tx) => {`,
      `    const __db = __tx as unknown as ${TT.NodePgDatabase}<typeof schema>;`,
    );
    if (consumerKey !== undefined) {
      out.push(
        `    if (__eventId !== undefined) {`,
        `      const __claimed = await __db.execute(${T.sql}\`${inboxClaimSql(`\${${key}}`, "${__eventId}", true, tables)}\`);`,
        `      if (__claimed.rows.length === 0) return;`,
        `    }`,
      );
    }
    out.push(`    await ${fn}Apply(__db, __deferred, ${paramName});`, `  }${txOpts});`);
  }
  out.push(`  await __deferred.flush();`, `}`, ``);
  return out;
}

/** What an event-started `create` does when its key already has an instance. */
interface StartedInstance {
  /** The workflow also reacts to the event (`starterSharesEvent`): the start's
   *  own body leaves an existing instance alone. */
  guarded: boolean;
  /** The reactors that continue it (`continuations`), each with the command it
   *  runs in. */
  reactors: readonly { fn: string; command: string | undefined }[];
}

/** The start's early exit when `exists`: the reactors that continue the
 *  instance run in the start's transaction, or, when every reactor reads
 *  another key, the event is not this instance's. */
function continueInstance(
  exists: string,
  started: StartedInstance,
  wf: WorkflowIR,
  eventName: string,
  paramName: string,
): string[] {
  const runs = started.reactors.map(({ fn, command }) => {
    const call = `${fn}Apply(db, events, ${paramName})`;
    return command === undefined
      ? `    await ${call};`
      : `    await ${ref(tsNamed(obsModule("command"), "runCommand"))}(${JSON.stringify(command)}, () => ${call});`;
  });
  return [
    `  if (${exists}) {`,
    ...(runs.length > 0
      ? runs
      : [
          `    ${renderHonoStoreLogCall("eventUnrouted", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
        ]),
    `    return;`,
    `  }`,
  ];
}

/** One reactor / event-create handler.  The inbound event instance binds as
 *  the body's event param directly (it is already domain-typed in-process —
 *  no wire→domain conversion, unlike the HTTP command path); repos are built
 *  on `db` with the re-entrant `events` dispatcher so a body `emit` re-routes
 *  to its own subscribers (choreography chains).
 *
 *  Both forms are **persisted** when the workflow has a correlation field: a
 *  `create` starter loads-or-allocates its row (allocate seeds the correlation
 *  key + typed defaults for required saga state); an `on` reactor routes to the
 *  existing row, or — when none exists for the key — drops the event and logs
 *  `event_unrouted` (a continuation can't run before its start; channels.md
 *  drop+log policy).  Either way the body renders with `this.<stateField>`
 *  reading the row, and the row is saved at exit. */
function emitHandlerFn(
  fn: string,
  tables: SystemTables,
  wf: WorkflowIR,
  trigger: "on" | "create",
  eventName: string,
  paramName: string,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
  ctx: BoundedContextIR,
  started: StartedInstance,
  /** The body is one its workflow's starter runs: `<fn>Apply` alone. */
  continues: boolean,
  /** The handler's consumer-inbox key (`workflowConsumerKey`) when it claims
   *  durably delivered events; absent, it claims nothing. */
  consumerKey: string | undefined,
  /** Source-map — see `emitWorkflowRoute`'s `opFragments`; same
   *  fragment-only discipline, keyed off the SAME `${ctx.name}.${wf.name}`
   *  construct as the workflow's command-route body (a reactor/starter body
   *  belongs to the same workflow). */
  opFragments?: OpFragment[],
  /** `persistence: mikroorm` — the `db` handle is the EntityManager. */
  usingMikro = false,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  /** The level the reaction's transaction pins (`bodyIsolation`). */
  isolation?: IsolationLevel,
  historyContextOf: HistoryContextOf = () => ctx.name,
  /** The workflow's database, on a deployable with several. */
  database?: string,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  tenancy?: Pick<SystemIR, "tenancy">,
  /** A ui listens to this workflow's completion notice. */
  announced = false,
): string[] {
  // The body's emits that raise their event across tenants (`crossOrgEmits`).
  const bodyCrossOrg = tenancy ? crossOrgEmits(tenancy, statements) : NO_CROSS_ORG;
  const out: string[] = [];
  // A durably delivered event is claimed in the consumer inbox in the same
  // transaction as the body's effects (`src/ir/plan/consumer-inbox.ts`): the
  // exported handler opens the transaction and claims, `<fn>Apply` runs the
  // body.  A frame with no event id applies directly.
  // A body's sends join the reaction's transaction: its own `db` / `events`.
  const sendsOfBody = bodySends(statements, { handle: "db", events: "events" }, records, database);
  if (!continues)
    out.push(
      ...emitReactionWrapper(
        fn,
        tables,
        consumerKey,
        eventName,
        paramName,
        usingMikro,
        isolation,
        database,
      ),
    );
  out.push(`async function ${fn}Apply(`);
  out.push(`  db: ${wfDbType(usingMikro)},`);
  out.push(`  events: ${TT.DomainEventDispatcher},`);
  out.push(`  ${paramName}: Events.${eventName},`);
  out.push(`): Promise<void> {`);
  out.push(...bindSystemPrincipal(statements, ctx, records));
  out.push(...portKeyLines(statements, paramName));
  // The reaction's calls to other deployables, and its sends to another
  // database, are keyed under the id of the message that started it, so a
  // redelivery repeats the same keys (`EFFECT_KEY_BASES`).
  if (apiCallSteps(statements).length > 0)
    out.push(
      `  beginEffectKeys((${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? randomUUID());`,
    );
  if (sendsOfBody)
    out.push(
      ...sendKeyLines(
        statements,
        sendsOfBody,
        `(${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? randomUUID()`,
        "  ",
      ),
    );
  const persisted = !isStatelessWorkflow(wf);
  const hasEmit = workflowEmits(statements).length > 0;
  if (hasEmit) out.push(`  const workflowEvents: Events.DomainEvent[] = [];`);
  const noParams = new Map<string, string>();
  let thisName = "this";
  if (persisted) {
    const load = stateHelper("load", wf);
    const stateType = `${DOMAIN_NAMES.ts.type(wf.name)}State`;
    out.push(
      `  const __key = ${renderOrderKey(workflowOrderKey(wf, correlation, paramName) as ListenerOrderKey, noParams)};`,
    );
    const tenantArg = workflowInstanceRowScope(wf) ? ", __tenant" : "";
    if (tenantArg) out.push(`  const __tenant = ${instanceTenantExpr()};`);
    // A row stored before instances carried a tenant is never resumed
    // (`INSTANCE_UNKNOWN_TENANT`); the event that would have continued it says
    // so.
    const unresumed = renderHonoStoreLogCall(
      "instanceUnresumed",
      `workflow: "${wf.name}", event_type: "${eventName}", key: __key`,
    );
    const legacy = `await ${load}(db, __key, ${JSON.stringify(INSTANCE_UNKNOWN_TENANT)})`;
    if (trigger === "create") {
      // Load-or-allocate: a starter creates the instance if its key is new.
      if (started.guarded) {
        out.push(`  const __found = await ${load}(db, __key${tenantArg});`);
        out.push(...continueInstance("__found", started, wf, eventName, paramName));
        if (tenantArg) out.push(`  if (${legacy}) {`, `    ${unresumed}`, `  }`);
        out.push(`  const state: ${stateType} = ${allocateLiteral(wf, ctx, { usingMikro })};`);
      } else if (tenantArg) {
        out.push(`  const __found = await ${load}(db, __key${tenantArg});`);
        out.push(`  if (!__found && (${legacy})) {`);
        out.push(`    ${unresumed}`);
        out.push(`  }`);
        out.push(
          `  const state: ${stateType} = __found ?? ${allocateLiteral(wf, ctx, { usingMikro })};`,
        );
      } else {
        out.push(
          `  const state: ${stateType} = (await ${load}(db, __key)) ?? ${allocateLiteral(wf, ctx, { usingMikro })};`,
        );
      }
    } else {
      // Route-to-existing, else drop + log: a continuation needs a started
      // instance.  `requestLog()` resolves the request-bound logger (the
      // dispatcher runs inside the request that emitted the event).
      out.push(`  const state = await ${load}(db, __key${tenantArg});`);
      out.push(`  if (!state) {`);
      if (tenantArg) out.push(`    if (${legacy}) {`, `      ${unresumed}`, `    }`);
      out.push(
        `    ${renderHonoStoreLogCall("eventUnrouted", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
      );
      out.push(`    return;`);
      out.push(`  }`);
    }
    thisName = "state";
  }
  // A reactor invokes ops inline, so a provenanced write OR an `audited` op-call
  // it makes would be missed — the per-operation route flushes provenance and
  // stages audit, but the reactor's inline path did neither.  Mirror the
  // workflow command path: run the body in a child frame (so the rows record
  // their call-structure scope, parentId chaining to the dispatching request),
  // flush each saved aggregate's lineage, and stage audit for inline audited
  // op-calls (via the target's `audit` context).  Gated so a reactor with
  // neither stays byte-identical (no frame, no flush, no audit).
  const provSaves = saves.filter((s) => {
    const agg = ctx.aggregates.find((a) => a.name === s.aggName);
    return !!agg && agg.operations.some((o) => opHasProvSite(o));
  });
  const auditsOps = callsAuditedOp(ctx, statements);
  const wrapsFrame = provSaves.length > 0 || auditsOps || hasNestedProvSave(ctx, statements);
  const reactorRepos = collectReposFromStmts(statements, saves, ctx);
  const handleOf = repoHandles([statements], [{ name: paramName }]);
  const repoVarByAgg = new Map(reactorRepos.map((r) => [r.aggName, handleOf(r.repoName)]));
  const bi = wrapsFrame ? "    " : "  ";
  if (wrapsFrame) out.push(`  await runInChildContext(async () => {`);
  for (const r of reactorRepos) {
    out.push(`${bi}const ${handleOf(r.repoName)} = new ${r.aggName}Repository(db, events);`);
  }
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    honoWorkflowStmtTarget(
      ctx,
      bodyGatePlan(statements, ctx, "in-process"),
      noParams,
      byIdLoadScope({ statements, savesAtExit: saves }, ctx),
      "db",
      thisName,
      { dbHandle: "db", repoVarByAgg, usingMikro },
      undefined,
      "db",
      sendsOfBody,
      false,
      historyContextOf,
      new Map(),
      true,
      bodyCrossOrg,
      handleOf,
    ),
    bi,
    saves,
  );
  out.push(...stmtChunks.flat());
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) => ls.join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, `${ctx.name}.${wf.name}`),
      });
    }
  }
  // A created parent a later loop writes under is saved ahead of it, with its
  // lineage; only what is still owed follows the body.
  const owed = new Set(savesOwedAtExit(statements, saves).map((s) => s.name));
  for (const save of saves.filter((s) => owed.has(s.name)))
    out.push(`${bi}await ${handleOf(save.repoName)}.save(${DOMAIN_NAMES.ts.binding(save.name)});`);
  out.push(
    ...renderProvFlush(
      provSaves.filter((s) => owed.has(s.name)),
      bi,
      "db",
      usingMikro,
      historyContextOf,
    ),
  );
  if (wrapsFrame) out.push(`  });`);
  if (persisted) out.push(`  await ${stateHelper("save", wf)}(db, state);`);
  if (persisted && announced) out.push(announceInstance(wf, "events", "__key", "__tenant"));
  // A reactor runs inside its consumer-claim transaction: a durable emit's
  // outbox row commits with the reactor's writes, the rest dispatch after.
  if (hasEmit)
    out.push(
      `  workflowEvents.splice(0, workflowEvents.length, ...((await events.recordDurable?.(workflowEvents, db)) ?? workflowEvents));`,
    );
  if (hasEmit) out.push(dispatchWorkflowEvents("  ", bodyCrossOrg.size > 0));
  out.push(`}`);
  return out;
}

/** One reactor / event-create handler for an **event-sourced** workflow
 *  (workflow-and-applier.md A2-S5b).  The saga analogue of an event-sourced
 *  aggregate's command: instead of loading-or-allocating a mutable state row,
 *  it folds the workflow's `<wf>_events` stream into `state` (the appliers),
 *  runs the emit-only body (which reads `state` and orchestrates other
 *  aggregates), then **appends its own emitted events** (those it folds) to the
 *  stream gap-free and re-publishes every emit for choreography.
 *
 *  Mirrors `emitHandlerFn` exactly except the persistence seam: fold-on-load in
 *  place of `loadX`, append-own-events in place of `saveX`.  A `create` starter
 *  folds a possibly-empty stream (initial state); an `on` reactor requires a
 *  non-empty stream (the saga must have started) and otherwise drops + logs
 *  `event_unrouted`.  Own-state is never written via `:=` (the A1 discipline
 *  forbids it — state changes only through folded events). */
function emitEventSourcedHandlerFn(
  fn: string,
  tables: SystemTables,
  wf: WorkflowIR,
  trigger: "on" | "create",
  eventName: string,
  paramName: string,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
  ctx: BoundedContextIR,
  started: StartedInstance,
  /** The body is one its workflow's starter runs: `<fn>Apply` alone. */
  continues: boolean,
  /** Source-map — see `emitWorkflowRoute`'s `opFragments`; same
   *  fragment-only discipline and construct id. */
  opFragments?: OpFragment[],
  /** `persistence: mikroorm` — the `db` handle is the EntityManager. */
  usingMikro = false,
  /** The handler's consumer-inbox key when it claims durably delivered
   *  events: the claim and the stream append commit together. */
  consumerKey?: string,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  /** The level the reaction's transaction pins (`bodyIsolation`). */
  isolation?: IsolationLevel,
  historyContextOf: HistoryContextOf = () => ctx.name,
  /** The workflow's database, on a deployable with several. */
  database?: string,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  tenancy?: Pick<SystemIR, "tenancy">,
  /** A ui listens to this workflow's completion notice. */
  announced = false,
): string[] {
  // The body's emits that raise their event across tenants (`crossOrgEmits`).
  const bodyCrossOrg = tenancy ? crossOrgEmits(tenancy, statements) : NO_CROSS_ORG;
  const out: string[] = [];
  const helpers = esHelperNames(wf);
  // A body's sends join the reaction's transaction: its own `db` / `events`.
  const sendsOfBody = bodySends(statements, { handle: "db", events: "events" }, records, database);
  if (!continues)
    out.push(
      ...emitReactionWrapper(
        fn,
        tables,
        consumerKey,
        eventName,
        paramName,
        usingMikro,
        isolation,
        database,
      ),
    );
  out.push(`async function ${fn}Apply(`);
  out.push(`  db: ${wfDbType(usingMikro)},`);
  out.push(`  events: ${TT.DomainEventDispatcher},`);
  out.push(`  ${paramName}: Events.${eventName},`);
  out.push(`): Promise<void> {`);
  out.push(...bindSystemPrincipal(statements, ctx, records));
  out.push(...portKeyLines(statements, paramName));
  // The reaction's calls to other deployables, and its sends to another
  // database, are keyed under the id of the message that started it, so a
  // redelivery repeats the same keys (`EFFECT_KEY_BASES`).
  if (apiCallSteps(statements).length > 0)
    out.push(
      `  beginEffectKeys((${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? randomUUID());`,
    );
  if (sendsOfBody)
    out.push(
      ...sendKeyLines(
        statements,
        sendsOfBody,
        `(${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? randomUUID()`,
        "  ",
      ),
    );
  out.push(`  const workflowEvents: Events.DomainEvent[] = [];`);
  const noParams = new Map<string, string>();
  out.push(
    `  const __key = ${renderOrderKey(workflowOrderKey(wf, correlation, paramName) as ListenerOrderKey, noParams)};`,
  );
  const tenantArg = workflowInstanceRowScope(wf) ? ", __tenant" : "";
  if (tenantArg) out.push(`  const __tenant = ${instanceTenantExpr()};`);
  out.push(`  const __stream = await ${helpers.load}(db, __key as string${tenantArg});`);
  if (tenantArg) {
    out.push(
      `  if (__stream.length === 0 && (await ${helpers.hasUnscoped}(db, __key as string))) {`,
    );
    out.push(
      `    ${renderHonoStoreLogCall("instanceUnresumed", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
    );
    out.push(`  }`);
  }
  if (trigger === "on") {
    // A continuation needs a started saga — an empty stream means none exists.
    out.push(`  if (__stream.length === 0) {`);
    out.push(
      `    ${renderHonoStoreLogCall("eventUnrouted", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
    );
    out.push(`    return;`);
    out.push(`  }`);
  } else if (started.guarded) {
    out.push(...continueInstance("__stream.length !== 0", started, wf, eventName, paramName));
  }
  out.push(`  const state = ${helpers.fold}(__key as string, __stream);`);
  // `state` is read by the body's `this.<field>` refs (thisName: "state"); a
  // pure-emit body that never reads it would leave it unused — `void` keeps the
  // generated-code lint clean either way (same pattern as the apply param).
  out.push(`  void state;`);
  // Same body-rendering machinery as the state-based reactor: inline op-calls
  // may flush provenance / stage audit, so wrap a child frame when either is
  // present; build the orchestrated repos on `db` with the re-entrant
  // dispatcher so a body `emit` re-routes (choreography chains).
  const provSaves = saves.filter((s) => {
    const agg = ctx.aggregates.find((a) => a.name === s.aggName);
    return !!agg && agg.operations.some((o) => opHasProvSite(o));
  });
  const auditsOps = callsAuditedOp(ctx, statements);
  const wrapsFrame = provSaves.length > 0 || auditsOps || hasNestedProvSave(ctx, statements);
  const reactorRepos = collectReposFromStmts(statements, saves, ctx);
  const handleOf = repoHandles([statements], [{ name: paramName }]);
  const repoVarByAgg = new Map(reactorRepos.map((r) => [r.aggName, handleOf(r.repoName)]));
  const bi = wrapsFrame ? "    " : "  ";
  if (wrapsFrame) out.push(`  await runInChildContext(async () => {`);
  for (const r of reactorRepos) {
    out.push(`${bi}const ${handleOf(r.repoName)} = new ${r.aggName}Repository(db, events);`);
  }
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    honoWorkflowStmtTarget(
      ctx,
      bodyGatePlan(statements, ctx, "in-process"),
      noParams,
      byIdLoadScope({ statements, savesAtExit: saves }, ctx),
      "db",
      "state",
      { dbHandle: "db", repoVarByAgg, usingMikro },
      undefined,
      "db",
      sendsOfBody,
      false,
      historyContextOf,
      new Map(),
      true,
      bodyCrossOrg,
      handleOf,
    ),
    bi,
    saves,
  );
  out.push(...stmtChunks.flat());
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) => ls.join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, `${ctx.name}.${wf.name}`),
      });
    }
  }
  // A created parent a later loop writes under is saved ahead of it, with its
  // lineage; only what is still owed follows the body.
  const owed = new Set(savesOwedAtExit(statements, saves).map((s) => s.name));
  for (const save of saves.filter((s) => owed.has(s.name)))
    out.push(`${bi}await ${handleOf(save.repoName)}.save(${DOMAIN_NAMES.ts.binding(save.name)});`);
  out.push(
    ...renderProvFlush(
      provSaves.filter((s) => owed.has(s.name)),
      bi,
      "db",
      usingMikro,
      historyContextOf,
    ),
  );
  if (wrapsFrame) out.push(`  });`);
  // Append the workflow's OWN events (the ones it folds) to its stream,
  // gap-free; every emitted event (own + choreography) is then re-published.
  out.push(
    `  await ${helpers.append}(db, __key as string, workflowEvents.filter((e) => ${helpers.foldedSet}.has(e.type))${tenantArg});`,
  );
  if (announced) out.push(announceInstance(wf, "events", "__key", "__tenant"));
  out.push(
    `  workflowEvents.splice(0, workflowEvents.length, ...((await events.recordDurable?.(workflowEvents, db)) ?? workflowEvents));`,
  );
  out.push(dispatchWorkflowEvents("  ", bodyCrossOrg.size > 0));
  out.push(`}`);
  return out;
}

/** The in-process dispatcher: a `DomainEventDispatcher` whose `dispatch`
 *  switches on `event.type` and fans each event out to its handlers, passing
 *  itself so a handler's own emits re-enter.  `createApp` installs this as the
 *  default dispatcher (replacing Noop) when the context has subscriptions. */
/** Workflow-less durable-broker PRODUCER shape (M-T4.4): the
 *  deployable hosts no reactor, but its durable events ride a broker-bound
 *  `queue`/`work` channel — the outbox must capture them (routes wire
 *  `createOutboxDispatcher`) and the relay publishes them on drain
 *  (index.ts wraps the relay dispatcher in the channel tee).  The
 *  in-process dispatcher is the empty fan-out.  A workflow-less context
 *  with no durable events keeps returning "" (byte-identical). */
function buildProducerOutboxFile(
  ctx: EnrichedBoundedContextIR,
  tables: SystemTables,
  usingMikro = false,
  carriesOrigin = false,
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  durable: ReadonlySet<string> = durableEventTypes(ctx),
): string {
  if (durable.size === 0) return "";
  const out: string[] = [
    "// Auto-generated.  Do not edit by hand.",
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    `import type * as Events from "${barrel("events")}";`,
    ...(usingMikro
      ? [
          // The relay claims its batch with LockMode (the shared claim policy).
          `import { LockMode } from "@mikro-orm/postgresql";`,
          `import { randomUUID } from "node:crypto";`,
          `import { ${MIKRO_OUTBOX_ROW_CLASS} } from "${barrel("entities")}";`,
        ]
      : [
          `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
          `import { eq, lt, sql } from "drizzle-orm";`,
          `import { randomUUID } from "node:crypto";`,
          `import * as schema from "${barrel("schema")}";`,
        ]),
    ...(carriesOrigin
      ? [
          `import { currentEventOrigin, type EventOrigin, runAsEventOrigin } from "${authModule("middleware")}";`,
        ]
      : []),
    `import { baseLogger } from "${obsModule("log")}";`,
    "",
  ];
  out.push(...emitDispatcherFactory(new Map(), usingMikro));
  out.push("");
  out.push(...emitOutboxMachinery(tables, durable, usingMikro, carriesOrigin, delivery, [ctx]));
  const revived = relayRevivedValueObjects(durable, [ctx]);
  if (revived.length > 0) {
    out.splice(
      out.indexOf(""),
      0,
      `import { ${revived.join(", ")} } from "${barrel("value-objects")}";`,
    );
  }
  return `${out.join("\n")}\n`;
}

function emitDispatcherFactory(
  byEvent: Map<string, string[]>,
  usingMikro = false,
  /** With an outbox: each handler's delivery-row destination.  A relayed
   *  event names its row's destination and runs only that handler; an inline
   *  dispatch names none and runs every handler. */
  destinations?: ReadonlyMap<string, string>,
  /** Whether a reactor to `event` runs in a frame of its own whose principal
   *  is the system principal of the dispatching frame (ruling D1), as a
   *  relayed delivery does: audit and history rows it writes name the system
   *  principal `causedBy` the caller, never the caller.  The dispatching
   *  frame of an event raised in another tenant is the tenant it was raised in
   *  (`runAsRaised` at the dispatch site), so the reactor runs there, with
   *  no user. */
  systemFrame: (event: string) => boolean = () => false,
  /** The command each handler runs in, by handler name; a handler absent
   *  from it runs in none. */
  commands: ReadonlyMap<string, string> = new Map(),
  /** The tenant-less (shared) events: a reaction to one runs in a frame of its
   *  own whose principal is the system principal with no tenant
   *  (docs/tenancy.md → "Tenant-less bodies"), whichever tenant raised it. */
  orgless: ReadonlySet<string> = new Set(),
): string[] {
  const out: string[] = [];
  // Reactor failure isolation (H-28, workflow.md § "Reactor failures").  The
  // request path dispatches AFTER the command committed, so a reactor throw
  // must not turn that committed command into an error the client then
  // retries into the state gate.  `isolateReactorFailures` (set by `createApp`
  // and the boot script's request-path instance) runs each handler on its
  // own and logs its failure `reactor_failed` instead of rethrowing it.  No
  // inline retry: a reactor's side effects (a sent mail) are not idempotent,
  // and redelivery is what a DURABLE channel's outbox relay is for.  The
  // DEFAULT stays throwing — the relay, broker consumers and the timer
  // scheduler drive this same factory and need the throw for their own
  // retry / redelivery / dead-letter bookkeeping.
  const hasHandlers = byEvent.size > 0;
  out.push(`export interface InProcessDispatchOptions {`);
  out.push(`  /** Log + swallow a reactor's failure instead of rethrowing it. */`);
  out.push(`  isolateReactorFailures?: boolean;`);
  // Declared with no handler too: boot passes it to every factory.
  out.push(`  /** The dispatcher a reactor raises its own events through, over this one:`);
  out.push(`   *  the boot script's captures them in the outbox and publishes them.`);
  out.push(`   *  Absent, they are delivered in-process. */`);
  out.push(`  raise?: (self: ${TT.DomainEventDispatcher}) => ${TT.DomainEventDispatcher};`);
  out.push(`}`);
  out.push(``);
  if (hasHandlers) {
    out.push(`async function runReactor(`);
    out.push(`  opts: InProcessDispatchOptions,`);
    out.push(`  handler: string,`);
    out.push(`  event: Events.DomainEvent,`);
    out.push(`  run: () => Promise<void>,`);
    out.push(`): Promise<void> {`);
    out.push(`  if (!opts.isolateReactorFailures) return run();`);
    out.push(`  try {`);
    out.push(`    await run();`);
    out.push(`  } catch (err) {`);
    out.push(
      `    const eventId = (event as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? randomUUID();`,
    );
    out.push(
      `    ${renderHonoStoreLogCall("reactorFailed", "handler, event_type: event.type, event_id: eventId, error: err instanceof Error ? err.message : String(err)")}`,
    );
    out.push(`  }`);
    out.push(`}`);
    out.push(``);
  }
  out.push(`export function createInProcessDispatcher(`);
  out.push(`  db: ${wfDbType(usingMikro)},`);
  out.push(`  ${hasHandlers ? "opts" : "_opts"}: InProcessDispatchOptions = {},`);
  out.push(`): ${TT.DomainEventDispatcher} {`);
  out.push(`  const dispatcher: ${TT.DomainEventDispatcher} = {`);
  out.push(`    async dispatch(event: Events.DomainEvent): Promise<void> {`);
  out.push(`      switch (event.type) {`);
  for (const [event, fns] of byEvent) {
    out.push(`        case "${event}": {`);
    out.push(`          const raised = opts.raise?.(dispatcher) ?? dispatcher;`);
    if (destinations)
      out.push(
        `          const __destination = (event as { ${DELIVERY_ENVELOPE.destinationKey}?: string }).${DELIVERY_ENVELOPE.destinationKey};`,
      );
    for (const fn of fns) {
      const command = commands.get(fn);
      const call =
        command === undefined
          ? `${fn}(db, raised, event)`
          : `${ref(tsNamed(obsModule("command"), "runCommand"))}(${JSON.stringify(command)}, () => ${fn}(db, raised, event))`;
      const frame = orgless.has(event)
        ? `runAsEventOrigin(${ref(tsNamed(authModule("middleware"), "orglessOrigin"))}(currentEventOrigin()), () => ${call})`
        : systemFrame(event)
          ? `runAsEventOrigin(currentEventOrigin(), () => ${call})`
          : call;
      const run = `await runReactor(opts, "${fn}", event, () => ${frame});`;
      if (!destinations) {
        out.push(`          ${run}`);
        continue;
      }
      const dest = destinations.get(fn);
      out.push(
        dest === undefined
          ? `          if (__destination === undefined) ${run}`
          : `          if (__destination === undefined || __destination === ${JSON.stringify(dest)}) ${run}`,
      );
    }
    out.push(`          break;`);
    out.push(`        }`);
  }
  out.push(`        default:`);
  out.push(`          break;`);
  out.push(`      }`);
  out.push(`    },`);
  out.push(`  };`);
  out.push(`  return dispatcher;`);
  out.push(`}`);
  return out;
}

/** Repos referenced by a handler body — same derivation as
 *  `collectReposForWorkflow` but over a statement list + its saves (reactors /
 *  event-creates carry statements + savesAtExit, not a whole WorkflowIR). */
function collectReposFromStmts(
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
  ctx: BoundedContextIR,
): { repoName: string; aggName: string }[] {
  // A reactor body calls `reading` domain services like any other, so it
  // constructs their read ports too.
  return mergeHandlerReadRepoRepos(reposNeeded([statements], saves), statements, [], ctx);
}

// The Hono leaf table for the shared workflow statement spine
// (`_workflow/stmt-target.ts`). Built per render call so it captures the
// `paramExprs` / `thisName` in scope (the route handler and the saga handler
// pass different bindings); the dispatch + `for-each` recursion live in the
// spine.
/** The module helper `ownCopies`: a repository an `end` body reads through
 *  (`ownCopyAggregates`).  The first read of a row keeps that copy; every later
 *  read of the same id returns it, so the body sees its own changes.  `keep`
 *  adds a row the body created and staged, `forget` marks a row it deleted,
 *  which then reads as absent. */
function ownCopiesHelperLines(): string[] {
  // The by-id reads answer from the copies first; the optional one answers
  // a deleted row as absent, the required one falls through to its not-found.
  const byId = REPOSITORY_CONTRACT.filter(
    (c) => c.args === "id" && (c.op === "load" || c.op === "load-optional"),
  );
  const optional = byId.find((c) => c.op === "load-optional")!.method;
  return [
    `/** A repository read through the copies a workflow body already holds: the first read of a`,
    ` *  row keeps that copy, every later read of the same id returns it with the changes made to it,`,
    ` *  a row the body created is found by its id and a row it deleted reads as absent. */`,
    `function ownCopies<T extends object>(repo: T, isRow: (v: unknown) => v is { id: unknown }): T & { keep(row: { id: unknown }): void; forget(id: unknown): void } {`,
    `  const rows = new Map<string, { id: unknown } | null>();`,
    `  const own = (v: unknown): unknown => {`,
    `    if (Array.isArray(v)) return v.map(own).filter((r) => r !== null);`,
    `    if (isRow(v)) {`,
    `      const key = String(v.id);`,
    `      if (rows.has(key)) return rows.get(key);`,
    `      rows.set(key, v);`,
    `      return v;`,
    `    }`,
    `    if (v !== null && typeof v === "object" && Array.isArray((v as { items?: unknown }).items))`,
    `      return { ...v, items: own((v as { items: unknown[] }).items) };`,
    `    return v;`,
    `  };`,
    `  const byId = new ${jsGlobal("Set")}(${JSON.stringify(byId.map((c) => c.method))});`,
    `  const view: T & { keep(row: { id: unknown }): void; forget(id: unknown): void } = new Proxy(repo, {`,
    `    get(target, prop, receiver) {`,
    `      if (prop === "keep") return (row: { id: unknown }) => void rows.set(String(row.id), row);`,
    `      if (prop === "forget") return (id: unknown) => void rows.set(String(id), null);`,
    `      const member = Reflect.get(target, prop, receiver);`,
    `      if (typeof member !== "function") return member;`,
    `      return (...args: unknown[]) => {`,
    `        if (typeof prop === "string" && byId.has(prop) && rows.has(String(args[0]))) {`,
    `          const row = rows.get(String(args[0])) ?? null;`,
    `          if (row !== null || prop === ${JSON.stringify(optional)}) return Promise.resolve(row);`,
    `        }`,
    `        const result: unknown = member.apply(view, args);`,
    `        return result instanceof Promise ? result.then(own) : own(result);`,
    `      };`,
    `    },`,
    `  }) as T & { keep(row: { id: unknown }): void; forget(id: unknown): void };`,
    `  return view;`,
    `}`,
  ];
}

/** The queue a workflow body that writes at its end stages its writes on: one
 *  thunk per write it reaches, run in order inside the write point's
 *  transaction. */
const STAGED_WRITES = "__writes";

/** The loop that dispatches a body's collected events once it has succeeded.
 *  A body that raises an event across tenants (`crossOrgEmits`) dispatches each
 *  event in the frame it was raised in: the `with` block has closed by now. */
/** No emit crosses tenants. */
export const NO_CROSS_ORG: ReadonlySet<WorkflowStmtIR> = new Set();

export function dispatchWorkflowEvents(indent: string, crossOrg: boolean): string {
  return crossOrg
    ? `${indent}for (const ev of workflowEvents) await ${ref(tsNamed(authModule("middleware"), "runAsRaised"))}(ev, () => events.dispatch(ev));`
    : `${indent}for (const ev of workflowEvents) await events.dispatch(ev);`;
}

/** The repository method a body's `repo-let` calls.  A whole-collection read
 *  lowers to `findAll`, which the document, embedded and event-sourced
 *  repositories declare; a relational repository declares only its `all` find,
 *  so an unpaged one is called by that name. */
function listReadMethod(
  ctx: BoundedContextIR,
  st: {
    readonly op: RepoOp;
    readonly method: string;
    readonly repoName: string;
    readonly aggName: string;
  },
): string {
  // A `select-many` binding is the bare `all()` read; every other read names
  // its own method.
  if (st.op !== "select-many") return st.method;
  const agg = ctx.aggregates.find((a) => a.name === st.aggName);
  if (!agg || agg.persistedAs === "eventLog" || (agg.savingShape ?? "relational") !== "relational")
    return st.method;
  const all = ctx.repositories
    .find((r) => r.name === st.repoName)
    ?.finds.find((f) => f.name === "all");
  return all && !pagedReturn(all.returnType) ? all.name : st.method;
}

/** The body-level variable a branch-local the answer reads is carried in. */
const carriedVar = (name: string): string => `__from_${name}`;

/** The declarations of the carried locals (`head`, ahead of the body) and
 *  their bindings under their own names (`tail`, ahead of the answer). */
export function carriedLetLines(
  answer: BranchAnswer,
  records: readonly PayloadIR[],
  indent: string,
): { head: string[]; tail: string[] } {
  // A record has no declared TypeScript type, so it is spelled by its fields; one
  // name two branches type differently has no type in common.
  const tsType = (t: TypeIR | undefined): string => (t ? structuralResultTs(t, records) : "any");
  return {
    head: answer.carried.map(
      ({ name, type }) => `${indent}let ${carriedVar(name)}!: ${tsType(type)};`,
    ),
    tail: answer.carried.map(
      ({ name }) => `${indent}const ${DOMAIN_NAMES.ts.binding(name)} = ${carriedVar(name)};`,
    ),
  };
}

/** Whether a gate compares a claim to a literal or an enum value, and tests
 *  nothing for null. */
function narrowsAClaim(gate: ExprIR): boolean {
  let compares = false;
  let testsNull = false;
  const isNull = (e: ExprIR) => e.kind === "literal" && e.lit === "null";
  const isValue = (e: ExprIR) =>
    e.kind === "literal" || (e.kind === "ref" && e.refKind === "enum-value");
  walkExprDeep(gate, (e) => {
    if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return;
    if (isNull(e.left) || isNull(e.right)) testsNull = true;
    else if (isValue(e.left) || isValue(e.right)) compares = true;
  });
  return compares && !testsNull;
}

export function honoWorkflowStmtTarget(
  ctx: BoundedContextIR,
  /** Where each call gate of the body runs (`bodyGatePlan`): at the call, or
   *  next to the by-id load of the row the call changes.  Its door — a
   *  handler is the `request` door, a workflow or reactor body `in-process` —
   *  decides the gates each call owes (`callGates`). */
  gates: BodyGatePlan,
  paramExprs: Map<string, string>,
  /** The row scope each by-id load of the body reads through (`byIdLoadScope`). */
  loadScope: ByIdLoadScopes,
  /** The handle the body's repositories are built over, which a call gate's
   *  in-app `exists` read takes too: in a body holding a transaction, a read
   *  through the pool would wait on the transaction's own connection. */
  handle: string,
  thisName = "this",
  /** Present only on the command-route path: enables staging an audit_records
   *  row for an inline `audited` op-call (the reactor path passes none). */
  audit?: { dbHandle: string; repoVarByAgg: Map<string, string>; usingMikro?: boolean },
  /** The body's write-scope requirement — present on a command body (a
   *  workflow's command route, a command handler) in a context with a
   *  narrowed write scope; a reactor passes none. */
  writeScope?: WriteScopeContext,
  /** Present on a workflow body (command route, reactor): the handle a save
   *  INSIDE a block flushes its aggregate's provenance lineage on, right after
   *  the save, where the binding is still in scope.  The exit saves flush in
   *  the caller.  Absent → no nested flush (an explicit command handler). */
  provDbHandle?: string,
  /** Present on a body that sends or steps: how its steps are rendered. */
  sends?: SendRendering,
  /** True on a workflow command body that writes once, at its end
   *  (`workflowWritePoint`, transaction `end`): every write the body reaches —
   *  a block's end saves, a save placed ahead of a loop or branch, a delete —
   *  is staged on `__writes` in the order it is reached, and the write point
   *  runs them inside its one transaction. */
  staging = false,
  /** The context whose history table an aggregate's audit / provenance rows
   *  go to; `ctx` itself unless the body sits in a file pooling several. */
  historyContextOf: HistoryContextOf = () => ctx.name,
  /** The repositories a staging body reads through its own copies
   *  (`ownCopyAggregates`), aggregate name → repository variable: a created or
   *  staged row is kept there, a staged delete forgets it. */
  ownCopyRepos: ReadonlyMap<string, string> = new Map(),
  /** False in a deployable that resolves no caller (`requiresSignIn`): the
   *  principal module is not emitted there, so a query-time projection reader
   *  is handed no principal. */
  principal = true,
  /** The body's emits that raise their event across tenants (`crossOrgEmits`). */
  crossOrg: ReadonlySet<WorkflowStmtIR> = NO_CROSS_ORG,
  /** The variable each repository is held in (`repoHandles`). */
  handleOf: RepoHandle = stemHandle,
  /** The local the entry point's `T or E` answer is assigned to, which a
   *  `fail` ahead of the body's own answer assigns before it rolls back. */
  resultVar = "workflowResult",
  /** The locals the body's answer reads out of the branches of its last
   *  statement (`branchAnswer`). */
  answer: BranchAnswer = branchAnswer([], undefined),
): LiveWorkflowStmtTarget & {
  /** A gate the plan runs next to a load, for a body that runs it ahead of its
   *  transaction instead (`countedEntryLines`). */
  readonly hoistedGateLine: (h: HoistedGate, indent: string) => string;
} {
  const carry = (body: readonly WorkflowStmtIR[] | undefined, pad: string): string[] =>
    (body ? (answer.byBranch.get(body) ?? []) : []).map(
      ({ name }) => `${pad}${carriedVar(name)} = ${DOMAIN_NAMES.ts.binding(name)};`,
    );
  // Read-repo wiring (domain-services.md rev. 4): a `reading`-tier
  // domain-service call is supplied its repository handle(s) ahead of the user
  // args.  The handle var is the repository stem — the SAME var the workflow
  // constructs for that repo (`collectReposForWorkflow` includes service ports),
  // so a service reading `Accounts` is passed the workflow's `accounts` repo.
  // PURE services resolve to `[]` → byte-identical.
  const readScope = readScopeOf(ctx, handleOf);
  const renderArg = (e: ExprIR): string => renderExprWithParams(e, paramExprs, thisName, readScope);
  // How many gates the body runs: past the throw of one that compares a claim to
  // a literal, TypeScript narrows the claim, and a later gate comparing it to
  // another literal does not compile (TS2367).
  let gateCount = 0;
  for (const top of gates.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "requires") gateCount++;
      gateCount +=
        gates.beforeRead(s).length +
        gates.atCall(s).length +
        gates.beforeLoad(s).length +
        gates.afterLoad(s).length;
    });
  }
  // A refusal's predicate, widened to `boolean` where it would narrow a claim
  // another gate may read.  A null test stays: the body may rely on it.
  const gatePredicate = (expr: ExprIR, rendered: string, widen = false): string =>
    expr.kind !== "literal" && (widen || (gateCount > 1 && narrowsAClaim(expr)))
      ? `(${rendered}) as boolean`
      : rendered;
  // A gate refuses with 403: `this` is the aggregate the call changes, and a
  // parameter is the argument the call passes for it.  On a merge patch, a
  // mask write gate runs only when the request carries the masked key:
  // `present` is the raw request field that decides it (not the merged
  // argument, which is never absent).
  const gateLine = (
    g: { expr: ExprIR; source: string },
    indent: string,
    receiver: string,
    paramExpr?: (name: string) => string | undefined,
    present?: string,
    /** A gate that opens the body (a row's read gate) is widened to `boolean`:
     *  a claim compared to literals would otherwise narrow, past the throw, the
     *  claim a later gate compares to other literals (TS2367). */
    widen = false,
  ): string => {
    // A reactor reaches this gate as the system principal.
    const expr = gateForAnyPrincipal(g.expr);
    const rendered = renderTsExpr(expr, {
      thisName: receiver,
      ...(paramExpr ? { paramExpr } : {}),
      existsHandle: handle,
    });
    const pred = gatePredicate(expr, rendered, widen);
    const cond = present === undefined ? `!(${pred})` : `${present} !== undefined && !(${pred})`;
    return `${indent}if (${cond}) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)});`;
  };
  // A row the body read across tenants is written inside a tenant block only
  // when it is of that block's tenant: the write is refused, and the
  // reaction's transaction rolls back (`plan/cross-tenant-writes.ts`).
  const tenantWrites = crossTenantWrites(gates.statements, ctx).guarded;
  const tenantGuardLines = (st: WorkflowStmtIR, indent: string): string[] => {
    const guard = tenantWrites.get(st);
    if (!guard) return [];
    const org = renderArg(guard.org);
    // A block that names the row's own tenant holds by construction.
    return guard.rows.flatMap((row) => {
      const local = DOMAIN_NAMES.ts.binding(row);
      if (org === `${local}.${TENANT_ROW_FIELD}`) return [];
      return [
        `${indent}if (String(${local}.${TENANT_ROW_FIELD}) !== String(${org})) throw new ${T.ForbiddenError}(${JSON.stringify(
          `Forbidden: '${row}' belongs to another tenant than the block that writes it`,
        )});`,
      ];
    });
  };
  // The raw request field whose presence decides whether `call` runs `g`
  // (`patchGatePresenceArg`), if any.
  const presentKey = (call: WorkflowStmtIR, g: RequiresStmtIR): string | undefined => {
    if (call.kind !== "op-call") return undefined;
    const i = patchGatePresenceArg(ctx, call, g);
    const arg = i === undefined ? undefined : call.args[i];
    return arg === undefined ? undefined : renderArg(arg);
  };
  // The gates that still run at the call (`gates.atCall`), before it.
  const callGateLines = (
    st: WorkflowStmtIR,
    indent: string,
    receiver: string,
    paramExpr?: (name: string) => string | undefined,
  ): string[] =>
    gates.atCall(st).map((g) => gateLine(g, indent, receiver, paramExpr, presentKey(st, g)));
  // An op-call's arguments as the call passes them.  A merge patch (RS-47)
  // passes the stored value for a field the request leaves out (`undefined`).
  const opCallArgs = (st: Extract<WorkflowStmtIR, { kind: "op-call" }>): string[] => {
    const patch = mergePatchArgs(ctx, st);
    return st.args.map((a, i) => {
      const rendered = renderArg(a);
      const field = patch?.[i]?.field;
      return field === undefined
        ? rendered
        : `(${rendered} === undefined ? ${DOMAIN_NAMES.ts.binding(st.target)}.${DOMAIN_NAMES.ts.field(field)} : ${rendered})`;
    });
  };
  // A gate the plan runs next to a by-id load, bound as its call binds it.
  const hoistedGateLine = (h: HoistedGate, indent: string): string => {
    const call = h.call;
    if (call.kind === "repo-delete") return gateLine(h.gate, indent, renderArg(call.entity));
    const op = lookupOp(ctx, call.aggName, call.op);
    const args = opCallArgs(call);
    return gateLine(
      h.gate,
      indent,
      call.target,
      (name) => {
        const i = op ? op.params.findIndex((q) => q.name === name) : -1;
        return i >= 0 ? args[i] : undefined;
      },
      presentKey(call, h.gate),
    );
  };
  // A block's dirty bindings save at the block's end; a provenanced one then
  // drains its lineage there too (one flush per block, so one `reqCtx`).
  const blockSaves = (
    pad: string,
    saves: readonly { name: string; repoName: string; aggName: string }[],
  ): string[] => (staging ? stagedSaves(pad, saves) : writeSaves(pad, saves));
  // A staged block's saves and lineage run, in order, inside the write
  // point's transaction (`tx`), through repositories that buffer their events
  // until it commits.
  const stagedSaves = (
    pad: string,
    saves: readonly { name: string; repoName: string; aggName: string }[],
  ): string[] => {
    if (saves.length === 0) return [];
    const inner = `${pad}  `;
    return [
      ...saves.flatMap((sv) => {
        const repo = ownCopyRepos.get(sv.aggName);
        return repo ? [`${pad}${repo}.keep(${DOMAIN_NAMES.ts.binding(sv.name)});`] : [];
      }),
      `${pad}${STAGED_WRITES}.push(async (tx) => {`,
      ...saves.map(
        (sv) =>
          `${inner}await new ${sv.aggName}Repository(tx, __deferred).save(${DOMAIN_NAMES.ts.binding(sv.name)});`,
      ),
      ...(provDbHandle
        ? renderProvFlush(
            saves
              .filter((sv) => aggHasProvSite(ctx, sv.aggName))
              .map((sv) => ({ name: DOMAIN_NAMES.ts.binding(sv.name), aggName: sv.aggName })),
            inner,
            "tx",
            audit?.usingMikro ?? false,
            historyContextOf,
          )
        : []),
      `${pad}});`,
    ];
  };
  const writeSaves = (
    pad: string,
    saves: readonly { name: string; repoName: string; aggName: string }[],
  ): string[] => [
    ...saves.map(
      (sv) => `${pad}await ${handleOf(sv.repoName)}.save(${DOMAIN_NAMES.ts.binding(sv.name)});`,
    ),
    ...(provDbHandle
      ? renderProvFlush(
          saves
            .filter((sv) => aggHasProvSite(ctx, sv.aggName))
            .map((sv) => ({ name: DOMAIN_NAMES.ts.binding(sv.name), aggName: sv.aggName })),
          pad,
          provDbHandle,
          audit?.usingMikro ?? false,
          historyContextOf,
        )
      : []),
  ];
  return {
    hoistedGateLine,
    indentUnit: "  ",
    ...(sends ? honoSendLeaf(sends, renderArg) : {}),
    saveBefore: (entries, indent) => blockSaves(indent, entries),
    precondition: (st, indent) => {
      // A named precondition also hands up the values it read (the wire `params`).
      const params = st.message ? tsRuleParams(st, renderArg) : undefined;
      return [
        `${indent}if (!(${renderArg(st.expr)})) throw new ${T.DomainError}(${workflowPreconditionThrowArgs(st, JSON.stringify("precondition"), nodeRulePointer)}${params ? `, ${params}` : ""});`,
      ];
    },
    requires: (st, indent) => [
      `${indent}if (!(${gatePredicate(st.expr, renderArg(gateForAnyPrincipal(st.expr)))})) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${st.source}`)});`,
    ],
    emit: (st, indent) => {
      const fieldList = [
        `type: "${st.eventName}"`,
        ...st.fields.map((f) => `${f.name}: ${renderArg(f.value)}`),
      ].join(", ");
      if (!crossOrg.has(st)) return [`${indent}workflowEvents.push({ ${fieldList} });`];
      // Raised inside a `with` block: the event is raised in the block's tenant,
      // on behalf of the tenant the block was entered from, so the two must be
      // partners (403 otherwise), and it keeps the block's origin for the
      // delivery and dispatch that run after the block has closed.
      const mw = (name: string) => ref(tsNamed(authModule("middleware"), name));
      return [
        `${indent}if (!(await ${mw("crossOrgAllowed")}(${handle}, ${JSON.stringify(st.eventName)}))) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${st.eventName} crosses to a tenant that is not a partner of the sending tenant`)});`,
        `${indent}workflowEvents.push(${mw("raiseInFrame")}<Events.DomainEvent>({ ${fieldList} }));`,
      ];
    },
    factoryLet: (st, indent) => {
      const rendered = new Map(st.fields.map((f) => [f.name, renderArg(f.value)] as const));
      // `ignoring X`: the values X would have stamped ride beside the create
      // input, under `_imported`.
      const createAgg = ctx.aggregates.find((a) => a.name === st.aggName);
      const imported = new Set(createAgg ? importedStampFields(createAgg, st) : []);
      const pair = (f: { name: string }) => `${f.name}: ${rendered.get(f.name)}`;
      const supplied = st.fields.filter((f) => imported.has(f.name)).map(pair);
      const fields = [
        ...st.fields.filter((f) => !imported.has(f.name)).map(pair),
        ...(supplied.length > 0 ? [`_imported: { ${supplied.join(", ")} }`] : []),
      ].join(", ");
      // At the request door the create runs the canonical create's gates
      // before the factory, as `POST /api/<aggs>` does: a gate parameter is the
      // create-input field of the same name this call passes.
      const repo = ownCopyRepos.get(st.aggName);
      // A create whose body reads `currentUser` takes the in-scope principal
      // as its trailing argument, as an operation call does.
      const userArg = createAgg && createBodyUsesCurrentUser(createAgg) ? ", currentUser" : "";
      return [
        ...callGateLines(st, indent, "this", (name) => rendered.get(name)),
        `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = ${st.aggName}.create({ ${fields} }${userArg});`,
        ...(repo ? [`${indent}${repo}.keep(${DOMAIN_NAMES.ts.binding(st.name)});`] : []),
      ];
    },
    repoLet: (st, indent) => {
      // A criterion read (`let c = Repo.find(<Criterion>)`) runs the shared
      // retrieval for one row and binds it or `null`, exactly as the `if let`
      // over the same source does.
      if (st.op === "select-one" && st.retrievalName) {
        return [
          `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = ${firstRowOf(ctx, handleOf(st.repoName), st.retrievalName, st.args.map(renderArg))};`,
        ];
      }
      const args = st.args.map(renderArg).join(", ");
      const name = DOMAIN_NAMES.ts.binding(st.name);
      const repo = handleOf(st.repoName);
      // A read-scope by-id load is the optional read plus its own not-found,
      // as the derived by-id route reads; the write-scope one is `getById`.
      const load =
        st.op === "load" && loadScope(st.name) === "read"
          ? [
              `${indent}const ${name} = await ${repo}.${repoVerbMethod(repoOpVerb("load-optional", "id"))}(${args});`,
              `${indent}if (!${name}) ${tsNotFoundThrow(st.aggName, args)}`,
            ]
          : [`${indent}const ${name} = await ${repo}.${listReadMethod(ctx, st)}(${args});`];
      // A by-id load runs its read gates and the row-independent gates of the
      // calls on its row before it, and their row-reading gates right after it
      // (`gates`), as the derived route's ladder does.
      return [
        ...gates.beforeRead(st).map((g) => gateLine(g, indent, "this", undefined, undefined, true)),
        ...gates.beforeLoad(st).map((h) => hoistedGateLine(h, indent)),
        ...load,
        ...gates.afterLoad(st).map((h) => hoistedGateLine(h, indent)),
      ];
    },
    opCall: (st, indent) => {
      const target = DOMAIN_NAMES.ts.binding(st.target);
      const renderedArgs = opCallArgs(st);
      const args = renderedArgs.join(", ");
      const op = lookupOp(ctx, st.aggName, st.op);
      // Extern operations (extern (b)) re-home to an aggregate-owned
      // hook, so a workflow calls `<target>.<op>(...)` like any other op — the
      // method runs preconditions → hook → invariants internally.
      // A currentUser-gated op takes a trailing `currentUser` argument
      // (appended to the method signature); thread the in-scope binding.
      // A merge patch then says which provenanced fields it carries
      // (`provenancedPatchFields`): one it leaves out keeps its lineage.
      const patch = op ? mergePatchArgs(ctx, st) : undefined;
      const carries = (op && patch ? provenancedPatchFields(op) : []).map(
        (n) => `${n}: ${renderArg(st.args[patch!.findIndex((a) => a.field === n)]!)} !== undefined`,
      );
      const callArgs = [
        args,
        op && operationBodyUsesCurrentUser(op) ? "currentUser" : "",
        carries.length > 0 ? `{ ${carries.join(", ")} }` : "",
      ]
        .filter(Boolean)
        .join(", ");
      // The operation's authorization gate is hoisted out of the entity
      // (op-gates.ts), so EVERY caller owns it — an inline workflow / explicit
      // handler op-call included.  Emitting it here is what keeps the hoist
      // enforcement-neutral instead of silently dropping the check on the
      // non-HTTP path.  `this` binds to the loaded aggregate var, and a param
      // ref resolves to the argument expression this very call passes.
      const gateLines = [
        ...tenantGuardLines(st, indent),
        ...callGateLines(st, indent, target, (name) => {
          const i = op ? op.params.findIndex((q) => q.name === name) : -1;
          return i >= 0 ? renderedArgs[i] : undefined;
        }),
      ];
      // An operation `when` holding an in-app `exists` read cannot run inside
      // the entity (it has no repository): the call owes the 409 here, after
      // the request's own gates, as the derived operation route does.
      if (op?.when && readsRepository(op.when)) {
        const pred = renderTsExpr(op.when, {
          thisName: target,
          existsHandle: handle,
        });
        gateLines.push(
          `${indent}if (!(${pred})) throw new ${T.DisallowedError}(${JSON.stringify(disallowedDetail(op.name, st.aggName))});`,
        );
      }
      // `let r = a.op(…)` binds the call's value; the bare statement discards it.
      const bind = st.result ? `const ${DOMAIN_NAMES.ts.binding(st.result.name)} = ` : "";
      const callLine = `${indent}${bind}${target}.${DOMAIN_NAMES.ts.op(st.op)}(${callArgs});`;
      return [...gateLines, callLine];
    },
    repoDelete: (st, indent) => {
      // `<Repo>.delete(o)` → `await <repo>.delete(<entity>.id)`.  The generated
      // repository's `delete(id)` takes the aggregate's ID token (not the whole
      // aggregate), so append `.id` to the entity ref.  Repo var mirrors the
      // repo-let arm (the repository stem).
      // At the request door the removal runs the canonical destroy's gates
      // first, as `DELETE /{id}` does, against the loaded row being removed;
      // a staged removal checks them before it is queued.
      const entity = renderArg(st.entity);
      const removed = ctx.aggregates.find((a) => a.name === st.aggName);
      const expected = removed && deletesByRowVersion(removed) ? `, ${entity}.rowVersion` : "";
      if (staging) {
        return [
          ...tenantGuardLines(st, indent),
          ...callGateLines(st, indent, entity),
          ...(ownCopyRepos.has(st.aggName)
            ? [`${indent}${ownCopyRepos.get(st.aggName)}.forget(${renderArg(st.entity)}.id);`]
            : []),
          `${indent}${STAGED_WRITES}.push(async (tx) => {`,
          `${indent}  await new ${st.aggName}Repository(tx, __deferred).delete(${entity}.id${expected});`,
          `${indent}});`,
        ];
      }
      return [
        ...tenantGuardLines(st, indent),
        ...callGateLines(st, indent, entity),
        `${indent}await ${handleOf(st.repoName)}.delete(${entity}.id${expected});`,
      ];
    },
    exprLet: (st, indent) => [
      ...tenantGuardLines(st, indent),
      `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = ${renderArg(st.expr)};`,
    ],
    // `field := value` — own-state mutation: write `value` onto the loaded
    // correlation-state row (`thisName` = `state` on the persisted-state path),
    // which `save<Wf>(db, state)` flushes at handler exit.
    assign: (st, indent) => [
      `${indent}${thisName}.${st.target.segments[0]} = ${renderArg(st.value)};`,
    ],
    repoRun: (st, indent) => {
      // `Repo.run(<Retrieval>(args), page?)` → the generated
      // repository method, `(args, page?)` (retrieval.md).
      const args = st.retrievalArgs.map(renderArg);
      if (st.page) {
        const parts: string[] = [];
        if (st.page.offset) parts.push(`offset: ${renderArg(st.page.offset)}`);
        if (st.page.limit) parts.push(`limit: ${renderArg(st.page.limit)}`);
        args.push(`{ ${parts.join(", ")} }`);
      }
      return [
        `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = await ${handleOf(st.repoName)}.${queryMethodName(ctx, st.retrievalName)}(${args.join(", ")});`,
      ];
    },
    forEach: (st, indent, bodyLines) => {
      // `for o in xs { … }` → a JS `for…of`; the spine renders the body at
      // +2 indent (`indentUnit`); each iteration's dirty bindings save
      // INSIDE the loop (aggregate events drain through the same save).
      const inner = `${indent}  `;
      const saveLines = blockSaves(inner, st.savesPerIteration);
      return [
        `${indent}for (const ${DOMAIN_NAMES.ts.binding(st.var)} of ${renderArg(st.iterable)}) {`,
        ...bodyLines,
        ...saveLines,
        `${indent}}`,
      ];
    },
    ifLet: (st, indent, thenLines, elseLines) => {
      // `if let o = Repo.find(<Criterion>) { … } else { … }` → run the shared
      // `findAllBy<Criterion>` retrieval with `limit: 1`, take the first row (or
      // `null`), and branch.  The `!== null` narrows `o` to non-null in the
      // then-branch; each branch's dirty bindings save INSIDE that branch.  A
      // declared optional find (`findMethod`) already answers `Agg | null`, so
      // it is awaited directly.
      // `findById` answers `Agg | null` under that name; a `bound` source
      // narrows an optional binding already in scope.
      const inner = `${indent}  `;
      const args = st.retrievalArgs.map(renderArg);
      const repoVar = handleOf(st.repoName);
      const lookup =
        st.op === "bound"
          ? args.join(", ")
          : st.findMethod
            ? `await ${repoVar}.${st.findMethod}(${args.join(", ")})`
            : st.op === "load-optional"
              ? `await ${repoVar}.findById(${args.join(", ")})`
              : firstRowOf(ctx, handleOf(st.repoName), st.retrievalName, args);
      const thenSaves = [...blockSaves(inner, st.savesInThen), ...carry(st.thenBody, inner)];
      const elseSaves = [...blockSaves(inner, st.savesInElse), ...carry(st.elseBody, inner)];
      // A by-id source runs its read gates before the read (`gates`).
      const readGateLines = gates
        .beforeRead(st)
        .map((g) => gateLine(g, indent, "this", undefined, undefined, true));
      // A guard — nothing on a hit, the 404 on a miss — reads as one negated
      // branch; the binding stays narrowed to non-null after it.
      if (thenLines.length === 0 && thenSaves.length === 0 && elseLines.length > 0) {
        return [
          ...readGateLines,
          `${indent}const ${DOMAIN_NAMES.ts.binding(st.var)} = ${lookup};`,
          `${indent}if (${DOMAIN_NAMES.ts.binding(st.var)} === null) {`,
          ...elseLines,
          ...elseSaves,
          `${indent}}`,
        ];
      }
      const out = [
        ...readGateLines,
        `${indent}const ${DOMAIN_NAMES.ts.binding(st.var)} = ${lookup};`,
        `${indent}if (${DOMAIN_NAMES.ts.binding(st.var)} !== null) {`,
        ...thenLines,
        ...thenSaves,
      ];
      if (elseLines.length > 0 || elseSaves.length > 0) {
        out.push(`${indent}} else {`, ...elseLines, ...elseSaves, `${indent}}`);
      } else {
        out.push(`${indent}}`);
      }
      return out;
    },
    withTenant: (st, indent, bodyLines) => {
      // `with currentTenant = x { … }` → the body, and the saves it
      // owes, run in a frame whose operating tenant is `x`.  The frame's
      // principal is handed to the body as `currentUser`, so every filter,
      // stamp, gate and mask below reads `x`.
      const site = st.origin?.kind === "source" ? `${ctx.name}:${st.origin.span.start}` : ctx.name;
      return [
        `${indent}await ${ref(tsNamed(authModule("middleware"), "runInOrg"))}(${renderArg(st.org)}, { site: ${JSON.stringify(site)} }, async (currentUser) => {`,
        `${indent}  void currentUser;`,
        ...bodyLines,
        ...blockSaves(`${indent}  `, st.savesInScope),
        // The entry's own reads run in the body's transaction.
        `${indent}}, ${handle});`,
      ];
    },
    withUser: (st, indent, bodyLines) => {
      // `with currentUser = Janitor | cause { … }` → the body, and the saves it
      // owes, run in a frame whose principal is the service principal or the
      // event's cause; the frame's principal is handed to the body as
      // `currentUser`.
      const site = st.origin?.kind === "source" ? `${ctx.name}:${st.origin.span.start}` : ctx.name;
      const principal =
        st.principal.kind === "service"
          ? `{ service: ${JSON.stringify(st.principal.name)} }`
          : JSON.stringify("cause");
      return [
        `${indent}await ${ref(tsNamed(authModule("middleware"), "runAsPrincipal"))}(${principal}, { site: ${JSON.stringify(site)} }, async (currentUser) => {`,
        `${indent}  void currentUser;`,
        ...bodyLines,
        ...blockSaves(`${indent}  `, st.savesInScope),
        // The cause's lookups read through the body's own transaction.
        `${indent}}${st.principal.kind === "cause" ? `, ${handle}` : ""});`,
      ];
    },
    if: (st, indent, thenLines, elseLines) => {
      // `if c { … } else { … }` → a JS `if`; each branch's dirty bindings save
      // at that branch's end.
      const inner = `${indent}  `;
      const elseSaves = blockSaves(inner, st.savesInElse);
      const out = [
        `${indent}if (${renderArg(st.cond)}) {`,
        ...thenLines,
        ...blockSaves(inner, st.savesInThen),
      ];
      if (elseLines.length > 0 || elseSaves.length > 0) {
        out.push(`${indent}} else {`, ...elseLines, ...elseSaves);
      }
      out.push(`${indent}}`);
      return out;
    },
    variantMatch: (st, indent, armLines, elseLines) => {
      // A `T?` subject: `if (x != null) { const b = x; … } else { … }` — the
      // loose test treats an absent (`undefined`) input like `null`.  A tagged
      // union: `switch (x.type) { case "<Tag>": { const b = x; … break; } … }`,
      // the `type` discriminator narrowing the subject in each case (a scalar
      // variant binds its carrier's `value`).  Each branch saves what it
      // dirtied at its own end, as an `if let` branch does.
      const subject = renderArg(st.subject);
      const savesAt = blockSaves;
      if (st.subjectShape === "absence") {
        const inner = `${indent}  `;
        const { present, absent } = presenceSides(st, armLines, elseLines);
        const lines = (side: PresenceSide | undefined) =>
          side
            ? [
                ...(side.binding
                  ? [`${inner}const ${DOMAIN_NAMES.ts.binding(side.binding)} = ${subject};`]
                  : []),
                ...side.lines,
                ...savesAt(inner, side.saves),
                ...carry(side.body, inner),
              ]
            : [];
        const out = [`${indent}if (${subject} != null) {`, ...lines(present)];
        if (absent) out.push(`${indent}} else {`, ...lines(absent));
        out.push(`${indent}}`);
        return out;
      }
      const shift = (ls: readonly string[]) => ls.map((l) => (l.length > 0 ? `  ${l}` : l));
      const inner = `${indent}    `;
      const out = [`${indent}switch (${subject}.type) {`];
      st.arms.forEach((arm, i) => {
        const scalar = isScalarVariant(arm.varType);
        out.push(
          `${indent}  case ${JSON.stringify(variantTag(arm.varType))}: {`,
          ...(arm.binding
            ? [`${inner}const ${arm.binding} = ${scalar ? `${subject}.value` : subject};`]
            : []),
          ...shift(armLines[i]!),
          ...savesAt(inner, arm.savesInArm),
          ...carry(arm.body, inner),
          `${inner}break;`,
          `${indent}  }`,
        );
      });
      if (st.elseBody) {
        out.push(
          `${indent}  default: {`,
          ...shift(elseLines),
          ...savesAt(inner, st.savesInElse),
          ...carry(st.elseBody, inner),
          `${inner}break;`,
          `${indent}  }`,
        );
      }
      out.push(`${indent}}`);
      return out;
    },
    // Bare resource-op statement (`files.put(k, v)`).  `renderArg` renders
    // the call as `(await files$put(...))`; emit it as a statement.
    resourceCall: (st, indent) => [`${indent}${renderArg(st.call)};`],
    // Bare `Policy.check(order)` domain-service call, run for its guards.
    // `renderArg` produces the backend call (read-repo-aware; `(await …)` for a
    // reading service).
    domainServiceCall: (st, indent) => [`${indent}${renderArg(st.call)};`],
    // The row's trail through the aggregate's history reader — the function
    // the derived history route calls, exported from the aggregate's routes
    // module.  The read gate is a leading `requires` (`applyHandlerReadGates`
    // counts a history read as a read of the row); an absent or out-of-scope
    // row answers the getById 404.  A history read stands only in a
    // `queryHandler` body (`loom.history-read-placement`), which runs inside
    // the route closure over `__c` on the request `db`.
    historyLet: (st, indent) => {
      const agg = ctx.aggregates.find((a) => a.name === st.aggName);
      if (!agg) throw new Error(`history read over unknown aggregate '${st.aggName}'`);
      const name = DOMAIN_NAMES.ts.binding(st.name);
      const id = renderArg(st.id);
      const reader = ref(tsNamed(`${routesModule(agg.name)}`, historyReaderName(agg)));
      const masked = historyNeedsPrincipal(ctx.payloads, agg);
      const user = `__${name}User`;
      return [
        ...(masked
          ? [
              `${indent}const ${user} = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser") ?? null;`,
            ]
          : []),
        ...boundRead(
          st.name,
          `await ${reader}(${historyReaderArgs(ctx.payloads, agg, "db", handleOf(st.repoName), id, user)})`,
          recordsHistory(st.aggName, ctx as EnrichedBoundedContextIR),
          indent,
          (v) => `if (!${v}) ${tsNotFoundThrow(agg.name, id)}`,
        ),
      ];
    },
    // A workflow's instance rows through the module-scope instance readers in
    // `http/workflows.ts` — the bodies the instance routes call.  The read gate
    // is a leading `requires` (`applyHandlerInstanceReadGates`).
    instanceLet: (st, indent) => {
      const held = recordsInstances({ name: st.workflowName }, ctx as EnrichedBoundedContextIR);
      if (st.read.op === "all") {
        const reader = ref(
          tsNamed(NODE_MODULES.workflows, instancesReaderName({ name: st.workflowName })),
        );
        return boundRead(st.name, `await ${reader}(db)`, held, indent);
      }
      const reader = ref(
        tsNamed(NODE_MODULES.workflows, instanceReaderName({ name: st.workflowName })),
      );
      const key = renderArg(st.read.key);
      return boundRead(
        st.name,
        `await ${reader}(db, ${key})`,
        held,
        indent,
        (v) => `if (!${v}) ${tsNotFoundThrow(DOMAIN_NAMES.ts.type(st.workflowName), key)}`,
      );
    },
    // A folded projection's rows through the readers its read routes call
    // (`http/projections.ts`).  The read gate is a leading `requires`.
    projectionLet: (st, indent) => {
      const name = DOMAIN_NAMES.ts.binding(st.name);
      const p = { name: st.projectionName };
      // A query-time projection is read through the reader its derived route
      // calls (`host/query-projections.ts`): its declared parameters as one
      // record, then the caller.  The rows come back as the wire value.
      const queryTime = (ctx.projections ?? []).find(
        (x) => x.name === st.projectionName && isQueryTimeProjection(x),
      );
      if (queryTime) {
        const reader = ref(
          tsNamed(NODE_MODULES.queryProjections, queryProjectionReaderName(queryTime)),
        );
        const entries = (st.args ?? []).map(
          (a, i) => `${queryTime.params[i]!.name}: ${renderArg(a)}`,
        );
        const args = entries.length > 0 ? [`{ ${entries.join(", ")} }`] : [];
        return boundRead(
          st.name,
          `await ${reader}(${["db", "events", ...args, principal ? "currentUser" : "undefined"].join(", ")})`,
          holdsProjectionRows(queryTime, ctx as EnrichedBoundedContextIR),
          indent,
        );
      }
      if (st.read.op === "all") {
        const reader = ref(tsNamed(NODE_MODULES.projections, projectionRowsReaderName(p)));
        return [`${indent}const ${name} = await ${reader}(db);`];
      }
      const reader = ref(tsNamed(NODE_MODULES.projections, projectionRowReaderName(p)));
      const key = renderArg(st.read.key);
      return [
        `${indent}const ${name} = await ${reader}(db, ${key});`,
        `${indent}if (!${name}) ${tsNotFoundThrow(DOMAIN_NAMES.ts.type(st.projectionName), key)}`,
      ];
    },
    // The by-id read's own absence error, so the router's
    // `AggregateNotFoundError` arm answers the identical ProblemDetails.
    notFound: (st, indent) => [
      `${indent}throw new ${T.AggregateNotFoundError}(${JSON.stringify(notFoundStmtDetail(st))});`,
    ],
    // The entry point declares `resultVar` and catches `__rollback` around its
    // transaction, exactly as for an error its last statement answers.
    fail: (st, indent) => [
      `${indent}${resultVar} = ${taggedRecord(st.variantTag, renderArg(st.value))};`,
      `${indent}throw __rollback;`,
    ],
    // A held row is re-loaded through `getById` — the write-scope load every
    // op route uses — before the statement mutates or deletes it; a row
    // outside the caller's write scope throws the same not-found (→ 404).
    ...(writeScope
      ? {
          writeScope: {
            cx: writeScope,
            guard: (g, indent) => [
              `${indent}await ${handleOf(g.repoName)}.getById(${DOMAIN_NAMES.ts.binding(g.name)}.id);`,
            ],
          },
        }
      : {}),
  };
}

/** The variable a body holds a repository in: the repository stem, unless the
 *  body binds that name itself (`let buckets = Bucket.all(…)`), which would
 *  redeclare it. */
export type RepoHandle = (repoName: string) => string;

export function repoHandles(
  bodies: readonly (readonly WorkflowStmtIR[])[],
  params: readonly { name: string }[] = [],
): RepoHandle {
  const taken = new Set(
    [...namesBound(bodies), ...params.map((p) => p.name)].map((n) => DOMAIN_NAMES.ts.binding(n)),
  );
  return (repoName) => {
    let handle = DOMAIN_NAMES.ts.stem(repoName);
    while (taken.has(handle)) handle = `${handle}Repo`;
    return handle;
  };
}

const stemHandle: RepoHandle = (repoName) => DOMAIN_NAMES.ts.stem(repoName);

/** The first row of a criterion retrieval run, or `null` — the single-result
 *  read behind `Repo.find(<Criterion>)` in a `let` and an `if let`. */
function firstRowOf(
  ctx: BoundedContextIR,
  repo: string,
  retrievalName: string,
  args: readonly string[],
): string {
  return `(await ${repo}.${queryMethodName(ctx, retrievalName)}(${[...args, "{ limit: 1 }"].join(", ")}))[0] ?? null`;
}

/** A keyed listener's routing key as TypeScript: the `by <expr>` value, or
 *  the event field that name-matches the correlation field. */
function renderOrderKey(key: ListenerOrderKey, paramExprs: Map<string, string>): string {
  return key.kind === "expr"
    ? renderExprWithParams(key.expr, paramExprs)
    : `${key.param}.${key.field}`;
}

/** What a body that reads repositories tells the expression renderer. */
type ReadScope = Pick<TsRenderContext, "readRepoArgs" | "queryMethod">;

export function renderExprWithParams(
  e: ExprIR,
  paramExprs: Map<string, string>,
  thisName = "this",
  /** Resolver for the read-repo handle args a `reading`-tier domain-service
   *  call takes (domain-services.md rev. 4); threaded onto the TS render
   *  context, with the method a criterion read runs.  Empty ⇒ the expression
   *  reads no repository. */
  readScope: ReadScope = {},
): string {
  // Workflow params are local consts now; ExprIR `ref` nodes for them
  // already carry refKind="param" and the bare name.  renderTsExpr
  // emits bare names for params, which match the local consts we
  // just declared.  So a plain renderTsExpr is correct.
  //
  // `thisName` redirects `this.<stateField>` saga reads: the HTTP route
  // path leaves it `"this"` (no workflow `this` in scope there); the
  // dispatcher handler passes the loaded state-row local so
  // `this.<field>` renders as `state.field` (persisted correlation).
  void paramExprs;
  return renderTsExpr(e, { thisName, ...readScope });
}

/** Build the read-repo resolver for a workflow's `reading`-tier domain-service
 *  calls (domain-services.md rev. 4).  Given a `<service>.<op>` call,
 *  returns the repository handle var names (the repository stem) to prepend — the
 *  read-repos the service operation consumes (derived from its body), in order.
 *  A pure service op has no ports, so the resolver returns `[]` and the call
 *  renders byte-identically. */
export function readScopeOf(ctx: BoundedContextIR, handleOf: RepoHandle = stemHandle): ReadScope {
  return {
    readRepoArgs: (service, op) =>
      serviceOpReadRepos(ctx, service, op).map((p) => handleOf(p.repo)),
    queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
  };
}

/** Merge a workflow's directly-used repos with the read-repo repos its
 *  `reading`-tier domain-service calls require, de-duplicated by repository
 *  name (a repo the workflow already constructs is not added twice).  Service
 *  ports append after the workflow's own repos so a port-only project stays a
 *  pure extension. */
function mergeReadRepoRepos(
  own: { repoName: string; aggName: string }[],
  wf: WorkflowIR,
  ctx: BoundedContextIR,
): { repoName: string; aggName: string }[] {
  return withReadRepoRepos(own, serviceReadRepos(wf.statements, [], ctx));
}

/** The statements-and-expressions form of {@link mergeReadRepoRepos}, for the
 *  explicit-handler builder. */
export function mergeHandlerReadRepoRepos(
  own: { repoName: string; aggName: string }[],
  statements: WorkflowStmtIR[],
  extraExprs: readonly ExprIR[],
  ctx: BoundedContextIR,
): { repoName: string; aggName: string }[] {
  return withReadRepoRepos(own, serviceReadRepos(statements, extraExprs, ctx));
}

export function collectReposForWorkflow(wf: {
  statements: WorkflowStmtIR[];
  savesAtExit: { name: string; aggName: string; repoName: string }[];
}): {
  repoName: string;
  aggName: string;
}[] {
  return reposNeeded([wf.statements], wf.savesAtExit);
}

/** Drizzle-postgres `isolationLevel` enum values are space-cased
 *  lowercase strings.  Map DSL camelCase tokens onto them. */
/** The transaction option pinning a level, spelled per adapter (drizzle's
 *  space-cased string, MikroORM's `IsolationLevel` enum), or `""` for the
 *  connection default. */
export function transactionOpts(
  isolation: IsolationLevel | undefined,
  usingMikro: boolean,
): string {
  if (!isolation) return "";
  return usingMikro
    ? `, { isolationLevel: ${ref(tsNamed("@mikro-orm/postgresql", "IsolationLevel"))}.${mikroIsolationLevel(isolation)} }`
    : `, { isolationLevel: "${pgIsolationLevel(isolation)}" }`;
}

/** MikroORM's `IsolationLevel` enum member for an IR isolation level — the
 *  mikroorm twin of `pgIsolationLevel` (`transactional`'s option is typed by
 *  the enum, so the string spelling does not type-check). */
function mikroIsolationLevel(level: IsolationLevel): string {
  switch (level) {
    case "readUncommitted":
      return "READ_UNCOMMITTED";
    case "readCommitted":
      return "READ_COMMITTED";
    case "repeatableRead":
      return "REPEATABLE_READ";
    case "serializable":
      return "SERIALIZABLE";
  }
}

/** Request-side zod for a workflow PARAMETER.  Identical to `zodFor` except
 *  for a declared record payload, whose leaf is an `entity` TypeIR that
 *  `zodFor` renders as `z.unknown()` — the shape it uses for a containment
 *  part, which is never a request-body leaf.  A payload param IS one
 *  (`create(c: FileClaim)`), so it resolves to the `<Payload>Response` schema
 *  emitted alongside the request record instead of dropping the contract
 *  (#2864 D7/T2).  Mirrors `routes-builder.zodForResponseField`, which makes
 *  the same declared-payload exception on the response side. */
export function zodForWorkflowParam(t: TypeIR, ctx: BoundedContextIR): string {
  const pl = recordPayloadOf(t, ctx);
  // A named union is its tagged wire, declared by `recordSchemaDecl`.
  if (!pl) return bodyZod(t, ctx);
  const info = wireTypeInfo(t, "request");
  let z = `${pl.name}Response`;
  if (info.isCollection) z = `z.array(${z})`;
  // A payload schema is a named component: wrapped, so `null` stays off it.
  if (info.isNullable) z = info.isCollection ? `${z}.nullish()` : `z.lazy(() => ${z}).nullish()`;
  return z;
}

/** Value objects referenced by any workflow's parameters.  Same
 *  shape as `routes-builder.collectUsedValueObjects` but scoped to
 *  workflow params instead of aggregate-level surfaces.  Used to
 *  decide which `<Vo>Schema` declarations the workflows file needs
 *  to emit so its request schemas don't reference undefined names. */
/** Type seeds named on the context's workflow surface.  Two emission sites
 *  reference `<Vo>Schema` / `<Enum>Schema` names in this file, so both have to
 *  seed the collector or the reference resolves to nothing:
 *
 *    1. the per-workflow REQUEST schema  — `zodFor(p.type)` over `wf.params`;
 *    2. the per-workflow INSTANCE RESPONSE schema (`emitInstanceResponseSchemas`)
 *       — `zodForResponse(f.type)` over `wf.instanceWireShape`, the persisted
 *       correlation-state row.
 *
 *  (2) was missing, so a workflow whose STATE carries an enum (`claimState:
 *  ClaimState`) emitted `claimState: ClaimStateSchema` with `ClaimStateSchema`
 *  declared nowhere in the tree — TS2304 (#2864 D4).  The id-source row is the
 *  correlation token, emitted as a bare `z.string()`, so it names no schema and
 *  is not seeded: over-seeding would emit an unused `const` and trip the
 *  generated-code Biome gate.
 *
 *  The schema collectors take the transitive closure of these through value
 *  objects' own fields (see `collectReachableTypes`) so a `<Vo>Schema` body
 *  never references an undeclared `<Enum>Schema`. */
function* workflowSchemaSeeds(ctx: BoundedContextIR): Generator<TypeIR> {
  for (const wf of ctx.workflows) {
    for (const p of workflowRequestParams(wf, ctx)) yield p.type;
    for (const start of commandStarts(wf)) {
      if (start.beside) for (const p of workflowRequestParams(start.wf, ctx)) yield p.type;
    }
    for (const f of wf.instanceWireShape ?? []) {
      if (f.source !== "id") yield f.type;
    }
  }
  // A payload param's own `<Payload>Response` schema body references the
  // schema of each of ITS fields, and a payload is not a value object, so
  // `collectReachableTypes` does not descend into it.  Seeding the fields
  // directly keeps a payload holding a VO / enum from emitting a schema whose
  // body names an undeclared `<Vo>Schema`.
  for (const pl of requestPayloads(ctx)) {
    for (const f of pl.fields) yield f.type;
  }
  for (const u of requestUnions(ctx)) yield* recordFieldSeeds(u, ctx);
  // A workflow's declared result publishes its variants' fields in the same
  // file (`opUnionResponses`), a value object among them.
  for (const { wf } of ctx.workflows.flatMap(commandStarts)) {
    const t = commandCreateResult(wf)?.type;
    if (!t) continue;
    yield t;
    for (const v of t.kind === "union" ? t.variants : [t]) {
      if (v.kind !== "entity") continue;
      const pl = ctx.payloads.find((p) => p.name === v.name);
      for (const f of pl?.fields ?? []) yield f.type;
    }
  }
}

/** The record payloads a workflow's request body names: the ones a flat record
 *  start spreads into its own fields are not among them. */
function requestPayloads(ctx: BoundedContextIR): PayloadIR[] {
  const named = new Set<string>();
  for (const { wf } of ctx.workflows.flatMap(commandStarts)) {
    for (const p of workflowRequestParams(wf, ctx)) {
      const pl = recordPayloadOf(p.type, ctx);
      if (pl) named.add(pl.name);
    }
  }
  // A root-level record is every hosted context's: one declaration.
  return dedupeByName(workflowParamPayloads(ctx).filter((pl) => named.has(pl.name)));
}

/** The named unions a workflow's request body carries whole, once each. */
function requestUnions(ctx: BoundedContextIR): PayloadIR[] {
  return dedupeByName(
    ctx.workflows
      .filter(emitsCommandRoute)
      .flatMap((wf) => workflowRequestParams(wf, ctx))
      .flatMap((p) => wholeRecord(p.type, ctx) ?? [])
      .filter((r) => r.variants),
  );
}

function collectUsedValueObjects(ctx: BoundedContextIR) {
  const pool = valueObjectPool(ctx);
  const { valueObjects } = collectReachableTypes(workflowSchemaSeeds(ctx), pool);
  // Dependency order — see `collectUsedValueObjects` in routes-builder.ts.
  return orderValueObjectsByDependency(pool.filter((v) => valueObjects.has(v.name)));
}

function collectUsedEnums(ctx: BoundedContextIR) {
  const { enums } = collectReachableTypes(workflowSchemaSeeds(ctx), valueObjectPool(ctx));
  return enumPool(ctx).filter((e) => enums.has(e.name));
}

/** A reaction whose body calls a port effect keys it under the id of the
 *  message that started it (`PORT_EFFECT_KEY_BASES`), so a redelivery sends
 *  the same keys in the same order. */
function portKeyLines(statements: readonly WorkflowStmtIR[], paramName: string): string[] {
  if (!bodyPorts(statements).some((p) => p.kind === "effect")) return [];
  return [
    `  ${T.beginPortKeys}((${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey});`,
  ];
}
