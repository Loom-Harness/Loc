// What a query-time projection may not read of hidden members.  What it may,
// `projectionReadMasks` answers for (`src/ir/enrich/projection-read-masks.ts`).
//
// Two reads nothing answers for, and `projectionMaskReads` refuses them: a row
// taken whole (no `select`), and a `secret`, which nobody may read.  What a
// source's own filter compares is refused at the filter
// (`row-predicate-masks.ts`).

import { allMaskPredicates, secretToAll } from "../enrich/mask-members.js";
import { labels, NO_MEMBERS, type Source } from "../enrich/projection-read-masks.js";
import type { AggregateIR, BoundedContextIR, ExprIR, ProjectionIR } from "../types/loom-ir.js";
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
    c.valueObjects.map((v) => ({ ...v, parentName: v.name, contains: [], operations: [] })),
  );
  const secretsOf = (src: Source): Source => ({
    ...src,
    parts: [...(src.parts ?? []), ...held],
  });
  const labelsRead = (
    src: Source,
    masks: ReadonlyMap<string, ExprIR>,
    of: readonly ExprIR[],
  ): string[] => [...labels(src, masks, of, accept).keys()];
  const membersRead = (src: Source, of: readonly ExprIR[]): string[] =>
    labelsRead(src, allMaskPredicates(src), of);

  const reads: MaskedProjectionRead[] = [];
  const add = (role: "from" | "join", source: string, members: string[], secret = false): void => {
    if (members.length > 0) reads.push({ role, source, members, secret });
  };
  // A select-less row is the source's own, which leaves a `secret` out; its
  // filter still tells what it compared.
  const secretExprs = exprs ?? (p.query?.filter ? [p.query.filter] : []);
  const secretsRead = (src: Source, of: readonly ExprIR[]): string[] => {
    const all = secretsOf(src);
    return labelsRead(all, allMaskPredicates(all, secretToAll), of);
  };
  const addSecrets = (name: string, src: Source, of: readonly ExprIR[]): void =>
    add("from", name, secretsRead(src, of), true);
  // The projection reads a joined row's members off its alias, so by the name of its
  // aggregate, like a part's; the aggregate's own filters read them as its own.
  const addJoinedSecrets = (agg: AggregateIR): void => {
    const row = { ...NO_MEMBERS, parts: [{ ...agg, parentName: agg.name }, ...agg.parts] };
    const own = secretsRead(agg, loweredAggregate(agg).contextFilters);
    const read = secretsRead(row, secretExprs).map((m) =>
      m.startsWith(`${agg.name}.`) ? m.slice(agg.name.length + 1) : m,
    );
    // Two joins of one aggregate read the same expressions.
    if (reads.some((r) => r.secret && r.role === "join" && r.source === agg.name)) return;
    add("join", agg.name, [...new Set([...read, ...own])], true);
  };
  const fromSource = (name: string, src: Source): void => {
    // `projectionReadMasks` answers for these; here they only name what an
    // `exposed(…)` waives.
    membersRead(src, exprs ?? []);
    // A select-less row, or one taken as a value, carries every member.
    const whole = !exprs || exprs.some((e) => e.kind === "this");
    add("from", name, whole ? [...allMaskPredicates(src).keys()] : []);
  };

  const q = p.query;
  if (q?.source && q.sourceKind === "projection") {
    const home = projectionSourceContext(p, host, contexts);
    const fold = home?.projections.find((x) => x.name === q.source);
    if (fold) {
      const rows = { ...NO_MEMBERS, fields: fold.stateFields };
      fromSource(fold.name, rows);
      addSecrets(fold.name, rows, secretExprs);
    }
  }
  if (q?.source && q.sourceKind === "workflow") {
    const flow = host.workflows.find((w) => w.name === q.source);
    const rows = { ...NO_MEMBERS, fields: flow?.stateFields ?? [] };
    addSecrets(q.source, rows, secretExprs);
  }
  for (const s of gatheredRead(p, host, { contexts })) {
    const agg = s.aggregate;
    if (s.role === "from") {
      fromSource(agg.name, agg);
      addSecrets(agg.name, agg, [...secretExprs, ...loweredAggregate(agg).contextFilters]);
      continue;
    }
    membersRead({ ...NO_MEMBERS, parts: agg.parts }, exprs ?? []);
    addJoinedSecrets(agg);
  }
  return { reads, waived };
}
