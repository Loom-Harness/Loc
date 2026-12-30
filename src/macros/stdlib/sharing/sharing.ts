// `sharing` (D-SHARING) — what `has sharing` on aggregate X unfolds to,
// as plain declarations the macro emits as SIBLINGS of X (into X's context):
//
//   aggregate XShare is tenantOwned { x, user, write, revoked,
//     create (emits XShared), operation revoke() (emits XUnshared); both require
//     `exists X for write as x where x.id == <x> and x.tenantId == currentTenant` }
//   event XShared / XUnshared
//   policy XGranteeIsMe(s: XShare): bool    — the share is addressed to the caller
//   policy XSharedWithMe(x: X): bool         — X has a live share for the caller
//   policy XSharing { allow read on XShare … ; allow read on X … ; allow write on X … }
//
// A plain share names one person and counts only while the grantee operates
// in the row's tenant, so it never takes a row out of its tenant.  With a
// membership aggregate H, the create also requires the person to be an
// active member of the sharing tenant (`exists H as m where m.user == user and
// m.status == HStatus.active`).  With `partners: P` the share names a grantee
// by kind (`granteeKind`: one tenant, or one person), and a tenant share counts
// only while the two tenants are partners.
//
// A share row belongs to the SHARER's tenant.  It counts only when it sits in
// the shared row's own tenant (`s.tenantId == x.tenantId`), which is what makes a
// share of another tenant's row — or a grantee's re-share — open nothing.  The
// `allow share on X` gate on the share's lifecycle is the policy rule's own
// (`share-gates.ts`), not source here.
//
// Every name is prefixed with X, so two shareable aggregates in one context
// never emit the same declaration.  The share's `granteeKind` is typed by the
// stdlib's `ShareGranteeKind` (`src/language/builtin-libraries.ts`), which a
// context holding a shareable aggregate sees, so no expansion emits it.
//
// Every member is an ordinary declaration: a same-named authored one wins
// (override-by-name), and `unfold` ejects them as editable source.

import { diagMessage } from "../../../diagnostics/messages.js";
import { spelledAt } from "../../../language/tenancy-scope.js";
import {
  SHARE_GRANTEE_KIND,
  SHAREABLE_CAPABILITY,
  shareAggregateName,
} from "../../../util/builtin-type-names.js";
import { TENANT_FIELD } from "../../../util/tenant-names.js";
import type { AggregateMember, ContextMember, Expression, TypeRef } from "../../api/index.js";
import {
  aggregate,
  applyCapability,
  assignStmt,
  binaryExpr,
  boolLit,
  callExpr,
  cloneTypeRef,
  create,
  defineMacro,
  emitStmt,
  eventDecl,
  existsExpr,
  field,
  idRef,
  invariant,
  memberAccess,
  namedType,
  nameRef,
  not,
  nullLit,
  operation,
  param,
  paren,
  policyBlock,
  policyFn,
  primType,
  requiresStmt,
  selfId,
} from "../../api/index.js";

/** The names of X's share members, each prefixed with X. */
function shareNames(aggName: string) {
  return {
    share: shareAggregateName(aggName),
    shared: `${aggName}Shared`,
    unshared: `${aggName}Unshared`,
    granteeIsMe: `${aggName}GranteeIsMe`,
    sharedWithMe: `${aggName}SharedWithMe`,
    policy: `${aggName}Sharing`,
    field: aggName.charAt(0).toLowerCase() + aggName.slice(1),
  };
}

interface ShareableOptions {
  /** The tenancy registry (`tenancy using <Registry>`) — the grantee tenant's type.
   *  This and the two below as the host's context names them. */
  registry: string;
  /** The `user { id: … }` type — the grantee user's type. */
  userIdType: TypeRef | undefined;
  /** `partners: P`: the partnership aggregate whose rows let a share leave
   *  the tenant; a tenant grantee is a partner of the sharer's tenant. */
  partners: string | undefined;
  /** The membership aggregate, when the system has one: a person
   *  grantee must be an active member of the sharing tenant. */
  membership: string | undefined;
}

/** `exists P as l where l.other == <tenant>`: the operating tenant holds a
 *  partnership row naming `tenant`.  Read through the tenant floor, so it is the
 *  caller's own tenant's row. */
const partnerOf = (partners: string, org: Expression): Expression =>
  existsExpr(partners, "l", binaryExpr(memberAccess(nameRef("l"), "other"), "==", org));

const kindIs = (row: string, kind: string): Expression =>
  binaryExpr(
    memberAccess(nameRef(row), "granteeKind"),
    "==",
    memberAccess(nameRef(SHARE_GRANTEE_KIND), kind),
  );

