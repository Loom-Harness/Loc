// The membership aggregate and what `currentUser.role` reads from it.
//
// A system whose tenancy block binds `membership using H(…)` (`src/macros/stdlib/
// tenantMembership/`) has one row per user per tenant.  There, `currentUser.role`
// is not a token claim: it is the `role` of the caller's ACTIVE membership row —
// `user == currentUser.id`, `tenantId` the request's operating tenant (the tenant the
// `tenantOwned` floor uses).  A caller without one is refused 403 on every
// request into that tenant, whether or not the request reads the role, unless a
// crossTenant rule on the registry admitted their switch into it (an
// access-recorded entry, role absent); three
// routes admit such a caller and read the role as absent: the registry's create
// (founding a tenant, so the founder's own gate decides), the caller's own
// memberships feed, and the session probe.
//
// A pending row (`status` invited, no `user`) binds on the miss path: when the
// lookup finds no active row and the principal's e-mail is verified, the
// server first claims every invited row whose e-mail equals the principal's,
// case-insensitively and not older than the invite lifetime, setting `user`,
// `name` (from the token, when the principal carries one) and `status` active.
// The caller's own memberships feed runs it too, bound member or not; no other
// request of a bound member does.  It claims one row per tenant, and none in a
// tenant where the caller is already active.
//
// This module decides WHICH aggregate that is and which of its fields carry the
// lookup and the bind; each backend only renders them.

import {
  INVITE_EMAIL_CLAIM,
  INVITE_TTL_DAYS,
  INVITE_VERIFIED_CLAIM,
  MEMBERSHIP_FEED_HANDLER,
  PRINCIPAL_ROLE,
} from "../../util/principal.js";
import type {
  AggregateIR,
  BoundedContextIR,
  RepositoryIR,
  SystemIR,
  TenantSourceIR,
} from "../types/loom-ir.js";
import { tenantContextPlan } from "../util/current-tenant.js";
import { membershipAggregateOf } from "../util/membership-aggregate.js";
import { isRegistry } from "../util/tenancy-registry.js";
import { tenantFieldName } from "../util/tenant-field.js";
import type { EntrySurface } from "./entry-surface.js";

/** The membership aggregate and the fields its role lookup reads. */
export interface MembershipRolePlan {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** The host's repository, when the context declares one. */
  readonly repository: RepositoryIR | undefined;
  /** The member's user id field, compared to `currentUser.id`. */
  readonly userField: string;
  /** The field whose value becomes `currentUser.role`. */
  readonly roleField: string;
  /** The lifecycle field and the enum value that marks a live membership. */
  readonly statusField: string;
  readonly activeValue: string;
  /** The tenant column the operating tenant is matched against. */
  readonly tenantField: string;
  /** How a pending row binds to its invitee. */
  readonly bind: MembershipBindPlan;
}

/** The bind of a pending membership row on the miss path. */
export interface MembershipBindPlan {
  /** The status value of a row waiting for its invitee. */
  readonly invitedValue: string;
  /** The row's invited e-mail, compared case-insensitively. */
  readonly emailField: string;
  /** When the row was invited; a row with none (a seed row) never expires. */
  readonly invitedAtField: string;
  /** The member name the token's name is copied into. */
  readonly nameField: string;
  /** Days an invite stays bindable. */
  readonly ttlDays: number;
  /** The principal's e-mail and verified flag. */
  readonly emailClaim: string;
  readonly verifiedClaim: string;
  /** The principal's display name, when the `user { }` block declares one. */
  readonly nameClaim: string | undefined;
}

/** The membership aggregate of `sys` — the one the tenancy block's
 *  `membership using` entry binds — or `undefined` when it binds none. */
