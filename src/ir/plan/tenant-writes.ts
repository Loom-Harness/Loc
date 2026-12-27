// Who may change a row that belongs to a tenant: a caller working in that tenant.
//
//   let row = Memo.getById(id)                          // at home, in acme
//   with currentTenant = globex { row.stamp("x") }      // refused: acme's row
//
// A caller with no tenant (the system in a timer's tick, a reaction to a shared event)
// is held to none.  A write share or a `crossTenant` write rung admits rows of other
// tenants, and so does the registry, whose every row is a tenant of its own: there the
// row has to be loaded or made in the tenant that changes it, and the act asks the write
// rules for its caller (`asksWriteRules`).
//
// What a body reads across tenants, and may therefore not write, is
// `cross-tenant-writes.ts`.

import type { AggregateIR, BoundedContextIR } from "../types/loom-ir.js";
import { auditRowTenant } from "./audit-snapshot.js";
import { rowScopeWriteGuard } from "./row-scope.js";

export interface TenantWrites {
  /** The field that names a row's tenant. */
  readonly field: string;
  /** Rows of another tenant are admitted where the write rules load them. */
  readonly shared: boolean;
}

/** The rule for `agg`'s rows, or undefined for rows that belong to no tenant. */
export function tenantWrites(
  agg: AggregateIR,
  ctx: Pick<BoundedContextIR, "policyRowRules" | "policyWriteLevels">,
): TenantWrites | undefined {
  const tenant = auditRowTenant(agg);
  if (tenant === undefined) return undefined;
  const registry = tenant.kind === "self";
  return {
    field: registry ? "id" : tenant.field,
    shared:
      registry ||
      ctx.policyRowRules.some((r) => r.aggregate === agg.name && r.access === "write") ||
      ctx.policyWriteLevels.some((l) => l.aggregate === agg.name && l.level === "crossTenant"),
  };
}

/** Whether an act on a row of `agg` first asks the write rules.  A body reads rows its
 *  caller may not write: through a find, a list or an `ignoring` read, where the rules
 *  admit less than a read does, and of another tenant, where they admit those at all. */
export const asksWriteRules = (
  agg: AggregateIR,
  ctx: Pick<BoundedContextIR, "policyRowRules" | "policyWriteLevels">,
): boolean => rowScopeWriteGuard(agg) !== undefined || tenantWrites(agg, ctx)?.shared === true;
