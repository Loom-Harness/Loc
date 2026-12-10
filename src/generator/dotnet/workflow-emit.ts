import { foldTenancyFor } from "../../ir/enrich/fold-tenancy.js";
import { createInputFields, createOmissionValue } from "../../ir/enrich/wire-projection.js";
import { instanceLadder, ladderPredicates } from "../../ir/plan/gate-ladder.js";
import {
  auditedOpCallAggregates,
  bodyIsolation,
  dereferencedLoads,
  esStarterSharesEvent,
  eventLogTable,
  isStatelessWorkflow,
  isWorkflowSelfType,
  observableWorkflows,
  reactionBoundary,
  reposNeeded,
  resourceCalls,
  sendPrincipal,
  serviceOpReadPorts,
  servicesCalled,
  subscriptionHandler,
  workflowConsumerKey,
  workflowPostBody,
  workflowRouteErrorStatuses,
  workflowRunsInTransaction,
} from "../../ir/plan/index.js";
import { mergePatchArgs } from "../../ir/plan/request-slot.js";
import { isScalarVariant, unionInstanceName, variantTag } from "../../ir/stdlib/unions.js";
import type {
  EnrichedBoundedContextIR,
  EventSubscriptionIR,
  ExprIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../ir/types/loom-ir.js";
import {
  operationBodyUsesCurrentUser,
  operationGates,
  workflowNeedsCurrentUser,
} from "../../ir/util/op-gates.js";
import { reactorNeedsPrincipal } from "../../ir/util/system-principal.js";
import { notFoundStmtDetail, wireStatusResolver } from "../../ir/util/wire-policy.js";
import { workflowPreconditionThrowArgs } from "../_i18n/domain-floor.js";
import { finalizeCsUnit } from "../_imports/dotnet.js";
import { spellMarkers } from "../_imports/symbol.js";
import {
  camelId,
  DOMAIN_NAMES,
  opWorkflow,
  opWorkflowInstanceById,
  opWorkflowInstances,
  SCHEMA_NAMES,
} from "../_symbols/plan.js";
import { type PostBodyLeaves, renderPostBody, splitPostBody } from "../_workflow/post-body.js";
import { CS, CS_NAME, CS_PERSISTENCE_USINGS, sortedCsUsings } from "./cs-symbols.js";
import { projectionRowMethod, projectionRowsMethod } from "./projection-emit.js";

/** The resolved body of one subscription (the `on` reactor or event-`create`
 *  starter): its statements, aggregate saves, and correlation routing expr. */
type ResolvedWorkflowBody = {
  statements: WorkflowStmtIR[];
  saves: { name: string; aggName: string; repoName: string }[];
  correlation: ExprIR | undefined;
};

import { valueObjectParams } from "../../ir/plan/value-object-params.js";
import { exprUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { errorStatuses } from "../../ir/util/openapi-errors.js";
import { collectReachableTypes } from "../../ir/util/reachable-types.js";
import { mapExprChildren, workflowEmits } from "../../ir/util/walk.js";
import { wireStatus } from "../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  emitsCommandRoute,
} from "../../ir/util/workflow-command-route.js";
import { type WriteScopeContext, writeScopeContext } from "../../ir/util/write-scope-guards.js";
import { emissionSink } from "../../util/emission-sink.js";
import { plural, snake } from "../../util/naming.js";
import { renderDotnetLogCall } from "../_obs/render-dotnet.js";
import {
  workflowParamPayloads,
  workflowParamTypeSeeds,
} from "../_payload/workflow-param-payloads.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import { statementSubRegions } from "../_trace/sourcemap.js";
import { commandCreateCorrelationParam } from "../_workflow/create-state.js";
import {
  type PresenceSide,
  presenceSides,
  renderWorkflowStmtChunks,
  type WorkflowStmtTarget,
} from "../_workflow/stmt-target.js";
import { dotnetResourceAdapterFor, resourceClassName } from "./adapters/resource-clients.js";
import {
  csIdValueClrType,
  csSchemaRequiredAttr,
  dtoParam,
  maskNamer,
  noNulCharUsing,
  projectEntityExpr,
  projectToResponse,
  wireToCommandArgument,
  wireType,
} from "./dto-mapping.js";
import { dotnetNotFoundThrow } from "./emit/common.js";
import { stateInits } from "./emit/dapper.js";
import { dapperWorkflowStateColumns } from "./emit/dapper-workflow.js";
import type { OpFragment } from "./emit/entity.js";
import {
  entryControllerAnswer,
  entryErrorTestCs,
  entryResultCsLines,
  entryResultNs,
  entryUnionName,
  renderEntryUnionFile,
} from "./entry-result-emit.js";
import { csFindMethodName } from "./find-method-name.js";
import { ROLE_ROOT } from "./layout.js";
import { csFilterBypassArg, csReadOwnParams } from "./local-names.js";
import type { CsRenderContext } from "./render-expr.js";
import { collectCsExprUsings, renderCsExpr, renderCsType } from "./render-expr.js";
import { collectCsStmtUsings, renderCsStatements } from "./render-stmt.js";
import { splitUnionSuccessTags } from "./union-records.js";
import { renderWorkflowRequestValidators, requestVoValidatorName } from "./validator-emit.js";
import { csNotFoundException, csProblemResponseAttr, csRuleParams } from "./wire-policy-cs.js";
import {
  esCorrIdClass,
  esEventDbSet,
  esEventRecordClass,
  esStreamType,
  type OwnerOf,
} from "./workflow-eventsourced-emit.js";
import {
  workflowAllocateInitializer,
  workflowStateClass,
  workflowStateDbSet,
  workflowStateTable,
} from "./workflow-state-emit.js";
import {
  type BodySteps,
  bindsSentUnion,
  bodySteps,
  dotnetStepLeaves,
  hasSendOrStep,
  renderWorkflowStepsHelper,
  type SentRecordResolver,
  STEPS_HELPER_PATH,
  type StepRendering,
  undoFrame,
} from "./workflow-steps-emit.js";

// ---------------------------------------------------------------------------
// .NET workflow emission.
//
// For each `workflow X(params) [transactional] { body }` declared in the
// context, this emits:
//
//   Application/Workflows/<X>Request.cs    — wire-shape DTO
//   Application/Workflows/<X>Command.cs    — domain-typed Mediator command
//   Application/Workflows/<X>Handler.cs    — Mediator handler that
//     orchestrates the workflow body, runs saves (in a DB transaction
//     when `transactional`), and dispatches workflow-level events
//     after saves complete (after commit when transactional).
//
// Plus one shared Api/<Context>WorkflowsController.cs that maps each
// workflow Request → Command via wireToCommandArgument and dispatches
// through ISender.
// ---------------------------------------------------------------------------

const INDENT = "        ";

/** resourceName → static C# helper class, for every resource whose
 *  sourceType has a .NET ResourceAdapter.  Routes resource-op
 *  call sites + drives the `Resources/*.cs` emission and NuGet deps.
 *
 *  Exported for the EXPLICIT-HANDLER leg (`explicit-handlers-emit.ts`): a
 *  `commandHandler` / `queryHandler` body is a site the IR gate declares LEGAL
 *  for a resource-op, but its `renderArg` passed `undefined` here, so the
 *  renderer threw "reached the .NET renderer without a resource class mapping"
 *  at generate time.  Both legs derive the map the same way, from the same
 *  function, so they cannot disagree about which resources are routable. */
export function buildResourceClasses(sys: SystemIR | undefined): Map<string, string> {
  const out = emissionSink("generator/dotnet/workflow-emit");
  if (!sys) return out;
  const storeType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  for (const r of sys.dataSources) {
    const sourceType = storeType.get(r.storageName);
    if (sourceType && dotnetResourceAdapterFor(sourceType)) {
      out.set(r.name, resourceClassName(sourceType));
    }
  }
  return out;
}

/** True when the body calls a raw-verb resource op or a typed in-system api.
 *  A resource op needs the `<ns>.Resources` using only when a sourceType-routed
 *  helper class exists for it; an api-bound resource has no such class, so a
 *  typed call needs the using on its own. */
function usesResourcesNamespace(
  statements: readonly WorkflowStmtIR[],
  resourceClasses: ReadonlyMap<string, string>,
): boolean {
  const calls = resourceCalls(statements);
  return (
    (resourceClasses.size > 0 && calls.resourceOps.length > 0) || calls.remoteApiOps.length > 0
  );
}

export function emitWorkflows(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
  options?: {
    routePrefix?: string;
    sys?: SystemIR;
    sourcemap?: SourceMapRecorder;
    /** The request a workflow `send` constructs, per sent record. */
    sentRecord?: SentRecordResolver;
  },
): void {
  if (ctx.workflows.length === 0) return;
  const sourcemap = options?.sourcemap;

  // Only command-triggered workflows get the HTTP command path (Request /
  // Command / Handler + a controller POST).  An event-triggered-only workflow
  // (a pure reactor / event-create saga) has no command surface — its bodies
  // run via the in-process dispatcher's INotificationHandlers — so emitting an
  // HTTP route with an event-typed Request DTO would be bogus (and wouldn't
  // compile: an event carries no `<Event>Response` wire DTO).
  const commandWfs = ctx.workflows.filter(emitsCommandRoute);
  for (const wf of commandWfs) {
    const usage = analyseWorkflow(wf);
    const construct = `${ctx.name}.${wf.name}`;
    const requestPath = `${ROLE_ROOT.Application}/Workflows/${DOMAIN_NAMES.csharp.type(wf.name)}Request.cs`;
    const requestContent = renderRequestDto(wf, ctx, ns);
    out.set(requestPath, requestContent);
    sourcemap?.file(requestPath, finalizeCsUnit(requestContent), wf.origin, construct);
    // An expected-failure result's wire union (`Application.EntryResults`).
    const routed = commandCreateResult(wf);
    if (routed?.type.kind === "union" && commandCreateEntryResult(wf)) {
      const f = renderEntryUnionFile(routed.type, ctx, ns);
      if (!out.has(f.path)) out.set(f.path, f.content);
    }
    const commandPath = `${ROLE_ROOT.Application}/Workflows/${DOMAIN_NAMES.csharp.type(wf.name)}Command.cs`;
    const commandContent = renderCommand(wf, ns);
    out.set(commandPath, commandContent);
    sourcemap?.file(commandPath, finalizeCsUnit(commandContent), wf.origin, construct);
    const handlerPath = `${ROLE_ROOT.Application}/Workflows/${DOMAIN_NAMES.csharp.type(wf.name)}Handler.cs`;
    // Only collected when a recorder is actually threaded in — a
    // no-sourcemap run pays no per-statement bookkeeping cost.
    const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
    const handlerContent = renderHandler(
      wf,
      usage,
      ns,
      ctx,
      options?.sys,
      opFragments,
      options?.sentRecord,
    );
    if (hasSendOrStep(wf.statements)) out.set(STEPS_HELPER_PATH, renderWorkflowStepsHelper(ns));
    out.set(handlerPath, handlerContent);
    sourcemap?.file(handlerPath, finalizeCsUnit(handlerContent), wf.origin, construct);
    // Statement-granular sub-regions (source-map) — layered onto
    // the whole-file region just recorded above, anchored by exact-text
    // search against this SAME final content.
    if (sourcemap && opFragments) {
      for (const frag of opFragments) {
        sourcemap.fragment(
          handlerPath,
          finalizeCsUnit(handlerContent),
          spellMarkers(frag.fragmentText),
          frag.subRegions,
        );
      }
    }
    const fnsContent = renderWorkflowFunctions(wf, ns);
    if (fnsContent) {
      const fnsPath = `${ROLE_ROOT.Application}/Workflows/${DOMAIN_NAMES.csharp.type(wf.name)}Functions.cs`;
      out.set(fnsPath, fnsContent);
      sourcemap?.file(fnsPath, finalizeCsUnit(fnsContent), wf.origin, construct);
    }
  }
  if (commandWfs.length > 0) {
    out.set(
      `${ROLE_ROOT.Api}/${ctx.name}WorkflowsController.cs`,
      renderController(ctx, ns, commandWfs, options?.routePrefix),
    );
    // A command-workflow whose param is a value object surfaces a
    // `<Vo>Request` in its Request DTO (`record FooRequest(MoneyRequest …)`).
    // The per-aggregate request emitter only emits `<Vo>Request` for VOs
    // reachable from an AGGREGATE's surface (`valueObjectsUsedBy`) — a VO that
    // appears only as a workflow param has no such emission, so the Request
    // DTO references an undefined `MoneyRequest` (CS0246).  Emit the VO request
    // records the workflow params need into the `Application.Workflows`
    // namespace (the Request DTOs' own namespace, so they resolve unqualified),
    // mirroring the aggregate-create `<Vo>Request` shape.
    const voRequests = renderWorkflowValueObjectRequests(commandWfs, ctx, ns);
    if (voRequests) out.set(`${ROLE_ROOT.Application}/Workflows/WorkflowRequests.cs`, voRequests);
    const voValidators = renderWorkflowRequestValidators(commandWfs, ctx.valueObjects, ns);
    if (voValidators)
      out.set(`${ROLE_ROOT.Application}/Workflows/WorkflowRequestValidators.cs`, voValidators);
    // A command-workflow whose param is a declared record PAYLOAD
    // (`create(c: FileClaim)` — `docs/workflow.md`'s explicit-command form)
    // needs TWO records that nothing else emits, because a payload has no
    // owning aggregate to hang them off (#2864 D7/T2):
    //
    //   * the WIRE record `<Payload>Response`, which the Request DTO already
    //     names (`wireType`'s `entity` arm renders `<Name>Response`), and
    //   * the DOMAIN record `<Payload>`, which the Command record already
    //     names (`renderCsType`'s `entity` arm renders the bare name) and
    //     which the handler body's `command.C.<Field>` reads must be typed by
    //     — the body renderer types a payload member access at its DOMAIN
    //     type, so `Claim.Create(command.C.Cargo, …)` needs a `CargoId`, not
    //     the wire `Guid`.
    //
    // Emitting only the wire half would trade CS0246 for CS1503.  The domain
    // half is materialized from the wire half by `wireToCommandArgument`'s
    // payload arm, exactly as a VO param is.
    const payloadWire = renderWorkflowPayloadWireRecords(ctx, ns);
    if (payloadWire) out.set(`${ROLE_ROOT.Application}/Workflows/WorkflowPayloads.cs`, payloadWire);
    // One file per payload, named for the type it declares — not one pooled
    // file.  `pruneUnreferencedAmbientKernel` reads `Domain/ValueObjects/<X>.cs`
    // as "this file declares the type `X`" and drops it when no other emitted
    // file names `X`; a pooled `WorkflowPayloads.cs` declaring `FileClaim` is
    // dropped by that rule even though the Command record names `FileClaim`.
    // Per-payload files make the basename the declared name, exactly as
    // `emitValueObjects` does, so the pruner keeps them for the right reason.
    for (const [path, content] of renderWorkflowPayloadDomainRecords(ctx, ns)) {
      out.set(path, content);
    }
  }
}

/** The `<Payload>Response` WIRE records this context's command-workflow
 *  payload params reference, in the shared `Application.Workflows` namespace
 *  (the Request DTOs' own namespace, so they resolve unqualified).  Mirrors
 *  `renderWorkflowValueObjectRequests`, keyed off payload params.  Returns
 *  `undefined` when no workflow param is a payload. */
function renderWorkflowPayloadWireRecords(
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string | undefined {
  const payloads = workflowParamPayloads(ctx);
  if (payloads.length === 0) return undefined;
  const recs = payloads
    .map((pl) => {
      const params = pl.fields
        .map((f) =>
          dtoParam(wireType(f.type, ctx, "request"), DOMAIN_NAMES.csharp.prop(f.name), "request"),
        )
        .join(", ");
      return `${csSchemaRequiredAttr(params)}public sealed record ${pl.name}Response(${params});\n`;
    })
    .join("\n");
  return `// Auto-generated.
using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
${noNulCharUsing(ns, recs)}
namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

${recs}`;
}

/** The DOMAIN records for the same payloads — the type the Command record and
 *  the handler body are written against.  Emitted beside the value objects
 *  (`Domain.ValueObjects`), which every workflow file already `using`s, and
 *  which shares the payload's one-name-per-context namespace rule
 *  (`docs/payloads.md` §1: payload names share a namespace with value objects
 *  and events).  Fields carry their DOMAIN types (`renderCsType`), so an
 *  `X id` field is an `XId` and a `money` field a `decimal`. */
function renderWorkflowPayloadDomainRecords(
  ctx: EnrichedBoundedContextIR,
  ns: string,
): Map<string, string> {
  const files = emissionSink("generator/dotnet/workflow-emit");
  for (const pl of workflowParamPayloads(ctx)) {
    const params = pl.fields
      // `renderCsType` already renders an `optional(T)` as `T?`, so the
      // `f.optional` flag only adds the `?` when the TYPE does not already
      // carry it — appending unconditionally emitted `string?? Note`, which
      // is not C#.  (The same normalisation the java arm gets from `effType`.)
      .map(
        (f) =>
          `${renderCsType(f.type)}${f.optional && f.type.kind !== "optional" ? "?" : ""} ${DOMAIN_NAMES.csharp.prop(f.name)}`,
      )
      .join(", ");
    files.set(
      `${ROLE_ROOT.Domain}/ValueObjects/${pl.name}.cs`,
      `// Auto-generated.
using System;
using System.Collections.Generic;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
using ${ns}.${ROLE_ROOT.Domain}.Ids;

namespace ${ns}.${ROLE_ROOT.Domain}.ValueObjects;

public sealed record ${pl.name}(${params});
`,
    );
  }
  return files;
}

/** Emit the `<Vo>Request` records that this context's command-workflows'
 *  value-object params reference (transitively through nested VOs), into the
 *  shared `Application.Workflows` namespace.  Mirrors the per-aggregate VO
 *  request shape (`cqrs/dtos.ts`) but keyed off workflow params rather than an
 *  aggregate surface.  Returns `undefined` when no workflow param is a VO. */
function renderWorkflowValueObjectRequests(
  commandWfs: readonly WorkflowIR[],
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string | undefined {
  // Seeds include a payload param's OWN field types (`workflowParamTypeSeeds`)
  // — a VO reachable only THROUGH a payload (`command FileClaim { total: Money }`)
  // would otherwise be missed, and the emitted `<Payload>Response` record then
  // names a `MoneyRequest` this pass never emitted (CS0246, one level down
  // from #2864 D7/T2 itself).
  const { valueObjects } = collectReachableTypes(
    workflowParamTypeSeeds(commandWfs, ctx),
    ctx.valueObjects,
  );
  if (valueObjects.size === 0) return undefined;
  const recs = ctx.valueObjects
    .filter((v) => valueObjects.has(v.name))
    .map((vo) => {
      const params = vo.fields
        .map((f) =>
          dtoParam(wireType(f.type, ctx, "request"), DOMAIN_NAMES.csharp.prop(f.name), "request"),
        )
        .join(", ");
      return `${csSchemaRequiredAttr(params)}public sealed record ${vo.name}Request(${params});\n`;
    })
    .join("\n");
  return `// Auto-generated.
using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
${noNulCharUsing(ns, recs)}
namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

${recs}`;
}

// ---------------------------------------------------------------------------
// In-process event dispatch — reactor / event-create notification handlers.
//
// Mirrors the Hono in-process dispatch (#970): each channel-routed
// subscription (an `on(e: Event)` reactor or an event-triggered
// `create(e: Event)` starter) becomes a Mediator
// `INotificationHandler<TEvent>`.  The in-process dispatcher
// (Infrastructure/Events/InProcessDomainEventDispatcher.cs) publishes every
// emitted domain event as a notification, so each reactor / starter handler
// for that event type runs — and a handler's own `emit` re-enters the
// dispatcher, so choreography chains (OrderPlaced → ShipmentRequested → …)
// fan out.
//
// Correlation is persisted when the workflow declares a correlation field: the
// handler injects the AppDbContext, routes the event to a saga-state row keyed
// by that field (load-or-allocate for `create`, route-or-drop+log for `on`),
// renders the body with `this.<stateField>` reading the loaded row, and saves
// it at exit.  A workflow with no correlation field runs statelessly (a fresh
// handler per event).  See workflow-state-emit.ts for the row's POCO + EF
// configuration.
// ---------------------------------------------------------------------------

export function emitDispatchHandlers(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
  sys: SystemIR | undefined,
  /** Maps an event-sourced workflow to its OWNING context (this `ctx` may be a
   *  merged union of several), so the shared `<ctx>_events` DbSet/record type
   *  matches the schema + aggregate repository.  For a single-context system it
   *  returns `ctx.name`. */
  ownerOf: OwnerOf,
  /** Source-map recorder — present only under `--sourcemap`; undefined
   *  leaves the output untouched.  Each
   *  dispatch-handler file is per-subscription and single-workflow-attributable,
   *  so it gets a whole-file region (like `emitWorkflows`) PLUS statement
   *  sub-regions layered on top. */
  sourcemap?: SourceMapRecorder,
  /** The deployable delivers durably (`ChannelPlan.receivesDurable`): a
   *  state-based workflow's handlers claim in the consumer inbox. */
  durable = false,
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver,
): void {
  // Event-sourced saga double-append (S5b): when an event-sourced workflow has
  // BOTH an `on` reactor and an event-`create` starter for the SAME event, the
  // two `INotificationHandler` classes fan out in unspecified Mediator order —
  // a start-first-on-a-new-stream ordering double-appends.  Merge them into ONE
  // handler that reads the stream once and branches (empty → create-logic,
  // non-empty → on-logic).  Non-ES workflows and events without both an `on` and
  // a `create` stay two independent handlers (byte-identical).

  const resolveSub = (wf: WorkflowIR, sub: EventSubscriptionIR) =>
    subscriptionHandler(wf, sub) ?? null;

  for (const sub of ctx.eventSubscriptions) {
    const wf = ctx.workflows.find((w) => w.name === sub.workflow);
    if (!wf) continue;
    if (esStarterSharesEvent(wf, sub.event)) {
      // Render the merged handler once (on the `create` sub); drop the `on` sub
      // (its logic is the else-branch).
      if (sub.trigger !== "create") continue;
      const createResolved = resolveSub(wf, sub);
      const onSub = ctx.eventSubscriptions.find(
        (s) => s.workflow === sub.workflow && s.event === sub.event && s.trigger === "on",
      );
      const onResolved = onSub ? resolveSub(wf, onSub) : null;
      if (!createResolved || !onSub || !onResolved) continue;
      const className = `${DOMAIN_NAMES.csharp.type(wf.name)}On${DOMAIN_NAMES.csharp.type(sub.event)}Handler`;
      const construct = `${ctx.name}.${wf.name}`;
      const path = `${ROLE_ROOT.Application}/Workflows/${className}.cs`;
      // Only collected when a recorder is actually threaded in — a
      // no-sourcemap run pays no per-statement bookkeeping cost.
      const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
      const content = renderMergedEventSourcedHandler(
        className,
        wf,
        sub.event,
        sub,
        createResolved,
        onSub,
        onResolved,
        ns,
        ctx,
        sys,
        construct,
        ownerOf,
        opFragments,
        reactionBoundary(wf, durable).claimsInbox
          ? workflowConsumerKey(sys, ctx, sub, ctx.eventSubscriptions)
          : undefined,
        sentRecord,
      );
      out.set(path, content);
      if (hasSendOrStep([...createResolved.statements, ...onResolved.statements])) {
        out.set(STEPS_HELPER_PATH, renderWorkflowStepsHelper(ns));
      }
      sourcemap?.file(path, finalizeCsUnit(content), wf.origin, construct);
      if (sourcemap && opFragments) {
        for (const frag of opFragments)
          sourcemap.fragment(
            path,
            finalizeCsUnit(content),
            spellMarkers(frag.fragmentText),
            frag.subRegions,
          );
      }
      continue;
    }
    const resolved = resolveSub(wf, sub);
    if (!resolved) continue;
    const className = `${DOMAIN_NAMES.csharp.type(wf.name)}${sub.trigger === "on" ? "On" : "Start"}${DOMAIN_NAMES.csharp.type(sub.event)}Handler`;
    const construct = `${ctx.name}.${wf.name}`;
    const path = `${ROLE_ROOT.Application}/Workflows/${className}.cs`;
    const opFragments: OpFragment[] | undefined = sourcemap ? [] : undefined;
    const content = renderEventReactorHandler(
      className,
      wf,
      sub.trigger,
      sub.event,
      sub.param,
      resolved.correlation,
      resolved.statements,
      resolved.saves,
      ns,
      ctx,
      sys,
      construct,
      ownerOf,
      opFragments,
      reactionBoundary(wf, durable).claimsInbox
        ? workflowConsumerKey(sys, ctx, sub, ctx.eventSubscriptions)
        : undefined,
      sentRecord,
    );
    out.set(path, content);
    if (hasSendOrStep(resolved.statements)) {
      out.set(STEPS_HELPER_PATH, renderWorkflowStepsHelper(ns));
    }
    sourcemap?.file(path, finalizeCsUnit(content), wf.origin, construct);
    if (sourcemap && opFragments) {
      for (const frag of opFragments)
        sourcemap.fragment(
          path,
          finalizeCsUnit(content),
          spellMarkers(frag.fragmentText),
          frag.subRegions,
        );
    }
  }
}

/** Repos / emit / externs used by a handler body — the analyseWorkflow
 *  derivation, but over a bare statement list + its saves (reactors and
 *  event-creates carry `statements` + `savesAtExit`, not a whole WorkflowIR). */
function analyseStmts(
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
): WorkflowUsage {
  return {
    repos: new Map(reposNeeded([statements], saves).map((r) => [r.repoName, r.aggName])),
    hasEmit: workflowEmits(statements).length > 0,
    // An extern aggregate op is an ordinary method (no injected handler), so
    // there is nothing to collect; kept for the `WorkflowUsage` shape.
    externs: new Map(),
  };
}

/** The unit of work a reaction handler runs its body through. */
function injectUnitOfWork(
  fields: string[],
  ctorParamPairs: string[],
  ctorAssigns: string[],
  ns: string,
): void {
  fields.push(`    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork _uow;`);
  ctorParamPairs.push(`global::${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork uow`);
  ctorAssigns.push("_uow = uow");
}

/** A reaction's body lines (8-space indent) wrapped in
 *  `IUnitOfWork.RunInTransactionAsync`: the transaction already open on the
 *  scope, else one of its own.  A pinned `level` is passed as the first
 *  argument, so the reaction's own transaction opens at that isolation level;
 *  an unpinned reaction takes the connection default. */
function reactionTransaction(
  inner: readonly string[],
  level: import("../../ir/types/loom-ir.js").IsolationLevel | undefined,
): string[] {
  const levelArg = level ? `${CS.IsolationLevel}.${csIsolationLevel(level)}, ` : "";
  return [
    `        await _uow.RunInTransactionAsync(${levelArg}async () =>`,
    "        {",
    ...inner.map((l) => (l === "" ? l : `    ${l}`)),
    "        }, cancellationToken);",
  ];
}

/** One `INotificationHandler<TEvent>` for a reactor / event-create.  The
 *  inbound event instance binds directly as the handler's `notification`
 *  argument (already domain-typed in-process — no wire→domain conversion,
 *  unlike the HTTP command path); repos are DI-injected, the re-entrant
 *  `IDomainEventDispatcher` carries a body `emit` back to its own subscribers,
 *  and let-bound / loaded aggregates are saved at exit.
 *
 *  When the workflow declares a correlation field the handler is **persisted**:
 *  it injects the `AppDbContext`, routes the event to a saga-instance row keyed
 *  by the correlation field, and renders the body with `this.<stateField>`
 *  reading/writing that row (the `thisName: "state"` seam).  A `create` starter
 *  loads-or-allocates (seeding the key + typed defaults); an `on` reactor routes
 *  to the existing row, or — when none exists — drops the event and logs
 *  `event_unrouted` (channels.md drop+log policy).  The row is saved at exit. */
function renderEventReactorHandler(
  className: string,
  wf: WorkflowIR,
  trigger: "on" | "create",
  eventName: string,
  paramName: string,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
  ns: string,
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR | undefined,
  construct: string,
  ownerOf: OwnerOf,
  /** Source-map — when passed, pushes ONE `OpFragment` covering
   *  this handler's whole reactor-body chunk list (mirrors `renderHandler`'s
   *  `opFragments`, no re-indent here — the body renders flush, unlike the
   *  transactional command-handler tab-in). */
  opFragments?: OpFragment[],
  /** The handler's consumer-inbox key (`workflowConsumerKey`) when it claims
   *  durably delivered events; absent, it claims nothing. */
  consumerKey?: string,
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver,
): string {
  const usage = analyseStmts(statements, saves);
  // A reaction's body holds no transaction of its own: every unit it sends
  // commits in a scope of its own (`workflowSteps`).
  const steps = bodySteps(wf, statements, false);
  // A durably delivered event runs the body through the consumer inbox: one
  // transaction with the `(consumer, event_id)` claim
  // (`src/ir/plan/consumer-inbox.ts`).
  const claims = consumerKey !== undefined;
  const usings = new Set<string>();
  const persisted = !isStatelessWorkflow(wf);
  // An `eventSourced` workflow folds its `<wf>_events` stream into `state`
  // rather than loading a mutable row (workflow-and-applier.md A2-S5b).
  const eventSourced = !!wf.eventSourced;
  // A persisted handler renders `this.<stateField>` against the loaded row.
  const thisName = persisted ? "state" : "this";

  // Field declarations + ctor for injected dependencies (mirrors renderHandler).
  const fields: string[] = [];
  const ctorParamPairs: string[] = [];
  const ctorAssigns: string[] = [];
  for (const [repoName, aggName] of usage.repos.entries()) {
    const fieldName = `_${repoName.charAt(0).toLowerCase() + repoName.slice(1)}`;
    fields.push(`    private readonly I${aggName}Repository ${fieldName};`);
    ctorParamPairs.push(`I${aggName}Repository ${fieldName.replace(/^_/, "")}`);
    ctorAssigns.push(`${fieldName} = ${fieldName.replace(/^_/, "")}`);
  }
  if (usage.hasEmit) {
    fields.push("    private readonly IDomainEventDispatcher _events;");
    ctorParamPairs.push("IDomainEventDispatcher events");
    ctorAssigns.push("_events = events");
  }
  for (const ext of usage.externs.values()) {
    const ifaceName = `I${DOMAIN_NAMES.csharp.type(ext.opName)}${ext.aggName}Handler`;
    const fieldName = `_${ext.opName}${ext.aggName}Handler`;
    fields.push(`    private readonly ${ifaceName} ${fieldName};`);
    ctorParamPairs.push(`${ifaceName} ${fieldName.replace(/^_/, "")}`);
    ctorAssigns.push(`${fieldName} = ${fieldName.replace(/^_/, "")}`);
  }
  // Audited op-calls inside a reactor stage AuditRecords too — a reactor calls
  // ops inline (like the command handler), so without this an audited change
  // made in response to an event would be invisible to the audit log.  Same
  // shape as renderHandler; provenance needs nothing (it flushes in SaveAsync).
  // The reactor is an INotificationHandler dispatched through the Mediator
  // pipeline, so ExecutionContextBehavior has already opened its frame — the
  // staged row's correlation / scope / parent ids resolve from RequestContext.
  // Every audited op-call in the body, nested ones included, injects the
  // audit writer.
  const auditAggs = auditedOpCallAggregates(ctx, statements);
  const auditsOps = auditAggs.size > 0;
  if (auditsOps) {
    fields.push("    private readonly IAuditWriter _audit;");
    ctorParamPairs.push("IAuditWriter audit");
    ctorAssigns.push("_audit = audit");
    // `${ns}.Domain.Common` (RequestContext) is in the hardcoded preamble; adding
    // it here would duplicate the directive (CS0105 → error under /warnaserror).
    usings.add(`${ns}.${ROLE_ROOT.Application}.Common`);
    usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence`);
    for (const aggName of auditAggs)
      usings.add(`${ns}.${ROLE_ROOT.Application}.${plural(aggName)}.Responses`);
  }
  // The saga state lives in the AppDbContext; the `on` drop path logs via
  // ILogger.  An event-sourced workflow reads its `<wf>_events` stream
  // (Persistence.Events) and folds via the `<Wf>State` class (this handler's
  // own Application.Workflows namespace); a state-based saga reads its row POCO
  // (Persistence.Workflows).
  if (persisted) {
    // Saga persistence via a domain-termed port, NOT the
    // concrete AppDbContext.  An event-sourced saga loads/appends its
    // `<wf>_events` stream through `IWorkflowEventStore<<Wf>EventRecord>`; a
    // state-based saga loads/mutates/persists its row POCO through
    // `ISagaStateStore<<Wf>State>` (the store's `FindAsync` returns the EF-tracked
    // entity, so a `state.Prop = …; SaveChangesAsync()` still persists).  The EF
    // adapter delegates to the same scoped DbContext — identical semantics.
    // `global::`-anchor: a deployable named `api` makes `ns === "Api"`, and a
    // bare `Api.Domain...` inside `Api.Application.Workflows` mis-resolves (CS0234).
    if (eventSourced) {
      fields.push(
        `    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IWorkflowEventStore<${esEventRecordClass(wf, ownerOf)}> _eventStore;`,
      );
      ctorParamPairs.push(
        `global::${ns}.${ROLE_ROOT.Domain}.Common.IWorkflowEventStore<${esEventRecordClass(wf, ownerOf)}> eventStore`,
      );
      ctorAssigns.push("_eventStore = eventStore");
      usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events`);
    } else {
      fields.push(
        `    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.ISagaStateStore<${workflowStateClass(wf)}> _sagaState;`,
      );
      ctorParamPairs.push(
        `global::${ns}.${ROLE_ROOT.Domain}.Common.ISagaStateStore<${workflowStateClass(wf)}> sagaState`,
      );
      ctorAssigns.push("_sagaState = sagaState");
      usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows`);
    }
    if (trigger === "on") {
      fields.push(`    private readonly ${CS.ILogger}<${className}> _log;`);
      ctorParamPairs.push(`${CS.ILogger}<${className}> log`);
      ctorAssigns.push("_log = log");
    }
  }
  if (steps && !(persisted && trigger === "on")) {
    fields.push(`    private readonly ${CS.ILogger}<${className}> _log;`);
    ctorParamPairs.push(`${CS.ILogger}<${className}> log`);
    ctorAssigns.push("_log = log");
  }
  injectStepDependencies(steps, fields, ctorParamPairs, ctorAssigns);

  if (claims) {
    fields.push(
      `    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IConsumerInbox _inbox;`,
    );
    ctorParamPairs.push(`global::${ns}.${ROLE_ROOT.Domain}.Common.IConsumerInbox inbox`);
    ctorAssigns.push("_inbox = inbox");
  }
  injectUnitOfWork(fields, ctorParamPairs, ctorAssigns, ns);
  if (bindsSentUnion(statements)) usings.add(`${ns}.${ROLE_ROOT.Application}.EntryResults`);
  // Statement rendering.  The bound event param resolves to `notification`;
  // `this.<stateField>` resolves to the loaded `state` row (persisted only).
  const stmtLines: string[] = [];
  // The event reactor is never `transactional` (it has no try/catch wrapper —
  // see the tab-in note below), so declaration and drain sit at the same
  // method level and the buffer may lead the statements.  `renderHandler`'s
  // twin must NOT do this; see the note there.
  if (usage.hasEmit) stmtLines.push("        var _workflowEvents = new List<IDomainEvent>();");
  // A reactor has no request principal: it runs as the SYSTEM principal
  // (ruling D1), carrying the dispatching request's tenant and recording its
  // user as `CausedBy`.  Bound only when the body — or an operation it calls,
  // hoisted gate included — reads `currentUser` (it was an unbound CS0103).
  if (reactorNeedsPrincipal(statements, ctx)) {
    stmtLines.push(
      `        var currentUser = global::${ns}.Auth.User.SystemPrincipal(${CS_NAME.RequestContext}.Current?.CurrentUser);`,
    );
  }
  const resourceClasses = buildResourceClasses(sys);
  if (usesResourcesNamespace(statements, resourceClasses)) usings.add(`${ns}.Resources`);
  const renderArg = (e: ExprIR): string => {
    collectCsExprUsings(e, usings, ns);
    return renderExprWithEventParam(e, paramName, resourceClasses, thisName);
  };
  // Correlation routing: load-or-allocate (create) / route-or-drop+log (on).
  if (persisted) {
    const corr = wf.correlationField as string;
    const corrPascal = DOMAIN_NAMES.csharp.prop(corr);
    // The routing key: the `by <expr>` value, else the event field that
    // name-matches the correlation field (the omitted-`by` rule).
    const keyExpr = correlation
      ? renderExprWithEventParam(correlation, paramName, resourceClasses)
      : `notification.${corrPascal}`;
    stmtLines.push(`        var __key = ${keyExpr};`);
    if (eventSourced) {
      // Fold the `<wf>_events` stream into `state`.  A `create` starter folds
      // from-zero (empty stream → seeded defaults); an `on` reactor requires a
      // started saga (non-empty stream) and otherwise drops + logs.
      const st = esStreamType(wf);
      const stateCls = workflowStateClass(wf);
      stmtLines.push("        var __sid = __key.Value.ToString();");
      stmtLines.push(
        `        var __rows = await _eventStore.LoadStreamAsync("${st}", __sid, cancellationToken);`,
      );
      if (trigger === "on") {
        stmtLines.push("        if (__rows.Count == 0)");
        stmtLines.push("        {");
        stmtLines.push(
          `            ${renderDotnetLogCall("eventUnrouted", [
            { name: "workflow", valueExpr: JSON.stringify(wf.name) },
            { name: "event_type", valueExpr: JSON.stringify(eventName) },
            { name: "key", valueExpr: "__key" },
          ])}`,
        );
        stmtLines.push("            return;");
        stmtLines.push("        }");
      }
      stmtLines.push(
        `        var state = ${stateCls}._FromEvents(__key, __rows${CS.Linq}.Select(${stateCls}.RowToEvent).ToList());`,
      );
    } else {
      stmtLines.push(
        `        var state = await _sagaState.FindAsync(x => x.${corrPascal} == __key, cancellationToken);`,
      );
      if (trigger === "create") {
        // A starter creates the instance if its key is new.
        stmtLines.push("        if (state is null)");
        stmtLines.push("        {");
        stmtLines.push(`            state = ${workflowAllocateInitializer(wf, "__key")};`);
        stmtLines.push("            _sagaState.Add(state);");
        stmtLines.push("        }");
      } else {
        // A continuation needs a started instance; otherwise drop + log.
        stmtLines.push("        if (state is null)");
        stmtLines.push("        {");
        stmtLines.push(
          `            ${renderDotnetLogCall("eventUnrouted", [
            { name: "workflow", valueExpr: JSON.stringify(wf.name) },
            { name: "event_type", valueExpr: JSON.stringify(eventName) },
            { name: "key", valueExpr: "__key" },
          ])}`,
        );
        stmtLines.push("            return;");
        stmtLines.push("        }");
      }
    }
  }
  // Reactor / event-create bodies always dereference their loads → guard all.
  // Chunked (one lines-array per top-level statement) rather than the
  // pre-flattened `renderWorkflowStmts` — byte-identical either way, but the
  // per-chunk list lets us surface per-statement sub-regions to the caller
  // (source-map; mirrors `renderHandler`'s `stmtChunks`).
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    csWorkflowStmtTarget(
      ctx,
      renderArg,
      true,
      auditsOps,
      undefined,
      undefined,
      undefined,
      undefined,
      stepRendering(steps, wf, ns, sys, sentRecord, true),
    ),
    INDENT,
  );
  stmtLines.push(...stmtChunks.flat());
  if (opFragments) {
    // Replay the re-indent the body takes below: +4 inside the reaction's
    // transaction lambda, +4 more inside the inbox claim's, and +4 inside the
    // undo frame.
    const pad = (claims ? "        " : "    ") + (steps?.hasUndo ? "    " : "");
    const chunkTexts = stmtChunks.map((ls) => ls.map((l) => pad + l).join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, construct),
      });
    }
  }
  for (const save of saves) {
    const fieldName = `_${save.repoName.charAt(0).toLowerCase() + save.repoName.slice(1)}`;
    stmtLines.push(`        await ${fieldName}.SaveAsync(${save.name}, cancellationToken);`);
  }
  if (persisted && eventSourced) {
    // Append the workflow's own (folded) emitted events to its stream,
    // gap-free, then SaveChanges.  Every emit in an event-sourced workflow has
    // an applier (the A1 discipline), so all `_workflowEvents` are own-events;
    // they are also re-published below for choreography.
    if (usage.hasEmit) {
      const recordCls = esEventRecordClass(wf, ownerOf);
      const st = esStreamType(wf);
      const stateCls = workflowStateClass(wf);
      stmtLines.push(
        `        var __version = await _eventStore.MaxVersionAsync("${st}", __sid, cancellationToken);`,
      );
      stmtLines.push("        foreach (var __ev in _workflowEvents)");
      stmtLines.push("        {");
      stmtLines.push("            __version++;");
      stmtLines.push(`            _eventStore.Append(new ${recordCls}`);
      stmtLines.push("            {");
      stmtLines.push(`                StreamType = "${st}",`);
      stmtLines.push("                StreamId = __sid,");
      stmtLines.push("                Version = __version,");
      stmtLines.push("                Type = __ev.GetType().Name,");
      stmtLines.push(`                Data = ${stateCls}.ToData(__ev),`);
      stmtLines.push(`                OccurredAt = ${CS.DateTime}.UtcNow,`);
      stmtLines.push("            });");
      stmtLines.push("        }");
      stmtLines.push("        await _eventStore.SaveChangesAsync(cancellationToken);");
    }
  } else if (persisted) {
    // Persist the saga row (a new allocation, or a `this.<stateField>` mutation).
    stmtLines.push("        await _sagaState.SaveChangesAsync(cancellationToken);");
  }

  // The body runs in one transaction (`reactionBoundary`): a failure part-way
  // through leaves none of its effects, and the events its saves raise go out
  // after the commit.  A durably delivered event is claimed in the consumer
  // inbox inside that transaction.  The emit buffer stays outside both, so its
  // events dispatch after the commit.
  {
    const bufferDecl = "        var _workflowEvents = new List<IDomainEvent>();";
    let inner = stmtLines.filter((l) => l !== bufferDecl);
    if (steps?.hasUndo) inner = undoFrame(inner, wf.name, UNDO_LIST);
    if (claims) {
      inner = [
        `        await _inbox.ApplyOnceAsync(${JSON.stringify(consumerKey)}, global::${ns}.${ROLE_ROOT.Domain}.Common.OutboxDelivery.CurrentEventId, async () =>`,
        "        {",
        ...inner.map((l) => (l === "" ? l : `    ${l}`)),
        "        }, cancellationToken);",
      ];
    }
    stmtLines.length = 0;
    if (usage.hasEmit) stmtLines.push(bufferDecl);
    stmtLines.push(
      ...reactionTransaction(inner, bodyIsolation({ kind: "reaction", wf }, ctx, sys).level),
    );
  }
  let body = stmtLines.join("\n") + "\n";
  if (usage.hasEmit) {
    body +=
      `        foreach (var ev in _workflowEvents)\n` +
      `            await _events.DispatchAsync(ev, cancellationToken);\n`;
  }
  // CS1998 (async method without await) is fatal under /warnaserror.  Saves,
  // the persisted load, and emit-dispatch all `await`, so a body normally has
  // one; guard the rare pure-compute reactor by dropping `async`.
  const isAsync = /\bawait\b/.test(body);
  if (!isAsync) body += "        return ValueTask.CompletedTask;\n";

  const ctor =
    ctorParamPairs.length === 0
      ? `    public ${className}() { }`
      : `    public ${className}(${ctorParamPairs.join(", ")})\n    {\n        ${ctorAssigns.join("; ")};\n    }`;

  const aggsTouched = new Set<string>([
    ...usage.repos.values(),
    ...[...usage.externs.values()].map((e) => e.aggName),
  ]);
  const aggUsings = [
    ...new Set([...aggsTouched].map((agg) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg)};`)),
  ];
  const externUsings = [
    ...new Set(
      [...usage.externs.values()].flatMap((e) => [
        `using ${ns}.${ROLE_ROOT.Application}.${plural(e.aggName)}.Handlers;`,
        `using ${ns}.${ROLE_ROOT.Application}.${plural(e.aggName)}.Requests;`,
      ]),
    ),
  ];
  const extraUsings = sortedCsUsings(usings, [
    "System",
    "System.Linq",
    "Microsoft.Extensions.Logging",
  ]);
  return `// Auto-generated.
using System.Threading;
using System.Threading.Tasks;${extraUsings.length > 0 ? "\n" + extraUsings.join("\n") : ""}
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
${aggUsings.join("\n")}${externUsings.length > 0 ? "\n" + externUsings.join("\n") : ""}

namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

public sealed class ${className} : INotificationHandler<${eventName}>
{
${fields.join("\n")}
${ctor}

    public ${isAsync ? "async " : ""}ValueTask Handle(${eventName} notification, CancellationToken cancellationToken)
    {
${body}    }
}
`;
}

/** The append + re-publish tail for ONE branch of a merged event-sourced saga
 *  handler: the emit-list decl, the body against the shared folded `state`, the
 *  aggregate saves, then the gap-free own-event stream append + SaveChanges +
 *  re-dispatch.  Stream load + fold are shared across branches, so they are NOT
 *  emitted here.  Rendered at the 8-space base; the caller indents each branch
 *  a further level inside its `if`/`else` block. */
function renderCsEsBranch(
  wf: WorkflowIR,
  resolved: ResolvedWorkflowBody,
  paramName: string,
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR | undefined,
  usings: Set<string>,
  ns: string,
  auditsOps: boolean,
  construct: string,
  ownerOf: OwnerOf,
  /** Source-map — this branch's own `OpFragment`, pushed here so
   *  the merged handler (create + on) records TWO fragments, one per branch.
   *  The caller (`renderMergedEventSourcedHandler`) nests this branch's WHOLE
   *  returned `lines` one level (+4 spaces, uniform per-line map) inside its
   *  `if`/`else` — so the fragment text/sub-regions must replay that SAME +4
   *  re-indent onto the statement chunks before anchoring, mirroring the
   *  `renderHandler` transactional precedent. */
  opFragments?: OpFragment[],
  /** The extra indent the merged handler adds around the whole if/else: the
   *  reaction's transaction lambda, and the inbox claim's inside it. */
  outerPad = "",
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver,
): string[] {
  const usage = analyseStmts(resolved.statements, resolved.saves);
  const steps = bodySteps(wf, resolved.statements, false);
  if (bindsSentUnion(resolved.statements))
    usings.add(`${ns}.${ROLE_ROOT.Application}.EntryResults`);
  const resourceClasses = buildResourceClasses(sys);
  const renderArg = (e: ExprIR): string => {
    collectCsExprUsings(e, usings, ns);
    return renderExprWithEventParam(e, paramName, resourceClasses, "state");
  };
  const lines: string[] = [];
  if (usage.hasEmit) lines.push("        var _workflowEvents = new List<IDomainEvent>();");
  const stmtChunks = renderWorkflowStmtChunks(
    resolved.statements,
    csWorkflowStmtTarget(
      ctx,
      renderArg,
      true,
      auditsOps,
      undefined,
      undefined,
      undefined,
      undefined,
      stepRendering(steps, wf, ns, sys, sentRecord, true),
    ),
    INDENT,
  );
  lines.push(...stmtChunks.flat());
  if (opFragments) {
    // Replay the +4 re-indent the caller applies when nesting this branch
    // inside the if/else (renderMergedEventSourcedHandler's `if (__rows.Count
    // == 0)` / `else` blocks), and the undo frame's, so the fragment anchors
    // the FINAL text.
    const framePad = steps?.hasUndo ? "    " : "";
    const chunkTexts = stmtChunks.map((ls) =>
      ls.map((l) => `${outerPad}${framePad}    ${l}`).join("\n"),
    );
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(resolved.statements, chunkTexts, construct),
      });
    }
  }
  for (const save of resolved.saves) {
    const fieldName = `_${save.repoName.charAt(0).toLowerCase() + save.repoName.slice(1)}`;
    lines.push(`        await ${fieldName}.SaveAsync(${save.name}, cancellationToken);`);
  }
  if (usage.hasEmit) {
    const recordCls = esEventRecordClass(wf, ownerOf);
    const st = esStreamType(wf);
    const stateCls = workflowStateClass(wf);
    lines.push(
      `        var __version = await _eventStore.MaxVersionAsync("${st}", __sid, cancellationToken);`,
      "        foreach (var __ev in _workflowEvents)",
      "        {",
      "            __version++;",
      `            _eventStore.Append(new ${recordCls}`,
      "            {",
      `                StreamType = "${st}",`,
      "                StreamId = __sid,",
      "                Version = __version,",
      "                Type = __ev.GetType().Name,",
      `                Data = ${stateCls}.ToData(__ev),`,
      `                OccurredAt = ${CS.DateTime}.UtcNow,`,
      "            });",
      "        }",
      "        await _eventStore.SaveChangesAsync(cancellationToken);",
      "        foreach (var ev in _workflowEvents)",
      "            await _events.DispatchAsync(ev, cancellationToken);",
    );
  }
  return steps?.hasUndo ? undoFrame(lines, wf.name, UNDO_LIST) : lines;
}

