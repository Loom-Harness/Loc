// The channel plan: for one deployable, where does each event go, is it
// durable here, and is a redelivery deduped here?
//
// Every backend answers those questions for the deployable it emits: which
// broker bindings it wires, which wired channels it does not host, which
// events ride the transactional outbox, which ones a broker carries instead of
// the in-process dispatcher, and whether it drains a broker at all.  Two
// backends answering any of them differently is a delivery bug (an event that
// is durable on one backend and at-most-once on the next), so the answers are
// decided once here and each backend only renders them.
//
// The broker client, worker hosting and DI stay per backend; the relay numbers
// (attempts, poll interval, backoff) are `src/generator/_channels/
// delivery-policy.ts`, and the envelope and outbox constants are
// `src/util/channels.ts`.

import { DEAD_LETTER } from "../../util/builtin-type-names.js";
import { deriveEventSubscriptions } from "../enrich/enrichments.js";
import type {
  BoundedContextIR,
  ChannelIR,
  DeployableIR,
  EventSubscriptionIR,
  SystemIR,
} from "../types/loom-ir.js";
import { backendClaimsReplicatedDeliveries, backendListenersDurable } from "../util/channels.js";
import { carriedKeys, eventKey, type HeardEvent, heardIn, heardKey } from "../util/event-key.js";
import { type BrokerBinding, brokerChannelBindings, uniqueBindings } from "./channel-bindings.js";

/** How an event this deployable RAISES leaves the raising transaction.
 *
 *  - `inline-local`  — in-process dispatch, at-most-once, no broker.
 *  - `outbox-local`  — written to `_outbox` in the raising transaction;
 *                      the relay redelivers it in-process.
 *  - `broker-inline` — published to the broker by the ephemeral tee after
 *                      commit (at-most-once).
 *  - `broker-outbox` — written to `_outbox`; the relay publishes it. */
export type EventRoute = "inline-local" | "outbox-local" | "broker-inline" | "broker-outbox";

export interface ChannelPlan {
  /** Every broker binding the deployable wires (one per channelSource ×
   *  context that declares the channel). */
  bindings: BrokerBinding[];
  /** One binding per channelSource — the set a broker client connects. */
  uniqueBindings: BrokerBinding[];
  /** Wired channels declared in a context this deployable does not host, as
   *  `ChannelIR` stubs carrying the channel's real delivery/retention. */
  foreignChannels: ChannelIR[];
  /** Event subscriptions over every hosted context's workflows and
   *  projections, routed off the hosted channels and the foreign stubs. */
  subscriptions: EventSubscriptionIR[];
  /** Every event some wired binding carries.  These leave the in-process
   *  dispatcher: a local subscriber gets them back from the broker. */
  brokerEvents: ReadonlySet<string>;
  /** Events a hosted context's `retention: log | work` channel carries, plus
   *  the events {@link listenerDurableEvents} makes durable. */
  hostedDurable: ReadonlySet<string>;
  /** Events an in-process listener consumes that no broker carries and that
   *  not only `retention: ephemeral` channels carry, on a target whose
   *  listeners are durable by default (`facts.durableListeners`).  Empty
   *  elsewhere. */
  listenerDurable: ReadonlySet<string>;
  /** Events a wired, non-hosted `retention: log | work` channel carries — the
   *  durable events this deployable can only CONSUME. */
  foreignDurable: ReadonlySet<string>;
  /** Hosted durable events a wired durable binding carries: their producer
   *  path is the outbox relay publishing to the broker. */
  durableBrokerEvents: ReadonlySet<string>;
  /** Broker-carried events a hosted reactor, event-triggered `create` or
   *  projection fold consumes. */
  brokerConsumedEvents: ReadonlySet<string>;
  /** The deployable runs a broker consumer: it wires a binding and consumes
   *  some event that binding carries. */
  consumesFromBroker: boolean;
  /** Broker-carried events the deployable streams to browsers: carried by a
   *  hosted `delivery: broadcast` channel and by a wired binding.  The
   *  producer hands such an event to the broker only, so the deployable must
   *  consume it back for its browser stream to see it, on every replica
   *  (ruling 797: the browser backplane is a broadcast channel). */
  streamedFromBroker: ReadonlySet<string>;
  /** Events the broker consumer hands to the outbox relay, one delivery row per
   *  local listener, in place of running the listeners itself: every one a listener
   *  hears off a `retention: log | work` channel, on a target whose listeners are
   *  durable (`facts.durableListeners`), hosted channel or not. */
  queuedFromBroker: ReadonlySet<string>;
  /** The deployable runs a broker consumer loop: a hosted reactor consumes
   *  a broker-routed event, or its browser stream does. */
  runsBrokerConsumer: boolean;
  /** The deployable maps the outbox table: it hosts a durable event, or queues one
   *  off a broker. */
  mapsOutbox: boolean;
  /** The deployable runs an outbox tier (the relay, and the capture of `outboxEvents`):
   *  it hosts a durable event, and either some hosted reactor, event-triggered `create`
   *  or projection fold consumes events in-process (the relay redelivers to them) or a
   *  wired binding carries a hosted durable event (the relay publishes it).  On a target
   *  whose listeners are durable, wherever it maps the outbox: rows of a listener an
   *  earlier version had are parked by the relay alone. */
  hasOutbox: boolean;
  /** The events the outbox captures: every hosted durable event, once some listener or
   *  wired binding takes events; none where there is nothing to deliver to.  On a target
   *  whose listeners are durable, only those that a listener or a wired binding takes. */
  outboxEvents: ReadonlySet<string>;
  /** The outbox tier runs with no in-process consumer — every drained row
   *  goes to the broker. */
  producerOnly: boolean;
  /** Consumed events whose redelivery the consumer must dedupe on the
   *  envelope id: every consumed durable event, hosted or foreign. */
  dedupedEvents: ReadonlySet<string>;
  /** Some hosted consumer can be handed one event id twice — a durable
   *  redelivery, or a copy per replica from a redis broadcast — so consumers
   *  claim it in the consumer inbox. */
  receivesDurable: boolean;
}

