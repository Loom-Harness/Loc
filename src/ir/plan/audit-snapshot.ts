// Which tenant an audited row's entry belongs to.

import type { AggregateIR } from "../types/loom-ir.js";
import { type ScopeTenant, scopeTenant } from "./tenant-scope.js";

/** Where an audit entry's tenant (the audited row's owner, the one the tenant
 *  floor reads) comes from: the registry row itself, the tenant-owned row's
 *  tenant column, or nowhere for a row outside tenancy. */
export function auditRowTenant(agg: AggregateIR): ScopeTenant | undefined {
  return scopeTenant(agg);
}
