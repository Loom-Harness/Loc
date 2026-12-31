// `exists <Agg> as <row> where …` — the existential quantifier (#3346).
//
//   loom.exists-outside-query         the quantifier sits in a position that is
//                                     neither compiled into a query nor an
//                                     in-app gate (an operation body, a
//                                     `precondition`, a derived, a page …);
//                                     `#projection` for a projection `where`,
//                                     which has its own renderers
//   loom.exists-cross-context         the quantified aggregate is declared in
//                                     another context that does not share the
//                                     enclosing context's database on every
//                                     deployable hosting it (an EXISTS reads the
//                                     same database as the row it filters)
//   loom.exists-unsupported#self      the quantified aggregate IS the filtered
//                                     row's aggregate (a query position only:
//                                     an in-app read is its own query)
//   loom.exists-unsupported#storage   either side is not a plain relational state
//                                     table (event-sourced, document/embedded
//                                     shape, an inheritance hierarchy)
//   loom.exists-create-gate-own-rows  (warning) a create gate asks that no row of its
//                                     own aggregate exists: it sees the caller's rows
//                                     only, so it does not keep the key free
//
// In a query position every backend renders the quantifier as a correlated
// `EXISTS (SELECT 1 FROM <table> WHERE …)` subquery: the QUERY_SITES below are
// the ones a backend compiles into SQL.  A criterion body is admitted because a
// criterion is inlined at its use site, and that use site is checked here too.
// The other admitted positions are the in-app gates of a create, operation or
// destroy — its `requires` statements and its `when` — where enrichment gives
// the node a synthesized repository read (`read`, `exists-reads.ts`); a node
// there that has none could not be lifted into one, and is refused like any
// other position.

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import type { QuerySite } from "../../../platform/target-facts.js";
import { aggregateAt } from "../../plan/declaration-home.js";
import { createLadder, ladderGates } from "../../plan/gate-ladder.js";
import { sharesStorage } from "../../plan/gathered-read.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  EnrichedAggregateIR,
  EnrichedLoomModel,
  ExprIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { loweredAggregate, loweredUniqueKey } from "../../types/lowered.js";
import { inAppExists } from "../../util/in-app-exists.js";
import { forEachContextExpr, forEachModelExpr } from "../../util/model-exprs.js";
import { walkExprDeep, walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type ExistsIR = Extract<ExprIR, { kind: "exists" }>;

/** The expression sites a backend compiles into a query predicate. */
const QUERY_SITES: ReadonlySet<string> = new Set([
  "AggregateIR.contextFilters",
  "AggregateIR.contextFilterRefs",
  "AggregateIR.tenancyFloor",
  "RowScopeSplit.read",
  "RowScopeSplit.write",
  "AggregateIR.writeScopeFilter",
  "PolicyReadLevelIR.where",
  "PolicyWriteLevelIR.where",
  "PolicyRowRuleIR.where",
  "CriterionIR.body",
  "FindIR.filter",
  "FindIR.criterionRef",
  "RetrievalIR.where",
  "RetrievalIR.criterionRef",
]);

/** Query sites whose renderers carry no EXISTS arm. */
const PROJECTION_SITES: ReadonlySet<string> = new Set([
  "ProjectionQueryIR.filter",
  "ProjectionQueryIR.criterionRef",
]);

/** Why `agg` cannot take part in an EXISTS subquery, or undefined when it can. */
function storageObstacle(agg: AggregateIR, role: string): string | undefined {
  if (agg.persistedAs === "eventLog") return `${role} '${agg.name}' is event-sourced`;
  if (agg.savingShape && agg.savingShape !== "relational")
    return `${role} '${agg.name}' is stored with 'shape: ${agg.savingShape}'`;
  if (agg.isAbstract || agg.extendsAggregate)
    return `${role} '${agg.name}' is part of an inheritance hierarchy`;
  return undefined;
}

function existsNodes(e: ExprIR | undefined): ExistsIR[] {
  const out: ExistsIR[] = [];
  walkExprDeep(e, (x) => {
    if (x.kind === "exists") out.push(x);
  });
  return out;
}

export function validateExistsQuantifiers(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  // An `exists` nested in an in-app read's `where` (a write scope's share
  // rule) renders inside that read's query, so its position is the read's.
  const inRead = new Set<ExprIR>();
  forEachModelExpr(loom, ({ expr }) => {
    if (expr.kind === "exists" && expr.read) {
      walkExprDeep(expr.where, (x) => {
        if (x.kind === "exists") inRead.add(x);
      });
    }
  });

  // 1. Position — every reachable expression, with the site it hangs off.
  forEachModelExpr(loom, ({ expr, source, site }) => {
    if (expr.kind !== "exists") return;
    if (QUERY_SITES.has(site) || expr.read || inRead.has(expr)) return;
    const projection = PROJECTION_SITES.has(site);
    diags.push({
      severity: "error",
      code: "loom.exists-outside-query",
      message: projection
        ? diagMessage("loom.exists-outside-query#projection", { aggregate: expr.aggregate, source })
        : diagMessage("loom.exists-outside-query", { aggregate: expr.aggregate, source }),
      source,
      origin: expr.origin,
    });
  });

  for (const ctx of [
    ...loom.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts)),
    ...loom.contexts,
  ])
    for (const agg of ctx.aggregates) checkCreateGates(agg, `${ctx.name}/${agg.name}`, diags);

  // 3. A reference-collection membership a host cannot spell in a query.
  for (const sys of loom.systems) checkRefMembership(sys, diags);

  // 2. The quantified aggregate, against the context and the filtered row.
  for (const sys of loom.systems) {
    const contexts = sys.subdomains.flatMap((m) => m.contexts);
    for (const ctx of contexts) checkContext(ctx, diags, foreignLookup(ctx, contexts, sys));
  }
  for (const ctx of loom.contexts) checkContext(ctx, diags, () => undefined);
}

