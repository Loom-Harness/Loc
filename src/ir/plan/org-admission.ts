// Who may enter a tenant a request names (docs/tenancy.md → "currentTenant").
//
// A request names the tenant it works in by `x-tenant-context`, or by the deployable's
// `tenant:` header or path.  The caller's home tenant is always admitted.  Any other
// tenant is admitted by the deployable hosting the registry alone, by the first of
// `by` that holds:
//
//   - `registryRow` — the caller can read the tenant's registry row;
//   - `activeMembership` — the caller holds an active membership in it.
//
// The registry row is normally read under the registry's whole read scope, as the
// caller at home.  With a header or path source the caller has no home tenant, so the
// registry's tenancy filter, which keeps the caller's own row, would hide every
// tenant.  It is dropped only where a membership check behind the gate refuses a
// caller with no membership (`membershipRole` of a context this deployable
// hosts).  Without one the filter stays, and only a registry rung admits: dropping
// it there would admit every signed-in caller to every tenant.

import type { AggregateIR, SystemIR, TenantSourceIR } from "../types/loom-ir.js";
import { tenantContextPlan } from "../util/current-tenant.js";
import { accessRecord, registryReadRung } from "./access-record.js";
import {
  type MembershipRolePlan,
  membershipAdmitsSwitch,
  membershipRole,
} from "./membership-role.js";

export type OrgAdmissionRule = "registryRow" | "activeMembership";

export interface OrgAdmission {
  readonly registry: AggregateIR;
  /** What admits a tenant other than the caller's own, in the order it is asked. */
  readonly by: readonly OrgAdmissionRule[];
  /** The membership `activeMembership` asks. */
  readonly membership?: MembershipRolePlan;
  /** The registry row is read without the registry's tenancy filter. */
  readonly ignoresTenancyFilter: boolean;
  /** An entry into another tenant by the registry row alone is recorded. */
  readonly recorded: boolean;
}

/** The membership aggregate, when `hostedContextNames` hold its context: its
 *  check runs behind the gate and refuses a caller with no membership. */
export function hostedMembershipRole(
  sys: SystemIR,
  hostedContextNames: readonly string[],
): MembershipRolePlan | undefined {
  const plan = membershipRole(sys);
  return plan && hostedContextNames.includes(plan.context.name) ? plan : undefined;
}

/** The admission rules of a deployable, or `undefined` when it admits the home
 *  tenant only: it has no switch gate, or does not host the registry. */
export function orgAdmission(
  sys: SystemIR,
  hostedContextNames: readonly string[],
  source: TenantSourceIR | undefined,
): OrgAdmission | undefined {
  const { registry } = tenantContextPlan(sys, hostedContextNames, source);
  if (!registry) return undefined;
  const membership = membershipAdmitsSwitch(sys, hostedContextNames);
  return {
    registry,
    by: membership ? ["registryRow", "activeMembership"] : ["registryRow"],
    ...(membership ? { membership } : {}),
    ignoresTenancyFilter:
      sys.tenancy?.claimField === "" && hostedMembershipRole(sys, hostedContextNames) !== undefined,
    recorded: accessRecord(sys) !== undefined,
  };
}

/** Can no caller ever work in a tenant on this deployable?  A header or path source
 *  gives nobody a home tenant.  The caller then enters by a membership, whose check
 *  behind the gate is what lets the registry be read without its tenancy filter,
 *  or by a rule that reads every registry row.  With neither, every request is
 *  refused. */
export function admitsNobody(
  sys: SystemIR,
  hostedContextNames: readonly string[],
  source: TenantSourceIR | undefined,
): boolean {
  if (source === undefined || source.kind === "claim") return false;
  const admission = orgAdmission(sys, hostedContextNames, source);
  return admission !== undefined && !admission.ignoresTenancyFilter && !registryReadRung(sys);
}
