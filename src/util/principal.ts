// The authentication principal — the `user { ... }` block's identity.
//
// The principal is NOT a domain aggregate: it has no `aggregate User { }`
// declaration, so no `UserId` strong-id class is ever emitted and its id is
// whatever scalar the `user { id: <type> }` block declares.  Every generator
// names the projected principal record `User` (see the dotnet/java auth emits),
// and the built-in `attributed` capability references the principal id as
// `User id` — both go through this single name so a reference to the principal
// stays distinguishable from a (hypothetical) domain aggregate of the same name.

export const PRINCIPAL_TYPE_NAME = "User";

/** The mark a synthesised `User id` carries when it names the principal
 *  whatever the context declares (the prelude's `auditable`): by name alone it
 *  would read as `aggregate User`'s id in a context that has one. */
export const PRINCIPAL_REF_MARK = "loomPrincipalRef";

/** The built-in principal member `currentUser.isSystem` (ruling D1,
 *  `docs/decisions.md` D-REACTOR-SYSTEM-PRINCIPAL).  `false` for every request
 *  principal; `true` for the SYSTEM principal an event reactor (`create(e)` /
 *  `on(e)` workflow subscription, timer tick) runs as — a principal with no
 *  claims, scoped to the triggering event's tenant, whose `causedBy` names the
 *  originating user for audit and logs only.  A gate that should admit a
 *  reactor says so: `requires currentUser.isSystem || …`.
 *
 *  Not a `user { }` claim and never on the wire: every backend's request
 *  principal serializes exactly as before (`/auth/me` is unchanged). */
export const PRINCIPAL_IS_SYSTEM = "isSystem";

/** The principal member `currentUser.role`.  In a system with a
 *  `tenantMembership` aggregate it is the role of the caller's active
 *  membership row, declared as a `user { }` claim or not
 *  (`src/ir/plan/membership-role.ts`). */
export const PRINCIPAL_ROLE = "role";

/** The macro (and the capability tag it leaves) that makes an aggregate the
 *  tenant's membership table. */
export const TENANT_MEMBERSHIP_CAPABILITY = "tenantMembership";

/** Whether the create a macro synthesizes narrows the create input to its own
 *  params, as an authored create does.  Only the membership invite does: it
 *  takes `email` and `role`, never `user`, which only the bind writes.  Every
 *  other macro's create states the full input (`crud` builds its list
 *  before `extends` is resolved, so it omits inherited fields). */
export function macroCreateNarrows(macroName: string | undefined): boolean {
  return macroName === TENANT_MEMBERSHIP_CAPABILITY;
}

/** The principal fields a pending membership binds on: the e-mail the row was
 *  invited by, and whether the identity provider verified it. */
export const INVITE_EMAIL_CLAIM = "email";
export const INVITE_VERIFIED_CLAIM = "emailVerified";

/** The shape an invited address must have: a local part, `@` and a domain.  A
 *  typo check, not an address grammar. */
export const INVITE_EMAIL_SHAPE = "^[^@\\s]+@[^@\\s]+$";

/** Not blank. */
export const NOT_BLANK_SHAPE = "\\S";

/** Whether a tenant's founder is held to `INVITE_EMAIL_SHAPE` too.  Off, the
 *  registry's `owner` is refused only when blank and the founding invite takes
 *  it as written: an identity provider may put a user name in the e-mail claim
 *  the invite binds on.  On, the registry create refuses an `owner` that is no
 *  address, and no write skips the rule. */
export const FOUNDER_MUST_BE_ADDRESS: boolean = false;

/** Days a pending membership stays bindable when the `membership using` entry
 *  writes no `inviteTtl:`. */
export const INVITE_TTL_DAYS = 14;

/** The workflow `tenantMembership` emits on the aggregate `host`: it erases a
 *  person's membership rows in every tenant. */
export const membershipEraseWorkflow = (host: string): string => `${host}EraseEverywhere`;

/** The workflow that erases one of those rows inside its own tenant. */
export const membershipEraseInTenantWorkflow = (host: string): string => `${host}EraseInTenant`;

/** The event that asks for that erasure: its `tenant` field names the tenant
 *  the event is delivered in, so a delivery that parks is that tenant's dead
 *  letter.  Derived from the name, so an unfolded membership keeps it. */
export const membershipEraseDueEvent = (host: string): string => `${host}EraseDue`;

/** The query handler `tenantMembership` emits: the caller's own active
 *  memberships in every tenant, the tenant switcher's "your tenants" source. */
export const MEMBERSHIP_FEED_HANDLER = "MyMemberships";

/** The tenant-less path `routes` mounts the membership feed on. */
export const MEMBERSHIP_FEED_PATH = "/me/memberships";

/** The system principal's runtime-only `causedBy` slot — the id of the user
 *  whose request raised the event a reactor runs for (null for a timer tick).
 *  For audit and logs ONLY (ruling D1): it is not a language member, and no
 *  gate can read it.  Reserved as a claim name alongside
 *  {@link PRINCIPAL_IS_SYSTEM} so it cannot collide in a generated User type. */
export const PRINCIPAL_CAUSED_BY = "causedBy";

