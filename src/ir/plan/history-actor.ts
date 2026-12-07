// Who acted, as a tenant's history shows them.
//
// An audited row's history (`GET /<aggregates>/{id}/history`) names each
// entry's actor.  The audit row keeps only the copy of the principal
// (`principalCopy`), never a name: the name is looked up
// when the history is READ, from the membership rows of the tenant that owns
// the viewed row, and never written back.  A system with no membership
// aggregate has no such lookup and its history keeps the copy as stored.
//
// Each actor of an entry resolves to one of three kinds, tried in this order:
//
//   pseudonym  the actor's home top-level org is not the viewed tenant's top
//              org (a support engineer who switched in from another tree), and
//              either holds no membership in the viewed tenant or entered by a
//              crossTenant rule (an access record that UTC day).  A member from
//              another tree who entered by their membership is a `member`.
//              Their name, email and raw id never reach the tenant: the entry
//              carries an opaque per-tenant id, their role in the viewed
//              tenant when they hold a membership there (else null) and the
//              reason on their access record for that UTC day (else null).
//   member     the actor holds a membership in the viewed tenant, active or
//              left (an erased one is blanked and counts as none).  The entry
//              shows its `name`, masked exactly as the membership's own read
//              masks it for this caller.
//   unknown    anything else: the stored copy, with `name` null.
//
// The pseudonym id is the first `HISTORY_PSEUDONYM.hexChars` hex digits of
// HMAC-SHA256 over `<viewed tenant> NUL <user id>`, keyed by the server secret
// named by `HISTORY_PSEUDONYM.keyEnv`, prefixed `HISTORY_PSEUDONYM.prefix`: the
// same user is the same id for one tenant and a different one for another, and
// the id says nothing about the user without the key.
//
// The viewed tenant is the tenant that owns the viewed row (`auditRowTenant`);
// an audited aggregate outside tenancy has none and keeps the stored copy.
//
// This module decides WHICH surfaces resolve actors and against which
// aggregates; each backend only renders the lookup.

import type { AggregateIR, BoundedContextIR, DeployableIR, SystemIR } from "../types/loom-ir.js";
import { registryContextName } from "../util/org-context.js";
import { type AccessRecordPlan, accessRecord } from "./access-record.js";
import { auditRowTenant } from "./audit-snapshot.js";
import { type MembershipRolePlan, membershipRole } from "./membership-role.js";
import type { ScopeTenant } from "./tenant-scope.js";

/** The `kind` each resolved actor carries on the wire. */
export const HISTORY_ACTOR_KINDS = {
  member: "member",
  pseudonym: "pseudonym",
  unknown: "unknown",
} as const;

/** How the pseudonym id is spelled (see the header). */
export const HISTORY_PSEUDONYM = {
  prefix: "actor_",
  hexChars: 24,
  keyEnv: "HISTORY_PSEUDONYM_KEY",
} as const;

/** The membership statuses whose rows name an actor: the live one and the one
 *  a member leaves with.  An erased row has its name blanked. */
export const HISTORY_ACTOR_MEMBER_STATUSES = ["active", "left"] as const;

/** What a system's history actors resolve against. */
export interface HistoryActorPlan {
  readonly membership: MembershipRolePlan;
  /** The access-record aggregate the pseudonym's reason is read from. */
  readonly accessRecord: AccessRecordPlan | undefined;
  /** The context hosting the tenancy registry, whose `parent` links decide
   *  which orgs share a top-level org; absent for flat tenancy, where two orgs
   *  share a top org only when they are the same org. */
  readonly registryContext: string | undefined;
}

/** The history-actor plan of `sys`, or `undefined` when it declares no
 *  membership aggregate. */
export function historyActor(sys: SystemIR): HistoryActorPlan | undefined {
  const membership = membershipRole(sys);
  if (!membership) return undefined;
  return {
    membership,
    accessRecord: accessRecord(sys),
    registryContext: sys.tenancy ? registryContextName(sys) : undefined,
  };
}

/** What one deployable can resolve, from the contexts it hosts: the lookup
 *  reads the membership rows, the registry and the access records over the
 *  deployable's own database, so each arm needs its context hosted.
 *  `undefined` when the membership's context is not hosted. */
export interface HistoryActorHosts {
  readonly membership: MembershipRolePlan;
  /** The registry's ancestor walk is available. */
  readonly walksRegistry: boolean;
  /** The access record's reasons are available. */
  readonly accessRecord: AccessRecordPlan | undefined;
}

export function historyActorHosts(
  plan: HistoryActorPlan,
  hostedContextNames: readonly string[],
): HistoryActorHosts | undefined {
  if (!hostedContextNames.includes(plan.membership.context.name)) return undefined;
  const ar = plan.accessRecord;
  return {
    membership: plan.membership,
    walksRegistry:
      plan.registryContext !== undefined && hostedContextNames.includes(plan.registryContext),
    accessRecord: ar && hostedContextNames.includes(ar.context.name) ? ar : undefined,
  };
}

/** What `dep` resolves history actors against, or `undefined` when the system
 *  has no membership, `dep` does not host its context, or `dep` authenticates
 *  no caller (a history actor is read against the caller's own principal). */
export function historyActorsOn(
  sys: SystemIR,
  dep: Pick<DeployableIR, "contextNames" | "auth">,
): HistoryActorHosts | undefined {
  const plan = historyActor(sys);
  if (!plan || !dep.auth?.required || !sys.user) return undefined;
  return historyActorHosts(plan, dep.contextNames);
}

/** Where the viewed tenant of `agg`'s history comes from, or `undefined` when
 *  the aggregate resolves no actors (it is outside tenancy). */
export function historyActorTenant(agg: AggregateIR): ScopeTenant | undefined {
  return auditRowTenant(agg);
}

/** Does the history read of `agg` in `ctx` resolve its actors? */
export function resolvesHistoryActors(
  plan: Pick<HistoryActorPlan, "membership"> | undefined,
  ctx: BoundedContextIR,
  agg: AggregateIR,
): boolean {
  if (!plan) return false;
  const repo = (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name);
  return repo?.historyFind !== undefined && historyActorTenant(agg) !== undefined;
}