/** The merged event-sourced saga handler (S5b): one `INotificationHandler` that
 *  reads the `<wf>_events` stream ONCE and branches — empty stream → the
 *  `create` starter body, non-empty → the `on` reactor body — so exactly one of
 *  the two appends regardless of Mediator's notification fan-out order.
 *  Replaces the two independent `On…`/`Start…` handler classes that otherwise
 *  double-append.  Emitted only for an event with BOTH an `on` and an
 *  event-`create` on the same event-sourced workflow. */
function renderMergedEventSourcedHandler(
  className: string,
  wf: WorkflowIR,
  eventName: string,
  createSub: EventSubscriptionIR,
  createResolved: ResolvedWorkflowBody,
  onSub: EventSubscriptionIR,
  onResolved: ResolvedWorkflowBody,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR | undefined,
  construct: string,
  ownerOf: OwnerOf,
  /** Source-map — forwarded to `renderCsEsBranch` for BOTH
   *  branches, so a merged handler records two `OpFragment`s (create + on),
   *  each anchored at its own nested position in the final `if`/`else`. */
  opFragments?: OpFragment[],
  /** The handler's consumer-inbox key when it claims durably delivered
   *  events: the claim and the stream append commit together. */
  consumerKey?: string,
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver,
): string {
  const mergedStatements = [...createResolved.statements, ...onResolved.statements];
  const mergedSaves = [...createResolved.saves, ...onResolved.saves];
  const usage = analyseStmts(mergedStatements, mergedSaves);
  const usings = new Set<string>();

  // Field declarations + ctor for injected dependencies (union of both branches).
  const fields: string[] = [];
  const ctorParamPairs: string[] = [];
  const ctorAssigns: string[] = [];
  for (const [repoName, aggName] of usage.repos.entries()) {
    const fieldName = `_${repoName.charAt(0).toLowerCase() + repoName.slice(1)}`;
    fields.push(`    private readonly I${aggName}Repository ${fieldName};`);
    ctorParamPairs.push(`I${aggName}Repository ${fieldName.replace(/^_/, "")}`);
    ctorAssigns.push(`${fieldName} = ${fieldName.replace(/^_/, "")}`);
  }
  if (usage.hasEmit) {
    fields.push("    private readonly IDomainEventDispatcher _events;");
    ctorParamPairs.push("IDomainEventDispatcher events");
    ctorAssigns.push("_events = events");
  }
  for (const ext of usage.externs.values()) {
    const ifaceName = `I${DOMAIN_NAMES.csharp.type(ext.opName)}${ext.aggName}Handler`;
    const fieldName = `_${ext.opName}${ext.aggName}Handler`;
    fields.push(`    private readonly ${ifaceName} ${fieldName};`);
    ctorParamPairs.push(`${ifaceName} ${fieldName.replace(/^_/, "")}`);
    ctorAssigns.push(`${fieldName} = ${fieldName.replace(/^_/, "")}`);
  }
  // Every audited op-call in the body, nested ones included, injects the
  // audit writer.
  const auditAggs = auditedOpCallAggregates(ctx, mergedStatements);
  const auditsOps = auditAggs.size > 0;
  if (auditsOps) {
    fields.push("    private readonly IAuditWriter _audit;");
    ctorParamPairs.push("IAuditWriter audit");
    ctorAssigns.push("_audit = audit");
    usings.add(`${ns}.${ROLE_ROOT.Application}.Common`);
    usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence`);
    for (const aggName of auditAggs)
      usings.add(`${ns}.${ROLE_ROOT.Application}.${plural(aggName)}.Responses`);
  }
  // Event-sourced saga stream via the domain `IWorkflowEventStore` port (audit
  // NOT the concrete AppDbContext.  Both branches (create/on) load
  // + append through it; the EF adapter delegates to the same scoped DbContext.
  fields.push(
    `    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IWorkflowEventStore<${esEventRecordClass(wf, ownerOf)}> _eventStore;`,
  );
  ctorParamPairs.push(
    `global::${ns}.${ROLE_ROOT.Domain}.Common.IWorkflowEventStore<${esEventRecordClass(wf, ownerOf)}> eventStore`,
  );
  ctorAssigns.push("_eventStore = eventStore");
  usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events`);

  const resourceClasses = buildResourceClasses(sys);
  if (usesResourcesNamespace(mergedStatements, resourceClasses)) usings.add(`${ns}.Resources`);

  const corr = wf.correlationField as string;
  const corrPascal = DOMAIN_NAMES.csharp.prop(corr);
  const keyExpr = createResolved.correlation
    ? renderExprWithEventParam(createResolved.correlation, createSub.param, resourceClasses)
    : `notification.${corrPascal}`;
  if (createResolved.correlation) collectCsExprUsings(createResolved.correlation, usings, ns);
  const st = esStreamType(wf);
  const stateCls = workflowStateClass(wf);

  // The whole if/else nests in the reaction's transaction lambda (+4), and
  // in the inbox claim's inside it (+4) when the workflow claims.
  const esPad = consumerKey !== undefined ? "        " : "    ";
  const createBranch = renderCsEsBranch(
    wf,
    createResolved,
    createSub.param,
    ctx,
    sys,
    usings,
    ns,
    auditsOps,
    construct,
    ownerOf,
    opFragments,
    esPad,
    sentRecord,
  );
  const onBranch = renderCsEsBranch(
    wf,
    onResolved,
    onSub.param,
    ctx,
    sys,
    usings,
    ns,
    auditsOps,
    construct,
    ownerOf,
    opFragments,
    esPad,
    sentRecord,
  );
  const stepsOf = [
    bodySteps(wf, createResolved.statements, false),
    bodySteps(wf, onResolved.statements, false),
  ];
  if (stepsOf.some((x) => x)) {
    fields.push(`    private readonly ${CS.ILogger}<${className}> _log;`);
    ctorParamPairs.push(`${CS.ILogger}<${className}> log`);
    ctorAssigns.push("_log = log");
    injectStepDependencies(
      {
        plan: new Map(),
        needsScopeFactory: stepsOf.some((x) => x?.needsScopeFactory),
        needsSender: stepsOf.some((x) => x?.needsSender),
        hasUndo: false,
      },
      fields,
      ctorParamPairs,
      ctorAssigns,
    );
  }

  const bodyLines: string[] = [
    `        var __key = ${keyExpr};`,
    "        var __sid = __key.Value.ToString();",
    `        var __rows = await _eventStore.LoadStreamAsync("${st}", __sid, cancellationToken);`,
    `        var state = ${stateCls}._FromEvents(__key, __rows${CS.Linq}.Select(${stateCls}.RowToEvent).ToList());`,
    "        if (__rows.Count == 0)",
    "        {",
    ...createBranch.map((l) => `    ${l}`),
    "        }",
    "        else",
    "        {",
    ...onBranch.map((l) => `    ${l}`),
    "        }",
  ];
  if (consumerKey !== undefined) {
    fields.push(
      `    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IConsumerInbox _inbox;`,
    );
    ctorParamPairs.push(`global::${ns}.${ROLE_ROOT.Domain}.Common.IConsumerInbox inbox`);
    ctorAssigns.push("_inbox = inbox");
    const inner = bodyLines.splice(0, bodyLines.length);
    bodyLines.push(
      `        await _inbox.ApplyOnceAsync(${JSON.stringify(consumerKey)}, global::${ns}.${ROLE_ROOT.Domain}.Common.OutboxDelivery.CurrentEventId, async () =>`,
      "        {",
      ...inner.map((l) => (l === "" ? l : `    ${l}`)),
      "        }, cancellationToken);",
    );
  }
  // The reaction runs in one transaction (`reactionBoundary`).
  injectUnitOfWork(fields, ctorParamPairs, ctorAssigns, ns);
  bodyLines.push(
    ...reactionTransaction(
      bodyLines.splice(0, bodyLines.length),
      bodyIsolation({ kind: "reaction", wf }, ctx, sys).level,
    ),
  );
  const body = bodyLines.join("\n") + "\n";

  const ctor =
    ctorParamPairs.length === 0
      ? `    public ${className}() { }`
      : `    public ${className}(${ctorParamPairs.join(", ")})\n    {\n        ${ctorAssigns.join("; ")};\n    }`;

  const aggsTouched = new Set<string>([
    ...usage.repos.values(),
    ...[...usage.externs.values()].map((e) => e.aggName),
  ]);
  const aggUsings = [
    ...new Set([...aggsTouched].map((agg) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg)};`)),
  ];
  const externUsings = [
    ...new Set(
      [...usage.externs.values()].flatMap((e) => [
        `using ${ns}.${ROLE_ROOT.Application}.${plural(e.aggName)}.Handlers;`,
        `using ${ns}.${ROLE_ROOT.Application}.${plural(e.aggName)}.Requests;`,
      ]),
    ),
  ];
  const extraUsings = sortedCsUsings(usings, ["System", "System.Linq"]);
  return `// Auto-generated.
using System.Threading;
using System.Threading.Tasks;${extraUsings.length > 0 ? "\n" + extraUsings.join("\n") : ""}
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
${aggUsings.join("\n")}${externUsings.length > 0 ? "\n" + externUsings.join("\n") : ""}

namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

public sealed class ${className} : INotificationHandler<${eventName}>
{
${fields.join("\n")}
${ctor}

    public async ValueTask Handle(${eventName} notification, CancellationToken cancellationToken)
    {
${body}    }
}
`;
}

// ---------------------------------------------------------------------------
// Analysis — collect repos to inject + whether the workflow emits.
// ---------------------------------------------------------------------------

interface WorkflowUsage {
  /** repoName -> aggName, for DI. */
  repos: Map<string, string>;
  /** True when at least one `emit` statement appears. */
  hasEmit: boolean;
  /** For an extern (b) aggregate, an extern aggregate op is an ordinary method
   *  (no injected `I<Op><Agg>Handler`), so this stays empty — kept only to hold
   *  the WorkflowUsage shape the handler renderers still destructure. */
  externs: Map<string, { aggName: string; opName: string }>;
}

function analyseWorkflow(wf: WorkflowIR): WorkflowUsage {
  return analyseStmts(wf.statements, wf.savesAtExit);
}

// ---------------------------------------------------------------------------
// Request DTO — wire-shape parameter record.
// ---------------------------------------------------------------------------

function renderRequestDto(wf: WorkflowIR, ctx: EnrichedBoundedContextIR, ns: string): string {
  const params = wf.params
    .map((p) =>
      dtoParam(wireType(p.type, ctx, "request"), DOMAIN_NAMES.csharp.prop(p.name), "request"),
    )
    .join(", ");
  return `// Auto-generated.
using System.ComponentModel.DataAnnotations;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
${noNulCharUsing(ns, params)}
namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

${csSchemaRequiredAttr(params)}public sealed record ${DOMAIN_NAMES.csharp.type(wf.name)}Request(${params});
`;
}

// ---------------------------------------------------------------------------
// Mediator command — domain-typed parameter record.
// ---------------------------------------------------------------------------

function renderCommand(wf: WorkflowIR, ns: string): string {
  const params = wf.params
    .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`)
    .join(", ");
  // `create(…): T` — the command carries its result type (`ICommand<T>`), the
  // commandHandler shape; a result-less workflow keeps the unit `ICommand`.
  const result = commandCreateResult(wf);
  const iface = result ? `ICommand<${workflowResultCs(wf, result.type, ns)}>` : "ICommand";
  return `// Auto-generated.
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

public sealed record ${DOMAIN_NAMES.csharp.type(wf.name)}Command(${params}) : ${iface};
`;
}

