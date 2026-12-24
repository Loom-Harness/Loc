// Realtime SSE wire (channels.md, Part I — "WebSockets / SSE are an
// infrastructural concern").  Emitted as `http/realtime.ts` when the
// context declares any `delivery: broadcast` channel:
//
//   - `REALTIME_EVENT_TYPES` — the UI-observable set (broadcast channels'
//     carried events; `queue` channels are work distribution, never
//     browser-observable).
//   - `publishRealtime(event)` — fan a carried event out to the connected SSE
//     subscribers its policy admits.
//   - `realtimeTee(inner)` — the dispatcher decorator createApp wraps its
//     default with, so every dispatched event (inline OR relayed from the
//     outbox) also reaches the wire.
//   - `realtimeRoutes()` — `GET /realtime/events`, one SSE stream per
//     browser connection with a 15s keep-alive ping.
//
// Two topologies (channels.md "Realtime topology" — rooms + policy-derived
// routing v1):
//
//   - Untenanted context (no `tenantOwned` aggregate): single-hop
//     broadcast-to-all, byte-identical to the v1 wire.  The gate stays the
//     authorized read — SSE carries payloads/tickets, the refetch decides
//     what a client may see.
//   - Tenant-owned context: delivery is scoped by the tenant key
//     (`currentUser.<claim>`, the equality part of the `tenantOwned` read
//     policy — the claim `tenant: user.<claim>` bound, NOT the row column
//     `tenantId`).  A tenant-scoped event reaches only subscribers in the
//     emitter's tenant room — never cross-tenant.  A connection derives its
//     room from the verified principal at connect (never a client-supplied
//     value); an unauthenticated connection joins no room.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, tsNamed } from "../../../generator/_imports/ts.js";
import { barrel, NODE_MODULES, obsModule } from "../../../generator/typescript/layout.js";
import { renderTsExpr } from "../../../generator/typescript/render-expr.js";
import { wireProjectionValue } from "../../../generator/typescript/repository-wire-builder.js";
import { TT } from "../../../generator/typescript/ts-symbols.js";
import { DELIVERY_ENVELOPE as D } from "../../../ir/plan/delivery.js";
import { realtimeFrameOmittedFields } from "../../../ir/plan/mask-points.js";
import {
  noticeGates,
  readModelNotices,
  workflowNoticeGates,
  workflowNotices,
} from "../../../ir/plan/read-model-notices.js";
import { eventReadGates, noticeEvents } from "../../../ir/plan/row-ruled-events.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  FieldIR,
  SystemIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { realtimeEventTypes } from "../../../ir/util/channels.js";
