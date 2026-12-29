// The delivery plan: what an event's commit owes, and how a relay pays it.
//
// A durably delivered event is not one message to "whoever listens": it is one
// delivery row per destination, written in the raising transaction.  A
// destination is a listener (a projection fold, a workflow `on`, an
// event-started `create` with the `on`s that continue it) or a listed broker channel.  Each row is then
// delivered on its own: in its own transaction with the listener's inbox
// claim, retried with backoff, parked after the retry policy is spent, and —
// when the listener is keyed — only after every older undelivered row of the
// same destination and key.  Two backends answering any of these differently
// is a delivery bug (an effect applied twice, a parked row that does not hold
// its key back, a fold that sees events out of order), so the answers are
// decided once here and each backend only renders them:
//
//   deliveryRows        the rows one raised event writes, per destination
//   listenerOrderKey    the per-key ordering of a listener (`by` / `key:`)
//   listenerDestination the destination (consumer key) of a listener row
//   deliveryPickSql     the claim: the next deliverable row, per-key ordered
//   DELIVERY_COLUMNS    the delivery columns of `_outbox`, all additive
//   DELIVERY_ENVELOPE   the CloudEvents envelope a broker row is published in
//   brokerStartPosition where a new broker consumer group starts reading
//
// The retry numbers are `src/generator/_channels/delivery-policy.ts`; the
// inbox claim and its purge are `consumer-inbox.ts`; which events are durable
// and which a broker carries is `channel-plan.ts`.
// `test/system/delivery-plan-census.test.ts` refuses a re-derived copy.