// Workflow `function` helpers — a `public static` method per helper on a shared
// `<Wf>Functions` class.  A workflow's body renders into several handler /
// reactor classes, so a static class (no receiver) is callable from all of them
// without duplication and immune to the `thisName: "state"` reactor seam.
// Pure over params (validator-guaranteed); params use the raw name (like the
// aggregate-function emitter) so body param refs resolve.  Both the expression
// form and the pure block form (domain-services.md rev. 4) are supported.
function renderWorkflowFunctions(wf: WorkflowIR, ns: string): string | undefined {
  const fns = wf.functions ?? [];
  if (fns.length === 0) return undefined;
  const renderCtx: CsRenderContext = { thisName: "this" };
  // Seed the standard domain usings (mirroring the handler/command files):
  // `Domain.Common` carries `DomainException` for a block body's `precondition`;
  // Ids / ValueObjects / Enums carry any types the signature or body reference.
  // `collectCs*Usings` then adds anything else the bodies touch (e.g. domain services).
  const usings = new Set<string>([
    `${ns}.${ROLE_ROOT.Domain}.Common`,
    `${ns}.${ROLE_ROOT.Domain}.Ids`,
    `${ns}.${ROLE_ROOT.Domain}.ValueObjects`,
    `${ns}.${ROLE_ROOT.Domain}.Enums`,
  ]);
  const methods = fns.flatMap((fn) => {
    const params = fn.params
      .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.binding(p.name)}`)
      .join(", ");
    const head = `    public static ${renderCsType(fn.returnType)} ${DOMAIN_NAMES.csharp.op(fn.name)}(${params})`;
    if ("expr" in fn.body) {
      collectCsExprUsings(fn.body.expr, usings, ns);
      return [`${head} => ${renderCsExpr(fn.body.expr, renderCtx)};`];
    }
    collectCsStmtUsings(fn.body.stmts, usings, ns);
    const body = renderCsStatements(fn.body.stmts, renderCtx);
    return [head, "    {", ...(body.length > 0 ? [body] : []), "    }"];
  });
  const usingLines = sortedCsUsings(usings);
  return `// Auto-generated.
${usingLines.join("\n")}${usingLines.length > 0 ? "\n" : ""}
namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

public static class ${DOMAIN_NAMES.csharp.type(wf.name)}Functions
{
${methods.join("\n")}
}
`;
}

// ---------------------------------------------------------------------------
// Handler — orchestrates the workflow body.
// ---------------------------------------------------------------------------

function renderHandler(
  wf: WorkflowIR,
  usage: WorkflowUsage,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR | undefined,
  /** Source-map (workflow-body statement regions) — when passed,
   *  pushes ONE `OpFragment` covering this handler's whole workflow-body
   *  chunk list.  Allocated by the caller ONLY when a recorder is present
   *  (`emitWorkflows`), so a no-`--sourcemap` run pays no per-statement
   *  bookkeeping cost. */
  opFragments?: OpFragment[],
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver,
): string {
  const cmdName = `${DOMAIN_NAMES.csharp.type(wf.name)}Command`;
  const handlerName = `${DOMAIN_NAMES.csharp.type(wf.name)}Handler`;
  // Not `workflowUsesCurrentUser(wf)`: a hoisted `requires` gate is rendered at
  // the INLINE op-call site inside this body, so the principal can be needed by
  // a workflow that never spells `currentUser` itself (CS0103 otherwise).
  const usesUser = workflowNeedsCurrentUser(wf, ctx);
  // `create(…): T { … return <expr> }` — the handler returns the value instead
  // of `Unit` (the route answers 200 with it).
  const result = commandCreateResult(wf);
  const resultCs = result ? workflowResultCs(wf, result.type, ns) : "Unit";
  const er = commandCreateEntryResult(wf);
  const writeScope = writeScopeContext(wf.statements, ctx);
  const inTx = workflowRunsInTransaction(wf, ctx);
  const steps = bodySteps(wf, wf.statements, inTx);
  const entryUsing = bindsSentUnion(wf.statements);
  // F58 — a state-bearing workflow's COMMAND handler must load-or-allocate the
  // same saga row `renderEventReactorHandler` does and render the body against
  // it.  Without this the body's own-state writes rendered `this.<Field>` on a
  // handler class that has no such member, and the correlation row was never
  // created, so a later `on` reactor logged `event_unrouted` forever.  The key
  // is the create param that name-matches the correlation field — the
  // command-side twin of the reactor's omitted-`by` rule.
  const corrParam = commandCreateCorrelationParam(wf);
  const wfThis = corrParam ? "state" : "this";
  // Effective isolation: workflow's `transactional(<level>)` wins; else
  // the state-kind dataSource for this context's `isolationLevel:`; else
  // undefined (connection default applies at runtime).
  const effectiveIsolation = bodyIsolation({ kind: "workflow", wf }, ctx, sys).level;
  // Workflow handler emits domain-logic statements via renderCsExpr and
  // (when transactional with an explicit isolation level) an
  // IsolationLevel.X enum literal.  Both surfaces may reach namespaces
  // outside the SDK's implicit-usings set — collect them per file.
  const usings = new Set<string>();
  // The `IsolationLevel.X` enum literal passed to `IUnitOfWork.BeginTransactionAsync`
  // is written through `ref` (System.Data).  The transaction itself goes
  // through the domain `IUnitOfWork` port, NOT `_db.Database.BeginTransactionAsync`,
  // so the handler needs no EntityFrameworkCore namespace.
  if (usesUser) usings.add(`${ns}.Auth`);
  if (entryUsing) usings.add(`${ns}.${ROLE_ROOT.Application}.EntryResults`);
  // Field declarations for injected dependencies.
  const repoEntries = [...usage.repos.entries()];
  const fields: string[] = [];
  const ctorParamPairs: string[] = [];
  const ctorAssigns: string[] = [];
  for (const [repoName, aggName] of repoEntries) {
    const fieldName = `_${repoName.charAt(0).toLowerCase() + repoName.slice(1)}`;
    fields.push(`    private readonly I${aggName}Repository ${fieldName};`);
    ctorParamPairs.push(`I${aggName}Repository ${fieldName.replace(/^_/, "")}`);
    ctorAssigns.push(`${fieldName} = ${fieldName.replace(/^_/, "")}`);
  }
  if (usage.hasEmit) {
    fields.push("    private readonly IDomainEventDispatcher _events;");
    ctorParamPairs.push("IDomainEventDispatcher events");
    ctorAssigns.push("_events = events");
  }
  if (inTx) {
    // Commit boundary via the domain `IUnitOfWork` port —
    // NOT the concrete `AppDbContext`.  The EF adapter opens the transaction on
    // the SAME scoped DbContext the repositories share, so `repo.SaveAsync`
    // inside the transaction commits atomically (identical semantics).
    // `global::`-anchor: a deployable named `api` makes `ns === "Api"`, and a
    // bare `Api.Domain...` inside `Api.Application.Workflows` would mis-resolve
    // the leading `Api` (CS0234).
    fields.push(`    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork _uow;`);
    ctorParamPairs.push(`global::${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork uow`);
    ctorAssigns.push("_uow = uow");
  }
  if (usesUser) {
    fields.push("    private readonly ICurrentUserAccessor _currentUser;");
    ctorParamPairs.push("ICurrentUserAccessor currentUser");
    ctorAssigns.push("_currentUser = currentUser");
  }
  if (corrParam) {
    // Same domain-termed port the reactor injects — the EF adapter's
    // `FindAsync` returns the TRACKED entity, so a `state.Prop = …` +
    // `SaveChangesAsync()` persists.  `global::`-anchored for the same reason
    // the reactor is (a deployable named `api` makes `ns === "Api"`).
    fields.push(
      `    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.ISagaStateStore<${workflowStateClass(wf)}> _sagaState;`,
    );
    ctorParamPairs.push(
      `global::${ns}.${ROLE_ROOT.Domain}.Common.ISagaStateStore<${workflowStateClass(wf)}> sagaState`,
    );
    ctorAssigns.push("_sagaState = sagaState");
    usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows`);
  }
  // Workflow lifecycle narrative (workflow_started / workflow_completed) — the
  // command handler always logs both, so inject the catalog logger
  // (`renderDotnetLogCall` assumes a `_log` ILogger field).  Shared catalog
  // identity (field `workflow`) across every backend.
  fields.push(`    private readonly ${CS.ILogger}<${handlerName}> _log;`);
  ctorParamPairs.push(`${CS.ILogger}<${handlerName}> log`);
  ctorAssigns.push("_log = log");
  injectStepDependencies(steps, fields, ctorParamPairs, ctorAssigns);
  // Extern op-call DI: each unique extern target needs its
  // user-supplied IXAggHandler injected.  Field name follows the
  // op+agg convention (`_confirmOrderHandler`).
  for (const ext of usage.externs.values()) {
    const ifaceName = `I${DOMAIN_NAMES.csharp.type(ext.opName)}${ext.aggName}Handler`;
    const fieldName = `_${ext.opName}${ext.aggName}Handler`;
    fields.push(`    private readonly ${ifaceName} ${fieldName};`);
    ctorParamPairs.push(`${ifaceName} ${fieldName.replace(/^_/, "")}`);
    ctorAssigns.push(`${fieldName} = ${fieldName.replace(/^_/, "")}`);
  }
  // Audited op-calls inside the workflow stage AuditRecords via IAuditWriter —
  // the per-operation handler's audit path, which a workflow's inline op-calls
  // would otherwise skip (audit-completeness gap, the sibling of the Hono one).
  // Inject the writer + the usings the staged record and its before/after wire
  // projection (`new <Agg>Response(...)`) need, when any audited op-call is
  // present.  Provenance needs nothing here — it already flushes inside SaveAsync.
  // Every audited op-call in the body, nested ones included, injects the
  // audit writer.
  const auditAggs = auditedOpCallAggregates(ctx, wf.statements);
  const auditsOps = auditAggs.size > 0;
  if (auditsOps) {
    fields.push("    private readonly IAuditWriter _audit;");
    ctorParamPairs.push("IAuditWriter audit");
    ctorAssigns.push("_audit = audit");
    // `${ns}.Domain.Common` (RequestContext) is already in the hardcoded
    // preamble below, so adding it here would duplicate the directive (CS0105
    // → error under /warnaserror).  Only the non-preamble usings are added.
    usings.add(`${ns}.${ROLE_ROOT.Application}.Common`);
    usings.add(`${ns}.${ROLE_ROOT.Infrastructure}.Persistence`);
    for (const aggName of auditAggs)
      usings.add(`${ns}.${ROLE_ROOT.Application}.${plural(aggName)}.Responses`);
  }

  // Reading-tier domain-service calls (domain-services.md rev. 4): a
  // `reading` service is a DI'd `sealed class`, so the orchestrating workflow
  // INJECTS it (`_registration`) and calls through the instance —
  // `await _registration.IsEmailAvailableAsync(...)` — rather than the static
  // `Registration.IsEmailAvailable(...)` a pure service emits.  The container
  // threads the service's own read-repository, so the workflow injects only the
  // service, NOT that repo (the .NET divergence from the TS read-port arg).
  const readingServices = collectReadingServices(wf, ctx);
  for (const svcName of readingServices) {
    fields.push(
      `    private readonly ${DOMAIN_NAMES.csharp.type(svcName)} _${DOMAIN_NAMES.csharp.stem(svcName)};`,
    );
    ctorParamPairs.push(
      `${DOMAIN_NAMES.csharp.type(svcName)} ${DOMAIN_NAMES.csharp.stem(svcName)}`,
    );
    ctorAssigns.push(
      `_${DOMAIN_NAMES.csharp.stem(svcName)} = ${DOMAIN_NAMES.csharp.stem(svcName)}`,
    );
  }
  if (readingServices.size > 0) usings.add(`${ns}.${ROLE_ROOT.Domain}.Services`);
  const readingCall = workflowReadingServiceCallResolver(ctx);

  // Statement rendering.
  const stmtLines: string[] = [];
  // `_workflowEvents` is declared by the BODY ASSEMBLY below, not here.  A
  // `transactional` workflow wraps `stmtLines` in `try { … }`, while the drain
  // (`foreach (var ev in _workflowEvents)`) runs AFTER the try/catch so it
  // dispatches only on commit.  Declaring the buffer among the statements
  // therefore scoped it to the `try`, and the drain could not see it — CS0103
  // ("The name '_workflowEvents' does not exist in the current context") on
  // every `transactional` workflow whose body emits an event.  The
  // non-transactional path could not reach it: there `stmtLines` and the drain
  // are already at the same method level.
  if (usesUser) {
    // Materialise `currentUser` so the rendered `renderCsExpr` output
    // (which emits the literal token `currentUser`) resolves against
    // the request-scoped accessor.
    stmtLines.push("        var currentUser = _currentUser.User;");
  }
  // Workflow params resolve to bare-identifier `name` refs in the ExprIR, but
  // in a command handler they must print as `cmd.<PascalName>`.
  // renderExprWithCmdParams rewrites those refs at render time, keyed by the
  // workflow's param-name set.
  const paramNames = new Set(wf.params.map((p) => p.name));
  // Resource-op routing: resourceName → static helper class,
  // built from the system's resources + storages.  Empty when the
  // deployable wires no consumable resources.
  const resourceClasses = buildResourceClasses(sys);
  if (usesResourcesNamespace(wf.statements, resourceClasses)) usings.add(`${ns}.Resources`);
  const renderArg = (e: import("../../ir/types/loom-ir.js").ExprIR): string => {
    // Collect the rendered expression's non-implicit namespaces adjacent
    // to rendering (`renderArg` is the single choke point for every
    // workflow expression the handler emits) instead of threading a Set
    // through the renderer.  The cmd-param rewrite only renames refs, so
    // the `matches` shape collectCsExprUsings keys off is unchanged.
    collectCsExprUsings(e, usings, ns);
    return renderExprWithCmdParams(e, paramNames, resourceClasses, readingCall, undefined, wfThis);
  };

  if (corrParam) {
    // Load-or-allocate, keyed by the correlation command field.  Inside the
    // transactional path this rides `stmtLines`, which the tx branch below
    // re-indents into the `try` — so the instance write commits (or rolls back)
    // with the aggregates the workflow orchestrates.
    const corrPascal = DOMAIN_NAMES.csharp.prop(wf.correlationField as string);
    // The key comes off the COMMAND PARAM (`corrParam`), which is only the
    // correlation field's own name in the name-match spelling; in the
    // `create start(order: Order id) { orderId := order }` spelling the record
    // member is `Order`, and `command.OrderId` would be a CS1061 on a record
    // with no such member.  The state-side comparison stays `corrPascal` —
    // that IS the row's column.
    stmtLines.push(`        var __key = command.${DOMAIN_NAMES.csharp.prop(corrParam.name)};`);
    stmtLines.push(
      `        var state = await _sagaState.FindAsync(x => x.${corrPascal} == __key, cancellationToken);`,
    );
    // A fresh row is not tracked until the state-row save step, the body's
    // last write: a body that fails part-way leaves no row, while every
    // repository save before the failure (on the shared context) stays.
    stmtLines.push("        var __stateIsNew = state is null;");
    stmtLines.push(`        state ??= ${workflowAllocateInitializer(wf, "__key")};`);
  }
  // Guard exactly the getById loads this command handler later dereferences
  // (op-call targets); loads only read to seed a `create` stay unguarded.
  const dereffedLoads = dereferencedLoads(wf.statements);
  // Chunked (one lines-array per top-level statement) rather than the
  // pre-flattened `renderWorkflowStmts` — byte-identical either way
  // (`renderWorkflowStmts` IS `chunks.flat()` by construction), but the
  // per-chunk list lets us surface per-statement sub-regions to the caller
  // that owns the recorder + this file's final content (source-map).
  const stmtChunks = renderWorkflowStmtChunks(
    wf.statements,
    csWorkflowStmtTarget(
      ctx,
      renderArg,
      dereffedLoads,
      auditsOps,
      writeScope,
      undefined,
      undefined,
      undefined,
      stepRendering(steps, wf, ns, sys, sentRecord, false),
    ),
    INDENT,
    wf.savesAtExit,
  );
  stmtLines.push(...stmtChunks.flat());
  if (opFragments) {
    // CAREFUL: the transactional path below re-indents the WHOLE `stmtLines`
    // array by 4 spaces (a uniform, per-line map) before it lands in `body` —
    // the fragment text/sub-regions must reflect that FINAL text, so apply
    // the identical re-indent to each chunk here rather than to the
    // already-rendered (pre-transform) chunks.  A per-line map distributes
    // over any sub-array, so re-indenting just the statement chunks is
    // equivalent to re-indenting them as part of the larger `stmtLines`.
    const finalChunks =
      inTx || steps?.hasUndo ? stmtChunks.map((ls) => ls.map((l) => "    " + l)) : stmtChunks;
    const chunkTexts = finalChunks.map((ls) => ls.join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(wf.statements, chunkTexts, `${ctx.name}.${wf.name}`),
      });
    }
  }
  // The steps after the body, in the plan's order (`workflowPostBody`).  The
  // steps before the commit render among `stmtLines`, which the transactional
  // path re-indents into its `try`; the rest render after it.  Only the
  // spelling of each step is .NET's.
  const errTest =
    er && result ? entryErrorTestCs(er, result.type, ns, "workflowResult") : undefined;
  const leaves: PostBodyLeaves = {
    exitSaves: (st) =>
      st.saves.map(
        (save) =>
          `        await _${save.repoName.charAt(0).toLowerCase() + save.repoName.slice(1)}.SaveAsync(${save.name}, cancellationToken);`,
      ),
    // Each audited call writes its row inline (`csWorkflowStmtTarget`).
    auditFlush: () => [],
    // A fresh row joins the context here, with the body's last write.
    stateRowSave: () => [
      "        if (__stateIsNew) _sagaState.Add(state);",
      "        await _sagaState.SaveChangesAsync(cancellationToken);",
    ],
    // A repository's `SaveAsync` flushes its aggregate's provenance lineage.
    provenanceFlush: () => [],
    // A durable workflow emit is owed with the workflow's writes: its outbox
    // row commits with `tx`, and only the remaining events dispatch after.
    durableCapture: () => [
      "        var __afterCommit = new List<IDomainEvent>(await tx.CaptureDurableAsync(_events, _workflowEvents, cancellationToken));",
      "        _workflowEvents.Clear();",
      "        _workflowEvents.AddRange(__afterCommit);",
    ],
    // The result is read where the body's locals are in scope — inside the
    // `try` of a transactional workflow, so it is the value the commit made
    // durable — and returned after the commit and the event drain.
    result: () => {
      if (er && result?.type.kind === "union") {
        return entryResultCsLines(
          er,
          result.type,
          renderArg,
          ctx,
          ns,
          INDENT,
          "workflowResult",
          wfThis,
        );
      }
      if (result && isWorkflowSelfType(wf, result.type)) {
        // `create(…): <Wf> { …; return this }` — the saved instance state.
        return [
          `        workflowResult = new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${(
            wf.instanceWireShape ?? []
          )
            .map((f) =>
              projectToResponse(`${wfThis}.${DOMAIN_NAMES.csharp.prop(f.name)}`, f.type, ctx),
            )
            .join(", ")});`,
        ];
      }
      return result ? [`        workflowResult = ${renderArg(result.value)};`] : [];
    },
    commit: (st) => [
      ...(st.entry && errTest
        ? [
            `            if (${errTest}) await tx.RollbackAsync(cancellationToken);`,
            "            else await tx.CommitAsync(cancellationToken);",
          ]
        : ["            await tx.CommitAsync(cancellationToken);"]),
      "        }",
      "        catch",
      "        {",
      "            await tx.RollbackAsync(cancellationToken);",
      "            throw;",
      "        }",
    ],
    // A rolled-back command announces nothing: the deferral is disposed
    // unflushed and the workflow's own emits are dropped.
    aggregateEventsFlush: (st) => [
      st.entry && errTest
        ? `        if (!(${errTest})) await __deferral.FlushAsync(cancellationToken);`
        : "        await __deferral.FlushAsync(cancellationToken);",
    ],
    entryErrorAnswer: () => (errTest ? [`        if (${errTest}) return workflowResult;`] : []),
    emitDispatch: () => [
      "        foreach (var ev in _workflowEvents)",
      "            await _events.DispatchAsync(ev, cancellationToken);",
    ],
  };
  const [beforeCommit, fromCommit] = splitPostBody(workflowPostBody(wf, ctx), "commit");
  stmtLines.push(...renderPostBody(beforeCommit, leaves));

  // `workflow_started` at handler entry (before any tx begins); `workflow_completed`
  // on the success tail (after emits dispatch, before returning Unit) — a thrown
  // guard / domain error short-circuits past it.
  const startedLog = `        ${renderDotnetLogCall("workflowStarted", [
    { name: "workflow", valueExpr: JSON.stringify(wf.name) },
  ])}\n`;
  const completedLog = `        ${renderDotnetLogCall("workflowCompleted", [
    { name: "workflow", valueExpr: JSON.stringify(wf.name) },
  ])}\n`;

  let body: string = startedLog;
  // Declared at METHOD level so both the writer (inside the transaction) and
  // the drain (after the try/catch, so it dispatches only on commit) can see
  // it.  Emitted for both paths, keeping the non-transactional output
  // byte-identical to where the declaration used to lead `stmtLines`.
  if (usage.hasEmit) body += "        var _workflowEvents = new List<IDomainEvent>();\n";
  if (result) body += `        ${resultCs} workflowResult = default!;\n`;
  if (inTx) {
    const beginCall = effectiveIsolation
      ? `_uow.BeginTransactionAsync(${CS.IsolationLevel}.${csIsolationLevel(effectiveIsolation)}, cancellationToken)`
      : `_uow.BeginTransactionAsync(cancellationToken)`;
    // Aggregate events raised by the body's saves buffer in this scope and
    // dispatch only after CommitAsync (banking-eval B-04); a rollback
    // disposes the scope unflushed.  See `DomainEventDeferral` (common.ts).
    body +=
      `        using var __deferral = DomainEventDeferral.Begin();\n` +
      `        await using var tx = await ${beginCall};\n` +
      `        try\n` +
      `        {\n` +
      stmtLines.map((l) => "    " + l).join("\n") +
      "\n";
  } else if (steps?.hasUndo) {
    // A failure after a committed step runs the undos it pushed.
    const tail = renderPostBody(fromCommit, leaves);
    body += undoFrame([...stmtLines, ...tail], wf.name, UNDO_LIST).join("\n") + "\n";
  } else {
    body += stmtLines.join("\n") + "\n";
  }
  if (!steps?.hasUndo || inTx) {
    for (const l of renderPostBody(fromCommit, leaves)) body += `${l}\n`;
  }
  body += completedLog;
  body += result ? "        return workflowResult;\n" : "        return Unit.Value;\n";

  const ctor =
    ctorParamPairs.length === 0
      ? `    public ${handlerName}() { }`
      : `    public ${handlerName}(${ctorParamPairs.join(", ")})\n    {\n        ${ctorAssigns.join("; ")};\n    }`;

  // Per-aggregate namespace imports.  Repos/aggregate types live
  // in `Domain.<Plural>`; extern handler interfaces + their request
  // DTOs live in `Application.<Plural>.{Handlers,Requests}`.
  const aggsTouched = new Set<string>([
    ...usage.repos.values(),
    ...[...usage.externs.values()].map((e) => e.aggName),
  ]);
  const aggUsings = [
    ...new Set([...aggsTouched].map((agg) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg)};`)),
  ];
  const externUsings = [
    ...new Set(
      [...usage.externs.values()].flatMap((e) => [
        `using ${ns}.${ROLE_ROOT.Application}.${plural(e.aggName)}.Handlers;`,
        `using ${ns}.${ROLE_ROOT.Application}.${plural(e.aggName)}.Requests;`,
      ]),
    ),
  ];
  const extraUsings = sortedCsUsings(usings, ["System.Data", "Microsoft.Extensions.Logging"]);
  return `// Auto-generated.
using System.Threading;
using System.Threading.Tasks;${extraUsings.length > 0 ? "\n" + extraUsings.join("\n") : ""}
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
${aggUsings.join("\n")}${externUsings.length > 0 ? "\n" + externUsings.join("\n") : ""}

namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

public sealed class ${handlerName} : ICommandHandler<${cmdName}, ${resultCs}>
{
${fields.join("\n")}
${ctor}

    public async ValueTask<${resultCs}> Handle(${cmdName} command, CancellationToken cancellationToken)
    {
${body}    }
}
`;
}

/** The body's list of undo closures. */
const UNDO_LIST = "__undos";

/** Constructor injection of what a body's steps dispatch through: the scope
 *  factory its own-commit units open scopes with, and the sender of the scope
 *  the body itself runs in. */
function injectStepDependencies(
  steps: BodySteps | undefined,
  fields: string[],
  ctorParamPairs: string[],
  ctorAssigns: string[],
): void {
  if (steps?.needsScopeFactory) {
    fields.push("    private readonly IServiceScopeFactory _scopeFactory;");
    ctorParamPairs.push("IServiceScopeFactory scopeFactory");
    ctorAssigns.push("_scopeFactory = scopeFactory");
  }
  if (steps?.needsSender) {
    fields.push("    private readonly ISender _sender;");
    ctorParamPairs.push("ISender sender");
    ctorAssigns.push("_sender = sender");
  }
}

/** How a body's steps render (`workflowSteps`): its plan, and whose principal
 *  the sent commands' gates are checked against (`sendPrincipal`). */
function stepRendering(
  steps: BodySteps | undefined,
  wf: WorkflowIR,
  ns: string,
  sys: SystemIR | undefined,
  sentRecord: SentRecordResolver | undefined,
  reaction: boolean,
): StepRendering | undefined {
  if (!steps) return undefined;
  return {
    workflow: wf.name,
    plan: steps.plan,
    records: sentRecord ?? (() => undefined),
    ns,
    systemPrincipal: sendPrincipal({ reaction }) === "system" && sys?.user !== undefined,
    bodySender: "_sender",
    undoList: UNDO_LIST,
  };
}

/** Maps DSL isolation levels to System.Data.IsolationLevel members. */
function csIsolationLevel(level: import("../../ir/types/loom-ir.js").IsolationLevel): string {
  switch (level) {
    case "readUncommitted":
      return "ReadUncommitted";
    case "readCommitted":
      return "ReadCommitted";
    case "repeatableRead":
      return "RepeatableRead";
    case "serializable":
      return "Serializable";
  }
}

/** Render the omission value of a create-input field the workflow `create`
 * left unset, into the C# the named-arg `Create(...)` call passes for it:
 * a `= default`'s literal (via the workflow expr renderer), a bare bool's
 * `false`, a non-nullable collection's empty collection, or an optional's
 * `null`. */
function renderCsOmission(
  v: ReturnType<typeof createOmissionValue>,
  renderArg: (e: import("../../ir/types/loom-ir.js").ExprIR) => string,
): string {
  switch (v.kind) {
    case "default":
      return renderArg(v.expr);
    case "false":
      return "false";
    case "empty-collection":
      return "[]";
    case "null":
      return "null";
  }
}

// The .NET leaf table for the shared workflow statement spine
// (`_workflow/stmt-target.ts`). Built per render call so it captures the
// driver's `renderArg` closure (cmd-param vs event-param substitution differ
// between the handler and the reactor) and its `guardLoads` policy. The
// dispatch + `for-each` recursion live in the spine; the base indent
// (`INDENT`, 8 spaces) is threaded by the driver and `for-each` bodies step
// +`indentUnit` (4 spaces), reproducing the prior hand-indentation exactly.
export function csWorkflowStmtTarget(
  ctx: EnrichedBoundedContextIR,
  renderArg: (e: ExprIR) => string,
  guardLoads: boolean | ReadonlySet<string> = false,
  /** When true (the command-handler path), an inline `audited` op-call stages
   *  an AuditRecord via the handler's injected `_audit`; the reactor path
   *  leaves it false (no audit writer injected there). */
  audit = false,
  /** The body's write-scope requirement — present on a command body (a
   *  workflow's command handler, an explicit command handler); a reactor
   *  passes none. */
  writeScope?: WriteScopeContext,
  /** The derived history query's fully qualified type for an aggregate
   *  (`Get<Agg>HistoryQuery`) — present on the explicit-handler path, the only
   *  body a history read may stand in (`loom.history-read-placement`). */
  historyQueryType?: (aggName: string) => string,
  /** The context's `<Ctx>WorkflowInstanceReads` class, fully qualified — present
   *  on the explicit-handler path, which injects `_readDb`. */
  instanceReads?: string,
  /** The context's `<Ctx>ProjectionReads` class, fully qualified — present on
   *  the explicit-handler path, which injects `_readDb`. */
  projectionReads?: string,
  /** Present on a body that sends or steps: how its steps are rendered. */
  steps?: StepRendering,
): WorkflowStmtTarget {
  // Unique suffix per in-body audit capture so multiple audited op-calls don't
  // collide on the before/after temp-var names.
  let auditSeq = 0;
  // Same collision, one level down: every masked field projected into THIS
  // method body binds a C# `is { } …` pattern variable in the body's scope, and
  // each audited op-call renders the projection twice (before + after).  One
  // namer per rendered body hands out a distinct name to every wrap — see
  // `MaskNamer` in dto-mapping.ts.
  const maskNames = maskNamer();
  // The `Run<Name>Async` method's own `bypass` / `cancellationToken` names —
  // each yields to a same-named retrieval param, so a call passing them by
  // name must spell the yielded name.
  const runOwnParams = (retrievalName: string) =>
    csReadOwnParams(
      (ctx.retrievals ?? []).find((r) => r.name === retrievalName)?.params.map((p) => p.name) ?? [],
    );
  /** Bind `name` to the first row of a criterion retrieval run, or `null` —
   *  the single-result read behind `Repo.find(<Criterion>)` in a `let` and an
   *  `if let`. */
  const firstRowLines = (
    indent: string,
    name: string,
    fieldName: string,
    retrievalName: string,
    renderedArgs: readonly string[],
  ): string[] => {
    // page: limit 1, no offset — single result.  Named `cancellationToken` —
    // it follows the optional `ignore*` params.
    const callArgs = [
      ...renderedArgs,
      "(null, 1)",
      `${runOwnParams(retrievalName).ct}: cancellationToken`,
    ].join(", ");
    const hits = `__${name}Hits`;
    return [
      `${indent}var ${hits} = await ${fieldName}.Run${DOMAIN_NAMES.csharp.type(retrievalName)}Async(${callArgs});`,
      `${indent}var ${name} = ${hits}.Count > 0 ? ${hits}[0] : null;`,
    ];
  };
  return {
    indentUnit: "    ",
    ...(steps ? dotnetStepLeaves(steps, renderArg) : {}),
    precondition: (st, indent) => {
      const expr = renderArg(st.expr);
      // A named precondition also hands up the values it read (the wire `params`).
      const params = st.message ? csRuleParams({ expr: st.expr }, renderArg) : undefined;
      return [
        `${indent}if (!(${expr})) throw new ${CS_NAME.DomainException}(${workflowPreconditionThrowArgs(st, "DomainErrorKind.Precondition")}${params ? `, ${params}` : ""});`,
      ];
    },
    requires: (st, indent) => {
      const expr = renderArg(st.expr);
      return [
        `${indent}if (!(${expr})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(`Forbidden: ${st.source}`)});`,
      ];
    },
    emit: (st, indent) => {
      const args = st.fields
        .map((f) => `${DOMAIN_NAMES.csharp.prop(f.name)}: ${renderArg(f.value)}`)
        .join(", ");
      return [`${indent}_workflowEvents.Add(new ${st.eventName}(${args}));`];
    },
    factoryLet: (st, indent) => {
      // The Create(...) factory's parameters are emitted in camelCase
      // (matching the source field name), so the named-arg call site
      // must use the same casing — PascalCase here would fail with
      // CS1739 "best overload does not have a parameter named X".
      const provided = st.fields.map(
        (f) => `${DOMAIN_NAMES.csharp.binding(f.name)}: ${renderArg(f.value)}`,
      );
      // The .NET Create(...) factory declares *every* canonical create
      // input as a required parameter (no C# default — optionals would
      // have to trail the required params, which the wire-shape ordering
      // doesn't guarantee). A workflow `create` names only a subset, so
      // every create input the DSL omitted must be supplied explicitly
      // with its omission value (an optional → null, a `= default` → the
      // default literal, a bare bool → false) or the call fails to compile
      // with CS7036. Named args keep this order-free.
      const named = new Set(st.fields.map((f) => f.name));
      const agg = ctx.aggregates.find((a) => a.name === st.aggName);
      const omitted = (agg ? createInputFields(agg) : [])
        .filter((f) => !named.has(f.name))
        .map(
          (f) =>
            `${DOMAIN_NAMES.csharp.binding(f.name)}: ${renderCsOmission(createOmissionValue(f), renderArg)}`,
        );
      const args = [...provided, ...omitted].join(", ");
      // C# doesn't support reordering positional args; using named
      // args lets the user write fields in any order in the .ddd source.
      return [`${indent}var ${st.name} = ${st.aggName}.Create(${args});`];
    },
    repoLet: (st, indent) => {
      const fieldName = `_${st.repoName.charAt(0).toLowerCase() + st.repoName.slice(1)}`;
      // A criterion read (`let c = Repo.find(<Criterion>)`) runs the shared
      // retrieval for one row and binds it or `null` — the `if let` lookup.
      if (st.op === "select-one" && st.retrievalName) {
        return firstRowLines(indent, st.name, fieldName, st.retrievalName, st.args.map(renderArg));
      }
      const argList = st.args.map(renderArg).join(", ");
      const callArgs = argList.length > 0 ? `${argList}, cancellationToken` : `cancellationToken`;
      // Both by-id reads are emitted on the repo as `GetByIdAsync`, which
      // answers `Task<T?>`: `load` guards the null below, `findById`
      // (`load-optional`) binds it.  A user find (`locate`, `byHandle`) is
      // emitted WITHOUT an `Async` suffix (matching the CQRS query handler's
      // `_repo.<Find>(...)` call convention), so don't append one or the
      // method won't resolve (CS1061).  A widened by-id read (`find(id)
      // ignoring …`) calls its own method under that convention.
      const methodName =
        (st.op === "load" || st.op === "load-optional") && !st.bypassRead
          ? "GetByIdAsync"
          : csFindMethodName(st.method);
      const call = `await ${fieldName}.${methodName}(${callArgs})`;
      // `load` is load-or-throw (Hono's returns non-null; the .NET
      // op-command handler guards the same way).  Guard the `Task<T?>` result
      // with `?? throw` whenever the loaded aggregate is dereferenced — a
      // reactor / event-create body always does (`guardLoads === true`), and a
      // command-handler workflow does when the load is an `op-call` target
      // (`b.Promote(...)`; `guardLoads` carries that name set).  Loads that are
      // never dereferenced (e.g. `placeOrder`'s `customer`) stay unguarded and
      // byte-identical.  Without the guard the deref is a CS8602 under
      // /warnaserror.
      const guardsLoad = typeof guardLoads === "boolean" ? guardLoads : guardLoads.has(st.name);
      if (guardsLoad && st.op === "load") {
        return [
          `${indent}var ${st.name} = ${call}`,
          `${indent}    ?? throw ${csNotFoundException(null, `${st.aggName} {${argList}}`)};`,
        ];
      }
      return [`${indent}var ${st.name} = ${call};`];
    },
    opCall: (st, indent) => {
      // A merge patch (RS-47) passes the stored value for a key the request
      // left out of `PatchedKeys` (null: every key was sent).
      const patch = mergePatchArgs(ctx, st);
      const renderedArgs = st.args.map((a, i) => {
        const rendered = renderArg(a);
        const field = patch?.[i]?.field;
        return field === undefined
          ? rendered
          : `((command.PatchedKeys?.Contains(${JSON.stringify(field)}) ?? true) ? ${rendered} : ${st.target}.${DOMAIN_NAMES.csharp.prop(field)})`;
      });
      const argList = renderedArgs.join(", ");
      const op = ctx.aggregates
        .find((a) => a.name === st.aggName)
        ?.operations.find((o) => o.name === st.op);
      // Extern (b): an `extern` op is an ordinary aggregate method (it
      // runs preconditions, calls its `<Op>Core` partial hook, then re-asserts
      // invariants — see `emit/entity.ts`), so a workflow op-call to it is
      // `st.target.<Op>(...)` exactly like any other op — no injected handler,
      // no dispatch dance.
      // Operations that reference `currentUser` pick up a trailing
      // `User currentUser` parameter on the aggregate method — pass
      // the workflow handler's local `currentUser` through.
      const callArgs =
        op && operationBodyUsesCurrentUser(op)
          ? argList.length > 0
            ? `${argList}, currentUser`
            : "currentUser"
          : argList;
      // The op's authorization gate is hoisted out of the entity (op-gates.ts),
      // so EVERY caller owns it — this inline op-call included.  Emitting it
      // here is what keeps the hoist enforcement-neutral instead of silently
      // dropping the check on the non-HTTP path.
      const gateLines = (op ? operationGates(op) : []).map((g) => {
        const pred = renderCsExpr(g.expr, {
          thisName: st.target,
          paramExpr: (name) => {
            const i = op!.params.findIndex((q) => q.name === name);
            return i >= 0 ? renderedArgs[i] : undefined;
          },
        });
        return `${indent}if (!(${pred})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(
          `Forbidden: ${g.source}`,
        )});`;
      });
      // `let r = a.op(…)` binds the call's value; the bare statement discards it.
      const bind = st.result ? `var ${DOMAIN_NAMES.csharp.binding(st.result.name)} = ` : "";
      const callLine = `${indent}${bind}${st.target}.${DOMAIN_NAMES.csharp.op(st.op)}(${callArgs});`;
      // Audited op invoked inline → stage an AuditRecord bracketing the call
      // with before/after wire snapshots, mirroring the per-operation command
      // handler.  The handler runs inside the Mediator dispatch's child frame,
      // so the row's scope / parent ids are already set; `_audit.Stage` adds it
      // to the scoped AppDbContext, flushed by the aggregate's SaveAsync.
      const agg = ctx.aggregates.find((a) => a.name === st.aggName);
      if (audit && op?.audited && agg) {
        const n = auditSeq++;
        const before = `__wfAuditBefore${n}`;
        const after = `__wfAuditAfter${n}`;
        return [
          ...gateLines,
          `${indent}var ${before} = System.Text.Json.JsonSerializer.SerializeToNode(${projectEntityExpr(st.target, agg, ctx, { maskNames, unmasked: true })});`,
          callLine,
          `${indent}var ${after} = System.Text.Json.JsonSerializer.SerializeToNode(${projectEntityExpr(st.target, agg, ctx, { maskNames, unmasked: true })});`,
          `${indent}_audit.Stage(new AuditRecord`,
          `${indent}{`,
          `${indent}    AuditId = Guid.NewGuid().ToString(),`,
          `${indent}    OperationId = ${JSON.stringify(`${st.op}${st.aggName}`)},`,
          `${indent}    Action = ${JSON.stringify(st.op)},`,
          `${indent}    TargetType = ${JSON.stringify(st.aggName)},`,
          `${indent}    TargetId = ${st.target}.Id.Value.ToString(),`,
          `${indent}    Actor = ${CS_NAME.RequestContext}.Current?.PrincipalJson(),`,
          `${indent}    Before = ${before},`,
          `${indent}    After = ${after},`,
          `${indent}    At = ${CS_NAME.DateTime}.UtcNow,`,
          `${indent}    Status = "ok",`,
          `${indent}    CorrelationId = ${CS_NAME.RequestContext}.Current?.CorrelationId,`,
          `${indent}    ScopeId = ${CS_NAME.RequestContext}.Current?.ScopeId,`,
          `${indent}    ParentId = ${CS_NAME.RequestContext}.Current?.ParentId,`,
          `${indent}});`,
        ];
      }
      return [...gateLines, callLine];
    },
    repoDelete: (st, indent) => {
      // `<Repo>.delete(o)` → `await _<repo>.DeleteAsync(<entity>, cancellationToken)`.
      // The EF repository's `DeleteAsync` takes the AGGREGATE (not its id), so the
      // entity ref renders directly.  Field naming + cancellation token mirror the
      // repo-let / op-call arms above.
      const fieldName = `_${st.repoName.charAt(0).toLowerCase() + st.repoName.slice(1)}`;
      return [
        `${indent}await ${fieldName}.DeleteAsync(${renderArg(st.entity)}, cancellationToken);`,
      ];
    },
    // The row's trail through the derived history query — the one the history
    // route sends — so the read gate, the reachability probe through the
    // entity read (absent or out of scope → 404) and the masked-field drop
    // have one implementation.
    historyLet: (st, indent) => {
      if (!historyQueryType) throw new Error("history read outside a query handler body");
      return [
        // A `List`, the type an `AuditEntry[]` handler return declares.
        `${indent}var ${st.name} = new List<AuditEntry>(await _mediator.Send(new ${historyQueryType(st.aggName)}(${renderArg(st.id)}), cancellationToken));`,
      ];
    },
    // A workflow's instance rows through the static instance reads the
    // instance routes call.  The read gate is a leading `requires`.
    // A folded projection's rows through the static projection reads its read
    // routes call.  The read gate is a leading `requires`; a scoped fold's
    // reads take the injected `_currentUser`.
    projectionLet: (st, indent) => {
      if (!projectionReads) throw new Error("projection read outside a query handler body");
      const p = { name: st.projectionName };
      const scoped = (ctx?.projections ?? []).some(
        (x) => x.name === st.projectionName && foldTenancyFor(x) !== undefined,
      );
      const user = scoped ? ", _currentUser" : "";
      if (st.read.op === "all")
        return [
          `${indent}var ${st.name} = await ${projectionReads}.${projectionRowsMethod(p)}(_readDb${user});`,
        ];
      const key = renderArg(st.read.key);
      return [
        `${indent}var ${st.name} = await ${projectionReads}.${projectionRowMethod(p)}(_readDb, ${key}.Value${user});`,
        `${indent}if (${st.name} is null) throw ${csNotFoundException(null, `${DOMAIN_NAMES.csharp.type(st.projectionName)} {${key}.Value}`)};`,
      ];
    },
    instanceLet: (st, indent) => {
      if (!instanceReads) throw new Error("instance read outside a query handler body");
      if (st.read.op === "all")
        return [
          `${indent}var ${st.name} = await ${instanceReads}.${instancesReadMethod({ name: st.workflowName })}(_readDb);`,
        ];
      const key = renderArg(st.read.key);
      return [
        `${indent}var ${st.name} = await ${instanceReads}.${instanceReadMethod({ name: st.workflowName })}(_readDb, ${key}.Value);`,
        `${indent}if (${st.name} is null) throw ${csNotFoundException(null, `${DOMAIN_NAMES.csharp.type(st.workflowName)} {${key}.Value}`)};`,
      ];
    },
    exprLet: (st, indent) => {
      // `let x = files.get(k)` — a resource-op RHS is an async helper, so
      // await it; ordinary expr-lets render unchanged.
      const isResourceOp = st.expr.kind === "call" && st.expr.callKind === "resource-op";
      const exprText = renderArg(st.expr);
      return [`${indent}var ${st.name} = ${isResourceOp ? "await " : ""}${exprText};`];
    },
    // `field := value` — own-state mutation.  Render the LHS through `renderArg`
    // as a synthetic `this-prop` ref so it picks up the same `state.`/`this.` +
    // PascalCase mapping the read side uses (`state.Attempts`); the loaded row
    // is persisted by the handler's SaveAsync at exit.
    assign: (st, indent) => {
      const lhs = renderArg({
        kind: "ref",
        name: st.target.segments[0]!,
        refKind: "this-prop",
        type: st.targetType,
      });
      return [`${indent}${lhs} = ${renderArg(st.value)};`];
    },
    repoRun: (st, indent) => {
      // `Repo.run(<Retrieval>(args), page?)` → the generated
      // `Run<Name>Async(args, page?, cancellationToken)` repository method.
      const fieldName = `_${st.repoName.charAt(0).toLowerCase() + st.repoName.slice(1)}`;
      const args = st.retrievalArgs.map(renderArg);
      if (st.page) {
        const off = st.page.offset ? renderArg(st.page.offset) : "null";
        const lim = st.page.limit ? renderArg(st.page.limit) : "null";
        args.push(`(${off}, ${lim})`);
      }
      // Inline `ignoring` clause (named-filter-bypass.md §11) → the retrieval
      // method's DOMAIN `bypass` arg (`csFilterBypassArg`).  `FilterBypass`
      // resolves via the handler file's `using <ns>.Domain.Common;` preamble.
      const own = runOwnParams(st.retrievalName);
      const bypassArg = csFilterBypassArg(own.bypass, st);
      const bypassArgs: string[] = bypassArg ? [bypassArg] : [];
      // `cancellationToken` is passed NAMED: the run method has an optional
      // `page` param before it (and the optional `ignore*` params after), so a
      // positional token would bind to `page`.  Named, it skips the defaults.
      const callArgs = [...args, ...bypassArgs, `${own.ct}: cancellationToken`].join(", ");
      return [
        `${indent}var ${st.name} = await ${fieldName}.Run${DOMAIN_NAMES.csharp.type(st.retrievalName)}Async(${callArgs});`,
      ];
    },
    saveBefore: (entries, indent) =>
      entries.map((sv) => {
        const fieldName = `_${sv.repoName.charAt(0).toLowerCase() + sv.repoName.slice(1)}`;
        return `${indent}await ${fieldName}.SaveAsync(${sv.name}, cancellationToken);`;
      }),
    forEach: (st, indent, body) => {
      // `for o in xs { … }` → C# `foreach`; the spine renders the body at
      // `indent + indentUnit`, then each iteration's dirty bindings save
      // inside the loop (the aggregate's events drain through SaveAsync).
      const saveLines = st.savesPerIteration.map((sv) => {
        const fieldName = `_${sv.repoName.charAt(0).toLowerCase() + sv.repoName.slice(1)}`;
        return `${indent}    await ${fieldName}.SaveAsync(${sv.name}, cancellationToken);`;
      });
      return [
        `${indent}foreach (var ${st.var} in ${renderArg(st.iterable)})`,
        `${indent}{`,
        ...body,
        ...saveLines,
        `${indent}}`,
      ];
    },
    ifLet: (st, indent, thenLines, elseLines) => {
      // `if let o = Repo.find(<Criterion>) { … } else { … }` → run the shared
      // `findAllBy<Criterion>` retrieval with `limit: 1`, take the first row
      // (or `null`), and branch.  `is not null` narrows `o` in the then-branch;
      // each branch's dirty bindings save inside it.
      const fieldName = `_${st.repoName.charAt(0).toLowerCase() + st.repoName.slice(1)}`;
      const inner = `${indent}    `;
      const saveLine = (sv: { repoName: string; name: string }): string => {
        const f = `_${sv.repoName.charAt(0).toLowerCase() + sv.repoName.slice(1)}`;
        return `${inner}await ${f}.SaveAsync(${sv.name}, cancellationToken);`;
      };
      const thenSaves = st.savesInThen.map(saveLine);
      const elseSaves = st.savesInElse.map(saveLine);
      // A declared optional find (`findMethod`) is emitted under its own name
      // with no `Async` suffix (the `repoLet` convention) and already answers
      // `Task<T?>`, so it binds directly; so does `findById` (`GetByIdAsync`).
      // A `bound` source narrows an optional binding already in scope.
      const byName = (method: string): string[] => [
        `${indent}var ${st.var} = await ${fieldName}.${method}(${[...st.retrievalArgs.map(renderArg), "cancellationToken"].join(", ")});`,
      ];
      const lookup =
        st.op === "bound"
          ? [`${indent}var ${st.var} = ${st.retrievalArgs.map(renderArg).join(", ")};`]
          : st.findMethod
            ? byName(csFindMethodName(st.findMethod))
            : st.op === "load-optional"
              ? byName("GetByIdAsync")
              : firstRowLines(
                  indent,
                  st.var,
                  fieldName,
                  st.retrievalName,
                  st.retrievalArgs.map(renderArg),
                );
      const out = [
        ...lookup,
        `${indent}if (${st.var} is not null)`,
        `${indent}{`,
        ...thenLines,
        ...thenSaves,
      ];
      if (elseLines.length > 0 || elseSaves.length > 0) {
        out.push(
          `${indent}}`,
          `${indent}else`,
          `${indent}{`,
          ...elseLines,
          ...elseSaves,
          `${indent}}`,
        );
      } else {
        out.push(`${indent}}`);
      }
      return out;
    },
    if: (st, indent, thenLines, elseLines) => {
      // `if c { … } else { … }` → a C# `if`; each branch's dirty bindings save
      // at that branch's end.
      const inner = `${indent}    `;
      const saveLine = (sv: { repoName: string; name: string }): string => {
        const f = `_${sv.repoName.charAt(0).toLowerCase() + sv.repoName.slice(1)}`;
        return `${inner}await ${f}.SaveAsync(${sv.name}, cancellationToken);`;
      };
      const elseSaves = st.savesInElse.map(saveLine);
      const out = [
        `${indent}if (${renderArg(st.cond)})`,
        `${indent}{`,
        ...thenLines,
        ...st.savesInThen.map(saveLine),
        `${indent}}`,
      ];
      if (elseLines.length > 0 || elseSaves.length > 0) {
        out.push(`${indent}else`, `${indent}{`, ...elseLines, ...elseSaves, `${indent}}`);
      }
      return out;
    },
    variantMatch: (st, indent, armLines, elseLines) => {
      // A `T?` subject: `if (x is not null) { var b = x; … } else { … }`.  A
      // tagged union: a switch STATEMENT over the `<Union>_<Tag>` carrier
      // records — each section its own scope, so two arms may bind one name
      // (CS0128 otherwise).  A scalar variant's binding reads its carrier's
      // `Value`.  Each branch saves what it dirtied at its own end, as an
      // `if let` branch does.
      const subject = renderArg(st.subject);
      const savesAt = (pad: string, saves: readonly { name: string; repoName: string }[]) =>
        saves.map((sv) => {
          const f = `_${sv.repoName.charAt(0).toLowerCase() + sv.repoName.slice(1)}`;
          return `${pad}await ${f}.SaveAsync(${sv.name}, cancellationToken);`;
        });
      if (st.subjectShape === "absence") {
        const inner = `${indent}    `;
        const { present, absent } = presenceSides(st, armLines, elseLines);
        const lines = (side: PresenceSide | undefined) =>
          side
            ? [
                ...(side.binding
                  ? [`${inner}var ${DOMAIN_NAMES.csharp.binding(side.binding)} = ${subject};`]
                  : []),
                ...side.lines,
                ...savesAt(inner, side.saves),
              ]
            : [];
        const out = [`${indent}if (${subject} is not null)`, `${indent}{`, ...lines(present)];
        if (absent) out.push(`${indent}}`, `${indent}else`, `${indent}{`, ...lines(absent));
        out.push(`${indent}}`);
        return out;
      }
      const unionName =
        st.subjectType?.kind === "union" ? unionInstanceName(st.subjectType.variants) : "";
      const shift = (ls: readonly string[]) => ls.map((l) => (l.length > 0 ? `    ${l}` : l));
      const inner = `${indent}        `;
      // An error arm over a guarded call's result drops the call's change
      // first: the entity is tracked, and the next SaveChanges would write it.
      const discardsAt = (drops: readonly { name: string; repoName: string }[] | undefined) =>
        (drops ?? []).map((d) => {
          const f = `_${d.repoName.charAt(0).toLowerCase() + d.repoName.slice(1)}`;
          return `${inner}${f}.Discard(${DOMAIN_NAMES.csharp.binding(d.name)});`;
        });
      const section = (
        label: string,
        decl: string | undefined,
        body: readonly string[],
        saves: readonly { name: string; repoName: string }[],
        ends: boolean,
        drops?: readonly { name: string; repoName: string }[],
      ): string[] => [
        `${indent}    ${label}`,
        `${indent}    {`,
        ...discardsAt(drops),
        ...(decl ? [`${inner}${decl}`] : []),
        ...shift(body),
        ...savesAt(inner, saves),
        ...(ends ? [] : [`${inner}break;`]),
        `${indent}    }`,
      ];
      const out = [`${indent}switch (${subject})`, `${indent}{`];
      st.arms.forEach((arm, i) => {
        const carrier = `${unionName}_${variantTag(arm.varType)}`;
        const ends = arm.body.at(-1)?.kind === "not-found";
        const drops = arm.discardsInArm;
        if (!arm.binding) {
          out.push(
            ...section(`case ${carrier}:`, undefined, armLines[i]!, arm.savesInArm, ends, drops),
          );
        } else if (!isScalarVariant(arm.varType)) {
          out.push(
            ...section(
              `case ${carrier} ${arm.binding}:`,
              undefined,
              armLines[i]!,
              arm.savesInArm,
              ends,
              drops,
            ),
          );
        } else {
          out.push(
            ...section(
              `case ${carrier} __${arm.binding}Carrier:`,
              `var ${arm.binding} = __${arm.binding}Carrier.Value;`,
              armLines[i]!,
              arm.savesInArm,
              ends,
              drops,
            ),
          );
        }
      });
      if (st.elseBody) {
        const ends = st.elseBody.at(-1)?.kind === "not-found";
        out.push(
          ...section("default:", undefined, elseLines, st.savesInElse, ends, st.discardsInElse),
        );
      }
      out.push(`${indent}}`);
      return out;
    },
    // 4c: bare resource-op statement (`files.put(k, v)`) → awaited async
    // helper call.
    resourceCall: (st, indent) => [`${indent}await ${renderArg(st.call)};`],
    // Bare `Transfer.Run(src, dst, amount)` domain-service call
    // (domain-services.md rev. 4, the `mutating` tier).  `renderArg` emits the
    // static call (pure/mutating) or `(await _svc.OpAsync(...))` (reading) — the
    // await wrapping is internal, so no `await` prefix here (mutating is a
    // synchronous static call).  The mutated args are EF-tracked entities →
    // they flush at the orchestrator's single `await db.SaveChangesAsync()`.
    domainServiceCall: (st, indent) => [
      `${indent}${st.result ? `var ${DOMAIN_NAMES.csharp.binding(st.result.name)} = ` : ""}${renderArg(st.call)};`,
    ],
    // The exception a by-id miss throws, so `DomainExceptionFilter`'s
    // not-found arm renders the identical ProblemDetails.
    notFound: (st, indent) => [
      `${indent}throw new ${CS_NAME.AggregateNotFoundException}(${JSON.stringify(notFoundStmtDetail(st))});`,
    ],
    // A held row is re-loaded through `GetByIdForWriteAsync` — the load every
    // mutation command handler uses — before the statement mutates or deletes
    // it; a row outside the caller's write scope throws the same not-found
    // (→ 404).
    ...(writeScope
      ? {
          writeScope: {
            cx: writeScope,
            guard: (g, indent) => [
              `${indent}_ = await _${DOMAIN_NAMES.csharp.stem(g.repoName)}.GetByIdForWriteAsync(${g.name}.Id, cancellationToken) ?? throw ${csNotFoundException(null, `${g.aggName} {${g.name}.Id}`)};`,
            ],
          },
        }
      : {}),
  };
}