import { enumPool, findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { type RealtimeRoomPlan, realtimeRoomPlan } from "../../../ir/util/realtime-rooms.js";
import { noticeType } from "../../../util/read-model-notice.js";

export function buildRealtimeFile(
  ctx: EnrichedBoundedContextIR,
  sys: Pick<SystemIR, "tenancy" | "uis"> | undefined,
  /** The deployable's replicas pass notices over a broker (`noticeBackplane`). */
  backplane = false,
  /** Some events also reach each replica through a consumer of its own
   *  (`fansOutToReplicas`): the listeners' copy of one is not streamed. */
  fanOut = false,
): string | null {
  const types = [...realtimeEventTypes(ctx)].sort();
  const projections = readModelNotices(ctx, sys);
  const workflows = workflowNotices(ctx, sys);
  const notices = [
    ...projections.map((p) => [noticeType(p.name), noticeGates(ctx, p)] as const),
    ...workflows.map((w) => [noticeType(w.name), workflowNoticeGates(w)] as const),
  ];
  if (types.length === 0 && notices.length === 0) return null;
  const typeList = types.map((t) => JSON.stringify(t)).join(", ");
  const plan = realtimeRoomPlan(ctx, sys);
  const redacted = realtimeFrameOmittedFields(ctx, new Set(types));
  // A row-ruled source's event, and a tenant-less one of a gated source, is a
  // notice: its name and the source's id.
  for (const [name, ids] of noticeEvents(ctx, sys)) {
    const event = ctx.events.find((e) => e.name === name);
    if (!event || !types.includes(name)) continue;
    const drop = event.fields.map((f) => f.name).filter((f) => !ids.includes(f));
    if (drop.length > 0) redacted[name] = drop;
  }
  // A context with no tenant-owned aggregate keeps the v1 broadcast wire
  // byte-for-byte (fixture-gated) — rooms buy nothing when there is no
  // tenant key to scope by.
  const built = plan.tenantScoped
    ? buildRoomScopedRealtime(typeList, plan)
    : buildBroadcastRealtime(typeList);
  // What a frame carries (encoded and redacted), then who receives it.
  const encoders = eventWireEncoders(ctx, types, redacted);
  const sent =
    Object.keys(redacted).length === 0 && encoders.length === 0
      ? built
      : withFrameWire(built, redacted, encoders);
  const gates: (readonly [string, readonly ExprIR[]])[] = [
    ...[...eventReadGates(ctx)].filter(([name]) => types.includes(name)),
    ...notices.filter(([, predicates]) => predicates.length > 0),
  ];
  const gated = gates.length === 0 ? sent : withAdmission(sent, ctx, gates, plan.tenantScoped);
  // The listeners' copy of a fanned-out event carries `__streamed`.
  const admitted = fanOut
    ? gated.replace(
        "publishRealtime(event);\n        await inner.dispatch(event);",
        "if ((event as { __streamed?: boolean }).__streamed !== true) publishRealtime(event);\n        await inner.dispatch(event);",
      )
    : gated;
  if (notices.length === 0) return admitted;
  const announcing = withNotices(admitted, plan.tenantScoped, backplane);
  return workflows.length === 0 ? announcing : withWorkflowNotices(announcing);
}

/** Read-model completion notices (\`on <Projection>.updated\`): the row's key,
 *  to the tenant's room when the row is a tenant's, else to every subscriber. */
function withNotices(source: string, tenantScoped: boolean, backplane: boolean): string {
  const send = tenantScoped
    ? `  const to = row.tenant === undefined ? subscribers : (rooms.get(row.tenant) ?? []);
  for (const s of to) s(frame);`
    : `  for (const s of subscribers) s(frame as unknown as Events.DomainEvent);`;
  const deliver = `function ${backplane ? "deliverNotice" : "publishNotice"}(type: string, row: { key: string; tenant?: string } | undefined): void {
  if (row === undefined) return;
  const frame = { type, key: row.key };
${send}
}

`;
  const doc = `/** A folded projection finished a row: its key and nothing else.  A browser
 *  reads the row through the authorised read. */
`;
  const helper = backplane
    ? `/** Set once boot has subscribed: every replica, this one included, receives
 *  what is published here. */
let forward: ((type: string, row: { key: string; tenant?: string }) => Promise<void>) | undefined;

export async function connectNoticeBackplane(transport: ChannelTransport, subject: string): Promise<void> {
  await transport.subscribe(subject, null, async (envelope) => {
    deliverNotice(envelope.type, envelope.data as { key: string; tenant?: string });
  });
  forward = (type, row) =>
    transport.publish(subject, { type, data: row } as unknown as LoomEventEnvelope);
}

${deliver}${doc}export function publishNotice(type: string, row: { key: string; tenant?: string } | undefined): void {
  if (row === undefined) return;
  if (forward === undefined) return deliverNotice(type, row);
  // A broker that refuses the publish still leaves this replica's browsers told.
  void forward(type, row).catch(() => deliverNotice(type, row));
}

`
    : `${doc}export ${deliver}`;
  const announced = source.replace(
    "/** Dispatcher decorator:",
    () => `${helper}/** Dispatcher decorator:`,
  );
  const eventsImport = `import type * as Events from "${barrel("events")}";`;
  return backplane
    ? announced.replace(
        eventsImport,
        `import type { ChannelTransport, LoomEventEnvelope } from "${NODE_MODULES.channels}";\n${eventsImport}`,
      )
    : announced;
}

/** A workflow's notice travels through the dispatcher, which holds it until the
 *  writing transaction commits (a buffering dispatcher drops it on a rollback).
 *  The tee publishes it and passes it no further. */
function withWorkflowNotices(source: string): string {
  const helper = `/** A workflow instance moved: its key, to be announced once the write commits. */
export function workflowNotice(type: string, key: string, tenant?: string): Events.DomainEvent {
  return { type, __notice: { key, tenant } } as unknown as Events.DomainEvent;
}

`;
  const head = "async dispatch(event: Events.DomainEvent): Promise<void> {\n";
  const at = source.indexOf(head, source.indexOf("/** Dispatcher decorator:")) + head.length;
  const branch = `      const notice = (event as { __notice?: { key: string; tenant?: string } }).__notice;
      if (notice !== undefined) {
        publishNotice(event.type, notice);
        return;
      }
`;
  const teed = source.slice(0, at) + branch + source.slice(at);
  return teed.replace("/** Dispatcher decorator:", () => `${helper}/** Dispatcher decorator:`);
}

/** A read-gated source's events reach only the subscribers its gate admits —
 *  decided at each connection's write, over the principal it connected with.  A
 *  refused caller gets no frame at all: the id alone says the row exists. */
function withAdmission(
  source: string,
  ctx: EnrichedBoundedContextIR,
  gates: readonly (readonly [string, readonly ExprIR[]])[],
  tenantScoped: boolean,
): string {
  const table = gates
    .map(([name, predicates]) => {
      const all = predicates
        .map((p) => `(${renderTsExpr(p, { thisName: "this", principalExpr: "user" })})`)
        .join(" && ");
      const key = /^\w+$/.test(name) ? name : JSON.stringify(name);
      return `  ${key}: (user) => ${all},`;
    })
    .join("\n");
  // An enum a gate names is imported through its symbol.
  const table2 = enumPool(ctx).reduce(
    (text, e) =>
      text.replace(
        new RegExp(`\\b${e.name}\\.`, "g"),
        `${ref(tsNamed(barrel("value-objects"), e.name))}.`,
      ),
    table,
  );
  const helper = `/** Who may receive the events of a read-gated source (\`policy { read X
 *  requires … }\`, a workflow's instance read gate).  An event not listed here
 *  reaches every subscriber. */
const REALTIME_ADMITS: Readonly<Record<string, (user: ${TT.User}) => boolean>> = {
${table2}
};

function realtimeAdmits(type: string, user: ${TT.User} | undefined): boolean {
  const gate = REALTIME_ADMITS[type];
  return gate === undefined || (user !== undefined && gate(user));
}

`;
  const write = tenantScoped ? "(frame) => {\n" : "(event) => {\n";
  const frame = tenantScoped ? "frame" : "event";
  // The room wire already reads the principal; the broadcast one reads it here.
  const principal = tenantScoped
    ? ""
    : `      const principal = (c as unknown as { get(k: "currentUser"): ${TT.User} | undefined }).get(
        "currentUser",
      );\n`;
  const user = tenantScoped ? `principal as ${TT.User} | undefined` : "principal";
  return source
    .replace("type Subscriber =", () => `${helper}type Subscriber =`)
    .replace(
      `      const sub: Subscriber = ${write}`,
      () =>
        `${principal}      const sub: Subscriber = ${write}        if (!realtimeAdmits(${frame}.type, ${user})) return;\n`,
    );
}

/** Whether a value of `t` has a wire form `JSON.stringify` does not give it:
 *  a `datetime` or a `money`, at any depth. */
function needsEncoding(t: TypeIR, ctx: EnrichedBoundedContextIR): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "datetime" || t.name === "money";
    case "optional":
      return needsEncoding(t.inner, ctx);
    case "array":
      return needsEncoding(t.element, ctx);
    case "genericInstance":
      return needsEncoding(t.arg, ctx);
    case "valueobject":
      return (
        findValueObjectInScope(ctx, t.name)?.fields.some((f) => needsEncoding(f.type, ctx)) ?? false
      );
    case "entity":
      return recordFields(t.name, ctx).some((f) => needsEncoding(f.type, ctx));
    // Strings already, or nothing an event field holds.  A union field keeps the
    // value it was raised with.
    case "id":
    case "enum":
    case "union":
    case "none":
    case "slot":
    case "action":
      return false;
    default: {
      const _exhaustive: never = t;
      return _exhaustive;
    }
  }
}