import { runtimeTableStore } from "../../util/builtin-aggregates.js";
import type {
  BoundedContextIR,
  EventSubscriptionIR,
  ExprIR,
  ProjectionIR,
  SystemIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { mergedFrom } from "../util/merge-contexts.js";
import { declaredEvent, qualifiedEvent } from "../util/view-names.js";
import type { BrokerBinding } from "./channel-bindings.js";
import type { ChannelPlan } from "./channel-plan.js";
import { foldConsumerKey, workflowConsumerKey } from "./consumer-inbox.js";
import type { SystemTables } from "./system-tables.js";
import {
  isContinuation,
  subscriptionHandler,
  subscriptionOrdinal,
} from "./workflow-subscriptions.js";

// ---------------------------------------------------------------------------
// Order key
// ---------------------------------------------------------------------------

/** How a keyed listener's per-key order is read off the delivered event:
 *  the `by <expr>` routing expression (lowered in the event-binding scope),
 *  or — with `by` omitted — the event field that name-matches the listener's
 *  correlation field.  A keyless listener (a stateless workflow, a singleton
 *  projection) has no key and is delivered unordered. */
export type ListenerOrderKey =
  | { kind: "expr"; expr: ExprIR }
  | { kind: "field"; param: string; field: string };

/** The order key of one workflow handler: its `correlation` (the handler's
 *  `by`), else the workflow's correlation field read off `param`.  A workflow
 *  with no correlation field keeps no instance and is keyless. */
export function workflowOrderKey(
  wf: Pick<WorkflowIR, "correlationField">,
  correlation: ExprIR | undefined,
  param: string,
): ListenerOrderKey | undefined {
  if (correlation) return { kind: "expr", expr: correlation };
  if (wf.correlationField === undefined) return undefined;
  return { kind: "field", param, field: wf.correlationField };
}

/** The order key of one projection fold handler: its `by`, else the
 *  projection's `key:` field read off the handler's param.  A singleton
 *  projection (no `key:`) is keyless. */
export function projectionOrderKey(
  p: Pick<ProjectionIR, "correlationField">,
  h: { correlation?: ExprIR; param: string },
): ListenerOrderKey | undefined {
  if (h.correlation) return { kind: "expr", expr: h.correlation };
  if (p.correlationField === undefined) return undefined;
  return { kind: "field", param: h.param, field: p.correlationField };
}

/** The order key of the listener `sub` subscribes, looked up in `contexts`
 *  (the deployable's hosted contexts).  Undefined for a keyless listener and
 *  for a subscription whose owner is not hosted. */
export function listenerOrderKey(
  sub: EventSubscriptionIR,
  contexts: readonly BoundedContextIR[],
  /** The subscription list `sub` came from, which tells two handlers of one
   *  event apart. */
  subs: readonly EventSubscriptionIR[] = [],
): ListenerOrderKey | undefined {
  if (sub.projection !== undefined) {
    const p = contexts.flatMap((c) => c.projections).find((x) => x.name === sub.projection);
    const h = p?.handlers.find((x) => x.event === sub.event && x.param === sub.param);
    return p && h ? projectionOrderKey(p, h) : undefined;
  }
  const wf = contexts.flatMap((c) => c.workflows).find((w) => w.name === sub.workflow);
  if (!wf) return undefined;
  const handler = subscriptionHandler(wf, sub, subscriptionOrdinal(sub, subs, true));
  return handler ? workflowOrderKey(wf, handler.correlation, sub.param) : undefined;
}

// ---------------------------------------------------------------------------
// Destinations and rows
// ---------------------------------------------------------------------------

/** What a delivery row delivers to: an in-process listener of the raising
 *  deployable, or a broker channel the deployable lists.  A sent command's
 *  handler is the third kind and joins with the command
 *  outbox. */
export type DeliveryKind = "listener" | "channel";

/** Where an event's tenant comes from on its delivery rows.  `origin` is the
 *  raising principal's tenant, snapshotted at capture (`DELIVERY_ENVELOPE.
 *  originKey`).  The channel `tenant:` arm adds the channel's
 *  own source here; every row reads its tenant through this one fact. */
export type EventTenantSource = { from: "origin" };

/** One row a raised event writes: one message to one destination. */
export interface DeliveryRow {
  kind: DeliveryKind;
  /** The listener's consumer key (`listenerDestination`) or the channel's
   *  broker address. */
  destination: string;
  /** The raised event type. */
  event: string;
  /** The per-key order of a listener row; undefined for a keyless listener
   *  and for every channel row (a broker orders by its own partition key). */
  orderKey?: ListenerOrderKey;
  /** Where the row's tenant column comes from. */
  tenant: EventTenantSource;
  /** The listener subscription a `listener` row delivers to. */
  subscription?: EventSubscriptionIR;
  /** The broker binding a `channel` row is published on. */
  binding?: BrokerBinding;
  /** The browsers hear this event from the deployable's broker consumer
   *  (`streamedFromBroker`), so no row of it streams a frame. */
  browsersFromBroker?: true;
}

/** The hosted context that declares the listener `sub`, or the first hosted
 *  context when none does (a single-context emit). */
function declaringContext(
  sub: EventSubscriptionIR,
  contexts: readonly BoundedContextIR[],
): BoundedContextIR {
  const declares = (c: BoundedContextIR): boolean =>
    sub.projection !== undefined
      ? c.projections.some((p) => p.name === sub.projection)
      : c.workflows.some((w) => w.name === sub.workflow);
  return contexts.find(declares) ?? (contexts[0] as BoundedContextIR);
}

/** The destination of a listener row: the listener's consumer key, the same
 *  key its inbox claim uses (`consumer-inbox.ts`), so a row and its claim
 *  name one consumer.  `subs` is the subscription list `sub` came from. */
export function listenerDestination(
  sys: SystemIR | undefined,
  contexts: readonly BoundedContextIR[],
  sub: EventSubscriptionIR,
  subs: readonly EventSubscriptionIR[],
): string {
  const ctx = declaringContext(sub, contexts);
  return sub.projection !== undefined
    ? foldConsumerKey(sys, ctx, sub.projection, sub.event)
    : workflowConsumerKey(sys, ctx, sub, subs);
}

/** The delivery rows `event`, raised by a hosted context, writes in its
 *  commit: none unless the event is durable here (`plan.outboxEvents`);
 *  otherwise one per local listener — unless a durable broker channel carries
 *  the event, in which case the local listeners hear it from the broker — plus
 *  one per listed channel that carries it, an `ephemeral` one included, so an
 *  event on a durable and an ephemeral channel reaches the readers of both.
 *  Every row of one raise shares its message id, which the consumer inbox
 *  claims.  Listener rows come in subscription order, then channel rows in
 *  binding order. */
export function deliveryRows(
  plan: Pick<ChannelPlan, "outboxEvents" | "subscriptions" | "bindings" | "streamedFromBroker">,
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
  event: string,
): DeliveryRow[] {
  if (!plan.outboxEvents.has(event)) return [];
  const rows: DeliveryRow[] = [];
  const carriers = plan.bindings.filter((b) => b.events.includes(event));
  if (!carriers.some((b) => b.retention !== "ephemeral")) {
    rows.push(...listenerRows(plan, contexts, sys, event));
  }
  const addresses = new Set<string>();
  for (const b of carriers) {
    if (addresses.has(b.address)) continue;
    addresses.add(b.address);
    rows.push({
      kind: "channel",
      destination: b.address,
      event,
      tenant: { from: "origin" },
      binding: b,
    });
  }
  if (plan.streamedFromBroker.has(event)) {
    return rows.map((r) => ({ ...r, browsersFromBroker: true }));
  }
  return rows;
}

/** One listener row per local subscription to `event`: what a raise writes for a
 *  locally delivered event, and what the consumer writes for one it takes off a
 *  durable broker channel (`plan.queuedFromBroker`). */
export function listenerRows(
  plan: Pick<ChannelPlan, "subscriptions">,
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
  event: string,
): DeliveryRow[] {
  const rows: DeliveryRow[] = [];
  for (const sub of plan.subscriptions) {
    if (sub.event !== event) continue;
    const wf = contexts.flatMap((c) => c.workflows).find((w) => w.name === sub.workflow);
    if (!sub.projection && wf && isContinuation(wf, sub, plan.subscriptions)) continue;
    const orderKey = listenerOrderKey(sub, contexts, plan.subscriptions);
    rows.push({
      kind: "listener",
      destination: listenerDestination(sys, contexts, sub, plan.subscriptions),
      event,
      ...(orderKey ? { orderKey } : {}),
      tenant: { from: "origin" },
      subscription: sub,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// The table and the claim
// ---------------------------------------------------------------------------

/** A delivery column of `_outbox`.  Every one is nullable or defaulted, so an
 *  existing `_outbox` reaches this shape by added columns alone and
 *  `migrate add` stays additive.  A row written before these
 *  columns existed has no destination: it parks and shows as a dead letter. */
export interface DeliveryColumn {
  name: string;
  type: "bigserial" | "uuid" | "text" | "json" | "datetime";
  /** True for a nullable column; a non-null one carries a default. */
  nullable: boolean;
}

/** The delivery columns `_outbox` carries beside its original
 *  `id, occurred_at, type, payload, dispatched_at, attempts, dead_at` (the
 *  done mark stays `dispatched_at`). */
export const DELIVERY_COLUMNS: readonly DeliveryColumn[] = [
  /** Insertion order: the per-key pick orders by it. */
  { name: "position", type: "bigserial", nullable: false },
  /** The message every row of one raise shares; the inbox claim key. */
  { name: "message_id", type: "uuid", nullable: true },
  /** `listener` | `channel` (`DeliveryKind`). */
  { name: "kind", type: "text", nullable: true },
  { name: "destination", type: "text", nullable: true },
  { name: "order_key", type: "text", nullable: true },
  { name: "tenant", type: "text", nullable: true },
  /** The short principal copy of the raiser. */
  { name: "origin", type: "json", nullable: true },
  { name: "correlation_id", type: "text", nullable: true },
  { name: "causation_id", type: "text", nullable: true },
  /** The waiting run a command row answers. */
  { name: "reply_to_run", type: "uuid", nullable: true },
  /** Null = deliverable now; set by a failed attempt's backoff. */
  { name: "next_attempt_at", type: "datetime", nullable: true },
  { name: "last_error", type: "text", nullable: true },
];

/** The index the per-key pick's "older undelivered row of this key" probe
 *  reads: `(destination, order_key, position)` over the undelivered rows. */
export const DELIVERY_KEY_INDEX = {
  columns: ["destination", "order_key", "position"],
  predicate: "dispatched_at IS NULL",
} as const;

/** The claim a relay runs inside the transaction that then delivers the row:
 *  the oldest deliverable row (undelivered, not parked, due), skipping a row
 *  another relay holds, and skipping a keyed row while an older undelivered
 *  row of the same destination and key exists — a parked row included, so a
 *  parked row holds back later rows of its key for that destination only.
 *  `limit` is the backend's placeholder or literal. */
export function deliveryPickSql(limit: string, tables: SystemTables): string {
  const t = tables.ref("outbox");
  return [
    `select * from ${t} d`,
    `where d.dispatched_at is null and d.dead_at is null and d.destination is not null`,
    `and (d.next_attempt_at is null or d.next_attempt_at <= now())`,
    `and (d.order_key is null or not exists (`,
    `select 1 from ${t} p where p.destination = d.destination and p.order_key = d.order_key`,
    `and p.dispatched_at is null and p.position < d.position))`,
    `order by d.position limit ${limit} for update of d skip locked`,
  ].join(" ");
}

/** Re-claims the one row `$1` names, for a delivery that must run in a
 *  transaction of its own (a listener whose workflow pins an isolation
 *  level).  The pick's ordering guard keeps later rows of the key held back
 *  while this one is undelivered, so the re-claim needs none; a row another
 *  relay holds, or that was delivered or parked since the pick, yields
 *  nothing. */
export function deliveryClaimByIdSql(tables: SystemTables): string {
  const t = tables.ref("outbox");
  return `select * from ${t} d where d.id = $1 and d.dispatched_at is null and d.dead_at is null for update skip locked`;
}

/** The rows written before the delivery columns existed: no destination, so
 *  no relay can deliver them.  A relay parks them so
 *  they surface as dead letters instead of waiting forever. */
export function parkUndestinedSql(tables: SystemTables): string {
  return `update ${tables.ref("outbox")} set dead_at = now(), last_error = 'no destination' where destination is null and dispatched_at is null and dead_at is null`;
}

/** A name an undelivered row may hold for an event other than the one the
 *  deployable gives it now.  An event is stored as `Placed` while it is the only
 *  one of its name and as `Sales.Placed` beside another, and rows outlive the
 *  change either way.  The one event of `to` is what the row is; where several
 *  are, nothing says which, and it is parked. */
export interface StoredName {
  readonly event: string;
  /** The rows of this destination alone; absent for every row. */
  readonly destination?: string;
  readonly to: readonly string[];
}

/** The other name of each event `rows` are written for.  A name with its context
 *  is one event whatever the row's destination; a bare one is what its
 *  destination hears. */
export function storedNames(
  rows: Iterable<{ readonly event: string; readonly destination?: string }>,
  contexts: readonly BoundedContextIR[],
): StoredName[] {
  const homes = eventContexts(contexts);
  const out = new Map<string, StoredName>();
  for (const { event, destination } of rows) {
    const bare = declaredEvent(event);
    const home = homes.get(event);
    if (home === undefined) throw new Error(`no context declares the stored event '${event}'`);
    const was: Omit<StoredName, "to"> =
      bare === event
        ? { event: qualifiedEvent(home, event) }
        : { event: bare, ...(destination === undefined ? {} : { destination }) };
    const key = JSON.stringify(was);
    out.set(key, { ...was, to: [...new Set([...(out.get(key)?.to ?? []), event])] });
  }
  return [...out.values()];
}

/** The same of all a deployable stores: a row per destination (`delivery`), or per
 *  event of `durable` on MikroORM. */
export const deployableStoredNames = (
  delivery: ReadonlyMap<string, readonly DeliveryRow[]>,
  durable: ReadonlySet<string>,
  usingMikro: boolean,
  contexts: readonly BoundedContextIR[],
): StoredName[] =>
  storedNames(
    usingMikro ? [...durable].map((event) => ({ event })) : [...delivery.values()].flat(),
    contexts,
  );

/** The context of every event `hosted` declare or reach, by the name it has. */
function eventContexts(hosted: readonly BoundedContextIR[]): ReadonlyMap<string, string> {
  const contexts = hosted.flatMap(mergedFrom);
  const own = contexts.flatMap((c) => c.events.map((e) => [e.name, c.name] as const));
  const reached = contexts.flatMap((c) =>
    (c.foreignTypes ?? []).flatMap((f) => f.events.map((e) => [e.name, f.context] as const)),
  );
  return new Map([...reached, ...own]);
}

const sqlText = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** Gives every undelivered row that is one event the name it has now, before a
 *  pick; a parked row too, so a list or a retry finds it.  Undefined where no row
 *  can hold another name. */
export function renameStoredSql(
  names: readonly StoredName[],
  tables: SystemTables,
): string | undefined {
  const one = names.filter((n) => n.to.length === 1);
  if (one.length === 0) return undefined;
  const byDestination = one.some((n) => n.destination !== undefined);
  const listed = one.map((n) => {
    const destination = n.destination === undefined ? "null" : sqlText(n.destination);
    return `(${[sqlText(n.event), sqlText(n.to[0]!), ...(byDestination ? [`${destination}::text`] : [])].join(", ")})`;
  });
  return [
    `update ${tables.ref("outbox")} d set type = m.event, payload = jsonb_set(d.payload, '{type}', to_jsonb(m.event))`,
    `from (values ${listed.join(", ")}) m(was, event${byDestination ? ", destination" : ""})`,
    "where d.type = m.was and d.dispatched_at is null",
    ...(byDestination ? ["and (m.destination is null or d.destination = m.destination)"] : []),
  ].join(" ");
}

/** Parks the undelivered rows of each name that is two events' now, before a pick,
 *  and answers them, for the log. */
export const parkAmbiguousSql = (names: readonly StoredName[], tables: SystemTables): string[] =>
  ambiguousNames(names).map(
    (n) =>
      `update ${tables.ref("outbox")} set dead_at = now(), last_error = ${sqlText(ambiguousReason(n))} where ${rowsOf(n)} and dispatched_at is null and dead_at is null returning id::text as id, type, destination, attempts, last_error as error`,
  );

const ambiguousReason = (n: StoredName): string =>
  `'${n.event}' is one of ${n.to.join(", ")}: the row does not say which`;

const rowsOf = (n: StoredName): string =>
  [
    `type = ${sqlText(n.event)}`,
    ...(n.destination === undefined ? [] : [`destination = ${sqlText(n.destination)}`]),
  ].join(" and ");

/** The rows a relay parks because their name is two events' now.  No context lists
 *  one as its dead letter, whoever's tenant it has: which context's gate and masks
 *  apply is just what nobody knows.  The operator does. */
export const ambiguousNames = (names: readonly StoredName[]): StoredName[] =>
  names.filter((n) => n.to.length > 1);

/** The predicate that finds the parked rows of `n`. */
export const ambiguousParkedSql = (n: StoredName): string =>
  [rowsOf(n), ...(n.destination === undefined ? ["destination is null"] : [])].join(" and ");

/** The parked rows of each listener, for the parked-count metric.  Across
 *  tenants: the metric carries no tenant. */
export function parkedCountSql(tables: SystemTables): string {
  return `select destination as listener, count(*)::int as count from ${tables.ref("outbox")} where dead_at is not null group by destination`;
}

// ---------------------------------------------------------------------------
// The envelope and the broker start
// ---------------------------------------------------------------------------

/** The CloudEvents 1.0 envelope a broker row is published in, and the keys a
 *  delivered event carries on its way to a handler.  Every backend's
 *  envelope builder and parser spells the attributes through this one fact,
 *  so a node producer's envelope parses in any consumer byte for byte. */
export const DELIVERY_ENVELOPE = {
  /** Attributes every envelope carries.  `id` is the row's message id and
   *  doubles as the consumer's inbox key; `data` is the event's wire JSON. */
  required: [
    "specversion", // literal "1.0"
    "id",
    "type", // `<Context>.<EventName>`
    "source", // `/<namespace>/<context>`
    "time",
    "datacontenttype", // literal "application/json"
    "channel", // `<Context>.<Channel>`
    "data",
  ],
  /** Attributes an envelope carries when it has them. */
  optional: [
    "partitionkey", // value of the channel's `key:` field, if declared
    "correlationid",
    "scopeid",
    "tenantid", // the event's tenant: the consumer runs as the system principal of it
    "causedby", // the originating user id — audit and logs only
    "sentfrom", // the tenant the event was sent from; the tenant itself within one
  ],
  /** The extension attributes beyond the core set, by role. */
  attr: {
    channel: "channel",
    partitionKey: "partitionkey",
    causedBy: "causedby",
    tenant: "tenantid",
    sentFrom: "sentfrom",
  },
  /** The key a delivered event carries its message id under on its way to a
   *  handler, so the inbox claim and the delivery row share one id. */
  eventIdKey: "__eventId",
  /** The reserved key a delivery row's payload carries its origin under:
   *  `{ tenant, causedBy }`, snapshotted from the raising principal at
   *  capture, so the relay opens the listener's frame as the system principal
   *  of that tenant.  Every backend strips it before decoding. */
  originKey: "__origin",
  /** The key a relayed event carries its row's destination under, so each
   *  layer of the in-process chain runs only that row's listener (or publishes
   *  only to that row's channel).  An event with no destination is an inline
   *  dispatch and reaches every listener. */
  destinationKey: "__destination",
  /** True on the one row of a message that also tells the browser, so a
   *  message fans out to many listener rows but streams one frame. */
  frameKey: "__frame",
} as const;

/** The destination of the row of `event` that also streams the browser
 *  frame: the first of its rows.  None where the deployable's broker consumer
 *  streams the event: one path streams it, or each browser gets it twice. */
export function frameDestination(rows: readonly DeliveryRow[]): string | undefined {
  return rows[0]?.browsersFromBroker ? undefined : rows[0]?.destination;
}

/** Where a NEW broker consumer group starts reading.  Kafka: a work-queue
 *  channel (`delivery: queue` / `retention: work`) starts at the earliest
 *  offset, so an event published before the group first joins is still
 *  delivered (the inbox makes a replay safe); a `retention: log` broadcast
 *  keeps the latest.  The other brokers have no start position to choose.  A
 *  group with committed offsets resumes from them either way. */
export function brokerStartPosition(
  b: Pick<BrokerBinding, "transport" | "delivery" | "retention">,
): "earliest" | "latest" {
  return b.transport === "kafka" && (b.retention === "work" || b.delivery === "queue")
    ? "earliest"
    : "latest";
}

/** Whether a criterion read of `agg` claims the rows it returns, skipping those
 *  another transaction holds: a read over a runtime table (dead letters) is made
 *  to act on its rows, and two concurrent bulk retries must not count one twice.
 *  Each adapter renders the claim in its own spelling. */
export function claimsReadRows(agg: { name: string; builtin?: true }): boolean {
  return !!agg.builtin && runtimeTableStore(agg.name) !== undefined;
}

/** The listener destinations whose delivery is one tenant's alone: the whole
 *  reaction is one `with currentTenant = <field of the event> { … }` block.
 *  Maps the destination to that field: a delivery may park under a closed
 *  tenant only when the tenant refused is the one the field names, which
 *  would have been handed exactly this had it been open.  A refusal from a
 *  block inside, or from a command the block sends, names another. */
export function tenantBoundDestinations(
  rows: ReadonlyMap<string, readonly DeliveryRow[]>,
  contexts: readonly BoundedContextIR[],
): ReadonlyMap<string, string> {
  // Two events of one declared name share a destination, so each says.
  const fields = new Map<string, Set<string | undefined>>();
  for (const row of [...rows.values()].flat()) {
    const known = fields.get(row.destination) ?? new Set();
    fields.set(row.destination, known.add(tenantField(row, contexts)));
  }
  return new Map(
    [...fields].flatMap(([destination, [field, ...others]]) =>
      field === undefined || others.length > 0 ? [] : [[destination, field] as const],
    ),
  );
}

/** The event field that names the one tenant the listener of `row` works in. */
function tenantField(row: DeliveryRow, contexts: readonly BoundedContextIR[]): string | undefined {
  const sub = row.subscription;
  if (row.kind !== "listener" || !sub || sub.projection) return undefined;
  const wf = contexts.flatMap((c) => c.workflows).find((w) => w.name === sub.workflow);
  if (!wf) return undefined;
  // A starter runs the workflow's `on` reactors of its event too.
  const reactors = (wf.subscriptions ?? []).filter((o) => o.event === sub.event);
  if (sub.trigger === "create" && reactors.length > 0) return undefined;
  // Two handlers for one event are two listeners: neither is read here.
  if (sub.trigger === "on" && reactors.length > 1) return undefined;
  const statements = subscriptionHandler(wf, sub)?.statements;
  const only = statements?.length === 1 ? statements[0] : undefined;
  if (only?.kind !== "with-tenant") return undefined;
  const org = only.org;
  return org.kind === "member" && org.receiver.kind === "ref" && org.receiver.name === sub.param
    ? org.member
    : undefined;
}
