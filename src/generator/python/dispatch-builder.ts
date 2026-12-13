import { deriveEventSubscriptions } from "../../ir/enrich/enrichments.js";
import { foldTenancyFor, foldTenantColumns } from "../../ir/enrich/fold-tenancy.js";
import { DELIVERY_ENVELOPE } from "../../ir/plan/delivery.js";
import {
  bodyIsolation,
  esStarterSharesEvent,
  eventSourcedWorkflows,
  type FoldRowSeed,
  type FoldStep,
  foldConsumerKey,
  foldedEventNames,
  foldRowSeeds,
  foldSteps,
  foldsDedupe,
  inboxClaimSql,
  inboxDedupes,
  inboxPurgeSql,
  isStatelessWorkflow,
  liveLetNames,
  reactionBoundary,
  reposNeeded,
  requiredStateFields,
  stateZero,
  subscriptionHandler,
  workflowConsumerKey,
} from "../../ir/plan/index.js";
import { FROZEN_SYSTEM_TABLES } from "../../ir/plan/system-tables.js";
import type {
  AggregateIR,
  EnrichedBoundedContextIR,
  EventIR,
  EventSubscriptionIR,
  ExprIR,
  FieldIR,
  ProjectionIR,
  ProjectionOnIR,
  SystemIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../ir/types/loom-ir.js";
import { durableEventTypes } from "../../ir/util/channels.js";
import { reactorNeedsPrincipal } from "../../ir/util/system-principal.js";
import { walkWorkflowStmtsDeep, workflowEmits } from "../../ir/util/walk.js";
import {
  OUTBOX_PURGE_BATCH,
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../util/channels.js";
import { lines } from "../../util/code-builder.js";
import { RUNTIME_TABLES } from "../../util/runtime-tables.js";
import { OUTBOX_RELAY } from "../_channels/delivery-policy.js";
import { decodeField, type WireDecodeTarget } from "../_channels/wire-codec.js";
import { PY_IMPORTS, pyModule, pyRef } from "../_imports/python.js";
import { ref } from "../_imports/symbol.js";
import { numericEncode } from "../_numeric/target.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { statementSubRegions } from "../_trace/sourcemap.js";
import { renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import { pyCalendarDateWire, pyEnvelopeInstant, pyMoneyWire } from "./codec-spelling.js";
import type { OpFragment } from "./emit/aggregate.js";
import { PY_CALENDAR_DATE } from "./emit/calendar-date.js";
import { aggregateImportLines, eventImportLines, PYM, vRepo, vRow } from "./layout.js";
import { PY_NUMERIC, pyEventSourcedDecimalDecode } from "./numeric-codec.js";
import { PY, pyIdType, pyVoOrEnum } from "./py-symbols.js";
import { renderPyExpr } from "./render-expr.js";
import { resourceImportLines } from "./resource-clients.js";
import { pySaveRenderer } from "./stamp-call.js";
import { pyStateZero } from "./state-zero.js";
import { esFns, esWorkflowFoldBlock } from "./workflow-eventsourced-emit.js";
import {
  bodySteps,
  localSendImports,
  runUndosLine,
  type SentRecordResolver,
  sendsNeedUser,
  undoListDecl,
} from "./workflow-steps-emit.js";
import { pyIsolationLevel, pyWorkflowStmtTarget } from "./workflows-builder.js";

// ---------------------------------------------------------------------------
// In-process event dispatch — `app/host/dispatch.py` (channels.md, the
// workflow-and-applier saga slice).  Emitted only when a channel in the
// deployable carries a subscribed event; channel-less projects keep the
// Noop dispatcher (byte-identical).
//
//   - One async handler per (workflow, trigger, event) subscription.
//     Correlation is persisted: a `create(e) by …` starter
//     loads-or-allocates its saga-state row (keyed by the correlation
//     field); an `on(e) by …` reactor routes to the existing row or
//     drops + logs `event_unrouted`.
//   - `InProcessDispatcher` isinstance-fans each event out to its
//     handlers, passing itself so a handler's own emits re-enter
//     (choreography chains run).
//   - `make_dispatcher(session)` is what routes/workflows
//     construct repositories with instead of the Noop.
//
// Durable channels (`retention: log | work`) add the transactional-outbox
// tier on top: an `OutboxDispatcher` wraps the in-process one, recording
// durable events in `_outbox` inside the request transaction; a
// background relay (`start_outbox_relay`, drained by `_run_outbox_relay`)
// redelivers them at-least-once through the in-process dispatcher, with
// the consumer-inbox claim of every durably delivered event
// (docs/channels.md).  Ephemeral channels keep the
// at-most-once in-process path.
// ---------------------------------------------------------------------------

const SELECT = pyRef("sqlalchemy", "select");
const ASYNCIO = ref(pyModule("asyncio"));
const CONTEXT_VAR = pyRef("contextvars", "ContextVar");
const AWAITABLE = pyRef("collections.abc", "Awaitable");
const CALLABLE = pyRef("collections.abc", "Callable");
const ENGINE = pyRef(PYM.dbEngine, "engine");
const OUTBOX_ROW = pyRef(vRow("LoomOutboxRow"), "LoomOutboxRow");
const DELETE = pyRef("sqlalchemy", "delete");
const SA_TEXT = pyRef("sqlalchemy", "text");
const OS = ref(pyModule("os"));
const PUBLISH = pyRef(PYM.channels, "publish_event");
const PUBLISH_RELAY = pyRef(PYM.channels, "publish_event_from_relay");
const BROKER_UNAVAILABLE = pyRef(PYM.channels, "BrokerUnavailable");

/** A row whose publish found the broker unreachable is not at fault: the pass
 *  halts there without spending the row's attempt (the shared relay policy),
 *  and the relay loop backs off. */
const PY_RELAY_HALT_ON_BROKER_DOWN: readonly string[] = [
  `            except ${BROKER_UNAVAILABLE} as exc:`,
  "                halted = exc",
  "                break",
];
const REALTIME = pyRef(PYM.realtime, "RealtimeDispatcher");
const NOOP = pyRef(PYM.events, "NoopDomainEventDispatcher");
const IN_CHILD = pyRef(PYM.obsLog, "in_child_context");
const schemaRow = (name: string): string => pyRef(vRow(name), name);
const repoClass = (agg: string): string => pyRef(vRepo(agg), `${agg}Repository`);

/** The broker tee (M-T4.4, design §4): publish broker-routed events, pass
 *  everything else to the wrapped dispatcher.  `innerType` is the annotation
 *  of the wrapped chain — the `DomainEventDispatcher` protocol in the saga and
 *  pure-producer shapes, the forward-referenced `"OutboxDispatcher"` in the
 *  durable pure-producer one (where the outbox is the whole chain).  It must be
 *  wide enough for what `make_dispatcher` actually constructs: a broadcast
 *  channel inserts a `RealtimeDispatcher` between the tee and the Noop, so the
 *  concrete Noop was never the right annotation (M-T6.68). */
function channelTeeClass(innerType: string): string {
  return lines(
    "class ChannelTeeDispatcher:",
    `    """Delivery-uniformity tee (channels.md, design §4): an event carried`,
    "    by a broker-bound channel is PUBLISHED and not fanned out locally —",
    "    co-located consumers receive it through their subscription exactly",
    "    like remote ones.  Everything else passes to the inner dispatcher.",
    `    """`,
    "",
    `    def __init__(self, inner: ${innerType}) -> None:`,
    "        self._inner = inner",
    "",
    "    async def dispatch(self, event: DomainEvent) -> None:",
    `        if await ${PUBLISH}(event):`,
    "            return",
    "        await self._inner.dispatch(event)",
  );
}

export function dispatchSubscriptionsOf(ctx: EnrichedBoundedContextIR): EventSubscriptionIR[] {
  // Re-derive over the (possibly merged) context so a reactor in one
  // hosted context can route off a channel declared in another —
  // mirrors the Hono orchestrator's merged-union derivation.
  return deriveEventSubscriptions(ctx.channels, ctx.workflows, ctx.projections);
}

export function buildPyDispatchFile(
  ctx: EnrichedBoundedContextIR,
  sys?: SystemIR,
  /** Source-map — `app/host/dispatch.py` pools every reactor /
   *  event-create handler, so it never gets a whole-file region — only
   *  these fragment-only statement regions (mirrors `workflows_routes.py`'s
   *  `opFragments` at).  Allocated by the caller ONLY when a
   *  recorder is present, so a no-`--sourcemap` run pays no per-statement
   *  bookkeeping cost. */
  opFragments?: OpFragment[],
  /** Maps an event-sourced workflow name to its OWNING context, so the shared
   *  `<ctx>_events` row class matches the schema + repository in a merged
   *  multi-context deployable.  Absent → the merged `ctx.name`. */
  resolveStreamContext?: (name: string) => string | undefined,
  /** M-T4.4: the deployable wires a redis-bound broadcast
   *  channelSource — `make_dispatcher` wraps the chain in the channel tee
   *  (design §4 delivery-uniformity: broker-routed events publish instead of
   *  fanning out locally), and a subscription-less PURE PRODUCER still gets
   *  a minimal dispatch.py so routes drain events into the tee. */
  hasChannels = false,
  /** M-T4.4: hosted durable events carried by a wired BROKER-bound
   *  `queue`/`work` channel — their producer path rides the outbox relay,
   *  which publishes on drain (design §5) instead of redelivering locally. */
  durableBrokerEvents: ReadonlySet<string> = new Set(),
  /** Realtime SSE wire (channels.md Part I): a `delivery: broadcast` channel
   *  makes `make_dispatcher` wrap the in-process dispatcher in the
   *  `RealtimeDispatcher` tee (from `app/host/realtime.py`), so dispatched events
   *  also reach connected browsers.  Forces the dispatcher file to exist even
   *  when no workflow/projection subscribes (broadcast-only), so the repos'
   *  drained events flow through the tee. */
  hasRealtime = false,
  /** The deployable carries auth: a durable event's outbox row records its
   *  EVENT ORIGIN (ruling D1) and the relay delivers it inside the system
   *  principal of that origin (`app.platform.auth.user.event_origin_frame`).  Auth-less
   *  output is unchanged. */
  carriesOrigin = false,
  /** The deployable's outbox tier (`channelPlan(...).hasOutbox`): capture,
   *  relay and the redelivery dedupe exist only with it.  Absent (a
   *  single-context emit) → every hosted durable event has the tier. */
  outboxTier = true,
  /** The deployable delivers durably (`channelPlan(...).receivesDurable`):
   *  its folds and state-based workflow handlers claim in the consumer inbox.
   *  Absent → the context hosts a durable channel with an outbox tier. */
  receivesDurable?: boolean,
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver,
): string | null {
  const subs = dispatchSubscriptionsOf(ctx);
  // Durable tier: events on a `retention: log | work` channel route
  // through `_outbox` + the relay.
  const durableSet = durableEventTypes(ctx);
  const durableEvents = ctx.events.filter((e) => durableSet.has(e.name));
  const hasOutbox = outboxTier && durableEvents.length > 0;
  const durable = receivesDurable ?? hasOutbox;
  // Some consumer claims in the inbox (`src/ir/plan/consumer-inbox.ts`), so
  // the delivery id carrier exists even with no outbox tier, and with no relay
  // to purge the inbox the module runs its own purge.
  const consumerDedupes = inboxDedupes(ctx, durable);
  const deliveryId = hasOutbox || consumerDedupes;
  const durableBroker = durableBrokerEvents.size > 0;
  if (subs.length === 0) {
    if (!hasChannels) return hasRealtime ? buildRealtimeOnlyDispatch() : null;
    if (hasOutbox && durableBroker) {
      // Workflow-less durable-broker producer (design §5): the outbox
      // captures durable emits in the request transaction and the relay
      // publishes them on drain — the Hono `forceOutbox` shape.
      const ppBody = lines(
        channelTeeClass('"OutboxDispatcher"'),
        "",
        "",
        outboxBlock(durableEvents, {
          durableBroker: true,
          pureProducer: true,
          hasRealtime,
          carriesOrigin,
        }),
        "",
        "",
        "def make_dispatcher(session: AsyncSession) -> PostCommitDispatcher:",
        hasRealtime
          ? `    return PostCommitDispatcher(ChannelTeeDispatcher(OutboxDispatcher(session, ${REALTIME}(${NOOP}()))), _DURABLE_EVENT_TYPES)`
          : `    return PostCommitDispatcher(ChannelTeeDispatcher(OutboxDispatcher(session, ${NOOP}())), _DURABLE_EVENT_TYPES)`,
      );
      return lines(
        `"""In-process event dispatch (channels.md).  Auto-generated.`,
        "",
        "Pure-producer shape with the durable tier: this deployable wires a",
        "broker channel but hosts no reactors — ephemeral broker-routed events",
        `publish via the tee, durable (\`work\`) events land in ${RUNTIME_TABLES.outbox}`,
        "inside the request transaction and publish on relay drain (design",
        "§5); everything un-routed stays a no-op.",
        `"""`,
        "",
        "from sqlalchemy.ext.asyncio import AsyncSession",
        ...eventImportLines({
          domainEvent: true,
          runtime: ["NoopDomainEventDispatcher", "PostCommitDispatcher"],
          events: durableEvents.map((e) => e.name).sort(),
        }),
        "",
        ppBody,
        "",
      );
    }
    // Pure producer: no reactor handlers — the dispatcher IS the tee over
    // the Noop (with the realtime tee inside it when broadcast events are
    // UI-observable), so an aggregate's drained events reach the broker while
    // everything un-routed stays a no-op (parity with Hono's
    // `channelPublishTee(transports, NoopDomainEventDispatcher)`).
    const producerInner = hasRealtime ? `${REALTIME}(${NOOP}())` : `${NOOP}()`;
    return lines(
      `"""In-process event dispatch (channels.md).  Auto-generated.`,
      "",
      "Pure-producer shape: this deployable wires a broker channel but hosts",
      "no reactors — the dispatcher publishes broker-routed events and",
      "no-ops the rest.",
      `"""`,
      "",
      "from sqlalchemy.ext.asyncio import AsyncSession",
      "",
      ...eventImportLines({
        domainEvent: true,
        runtime: ["DomainEventDispatcher", "PostCommitDispatcher"],
      }),
      "",
      // The PROTOCOL, not the Noop (M-T6.68, audit #2864 T6).  What the factory
      // below actually passes is the Noop OR — when a `delivery: broadcast`
      // channel puts the realtime tee in the chain — a `RealtimeDispatcher`,
      // which is not a `NoopDomainEventDispatcher`, so the narrower annotation
      // made the file reject its own construction under mypy (`Argument 1 …
      // has incompatible type "RealtimeDispatcher"`) and no channels-using
      // Python backend could pass a strict type check.  The saga shape below
      // already annotates the same parameter with the protocol.
      channelTeeClass("DomainEventDispatcher"),
      "",
      "",
      "def make_dispatcher(_session: AsyncSession) -> PostCommitDispatcher:",
      "    # The tee needs no db access; signature parity with the saga shape.",
      `    return PostCommitDispatcher(ChannelTeeDispatcher(${producerInner}))`,
      "",
    );
  }

  const out: string[] = [];
  // Saga-state load/save helpers — once per correlation-bearing workflow
  // any handler touches.  ORM-instance style: load returns the tracked
  // row (mutations flush with the request's single commit); allocate
  // adds a fresh row.
  const helperDone = new Set<string>();
  const handlerByEvent = new Map<string, string[]>();
  // Handlers of a `transactional(<level>)` workflow → their Postgres isolation
  // level; each runs in a transaction of its own at that level.
  const pinnedLevels = new Map<string, string>();
  const handlers: string[] = [];

  const touchedProjections: ProjectionIR[] = [];
  for (const sub of subs) {
    // Projection fold (projection.md): a pure read-model fold, not a saga.
    // Load-or-allocate the row keyed by the correlation column, apply the fold
    // against `state`, flush.  Registered into the same isinstance fan-out.
    if (sub.projection) {
      const proj = ctx.projections.find((p) => p.name === sub.projection);
      if (!proj) continue;
      if (!helperDone.has(`proj:${proj.name}`)) {
        out.push(projectionStateHelper(proj), "");
        helperDone.add(`proj:${proj.name}`);
        touchedProjections.push(proj);
      }
      const on = proj.handlers.find((h) => h.event === sub.event && h.param === sub.param);
      if (!on) continue;
      const fn = `_proj_${DOMAIN_NAMES.python.stem(proj.name)}_${DOMAIN_NAMES.python.stem(sub.event)}`;
      handlers.push(
        projectionHandlerFn(
          fn,
          proj,
          on,
          foldsDedupe(ctx, durable) ? foldConsumerKey(sys, ctx, proj.name, on.event) : undefined,
        ),
        "",
      );
      const list = handlerByEvent.get(sub.event) ?? [];
      list.push(fn);
      handlerByEvent.set(sub.event, list);
      continue;
    }
    const wf = ctx.workflows.find((w) => w.name === sub.workflow);
    if (!wf) continue;
    if (wf.correlationField && !helperDone.has(wf.name)) {
      // Event-sourced workflows emit a fold block (state class + appliers +
      // fold/load/append/codec) instead of the mutable-row load/save helper.
      out.push(
        wf.eventSourced ? esWorkflowFoldBlock(wf, ctx, resolveStreamContext) : stateHelpers(wf),
        "",
      );
      helperDone.add(wf.name);
    }
    const resolved = resolveHandlerBody(wf, sub);
    if (!resolved) continue;
    const fn = `_${DOMAIN_NAMES.python.stem(sub.workflow)}_${sub.trigger}_${DOMAIN_NAMES.python.stem(sub.event)}`;
    const construct = `${ctx.name}.${wf.name}`;
    handlers.push(
      handlerFn(
        fn,
        wf,
        sub,
        resolved.correlation,
        resolved.statements,
        resolved.saves,
        ctx.aggregates,
        deliveryId,
        construct,
        ctx,
        opFragments,
        reactionBoundary(wf, durable).claimsInbox
          ? workflowConsumerKey(sys, ctx, sub, subs)
          : undefined,
        sentRecord,
      ),
      "",
    );
    const level = bodyIsolation({ kind: "reaction", wf }, ctx, sys).level;
    if (level) pinnedLevels.set(fn, pyIsolationLevel(level));
    const list = handlerByEvent.get(sub.event) ?? [];
    list.push(fn);
    handlerByEvent.set(sub.event, list);
  }

  // Innermost → outermost: InProcessDispatcher → OutboxDispatcher (durable
  // tier) → ChannelTeeDispatcher (broker tier).  The tee is outermost so a
  // broker-routed ephemeral event publishes without touching the outbox —
  // the two routing sets are disjoint by the compat matrix.
  // The REQUEST path's in-process dispatcher isolates reactor failures (H-28,
  // workflow.md § "Reactor failures"); the outbox relay and the broker
  // consumer build their own `InProcessDispatcher(session)`, which raises —
  // their retry / redelivery rides the exception.
  const innerCore = hasRealtime
    ? `${REALTIME}(InProcessDispatcher(session, isolate=True))`
    : "InProcessDispatcher(session, isolate=True)";
  const innerExpr = hasOutbox ? `OutboxDispatcher(session, ${innerCore})` : innerCore;
  // Outermost: `PostCommitDispatcher` (app/platform/events.py) defers the whole
  // chain to the request's post-commit list (D-WRITE-TX, M-T4.3 item 6) — the
  // reactors, the realtime wire and a broker publish all run after the request
  // transaction commits, never inside it.  Durable events pass straight through
  // so the OutboxDispatcher still records them INSIDE the transaction.
  const chainExpr = hasChannels ? `ChannelTeeDispatcher(${innerExpr})` : innerExpr;
  const dispatcher = lines(
    "class InProcessDispatcher:",
    '    """Routes each emitted event to its subscribed workflow handlers;',
    "    a handler's own emits re-enter, so choreography chains run.",
    "",
    "    With ``isolate`` (the request path) each reaction runs in a SAVEPOINT:",
    "    a failure rolls back that reaction alone and is logged",
    "    ``reactor_failed`` instead of failing the command whose event it",
    "    reacts to.  Without it (relay, broker consumer) a failure raises.",
    '    """',
    "",
    "    def __init__(self, session: AsyncSession, isolate: bool = False) -> None:",
    "        self._session = session",
    "        self._isolate = isolate",
    "",
    `    async def _react(self, handler: str, event: DomainEvent, run: ${CALLABLE}[[], ${AWAITABLE}[None]]) -> None:`,
    "        if not self._isolate:",
    "            await run()",
    "            return",
    "        try:",
    "            async with self._session.begin_nested():",
    "                await run()",
    "        except Exception as exc:",
    `            ${PY.log}("error", "reactor_failed", handler=handler, event_type=type(event).__name__, event_id=str(${PY.uuid}.uuid4()), error=str(exc))`,
    "",
    ...(pinnedLevels.size > 0
      ? [
          // A Postgres isolation level can only be set before a transaction's
          // first statement, never on a SAVEPOINT, so a pinned reaction runs on
          // a session of its own: its transaction opens at the level, commits
          // on success and rolls back on failure, with the same isolate/raise
          // behaviour as `_react`.
          "    async def _react_pinned(",
          `        self, handler: str, event: DomainEvent, fn: ${CALLABLE}[..., ${AWAITABLE}[None]], level: str`,
          "    ) -> None:",
          "        try:",
          `            async with ${pyRef(PYM.dbEngine, "session_factory")}() as session:`,
          '                await session.connection(execution_options={"isolation_level": level})',
          "                await fn(session, InProcessDispatcher(session, self._isolate), event)",
          "                await session.commit()",
          "        except Exception as exc:",
          "            if not self._isolate:",
          "                raise",
          `            ${PY.log}("error", "reactor_failed", handler=handler, event_type=type(event).__name__, event_id=str(${PY.uuid}.uuid4()), error=str(exc))`,
          "",
        ]
      : []),
    "    async def dispatch(self, event: DomainEvent) -> None:",
    ...[...handlerByEvent.entries()].flatMap(([event, fns], i) => [
      `        ${i === 0 ? "if" : "elif"} isinstance(event, ${event}):`,
      ...fns.map((fn) => {
        const level = pinnedLevels.get(fn);
        return level
          ? `            await self._react_pinned("${fn}", event, ${fn}, "${level}")`
          : `            await self._react("${fn}", event, lambda: ${fn}(self._session, self, event))`;
      }),
    ]),
    "",
    "",
    ...(hasChannels ? [channelTeeClass("DomainEventDispatcher"), "", ""] : []),
    // Realtime tee (channels.md Part I): wrap the in-process dispatcher so
    // dispatched events also reach the SSE wire.  Chain, innermost →
    // outermost: InProcess → Realtime → Outbox → ChannelTee — ephemeral
    // events stream inline, durable ones stream when the relay redelivers,
    // and broker-routed events publish from the outermost tee (mirrors Hono).
    "def make_dispatcher(session: AsyncSession) -> PostCommitDispatcher:",
    `    return PostCommitDispatcher(${chainExpr}${hasOutbox ? ", _DURABLE_EVENT_TYPES" : ""})`,
  );

  const body = lines(
    ...out,
    ...handlers,
    dispatcher,
    ...(hasOutbox
      ? [
          "",
          "",
          outboxBlock(durableEvents, {
            durableBroker,
            pureProducer: false,
            hasRealtime,
            carriesOrigin,
          }),
        ]
      : consumerDedupes
        ? ["", "", deliveryIdBlock()]
        : []),
    ...(consumerDedupes ? ["", "", inboxPurgeBlock()] : []),
  );
  const eventNames = [...new Set(subs.map((s) => s.event))].sort();
  // `let x = Agg.create(…)` constructs the domain class directly.
  const factoryAggs = [
    ...new Set(
      subs.flatMap((sub) => {
        const wf = ctx.workflows.find((w) => w.name === sub.workflow);
        const r = wf ? resolveHandlerBody(wf, sub) : null;
        return r ? factoryAggsIn(r.statements) : [];
      }),
    ),
  ].sort();
  const handlerStmts = subs.flatMap((sub) => {
    const wf = ctx.workflows.find((w) => w.name === sub.workflow);
    const r = wf ? resolveHandlerBody(wf, sub) : null;
    return r ? r.statements : [];
  });
  const resourceImports = sys ? resourceImportLines(sys, handlerStmts) : [];
  // Events a handler body emits (anywhere — `if let` / `else` / `for` bodies
  // included) are constructed by name, so they import alongside the
  // subscribed ones even when nothing in this context subscribes to them.
  const emittedEventNames = workflowEmits(handlerStmts).map((e) => e.eventName);
  const touchedWorkflows = [...helperDone]
    .map((n) => ctx.workflows.find((w) => w.name === n))
    .filter((w): w is WorkflowIR => w != null);
  // The folded events of an ES workflow are constructed/dispatched in its
  // codec + isinstance fold, so import them alongside the subscribed events.
  const esEventNames = eventSourcedWorkflows(touchedWorkflows).flatMap(foldedEventNames);

  return lines(
    `"""In-process event dispatch (channels.md).  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "from sqlalchemy.ext.asyncio import AsyncSession",
    ...eventImportLines({
      domainEvent: true,
      runtime: [
        ...(hasChannels ? (["DomainEventDispatcher"] as const) : []),
        "PostCommitDispatcher",
      ],
      events: [
        ...new Set([
          ...eventNames,
          ...esEventNames,
          ...emittedEventNames,
          // The outbox codec constructs every durable event by name.
          ...(hasOutbox ? durableEvents.map((e) => e.name) : []),
        ]),
      ].sort(),
    }),
    ...aggregateImportLines(factoryAggs),
    ...resourceImports,
    // Domain-service calls render as bare functions (`quote(...)`) — import
    // them by name from <context>.domain.* (domain-services.md).  A saga
    // `on(…)` handler's own body was the one caller that never wired this
    // (M-T6.50); mirrors the identical splice in workflows-builder.ts.
    "",
    body,
    "",
  );
}

function resolveHandlerBody(
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
): {
  correlation: ExprIR | undefined;
  statements: WorkflowStmtIR[];
  saves: { name: string; aggName: string; repoName: string }[];
} | null {
  return subscriptionHandler(wf, sub) ?? null;
}

/** The repositories a subscription handler body constructs.  Rides the shared
 *  `walkWorkflowStmtsDeep` so a read or save nested in an `if let` branch (or
 *  its `else`) is seen — the hand-rolled recursion this replaced descended only
 *  `for` bodies, so a handler whose only `Repo.find` sat in an `if let` read
 *  through a repository it never constructed (mypy `name-defined`). */
function reposIn(
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
): { repoName: string; aggName: string }[] {
  return reposNeeded([statements], saves);
}

function factoryAggsIn(statements: WorkflowStmtIR[]): string[] {
  const out: string[] = [];
  for (const root of statements)
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "factory-let") out.push(st.aggName);
    });
  return out;
}

function stateHelpers(wf: WorkflowIR): string {
  const row = schemaRow(`${wf.name}Row`);
  const corr = DOMAIN_NAMES.python.prop(wf.correlationField as string);
  return lines(
    `async def _load_${DOMAIN_NAMES.python.stem(wf.name)}(session: AsyncSession, key: str) -> ${row} | None:`,
    `    return (`,
    `        await session.execute(${SELECT}(${row}).where(${row}.${corr} == key).limit(1))`,
    "    ).scalars().first()",
  );
}

/** Projection row loader (mirrors `stateHelpers`) — selects the read-model row
 *  by its correlation key. */
function projectionStateHelper(proj: ProjectionIR): string {
  const row = schemaRow(`${proj.name}Row`);
  const corr = DOMAIN_NAMES.python.prop(proj.correlationField as string);
  // A tenant-scoped fold row is keyed by `(tenant, key)` (`fold-tenancy.ts`).
  const tenancy = foldTenancyFor(proj);
  const tenantCol = tenancy
    ? DOMAIN_NAMES.python.prop(foldTenantColumns(tenancy).tenant.field)
    : undefined;
  const where = tenantCol
    ? `${row}.${corr} == key, ${row}.${tenantCol} == tenant`
    : `${row}.${corr} == key`;
  return lines(
    `async def _load_${DOMAIN_NAMES.python.stem(proj.name)}(session: AsyncSession, key: str${tenantCol ? ", tenant: str" : ""}) -> ${row} | None:`,
    `    return (`,
    `        await session.execute(${SELECT}(${row}).where(${where}).limit(1))`,
    "    ).scalars().first()",
  );
}

/** One pure projection fold handler: load-or-allocate the row for the event's
 *  key (every handler allocates — a projection has no route-or-drop split),
 *  apply the fold plan's steps against `state`, flush.  Pure — no repos, no
 *  emit, no child-context frame (enforced by `loom.projection-fold-impure`). */
/** The consumer-inbox claim at the top of a handler: it runs in the
 *  handler's session, whose transaction commits with the handler's writes, so
 *  a delivery already claimed — redelivered, here or on another replica —
 *  does nothing. */
function pyClaimLines(consumerKey: string): string[] {
  return [
    "    __eid = _current_event_id.get()",
    "    if __eid is not None:",
    `        __claimed = await session.execute(${SA_TEXT}(${JSON.stringify(inboxClaimSql(":consumer", ":event_id", true, FROZEN_SYSTEM_TABLES))}), {"consumer": ${JSON.stringify(consumerKey)}, "event_id": __eid})`,
    "        if __claimed.first() is None:",
    "            return",
  ];
}

function projectionHandlerFn(
  fn: string,
  proj: ProjectionIR,
  on: ProjectionOnIR,
  /** The fold's consumer-inbox key when it claims durably delivered events;
   *  the claim commits with the caller's session. */
  consumerKey?: string,
): string {
  const row = schemaRow(`${proj.name}Row`);
  const corr = DOMAIN_NAMES.python.prop(proj.correlationField as string);
  const param = DOMAIN_NAMES.python.binding(on.param);
  const keyExpr = on.correlation
    ? renderPyExpr(on.correlation, { thisName: "state" })
    : `${param}.${corr}`;
  // A tenant-scoped fold (`fold-tenancy.ts`) reads the event's tenant from its
  // metadata — the dispatching frame's event origin — keys the row by it and
  // stamps it on allocation.  An event with no tenant has no tenant's row.
  const tenancy = foldTenancyFor(proj);
  const cols = tenancy ? foldTenantColumns(tenancy) : undefined;
  // A fresh row: the key, the tenant, and each column's starting value
  // (`foldRowSeeds`); every other column starts null.
  const seed = [
    `${corr}=__key`,
    ...(cols ? [`${DOMAIN_NAMES.python.prop(cols.tenant.field)}=__tenant`] : []),
    ...foldRowSeeds(proj).map(
      (sd) => `${DOMAIN_NAMES.python.prop(sd.field.name)}=${pyRowSeed(sd)}`,
    ),
  ].join(", ");
  const out: string[] = [
    `async def ${fn}(`,
    `    session: AsyncSession, _events: "InProcessDispatcher", ${param}: ${on.event}`,
    ") -> None:",
    ...(cols
      ? [
          `    __origin = ${PY.current_event_origin}() or {}`,
          `    __tenant = __origin.get("tenant")`,
          "    if __tenant is None:",
          "        return",
        ]
      : []),
    ...(consumerKey !== undefined ? pyClaimLines(consumerKey) : []),
    `    __key = str(${keyExpr})`,
    `    state = await _load_${DOMAIN_NAMES.python.stem(proj.name)}(session, __key${cols ? ", __tenant" : ""})`,
    "    if state is None:",
    `        state = ${row}(${seed})`,
    "        session.add(state)",
  ];
  for (const step of foldSteps(proj, on)) out.push(renderProjectionFoldStep(step));
  out.push("    await session.flush()");
  return lines(...out);
}

/** A fresh row's starting value for one column, spelled as a saga state's
 *  zero of the same type. */
function pyRowSeed(sd: FoldRowSeed): string {
  if (sd.kind === "default") return renderPyExpr(sd.expr, { thisName: "state" });
  switch (sd.zero) {
    case "int":
      return pyStateZero({ kind: "int" });
    case "decimal":
      return pyStateZero({ kind: "decimal" });
    case "money":
      return pyStateZero({ kind: "money" });
    case "bool":
      return pyStateZero({ kind: "bool" });
    case "string":
      return pyStateZero({ kind: "text", name: "string" });
    case "list":
      return pyStateZero({ kind: "array" });
    default: {
      const _exhaustive: never = sd.zero;
      return _exhaustive;
    }
  }
}

/** Render one fold-plan step against the read-model `state` row.  Every
 *  non-key column of a projection row is nullable (the allocate seeds the key
 *  only), so an append or a running total coalesces first. */
function renderProjectionFoldStep(step: FoldStep): string {
  const rctx = { thisName: "state" } as const;
  const expr = (e: ExprIR): string => renderPyExpr(e, rctx);
  const path = (field: string): string => `state.${DOMAIN_NAMES.python.prop(field)}`;
  switch (step.kind) {
    case "set":
      return `    ${path(step.field)} = ${expr(step.value)}`;
    case "let":
      // `let`-names may collide with a Python keyword; escape consistently with
      // the matching `refKind: "let"` use sites in `render-expr.ts`.
      return `    ${DOMAIN_NAMES.python.binding(step.name)} = ${expr(step.expr)}`;
    case "accumulate":
      return `    ${path(step.field)} = ${accumulatePy(path(step.field), step.op, expr(step.value))}`;
    case "append":
      return `    ${path(step.field)} = [*(${path(step.field)} or []), ${expr(step.value)}]`;
    case "remove-all":
      return `    ${path(step.field)} = [__e for __e in (${path(step.field)} or []) if __e != (${expr(step.value)})]`;
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}

/** `state.<field> <op>= <value>` over a NULLABLE read-model column.  Every
 *  non-key projection column is nullable (see `renderProjectionFoldStep`), so
 *  the running total coalesces first — otherwise the first event for a key
 *  folds `None + n`.  `or 0` is representation-neutral in Python: `0 + Decimal`
 *  is a `Decimal`, so money / decimal columns accumulate exactly. */
function accumulatePy(path: string, op: "+" | "-", value: string): string {
  return `(${path} or 0) ${op} ${value}`;
}

/** Allocation kwargs for a fresh instance: the correlation key plus a
 *  typed zero for each required non-key saga field.  Shared with the COMMAND
 *  route's load-or-allocate (`workflows-builder.ts`, F58), which binds the same
 *  `__key` local — one allocation shape for both entry points. */
export function allocateKwargs(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): string {
  const corr = wf.correlationField as string;
  const parts = [`${DOMAIN_NAMES.python.prop(corr)}=__key`];
  for (const f of requiredStateFields(wf)) {
    if (f.type.kind === "valueobject") {
      const leaves = voLeafZeros(f.type.name, f.name, ctx);
      if (leaves) {
        parts.push(...leaves);
        continue;
      }
    }
    parts.push(`${DOMAIN_NAMES.python.prop(f.name)}=${zeroFor(f, ctx)}`);
  }
  return parts.join(", ");
}

/** The zero kwargs for a REQUIRED value-object state field's flattened leaf
 *  columns (`total_amount=Decimal("0"), total_currency=""`), recursing
 *  through a nested value object.  The row flattens the field to exactly
 *  these NOT NULL columns (`py-columns.columnsFor`) — there is no `total`
 *  column to take a `total=""` kwarg, and building a zero value object would
 *  run its constructor invariants on a placeholder.  An optional leaf (or a
 *  whole optional nested value object) is a nullable column and stays unset.
 *  A `decimal` leaf zeroes to a `Decimal`, the type its `Numeric` column
 *  binds.  Undefined when the value object is not declared in scope. */
function voLeafZeros(
  voName: string,
  prefix: string,
  ctx: EnrichedBoundedContextIR,
): string[] | undefined {
  const vo = ctx.valueObjects.find((v) => v.name === voName);
  if (!vo) return undefined;
  return vo.fields.flatMap((vf): string[] => {
    if (vf.optional || vf.type.kind === "optional") return [];
    const path = `${prefix}_${vf.name}`;
    if (vf.type.kind === "valueobject") {
      const nested = voLeafZeros(vf.type.name, path, ctx);
      if (nested) return nested;
    }
    const zero =
      vf.type.kind === "primitive" && vf.type.name === "decimal"
        ? `${PY.Decimal}("0")`
        : zeroFor(vf, ctx);
    return [`${DOMAIN_NAMES.python.prop(path)}=${zero}`];
  });
}

/** A typed zero for a workflow's own-state field — used both to allocate a
 *  fresh persisted saga row (`allocateKwargs`, above) and, for an UNCORRELATED
 *  command workflow with no row to allocate, to seed the local scratch
 *  namespace `workflowRoute` builds instead (M-T6.50, workflows-builder.ts). */
export function zeroFor(
  f: WorkflowIR["stateFields"] extends (infer T)[] | undefined ? T : never,
  ctx: EnrichedBoundedContextIR,
): string {
  return pyStateZero(stateZero(f.type, ctx));
}

/** A reactor has no request principal: it runs as the SYSTEM principal
 *  (ruling D1) — `app.platform.auth.user.system_principal()`, carrying the dispatching
 *  request's tenant and recording its user as `caused_by`.  Bound only when the
 *  body — or an operation it calls, hoisted gate included — reads
 *  `currentUser`. */
function bindSystemPrincipal(
  statements: WorkflowStmtIR[],
  ctx: EnrichedBoundedContextIR,
  /** The body sends a record whose handler reads the caller: a reaction's
   *  sends run as the system principal (`sendPrincipal`). */
  sendsAsSystem = false,
): string[] {
  return reactorNeedsPrincipal(statements, ctx) || sendsAsSystem
    ? [`    current_user = ${PY.system_principal}()`]
    : [];
}

/** A reactor body's `try` frame: the undos of the steps that have committed run
 *  newest first when a later statement fails.  Lines from `from` on move inside
 *  it; the failure continues once the undos have run. */
function undoFrame(out: string[], from: number, workflow: string): void {
  const body = out.splice(from);
  out.push(
    "    try:",
    ...body.map((l) => (l === "" ? l : `    ${l}`)),
    "    except Exception:",
    runUndosLine(workflow, "        "),
    "        raise",
  );
}

function handlerFn(
  fn: string,
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
  /** The context's aggregates — each save takes its aggregate's lifecycle
   *  stamp (`stamp-call.ts`). */
  aggregates: readonly AggregateIR[],
  hasOutbox: boolean,
  construct: string,
  /** The hosting context — a value-object state field allocates its leaf
   *  columns (`allocateKwargs`), and the op-call arm looks each called
   *  operation up in it to render the operation's hoisted `requires` gate and
   *  thread the principal (without it a reactor called a gated operation with
   *  the gate silently DROPPED — fail-open). */
  ctx: EnrichedBoundedContextIR,
  /** Source-map — see `buildPyDispatchFile`'s `opFragments`. */
  opFragments?: OpFragment[],
  /** The handler's consumer-inbox key when it claims durably delivered
   *  events (`workflowConsumerKey`), in the session's transaction, before its
   *  body. */
  consumerKey?: string,
  sentRecord?: SentRecordResolver,
): string {
  if (wf.correlationField && wf.eventSourced) {
    return esHandlerFn(
      fn,
      wf,
      sub,
      correlation,
      statements,
      saves,
      aggregates,
      hasOutbox,
      construct,
      ctx,
      opFragments,
      consumerKey,
      sentRecord,
    );
  }
  const records: SentRecordResolver = sentRecord ?? (() => undefined);
  // A reaction's own transaction is the request's: every step it holds
  // commits on a session of its own.
  const steps = bodySteps(wf, statements, false);
  const param = DOMAIN_NAMES.python.binding(sub.param);
  // A reactor is a per-dispatch boundary: run it in a child execution-context
  // frame (fresh scope_id, parent_id ← the dispatching request's scope) so its
  // audit / provenance rows record their call-structure position.
  const out: string[] = [
    `@${IN_CHILD}`,
    `async def ${fn}(`,
    `    session: AsyncSession, events: "InProcessDispatcher", ${param}: ${sub.event}`,
    ") -> None:",
    ...bindSystemPrincipal(statements, ctx, sendsNeedUser(statements, records)),
  ];
  if (consumerKey !== undefined) out.push(...pyClaimLines(consumerKey));
  // The handlers import this module, so a body that sends reaches the bus
  // through imports of its own.
  if (steps) out.push(...localSendImports([steps], records, "    "));
  if (steps?.hasUndo) out.push(undoListDecl("    "));
  const bodyStart = out.length;
  const persisted = !isStatelessWorkflow(wf);
  // Persisted handlers render `this.<stateField>` against the tracked row.
  const rctx = persisted ? { thisName: "state" } : { thisName: "self" };
  if (persisted) {
    const corr = wf.correlationField as string;
    const keyExpr = correlation
      ? renderPyExpr(correlation, rctx)
      : `${param}.${DOMAIN_NAMES.python.prop(corr)}`;
    out.push(`    __key = str(${keyExpr})`);
    if (sub.trigger === "create") {
      // Load-or-allocate: a starter creates the instance if its key is new.
      out.push(`    state = await _load_${DOMAIN_NAMES.python.stem(wf.name)}(session, __key)`);
      out.push("    if state is None:");
      out.push(`        state = ${schemaRow(`${wf.name}Row`)}(${allocateKwargs(wf, ctx)})`);
      out.push("        session.add(state)");
    } else {
      // Route-to-existing, else drop + log.
      out.push(`    state = await _load_${DOMAIN_NAMES.python.stem(wf.name)}(session, __key)`);
      out.push("    if state is None:");
      out.push(
        `        ${PY.log}("warn", "event_unrouted", workflow=${JSON.stringify(wf.name)}, event_type=${JSON.stringify(sub.event)}, key=__key)`,
      );
      out.push("        return");
    }
    // The row records the last event applied to it; the inbox claim above,
    // not this column, is what dedupes.
  }
  for (const r of reposIn(statements, saves)) {
    out.push(
      `    ${DOMAIN_NAMES.python.binding(r.repoName)} = ${repoClass(r.aggName)}(session, events)`,
    );
  }
  const hasEmit = workflowEmits(statements).length > 0;
  if (hasEmit) out.push("    workflow_events: list[DomainEvent] = []");
  // Chunked (one lines-array per top-level statement) rather than the
  // pre-flattened `renderWorkflowStmts` — byte-identical either way, but the
  // per-chunk list lets us surface per-statement sub-regions to the caller
  // (source-map, mirrors `workflowRoute`'s `stmtChunks`).  No
  // re-indent transform sits between here and the final file, so the chunk
  // texts collected here are already the exact text that lands in
  // `app/host/dispatch.py`.
  const saveLines = pySaveRenderer(statements, aggregates);
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    pyWorkflowStmtTarget(
      rctx,
      ctx,
      liveLetNames(statements, saves),
      saveLines,
      undefined,
      steps && {
        workflow: wf.name,
        plan: steps.plan,
        inLoop: steps.inLoop,
        records,
        spelling: "local",
        bodySession: "session",
      },
    ),
    "    ",
  );
  out.push(...stmtChunks.flat());
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) =>
      ls.map((l) => (steps?.hasUndo ? `    ${l}` : l)).join("\n"),
    );
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, construct),
      });
    }
  }
  for (const save of saves) out.push(...saveLines(save, "    "));
  if (persisted) out.push("    await session.flush()");
  if (hasEmit) {
    out.push("    for ev in workflow_events:");
    // A handler's own emit is a fresh event, never an outbox redelivery —
    // dispatch it with the relayed id cleared so chained handlers don't
    // dedup against it (`_dispatch_chained` resets `_current_event_id`).
    out.push(
      hasOutbox
        ? "        await _dispatch_chained(events, ev)"
        : "        await events.dispatch(ev)",
    );
  }
  if (out[out.length - 1] === ") -> None:") out.push("    return None");
  if (steps?.hasUndo) undoFrame(out, bodyStart, wf.name);
  return out.join("\n");
}

/** The event-sourced handler (workflow-and-applier.md A2-S5b): fold the
 *  `<wf>_events` stream into `state` on load, run the emit-only body against
 *  that folded snapshot, append the workflow's own events gap-free, then
 *  re-publish for choreography.  The saga analogue of the aggregate event
 *  store — there is no mutable correlation row. */
function esHandlerFn(
  fn: string,
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  saves: { name: string; aggName: string; repoName: string }[],
  /** The context's aggregates — each save takes its aggregate's lifecycle
   *  stamp (`stamp-call.ts`). */
  aggregates: readonly AggregateIR[],
  hasOutbox: boolean,
  construct: string,
  ctx: EnrichedBoundedContextIR,
  /** Source-map — see `buildPyDispatchFile`'s `opFragments`. */
  opFragments?: OpFragment[],
  /** The handler's consumer-inbox key when it claims: the claim and the
   *  stream append share the session's transaction. */
  consumerKey?: string,
  sentRecord?: SentRecordResolver,
): string {
  const records: SentRecordResolver = sentRecord ?? (() => undefined);
  const steps = bodySteps(wf, statements, false);
  const param = DOMAIN_NAMES.python.binding(sub.param);
  const corr = wf.correlationField as string;
  const fns = esFns(wf);
  const rctx = { thisName: "state" } as const;
  const keyExpr = correlation
    ? renderPyExpr(correlation, rctx)
    : `${param}.${DOMAIN_NAMES.python.prop(corr)}`;
  // Render the body up front (chunked, one lines-array per top-level
  // statement) so we know whether it reads the folded snapshot (a starter
  // that only emits constants never touches `state`) — folding is a pure
  // no-op then, so we skip the unused binding (ruff F841).  The chunk list
  // also lets us surface per-statement sub-regions (source-map).
  const saveLines = pySaveRenderer(statements, aggregates);
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    pyWorkflowStmtTarget(
      rctx,
      ctx,
      liveLetNames(statements, saves),
      saveLines,
      undefined,
      steps && {
        workflow: wf.name,
        plan: steps.plan,
        inLoop: steps.inLoop,
        records,
        spelling: "local",
        bodySession: "session",
      },
    ),
    "    ",
  );
  const bodyLines = stmtChunks.flat();
  const usesState = bodyLines.some((l) => /\bstate\b/.test(l));
  // A `create` starter that shares its event with an `on` reactor on the same
  // workflow (S5b) must no-op when the stream ALREADY exists — the inverse of
  // the `on` emptiness guard — so the event folds once, not twice.  A starter
  // with no paired `on` stays byte-identical.
  const guardStreamExists = sub.trigger === "create" && esStarterSharesEvent(wf, sub.event);
  const out: string[] = [
    `@${IN_CHILD}`,
    `async def ${fn}(`,
    `    session: AsyncSession, events: "InProcessDispatcher", ${param}: ${sub.event}`,
    ") -> None:",
    ...bindSystemPrincipal(statements, ctx, sendsNeedUser(statements, records)),
    ...(consumerKey !== undefined ? pyClaimLines(consumerKey) : []),
    ...(steps ? localSendImports([steps], records, "    ") : []),
    ...(steps?.hasUndo ? [undoListDecl("    ")] : []),
  ];
  const bodyStart = out.length;
  out.push(`    __key = str(${keyExpr})`);
  // `__events` is needed by an `on` reactor's empty-stream check (always), a
  // guarded starter's stream-exists check (always), and the fold (only when the
  // body reads state) — skip the load otherwise.
  if (sub.trigger === "on" || guardStreamExists || usesState) {
    out.push(`    __events = await ${fns.load}(session, __key)`);
  }
  if (sub.trigger === "on") {
    // A continuation needs a started saga (non-empty stream); else drop + log.
    out.push("    if not __events:");
    out.push(
      `        ${PY.log}("warn", "event_unrouted", workflow=${JSON.stringify(wf.name)}, event_type=${JSON.stringify(sub.event)}, key=__key)`,
    );
    out.push("        return");
  } else if (guardStreamExists) {
    // Inverse of the `on` guard: a non-empty stream means the paired `on`
    // reactor already handles this event — the starter must not re-append.
    out.push("    if __events:");
    out.push(
      `        ${PY.log}("warn", "event_unrouted", workflow=${JSON.stringify(wf.name)}, event_type=${JSON.stringify(sub.event)}, key=__key)`,
    );
    out.push("        return");
  }
  if (usesState) out.push(`    state = ${fns.fold}(__key, __events)`);
  for (const r of reposIn(statements, saves)) {
    out.push(
      `    ${DOMAIN_NAMES.python.binding(r.repoName)} = ${repoClass(r.aggName)}(session, events)`,
    );
  }
  const hasEmit = workflowEmits(statements).length > 0;
  if (hasEmit) out.push("    workflow_events: list[DomainEvent] = []");
  out.push(...bodyLines);
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) =>
      ls.map((l) => (steps?.hasUndo ? `    ${l}` : l)).join("\n"),
    );
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, construct),
      });
    }
  }
  for (const save of saves) out.push(...saveLines(save, "    "));
  // Every emit in an ES workflow has an applier (A1 discipline), so the
  // emitted events ARE the workflow's own stream — append them gap-free.
  if (hasEmit) out.push(`    await ${fns.append}(session, __key, workflow_events)`);
  out.push("    await session.flush()");
  if (hasEmit) {
    out.push("    for ev in workflow_events:");
    out.push(
      hasOutbox
        ? "        await _dispatch_chained(events, ev)"
        : "        await events.dispatch(ev)",
    );
  }
  if (steps?.hasUndo) undoFrame(out, bodyStart, wf.name);
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Durable-channel outbox tier (`retention: log | work`).
// ---------------------------------------------------------------------------

/** The `OutboxDispatcher` wrapper + payload (de)serialisers + the polling
 *  relay.  `make_dispatcher` returns the wrapper, so durable events drained
 *  from an aggregate land in `_outbox` inside the request
 *  transaction; the relay redelivers them through the in-process
 *  dispatcher at-least-once, ordered by `occurred_at`, dead-lettering (`dead_at`)
 *  after `max_attempts`.
 *
 *  `durableBroker` (design §5): drained rows whose channel
 *  is broker-bound publish via `publish_event_from_relay` (envelope id =
 *  row id) instead of redelivering locally.  `pureProducer` drops the
 *  handler-side pieces (`_current_event_id`, `_dispatch_chained`, the local
 *  redelivery) — the workflow-less producer shape wraps the Noop.
 *  `hasRealtime` (channels.md Part I): the relay redelivers through the same
 *  realtime-teed in-process dispatcher as the request path (mirrors Hono),
 *  so durable broadcast events reach the SSE wire when redelivered. */
/** A drained row's failure arm, shared by both relay shapes: bump `attempts`;
 *  once they reach `max_attempts` stamp `dead_at` (the row leaves the poll)
 *  and log `event_dead_lettered` once, with the row id an operator replays
 *  it by. */
const OUTBOX_FAIL_BLOCK: readonly string[] = [
  "                row.attempts = row.attempts + 1",
  "                if row.attempts >= max_attempts:",
  `                    row.dead_at = ${PY.datetime}.now(${PY.UTC})`,
  `                    ${PY.log}("warn", "event_dead_lettered", id=event_id, type=event_type, attempts=row.attempts, error=str(exc))`,
];

/** The retention purge, shared by both relay shapes: the window read from the
 *  environment (a missing, non-numeric or non-positive value falls back to
 *  the default) and one bounded-batch DELETE of the dispatched rows older
 *  than it.  Dead rows are never dispatched, so they are never purged. */
/** The delivery-id carrier of a module with no outbox tier: the broker
 *  consumer sets `_current_event_id` for the dispatch it runs and the claiming
 *  handlers read it. */
function deliveryIdBlock(): string {
  return lines(
    `_current_event_id: ${CONTEXT_VAR}[str | None] = ${CONTEXT_VAR}("outbox_event_id", default=None)`,
    "",
    "",
    "async def _dispatch_chained(events: InProcessDispatcher, event: DomainEvent) -> None:",
    `    """Re-emit a handler's own event with the delivery id cleared: a fresh`,
    "    emit is never a redelivery, so chained handlers must not claim it",
    "    under the delivered event's id.",
    `    """`,
    "    token = _current_event_id.set(None)",
    "    try:",
    "        await events.dispatch(event)",
    "    finally:",
    "        _current_event_id.reset(token)",
  );
}

/** The consumer inbox's retention purge, started by the lifespan wherever a
 *  consumer claims: `purge_inbox` deletes claims older than the outbox
 *  retention window, once at start and then every purge interval. */
function inboxPurgeBlock(): string {
  return lines(
    "def _inbox_retention_days() -> int:",
    "    try:",
    `        days = int(${OS}.environ.get("${OUTBOX_RETENTION_ENV}", ""))`,
    "    except ValueError:",
    `        return ${OUTBOX_RETENTION_DEFAULT_DAYS}`,
    `    return days if days > 0 else ${OUTBOX_RETENTION_DEFAULT_DAYS}`,
    "",
    "",
    "async def purge_inbox() -> None:",
    `    cutoff = ${PY.datetime}.now(${PY.UTC}) - ${PY.timedelta}(days=_inbox_retention_days())`,
    `    async with AsyncSession(${ENGINE}) as session:`,
    `        await session.execute(${SA_TEXT}(${JSON.stringify(inboxPurgeSql(":cutoff", FROZEN_SYSTEM_TABLES))}), {"cutoff": cutoff})`,
    "        await session.commit()",
    "",
    "",
    "async def _inbox_purge_loop() -> None:",
    "    # A start prunes at once, so a restart never waits a whole interval.",
    "    while True:",
    "        try:",
    "            await purge_inbox()",
    "        except Exception as exc:  # noqa: BLE001 — logged, retried next interval",
    `            ${PY.log}("warn", "outbox_relay_error", error=str(exc))`,
    `        await ${ASYNCIO}.sleep(${OUTBOX_PURGE_INTERVAL_SECONDS})`,
    "",
    "",
    `def start_inbox_purge() -> "${ASYNCIO}.Task[None]":`,
    `    return ${ASYNCIO}.create_task(_inbox_purge_loop())`,
  );
}

function outboxPurgeFns(): readonly string[] {
  return [
    "def _outbox_retention_days() -> int:",
    "    try:",
    `        days = int(${OS}.environ.get("${OUTBOX_RETENTION_ENV}", ""))`,
    "    except ValueError:",
    `        return ${OUTBOX_RETENTION_DEFAULT_DAYS}`,
    `    return days if days > 0 else ${OUTBOX_RETENTION_DEFAULT_DAYS}`,
    "",
    "",
    "async def _purge_outbox() -> None:",
    `    cutoff = ${PY.datetime}.now(${PY.UTC}) - ${PY.timedelta}(days=_outbox_retention_days())`,
    `    expired = ${SELECT}(${OUTBOX_ROW}.id).where(${OUTBOX_ROW}.dispatched_at < cutoff).limit(${OUTBOX_PURGE_BATCH})`,
    `    async with AsyncSession(${ENGINE}) as session:`,
    `        await session.execute(${DELETE}(${OUTBOX_ROW}).where(${OUTBOX_ROW}.id.in_(expired)))`,
    "        await session.commit()",
    "",
    "",
  ];
}

/** The outbox row's payload expression: the event's wire payload, plus its
 *  EVENT ORIGIN under the reserved key when the deployable carries auth. */
function capturedPayload(carriesOrigin: boolean): string {
  return carriesOrigin
    ? `{**_event_to_payload(event), "${DELIVERY_ENVELOPE.originKey}": ${PY.current_event_origin}()}`
    : "_event_to_payload(event)";
}

/** Wrap a relay delivery (`body`, already indented at `indent`) in the system
 *  principal of the drained row's origin — or leave it bare without auth. */
function inOriginFrame(carriesOrigin: boolean, indent: string, body: string[]): string[] {
  if (!carriesOrigin) return body;
  return [
    `${indent}with ${PY.event_origin_frame}(payload.get("${DELIVERY_ENVELOPE.originKey}")):`,
    ...body.map((l) => `    ${l}`),
  ];
}

function outboxBlock(
  durableEvents: EventIR[],
  opts: {
    durableBroker: boolean;
    pureProducer: boolean;
    hasRealtime?: boolean;
    carriesOrigin?: boolean;
  },
): string {
  const origin = opts.carriesOrigin ?? false;
  if (opts.pureProducer)
    return pureProducerOutboxBlock(durableEvents, opts.hasRealtime ?? false, origin);
  const relayDispatcher = opts.hasRealtime
    ? `${REALTIME}(InProcessDispatcher(session))`
    : "InProcessDispatcher(session)";
  const toArms = durableEvents.flatMap((ev, i) => [
    `    ${i === 0 ? "if" : "elif"} isinstance(event, ${ev.name}):`,
    `        return {${ev.fields.map((f) => `"${f.name}": ${toPayload(`event.${DOMAIN_NAMES.python.prop(f.name)}`, f.type)}`).join(", ")}}`,
  ]);
  const fromArms = durableEvents.flatMap((ev, i) => [
    `    ${i === 0 ? "if" : "elif"} event_type == "${ev.name}":`,
    `        return ${ev.name}(${ev.fields.map((f) => `${DOMAIN_NAMES.python.prop(f.name)}=${fromPayload(f.name, f.type)}`).join(", ")})`,
  ]);
  return lines(
    `_DURABLE_EVENT_TYPES: frozenset[str] = frozenset({${durableEvents.map((e) => `"${e.name}"`).join(", ")}})`,
    "",
    `_current_event_id: ${CONTEXT_VAR}[str | None] = ${CONTEXT_VAR}("outbox_event_id", default=None)`,
    "",
    "",
    "class OutboxDispatcher:",
    `    """Durable tier (docs/channels.md): events on a`,
    `    \`retention: log | work\` channel are recorded in ${RUNTIME_TABLES.outbox} inside`,
    "    the request transaction; the relay delivers them at-least-once.",
    "    Ephemeral events dispatch in-process (at-most-once).",
    `    """`,
    "",
    "    def __init__(self, session: AsyncSession, inner: InProcessDispatcher) -> None:",
    "        self._session = session",
    "        self._inner = inner",
    "",
    "    async def dispatch(self, event: DomainEvent) -> None:",
    "        if event.type in _DURABLE_EVENT_TYPES:",
    `            self._session.add(${OUTBOX_ROW}(type=event.type, payload=${capturedPayload(origin)}))`,
    "            return",
    "        await self._inner.dispatch(event)",
    "",
    "",
    "async def _dispatch_chained(events: InProcessDispatcher, event: DomainEvent) -> None:",
    `    """Re-emit a handler's own event with the redelivery id cleared — a`,
    "    fresh emit is never an outbox redelivery, so chained handlers must",
    "    not dedup it against the relayed event's id.",
    `    """`,
    "    token = _current_event_id.set(None)",
    "    try:",
    "        await events.dispatch(event)",
    "    finally:",
    "        _current_event_id.reset(token)",
    "",
    "",
    "def _event_to_payload(event: DomainEvent) -> dict[str, object]:",
    ...toArms,
    `    raise ValueError(f"unknown durable event: {type(event).__name__}")`,
    "",
    "",
    "def _event_from_payload(event_type: str, payload: dict[str, object]) -> DomainEvent:",
    ...fromArms,
    `    raise ValueError(f"unknown durable event type: {event_type}")`,
    "",
    "",
    "async def _drain_outbox(max_attempts: int, batch_size: int) -> None:",
    "    # The pass claims its batch: one session locks the rows it takes and",
    "    # skips the ones another relay holds, so competing replicas never",
    "    # deliver the same row.  Reactors run on their own sessions.",
    "    halted: Exception | None = None",
    `    async with AsyncSession(${ENGINE}) as claim:`,
    "        rows = (",
    "            await claim.execute(",
    `                ${SELECT}(${OUTBOX_ROW})`,
    `                .where(${OUTBOX_ROW}.dispatched_at.is_(None))`,
    `                .where(${OUTBOX_ROW}.dead_at.is_(None))`,
    `                .order_by(${OUTBOX_ROW}.occurred_at.asc())`,
    "                .limit(batch_size)",
    "                .with_for_update(skip_locked=True)",
    "            )",
    "        ).scalars().all()",
    "        for row in rows:",
    `            event_id, event_type = str(row.id), row.type`,
    `            payload = ${PY.cast}(dict[str, object], row.payload)`,
    "            token = _current_event_id.set(event_id)",
    "            try:",
    ...(opts.durableBroker
      ? [
          "                event = _event_from_payload(event_type, payload)",
          "                # Design §5: a broker-bound durable row publishes on drain (the",
          "                # envelope carries the row id — the consumer-side idempotency",
          "                # key); the rest redeliver through the local dispatcher.",
          ...inOriginFrame(origin, "                ", [
            `                published = await ${PUBLISH_RELAY}(event, event_id)`,
          ]),
          "                if not published:",
          `                    async with AsyncSession(${ENGINE}) as session:`,
          ...inOriginFrame(origin, "                        ", [
            `                        await ${relayDispatcher}.dispatch(event)`,
          ]),
          "                        await session.commit()",
        ]
      : [
          `                async with AsyncSession(${ENGINE}) as session:`,
          ...inOriginFrame(origin, "                    ", [
            `                    await ${relayDispatcher}.dispatch(`,
            "                        _event_from_payload(event_type, payload)",
            "                    )",
          ]),
          "                    await session.commit()",
        ]),
    `                row.dispatched_at = ${PY.datetime}.now(${PY.UTC})`,
    ...(opts.durableBroker ? PY_RELAY_HALT_ON_BROKER_DOWN : []),
    "            except Exception as exc:  # noqa: BLE001 — relay isolates one row's failure",
    ...OUTBOX_FAIL_BLOCK,
    "            finally:",
    "                _current_event_id.reset(token)",
    "        await claim.commit()",
    "    if halted is not None:",
    "        raise halted",
    "",
    "",
    ...outboxPurgeFns(),
    "async def _run_outbox_relay(",
    `    interval: float = ${OUTBOX_RELAY.intervalMs / 1000}, max_attempts: int = ${OUTBOX_RELAY.maxAttempts}, batch_size: int = ${OUTBOX_RELAY.batchSize}`,
    ") -> None:",
    `    """Background relay: drains pending ${RUNTIME_TABLES.outbox} rows in`,
    "    occurred_at order through the in-process dispatcher (at-least-once).",
    `    """`,
    `    loop = ${ASYNCIO}.get_running_loop()`,
    "    last_purge = loop.time()",
    "    failures = 0",
    "    while True:",
    "        try:",
    `            if loop.time() - last_purge >= ${OUTBOX_PURGE_INTERVAL_SECONDS}:`,
    "                last_purge = loop.time()",
    "                await _purge_outbox()",
    "            await _drain_outbox(max_attempts, batch_size)",
    "            failures = 0",
    "        except Exception as exc:  # noqa: BLE001 — keep the relay alive",
    `            ${PY.log}("warn", "outbox_relay_error", error=str(exc))`,
    "            failures += 1",
    "        # A failed pass (database or broker unreachable) backs off, capped;",
    "        # a clean pass resets it.",
    `        await ${ASYNCIO}.sleep(`,
    `            interval if failures == 0 else min(interval * 2 ** min(failures, ${OUTBOX_RELAY.maxBackoffDoublings}), ${OUTBOX_RELAY.maxBackoffMs / 1000})`,
    "        )",
    "",
    "",
    `def start_outbox_relay() -> "${ASYNCIO}.Task[None]":`,
    `    return ${ASYNCIO}.create_task(_run_outbox_relay())`,
  );
}

/** The workflow-less durable-broker producer's outbox tier (M-T4.4 slice
 *  7a — the Hono `forceOutbox` shape): `OutboxDispatcher` wraps the Noop,
 *  the relay publishes drained rows to the broker (design §5) and never
 *  redelivers locally — there are no handlers, so no `_current_event_id`
 *  and no `_dispatch_chained`. */
function pureProducerOutboxBlock(
  durableEvents: EventIR[],
  hasRealtime: boolean,
  carriesOrigin = false,
): string {
  const toArms = durableEvents.flatMap((ev, i) => [
    `    ${i === 0 ? "if" : "elif"} isinstance(event, ${ev.name}):`,
    `        return {${ev.fields.map((f) => `"${f.name}": ${toPayload(`event.${DOMAIN_NAMES.python.prop(f.name)}`, f.type)}`).join(", ")}}`,
  ]);
  const fromArms = durableEvents.flatMap((ev, i) => [
    `    ${i === 0 ? "if" : "elif"} event_type == "${ev.name}":`,
    `        return ${ev.name}(${ev.fields.map((f) => `${DOMAIN_NAMES.python.prop(f.name)}=${fromPayload(f.name, f.type)}`).join(", ")})`,
  ]);
  return lines(
    `_DURABLE_EVENT_TYPES: frozenset[str] = frozenset({${durableEvents.map((e) => `"${e.name}"`).join(", ")}})`,
    "",
    "",
    "class OutboxDispatcher:",
    `    """Durable tier (docs/channels.md): events on a`,
    `    \`retention: log | work\` channel are recorded in ${RUNTIME_TABLES.outbox} inside`,
    "    the request transaction; the relay publishes them at-least-once.",
    "    Everything else passes to the wrapped Noop.",
    `    """`,
    "",
    hasRealtime
      ? // Realtime (broadcast) wraps the Noop, so the inner is the tee chain.
        '    def __init__(self, session: AsyncSession, inner: "RealtimeDispatcher | NoopDomainEventDispatcher") -> None:'
      : "    def __init__(self, session: AsyncSession, inner: NoopDomainEventDispatcher) -> None:",
    "        self._session = session",
    "        self._inner = inner",
    "",
    "    async def dispatch(self, event: DomainEvent) -> None:",
    "        if event.type in _DURABLE_EVENT_TYPES:",
    `            self._session.add(${OUTBOX_ROW}(type=event.type, payload=${capturedPayload(carriesOrigin)}))`,
    "            return",
    "        await self._inner.dispatch(event)",
    "",
    "",
    "def _event_to_payload(event: DomainEvent) -> dict[str, object]:",
    ...toArms,
    `    raise ValueError(f"unknown durable event: {type(event).__name__}")`,
    "",
    "",
    "def _event_from_payload(event_type: str, payload: dict[str, object]) -> DomainEvent:",
    ...fromArms,
    `    raise ValueError(f"unknown durable event type: {event_type}")`,
    "",
    "",
    "async def _drain_outbox(max_attempts: int, batch_size: int) -> None:",
    "    # The pass claims its batch: one session locks the rows it takes and",
    "    # skips the ones another relay holds, so competing replicas never",
    "    # deliver the same row.  Reactors run on their own sessions.",
    "    halted: Exception | None = None",
    `    async with AsyncSession(${ENGINE}) as claim:`,
    "        rows = (",
    "            await claim.execute(",
    `                ${SELECT}(${OUTBOX_ROW})`,
    `                .where(${OUTBOX_ROW}.dispatched_at.is_(None))`,
    `                .where(${OUTBOX_ROW}.dead_at.is_(None))`,
    `                .order_by(${OUTBOX_ROW}.occurred_at.asc())`,
    "                .limit(batch_size)",
    "                .with_for_update(skip_locked=True)",
    "            )",
    "        ).scalars().all()",
    "        for row in rows:",
    `            event_id, event_type = str(row.id), row.type`,
    `            payload = ${PY.cast}(dict[str, object], row.payload)`,
    "            try:",
    "                # Design §5: broker-bound durable rows publish on drain (the",
    "                # envelope carries the row id — the consumer-side idempotency",
    "                # key).  A non-broker durable row has no subscriber in this",
    "                # shape; either way the row completes.",
    ...inOriginFrame(carriesOrigin, "                ", [
      `                await ${PUBLISH_RELAY}(`,
      "                    _event_from_payload(event_type, payload), event_id",
      "                )",
    ]),
    `                row.dispatched_at = ${PY.datetime}.now(${PY.UTC})`,
    ...PY_RELAY_HALT_ON_BROKER_DOWN,
    "            except Exception as exc:  # noqa: BLE001 — relay isolates one row's failure",
    ...OUTBOX_FAIL_BLOCK,
    "        await claim.commit()",
    "    if halted is not None:",
    "        raise halted",
    "",
    "",
    ...outboxPurgeFns(),
    "async def _run_outbox_relay(",
    `    interval: float = ${OUTBOX_RELAY.intervalMs / 1000}, max_attempts: int = ${OUTBOX_RELAY.maxAttempts}, batch_size: int = ${OUTBOX_RELAY.batchSize}`,
    ") -> None:",
    `    """Background relay: drains pending ${RUNTIME_TABLES.outbox} rows in`,
    "    occurred_at order to the broker (at-least-once).",
    `    """`,
    `    loop = ${ASYNCIO}.get_running_loop()`,
    "    last_purge = loop.time()",
    "    failures = 0",
    "    while True:",
    "        try:",
    `            if loop.time() - last_purge >= ${OUTBOX_PURGE_INTERVAL_SECONDS}:`,
    "                last_purge = loop.time()",
    "                await _purge_outbox()",
    "            await _drain_outbox(max_attempts, batch_size)",
    "            failures = 0",
    "        except Exception as exc:  # noqa: BLE001 — keep the relay alive",
    `            ${PY.log}("warn", "outbox_relay_error", error=str(exc))`,
    "            failures += 1",
    "        # A failed pass (database or broker unreachable) backs off, capped;",
    "        # a clean pass resets it.",
    `        await ${ASYNCIO}.sleep(`,
    `            interval if failures == 0 else min(interval * 2 ** min(failures, ${OUTBOX_RELAY.maxBackoffDoublings}), ${OUTBOX_RELAY.maxBackoffMs / 1000})`,
    "        )",
    "",
    "",
    `def start_outbox_relay() -> "${ASYNCIO}.Task[None]":`,
    `    return ${ASYNCIO}.create_task(_run_outbox_relay())`,
  );
}

/** The minimal `app/host/dispatch.py` for a deployable whose ONLY event routing is
 *  the realtime SSE wire — a `delivery: broadcast` channel with no workflow /
 *  projection subscriber.  `make_dispatcher` still exists (so every repository
 *  drains through it), returning the `RealtimeDispatcher` tee around an
 *  empty in-process dispatcher.  Byte-identical shape to the subscribed path's
 *  scaffolding, minus the handlers. */
function buildRealtimeOnlyDispatch(): string {
  return lines(
    `"""In-process event dispatch (channels.md).  Auto-generated."""`,
    "",
    "from sqlalchemy.ext.asyncio import AsyncSession",
    "",
    ...eventImportLines({ domainEvent: true, runtime: ["PostCommitDispatcher"] }),
    `from ${PYM.realtime} import RealtimeDispatcher`,
    "",
    "",
    "class InProcessDispatcher:",
    `    """Routes each emitted event to its subscribed workflow handlers;`,
    "    a handler's own emits re-enter, so choreography chains run.",
    `    """`,
    "",
    "    def __init__(self, session: AsyncSession) -> None:",
    "        self._session = session",
    "",
    "    async def dispatch(self, event: DomainEvent) -> None:",
    "        return None",
    "",
    "",
    "def make_dispatcher(session: AsyncSession) -> PostCommitDispatcher:",
    "    return PostCommitDispatcher(RealtimeDispatcher(InProcessDispatcher(session)))",
    "",
  );
}

/** Domain-event field → its JSON-safe payload value (DSL-keyed, mirrors
 *  the event-sourcing store's `_event_to_data`). */
export function toPayload(expr: string, t: TypeIR, vos: PyVoFields = new Map()): string {
  const inner = t.kind === "optional" ? t.inner : t;
  const converted = toPayloadValue(expr, inner, vos);
  // An optional's conversion runs only on a present value — `None.isoformat()`
  // would raise inside the publish path (eval item 12's encode twin).
  return t.kind === "optional" && converted !== expr
    ? `(None if ${expr} is None else ${converted})`
    : converted;
}

function toPayloadValue(expr: string, t: TypeIR, vos: PyVoFields): string {
  // A datetime crosses as the RS-38 wire instant — the payload is the channel
  // envelope's `data` and the outbox row the relay publishes it from (the
  // `Codec` fact's `envelopeInstantWire`).
  if (t.kind === "primitive" && t.name === "datetime") return pyEnvelopeInstant(expr);
  if (t.kind === "primitive" && t.name === "date") return pyCalendarDateWire(expr);
  if (t.kind === "primitive" && t.name === "money") return pyMoneyWire(expr);
  const fields = t.kind === "valueobject" ? vos.get(t.name) : undefined;
  if (t.kind === "valueobject" && fields) {
    // A value object crosses as a DSL-keyed JSON object — the frozen
    // dataclass itself is not JSON-serialisable (`json.dumps` raises).  A
    // self-referential VO stops at its first level.
    const rest = new Map(vos);
    rest.delete(t.name);
    return `{${fields.map((f) => `"${f.name}": ${toPayload(`${expr}.${DOMAIN_NAMES.python.prop(f.name)}`, f.type, rest)}`).join(", ")}}`;
  }
  return expr;
}

/** A value object's declared fields by name — what the codec needs to
 *  encode / rebuild a carried VO. */
export type PyVoFields = ReadonlyMap<string, readonly FieldIR[]>;

/** Python's `WireDecodeTarget` — the leaf half of the shared channel wire
 *  codec (`src/generator/_channels/wire-codec.ts`).
 *
 *  Behaviour is unchanged from the private `fromPayload` this replaces (the
 *  port is byte-identical); what moved out is the `TypeIR.kind` DISPATCH,
 *  which now lives once, is exhaustive, and `never`-checks — so a new IR type
 *  kind can no longer land silently in the `cast(str, ...)` arm. */
const PY_WIRE_DECODE: WireDecodeTarget = {
  lang: "python",
  read: (payload, field) => `${payload}["${field}"]`,
  primitive: {
    int: (e) => markNumeric(numericEncode(PY_NUMERIC, "int", "repo-read", e)),
    long: (e) => markNumeric(numericEncode(PY_NUMERIC, "long", "repo-read", e)),
    decimal: (e) => markNumeric(pyEventSourcedDecimalDecode(e)),
    money: (e) => markNumeric(numericEncode(PY_NUMERIC, "money", "repo-read", e)),
    bool: (e) => `${PY.cast}(bool, ${e})`,
    datetime: (e) => `${PY.datetime}.fromisoformat(${PY.cast}(str, ${e}))`,
    date: (e) => `${PY_CALENDAR_DATE}.fromisoformat(${PY.cast}(str, ${e}))`,
    string: (e) => `${PY.cast}(str, ${e})`,
    guid: (e) => `${PY.cast}(str, ${e})`,
    json: (e) => `${PY.cast}(str, ${e})`,
    File: (e) => `${PY.cast}(str, ${e})`,
    duration: (e) => `${PY.cast}(str, ${e})`,
  },
  id: (e, targetName) => `${pyIdType(targetName)}(${PY.cast}(str, ${e}))`,
  enumValue: (e, name) => `${pyVoOrEnum(name)}(${PY.cast}(str, ${e}))`,
  // An optional field may arrive as JSON `null` or be omitted: `.get` reads
  // an absent key as `None` (a `[...]` subscript raises KeyError), and the
  // guard runs before the leaf — `datetime.fromisoformat(None)` raises
  // TypeError (eval item 12).
  readOptional: (payload, field) => `${payload}.get("${field}")`,
  optional: (e, decoded) => `(None if ${e} is None else ${decoded})`,
  // No `array` leaf: none existed before the port — the gap is named in ONE
  // dispatcher instead of hidden in four `default:` arms.
  passthrough: (e) => `${PY.cast}(str, ${e})`,
  // A value object crosses as a DSL-keyed JSON object and is rebuilt through
  // its dataclass constructor (snake_case keywords) — never handed to the
  // VO-typed field as a string (eval item 11).
  valueObject: {
    view: (e) => `${PY.cast}("dict[str, object]", ${e})`,
    build: (name, fields) =>
      `${pyVoOrEnum(name)}(${fields.map((f) => `${DOMAIN_NAMES.python.prop(f.name)}=${f.decoded}`).join(", ")})`,
  },
};

/** The numeric codec's decode fragments (`Decimal(cast(str, …))`,
 *  `cast(int, …)`, `float(cast("int | float", …))`) spell `Decimal` / `cast`
 *  bare; mark that closed vocabulary so the import is derived from use. */
function markNumeric(fragment: string): string {
  return fragment.replace(/\bDecimal\(/g, `${PY.Decimal}(`).replace(/\bcast\(/g, `${PY.cast}(`);
}

/** Payload value → typed domain-event field (mirror of `toPayload`). */
export function fromPayload(name: string, t: TypeIR, vos?: PyVoFields): string {
  return decodeField(
    "payload",
    { name, type: t, optional: t.kind === "optional" },
    PY_WIRE_DECODE,
    vos,
  );
}
