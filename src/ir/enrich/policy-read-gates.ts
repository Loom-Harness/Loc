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
  ExprIR,
  PolicyReadGateIR,
  ProjectionIR,
  QueryHandlerIR,
  RepositoryIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { type HandlerActionContext, handlerAction } from "../util/handler-action.js";
import { BY_ID_FIND_NAME, DEFAULT_DENY_GATE } from "../util/read-gates.js";
import { walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";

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
        f.synthesized ? f : { ...f, requires: structuredClone(rule.gate) },
      ),
    };
  });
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

/** The aggregates a handler body reads through its repository — `get` / `find`
 *  / `getBy` / `findBy` / `all` / `history` (a row's trail is a read of that
 *  row), at any nesting depth, in first-read order.
 *  An `if let` that only narrows an in-scope optional (`bound`) reads nothing. */
export function handlerReadAggregates(statements: WorkflowStmtIR[]): string[] {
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
  return out;
}

/** The resources a body reads — a call of a verb that changes nothing outside
 *  the system (`files.get`, `files.list`, `jobs.stats()`), at any nesting
 *  depth, in first-read order.  A `policy { read <resource> requires … }`
 *  gate covers exactly these calls. */
export function bodyReadResources(statements: readonly WorkflowStmtIR[]): string[] {
  const out: string[] = [];
  for (const st of statements)
    walkWorkflowStmtExprsDeep(st, (e) => {
      if (e.kind !== "call" || e.callKind !== "resource-op" || !e.resourceOp) return;
      const op = e.resourceOp;
      if (findVerb(op.resourceKind, op.verb)?.effect !== false) return;
      if (!out.includes(op.resourceName)) out.push(op.resourceName);
    });
  return out;
}

/** The gate of `policy { read AuditEntry requires … }`, as a row's history takes
 *  it: its entries are the rows that line guards.  With no such line the store
 *  refuses every read (a built-in's default), and so does the history.  A context
 *  only frozen backends host carries no store: the line gates its history all the
 *  same, and without one nothing is added. */
export function auditTrailGate(
  aggregates: readonly Pick<AggregateIR, "name" | "builtin">[],
  gates: readonly PolicyReadGateIR[] | undefined,
): ExprIR | undefined {
  const line = gates?.find((g) => g.aggregate === AUDIT_ENTRY_AGGREGATE);
  if (line) return line.gate;
  const store = aggregates.some((a) => a.builtin && a.name === AUDIT_ENTRY_AGGREGATE);
  return store ? DEFAULT_DENY_GATE() : undefined;
}

const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);
export const sameExpr = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a, withoutOrigin) === JSON.stringify(b, withoutOrigin);

function withReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  h: H,
  byAggregate: Map<string, PolicyReadGateIR>,
  /** The gate's source text when the handler is one aggregate read: the
   *  read's name, which the 403 detail spells. */
  read?: string,
): H {
  if (h.extern) return h;
  const statements = gatedStatements(h.statements, byAggregate, read);
  return statements === h.statements ? h : { ...h, statements };
}

/** `statements` with the read gate of each gated aggregate / resource the body
 *  reads put ahead of it, once, unless a leading `requires` already is it.
 *  Returns the same array when nothing is owed. */
function gatedStatements(
  statements: WorkflowStmtIR[],
  byAggregate: ReadonlyMap<string, PolicyReadGateIR>,
  read?: string,
): WorkflowStmtIR[] {
  const leading: WorkflowStmtIR[] = [];
  for (const st of statements) {
    if (st.kind !== "requires") break;
    leading.push(st);
  }
  const gates: WorkflowStmtIR[] = [];
  for (const agg of [...handlerReadAggregates(statements), ...bodyReadResources(statements)]) {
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
): WorkflowIR[] {
  if (!gates || gates.length === 0) return workflows;
  const byAggregate = new Map<string, PolicyReadGateIR>();
  for (const g of gates) if (!byAggregate.has(g.aggregate)) byAggregate.set(g.aggregate, g);
  return workflows.map((wf) => {
    let changed = false;
    const creates = wf.creates.map((c) => {
      if (c.triggerKind !== "command") return c;
      const statements = gatedStatements(c.statements, byAggregate);
      if (statements === c.statements) return c;
      changed = true;
      return { ...c, statements };
    });
    if (!changed) return wf;
    const primary = wf.creates.find((c) => c.name === null) ?? wf.creates[0];
    const facade =
      primary && primary.triggerKind === "command"
        ? gatedStatements(wf.statements, byAggregate)
        : wf.statements;
    return { ...wf, creates, statements: facade };
  });
}

/** Put the aggregate's `policy { read X requires … }` gate ahead of every
 *  hand-written handler whose body reads X.  A handler whose body is one
 *  aggregate write (an operation or a destroy, `handlerAction`) is that write
 *  behind a route: its write gates and row scope decide it, as they decide the
 *  aggregate's own route for it, so the read policy is not put ahead of it. */
export function applyHandlerReadGates<H extends QueryHandlerIR | CommandHandlerIR>(
  handlers: H[],
  gates: PolicyReadGateIR[] | undefined,
  ctx: HandlerActionContext,
): H[] {
  if (!gates || gates.length === 0) return handlers;
  const byAggregate = new Map<string, PolicyReadGateIR>();
  for (const g of gates) if (!byAggregate.has(g.aggregate)) byAggregate.set(g.aggregate, g);
  return handlers.map((h) => {
    const action = handlerAction(h, ctx);
    if (action?.kind === "operation" || action?.kind === "destroy") return h;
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
    return withReadGates(h, byAggregate, read);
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
    new Map(workflows.filter((w) => w.instanceReadGate).map((w) => [w.name, w.instanceReadGate!])),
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
    new Map(projections.filter((p) => p.query?.requires).map((p) => [p.name, p.query!.requires!])),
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
    const read: string[] = [];
    for (const st of h.statements)
      walkWorkflowStmtsDeep(st, (n) => {
        const name = readOf(n);
        if (name !== undefined && !read.includes(name)) read.push(name);
      });
    const leading = h.statements.filter((_st, i) =>
      h.statements.slice(0, i + 1).every((x) => x.kind === "requires"),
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
    return gates.length === 0 ? h : { ...h, statements: [...gates, ...h.statements] };
  });
}