/** The deployable a plan is built for, when the backend has one. */
export interface ChannelPlanSystem {
  deployable: DeployableIR;
  sys: SystemIR;
}

function durableCarries(channels: readonly ChannelIR[]): Set<string> {
  const out = new Set<string>();
  for (const ch of channels) {
    if (ch.retention === "log" || ch.retention === "work") for (const ev of ch.carries) out.add(ev);
  }
  return out;
}

/** Events every carrying channel of which is `retention: ephemeral`, by key
 *  (`eventKey`): the model chose at-most-once for them, so their listeners, server-side ones
 *  included, are at-most-once too.  An event no channel carries is not one,
 *  and neither is an event some durable channel also carries — durable stays
 *  durable (docs/target-language.md section 5). */
export function ephemeralOnlyEvents(contexts: readonly BoundedContextIR[]): Set<string> {
  const durable = new Set(
    contexts.flatMap((c) => [...carriedKeys(c, (ch) => ch.retention !== "ephemeral")]),
  );
  return new Set(
    contexts.flatMap((c) => [...carriedKeys(c, () => true)]).filter((key) => !durable.has(key)),
  );
}

/** The names, on this deployable, of the events its listeners hear.  One name is
 *  one event there (`src/ir/util/event-key.ts`). */
const listenedNames = (contexts: readonly BoundedContextIR[]): Set<string> =>
  new Set(contexts.flatMap(heardIn).map((h) => h.event));

/** The events delivered through the outbox for no reason but a listener: every
 *  event a hosted in-process listener consumes that no wired binding carries
 *  and that is not carried only by ephemeral channels ({@link
 *  ephemeralOnlyEvents}).  A target whose listeners are durable
 *  (`facts.durableListeners`) retries, dedupes and parks these like a
 *  channel-carried durable event.  Empty without a system and on a target
 *  that keeps the inline at-most-once delivery. */
export function listenerDurableEvents(
  contexts: readonly BoundedContextIR[],
  system?: ChannelPlanSystem,
): ReadonlySet<string> {
  if (!system || !backendListenersDurable(system.deployable.platform)) {
    return new Set();
  }
  const brokerEvents = new Set(
    brokerChannelBindings(system.deployable, system.sys).flatMap((b) =>
      b.events.map((e) => eventKey(b.contextName, e)),
    ),
  );
  const ephemeralOnly = ephemeralOnlyEvents(system.sys.subdomains.flatMap((d) => d.contexts));
  const consumed = contexts.flatMap((c) =>
    heardIn(c).map((h) => ({ name: h.event, key: heardKey(h, c.name) })),
  );
  return new Set(
    consumed
      .filter(({ key }) => !brokerEvents.has(key) && !ephemeralOnly.has(key))
      .map(({ name }) => name),
  );
}

/** The channel plan of the deployable hosting `contexts`.  Without a system
 *  (a single-context emit) nothing is wired, so every route is local. */