/** The fields of the payload record `name`, none when it names no plain record. */
function recordFields(name: string, ctx: EnrichedBoundedContextIR): readonly FieldIR[] {
  const rec = ctx.payloads.find((p) => p.name === name);
  return rec && !rec.variants ? rec.fields : [];
}

/** `expr`, a domain value of `t`, in the wire form a REST read gives it. */
function frameValue(
  expr: string,
  t: TypeIR,
  optional: boolean,
  ctx: EnrichedBoundedContextIR,
): string {
  if (t.kind === "optional") return frameValue(expr, t.inner, true, ctx);
  const rec = t.kind === "entity" ? recordFields(t.name, ctx) : [];
  if (rec.length === 0) return wireProjectionValue(expr, t, ctx, optional);
  const fields = rec.map(
    (f) => `${f.name}: ${frameValue(`${expr}.${f.name}`, f.type, !!f.optional, ctx)}`,
  );
  const built = `{ ${fields.join(", ")} }`;
  return optional ? `(${expr} == null ? null : ${built})` : built;
}

/** One `switch` arm per streamed event with a field to encode.  A field is
 *  encoded only when present: a refetch ticket carries ids alone. */
function eventWireEncoders(
  ctx: EnrichedBoundedContextIR,
  types: readonly string[],
  redacted: Record<string, string[]>,
): string[] {
  return types.flatMap((type) => {
    const fields = (ctx.events.find((e) => e.name === type)?.fields ?? []).filter(
      (f) => !redacted[type]?.includes(f.name) && needsEncoding(f.type, ctx),
    );
    if (fields.length === 0) return [];
    const writes = fields
      .map((f) => {
        const value = frameValue(`e.${f.name}`, f.type, !!f.optional, ctx);
        return `      if (e.${f.name} !== undefined) wire.${f.name} = ${value};`;
      })
      .join("\n");
    return [
      `    case ${JSON.stringify(type)}: {
      const e = event as Partial<Events.${type}>;
${writes}
      break;
    }`,
    ];
  });
}

