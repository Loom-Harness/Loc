// What a query-time projection reads off its `from` source, and which of those
// reads are masked (`mask unless`).  A projection row is served unredacted, so
// a source is admitted only when this answers nothing.  The walk itself is the
// mask taint's (`src/ir/enrich/mask-taint.ts`).

import { allMaskPredicates, maskedReadsOf } from "../enrich/mask-taint.js";
import type { AggregateIR, ExprIR, ProjectionQueryIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";

/** Every expression of `query` that reads a row of `source`: `select` (an
 *  aggregation's argument included), `where`, `group by`, each `join`
 *  reference and the source's capability filters.  `undefined` for a
 *  select-less projection, which reads the whole row. */
export function projectionSourceReads(
  query: ProjectionQueryIR,
  source: AggregateIR,
): ExprIR[] | undefined {
  if (!query.selects) return undefined;
  return [
    ...(query.filter ? [query.filter] : []),
    ...(query.groupBy ?? []),
    ...query.selects.map((s) => s.expr),
    ...query.joins.map((j) => j.idRef),
    ...source.contextFilters,
  ];
}

/** The masked members `query` reads off `source`.  A whole-row read, a helper
 *  `function` call or the row passed as a value reads what the walk cannot
 *  see, so each answers every masked member.  Empty when it reads none. */
export function maskedProjectionSourceReads(
  query: ProjectionQueryIR,
  source: AggregateIR,
): string[] {
  const masked = [...allMaskPredicates(source).keys()];
  if (masked.length === 0) return [];
  const exprs = projectionSourceReads(query, source);
  if (!exprs) return masked;
  const keys = new Set(masked);
  const out = new Set<string>();
  for (const e of exprs) {
    if (readsOpaquely(e)) return masked;
    for (const r of maskedReadsOf(e, keys)) out.add(r);
  }
  return [...out];
}

/** Whether `e` calls a `function` of the row, or uses the row as a value. */
function readsOpaquely(e: ExprIR): boolean {
  let opaque = false;
  const receivers = new Set<ExprIR>();
  walkExprDeep(e, (n) => {
    if (n.kind === "member" || n.kind === "method-call") receivers.add(n.receiver);
    if (n.kind === "call" && n.callKind === "function") opaque = true;
    if (n.kind === "this" && !receivers.has(n)) opaque = true;
  });
  return opaque;
}
