// The permissions `currentUser.permissions` holds in each frame.
//
// A system with a `roles { … }` catalogue gives each role a set of grants.
// Which permissions apply depends on the frame the code runs in:
//
// | Frame                                                   | Permissions                          |
// | ------------------------------------------------------- | ------------------------------------ |
// | request or `with currentTenant = x`, member of the tenant  | the membership role's grants         |
// | request admitted without a membership (registry rung)   | the token's permissions              |
// | `with currentTenant = x`, not a member of `x`           | the token's permissions              |
// | tenant-less route (registry create, own-memberships …)  | the token's permissions              |
// | system without a membership aggregate (tier 1)          | token permissions + token role's grants |
// | system principal (listener, timer)                      | unchanged: only `isSystem` gates admit |
//
// A member's role grants REPLACE the token's permissions inside that tenant: an
// ordinary user's token carries none, and a platform operator's token
// permissions do not follow them into a tenant where they hold a membership.
// A role outside the catalogue grants nothing.
//
// This module decides the rule; each backend renders it where it builds the
// principal and where it re-reads the role for a `with currentTenant` frame.

import { PRINCIPAL_ROLE } from "../../util/principal.js";
import type { ExprIR, SystemIR } from "../types/loom-ir.js";
import { loweredSystem } from "../types/lowered.js";
import { membershipRole } from "./membership-role.js";

/** The principal field the token's permissions arrive in. */
const PRINCIPAL_PERMISSIONS = "permissions";

/** How a frame's permissions are composed from the catalogue. */
export interface EffectivePermissionsPlan {
  /** The `user { }` field that holds the permissions (`permissions`). */
  readonly field: string;
  /** The grants of every catalogue role, by role name, in declaration order. */
  readonly grants: ReadonlyArray<{ readonly role: string; readonly grants: readonly string[] }>;
  /**
   * `membership`: the role is the active membership row's, and a member's
   * permissions are that role's grants (the token's apply to a caller with no
   * membership in the operating tenant).
   * `token-role`: no membership aggregate; the token's permissions plus the
   * grants of the token's `role` claim.
   */
  readonly source: "membership" | "token-role";
}

/** The effective-permissions rule of `sys`, or `undefined` when the catalogue
 *  changes nothing: no `roles { }` with a grant, no `permissions: string[]`
 *  field on the principal, or (without membership) no `role` field to read the
 *  grants of. */
export function effectivePermissions(sys: SystemIR): EffectivePermissionsPlan | undefined {
  const roles = loweredSystem(sys).roles ?? [];
  const field = sys.user?.fields.find(
    (f) =>
      f.name === PRINCIPAL_PERMISSIONS &&
      f.type.kind === "array" &&
      f.type.element.kind === "primitive" &&
      f.type.element.name === "string",
  );
  if (!field) return undefined;
  const membership = membershipRole(sys) !== undefined;
  if (!membership) {
    if (!roles.some((r) => r.grants.length > 0)) return undefined;
    if (!sys.user?.fields.some((f) => f.name === PRINCIPAL_ROLE)) return undefined;
  }
  return {
    field: field.name,
    grants: roles.map((r) => ({ role: r.name, grants: [...r.grants] })),
    source: membership ? "membership" : "token-role",
  };
}

/** True for a read of `currentUser.permissions`. */
export function isPrincipalPermissionsRead(e: ExprIR): boolean {
  return (
    e.kind === "member" &&
    e.member === PRINCIPAL_PERMISSIONS &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "current-user"
  );
}

/** The grants table as a plain object, `{ role: [permission, …] }`, for a
 *  backend to render as a literal. */
export function roleGrantsTable(plan: EffectivePermissionsPlan): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of plan.grants) out[r.role] = [...r.grants];
  return out;
}