export function channelPlan(
  contexts: readonly BoundedContextIR[],
  system?: ChannelPlanSystem,
): ChannelPlan {
  const bindings = system ? brokerChannelBindings(system.deployable, system.sys) : [];

  const hostedChannels = contexts.flatMap((c) => c.channels ?? []);
  const hostedChannelNames = new Set(hostedChannels.map((ch) => ch.name));
  const seenForeign = new Set<string>();
  const foreignChannels: ChannelIR[] = [];
  for (const b of bindings) {
    if (hostedChannelNames.has(b.channelName) || seenForeign.has(b.channelName)) continue;
    seenForeign.add(b.channelName);
    foreignChannels.push({
      name: b.channelName,
      carries: b.events,
      delivery: b.delivery,
      retention: b.retention,
    });
  }

  const subscriptions = deriveEventSubscriptions(
    [...hostedChannels, ...foreignChannels],
    contexts.flatMap((c) => c.workflows ?? []),
    contexts.flatMap((c) => c.projections ?? []),
  );

  const brokerEvents = new Set(bindings.flatMap((b) => b.events));
  const listenerDurable = listenerDurableEvents(contexts, system);
  const hostedDurable = new Set([...durableCarries(hostedChannels), ...listenerDurable]);
  const foreignDurable = durableCarries(foreignChannels);
  const durableBrokerEvents = new Set(
    bindings
      .filter((b) => b.retention === "log" || b.retention === "work")
      .flatMap((b) => b.events)
      .filter((ev) => hostedDurable.has(ev)),
  );

  const consumed = listenedNames(contexts);
  const brokerConsumedEvents = new Set([...consumed].filter((ev) => brokerEvents.has(ev)));
  const consumesFromBroker = brokerConsumedEvents.size > 0;
  const streamedFromBroker = new Set(
    hostedChannels
      .filter((ch) => ch.delivery === "broadcast")
      .flatMap((ch) => ch.carries)
      .filter((ev) => brokerEvents.has(ev)),
  );

  // A durably carried event off the broker is queued as one delivery row per
  // local listener, so a failing listener retries and parks as it does for a
  // local event.
  const queuedFromBroker = new Set(
    backendListenersDurable(system?.deployable.platform)
      ? bindings
          .filter((b) => b.retention !== "ephemeral")
          .flatMap((b) => b.events)
          .filter((ev) => consumed.has(ev))
      : [],
  );
  const captures = hostedDurable.size > 0 && (consumed.size > 0 || durableBrokerEvents.size > 0);
  const mapsOutbox = hostedDurable.size > 0 || queuedFromBroker.size > 0;
  // The table can hold rows of an earlier version of the app whose listeners are gone.
  // Only the relay parks them.
  const hasOutbox =
    captures || (mapsOutbox && backendListenersDurable(system?.deployable.platform));
  // A target whose listeners are durable stores a row per listener and channel.  An event
  // that owes none has no row the relay could stream to the browsers, so it is dispatched
  // in-process, which streams it.  Elsewhere the relay is handed the event itself.
  const perDestination = backendListenersDurable(system?.deployable.platform);
  const owed = (ev: string): boolean =>
    !perDestination || brokerEvents.has(ev) || subscriptions.some((s) => s.event === ev);
  const outboxEvents: ReadonlySet<string> = new Set(
    captures ? [...hostedDurable].filter(owed) : [],
  );
  const producerOnly = hasOutbox && consumed.size === 0;
  // Redis pub/sub has no consumer group: every replica is handed each message,
  // so its listeners claim the envelope id and one of them applies it.  (Kafka
  // and rabbitmq deliver to the deployable's group, one replica.)
  const replicated = new Set(
    system && backendClaimsReplicatedDeliveries(system.deployable.platform)
      ? bindings
          .filter((b) => b.transport === "redis" && b.delivery === "broadcast")
          .flatMap((b) => b.events)
          .filter((ev) => consumed.has(ev))
      : [],
  );
  const dedupedEvents = new Set(
    [...consumed].filter(
      (ev) => hostedDurable.has(ev) || foreignDurable.has(ev) || replicated.has(ev),
    ),
  );

  const receivesDurable =
    hostedDurable.size > 0 ||
    replicated.size > 0 ||
    [...consumed].some((ev) => foreignDurable.has(ev));

  return {
    bindings,
    uniqueBindings: uniqueBindings(bindings),
    foreignChannels,
    subscriptions,
    brokerEvents,
    hostedDurable,
    listenerDurable,
    foreignDurable,
    durableBrokerEvents,
    brokerConsumedEvents,
    consumesFromBroker,
    streamedFromBroker,
    runsBrokerConsumer: consumesFromBroker || streamedFromBroker.size > 0,
    queuedFromBroker,
    mapsOutbox,
    hasOutbox,
    outboxEvents,
    producerOnly,
    dedupedEvents,
    receivesDurable,
  };
}

