// -------------------------------------------------------------------------
// Workflow checks — correlation typing, workflow-body legality, and
// resource-op expressions.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import { lowerFirst } from "../../../util/naming.js";
import {
  REPOSITORY_CONTRACT,
  repoOpVerb,
  repoVerbMethod,
  retrievalBaseName,
} from "../../../util/repository-contract.js";
import { UNIGNORABLE_STAMP_CAPABILITY } from "../../../util/unignorable-stamp.js";
import {
  constructionBlockingInvariants,
  createInputFields,
  isConstructible,
  isRequiredCreateInput,
  omittableCreateInputs,
} from "../../enrich/wire-projection.js";
import { ephemeralOnlyEvents } from "../../plan/channel-plan.js";
import {
  ignoresStamps,
  importedStampFields,
  stampingCapabilities,
} from "../../plan/imported-stamps.js";
import {
  commandStartAppends,
  hasStateRow,
  isWorkflowSelfType,
  refsRead,
} from "../../plan/index.js";
import { sendsIn } from "../../plan/workflow-sends.js";
import { isStatelessWorkflow } from "../../plan/workflow-stateless.js";
import { pagedReturn } from "../../stdlib/generics.js";
import { variantTag } from "../../stdlib/unions.js";
import type { EffectKind } from "../../types/effect-ir.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EventIR,
  ExprIR,
  OperationIR,
  RepositoryIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { loweredWorkflow } from "../../types/lowered.js";
import { eachContextBody } from "../../util/bodies.js";
import { aggregateOpResolver } from "../../util/domain-service-tier.js";
import { bodyEffects } from "../../util/effects.js";
import { pagedListIsSingleTable, pagedRunStmt } from "../../util/paged-run.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtChildren,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../../util/walk.js";
import { commandStarts } from "../../util/workflow-command-route.js";
import {
  commandCreateCorrelationParam,
  commandCreateKeyParam,
  facadeCreate,
  workflowBodyUsesOwnState,
} from "../../util/workflow-own-state.js";
import { writtenName } from "../../util/written-name.js";
import { validateWorkflowEffectVocabulary } from "./body-effect-vocabulary.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { isBadIfLetSource } from "./optional-binding-checks.js";
import { foreignRepositoryOwners } from "./shared.js";

/** The read verbs every repository offers — the did-you-mean candidates for a
 *  named read no verb recognises. */
const READ_VERBS = [
  ...new Set(REPOSITORY_CONTRACT.filter((c) => c.face === "read").map((c) => c.verb)),
];

// ---------------------------------------------------------------------------
// Workflow validation.
//
// A `workflow` is a context-level orchestration of aggregate operations.
// The grammar reuses operation-body Statement rules; this validator
// constrains the surface to what workflow lowering supports:
//
//   - factory-let (`let x = Agg.create(…)`)
//   - repo-let (`let x = Repo.method(args)`) returning a single
//     non-nullable aggregate
//   - op-call (`name.op(args)` on a let binding)
//   - precondition / emit
//
// Mutation forms (`:=`, `+=`, `-=`), bare-call statements, deep paths,
// nullable / array repo returns, and op-calls on non-aggregate
// bindings all surface as errors here.
// ---------------------------------------------------------------------------

// RETIRED HERE (**D-PROJECTION-IMPLICIT-SUB**): `loom.reactor-event-uncarried`
// and `loom.projection-event-uncarried` warned that an `on(e: E)` whose event no
// `channel` carries "never fires".  That was true only because
// `deriveEventSubscriptions` dropped the consumer on the floor; the decision
// ruled that `on(e: E)` IS the subscription and a `channel` decides
// cross-deployable delivery and durability, not whether a handler runs.  The
// derivation now yields an implicit in-process subscription for every consumer
// and all five backends dispatch it (corpus fixture
// `projection-implicit-sub.ddd`), so both warnings became false statements about
// the emitted code and are deleted rather than reworded.  The channel-AMBIGUITY
// check below is untouched: two channels carrying one event is still ambiguous.
//
// A workflow's event consumers — `on(e: Event)` reactors and event-triggered
// `create(e: Event) by` starters — as `{ event, label }` pairs.  Shared by the
// channel-AMBIGUITY check below (`reactor-channel-ambiguous`).
function eventConsumersOf(wf: WorkflowIR): { event: string; label: string }[] {
  return [
    ...(wf.subscriptions ?? []).map((s) => ({ event: s.event, label: `on(${s.event})` })),
    ...(wf.creates ?? [])
      .filter((cr) => cr.triggerKind === "event" && !!cr.eventRef)
      .map((cr) => ({
        event: cr.eventRef as string,
        label: `create(${cr.eventBinding ?? "_"}: ${cr.eventRef})`,
      })),
  ];
}

// A workflow event consumer whose event is carried by MORE THAN ONE channel in
// its context, other than one durable channel beside `ephemeral` ones, has an
// ambiguous channel binding: the in-process dispatch enrich
// (`deriveEventSubscriptions`) records the first channel by declaration order.
// In-process delivery routes by event *type*, so the consumer still fires
// exactly once today — but once channels bind distinct transports (via
// `channelSource`), the routing is genuinely ambiguous.  There's no `via
// <Channel>` disambiguator in the grammar yet, so warn (don't block): carry the
// event on a single channel to make routing explicit.  Counted per context,
// matching the enrich's routing scope (`deriveEventSubscriptions(ctx.channels,
// …)`).
export function validateEventChannelAmbiguous(
  contexts: BoundedContextIR[],
  diags: LoomDiagnostic[],
): void {
  for (const c of contexts) {
    for (const wf of c.workflows) {
      for (const cons of eventConsumersOf(wf)) {
        const carrying = c.channels.filter((ch) => ch.carries.includes(cons.event));
        const carriers = carrying.map((ch) => ch.name);
        // One durable channel beside `ephemeral` ones is the documented way to
        // keep a listener durable while browsers hear the event.
        const durable = carrying.filter((ch) => ch.retention !== "ephemeral").length;
        if (carriers.length > 1 && durable !== 1) {
          diags.push({
            severity: "warning",
            code: "loom.reactor-channel-ambiguous",
            message: diagMessage("loom.reactor-channel-ambiguous", {
              name: wf.name,
              label: cons.label,
              event: cons.event,
              length: carriers.length,
              carriers: carriers.join(", "),
              carriers2: carriers[0],
            }),
            source: `${c.name}/${wf.name}`,
            origin: wf.origin,
          });
        }
      }
    }
  }
}

/** A server listener of an event only `ephemeral` channels carry runs at most
 *  once: the model may say so on purpose, but nothing else tells the author
 *  that a lost delivery, a timer tick included, is lost for good.  A warning,
 *  never an error. */
export function validateListenersAtMostOnce(
  contexts: BoundedContextIR[],
  diags: LoomDiagnostic[],
): void {
  const lossy = ephemeralOnlyEvents(contexts.flatMap((c) => c.channels));
  if (lossy.size === 0) return;
  const warn = (
    source: string,
    listener: string,
    event: string,
    origin?: import("../../types/origin.js").OriginRef,
  ): void => {
    if (!lossy.has(event)) return;
    diags.push({
      severity: "warning",
      code: "loom.listener-at-most-once",
      message: diagMessage("loom.listener-at-most-once", { listener, event }),
      source,
      origin,
    });
  };
  for (const c of contexts) {
    for (const wf of c.workflows)
      for (const cons of eventConsumersOf(wf))
        warn(`${c.name}/${wf.name}`, `workflow '${wf.name}' ${cons.label}`, cons.event, wf.origin);
    for (const p of c.projections)
      for (const h of p.handlers)
        warn(`${c.name}/${p.name}`, `projection '${p.name}' on(${h.event})`, h.event, p.origin);
  }
}

