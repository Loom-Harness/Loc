// What a query-time projection reads of hidden members that nothing redacts in
// its rows, by the label flow (`src/ir/enrich/mask-flow.ts`).
//
// A row is answered as computed.  Of the sources it is computed from, only a
// joined aggregate's own members are redacted where they are read
// (`producerReadContract`).  That leaves three reads:
//
//   - any masked member of the `from` source, an aggregate or a folded
//     projection's stored rows;
//   - a masked member of a contained part of a joined aggregate;
//   - a capability filter of a source: which rows come back tells what it
//     compared.
//
// No join redacts a `secret`, so one read from any source counts.

import { allMaskPredicates, maskedMembersRead, secretToAll } from "../enrich/mask-members.js";
import type { BoundedContextIR, ExprIR, ProjectionIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { aggregateArg } from "../types/projection.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { gatheredRead } from "./gathered-read.js";

export interface MaskedProjectionRead {
  /** The aggregate or projection the members are read off. */
  source: string;
  role: "from" | "join";
  members: string[];
  /** The members are `secret`s. */
  secret: boolean;
}

export interface ProjectionMaskReads {
  reads: MaskedProjectionRead[];
  /** Every `exposed(…)` in the projection, with the members it waives. */
  waived: ReadonlyMap<ExprIR, readonly string[]>;
}

type Source = Parameters<typeof maskedMembersRead>[0];

const NO_MEMBERS = { fields: [], derived: [], functions: [] };

/** Every expression of `p`'s query that reads a row; undefined for a
 *  select-less projection, whose rows are the source's. */
function rowExprs(p: ProjectionIR): ExprIR[] | undefined {
  const q = p.query;
  if (!q?.selects) return undefined;
  return [
    ...(q.filter ? [q.filter] : []),
    ...(q.groupBy ?? []),
    ...q.selects.flatMap((s) => [s.expr, aggregateArg(s.aggregate) ?? []].flat()),
    ...q.joins.map((j) => j.idRef),
  ];
}

export function projectionMaskReads(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): ProjectionMaskReads {
  const waived = new Map<ExprIR, string[]>();
  const accept = (e: ExprIR, members: Iterable<string>): void => {
    waived.set(e, [...new Set([...(waived.get(e) ?? []), ...members])]);
  };
  const exprs = rowExprs(p);
  // A value object is read like a part: a row holds it whole.
  const held = contexts.flatMap((c) =>
    c.valueObjects.map((v) => ({ ...v, parentName: v.name, contains: [] })),
  );
  const secretsOf = (src: Source): Source => ({
    ...src,
    parts: [...(src.parts ?? []), ...held],
  });
  const labelsRead = (
    src: Source,
    masks: ReadonlyMap<string, ExprIR>,
    of: readonly ExprIR[],
  ): string[] => [
    ...new Set(
      of.flatMap((e) => [
        ...maskedMembersRead(src, e, (x, l) => accept(x, l.keys()), masks).keys(),
      ]),
    ),
  ];
  const membersRead = (src: Source, of: readonly ExprIR[]): string[] =>
    labelsRead(src, allMaskPredicates(src), of);

  const reads: MaskedProjectionRead[] = [];
  const add = (role: "from" | "join", source: string, members: string[], secret = false): void => {
    if (members.length > 0) reads.push({ role, source, members, secret });
  };
  // A select-less row is the source's own, which leaves a `secret` out; its
  // filter still tells what it compared.
  const secretExprs = exprs ?? (p.query?.filter ? [p.query.filter] : []);
  const addSecrets = (role: "from" | "join", name: string, src: Source, of: ExprIR[]): void => {
    const all = secretsOf(src);
    add(role, name, labelsRead(all, allMaskPredicates(all, secretToAll), of), true);
  };
  const fromSource = (name: string, src: Source, filters: readonly ExprIR[]): void => {
    // A select-less row, or one taken as a value, carries every member.
    const whole = !exprs || exprs.some((e) => e.kind === "this");
    add(
      "from",
      name,
      whole ? [...allMaskPredicates(src).keys()] : membersRead(src, [...exprs, ...filters]),
    );
  };

  const q = p.query;
  if (q?.source && q.sourceKind === "projection") {
    const home = projectionSourceContext(p, host, contexts);
    const fold = home?.projections.find((x) => x.name === q.source);
    if (fold) {
      const rows = { ...NO_MEMBERS, fields: fold.stateFields };
      fromSource(fold.name, rows, []);
      addSecrets("from", fold.name, rows, secretExprs);
    }
  }
  if (q?.source && q.sourceKind === "workflow") {
    const flow = host.workflows.find((w) => w.name === q.source);
    const rows = { ...NO_MEMBERS, fields: flow?.stateFields ?? [] };
    addSecrets("from", q.source, rows, secretExprs);
  }
  for (const s of gatheredRead(p, host, { contexts })) {
    const agg = s.aggregate;
    if (s.role === "from") {
      fromSource(agg.name, agg, loweredAggregate(agg).contextFilters);
      addSecrets("from", agg.name, agg, [...secretExprs, ...loweredAggregate(agg).contextFilters]);
      continue;
    }
    const parts = { ...NO_MEMBERS, parts: agg.parts };
    add("join", agg.name, [
      ...new Set([
        ...membersRead(parts, exprs ?? []),
        ...membersRead(agg, loweredAggregate(agg).contextFilters),
      ]),
    ]);
    addSecrets("join", agg.name, agg, [...secretExprs, ...loweredAggregate(agg).contextFilters]);
  }
  return { reads, waived };
}
