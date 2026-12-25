// Who acted, as a tenant's history shows them.
//
// An audited row's history (`GET /<aggregates>/{id}/history`) names each
// entry's actor.  The audit row keeps only the copy of the principal
// (`principalCopy`), never a name: the name is looked up
// when the history is READ, from the membership rows of the tenant that owns
// the viewed row, and never written back.  Where no membership can be looked up
// (the system binds none, or the deployable does not host it) only the
// pseudonym arm applies: another tenant's actor is hidden all the same, and
// every other entry keeps the copy as stored.
//
// Each actor of an entry resolves to one of four kinds, tried in this order:
//
//   service    the actor is a declared service principal (`user Janitor
//              { role: janitor }`): it holds no membership row, so the entry
//              names it `service:<Name>` with its declared role.
//   member     the actor holds a membership in the viewed tenant, active or
//              left (an erased one is blanked and counts as none), whatever
//              their home tenant.  The entry shows its `name`, masked exactly as
//              the membership's own read masks it for this caller.
//   pseudonym  no membership, and the actor's home tenant is not the viewed
//              tenant (a support engineer admitted by a
//              crossTenant rule).  Their name, email and raw id never reach
//              the tenant: the entry carries an opaque per-tenant id, a null
//              role and the reason on their access record for that UTC day
//              (else null).
//   unknown    anything else: the stored copy, with `name` null.
//
// The pseudonym id is the first `HISTORY_PSEUDONYM.hexChars` hex digits of
// HMAC-SHA256 over `<viewed tenant> NUL <user id>`, keyed by the server secret
// named by `HISTORY_PSEUDONYM.keyEnv`, prefixed `HISTORY_PSEUDONYM.prefix`: the
// same user is the same id for one tenant and a different one for another, and
// the id says nothing about the user without the key.  While the key is unset
// the id is null: the actor is hidden outright and the read still answers.
//
// The viewed tenant is the tenant that owns the viewed row (`auditRowTenant`);
// an audited aggregate outside tenancy has none and keeps the stored copy.
//
// This module decides WHICH surfaces resolve actors and against which
// aggregates; each backend only renders the lookup.

import type {
  AggregateIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  SystemIR,
} from "../types/loom-ir.js";
import { fieldMask } from "../util/mask-of.js";
import { type AccessRecordPlan, accessRecord } from "./access-record.js";
import { auditRowTenant } from "./audit-snapshot.js";
import { type MembershipRolePlan, membershipRole } from "./membership-role.js";
import { type ServicePrincipalPlan, servicePrincipals } from "./service-principals.js";
import type { ScopeTenant } from "./tenant-scope.js";

/** The `kind` each resolved actor carries on the wire. */
export const HISTORY_ACTOR_KINDS = {
  service: "service",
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
  /** Undefined in a tenancy that binds no membership. */
  readonly membership: MembershipRolePlan | undefined;
  /** The access-record aggregate the pseudonym's reason is read from. */
  readonly accessRecord: AccessRecordPlan | undefined;
  /** The declared service principals, matched on the stored copy's id. */
  readonly services: readonly ServicePrincipalPlan[];
}

/** The history-actor plan of `sys`, or `undefined` when it declares no
 *  tenancy: there is no other tenant's actor to hide. */
export function historyActor(sys: SystemIR): HistoryActorPlan | undefined {
  if (!sys.tenancy) return undefined;
  return {
    membership: membershipRole(sys),
    accessRecord: accessRecord(sys),
    services: servicePrincipals(sys),
  };
}

/** What one deployable can resolve, from the contexts it hosts: the lookup
 *  reads the membership rows and the access records over the
 *  deployable's own database, so each arm needs its context hosted.  The
 *  pseudonym arm reads neither: it always applies. */
export interface HistoryActorHosts {
  /** The members can be named. */
  readonly membership: MembershipRolePlan | undefined;
  /** The access record's reasons are available. */
  readonly accessRecord: AccessRecordPlan | undefined;
  readonly services: readonly ServicePrincipalPlan[];
}

export function historyActorHosts(
  plan: HistoryActorPlan,
  hostedContextNames: readonly string[],
): HistoryActorHosts {
  const hosted = <P extends { readonly context: { readonly name: string } }>(
    p: P | undefined,
  ): P | undefined => (p && hostedContextNames.includes(p.context.name) ? p : undefined);
  return {
    accessRecord: hosted(plan.accessRecord),
    membership: hosted(plan.membership),
    services: plan.services,
  };
}

/** What `dep` resolves history actors against, or `undefined` when the system
 *  has no tenancy or `dep` authenticates no caller (it stores no actor). */
export function historyActorsOn(
  sys: SystemIR,
  dep: Pick<DeployableIR, "contextNames" | "auth">,
): HistoryActorHosts | undefined {
  const plan = historyActor(sys);
  if (!plan || !dep.auth?.required || !sys.user) return undefined;
  return historyActorHosts(plan, dep.contextNames);
}

/** The predicate deciding whether a member's name is shown to the caller, over
 *  `currentUser`: the membership's own mask on it.  Undefined when every reader
 *  of a history may see the names, or none is looked up. */
export function memberNameSeenWhen(hosts: HistoryActorHosts): ExprIR | undefined {
  const name = hosts.membership?.aggregate.fields.find((f) => f.name === "name");
  return name && fieldMask(name);
}

/** Where the viewed tenant of `agg`'s history comes from, or `undefined` when
 *  the aggregate resolves no actors (it is outside tenancy). */
export function historyActorTenant(agg: AggregateIR): ScopeTenant | undefined {
  return auditRowTenant(agg);
}

/** Does the history read of `agg` in `ctx` resolve its actors? */
export function resolvesHistoryActors(
  plan: HistoryActorPlan | HistoryActorHosts | undefined,
  ctx: BoundedContextIR,
  agg: AggregateIR,
): boolean {
  if (!plan) return false;
  const repo = (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name);
  return repo?.historyFind !== undefined && historyActorTenant(agg) !== undefined;
}
