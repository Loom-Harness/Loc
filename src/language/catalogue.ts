// The role and permission catalogues, read off the AST.
//
// A bare name in an authorization expression names a catalogue entry:
// `currentUser.role == clerk` a role of the system's `roles { }` block,
// `currentUser.permissions.contains(ordersRead)` a permission of the enclosing
// subdomain's `permissions { }` block (or, outside a subdomain, the one
// subdomain that declares the name).  The typing pass, lowering and the
// validators all resolve through these helpers, so one rule decides.

import { type AstNode, AstUtils } from "langium";
import { projectSystemMembers } from "./composed-roots.js";
import {
  type Expression,
  isBinaryChain,
  isCallArg,
  isMemberSuffix,
  isNameRef,
  isPermissionsBlock,
  isPostfixChain,
  isRolesBlock,
  isSubdomain,
  isSystem,
  type PermissionDecl,
  type PostfixChain,
  type RoleDecl,
  type Subdomain,
  type System,
} from "./generated/ast.js";

/** Every role declared by the `roles { }` blocks of `sys`. */
export function systemRoles(sys: System | undefined): RoleDecl[] {
  const out: RoleDecl[] = [];
  for (const m of sys?.members ?? []) if (isRolesBlock(m)) out.push(...m.decls);
  return out;
}

// The roles of the compilation unit being lowered: a subdomain declared in a
// sibling file has no enclosing system, yet reads the composed system's roles.
let composedRoles: readonly RoleDecl[] = [];

/** Install the roles of every system of the project being lowered. */
export function setComposedRoles(models: readonly { members: readonly AstNode[] }[]): void {
  const out: RoleDecl[] = [];
  for (const m of models) for (const n of m.members) if (isSystem(n)) out.push(...systemRoles(n));
  composedRoles = out;
}

/** Every role the project's system declares, as seen from `node`. */
function projectRoles(node: AstNode): RoleDecl[] {
  const own = projectSystemMembers(node).filter(isRolesBlock);
  return own.length > 0 ? own.flatMap((b) => b.decls) : [...composedRoles];
}

/** The role named `name` in the project's system. */
export function roleNamed(node: AstNode, name: string): RoleDecl | undefined {
  return projectRoles(node).find((r) => r.name === name);
}

/** Every permission declared by `sub`'s `permissions { }` blocks. */
export function subdomainPermissionDecls(sub: Subdomain): PermissionDecl[] {
  const out: PermissionDecl[] = [];
  for (const blk of sub.permissions ?? []) if (isPermissionsBlock(blk)) out.push(...blk.decls);
  return out;
}

/** The runtime string a permission carries on the wire. */
export function permissionRuntimeString(sub: Subdomain, name: string): string {
  return `${sub.name.toLowerCase()}.${name}`;
}

/** The permission a bare `name` denotes at `node`: the enclosing subdomain's,
 *  else the only one the system declares under that name. */
