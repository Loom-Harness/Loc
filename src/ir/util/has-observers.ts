// Whether an aggregate declares any `observe` member.  It lives in `util/`
// because the conformance sweep asks it and may not import `../plan/`
// (`test/conformance/sweep.test.ts`); `../plan/observers.ts` re-exports it.

import type { AggregateIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";

/** True when `agg` carries any observer. */
export function hasObservers(agg: AggregateIR): boolean {
  return (loweredAggregate(agg).observers ?? []).length > 0;
}
