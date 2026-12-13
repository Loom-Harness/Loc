import { deriveEventSubscriptions } from "../../../ir/enrich/enrichments.js";
import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
import {
  bodyIsolation,
  esStarterSharesEvent,
  type FoldStep,
  foldConsumerKey,
  foldSteps,
  foldsDedupe,
  inboxClaimSql,
  isStatelessWorkflow,
  namesBound,
  reactionBoundary,
  subscriptionHandler,
  workflowConsumerKey,
} from "../../../ir/plan/index.js";
import { FROZEN_SYSTEM_TABLES } from "../../../ir/plan/system-tables.js";
import { sendPrincipal } from "../../../ir/plan/workflow-steps.js";
import type {
  ChannelIR,
  EnrichedBoundedContextIR,
  EventSubscriptionIR,
  ExprIR,
  IsolationLevel,
  ProjectionIR,
  ProjectionOnIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";
import { reactorNeedsPrincipal } from "../../../ir/util/system-principal.js";
import { workflowEmits } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { javaRef } from "../../_imports/java.js";
import { spellMarkers } from "../../_imports/symbol.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { statementSubRegions } from "../../_trace/sourcemap.js";
import { collectUnionFindLets, renderWorkflowStmtChunks } from "../../_workflow/stmt-target.js";
import { javaJsonSqlType } from "../codec-spelling.js";
import { javaLocals, localOf } from "../java-ident.js";
import { javaEventRef } from "../java-symbols.js";
import { authPkg, configPkg, kernelPkg, projectTypesImport } from "../layout.js";
import {
  API_CLIENT_CLASS,
  type JavaRenderContext,
  renderJavaExpr,
  renderJavaType,
} from "../render-expr.js";
import type { OpFragment } from "./entity.js";
import { projectionRowClass } from "./projection-state.js";
import {
  boundLocal,
  domainServiceUnionPkgOf,
  javaIsolation,
  javaPublishDrained,
  javaWorkflowStmtTarget,
  reactorReposUsed,
  repoField,
  withLetLocals,
  workflowBodyDerefNames,
} from "./workflow.js";
import { esEventLogTable, esWorkflowStateClass } from "./workflow-eventsourced.js";
import { workflowStateClass } from "./workflow-state.js";
import {
  type BodySteps,
  bodySteps,
  type JavaStepRendering,
  type SentRecordResolver,
  STEPS_CLASS,
  STEPS_FIELD,
  stepDependencies,
  UNDO_ENTRY,
  UNDO_LIST,
} from "./workflow-steps.js";

const ARRAY_LIST = javaRef("java.util", "ArrayList");
const JDBC_TEMPLATE = javaRef("org.springframework.jdbc.core", "JdbcTemplate");

// ---------------------------------------------------------------------------
// In-process saga dispatcher (Java / Spring) — `<Ctx>Dispatcher`, a
// @Component whose @EventListener methods react to channel-carried domain
// events.  The Java counterpart of python's `dispatch-builder` / hono's
// `createInProcessDispatcher`: each aggregate service publishes drained
// domain events through Spring's ApplicationEventPublisher (service.ts,
// gated on `eventSubscriptions`), so they fan out synchronously, in the
// request transaction, to the subscribed workflow handlers.
//
// Per subscription:
//   - event-triggered `create(e) by …`  → load-or-allocate the saga row
//     (`<Wf>StateRepository.findById(key).orElseGet(_allocate)`),
//   - `on(e) by …` reactor                → route-or-drop (`orElse(null)`,
//     else log `event_unrouted` + return).
// The handler body runs through the shared workflow statement spine (op-calls,
// repo-lets, factory-lets); aggregate saves re-publish their own events and
// workflow-level `emit`s are re-published after the saves — so choreography
// chains re-enter the dispatcher (a starter's `emit` reaches its `on` reactor).
// ---------------------------------------------------------------------------

export interface DispatchCtx {
  basePkg: string;
  /** Dispatcher package (the context's application package). */
  pkg: string;
  /** The package of the context's domain services. */
  domainServicePkg: string;
  entityPkgOf: (aggName: string) => string;
  repoPkgOf: (aggName: string) => string;
  /** Saga-state entity package (infrastructure.persistence). */
  statePkg: string;
  /** Saga-state Spring Data repository package (infrastructure.repositories). */
  stateRepoPkg: string;
  /** The workflows' owning-context Postgres schema — qualifies the ES saga
   *  stream in native SQL so it matches the migration DDL.  Undefined ⇒
   *  unqualified (binding-free system). */
  contextSchema?: string;
  /** Wired-but-foreign broker channels (M-T4.4 backend fan-out): stubs with
   *  their REAL delivery/retention knobs, widening the subscription
   *  derivation so a hosted reactor routes off a channel declared in a
   *  non-hosted context (mirrors the Hono/Python/.NET orchestrators). */
  extraChannels?: ChannelIR[];
  /** Event types carried by a broker-bound channel this deployable wires —
   *  their handlers DROP the local `@EventListener` (design §4 delivery
   *  uniformity: broker-bound events publish and are received through the
   *  subscription; the ChannelConsumerService invokes these methods on
   *  delivery instead of Spring's local fan-out). */
  brokerEvents?: ReadonlySet<string>;
  /** The deployable delivers durably (`channelPlan(...).receivesDurable`):
   *  folds and workflow handlers claim in the consumer inbox. */
  deployableDurable?: boolean;
  /** The system: each consumer-inbox key names its declaring context. */
  sys?: SystemIR;
  /** Durable events on a channel with NO broker (docs/channels.md
   *  standalone tier): their handlers also DROP the local `@EventListener` — a
   *  durable event is recorded in `_outbox` inside the producer's tx and
   *  the LocalOutboxRelay invokes these methods post-commit (crash-safe,
   *  at-least-once), never inline. */
  localDurableEvents?: ReadonlySet<string>;
  /** Resource-client classes by resource name (`ResourceAdapter` emission),
   *  and their package.  A reactor body's resource verb (`mail.send(…)`) is a
   *  STATIC call on its class, exactly as in a command workflow, so the
   *  handlers need only the mapping and the import. */
  resources?: { classes: Map<string, string>; pkg: string };
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver;
}

/** What a reactor's `send` and `step` render against. */
type ReactorStepContext = {
  readonly records: SentRecordResolver;
  /** The system has a user model, so a reaction's sends run as the system
   *  principal (`sendPrincipal`). */
  readonly systemPrincipal: boolean;
};

/** How a reactor body's steps render: its plan and the records it sends. */
function reactorStepRendering(
  wf: WorkflowIR,
  steps: BodySteps | undefined,
  rs: ReactorStepContext | undefined,
): JavaStepRendering | undefined {
  return (
    steps && { workflow: wf.name, plan: steps.plan, records: rs?.records ?? (() => undefined) }
  );
}

/** Whether a reaction's sends run as the system principal. */
function sendsAsSystem(
  steps: readonly (BodySteps | undefined)[],
  rs: ReactorStepContext | undefined,
) {
  return (
    !!rs?.systemPrincipal && sendPrincipal({ reaction: true }) === "system" && steps.some((x) => x)
  );
}

/** A reactor body inside the dispatch frame: the principal its sends run as,
 *  and the undo list a failure after a committed step runs newest first. */
function reactorFrame(
  body: readonly string[],
  workflow: string,
  steps: readonly (BodySteps | undefined)[],
  rs: ReactorStepContext | undefined,
): string[] {
  const hasUndo = steps.some((x) => x?.hasUndo);
  const asSystem = sendsAsSystem(steps, rs);
  if (!hasUndo && !asSystem) return [...body];
  return [
    ...(hasUndo ? [`            var ${UNDO_LIST} = new ${ARRAY_LIST}<${UNDO_ENTRY}>();`] : []),
    ...(asSystem
      ? [
          `            var __caller = CurrentUserAccessor.currentOrNull();`,
          `            CurrentUserAccessor.actAs(currentUser);`,
        ]
      : []),
    `            try {`,
    ...body.map((l) => (l === "" ? l : `    ${l}`)),
    ...(hasUndo
      ? [
          `            } catch (RuntimeException __uf) {`,
          `                ${STEPS_FIELD}.runUndos(${JSON.stringify(workflow)}, ${UNDO_LIST});`,
          `                throw __uf;`,
        ]
      : []),
    ...(asSystem
      ? [`            } finally {`, `                CurrentUserAccessor.actAs(__caller);`]
      : []),
    `            }`,
  ];
}

interface ResolvedHandler {
  correlation?: ExprIR;
  statements: WorkflowStmtIR[];
  saves: { name: string; aggName: string; repoName: string }[];
}

/** The saga-state repository field name (`orderFulfillmentStateRepository`). */
function stateRepoField(wf: WorkflowIR): string {
  return `${DOMAIN_NAMES.java.stem(wf.name)}StateRepository`;
}

/** Names an `@EventListener` reactor METHOD spells itself: the routing key, the
 *  loaded saga row, the idempotency marker, the emit sink, the injected
 *  publisher, and — for an event-sourced saga — the JdbcTemplate stream load /
 *  fold / append temporaries. */
const REACTOR_METHOD_NAMES: readonly string[] = [
  "__key",
  "state",
  "__eventId",
  "__events",
  "events",
  "OutboxDelivery",
  "ArrayList",
  "DomainEvent",
];
const ES_REACTOR_METHOD_NAMES: readonly string[] = [
  "jdbc",
  "__sid",
  "__rows",
  "__loaded",
  "__r",
  "__max",
  "__v",
  "Integer",
  "String",
];

/** The reserved set for a saga reactor method rendering `bodies` — the fixed
 *  names above plus every bean field / class name the bodies dereference and
 *  the saga-state repository / fold class.  The event param is the one
 *  `.ddd`-named local such a method binds (as its own parameter), so it is
 *  renamed off this set by `javaLocals`. */
function reactorReserved(
  wf: WorkflowIR,
  bodies: readonly ResolvedHandler[],
  ctx: EnrichedBoundedContextIR,
): Set<string> {
  return new Set([
    ...REACTOR_METHOD_NAMES,
    ...(wf.eventSourced ? [...ES_REACTOR_METHOD_NAMES, esWorkflowStateClass(wf)] : []),
    stateRepoField(wf),
    workflowStateClass(wf),
    ...workflowBodyDerefNames(
      bodies.map((b) => b.statements),
      bodies.flatMap((b) => b.saves),
      ctx,
    ),
  ]);
}

/** The Java local for a reactor's event param under `reserved` (identity unless
 *  it collides). */
function eventParamLocal(param: string, reserved: ReadonlySet<string>): string {
  return localOf(javaLocals([param], reserved), param);
}

/** A render context whose `param` refs to the event binding read `local`. */
function withEventParam(base: JavaRenderContext, param: string, local: string): JavaRenderContext {
  return { ...base, paramExpr: (n) => (n === param ? local : undefined) };
}

/** The projection read-model row repository field name (`orderBookRowRepository`). */
function projRepoField(proj: ProjectionIR): string {
  return `${DOMAIN_NAMES.java.stem(proj.name)}RowRepository`;
}

/** One pure projection fold (projection.md): loads-or-allocates the read-model
 *  row for the event's key (every event allocates — a projection has no
 *  route-or-drop split), applies the fold plan's steps in order, and saves.
 *  The key is the immutable `@EmbeddedId`, seeded by `_allocate`.  The method
 *  carries no `@EventListener`: the dispatcher's `ReactorListener` runs it
 *  after the command commits, in its own transaction. */
/** The consumer-inbox claim at the top of a handler method: the dispatcher
 *  is `@Transactional`, so the claim through its `JdbcTemplate` commits with
 *  the method's writes, and a delivery already claimed — redelivered, here or
 *  on another replica — returns at once. */
function javaClaimLines(consumerKey: string): string[] {
  return [
    `        var __eventId = OutboxDelivery.currentEventId();`,
    `        if (__eventId != null && jdbc.update(${JSON.stringify(inboxClaimSql("?", "?", false, FROZEN_SYSTEM_TABLES))}, ${JSON.stringify(consumerKey)}, __eventId) == 0) return;`,
  ];
}

function renderProjectionFold(
  proj: ProjectionIR,
  on: ProjectionOnIR,
  sub: EventSubscriptionIR,
  basePkg: string,
  /** The fold's consumer-inbox key when it claims durably delivered events;
   *  absent, it claims nothing. */
  consumerKey?: string,
): string[] {
  const corr = proj.correlationField as string;
  const cls = projectionRowClass(proj);
  const repo = projRepoField(proj);
  const steps = foldSteps(proj, on);
  // The event param is the method's own parameter — moved off `__key` /
  // `state` / the row repository it shares the method with.
  const foldNames = ["__key", "state", "__eventId", "jdbc", repo, cls];
  const param = eventParamLocal(sub.param, new Set(foldNames));
  // this-prop refs resolve through the row's record-style accessors
  // (`state.status()`); writes go through the JavaBean setter (spelled below).
  // A fold `let` is a local of the same method — moved off those names and the
  // event param (`let boardRowRepository = …` would shadow the row repository
  // the closing save dereferences).
  const renderCtx = withLetLocals(
    withEventParam({ thisName: "state", accessorProps: true }, sub.param, param),
    steps.flatMap((st) => (st.kind === "let" ? [st.name] : [])),
    new Set([...foldNames, param]),
  );
  // Routing key: the `by <expr>` value, else the event field name-matching the
  // correlation field (omitted-`by` rule) — an id-typed accessor, so `findById`
  // gets the `<Corr>Id` it expects.
  const keyExpr = on.correlation
    ? renderJavaExpr(on.correlation, renderCtx)
    : `${param}.${DOMAIN_NAMES.java.prop(corr)}()`;

  // A tenant-scoped fold (`fold-tenancy.ts`) reads the event's tenant from its
  // metadata — the dispatching frame's event origin — keys the row by it and
  // stamps it on allocation.  An event with no tenant has no tenant's row.
  const tenancy = foldTenancyFor(proj);
  // A durably delivered event folds once: the consumer-inbox claim commits
  // with the row save, in the method's transaction.
  const claim = consumerKey !== undefined ? javaClaimLines(consumerKey) : [];
  const body: string[] = tenancy
    ? [
        `        var __origin = ${authPkg(basePkg)}.User.currentEventOrigin();`,
        `        if (__origin == null || __origin.tenant() == null) return;`,
        `        var __tenant = __origin.tenant();`,
        ...claim,
        `        var __key = ${keyExpr};`,
        `        var state = ${repo}.findByTenantAndKey(__tenant, __key).orElseGet(() -> ${cls}._allocate(__tenant, __key));`,
      ]
    : [
        ...claim,
        `        var __key = ${keyExpr};`,
        `        var state = ${repo}.findById(__key).orElseGet(() -> ${cls}._allocate(__key));`,
      ];
  for (const step of steps) body.push(...renderProjectionFoldStep(step, proj, renderCtx));
  body.push(`        ${repo}.save(state);`);
  return [
    ...(consumerKey !== undefined
      ? [`    @org.springframework.transaction.annotation.Transactional`]
      : []),
    `    @EventListener`,
    `    public void on${DOMAIN_NAMES.java.type(proj.name)}On${DOMAIN_NAMES.java.type(sub.event)}(${javaEventRef(sub.event)} ${param}) {`,
    ...body,
    `    }`,
    ``,
  ];
}

/** Java's own primitive spellings — a field rendered as one of these can never
 *  be null, so a `+=` on it needs (and tolerates) no null guard, while `== null`
 *  on it is a compile error (`incomparable types: int and <null>`). */
const JAVA_PRIMITIVES = new Set(["int", "long", "double", "float", "short", "byte", "boolean"]);

/** Render one fold-plan step against the read-model `state` row. */
function renderProjectionFoldStep(
  step: FoldStep,
  proj: ProjectionIR,
  renderCtx: Parameters<typeof renderJavaExpr>[1],
): string[] {
  const expr = (e: ExprIR): string => renderJavaExpr(e, renderCtx);
  switch (step.kind) {
    case "set":
      return [`        state.set${DOMAIN_NAMES.java.type(step.field)}(${expr(step.value)});`];
    case "let":
      // `let`-names may collide with a Java keyword; escape consistently with
      // the matching `refKind: "let"` use sites in `render-expr.ts`.
      return [
        `        var ${renderCtx?.letExpr?.(step.name) ?? DOMAIN_NAMES.java.binding(step.name)} = ${expr(step.expr)};`,
      ];
    case "accumulate":
      return [
        `        state.set${DOMAIN_NAMES.java.type(step.field)}(${accumulateJava(proj, step.field, step.op, expr(step.value))});`,
      ];
    case "append":
      // Every non-key read-model column is NULLABLE (`_allocate` is an empty
      // seed), so the list is materialised before the append — otherwise the
      // first event for a key NPEs.
      return [
        `        if (state.${DOMAIN_NAMES.java.prop(step.field)}() == null) state.set${DOMAIN_NAMES.java.type(step.field)}(new java.util.ArrayList<>());`,
        `        state.${DOMAIN_NAMES.java.prop(step.field)}().add(${expr(step.value)});`,
      ];
    case "remove-all":
      return [
        `        if (state.${DOMAIN_NAMES.java.prop(step.field)}() != null) state.${DOMAIN_NAMES.java.prop(step.field)}().removeIf(__x -> java.util.Objects.equals(__x, ${expr(step.value)}));`,
      ];
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}

/** `state.<field> <op>= <value>` over a read-model column, in that column's own
 *  Java representation: `BigDecimal` has no `+`, and a REFERENCE-typed column is
 *  nullable while a primitive one cannot be. */
function accumulateJava(proj: ProjectionIR, field: string, op: "+" | "-", value: string): string {
  const t = proj.stateFields.find((f) => f.name === field)?.type;
  // Compared as SPELLED text: the type renderer writes import markers (M-T9.86).
  const spelling = t ? spellMarkers(renderJavaType(t)) : "int";
  const cur = `state.${field}()`;
  if (spelling === "BigDecimal") {
    const verb = op === "+" ? "add" : "subtract";
    return `(${cur} == null ? java.math.BigDecimal.ZERO : ${cur}).${verb}(${value})`;
  }
  if (JAVA_PRIMITIVES.has(spelling)) return `${cur} ${op} ${value}`;
  return `(${cur} == null ? 0 : ${cur}) ${op} ${value}`;
}

/** The handler body + correlation for one subscription (mirrors python's
 *  `resolveHandlerBody`): an `on` reactor or an event-triggered `create`. */
function resolveHandler(wf: WorkflowIR, sub: EventSubscriptionIR): ResolvedHandler | null {
  return subscriptionHandler(wf, sub) ?? null;
}

/** Deterministic @EventListener method name — `on<Wf>Start<Event>` for an
 *  event-triggered create, `on<Wf>On<Event>` for an `on` reactor. */
function handlerName(sub: EventSubscriptionIR): string {
  const mid = sub.trigger === "create" ? "Start" : "On";
  return `on${DOMAIN_NAMES.java.type(sub.workflow)}${mid}${DOMAIN_NAMES.java.type(sub.event)}`;
}

/** Factory-let aggregate names in a statement list (need `<Agg>` imported for
 *  `<Agg>.create(...)`). */
function factoryAggsIn(statements: WorkflowStmtIR[]): string[] {
  const out: string[] = [];
  const visit = (ss: WorkflowStmtIR[]): void => {
    for (const s of ss) {
      if (s.kind === "factory-let") out.push(s.aggName);
      if (s.kind === "for-each") visit(s.body);
    }
  };
  visit(statements);
  return out;
}

export function renderJavaDispatcher(
  ctx: EnrichedBoundedContextIR,
  dctx: DispatchCtx,
  /** Source-map — `<Ctx>Dispatcher.java` pools every reactor /
   *  event-create handler, so it never gets a whole-file region — only these
   *  fragment-only statement regions (mirrors `renderJavaWorkflows`'
   *  `opFragments` at).  Allocated by the caller ONLY when a
   *  recorder is present, so a no-`--sourcemap` run pays no per-statement
   *  bookkeeping cost. */
  opFragments?: OpFragment[],
): { name: string; content: string; handlers: { method: string; event: string }[] } | null {
  // A reactor body that matches over a domain-service or operation result
  // names the union's carrier records, which live beside the services or the
  // aggregate.
  const unionPkgOf = domainServiceUnionPkgOf(ctx, dctx.domainServicePkg, dctx.entityPkgOf);
  // Re-derive over the (possibly merged) context WITH projections — the
  // enricher-stored `ctx.eventSubscriptions` omits projection folds (it derives
  // without them), so a projection-only context would otherwise get no
  // dispatcher.  Mirrors python's `dispatchSubscriptionsOf`.
  const subs = deriveEventSubscriptions(
    [...ctx.channels, ...(dctx.extraChannels ?? [])],
    ctx.workflows,
    ctx.projections,
  );
  if (subs.length === 0) return null;

  const className = `${ctx.name}Dispatcher`;
  const imports = new Set<string>();
  const wfByName = new Map(ctx.workflows.map((w) => [w.name, w] as const));
  const projByName = new Map(ctx.projections.map((p) => [p.name, p] as const));
  // Projections whose fold this dispatcher wires — each injects a read-model row
  // Spring Data repo (deduped, declaration order).
  const touchedProjections: ProjectionIR[] = [];
  // Folds claim each durably delivered event in the consumer inbox (`foldsDedupe`).
  const dedupe = foldsDedupe(ctx, dctx.deployableDurable === true);
  // A workflow handler's consumer-inbox key when it claims durably delivered
  // events (`reactionBoundary`).
  const keyFor = (wf: WorkflowIR, sub: EventSubscriptionIR): string | undefined =>
    reactionBoundary(wf, dctx.deployableDurable === true).claimsInbox
      ? workflowConsumerKey(dctx.sys, ctx, sub, subs)
      : undefined;

  // Event-sourced saga double-append (S5b): when an event-sourced workflow has
  // BOTH an `on` reactor and an event-`create` starter for the SAME event,
  // Spring fans the two @EventListener methods out in unspecified order — a
  // start-first-on-a-new-stream ordering double-appends.  Merge them into ONE
  // ordered @EventListener that reads the stream once and branches
  // (empty → create-logic, non-empty → on-logic), so exactly one appends
  // regardless of fan-out order.  Non-ES workflows and events without both an
  // `on` and a `create` stay two independent handlers (byte-identical).

  const methods: string[] = [];
  const reactorSteps: ReactorStepContext | undefined = dctx.sentRecord && {
    records: dctx.sentRecord,
    systemPrincipal: dctx.sys?.user !== undefined,
  };
  // The step plans of the reactor bodies that send or step.
  const stepPlans: BodySteps[] = [];
  const planOf = (wf: WorkflowIR, statements: readonly WorkflowStmtIR[]): void => {
    const plan = bodySteps(wf, statements, false);
    if (plan) stepPlans.push(plan);
  };
  // Handler index (method name × event type) returned to the orchestrator —
  // the ChannelConsumerService dispatches received broker envelopes through
  // exactly these methods, so the naming rules live here, not re-derived in
  // the channels emitter.  A broker-routed handler loses its @EventListener
  // line (design §4 — see DispatchCtx.brokerEvents).
  const handlers: { method: string; event: string }[] = [];
  const relayDelivered = (event: string): boolean =>
    !!dctx.brokerEvents?.has(event) || !!dctx.localDurableEvents?.has(event);
  // Workflow reactors / event-creates that the LOCAL application event reaches
  // (not relay- or broker-delivered).  They lose their own @EventListener and
  // are driven instead by the nested `ReactorListener` (H-28, workflow.md
  // § "Reactor failures"): after the command's commit, each in its own
  // transaction, a failure logged `reactor_failed` rather than propagated.
  // The methods themselves still throw — the broker consumer and outbox relay
  // call them directly and retry / redeliver on the throw.
  const afterCommit: { method: string; event: string; level?: IsolationLevel }[] = [];
  // A tenant-scoped fold reads the event's origin, so the after-commit
  // listener must replay it in the origin the event was raised in.
  let foldReadsOrigin = false;
  const pushHandler = (
    method: string,
    event: string,
    ls: string[],
    reactor = false,
    wf?: WorkflowIR,
  ): void => {
    handlers.push({ method, event });
    const local = !relayDelivered(event);
    if (reactor && local) {
      // A `transactional(<level>)` workflow's reaction runs at that level;
      // undefined is the connection default.
      const level = wf && bodyIsolation({ kind: "reaction", wf }, ctx, dctx.sys).level;
      afterCommit.push(level ? { method, event, level } : { method, event });
    }
    methods.push(...(!local || reactor ? ls.filter((l) => l !== "    @EventListener") : ls));
  };
  for (const sub of subs) {
    // Projection fold (projection.md): a pure read-model upsert, not a saga.
    // Load-or-allocate the row keyed by the correlation column, apply the fold
    // plan, save.  No emit, no aggregate saves, no child frame (enforced pure
    // by `loom.projection-fold-impure`).  A locally delivered fold runs after
    // the command commits, in its own transaction, like a reactor: a failing
    // fold leaves the command committed and the row as it was.
    if (sub.projection) {
      const proj = projByName.get(sub.projection);
      if (!proj) continue;
      const on = proj.handlers.find((h) => h.event === sub.event && h.param === sub.param);
      if (!on) continue;
      pushHandler(
        `on${DOMAIN_NAMES.java.type(proj.name)}On${DOMAIN_NAMES.java.type(sub.event)}`,
        sub.event,
        renderProjectionFold(
          proj,
          on,
          sub,
          dctx.basePkg,
          dedupe ? foldConsumerKey(dctx.sys, ctx, proj.name, on.event) : undefined,
        ),
        true,
      );
      if (foldTenancyFor(proj) && !relayDelivered(sub.event)) foldReadsOrigin = true;
      if (!touchedProjections.some((p) => p.name === proj.name)) touchedProjections.push(proj);
      continue;
    }
    const wf = wfByName.get(sub.workflow);
    if (!wf || !(wf.correlationField || isStatelessWorkflow(wf))) continue;
    if (esStarterSharesEvent(wf, sub.event)) {
      // Render the merged handler once, on the `create` sub; drop the `on` sub
      // (its logic is the else-branch).
      if (sub.trigger !== "create") continue;
      const createResolved = resolveHandler(wf, sub);
      const onSub = subs.find(
        (s) => s.workflow === sub.workflow && s.event === sub.event && s.trigger === "on",
      );
      const onResolved = onSub ? resolveHandler(wf, onSub) : null;
      if (!createResolved || !onSub || !onResolved) continue;
      planOf(wf, createResolved.statements);
      planOf(wf, onResolved.statements);
      const construct = `${ctx.name}.${wf.name}`;
      pushHandler(
        `on${DOMAIN_NAMES.java.type(wf.name)}${DOMAIN_NAMES.java.type(sub.event)}`,
        sub.event,
        renderEsMergedHandler(
          ctx,
          wf,
          sub,
          createResolved,
          onSub,
          onResolved,
          dctx.contextSchema,
          construct,
          opFragments,
          dctx.resources?.classes,
          unionPkgOf,
          authPkg(dctx.basePkg),
          keyFor(wf, sub),
          reactorSteps,
        ),
        true,
        wf,
      );
      continue;
    }
    const resolved = resolveHandler(wf, sub);
    if (!resolved) continue;
    planOf(wf, resolved.statements);
    const construct = `${ctx.name}.${wf.name}`;
    pushHandler(
      handlerName(sub),
      sub.event,
      wf.eventSourced
        ? renderEsHandler(
            ctx,
            wf,
            sub,
            resolved,
            construct,
            dctx.contextSchema,
            opFragments,
            dctx.resources?.classes,
            unionPkgOf,
            authPkg(dctx.basePkg),
            keyFor(wf, sub),
            reactorSteps,
          )
        : renderHandler(
            ctx,
            wf,
            sub,
            resolved,
            construct,
            opFragments,
            dctx.resources?.classes,
            unionPkgOf,
            authPkg(dctx.basePkg),
            keyFor(wf, sub),
            reactorSteps,
          ),
      true,
      wf,
    );
  }
  if (methods.length === 0) return null;
  // Injected collaborators: every aggregate repo the handler bodies touch +
  // one saga-state repo per subscribed correlation workflow.
  const subscribedWfs = [
    ...new Set(subs.map((s) => s.workflow).filter((n) => wfByName.get(n)?.correlationField)),
  ]
    .map((n) => wfByName.get(n)!)
    .sort((a, b) => a.name.localeCompare(b.name));
  // The workflows whose handlers this class renders: the correlated ones plus
  // the stateless reactions (which inject no state repo, only what the body uses).
  const reactingWfs = [
    ...new Set(
      subs
        .map((s) => s.workflow)
        .filter((n) => {
          const w = wfByName.get(n);
          return !!w && (!!w.correlationField || isStatelessWorkflow(w));
        }),
    ),
  ]
    .map((n) => wfByName.get(n)!)
    .sort((a, b) => a.name.localeCompare(b.name));
  // State-based sagas inject a Spring Data state repo; event-sourced workflows
  // fold their `<wf>_events` stream over a shared JdbcTemplate instead.
  const stateWfs = subscribedWfs.filter((wf) => !wf.eventSourced);
  const esPresent = subscribedWfs.some((wf) => wf.eventSourced);
  // The consumer-inbox claim runs over the same JdbcTemplate.
  const jdbcPresent =
    esPresent ||
    (dedupe && touchedProjections.length > 0) ||
    reactingWfs.some(
      (wf) => !wf.eventSourced && reactionBoundary(wf, dctx.deployableDurable === true).claimsInbox,
    );
  // The bodies THIS class renders are the reactor / event-create ones, so size
  // the injected repository set from those — not from `reposUsed`, which reads
  // `wf.statements` (the primary-create facade) and is empty for a reactor-only
  // workflow.  That mismatch is what emitted `notesRepository.save(n)` and
  // `followsRepository.runFindAllBy…(…)` against fields the class never
  // declared (`javac: cannot find symbol`).
  const repoAggs = [...new Set(reactingWfs.flatMap((wf) => reactorReposUsed(wf, ctx)))].sort();
  const factoryAggs = [
    ...new Set(
      reactingWfs.flatMap((wf) =>
        [
          ...(wf.creates ?? []).flatMap((c) => c.statements),
          ...(wf.subscriptions ?? []).flatMap((o) => o.statements),
        ].flatMap((s) => factoryAggsIn([s])),
      ),
    ),
  ].sort();

  const stepDeps = stepDependencies(stepPlans, dctx.sentRecord ?? (() => undefined));
  const fields = [
    `    private final ApplicationEventPublisher events;`,
    ...stepDeps.map((d) => `    private final ${d.type} ${d.field};`),
    ...repoAggs.map((a) => `    private final ${a}Repository ${repoField(a)};`),
    ...(jdbcPresent ? [`    private final ${JDBC_TEMPLATE} jdbc;`] : []),
    ...stateWfs.map(
      (wf) => `    private final ${workflowStateClass(wf)}Repository ${stateRepoField(wf)};`,
    ),
    ...touchedProjections.map(
      (p) => `    private final ${projectionRowClass(p)}Repository ${projRepoField(p)};`,
    ),
  ];
  const ctorParams = [
    "ApplicationEventPublisher events",
    ...stepDeps.map((d) => `${d.type} ${d.field}`),
    ...repoAggs.map((a) => `${a}Repository ${repoField(a)}`),
    ...(jdbcPresent ? [`${JDBC_TEMPLATE} jdbc`] : []),
    ...stateWfs.map((wf) => `${workflowStateClass(wf)}Repository ${stateRepoField(wf)}`),
    ...touchedProjections.map((p) => `${projectionRowClass(p)}Repository ${projRepoField(p)}`),
  ].join(", ");
  const ctorAssigns = [
    "        this.events = events;",
    ...stepDeps.map((d) => `        this.${d.field} = ${d.field};`),
    ...repoAggs.map((a) => `        this.${repoField(a)} = ${repoField(a)};`),
    ...(jdbcPresent ? ["        this.jdbc = jdbc;"] : []),
    ...stateWfs.map((wf) => `        this.${stateRepoField(wf)} = ${stateRepoField(wf)};`),
    ...touchedProjections.map((p) => `        this.${projRepoField(p)} = ${projRepoField(p)};`),
  ];

  // Cross-package imports (entities for factory-lets, repos, saga entities +
  // repos).  Domain ids/enums/vos/events ride wildcards.
  const importLines = [
    ...repoAggs.flatMap((a) => {
      const ep = dctx.entityPkgOf(a);
      const rp = dctx.repoPkgOf(a);
      return [
        ep !== dctx.pkg ? `import ${ep}.${a};` : null,
        rp !== dctx.pkg ? `import ${rp}.${a}Repository;` : null,
      ].filter((l): l is string => l !== null);
    }),
    ...factoryAggs
      .map((a) => dctx.entityPkgOf(a))
      .flatMap((ep, i) => (ep !== dctx.pkg ? [`import ${ep}.${factoryAggs[i]};`] : [])),
    // State-based sagas import their JPA state entity + Spring Data repo; an
    // event-sourced workflow's fold class lives in this same package (no import).
    ...stateWfs.flatMap((wf) => [
      `import ${dctx.statePkg}.${workflowStateClass(wf)};`,
      `import ${dctx.stateRepoPkg}.${workflowStateClass(wf)}Repository;`,
    ]),
    // Projection folds import their read-model row entity + Spring Data repo
    // (same packages as the saga state — infra-persistence / spring-data-repository).
    ...touchedProjections.flatMap((p) => [
      `import ${dctx.statePkg}.${projectionRowClass(p)};`,
      `import ${dctx.stateRepoPkg}.${projectionRowClass(p)}Repository;`,
    ]),
  ];
  // Dedup (an aggregate can be both a repo target and a factory target).
  const uniqueImports = [...new Set(importLines)].sort();

  // Workflow reactors open a per-dispatch child frame via RequestContext
  // .openChild(); a projection-only dispatcher (pure folds) never does, so gate
  // the import on actual use to keep a folds-only file free of a dead import.
  if (methods.some((m) => m.includes("RequestContext.openChild"))) {
    imports.add(`${configPkg(dctx.basePkg)}.RequestContext`);
  }
  // A reactor that reads the principal binds the system principal (ruling D1).
  if (methods.some((m) => m.includes("User.systemPrincipal("))) {
    imports.add(`${authPkg(dctx.basePkg)}.CurrentUserAccessor`);
    imports.add(`${authPkg(dctx.basePkg)}.User`);
  }
  // Handler bodies can guard with `precondition` / `requires` / `notFound`, which throw the
  // domain.common exceptions — import them when a body uses one (the stmt target
  // emits the `throw` but leaves the import to the host).
  if (methods.some((m) => m.includes("DomainException"))) {
    imports.add(`${kernelPkg(dctx.basePkg)}.DomainException`);
  }
  if (methods.some((m) => m.includes("ForbiddenException"))) {
    imports.add(`${kernelPkg(dctx.basePkg)}.ForbiddenException`);
  }
  if (methods.some((m) => m.includes("AggregateNotFoundException"))) {
    imports.add(`${kernelPkg(dctx.basePkg)}.AggregateNotFoundException`);
  }
  // A resource verb renders as `<Class>.<resource><Verb>(…)` on the client
  // class in the resources package; the typed in-system api client lives there too.
  const res = dctx.resources;
  if (
    res &&
    res.pkg !== dctx.pkg &&
    [...new Set([...res.classes.values(), API_CLIENT_CLASS])].some((cls) =>
      methods.some((m) => m.includes(`${cls}.`)),
    )
  ) {
    imports.add(`${res.pkg}.*`);
  }
  // The consumer-inbox claim reads the delivery id off OutboxDelivery.
  if (methods.some((m) => m.includes("OutboxDelivery.currentEventId()"))) {
    imports.add(`${kernelPkg(dctx.basePkg)}.OutboxDelivery`);
  }

  return {
    name: `${className}.java`,
    handlers,
    content: lines(
      `package ${dctx.pkg};`,
      ``,
      ...[...imports].sort().map((i) => `import ${i};`),
      imports.size > 0 ? `` : null,
      `import org.springframework.context.ApplicationEventPublisher;`,
      `import org.springframework.context.event.EventListener;`,
      `import org.springframework.stereotype.Component;`,
      `import org.springframework.transaction.annotation.Transactional;`,
      ``,
      ...uniqueImports,
      uniqueImports.length > 0 ? `` : null,
      projectTypesImport(dctx.basePkg),
      projectTypesImport(dctx.basePkg),
      projectTypesImport(dctx.basePkg),
      projectTypesImport(dctx.basePkg),
      `import ${configPkg(dctx.basePkg)}.CatalogLog;`,
      stepPlans.length > 0 ? `import ${configPkg(dctx.basePkg)}.${STEPS_CLASS};` : null,
      ``,
      `@Component`,
      `@Transactional`,
      `public class ${className} {`,
      ...fields,
      ``,
      `    public ${className}(${ctorParams}) {`,
      ...ctorAssigns,
      `    }`,
      ``,
      ...methods,
      ...renderReactorListener(
        className,
        afterCommit,
        // A reactor that reads the principal runs as the system principal of
        // the event's origin — which must be the origin the event was raised
        // in, not whichever frame is ambient once the commit lands.
        foldReadsOrigin || methods.some((m) => m.includes("User.systemPrincipal("))
          ? authPkg(dctx.basePkg)
          : undefined,
      ),
      `}`,
      ``,
    ),
  };
}

/** The application-event entry for this context's reactors (H-28): runs each
 *  one AFTER the publishing command committed (`fallbackExecution` covers an
 *  event published outside a transaction — a timer tick), in a fresh
 *  `REQUIRES_NEW` transaction through the dispatcher's proxy, so a failure
 *  rolls back the reaction alone and is logged instead of reaching the
 *  already-committed command.  Static nested `@Component` — picked up by the
 *  same component scan, kept beside the methods it drives. */
function renderReactorListener(
  dispatcherClass: string,
  afterCommit: readonly { method: string; event: string; level?: IsolationLevel }[],
  /** The generated `auth` package when the reactors read the principal: the
   *  listener then captures the event origin at publish time and replays the
   *  reactor in it after the commit (see below).  Undefined ⇒ the plain
   *  `@TransactionalEventListener`, byte-identical. */
  authPkg?: string,
): string[] {
  if (afterCommit.length === 0) return [];
  const pinned = afterCommit.some((h) => h.level !== undefined);
  const out: string[] = [
    ``,
    `    @Component`,
    `    public static class ReactorListener {`,
    `        private final ${dispatcherClass} dispatcher;`,
    `        private final org.springframework.transaction.support.TransactionTemplate tx;`,
    ...(pinned
      ? [
          `        private final org.springframework.transaction.PlatformTransactionManager txManager;`,
        ]
      : []),
    ``,
    `        public ReactorListener(${dispatcherClass} dispatcher, org.springframework.transaction.PlatformTransactionManager txManager) {`,
    `            this.dispatcher = dispatcher;`,
    ...(pinned ? [`            this.txManager = txManager;`] : []),
    `            this.tx = new org.springframework.transaction.support.TransactionTemplate(txManager);`,
    `            this.tx.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);`,
    `        }`,
    ``,
    `        private void react(String handler, Object event, Runnable run) {`,
    `            react(handler, event, tx, run);`,
    `        }`,
    ``,
    ...(pinned
      ? [
          `        private org.springframework.transaction.support.TransactionTemplate txAt(int isolation) {`,
          `            var at = new org.springframework.transaction.support.TransactionTemplate(txManager);`,
          `            at.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);`,
          `            at.setIsolationLevel(isolation);`,
          `            return at;`,
          `        }`,
          ``,
        ]
      : []),
    `        private void react(String handler, Object event, org.springframework.transaction.support.TransactionTemplate tx, Runnable run) {`,
    `            try {`,
    `                tx.executeWithoutResult(status -> run.run());`,
    `            } catch (RuntimeException ex) {`,
    `                CatalogLog.event(${javaLogEvent("reactorFailed")}, "handler", handler, "event_type", event.getClass().getSimpleName(), "event_id", java.util.UUID.randomUUID().toString(), "error", String.valueOf(ex.getMessage()));`,
    `            }`,
    `        }`,
  ];
  if (authPkg) {
    // The event's origin is the frame it was RAISED in — for a tenant-scoped
    // event stream, the stream tenant's event-origin frame the publish opened,
    // which has closed by the time the commit lands.  So the listener captures
    // the origin synchronously at publish time and replays the reactor in it
    // after the commit (the semantics of `@TransactionalEventListener(
    // AFTER_COMMIT, fallbackExecution = true)`, which sees only the event).
    out.push(
      ``,
      `        private static void afterCommit(${authPkg}.EventOrigin origin, Runnable run) {`,
      `            Runnable inOrigin = () -> {`,
      `                if (java.util.Objects.equals(origin, ${authPkg}.User.currentEventOrigin())) run.run();`,
      `                else ${authPkg}.CurrentUserAccessor.runAsEventOrigin(origin, run);`,
      `            };`,
      `            if (!org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()) {`,
      `                inOrigin.run();`,
      `                return;`,
      `            }`,
      `            org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(`,
      `                new org.springframework.transaction.support.TransactionSynchronization() {`,
      `                    @Override`,
      `                    public void afterCommit() {`,
      `                        inOrigin.run();`,
      `                    }`,
      `                });`,
      `        }`,
    );
  }
  for (const h of afterCommit) {
    const run = `dispatcher.${h.method}(e)`;
    const react = h.level
      ? `react("${h.method}", e, txAt(org.springframework.transaction.annotation.Isolation.${javaIsolation(h.level)}.value()), () -> ${run})`
      : `react("${h.method}", e, () -> ${run})`;
    out.push(
      ``,
      ...(authPkg
        ? [
            `        @org.springframework.context.event.EventListener`,
            `        public void ${h.method}(${javaEventRef(DOMAIN_NAMES.java.type(h.event))} e) {`,
            `            afterCommit(${authPkg}.User.currentEventOrigin(), () -> ${react});`,
            `        }`,
          ]
        : [
            `        @org.springframework.transaction.event.TransactionalEventListener(phase = org.springframework.transaction.event.TransactionPhase.AFTER_COMMIT, fallbackExecution = true)`,
            `        public void ${h.method}(${javaEventRef(DOMAIN_NAMES.java.type(h.event))} e) {`,
            `            ${react};`,
            `        }`,
          ]),
    );
  }
  out.push(`    }`);
  return out;
}

function renderHandler(
  ctx: EnrichedBoundedContextIR,
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
  resolved: ResolvedHandler,
  construct: string,
  /** Source-map — see `renderJavaDispatcher`'s `opFragments`. */
  opFragments?: OpFragment[],
  resourceClasses?: Map<string, string>,
  unionPkgOf?: (unionName: string) => string | undefined,
  /** The generated `auth` package — see `javaPublishDrained`. */
  authPkg?: string,
  /** The handler's consumer-inbox key (`workflowConsumerKey`) when it claims
   *  durably delivered events; absent, it claims nothing. */
  consumerKey?: string,
  reactorSteps?: ReactorStepContext,
): string[] {
  const stateless = isStatelessWorkflow(wf);
  const corr = wf.correlationField as string;
  const steps = bodySteps(wf, resolved.statements, false);
  // The event param is the method's own parameter, alongside `__key`, `state`,
  // the injected repositories, … — moved to `<name>_` only on a collision.
  const reserved = reactorReserved(wf, [resolved], ctx);
  const param = eventParamLocal(sub.param, reserved);
  // The persisted correlation row exposes its fields via record-style accessors
  // (`state.attempts()`), not public fields — so own-state READS in the body
  // (e.g. the `state.attempts() + 1` RHS of a compound `attempts += 1`) must go
  // through the accessor.  Writes still use the JavaBean setter (the `assign`
  // arm spells `state.setAttempts(...)` directly).  `accessorProps` only affects
  // `this-prop` refs, so the `by <expr>` correlation key (an event-param member)
  // is unchanged.
  // The body's own bindings are locals of the same method — moved off the
  // reserved names and the event param (`withLetLocals`; identity otherwise).
  const renderCtx = withLetLocals(
    withEventParam(
      { thisName: "state", accessorProps: true, ...resourcesOf(resourceClasses), unionPkgOf },
      sub.param,
      param,
    ),
    namesBound([resolved.statements]),
    new Set([...reserved, param]),
  );
  // Routing key: the `by <expr>` value, else the event field name-matching the
  // correlation field (omitted-`by` rule).
  const keyExpr = stateless
    ? ""
    : resolved.correlation
      ? renderJavaExpr(resolved.correlation, renderCtx)
      : `${param}.${DOMAIN_NAMES.java.prop(corr)}()`;

  const hasEmit = bodyHasEmit(resolved.statements);
  const stateClass = stateless ? "" : workflowStateClass(wf);
  const repo = stateless ? "" : stateRepoField(wf);

  // The handler body at the 8-space base; wrapped below in a child frame so the
  // base shifts to 12-space without rewriting every line.
  // When a durable channel is wired, the relay (broker-publish) rides the
  // outbox row id as the envelope id, which the ChannelConsumerService parks on
  // OutboxDelivery around each dispatch; inline (ephemeral) dispatch carries
  // null (D-CONSUMER-INBOX).
  const body: string[] = [];
  // A durably delivered event is claimed in the consumer inbox first, on the
  // method's transaction: the claim commits with the body's writes, and a
  // delivery already claimed — here or on another replica — does nothing.
  if (consumerKey !== undefined) body.push(...javaClaimLines(consumerKey));
  // A stateless reaction has no instance: no key, no state load, no unrouted
  // outcome — the body runs once per event.
  if (!stateless) body.push(`        var __key = ${keyExpr};`);
  if (stateless) {
    // no instance to load
  } else if (sub.trigger === "create") {
    body.push(
      `        var state = ${repo}.findById(__key).orElseGet(() -> ${stateClass}._allocate(__key));`,
    );
  } else {
    body.push(`        var state = ${repo}.findById(__key).orElse(null);`);
    body.push(`        if (state == null) {`);
    body.push(
      `            CatalogLog.event(${javaLogEvent("eventUnrouted")}, "workflow", "${wf.name}", "event_type", "${sub.event}", "key", __key);`,
    );
    body.push(`            return;`);
    body.push(`        }`);
  }
  if (hasEmit) body.push(`        var __events = new ${ARRAY_LIST}<DomainEvent>();`);
  // Handler body — emit appends to __events; the spine threads the 8-space base.
  // Chunked (one lines-array per top-level statement) rather than the
  // pre-flattened `renderWorkflowStmts` — byte-identical either way, but the
  // per-chunk list lets us surface per-statement sub-regions (source-map).
  const stmtChunks = renderWorkflowStmtChunks(
    resolved.statements,
    javaWorkflowStmtTarget(
      ctx,
      renderCtx,
      hasEmit ? "__events" : undefined,
      collectUnionFindLets(resolved.statements),
      // The reactor's state row is ALWAYS keyed before the body runs —
      // allocated by `_allocate(__key)` on a `create` trigger, loaded by
      // `findById(__key)` otherwise — and the JPA entity has no setter for its
      // `@EmbeddedId`.  A body spelling the correlation rule as an assignment
      // (`orderRef := e.orderRef` inside `create(e) by e.orderRef`) renders
      // nothing for that field, as the command-workflow facade already does;
      // without it the arm rendered `state.setOrderRef(e.orderRef())` (javac:
      // cannot find symbol) — found by the `projection-implicit-sub` corpus
      // fixture's java compile leg once D-PROJECTION-IMPLICIT-SUB made an
      // uncarried reactor dispatch at all.
      corr,
      undefined,
      undefined,
      undefined,
      reactorStepRendering(wf, steps, reactorSteps),
    ),
    "        ",
  );
  body.push(...stmtChunks.flat());
  if (opFragments) {
    // `body` gets re-indented +4 below (`body.map((l) => \`    ${l}\`)`) when
    // nested inside the try frame — replay that SAME shift onto the chunk
    // texts before anchoring, mirroring the .NET transactional precedent.
    const framePad = steps?.hasUndo || sendsAsSystem([steps], reactorSteps) ? "    " : "";
    const chunkTexts = stmtChunks.map((ls) => ls.map((l) => `    ${framePad}${l}`).join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(resolved.statements, chunkTexts, construct),
      });
    }
  }
  // Saves: persist each dirty aggregate, then re-publish its own domain events
  // (aggregate-level choreography re-entry).
  for (const s of resolved.saves) {
    const local = boundLocal(renderCtx, s.name);
    body.push(`        ${repoField(s.aggName)}.save(${local});`);
    body.push(
      `        ${javaPublishDrained(
        local,
        "events",
        ctx.aggregates.find((a) => a.name === s.aggName),
        authPkg,
      )}`,
    );
  }
  if (!stateless) body.push(`        ${repo}.save(state);`);
  if (hasEmit) {
    body.push(`        for (var __e : __events) events.publishEvent(__e);`);
  }
  // A reactor is a per-dispatch boundary: run it in a child execution frame
  // (fresh scope_id, parent_id ← the dispatching request's scope) so its audit /
  // provenance rows record their call-structure position.
  return [
    `    @EventListener`,
    `    public void ${handlerName(sub)}(${javaEventRef(sub.event)} ${param}) {`,
    `        try (var _ = RequestContext.openChild()) {`,
    ...principalBinding([resolved.statements], ctx, [steps], reactorSteps),
    ...reactorFrame(
      body.map((l) => `    ${l}`),
      wf.name,
      [steps],
      reactorSteps,
    ),
    `        }`,
    `    }`,
    ``,
  ];
}