/** The ambient OPERATING-scope accessor — a peer of `currentUser`.
 *  `currentUser` is the PRINCIPAL (identity, permissions, home tenant);
 *  `currentTenant` is the tenant the request operates IN.  Its members:
 *  {@link CURRENT_TENANT_MEMBER}, the operating tenant's id — the caller's home tenant
 *  (the tenancy claim), switched by a {@link CURRENT_TENANT_HEADER} naming a
 *  registry row the caller can read.
 *
 *  One accessor on the surface, ONE execution-context frame underneath:
 *  lowering rewrites `currentTenant` to the derived principal
 *  member {@link PRINCIPAL_OPERATING_TENANT}, so every backend's existing
 *  principal threading (the `current-user` ref) carries it with no new
 *  plumbing, and the value is set exactly once — by the switch gate. */
export const CURRENT_TENANT_ACCESSOR = "currentTenant";

/** The removed spelling of the accessor: refused with a pointer to `currentTenant`. */
export const REMOVED_ORG_CONTEXT = "organizationContext"; // rename-tenant:keep

/** The removed `with` provider spelling. */
export const REMOVED_ORG_CONTEXT_PROVIDER = "organizationContext.org"; // rename-tenant:keep

/** The derived principal member `currentTenant` lowers to — the
 *  operating tenant id, resolved ONCE per request by the auth middleware's
 *  fail-closed switch gate: the caller's tenancy claim when the
 *  {@link CURRENT_TENANT_HEADER} is absent, the requested tenant when the caller can
 *  read that registry row through the registry's read scope, and a pre-body
 *  403 otherwise.  Never read off the token. */
export const PRINCIPAL_OPERATING_TENANT = "operatingTenant";

/** The request header that carries a requested operating tenant — a tenant id
 *  (lower-cased: every backend matches headers case-insensitively).  A
 *  request-level fact: absent ⇒ the principal's own tenant, never a widening. */
export const CURRENT_TENANT_HEADER = "x-tenant-context";

/** The request header that gives the reason for an operating-tenant switch to a
 *  tenant other than the caller's home tenant.  Required there when the system
 *  carries the built-in `AccessRecord`, which the switch then writes to. */
export const ACCESS_REASON_HEADER = "x-access-reason";

/** The query parameter a link names its tenant with: a browser following one
 *  sends no header. */
export const LINK_TENANT_PARAM = "tenant";

/** The internal header a `tenant: path` deployable carries the path's tenant id in, after
 *  stripping it from the URL.  Set by the server, never read from a client. */
export const TENANT_PATH_HEADER = "x-tenant-from-path";

/** The longest reason, in characters after trimming; a longer one is refused. */
export const ACCESS_REASON_MAX_LENGTH = 200;

/** The retired capability name `is accessRecord`: the access record is the
 *  built-in `AccessRecord` (`src/util/builtin-aggregates.ts`), and an aggregate
 *  that names it is refused (`loom.access-record-builtin`). */
export const ACCESS_RECORD_CAPABILITY = "accessRecord";

/** The access record's fields, in declaration order.  The row's tenant is the
 *  operating tenant, through `tenantOwned`'s `tenantId`. */
export const ACCESS_RECORD_FIELDS = {
  actor: "actor",
  reason: "reason",
  firstSeen: "firstSeen",
  lastSeen: "lastSeen",
  count: "count",
} as const;

/** The principal's id field — the field named `id`, else the first declared
 *  field of the `user { ... }` block.  A `currentUser` stamp / filter value
 *  resolves to `currentUser.<thisField>` (the principal id), mirroring the
 *  Java backend's `currentUser.id()`.  `null` when no `user {}` block (no
 *  principal at all).  Mirrors the dotnet `actorIdField` derivation. */
export function principalIdField(
  user: { fields: readonly { name: string }[] } | undefined,
): string | null {
  if (!user) return null;
  const field = user.fields.find((f) => f.name === "id") ?? user.fields[0];
  return field ? field.name : null;
}

/** Does `targetName` — the target of an `X id` reference — name the
 *  authentication PRINCIPAL rather than a domain aggregate?
 *
 *  `timestamped` / `attributed`'s `createdBy`/`updatedBy: User id` reference the principal,
 *  which has NO `aggregate User` declaration.  Lowering normally collapses
 *  such a reference to the principal's declared id scalar
 *  (`lowerBase`'s `PRINCIPAL_TYPE_NAME` arm), but only when the system
 *  declares a `user { ... }` block — without one the reference survives into
 *  the IR as a dangling `{ kind: "id", targetName: "User" }`, and every
 *  consumer that assumes an `id` target is an aggregate then misreads it:
 *  the UI picker checks demand an aggregate that cannot exist, and the
 *  scaffold emits a detail/table link to a `/users/<id>` route nothing
 *  serves.
 *
 *  The disambiguation is the one {@link PRINCIPAL_TYPE_NAME} was introduced
 *  for: the name means the principal UNLESS the model really declares a
 *  domain aggregate of that name, in which case the reference resolves to
 *  that aggregate and is an ordinary one.  `hasAggregate` answers the
 *  latter — pass the caller's own aggregate registry so this stays a pure
 *  predicate over names.
 *
 *  NOTE this is a READ-SIDE guard over IR that already exists.  It does not
 *  make a principal-stamped aggregate valid without a principal: a
 *  `user {}`-less model is rejected by `loom.stamp-principal-without-auth`,
 *  which is where that belongs. */
export function isPrincipalIdTarget(
  targetName: string,
  hasAggregate: (name: string) => boolean,
): boolean {
  return targetName === PRINCIPAL_TYPE_NAME && !hasAggregate(PRINCIPAL_TYPE_NAME);
}
