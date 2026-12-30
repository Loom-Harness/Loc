// Which aggregate is the system's membership table: the one the tenancy
// block's `membership using` entry binds, when it carries the
// `tenantMembership` capability.  The membership plan
// (`src/ir/plan/membership-role.ts`) builds every membership fact on it, and
// the enrichment pass reads it here because `ir/enrich` may not import
// `ir/plan`.  One question, one answer.

import { TENANT_MEMBERSHIP_CAPABILITY } from "../../util/principal.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { macroNameOf, type OriginRef } from "../types/origin.js";
import { tenantFieldName } from "./tenant-field.js";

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

/** True for a declaration the `membership using` entry wrote itself (the
 *  erasure request beside the member aggregate, a read of its own), which the
 *  author declares nothing of. */
export function writtenByMembershipEntry(node: { origin?: OriginRef }): boolean {
  return macroNameOf(node.origin) === TENANT_MEMBERSHIP_CAPABILITY;
}

/** The predicate of the one-active-membership index, over its columns. */
export const MEMBERSHIP_ACTIVE_PREDICATE = "status = 'active'";

/** The one-active-membership index of the membership aggregate `agg`
 *  (`AggregateIR.activeUniqueKey`). */
export function membershipActiveKey(
  agg: Pick<AggregateIR, "name" | "fields" | "capabilities">,
): NonNullable<AggregateIR["activeUniqueKey"]> {
  return { fields: [tenantFieldName(agg), "user"], where: MEMBERSHIP_ACTIVE_PREDICATE };
}

/** The membership table's two database-clock times, which no model member
 *  carries: when the row was written, and when it last became `revoked` or
 *  `erased`.  A trigger the migration chain creates fills both, so no write
 *  path and no application clock decides them. */
export const MEMBERSHIP_ISSUED_COLUMN = "__issued_at";
export const MEMBERSHIP_REVOKED_COLUMN = "__revoked_at";

/** The statuses whose arrival is a revocation: `leave()` is not one. */
export const MEMBERSHIP_REVOKING_STATUSES = ["revoked", "erased"] as const;

/** True of an invite row issued no later than a revocation of `user` in the
 *  invite's tenant (to the millisecond), or carrying no invite time: the bind
 *  refuses it.  `invite` names the invite row in the enclosing statement,
 *  `table` the membership table and `user` the caller's id. */
export function revokedSinceInviteSql(invite: string, table: string, user: string): string {
  const at = (column: string) => `date_trunc('milliseconds', ${column})`;
  return (
    `exists (select 1 from ${table} r where r."user" = ${user} and r."tenant_id" = ${invite}."tenant_id" ` +
    `and r."${MEMBERSHIP_REVOKED_COLUMN}" is not null and (${invite}."invited_at" is null ` +
    `or ${invite}."${MEMBERSHIP_ISSUED_COLUMN}" is null ` +
    `or ${at(`${invite}."${MEMBERSHIP_ISSUED_COLUMN}"`)} <= ${at(`r."${MEMBERSHIP_REVOKED_COLUMN}"`)}))`
  );
}