/** The event-sourced handler (workflow-and-applier.md A2-S5b): fold the
 *  `<wf>_events` stream into `state` on load, run the emit-only body against
 *  that folded snapshot, append the workflow's own events gap-free, then
 *  re-publish for choreography.  The saga analogue of the aggregate event store
 *  — there is no mutable correlation row, only the JdbcTemplate-backed stream. */
function renderEsHandler(
  ctx: EnrichedBoundedContextIR,
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
  resolved: ResolvedHandler,
  construct: string,
  schema?: string,
  /** Source-map — see `renderJavaDispatcher`'s `opFragments`. */
  opFragments?: OpFragment[],
  resourceClasses?: Map<string, string>,
  unionPkgOf?: (unionName: string) => string | undefined,
  /** The generated `auth` package — see `javaPublishDrained`. */
  authPkg?: string,
  /** The handler's consumer-inbox key when it claims: the claim and the
   *  stream append share the method's transaction. */
  consumerKey?: string,
  reactorSteps?: ReactorStepContext,
): string[] {
  const corr = wf.correlationField as string;
  const steps = bodySteps(wf, resolved.statements, false);
  const reserved = reactorReserved(wf, [resolved], ctx);
  const param = eventParamLocal(sub.param, reserved);
  // The event-sourced fold class lives in the dispatcher's OWN package and
  // exposes package-private fields, so a same-package own-state READ
  // (`state.total`) compiles as a bare field — no accessor redirect needed
  // (unlike the cross-package mutable saga row in `renderHandler`).  Event-
  // sourced workflows can't write their own state at all, so there's no
  // compound-assign self-read here to worry about either.
  const renderCtx = withLetLocals(
    withEventParam(
      { thisName: "state", ...resourcesOf(resourceClasses), unionPkgOf },
      sub.param,
      param,
    ),
    namesBound([resolved.statements]),
    new Set([...reserved, param]),
  );
  const keyExpr = resolved.correlation
    ? renderJavaExpr(resolved.correlation, renderCtx)
    : `${param}.${DOMAIN_NAMES.java.prop(corr)}()`;

  const hasEmit = bodyHasEmit(resolved.statements);
  const cls = esWorkflowStateClass(wf);
  // The single per-context event log; this workflow's stream is the subset
  // tagged `stream_type = "<Wf>"`, so every load/append filters + stamps it.
  const table = esEventLogTable(ctx.name, schema);
  const streamType = wf.name;

  // Render the body up front (chunked, one lines-array per top-level
  // statement) so we know whether it reads the folded snapshot (a starter
  // that only emits constants never touches `state`) — folding is then a
  // pure no-op, so we skip the stream load + fold (parity with the python
  // port).  The chunk list also lets us surface per-statement sub-regions
  // (source-map).
  const stmtChunks = renderWorkflowStmtChunks(
    resolved.statements,
    javaWorkflowStmtTarget(
      ctx,
      renderCtx,
      hasEmit ? "__events" : undefined,
      collectUnionFindLets(resolved.statements),
      // The reactor's state row is ALWAYS keyed before the body runs —
      // allocated by `_allocate(__key)` on a `create` trigger, loaded by
      // `findById(__key)` otherwise — and the JPA entity has no setter for its
      // `@EmbeddedId`.  A body spelling the correlation rule as an assignment
      // (`orderRef := e.orderRef` inside `create(e) by e.orderRef`) renders
      // nothing for that field, as the command-workflow facade already does;
      // without it the arm rendered `state.setOrderRef(e.orderRef())` (javac:
      // cannot find symbol) — found by the `projection-implicit-sub` corpus
      // fixture's java compile leg once D-PROJECTION-IMPLICIT-SUB made an
      // uncarried reactor dispatch at all.
      corr,
      undefined,
      undefined,
      undefined,
      reactorStepRendering(wf, steps, reactorSteps),
    ),
    "        ",
  );
  const bodyLines = stmtChunks.flat();
  const usesState = bodyLines.some((l) => /\bstate\b/.test(l));

  const loadFold = [
    `        var __loaded = new ${ARRAY_LIST}<DomainEvent>();`,
    `        for (var __r : __rows) __loaded.add(${cls}._rowToEvent((String) __r.get("type"), String.valueOf(__r.get("data"))));`,
    `        var state = ${cls}._fromEvents(__key, __loaded);`,
  ];

  // The handler body at the 8-space base; wrapped below in a child frame so the
  // base shifts to 12-space without rewriting every line.
  const body: string[] = [
    ...(consumerKey !== undefined ? javaClaimLines(consumerKey) : []),
    `        var __key = ${keyExpr};`,
  ];
  // `__sid` is needed by an `on` reactor's stream load (always), the append
  // (when the body emits), and the fold load (when the body reads state).
  if (sub.trigger === "on" || hasEmit || usesState) {
    body.push(`        var __sid = String.valueOf(__key.value());`);
  }
  if (sub.trigger === "on") {
    // A continuation needs a started saga (non-empty stream); else drop + log.
    body.push(`        var __rows = jdbc.queryForList(`);
    body.push(
      `            "select type, data from ${table} where stream_type = ? and stream_id = ? order by version", "${streamType}", __sid);`,
    );
    body.push(`        if (__rows.isEmpty()) {`);
    body.push(
      `            CatalogLog.event(${javaLogEvent("eventUnrouted")}, "workflow", "${wf.name}", "event_type", "${sub.event}", "key", __key);`,
    );
    body.push(`            return;`);
    body.push(`        }`);
    if (usesState) body.push(...loadFold);
  } else if (usesState) {
    // A starter that reads state folds the (possibly empty) stream from zero.
    body.push(`        var __rows = jdbc.queryForList(`);
    body.push(
      `            "select type, data from ${table} where stream_type = ? and stream_id = ? order by version", "${streamType}", __sid);`,
    );
    body.push(...loadFold);
  }
  if (hasEmit) body.push(`        var __events = new ${ARRAY_LIST}<DomainEvent>();`);
  body.push(...bodyLines);
  if (opFragments) {
    // `body` gets re-indented +4 below (`body.map((l) => \`    ${l}\`)`) when
    // nested inside the try frame — replay that SAME shift onto the chunk
    // texts before anchoring, mirroring the .NET transactional precedent.
    const framePad = steps?.hasUndo || sendsAsSystem([steps], reactorSteps) ? "    " : "";
    const chunkTexts = stmtChunks.map((ls) => ls.map((l) => `    ${framePad}${l}`).join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(resolved.statements, chunkTexts, construct),
      });
    }
  }
  // Aggregate saves still re-publish their own events (choreography re-entry).
  for (const s of resolved.saves) {
    const local = boundLocal(renderCtx, s.name);
    body.push(`        ${repoField(s.aggName)}.save(${local});`);
    body.push(
      `        ${javaPublishDrained(
        local,
        "events",
        ctx.aggregates.find((a) => a.name === s.aggName),
        authPkg,
      )}`,
    );
  }
  // Every emit in an ES workflow has an applier (A1 discipline), so the emitted
  // events ARE the workflow's own stream — append them gap-free, then publish.
  if (hasEmit) {
    body.push(
      `        Integer __max = jdbc.queryForObject(`,
      `            "select max(version) from ${table} where stream_type = ? and stream_id = ?", Integer.class, "${streamType}", __sid);`,
      `        int __v = __max == null ? 0 : __max;`,
      `        for (var __e : __events) {`,
      `            __v++;`,
      `            jdbc.update(`,
      `                "insert into ${table} (stream_type, stream_id, version, type, data) values (?, ?, ?, ?, ?::${javaJsonSqlType()})",`,
      `                "${streamType}", __sid, __v, __e.getClass().getSimpleName(), ${cls}._toData(__e));`,
      `        }`,
      `        for (var __e : __events) events.publishEvent(__e);`,
    );
  }
  // A reactor is a per-dispatch boundary: child execution frame (parent_id ←
  // the dispatching request's scope).
  return [
    `    @EventListener`,
    `    public void ${handlerName(sub)}(${javaEventRef(sub.event)} ${param}) {`,
    `        try (var _ = RequestContext.openChild()) {`,
    ...principalBinding([resolved.statements], ctx, [steps], reactorSteps),
    ...reactorFrame(
      body.map((l) => `    ${l}`),
      wf.name,
      [steps],
      reactorSteps,
    ),
    `        }`,
    `    }`,
    ``,
  ];
}

