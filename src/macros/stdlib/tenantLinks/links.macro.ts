// `links` — what `aggregate <Registry> with links(manage: P)` unfolds to: the
// link between two orgs, as two plain tenant-owned rows, one in each org.
//
//   aggregate TenantLink with tenantOwned {
//     other: <Registry> id
//     create(other: <Registry> id) { requires currentUser.permissions.contains(permissions.P) }
//     destroy { requires currentUser.permissions.contains(permissions.P) }
//   }
//   repository TenantLinks for TenantLink { }
//   criterion TenantLinkTo(o: <Registry> id) of TenantLink = other == o
//   command LinkTenants { a: <Registry> id, b: <Registry> id }
//   commandHandler LinkTenantsHandler(cmd: LinkTenants) {
//     with organizationContext.org = cmd.a { let ab = TenantLink.create(other: cmd.b) }
//     with organizationContext.org = cmd.b { let ba = TenantLink.create(other: cmd.a) }
//   }
//   command UnlinkTenants { a: <Registry> id, b: <Registry> id }
//   commandHandler UnlinkTenantsHandler(cmd: UnlinkTenants) {
//     with organizationContext.org = cmd.a {
//       let ab = TenantLinks.all(TenantLinkTo(cmd.b), page: { offset: 0, limit: 100 })
//       for l in ab { TenantLinks.remove(l) }
//     }
//     … and the same in cmd.b
//   }
//
// Two orgs are linked while both rows exist: acme's row naming globex and
// globex's row naming acme.  The link handler writes both rows and the unlink
// handler deletes both, each in its one transaction, so neither leaves half a
// link.  Each org reads its own links through the ordinary tenant floor.  Only
// a holder of the permission P writes or deletes a link row: the gate sits on
// the row's own create and destroy, because a command handler carries no
// `requires`.  A seed writes both rows the same way.
//
// The two `with` blocks run in a request frame, so each one is the ordinary
// audited override and warns like any other (`loom.with-org-override`).  The
// author routes the two commands from an api.  Every member is an ordinary
// declaration: a same-named authored one wins, and `unfold` ejects them as
// editable source.

import type { AstNode } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import type { Statement } from "../../../language/generated/ast.js";
import type { AggregateMember, ContextMember, Expression } from "../../api/index.js";
import {
  aggregate,
  binaryExpr,
  callExpr,
  callStmt,
  command,
  commandHandler,
  create,
  criterionDecl,
  defineMacro,
  destroy,
  field,
  forStmt,
  idRef,
  intLit,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  objectLit,
  param,
  repositoryDecl,
  requiresStmt,
  withStmt,
} from "../../api/index.js";

/** The declarations `links` writes, named once. */
export const TENANT_LINK = {
  aggregate: "TenantLink",
  repository: "TenantLinks",
  criterion: "TenantLinkTo",
  link: "LinkTenants",
  linkHandler: "LinkTenantsHandler",
  unlink: "UnlinkTenants",
  unlinkHandler: "UnlinkTenantsHandler",
  field: "other",
} as const;

/** The most link rows one org holds toward one other org that an unlink
 *  deletes; a link writes one, so more is a repeated link. */
const UNLINK_LIMIT = 100;

/** `permissions.P`, or `Sub.permissions.P` when P is declared in another
 *  subdomain than the registry. */
function permissionRef(perm: AstNode, host: AstNode): () => Expression {
  const name = (perm as AstNode & { name: string }).name;
  const subOf = (n: AstNode | undefined): string | undefined => {
    for (let c = n; c; c = c.$container) {
      if (c.$type === "Subdomain") return (c as AstNode & { name: string }).name;
    }
    return undefined;
  };
  const permSub = subOf(perm);
  const qualified = permSub !== undefined && permSub !== subOf(host);
  return () =>
    memberAccess(
      qualified ? memberAccess(nameRef(permSub), "permissions") : nameRef("permissions"),
      name,
    );
}

/** The context members `links(manage: P)` on the registry unfolds to. */
function linkMembers(registry: string, perm: () => Expression): ContextMember[] {
  const n = TENANT_LINK;
  const holdsPerm = () =>
    requiresStmt(
      memberAccess(memberAccess(nameRef("currentUser"), "permissions"), "contains", {
        call: true,
        args: [perm()],
      }),
    );
  const cmd = (f: string) => memberAccess(nameRef("cmd"), f);
  const inOrg = (org: string, body: Statement[]) =>
    withStmt("organizationContext.org", cmd(org), body);
  const writeRow = (org: string, other: string, as: string) =>
    inOrg(org, [
      letStmt(
        as,
        memberAccess(nameRef(n.aggregate), "create", {
          call: true,
          namedArgs: [{ name: n.field, value: cmd(other) }],
        }),
      ),
    ]);
  const deleteRows = (org: string, other: string, as: string) =>
    inOrg(org, [
      letStmt(
        as,
        memberAccess(nameRef(n.repository), "all", {
          call: true,
          args: [callExpr(n.criterion, [{ value: cmd(other) }])],
          namedArgs: [
            {
              name: "page",
              value: objectLit([
                { name: "offset", value: intLit(0) },
                { name: "limit", value: intLit(UNLINK_LIMIT) },
              ]),
            },
          ],
        }),
      ),
      forStmt("l", nameRef(as), [callStmt([n.repository, "remove"], [nameRef("l")])]),
    ]);
  const pair = () => [field("a", idRef(registry)), field("b", idRef(registry))];

  return [
    aggregate(
      n.aggregate,
      [
        field(n.field, idRef(registry)),
        create([param(n.field, idRef(registry))], [holdsPerm()]) as AggregateMember,
        destroy([holdsPerm()]) as AggregateMember,
      ],
      { with: ["tenantOwned"] },
    ),
    repositoryDecl(n.repository, n.aggregate),
    criterionDecl(
      n.criterion,
      [param("o", idRef(registry))],
      n.aggregate,
      binaryExpr(nameRef(n.field), "==", nameRef("o")),
    ),
    command(n.link, pair()),
    commandHandler(
      n.linkHandler,
      [param("cmd", namedType(n.link))],
      [writeRow("a", "b", "ab"), writeRow("b", "a", "ba")],
    ),
    command(n.unlink, pair()),
    commandHandler(
      n.unlinkHandler,
      [param("cmd", namedType(n.unlink))],
      [deleteRows("a", "b", "ab"), deleteRows("b", "a", "ba")],
    ),
  ];
}

/** `aggregate <Registry> with links(manage: P)`: emits the link rows and the
 *  admin's link and unlink beside the registry.  Refused without a `tenancy
 *  by`, and on any aggregate other than the registry. */
export default defineMacro({
  name: "links",
  target: "aggregate",
  params: {
    /** The permission whose holders make and end links. */
    manage: { kind: "ref", of: "Permission" },
  },
  description: "Links between orgs: a TenantLink row in each org, written and deleted in pairs.",
  expand: (ctx) => {
    const host = ctx.target;
    const registry = ctx.facts?.tenancyRegistry;
    if (!registry) {
      ctx.error?.(
        "loom.tenant-links-no-tenancy",
        diagMessage("loom.tenant-links-no-tenancy", { name: host.name }),
      );
      return [];
    }
    if (registry !== host.name) {
      ctx.error?.(
        "loom.tenant-links-not-registry",
        diagMessage("loom.tenant-links-not-registry", { name: host.name, registry }),
      );
      return [];
    }
    const perm = permissionRef(ctx.args.manage as AstNode, host);
    return linkMembers(registry, perm).map((m) => ctx.sibling!(m));
  },
});
