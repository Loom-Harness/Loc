// `tenantMembership` — what `with tenantOwned, tenantMembership(profileReaders: P)`
// on aggregate H unfolds to.  H is one person's membership of one tenant: the
// same user holds a row in each tenant they belong to, so "erase this user"
// is a fan-out across tenants.
//
// Into H itself:
//   user, role, name, email, status (`HStatus`, default active)
//   derived org: string = tenantId — the row's tenant on the wire (`tenantId`
//     itself is internal), so the feed below can name each org
//   create(user, role, name, email)
//   operation leave()   — the member's own act (`requires user == currentUser.id`)
//   operation erase()   — blanks name and email, status erased
// `name` and `email` are `sensitive(pii)` and read-masked `unless P()`: a
// served sensitive field must say who reads it, and `mask unless` sees only
// `currentUser`, so the author names the policy `P` (a parameterless function
// policy) that holds for a caller allowed to see profiles.
//
// As siblings of H, in its context:
//   enum HStatus { active left erased }
//   aggregate HErasure crossTenant — the data subject's request to erase every
//     membership they hold; its create emits HUserErased
//   event HUserErased crossTenant
//   repository <Hs> for H
//   criterion HOfUser(u) of H = user == u
//   criterion ActiveHOfUser(u) of H = user == u && status == HStatus.active
//   queryHandler ListMyHs(): H[] — the caller's own active memberships in
//     every tenant (`ignoring tenantOwned`: the org switcher's feed); the
//     author routes it from an api, `route GET "/…" -> Ctx.ListMyHs`
//   workflow HEraseEverywhere — on HUserErased, reads every membership of that
//     user across tenants (`ignoring tenantOwned`) and runs `erase()` on each
//     inside `as tenant m { … }`, the row's own tenant
//   event RFounded crossTenant, channel RFoundedChannel (durable, `work`),
//     criterion RWithId and workflow HFounder — R is the tenancy registry.
//     The registry's `create` raises RFounded carrying the founder; HFounder
//     reacts, keyed by the new org, and creates the founder's membership in it
//     inside `as tenant o { … }` with role `founderRole` (default "owner"),
//     name "" and email null.  The registry row is read through RWithId
//     `ignoring *`: the registry's own self-scope filter admits only the
//     caller's tenant, and the reaction has none.  The membership therefore
//     exists once the relay has delivered the event, not in the founding
//     request.  The registry's `create` is the author's: it must raise RFounded
//     (`loom.tenant-membership-registry-not-founding` otherwise).  The
//     registry's repository is reused when its context declares one, else
//     emitted.
//
// The policy `P` is the author's and is not emitted.  Every member is an
// ordinary declaration: a same-named authored one wins (override-by-name), and
// `unfold` ejects them as editable source.

import { diagMessage } from "../../../diagnostics/messages.js";
import { plural } from "../../../util/naming.js";
import {
  membershipFeedHandlerName,
  membershipFoundedChannelName,
  membershipFoundedEventName,
  membershipFounderWorkflowName,
} from "../../../util/principal.js";
import type { AggregateMember, ContextMember, Expression, TypeRef } from "../../api/index.js";
import {
  aggregate,
  assignStmt,
  asTenantStmt,
  binaryExpr,
  callExpr,
  callStmt,
  channelDecl,
  cloneTypeRef,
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
  ignoring,
  intLit,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  nullLit,
  objectLit,
  operation,
  param,
  preconditionStmt,
  primType,
  queryHandler,
  repositoryDecl,
  requiresStmt,
  returnStmt,
  selfId,
  stringLit,
  thisRef,
  workflowCreate,
  workflowDecl,
} from "../../api/index.js";

/** The role the founder is given in the org they create, unless `founderRole` renames it. */
const DEFAULT_FOUNDER_ROLE = "owner";

