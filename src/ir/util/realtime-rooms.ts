// Policy-derived realtime routing (channels.md — "Realtime topology": rooms +
// policy-derived routing v1).  Pure over the IR: derives, per bounded context,
// whether its realtime SSE wire scopes delivery by tenant, which carried events
// are tenant-scoped, the id-reference fields kept when a tenant-scoped event
// must degrade to a refetch ticket, and the PRINCIPAL claim member the room key
// is read from.
//
// The single room key v1 derives is the TENANT — the equality part of the
// `tenantOwned` read policy (`this.tenantId == currentUser.<claim>`), the
// canonical multi-tenancy scoping column.  Row column and principal claim are
// DIFFERENT names: the capability owns `tenantId` on the row, while the
// principal side is whatever `tenancy by user.<claim>` bound, so the plan
// carries the claim and each backend cases it for its own principal type.
//
// Which events go to a room is the event-tenant fact (`eventOrg`, `tenant-stance.ts`):
// an event that carries a tenant is delivered to the emitter's tenant room — or
// degraded to the id-only refetch ticket when the tenant key is not derivable —
// and a tenant-less (`crossTenant`) event is broadcast.  A context none of whose
// carried events has a tenant keeps broadcast-to-all.

import { factsFor } from "../../platform/metadata.js";
import type { BoundedContextIR, EventIR, SystemIR } from "../types/loom-ir.js";
import { realtimeEventTypes } from "./channels.js";
import { eventOrg, tenancyPrincipalClaim } from "./tenant-stance.js";

/** The `<Agg> id` reference fields on an event (the id-typed fields).  These
 *  survive when a tenant-scoped event degrades to a refetch ticket. */
function idRefFields(ev: EventIR): { field: string; target: string }[] {
  const out: { field: string; target: string }[] = [];
  for (const f of ev.fields) {
    if (f.type.kind === "id") out.push({ field: f.name, target: f.type.targetName });
  }
  return out;
}

export interface RealtimeRoomPlan {
  /** The context scopes realtime delivery by tenant — true iff some event
   *  that reaches the broadcast wire carries a tenant.  False ⇒ broadcast to
   *  all. */
  readonly tenantScoped: boolean;
  /** Broadcast-carried event types delivered only to the emitter's tenant room
   *  — the carried events that carry a tenant. */
  readonly tenantEventTypes: ReadonlySet<string>;
  /** Per-tenant-event id-reference field names, kept when a tenant-scoped
   *  event is dispatched with no ambient request and degrades to a ticket.
   *  Empty for an event that carries no id reference — the ticket is then its
   *  `type` alone, which is the point: no scalar payload crosses tenants. */
  readonly eventIdFields: ReadonlyMap<string, readonly string[]>;
  /** The principal member holding the tenant room key — the system's
   *  `tenancy by user.<claim>`.  Each backend cases it for its own principal
   *  type (`OrgId` / `orgId` / `org_id`); NONE may spell `tenantId`, which is
   *  the ROW column, not the claim. */
  readonly tenantClaimField: string;
}

/** Derive the realtime room plan for a bounded context (pure).  A context with
 *  no tenant-owned aggregate — or none whose events reach the broadcast wire —
 *  is `tenantScoped: false`, so the emitter keeps its v1 broadcast output.
 *  `sys` supplies the tenancy declaration; it is required (never optional) so a
 *  caller that has no system in hand states that fact rather than silently
 *  inheriting the `tenantId` default. */
export function realtimeRoomPlan(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "tenancy"> | undefined,
): RealtimeRoomPlan {
  const carried = realtimeEventTypes(ctx);
  const tenantEventTypes = new Set<string>();
  const eventIdFields = new Map<string, readonly string[]>();
  const byName = new Map(ctx.events.map((e) => [e.name, e]));
  for (const type of carried) {
    const ev = byName.get(type);
    if (!ev || eventOrg(sys, ev) === "none") continue;
    tenantEventTypes.add(type);
    eventIdFields.set(
      type,
      idRefFields(ev).map((r) => r.field),
    );
  }
  return {
    tenantScoped: tenantEventTypes.size > 0,
    tenantEventTypes,
    eventIdFields,
    tenantClaimField: tenancyPrincipalClaim(sys),
  };
}

