// Which aggregate is the system's membership table: the one the tenancy
// block's `membership using` entry binds, when it carries the
// `tenantMembership` capability.  The membership plan
// (`src/ir/plan/membership-role.ts`) builds every membership fact on it, and
// the enrichment pass reads it here because `ir/enrich` may not import
// `ir/plan`.  One question, one answer.

import { TENANT_MEMBERSHIP_CAPABILITY } from "../../util/principal.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { macroNameOf } from "../types/origin.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "./tenant-stance.js";

/** The membership aggregate of `sys` and its context, or `undefined` when the
 *  tenancy binds none. */
export function membershipAggregateOf(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
): { aggregate: AggregateIR; context: BoundedContextIR } | undefined {
  const bound = sys.tenancy?.bindings?.membership;
  if (!bound) return undefined;
  for (const sd of sys.subdomains)
    for (const context of sd.contexts)
      for (const aggregate of context.aggregates)
        if (aggregate.name === bound)
          return aggregate.capabilities?.includes(TENANT_MEMBERSHIP_CAPABILITY)
            ? { aggregate, context }
            : undefined;
  return undefined;
}

/** True for an aggregate the `membership using` entry wrote itself (the
 *  erasure request beside the member aggregate), which the author declares
 *  nothing of. */
export function writtenByMembershipEntry(agg: Pick<AggregateIR, "origin">): boolean {
  return macroNameOf(agg.origin) === TENANT_MEMBERSHIP_CAPABILITY;
}

/** The predicate of the one-active-membership index, over its columns. */
export const MEMBERSHIP_ACTIVE_PREDICATE = "status = 'active'";

/** The one-active-membership index (`AggregateIR.activeUniqueKey`). */
export const MEMBERSHIP_ACTIVE_KEY = {
  fields: [TENANT_OWNED_TENANT_ID_FIELD, "user"],
  where: MEMBERSHIP_ACTIVE_PREDICATE,
} as const;