/** Structural ExprIR rewrite: applies `onRef` to every `ref` node (returning a
 *  replacement, or `undefined` to leave it unchanged) and rebuilds every other
 *  node through `mapExprChildren`, so a ref nested in any kind — a conversion,
 *  a list, a match arm, a block-bodied lambda — is reached.  Shared by the
 *  command-param and event-param workflow renderers — both rename a class of
 *  `refKind: "param"` ref before handing the tree to `renderCsExpr`. */
export function rewriteExprRefs(
  e: ExprIR,
  onRef: (r: ExprIR & { kind: "ref" }) => ExprIR | undefined,
): ExprIR {
  const rec = (e: ExprIR): ExprIR => (e.kind === "ref" ? (onRef(e) ?? e) : mapExprChildren(e, rec));
  return rec(e);
}

// Render an ExprIR, but rewrite param refs to `command.PascalName`.
export function renderExprWithCmdParams(
  e: ExprIR,
  paramNames: Set<string>,
  resourceClasses?: Map<string, string>,
  /** Reading-tier domain-service call resolver (domain-services.md rev. 4):
   *  routes a `reading` service call through its injected `_<service>` field +
   *  async method; undefined (or returning undefined) leaves a PURE call as the
   *  static `Service.Op(...)` (byte-identical). */
  domainServiceReadingCall?: CsRenderContext["domainServiceReadingCall"],
  /** Explicit-handler `command`/`query` RECORD params (M-T5.10): the Mediator
   *  record FLATTENS the request record's fields, so a record-param ref rewrites
   *  to the bare `command` (not `command.Cmd`) and its `.field` member access
   *  lands on `command.Field` — byte-identical to the flat-param form. */
  recordParams?: Set<string>,
  /** The own-state receiver (F58).  `"state"` on a state-bearing workflow's
   *  command handler, where `this.<stateField>` resolves against the loaded
   *  saga row exactly as it does in the reactor path; `"this"` (the default)
   *  everywhere else, byte-identical. */
  thisName = "this",
): string {
  const rewritten = rewriteExprRefs(e, (r) => {
    if (r.refKind !== "param") return undefined;
    if (recordParams?.has(r.name)) return { ...r, name: "command", refKind: "let" };
    if (paramNames.has(r.name))
      return { ...r, name: `command.${DOMAIN_NAMES.csharp.prop(r.name)}`, refKind: "let" };
    return undefined;
  });
  return renderCsExpr(rewritten, { thisName, resourceClasses, domainServiceReadingCall });
}