/** One branch of a merged event-sourced saga handler (S5b): the emit-sink
 *  decl, the body rendered against the shared folded `state`, aggregate saves,
 *  and the gap-free own-event append + re-publish.  The stream load + fold are
 *  shared across the two branches, so they are NOT emitted here.  `aliasEvent`
 *  binds this branch's event param to the merged method param when the two
 *  triggers named it differently. */
function esMergedBranchLines(
  ctx: EnrichedBoundedContextIR,
  wf: WorkflowIR,
  resolved: ResolvedHandler,
  /** The merged method's (collision-safe) event-param local. */
  methodParam: string,
  /** This branch's `.ddd` event binding name … */
  branchParam: string,
  /** … and the Java local it renders as (aliased to `methodParam` below). */
  branchLocal: string,
  /** The merged method's own names (`reactorReserved` over both branches) —
   *  this branch's body bindings are moved off them. */
  reserved: ReadonlySet<string>,
  schema: string | undefined,
  construct: string,
  resourceClasses: Map<string, string> | undefined,
  /** Source-map — this branch's own `OpFragment`, pushed here so
   *  the merged handler (create + on) records TWO fragments, one per branch.
   *  This branch's lines get re-indented TWICE before landing in the final
   *  file: once by the caller's if/else wrap (`renderEsMergedHandler`, +4)
   *  and once by that function's own try-frame wrap (+4) — replay BOTH (+8
   *  total) onto the chunk texts before anchoring, mirroring the .NET
   *  merged-branch precedent (doubled here because Java also wraps in a try
   *  frame). */
  opFragments?: OpFragment[],
  unionPkgOf?: (unionName: string) => string | undefined,
  /** The generated `auth` package — see `javaPublishDrained`. */
  authPkg?: string,
  reactorSteps?: ReactorStepContext,
): { lines: string[]; usesState: boolean } {
  const cls = esWorkflowStateClass(wf);
  const table = esEventLogTable(ctx.name, schema);
  const streamType = wf.name;
  const hasEmit = bodyHasEmit(resolved.statements);
  const branchCtx = withLetLocals(
    withEventParam(
      { thisName: "state", ...resourcesOf(resourceClasses), unionPkgOf },
      branchParam,
      branchLocal,
    ),
    namesBound([resolved.statements]),
    new Set([...reserved, methodParam, branchLocal]),
  );
  const stmtChunks = renderWorkflowStmtChunks(
    resolved.statements,
    javaWorkflowStmtTarget(
      ctx,
      branchCtx,
      hasEmit ? "__events" : undefined,
      collectUnionFindLets(resolved.statements),
      undefined,
      undefined,
      undefined,
      undefined,
      reactorStepRendering(wf, bodySteps(wf, resolved.statements, false), reactorSteps),
    ),
    "        ",
  );
  const bodyLines = stmtChunks.flat();
  const usesState = bodyLines.some((l) => /\bstate\b/.test(l));
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) => ls.map((l) => "        " + l).join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(resolved.statements, chunkTexts, construct),
      });
    }
  }
  const out: string[] = [];
  // The two triggers may name their event binding differently; alias so this
  // branch's body references resolve against the single merged method param.
  if (branchLocal !== methodParam) {
    out.push(`        var ${branchLocal} = ${methodParam};`);
  }
  if (hasEmit) out.push(`        var __events = new ${ARRAY_LIST}<DomainEvent>();`);
  out.push(...bodyLines);
  for (const s of resolved.saves) {
    const local = boundLocal(branchCtx, s.name);
    out.push(`        ${repoField(s.aggName)}.save(${local});`);
    out.push(
      `        ${javaPublishDrained(
        local,
        "events",
        ctx.aggregates.find((a) => a.name === s.aggName),
        authPkg,
      )}`,
    );
  }
  if (hasEmit) {
    out.push(
      `        Integer __max = jdbc.queryForObject(`,
      `            "select max(version) from ${table} where stream_type = ? and stream_id = ?", Integer.class, "${streamType}", __sid);`,
      `        int __v = __max == null ? 0 : __max;`,
      `        for (var __e : __events) {`,
      `            __v++;`,
      `            jdbc.update(`,
      `                "insert into ${table} (stream_type, stream_id, version, type, data) values (?, ?, ?, ?, ?::${javaJsonSqlType()})",`,
      `                "${streamType}", __sid, __v, __e.getClass().getSimpleName(), ${cls}._toData(__e));`,
      `        }`,
      `        for (var __e : __events) events.publishEvent(__e);`,
    );
  }
  return { lines: out, usesState };
}

