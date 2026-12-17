// The access record: what a switch of the operating tenant to a tenant other than
// the caller's home tenant leaves behind.
//
// A caller whose `x-tenant-context` names a tenant other than its home tenant, and who
// holds no membership there, must say why in `x-access-reason`, and the switch
// writes one row to the system's `accessRecord` aggregate, in the operating tenant:
// per actor, reason and UTC day, with the first and last time seen and a count.
// A switch to the home tenant, or none at all, needs no reason and writes nothing.
//
// This module decides WHICH aggregate that is and whether the system can switch
// away from the home tenant at all; each backend only renders the gate and the
// write.

import { ACCESS_RECORD_CAPABILITY } from "../../util/principal.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { registryContextName, systemReadsTenantContext } from "../util/current-tenant.js";

/** The aggregate that implements `accessRecord` and the context it lives in. */
export interface AccessRecordPlan {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
}

/** The access-record aggregate of `sys`, or `undefined` when it declares none.
 *  The first one in declaration order when there are several. */
export function accessRecord(sys: SystemIR): AccessRecordPlan | undefined {
  for (const sd of sys.subdomains) {
    for (const context of sd.contexts) {
      for (const aggregate of context.aggregates) {
        if (aggregate.capabilities?.includes(ACCESS_RECORD_CAPABILITY)) {
          return { aggregate, context };
        }
      }
    }
  }
  return undefined;
}

/** Can a caller switch the operating tenant to a tenant other than its home tenant?
 *
 *  The switch admits a tenant the caller can read on the tenancy registry, and the
 *  registry's own read scope reaches only the caller's own tenant.  Two rules lift
 *  that: a `crossTenant` read rung on the registry (`allow crossTenant on
 *  <Registry> when …` — the callers its `when` admits read every tenant) and a
 *  `crossTenant` read row rule on it (`allow crossTenant read on <Registry> as o
 *  where …` — the callers it admits read the tenants its predicate names).  Either
 *  lets a caller operate in a foreign tenant.  A system with no switch gate
 *  (nothing reads `currentTenant`) never switches. */
export function switchLeavesHomeOrg(sys: SystemIR): boolean {
  const registry = sys.tenancy?.registryName;
  if (!registry || !sys.tenancy?.claimField || !systemReadsTenantContext(sys)) return false;
  const ctxName = registryContextName(sys);
  const ctx = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === ctxName);
  const rung = (ctx?.policyReadLevels ?? []).some(
    (l) => l.aggregate === registry && l.level === "crossTenant",
  );
  const rowRule = (ctx?.policyRowRules ?? []).some(
    (r) => r.aggregate === registry && r.access === "read" && r.crossTenant === true,
  );
  return rung || rowRule;
}
