// What a query-time projection answers of the masked members it reads
// (`mask-flow.ts` follows the value):
//
//   - a `select` computed from a masked member of the `from` source (an
//     aggregate, or a folded projection's stored rows), or of a contained part
//     of a joined aggregate, or read through a join whose key is such a member,
//     answers null to a caller the mask refuses;
//   - a masked member in the `where` or the `group by` decides which rows come
//     back, so the caller is refused (403), as on any read
//     (`applyMaskReadGates`, `mask-gates.ts`).
//
// The value is nulled while the row is computed, so a query handler that reads
// the rows (`P.all()`) holds null too.  It is computed for the principal the
// read runs as: a row read as another principal keeps its labels
// (`BodyScope.rowOf`).

import type { BoundedContextIR, ExprIR, ProjectionIR } from "../types/loom-ir.js";
import { aggregateArg } from "../types/projection.js";
import { homeOf } from "../util/home-of.js";
import { projectionSourceAggregate, projectionSourceContext } from "../util/projection-source.js";
import { mapExprChildren, walkExprDeep } from "../util/walk.js";
import { allMaskPredicates, conjoinPredicates, maskedMembersRead } from "./mask-members.js";

export type Source = Parameters<typeof maskedMembersRead>[0];

export const NO_MEMBERS = { fields: [], derived: [], functions: [] };

/** Told what an `exposed(…)` waives. */
export type Accept = (e: ExprIR, members: Iterable<string>) => void;

/** The labels of `of`, read off the rows of a source: each hidden member with
 *  the predicate that shows it. */
export const labels = (
  src: Source,
  masks: ReadonlyMap<string, ExprIR>,
  of: readonly ExprIR[],
  accept?: Accept,
): Map<string, ExprIR> =>
  new Map(
    of.flatMap((e) =>
      [...maskedMembersRead(src, e, accept && ((x, l) => accept(x, l.keys())), masks)].map(
        ([key, m]) => [key, m.unless] as const,
      ),
    ),
  );

/** The rows `p` reads.  `row`: the ones whose masks nothing applies before the
 *  projection reads them, which are the `from` source's and the contained parts
 *  of each joined aggregate.  `joined`: the joined aggregates, whose own masks
 *  the join applies. */
function sourcesOf(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): { row: Source[]; joined: { alias: string; src: Source }[] } {
  const q = p.query;
  const out: Source[] = [];
  const joins: { alias: string; src: Source }[] = [];
  if (q?.source && q.sourceKind === "projection") {
    const home = projectionSourceContext(p, host, contexts);
    const fold = home?.projections.find((x) => x.name === q.source);
    if (fold) out.push({ ...NO_MEMBERS, fields: fold.stateFields });
  }
  const from = projectionSourceAggregate(p, host, contexts);
  if (from) out.push(from.agg);
  for (const j of q?.joins ?? []) {
    const joined = homeOf(j, host, contexts)?.aggregates.find((a) => a.name === j.aggregate);
    if (!joined) continue;
    out.push({ ...NO_MEMBERS, parts: joined.parts });
    joins.push({ alias: j.alias, src: joined });
  }
  return { row: out, joined: joins };
}

/** `e` as the row joined under `alias` reads it: the alias is `this`, and the
 *  source's own row is nothing to it. */
function onJoined(e: ExprIR, alias: string): ExprIR {
  if (e.kind === "ref" && e.name === alias) return { kind: "this" };
  if (e.kind === "this" || (e.kind === "ref" && e.refKind === "this-prop"))
    return { kind: "literal", lit: "null", value: "null" };
  return mapExprChildren(e, (c) => onJoined(c, alias));
}

/** What a caller must satisfy to see projection `p`'s rows as computed. */
export interface ProjectionReadMasks {
  /** The row fields hidden from a caller the predicate refuses. */
  rowMasks: { field: string; seenWhen: ExprIR }[];
  /** The ones a joined aggregate's own mask hides. */
  joinMasks: { field: string; seenWhen: ExprIR }[];
  /** What a caller must satisfy to read the projection at all. */
  gate?: ExprIR;
}

/** What a mask on a source member makes of projection `p`, hosted in `host`,
 *  a context of `contexts`. */
export function projectionReadMasks(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): ProjectionReadMasks {
  const q = p.query;
  if (!q?.source) return { rowMasks: [], joinMasks: [] };
  const read = sourcesOf(p, host, contexts);
  const sources = read.row.map((src) => ({ src, masks: allMaskPredicates(src) }));
  const joined = read.joined.map((j) => ({ ...j, masks: allMaskPredicates(j.src) }));
  if ([...sources, ...joined].every((s) => s.masks.size === 0))
    return { rowMasks: [], joinMasks: [] };
  const seenWhen = (
    of: readonly ExprIR[],
    held: (at: number, member: string) => boolean,
  ): ExprIR | undefined =>
    conjoinPredicates(
      sources.flatMap((s, i) =>
        [...labels(s.src, s.masks, of)].flatMap(([m, pred]) => (held(i, m) ? [] : [pred])),
      ),
    );
  // A field read through a join shows whether the key names a row, and which.
  const keyOf = new Map(q.joins.map((j) => [j.alias, j.idRef] as const));
  const withKeys = (e: ExprIR, through = new Set<string>()): ExprIR[] => {
    const keys: ExprIR[] = [];
    walkExprDeep(e, (n) => {
      const key = n.kind === "ref" ? keyOf.get(n.name) : undefined;
      if (n.kind !== "ref" || !key || through.has(n.name)) return;
      through.add(n.name);
      keys.push(...withKeys(key, through));
    });
    return [e, ...keys];
  };
  const reads = q.selects
    ? q.selects.map((s) => ({
        field: s.field,
        of: [aggregateArg(s.aggregate) ?? s.expr].flat().flatMap((e) => withKeys(e)),
      }))
    : [];
  const gating = [...(q.filter ? [q.filter] : []), ...(q.groupBy ?? [])];
  const gate = seenWhen(gating, () => false);
  // Whoever passes the gate sees the members it holds the caller to.
  const gated = sources.map((s) => labels(s.src, s.masks, gating));
  const rowMasks = reads.flatMap(({ field, of }) => {
    const pred = seenWhen(of, (at, m) => gated[at]!.has(m));
    return pred ? [{ field, seenWhen: pred }] : [];
  });
  const joinMasks = reads.flatMap(({ field, of }) => {
    const pred = conjoinPredicates(
      joined.flatMap(({ alias, src, masks }) => [
        ...labels(
          src,
          masks,
          of.map((e) => onJoined(e, alias)),
        ).values(),
      ]),
    );
    return pred ? [{ field, seenWhen: pred }] : [];
  });
  return { rowMasks, joinMasks, ...(gate ? { gate } : {}) };
}
