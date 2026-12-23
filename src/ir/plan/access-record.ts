// The access record: what a switch of the operating org to an org other than
// the caller's home org leaves behind.
//
// A caller whose `x-org-context` names an org other than its home org, and who
// holds no membership there, must say why in `x-access-reason`, and the switch
// writes one row to the built-in `AccessRecord` aggregate, in the operating org:
// per actor, reason and UTC day, with the first and last time seen and a count.
// A switch to the home org, or none at all, needs no reason and writes nothing.
//
// This module decides WHICH aggregate that is and whether the system can switch
// away from the home org at all; each backend only renders the gate and the
// write.

import { ACCESS_RECORD } from "../../util/builtin-type-names.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { registryContextName, systemReadsOrgContext } from "../util/org-context.js";

/** The built-in `AccessRecord` aggregate and the context it lives in. */
export interface AccessRecordPlan {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
}

/** The built-in access record of `sys` — in the tenancy registry's context,
 *  where the registry rung lets a caller switch into a foreign org — or
 *  `undefined` when no context carries it. */
export function accessRecord(sys: SystemIR): AccessRecordPlan | undefined {
  for (const sd of sys.subdomains) {
    for (const context of sd.contexts) {
      for (const aggregate of context.aggregates) {
        if (aggregate.builtin && aggregate.name === ACCESS_RECORD) {
          return { aggregate, context };
        }
      }
    }
  }
  return undefined;
}

/** Can a caller switch the operating org to an org other than its home org?
 *
 *  The switch admits an org the caller can read on the tenancy registry, and the
 *  registry's own read scope reaches only the caller's own org.  The registry
 *  rung lifts that (`allow on <Registry> when …` — the callers its `when`
 *  admits read every org), so it lets a caller operate in a foreign org.  A system with no switch gate
 *  (nothing reads `organizationContext`) never switches. */
export function switchLeavesHomeOrg(sys: SystemIR): boolean {
  return !!sys.tenancy?.claimField && systemReadsOrgContext(sys) && registryReadRung(sys);
}

/** Does a rule read every org's registry row (`allow on <Registry> when …`)? */
export function registryReadRung(sys: SystemIR): boolean {
  const registry = sys.tenancy?.registryName;
  if (!registry) return false;
  const ctxName = registryContextName(sys);
  const ctx = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === ctxName);
  return (ctx?.policyReadLevels ?? []).some(
    (l) => l.aggregate === registry && l.level === "crossTenant",
  );
}
