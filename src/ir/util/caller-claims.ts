// Which claims a caller of a system can lack: an optional field of `user { … }`, a role
// outside the `roles { }` catalogue, the caller's tenant.  The absent-claim rule
// (`src/ir/plan/absent-claims.ts`) and the label flow of a mask
// (`src/ir/enrich/mask-held.ts`) ask it.

import { PRINCIPAL_OPERATING_TENANT, PRINCIPAL_ROLE } from "../../util/principal.js";
import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import { membershipAggregateOf } from "./membership-aggregate.js";
import { catalogueRoleNames } from "./role-names.js";
import { anyOf, type ClaimRead, type ClaimReading, present } from "./row-scope.js";

/** The principal members that hold the caller's tenant in `sys`. */
export function callerTenantClaims(sys: Pick<SystemIR, "tenancy">): readonly string[] {
  if (!sys.tenancy) return [];
  const { claimField } = sys.tenancy;
  return [PRINCIPAL_OPERATING_TENANT, ...(claimField ? [claimField] : [])];
}

/** Which claims a caller of `sys` can lack, or undefined when none. */
export function claimReadingOf(sys: SystemIR): ClaimReading | undefined {
  const optional = new Set(
    (sys.user?.fields ?? [])
      .filter((f) => f.optional || f.type.kind === "optional")
      .map((f) => f.name),
  );
  const roles = catalogueRoleNames(sys);
  if (roles.length > 0 || membershipAggregateOf(sys) !== undefined) optional.add(PRINCIPAL_ROLE);
  for (const claim of callerTenantClaims(sys)) optional.add(claim);
  if (optional.size === 0) return undefined;
  return {
    mayLack: (claim) => optional.has(claim),
    // A role outside the catalogue counts as absent.
    present: (claim) =>
      roles.length > 0 && claim.kind === "member" && claim.member === PRINCIPAL_ROLE
        ? anyOf(roles.map((r) => isRole(claim, r)))
        : present(claim),
    // So only a role of the catalogue shows that the caller has one: a parameter, a field or
    // another string may hold a role outside it.
    shownBy: (claim, value) =>
      roles.length === 0 || claim !== PRINCIPAL_ROLE || isRoleName(value, roles),
  };
}

function isRoleName(e: ExprIR, roles: readonly string[]): boolean {
  if (e.kind === "paren") return isRoleName(e.inner, roles);
  return e.kind === "literal" && e.lit === "string" && roles.includes(e.value);
}

/** `claimReadingOf`, where no caller lacks a claim said too. */
export const claimsOf = (sys: SystemIR | undefined): ClaimReading =>
  (sys && claimReadingOf(sys)) ?? { mayLack: () => false, present, shownBy: () => true };

function isRole(claim: ClaimRead, role: string): ExprIR {
  const string = { kind: "primitive", name: "string" } as const;
  return {
    kind: "binary",
    op: "==",
    left: claim,
    right: { kind: "literal", lit: "string", value: role },
    leftType: string,
    rightType: string,
    resultType: { kind: "primitive", name: "bool" },
  };
}