export function membershipRole(sys: SystemIR): MembershipRolePlan | undefined {
  const found = membershipAggregateOf(sys);
  if (!found) return undefined;
  const { aggregate, context } = found;
  return {
    aggregate,
    context,
    repository: (context.repositories ?? []).find((r) => r.aggregateName === aggregate.name),
    userField: "user",
    roleField: PRINCIPAL_ROLE,
    statusField: "status",
    activeValue: "active",
    tenantField: tenantFieldName(aggregate),
    bind: {
      invitedValue: "invited",
      emailField: "email",
      invitedAtField: "invitedAt",
      nameField: "name",
      ttlDays: sys.tenancy?.inviteTtlDays ?? INVITE_TTL_DAYS,
      emailClaim: INVITE_EMAIL_CLAIM,
      verifiedClaim: INVITE_VERIFIED_CLAIM,
      nameClaim: sys.user?.fields.some((f) => f.name === "name") ? "name" : undefined,
    },
  };
}

/** The membership whose active rows admit an operating-tenant switch on a
 *  deployable, or `undefined` when none does there.
 *
 *  The switch (`x-tenant-context`) admits the home tenant and the registry rows the
 *  caller can read; a tenant in which the caller holds an ACTIVE membership is
 *  admitted too, so a member of tenant B may operate in B whatever their home tenant.
 *  The gate reads the membership where it reads the registry: only a deployable
 *  that hosts both the registry and the membership's context admits by
 *  membership, and any other deployable keeps the registry rules alone
 *  (fail-closed). */
export function membershipAdmitsSwitch(
  sys: SystemIR,
  hostedContextNames: readonly string[],
  source: TenantSourceIR | undefined,
): MembershipRolePlan | undefined {
  const plan = membershipRole(sys);
  if (!plan || !hostedContextNames.includes(plan.context.name)) return undefined;
  return tenantContextPlan(sys, hostedContextNames, source).registry ? plan : undefined;
}

/** The `METHOD /path` (OpenAPI spelling) of the routes that admit a caller with
 *  no membership, reading `currentUser.role` as absent instead of 403: the
 *  tenancy registry's create route (a tenant is founded, and its founder has no
 *  membership in it yet), the caller's own memberships feed, and the session
 *  probe `GET /api/auth/me`. */
export function membershipRoleExemptRoutes(surface: EntrySurface, sys: SystemIR): string[] {
  return membershipRole(sys) ? orglessEntryRoutes(surface, sys) : [];
}

/** The `METHOD /path` (OpenAPI spelling) of the caller's own memberships feed.
 *  It binds the caller's pending invites in every tenant, bound member or not:
 *  it is how a person active in one tenant sees an invite into another. */
export function membershipFeedRoutes(surface: EntrySurface, sys: SystemIR): string[] {
  const membership = membershipRole(sys);
  if (!membership) return [];
  return surface.entries.flatMap((e) =>
    e.trigger.via === "http" &&
    e.owner.context === membership.context.name &&
    e.owner.handler === MEMBERSHIP_FEED_HANDLER
      ? [`${e.trigger.method.toUpperCase()} ${e.trigger.path}`]
      : [],
  );
}

/** The `METHOD /path` (OpenAPI spelling) of the routes a caller whose own tenant is
 *  closed still reaches, because they enter no tenant: founding a tenant (the
 *  registry's create), the caller's own memberships feed, and the session probe
 *  `GET /api/auth/me`. */
export function orglessEntryRoutes(surface: EntrySurface, sys: SystemIR): string[] {
  const membership = membershipRole(sys);
  const out: string[] = [];
  for (const e of surface.entries) {
    if (e.trigger.via !== "http") continue;
    const founds =
      e.kind === "create" && isRegistry(sys.tenancy, e.owner.context, e.owner.aggregate);
    const isFeed =
      membership !== undefined &&
      e.owner.context === membership.context.name &&
      e.owner.handler === MEMBERSHIP_FEED_HANDLER;
    if (!founds && !isFeed && e.kind !== "authMe") continue;
    out.push(`${e.trigger.method.toUpperCase()} ${e.trigger.path}`);
  }
  return out;
}