/** The distinct `reading`-tier domain SERVICES a workflow body calls
 *  (domain-services.md rev. 4) — the services the handler must inject.
 *  A service is `reading` when a called operation consumes at least one
 *  read-port; a PURE-only service is excluded (its calls stay the static shape,
 *  needing no injection).  De-duplicated by service name. */
export function collectReadingServices(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): Set<string> {
  return new Set(servicesCalled(wf.statements, ctx, "reading"));
}

/** Resolver handed to the workflow render context: maps a `reading`-tier
 *  `<service>.<op>` call to its injected receiver (`_<service>`) + async method
 *  (`<Op>Async`).  Returns undefined for a PURE op, so the `domain-service`
 *  render arm keeps the static `Service.Op(...)` shape (byte-identical). */
export function workflowReadingServiceCallResolver(
  ctx: EnrichedBoundedContextIR,
): NonNullable<CsRenderContext["domainServiceReadingCall"]> {
  return (service, op) => {
    if (serviceOpReadPorts(ctx, service, op).length === 0) return undefined;
    return {
      receiver: `_${DOMAIN_NAMES.csharp.stem(service)}`,
      method: `${DOMAIN_NAMES.csharp.op(op)}Async`,
    };
  };
}

// Render an ExprIR for an in-process event handler: rewrite the single bound
// event param (`s` in `on(s: ShipmentRequested)`) to the Mediator handler's
// `notification` argument.  Other refs (let-bindings, aggregate locals) pass
// through unchanged.
/** Render an expression in a reactor / fold body: the bound event param
 *  (`refKind: "param"`, `name === eventParam`) is rewritten to `notification`
 *  (the `INotificationHandler.Handle` param), and `this-prop` reads resolve
 *  against `thisName` (the loaded saga row / projection row).  Exported for the
 *  projection fold emitter, which renders `on(e)` fold assign values the same way. */
