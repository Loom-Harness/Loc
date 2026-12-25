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
import { TENANT_OWNED_TENANT_ID_FIELD } from "../util/tenant-stance.js";
import { walkExprDeep } from "../util/walk.js";

function comparesTenantColumn(agg: AggregateIR): boolean {
  if (!agg.fields.some((f) => f.name === TENANT_OWNED_TENANT_ID_FIELD)) return false;
  let found = false;
  for (const filter of loweredAggregate(agg).contextFilters ?? []) {
    walkExprDeep(filter, (e) => {
      if (e.kind !== "binary" || e.op !== "==") return;
      found ||= [e.left, e.right].some(
        (side) =>
          (side.kind === "ref" && side.name === TENANT_OWNED_TENANT_ID_FIELD) ||
          (side.kind === "member" &&
            side.receiver.kind === "this" &&
            side.member === TENANT_OWNED_TENANT_ID_FIELD),
      );
    });
  }
  return found;
}

/** Whether the reads of the table `agg` owns compare its tenant column.  A TPH
 *  base's shared table carries the column when any concrete of the hierarchy
 *  does, so the filter may live only on a subtype. */
export function tableReadsByTenant(agg: AggregateIR, pool: readonly AggregateIR[]): boolean {
  if (comparesTenantColumn(agg)) return true;
  return (
    isTphBase(agg, pool) &&
    pool.some(
      (c) =>
        isTphConcrete(c, pool) && tableOwnerName(c, pool) === agg.name && comparesTenantColumn(c),
    )
  );
}
