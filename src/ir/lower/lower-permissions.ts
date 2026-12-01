// A subdomain's permissions catalogue, lowered: each `permissions { … }`
// declaration with its runtime string (`<subdomain>.<name>`) and the runtime
// strings of the permissions that transitively imply it (authorization.md §6).
//
// A permission is named `permissions.x` inside its own subdomain and
// `Sub.permissions.x` from another (row 373): the name that follows the head
// decides it, so a context may not be named `permissions`.

import { type AstNode, AstUtils } from "langium";
import {
  isPermissionsBlock,
  isSubdomain,
  isSystem,
  type Subdomain,
} from "../../language/generated/ast.js";
import type { PermissionDeclIR } from "../types/loom-ir.js";
import { computePermissionClosures, type PermissionEdge } from "../util/permission-closure.js";

/** The catalogue of subdomain `m`.  Multiple `permissions { … }` blocks merge. */
export function subdomainPermissions(m: Subdomain): PermissionDeclIR[] {
  const permissions: PermissionDeclIR[] = [];
  const permEdges: PermissionEdge[] = [];
  for (const blk of m.permissions ?? []) {
    if (!isPermissionsBlock(blk)) continue;
    for (const d of blk.decls) {
      permissions.push({
        name: d.name,
        runtimeString: `${m.name.toLowerCase()}.${d.name}`,
        impliedBy: [],
      });
      permEdges.push({ name: d.name, implies: d.implies ?? [] });
    }
  }
  const closures = computePermissionClosures(permEdges);
  const runtimeOf = new Map(permissions.map((p) => [p.name, p.runtimeString]));
  for (const p of permissions) {
    p.impliedBy = (closures.get(p.name)?.impliedBy ?? [])
      .map((n) => runtimeOf.get(n))
      .filter((s): s is string => s !== undefined);
  }
  return permissions;
}

/** The subdomain named `name` in the system enclosing `node`. */
export function subdomainNamed(node: AstNode, name: string): Subdomain | undefined {
  const sys = AstUtils.getContainerOfType(node, isSystem);
  return sys?.members.find((m): m is Subdomain => isSubdomain(m) && m.name === name);
}

/** The permission whose runtime string is `runtime`, in any subdomain of the
 *  system enclosing `node`. */
export function permissionByRuntime(node: AstNode, runtime: string): PermissionDeclIR | undefined {
  const sys = AstUtils.getContainerOfType(node, isSystem);
  for (const m of sys?.members ?? []) {
    if (!isSubdomain(m)) continue;
    const hit = subdomainPermissions(m).find((p) => p.runtimeString === runtime);
    if (hit) return hit;
  }
  return undefined;
}
