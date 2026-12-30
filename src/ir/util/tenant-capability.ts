// The `tenantOwned` capability on a lowered aggregate.  A module of its own, since
// the stance (`tenant-stance.ts`) and the field lookup (`tenant-field.ts`) both ask.

import type { AggregateIR } from "../types/loom-ir.js";

/** The prelude capability that marks an aggregate as tenant-scoped
 *  (`is tenantOwned` — see `src/macros/prelude.ts`). */
export const TENANT_OWNED_CAPABILITY = "tenantOwned";

/** True when the aggregate implements the `tenantOwned` prelude capability
 *  (via `with`/`implements`, aggregate- or context-scope — the lowered
 *  `capabilities` identity record; never re-derived from member shapes). */
export function hasTenantOwned(agg: Pick<AggregateIR, "capabilities">): boolean {
  return (agg.capabilities ?? []).includes(TENANT_OWNED_CAPABILITY);
}
