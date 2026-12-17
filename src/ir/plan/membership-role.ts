// The membership aggregate and what `currentUser.role` reads from it.
//
// A system with a `tenantMembership` aggregate (`src/macros/stdlib/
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
// This module decides WHICH aggregate that is and which of its fields carry the
// lookup; each backend only renders the lookup.

import {
  membershipFeedHandlerName,
  PRINCIPAL_ROLE,
  TENANT_MEMBERSHIP_CAPABILITY,
} from "../../util/principal.js";
import type { AggregateIR, BoundedContextIR, RepositoryIR, SystemIR } from "../types/loom-ir.js";
import { tenantContextPlan } from "../util/current-tenant.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../util/tenant-stance.js";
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
}

/** The membership aggregate of `sys`, or `undefined` when it declares none.
 *  The first one in declaration order when there are several. */
export function membershipRole(sys: SystemIR): MembershipRolePlan | undefined {
  for (const sd of sys.subdomains) {
    for (const context of sd.contexts) {
      for (const aggregate of context.aggregates) {
        if (!aggregate.capabilities?.includes(TENANT_MEMBERSHIP_CAPABILITY)) continue;
        return {
          aggregate,
          context,
          repository: (context.repositories ?? []).find((r) => r.aggregateName === aggregate.name),
          userField: "user",
          roleField: PRINCIPAL_ROLE,
          statusField: "status",
          activeValue: "active",
          tenantField: TENANT_OWNED_TENANT_ID_FIELD,
        };
      }
    }
  }
  return undefined;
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
): MembershipRolePlan | undefined {
  const plan = membershipRole(sys);
  if (!plan || !hostedContextNames.includes(plan.context.name)) return undefined;
  return tenantContextPlan(sys, hostedContextNames).registry ? plan : undefined;
}

/** The `METHOD /path` (OpenAPI spelling) of the routes that admit a caller with
 *  no membership, reading `currentUser.role` as absent instead of 403: the
 *  tenancy registry's create route (a tenant is founded, and its founder has no
 *  membership in it yet), the caller's own memberships feed, and the session
 *  probe `GET /api/auth/me`. */
export function membershipRoleExemptRoutes(surface: EntrySurface, sys: SystemIR): string[] {
  const plan = membershipRole(sys);
  if (!plan) return [];
  const registry = sys.tenancy?.registryName;
  const feed = membershipFeedHandlerName(plan.aggregate.name);
  const out: string[] = [];
  for (const e of surface.entries) {
    if (e.trigger.via !== "http") continue;
    const founds = registry !== undefined && e.kind === "create" && e.owner.aggregate === registry;
    const isFeed = e.owner.context === plan.context.name && e.owner.handler === feed;
    if (!founds && !isFeed && e.kind !== "authMe") continue;
    out.push(`${e.trigger.method.toUpperCase()} ${e.trigger.path}`);
  }
  return out;
}
