// Which operations decide something by the parts and lists of their aggregate.
//
//   operation close() { total := lines.sum(l => l.price) }     // reads them
//   operation rename(to: string) { title := to }               // does not
//   destroy requires lines.count == 0 { }                      // reads them
//   commandHandler Close(c: Close) { let o = Order.get(c.id)  o.setTotal(o.lines.count) }
//
// A save that changes plain fields alone is not refused when somebody saved the row since
// its load: among those the last write wins.  What an operation worked out of the parts it
// had loaded is another matter, because the parts may be others by now.  So its save is held
// to the version of the row like one that changes a part.  An invariant over both a part and
// a field the operation assigns makes it one of these too: it was checked against those parts.

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  FieldIR,
  OperationIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { membersReached, membersRead } from "../util/members-read.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import {
  walkExprDeep,
  walkStmtDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import { statementsRunBy } from "./called-operations.js";

export const isList = (t: TypeIR): boolean =>
  t.kind === "array" || (t.kind === "optional" && isList(t.inner));

/** The members of `agg` that are a part or a list. */
export const listMembers = (agg: Pick<AggregateIR, "fields" | "contains">): string[] => [
  ...agg.fields.filter((f) => isList(f.type)).map((f) => f.name),
  ...agg.contains.map((c) => c.name),
];

/** Whether `agg` has a part or a list, so that a save compares it with what was loaded.  The
 *  version of a stream does that for an event-sourced one. */
export const savesAsRead = (agg: AggregateIR): boolean =>
  !agg.isAbstract && !agg.builtin && agg.persistedAs !== "eventLog" && listMembers(agg).length > 0;

const meet = (names: Iterable<string>, others: ReadonlySet<string>): boolean =>
  [...names].some((name) => others.has(name));

/** What the body of `op` and of what it calls reads, and the members it assigns. */
function bodyOf(agg: AggregateIR, op: OperationIR) {
  const reads: ExprIR[] = op.when ? [op.when] : [];
  const assigned = new Set<string>();
  for (const s of statementsRunBy(agg, op)) {
    walkStmtExprsDeep(s, (e) => reads.push(e));
    walkStmtDeep(s, (inner) => {
      // The path a write goes to; the target of a call is no path.
      const target = "target" in inner ? inner.target : undefined;
      if (typeof target === "object") assigned.add(target.segments[0]!);
    });
  }
  return { reads, assigned };
}

/** The stored totals: the plain fields an operation that reads or changes a part or a list
 *  works out of one, or counts on from what they are (`total := total + qty`).  The canonical
 *  `update` keeps none: it assigns what the request says. */
function totalsOf(agg: AggregateIR): Set<string> {
  const lists = new Set(listMembers(agg));
  const totals = new Set<string>();
  for (const op of agg.operations) {
    if (isMergePatchUpdate(op)) continue;
    const { reads, assigned } = bodyOf(agg, op);
    if (!meet(assigned, lists) && !meet(membersRead(agg, reads), lists)) continue;
    // The locals that hold something of a part or a list.
    const locals = new Set<string>();
    const ofLists = (value: ExprIR): boolean => {
      if (meet(membersRead(agg, [value]), lists)) return true;
      let held = false;
      walkExprDeep(value, (e) => {
        held ||= e.kind === "ref" && locals.has(e.name);
      });
      return held;
    };
    for (const s of statementsRunBy(agg, op))
      walkStmtDeep(s, (inner) => {
        if (inner.kind === "let" && ofLists(inner.expr)) locals.add(inner.name);
        if ("iterable" in inner && ofLists(inner.iterable)) locals.add(inner.var);
        const target = "target" in inner && "value" in inner ? inner.target : undefined;
        if (typeof target !== "object" || !("value" in inner)) return;
        const field = target.segments[0]!;
        const counts = "collection" in inner || membersRead(agg, [inner.value]).has(field);
        if (!lists.has(field) && (counts || ofLists(inner.value))) totals.add(field);
      });
  }
  return totals;
}

/** What says something of the parts of `agg`: its parts, its lists and its stored totals. */
const partFacts = (agg: AggregateIR): Set<string> =>
  listMembers(agg).length === 0 ? new Set() : new Set([...listMembers(agg), ...totalsOf(agg)]);

/** Whether `op` decides by the parts or lists of `agg`: it reads one or a stored total, itself
 *  or through what it calls, or assigns such a total, or a field that an invariant ties to
 *  either.  The canonical `update` overwrites a total as it does any field. */
