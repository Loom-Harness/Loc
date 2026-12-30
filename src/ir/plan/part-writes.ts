// Which contained parts an aggregate's bodies change in place, and whose
// invariants the end of a body therefore checks.
//
// A body writes a part field by field (`l.qty := q`), and the rules hold once,
// when the body is done: every part it touched, then the aggregate.  A part
// nobody touched is not checked: an invariant guards a change, not a stored
// row.  Only a part some body can touch, and that has a rule, takes part in
// that; the parts around it lead to it.

import type { AggregateIR, ExprIR, StmtIR } from "../types/loom-ir.js";
import { isPartGet } from "../util/collection-op-site.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";

export interface PartWrites {
  /** Each part some body writes, with the members written. */
  readonly written: ReadonlyMap<string, ReadonlySet<string>>;
  /** The parts the end of a body visits: a written one with an invariant, and
   *  each part that holds one of these. */
  readonly settled: ReadonlySet<string>;
}

type Host = Pick<AggregateIR, "parts" | "operations" | "creates" | "appliers">;

/** The bodies that may change the aggregate's parts. */
export const partWritingBodies = (agg: Host): readonly (readonly StmtIR[])[] => [
  ...agg.operations.map((o) => o.statements),
  ...(agg.creates ?? []).map((c) => c.statements),
  ...(agg.appliers ?? []).map((a) => a.statements),
  ...agg.parts.flatMap((p) => p.operations.map((o) => o.statements)),
];

/** Whether some body of the aggregate selects a part by its id. */
export function selectsPartById(agg: Host): boolean {
  let found = false;
  const see = (e: ExprIR): void => {
    found ||= isPartGet(e);
  };
  for (const body of partWritingBodies(agg)) for (const s of body) walkStmtExprsDeep(s, see);
  return found;
}

export function partWritesOf(agg: Host): PartWrites {
  const written = new Map<string, Set<string>>();
  const collect = (s: StmtIR): void => {
    if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return;
    const { into } = s.target;
    if (!into) return;
    const members = written.get(into.part) ?? new Set<string>();
    written.set(into.part, members.add(into.member));
  };
  for (const body of partWritingBodies(agg)) for (const s of body) walkStmtsDeep(s, collect);

  const settled = new Set(
    agg.parts.filter((p) => written.has(p.name) && p.invariants.length > 0).map((p) => p.name),
  );
  for (let grew = settled.size > 0; grew; ) {
    grew = false;
    for (const p of agg.parts) {
      if (settled.has(p.name) || !p.contains.some((c) => settled.has(c.partName))) continue;
      settled.add(p.name);
      grew = true;
    }
  }
  return { written, settled };
}
