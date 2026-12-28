// Phase ⑥ — `policy { read X requires <expr> }` reaches every read of X.
//
// The policy rule is the ONE place an author says who may read an aggregate.
// Every backend already renders a read's gate from `FindIR.requires` — the list
// route, each find's route, the audit history read (copied from `all` by
// `ensureHistoryFind`) and the by-id route (taken from `all` by
// `byIdRouteFind`, `read-gates.ts`).  So the rule lowers into that carrier and
// no emitter learns a new field: this pass puts the gate on every
// author-declared find of X and on the compiler-injected list read `all`.
//
// Runs AFTER `ensureFindAll` (the injected `all` must exist to carry the gate)
// and BEFORE `ensureHistoryFind` (history copies `all`'s gate) and
// `applyDefaultDenyReads` (which stamps the deny gate only on an `all` that
// still has none).  Compiler-synthesised finds (the paged-run helpers a
// `queryHandler` mints) are not reads of their own — the handler's route and
// its own `requires` are the exposure — so they are left alone.

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { findVerb } from "../../util/resource-verbs.js";
import type {
  AggregateIR,
  CommandHandlerIR,
  DomainServiceIR,
  ExprIR,
  PolicyReadGateIR,
  ProjectionIR,
  QueryHandlerIR,
  RepositoryIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { type LoweredFindIR, loweredProjectionQuery, loweredWorkflow } from "../types/lowered.js";
import { type HandlerActionContext, handlerAction } from "../util/handler-action.js";
import { BY_ID_FIND_NAME, DEFAULT_DENY_GATE } from "../util/read-gates.js";
import { blockStatements, callerStatements, mapServiceBlocks } from "../util/run-as.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";

export function applyPolicyReadGates(
  repos: RepositoryIR[],
  gates: PolicyReadGateIR[] | undefined,
): RepositoryIR[] {
  if (!gates || gates.length === 0) return repos;
  // First rule wins; a second rule for the same aggregate is
  // `loom.policy-duplicate-target` in phase ⑦.
  const byAggregate = new Map<string, PolicyReadGateIR>();
  for (const g of gates) if (!byAggregate.has(g.aggregate)) byAggregate.set(g.aggregate, g);
  return repos.map((r) => {
    const rule = byAggregate.get(r.aggregateName);
    if (!rule) return r;
    return {
      ...r,
      finds: r.finds.map((f) =>
        f.synthesized
          ? f
          : ({ ...f, requires: structuredClone(rule.gate) } satisfies Partial<LoweredFindIR>),
      ),
    };
  });
}

/** `gates` plus the deny gate of each built-in (`DeadLetter`, `AuditEntry`,
 *  `AccessRecord`) in `aggregates` that no `read` line names.  A built-in is
 *  closed until a line gates it, so a hand-written body that reads one refuses
 *  as the built-in's own routes do.  For the body gates only: its finds take
 *  their deny gate from `applyDefaultDenyReads`. */
export function withBuiltinReadDenials(
  gates: PolicyReadGateIR[] | undefined,
  aggregates: readonly Pick<AggregateIR, "name" | "builtin">[],
): PolicyReadGateIR[] {
  const own = gates ?? [];
  const gated = new Set(own.map((g) => g.aggregate));
  return [
    ...own,
    ...aggregates
      .filter((a) => a.builtin && !gated.has(a.name))
      .map((a) => ({ aggregate: a.name, gate: DEFAULT_DENY_GATE(), source: `read ${a.name}` })),
  ];
}

// ── Hand-written handlers ───────────────────────────────────────────────────
//
// A `queryHandler` / `commandHandler` is its own route and reads through the
// repository directly, so none of the find-carried gates above reach it.  The
// same `policy { read X requires … }` line must still decide who may read X
// through it — otherwise an author-routed read answers any principal while the
// derived `GET /<aggs>/{id}` for the same aggregate answers 403.
//
// The gate is `currentUser`-only (`loom.policy-read-gate-not-current-user`), so
// it never depends on a handler param and is evaluated once, ahead of the
// body, as a leading `requires` — the statement every backend already renders
// as a 403 (`ForbiddenError` / `Forbidden`).  One gate per distinct gated
// aggregate the body reads, in first-read order.  A leading `requires` that is
// already structurally this gate (an authored copy of it) is not repeated, so
// the pass is idempotent.

/** The aggregates a call reads inside a `domainService`: the repository reads
 *  of each called operation's body, and of the operations those call, at any
 *  depth, in first-read order.  `exprs` are walked for the calls. */
export function serviceReadAggregates(
  statements: readonly WorkflowStmtIR[],
  exprs: readonly (ExprIR | undefined)[],
  services: readonly DomainServiceIR[],
): string[] {
  const out: string[] = [];
  const visited = new Set<string>();
  const visit = (e: ExprIR): void => {
    if (e.kind !== "call") return;
    if (e.callKind === "repo-read" && e.repoRead) {
      if (!out.includes(e.repoRead.aggregate)) out.push(e.repoRead.aggregate);
    } else if (e.callKind === "domain-service" && e.serviceRef) {
      const { service, op } = e.serviceRef;
      const key = `${service}.${op}`;
      if (visited.has(key)) return;
      visited.add(key);
      const body = services.find((s) => s.name === service)?.operations.find((o) => o.name === op);
      for (const st of body?.body ?? []) walkStmtExprsDeep(st, visit);
    }
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  for (const e of exprs) walkExprDeep(e, visit);
  return out;
}

/** The aggregates a handler body reads — through its repository (`get` / `find`
 *  / `getBy` / `findBy` / `all` / `history`: a row's trail is a read of that
 *  row), at any nesting depth, then through the domain services it calls, in
 *  its statements or in `exprs` (the returned expression).
 *  An `if let` that only narrows an in-scope optional (`bound`) reads nothing. */
export function handlerReadAggregates(
  statements: WorkflowStmtIR[],
  exprs: readonly (ExprIR | undefined)[] = [],
  services: readonly DomainServiceIR[] = [],
): string[] {
  const out: string[] = [];
  const note = (agg: string): void => {
    if (!out.includes(agg)) out.push(agg);
  };
  for (const st of statements) {
    walkWorkflowStmtsDeep(st, (n) => {
      switch (n.kind) {
        case "repo-let":
        case "repo-run":
        case "event-stream-let":
          note(n.aggName);
          break;
        // A row's trail is `AuditEntry` rows, so it is a read of both.
        case "history-let":
          note(n.aggName);
          note(AUDIT_ENTRY_AGGREGATE);
          break;
        case "if-let":
          if (n.op !== "bound") note(n.aggName);
          break;
        // The kinds that read no row through a repository (a `for` iterable and
        // the nested bodies are visited by the deep walk).
        case "precondition":
        case "requires":
        case "emit":
        case "factory-let":
        case "expr-let":
        case "instance-let":
        case "projection-let":
        case "assign":
        case "op-call":
        case "repo-delete":
        case "resource-call":
        case "domain-service-call":
        case "fail":
        case "not-found":
        case "for-each":
        case "if":
        case "variant-match":
        case "send":
        case "with-user":
        case "with-tenant":
          break;
        default: {
          const _exhaustive: never = n;
          void _exhaustive;
        }
      }
    });
  }
  for (const agg of serviceReadAggregates(statements, exprs, services)) note(agg);
  return out;
}

/** The resources a body reads — a call of a verb that changes nothing outside
 *  the system (`files.get`, `files.list`, `jobs.stats()`), at any nesting
 *  depth, in first-read order.  A `policy { read <resource> requires … }`
 *  gate covers exactly these calls. */
export function bodyReadResources(
  statements: readonly WorkflowStmtIR[],
  exprs: readonly (ExprIR | undefined)[] = [],
): string[] {
  const out: string[] = [];
  const visit = (e: ExprIR): void => {
    if (e.kind !== "call" || e.callKind !== "resource-op" || !e.resourceOp) return;
    const op = e.resourceOp;
    if (findVerb(op.resourceKind, op.verb)?.effect !== false) return;
    if (!out.includes(op.resourceName)) out.push(op.resourceName);
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  for (const e of exprs) walkExprDeep(e, visit);
  return out;
}

/** The gate of `policy { read AuditEntry requires … }`, as a row's history takes
 *  it: its entries are the rows that line guards.  With no such line the store
 *  refuses every read (a built-in's default), and so does the history.  A context
 *  only frozen backends host carries no store: the line gates its history all the
 *  same, and without one nothing is added. */
export function auditTrailGate(
  aggregates: readonly Pick<AggregateIR, "name" | "builtin">[],
  gates: PolicyReadGateIR[] | undefined,
): ExprIR | undefined {
  return withBuiltinReadDenials(gates, aggregates).find(
    (g) => g.aggregate === AUDIT_ENTRY_AGGREGATE,
  )?.gate;
}

const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);
export const sameExpr = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a, withoutOrigin) === JSON.stringify(b, withoutOrigin);

function withReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  h: H,
  byAggregate: Map<string, PolicyReadGateIR>,
  /** The names (aggregates, resources) the handler reads. */
  reads: readonly string[],
  services: readonly DomainServiceIR[],
  /** The gate's source text when the handler is one aggregate read: the
   *  read's name, which the 403 detail spells. */
  read?: string,
): H {
  if (h.extern) return h;
  const statements = gatedStatements(h.statements, byAggregate, reads, services, read);
  return statements === h.statements ? h : { ...h, statements };
}

