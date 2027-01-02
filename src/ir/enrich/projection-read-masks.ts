// What a query-time projection answers of the masked members it reads
// (`mask-flow.ts` follows the value):
//
//   - a `select` computed from a masked member, of the `from` source (an
//     aggregate, or a folded projection's stored rows), of a joined aggregate or
//     of a contained part of either, or read through a join whose key is such a
//     member, answers null to a caller the mask refuses;
//   - a masked member in the `where` or the `group by` decides which rows come
//     back, so the caller is refused (403), as on any read
//     (`applyMaskReadGates`, `mask-gates.ts`).
//
// `projectionReads` is the one answer to what a column reads: every member, in
// any spelling, is looked up by the declaration of the row it is read off, and
// what is called with a row is entered.  What nothing nulls is refused by the
// same reading (`src/ir/plan/projection-mask-reads.ts`).
//
// The value is nulled while the row is computed, so a query handler that reads
// the rows (`P.all()`) holds null too.  It is computed for the principal the
// read runs as: a row read as another principal keeps its labels
// (`BodyScope.rowOf`).

import type { BoundedContextIR, ExprIR, FieldIR, ProjectionIR } from "../types/loom-ir.js";
import { selectedValue } from "../types/projection.js";
import { joinedRow } from "../util/join-read.js";
import { fieldMask } from "../util/mask-of.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { walkExprDeep } from "../util/walk.js";
import {
  type BodyScope,
  computedLabel,
  type HiddenMember,
  type Label,
  type MaskSinks,
} from "./mask-flow.js";
import { conjoinPredicates } from "./mask-members.js";
import { namesScope } from "./mask-scope.js";

/** The members a column of `p` is computed from that `hides` hides, by the name of
 *  the declaration that holds each. */
export type ProjectionReads = (e: ExprIR, accept?: MaskSinks["accept"]) => Label;

/** What the expressions of projection `p`, hosted in `host`, a context of `contexts`,
 *  read. */
export function projectionReads(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  hides: (f: FieldIR) => ExprIR | undefined,
  of: { valuesOnly?: true } = {},
): ProjectionReads {
  const own = namesScope(host, contexts, { ...of, hides });
  const source = p.query?.source ?? p.name;
  const home = projectionSourceContext(p, host, contexts) ?? host;
  // The rows of the source are named as the context that declares it names them.
  const from = home.name === host.name ? own : namesScope(home, contexts, { ...of, hides });
  const scope: BodyScope = {
    ...own,
    memberLabel: (owner, member) => {
      if (owner === undefined) return from.memberLabel(source, member);
      const named = own.memberLabel(owner, member);
      return owner === source && from !== own
        ? new Map([...named, ...from.memberLabel(source, member)])
        : named;
    },
    functionOf: (owner, name) =>
      owner === undefined || (owner === source && from !== own)
        ? from.functionOf(source, name)
        : (own.functionOf(owner, name) ??
          (from !== own && from.subtypesOf?.(source).includes(owner)
            ? from.functionOf(owner, name)
            : undefined)),
    subtypesOf: (owner) =>
      (owner === undefined || owner === source
        ? from.subtypesOf?.(source)
        : own.subtypesOf?.(owner)) ?? [],
    // `memberLabel` answers for a derived member whole.
    derivedOf: undefined,
  };
  return (e, accept) => computedLabel(e, scope, { accept, body: scope });
}

/** What a caller must satisfy to see projection `p`'s rows as computed. */
export interface ProjectionReadMasks {
  /** The row fields hidden from a caller the predicate refuses. */
  rowMasks: { field: string; seenWhen: ExprIR }[];
  /** What a caller must satisfy to read the projection at all. */
  gate?: ExprIR;
}

/** What a mask on a member it reads makes of projection `p`, hosted in `host`,
 *  a context of `contexts`. */
export function projectionReadMasks(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): ProjectionReadMasks {
  const q = p.query;
  if (!q?.source) return { rowMasks: [] };
  const read = projectionReads(p, host, contexts, fieldMask);
  const seenWhen = (of: readonly HiddenMember[]): ExprIR | undefined =>
    conjoinPredicates(of.map((m) => m.unless));
  // A field read through a join shows whether the key names a row, and which.
  const keyOf = new Map(q.joins.map((j) => [j.alias, j.idRef] as const));
  const withKeys = (e: ExprIR, through = new Set<string>()): ExprIR[] => {
    const keys: ExprIR[] = [];
    walkExprDeep(e, (n) => {
      const alias = joinedRow(n, keyOf);
      if (alias === undefined || through.has(alias)) return;
      through.add(alias);
      keys.push(...withKeys(keyOf.get(alias)!, through));
    });
    return [e, ...keys];
  };
  const gating = new Map(
    [...(q.filter ? [q.filter] : []), ...(q.groupBy ?? [])].flatMap((e) => [...read(e)]),
  );
  const gate = seenWhen([...gating.values()]);
  const rowMasks = (q.selects ?? []).flatMap((s) => {
    const of = withKeys(selectedValue(s));
    // Whoever passes the gate sees the members it holds the caller to.
    const hidden = of.flatMap((e) => [...read(e)].filter(([key]) => !gating.has(key)));
    const pred = seenWhen(hidden.map(([, m]) => m));
    return pred ? [{ field: s.field, seenWhen: pred }] : [];
  });
  return { rowMasks, ...(gate ? { gate } : {}) };
}