/** The merged event-sourced saga handler (S5b): one ordered @EventListener that
 *  reads the `<wf>_events` stream ONCE and branches — empty stream → the
 *  `create` starter body, non-empty → the `on` reactor body — so exactly one of
 *  the two appends regardless of Spring's fan-out order.  Replaces the two
 *  independent `on…`/`start…` listeners that otherwise double-append. */
function renderEsMergedHandler(
  ctx: EnrichedBoundedContextIR,
  wf: WorkflowIR,
  createSub: EventSubscriptionIR,
  createResolved: ResolvedHandler,
  onSub: EventSubscriptionIR,
  onResolved: ResolvedHandler,
  schema: string | undefined,
  construct: string,
  /** Source-map — forwarded to `esMergedBranchLines` for BOTH
   *  branches, so a merged handler records two `OpFragment`s (create + on). */
  opFragments?: OpFragment[],
  resourceClasses?: Map<string, string>,
  unionPkgOf?: (unionName: string) => string | undefined,
  /** The generated `auth` package — see `javaPublishDrained`. */
  authPkg?: string,
  /** See `renderEsHandler`. */
  consumerKey?: string,
  reactorSteps?: ReactorStepContext,
): string[] {
  const corr = wf.correlationField as string;
  const stepsOf = [
    bodySteps(wf, createResolved.statements, false),
    bodySteps(wf, onResolved.statements, false),
  ];
  // Both event bindings are locals of the ONE merged method (the create
  // binding as its parameter, the on binding as the else-branch alias) — each
  // moved off the method's own names, and the alias off the parameter.
  const reserved = reactorReserved(wf, [createResolved, onResolved], ctx);
  const param = eventParamLocal(createSub.param, reserved);
  const onLocal =
    onSub.param === createSub.param
      ? param
      : eventParamLocal(onSub.param, new Set([...reserved, param]));
  const cls = esWorkflowStateClass(wf);
  const table = esEventLogTable(ctx.name, schema);
  const streamType = wf.name;
  const renderCtx = withEventParam(
    { thisName: "state", ...resourcesOf(resourceClasses), unionPkgOf },
    createSub.param,
    param,
  );
  const keyExpr = createResolved.correlation
    ? renderJavaExpr(createResolved.correlation, renderCtx)
    : `${param}.${DOMAIN_NAMES.java.prop(corr)}()`;

  const createBranch = esMergedBranchLines(
    ctx,
    wf,
    createResolved,
    param,
    createSub.param,
    param,
    reserved,
    schema,
    construct,
    resourceClasses,
    opFragments,
    unionPkgOf,
    authPkg,
    reactorSteps,
  );
  const onBranch = esMergedBranchLines(
    ctx,
    wf,
    onResolved,
    param,
    onSub.param,
    onLocal,
    reserved,
    schema,
    construct,
    resourceClasses,
    opFragments,
    unionPkgOf,
    authPkg,
    reactorSteps,
  );
  const usesState = createBranch.usesState || onBranch.usesState;

  const body: string[] = [
    ...(consumerKey !== undefined ? javaClaimLines(consumerKey) : []),
    `        var __key = ${keyExpr};`,
    `        var __sid = String.valueOf(__key.value());`,
    `        var __rows = jdbc.queryForList(`,
    `            "select type, data from ${table} where stream_type = ? and stream_id = ? order by version", "${streamType}", __sid);`,
  ];
  if (usesState) {
    // Fold once; both branches read the same folded snapshot.  An empty stream
    // folds from zero (the create branch), a non-empty one replays it (on).
    body.push(
      `        var __loaded = new ${ARRAY_LIST}<DomainEvent>();`,
      `        for (var __r : __rows) __loaded.add(${cls}._rowToEvent((String) __r.get("type"), String.valueOf(__r.get("data"))));`,
      `        var state = ${cls}._fromEvents(__key, __loaded);`,
    );
  }
  body.push(`        if (__rows.isEmpty()) {`);
  body.push(...createBranch.lines.map((l) => `    ${l}`));
  body.push(`        } else {`);
  body.push(...onBranch.lines.map((l) => `    ${l}`));
  body.push(`        }`);

  return [
    `    @EventListener`,
    `    public void on${DOMAIN_NAMES.java.type(wf.name)}${DOMAIN_NAMES.java.type(createSub.event)}(${javaEventRef(createSub.event)} ${param}) {`,
    `        try (var _ = RequestContext.openChild()) {`,
    ...principalBinding(
      [createResolved.statements, onResolved.statements],
      ctx,
      stepsOf,
      reactorSteps,
    ),
    ...reactorFrame(
      body.map((l) => `    ${l}`),
      wf.name,
      stepsOf,
      reactorSteps,
    ),
    `        }`,
    `    }`,
    ``,
  ];
}