/** Route every SSE write through `realtimeWire`, which encodes the fields the
 *  wire spells its own way and drops the redacted ones.  Only a context with
 *  one or the other takes this path, so every other wire stays byte-identical. */
function withFrameWire(
  source: string,
  redacted: Record<string, string[]>,
  encoders: readonly string[],
): string {
  const table = Object.entries(redacted)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, names]) => `  ${type}: ${JSON.stringify(names)},`)
    .join("\n");
  const redaction =
    table === ""
      ? ""
      : `/** Event fields a browser never receives (\`sensitive\` or \`mask unless\`):
 *  a push has no caller to mask for, so the ui refetches through the read. */
const REALTIME_REDACTED: Readonly<Record<string, readonly string[]>> = {
${table}
};

`;
  const encode =
    encoders.length === 0
      ? ""
      : `  switch (event.type) {
${encoders.join("\n")}
  }
`;
  const drop =
    table === ""
      ? ""
      : `  for (const name of REALTIME_REDACTED[event.type] ?? []) delete wire[name];
`;
  const helper = `${redaction}/** A frame's data: the event with each \`datetime\` and \`money\` spelled as a
 *  REST read spells it. */
function realtimeWire(event: { readonly type: string }): string {
  const wire: Record<string, unknown> = { ...event };
${encode}${drop}  return JSON.stringify(wire);
}

`;
  return source
    .replace("type Subscriber =", () => `${helper}type Subscriber =`)
    .replace("data: JSON.stringify(event)", "data: realtimeWire(event)")
    .replace("data: JSON.stringify(frame)", "data: realtimeWire(frame)");
}