/** `body` with the read gates its caller owes ahead of it, and at the head of each block
 *  that runs as a service principal the ones that principal owes: a read is gated for
 *  whoever makes it.  Returns the same array when nothing is owed. */
function gatedStatements(
  body: WorkflowStmtIR[],
  byAggregate: ReadonlyMap<string, PolicyReadGateIR>,
  /** What the caller reads. */
  reads: readonly string[],
  services: readonly DomainServiceIR[],
  read?: string,
): WorkflowStmtIR[] {
  const inBlocks = mapServiceBlocks(body, (block) => {
    const own = blockStatements(block);
    return withLeadingGates(block, byAggregate, bodyReads(own, [], services));
  });
  return withLeadingGates(inBlocks, byAggregate, reads, read);
}

/** The gated names (aggregates, resources) `statements` read. */
const bodyReads = (
  statements: WorkflowStmtIR[],
  exprs: readonly (ExprIR | undefined)[],
  services: readonly DomainServiceIR[],
): string[] => [
  ...handlerReadAggregates(statements, exprs, services),
  ...bodyReadResources(statements, exprs),
];

/** `statements` with the read gate of each gated aggregate / resource in
 *  `reads` put ahead of it, once, unless a leading `requires` already is it.
 *  Returns the same array when nothing is owed. */
