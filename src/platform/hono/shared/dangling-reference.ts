// Whether a write can answer the dangling-reference refusal: some aggregate it
// saves persists an `X id` — to an aggregate of its own context (a foreign key)
// or of another context (the save's foreign-reference check,
// `foreignReferences`).  Both raise the foreign-key-violation SQLSTATE, which
// the router answers as the domain floor.

import {
  inValueObject,
  type ReferenceScope,
  scopedReferences,
} from "../../../ir/plan/ref-scope.js";
import { aggregateCanTripDanglingReference } from "../../../ir/util/aggregate-flags.js";

/** Whether a save of an aggregate of `contexts` can. */
export function writesCanTripDanglingReference(contexts: readonly ReferenceScope[]): boolean {
  const saved = contexts.flatMap((ctx) =>
    ctx.aggregates.map((agg) => ({ agg, refs: scopedReferences(agg, ctx) })),
  );
  const named = new Set(saved.flatMap(({ agg, refs }) => [agg.name, ...refs.map((r) => r.target)]));
  return saved.some(
    ({ agg, refs }) =>
      aggregateCanTripDanglingReference(agg, named) ||
      refs.some((r) => inValueObject(r) && !r.unchecked),
  );
}