/** v1 broadcast-to-all wire — kept byte-identical for untenanted contexts. */
function buildBroadcastRealtime(typeList: string): string {
  return `// Auto-generated.  Do not edit by hand.
// Realtime SSE wire (channels.md, Part I): events carried by a
// \`delivery: broadcast\` channel stream to connected browsers at
// GET /realtime/events.  v1 is broadcast-to-all (no rooms); the
// authorized read remains the gate — clients refetch through it.
import { OpenAPIHono } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import type { DomainEventDispatcher } from "${barrel("events")}";
import type * as Events from "${barrel("events")}";

/** Events carried by a broadcast channel — the UI-observable set. */
export const REALTIME_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${typeList}]);

type Subscriber = (event: Events.DomainEvent) => void;
const subscribers = new Set<Subscriber>();

/** Fan a carried event out to every connected SSE subscriber. */
export function publishRealtime(event: Events.DomainEvent): void {
  if (!REALTIME_EVENT_TYPES.has(event.type)) return;
  for (const s of subscribers) s(event);
}

/** Dispatcher decorator: every dispatched event also reaches the SSE
 *  wire (then delegates).  createApp wraps its default dispatcher with
 *  this, and the outbox relay's inner dispatcher rides through it too —
 *  so durable (relayed) and ephemeral (inline) events both stream. */
export function realtimeTee(inner: DomainEventDispatcher): DomainEventDispatcher {
  return {
    async dispatch(event: Events.DomainEvent): Promise<void> {
      // A relayed delivery row streams its frame once per message, after its
      // listener succeeded: only the row the relay marks as the frame row.
      const { ${D.destinationKey}: destination, ${D.frameKey}: frame, ...plain } = event as Events.DomainEvent & {
        ${D.destinationKey}?: string;
        ${D.frameKey}?: boolean;
      };
      if (destination === undefined) {
        publishRealtime(event);
        await inner.dispatch(event);
        return;
      }
      await inner.dispatch(event);
      if (frame === true) publishRealtime(plain as Events.DomainEvent);
    },
  };
}

/** The SSE endpoint — one long-lived stream per browser connection.
 *  Each event writes \`event: <Type>\` + the JSON payload; a comment-only
 *  ping every 15s keeps proxies from idling the connection out. */
export function realtimeRoutes(): OpenAPIHono {
  const app = new OpenAPIHono();
  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const sub: Subscriber = (event) => {
        void stream.writeSSE({ data: JSON.stringify(event), event: event.type });
      };
      subscribers.add(sub);
      stream.onAbort(() => {
        subscribers.delete(sub);
      });
      // A stream lives 15 minutes: the browser reconnects, which checks the
      // token and the tenant's membership again (a removed member stops here).
      const closeAt = Date.now() + 15 * 60 * 1000;
      while (!stream.aborted && Date.now() < closeAt) {
        await stream.writeSSE({ data: "", event: "ping" });
        await stream.sleep(15000);
      }
    }),
  );
  return app;
}
`;
}

/** Tenant-scoped wire — the relay's connection registry is keyed by the
 *  tenant key; tenant-scoped events reach only the emitter's tenant room
 *  (channels.md rooms + policy-derived routing v1). */