/** The `exists` nodes a gate needs to be false: under an odd number of `!`. */
function negatedExists(e: ExprIR, negated = false): ExistsIR[] {
  switch (e.kind) {
    case "exists":
      return negated ? [e] : [];
    case "paren":
      return negatedExists(e.inner, negated);
    case "unary":
      return e.op === "!" ? negatedExists(e.operand, !negated) : [];
    case "binary":
      return e.op === "&&" || e.op === "||"
        ? [...negatedExists(e.left, negated), ...negatedExists(e.right, negated)]
        : [];
    default:
      return [];
  }
}

/** The fields of the row an `exists` quantifies over that its predicate reads. */
function rowFields({ binding, where }: ExistsIR): Set<string> {
  const read = new Set<string>();
  walkExprDeep(where, (x) => {
    if (x.kind === "member" && x.receiver.kind === "ref" && x.receiver.name === binding)
      read.add(x.member);
  });
  return read;
}

/** A create gate `!exists <the aggregate itself>` reads the rows its caller may read, and
 *  two creates at once both find none.  A `unique (…)` over fields the gate tests holds
 *  the key, so the gate is then only the nicer refusal. */
function checkCreateGates(agg: AggregateIR, source: string, diags: LoomDiagnostic[]): void {
  for (const create of agg.creates ?? []) {
    const own = ladderGates(createLadder(create), "requires")
      .flatMap((g) => negatedExists(g.expr))
      .filter((x) => x.context === undefined && x.aggregate === agg.name)
      .find((x) => {
        const read = rowFields(x);
        return !agg.uniqueKeys.some((k) => loweredUniqueKey(k).columns.every((f) => read.has(f)));
      });
    if (!own) continue;
    diags.push({
      severity: "warning",
      code: "loom.exists-create-gate-own-rows",
      message: diagMessage("loom.exists-create-gate-own-rows", { aggregate: agg.name }),
      source,
      origin: own.origin ?? create.origin ?? agg.origin,
    });
  }
}

/** True when `e` tests membership of a reference collection (`X id[]`). */
function testsRefMembership(e: ExprIR | undefined): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    if (
      x.kind === "method-call" &&
      x.member === "contains" &&
      x.receiverType.kind === "array" &&
      x.receiverType.element.kind === "id"
    )
      found = true;
  });
  return found;
}

/** Refuse a reference-collection membership at the query positions where a
 *  hosting deployable's facts say its renderer cannot spell it.  Dapper writes
 *  its own join-table SQL at every position, so it is judged at none. */
