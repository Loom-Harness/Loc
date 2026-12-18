// `partnership` — what `partnership using P(manage: M)` in the tenancy block
// unfolds to on the author's aggregate P.  A partnership between two orgs is
// two plain tenant-owned P rows, one in each org, each naming the other org:
//
//   aggregate P {                                   // the author's, `tenantOwned`
//     … the author's own fields …
//     other: <Registry> id
//     create(other: <Registry> id) { requires <holds M>  emit PLinked { partner: id, other: other } }
//     destroy { requires <holds M> }
//   }
//   event PLinked / PUnlinked is tenantOwned { partner: P id  other: <Registry> id }
//   repository Ps for P { }
//   criterion PTo(o: <Registry> id) of P = other == o
//   command LinkP { a: <Registry> id, b: <Registry> id }
//   commandHandler LinkPHandler(cmd: LinkP) {
//     with organizationContext.org = cmd.a { let ab = P.create(other: cmd.b) }
//     with organizationContext.org = cmd.b { let ba = P.create(other: cmd.a) }
//   }
//   command UnlinkP { a: <Registry> id, b: <Registry> id }
//   commandHandler UnlinkPHandler(cmd: UnlinkP) {
//     with organizationContext.org = cmd.a {
//       let ab = Ps.all(PTo(cmd.b), page: { offset: 0, limit: 100 })
//       for l in ab { Ps.remove(l)  emit PUnlinked { partner: l.id, other: l.other } }
//     }
//     … and the same in cmd.b
//   }
//
// Two orgs are partners while both rows exist: acme's row naming globex and
// globex's row naming acme.  The link handler writes both rows and the unlink
// handler deletes both, each in its one transaction, so neither leaves half a
// partnership.  Each org reads its own partners through the ordinary tenant
// floor.  Only a holder of the permission M writes or deletes a partner row:
// the gate sits on the row's own create and destroy, because a command handler
// carries no `requires`.  A seed writes both rows the same way.  Fields the
// author adds to P are optional or defaulted: a link writes `other` only.
//
// The two `with` blocks run in a request frame, so each one is the ordinary
// audited override and warns like any other (`loom.with-org-override`).  The
// author routes the two commands from an api.  Every member is an ordinary
// declaration: a same-named authored one wins, and `unfold` ejects them as
// editable source.

import type { AstNode } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import { headerCalls } from "../../../language/decl-header.js";
import type { Statement } from "../../../language/generated/ast.js";
import { plural } from "../../../util/naming.js";
import type { AggregateMember, ContextMember, Expression } from "../../api/index.js";
import {
  binaryExpr,
  callExpr,
  callStmt,
  command,
  commandHandler,
  create,
  criterionDecl,
  defineMacro,
  destroy,
  emitStmt,
  eventDecl,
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
  selfId,
  withStmt,
} from "../../api/index.js";

/** The declarations `partnership` writes for host P, named once. */
function partnershipNames(host: string) {
  return {
    aggregate: host,
    repository: plural(host),
    criterion: `${host}To`,
    linked: `${host}Linked`,
    unlinked: `${host}Unlinked`,
    link: `Link${host}`,
    linkHandler: `Link${host}Handler`,
    unlink: `Unlink${host}`,
    unlinkHandler: `Unlink${host}Handler`,
    field: "other",
  } as const;
}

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

/** What `partnership using <host>(manage: M)` adds: P's own members, then its
 *  siblings. */
function partnershipMembers(
  host: string,
  registry: string,
  perm: () => Expression,
): { members: AggregateMember[]; siblings: ContextMember[] } {
  const n = partnershipNames(host);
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
      forStmt("l", nameRef(as), [
        callStmt([n.repository, "remove"], [nameRef("l")]),
        emitStmt(n.unlinked, [
          { name: "partner", value: memberAccess(nameRef("l"), "id") },
          { name: n.field, value: memberAccess(nameRef("l"), n.field) },
        ]),
      ]),
    ]);
  const pair = () => [field("a", idRef(registry)), field("b", idRef(registry))];

  const linked = (name: string) =>
    emitStmt(name, [
      { name: "partner", value: selfId() },
      { name: n.field, value: nameRef(n.field) },
    ]);
  const members: AggregateMember[] = [
    field(n.field, idRef(registry)),
    create([param(n.field, idRef(registry))], [holdsPerm(), linked(n.linked)]) as AggregateMember,
    destroy([holdsPerm()]) as AggregateMember,
  ];
  const siblings: ContextMember[] = [
    eventDecl(n.linked, [field("partner", idRef(n.aggregate)), field(n.field, idRef(registry))], {
      is: ["tenantOwned"],
    }),
    eventDecl(n.unlinked, [field("partner", idRef(n.aggregate)), field(n.field, idRef(registry))], {
      is: ["tenantOwned"],
    }),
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
  return { members, siblings };
}

/** `partnership using P(manage: M)` in the tenancy block: P's link field, its
 *  gated create and destroy and their events, and the admin's link and unlink
 *  beside it.  Refused without a `tenancy by`, on an aggregate that is not
 *  `tenantOwned`, and on an aggregate no `partnership using` entry binds. */
export default defineMacro({
  name: "partnership",
  target: "aggregate",
  params: {
    /** The permission whose holders make and end partnerships. */
    manage: { kind: "ref", of: "Permission" },
  },
  description:
    "Partnership between orgs: the author's aggregate as one row in each org, written and deleted in pairs.",
  expand: (ctx) => {
    const host = ctx.target;
    const registry = ctx.facts?.tenancyRegistry;
    if (!registry) {
      ctx.error?.(
        "loom.partnership-no-tenancy",
        diagMessage("loom.partnership-no-tenancy", { name: host.name }),
      );
      return [];
    }
    if (ctx.facts?.partnership !== host.name) {
      ctx.error?.(
        "loom.partnership-not-bound",
        diagMessage("loom.partnership-not-bound", { name: host.name, registry }),
      );
      return [];
    }
    if (!headerCalls(host.header).some((c) => c.name === "tenantOwned")) {
      ctx.error?.(
        "loom.partnership-not-tenant-owned",
        diagMessage("loom.partnership-not-tenant-owned", { name: host.name }),
      );
      return [];
    }
    const perm = permissionRef(ctx.args.manage as AstNode, host);
    const { members, siblings } = partnershipMembers(host.name, registry, perm);
    return [...members, ...siblings.map((m) => ctx.sibling!(m))];
  },
});