/** The context members `has sharing` on `aggName` unfolds to. */
function shareableMembers(aggName: string, opts: ShareableOptions): ContextMember[] {
  const n = shareNames(aggName);
  const partners = opts.partners;
  const userType = opts.userIdType ? cloneTypeRef(opts.userIdType) : primType("string");
  // A plain share names one user; a `partners: P` share names a user or a
  // tenant, so its `user` is absent on a tenant share.
  (userType as { optional: boolean }).optional = partners !== undefined;
  const userParamType = cloneTypeRef(userType);
  const partnerKind = () => memberAccess(nameRef(SHARE_GRANTEE_KIND), "Partner");
  const userKind = () => memberAccess(nameRef(SHARE_GRANTEE_KIND), "User");

  const createParams = partners
    ? [
        param(n.field, idRef(aggName)),
        param("granteeKind", namedType(SHARE_GRANTEE_KIND)),
        param("partner", idRef(opts.registry, { optional: true })),
        param("user", userParamType),
        param("write", primType("bool")),
      ]
    : [
        param(n.field, idRef(aggName)),
        param("user", userParamType),
        param("write", primType("bool")),
      ];
  // The sharer must be able to write the row in their operating tenant: X's read
  // AND write scope (`for write`), pinned to the operating tenant so a grantee's
  // own write share of another tenant's row cannot re-share it.  The `allow share
  // on X` gate (`share-gates.ts`) runs ahead of it.
  const canWriteTarget = () =>
    requiresStmt(
      existsExpr(
        aggName,
        "x",
        binaryExpr(
          binaryExpr(memberAccess(nameRef("x"), "id"), "==", nameRef(n.field)),
          "and",
          binaryExpr(memberAccess(nameRef("x"), TENANT_FIELD), "==", nameRef("currentTenant")),
        ),
        { forWrite: true },
      ),
    );
  const shareEvent = () => [
    { name: "share", value: selfId() },
    { name: n.field, value: nameRef(n.field) },
  ];
  const granteeFields: AggregateMember[] = partners
    ? [
        field("granteeKind", namedType(SHARE_GRANTEE_KIND)),
        field("partner", idRef(opts.registry, { optional: true })),
        field("user", userType),
      ]
    : [field("user", userType)];
  const granteeInvariants: AggregateMember[] = partners
    ? [
        invariant(
          "partnerGrantee",
          binaryExpr(
            binaryExpr(nameRef("granteeKind"), "==", userKind()),
            "or",
            binaryExpr(nameRef("partner"), "!=", nullLit()),
          ),
        ),
        invariant(
          "userGrantee",
          binaryExpr(
            binaryExpr(nameRef("granteeKind"), "!=", userKind()),
            "or",
            binaryExpr(nameRef("user"), "!=", nullLit()),
          ),
        ),
      ]
    : [];
  const personIsMember = (h: string): Expression => {
    const member = existsExpr(
      h,
      "m",
      binaryExpr(
        binaryExpr(memberAccess(nameRef("m"), "user"), "==", nameRef("user")),
        "and",
        binaryExpr(
          memberAccess(nameRef("m"), "status"),
          "==",
          // Of another context's enum the bare value: the other side says which.
          h.includes(".") ? nameRef("active") : memberAccess(nameRef(`${h}Status`), "active"),
        ),
      ),
    );
    return partners
      ? binaryExpr(binaryExpr(nameRef("granteeKind"), "!=", userKind()), "or", member)
      : member;
  };
  const shareMembers: AggregateMember[] = [
    field(n.field, idRef(aggName)),
    ...granteeFields,
    field("write", primType("bool")),
    field("revoked", primType("bool"), { default: boolLit(false) }),
    ...granteeInvariants,
    create(createParams, [
      canWriteTarget(),
      // With membership, a person grantee is an active member of the sharing
      // tenant (403): the read goes through the tenant floor, so it is the
      // sharer's tenant's membership row.
      ...(opts.membership ? [requiresStmt(personIsMember(opts.membership))] : []),
      // `partners: P`: a tenant grantee is a partner of the sharer's tenant (403).
      ...(partners
        ? [
            requiresStmt(
              binaryExpr(
                binaryExpr(nameRef("granteeKind"), "!=", partnerKind()),
                "or",
                partnerOf(partners, nameRef("partner")),
              ),
            ),
          ]
        : []),
      emitStmt(n.shared, shareEvent()),
    ]) as AggregateMember,
    operation(
      "revoke",
      [],
      [canWriteTarget(), assignStmt("revoked", boolLit(true)), emitStmt(n.unshared, shareEvent())],
    ) as AggregateMember,
  ];

  // A user share is addressed to the caller and counts only in the sharer's
  // tenant: a person grantee reads the row while operating in the row's tenant, so a
  // plain share never takes a row out of its tenant.
  const userArm = (): Expression => {
    const addressed = binaryExpr(
      memberAccess(nameRef("s"), "user"),
      "==",
      memberAccess(nameRef("currentUser"), "id"),
    );
    const inSharersOrg = binaryExpr(
      memberAccess(nameRef("s"), TENANT_FIELD),
      "==",
      nameRef("currentTenant"),
    );
    const arm = binaryExpr(addressed, "and", inSharersOrg);
    return partners ? binaryExpr(kindIs("s", "User"), "and", arm) : arm;
  };
  // A tenant share (`partners: P` only) addressed to the caller's tenant, and
  // only while the caller's tenant holds a partner row naming the sharer's tenant, so
  // an unlink closes it and a re-link opens it again.
  const orgArm = (): Expression =>
    binaryExpr(
      binaryExpr(
        kindIs("s", "Partner"),
        "and",
        binaryExpr(memberAccess(nameRef("s"), "partner"), "==", nameRef("currentTenant")),
      ),
      "and",
      partnerOf(partners as string, memberAccess(nameRef("s"), TENANT_FIELD)),
    );

  // GranteeIsMe(s): the share is live and addressed to the caller.
  const granteeIsMe = policyFn(
    n.granteeIsMe,
    [param("s", namedType(n.share))],
    binaryExpr(
      not(memberAccess(nameRef("s"), "revoked")),
      "and",
      paren(partners ? binaryExpr(paren(orgArm()), "or", paren(userArm())) : userArm()),
    ),
  );

  // A share of x that counts: it names x and sits in x's own tenant.
  const shareOf = (x: string, extra: Expression[]): Expression => {
    let where: Expression = binaryExpr(
      binaryExpr(memberAccess(nameRef("s"), n.field), "==", memberAccess(nameRef(x), "id")),
      "and",
      binaryExpr(
        memberAccess(nameRef("s"), TENANT_FIELD),
        "==",
        memberAccess(nameRef(x), TENANT_FIELD),
      ),
    );
    for (const e of [...extra, callExpr(n.granteeIsMe, [{ value: nameRef("s") }])]) {
      where = binaryExpr(where, "and", e);
    }
    return existsExpr(n.share, "s", where);
  };
  const sharedWithMe = policyFn(n.sharedWithMe, [param("x", namedType(aggName))], shareOf("x", []));

  const rules = policyBlock(
    [
      {
        kind: "row",
        verb: "read",
        target: n.share,
        binding: "s",
        where: callExpr(n.granteeIsMe, [{ value: nameRef("s") }]),
      },
      {
        kind: "row",
        verb: "read",
        target: aggName,
        binding: "x",
        where: callExpr(n.sharedWithMe, [{ value: nameRef("x") }]),
      },
      {
        kind: "row",
        verb: "write",
        target: aggName,
        binding: "x",
        where: shareOf("x", [memberAccess(nameRef("s"), "write")]),
      },
    ],
    { name: n.policy },
  );

  return [
    aggregate(n.share, shareMembers, { is: ["tenantOwned"] }),
    eventDecl(n.shared, [field("share", idRef(n.share)), field(n.field, idRef(aggName))], {
      is: ["tenantOwned"],
    }),
    eventDecl(n.unshared, [field("share", idRef(n.share)), field(n.field, idRef(aggName))], {
      is: ["tenantOwned"],
    }),
    granteeIsMe,
    sharedWithMe,
    rules,
  ];
}

