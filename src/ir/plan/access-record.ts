// The access record: what a switch of the operating org outside the caller's own
// top-level org leaves behind.
//
// A caller whose `x-org-context` names an org above or beside its home tree
// (outside the home org's top-level org — the root of the registry tree above
// it) must say why in `x-access-reason`, and the switch writes one row to the
// system's `accessRecord` aggregate, in the operating org: per actor, reason and
// UTC day, with the first and last time seen and a count.  A switch inside the
// caller's own top-level org, or none at all, needs no reason and writes nothing.
//
// This module decides WHICH aggregate that is and whether the system can switch
// outside the top org at all; each backend only renders the gate and the write.

import { ACCESS_RECORD_CAPABILITY } from "../../util/principal.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { registryContextName, systemReadsOrgContext } from "../util/org-context.js";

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

/** Can a caller switch the operating org to an org outside its own top-level org?
 *
 *  The switch admits an org the caller can read on the tenancy registry, and the
 *  registry's own read scope reaches only the caller's subtree.  Two rules lift
 *  that: a `crossTenant` read rung on the registry (`allow crossTenant on
 *  <Registry> when …` — the callers its `when` admits read every org) and a
 *  `crossTenant` read row rule on it (`allow crossTenant read on <Registry> as o
 *  where …` — the callers it admits read the orgs its predicate names).  Either
 *  lets a caller operate in a foreign org.  A system with no switch gate
 *  (nothing reads `organizationContext`) never switches. */
export function switchLeavesTopOrg(sys: SystemIR): boolean {
  const registry = sys.tenancy?.registryName;
  if (!registry || !sys.tenancy?.claimField || !systemReadsOrgContext(sys)) return false;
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
