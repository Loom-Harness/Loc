// Auto-generated.
// Who a body runs for.  Every function takes the caller it is about; none reads
// an ambient one.  `inTenant` and `asPrincipal` are the two `with` blocks.
import type { Context } from "hono";
import { randomUUID } from "node:crypto";
import { ForbiddenError } from "../../kernel/errors";
import { requestContext, requestContextStore, requestLog } from "../obs/als";
import { baseLogger } from "../obs/log";
import {
  anonymousScope,
  type Caller,
  type PrincipalScope,
  principalScope,
  type ReactionScope,
  reactionScope,
} from "../store";
import type { Raised, Work } from "../work";
import { type EventOrigin, SERVICE_PRINCIPALS, systemPrincipalFor } from "./middleware";
import { principalCopy } from "./principal-copy";
import type { User, UserClaims } from "./user-types";

/** A caller whose tenant-owned rows a store may read or write. */
export type SignedIn = PrincipalScope<User> | ReactionScope<User>;
export type Anyone = Caller<User>;

const tenantOf = (user: User): string | null =>
  user.operatingTenant === "" ? null : user.operatingTenant;

/** The caller of a request: the signed-in user, or nobody. */
export function requestCaller(c: Context): Anyone {
  const user = (c as unknown as { get(k: "currentUser"): User | undefined }).get("currentUser");
  return user === undefined ? anonymousScope() : principalScope(user, tenantOf(user));
}

/** The work the request middleware opened, on a route that needs a sign-in. */
export function requestWork(c: Context): Work<SignedIn> {
  const work = (c as unknown as { get(k: "work"): Work<Anyone> | undefined }).get("work");
  if (work === undefined) throw new Error("no work is open for this route");
  if (work.caller.kind === "anonymous") throw new Error("this route is reached signed in only");
  return work as Work<SignedIn>;
}

/** The caller of a reaction to an event from `origin`: the system, in the tenant
 *  the event was raised in.  No origin (a timer's tick) means no tenant. */
export function reactionTo(origin: EventOrigin | null, why: string): ReactionScope<User> {
  return reactionScope(systemPrincipalFor(origin), origin?.tenant ?? null, why);
}

/** The user a write is recorded under: whoever caused it when the system writes. */
export function actorOf({ user }: SignedIn): string | null {
  return user.isSystem ? (user.causedBy ?? null) : (user.id ?? null);
}

/** The origin of what `caller` raises. */
export function originOf(caller: SignedIn): EventOrigin {
  const { user } = caller;
  const copy = principalCopy(user as unknown as Record<string, unknown>);
  return {
    tenant: caller.tenant,
    causedBy: actorOf(caller),
    actor: copy,
    cause: user.isSystem ? (user.causeCopy ?? null) : copy,
    ...(user.isSystem && user.sentFrom != null ? { sentFrom: user.sentFrom } : {}),
  };
}

/** `events`, raised by `caller` on a row of `rowTenant` (its own tenant when the
 *  row names none).  Between two tenants an event carries only the system and
 *  the sending tenant. */
export function raisedBy<E extends { readonly type: string }>(
  caller: SignedIn,
  events: readonly E[],
  rowTenant?: string | null,
): Raised[] {
  const origin = originOf(caller);
  const into = rowTenant || caller.tenant;
  const from = caller.enteredFrom ?? (into === caller.tenant ? null : caller.tenant);
  const raisedIn: EventOrigin =
    into === null || from === null || from === into
      ? { ...origin, tenant: into }
      : { tenant: into, causedBy: null, actor: null, cause: null, sentFrom: from };
  return events.map((event) => ({ event, origin: raisedIn }));
}

/** `with currentTenant = org { … }`: the same caller, working in `org`. */
export function inTenant<T>(
  work: Work<SignedIn>,
  org: unknown,
  entry: { site: string },
  body: (work: Work<SignedIn>) => Promise<T>,
): Promise<T> {
  const { caller } = work;
  const target = String(org);
  const causedBy = actorOf(caller);
  requestLog().info(
    { event: "tenant-override", provider: "currentTenant", value: target, site: entry.site, fromOrgless: caller.tenant === null, causedBy },
    "tenant override",
  );
  const { user } = caller;
  const enteredFrom = caller.tenant;
  if (user.isSystem) {
    const next = systemPrincipalFor({ tenant: target, causedBy, cause: user.causeCopy ?? null });
    return body(work.as(reactionScope(next, target, entry.site, enteredFrom)));
  }
  const next: User = { ...user, tenantId: target as UserClaims["tenantId"], operatingTenant: target };
  return body(work.as(principalScope(next, target, enteredFrom)));
}

/** `with currentUser = Janitor | cause { … }`: another principal, same tenant. */
export function asPrincipal<T>(
  work: Work<SignedIn>,
  principal: { service: string } | "cause",
  entry: { site: string },
  body: (work: Work<SignedIn>) => Promise<T>,
): Promise<T> {
  const origin = originOf(work.caller);
  const found =
    principal === "cause"
      ? { id: origin.causedBy, role: null }
      : (Object.entries(SERVICE_PRINCIPALS)
          .filter(([, p]) => p.name === principal.service)
          .map(([id, p]) => ({ id, role: p.role }))[0] ?? { id: null, role: null });
  const next = { ...systemPrincipalFor(origin), isSystem: false, ...found } as unknown as User;
  requestLog().info(
    { event: "principal-override", principal: principal === "cause" ? "cause" : `service:${principal.service}`, site: entry.site, causedBy: origin.causedBy },
    "principal override",
  );
  return body(work.as(principalScope(next, work.caller.tenant, work.caller.enteredFrom)));
}

/** The stamp of an insert: a tenant-owned row belongs to the caller's tenant. */
export function stampedTenant(caller: SignedIn): string {
  if (caller.tenant === null)
    throw new ForbiddenError(
      "Forbidden: this caller has no operating organization, which this system stamps into tenantId on every write.",
    );
  return caller.tenant;
}

/** A log frame for work no request started; the ambient frame carries ids and the
 *  logger, never a caller. */
export function logFrame<T>(actorId: string | null, body: () => Promise<T>): Promise<T> {
  const frame = requestContext() ?? {
    correlationId: randomUUID(),
    locale: "en",
    startedAt: Date.now(),
    scopeId: randomUUID(),
    parentId: null,
    traceId: "",
    spanId: "",
    log: baseLogger,
  };
  return requestContextStore.run({ ...frame, actorId }, body);
}
