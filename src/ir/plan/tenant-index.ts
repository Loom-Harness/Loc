// Which tables carry the tenant read index `(tenant_id, <primary key>)`
// (docs/tenancy.md): one whose generated reads all compare the row's tenant
// column with the caller's tenant.  The migration creates the index and the ORM
// schema declares it, so both ask here.
//
// The aggregate is tenant data (`tenantField`) and one of its context filters
// compares the field.  An author who writes a tenant field and its filter out,
// without the capability, declares the index too.

import { FROZEN_TENANT_FIELD } from "../../util/tenant-names.js";
import type { AggregateIR, ManualIndexIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { isTphBase, isTphConcrete, tableOwnerName } from "../util/inheritance.js";
import { hasTenantOwned } from "../util/tenant-capability.js";
import { tenantField } from "../util/tenant-field.js";
import { walkExprDeep } from "../util/walk.js";

/** Does one of `agg`'s own context filters compare `field` with something? */
function comparesField(agg: AggregateIR, field: string): boolean {
  let found = false;
  for (const filter of loweredAggregate(agg).contextFilters) {
    walkExprDeep(filter, (e) => {
      if (e.kind !== "binary" || e.op !== "==") return;
      found ||= [e.left, e.right].some(
        (side) =>
          (side.kind === "ref" && side.name === field) ||
          (side.kind === "member" && side.receiver.kind === "this" && side.member === field),
      );
    });
  }
  return found;
}

/** The tenant field one of `agg`'s own context filters compares, if any does. */
function comparedTenantField(agg: AggregateIR): string | undefined {
  const tenant = tenantField(agg)?.name;
  return tenant !== undefined && comparesField(agg, tenant) ? tenant : undefined;
}

/** The read index a frozen backend's schema carries for an aggregate that writes the
 *  tenant field and its filter out, without the capability: `(tenant_id, id)`.  A
 *  live backend gives such a field no index of its own. */
export function frozenTenantIndexes(agg: AggregateIR): readonly ManualIndexIR[] {
  if (hasTenantOwned(agg) || !agg.fields.some((f) => f.name === FROZEN_TENANT_FIELD)) return [];
  return comparesField(agg, FROZEN_TENANT_FIELD)
    ? [{ entity: agg.name, columns: [FROZEN_TENANT_FIELD, "id"] }]
    : [];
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