/** `aggregate X has sharing`: writes `is shareable` on X, the capability that
 *  `allow share on X`, the share gates and the target-capability rows key on, and
 *  emits X's share surface beside X.  Without a tenancy there is no
 *  grantee tenant, so it is refused (`loom.shareable-no-tenancy`). */
export default defineMacro({
  name: "sharing",
  target: "aggregate",
  params: {
    /** The partnership aggregate (`partnership using P` in the tenancy
     *  block): a tenant grantee must be a partner of the sharer's tenant, and a tenant
     *  share counts only while the two tenants are partners. */
    partners: { kind: "ref", of: "Aggregate", optional: true },
  },
  description: "Row sharing (D-SHARING): emits the share aggregate, its events and policies.",
  expand: (ctx) => {
    const agg = ctx.target;
    const registry = ctx.facts?.tenancyRegistry;
    if (!registry) {
      ctx.error?.(
        "loom.shareable-no-tenancy",
        diagMessage("loom.shareable-no-tenancy", { name: agg.name }),
      );
      return [];
    }
    const partners = (ctx.args.partners as { name?: string } | undefined)?.name;
    const partnership = ctx.facts?.partnership;
    if (partners !== undefined && partners !== partnership?.name) {
      ctx.error?.(
        "loom.share-partners-not-partnership",
        diagMessage("loom.share-partners-not-partnership", {
          name: agg.name,
          partners,
          registry: registry.name,
        }),
      );
      return [];
    }
    const membership = ctx.facts?.membership;
    const surface = shareableMembers(agg.name, {
      registry: spelledAt(agg, registry),
      userIdType: ctx.facts?.userIdType,
      partners: partners && partnership ? spelledAt(agg, partnership) : undefined,
      membership: membership && spelledAt(agg, membership),
    });
    return [applyCapability(SHAREABLE_CAPABILITY), ...surface.map((m) => ctx.sibling!(m))];
  },
});
