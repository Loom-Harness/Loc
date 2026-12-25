// What a query-time projection reads of hidden members, by the label flow
// (`src/ir/enrich/mask-flow.ts`), and what each such read costs the caller.
//
// A joined aggregate's own members are redacted where they are read
// (`producerReadContract`).  For the rest, `projectionReadMasks` answers:
//
//   - a `select` computed from a masked member of the `from` source (an
//     aggregate, or a folded projection's stored rows), or of a contained part
//     of a joined aggregate, or read through a join whose key is such a member,
//     answers null to a caller the mask refuses;
//   - a masked member in the `where` or the `group by` decides which rows come
//     back, so the caller is refused (403), as on any read
//     (`applyMaskReadGates`, `src/ir/enrich/mask-gates.ts`).
//
// The value is nulled while the row is computed, so a query handler that reads
// the rows (`P.all()`) holds null too.
//
// Three reads nothing answers for, and `projectionMaskReads` refuses them: a
// capability filter of a source, whose rows tell what it compared, a row taken
// whole (no `select`), and a `secret`, which nobody may read.

import {
  allMaskPredicates,
  conjoinPredicates,
  maskedMembersRead,
  secretToAll,
} from "../enrich/mask-members.js";
import type { BoundedContextIR, ExprIR, ProjectionIR } from "../types/loom-ir.js";
import { aggregateArg } from "../types/projection.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { walkExprDeep } from "../util/walk.js";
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

/** The labels of `of`, read off the rows of a source: each hidden member with
 *  the predicate that shows it.  `accept` is told what an `exposed(…)`
 *  waives. */
type Accept = (e: ExprIR, members: Iterable<string>) => void;

const labels = (
  src: Source,
  masks: ReadonlyMap<string, ExprIR>,
  of: readonly ExprIR[],
  accept?: Accept,
): Map<string, ExprIR> =>
  new Map(
    of.flatMap((e) => [
      ...maskedMembersRead(src, e, accept && ((x, l) => accept(x, l.keys())), masks),
    ]),
  );

/** The rows whose masks nothing applies before the projection reads them: the
 *  `from` source's, and the contained parts of each joined aggregate. */
function unredacted(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): Source[] {
  const q = p.query;
  const out: Source[] = [];
  if (q?.source && q.sourceKind === "projection") {
    const home = projectionSourceContext(p, host, contexts);
    const fold = home?.projections.find((x) => x.name === q.source);
    if (fold) out.push({ ...NO_MEMBERS, fields: fold.stateFields });
  }
  for (const s of gatheredRead(p, host, { contexts }))
    out.push(s.role === "from" ? s.aggregate : { ...NO_MEMBERS, parts: s.aggregate.parts });
  return out;
}

/** What a caller must satisfy to see projection `p`'s rows as computed. */
export interface ProjectionReadMasks {
  /** The row fields hidden from a caller the predicate refuses. */
  rowMasks: { field: string; seenWhen: ExprIR }[];
  /** What a caller must satisfy to read the projection at all. */
  gate?: ExprIR;
}

export function projectionReadMasks(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): ProjectionReadMasks {
  const q = p.query;
  if (!q?.source) return { rowMasks: [] };
  const sources = unredacted(p, host, contexts).map((src) => ({
    src,
    masks: allMaskPredicates(src),
  }));
  if (sources.every((s) => s.masks.size === 0)) return { rowMasks: [] };
  const seenWhen = (
    of: readonly ExprIR[],
    held?: (at: number, member: string) => boolean,
  ): ExprIR | undefined =>
    conjoinPredicates(
      sources.flatMap((s, i) =>
        [...labels(s.src, s.masks, of)].flatMap(([m, pred]) => (held?.(i, m) ? [] : [pred])),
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
  const gate = seenWhen(gating);
  // Whoever passes the gate sees the members it holds the caller to.
  const gated = sources.map((s) => labels(s.src, s.masks, gating));
  const rowMasks = reads.flatMap(({ field, of }) => {
    const pred = seenWhen(of, (at, m) => gated[at]!.has(m));
    return pred ? [{ field, seenWhen: pred }] : [];
  });
  return { rowMasks, ...(gate ? { gate } : {}) };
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
  const addSecrets = (role: "from" | "join", name: string, src: Source, of: ExprIR[]): void => {
    const all = secretsOf(src);
    add(role, name, labelsRead(all, allMaskPredicates(all, secretToAll), of), true);
  };
  const fromSource = (name: string, src: Source, filters: readonly ExprIR[]): void => {
    // `projectionReadMasks` answers for these; here they only name what an
    // `exposed(…)` waives.
    membersRead(src, exprs ?? []);
    // A select-less row, or one taken as a value, carries every member.
    const whole = !exprs || exprs.some((e) => e.kind === "this");
    add("from", name, whole ? [...allMaskPredicates(src).keys()] : membersRead(src, filters));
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
      fromSource(agg.name, agg, agg.contextFilters);
      addSecrets("from", agg.name, agg, [...secretExprs, ...agg.contextFilters]);
      continue;
    }
    membersRead({ ...NO_MEMBERS, parts: agg.parts }, exprs ?? []);
    add("join", agg.name, membersRead(agg, agg.contextFilters));
    addSecrets("join", agg.name, agg, [...secretExprs, ...agg.contextFilters]);
  }
  return { reads, waived };
}
