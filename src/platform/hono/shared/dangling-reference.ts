// Whether a write can answer the dangling-reference refusal: some aggregate it
// saves persists an `X id` — to an aggregate of its own context (a foreign key)
// or of another context (the save's foreign-reference check,
// `foreignReferences`).  Both raise the foreign-key-violation SQLSTATE, which
// the router answers as the domain floor.

import { scopedReferences } from "../../../ir/plan/ref-scope.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { aggregateCanTripDanglingReference } from "../../../ir/util/aggregate-flags.js";

export function writesCanTripDanglingReference(
  aggregates: readonly AggregateIR[],
  saved: readonly AggregateIR[] = aggregates,
): boolean {
  const named = new Set(aggregates.map((a) => a.name));
  for (const a of saved) for (const r of scopedReferences(a, aggregates)) named.add(r.target);
  return saved.some((a) => aggregateCanTripDanglingReference(a, named));
}
