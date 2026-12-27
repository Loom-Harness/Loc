// Which tables carry the tenant read index `(tenant_id, <primary key>)`
// (docs/tenancy.md): one whose generated reads all compare the row's tenant
// column with the caller's tenant.  The migration creates the index and the ORM
// schema declares it, so both ask here.
//
// The fact is read off the declared members, never the capability's name: the
// aggregate holds the tenant column and one of its context filters compares it.
// An aggregate that writes `tenantOwned` out by hand has the same reads and the
// same index.

import type { AggregateIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { isTphBase, isTphConcrete, tableOwnerName } from "../util/inheritance.js";
import { tenantField } from "../util/tenant-field.js";
import { walkExprDeep } from "../util/walk.js";

/** The tenant field one of `agg`'s own context filters compares, if any does. */
function comparedTenantField(agg: AggregateIR): string | undefined {
  const tenant = tenantField(agg)?.name;
  if (tenant === undefined) return undefined;
  let found = false;
  for (const filter of loweredAggregate(agg).contextFilters) {
    walkExprDeep(filter, (e) => {
      if (e.kind !== "binary" || e.op !== "==") return;
      found ||= [e.left, e.right].some(
        (side) =>
          (side.kind === "ref" && side.name === tenant) ||
          (side.kind === "member" && side.receiver.kind === "this" && side.member === tenant),
      );
    });
  }
  return found ? tenant : undefined;
}

/** The tenant field the reads of the table `agg` owns compare, or undefined when
 *  they compare none.  A TPH base's shared table carries the column when any
 *  concrete of the hierarchy does, so the filter may live only on a subtype. */
export function tableTenantReadField(
  agg: AggregateIR,
  pool: readonly AggregateIR[],
): string | undefined {
  const own = comparedTenantField(agg);
  if (own !== undefined || !isTphBase(agg, pool)) return own;
  for (const c of pool) {
    if (!isTphConcrete(c, pool) || tableOwnerName(c, pool) !== agg.name) continue;
    const field = comparedTenantField(c);
    if (field !== undefined) return field;
  }
  return undefined;
}

/** Whether the reads of the table `agg` owns compare its tenant column. */
export function tableReadsByTenant(agg: AggregateIR, pool: readonly AggregateIR[]): boolean {
  return tableTenantReadField(agg, pool) !== undefined;
}
