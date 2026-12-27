// `tenantMembership` — what the tenancy block's `membership using H(manage: P,
// profileReaders: R, founderRole: F, inviteTtl: D)` entry writes on aggregate H,
// which is tenant data (`is tenantOwned`, or in a `has multitenancy` context).
// Applying it by hand is refused: membership is a binding of the tenancy, and
// the role lookup reads the block.  H is one person's membership
// of one tenant: the same user holds a row in each tenant they belong to, so
// "erase this user" is a fan-out across tenants.
//
// Joining is a pending row addressed by e-mail.  An admin invites an e-mail
// with a role; the row has no user yet.  The first request whose principal
// carries that e-mail, verified, binds it: the server sets `user`, copies the
// name from the token and makes the row active (`membership-role.ts`).  There
// is no accept step and no separate invite record.
//
// Into H itself:
//   user (optional until bound), role, name, email, invitedAt,
//   status (`HStatus`: invited | active | left | revoked | erased; default
//   invited)
//   derived tenant: string = tenantId — the row's tenant on the wire (`tenantId`
//     itself is internal), so the feed below can name each tenant
//   create(email, role) — the invite, whose request carries only these two
//     (the bind writes `user`): `requires currentUser.isSystem ||
//     currentUser.permissions.contains(P)`, raises `HInvited`
//   operation changeRole(role), revoke() — the same gate (`remove` is the
//     repository's read name)
//   operation leave()   — the member's own act (`requires user == currentUser.id`)
//   operation erase()   — blanks name and email, status erased; the invite's
//     gate, which the system principal of the erase-everywhere fan-out passes
// With `founderRole: F`, `manage` alone never gives F or takes it away: the
// invite with F, `changeRole` to or from F, and `revoke`/`erase` of a holder
// also need F (the membership role in the operating tenant) or the system
// principal.
// The invite refuses a blank value and, except for the system principal's
// founding write, one that is no e-mail address; the invite and
// `changeRole` refuse a role outside the `roles { }` catalogue, each naming the
// field.
// The bind refuses an invite issued before the person's latest `revoke` or
// `erase` in the tenant (`revokedSinceInviteSql`).
// `name` and `email` are `sensitive(pii)` and read-masked `unless R()`; with no
// `profileReaders` nobody reads them (`mask unless false`).
//
// As siblings of H, in its context:
//   enum HStatus { invited active left revoked erased }
//   published event HInvited is tenantOwned { member, email, role } — the hook
//     an author sends mail from; it carries the invited row's tenant, and it is
//     published so a listener in another context (the registry's, say) can
//     take it
//   aggregate HErasure — shared data: the data subject's request to erase
//     every membership they hold; its create emits HUserErased
//   event HUserErased — shared (no tenant)
//   repository <Hs> for H
//   criterion HOfUser(u) of H = user == u
//   criterion ActiveHOfUser(u) of H = user == u && status == HStatus.active
//   projection My<Registry> { tenant, name, role } and
//   queryHandler MyMemberships(query: MyMemberships): My<Registry>[] — the caller's own active memberships in
//     every tenant (`ignoring tenantOwned`: the tenant switcher's feed), both
//     gated to a signed-in caller; `routes`
//     mounts it tenant-less, `route GET "/me/memberships" send Ctx.MyMemberships`
//   workflow HFounding — with `founderRole: F`, on <Registry>Founded: unless
//     the tenant names no owner, `send HInviteFounder` inside `with
//     currentTenant = e.tenant { … }`, so the founder's invite is a row
//     of the new tenant; its handler runs `H.create(email, role: F)`
//   workflow HEraseEverywhere — on HUserErased, reads every membership of that
//     user across tenants (`ignoring tenantOwned`) and emits `HEraseDue` for the
//     tenant of each
//   workflow HEraseInTenant — on HEraseDue, inside `with currentTenant =
//     e.tenant { … }`, reads the user's rows there and sends `HEraseOne` for
//     each; its handler loads the row and runs `erase()`.  Each tenant is
//     delivered on its own, so one that cannot be entered parks alone
//
// Every member it writes carries its gate, so the entry compiles under
// `enforcement: denyByDefault`.  The two workflows' instance reads are closed
// (`requires false`): an instance is started by a tenant-less event, so it has
// no tenant and no reader.
//
// The permission `P` and the policy `R` are the author's and are not emitted.
// Every member is an ordinary declaration: a same-named authored one wins
// (override-by-name), and `unfold` ejects them as editable source.