// ---------------------------------------------------------------------------
// Stream authentication — the cross-backend contract (M-T4.12(a), the 08-24
// generator review §F4).
//
// §A4 (elixir's `:sse` pipeline had no Auth plug) and §A9 (.NET durable events
// stopped reaching the SSE wire) were both "one backend re-decided a
// cross-backend rule on its own".  This module is the shared realtime plan, so
// the rule is STATED here once rather than re-derived by six frontend emitters
// and five backend plugs:
//
//   RULE 1 — a realtime stream inherits its deployable's auth mode.  The SSE
//   route is an ordinary authenticated route: it is NOT on any backend's bypass
//   list, and a stream opened without credentials is answered 401 exactly like
//   a domain read.
//
//   RULE 2 — the stream carries the SAME credential as an ordinary API call
//   from the same frontend, and no other.  That credential is the HttpOnly
//   `session` cookie the `/auth/callback` handshake issues (auth.md "Session
//   depth": all access/refresh tokens ride HttpOnly cookies, the SPA never sees
//   the raw token), sent cross-origin by `withCredentials: true` — the
//   `EventSource` twin of the api client's `credentials: "include"`.
//
// Why the cookie and not a query-param token: `EventSource` cannot set an
// `Authorization` header by construction, so the two honest candidates were the
// cookie and a short-lived token in the query string.  The token loses on three
// counts — the SPA cannot read the HttpOnly session, so a NEW mint endpoint and
// a NEW token type would have to be emitted on all five backends; a URL-borne
// credential lands in access logs, proxy logs and `Referer`; and four of the
// five backends already accept the `session` cookie as an alternative to
// `Authorization: Bearer` (.NET, Java, Python, Phoenix — node was the outlier
// and is brought into line here), while every backend already emits
// `Access-Control-Allow-Credentials: true` for its frontend origin.  The cookie
// costs one constructor argument on the client and one cookie read on the
// server.
//
// Gate: `withCredentials` is emitted iff the frontend deployable is `auth: ui`
// against an `auth: required` target with a declared `user { }` — the SAME
// predicate that gates the api client's `credentials: "include"`, so "the same
// credential path" is literal.  An `auth: none` deployable emits the v1 bare
// `new EventSource(url)`, byte-identical.
// ---------------------------------------------------------------------------

/** The credential a generated frontend puts on its realtime SSE stream. */
export type RealtimeStreamCredential =
  /** The HttpOnly `session` cookie — `withCredentials: true` on the client,
   *  a cookie read on the backend's auth plug. */
  | "session-cookie"
  /** Flutter: the HttpOnly `session` cookie on the WEB build, an
   *  `Authorization: Bearer` from the app's own OIDC client on NATIVE — one
   *  credential per surface, selected by conditional import
   *  (**D-FLUTTER-BEARER**, a RULE 2 amendment).  An HttpOnly cookie cannot
   *  exist on Android/iOS, and RULE 2's own reasoning ("the SPA never sees the
   *  raw token") does not hold for a native app whose OIDC client necessarily
   *  holds one.  Still ONE predicate: a caller asks this function and gets the
   *  right answer for its platform rather than re-deriving a second gate. */
  | "cookie-web-bearer-native"
  /** No credential — an `auth: none` deployable (v1 bare `EventSource`). */
  | "none";

/** Decide the stream credential for one frontend deployable (pure).  Mirrors
 *  the api client's `credentials: "include"` gate exactly (RULE 2): the
 *  frontend opted into `auth: ui`, its target backend enforces `auth:
 *  required`, and the system declares the `user { }` claim shape the session
 *  projects to.  Every frontend emitter calls THIS rather than re-deriving the
 *  predicate, so a sixth frontend cannot quietly ship an uncredentialed
 *  stream. */
export function realtimeStreamCredential(
  /** The frontend deployable emitting the subscription.  Its platform's
   *  `realtimeCredential` fact selects the CREDENTIAL SHAPE once the gate says
   *  there is one: a native build has no HttpOnly cookie jar
   *  (D-FLUTTER-BEARER), a browser-only frontend sends the cookie. */
  deployable: { readonly auth?: { readonly ui: boolean }; readonly platform?: string } | undefined,
  /** Its `targets:` backend deployable, when it resolves. */
  target: { readonly auth?: { readonly required: boolean } } | undefined,
  /** The system's declared principal shape, when it has one. */
  user: unknown,
): RealtimeStreamCredential {
  if (!(deployable?.auth?.ui && target?.auth?.required && user)) return "none";
  return factsFor(deployable.platform)?.realtimeCredential ?? "session-cookie";
}