export function renderExprWithEventParam(
  e: ExprIR,
  eventParam: string,
  resourceClasses?: Map<string, string>,
  thisName = "this",
): string {
  const rewritten = rewriteExprRefs(e, (r) =>
    r.refKind === "param" && r.name === eventParam
      ? { ...r, name: "notification", refKind: "let" }
      : undefined,
  );
  return renderCsExpr(rewritten, { thisName, resourceClasses });
}

/** The C# type a workflow command answers: the entry-result union for `T or
 *  E`, the instance response for the workflow itself, else the domain type. */
function workflowResultCs(
  wf: WorkflowIR,
  t: import("../../ir/types/loom-ir.js").TypeIR,
  ns: string,
): string {
  if (t.kind === "union") return `global::${entryResultNs(ns)}.${entryUnionName(t)}`;
  if (isWorkflowSelfType(wf, t))
    return `global::${ns}.${ROLE_ROOT.Application}.Workflows.${SCHEMA_NAMES.instanceResponse(wf.name)}`;
  return renderCsType(t);
}

/** The CLR type a workflow route's declared result crosses the wire as — an
 *  id's raw value type, else the scalar itself.  Only the kinds phase ④ admits
 *  (`loom.workflow-return-type-unsupported`) reach here. */
function workflowResultWireCs(t: import("../../ir/types/loom-ir.js").TypeIR): string {
  return t.kind === "id" ? csIdValueClrType() : renderCsType(t);
}