export function judgesByLists(agg: AggregateIR, op: OperationIR): boolean {
  const facts = partFacts(agg);
  const { reads, assigned } = bodyOf(agg, op);
  if (meet(membersRead(agg, reads), facts)) return true;
  if (!isMergePatchUpdate(op) && meet(assigned, facts)) return true;
  return agg.invariants.some((i) => {
    const held = membersRead(agg, [i.expr, i.guard]);
    return meet(held, assigned) && meet(held, facts);
  });
}

/** Whether the rules of a `destroy` read a part, a list or a stored total of the row. */
export const destroyJudgesByLists = (
  agg: AggregateIR,
  gates: readonly { expr: ExprIR }[],
): boolean =>
  meet(
    membersRead(
      agg,
      gates.map((g) => g.expr),
    ),
    partFacts(agg),
  );

type Reads = Pick<BoundedContextIR, "aggregates" | "retrievals" | "criteria" | "repositories">;

/** The names a handler or workflow body gives rows whose parts, lists or stored totals it
 *  reads: of the row itself, by handing the whole row to a domain service, or in the query
 *  that found it.  What it then does to the row is held to what it read. */
export function rowsReadByLists(
  statements: readonly WorkflowStmtIR[],
  ctx: Reads,
): ReadonlySet<string> {
  const rows = new Set<string>();
  const named = (name: string): AggregateIR | undefined =>
    ctx.aggregates.find((a) => a.name === name);
  const typed = (t: TypeIR | undefined): AggregateIR | undefined =>
    t?.kind === "entity" ? named(t.name) : undefined;
  const see = (e: ExprIR): void => {
    if ("receiver" in e && "receiverType" in e && e.receiver.kind === "ref") {
      const agg = typed(e.receiverType);
      if (agg && meet(membersReached(agg, e.member), partFacts(agg))) rows.add(e.receiver.name);
    }
    const handed = "callKind" in e && e.callKind === "domain-service" ? e.args : [];
    for (const arg of handed) {
      const agg = arg.kind === "ref" ? typed(arg.type) : undefined;
      if (arg.kind === "ref" && agg && listMembers(agg).length > 0) rows.add(arg.name);
    }
  };
  const found = (st: WorkflowStmtIR): void => {
    const row = "var" in st ? st.var : "name" in st ? st.name : undefined;
    if (row === undefined) return;
    // A loop over a list the body bound, or an `if let` over such a binding.
    const from = "iterable" in st ? [st.iterable] : "retrievalArgs" in st ? st.retrievalArgs : [];
    if (from.some((e) => e.kind === "ref" && rows.has(e.name))) rows.add(row);
    const agg = "aggName" in st ? named(st.aggName) : undefined;
    if (agg && meet(membersRead(agg, [queryOf(st, ctx)]), partFacts(agg))) rows.add(row);
  };
  for (const s of statements) {
    walkWorkflowStmtExprsDeep(s, see);
    walkWorkflowStmtsDeep(s, found);
  }
  return rows;
}

/** The condition of the query that `st` binds rows by. */
function queryOf(st: WorkflowStmtIR, ctx: Reads): ExprIR | undefined {
  const retrieval = "retrievalName" in st && st.retrievalName;
  if (retrieval) return ctx.retrievals.find((r) => r.name === retrieval)?.where;
  const criterion = "synthCriterion" in st && st.synthCriterion?.name;
  if (criterion) return ctx.criteria.find((c) => c.name === criterion)?.body;
  const method = "findMethod" in st ? st.findMethod : "method" in st ? st.method : undefined;
  const repo = "repoName" in st ? ctx.repositories.find((r) => r.name === st.repoName) : undefined;
  return repo?.finds.find((f) => f.name === method)?.filter;
}

/** The plain fields of `agg`, those an invariant ties together in one group, but for the
 *  stored totals (`judgesByLists` holds what is tied to those).  A save that
 *  leaves the others to another request writes a group whole, so that it stores values the
 *  invariant was checked for. */
export function plainFieldGroups(agg: AggregateIR, except: readonly string[] = []): FieldIR[][] {
  const left = agg.fields.filter((f) => !isList(f.type) && !except.includes(f.name));
  const kept = totalsOf(agg);
  let groups = left.map((f) => [f]);
  for (const i of agg.invariants) {
    const read = membersRead(agg, [i.expr, i.guard]);
    const tied = groups.filter((g) => g.some((f) => read.has(f.name) && !kept.has(f.name)));
    if (tied.length < 2) continue;
    groups = groups.flatMap((g) => (g === tied[0] ? [tied.flat()] : tied.includes(g) ? [] : [g]));
  }
  return groups;
}