/** The render-context slice that routes a resource verb to its client class —
 *  empty when the deployable wires no resource, so the context is unchanged. */
function resourcesOf(classes: Map<string, string> | undefined): {
  resourceClasses?: Map<string, string>;
} {
  return classes?.size ? { resourceClasses: classes } : {};
}

/** A reactor has no request principal: it runs as the SYSTEM principal
 *  (ruling D1) — `User.systemPrincipal(...)`, carrying the dispatching
 *  request's tenant and recording its user as `causedBy`.  Bound only when a
 *  body — or an operation it calls, hoisted gate included — reads
 *  `currentUser`; before this the gate named a `currentUser` nothing declared
 *  (javac: cannot find symbol).  The listener runs on the publishing thread,
 *  so `CurrentUserAccessor.currentOrNull()` is the dispatching request's. */
function principalBinding(
  bodies: readonly (readonly WorkflowStmtIR[])[],
  ctx: EnrichedBoundedContextIR,
  steps: readonly (BodySteps | undefined)[],
  rs: ReactorStepContext | undefined,
): string[] {
  return bodies.some((b) => reactorNeedsPrincipal(b, ctx)) || sendsAsSystem(steps, rs)
    ? [`            var currentUser = User.systemPrincipal(CurrentUserAccessor.currentOrNull());`]
    : [];
}

/** Whether a handler body emits anywhere — `if let` / `else` / `for` bodies
 *  included (`workflowEmits` rides `walkWorkflowStmtsDeep`).  The recursion
 *  this replaced descended `for` only, so an `emit` inside an `if let` branch
 *  rendered as a bare log line and was never re-published (claims D4). */
function bodyHasEmit(statements: WorkflowStmtIR[]): boolean {
  return workflowEmits(statements).length > 0;
}
