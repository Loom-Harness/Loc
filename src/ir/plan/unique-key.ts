// The fields a `unique (…)` key constrains (docs/tenancy.md → "Unique keys are
// per tenant").
//
// On a `tenantOwned` aggregate a key is unique inside each tenant: the index
// leads with the tenant column, so two tenants may hold the same value and neither
// learns from a 409 that the other holds it.  `unique (…) ignoring tenantOwned`
// keeps the key global, the rare case (a value no two tenants may share).  A key
// that already names the tenant field gets no second one.  Every index renderer (the
// migration chain, the ORM schemas, a backend's constraint name) reads its
// columns here: `UniqueKeyIR` does not name the key as written
// (`types/lowered.ts`).

import type { AggregateIR, UniqueKeyIR } from "../types/loom-ir.js";
import { loweredUniqueKey } from "../types/lowered.js";
import { tenantFieldName } from "../util/tenant-field.js";
import { hasTenantOwned, TENANT_OWNED_CAPABILITY } from "../util/tenant-stance.js";

/** True when `uk` is unique inside each tenant: `agg` is `tenantOwned` and the
 *  key does not say `ignoring tenantOwned`. */
function uniqueKeyPerOrg(
  agg: Pick<AggregateIR, "capabilities">,
  uk: Pick<UniqueKeyIR, "ignoring">,
): boolean {
  return hasTenantOwned(agg) && uk.ignoring !== TENANT_OWNED_CAPABILITY;
}

/** The aggregate fields the index of `uk` covers, in index order. */
export function uniqueKeyFields(
  agg: Pick<AggregateIR, "name" | "fields" | "capabilities">,
  uk: UniqueKeyIR,
): string[] {
  const fields = [...loweredUniqueKey(uk).columns];
  if (!uniqueKeyPerOrg(agg, uk)) return fields;
  const tenant = tenantFieldName(agg);
  return fields.includes(tenant) ? fields : [tenant, ...fields];
}