function withLeadingGates(
  statements: WorkflowStmtIR[],
  byAggregate: ReadonlyMap<string, PolicyReadGateIR>,
  reads: readonly string[],
  read?: string,
): WorkflowStmtIR[] {
  const leading: WorkflowStmtIR[] = [];
  for (const st of statements) {
    if (st.kind !== "requires") break;
    leading.push(st);
  }
  const gates: WorkflowStmtIR[] = [];
  for (const agg of reads) {
    const rule = byAggregate.get(agg);
    if (!rule) continue;
    if (leading.some((st) => st.kind === "requires" && sameExpr(st.expr, rule.gate))) continue;
    gates.push({
      kind: "requires",
      expr: structuredClone(rule.gate),
      source: read ?? rule.source,
      readGateOf: agg,
    });
  }
  return gates.length === 0 ? statements : [...gates, ...statements];
}

/** The workflow twin of the handler gates: every command-triggered `create` is
 *  a caller's own route, so it refuses whoever `policy { read X requires … }`
 *  refuses before it reads X.  An event-triggered `create` or an `on(…)`
 *  reactor runs as the system principal on an event and is left alone.  The
 *  deprecated `statements` facade (the primary create's body) follows its
 *  create. */
export function applyWorkflowReadGates(
  workflows: WorkflowIR[],
  gates: PolicyReadGateIR[] | undefined,
  services: readonly DomainServiceIR[] = [],
): WorkflowIR[] {
  if (!gates || gates.length === 0) return workflows;
  const byAggregate = new Map<string, PolicyReadGateIR>();
  for (const g of gates) if (!byAggregate.has(g.aggregate)) byAggregate.set(g.aggregate, g);
  const gated = (statements: WorkflowStmtIR[]): WorkflowStmtIR[] =>
    gatedStatements(
      statements,
      byAggregate,
      bodyReads(callerStatements(statements), [], services),
      services,
    );
  return workflows.map((wf) => {
    let changed = false;
    const creates = wf.creates.map((c) => {
      if (c.triggerKind !== "command") return c;
      const statements = gated(c.statements);
      if (statements === c.statements) return c;
      changed = true;
      return { ...c, statements };
    });
    if (!changed) return wf;
    const primary = wf.creates.find((c) => c.name === null) ?? wf.creates[0];
    const facade =
      primary && primary.triggerKind === "command" ? gated(wf.statements) : wf.statements;
    return { ...wf, creates, statements: facade };
  });
}

/** Put the aggregate's `policy { read X requires … }` gate ahead of every
 *  hand-written handler whose body reads X, directly or through a domain
 *  service.  A handler whose body is one aggregate write (an operation or a
 *  destroy, `handlerAction`) is that write behind a route: its write gates and
 *  row scope decide it, as they decide the aggregate's own route for it, so the
 *  read policy is not put ahead of it — except for what its arguments read
 *  through a service, which is no part of the write. */
