// `platform/auth/callers.ts`: who a body runs for, as a value.  Every function
// takes the caller it is about, or the `work` that carries it; none reads an
// ambient one.
//
//   requestCaller(c)                       the caller of a request
//   reactionTo(origin, why)                the caller of a reaction to an event
//   inTenant(work, org, …, body)           `with currentTenant = org { … }`
//   asPrincipal(work, …, body)             `with currentUser = Janitor | cause { … }`
//   systemFor(caller, why)                 the system, for a row a store creates of its
//                                          own accord because of what the caller did
//   raisedBy(caller, events, rowTenant)    the origin each event carries
//
// What a frame has to look up before it opens (the caller's role in the tenant,
// whether it is closed, whether it is a partner) is read through the `work` it
// opens on, so it sees the body's own transaction and is asked as the new caller.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { authModule, NODE_MODULES, obsModule } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import type { SystemSlots } from "../../../ir/plan/principal-copy.js";
import { wireStatus } from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";

const middleware = (name: string): string => ref(tsNamed(authModule("middleware"), name));
const copies = (name: string): string => ref(tsNamed(authModule("principal-copy"), name));

/** What this module takes from the middleware and from the principal copy. */
const N = {
  EventOrigin: refType(tsNamed(authModule("middleware"), "EventOrigin")),
  SERVICE_PRINCIPALS: middleware("SERVICE_PRINCIPALS"),
  systemPrincipalFor: middleware("systemPrincipalFor"),
  withRole: middleware("withRole"),
  withRoleGrants: middleware("withRoleGrants"),
  enteringCause: copies("enteringCause"),
  workedIn: copies("workedIn"),
  homeTenantOf: copies("homeTenantOf"),
  keepHomeTenant: copies("keepHomeTenant"),
  principalCopy: copies("principalCopy"),
} as const;

/** The module of an app without a sign-in: everything runs for nobody, in no tenant. */
export function renderAnonymousCallers(): string {
  return `${lines(
    "// Auto-generated.",
    "// Who a body runs for: nobody signs in to this app.",
    `import type { AnswerContext } from "${NODE_MODULES.wire}";`,
    `import { type AnonymousScope, anonymousScope } from "${NODE_MODULES.store}";`,
    `import type { Raised, Work } from "${NODE_MODULES.work}";`,
    "",
    "export type Anyone = AnonymousScope;",
    "/** Who a store is opened for. */",
    "export type StoreCaller = AnonymousScope;",
    "",
    "/** The caller of a request: nobody. */",
    "export function requestCaller(_c: AnswerContext): Anyone {",
    "  return anonymousScope();",
    "}",
    "",
    ...renderRequestWork("AnonymousScope", "/** The work the app opened for this request. */"),
    "",
    "/** The caller of a reaction, and of the first-boot seed: nobody. */",
    "export const reactionTo = (_origin: null, _why: string): AnonymousScope => anonymousScope();",
    "",
    "/** Who a store creates a row of its own accord as: nobody. */",
    "export const systemFor = (_caller: Anyone, _why: string): AnonymousScope => anonymousScope();",
    "",
    "/** `events`, raised for nobody.  The third argument is the row's tenant in an app that",
    " *  has them. */",
    "export function raisedBy<E extends { readonly type: string }>(",
    "  _caller: Anyone,",
    "  events: readonly E[],",
    "  _rowTenant?: undefined,",
    '  on?: Raised["on"],',
    "): Raised[] {",
    "  return events.map((event) => ({ event, origin: null, ...(on ? { on } : {}) }));",
    "}",
    "",
    "/** Nobody: a row is stamped with the system's id. */",
    "export interface StampedBy {",
    "  readonly currentUser: null;",
    "  readonly actorId: null;",
    "}",
    "",
    "export function stampedBy(_caller: unknown): StampedBy {",
    "  return { currentUser: null, actorId: null };",
    "}",
  )}\n`;
}

/** `holdWork`, by which the app hands a request's work to its route, and `requestWork`,
 *  by which the route takes it. */
function renderRequestWork(caller: string, ...doc: string[]): string[] {
  return [
    "/** Hands `work` to the route of `c`. */",
    "export function holdWork(c: AnswerContext, work: Work<Anyone>): void {",
    '  (c as unknown as { set(key: "work", value: Work<Anyone>): void }).set("work", work);',
    "}",
    "",
    ...doc,
    `export function requestWork(c: AnswerContext): Work<${caller}> {`,
    `  const work = (c as unknown as { get(key: "work"): Work<${caller}> | undefined }).get("work");`,
    '  if (work === undefined) throw new Error("no work is open for this route");',
    "  return work;",
    "}",
  ];
}