import { AstUtils } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import { headerCalls } from "../../../language/decl-header.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  isPrimitiveType,
  type Property,
  type Statement,
} from "../../../language/generated/ast.js";
import { repositoryName } from "../../../util/naming.js";
import {
  FOUNDER_MUST_BE_ADDRESS,
  INVITE_EMAIL_CLAIM,
  INVITE_EMAIL_SHAPE,
  INVITE_TTL_DAYS,
  INVITE_VERIFIED_CLAIM,
  MEMBERSHIP_FEED_HANDLER,
  membershipEraseInTenantWorkflow,
  membershipEraseWorkflow,
  NOT_BLANK_SHAPE,
} from "../../../util/principal.js";
import { TENANT_FIELD } from "../../../util/tenant-names.js";
import type { AggregateMember, ContextMember, Expression, TypeRef } from "../../api/index.js";
import {
  aggregate,
  assignStmt,
  binaryExpr,
  boolLit,
  callExpr,
  callStmt,
  cloneTypeRef,
  command,
  commandHandler,
  contextStamp,
  create,
  criterionDecl,
  defineMacro,
  derivedProp,
  emitStmt,
  enumDecl,
  eventDecl,
  field,
  forStmt,
  idRef,
  ifStmt,
  ignoring,
  intLit,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  not,
  nowExpr,
  nullLit,
  objectLit,
  operation,
  param,
  paren,
  preconditionStmt,
  primType,
  query,
  queryHandler,
  queryProjection,
  repositoryDecl,
  requiresStmt,
  returnStmt,
  rowsOf,
  selfId,
  sendStmt,
  stringLit,
  thisRef,
  withStmt,
  workflowCreate,
  workflowDecl,
  workflowOn,
} from "../../api/index.js";

/** The names of H's membership members, each derived from H. */
function names(host: string) {
  return {
    status: `${host}Status`,
    invited: `${host}Invited`,
    erasure: `${host}Erasure`,
    erased: `${host}UserErased`,
    repository: repositoryName(host),
    criterion: `${host}OfUser`,
    activeCriterion: `Active${host}OfUser`,
    feed: MEMBERSHIP_FEED_HANDLER,
    workflow: membershipEraseWorkflow(host),
    founding: `${host}Founding`,
    eraseOne: `${host}EraseOne`,
    eraseDue: `${host}EraseDue`,
    eraseInTenant: membershipEraseInTenantWorkflow(host),
    inviteFounder: `${host}InviteFounder`,
  };
}

/** A fresh copy of the `user { id: … }` type per use (an AST node has one container). */
const userType = (t: TypeRef | undefined, optional = false): TypeRef => {
  const ref = t ? cloneTypeRef(t) : primType("string");
  (ref as { optional: boolean }).optional = optional;
  return ref;
};

/** The aggregate-body page size of the fan-out read: far above any one
 *  user's membership count, and a bound rather than "all rows". */
const FAN_OUT_LIMIT = 1000;

/** The page of a fan-out read. */
const fanOutPage = (): Expression =>
  objectLit([
    { name: "offset", value: intLit(0) },
    { name: "limit", value: intLit(FAN_OUT_LIMIT) },
  ]);

/** H is tenant data: `is tenantOwned` on H, or a `has multitenancy` context. */
export function isTenantData(host: Aggregate): boolean {
  if (headerCalls(host.header).some((c) => c.name === "tenantOwned")) return true;
  const context = host.$container;
  return (
    isBoundedContext(context) && headerCalls(context.header).some((c) => c.name === "multitenancy")
  );
}

/** The registry field a membership row names its tenant by: a derived
 *  `display`, else `name`, else the first required `string` field, the fields
 *  the registry search matches on. */
function registryLabelField(host: Aggregate, registry: string): string {
  const root = AstUtils.findRootNode(host);
  const found = AstUtils.streamAst(root)
    .filter(isAggregate)
    .find((a) => a.name === registry);
  if (!found) return "name";
  if (found.members.some((m) => m.$type === "DerivedProp" && m.name === "display"))
    return "display";
  const strings = found.members.filter(
    (m): m is Property =>
      m.$type === "Property" &&
      isPrimitiveType((m as Property).type?.base) &&
      ((m as Property).type.base as { name?: string }).name === "string" &&
      !(m as Property).type.optional &&
      !(m as Property).type.array,
  );
  return (strings.find((p) => p.name === "name") ?? strings[0])?.name ?? "id";
}