/** Whether a binding's events need a second consumer per replica for its
 *  browsers: kafka hands a record to one member of a consumer group, and the
 *  deployable's listeners share one.  (Redis pub/sub reaches every replica.) */
export function fansOutToReplicas(
  binding: { transport: string; delivery: string; events: readonly string[] },
  streamed: ReadonlySet<string>,
): boolean {
  return (
    binding.transport === "kafka" &&
    binding.delivery === "broadcast" &&
    binding.events.some((e) => streamed.has(e))
  );
}

/** How `event`, raised by a hosted context, leaves its transaction. */
export function eventRoute(plan: ChannelPlan, event: string): EventRoute {
  const durable = plan.outboxEvents.has(event);
  if (plan.brokerEvents.has(event)) return durable ? "broker-outbox" : "broker-inline";
  return durable ? "outbox-local" : "inline-local";
}

/** True when the in-process dispatcher delivers `event` to local
 *  subscribers; a broker-carried event reaches them from the broker instead,
 *  so each delivery happens once. */
export function deliversLocally(plan: Pick<ChannelPlan, "brokerEvents">, event: string): boolean {
  return !plan.brokerEvents.has(event);
}

/** Per context: whether `ctx` runs the redelivery dedupe on some deployable
 *  that hosts it — exactly `ChannelPlan.receivesDurable` of that deployable's
 *  plan, so the migrations (which work one context at a time) and the
 *  emitters (which work one deployable at a time) cannot disagree. */
export function contextReceivesDurable(ctx: BoundedContextIR, sys?: SystemIR): boolean {
  if (durableCarries(ctx.channels ?? []).size > 0) return true;
  if (!sys) return false;
  const all = sys.subdomains.flatMap((d) => d.contexts);
  for (const deployable of sys.deployables) {
    if (!deployable.contextNames.includes(ctx.name)) continue;
    const hosted = all.filter((c) => deployable.contextNames.includes(c.name));
    if (channelPlan(hosted, { deployable, sys }).receivesDurable) return true;
  }
  return false;
}

/** The events whose delivery to a listener of `ctx` can park with no context that lists the
 *  letter: `ctx` declares no durable channel and no `read DeadLetter` line, and neither
 *  does the context of the event have the line on the same deployable.  A letter is listed
 *  by its listener's context and by its event's (`letterRows`). */
export function unlistedLetters(ctx: BoundedContextIR, sys: SystemIR): HeardEvent[] {
  const lists = (c: BoundedContextIR): boolean =>
    (c.policyReadGates ?? []).some((g) => g.aggregate === DEAD_LETTER);
  if (lists(ctx) || durableCarries(ctx.channels ?? []).size > 0) return [];
  const heard = heardIn(ctx);
  const all = sys.subdomains.flatMap((d) => d.contexts);
  const found = new Map<string, HeardEvent>();
  for (const deployable of sys.deployables) {
    if (heard.length === 0 || !deployable.contextNames.includes(ctx.name)) continue;
    if (!backendListenersDurable(deployable.platform)) continue;
    const hosted = all.filter((c) => deployable.contextNames.includes(c.name));
    const plan = channelPlan(hosted, { deployable, sys });
    for (const h of heard) {
      if (!plan.outboxEvents.has(h.event) && !plan.queuedFromBroker.has(h.event)) continue;
      const raiser = hosted.find((c) => c.name === h.eventContext);
      if (raiser === undefined || !lists(raiser)) found.set(heardKey(h, ctx.name), h);
    }
  }
  return [...found.values()];
}

/** Per context: whether some deployable hosting `ctx` maps the outbox table —
 *  `ctx` carries a durable channel, or a deployable hosting it delivers an
 *  in-process listener durably ({@link listenerDurableEvents}) or queues an event
 *  off a broker (`queuedFromBroker`).  The
 *  migrations (one context at a time) and the emitters (one deployable at a
 *  time) read the same answer. */
export function contextHasOutbox(ctx: BoundedContextIR, sys?: SystemIR): boolean {
  if (durableCarries(ctx.channels ?? []).size > 0) return true;
  if (!sys) return false;
  const all = sys.subdomains.flatMap((d) => d.contexts);
  for (const deployable of sys.deployables) {
    if (!deployable.contextNames.includes(ctx.name)) continue;
    const hosted = all.filter((c) => deployable.contextNames.includes(c.name));
    const plan = channelPlan(hosted, { deployable, sys });
    if (plan.listenerDurable.size > 0 || plan.queuedFromBroker.size > 0) return true;
  }
  return false;
}
