// What an audit row keeps of a `sensitive(…)` field (ruling 239).
//
// An audited command stores the row's wire snapshot before and after it.  A
// field tagged `sensitive(…)` is never copied into either snapshot: the row
// records only the NAMES of the tagged fields the command changed, under
// `AUDIT_SENSITIVE_MARKER` in the after snapshot (the before snapshot when
// there is no after — a destroy).  The history read turns each recorded name
// into a change entry with no values, so the timeline still says the field
// changed, and when, and by whom, without the value ever reaching the audit
// store.  A tagged field under `mask unless` keeps its mask on that entry.

import type { AggregateIR } from "../types/loom-ir.js";
import { type ScopeTenant, scopeTenant } from "./tenant-scope.js";

/** The snapshot key holding the names of the changed tagged fields. */
export const AUDIT_SENSITIVE_MARKER = "__sensitiveChanged";

/** Where an audit row's `tenant_id` (the audited row's owner, the shard key;
 *  ruling 249) comes from: the registry row itself, the tenant-owned row's
 *  tenant column, or nowhere (null) for a row outside tenancy.  A tenant-owned
 *  row created by the audited command is stamped at its save, after the
 *  domain object is built, so a writer reading the column before then takes
 *  the operating tenant the stamp writes.  `operating_tenant` is the request's
 *  operating tenant on every row. */
export function auditRowTenant(agg: AggregateIR): ScopeTenant | undefined {
  return scopeTenant(agg);
}

/** The fields of `agg` an audit snapshot never holds, in declaration order. */
export function auditSensitiveFields(agg: Pick<AggregateIR, "fields">): string[] {
  return agg.fields.filter((f) => (f.sensitivity?.length ?? 0) > 0).map((f) => f.name);
}
