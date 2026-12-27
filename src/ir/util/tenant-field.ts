// The tenant field of an aggregate: the one place that knows which of its fields
// holds the tenant a row belongs to.  A plan, an enrichment, an emitter or a
// check that needs the field asks here; `test/system/tenant-field-census.test.ts`
// refuses the name anywhere else.
//
// The answer comes from the capability: `tenantOwned` declares the field, and an
// aggregate without it is no tenant data, whatever its fields are called.  Its
// name is `tenant`, or `tenantId` in the model a frozen backend emits from
// (`src/system/frozen-tenant-view.ts`).

import { FROZEN_TENANT_FIELD, TENANT_FIELD } from "../../util/tenant-names.js";
import type { AggregateIR, FieldIR } from "../types/loom-ir.js";
import { hasTenantOwned } from "./tenant-capability.js";

/** The field that holds the tenant of `agg`'s rows, or undefined when they
 *  belong to none. */
export function tenantField(
  agg: Pick<AggregateIR, "fields" | "capabilities">,
): FieldIR | undefined {
  if (!hasTenantOwned(agg)) return undefined;
  return agg.fields.find((f) => f.name === TENANT_FIELD || f.name === FROZEN_TENANT_FIELD);
}

/** The name of the field that holds the tenant of `agg`'s rows.  For an
 *  aggregate known to be tenant data, which always declares one. */
export function tenantFieldName(
  agg: Pick<AggregateIR, "name" | "fields" | "capabilities">,
): string {
  const field = tenantField(agg);
  if (!field) throw new Error(`aggregate '${agg.name}' declares no tenant field`);
  return field.name;
}