function checkRefMembership(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((m) => m.contexts);
  const reported = new Set<string>();
  for (const ctx of contexts) {
    for (const host of sys.deployables) {
      if (!host.contextNames.includes(ctx.name) || host.persistence === "dapper") continue;
      const facts = factsFor(host.platform);
      const underExists = facts?.noRefMembershipUnderExists ?? [];
      const check = (e: ExprIR | undefined, site: QuerySite, source: string): void => {
        if (!underExists.includes(site) || reported.has(source)) return;
        for (const x of existsNodes(e)) {
          const target = aggregateAt(quantified(x), ctx, contexts)?.agg;
          const scope = target ? loweredAggregate(target).contextFilters : [];
          if (!testsRefMembership(x.where) && !scope.some(testsRefMembership)) continue;
          reported.add(source);
          diags.push({
            severity: "error",
            code: "loom.exists-unsupported",
            message: diagMessage("loom.exists-unsupported#ref-membership", {
              aggregate: x.aggregate,
              source,
              dName: host.name,
              platform: host.platform,
            }),
            source,
            origin: x.origin,
          });
          return;
        }
      };
      for (const agg of ctx.aggregates) {
        const source = `${ctx.name}/${agg.name}`;
        const filters = [
          ...loweredAggregate(agg).contextFilters,
          loweredAggregate(agg).writeScopeFilter,
        ];
        for (const f of filters) check(f, "rowFilter", source);
        // A document or event-sourced aggregate filters in memory.
        if (
          facts?.noRefMembershipRowFilter &&
          !reported.has(source) &&
          agg.persistedAs !== "eventLog" &&
          ((agg as EnrichedAggregateIR).savingShape ?? "relational") === "relational" &&
          filters.some(testsRefMembership)
        ) {
          reported.add(source);
          diags.push({
            severity: "error",
            code: "loom.criterion-not-selectable",
            message: diagMessage("loom.criterion-not-selectable#ref-membership", {
              name: agg.name,
              dName: host.name,
              platform: host.platform,
            }),
            source,
            origin: agg.origin,
          });
        }
      }
      for (const repo of ctx.repositories)
        for (const f of repo.finds) check(f.filter, "find", `${ctx.name}/${repo.name}.${f.name}`);
      for (const r of ctx.retrievals ?? []) check(r.where, "retrieval", `${ctx.name}/${r.name}`);
    }
  }
}

/** The aggregate an `exists` in `ctx` may quantify from another context: one
 *  declared in a context that every deployable hosting `ctx` also hosts, on
 *  the same storage, so the subquery reads one database.  A frozen host refuses
 *  it through the freeze (`expr:existsCrossContext@query`). */
function foreignLookup(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  sys: DeclaredSystemIR,
): (x: ExistsIR) => AggregateIR | undefined {
  const hosts = sys.deployables.filter(
    (d) => d.targetName === undefined && d.contextNames.includes(ctx.name),
  );
  return (x) => {
    const found = aggregateAt(quantified(x), ctx, contexts);
    if (!found || found.home === ctx) return undefined;
    const owner = found.home;
    const reached =
      hosts.length > 0 &&
      hosts.every(
        (d) =>
          d.contextNames.includes(owner.name) &&
          sharesStorage(d, sys, ctx.name, owner.name) === true,
      );
    return reached ? found.agg : undefined;
  };
}

/** The reference an `exists` names its aggregate by. */
const quantified = (x: ExistsIR) => ({ name: x.aggregate, context: x.context });

/** The `exists` nodes in `ctx` that quantify an aggregate of another context,
 *  or one no context declares. */
export function foreignExists(ctx: BoundedContextIR): ExistsIR[] {
  const own = new Set(ctx.aggregates.map((a) => a.name));
  const out: ExistsIR[] = [];
  forEachContextExpr(ctx, ({ expr }) => {
    walkExprDeep(expr, (x) => {
      if (
        x.kind === "exists" &&
        (x.context !== undefined || !own.has(x.aggregate)) &&
        !out.includes(x)
      )
        out.push(x);
    });
  });
  return out;
}

/** Every operation call, in a command handler or a workflow body, whose
 *  operation's `requires` or `when` holds an in-app `exists`.  The node's body
 *  renderer evaluates the gate at the call, through the quantified aggregate's
 *  repository; a frozen target's does not, so `call:guardedOp@body` refuses the
 *  call there. */
