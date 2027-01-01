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
  ExprIR,
  FieldIR,
  OperationIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { membersReached, membersRead } from "../util/members-read.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import { walkStmtDeep, walkStmtExprsDeep, walkWorkflowStmtExprsDeep } from "../util/walk.js";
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

type Rows = Pick<AggregateIR, "fields" | "contains" | "derived" | "functions">;

const meet = (names: Iterable<string>, others: ReadonlySet<string>): boolean =>
  [...names].some((name) => others.has(name));

/** Whether one of `roots`, expressions over a row of `agg`, reads a part or a list of it. */
const readsLists = (agg: Rows, roots: readonly (ExprIR | undefined)[]): boolean =>
  meet(membersRead(agg, roots), new Set(listMembers(agg)));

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

/** The plain fields an operation assigns beside a part or a list, such as a stored total.  The
 *  canonical `update` keeps nothing in step: it assigns what the request says. */
function keptWithLists(agg: AggregateIR): Set<string> {
  const lists = new Set(listMembers(agg));
  return new Set(
    agg.operations
      .filter((op) => !isMergePatchUpdate(op))
      .map((op) => bodyOf(agg, op))
      .filter(({ reads, assigned }) => meet(assigned, lists) || readsLists(agg, reads))
      .flatMap(({ assigned }) => [...assigned])
      .filter((name) => !lists.has(name)),
  );
}

/** Whether `op` decides by a part or a list of `agg`: it reads one, itself or through what it
 *  calls, or assigns a field that an invariant holds together with one, or with a field that
 *  is kept in step with them. */
export function judgesByLists(agg: AggregateIR, op: OperationIR): boolean {
  const { reads, assigned } = bodyOf(agg, op);
  if (readsLists(agg, reads)) return true;
  const kept = keptWithLists(agg);
  return agg.invariants.some((i) => {
    const held = membersRead(agg, [i.expr, i.guard]);
    return meet(held, assigned) && (readsLists(agg, [i.expr, i.guard]) || meet(held, kept));
  });
}

/** Whether the rules of a `destroy` read a part or a list of the row. */
export const destroyJudgesByLists = (agg: AggregateIR, gates: readonly { expr: ExprIR }[]) =>
  readsLists(
    agg,
    gates.map((g) => g.expr),
  );

/** The names a handler or workflow body gives rows whose parts or lists it reads: of the row
 *  itself, or by handing the whole row to a domain service.  What it then does to the row is
 *  held to what it read. */
export function rowsReadByLists(
  statements: readonly WorkflowStmtIR[],
  aggregates: readonly AggregateIR[],
): ReadonlySet<string> {
  const rows = new Set<string>();
  const typed = (t: TypeIR | undefined): AggregateIR | undefined =>
    t?.kind === "entity" ? aggregates.find((a) => a.name === t.name) : undefined;
  const see = (e: ExprIR): void => {
    if ("receiver" in e && "receiverType" in e && e.receiver.kind === "ref") {
      const agg = typed(e.receiverType);
      if (agg && meet(membersReached(agg, e.member), new Set(listMembers(agg))))
        rows.add(e.receiver.name);
    }
    const handed = "callKind" in e && e.callKind === "domain-service" ? e.args : [];
    for (const arg of handed) {
      const agg = arg.kind === "ref" ? typed(arg.type) : undefined;
      if (arg.kind === "ref" && agg && listMembers(agg).length > 0) rows.add(arg.name);
    }
  };
  for (const s of statements) walkWorkflowStmtExprsDeep(s, see);
  return rows;
}

/** The plain fields of `agg`, those an invariant ties together in one group, but for the ones
 *  kept in step with the parts (`judgesByLists` holds what is tied to those).  A save that
 *  leaves the others to another request writes a group whole, so that it stores values the
 *  invariant was checked for. */
export function plainFieldGroups(agg: AggregateIR, except: readonly string[] = []): FieldIR[][] {
  const left = agg.fields.filter((f) => !isList(f.type) && !except.includes(f.name));
  const kept = keptWithLists(agg);
  let groups = left.map((f) => [f]);
  for (const i of agg.invariants) {
    const read = membersRead(agg, [i.expr, i.guard]);
    const tied = groups.filter((g) => g.some((f) => read.has(f.name) && !kept.has(f.name)));
    if (tied.length < 2) continue;
    groups = groups.flatMap((g) => (g === tied[0] ? [tied.flat()] : tied.includes(g) ? [] : [g]));
  }
  return groups;
}