/** `aggregate H is tenantOwned has tenantMembership(manage: P, profileReaders: R)`:
 *  emits the membership surface.  A marker: H keeps the `tenantMembership`
 *  tag.  Refused without a tenancy, without `tenantOwned` on H, without
 *  `manage`, and without `email`, `emailVerified` and `permissions` on the
 *  principal. */
export default defineMacro({
  name: "tenantMembership",
  target: "aggregate",
  marker: true,
  params: {
    /** The permission that gates inviting, re-roling and removing members. */
    manage: { kind: "ref", of: "Permission", optional: true },
    /** The parameterless function-form `policy` that names who reads the
     *  member's `name` and `email`; spliced as `mask unless <Policy>()`.
     *  Absent, nobody reads them. */
    profileReaders: { kind: "ref", of: "Policy", optional: true },
    /** The catalogue role a tenant's founding owner is invited with. */
    founderRole: { kind: "ref", of: "Role", optional: true },
    /** Days a pending membership stays bindable (read by `membership-role.ts`). */
    inviteTtl: { kind: "int", default: INVITE_TTL_DAYS },
  },
  description:
    "Tenant membership: invite by e-mail, the member fields and operations, and the erase-everywhere fan-out across tenants.",
  expand: (ctx) => {
    const host = ctx.target;
    const refuse = (message: string, code: `loom.${string}`): ContextMember[] => {
      ctx.error?.(code, message);
      return [];
    };
    if (!ctx.facts?.tenancyRegistry)
      return refuse(
        diagMessage("loom.tenant-membership-no-tenancy", { name: host.name }),
        "loom.tenant-membership-no-tenancy",
      );
    if (ctx.facts.membership !== host.name)
      return refuse(
        diagMessage("loom.tenant-membership-not-bound", {
          name: host.name,
          registry: ctx.facts.tenancyRegistry,
        }),
        "loom.tenant-membership-not-bound",
      );
    if ((ctx.args.inviteTtl as number) < 1)
      return refuse(
        diagMessage("loom.tenant-membership-invite-ttl", { name: host.name }),
        "loom.tenant-membership-invite-ttl",
      );
    if (!isTenantData(host))
      return refuse(
        diagMessage("loom.tenant-membership-not-tenant-owned", { name: host.name }),
        "loom.tenant-membership-not-tenant-owned",
      );
    const manage = (ctx.args.manage as { name?: string } | undefined)?.name;
    if (!manage)
      return refuse(
        diagMessage("loom.tenant-membership-no-manage", { name: host.name }),
        "loom.tenant-membership-no-manage",
      );
    const userFields = ctx.facts.userFields ?? new Set<string>();
    const missing = [INVITE_EMAIL_CLAIM, INVITE_VERIFIED_CLAIM, "permissions"].filter(
      (f) => !userFields.has(f),
    );
    if (missing.length > 0)
      return refuse(
        diagMessage("loom.tenant-membership-user-fields", {
          name: host.name,
          missing: missing.map((f) => `\`${f}\``).join(", "),
        }),
        "loom.tenant-membership-user-fields",
      );
    const readers = ctx.args.profileReaders as
      | { name?: string; params?: readonly unknown[] }
      | undefined;
    if ((readers?.params?.length ?? 0) > 0) {
      throw new Error(
        `profileReaders: policy '${readers?.name}' takes ${readers?.params?.length} parameter(s); ` +
          "tenantMembership can only call a parameterless policy — wrap it in one " +
          `(\`policy Readers(): bool = ${readers?.name}(...)\`)`,
      );
    }
    const readerName = readers?.name;
    const n = names(host.name);
    const registry = ctx.facts.tenancyRegistry;
    const feedRow = `My${registry}`;
    const uid = ctx.facts.userIdType;
    const mask = (): Expression => (readerName ? callExpr(readerName, []) : boolLit(false));
    const manages = (): Expression =>
      binaryExpr(
        memberAccess(nameRef("currentUser"), "isSystem"),
        "||",
        memberAccess(memberAccess(nameRef("currentUser"), "permissions"), "contains", {
          call: true,
          args: [nameRef(manage)],
        }),
      );
    // The caller's own memberships are read by any signed-in caller, a member of
    // the operating tenant or not.  Never `requires true`, which would answer an
    // anonymous request.
    const signedIn = (): Expression => not(memberAccess(nameRef("currentUser"), "isSystem"));
    // With `founderRole: F`, only a holder of F in the operating tenant, or the
    // system principal, gives F or takes it away: `manage` alone never does.
    const founderRole = (ctx.args.founderRole as { name?: string } | undefined)?.name;
    const roleIsFree = (role: Expression): Expression =>
      binaryExpr(role, "!=", nameRef(founderRole!));
    const holdsFounder = (): Expression =>
      binaryExpr(
        memberAccess(nameRef("currentUser"), "isSystem"),
        "||",
        binaryExpr(memberAccess(nameRef("currentUser"), "role"), "==", nameRef(founderRole!)),
      );
    /** `manage`, and, under `founderRole:`, the founder ceiling over every role
     *  in `touched` (the roles the call gives or takes away). */
    const mayTouch = (...touched: (() => Expression)[]): Expression => {
      if (!founderRole) return manages();
      const free = touched.map((r) => roleIsFree(r())).reduce((a, b) => binaryExpr(a, "&&", b));
      return binaryExpr(manages(), "&&", paren(binaryExpr(holdsFounder(), "||", paren(free))));
    };
    // The wire refuses a role outside the catalogue and a value that is no
    // e-mail address.  Each rule is a single-field pattern, so its refusal
    // points at the field.
    const roles = ctx.facts.roles ?? [];
    const declaredRole = (name: string): Statement[] =>
      roles.length === 0 ? [] : [preconditionStmt(matches("role", `^(${roles.join("|")})$`), name)];
    const matches = (name: string, pattern: string): Expression =>
      memberAccess(nameRef(name), "matches", { call: true, args: [stringLit(pattern)] });
    const addressRule = (): Expression => {
      const absent = binaryExpr(nameRef("email"), "==", nullLit());
      const exempt = FOUNDER_MUST_BE_ADDRESS
        ? absent
        : binaryExpr(absent, "||", memberAccess(nameRef("currentUser"), "isSystem"));
      return binaryExpr(exempt, "||", matches("email", INVITE_EMAIL_SHAPE));
    };
    const heldRole = (): Expression => memberAccess(thisRef(), "role");
    const live = (): Expression =>
      binaryExpr(
        binaryExpr(nameRef("status"), "==", status("active")),
        "||",
        binaryExpr(nameRef("status"), "==", status("invited")),
      );
    const status = (member: string): Expression => memberAccess(nameRef(n.status), member);

    const members: AggregateMember[] = [
      field("user", userType(uid, true)),
      field("role", primType("string")),
      field("name", primType("string"), {
        sensitive: { tags: ["pii"], of: "this" },
        maskUnless: mask(),
        default: stringLit(""),
      }),
      field("email", primType("string", { optional: true }), {
        sensitive: { tags: ["pii"], of: "this" },
        maskUnless: mask(),
      }),
      field("invitedAt", primType("datetime", { optional: true }), {
        access: "managed",
        default: nowExpr(),
      }),
      derivedProp("tenant", primType("string"), nameRef(TENANT_FIELD)),
      field("status", namedType(n.status), { access: "managed", default: status("invited") }),
      // The invite's time, which the expiry and the revocation rule read.  A
      // stamp, because the create factory has no clock for a field default.
      ...contextStamp({ onCreate: [{ field: "invitedAt", value: nowExpr() }] }),
      create(
        [param("email", primType("string", { optional: true })), param("role", primType("string"))],
        [
          requiresStmt(mayTouch(() => nameRef("role"))),
          preconditionStmt(
            binaryExpr(
              binaryExpr(nameRef("email"), "!=", nullLit()),
              "&&",
              matches("email", NOT_BLANK_SHAPE),
            ),
            "emailMustBeGiven",
          ),
          // The founding listener runs as the system principal and passes the
          // founder's `owner` as the registry took it.
          preconditionStmt(addressRule(), "emailMustBeAnAddress"),
          ...declaredRole("roleMustBeDeclared"),
          assignStmt("email", nameRef("email")),
          assignStmt("role", nameRef("role")),
          emitStmt(n.invited, [
            { name: "member", value: selfId() },
            // Never empty: the precondition above refuses a missing e-mail.
            { name: "email", value: binaryExpr(nameRef("email"), "??", stringLit("")) },
            { name: "role", value: nameRef("role") },
          ]),
        ],
      ) as AggregateMember,
      operation(
        "changeRole",
        [param("role", primType("string"))],
        [
          requiresStmt(mayTouch(heldRole, () => nameRef("role"))),
          preconditionStmt(live()),
          ...declaredRole("newRoleMustBeDeclared"),
          assignStmt("role", nameRef("role")),
        ],
      ) as AggregateMember,
      operation(
        "revoke",
        [],
        [
          requiresStmt(mayTouch(heldRole)),
          preconditionStmt(live()),
          assignStmt("status", status("revoked")),
        ],
      ) as AggregateMember,
      operation(
        "leave",
        [],
        [
          requiresStmt(
            binaryExpr(nameRef("user"), "==", memberAccess(nameRef("currentUser"), "id")),
          ),
          preconditionStmt(binaryExpr(nameRef("status"), "==", status("active"))),
          assignStmt("status", status("left")),
        ],
      ) as AggregateMember,
      operation(
        "erase",
        [],
        [
          requiresStmt(mayTouch(heldRole)),
          assignStmt("name", stringLit("")),
          assignStmt("email", nullLit()),
          assignStmt("status", status("erased")),
        ],
      ) as AggregateMember,
    ];

    const siblings: ContextMember[] = [
      enumDecl(n.status, ["invited", "active", "left", "revoked", "erased"]),
      eventDecl(
        n.invited,
        [
          field("member", idRef(host.name)),
          field("email", primType("string"), { sensitive: { tags: ["pii"], of: "member" } }),
          field("role", primType("string")),
        ],
        { is: ["tenantOwned"], published: true },
      ),
      aggregate(n.erasure, [
        field("user", userType(uid)),
        create(
          [param("user", userType(uid))],
          [
            requiresStmt(
              binaryExpr(nameRef("user"), "==", memberAccess(nameRef("currentUser"), "id")),
            ),
            emitStmt(n.erased, [
              { name: "erasure", value: selfId() },
              { name: "user", value: nameRef("user") },
            ]),
          ],
        ) as AggregateMember,
      ]),
      eventDecl(n.erased, [field("erasure", idRef(n.erasure)), field("user", userType(uid))]),
      // Shared: it is raised in no tenant, so a closed one does not drop it.
      eventDecl(n.eraseDue, [field("user", userType(uid)), field("tenant", primType("string"))]),
      repositoryDecl(n.repository, host.name),
      criterionDecl(
        n.criterion,
        [param("u", userType(uid))],
        host.name,
        binaryExpr(nameRef("user"), "==", nameRef("u")),
      ),
      criterionDecl(
        n.activeCriterion,
        [param("u", userType(uid))],
        host.name,
        binaryExpr(
          binaryExpr(nameRef("user"), "==", nameRef("u")),
          "&&",
          binaryExpr(nameRef("status"), "==", status("active")),
        ),
      ),
      // The caller's own active memberships in every tenant, each with its
      // tenant's name: the switcher's "Your tenants".
      queryProjection(
        feedRow,
        [
          field("tenant", idRef(registry)),
          field("name", primType("string", { optional: true })),
          field("role", primType("string")),
        ],
        {
          aggregate: host.name,
          alias: "m",
          where: binaryExpr(
            binaryExpr(
              memberAccess(nameRef("m"), "user"),
              "==",
              memberAccess(nameRef("currentUser"), "id"),
            ),
            "&&",
            // Bare, not `<Status>.active`: written before `ignoring`, a
            // member access takes the clause as its own.
            binaryExpr(memberAccess(nameRef("m"), "status"), "==", nameRef("active")),
          ),
          ignoring: ["tenantOwned"],
        },
        [{ aggregate: registry, alias: "o", on: memberAccess(nameRef("m"), TENANT_FIELD) }],
        [
          { field: "tenant", expr: memberAccess(nameRef("m"), TENANT_FIELD) },
          { field: "name", expr: memberAccess(nameRef("o"), registryLabelField(host, registry)) },
          { field: "role", expr: memberAccess(nameRef("m"), "role") },
        ],
        signedIn(),
      ),
      query(n.feed, []),
      queryHandler(
        n.feed,
        [param("query", namedType(n.feed))],
        namedType(feedRow, { array: true }),
        [
          requiresStmt(signedIn()),
          letStmt("result", memberAccess(nameRef(feedRow), "all", { call: true, args: [] })),
          returnStmt(nameRef("result")),
        ],
      ),
      command(n.eraseOne, [field("member", idRef(host.name))]),
      commandHandler(
        `${n.eraseOne}Handler`,
        [param("cmd", namedType(n.eraseOne))],
        [
          letStmt(
            "m",
            memberAccess(nameRef(host.name), "get", {
              call: true,
              args: [memberAccess(nameRef("cmd"), "member")],
            }),
          ),
          callStmt(["m", "erase"]),
        ],
      ),
      workflowDecl(
        n.workflow,
        [
          field("erasure", idRef(n.erasure)),
          workflowCreate(
            [param("e", namedType(n.erased))],
            [
              letStmt(
                "rows",
                ignoring(
                  memberAccess(rowsOf(host.name, n.repository), "all", {
                    call: true,
                    args: [callExpr(n.criterion, [{ value: memberAccess(nameRef("e"), "user") }])],
                    namedArgs: [{ name: "page", value: fanOutPage() }],
                  }),
                  "tenantOwned",
                ),
              ),
              // One event per membership: a tenant that cannot be entered parks
              // its own delivery and leaves the others to finish.
              forStmt("m", nameRef("rows"), [
                emitStmt(n.eraseDue, [
                  { name: "user", value: memberAccess(nameRef("e"), "user") },
                  { name: "tenant", value: memberAccess(nameRef("m"), TENANT_FIELD) },
                ]),
              ]),
            ],
            { correlation: memberAccess(nameRef("e"), "erasure") },
          ),
        ],
        boolLit(false),
      ),
      workflowDecl(n.eraseInTenant, [
        workflowOn("e", n.eraseDue, [
          withStmt("currentTenant", memberAccess(nameRef("e"), "tenant"), [
            letStmt(
              "rows",
              memberAccess(nameRef(n.repository), "all", {
                call: true,
                args: [callExpr(n.criterion, [{ value: memberAccess(nameRef("e"), "user") }])],
                namedArgs: [{ name: "page", value: fanOutPage() }],
              }),
            ),
            forStmt("m", nameRef("rows"), [
              sendStmt(n.eraseOne, [{ name: "member", value: memberAccess(nameRef("m"), "id") }]),
            ]),
          ]),
        ]),
      ]),
    ];
    if (founderRole) {
      const event = `${ctx.facts.tenancyRegistry}Founded`;
      const founded = (member: string): Expression => memberAccess(nameRef("e"), member);
      const sent = (member: string): Expression => memberAccess(nameRef("cmd"), member);
      siblings.push(
        command(n.inviteFounder, [
          field("email", primType("string", { optional: true })),
          field("role", primType("string")),
        ]),
        commandHandler(
          `${n.inviteFounder}Handler`,
          [param("cmd", namedType(n.inviteFounder))],
          [
            letStmt(
              "invite",
              memberAccess(nameRef(host.name), "create", {
                call: true,
                namedArgs: [
                  { name: "email", value: sent("email") },
                  { name: "role", value: sent("role") },
                ],
              }),
            ),
          ],
        ),
        workflowDecl(
          n.founding,
          [
            field("founded", idRef(ctx.facts.tenancyRegistry)),
            workflowCreate(
              [param("e", namedType(event))],
              [
                ifStmt(binaryExpr(founded("owner"), "!=", nullLit()), [
                  withStmt("currentTenant", founded("tenant"), [
                    sendStmt(n.inviteFounder, [
                      { name: "email", value: founded("owner") },
                      { name: "role", value: nameRef(founderRole) },
                    ]),
                  ]),
                ]),
              ],
              { correlation: founded("tenant") },
            ),
          ],
          boolLit(false),
        ),
      );
    }
    return [...members, ...siblings.map((s) => ctx.sibling!(s))];
  },
});
