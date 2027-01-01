// Which operations decide something by the parts and lists of their aggregate.
//
//   operation close() { total := lines.sum(l => l.price) }     // reads them
//   operation rename(to: string) { title := to }               // does not
//
// A save that changes plain fields alone is not refused when somebody saved the row since
// its load: among those the last write wins.  What an operation worked out of the parts it
// had loaded is another matter, because the parts may be others by now.  So its save is held
// to the version of the row like one that changes a part.  An invariant over both a part and
// a field the operation assigns makes it one of these too: it was checked against those parts.

import type { AggregateIR, ExprIR, OperationIR, TypeIR } from "../types/loom-ir.js";
import { membersRead } from "../util/members-read.js";
import { walkStmtDeep, walkStmtExprsDeep } from "../util/walk.js";
import { statementsRunBy } from "./called-operations.js";

export const isList = (t: TypeIR): boolean =>
  t.kind === "array" || (t.kind === "optional" && isList(t.inner));

/** The members of `agg` that are a part or a list. */
export const listMembers = (agg: Pick<AggregateIR, "fields" | "contains">): string[] => [
  ...agg.fields.filter((f) => isList(f.type)).map((f) => f.name),
  ...agg.contains.map((c) => c.name),
];

/** Whether `op` reads a part or a list of `agg`, itself or through what it calls, or assigns a
 *  field that an invariant holds together with one. */
export function judgesByLists(agg: AggregateIR, op: OperationIR): boolean {
  const lists = new Set(listMembers(agg));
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
  const touches = (roots: readonly (ExprIR | undefined)[], names: ReadonlySet<string>): boolean =>
    [...membersRead(agg, roots)].some((name) => names.has(name));
  return (
    touches(reads, lists) ||
    agg.invariants.some(
      (i) => touches([i.expr, i.guard], lists) && touches([i.expr, i.guard], assigned),
    )
  );
}
