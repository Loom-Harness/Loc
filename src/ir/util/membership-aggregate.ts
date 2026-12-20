// Which aggregate is the system's membership table: the first one carrying the
// `tenantMembership` capability, in declaration order.  The membership plan
// (`src/ir/plan/membership-role.ts`) builds every membership fact on it, and
// the enrichment pass reads it here because `ir/enrich` may not import
// `ir/plan`.  One question, one answer.

import { TENANT_MEMBERSHIP_CAPABILITY } from "../../util/principal.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";

/** The membership aggregate of `sys` and its context, or `undefined` when it
 *  declares none. */
export function membershipAggregateOf(
  sys: Pick<SystemIR, "subdomains">,
): { aggregate: AggregateIR; context: BoundedContextIR } | undefined {
  for (const sd of sys.subdomains)
    for (const context of sd.contexts)
      for (const aggregate of context.aggregates)
        if (aggregate.capabilities?.includes(TENANT_MEMBERSHIP_CAPABILITY))
          return { aggregate, context };
  return undefined;
}