/** The names of H's membership members, each derived from H and the registry R. */
function names(host: string, registry: string) {
  return {
    founded: membershipFoundedEventName(registry),
    foundedChannel: membershipFoundedChannelName(registry),
    founder: membershipFounderWorkflowName(host),
    registryCriterion: `${registry}WithId`,
    status: `${host}Status`,
    erasure: `${host}Erasure`,
    erased: `${host}UserErased`,
    repository: plural(host),
    criterion: `${host}OfUser`,
    activeCriterion: `Active${host}OfUser`,
    feed: membershipFeedHandlerName(host),
    workflow: `${host}EraseEverywhere`,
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

/** `aggregate H with tenantOwned, tenantMembership(profileReaders: P)`:
 *  emits the membership surface.  A marker: H keeps the `tenantMembership`
 *  tag.  Refused without a `tenancy by`, without `tenantOwned` on H, and
 *  without `profileReaders`. */
export default defineMacro({
  name: "tenantMembership",
  target: "aggregate",
  marker: true,
  params: {
    /** The role the founder of a new org holds in it (default "owner"). */
    founderRole: { kind: "string", default: DEFAULT_FOUNDER_ROLE },
    /** The parameterless function-form `policy` that names who reads the
     *  member's `name` and `email`; spliced as `mask unless <Policy>()`. */
    profileReaders: { kind: "ref", of: "Policy", optional: true },
  },
  description:
    "Tenant membership: the member fields and operations, and the erase-everywhere fan-out across tenants.",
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
    if (!host.withClause?.calls.some((c) => c.name === "tenantOwned"))
      return refuse(
        diagMessage("loom.tenant-membership-not-tenant-owned", { name: host.name }),
        "loom.tenant-membership-not-tenant-owned",
      );
    const readers = ctx.args.profileReaders as
      | { name?: string; params?: readonly unknown[] }
      | undefined;
    if (!readers?.name)
      return refuse(
        diagMessage("loom.tenant-membership-no-readers", { name: host.name }),
        "loom.tenant-membership-no-readers",
      );
    if ((readers.params?.length ?? 0) > 0) {
      throw new Error(
        `profileReaders: policy '${readers.name}' takes ${readers.params?.length} parameter(s); ` +
          "tenantMembership can only call a parameterless policy — wrap it in one " +
          `(\`policy Readers(): bool = ${readers.name}(...)\`)`,
      );
    }
    const readerName = readers.name;
    const registry = ctx.facts.tenancyRegistry;
    const n = names(host.name, registry);
    const uid = ctx.facts.userIdType;
    const mask = (): Expression => callExpr(readerName, []);
    const status = (member: string): Expression => memberAccess(nameRef(n.status), member);

    const members: AggregateMember[] = [
      field("user", userType(uid)),
      field("role", primType("string")),
      field("name", primType("string"), { sensitive: ["pii"], maskUnless: mask() }),
      field("email", primType("string", { optional: true }), {
        sensitive: ["pii"],
        maskUnless: mask(),
      }),
      derivedProp("org", primType("string"), nameRef("tenantId")),
      field("status", namedType(n.status), { access: "managed", default: status("active") }),
      create(
        [
          param("user", userType(uid)),
          param("role", primType("string")),
          param("name", primType("string")),
          param("email", primType("string", { optional: true })),
        ],
        [
          assignStmt("user", nameRef("user")),
          assignStmt("role", nameRef("role")),
          assignStmt("name", nameRef("name")),
          assignStmt("email", nameRef("email")),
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
          assignStmt("name", stringLit("")),
          assignStmt("email", nullLit()),
          assignStmt("status", status("erased")),
        ],
      ) as AggregateMember,
    ];

    // The registry's repository, when this context declares one; else emitted.
    const registryRepo = host.$container.members.find(
      (m) => m.$type === "Repository" && m.aggregate.$refText === registry,
    ) as { name: string } | undefined;
    const registryRepoName = registryRepo?.name ?? plural(registry);
    const founderRole = (ctx.args.founderRole as string | undefined) ?? DEFAULT_FOUNDER_ROLE;
    if (founderRole === "")
      return refuse(
        diagMessage("loom.tenant-membership-founder-role-empty", { name: host.name }),
        "loom.tenant-membership-founder-role-empty",
      );

    const siblings: ContextMember[] = [
      ...(registryRepo ? [] : [repositoryDecl(registryRepoName, registry)]),
      eventDecl(n.founded, [field("org", idRef(registry)), field("founder", userType(uid))], {
        crossTenant: true,
      }),
      criterionDecl(
        n.registryCriterion,
        [param("i", idRef(registry))],
        registry,
        binaryExpr(memberAccess(thisRef(), "id"), "==", nameRef("i")),
      ),
      channelDecl(n.foundedChannel, [n.founded], { delivery: "queue", retention: "work" }),
      workflowDecl(n.founder, [
        field("org", idRef(registry)),
        workflowCreate(
          [param("e", namedType(n.founded))],
          [
            letStmt(
              "os",
              ignoring(
                memberAccess(nameRef(registryRepoName), "all", {
                  call: true,
                  args: [
                    callExpr(n.registryCriterion, [{ value: memberAccess(nameRef("e"), "org") }]),
                  ],
                }),
                "*",
              ),
            ),
            forStmt("o", nameRef("os"), [
              asTenantStmt(nameRef("o"), [
                letStmt(
                  "m",
                  memberAccess(nameRef(host.name), "create", {
                    call: true,
                    namedArgs: [
                      { name: "user", value: memberAccess(nameRef("e"), "founder") },
                      { name: "role", value: stringLit(founderRole) },
                      { name: "name", value: stringLit("") },
                      { name: "email", value: nullLit() },
                    ],
                  }),
                ),
              ]),
            ]),
          ],
          { correlation: memberAccess(nameRef("e"), "org") },
        ),
      ]),
      enumDecl(n.status, ["active", "left", "erased"]),
      aggregate(
        n.erasure,
        [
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
        ],
        { crossTenant: true },
      ),
      eventDecl(n.erased, [field("erasure", idRef(n.erasure)), field("user", userType(uid))], {
        crossTenant: true,
      }),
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
      queryHandler(n.feed, [], namedType(host.name, { array: true }), [
        letStmt(
          "r",
          ignoring(
            memberAccess(nameRef(n.repository), "all", {
              call: true,
              args: [
                callExpr(n.activeCriterion, [
                  { value: memberAccess(nameRef("currentUser"), "id") },
                ]),
              ],
            }),
            "tenantOwned",
          ),
        ),
        returnStmt(nameRef("r")),
      ]),
      workflowDecl(n.workflow, [
        field("erasure", idRef(n.erasure)),
        workflowCreate(
          [param("e", namedType(n.erased))],
          [
            letStmt(
              "rows",
              ignoring(
                memberAccess(nameRef(n.repository), "all", {
                  call: true,
                  args: [callExpr(n.criterion, [{ value: memberAccess(nameRef("e"), "user") }])],
                  namedArgs: [
                    {
                      name: "page",
                      value: objectLit([
                        { name: "offset", value: intLit(0) },
                        { name: "limit", value: intLit(FAN_OUT_LIMIT) },
                      ]),
                    },
                  ],
                }),
                "tenantOwned",
              ),
            ),
            forStmt("m", nameRef("rows"), [asTenantStmt(nameRef("m"), [callStmt(["m", "erase"])])]),
          ],
          { correlation: memberAccess(nameRef("e"), "erasure") },
        ),
      ]),
    ];
    return [...members, ...siblings.map((s) => ctx.sibling!(s))];
  },
});