export function validateWorkflows(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  allEvents: EventIR[],
  /** Every context in the model — the cross-context-repository gate's input.
   *  REQUIRED, not optional: an omitted list would silently disable that gate,
   *  which is the exact failure shape it exists to close. */
  allCtxs: readonly BoundedContextIR[],
  /** Root-level (context-less) declaration names — shared-kernel value
   *  objects, enums, payloads.  See {@link declaredTypeNames}. */
  rootDeclNames: readonly string[] = [],
): void {
  // Repository names this context does NOT declare but a sibling does.
  const foreignRepos = foreignRepositoryOwners(ctx, allCtxs);
  // Projection names model-wide — the `loom.workflow-unknown-name` gate names
  // a projection receiver specifically (D3: the docs once promised it).
  const projectionNames = new Set(allCtxs.flatMap((c) => c.projections.map((p) => p.name)));
  const declaredNames = declaredTypeNames(allCtxs, rootDeclNames);
  // Reserved-name guard: workflows share the context namespace with
  // aggregates, value objects, enums, events, repositories.
  const namesUsed = new Map<string, string>();
  for (const a of ctx.aggregates) namesUsed.set(a.name, "aggregate");
  for (const v of ctx.valueObjects) namesUsed.set(v.name, "value object");
  for (const e of ctx.enums) namesUsed.set(e.name, "enum");
  for (const ev of ctx.events) namesUsed.set(ev.name, "event");
  for (const r of ctx.repositories) namesUsed.set(r.name, "repository");
  const seenWorkflowNames = new Set<string>();
  for (const wf of ctx.workflows) {
    if (seenWorkflowNames.has(wf.name)) {
      diags.push({
        severity: "error",
        code: "loom.duplicate-workflow",
        message: diagMessage("loom.duplicate-workflow", { name: ctx.name, wfName: wf.name }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
    } else {
      seenWorkflowNames.add(wf.name);
    }
    const clash = namesUsed.get(wf.name);
    if (clash) {
      diags.push({
        severity: "error",
        code: "loom.workflow-name-collision",
        message: diagMessage("loom.workflow-name-collision", {
          name: ctx.name,
          wfName: wf.name,
          clash,
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
    }
    // `create(…): <Wf>` / `<Wf> or E` answers the workflow's instance state —
    // the row the instance-read route serves, keyed by the correlation field.
    // An uncorrelated workflow persists no such row, so there is nothing to
    // answer.
    if (!hasStateRow(wf)) {
      for (const c of wf.creates) {
        const t = c.returnType;
        const names = t?.kind === "union" ? t.variants : t ? [t] : [];
        if (!names.some((v) => isWorkflowSelfType(wf, v))) continue;
        diags.push({
          severity: "error",
          code: "loom.workflow-return-this-uncorrelated",
          message: diagMessage("loom.workflow-return-this-uncorrelated", {
            workflow: wf.name,
            create: c.name ?? "create",
          }),
          source: `${ctx.name}/${wf.name}`,
        });
      }
    }
    // Runs BEFORE the body check: it reports the boundary violation and returns
    // the let-bindings it poisoned, so the body check can stay quiet about the
    // downstream symptoms instead of adding a second, misleading diagnostic.
    const crossContextBindings = validateWorkflowCrossContextRepositories(
      ctx,
      wf,
      foreignRepos,
      diags,
    );
    validateWorkflowBody(ctx, wf, diags, crossContextBindings);
    validateWorkflowInlineRepoCalls(ctx, wf, diags);
    validateWorkflowUnresolvedNames(ctx, wf, foreignRepos, projectionNames, declaredNames, diags);
    validateWorkflowCorrelation(ctx, wf, diags, allEvents);
    // Each command start runs its own create against the instance row.
    for (const start of commandStarts(wf)) {
      validateWorkflowOwnStateAddressable(ctx, start.wf, diags);
    }
    validateWorkflowEffectVocabulary(ctx, wf, diags);
    validateWorkflowCreates(wf, diags, ctx.name);
    validateWorkflowFunctions(wf, diags, ctx.name);
    validateWorkflowStarter(wf, diags, ctx.name);
  }
  validateHandlerUnboundNames(ctx, foreignRepos, projectionNames, declaredNames, diags);
}

// ---------------------------------------------------------------------------
// UNBOUND NAMES IN A HANDLER BODY — `loom.handler-unknown-name`.
//
// A `commandHandler` / `queryHandler` body lowers through the same workflow
// statement lowering as a workflow `create` / `on` body, so a name that binds
// to nothing (`job.assign(Bogus.thing)`) stays a `ref` with `refKind:
// "unknown"` and every expression renderer prints it verbatim — an unbound
// identifier in the generated handler.  The handler's answered value
// (`returnValue`) is an expression root too, and is walked with the statements.
//
// A repository of THIS context reached inside an expression is not this
// check's: lowering hoists it into a `let` ahead of its statement, and the one
// it cannot hoist (a read that runs only on some paths) is refused by the
// UNHOISTABLE REPOSITORY READS gate below.  Any other name that is no
// declaration model-wide — or is a projection, or a repository of ANOTHER
// context, neither of which a handler can load — gets one unknown-name
// diagnostic per name per handler.
// ---------------------------------------------------------------------------

function validateHandlerUnboundNames(
  ctx: BoundedContextIR,
  foreignRepos: ReadonlyMap<string, string>,
  projectionNames: ReadonlySet<string>,
  declaredNames: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  const repoAgg = new Map(ctx.repositories.map((r) => [r.name, r.aggregateName] as const));
  const handlers = [
    ...(ctx.commandHandlers ?? []).map((h) => ({ h, label: `commandHandler '${h.name}'` })),
    ...(ctx.queryHandlers ?? []).map((h) => ({ h, label: `queryHandler '${h.name}'` })),
  ];
  for (const { h, label } of handlers) {
    if (h.extern) continue;
    const unknown = new Map<string, string>();
    const visitIn =
      (where: string) =>
      (e: ExprIR): void => {
        if (e.kind !== "ref" || e.refKind !== "unknown") return;
        if (repoAgg.has(e.name)) return;
        const foreign = foreignRepos.has(e.name);
        if (!foreign && !projectionNames.has(e.name) && declaredNames.has(e.name)) return;
        if (!unknown.has(e.name)) unknown.set(e.name, where);
      };
    for (const top of h.statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind === "expr-let" && st.name === "__bad__") {
          // A statement lowering has no handler form for (an assignment — a
          // handler has no state of its own) reaches the IR as this
          // placeholder; refuse it rather than emit nothing for it.
          diags.push({
            severity: "error",
            code: "loom.handler-unrecognised-statement",
            message: diagMessage("loom.handler-unrecognised-statement", { handler: label }),
            source: `${ctx.name}/${h.name}`,
            ...(st.origin ? { origin: st.origin } : {}),
          });
          return;
        }
        const where = st.kind === "expr-let" ? `let '${writtenName(st)}'` : st.kind;
        walkWorkflowStmtChildren(st, { expr: (root) => walkExprDeep(root, visitIn(where)) });
      });
    }
    if (h.returnValue) walkExprDeep(h.returnValue, visitIn("return"));
    for (const [name, where] of unknown) {
      diags.push({
        severity: "error",
        code: "loom.handler-unknown-name",
        message: diagMessage("loom.handler-unknown-name", {
          handler: label,
          where,
          name,
          reason: projectionNames.has(name)
            ? ctx.projections.some((p) => p.name === name)
              ? `a projection, which a handler reads as '${name}.get(…)' or '${name}.all()' bound to a 'let'`
              : "a projection of another context, which a handler cannot load — it is read through its own GET endpoint"
            : foreignRepos.has(name)
              ? `a repository of context '${foreignRepos.get(name)}', which a handler of '${ctx.name}' cannot reach`
              : "not declared anywhere in the model",
        }),
        source: `${ctx.name}/${h.name}`,
      });
    }
  }
}

// A workflow `function` is emitted as a per-workflow-scoped MODULE helper (a
// workflow body is not a class), so it has no `this` at its emission site: it
// must be pure over its PARAMETERS and may not read the workflow's own state
// fields.  A body that references `this` / a state field would render an
// undefined `this` at module scope, so reject it here
// (`loom.workflow-function-uses-state`).  Pass the value in as a parameter
// instead.  (Sibling workflow-function calls are fine — they are module helpers
// too.)
function validateWorkflowFunctions(wf: WorkflowIR, diags: LoomDiagnostic[], ctxName: string): void {
  const readsState = (node: ExprIR): boolean =>
    node.kind === "this" ||
    (node.kind === "ref" &&
      (node.refKind === "this-prop" ||
        node.refKind === "this-vo-prop" ||
        node.refKind === "this-derived"));
  for (const fn of wf.functions ?? []) {
    let usesState = false;
    const visit = (node: ExprIR): void => {
      if (readsState(node)) usesState = true;
    };
    // Both forms: the expression body, or every expression reachable from the
    // pure block body's statements (let / precondition / return).
    if ("expr" in fn.body) walkExprDeep(fn.body.expr, visit);
    else for (const s of fn.body.stmts) walkStmtExprsDeep(s, visit);
    if (usesState) {
      diags.push({
        severity: "error",
        code: "loom.workflow-function-uses-state",
        message: diagMessage("loom.workflow-function-uses-state", {
          ctxName,
          name: wf.name,
          fnName: fn.name,
        }),
        source: `${ctxName}/${wf.name}`,
        origin: wf.origin,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// UNHOISTABLE REPOSITORY READS — `loom.workflow-inline-repository-call`.
//
// A workflow / handler body binds a repository read through a `repo-let` /
// `repo-run` `WorkflowStmtIR`, which carries the repository as a STRING field
// (`repoName`) — and every backend derives the repositories to instantiate
// from those statement kinds.  A read written inside an expression (a `return`
// value, a `precondition`, an `emit` field, a `for` iterable, another read's
// argument) is lowered as such a `let` hoisted ahead of its statement
// (`src/ir/lower/hoist-reads.ts`), so it compiles like the `let` spelling.
//
// Hoisting is only sound where the statement evaluates the read
// unconditionally.  Inside a lambda (whose parameter the read may name), on the
// right of `&&` / `||` / `??`, in a `?:` branch or in a `match` arm, running
// the read ahead of the statement would run it where the source does not — a
// `get` that throws on a miss.  Such a read is left in the expression, where
// the repository name resolves to nothing (`ref` with `refKind: "unknown"`):
// no repository is instantiated and every backend renders the unresolved
// receiver verbatim (node `(Items).every(this.qty > n)` for a criterion
// `all(…)`, read as the collection quantifier).  So it is refused here.
//
// SCOPE.  The gate keys on a bare `ref` that (a) did not resolve
// (`refKind: "unknown"`, so a param / let / state field shadowing the name is
// never flagged) and (b) names a repository declared in THIS context.  A bound
// read is structurally invisible to the walk — its repository lives in
// `repoName`, a string, not in any child expression.  A repository of ANOTHER
// context is the cross-context workflow-access hole, with its own gate.
// ---------------------------------------------------------------------------

/** A body that lowers to `WorkflowStmtIR` plus an answered value, with the
 *  label and source its diagnostics carry. */
interface LabeledBody {
  where: string;
  source: string;
  origin?: LoomDiagnostic["origin"];
  statements: readonly WorkflowStmtIR[];
  returnValue?: ExprIR;
}

/** Every workflow body that lowers to `WorkflowStmtIR`, with a label for the
 *  diagnostic.  `wf.statements` is a facade over the primary create, so the
 *  creates are read from `wf.creates` to avoid reporting the primary twice.
 *
 *  Named distinctly from the unlabeled, statements-only `workflowBodies`
 *  below (used by {@link validateWorkflowBody}'s per-body loop) — same
 *  underlying facade, different shape for a different caller. */
function workflowBodiesLabeled(wf: WorkflowIR): { label: string; statements: WorkflowStmtIR[] }[] {
  return [
    ...wf.creates.map((c) => ({
      label: c.name === null ? "create" : `create ${c.name}`,
      statements: c.statements,
    })),
    ...(wf.subscriptions ?? []).map((s) => ({ label: `on(${s.event})`, statements: s.statements })),
  ];
}

/** `loom.workflow-inline-repository-call` over a workflow's bodies — see the
 *  header note above. */
function validateWorkflowInlineRepoCalls(
  ctx: BoundedContextIR,
  wf: WorkflowIR,
  diags: LoomDiagnostic[],
): void {
  const answers = new Map(wf.creates.map((c) => [c.statements, c.returnValue] as const));
  validateInlineRepoReads(
    ctx,
    workflowBodiesLabeled(wf).map((b) => ({
      where: `workflow '${wf.name}' ${b.label}`,
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
      statements: b.statements,
      returnValue: answers.get(b.statements),
    })),
    diags,
  );
}

/** `loom.workflow-inline-repository-call` over a context's command / query
 *  handler bodies — see the header note above. */
export function validateHandlerInlineRepoCalls(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  const bodies: LabeledBody[] = [
    ...(ctx.commandHandlers ?? []).map((h) => ({
      where: `commandHandler '${h.name}'`,
      source: `${ctx.name}/${h.name}`,
      statements: h.statements,
      returnValue: h.returnValue,
    })),
    ...(ctx.queryHandlers ?? []).map((h) => ({
      where: `queryHandler '${h.name}'`,
      source: `${ctx.name}/${h.name}`,
      statements: h.statements,
      returnValue: h.returnValue,
    })),
  ];
  validateInlineRepoReads(ctx, bodies, diags);
}

/** `loom.workflow-load-array-unsupported` over every body that can bind a bare
 *  repository list read outside a workflow: command / query handlers (a
 *  `repo-let` statement) and `domainService` operations (a `repo-read` call).
 *  `Repo.all()` with no criterion reads the whole table, and no repository
 *  emits an unbounded load to run it (the implicit relational `all()` is
 *  paged).  The rows of a list come from `Repo.all(<Criterion>(…))`, which runs
 *  a retrieval every backend emits.
 *
 *  Admitted: the run a `paged` query handler returns, which pages through the
 *  aggregate's own list read (`loom.paged-query-handler-shape` owns its shape);
 *  and a read over an event-log or document-shape aggregate, which lists in
 *  memory with no SQL page to bound. */
export function validateBareListReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const pagedInSql = (aggName: string): boolean => {
    const agg = ctx.aggregates.find((a) => a.name === aggName);
    return !agg || pagedListIsSingleTable(agg);
  };
  const retrievals = new Set(ctx.retrievals.map((r) => r.name));
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    // `all(<Ref>)` whose reference is no criterion lowers to a run of a
    // retrieval of that name; an undeclared one has no repository method.
    for (const top of h.statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind !== "repo-run" || st.synthCriterion) return;
        if (retrievals.has(st.retrievalName)) return;
        diags.push({
          severity: "error",
          code: "loom.workflow-run-unknown-retrieval",
          message: diagMessage("loom.workflow-run-unknown-retrieval", {
            owner: h.name,
            repoName: st.aggName,
            retrievalName: retrievalBaseName(st.retrievalName, st),
          }),
          source: `${ctx.name}/${h.name}`,
        });
      });
    }
    const pagedRun = h.returnType && pagedReturn(h.returnType) ? pagedRunStmt(h) : undefined;
    for (const top of h.statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind !== "repo-let" || st.op !== "select-many" || st === pagedRun) return;
        if (!pagedInSql(st.aggName)) return;
        diags.push({
          severity: "error",
          code: "loom.workflow-load-array-unsupported",
          message: diagMessage("loom.workflow-load-array-unsupported#handler", {
            aggName: st.aggName,
          }),
          source: `${ctx.name}/${h.name}`,
          ...(h.origin ? { origin: h.origin } : {}),
        });
      });
    }
  }
  eachContextBody(ctx, {}, (b) => {
    if (b.kind !== "domain-service" || b.form !== "stmts") return;
    const op = b.decl;
    const svc = b.source.split("/")[1];
    for (const top of b.stmts) {
      walkStmtExprsDeep(top, (e) => {
        if (e.kind !== "call" || e.callKind !== "repo-read") return;
        const read = e.repoRead;
        // A read with a `retrievalName` runs that retrieval; a declared find
        // keeps its own name.
        if (
          read.op !== "select-many" ||
          read.method !== repoVerbMethod("all") ||
          read.retrievalName
        )
          return;
        if (!pagedInSql(read.aggregate)) return;
        diags.push({
          severity: "error",
          code: "loom.workflow-load-array-unsupported",
          message: diagMessage("loom.workflow-load-array-unsupported#domain-service", {
            where: `domainService '${svc}' operation '${op.name}'`,
            repoName: read.repo,
          }),
          source: `${ctx.name}/${svc}.${op.name}`,
          ...(op.origin ? { origin: op.origin } : {}),
        });
      });
    }
  });
}

/** The statement checks a command / query handler body shares with a workflow
 *  body (`validateWorkflowStatements`): a call on a name bound to no row, a
 *  call of a `private` operation, a criterion of the wrong type or with the
 *  wrong arguments, and a loop over no row list.  A handler's other mistakes
 *  have handler checks of their own, so only these codes are kept. */
const HANDLER_STATEMENT_CODES: ReadonlySet<string> = new Set([
  "loom.workflow-unknown-binding",
  "loom.workflow-foreach-unknown-binding",
  "loom.workflow-foreach-source",
  "loom.workflow-private-operation",
  "loom.workflow-unknown-repository-method",
  "loom.findall-criterion-mismatch",
  "loom.findall-criterion-arity",
]);

export function validateHandlerStatements(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const aggsByName = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  const reposByName = new Map(ctx.repositories.map((r) => [r.name, r] as const));
  const eventsByName = new Map(ctx.events.map((e) => [e.name, e] as const));
  eachContextBody(ctx, {}, (b) => {
    if ((b.kind === "command-handler" || b.kind === "query-handler") && b.form === "workflow") {
      const h = b.decl;
      const kind = b.kind === "command-handler" ? "commandHandler" : "queryHandler";
      const found: LoomDiagnostic[] = [];
      validateWorkflowStatements(
        ctx,
        {
          name: h.name,
          owner: `${kind} '${h.name}'`,
          origin: h.origin,
          transactional: false,
          params: h.params,
        },
        [...b.stmts],
        found,
        aggsByName,
        reposByName,
        eventsByName,
        new Map(),
        new Map(),
        () => {},
      );
      // A loop over a read already refused above has no row list to report on.
      const refused = diags.some(
        (d) => d.severity === "error" && d.source === `${ctx.name}/${h.name}`,
      );
      for (const d of found) {
        if (!HANDLER_STATEMENT_CODES.has(d.code ?? "")) continue;
        if (refused && d.code === "loom.workflow-foreach-source") continue;
        diags.push({ ...d, code: d.code });
      }
    }
  });
}

/** What `Agg.create(…)` takes: the create-input fields, or, on an event-sourced
 *  aggregate, the create action's params (its factory runs that action). */
function createCallInput(agg: AggregateIR): {
  inputFields: string[];
  omittable: ReadonlySet<string>;
} {
  if (agg.persistedAs !== "eventLog") {
    return {
      inputFields: createInputFields(agg).map((f) => f.name),
      omittable: omittableCreateInputs(agg),
    };
  }
  const params = agg.creates?.[0]?.params ?? [];
  return {
    inputFields: params.map((p) => p.name),
    omittable: new Set(params.filter((p) => !isRequiredCreateInput(p)).map((p) => p.name)),
  };
}

/** The contract a `let x = Agg.create(…)` owes, wherever it sits — a workflow
 *  body or a command / query handler: the aggregate has a factory, every
 *  required create input is supplied and, in a workflow body, no other field is
 *  passed. */
function checkCreateCallContract(
  ctx: BoundedContextIR,
  st: Extract<WorkflowStmtIR, { kind: "factory-let" }>,
  agg: AggregateIR,
  where: {
    owner: { name: string; origin?: import("../../types/origin.js").OriginRef };
    ownerKind: "workflow" | "handler";
  },
  diags: LoomDiagnostic[],
): void {
  const wf = where.owner;
  // A workflow `Agg.create(…)` invokes the canonical create,
  // which is parameterized by the aggregate's *create-input* fields
  // — `forCreateInput` drops the server-populated roles
  // (`managed`/`token`/`internal`) and the required subset further
  // drops fields the client may omit (optional, `= default`, bare
  // `bool`).  Validate against that contract, the same set the
  // backends' create-call emitters consume, rather than the raw
  // field list: a `managed` timestamp is neither required here nor a
  // legal argument (passing one would fail the backend create-call).
  // The aggregate may have no `create` AT ALL.  An invariant that reaches
  // outside the create input makes it non-constructible (`isConstructible`),
  // and every backend then CORRECTLY emits no `static create(...)` — while
  // this workflow's emitter goes on emitting `Agg.create(…)` against it
  // (`http/workflows.ts(46,23): TS2551: Property 'create' does not exist on
  // type 'typeof Order'. Did you mean '_create'?`).  Checked before the
  // field contract: when there is no factory, arguing about its arguments
  // is noise.
  if (!isConstructible(agg)) {
    const blocking = constructionBlockingInvariants(agg);
    diags.push({
      severity: "error",
      code: "loom.create-call-not-constructible",
      message: diagMessage("loom.create-call-not-constructible", {
        agg: agg.name,
        blocking:
          blocking.length > 0
            ? `  Its invariant${blocking.length === 1 ? "" : "s"} ${blocking
                .map((x) => `\`${x}\``)
                .join(", ")} reach${blocking.length === 1 ? "es" : ""} outside the create input.`
            : "",
      }),
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
    });
    return;
  }
  const { inputFields, omittable } = createCallInput(agg);
  const provided = new Set(st.fields.map((f) => f.name));
  // `ignoring X`: what X would have stamped is the caller's to supply.
  const imported = checkIgnoredStamps(ctx, st, agg, where, diags);
  const required = inputFields.filter((n) => !omittable.has(n) && !imported.includes(n));
  const missingImports = imported.filter((n) => !provided.has(n));
  if (missingImports.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.ignoring-create-missing-field",
      message: diagMessage("loom.ignoring-create-missing-field", {
        name: wf.name,
        aggName: st.aggName,
        fields: missingImports.map((f) => `'${f}'`).join(", "),
      }),
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
    });
  }
  for (const r of required) {
    if (!provided.has(r)) {
      diags.push({
        severity: "error",
        code: "loom.workflow-create-missing-field",
        message:
          where.ownerKind === "workflow"
            ? diagMessage("loom.workflow-create-missing-field", {
                name: wf.name,
                aggName: st.aggName,
                r,
              })
            : diagMessage("loom.workflow-create-missing-field#handler", {
                name: wf.name,
                aggName: st.aggName,
                r,
              }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
    }
  }
  // A `has handlers` macro body passes every member of its command record,
  // which the factory call drops; only a workflow body is held to the set.
  if (where.ownerKind !== "workflow") return;
  const allowed = new Set([...inputFields, ...imported]);
  for (const p of provided) {
    if (!allowed.has(p)) {
      diags.push({
        severity: "error",
        code: "loom.workflow-create-unknown-field",
        message: diagMessage("loom.workflow-create-unknown-field", {
          name: wf.name,
          aggName: st.aggName,
          p,
          suggestion: nearestName(p, allowed),
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
    }
  }
}

/** The `ignoring` clause on a create: every name is a capability that stamps
 *  the aggregate, never the tenant's, and the aggregate keeps a row to write.
 *  Returns the fields the caller has to supply in the stamps' place. */
function checkIgnoredStamps(
  ctx: BoundedContextIR,
  st: Extract<WorkflowStmtIR, { kind: "factory-let" }>,
  agg: AggregateIR,
  where: { owner: { name: string; origin?: import("../../types/origin.js").OriginRef } },
  diags: LoomDiagnostic[],
): string[] {
  if (!ignoresStamps(st)) return [];
  const at = { source: `${ctx.name}/${where.owner.name}`, origin: where.owner.origin };
  const stamping = stampingCapabilities(agg);
  const noStamp = (cap: string): void => {
    diags.push({
      severity: "error",
      code: "loom.ignoring-create-no-stamp",
      message: diagMessage("loom.ignoring-create-no-stamp", {
        name: where.owner.name,
        aggName: agg.name,
        cap,
        stamping: stamping
          .filter((c) => c !== UNIGNORABLE_STAMP_CAPABILITY)
          .map((c) => `'${c}'`)
          .join(", "),
      }),
      ...at,
    });
  };
  for (const cap of st.bypassCaps ?? []) {
    if (cap === UNIGNORABLE_STAMP_CAPABILITY) {
      diags.push({
        severity: "error",
        code: "loom.ignoring-create-tenant",
        message: diagMessage("loom.ignoring-create-tenant", {
          name: where.owner.name,
          aggName: agg.name,
          cap,
        }),
        ...at,
      });
    } else if (!stamping.includes(cap)) noStamp(cap);
  }
  if (st.bypassAll && importedStampFields(agg, st).length === 0) {
    noStamp("*");
  }
  if (agg.persistedAs === "eventLog") {
    diags.push({
      severity: "error",
      code: "loom.ignoring-create-event-log",
      message: diagMessage("loom.ignoring-create-event-log", {
        name: where.owner.name,
        aggName: agg.name,
      }),
      ...at,
    });
  }
  return importedStampFields(agg, st);
}

/** {@link checkCreateCallContract} over the command / query handler bodies, at
 *  any depth. */
export function validateHandlerCreateCalls(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const aggsByName = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    for (const top of h.statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind !== "factory-let") return;
        const agg = aggsByName.get(st.aggName);
        if (agg) checkCreateCallContract(ctx, st, agg, { owner: h, ownerKind: "handler" }, diags);
      });
    }
  }
}

function validateInlineRepoReads(
  ctx: BoundedContextIR,
  bodies: readonly LabeledBody[],
  diags: LoomDiagnostic[],
): void {
  if (ctx.repositories.length === 0) return;
  const repoAgg = new Map(ctx.repositories.map((r) => [r.name, r.aggregateName] as const));
  for (const body of bodies) {
    // One diagnostic per repository per body — a body reaching the same
    // repository inline twice states the same problem once.  The method is
    // remembered from the first mention so the suggested rewrite can echo the
    // call the author actually wrote; a bare mention (`precondition Assets`)
    // leaves it undefined.
    const flagged = new Map<string, string | undefined>();
    const note = (repoName: string, method: string | undefined): void => {
      if (!flagged.has(repoName)) flagged.set(repoName, method);
    };
    const visit = (e: ExprIR): void => {
      // `walkExprDeep` visits a node before its children, so the enclosing
      // `method-call` is seen (and records its method) ahead of the bare
      // receiver `ref` below.
      if (
        e.kind === "method-call" &&
        e.receiver.kind === "ref" &&
        e.receiver.refKind === "unknown" &&
        repoAgg.has(e.receiver.name)
      ) {
        note(e.receiver.name, e.member);
      } else if (e.kind === "ref" && e.refKind === "unknown" && repoAgg.has(e.name)) {
        note(e.name, undefined);
      }
    };
    for (const st of body.statements) walkWorkflowStmtExprsDeep(st, visit);
    walkExprDeep(body.returnValue, visit);
    for (const [repoName, method] of flagged) {
      diags.push({
        severity: "error",
        code: "loom.workflow-inline-repository-call",
        message: diagMessage("loom.workflow-inline-repository-call", {
          where: body.where,
          repoName,
          call: `${repoName}.${method ?? repoOpVerb("load")}(…)`,
          binding: lowerFirst(repoAgg.get(repoName) as string),
        }),
        source: body.source,
        ...(body.origin ? { origin: body.origin } : {}),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// UNRESOLVED NAMES — `loom.workflow-unknown-name`.
//
// A name in a workflow body that lowering could not resolve stays a `ref` with
// `refKind: "unknown"`, and every backend's expression renderer prints it
// VERBATIM.  The gate used to look only at a `precondition` / `requires` whose
// WHOLE expression was such a bare ref, so the common shape — an unresolved
// RECEIVER, deep inside a `let` — went through.  Claims eval D3:
//
//     projection Seen keyed by p { … }
//     workflow W { create(p: P id) { let s = Seen.byKey(p)  precondition s.at < now() + days(1) } }
//
// validated with zero diagnostics and emitted an undefined receiver on all five
// backends (node `Seen.byKey(p)`, python `Seen`, .NET `Seen.ByKey`, java
// `Seen.byKey`, elixir `seen.by_key`).  The knock-on is worse than the
// receiver: `s` is typed by nothing, so `s.at < now() + days(1)` lost its
// datetime typing and rendered `+` raw.
//
// A workflow reads data only through its own context's REPOSITORIES (a
// let-bound `repo-let` / `repo-run`, which carry the repository as a string,
// not an expression).  A projection is a read model with no repository, so it
// is not loadable from a workflow — it is read through its GET endpoint or a
// page.  The projection case gets its own message naming that, and the
// supported alternative (a local replica aggregate, fed by a correlated
// `create(e: Event) by …` starter, read through its repository).
//
// Every statement at every depth is walked, each statement's OWN expressions
// once (`walkWorkflowStmtChildren` without a nested-statement callback, under
// `walkWorkflowStmtsDeep`).  Names already reported by a more specific gate are
// skipped, so one defect gets one diagnostic:
//   * a repository of THIS context  → `loom.workflow-inline-repository-call`;
//   * a repository of ANOTHER context → `loom.workflow-cross-context-repository`;
//   * the `__bad__` placeholder `let` → `loom.workflow-unrecognised-statement`.
//
// A name that IS a declaration is NOT flagged, even where lowering leaves it
// `refKind: "unknown"`: a factory call whose arguments map onto no record
// (`Category.create(name: x, label)`) lowers to a `method-call` on an
// unresolved `Category` ref, and has its own phase-④ refusal
// (`loom.create-args`).  Only a name that binds to NOTHING
// model-wide — or to a projection — is a defect here.
// ---------------------------------------------------------------------------

/** Every name a workflow body may legitimately mention as a type / receiver:
 *  every declaration in every context (aggregates and their parts, value
 *  objects, enums, events, payloads, repositories, workflows, criteria,
 *  retrievals, domain services, channels, handlers) plus the root-level ones.
 *  Projections are deliberately absent — they are the D3 case. */
function declaredTypeNames(
  allCtxs: readonly BoundedContextIR[],
  rootDeclNames: readonly string[],
): ReadonlySet<string> {
  const out = new Set<string>(rootDeclNames);
  const add = (xs: readonly { name: string }[] | undefined): void => {
    for (const x of xs ?? []) out.add(x.name);
  };
  for (const c of allCtxs) {
    add(c.aggregates);
    for (const a of c.aggregates) add(a.parts);
    add(c.valueObjects);
    add(c.siblingValueObjects);
    add(c.enums);
    add(c.siblingEnums);
    add(c.events);
    add(c.payloads);
    add(c.repositories);
    add(c.workflows);
    add(c.criteria);
    add(c.retrievals);
    add(c.domainServices);
    add(c.channels);
    add(c.commandHandlers);
    add(c.queryHandlers);
  }
  return out;
}

function validateWorkflowUnresolvedNames(
  ctx: BoundedContextIR,
  wf: WorkflowIR,
  foreignRepos: ReadonlyMap<string, string>,
  projectionNames: ReadonlySet<string>,
  declaredNames: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  const ownRepos = new Set(ctx.repositories.map((r) => r.name));
  // One diagnostic per name per workflow — reaching `Seen` from two bodies is
  // one thing to fix.
  const flagged = new Set<string>();
  for (const body of workflowBodiesLabeled(wf)) {
    for (const top of body.statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind === "expr-let" && st.name === "__bad__") return;
        walkWorkflowStmtChildren(st, {
          expr: (root) =>
            walkExprDeep(root, (e) => {
              if (e.kind !== "ref" || e.refKind !== "unknown") return;
              if (ownRepos.has(e.name) || foreignRepos.has(e.name)) return;
              if (declaredNames.has(e.name)) return;
              if (flagged.has(e.name)) return;
              flagged.add(e.name);
              const kind = st.kind === "expr-let" ? `let '${writtenName(st)}'` : st.kind;
              diags.push({
                severity: "error",
                code: "loom.workflow-unknown-name",
                message: projectionNames.has(e.name)
                  ? diagMessage("loom.workflow-unknown-name#projection-receiver", {
                      name: wf.name,
                      where: body.label,
                      kind,
                      projection: e.name,
                    })
                  : diagMessage("loom.workflow-unknown-name", {
                      name: wf.name,
                      kind,
                      exprName: e.name,
                    }),
                source: `${ctx.name}/${wf.name}`,
                origin: wf.origin,
              });
            }),
        });
      });
    }
  }
}

// Workflow create-declaration well-formedness (workflow-and-applier.md A2-S5f,
// validation rules 21–23).  A workflow may declare several `create` starters —
// one per entry point.  These checks keep that set unambiguous so the runtime
// can route a command (or inbound event) to exactly one starter, and so the
// deprecated `params`/`statements` facade has a single, well-defined primary
// create to project from (it picks the unnamed command-triggered create).
//
//   - rule 21 (`loom.canonical-create-duplicate-workflow`) — at most one
//     unnamed (canonical) create; extra entry points must be named.
//   - rule 22 (`loom.create-name-conflict-workflow`)       — no two creates
//     share a name.
//   - rule 23 (`loom.event-create-overlap-workflow`)       — no two
//     event-triggered creates start on the same event.
//
// Rule 24 (create-vs-on correlation agreement) is not a check of its own: an
// event-triggered create's `by` clause is validated against the single
// correlation field by `validateWorkflowCorrelation`, exactly like a reactor,
// so a `create` and an `on` for one event necessarily agree.  (Both rules 23
// and 24 are now expressible: `CreateIR.eventRef` / `correlation` are derived
// for event-triggered creates.)
// -------------------------------------------------------------------------
// M-T5.34 — the two workflow rulings (#2864 D5 and G2).
//
// The packet's third command-side ruling (#2850 case (B)) is NOT here: it
// landed independently on `main` as `loom.workflow-create-correlation-unsupplied`
// (above), with a better rule than this packet had drafted — it also accepts a
// `<corr> := <param>` assignment and only fires when the body touches own
// state.  Nothing was kept from the draft.
// -------------------------------------------------------------------------

// G2.  A workflow with `on(…)` reactors and no `create(…)` starter compiles
// clean and is a runtime no-op forever: nothing ever inserts a correlation row,
// so every inbound event misses the load and logs `event_unrouted`.  The
// create-less workflow still emits an empty POST route that logs
// `workflow_started` / `workflow_completed` and inserts nothing, which is why
// the shape looks alive from the outside.
//
// Sibling of `loom.reactor-event-uncarried` (same class of check, different
// cause: there the event reaches no channel, here it reaches no instance).
// Kept independent of the correlation rules deliberately — this fires on the
// STRUCTURE (reactors, no starter) and needs no correlation field to be
// decidable, so it still lands on a workflow that is also missing one.
function validateWorkflowStarter(wf: WorkflowIR, diags: LoomDiagnostic[], ctxName: string): void {
  const reactors = wf.subscriptions ?? [];
  if (reactors.length === 0) return;
  if ((wf.creates ?? []).length > 0) return;
  // A workflow with no state keeps no instance: its reactors run directly, so
  // there is nothing for a starter to bring into being.
  if (isStatelessWorkflow(wf)) return;
  // An `eventSourced` workflow folds its state from the stream via `apply(…)`
  // rather than from a persisted row — but it still needs a starter to bring an
  // instance into being, so the rule is the same.  (Its appliers are not
  // starters: `apply` folds an event into an instance that must already exist.)
  diags.push({
    severity: "error",
    code: "loom.reactor-without-starter",
    message: diagMessage("loom.reactor-without-starter", {
      name: wf.name,
      reactors: reactors.map((r) => `on(${r.event})`).join(", "),
    }),
    source: `${ctxName}/${wf.name}`,
    origin: wf.origin,
  });
}

function validateWorkflowCreates(wf: WorkflowIR, diags: LoomDiagnostic[], ctxName: string): void {
  const src = `${ctxName}/${wf.name}`;
  const creates = wf.creates ?? [];

  // rule 21 — at most one canonical (unnamed) create.
  const canonical = creates.filter((c) => c.name === null);
  if (canonical.length > 1) {
    diags.push({
      severity: "error",
      code: "loom.canonical-create-duplicate-workflow",
      message: diagMessage("loom.canonical-create-duplicate-workflow", {
        name: wf.name,
        length: canonical.length,
      }),
      source: src,
      origin: wf.origin,
    });
  }

  // An event-typed parameter is legal in one shape only: the sole parameter of
  // a `by`-routed create, which subscribes to the event.  Without `by` the
  // create is a command: its route takes the event as the request body, so any
  // caller can forge it and the real event never starts anything.  With `by`
  // beside other parameters nothing subscribes and no route is emitted.
  for (const c of creates) {
    const param = c.params.find((p) => eventTypeName(p.type) !== undefined);
    if (!param) continue;
    if (c.triggerKind === "event" && c.eventRef && c.params.length === 1) continue;
    const event = eventTypeName(param.type);
    const create = c.name ?? "create";
    const name = param.name;
    diags.push({
      severity: "error",
      code: "loom.workflow-create-event-param",
      message:
        c.triggerKind === "command"
          ? diagMessage("loom.workflow-create-event-param", {
              name: wf.name,
              create,
              param: name,
              event,
            })
          : diagMessage("loom.workflow-create-event-param#not-sole", {
              name: wf.name,
              create,
              param: name,
              event,
            }),
      source: src,
      origin: wf.origin,
    });
  }

  // rule 22 — no two creates share a name.
  const nameCounts = new Map<string, number>();
  for (const c of creates) {
    if (c.name === null) continue;
    nameCounts.set(c.name, (nameCounts.get(c.name) ?? 0) + 1);
  }
  for (const [name, count] of nameCounts) {
    if (count > 1) {
      diags.push({
        severity: "error",
        code: "loom.create-name-conflict-workflow",
        message: diagMessage("loom.create-name-conflict-workflow", {
          name: wf.name,
          count,
          name2: name,
        }),
        source: src,
        origin: wf.origin,
      });
    }
  }

  // rule 23 — no two event-triggered creates start on the same event.  The
  // runtime allocates one workflow instance per inbound event, so two starters
  // on the same event leave it unable to choose which to allocate.  (Now
  // checkable: `CreateIR.eventRef` is derived for event-triggered creates.)
  const eventCreateCounts = new Map<string, number>();
  for (const c of creates) {
    if (c.triggerKind === "event" && c.eventRef) {
      eventCreateCounts.set(c.eventRef, (eventCreateCounts.get(c.eventRef) ?? 0) + 1);
    }
  }
  for (const [event, count] of eventCreateCounts) {
    if (count > 1) {
      diags.push({
        severity: "error",
        code: "loom.event-create-overlap-workflow",
        message: diagMessage("loom.event-create-overlap-workflow", { name: wf.name, count, event }),
        source: src,
        origin: wf.origin,
      });
    }
  }
}

/** The event a parameter type carries, looking through `?` and `[]`. */
function eventTypeName(t: TypeIR): string | undefined {
  if (t.kind === "optional") return eventTypeName(t.inner);
  if (t.kind === "array") return eventTypeName(t.element);
  return t.kind === "entity" && t.declKind === "event" ? t.name : undefined;
}

/** The resolved type a `by <expr>` correlation expression yields — a member
 *  access carries `memberType`, a bare ref carries `type`. */
function correlationExprType(e: ExprIR): TypeIR | undefined {
  if (e.kind === "member") return e.memberType;
  if (e.kind === "ref") return e.type;
  return undefined;
}

const idTarget = (t: TypeIR | undefined): string | undefined =>
  t && t.kind === "id" ? t.targetName : undefined;

// Correlation-field rules (workflow-and-applier.md A2-S2 + A2-S3).  A workflow
// with event consumers — `on(e: Event)` reactors *and* event-triggered
// `create(e: Event) by` starters — routes each inbound event to exactly one
// id-shaped state field, the correlation field.
//
//   - rule 10 (`loom.workflow-correlation-required`) — no id-shaped field.
//   - rule 19 (`loom.correlation-field-ambiguous`)   — more than one.
//   - rule 12 (`loom.correlation-type-mismatch`)     — a `by <expr>` yields a
//     value of a different id type than the correlation field.
//   - (`loom.correlation-uninferrable`) — a consumer omits `by`: every event
//     entry of a stateful workflow names its key.
//
// Applying these uniformly to reactors AND event-creates also subsumes rule 24
// (create-vs-on correlation agreement): both are checked against the same
// correlation field, so a `create` and an `on` for one event necessarily agree.
//
// An `eventSourced` workflow needs the correlation field even with NO event
// consumers: it is the key of the workflow's event stream — every backend
// appends to and folds `stream_id = <correlation field>`, and the instance read
// surface (`/<wf>/instances/{id}`) is addressed by it.  With no (or more than
// one) id-shaped field there is no stream key and no instance to address, so
// nothing sound can be emitted: the .NET / Java / Elixir ES emitters need the
// key's id class, and a node / python rendering without it would be a plain
// command route that silently drops the declared state and `apply` blocks.
// So rules 10 + 19 apply to it uniformly.
function validateWorkflowCorrelation(
  ctx: BoundedContextIR,
  wf: WorkflowIR,
  diags: LoomDiagnostic[],
  allEvents?: EventIR[],
): void {
  // Unified event-consumer list: `on` reactors + event-triggered creates.  Each
  // carries the subscribed event, its optional `by <expr>` routing, and a label
  // for diagnostics.
  const stateless = isStatelessWorkflow(wf);
  const src = `${ctx.name}/${wf.name}`;
  // A `create` that takes an event but has no `by` lowers as a command: a
  // public route anyone can post a forged event to.
  for (const c of wf.creates ?? []) {
    if (c.triggerKind !== "command") continue;
    const eventParam = c.params.find(
      (p) =>
        p.type.kind === "entity" &&
        (allEvents ?? ctx.events).some((e) => e.name === (p.type as { name: string }).name),
    );
    if (!eventParam) continue;
    diags.push({
      severity: "error",
      source: src,
      origin: wf.origin,
      code: "loom.workflow-event-create-without-by",
      message: diagMessage("loom.workflow-event-create-without-by", {
        name: wf.name,
        param: eventParam.name,
        event: (eventParam.type as { name: string }).name,
      }),
    });
  }
  if (stateless) {
    // A stateless workflow has no instance, so everything that addresses one is
    // refused by name rather than silently ignored.
    const base = { severity: "error" as const, source: src, origin: wf.origin };
    if (wf.eventSourced) {
      diags.push({
        ...base,
        code: "loom.workflow-correlation-required",
        message: diagMessage("loom.workflow-correlation-required#stateless-event-sourced", {
          name: wf.name,
        }),
      });
    }
    for (const s of wf.subscriptions ?? []) {
      if (!s.correlation) continue;
      diags.push({
        ...base,
        code: "loom.workflow-correlation-required",
        message: diagMessage("loom.workflow-correlation-required#stateless-by", {
          name: wf.name,
          label: `on(${s.event})`,
        }),
      });
    }
    if (loweredWorkflow(wf).instanceReadGate) {
      diags.push({
        ...base,
        code: "loom.workflow-gate-not-current-user",
        message: diagMessage("loom.workflow-gate-not-current-user#stateless", { name: wf.name }),
      });
    }
  }
  const consumers: { event: string; correlation?: ExprIR; label: string }[] = [
    // A stateless workflow's reactors address no instance: they are not
    // routing consumers.
    ...(stateless ? [] : (wf.subscriptions ?? [])).map((s) => ({
      event: s.event,
      correlation: s.correlation,
      label: `on(${s.event})`,
    })),
    ...(wf.creates ?? [])
      .filter((c) => c.triggerKind === "event" && !!c.eventRef)
      .map((c) => ({
        event: c.eventRef as string,
        correlation: c.correlation,
        label: `create(${c.eventBinding ?? "_"}: ${c.eventRef})`,
      })),
  ];
  const eventSourced = wf.eventSourced === true && !stateless;
  if (consumers.length === 0 && !eventSourced) return;
  const idFields = (wf.stateFields ?? []).filter((f) => f.type.kind === "id");
  // Which requirement the field serves, for the message: routing inbound
  // events (any consumer) or keying the event stream (eventSourced only).
  const why = consumers.length > 0 ? "consumers" : "stream";
  if (idFields.length === 0) {
    diags.push({
      severity: "error",
      message: diagMessage("loom.workflow-correlation-required", { name: wf.name, why }),
      source: src,
      origin: wf.origin,
      code: "loom.workflow-correlation-required",
    });
    return;
  }
  if (idFields.length > 1) {
    diags.push({
      severity: "error",
      message: diagMessage("loom.correlation-field-ambiguous", {
        name: wf.name,
        length: idFields.length,
        idFields: idFields.map((f) => f.name).join(", "),
        why,
      }),
      source: src,
      origin: wf.origin,
      code: "loom.correlation-field-ambiguous",
    });
    return;
  }
  // Exactly one correlation field — type-check each consumer's routing.
  const corr = idFields[0];
  const corrTarget = idTarget(corr.type);
  for (const sub of consumers) {
    if (sub.correlation) {
      const byTarget = idTarget(correlationExprType(sub.correlation));
      if (byTarget !== corrTarget) {
        diags.push({
          severity: "error",
          message: diagMessage("loom.correlation-type-mismatch", {
            name: wf.name,
            label: sub.label,
            byTarget: byTarget ? `'${byTarget} id'` : "a non-id value",
            corrName: corr.name,
            corrTarget,
          }),
          source: src,
          origin: wf.origin,
          code: "loom.correlation-type-mismatch",
        });
      }
    } else {
      // Every event entry of a stateful workflow says which instance it
      // goes to (ruling 184): a field-name match is not a key.
      diags.push({
        severity: "error",
        message: diagMessage("loom.correlation-uninferrable", {
          name: wf.name,
          label: sub.label,
          corrName: corr.name,
        }),
        source: src,
        origin: wf.origin,
        code: "loom.correlation-uninferrable",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Own-state addressability (F58 / M-T6.62 — the case #2850 deferred).
//
// Workflow `Property` members are SAGA STATE: they live in a persisted
// correlation row keyed by the workflow's one id-shaped state field, and every
// backend renders a body that touches them against that LOADED row
// (`thisName: "state"`).  A command create that names no key has no such row,
// so the body falls back to the default `this` receiver — unbound in a Hono
// module-scope arrow (TS2683), on a .NET/Java handler class with no such
// member, in a module-level python `async def`, and inside an Elixir
// `with`-chain.
//
// `commandCreateCorrelationParam` (ir/util/workflow-own-state.ts) is the single
// rule both halves read: the key is the param NAMED for the correlation field,
// else the param a `<corr> := <param>` statement assigns it from.  This check is
// its exact complement — everything that rule cannot address, and that would
// therefore render unbound, is refused here rather than emitted:
//
//   loom.workflow-create-correlation-unsupplied           no such param
//   loom.workflow-create-correlation-unsupplied#payload   the key is a FIELD of
//       a payload-typed param (`create(c: FileClaim)`, reported on #2850).
//       Refused rather than followed one level down, for two reasons: the
//       emitters would render `c.<corr>` against a param that has no wire
//       contract yet (it emits `z.unknown()`, so the key would be
//       `unknown`-typed and node still would not compile — that half is
//       #2886's), and the author has a spelling that works today.
//   loom.workflow-create-correlation-unsupplied#stream    an event-sourced
//       workflow whose create emits an event it folds: without the key the
//       event belongs to no stream and would be lost.
//
// TWO THINGS DELIBERATELY NOT GATED, named so the silence is not read as a
// claim that they are fine:
//
//   * a workflow with `Property` members and NO id-shaped field at all.  A
//     command create that writes or reads that state is refused by the body
//     vocabulary (`body-effect-vocabulary.ts`): with no row key there is no
//     instance to write to or read from.
//   * a command create whose body does NOT touch own state: it emits fine, but
//     still creates no row, so an `on` reactor for the same key logs
//     `event_unrouted` forever (the reactor path loads, it does not allocate).
//     A row-allocation question, not a receiver-binding one; refusing it would
//     refuse a legitimately stateless command starter.
function validateWorkflowOwnStateAddressable(
  ctx: BoundedContextIR,
  wf: WorkflowIR,
  diags: LoomDiagnostic[],
): void {
  const stateFields = wf.stateFields ?? [];
  if (stateFields.length === 0) return;
  const src = `${ctx.name}/${wf.name}`;
  const idFields = stateFields.filter((f) => f.type.kind === "id");
  if (idFields.length !== 1) return; // 0: see above.  >1: `correlation-field-ambiguous`.
  if (wf.eventSourced) {
    // The stream is keyed like the row: a start that emits an event the
    // workflow folds must name the stream it appends to.
    if (!commandStartAppends(wf) || commandCreateKeyParam(wf)) return;
    diags.push({
      severity: "error",
      message: diagMessage("loom.workflow-create-correlation-unsupplied#stream", {
        name: wf.name,
        corr: idFields[0].name,
      }),
      source: src,
      origin: wf.origin,
      code: "loom.workflow-create-correlation-unsupplied",
    });
    return;
  }
  if (commandCreateCorrelationParam(wf)) return; // addressable — the emitters key on it.

  const corr = idFields[0].name;
  // The primary (facade) create is the one the command route renders.  Only a
  // body that touches own state renders against the instance at all.
  const facade = facadeCreate(wf);
  if (!facade || !workflowBodyUsesOwnState(facade.statements)) return;

  // The reported payload-typed form: a param whose own fields carry a
  // name-match.  Same code, a message that can name the field it found.
  const nested = payloadFieldMatch(ctx, wf, corr);
  diags.push({
    severity: "error",
    message: nested
      ? diagMessage("loom.workflow-create-correlation-unsupplied#payload", {
          name: wf.name,
          corr,
          param: nested.param,
          payload: nested.payload,
        })
      : diagMessage("loom.workflow-create-correlation-unsupplied", {
          name: wf.name,
          corr,
          params: wf.params.length > 0 ? wf.params.map((p) => p.name).join(", ") : "(none)",
        }),
    source: src,
    origin: wf.origin,
    code: "loom.workflow-create-correlation-unsupplied",
  });
}

/** A create param whose PAYLOAD type declares a field named `corr` — the
 *  `create(c: FileClaim)` shape, where the key is one level down.  Returns the
 *  param and payload names so the diagnostic can point at them. */
function payloadFieldMatch(
  ctx: BoundedContextIR,
  wf: WorkflowIR,
  corr: string,
): { param: string; payload: string } | undefined {
  for (const p of wf.params) {
    const t = p.type;
    if (t.kind !== "entity" && t.kind !== "valueobject") continue;
    const payload = ctx.payloads.find((pl) => pl.name === t.name);
    if (payload?.fields.some((f) => f.name === corr)) {
      return { param: p.name, payload: payload.name };
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// CROSS-CONTEXT REPOSITORY READS — `loom.workflow-cross-context-repository`.
//
// A workflow is the ONE construct that legitimately orchestrates several
// aggregates through their repositories — but only the repositories of its OWN
// context.  Nothing said so, and the boundary failed in two DIFFERENT ways for
// the same model shape.
//
// THE MECHANISM.  `lowerWorkflow` (and `ctxAggRepoMaps`, the handler/`on`
// twin) index `reposByName` from `ctx.members` ALONE, so `matchRepoCall`
// DECLINES a foreign repository name.  The `let` therefore never becomes a
// `repo-let` `WorkflowStmtIR` at all — it falls through to the generic
// `expr-let` arm, where `lowerExpr` leaves the unresolved receiver as a `ref`
// with `refKind: "unknown"`.  Three consequences, all of them silent:
//
//   1. the `repo-let` case's own `loom.workflow-unknown-repository` branch is
//      UNREACHABLE for this shape — no `repo-let` node ever reaches it;
//   2. no `repo-let` means no repository is instantiated by the workflow
//      emitters, and the call is not awaited; and
//   3. nothing records a binding, so `bindingAgg` never learns the let's
//      aggregate.
//
// Re-verified 2026-09-13 on a two-context system where `context Dispatch`'s
// `workflow scheduleWorkOrder` reads `context Directory`'s `Technicians`.  The
// two observed behaviours, from ONE root cause:
//
//   - the binding is later used as an op-call receiver (`part.decrement(qty)`)
//     → consequence 3 surfaces as `loom.workflow-unknown-binding`, on the
//       WRONG line (the use, not the `let`) and with wording that reads like a
//       typo'd variable name rather than a context-boundary crossing; while
//   - the binding is only READ (`precondition tech.skills.count > 0`)
//     → NOTHING fires.  `ddd parse` reports 0 errors, `ddd generate system`
//       writes the tree, and node's `api/http/workflows.ts` contains
//
//         const workOrders = new WorkOrderRepository(tx, events);
//         const tech = Technicians.get(assignTo);        // no repo, no await
//         const wo = await workOrders.getById(workOrderId);  // the local sibling
//
//       — `Technicians` is never constructed or imported (`tsc`: "Cannot find
//       name 'Technicians'"), and `.count` renders verbatim because the
//       receiver has no type.  Every backend that runs domain logic renders
//       the same dangling receiver.
//
// So this is one MODEL-level shape no backend supports, not five per-backend
// gaps — the identical call `domain-service-checks.ts` makes for
// `loom.domain-service-cross-context-read` (whose header note this one mirrors):
// reject at the source rather than let five emitters fail five different silent
// ways.  BOTH gates key on the same `foreignRepositoryOwners` map (`shared.ts`).
//
// NOT A DEPLOYMENT QUESTION.  Both repros put both contexts on ONE deployable,
// sharing one database and one transaction, and the read is still broken — the
// name does not resolve at lowering, long before any deployable is considered.
// Supporting it would mean teaching the lowerer, every backend's repository
// wiring, and the per-context directory layouts to cross the boundary, for a
// read that DDD says should cross at the context's public surface anyway.  So
// the gate is context-boundary-shaped, not deployment-shaped.
//
// SCOPE.  A bare `ref` that (a) did not resolve (`refKind: "unknown"`, so a
// param or local shadowing the name is never flagged) and (b) names a
// repository declared in some OTHER context of the model.  Covers EVERY
// workflow body — the primary create, named `create`s and `on`
// reactors — not just the one `validateWorkflowBody` sees.  Defence-in-depth:
// a `repo-let` / `repo-run` / `repo-delete` node that somehow DID carry a
// foreign `repoName` is caught too, so if lowering ever learns to resolve the
// name the gate still stands until a backend can actually emit it.
// ---------------------------------------------------------------------------

/** Every workflow body, with the label naming the member it came from.  The
 *  `statements`/`params` facade on `WorkflowIR` aliases the PRIMARY create, so
 *  iterating `creates` alone covers it without double-reporting.
 *
 *  Named distinctly from {@link workflowBodiesLabeled} above (the
 *  `loom.workflow-inline-repository-call` gate's own label formatting) and
 *  {@link workflowBodies} below (main's unlabeled, statements-only twin used
 *  by {@link validateWorkflowBody}'s per-body loop) — three callers, three
 *  slightly different shapes, not worth unifying at the cost of either
 *  gate's exact wording. */
function workflowBodiesLabeledCrossContext(
  wf: WorkflowIR,
): { label: string; statements: WorkflowStmtIR[] }[] {
  const creates = wf.creates ?? [];
  return [
    ...(creates.length > 0
      ? creates.map((cr) => ({
          label: cr.name ? `create '${cr.name}'` : "create",
          statements: cr.statements,
        }))
      : // Legacy/partial IR with no `creates` — fall back to the facade so the
        // primary body is still scanned.
        [{ label: "create", statements: wf.statements }]),
    ...(wf.subscriptions ?? []).map((s) => ({
      label: `on(${s.event})`,
      statements: s.statements,
    })),
  ];
}

/** `loom.workflow-cross-context-repository` — see the header note above.
 *
 *  Returns the names of the let-bindings poisoned by such a read, so
 *  {@link validateWorkflowBody} can suppress the downstream
 *  `loom.workflow-unknown-binding` cascade: the two variants of this ONE bug
 *  must produce the SAME diagnostic, not a boundary error in one shape and a
 *  misleading binding error in the other. */
function validateWorkflowCrossContextRepositories(
  ctx: BoundedContextIR,
  wf: WorkflowIR,
  foreignRepos: ReadonlyMap<string, string>,
  diags: LoomDiagnostic[],
): ReadonlySet<string> {
  const poisoned = new Set<string>();
  if (foreignRepos.size === 0) return poisoned;
  // One diagnostic per repository per workflow, not per mention — a body
  // reading the same foreign repository twice states one boundary problem.
  const flagged = new Set<string>();
  for (const { label, statements } of workflowBodiesLabeledCrossContext(wf)) {
    for (const st of statements) {
      // (a) the unresolved-receiver residue — the shape that actually occurs.
      walkWorkflowStmtsDeep(st, (inner) => {
        const names = [...refsRead([inner], [], "unknown")].filter((n) => foreignRepos.has(n));
        if (names.length === 0) return;
        // The `let` that bound the broken read — its name is now poisoned, so
        // every later use of it is a symptom, not a separate defect.
        if (inner.kind === "expr-let") poisoned.add(inner.name);
        for (const n of names) report(n, label);
      });
      // (b) defence-in-depth — a resolved repo statement naming a foreign repo.
      walkWorkflowStmtsDeep(st, (inner) => {
        const repoName =
          inner.kind === "repo-let" || inner.kind === "repo-run" || inner.kind === "repo-delete"
            ? inner.repoName
            : undefined;
        if (repoName !== undefined && foreignRepos.has(repoName)) report(repoName, label);
      });
    }
  }
  return poisoned;

  function report(repoName: string, label: string): void {
    if (flagged.has(repoName)) return;
    flagged.add(repoName);
    diags.push({
      severity: "error",
      code: "loom.workflow-cross-context-repository",
      message: diagMessage("loom.workflow-cross-context-repository", {
        where: `workflow '${wf.name}' ${label}`,
        repoName,
        ownContext: ctx.name,
        otherContext: foreignRepos.get(repoName) as string,
      }),
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
    });
  }
}

/** Every executable body a workflow declares, in declaration order.
 *
 *  `wf.statements` is only a FACADE over the primary (unnamed,
 *  command-triggered) create — so validating it alone left every `on(e: Event)`
 *  reactor and every non-primary / event-triggered `create` body completely
 *  unchecked.  That blind spot is what let
 *  `for f in Follows.all(FollowersOf(e.author))` — a shape
 *  `loom.workflow-foreach-source` rejects in a `create` body — reach codegen
 *  from a reactor body: the elixir reactor emitter then THREW
 *  (`unsupported reactor statement kind 'for-each'`, aborting the whole
 *  `generate system` run), and java / hono / python / .NET each emitted a
 *  `Repo.all(<the criterion predicate inlined as a boolean>)` call that exists
 *  on no repository.  Every body now walks the same checks. */
function workflowBodies(wf: {
  statements: import("../../types/loom-ir.js").WorkflowStmtIR[];
  creates?: { statements: import("../../types/loom-ir.js").WorkflowStmtIR[] }[];
  subscriptions?: { statements: import("../../types/loom-ir.js").WorkflowStmtIR[] }[];
}): import("../../types/loom-ir.js").WorkflowStmtIR[][] {
  // `creates` is the source of truth and CONTAINS the primary, so `statements`
  // is only the fallback for a shape that lowered no creates at all.
  const creates = wf.creates ?? [];
  return [
    ...(creates.length > 0 ? creates.map((c) => c.statements) : [wf.statements]),
    ...(wf.subscriptions ?? []).map((s) => s.statements),
  ];
}

/** The effects that make a `transactional` keyword meaningful: a write (an
 *  aggregate or own-state mutation, a create, a delete, a save) or a publish.
 *  A table over the closed effect kinds, so a new kind has to be ruled on. */
const WRITE_EFFECT_KIND = {
  mutate: true,
  create: true,
  delete: true,
  persist: true,
  emit: true,
  load: false,
  "read-state": false,
  call: false,
  return: false,
} as const satisfies Record<EffectKind, boolean>;
const WRITE_EFFECTS: ReadonlySet<EffectKind> = new Set(
  (Object.keys(WRITE_EFFECT_KIND) as EffectKind[]).filter((k) => WRITE_EFFECT_KIND[k]),
);

/** The locals a workflow's `create` answers as a list.  A list the body only
 *  works through (a sum, a change to each row) needs every row: a page there
 *  would be a wrong result, so only an answered one is asked to be bounded. */
function listsAnswered(ctx: BoundedContextIR, workflow: string): ReadonlySet<string> {
  const names = new Set<string>();
  eachContextBody(ctx, {}, (b) => {
    if (b.kind !== "create-answer" || b.form !== "expr") return;
    if (b.workflow?.name !== workflow || b.decl.returnType?.kind !== "array") return;
    walkExprDeep(b.expr, (e) => {
      if (e.kind === "ref") names.add(e.name);
    });
  });
  return names;
}

function validateWorkflowBody(
  ctx: BoundedContextIR,
  wf: {
    name: string;
    origin?: import("../../types/origin.js").OriginRef;
    statements: import("../../types/loom-ir.js").WorkflowStmtIR[];
    creates?: { statements: import("../../types/loom-ir.js").WorkflowStmtIR[] }[];
    subscriptions?: { statements: import("../../types/loom-ir.js").WorkflowStmtIR[] }[];
    transactional: boolean;
    eventSourced?: boolean;
    isolation?: import("../../types/loom-ir.js").IsolationLevel;
    params: import("../../types/loom-ir.js").ParamIR[];
  },
  diags: LoomDiagnostic[],
  /** Let-bindings already reported by the cross-context gate — see its note. */
  crossContextBindings: ReadonlySet<string> = new Set(),
): void {
  const aggsByName = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  const reposByName = new Map(ctx.repositories.map((r) => [r.name, r] as const));
  const eventsByName = new Map(ctx.events.map((e) => [e.name, e] as const));
  // `mutated` accumulates across EVERY body — a `transactional` workflow whose
  // only effect lives in a reactor body still has an effect.
  let mutated = false;
  const answered = listsAnswered(ctx, wf.name);
  for (const body of workflowBodies(wf)) {
    // Bindings are body-scoped: a `let` in one create is not in scope in
    // another create's body, nor in a reactor's.
    const bindingAgg = new Map<string, string>(); // bindingName -> aggName
    const arrayBindingAgg = new Map<string, string>(); // repo-run binding -> element aggName
    validateWorkflowStatements(
      ctx,
      { ...wf, owner: `workflow '${wf.name}'`, answered },
      body,
      diags,
      aggsByName,
      reposByName,
      eventsByName,
      bindingAgg,
      arrayBindingAgg,
      () => {
        mutated = true;
      },
      crossContextBindings,
    );
  }

  // The per-arm `markMutated` calls above see only the statements each arm
  // happens to iterate — the `for-each` arm counted a nested `op-call` but
  // not an `emit` / factory-`let` / `Repo.delete`, and no arm looked below
  // one level of nesting.  So a `transactional` workflow whose only effect
  // sits inside a loop drew a false `transactional-no-effect` (eval item 44).
  // Whether a body has an effect is a question about EVERY reachable
  // statement, so it reads the body's effects.
  if (!mutated) {
    const resolveAggOp = aggregateOpResolver(ctx);
    mutated = workflowBodies(wf).some(
      (statements) =>
        sendsIn(statements).length > 0 ||
        bodyEffects({ statements, savesAtExit: [] }, resolveAggOp).some((e) =>
          WRITE_EFFECTS.has(e.kind),
        ),
    );
  }

  // A statement lowering has no form for reaches the IR as the `__bad__`
  // placeholder and is refused on its own (`loom.workflow-unrecognised-
  // statement`).  Its effect is unknowable, so "this body changes nothing"
  // cannot be claimed about a body that holds one.
  const holdsRefused = workflowBodies(wf).some((statements) =>
    statements.some((top) => {
      let found = false;
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind === "expr-let" && st.name === "__bad__") found = true;
      });
      return found;
    }),
  );

  if (wf.transactional && !mutated && !holdsRefused) {
    diags.push({
      severity: "warning",
      code: "loom.transactional-no-effect",
      message: diagMessage("loom.transactional-no-effect", { name: wf.name }),
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
    });
  }

  // Defence-in-depth: the grammar already gates the isolation level
  // behind the `transactional` keyword, but if a future grammar
  // change drops the gating we'd silently accept a meaningless
  // setting.  Surface it as an error here too.
  if (wf.isolation && !wf.transactional) {
    diags.push({
      severity: "error",
      code: "loom.isolation-requires-transactional",
      message: diagMessage("loom.isolation-requires-transactional", {
        name: wf.name,
        isolation: wf.isolation,
      }),
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
    });
  }
}

/** The per-body statement walk.  Extracted verbatim from `validateWorkflowBody`
 *  so it can run once per declared body (create / reactor / handler) instead of
 *  once per workflow over the primary-create facade. */
/** Check each arm of a statement `match` through `nested`, with the arm's
 *  binding bound to its aggregate variant for that arm's body only (a non-
 *  aggregate binding stays unbound: an operation called on it is reported),
 *  then the `else` body with nothing bound.  The arm label (`V b`) names the
 *  arm in the unknown-binding message. */
function checkMatchArmOpCalls(
  st: Extract<WorkflowStmtIR, { kind: "variant-match" }>,
  nested: (
    body: WorkflowStmtIR[],
    v: string | undefined,
    agg: string,
    label: string,
    nesting: "match",
  ) => void,
): void {
  for (const arm of st.arms) {
    const tag = variantTag(arm.varType);
    const label = arm.binding ? `${tag} ${arm.binding}` : tag;
    const agg = arm.varType.kind === "entity" ? arm.varType.name : "";
    nested(arm.body, agg && arm.binding ? arm.binding : undefined, agg, label, "match");
  }
  nested(st.elseBody ?? [], undefined, "", "else", "match");
}

function validateWorkflowStatements(
  ctx: BoundedContextIR,
  wf: {
    name: string;
    /** The body's owner as a message names it: `workflow 'Place'`. */
    owner: string;
    origin?: import("../../types/origin.js").OriginRef;
    transactional: boolean;
    eventSourced?: boolean;
    isolation?: import("../../types/loom-ir.js").IsolationLevel;
    params: import("../../types/loom-ir.js").ParamIR[];
    /** See {@link listsAnswered}. */
    answered?: ReadonlySet<string>;
  },
  statements: import("../../types/loom-ir.js").WorkflowStmtIR[],
  diags: LoomDiagnostic[],
  aggsByName: Map<string, AggregateIR>,
  reposByName: Map<string, RepositoryIR>,
  eventsByName: Map<string, EventIR>,
  bindingAgg: Map<string, string>,
  arrayBindingAgg: Map<string, string>,
  markMutated: () => void,
  /** Let-bindings already reported by the cross-context gate — see its note
   *  on {@link validateWorkflowBody}. */
  crossContextBindings: ReadonlySet<string> = new Set(),
): void {
  /** Every check a `let x = Agg.create(…)` (`factory-let`) owes, wherever
   *  in the body it sits — the top level AND inside an `if let` branch / a
   *  `for` body (via {@link checkNestedBodyOpCalls}).  Before it was shared,
   *  only the TOP-LEVEL arm ran these: the claims eval's `fileClaim` built a
   *  non-constructible `Claim` inside an `if let` branch, validated clean,
   *  and node emitted `Claim.create(…)` against a class with no factory
   *  (TS2551).  Returns whether the aggregate resolved (the caller binds the
   *  `let` only then). */
  const checkFactoryLet = (
    st: Extract<import("../../types/loom-ir.js").WorkflowStmtIR, { kind: "factory-let" }>,
  ): boolean => {
    const agg = aggsByName.get(st.aggName);
    if (!agg) {
      diags.push({
        severity: "error",
        code: "loom.workflow-create-unknown-aggregate",
        message: diagMessage("loom.workflow-create-unknown-aggregate", {
          owner: wf.owner,
          aggName: st.aggName,
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
      return false;
    }
    checkCreateCallContract(ctx, st, agg, { owner: wf, ownerKind: "workflow" }, diags);
    return true;
  };
  /** The criterion a `Repo.find(<Criterion>)` read names — an `if let`
   *  source or a `let`-bound `select-one` — resolves, targets the
   *  repository's aggregate and receives its arguments.  Returns whether it
   *  passed. */
  /** `let`s bound to an optional read (`T?`): not op-call receivers until an
   *  `if let` narrows them. */
  const optionalBindings = new Set<string>();
  // A call statement whose head is a declaration, not a binding, is refused on
  // the AST (`loom.statement-receiver`, `loom.repo-unknown-call`); an
  // aggregate's name reaches the IR spelled as its repository's.
  const declarationHeads = new Set<string>(
    [...ctx.repositories, ...ctx.aggregates, ...ctx.enums, ...ctx.valueObjects, ...ctx.events].map(
      (d) => d.name,
    ),
  );
  /** `let` names bound to a list read this body refuses. */
  const refusedListReads = new Set<string>();
  const checkCriterionRead = (
    repoName: string,
    critName: string,
    argCount: number,
    aggName: string,
  ): boolean => {
    const repo = reposByName.get(repoName);
    if (!repo) {
      diags.push({
        severity: "error",
        code: "loom.workflow-run-unknown-repository",
        message: diagMessage("loom.workflow-run-unknown-repository#workflow-a-criterion-query", {
          owner: wf.owner,
          repoName,
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
      return false;
    }
    const crit = ctx.criteria.find((c) => c.name === critName);
    // A criterion read is only classified (`classifyRepoArg`) when the context
    // declares the criterion, so an undeclared name never reaches here — it
    // is a retrieval reference (`loom.workflow-run-unknown-retrieval`).
    if (!crit) return false;
    const candidate = crit.targetType.kind === "entity" ? crit.targetType.name : "";
    if (candidate !== aggName) {
      diags.push({
        severity: "error",
        code: "loom.findall-criterion-mismatch",
        message: diagMessage("loom.findall-criterion-mismatch", {
          owner: wf.owner,
          critName,
          candidate: candidate || "bool",
          repoName,
          aggName,
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
      return false;
    }
    if (argCount !== crit.params.length) {
      diags.push({
        severity: "error",
        code: "loom.findall-criterion-arity",
        message: diagMessage("loom.findall-criterion-arity", {
          owner: wf.owner,
          critName,
          length: crit.params.length,
          repoName,
          retrievalArgsLength: argCount,
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin,
      });
      return false;
    }
    return true;
  };
  /** Refuse a call of a `private` operation: only the aggregate's own bodies
   *  call one.  Returns whether it did. */
  const refusePrivate = (aggName: string, op: OperationIR | undefined): boolean => {
    // The private `patch` operation is the one lowering writes for `n.patch(cmd)`:
    // that call is its author's, and `patch(…)` is legal in no other private one.
    if (op?.visibility !== "private" || op.patch) return false;
    diags.push({
      severity: "error",
      code: "loom.workflow-private-operation",
      message: diagMessage("loom.workflow-private-operation", {
        owner: wf.owner,
        aggName,
        opName: op.name,
      }),
      source: `${ctx.name}/${wf.name}`,
      origin: wf.origin,
    });
    return true;
  };
  /** The shallow op-call check for a NESTED body — a `for-each` body or an
   *  `if-let` branch.
   *
   *  A `let` declared INSIDE the nested body binds for the rest of it, so it is
   *  registered BEFORE the op-calls are checked and unregistered after.  That
   *  is what makes
   *
   *      for u in us { let p = Parts.get(u.part)  p.consume(u.quantity) }
   *      if let o = Orders.find(C) { let cu = Customers.get(x)  cu.touch() }
   *
   *  legal: every backend already walks into these bodies and injects the
   *  repository for exactly this shape (verified on all five — the node/python
   *  `const p = await parts.getById(...)`, the .NET `_parts.GetByIdAsync`, the
   *  Java `partsRepository.getById`, the Phoenix `Context.get_part` — each
   *  followed by the per-iteration save).  Without it the validator refuses a
   *  form every emitter supports, and blames the USE ("references unknown
   *  binding 'p'") for a binding that is bound on the line above.
   *
   *  The `if-let` arm had this; the `for-each` arm did not, which is the whole
   *  of F-004 — so the two now share ONE implementation rather than a copy that
   *  can drift apart again. */
  const checkNestedBodyOpCalls = (
    body: import("../../types/loom-ir.js").WorkflowStmtIR[],
    loopVar: string,
    /** Which nesting this body belongs to.  The two message keys are spelled
     *  LITERALLY at their `diagMessage` call sites below rather than passed in
     *  as a parameter: `diagnostic-catalog.test.ts` reads the call site, so a
     *  key behind a local is invisible to it — the catalog then reports the
     *  site as inline wording and both keys as orphans (CLAUDE.md,
     *  "Diagnostic wording lives in one catalog"). */
    nesting: "for" | "if-let" | "if" | "match" | "with-tenant",
  ): void => {
    const bodyLocal: string[] = [];
    /** Check a body nested one level further, with `v` bound for it only (a
     *  binding it shadows is restored after). */
    const nestedWith = (
      inner: import("../../types/loom-ir.js").WorkflowStmtIR[],
      v: string | undefined,
      agg: string,
      innerVar: string,
      innerNesting: "for" | "if-let" | "if" | "match" | "with-tenant",
    ): void => {
      const shadowed = v === undefined ? undefined : bindingAgg.get(v);
      if (v !== undefined) bindingAgg.set(v, agg);
      checkNestedBodyOpCalls(inner, innerVar, innerNesting);
      if (v !== undefined) {
        if (shadowed === undefined) bindingAgg.delete(v);
        else bindingAgg.set(v, shadowed);
      }
    };
    for (const inner of body) {
      switch (inner.kind) {
        case "op-call":
          markMutated();
          {
            const agg = bindingAgg.get(inner.target);
            const op = agg && aggsByName.get(agg)?.operations.find((o) => o.name === inner.op);
            if (agg && op && refusePrivate(agg, op)) break;
          }
          // A binding poisoned by a cross-context repository read is already
          // reported at its `let` — see the top-level op-call arm.
          if (
            !bindingAgg.get(inner.target) &&
            !crossContextBindings.has(inner.target) &&
            !optionalBindings.has(inner.target) &&
            !declarationHeads.has(inner.target)
          ) {
            if (nesting === "if") {
              diags.push({
                severity: "error",
                code: "loom.workflow-foreach-unknown-binding",
                message: diagMessage(
                  "loom.workflow-foreach-unknown-binding#workflow-in-if-references",
                  { owner: wf.owner, target: writtenName(inner), op: inner.op },
                ),
                source: `${ctx.name}/${wf.name}`,
                origin: wf.origin,
              });
              break;
            }
            if (nesting === "with-tenant") {
              diags.push({
                severity: "error",
                code: "loom.workflow-foreach-unknown-binding",
                message: diagMessage(
                  "loom.workflow-foreach-unknown-binding#workflow-in-with-references",
                  { owner: wf.owner, target: writtenName(inner), op: inner.op },
                ),
                source: `${ctx.name}/${wf.name}`,
                origin: wf.origin,
              });
              break;
            }
            if (nesting === "match") {
              diags.push({
                severity: "error",
                code: "loom.workflow-foreach-unknown-binding",
                message: diagMessage(
                  "loom.workflow-foreach-unknown-binding#workflow-in-match-references",
                  { owner: wf.owner, var: loopVar, target: writtenName(inner), op: inner.op },
                ),
                source: `${ctx.name}/${wf.name}`,
                origin: wf.origin,
              });
              break;
            }
            diags.push({
              severity: "error",
              code: "loom.workflow-foreach-unknown-binding",
              message:
                nesting === "for"
                  ? diagMessage(
                      "loom.workflow-foreach-unknown-binding#workflow-in-for-references",
                      { owner: wf.owner, var: loopVar, target: writtenName(inner), op: inner.op },
                    )
                  : diagMessage(
                      "loom.workflow-foreach-unknown-binding#workflow-in-if-let-references",
                      { owner: wf.owner, var: loopVar, target: writtenName(inner), op: inner.op },
                    ),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
          }
          break;
        case "emit":
        case "factory-let":
          markMutated();
          break;
        // A loop or `if let` nested inside this body: its own body is checked
        // the same way, with its variable bound for it — the top-level arms
        // reach only the first level, and every backend renders deeper ones.
        case "for-each":
          nestedWith(inner.body, inner.var, inner.varAggName, writtenName(inner), "for");
          break;
        case "if-let":
          nestedWith(inner.thenBody, inner.var, inner.aggName, writtenName(inner), "if-let");
          nestedWith(inner.elseBody ?? [], undefined, inner.aggName, writtenName(inner), "if-let");
          break;
        case "if":
          nestedWith(inner.thenBody, undefined, "", "", "if");
          nestedWith(inner.elseBody ?? [], undefined, "", "", "if");
          break;
        case "with-user":
        case "with-tenant":
          nestedWith(inner.body, undefined, "", "", "with-tenant");
          break;
        case "variant-match":
          checkMatchArmOpCalls(inner, nestedWith);
          break;
        // No op-call binding to check; effects are counted by the deep walk in
        // `validateWorkflowBody`, and a `let`'s binding is registered below.
        case "expr-let":
          if (inner.name === "__bad__") {
            diags.push({
              severity: "error",
              code: "loom.workflow-unrecognised-statement",
              message: diagMessage("loom.workflow-unrecognised-statement", { owner: wf.owner }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
          }
          break;
        case "precondition":
        case "requires":
        case "assign":
        case "repo-let":
        case "repo-delete":
        case "repo-run":
        case "history-let":
        case "event-stream-let":
        case "instance-let":
        case "projection-let":
        case "resource-call":
        case "domain-service-call":
        case "not-found":
        case "fail":
        case "send":
          break;
        default: {
          const _exhaustive: never = inner;
          void _exhaustive;
        }
      }
      // A `factory-let` anywhere under this nested statement owes the same
      // factory contract as a top-level one (see `checkFactoryLet`).
      walkWorkflowStmtsDeep(inner, (n) => {
        if (n.kind === "factory-let") checkFactoryLet(n);
      });
      if (inner.kind === "repo-let" && inner.returnType.kind === "optional") {
        optionalBindings.add(inner.name);
      } else if (
        (inner.kind === "repo-let" || inner.kind === "factory-let") &&
        !bindingAgg.has(inner.name)
      ) {
        bindingAgg.set(inner.name, inner.aggName);
        bodyLocal.push(inner.name);
      }
    }
    for (const n of bodyLocal) bindingAgg.delete(n);
  };
  for (const st of statements) {
    switch (st.kind) {
      case "precondition":
      case "requires":
        // Type-check happens at lowering via `passType`.  An unresolved
        // name anywhere in the guard — bare or as a receiver, at any depth — is
        // `validateWorkflowUnresolvedNames`'s (`loom.workflow-unknown-name`).
        break;
      case "emit": {
        const ev = eventsByName.get(st.eventName);
        if (!ev) {
          diags.push({
            severity: "error",
            code: "loom.workflow-emit-unknown-event",
            message: diagMessage("loom.workflow-emit-unknown-event", {
              owner: wf.owner,
              eventName: st.eventName,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        const declared = new Set(ev.fields.map((f) => f.name));
        const provided = new Set(st.fields.map((f) => f.name));
        for (const f of declared) {
          if (!provided.has(f)) {
            diags.push({
              severity: "error",
              code: "loom.workflow-emit-missing-field",
              message: diagMessage("loom.workflow-emit-missing-field", {
                owner: wf.owner,
                evName: ev.name,
                f,
              }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
          }
        }
        for (const f of provided) {
          if (!declared.has(f)) {
            diags.push({
              severity: "error",
              code: "loom.workflow-emit-unknown-field",
              message: diagMessage("loom.workflow-emit-unknown-field", {
                owner: wf.owner,
                evName: ev.name,
                f,
                suggestion: nearestName(f, declared),
              }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
          }
        }
        markMutated();
        break;
      }
      case "factory-let": {
        if (checkFactoryLet(st)) {
          bindingAgg.set(st.name, st.aggName);
          markMutated();
        }
        break;
      }
      case "repo-let": {
        const repo = reposByName.get(st.repoName);
        if (!repo) {
          diags.push({
            severity: "error",
            code: "loom.workflow-unknown-repository",
            message: diagMessage("loom.workflow-unknown-repository", {
              owner: wf.owner,
              repoName: st.repoName,
              method: st.method,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          // Reported here, once: a call on the row it would have bound is not
          // a second mistake.
          optionalBindings.add(st.name);
          break;
        }
        // A criterion read resolves its criterion, not a method.
        if (st.op === "select-one") {
          if (
            checkCriterionRead(
              st.repoName,
              st.synthCriterion?.name ?? "",
              st.args.length,
              st.aggName,
            )
          )
            optionalBindings.add(st.name);
          break;
        }
        // A name that is no contract verb rides `unknown-read`: a repository
        // declares no reads of its own, so there is nothing to resolve it to.
        if (st.op === "unknown-read") {
          diags.push({
            severity: "error",
            code: "loom.workflow-unknown-repository-method",
            message: diagMessage("loom.workflow-unknown-repository-method", {
              owner: wf.owner,
              repoName: st.repoName,
              method: st.method,
              suggestion: nearestName(st.method, READ_VERBS),
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        // Reject an array return — a `let` binds one row; iterate a list read
        // with `for … in Repo.all(…)`.  A `load` is always a single
        // non-nullable aggregate (the impl throws on miss).
        if (st.op !== "load" && st.returnType.kind === "array") {
          diags.push({
            severity: "error",
            code: "loom.workflow-load-array-unsupported",
            message: diagMessage("loom.workflow-load-array-unsupported", {
              owner: wf.owner,
              aggName: st.aggName,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          refusedListReads.add(st.name);
          break;
        }
        // An optional read binds `T?`: it is not an op-call receiver until
        // narrowed (`loom.nullable-receiver`, `optional-binding-checks.ts`).
        if (st.returnType.kind === "optional") {
          optionalBindings.add(st.name);
          break;
        }
        bindingAgg.set(st.name, st.aggName);
        break;
      }
      case "repo-run": {
        // `let xs = Repo.all(<Criterion>, page?)` (criterion.md, use
        // site 3) lowered to a `synthCriterion`-marked repo-run.  Validate the
        // criterion directly (clear errors before the enrich-synthesised
        // `findAllBy<Criterion>` retrieval would otherwise mislead the generic
        // run checks below), then record the array binding and stop.
        if (st.synthCriterion) {
          const repo = reposByName.get(st.repoName);
          if (!repo) {
            diags.push({
              severity: "error",
              code: "loom.workflow-run-unknown-repository",
              message: diagMessage(
                "loom.workflow-run-unknown-repository#workflow-a-criterion-query",
                { owner: wf.owner, repoName: st.repoName },
              ),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
            break;
          }
          const critName = st.synthCriterion.name;
          const crit = ctx.criteria.find((c) => c.name === critName);
          // Classified as a criterion only when declared (see `checkCriterionRead`).
          if (!crit) break;
          const candidate = crit.targetType.kind === "entity" ? crit.targetType.name : "";
          if (candidate !== st.aggName) {
            diags.push({
              severity: "error",
              code: "loom.findall-criterion-mismatch",
              message: diagMessage("loom.findall-criterion-mismatch", {
                owner: wf.owner,
                critName,
                candidate: candidate || "bool",
                repoName: st.repoName,
                aggName: st.aggName,
              }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
            break;
          }
          if (st.retrievalArgs.length !== crit.params.length) {
            diags.push({
              severity: "error",
              code: "loom.findall-criterion-arity",
              message: diagMessage("loom.findall-criterion-arity", {
                owner: wf.owner,
                critName,
                length: crit.params.length,
                repoName: st.repoName,
                retrievalArgsLength: st.retrievalArgs.length,
              }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
            break;
          }
          if (!st.page && wf.answered?.has(st.name)) {
            diags.push({
              severity: "warning",
              code: "loom.findall-no-page",
              message: diagMessage("loom.findall-no-page", {
                owner: wf.owner,
                critName,
                repoName: st.repoName,
              }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
          }
          arrayBindingAgg.set(st.name, st.aggName);
          break;
        }
        // `let xs = Repo.all(<Retrieval>(args), page?)` — the bound
        // result is an aggregate array, consumable only by a `for-each`.
        const repo = reposByName.get(st.repoName);
        if (!repo) {
          diags.push({
            severity: "error",
            code: "loom.workflow-run-unknown-repository",
            message: diagMessage("loom.workflow-run-unknown-repository#workflow-run-references", {
              owner: wf.owner,
              repoName: st.repoName,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        const retrieval = ctx.retrievals.find((r) => r.name === st.retrievalName);
        if (!retrieval) {
          diags.push({
            severity: "error",
            code: "loom.workflow-run-unknown-retrieval",
            message: diagMessage("loom.workflow-run-unknown-retrieval", {
              owner: wf.owner,
              repoName: st.repoName,
              retrievalName: retrievalBaseName(st.retrievalName, st),
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        const target = retrieval.targetType.kind === "entity" ? retrieval.targetType.name : "";
        if (target !== st.aggName) {
          diags.push({
            severity: "error",
            code: "loom.workflow-run-retrieval-mismatch",
            message: diagMessage("loom.workflow-run-retrieval-mismatch", {
              owner: wf.owner,
              retrievalName: retrievalBaseName(st.retrievalName, st),
              target,
              repoName: st.repoName,
              aggName: st.aggName,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
        }
        // Record the array binding so a `for-each` over it resolves the
        // element aggregate.
        arrayBindingAgg.set(st.name, st.aggName);
        break;
      }
      case "for-each": {
        // The iterable must be an aggregate array (today: a `repo-run`
        // result).  Bind the loop var to the element aggregate so body
        // op-calls resolve, then validate the body op-calls.
        // The iterable should be a `repo-run` array binding (the only
        // aggregate-array producer in v1).  A bare `ref` to such a
        // binding is the supported shape.
        // A tenant loop iterates no list: the platform reads the tenants
        // (`validateTenantScopes` judges where it may stand).
        const isArrayBinding =
          st.over === "tenants" ||
          (st.iterable.kind === "ref" && arrayBindingAgg.has(st.iterable.name));
        // A binding whose read is already refused above is not refused twice.
        const readRefused =
          st.over !== "tenants" &&
          st.iterable.kind === "ref" &&
          refusedListReads.has(st.iterable.name);
        if (!readRefused && (st.varAggName === "Unknown" || !isArrayBinding)) {
          diags.push({
            severity: "error",
            code: "loom.workflow-foreach-source",
            message: diagMessage("loom.workflow-foreach-source", {
              owner: wf.owner,
              var: writtenName(st),
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
        }
        bindingAgg.set(st.var, st.varAggName);
        checkNestedBodyOpCalls(st.body, writtenName(st), "for");
        break;
      }
      case "if-let": {
        // `if let <var> = Repo.find(<Criterion>) { … } else { … }`
        // (criterion.md, use site 3).  Validate the criterion query (the same
        // checks as the repo-run/findAll path; no page warning — a single
        // result is never paginated), then shallow-check the branch op-call
        // bindings the way `for-each` does.  `var` is in scope only in the
        // then-branch.
        if (isBadIfLetSource(st)) {
          diags.push({
            severity: "error",
            code: "loom.iflet-bad-source",
            message: diagMessage("loom.iflet-bad-source", {
              owner: wf.owner,
              var: writtenName(st),
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        // Every source but a criterion read (a declared optional find, a
        // natural-key `findBy`, `findById`, an optional binding) has no
        // criterion to resolve — only the branch op-calls to check.  A widened
        // `find(<Criterion>) ignoring …` is still `select-one`, and its
        // criterion is checked like any other.
        const checkBranchOpCalls = (body: WorkflowStmtIR[]): void => {
          checkNestedBodyOpCalls(body, writtenName(st), "if-let");
        };
        if (st.op !== "select-one") {
          bindingAgg.set(st.var, st.aggName);
          checkBranchOpCalls(st.thenBody);
          bindingAgg.delete(st.var);
          checkBranchOpCalls(st.elseBody ?? []);
          break;
        }
        if (
          !checkCriterionRead(
            st.repoName,
            st.synthCriterion.name,
            st.retrievalArgs.length,
            st.aggName,
          )
        )
          break;
        bindingAgg.set(st.var, st.aggName); // `var` bound only in the then-branch
        checkBranchOpCalls(st.thenBody);
        bindingAgg.delete(st.var);
        checkBranchOpCalls(st.elseBody ?? []);
        break;
      }
      case "if":
        // A boolean condition binds nothing: each branch's op-calls are
        // checked the way an `if let` branch's are.
        checkNestedBodyOpCalls(st.thenBody, "", "if");
        checkNestedBodyOpCalls(st.elseBody ?? [], "", "if");
        break;
      case "with-user":
      case "with-tenant":
        // The block binds nothing: its body's op-calls are checked the way an
        // `if` branch's are.
        checkNestedBodyOpCalls(st.body, "", "with-tenant");
        break;
      case "variant-match":
        // Each arm's binding is bound for its own body only; the arm bodies'
        // op-calls are checked the way an `if let` branch's are.
        checkMatchArmOpCalls(st, (body, v, agg, label, nesting) => {
          const shadowed = v === undefined ? undefined : bindingAgg.get(v);
          if (v !== undefined) bindingAgg.set(v, agg);
          checkNestedBodyOpCalls(body, label, nesting);
          if (v !== undefined) {
            if (shadowed === undefined) bindingAgg.delete(v);
            else bindingAgg.set(v, shadowed);
          }
        });
        break;
      case "op-call": {
        const aggName = bindingAgg.get(st.target);
        if (!aggName) {
          // An op-call on an un-narrowed optional binding is reported by the
          // nullable-receiver check, which names the actual defect.
          if (optionalBindings.has(st.target)) {
            markMutated();
            break;
          }
          if (declarationHeads.has(st.target)) {
            markMutated();
            break;
          }
          if (crossContextBindings.has(st.target)) {
            // The binding is missing BECAUSE its `let` read a repository of
            // another context, which `loom.workflow-cross-context-repository`
            // has already reported at the `let` itself.  Reporting
            // `workflow-unknown-binding` here too would describe the same one
            // defect twice — and describe it wrongly, pointing at the USE and
            // sounding like a typo'd variable name.  The mutation the author
            // wrote is real, so it also counts as an effect: without this the
            // rejected model additionally collects a `transactional-no-effect`
            // warning that vanishes the moment the boundary is fixed.
            markMutated();
            break;
          }
          diags.push({
            severity: "error",
            code: "loom.workflow-unknown-binding",
            message: diagMessage("loom.workflow-unknown-binding", {
              owner: wf.owner,
              target: writtenName(st),
              op: st.op,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        const agg = aggsByName.get(aggName);
        if (!agg) break;
        const op = agg.operations.find((o) => o.name === st.op);
        if (!op) {
          diags.push({
            severity: "error",
            code: "loom.workflow-unknown-operation",
            message: diagMessage("loom.workflow-unknown-operation", {
              owner: wf.owner,
              aggName,
              op: st.op,
              suggestion: nearestName(
                st.op,
                agg.operations.map((o) => o.name),
              ),
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
          break;
        }
        if (refusePrivate(aggName, op)) break;
        // (No restriction on extern ops — workflows can call
        // parameterless and parameterized externs alike.  The
        // emission paths construct the wire-typed request from the
        // workflow's domain args via `domainToRequestExpr` (.NET) /
        // a per-VO object-literal projection (TS).)
        markMutated();
        break;
      }
      case "repo-delete":
        // `<Repo>.remove(o)` — a repository DELETE is a persistence mutation, so
        // it satisfies a `transactional` workflow's effect requirement.
        markMutated();
        break;
      case "assign":
        // `field := value` / `field += value` / `field -= value` — own-state
        // mutation onto the workflow's own `Property` state.  Recognised forms:
        // the plain `:=` and the SCALAR compound `+=`/`-=` both lower here (the
        // compound RHS is rewritten to a `binary` over the current value).
        // Cross-aggregate writes and COLLECTION compound mutations never reach
        // here — they stay `__bad__`.  The write is an effect, so a
        // `transactional` workflow with only a (compound) assign is valid.
        if (wf.eventSourced) {
          // An event-sourced workflow's state is derived only by folding its
          // own emitted events (the appliers) — a direct write (`:=`/`+=`/`-=`)
          // would bypass the event log.  Mutate state by `emit` + an `apply`
          // clause instead.
          diags.push({
            severity: "error",
            code: "loom.workflow-eventsourced-assign",
            message: diagMessage("loom.workflow-eventsourced-assign", {
              owner: wf.owner,
              segments: st.target.segments.join("."),
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
        }
        markMutated();
        break;
      case "expr-let": {
        if (st.name === "__bad__") {
          diags.push({
            severity: "error",
            code: "loom.workflow-unrecognised-statement",
            message: diagMessage("loom.workflow-unrecognised-statement", { owner: wf.owner }),
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
        }
        break;
      }
      // Its verb is checked at every position (`resource-op-positions.ts`).
      case "resource-call":
        break;
      case "domain-service-call":
        // A service changes nothing, so the call is no effect; `Svc.op(...)`
        // itself is resolved at linking, so there is no existence check.
        break;
      case "not-found":
      case "fail":
        // A terminal answer: nothing to resolve, no effect.
        break;
      // A send is the workflow's change: its handler writes.  It is checked in
      // `workflow-send-checks.ts`.
      case "send":
        markMutated();
        break;
      // A read of the audit trail: placement and the audited aggregate are
      // checked in `history-read-checks.ts`.
      case "history-let":
      case "event-stream-let":
      case "instance-let":
      case "projection-let":
        break;
      default: {
        const _exhaustive: never = st;
        void _exhaustive;
      }
    }
  }
}
