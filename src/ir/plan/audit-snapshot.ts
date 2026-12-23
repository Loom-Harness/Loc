// The audit facts about one aggregate: which fields are `sensitive(…)` (history
// lists such a field's change by name, with no values) and which tenant a row's
// entry belongs to.

import type { AggregateIR } from "../types/loom-ir.js";
import { type ScopeTenant, scopeTenant } from "./tenant-scope.js";

/** Where an audit entry's tenant (the audited row's owner, the one the tenant
 *  floor reads) comes from: the registry row itself, the tenant-owned row's
 *  tenant column, or nowhere for a row outside tenancy. */
export function auditRowTenant(agg: AggregateIR): ScopeTenant | undefined {
  return scopeTenant(agg);
}

/** The `sensitive(…)` fields of `agg`, in declaration order. */
export function auditSensitiveFields(agg: Pick<AggregateIR, "fields">): string[] {
  return agg.fields.filter((f) => (f.sensitivity?.length ?? 0) > 0).map((f) => f.name);
}