export function guardedOpCalls(
  ctx: BoundedContextIR,
): { readonly owner: string; readonly call: string }[] {
  const guarded = new Set<string>();
  for (const agg of ctx.aggregates)
    for (const op of agg.operations)
      if (inAppExists(op).some((x) => x.read)) guarded.add(`${agg.name}.${op.name}`);
  const out: { owner: string; call: string }[] = [];
  if (guarded.size === 0) return out;
  const bodies: [string, readonly WorkflowStmtIR[]][] = [
    ...(ctx.commandHandlers ?? []).map((h): [string, WorkflowStmtIR[]] => [h.name, h.statements]),
    ...(ctx.workflows ?? []).flatMap((wf): [string, WorkflowStmtIR[]][] => [
      [wf.name, wf.statements],
      ...wf.creates.map((c): [string, WorkflowStmtIR[]] => [wf.name, c.statements]),
      ...wf.subscriptions.map((o): [string, WorkflowStmtIR[]] => [wf.name, o.statements]),
    ]),
  ];
  for (const [owner, statements] of bodies) {
    for (const top of statements) {
      walkWorkflowStmtsDeep(top, (s) => {
        if (s.kind !== "op-call" || !guarded.has(`${s.aggName}.${s.op}`)) return;
        out.push({ owner: `${ctx.name}/${owner}`, call: `${s.aggName}.${s.op}` });
      });
    }
  }
  return out;
}

function checkContext(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  foreign: (x: ExistsIR) => AggregateIR | undefined,
): void {
  const byName = new Map(ctx.aggregates.map((a) => [a.name, a]));
  const reported = new WeakSet<ExistsIR>();
  const check = (e: ExprIR | undefined, host: AggregateIR | undefined, source: string): void => {
    for (const x of existsNodes(e)) {
      if (reported.has(x)) continue;
      const target = x.context === undefined ? byName.get(x.aggregate) : foreign(x);
      if (!target) {
        reported.add(x);
        diags.push({
          severity: "error",
          code: "loom.exists-cross-context",
          message: diagMessage("loom.exists-cross-context", {
            aggregate: x.aggregate,
            context: ctx.name,
            source,
          }),
          source,
          origin: x.origin,
        });
        continue;
      }
      if (host === target) {
        reported.add(x);
        diags.push({
          severity: "error",
          code: "loom.exists-unsupported",
          message: diagMessage("loom.exists-unsupported#self", { aggregate: x.aggregate, source }),
          source,
          origin: x.origin,
        });
        continue;
      }
      const why =
        storageObstacle(target, "the quantified aggregate") ??
        (host ? storageObstacle(host, "the filtered aggregate") : undefined);
      if (why) {
        reported.add(x);
        diags.push({
          severity: "error",
          code: "loom.exists-unsupported",
          message: diagMessage("loom.exists-unsupported#storage", {
            aggregate: x.aggregate,
            source,
            why,
          }),
          source,
          origin: x.origin,
        });
      }
    }
  };
  for (const agg of ctx.aggregates) {
    for (const f of loweredAggregate(agg).contextFilters) check(f, agg, `${ctx.name}/${agg.name}`);
    check(loweredAggregate(agg).writeScopeFilter, agg, `${ctx.name}/${agg.name}`);
    // In-app gates: no enclosing row, so only the quantified side is checked.
    for (const op of [...agg.creates, ...agg.operations, ...agg.destroys]) {
      const source = `${ctx.name}/${agg.name}.${op.name}`;
      check(op.when, undefined, source);
      for (const s of op.statements) if (s.kind === "requires") check(s.expr, undefined, source);
    }
  }
  const hostOf = (t: { kind: string; name?: string }): AggregateIR | undefined =>
    t.kind === "entity" && t.name ? byName.get(t.name) : undefined;
  for (const c of ctx.criteria ?? []) check(c.body, hostOf(c.targetType), `${ctx.name}/${c.name}`);
  for (const r of ctx.retrievals ?? [])
    check(r.where, hostOf(r.targetType), `${ctx.name}/${r.name}`);
  for (const repo of ctx.repositories) {
    const host = byName.get(repo.aggregateName);
    for (const f of repo.finds) check(f.filter, host, `${ctx.name}/${repo.name}.${f.name}`);
  }
}
