// What a query-time projection may not read of hidden members.  What it may,
// `projectionReadMasks` answers for (`src/ir/enrich/projection-read-masks.ts`).
//
// Two reads nothing answers for, and `projectionMaskReads` refuses them: a row
// taken whole (no `select`), and a `secret`, which nobody may read.  What a
// source's own filter compares is refused at the filter
// (`row-predicate-masks.ts`).

import { bareOwner, type HiddenMember } from "../enrich/mask-flow.js";
import { allMaskPredicates, maskedMembersRead, secretToAll } from "../enrich/mask-members.js";
import { projectionReads } from "../enrich/projection-read-masks.js";
import type { AggregateIR, BoundedContextIR, ExprIR, ProjectionIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { aggregateArg } from "../types/projection.js";
import { rowReads } from "../util/join-read.js";
import { fieldMask } from "../util/mask-of.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { type GatheredSource, gatheredRead } from "./gathered-read.js";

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
  const q = p.query;
  const rows = gatheredRead(p, host, { contexts });
  const from = rows.find((s) => s.role === "from");
  const joins = rows.filter((s) => s.role === "join");
  /** `m` as `of` names it: its own members by their names alone. */
  const named = (m: HiddenMember, of: string | undefined): string => {
    const owner = m.owner && bareOwner(m.owner);
    return owner === undefined || owner === of ? m.member : `${owner}.${m.member}`;
  };
  const accept = (e: ExprIR, label: ReadonlyMap<string, HiddenMember>): void => {
    const members = [...label.values()].map((m) => named(m, q?.source));
    waived.set(e, [...new Set([...(waived.get(e) ?? []), ...members])]);
  };
  const exprs = rowExprs(p);
  // `projectionReadMasks` answers for the masked ones; here they only name what an
  // `exposed(…)` waives.
  const masksOf = projectionReads(p, host, contexts, fieldMask);
  for (const e of exprs ?? []) masksOf(e, accept);

  const reads: MaskedProjectionRead[] = [];
  const add = (role: "from" | "join", source: string, member: string, secret: boolean): void => {
    const at = reads.find((r) => r.role === role && r.source === source && r.secret === secret);
    if (!at) reads.push({ role, source, members: [member], secret });
    else if (!at.members.includes(member)) at.members.push(member);
  };
  // A select-less row, or one taken as a value, carries every member.
  if (!exprs || exprs.some((e) => e.kind === "this")) {
    const fold =
      q?.sourceKind === "projection"
        ? projectionSourceContext(p, host, contexts)?.projections.find((x) => x.name === q.source)
        : undefined;
    const row =
      from?.aggregate ?? (fold && { fields: fold.stateFields, derived: [], functions: [] });
    for (const m of row ? allMaskPredicates(row).keys() : []) add("from", q!.source!, m, false);
  }

  /** The row `m` is read off: the one of its declaration, else (a value object's
   *  member) one that `e` reads. */
  const rowOf = (m: HiddenMember, e: ExprIR): GatheredSource | undefined => {
    const owner = m.owner && bareOwner(m.owner);
    const holds = ({ aggregate: a }: GatheredSource): boolean =>
      a.name === owner || a.parts.some((x) => x.name === owner);
    const [first] = rowReads(e, new Set(joins.map((j) => j.alias!)));
    return rows.find(holds) ?? joins.find((j) => j.alias === first?.alias) ?? from;
  };
  // A select-less row is the source's own, which leaves a `secret` out; its
  // filter still tells what it compared.
  const secretsOf = projectionReads(p, host, contexts, secretToAll);
  for (const e of exprs ?? (q?.filter ? [q.filter] : [])) {
    for (const m of secretsOf(e, accept).values()) {
      const row = rowOf(m, e);
      const source = row?.aggregate.name ?? q?.source ?? p.name;
      add(row?.role ?? "from", source, named(m, source), true);
    }
  }
  // What a source's own filters compare tells of it as well.
  for (const { role, aggregate } of rows)
    for (const m of filterSecrets(aggregate, contexts, accept)) add(role, aggregate.name, m, true);
  return { reads, waived };
}

/** The `secret`s the filters of `agg` compare. */
function filterSecrets(
  agg: AggregateIR,
  contexts: readonly BoundedContextIR[],
  accept: (e: ExprIR, label: ReadonlyMap<string, HiddenMember>) => void,
): string[] {
  // A value object is read like a part: a row holds it whole.
  const held = contexts.flatMap((c) =>
    c.valueObjects.map((v) => ({ ...v, parentName: v.name, contains: [], operations: [] })),
  );
  const row = { ...agg, parts: [...agg.parts, ...held] };
  const secrets = allMaskPredicates(row, secretToAll);
  return loweredAggregate(agg).contextFilters.flatMap((f) => [
    ...maskedMembersRead(row, f, accept, secrets).keys(),
  ]);
}