/** What the model decides about the module. */
export interface CallersPlan {
  /** The tenant a principal `user` works in, as an expression over `user`. */
  readonly tenantOf: string;
  /** The members of a principal that name its tenant. */
  readonly tenantMembers: readonly { readonly name: string; readonly cast: string }[];
  /** The principal's id member; null on a model without one. */
  readonly idField: string | null;
  /** `role` is the caller's membership role in the tenant in use. */
  readonly membership: boolean;
  /** This deployable keeps the memberships, so it can look that role up.  On one that
   *  does not, nobody holds a role in a tenant a block enters. */
  readonly looksUpRole: boolean;
  /** The role's catalogue grants join (or replace) the principal's permissions. */
  readonly grants: "membership" | "token-role" | undefined;
  /** This deployable hosts a registry whose tenants can be closed. */
  readonly closable: boolean;
  /** This deployable asks its registry whether a tenant may be entered
   *  (`hostedAskedRegistry`): a tenant can be closed, or a hosted body enters one or raises
   *  an event in one. */
  readonly asksRegistry: boolean;
  /** An event may be raised in another tenant, for a partner. */
  readonly crossTenant: boolean;
  /** This deployable keeps the partner rows.  One that does not has none to find. */
  readonly keepsPartners: boolean;
  /** A body runs as another principal, or the system declares one. */
  readonly principals: boolean;
  /** The caller's copy names their home tenant, so a frame that works in another
   *  one keeps it (`copiesHomeTenant`). */
  readonly keepsHome: boolean;
  /** The system has tenants, so a system caller that enters one keeps its cause only
   *  when they worked there (`enteringCause`). */
  readonly entersTenants: boolean;
  /** This deployable hosts the registry whose read rules admit a caller. */
  readonly registry: boolean;
  /** The principal's own names for the system principal's members. */
  readonly slots: SystemSlots;
  /** A rule may refuse with `params` inside a block of another tenant or of a service principal. */
  readonly refusesInBlocks: boolean;
  /** The members the registry's read rules may ask a cause for, beyond its id
   *  and home tenant. */
  readonly causeMembers: readonly ("role" | "permissions")[];
}

/** The database each store a lookup asks is on, in an app with several. */
export interface LookupDatabases {
  readonly registry?: string | undefined;
  readonly memberships?: string | undefined;
  readonly partners?: string | undefined;
}

/** One lookup the module makes, in the terms of the store that answers it. */
interface Lookup {
  readonly when: boolean;
  readonly doc: string;
  readonly signature: string;
  /** The member that answers it.  It reads on the `work` it is given, so it sees what
   *  the body wrote and takes no second connection. */
  readonly answer: (on: LookupDatabases) => string;
}

const store = (module: string, name: string): string => ref(tsNamed(module, name));

/** Runs `read`, over `db`, on `work`, or on the part of it that is on `database`. */
const reading = (database: string | undefined, read: string): string =>
  `work${database === undefined ? "" : `.on(${JSON.stringify(database)})`}.run((db) => ${read})`;

const lookups = (plan: CallersPlan): Lookup[] =>
  [
    {
      when: plan.looksUpRole,
      doc: "The role of `user`'s active membership in the tenant `work` is in, or null.",
      signature: "roleIn(work: Work<SignedIn>, user: string): Promise<string | null>;",
      answer: (on: LookupDatabases) =>
        `roleIn: async (work, user) => work.caller.tenant === null ? null : ${reading(on.memberships, `${store(NODE_MODULES.membershipStore, "activeRole")}(db, work.caller, user, work.caller.tenant!)`)}`,
    },
    {
      when: plan.asksRegistry,
      doc: "Where `org` stands in the registry: its row is there, soft-deleted, or missing.",
      signature:
        'stateOf(work: Work<Anyone>, org: string): Promise<"open" | "closed" | "unknown">;',
      answer: (on: LookupDatabases) =>
        `stateOf: (work, org) => ${reading(on.registry, `${T.openOrgs}(db, ${T.systemScope}("may the tenant be entered")).stateOf(org)`)}`,
    },
    {
      when: plan.crossTenant,
      doc: "Does the tenant `work` is in hold a partner row naming `from`?",
      signature: "isPartner(work: Work<SignedIn>, from: string): Promise<boolean>;",
      answer: (on: LookupDatabases) =>
        plan.keepsPartners
          ? `isPartner: (work, from) => ${reading(on.partners, `${store(NODE_MODULES.partnerStore, "isPartner")}(db, work.caller, from)`)}`
          : "isPartner: async () => false",
    },
    {
      when: plan.registry && asksCause(plan),
      doc: "Do the registry's read rules admit the caller of `work` to `org`?",
      signature: "admits(work: Work<SignedIn>, org: string): Promise<boolean>;",
      answer: () => `admits: ${store(NODE_MODULES.orgStore, "orgReadable")}`,
    },
  ].filter((l) => l.when);