function buildRoomScopedRealtime(typeList: string, plan: RealtimeRoomPlan): string {
  const tenantTypes = [...plan.tenantEventTypes].sort();
  // The principal member carrying the room key — `tenant: user.<claim>`.
  // A TS identifier by grammar, so it reads as a bare property.
  // Empty when every tenant deployable names its tenant by header or path: the
  // principal then carries only the operating tenant.
  const claim = plan.tenantClaimField;
  const roomKey = claim === "" ? "currentUser.operatingTenant" : `currentUser.${claim}`;
  const principalType =
    claim === ""
      ? "{ operatingTenant?: unknown }"
      : `{ operatingTenant?: unknown; ${claim}?: unknown }`;
  const orgRead =
    claim === "" ? "user?.operatingTenant" : `user?.operatingTenant ?? user?.${claim}`;
  const tenantList = tenantTypes.map((t) => JSON.stringify(t)).join(", ");
  // Event names are grammar `ID`s (valid JS identifiers), so bare object keys
  // — Biome's recommended `useLiteralKeys` rejects needless quoting.
  const idFieldEntries = tenantTypes
    .map((t) => {
      const fields = plan.eventIdFields.get(t) ?? [];
      return `  ${t}: [${fields.map((f) => JSON.stringify(f)).join(", ")}],`;
    })
    .join("\n");
  return `// Auto-generated.  Do not edit by hand.
// Realtime SSE wire (channels.md — rooms + policy-derived routing v1).
// Events carried by a \`delivery: broadcast\` channel stream to connected
// browsers at GET /realtime/events.  This context hosts tenant-owned
// aggregates, so delivery is scoped by the tenant key
// (\`${roomKey}\`, the equality part of the \`tenantOwned\` read
// policy): a tenant-scoped event reaches only subscribers in the emitter's
// tenant room — never cross-tenant.  The authorized read remains the gate;
// clients refetch through it.
import { OpenAPIHono } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import type { DomainEventDispatcher } from "${barrel("events")}";
import type * as Events from "${barrel("events")}";
import { requestContext } from "${obsModule("als")}";

/** Events carried by a broadcast channel — the UI-observable set. */
export const REALTIME_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${typeList}]);

/** Events this tenant-owned context routes to the emitter's tenant room only,
 *  never broadcast cross-tenant — everything it carries except the events
 *  provably about \`crossTenant\` (shared) data. */
const TENANT_SCOPED_EVENT_TYPES: ReadonlySet<string> = new ${jsGlobal("Set")}([${tenantList}]);

/** Id-reference (\`<Agg> id\`) fields kept when a tenant-scoped event can't be
 *  tenant-routed (dispatched with no ambient request — outbox relay drain /
 *  timer scheduler): it degrades to a refetch ticket (type + ids, no scalar
 *  payload) and the authorized read re-gates on refetch.  An event with no id
 *  reference degrades to its \`type\` alone. */
const EVENT_ID_FIELDS: Record<string, readonly string[]> = {
${idFieldEntries}
};

/** A full event or a refetch ticket — both discriminate on \`type\`. */
type RealtimeFrame = Events.DomainEvent | ({ type: string } & Record<string, unknown>);
type Subscriber = (frame: RealtimeFrame) => void;

/** Every live connection — receives tenant-agnostic (global) events and any
 *  broadcast refetch ticket. */
const subscribers = new Set<Subscriber>();
/** The principal members a room key is read from: the ORG THE REQUEST OPERATES
 *  IN (\`operatingTenant\` — the home tenant unless an admitted switch, a header or a
 *  path names another), then the tenancy claim where the principal carries no
 *  operating tenant.  Never the claim alone: a switched caller streams the tenant it
 *  writes to. */
type RoomPrincipal = ${principalType};

function orgOf(user: RoomPrincipal | undefined): string | undefined {
  const tenant = ${orgRead};
  return typeof tenant === "string" && tenant !== "" ? tenant : undefined;
}

/** Per-tenant rooms — a connection joins its own tenant's room at connect
 *  (key = \`${roomKey}\`). */
const rooms = new Map<string, Set<Subscriber>>();

function roomFor(tenant: string): Set<Subscriber> {
  let room = rooms.get(tenant);
  if (!room) {
    room = new ${jsGlobal("Set")}();
    rooms.set(tenant, room);
  }
  return room;
}

/** The writing request's tenant, off the ambient AsyncLocalStorage frame —
 *  present for inline-dispatched events (the write that caused them),
 *  undefined outside a request (outbox relay drain / timer scheduler). */
function ambientTenant(): string | undefined {
  return orgOf(requestContext()?.currentUser as RoomPrincipal | undefined);
}

/** Strip a tenant-scoped event to a refetch ticket — its type plus the
 *  \`<Agg> id\` reference fields, no other payload. */
function ticketOf(event: Events.DomainEvent): { type: string } & Record<string, unknown> {
  const ticket: Record<string, unknown> = { type: event.type };
  for (const f of EVENT_ID_FIELDS[event.type] ?? []) {
    ticket[f] = (event as unknown as Record<string, unknown>)[f];
  }
  return ticket as { type: string } & Record<string, unknown>;
}

/** Fan a carried event out to the subscribers its policy admits.  A global
 *  event goes to every connection; a tenant-scoped event goes to the
 *  emitter's tenant room only (full payload — same-tenant is a subset of the
 *  authorized audience).  With no ambient tenant the subset can't be proven,
 *  so it degrades to a refetch ticket broadcast (over-delivery of a ticket is
 *  harmless — the authorized refetch re-gates). */
export function publishRealtime(event: Events.DomainEvent): void {
  if (!REALTIME_EVENT_TYPES.has(event.type)) return;
  if (!TENANT_SCOPED_EVENT_TYPES.has(event.type)) {
    for (const s of subscribers) s(event);
    return;
  }
  const tenant = ambientTenant();
  if (tenant !== undefined) {
    const room = rooms.get(tenant);
    if (room) for (const s of room) s(event);
    return;
  }
  const ticket = ticketOf(event);
  for (const s of subscribers) s(ticket);
}

/** Dispatcher decorator: every dispatched event also reaches the SSE
 *  wire (then delegates).  createApp wraps its default dispatcher with
 *  this, and the outbox relay's inner dispatcher rides through it too —
 *  so durable (relayed) and ephemeral (inline) events both stream. */
export function realtimeTee(inner: DomainEventDispatcher): DomainEventDispatcher {
  return {
    async dispatch(event: Events.DomainEvent): Promise<void> {
      // A relayed delivery row streams its frame once per message, after its
      // listener succeeded: only the row the relay marks as the frame row.
      const { ${D.destinationKey}: destination, ${D.frameKey}: frame, ...plain } = event as Events.DomainEvent & {
        ${D.destinationKey}?: string;
        ${D.frameKey}?: boolean;
      };
      if (destination === undefined) {
        publishRealtime(event);
        await inner.dispatch(event);
        return;
      }
      await inner.dispatch(event);
      if (frame === true) publishRealtime(plain as Events.DomainEvent);
    },
  };
}

/** The SSE endpoint — one long-lived stream per browser connection.  The
 *  connection joins its tenant's room (derived from the verified principal on
 *  the request, never a client-supplied value); an unauthenticated connection
 *  joins no room, so it never receives another tenant's payloads.  Each frame
 *  writes \`event: <Type>\` + JSON; a comment-only ping every 15s keeps proxies
 *  from idling the connection out. */
export function realtimeRoutes(): OpenAPIHono {
  const app = new OpenAPIHono();
  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const principal = (
        c as unknown as { get(k: "currentUser"): RoomPrincipal | undefined }
      ).get("currentUser");
      const tenant = orgOf(principal);
      const sub: Subscriber = (frame) => {
        void stream.writeSSE({ data: JSON.stringify(frame), event: frame.type });
      };
      subscribers.add(sub);
      const room = tenant !== undefined ? roomFor(tenant) : undefined;
      room?.add(sub);
      stream.onAbort(() => {
        subscribers.delete(sub);
        room?.delete(sub);
      });
      // A stream lives 15 minutes: the browser reconnects, which checks the
      // token and the tenant's membership again (a removed member stops here).
      const closeAt = Date.now() + 15 * 60 * 1000;
      while (!stream.aborted && Date.now() < closeAt) {
        await stream.writeSSE({ data: "", event: "ping" });
        await stream.sleep(15000);
      }
    }),
  );
  return app;
}
`;
}