export function barePermission(
  node: AstNode,
  name: string,
): { sub: Subdomain; decl: PermissionDecl } | undefined {
  const own = AstUtils.getContainerOfType(node, isSubdomain);
  if (own) {
    const decl = subdomainPermissionDecls(own).find((d) => d.name === name);
    return decl ? { sub: own, decl } : undefined;
  }
  const hits: { sub: Subdomain; decl: PermissionDecl }[] = [];
  for (const m of projectSystemMembers(node)) {
    if (!isSubdomain(m)) continue;
    for (const decl of subdomainPermissionDecls(m))
      if (decl.name === name) hits.push({ sub: m, decl });
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/** The permission a role grant names: bare `name` (unique in the system) or
 *  `Sub.permissions.name`. */
export function grantedPermission(
  node: AstNode,
  grant: string,
): { sub: Subdomain; decl: PermissionDecl } | undefined {
  const parts = grant.split(".");
  const subs = projectSystemMembers(node).filter(isSubdomain);
  if (parts.length === 3) {
    const sub = subs.find((s) => s.name === parts[0]);
    const decl = sub ? subdomainPermissionDecls(sub).find((d) => d.name === parts[2]) : undefined;
    return sub && decl ? { sub, decl } : undefined;
  }
  const hits: { sub: Subdomain; decl: PermissionDecl }[] = [];
  for (const sub of subs)
    for (const decl of subdomainPermissionDecls(sub))
      if (decl.name === grant) hits.push({ sub, decl });
  return hits.length === 1 ? hits[0] : undefined;
}

/** `currentUser.<member>` — a bare member read of the principal. */
function isCurrentUserMember(e: AstNode | undefined, member: string): boolean {
  if (!e || !isPostfixChain(e)) return false;
  const first = e.suffixes[0];
  return (
    isNameRef(e.head) &&
    e.head.name === "currentUser" &&
    e.suffixes.length === 1 &&
    first !== undefined &&
    isMemberSuffix(first) &&
    first.member === member &&
    !first.call
  );
}

/** The arguments of `currentUser.<claim>.contains(…)`. */
function claimContainsArgs(chain: PostfixChain, claim: string): Expression[] {
  const [claimSuffix, call] = chain.suffixes;
  if (
    !isNameRef(chain.head) ||
    chain.head.name !== "currentUser" ||
    chain.suffixes.length !== 2 ||
    !claimSuffix ||
    !call ||
    !isMemberSuffix(claimSuffix) ||
    claimSuffix.member !== claim ||
    claimSuffix.call ||
    !isMemberSuffix(call) ||
    call.member !== "contains" ||
    !call.call
  )
    return [];
  return call.args.map((a) => a.value);
}

/** The operands that stand where a role name belongs: the other side of
 *  `currentUser.role ==` / `!=`, and the argument of
 *  `currentUser.roles.contains(…)`. */
export function roleOperands(node: AstNode): AstNode[] {
  if (isBinaryChain(node)) {
    const operands = [node.head, ...node.rest];
    const out: AstNode[] = [];
    node.ops.forEach((op, i) => {
      if (op !== "==" && op !== "!=") return;
      const l = operands[i]!;
      const r = operands[i + 1]!;
      if (isCurrentUserMember(l, "role")) out.push(r);
      if (isCurrentUserMember(r, "role")) out.push(l);
    });
    return out;
  }
  return isPostfixChain(node) ? claimContainsArgs(node, "roles") : [];
}

/** The operands of a permission test `currentUser.permissions.contains(…)`. */
export function permissionOperands(node: AstNode): AstNode[] {
  return isPostfixChain(node) ? claimContainsArgs(node, "permissions") : [];
}

/** True when the bare name `node` stands where a role name belongs. */
function isRolePosition(node: AstNode): boolean {
  const p = node.$container;
  if (p && isBinaryChain(p)) return roleOperands(p).includes(node);
  const chain = p?.$container?.$container;
  return !!p && isCallArg(p) && !!chain && roleOperands(chain).includes(node);
}

/** True when the bare name `node` stands where a permission name belongs. */
export function isPermissionPosition(node: AstNode): boolean {
  const p = node.$container;
  const chain = p?.$container?.$container;
  return !!p && isCallArg(p) && !!chain && permissionOperands(chain).includes(node);
}

export type CatalogueEntry =
  | { kind: "role"; decl: RoleDecl }
  | { kind: "permission"; sub: Subdomain; decl: PermissionDecl };

/** What the bare `name` denotes at `node`, when a catalogue holds it.  A
 *  permission position takes a permission, a role position a role; elsewhere
 *  the role wins. */
export function catalogueEntry(name: string, node: AstNode): CatalogueEntry | undefined {
  const perm = (): CatalogueEntry | undefined => {
    const hit = barePermission(node, name);
    return hit ? { kind: "permission", ...hit } : undefined;
  };
  if (isPermissionPosition(node)) return perm();
  const role = roleNamed(node, name);
  if (role) return { kind: "role", decl: role };
  return isRolePosition(node) ? undefined : perm();
}