export function applyHandlerReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  handlers: H[],
  gates: PolicyReadGateIR[] | undefined,
  ctx: HandlerActionContext & { domainServices?: readonly DomainServiceIR[] },
): H[] {
  if (!gates || gates.length === 0) return handlers;
  const byAggregate = new Map<string, PolicyReadGateIR>();
  for (const g of gates) if (!byAggregate.has(g.aggregate)) byAggregate.set(g.aggregate, g);
  const services = ctx.domainServices ?? [];
  return handlers.map((h) => {
    const action = handlerAction(h, ctx);
    const returned = [h.returnValue];
    if (action?.kind === "operation" || action?.kind === "destroy")
      return withReadGates(
        h,
        byAggregate,
        serviceReadAggregates(h.statements, returned, services),
        services,
      );
    // A one-action read refuses with the read's own sentence, as the
    // aggregate's route for that read does (`Forbidden: find byId`).
    const read =
      action?.kind === "getById"
        ? `find ${BY_ID_FIND_NAME}`
        : action?.kind === "find"
          ? `find ${action.find.name}`
          : readsOnlyHistory(h)
            ? "find history"
            : undefined;
    const reads = bodyReads(callerStatements(h.statements), returned, services);
    return withReadGates(h, byAggregate, reads, services, read);
  });
}

/** Whether the handler's body is one audit-history read (`let h = Repo.history(id)`,
 *  answered): it refuses with the history route's own sentence. */
function readsOnlyHistory(h: QueryHandlerIR | CommandHandlerIR): boolean {
  const body = h.statements.filter((s) => s.kind !== "requires");
  return body.length === 1 && body[0]?.kind === "history-let";
}

/** Put a workflow's instance read gate (`workflow W requires <expr>`, the gate
 *  its instance routes check) ahead of every hand-written query handler that
 *  reads W's instances (`W.instances()` / `W.instance(k)`) — the same leading
 *  `requires` shape as the policy read gate above, evaluated once, before the
 *  read. */
export function applyHandlerInstanceReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  handlers: H[],
  workflows: readonly WorkflowIR[],
): H[] {
  return prependReadGates(
    handlers,
    new Map(
      workflows
        .map(loweredWorkflow)
        .flatMap((w) => (w.instanceReadGate ? [[w.name, w.instanceReadGate]] : [])),
    ),
    (n) => (n.kind === "instance-let" ? n.workflowName : undefined),
    (wf) => `workflow ${wf} instances`,
  );
}

/** Put a projection's read gate (`projection P requires <expr>`, the gate its
 *  read routes check) ahead of every hand-written query handler that reads P's
 *  rows (`P.all()` / `P.get(k)`), in the same leading `requires` shape. */
export function applyHandlerProjectionReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  handlers: H[],
  projections: readonly ProjectionIR[],
): H[] {
  return prependReadGates(
    handlers,
    new Map(
      projections.flatMap((p) => {
        const gate = p.query && loweredProjectionQuery(p.query).requires;
        return gate ? [[p.name, gate]] : [];
      }),
    ),
    (n) => (n.kind === "projection-let" ? n.projectionName : undefined),
    (p) => `projection ${p}`,
  );
}

/** Prepend, per declaration a handler body reads (`readOf` names it), that
 *  declaration's gate as a leading `requires` — once per declaration, and not
 *  when an identical leading `requires` is already there. */
function prependReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  handlers: H[],
  gateOf: ReadonlyMap<string, ExprIR>,
  readOf: (n: WorkflowStmtIR) => string | undefined,
  source: (name: string) => string,
): H[] {
  if (gateOf.size === 0) return handlers;
  return handlers.map((h) => {
    if (h.extern) return h;
    // `own` is what the principal of `body` runs: the caller, or a block's.
    const gated = (body: WorkflowStmtIR[], own: WorkflowStmtIR[]): WorkflowStmtIR[] => {
      const read: string[] = [];
      for (const st of own)
        walkWorkflowStmtsDeep(st, (n) => {
          const name = readOf(n);
          if (name !== undefined && !read.includes(name)) read.push(name);
        });
      const leading = body.filter((_st, i) =>
        body.slice(0, i + 1).every((x) => x.kind === "requires"),
      );
      const gates: WorkflowStmtIR[] = [];
      for (const name of read) {
        const gate = gateOf.get(name);
        if (!gate) continue;
        if (leading.some((st) => st.kind === "requires" && sameExpr(st.expr, gate))) continue;
        gates.push({
          kind: "requires",
          expr: structuredClone(gate),
          source: source(name),
          readGateOf: name,
        });
      }
      return gates.length === 0 ? body : [...gates, ...body];
    };
    const statements = gated(
      mapServiceBlocks(h.statements, (block) => gated(block, blockStatements(block))),
      callerStatements(h.statements),
    );
    return statements === h.statements ? h : { ...h, statements };
  });
}