/** A cause that holds no role in the tenant is asked for again at the registry's rules. */
const asksCause = (plan: CallersPlan): boolean =>
  plan.principals && plan.grants === "membership" && plan.looksUpRole;

/** `platform/caller-lookups.ts`: the stores that answer the lookups, or null when the app
 *  makes none.  `createApp` binds them, and so does a generated test, which has no app. */
export function renderCallerLookups(plan: CallersPlan, on: LookupDatabases): string | null {
  const asked = lookups(plan);
  if (asked.length === 0) return null;
  return `${lines(
    "// Auto-generated.",
    "// What `platform/auth/callers.ts` reads before a body runs for another caller.",
    "",
    "/** Answer the lookups from the stores. */",
    "export function bindStoredLookups(): void {",
    `  ${store(authModule("callers"), "bindCallerLookups")}({`,
    ...asked.map((l) => `    ${l.answer(on)},`),
    "  });",
    "}",
  )}\n`;
}

export function renderCallers(plan: CallersPlan): string {
  const asked = lookups(plan);
  return `${lines(
    "// Auto-generated.",
    "// Who a body runs for.  Every function takes the caller it is about; none reads an",
    "// ambient one.  `inTenant` and `asPrincipal` are the two `with` blocks.",
    `import type { AnswerContext } from "${NODE_MODULES.wire}";`,
    tsImportSlot(obsModule("als")),
    `import { anonymousScope, type Caller, type PrincipalScope, principalScope, type ReactionScope, reactionScope } from "${NODE_MODULES.store}";`,
    `import type { Raised, Work } from "${NODE_MODULES.work}";`,
    `import type { User } from "${authModule("user-types")}";`,
    "",
    "/** A caller whose tenant-owned rows a store may read or write. */",
    "export type SignedIn = PrincipalScope<User> | ReactionScope<User>;",
    "export type Anyone = Caller<User>;",
    "/** Who a store is opened for. */",
    "export type StoreCaller = SignedIn;",
    ...renderLookups(asked),
    "",
    "const tenantOf = (user: User): string | null =>",
    `  ${plan.tenantOf};`,
    "",
    "/** `user` as a caller, in the tenant they work in. */",
    "export const callerOf = (user: User): PrincipalScope<User> => principalScope(user, tenantOf(user));",
    "",
    "/** The caller of a request: the signed-in user, or nobody. */",
    "export function requestCaller(c: AnswerContext): Anyone {",
    '  const user = (c as unknown as { get(key: "currentUser"): User | undefined }).get("currentUser");',
    "  return user === undefined ? anonymousScope() : callerOf(user);",
    "}",
    "",
    ...renderRequestWork(
      "SignedIn",
      "/** The work the app opened for this request.  Its caller may be nobody, on a route",
      " *  served without a sign-in, although the type says signed in: nobody does not get by",
      " *  on it.  A read whose scope names the user is refused, and so is storing a row that",
      " *  names no tenant. */",
    ),
    "",
    "/** The caller of a reaction to an event from `origin`: the system, in the tenant",
    " *  the event was raised in.  No origin (a timer's tick) and an event shared by",
    " *  every tenant have none, which matches no tenant-owned row. */",
    `export function reactionTo(origin: ${N.EventOrigin} | null, why: string): ReactionScope<User> {`,
    `  return reactionScope(${N.systemPrincipalFor}(origin), origin?.tenant ?? null, why);`,
    "}",
    "",
    "/** The user a write is recorded under: whoever caused it when the system writes. */",
    "export function actorOf(caller: Anyone): string | null {",
    '  if (caller.kind === "anonymous") return null;',
    "  const { user } = caller;",
    plan.idField
      ? `  return user.isSystem ? (user.causedBy ?? null) : String(user.${plan.idField});`
      : "  return user.causedBy ?? null;",
    "}",
    "",
    "/** The user whose request started this.  A `with currentUser` block carries them",
    " *  along, and says so when there is none (a timer); a sign-in has no such slot. */",
    "function causerOf(caller: Anyone): string | null {",
    '  if (caller.kind === "anonymous") return null;',
    "  return caller.user.causedBy === undefined ? actorOf(caller) : caller.user.causedBy;",
    "}",
    "",
    "/** Who `caller` is, the user included: for `cause` and an audit line.  An event",
    " *  carries what `raisedBy` answers instead. */",
    `function identityOf(caller: Anyone): ${N.EventOrigin} | null {`,
    '  if (caller.kind === "anonymous") return null;',
    "  const { user, tenant } = caller;",
    `  const copy = ${N.principalCopy}(user as unknown as Record<string, unknown>);`,
    "  return {",
    "    tenant,",
    "    causedBy: causerOf(caller),",
    "    actor: copy,",
    `    cause: user.causedBy === undefined ? copy : (user.${plan.slots.causeCopy} ?? null),`,
    `    ...(user.isSystem && user.${plan.slots.sentFrom} != null ? { sentFrom: user.${plan.slots.sentFrom} } : {}),`,
    "  };",
    "}",
    "",
    "/** The origin of an event that goes from tenant `from` into `to`: between two",
    " *  tenants only the system and the sending one, so no user crosses.",
    ...(plan.entersTenants
      ? [
          " *  From none, somebody who acts themselves is named; a cause carried along (a",
          " *  shared event's) only in the tenant they worked in. */",
        ]
      : [" *  From none, the user is named. */"]),
    `function delivered(origin: ${N.EventOrigin} | null, from: string | null, to: string): ${N.EventOrigin} {`,
    "  const kept = { ...(origin ?? { causedBy: null }), tenant: to };",
    "  if (from === to) return kept;",
    ...(plan.entersTenants
      ? [
          "  if (from === null) {",
          "    const carried = kept.causedBy !== null && kept.actor !== kept.cause;",
          `    if (!carried || ${N.enteringCause}(kept, from, to).causedBy !== null) return kept;`,
          "    // A service principal is named as itself.",
          "    const { actor } = kept;",
          "    return { tenant: to, causedBy: null, actor: actor?.id === kept.causedBy || actor?.causedBy != null ? null : actor, cause: null };",
          "  }",
        ]
      : ["  if (from === null) return kept;"]),
    "  return { tenant: to, causedBy: null, actor: null, cause: null, sentFrom: from };",
    "}",
    "",
    "/** The origin of what `caller` raises in the tenant it works in. */",
    `export function originOf(caller: Anyone): ${N.EventOrigin} | null {`,
    "  const origin = identityOf(caller);",
    '  if (caller.kind === "anonymous" || origin === null || origin.tenant === null) return origin;',
    "  return delivered(origin, beganIn(caller), origin.tenant);",
    "}",
    "",
    "/** The system, for a row a store creates of its own accord because of what `caller`",
    " *  did.  A gate judges it as it does a reaction. */",
    "export function systemFor(caller: Anyone, why: string): ReactionScope<User> {",
    "  return reactionTo(originOf(caller), why);",
    "}",
    "",
    "/** `events`, raised by `caller` on a row of `rowTenant`, or into it: a second",
    " *  crossing when that is not the tenant the caller works in.  A row not stamped",
    " *  yet names none, and is the caller's own. */",
    "export function raisedBy<E extends { readonly type: string }>(",
    "  caller: Anyone,",
    "  events: readonly E[],",
    "  rowTenant?: unknown,",
    '  on?: Raised["on"],',
    "): Raised[] {",
    "  let origin = originOf(caller);",
    "  const here = origin?.tenant ?? null;",
    '  const into = rowTenant == null || rowTenant === "" ? here : String(rowTenant);',
    "  if (into !== null && into !== here) origin = delivered(origin, here, into);",
    ...(plan.crossTenant
      ? [
          "  return events.map((event) => {",
          "    const own = blockOrigin(caller, event, origin);",
          "    return { event, origin: own, ...crossing(caller, own), ...(on ? { on } : {}) };",
          "  });",
        ]
      : [
          "  return events.map((event) => ({ event, origin, ...crossing(caller, origin), ...(on ? { on } : {}) }));",
        ]),
    "}",
    "",
    "/** The tenant `caller` acts from: where the entry began, before any",
    " *  `with currentTenant` block, or where the cause worked once it acts (`actsFrom`). */",
    "function beganIn(caller: Anyone): string | null {",
    '  if (caller.kind === "anonymous") return null;',
    "  return caller.beganIn !== undefined ? caller.beganIn : caller.tenant;",
    "}",
    "",
    "/** Does an event from `origin` leave the tenant `caller` began in?  The log lines there",
    " *  name the user who began it. */",
    `function crossing(caller: Anyone, origin: ${N.EventOrigin} | null): Pick<Raised, "crosses"> {`,
    "  if (origin === null) return {};",
    "  return origin.tenant === beganIn(caller) ? {} : { crosses: true };",
    "}",
    "",
    "/** `events` every tenant shares: their reactions run in no tenant. */",
    "export function sharedBy<E extends { readonly type: string }>(caller: Anyone, events: readonly E[]): Raised[] {",
    "  const raised = originOf(caller);",
    "  const origin = raised === null ? null : { ...raised, tenant: null };",
    "  return events.map((event) => ({ event, origin, ...crossing(caller, origin) }));",
    "}",
    ...(plan.crossTenant ? renderMayRaise(plan) : []),
    ...renderInTenant(plan),
    ...(plan.principals ? renderAsPrincipal(plan) : []),
    "",
    "/** The user of `caller`.  Nobody has none, whatever its type says while the ambient",
    " *  bridge stands in for an entry. */",
    "export function userOf(caller: SignedIn): User {",
    '  if ((caller as Anyone).kind === "anonymous") throw new Error("currentUser is not available: nobody signed in to this work");',
    "  return caller.user;",
    "}",
    "",
    "/** Who a row is stamped with: the principal its columns read, and the id of the user",
    " *  behind the write, null for the system's own. */",
    "export interface StampedBy {",
    "  readonly currentUser: User | null;",
    "  readonly actorId: string | null;",
    "}",
    "",
    "/** The stamp of a write by `caller`. */",
    "export function stampedBy(caller: Anyone): StampedBy {",
    '  if (caller.kind === "anonymous") return { currentUser: null, actorId: null };',
    "  const { user } = caller;",
    plan.idField
      ? `  const id = user.isSystem ? user.causedBy : user.${plan.idField};`
      : "  const id = user.causedBy;",
    "  return { currentUser: user, actorId: id == null ? null : String(id) };",
    "}",
    "",
    "/** The tenant an insert is stamped with; `refusal` says what the caller lacks. */",
    "export function stampedTenant(caller: SignedIn, refusal: string): string {",
    `  if (caller.tenant == null) throw new ${T.ForbiddenError}(refusal);`,
    "  return caller.tenant;",
    "}",
    ...(plan.entersTenants || plan.principals
      ? [
          "",
          "/** The log frame of a block that works as somebody else: the ids stay.  Never a caller. */",
          "function logFrame<T>(actorId: string | null, body: () => Promise<T>): Promise<T> {",
          `  const frame = ${T.requestContext}();`,
          `  if (frame === undefined) return ${T.runInOwnContext}(actorId, body);`,
          `  return ${ref(tsNamed(obsModule("als"), "requestContextStore"))}.run({ ...frame, actorId }, body);`,
          "}",
        ]
      : []),
  )}\n`;
}

/** The lookups, bound to the stores that answer them. */
function renderLookups(asked: readonly Lookup[]): string[] {
  if (asked.length === 0) return [];
  return [
    "",
    "/** What has to be read before a body runs for another caller, answered by the stores",
    " *  (`platform/caller-lookups.ts`).  Each runs on the `work` it is given: that",
    " *  transaction, that caller. */",
    "export interface CallerLookups {",
    ...asked.flatMap((l) => [`  /** ${l.doc} */`, `  ${l.signature}`]),
    "}",
    "",
    "let bound: CallerLookups | null = null;",
    "export function bindCallerLookups(lookups: CallerLookups): void {",
    "  bound = lookups;",
    "}",
    "/** Unbound, no block opens: nothing is let through unasked. */",
    "function lookups(): CallerLookups {",
    '  if (bound === null) throw new Error("the caller lookups are not bound");',
    "  return bound;",
    "}",
  ];
}

function renderMayRaise(plan: CallersPlan): string[] {
  return [
    "",
    "/** The tenant block an event was raised in: the origin its caller gives it there, or the",
    " *  tenant an operation named, which has no `work`.  A body stores what it raised when it",
    " *  ends, for the caller it began with. */",
    `const blocks = new WeakMap<object, { readonly origin: ${N.EventOrigin} | null } | { readonly into: string }>();`,
    "",
    "/** `event`, raised in the block `work` stands in. */",
    "export function raisedIn<E extends object>(work: Work<Anyone>, event: E): E {",
    "  blocks.set(event, { origin: originOf(work.caller) });",
    "  return event;",
    "}",
    "",
    "/** `event`, raised by an operation inside `with currentTenant = org { … }`. */",
    "export function raisedInto<E extends object>(org: unknown, event: E): E {",
    "  blocks.set(event, { into: String(org) });",
    "  return event;",
    "}",
    "",
    "/** The origin of `event`, which is `origin` when no block raised it. */",
    `function blockOrigin(caller: Anyone, event: object, origin: ${N.EventOrigin} | null): ${N.EventOrigin} | null {`,
    "  const block = blocks.get(event);",
    "  if (block === undefined) return origin;",
    '  if ("origin" in block) return block.origin;',
    "  return delivered(identityOf(caller), beganIn(caller), block.into);",
    "}",
    "",
    "/** May the save of `work` raise `event`?  Asked for one an operation raised in another",
    " *  tenant (`raisedInto`); a block of a body has asked already. */",
    "export async function maySend(work: Work<Anyone>, event: { readonly type: string }): Promise<boolean> {",
    "  const block = blocks.get(event);",
    '  return block === undefined || !("into" in block) || mayRaise(work, event.type, block.into);',
    "}",
    "",
    "/** May an event of `type` be raised, into the tenant the caller works in, or into",
    " *  `into`, which an operation's own block names?  It goes from the tenant the caller",
    " *  acts from, however many blocks lie between.  A tenant that is closed, or has no",
    " *  registry row, takes none, whoever sends it.  Within one tenant, or from none, yes;",
    " *  between two while the receiving one holds a partner row naming the sender, as",
    " *  the rows stand in this transaction.  An admitted crossing is audited on the",
    " *  sending side, so the line names the user the event leaves behind. */",
    "export async function mayRaise(work: Work<Anyone>, type: string, into?: unknown): Promise<boolean> {",
    "  const { caller } = work;",
    '  const at = caller.kind === "anonymous" ? null : caller.tenant;',
    "  const to = into !== undefined ? String(into) : at;",
    "  if (to === null) return true;",
    "  const here = to === at;",
    ...(plan.asksRegistry
      ? [
          "  // A tenant block has asked already.",
          '  if (!here && (await lookups().stateOf(work, to)) !== "open") return false;',
        ]
      : []),
    '  if (caller.kind === "anonymous") return true;',
    "  const from = beganIn(caller);",
    '  if (from === null || from === "" || to === from) return true;',
    "  const there = !here",
    '    ? work.as(reactionTo(delivered(null, from, to), "the partner check of an event"))',
    "    : (work as Work<SignedIn>);",
    "  if (!(await lookups().isPartner(there, from))) return false;",
    `  ${T.requestLog}().info(`,
    '    { event: "cross_org_emit", event_type: type, from, to, causedBy: causerOf(caller) },',
    '    "cross-org emit",',
    "  );",
    "  return true;",
    "}",
  ];
}

function renderInTenant(plan: CallersPlan): string[] {
  const members = plan.tenantMembers.map((m) => `, ${m.name}: target${m.cast}`).join("");
  const isMember = plan.principals ? ` && !Object.hasOwn(${N.SERVICE_PRINCIPALS}, id)` : "";
  return [
    "",
    "/** `with currentTenant = org { … }`: the same caller, working in `org`.  The user",
    " *  stays the user and the system the system; only the tenant changes, and with it",
    ...(plan.membership
      ? [" *  the user's role: the one they hold there, or none."]
      : [" *  whose rows they reach."]),
    ` *  Every entry is logged.${plan.asksRegistry ? "\n *  A tenant that is closed, or has no registry row, is not entered." : ""} */`,
    "export async function inTenant<T>(",
    "  work: Work<Anyone>,",
    "  org: unknown,",
    "  entry: { site: string },",
    "  body: (work: Work<SignedIn>) => Promise<T>,",
    "): Promise<T> {",
    "  const { caller } = work;",
    "  const target = String(org);",
    ...(plan.asksRegistry
      ? [
          "  const state = await lookups().stateOf(work, target);",
          `  if (state === "closed") ${renderHonoStoreLogCall("orgClosedDenied", `tenant_context: target, status: ${wireStatus("forbidden")}`)}`,
          `  if (state === "unknown") ${renderHonoStoreLogCall("orgUnknownDenied", `tenant_context: target, status: ${wireStatus("forbidden")}`)}`,
          // The refusal names the tenant: the delivery relay parks under it.
          `  if (state !== "open") throw new ${T.ForbiddenError}("Forbidden: the tenant cannot be entered", target, state);`,
        ]
      : []),
    '  const enteredFrom = caller.kind === "anonymous" ? null : caller.tenant;',
    "  const causedBy = causerOf(caller);",
    "  let next: SignedIn;",
    '  if (caller.kind === "anonymous" || caller.user.isSystem) {',
    ...(plan.entersTenants
      ? [
          `    const kept = ${N.enteringCause}(identityOf(caller), enteredFrom, target);`,
          `    next = reactionScope(${N.systemPrincipalFor}({ tenant: target, ...kept }), target, entry.site, beganIn(caller));`,
        ]
      : [
          `    const cause = caller.kind === "anonymous" ? null : (caller.user.${plan.slots.causeCopy} ?? null);`,
          `    next = reactionScope(${N.systemPrincipalFor}({ tenant: target, causedBy, cause }), target, entry.site, beganIn(caller));`,
        ]),
    "  } else {",
    `    ${plan.membership && plan.idField ? "let" : "const"} user: User = { ...caller.user${members} };`,
    ...(plan.membership && plan.idField
      ? [
          `    const id = String(user.${plan.idField});`,
          ...(isMember ? [`    if (${isMember.slice(4)}) {`] : ["    {"]),
          ...(plan.looksUpRole
            ? [
                "      // Asked as the caller there, who has no role yet.",
                `      const asking = principalScope(${plan.grants === "membership" ? `${N.withRole}(user, null)` : "{ ...user, role: null as string | null } as User"}, target, beganIn(caller));`,
                "      const role = await lookups().roleIn(work.as(asking), id);",
              ]
            : [
                "      // The memberships are kept elsewhere: no role can be confirmed.",
                "      const role = null;",
              ]),
          `      user = ${plan.grants === "membership" ? `${N.withRole}(user, role)` : "{ ...user, role } as User"};`,
          "    }",
        ]
      : []),
    ...(plan.keepsHome
      ? [
          `    ${N.keepHomeTenant}(user, ${N.homeTenantOf}(caller.user as unknown as Record<string, unknown>));`,
        ]
      : []),
    '    next = caller.kind === "reaction"',
    "      ? reactionScope(user, target, entry.site, beganIn(caller))",
    "      : principalScope(user, target, beganIn(caller));",
    "  }",
    `  ${T.requestLog}().info(`,
    '    { event: "tenant-override", provider: "currentTenant", value: target, site: entry.site, fromOrgless: enteredFrom === null, causedBy },',
    '    "tenant override",',
    "  );",
    ...(plan.refusesInBlocks
      ? [
          "  // What a rule read in this tenant stays in it, whoever the answer goes to.",
          `  const inside = async (): Promise<T> => { try { return await body(work.as(next)); } catch (err) { throw ${T.withoutParams}(err); } };`,
        ]
      : ["  const inside = (): Promise<T> => body(work.as(next));"]),
    ...(plan.entersTenants
      ? [
          "  // The log names the cause only where the caller still does.",
          "  if (next.user.isSystem) return logFrame(next.user.causedBy ?? null, inside);",
        ]
      : []),
    "  return inside();",
    "}",
  ];
}

function renderAsPrincipal(plan: CallersPlan): string[] {
  const rechecked = asksCause(plan);
  const own = [
    ...(plan.idField ? [plan.idField === "id" ? "id" : `${plan.idField}: id`] : []),
    ...(plan.causeMembers.includes("role") || plan.membership || plan.grants ? ["role"] : []),
  ];
  const next = ["...nobody", ...own].join(", ");
  const build =
    plan.grants === "membership"
      ? `${N.withRole}({ ${next} } as User, role)`
      : plan.grants === "token-role"
        ? `${N.withRoleGrants}({ ${next} } as User)`
        : `{ ${next} } as User`;
  const permissions = rechecked && plan.causeMembers.includes("permissions");
  return [
    ...(plan.entersTenants
      ? [
          "",
          "/** The tenant the cause acts from: the one they worked in.  Whoever acts themselves,",
          " *  and an entry whose cause nobody knows, stay with where the entry began. */",
          `function actsFrom(caller: Anyone, origin: ${N.EventOrigin} | null): string | null {`,
          '  const carried = caller.kind !== "anonymous" && caller.user.causedBy !== undefined;',
          "  if (!carried || origin?.cause == null) return beganIn(caller);",
          `  const tenant = ${N.workedIn}(origin.cause);`,
          "  return tenant == null ? null : String(tenant);",
          "}",
        ]
      : []),
    "",
    "/** `with currentUser = Janitor | cause { … }`: another principal, in the same tenant.",
    " *  A service principal has its declared role's grants; `cause` is the user whose",
    " *  request started this, with the role they hold here now.  With no cause (a timer,",
    " *  an event from another tenant) the principal has no id, role or permission. */",
    "export async function asPrincipal<T>(",
    "  work: Work<Anyone>,",
    '  principal: { service: string } | "cause",',
    "  entry: { site: string },",
    "  body: (work: Work<SignedIn>) => Promise<T>,",
    "): Promise<T> {",
    "  const { caller } = work;",
    ...(plan.entersTenants
      ? [
          "  const identity = identityOf(caller);",
          "  // Whoever acts themselves is carried along as the cause, from where they began.",
          '  const acts = caller.kind !== "anonymous" && caller.user.causedBy === undefined;',
          "  const origin = acts && identity?.cause != null",
          "    ? { ...identity, cause: { ...identity.cause, operatingTenant: beganIn(caller) } }",
          "    : identity;",
        ]
      : ["  const origin = identityOf(caller);"]),
    "  const tenant = origin?.tenant ?? null;",
    `  const nobody: User = { ...${N.systemPrincipalFor}(origin), isSystem: false };`,
    plan.entersTenants
      ? '  const began = principal === "cause" ? actsFrom(caller, origin) : beganIn(caller);'
      : "  const began = beganIn(caller);",
    "  let id: string | null = null;",
    "  let role: string | null = null;",
    ...(rechecked ? ["  let admitted: Record<string, unknown> | null = null;"] : []),
    '  if (principal === "cause") {',
    "    id = origin?.causedBy ?? null;",
    ...(plan.looksUpRole
      ? [
          "    if (origin !== null && id !== null && tenant !== null) {",
          "      // The system asks: the cause has no role here to be asked as.",
          '      role = await lookups().roleIn(work.as(reactionTo(origin, "the role of a cause")), id);',
          ...(rechecked
            ? ["      if (role === null) admitted = await causeAdmitted(work, origin, tenant);"]
            : []),
          "    }",
        ]
      : []),
    "  } else {",
    `    const found = Object.entries(${N.SERVICE_PRINCIPALS}).find(([, p]) => p.name === principal.service);`,
    "    if (found !== undefined) [id, role] = [found[0], found[1].role];",
    "  }",
    permissions && plan.grants
      ? `  const user = admitted === null ? ${build} : ({ ${next}, permissions: Array.isArray(admitted.permissions) ? [...admitted.permissions] : [] } as User);`
      : `  const user = ${build};`,
    ...(plan.keepsHome
      ? [
          "  // The block works in the event's tenant; the person's own is on their copy.",
          `  if (principal === "cause" && origin?.cause != null) ${N.keepHomeTenant}(user, origin.cause.homeTenant);`,
        ]
      : []),
    `  ${T.requestLog}().info(`,
    '    { event: "principal-override", principal: principal === "cause" ? "cause" : `service:${principal.service}`, site: entry.site, causedBy: origin?.causedBy ?? null },',
    '    "principal override",',
    "  );",
    "  const next = work.as(principalScope(user, tenant, began));",
    ...(plan.refusesInBlocks
      ? [
          "  // What a rule read as a service principal stays in the block, whoever the answer goes to.",
          `  const inside = async (): Promise<T> => { try { return await body(next); } catch (err) { throw principal === "cause" ? err : ${T.withoutParams}(err); } };`,
        ]
      : ["  const inside = (): Promise<T> => body(next);"]),
    "  return logFrame(id, inside);",
    "}",
    ...(rechecked ? renderCauseAdmitted(plan) : []),
  ];
}

function renderCauseAdmitted(plan: CallersPlan): string[] {
  const home = [
    ...(plan.idField ? [`    ["${plan.idField}"]: copy.id,`] : []),
    ...plan.tenantMembers.map((m) => `    ["${m.name}"]: homeTenant,`),
    ...(plan.causeMembers.includes("role") ? ['    ["role"]: copy.role ?? null,'] : []),
    ...(plan.causeMembers.includes("permissions")
      ? ['    ["permissions"]: Array.isArray(copy.permissions) ? [...copy.permissions] : [],']
      : []),
  ];
  return [
    "",
    "/** A cause who is no member of `org` entered it by a registry rule, or no longer may.",
    " *  The rule is asked again as the cause at home; when it refuses, the delivery fails,",
    " *  so a relayed event lands in the dead letters.  Answers the cause's copy. */",
    "async function causeAdmitted(",
    "  work: Work<Anyone>,",
    `  origin: ${N.EventOrigin},`,
    "  org: string,",
    "): Promise<Record<string, unknown>> {",
    ...(plan.registry
      ? [
          "  const copy = origin.cause ?? null;",
          "  const homeTenant = copy === null || copy.homeTenant == null ? null : String(copy.homeTenant);",
          "  if (copy !== null && homeTenant !== org) {",
          "    const user = {",
          `    ...${N.systemPrincipalFor}(null),`,
          "    isSystem: false,",
          `    ${plan.slots.causeCopy}: null,`,
          ...home,
          "    } as unknown as User;",
          "    const home = principalScope(user, homeTenant);",
          "    if (await lookups().admits(work.as(home), org)) return copy;",
          "  }",
        ]
      : ["  void work;"]),
    `  ${T.requestLog}().warn({ event: "cause-not-admitted", org, causedBy: origin.causedBy ?? null }, "cause not admitted");`,
    '  throw Object.assign(new Error(`the cause ${origin.causedBy ?? ""} is no longer admitted to org ${org}`), { name: "CauseNotAdmittedError" });',
    "}",
  ];
}