// ---------------------------------------------------------------------------
// Controller — one class per context exposing every workflow as a POST.
// ---------------------------------------------------------------------------

function renderController(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  workflows: WorkflowIR[],
  routePrefix?: string,
): string {
  const className = `${ctx.name}WorkflowsController`;
  const route = `${routePrefix ?? ""}workflows`;
  const blocks: string[] = [];
  let anyWireValidator = false;
  for (const wf of workflows) {
    // A param bearing a rule-carrying value object is judged at the wire, as an
    // operation param is (`renderWorkflowRequestValidators`).
    const wireValidator = requestVoValidatorName(
      `${DOMAIN_NAMES.csharp.type(wf.name)}Request`,
      valueObjectParams(wf.params).map(({ param }) => param),
      ctx.valueObjects,
    );
    if (wireValidator) anyWireValidator = true;
    const cmdArgs = wf.params
      .map((p) =>
        wireToCommandArgument(`request.${DOMAIN_NAMES.csharp.prop(p.name)}`, p.type, ctx, {
          ns,
          pointer: `/${p.name}`,
        }),
      )
      .join(",\n            ");
    // The declared non-2xx set — the shared table plus an expected-failure
    // result's arm statuses — is the plan's (`workflowRouteErrorStatuses`).
    const errorAttrs = workflowRouteErrorStatuses(wf, ctx)
      .map((s) => `    ${csProblemResponseAttr(s, "")}\n`)
      .join("");
    // `create(…): T` — 200 with the value.  An id answers its raw value
    // (`.Value`, a Guid/int/long/string), the same JSON token the aggregate's
    // own `id` field carries on the wire, not the strongly-typed id record.
    const result = commandCreateResult(wf);
    const er = commandCreateEntryResult(wf);
    const success = result
      ? `    [ProducesResponseType(typeof(${er || isWorkflowSelfType(wf, result.type) ? workflowResultCs(wf, result.type, ns) : workflowResultWireCs(result.type)}${result.type.kind === "union" && splitUnionSuccessTags(result.type.variants, ctx) ? "Success" : ""}), 200)]\n`
      : // Explicit success (NoContent → 204) so the added error
        // [ProducesResponseType] doesn't suppress Swashbuckle's 2xx inference.
        `    [ProducesResponseType(204)]\n`;
    const send =
      result && er && result.type.kind === "union"
        ? `        var result = await _mediator.Send(cmd);\n` +
          entryControllerAnswer(er, result.type, ctx, ns, "result", "        ").join("\n") +
          "\n"
        : result
          ? `        var result = await _mediator.Send(cmd);\n` +
            `        return Ok(result${result.type.kind === "id" ? ".Value" : ""});\n`
          : `        await _mediator.Send(cmd);\n` + `        return NoContent();\n`;
    blocks.push(
      `    [HttpPost("${snake(wf.name)}")]\n` +
        success +
        errorAttrs +
        `    public async Task<IActionResult> ${DOMAIN_NAMES.csharp.type(camelId(opWorkflow(wf.name)))}([FromBody] ${DOMAIN_NAMES.csharp.type(wf.name)}Request request)\n` +
        `    {\n` +
        (wireValidator ? `        new ${wireValidator}().ValidateAndThrow(request);\n` : "") +
        `        var cmd = new ${DOMAIN_NAMES.csharp.type(wf.name)}Command(\n            ${cmdArgs});\n` +
        send +
        `    }\n`,
    );
  }
  void csIdValueClrType;
  // The wire→domain coercion's BCL types (`CultureInfo`) are written through
  // `ref`; their slots render iff the actions use them.
  const extraUsings = sortedCsUsings([]);
  return `// Auto-generated.
using System.Threading.Tasks;${extraUsings.length > 0 ? "\n" + extraUsings.join("\n") : ""}${anyWireValidator ? "\nusing FluentValidation;" : ""}
using Mediator;
using Microsoft.AspNetCore.Mvc;
using ${ns}.${ROLE_ROOT.Application}.Workflows;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${ns}.Api;

[ApiController]
[Route("${route}")]
public sealed class ${className} : ControllerBase
{
    private readonly IMediator _mediator;
    public ${className}(IMediator mediator) => _mediator = mediator;

${blocks.join("\n")}
}
`;
}

// ---------------------------------------------------------------------------
// Read-only instance endpoints (workflow-instance-visibility.md).
//
// For every observable workflow (a correlation-state row + enriched
// `instanceWireShape`), emit an instance Response DTO and a controller exposing
// GET list + GET by-id over the saga-state table — the read-side analogue of an
// aggregate's GET list / GET-by-id, mirroring the Hono instance routes.  Driven
// off `instanceWireShape` independently of the command controller, so an
// event-triggered-only saga still gets observed.
// ---------------------------------------------------------------------------

