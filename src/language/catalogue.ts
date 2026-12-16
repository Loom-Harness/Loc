// The role and permission catalogues, read off the AST.
//
// A bare name in an authorization expression names a catalogue entry:
// `currentUser.role == clerk` a role of the system's `roles { }` block,
// `currentUser.permissions.contains(ordersRead)` a permission of the enclosing
// subdomain's `permissions { }` block (or, outside a subdomain, the one
// subdomain that declares the name).  The typing pass, lowering and the
// validators all resolve through these helpers, so one rule decides.

import { type AstNode, AstUtils } from "langium";
import {
  isPermissionsBlock,
  isRolesBlock,
  isSubdomain,
  isSystem,
  type PermissionDecl,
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

/** The role named `name` in the system enclosing `node` (or, outside every
 *  system, in the project's composed system). */
export function roleNamed(node: AstNode, name: string): RoleDecl | undefined {
  const sys = AstUtils.getContainerOfType(node, isSystem);
  const roles = sys ? systemRoles(sys) : composedRoles;
  return roles.find((r) => r.name === name);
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
  const sys = AstUtils.getContainerOfType(node, isSystem);
  for (const m of sys?.members ?? []) {
    if (!isSubdomain(m)) continue;
    for (const decl of subdomainPermissionDecls(m))
      if (decl.name === name) hits.push({ sub: m, decl });
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/** The permission a role grant names: bare `name` (unique in the system) or
 *  `Sub.permissions.name`. */
export function grantedPermission(
  sys: System | undefined,
  grant: string,
): { sub: Subdomain; decl: PermissionDecl } | undefined {
  const parts = grant.split(".");
  const subs = (sys?.members ?? []).filter(isSubdomain);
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

/** True when `e` is the member chain `currentUser.<member>`. */
export function isCurrentUserMember(e: AstNode | undefined, member: string): boolean {
  if (e?.$type !== "PostfixChain") return false;
  const chain = e as unknown as { head: AstNode; suffixes: AstNode[] };
  const head = chain.head as unknown as { name?: string };
  const first = chain.suffixes[0] as unknown as { member?: string; call?: boolean } | undefined;
  return (
    chain.head.$type === "NameRef" &&
    head.name === "currentUser" &&
    chain.suffixes.length === 1 &&
    first?.member === member &&
    !first.call
  );
}

/** The operands that stand where a role name belongs: the other side of
 *  `currentUser.role ==` / `!=`, and the argument of
 *  `currentUser.roles.contains(…)`. */
export function roleOperands(chainOrCall: AstNode): AstNode[] {
  if (chainOrCall.$type === "BinaryChain") {
    const bc = chainOrCall as unknown as { head: AstNode; ops: string[]; rest: AstNode[] };
    const operands = [bc.head, ...bc.rest];
    const out: AstNode[] = [];
    bc.ops.forEach((op, i) => {
      if (op !== "==" && op !== "!=") return;
      const l = operands[i]!;
      const r = operands[i + 1]!;
      if (isCurrentUserMember(l, "role")) out.push(r);
      if (isCurrentUserMember(r, "role")) out.push(l);
    });
    return out;
  }
  if (chainOrCall.$type === "PostfixChain") {
    const chain = chainOrCall as unknown as { head: AstNode; suffixes: AstNode[] };
    const head = chain.head as unknown as { name?: string };
    const s = chain.suffixes as unknown as {
      member?: string;
      call?: boolean;
      args?: { value: AstNode }[];
    }[];
    if (
      chain.head.$type === "NameRef" &&
      head.name === "currentUser" &&
      s.length === 2 &&
      s[0]!.member === "roles" &&
      s[1]!.member === "contains" &&
      s[1]!.call
    )
      return (s[1]!.args ?? []).map((a) => a.value);
  }
  return [];
}

/** The operands of a permission test `currentUser.permissions.contains(…)`. */
export function permissionOperands(chain: AstNode): AstNode[] {
  if (chain.$type !== "PostfixChain") return [];
  const c = chain as unknown as { head: AstNode; suffixes: AstNode[] };
  const head = c.head as unknown as { name?: string };
  const s = c.suffixes as unknown as {
    member?: string;
    call?: boolean;
    args?: { value: AstNode }[];
  }[];
  if (
    c.head.$type === "NameRef" &&
    head.name === "currentUser" &&
    s.length === 2 &&
    s[0]!.member === "permissions" &&
    s[1]!.member === "contains" &&
    s[1]!.call
  )
    return (s[1]!.args ?? []).map((a) => a.value);
  return [];
}

/** True when the bare name `node` stands where a role name belongs. */
export function isRolePosition(node: AstNode): boolean {
  const p = node.$container;
  if (!p) return false;
  if (p.$type === "BinaryChain") return roleOperands(p).includes(node);
  if (p.$type === "CallArg" && p.$container?.$type === "MemberSuffix") {
    const chain = p.$container.$container;
    return !!chain && roleOperands(chain).includes(node);
  }
  return false;
}

/** True when the bare name `node` stands where a permission name belongs. */
export function isPermissionPosition(node: AstNode): boolean {
  const p = node.$container;
  if (p?.$type !== "CallArg" || p.$container?.$type !== "MemberSuffix") return false;
  const chain = p.$container.$container;
  return !!chain && permissionOperands(chain).includes(node);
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
