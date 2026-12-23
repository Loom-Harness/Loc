// The tenant read index (docs/tenancy.md): every generated list of tenant data
// is `WHERE tenant_id = $1 ORDER BY id LIMIT …`, which only a composite
// `(tenant_id, id)` serves in order.  The migration creates it and an ORM
// schema declares it, so whether an aggregate's table has one is decided here.

import type { AggregateIR } from "../types/loom-ir.js";
import { isTphBase, isTphConcrete, tableOwnerName } from "../util/inheritance.js";
import { hasTenantOwned } from "../util/tenant-stance.js";

export function hasTenantReadIndex(agg: AggregateIR, pool: readonly AggregateIR[]): boolean {
  if (hasTenantOwned(agg)) return true;
  // A TPH base's shared table carries the tenant column when ANY concrete of
  // the hierarchy is tenant-owned, so the stance may live only on a subtype.
  return (
    isTphBase(agg, pool) &&
    pool.some(
      (c) => isTphConcrete(c, pool) && tableOwnerName(c, pool) === agg.name && hasTenantOwned(c),
    )
  );
}