export function emitWorkflowInstanceReads(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
  ownerOf: OwnerOf,
  options?: { routePrefix?: string; usingDapper?: boolean },
): void {
  const observable = observableWorkflows(ctx.workflows);
  if (observable.length === 0) return;
  for (const wf of observable) {
    out.set(
      `${ROLE_ROOT.Application}/Workflows/${SCHEMA_NAMES.instanceResponse(wf.name)}.cs`,
      renderInstanceResponseDto(wf, ctx, ns),
    );
  }
  const readsOut = { content: "" };
  out.set(
    `${ROLE_ROOT.Api}/${ctx.name}WorkflowInstancesController.cs`,
    renderInstancesController(
      ctx,
      ns,
      observable,
      ownerOf,
      options?.routePrefix,
      !!options?.usingDapper,
      readsOut,
    ),
  );
  out.set(
    `${ROLE_ROOT.Infrastructure}/Persistence/${workflowInstanceReadsClass(ctx)}.cs`,
    readsOut.content,
  );
}

/** The instance Response DTO — `instanceWireShape` projected to wire types,
 *  the workflow-instance analogue of an aggregate's `<Agg>Response`. */
function renderInstanceResponseDto(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
): string {
  // dtoParam marks non-nullable components `[property: Required]` so the
  // OpenAPI required-set matches Hono/Python (which require every
  // non-optional instance field) — see dto-mapping.ts.
  const params = (wf.instanceWireShape ?? [])
    .map((f) =>
      dtoParam(wireType(f.type, ctx, "response"), DOMAIN_NAMES.csharp.prop(f.name), "response"),
    )
    .join(", ");
  return `// Auto-generated.
using System;
using System.ComponentModel.DataAnnotations;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

public sealed record ${SCHEMA_NAMES.instanceResponse(wf.name)}(${params});
`;
}

/** One controller per context exposing every observable workflow's instances
 *  as `GET workflows/<snake>/instances` + `.../instances/{id}`, reading the
 *  EF-mapped saga-state DbSet and projecting each row through
 *  `projectToResponse` (id → `.Value`, enum/datetime/etc. handled). */
function renderInstancesController(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  workflows: WorkflowIR[],
  ownerOf: OwnerOf,
  routePrefix?: string,
  usingDapper = false,
  /** Receives the `<Ctx>WorkflowInstanceReads` file the controller calls. */
  readsOut: { content: string } = { content: "" },
): string {
  const className = `${ctx.name}WorkflowInstancesController`;
  const route = `${routePrefix ?? ""}workflows`;
  const usings = new Set<string>();
  const blocks: string[] = [];
  // Dapper reads through NpgsqlDataSource with raw SQL: state sagas SELECT the
  // saga table into a per-workflow `Row` + `Map` to the state POCO (M-T6.9),
  // and event-sourced workflows QueryAsync the `<ctx>_events` log then fold —
  // the same `instanceWireShape` projection + routes as the EF path.
  const rowMapDecls: string[] = [];
  // The read bodies, as static methods of `<Ctx>WorkflowInstanceReads`: the
  // instance routes and an explicit query handler's `W.instances()` /
  // `W.instance(k)` call the same body.
  const readerBlocks: string[] = [];
  const reads = workflowInstanceReadsClass(ctx);
  const dbParam = usingDapper ? CS.NpgsqlDataSource : "AppDbContext";
  // Set when any workflow's instance-read gate reads the principal — the
  // controller then takes `ICurrentUserAccessor` alongside its persistence
  // handle (same shape as the projections controller).
  let needsCurrentUser = false;
  for (const wf of workflows) {
    const slug = snake(wf.name);
    const T = DOMAIN_NAMES.csharp.type(wf.name);
    const dbSet = workflowStateDbSet(wf);
    const shape = wf.instanceWireShape ?? [];
    const corr = shape.find((f) => f.source === "id");
    const corrName = DOMAIN_NAMES.csharp.prop(wf.correlationField as string);
    const targetName = corr && corr.type.kind === "id" ? corr.type.targetName : "";
    const proj = (rowVar: string): string =>
      shape
        .map((f) => projectToResponse(`${rowVar}.${DOMAIN_NAMES.csharp.prop(f.name)}`, f.type, ctx))
        .join(", ");
    // The read body diverges on `wf.eventSourced`: a state-based saga reads the
    // `<Wf>State` saga row, while an event-sourced workflow folds the
    // per-correlation `<ctx>_events` stream — LIST loads every event row, groups
    // by StreamId, and folds each through `_FromEvents`; byId loads one stream +
    // folds it.  The `instanceWireShape` projection, operationIds, and route
    // paths are identical across shapes AND persistence adapters, so
    // cross-backend OpenAPI parity holds.
    let listBody: string;
    let byIdBody: string;
    // The `{id}` param binds the correlation id's CLR value type (Guid / int /
    // long / string), so Swashbuckle emits the matching param schema — parity
    // with Hono / Java / Python / Phoenix by construction
    // (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/non-guid-id-http-params.md).
    const corrClr = csIdValueClrType();
    if (wf.eventSourced) {
      const st = esStreamType(wf);
      const stateCls = workflowStateClass(wf);
      const corrId = esCorrIdClass(wf);
      if (usingDapper) {
        const rec = `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events.${esEventRecordClass(wf, ownerOf)}`;
        const table = eventLogTable(ownerOf(wf.name));
        const cols =
          "seq AS Seq, stream_type AS StreamType, stream_id AS StreamId, version AS Version, type AS Type, data AS Data, occurred_at AS OccurredAt";
        listBody =
          `        await using var conn = await _db.OpenConnectionAsync();\n` +
          `        var __rows = (await conn${CS.Dapper}.QueryAsync<${rec}>(new CommandDefinition("SELECT ${cols} FROM ${table} WHERE stream_type = @st ORDER BY stream_id, version", new { st = "${st}" }))).ToList();\n` +
          `        var rows = __rows.GroupBy(e => e.StreamId).Select(g => ${stateCls}._FromEvents(new ${corrId}(${csIdFromString("g.Key", corrClr)}), g.Select(${stateCls}.RowToEvent).ToList()));\n` +
          `        return Ok(rows.Select(x => new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")})));\n`;
        byIdBody =
          `        var __sid = id.ToString();\n` +
          `        await using var conn = await _db.OpenConnectionAsync();\n` +
          `        var __rows = (await conn${CS.Dapper}.QueryAsync<${rec}>(new CommandDefinition("SELECT ${cols} FROM ${table} WHERE stream_type = @st AND stream_id = @sid ORDER BY version", new { st = "${st}", sid = __sid }))).ToList();\n` +
          // M-T6.31 — the shared carrier, not ASP.NET's own 404 (see
          // `dotnetNotFoundThrow`): the instance show answered a different
          // envelope from every other 404 in the same service.
          `        if (__rows.Count == 0) ${dotnetNotFoundThrow(ns, T, "id")}\n` +
          `        var x = ${stateCls}._FromEvents(new ${corrId}(id), __rows.Select(${stateCls}.RowToEvent).ToList());\n` +
          `        return Ok(new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")}));\n`;
      } else {
        const eventSet = esEventDbSet(wf, ownerOf);
        listBody =
          `        var __rows = await _db.${eventSet}${CS.EfCore}.AsNoTracking().Where(e => e.StreamType == "${st}").OrderBy(e => e.StreamId).ThenBy(e => e.Version).ToListAsync();\n` +
          `        var rows = __rows.GroupBy(e => e.StreamId).Select(g => ${stateCls}._FromEvents(new ${corrId}(${csIdFromString("g.Key", corrClr)}), g.Select(${stateCls}.RowToEvent).ToList()));\n` +
          `        return Ok(rows.Select(x => new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")})));\n`;
        byIdBody =
          `        var __sid = id.ToString();\n` +
          `        var __rows = await _db.${eventSet}${CS.EfCore}.AsNoTracking().Where(e => e.StreamType == "${st}" && e.StreamId == __sid).OrderBy(e => e.Version).ToListAsync();\n` +
          // M-T6.31 — the shared carrier, not ASP.NET's own 404 (see
          // `dotnetNotFoundThrow`): the instance show answered a different
          // envelope from every other 404 in the same service.
          `        if (__rows.Count == 0) ${dotnetNotFoundThrow(ns, T, "id")}\n` +
          `        var x = ${stateCls}._FromEvents(new ${corrId}(id), __rows.Select(${stateCls}.RowToEvent).ToList());\n` +
          `        return Ok(new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")}));\n`;
      }
    } else if (usingDapper) {
      const stateFqn = `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows.${workflowStateClass(wf)}`;
      const stateCols = dapperWorkflowStateColumns(wf, ctx);
      const pkCol = snake(wf.correlationField as string);
      const table = workflowStateTable(wf);
      const rowCls = `${T}Row`;
      const mapFn = `Map${T}`;
      rowMapDecls.push(
        `    private sealed class ${rowCls}\n    {\n` +
          stateCols
            .map(
              (c) =>
                `        public ${c.rowCs} ${c.col} { get; set; }${c.nullable ? "" : " = default!;"}`,
            )
            .join("\n") +
          `\n    }\n` +
          `    private static ${stateFqn} ${mapFn}(${rowCls} r) => new()\n    {\n` +
          stateInits(stateCols, "        ").join("\n") +
          `\n    };`,
      );
      const selCols = stateCols.map((c) => c.col).join(", ");
      listBody =
        `        await using var conn = await _db.OpenConnectionAsync();\n` +
        `        var rows = (await conn${CS.Dapper}.QueryAsync<${rowCls}>(new CommandDefinition("SELECT ${selCols} FROM ${table}"))).Select(${mapFn});\n` +
        `        return Ok(rows.Select(x => new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")})));\n`;
      byIdBody =
        `        await using var conn = await _db.OpenConnectionAsync();\n` +
        `        var __row = await conn${CS.Dapper}.QuerySingleOrDefaultAsync<${rowCls}>(new CommandDefinition("SELECT ${selCols} FROM ${table} WHERE ${pkCol} = @id", new { id }));\n` +
        `        if (__row is null) ${dotnetNotFoundThrow(ns, T, "id")}\n` +
        `        var x = ${mapFn}(__row);\n` +
        `        return Ok(new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")}));\n`;
    } else {
      listBody =
        `        var rows = await _db.${dbSet}${CS.EfCore}.AsNoTracking().ToListAsync();\n` +
        `        return Ok(rows.Select(x => new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")})));\n`;
      byIdBody =
        `        var __key = new ${targetName}Id(id);\n` +
        `        var x = await _db.${dbSet}${CS.EfCore}.AsNoTracking().FirstOrDefaultAsync(r => r.${corrName} == __key);\n` +
        `        if (x is null) ${dotnetNotFoundThrow(ns, T, "id")}\n` +
        `        return Ok(new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${proj("x")}));\n`;
    }
    // The reader form of the two bodies: the persistence handle is a
    // parameter, the list answers its rows, and a missing instance answers
    // null (the caller owns the 404).
    const miss = dotnetNotFoundThrow(ns, T, "id");
    const asReader = (body: string): string =>
      body
        .replace(/\b_db\b/g, "db")
        .replace(miss, "return null;")
        .replace(/return Ok\((rows\.Select\(.*\))\);\n$/, "return $1.ToList();\n")
        .replace(/return Ok\((new .*)\);\n$/, "return $1;\n");
    readerBlocks.push(
      `    public static async Task<IReadOnlyList<${SCHEMA_NAMES.instanceResponse(wf.name)}>> ${instancesReadMethod(wf)}(${dbParam} db)\n` +
        `    {\n${asReader(listBody)}    }\n` +
        `    public static async Task<${SCHEMA_NAMES.instanceResponse(wf.name)}?> ${instanceReadMethod(wf)}(${dbParam} db, ${corrClr} id)\n` +
        `    {\n${asReader(byIdBody)}    }\n`,
    );
    listBody = `        return Ok(await ${reads}.${instancesReadMethod(wf)}(_db));\n`;
    byIdBody =
      `        var __found = await ${reads}.${instanceReadMethod(wf)}(_db, id);\n` +
      `        if (__found is null) ${miss}\n` +
      `        return Ok(__found);\n`;
    // The instance-READ gate — evaluated BEFORE the store is touched on both
    // routes; on the by-id route that means a denied caller cannot tell an
    // existing correlation id from an absent one.  `ForbiddenException` maps to
    // the resolved Forbidden rung through the DomainExceptionFilter, the same
    // arm the command route's body gate uses.
    const gate = ladderPredicates(instanceLadder(wf))[0];
    if (gate) {
      collectCsExprUsings(gate, usings, ns);
      usings.add(`${ns}.${ROLE_ROOT.Domain}.Common`); // ForbiddenException
      if (exprUsesCurrentUser(gate)) {
        usings.add(`${ns}.Auth`); // ICurrentUserAccessor
        needsCurrentUser = true;
      }
    }
    const gateLines = gate
      ? (exprUsesCurrentUser(gate) ? `        var currentUser = _currentUser.User;\n` : "") +
        `        if (!(${renderCsExpr(gate)})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(
          `Forbidden: workflow ${wf.name} instances`,
        )});\n`
      : "";
    const forbiddenAttr = gate
      ? `    ${csProblemResponseAttr(wireStatus("forbidden", ctx.structuralErrorStatuses), "")}\n`
      : "";
    blocks.push(
      `    [HttpGet("${slug}/instances")]\n` +
        `    [ProducesResponseType(typeof(IEnumerable<${SCHEMA_NAMES.instanceResponse(wf.name)}>), 200)]\n` +
        forbiddenAttr +
        `    public async Task<IActionResult> ${DOMAIN_NAMES.csharp.type(camelId(opWorkflowInstances(wf.name)))}()\n` +
        `    {\n` +
        gateLines +
        listBody +
        `    }\n` +
        `    [HttpGet("${slug}/instances/{id}")]\n` +
        `    [ProducesResponseType(typeof(${SCHEMA_NAMES.instanceResponse(wf.name)}), 200)]\n` +
        forbiddenAttr +
        // The by-id read's declared set comes from the SHARED matrix, not a
        // hand-written 404.  This is the one instance-route arm that spelled
        // its status inline — hono, python, java and elixir all render
        // `errorStatuses("getById")` here — so when F6 added 422 to that arm
        // (the correlation id is parsed), .NET was the only backend that did
        // not move and the 5-way OpenAPI parity diff caught it as
        // `node=[404,422], dotnet=[404]`.
        //
        // The resolver is threaded because that same arm's 404 is the
        // `httpStatus`-remappable `NotFound` rung; without it this route would
        // publish a literal 404 while the router's `AggregateNotFoundException`
        // arm answered the override — the declaration/runtime drift the matrix
        // exists to remove.  (422 stays literal: it is a framework tier.)
        errorStatuses("getById", false, wireStatusResolver(ctx.structuralErrorStatuses))
          .map((s) => `    ${csProblemResponseAttr(s, "")}\n`)
          .join("") +
        `    public async Task<IActionResult> ${DOMAIN_NAMES.csharp.type(camelId(opWorkflowInstanceById(wf.name)))}(${corrClr} id)\n` +
        `    {\n` +
        gateLines +
        byIdBody +
        `    }\n`,
    );
  }
  const extraUsings = sortedCsUsings(usings);
  const persistenceUsings = CS_PERSISTENCE_USINGS;
  const dbFieldType = usingDapper ? CS.NpgsqlDataSource : "AppDbContext";
  const ctorField = needsCurrentUser
    ? `    private readonly ${dbFieldType} _db;\n` +
      `    private readonly ICurrentUserAccessor _currentUser;\n` +
      `    public ${className}(${dbFieldType} db, ICurrentUserAccessor currentUser)\n` +
      `    {\n        _db = db;\n        _currentUser = currentUser;\n    }`
    : `    private readonly ${dbFieldType} _db;\n    public ${className}(${dbFieldType} db) => _db = db;`;
  const memberDecls = usingDapper && rowMapDecls.length > 0 ? `${rowMapDecls.join("\n")}\n\n` : "";
  readsOut.content = `// Auto-generated.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
${persistenceUsings}
using ${ns}.${ROLE_ROOT.Application}.Workflows;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;

/// <summary>The observable workflows' instance reads — called by the instance
/// routes and by an explicit query handler's instance read.</summary>
public static class ${reads.split(".").pop()}
{
${memberDecls}${readerBlocks.join("\n")}
}
`;
  return `// Auto-generated.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
${persistenceUsings}${extraUsings.length > 0 ? "\n" + extraUsings.join("\n") : ""}
using ${ns}.${ROLE_ROOT.Application}.Workflows;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;

namespace ${ns}.Api;

[ApiController]
[Route("${route}")]
public sealed class ${className} : ControllerBase
{
${ctorField}

${blocks.join("\n")}
}
`;
}

/** The static class holding a context's workflow instance reads, fully
 *  qualified. */
export function workflowInstanceReadsClass(ctx: { name: string }, ns?: string): string {
  const cls = `${ctx.name}WorkflowInstanceReads`;
  return ns ? `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.${cls}` : cls;
}

/** `List<Wf>InstancesAsync` — the instance list read. */
function instancesReadMethod(wf: { name: string }): string {
  return `List${DOMAIN_NAMES.csharp.type(wf.name)}InstancesAsync`;
}

/** `Get<Wf>InstanceAsync` — the by-correlation-id instance read. */
function instanceReadMethod(wf: { name: string }): string {
  return `Get${DOMAIN_NAMES.csharp.type(wf.name)}InstanceAsync`;
}

/** Convert a StreamId `string` back to the correlation id's CLR value type so
 *  a folded ES instance can wrap it in `new <Corr>Id(...)` — the StreamId
 *  column stores the id value's string form. */
function csIdFromString(expr: string, clr: string): string {
  switch (clr) {
    case "Guid":
      return `Guid.Parse(${expr})`;
    case "int":
      return `int.Parse(${expr})`;
    case "long":
      return `long.Parse(${expr})`;
    default:
      return expr;
  }
}
