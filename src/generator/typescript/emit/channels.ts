import { fansOutToReplicas } from "../../../ir/plan/channel-plan.js";
import { ref } from "../../_imports/symbol.js";

// Generated `http/channels.ts` — the broker transport module (M-T4.4
// slices 2–4, design §4–5).  Emitted only when the deployable wires at
// least one broker-bound channelSource via `channels:`; channel-less
// projects stay byte-identical.
//
// The module carries the `ChannelTransport` seam (the contract the
// in-process dispatcher, every broker driver, and M-T1.10's realtime relay
// share), the CloudEvents 1.0 envelope, the redis (Valkey) driver over
// ioredis pub/sub (`broadcast`/`ephemeral`), the RabbitMQ driver over
// amqplib (`queue`/`ephemeral`+`work`: one durable queue per consuming
// deployable — replicas compete; manual ack → bounded retry → DLX
// `<namespace>.dlx` → `<namespace>.dlq.<address>` parking), the Kafka driver over
// kafkajs (`broadcast/log`+`queue/work`: one topic per address, partition
// key = `partitionkey` ?? envelope id, one consumer group per deployable —
// broadcast across deployables, competing within; dead-letter v1 parks
// onto `<address>.dlq`), the producer tee, and the consumer loop.
//
// Producer path split (design §5): the delivery-uniformity tee publishes
// EPHEMERAL broker-bound events inline; DURABLE (`work`) events pass
// through to the outbox dispatcher and are published by the relay on drain
// (the relay wraps its dispatcher in the same tee with `fromRelay: true`).
// The envelope `id` is the outbox row id when the event rides the relay,
// so consumer-side idempotency markers dedup broker redeliveries.

import { DELIVERY_ENVELOPE } from "../../../ir/plan/delivery.js";
import type {
  EnrichedBoundedContextIR,
  EventIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { RUNTIME_HEADERS } from "../../../util/runtime-wire-names.js";
import {
  type BrokerBinding,
  brokerStartPosition,
  topologyOf,
  uniqueBindings,
} from "../../_channels/bindings.js";
import { CHANNEL_CONSUMER, CHANNEL_RECONNECT } from "../../_channels/delivery-policy.js";
import { decodeField, type WireValueObjectFields } from "../../_channels/wire-codec.js";
import { jsGlobal, refType, tsImportSlot, tsNamed, tsPrivate } from "../../_imports/ts.js";
import { LogEvents } from "../../_obs/log-events.js";
import { TS_RUNTIME } from "../../_symbols/plan.js";
import { tsEnvelopeInstant } from "../codec-spelling.js";
import { eventWireEncoders } from "../event-wire.js";
import { authModule, barrel, NODE_MODULES, obsModule } from "../layout.js";
import { T, TT } from "../ts-symbols.js";
import { TS_WIRE_DECODE } from "../wire-codec.js";

/** The per-binding driver pick in `createChannelTransports` — a direct
 *  call when one driver is wired, a transport-discriminated ternary chain
 *  when several are (fixed kafka → rabbitmq → redis order; the last wired
 *  driver is the fallback arm, so single- and two-driver outputs match the
 *  pre-kafka emission byte for byte). */
function transportFactoryLine(hasRedis: boolean, hasRabbit: boolean, hasKafka: boolean): string {
  const drivers: [string, string][] = [];
  if (hasKafka) drivers.push(["kafka", "createKafkaTransport"]);
  if (hasRabbit) drivers.push(["rabbitmq", "createRabbitTransport"]);
  if (hasRedis) drivers.push(["redis", "createRedisTransport"]);
  const last = drivers[drivers.length - 1];
  if (!last) throw new Error("renderChannelsModule called with no wired broker transport");
  const arms = drivers
    .slice(0, -1)
    .map(([transport, fn]) => `b.transport === ${JSON.stringify(transport)} ? ${fn}(url) : `)
    .join("");
  return `      t = ${arms}${last[1]}(url);`;
}

/** What the consumer does with a decoded envelope: queue its listeners when the
 *  outbox relay delivers them, else run them now. */
function consumeLines(o: {
  carriesOrigin: boolean;
  queues: boolean;
  streamsQueued: boolean;
  hasFanOut: boolean;
}): string[] {
  const delivered = o.hasFanOut ? "delivered" : "event";
  const run = o.queues
    ? `async () => {\n          if (!(await queue?.(event, envelope.id))) await dispatcher.dispatch(${delivered});${
        o.streamsQueued
          ? `\n          else if (${o.hasFanOut ? "!b.fanOut" : "true"}) ${ref(tsNamed(NODE_MODULES.realtime, "publishRealtime"))}(event);`
          : ""
      }\n        }`
    : `() => dispatcher.dispatch(${delivered})`;
  if (o.carriesOrigin) return [`        await ${T.runAsEventOrigin}(originOf(envelope), ${run});`];
  return o.queues
    ? [`        await (${run})();`]
    : [`        await dispatcher.dispatch(${delivered});`];
}
export function renderChannelsModule(
  bindings: BrokerBinding[],
  /** The carried events' IRs (foreign ones already resolved system-wide by
   *  the orchestrator) — drives the per-event wire decoders the consumer
   *  loop reconstructs typed `DomainEvent`s with.  Same input the .NET /
   *  Python / Elixir channel emitters have always taken; node was the one
   *  backend emitting a consumer loop with no codec behind it (F-019). */
  carriedEvents: EventIR[],
  /** The value objects in scope for the deployable (hosted + foreign
   *  closure) — lets a decoder rebuild a carried VO field-by-field. */
  valueObjects: readonly ValueObjectIR[] = [],
  /** The deployable carries auth: every envelope carries the raising frame's
   *  EVENT ORIGIN (`tenantid` / `causedby`, ruling D1)
   *  and the consumer delivers each event inside the system principal of
   *  that origin (`auth/middleware.ts` `runAsEventOrigin`), so a reactor in
   *  this deployable runs in the tenant that raised the event elsewhere. */
  carriesOrigin = false,
  /** The tenant-less (shared) events (`orglessEventNames`): their envelope names
   *  no tenant, so the consumer's reaction runs tenant-less. */
  orgless: ReadonlySet<string> = new Set(),
  /** The events this deployable captures in its outbox: every channel row of
   *  theirs is published by the relay, the ephemeral ones included. */
  captured: ReadonlySet<string> = new Set(),
  /** The events the deployable streams to browsers
   *  (`channelPlan(...).streamedFromBroker`). */
  streamed: ReadonlySet<string> = new Set(),
  /** The deployable's merged context: the records and value objects the
   *  envelope's `data` is encoded through. */
  ctx?: EnrichedBoundedContextIR,
  /** The events the consumer hands to the outbox relay
   *  (`channelPlan(...).queuedFromBroker`). */
  queued: ReadonlySet<string> = new Set(),
): string {
  const topo = topologyOf(bindings);
  const sharedCarried = carriedEvents
    .map((e) => e.name)
    .filter((n) => orgless.has(n))
    .sort();
  const vos: WireValueObjectFields = new Map(valueObjects.map((v) => [v.name, v.fields] as const));
  const unique = uniqueBindings(bindings);
  const hasRedis = unique.some((b) => b.transport === "redis");
  const hasRabbit = unique.some((b) => b.transport === "rabbitmq");
  const hasKafka = unique.some((b) => b.transport === "kafka");
  // Kafka reaches one replica of a consumer group, and the listeners need that.
  // A broadcast binding whose events the browsers read is consumed a second
  // time by each replica in a group of its own, for its browsers alone.
  const fansOut = (b: BrokerBinding): boolean => fansOutToReplicas(b, streamed);
  const hasFanOut = unique.some(fansOut);
  const queues = queued.size > 0;
  // A queued event never reaches the dispatcher's browser tee on arrival.
  const streamsQueued = [...queued].some((e) => streamed.has(e));
  // event type -> address, split by durability: ephemeral events publish
  // inline in the tee; durable (`work`) events ride the outbox relay.
  // First-by-declaration within each tier, mirroring the in-process
  // dispatcher's routing rule.
  const ephemeralRouting = new Map<string, string>();
  const durableRouting = new Map<string, string>();
  for (const b of unique) {
    const target = b.retention === "ephemeral" ? ephemeralRouting : durableRouting;
    for (const ev of b.events) {
      // A captured event publishes from its delivery rows, never inline.
      if (b.retention === "ephemeral" && captured.has(ev)) continue;
      if (!target.has(ev)) target.set(ev, b.address);
    }
  }
  // The events this deployable can actually receive off the wire — the
  // routed set, resolved to their IRs.  Each gets a decoder; an envelope
  // naming anything else is REFUSED rather than half-built (below).
  const routed = new Set(unique.flatMap((b) => b.events));
  // Ephemeral addresses the relay publishes to: at most once there too, so a
  // publish the broker refuses is logged and the row is done, instead of
  // halting the relay behind an event the model chose to lose.
  const relayedLossy = unique
    .filter((b) => b.retention === "ephemeral" && b.events.some((ev) => captured.has(ev)))
    .map((b) => b.address);
  const carried = carriedEvents.filter((e) => routed.has(e.name));
  const dataEncoders = ctx
    ? eventWireEncoders(
        { ...ctx, valueObjects: [...valueObjects] },
        carried.map((e) => e.name).sort(),
        {},
        carried,
        "data",
      )
    : [];
  const consumedType = tsPrivate(TS_RUNTIME.consumedEvent);
  return (
    lines(
      "// Auto-generated.",
      "// Broker transport for the channels this app uses.",
      "// CloudEvents 1.0 envelopes between deployables;",
      "// the consumer loop feeds received events into the same in-process",
      "// dispatcher local reactors use.",
      tsImportSlot("amqplib"),
      tsImportSlot("decimal.js"),
      tsImportSlot("ioredis"),
      tsImportSlot("kafkajs"),
      tsImportSlot(barrel("events")),
      tsImportSlot(barrel("ids")),
      tsImportSlot(barrel("value-objects")),
      tsImportSlot(authModule("middleware")),
      tsImportSlot("node:crypto"),
      `import { baseLogger } from "${obsModule("log")}";`,
      hasFanOut || streamsQueued ? tsImportSlot(NODE_MODULES.realtime) : null,
      "",
      "/** The CloudEvents 1.0 JSON envelope every service on the broker sends and",
      " * reads.  `id` doubles as the",
      " * consumer-side idempotency key: relay-published (durable) events carry",
      " * their outbox row id, so saga markers dedup broker redeliveries. */",
      "export interface EventEnvelope {",
      '  specversion: "1.0";',
      "  id: string;",
      "  type: string;",
      "  source: string;",
      "  time: string;",
      '  datacontenttype: "application/json";',
      `  ${DELIVERY_ENVELOPE.attr.channel}: string;`,
      ...(hasKafka
        ? [
            "  /** The channel's `key:` field value — kafka's partition key",
            `   * (\`${DELIVERY_ENVELOPE.attr.partitionKey}\` ?? \`id\`, design §4), so one aggregate's events keep`,
            "   * per-partition order. */",
            `  ${DELIVERY_ENVELOPE.attr.partitionKey}?: string;`,
          ]
        : []),
      ...(carriesOrigin
        ? [
            "  /** The raising principal's tenant (ruling D1) — this deployable's",
            "   * reactor runs as the system principal OF this tenant. */",
            "  tenantid?: string;",
            "  sentfrom?: string;",
            "  /** The originating user id — audit and logs only. */",
            `  ${DELIVERY_ENVELOPE.attr.causedBy}?: string;`,
          ]
        : []),
      "  data: Record<string, unknown>;",
      "}",
      "",
      "/** The publish/subscribe seam every transport implements — in-process,",
      " * the broker drivers, and the realtime relay all sit on this",
      " * interface.  `group` is null for broadcast (every subscriber sees every",
      " * envelope); a group name makes replicas competing consumers.",
      " *",
      " * `subscribe` resolves only once the broker has ACKNOWLEDGED the",
      " * subscription, which is what lets boot block until the consumer is",
      " * actually listening.  It cannot return the unsubscribe handle",
      " * synchronously: an envelope published between `serve()` and the",
      " * broker ack is dropped outright on an ephemeral pub/sub channel, and",
      " * no consumer-side timeout can recover it. */",
      "export interface ChannelTransport {",
      "  publish(address: string, envelope: EventEnvelope): Promise<void>;",
      "  subscribe(",
      "    address: string,",
      "    group: string | null,",
      "    handler: (envelope: EventEnvelope) => Promise<void>,",
      ...(hasKafka
        ? [
            "    /** Kafka only: a NEW consumer group starts at the earliest offset",
            "     * (work-queue channels) instead of the latest (log channels). */",
            "    opts?: { fromBeginning?: boolean },",
          ]
        : []),
      "  ): Promise<() => void>;",
      "  close(): Promise<void>;",
      "}",
      "",
      "/** In-memory transport: every binding inside this process, no broker.",
      ' * The stand-in `bootApp({ infra: "in-process" })` uses where no broker',
      " * exists.  A broadcast subscriber gets every",
      " * envelope; a consumer group gets each envelope once, round-robin across",
      " * its members.  Delivery is asynchronous, as from a broker: the publisher",
      " * never waits on a consumer.  Nothing is retained, replayed or",
      " * dead-lettered — the broker semantics beyond fan-out are not emulated. */",
      "export function createInProcessTransport(): ChannelTransport {",
      "  type Handler = (envelope: EventEnvelope) => Promise<void>;",
      "  const subscribers = new Map<string, { group: string | null; handler: Handler }[]>();",
      "  const turns = new Map<string, number>();",
      '  baseLogger.warn({ event: "channel_transport_in_process" });',
      "  const deliver = (address: string, envelope: EventEnvelope, handler: Handler): void => {",
      "    setTimeout(() => {",
      "      void handler(envelope).catch((err) => {",
      "        baseLogger.warn({",
      '          event: "channel_consume_failed",',
      "          address,",
      "          type: envelope.type,",
      "          error: err instanceof Error ? err.message : String(err),",
      "        });",
      "      });",
      "    }, 0);",
      "  };",
      "  return {",
      "    async publish(address, envelope) {",
      "      const groups = new Map<string, Handler[]>();",
      "      for (const s of subscribers.get(address) ?? []) {",
      "        if (s.group === null) {",
      "          deliver(address, envelope, s.handler);",
      "          continue;",
      "        }",
      "        const members = groups.get(s.group) ?? [];",
      "        members.push(s.handler);",
      "        groups.set(s.group, members);",
      "      }",
      "      for (const [group, members] of groups) {",
      "        const key = `${address}\\u0000${group}`;",
      "        const turn = turns.get(key) ?? 0;",
      "        turns.set(key, turn + 1);",
      "        deliver(address, envelope, members[turn % members.length] as Handler);",
      "      }",
      "    },",
      "    async subscribe(address, group, handler) {",
      "      const entry = { group, handler };",
      "      const list = subscribers.get(address) ?? [];",
      "      list.push(entry);",
      "      subscribers.set(address, list);",
      "      return () => {",
      "        const current = subscribers.get(address);",
      "        const i = current ? current.indexOf(entry) : -1;",
      "        if (current && i >= 0) current.splice(i, 1);",
      "      };",
      "    },",
      "    async close() {",
      "      subscribers.clear();",
      "    },",
      "  };",
      "}",
      ...(hasRedis
        ? [
            "",
            "/** Redis (Valkey) driver — pub/sub over ioredis.  A dedicated",
            " * subscriber connection is required by the redis protocol (a",
            " * connection in subscribe mode can't publish). */",
            "export function createRedisTransport(url: string): ChannelTransport {",
            "  // The publisher fails fast while the server is unreachable: an",
            "  // ephemeral publish is at-most-once, and an offline queue would only",
            "  // hold the request that raised it.",
            `  const pub = new ${T.Redis}(url, { lazyConnect: false, maxRetriesPerRequest: 3, enableOfflineQueue: false });`,
            `  const sub = new ${T.Redis}(url, { lazyConnect: false, maxRetriesPerRequest: 3 });`,
            "  const handlers = new Map<string, Set<(e: EventEnvelope) => Promise<void>>>();",
            "  // A publisher that has not yet connected is the boot race, not an outage:",
            "  // a publish waits (bounded) for the first connection, and fails fast after.",
            "  const connected = new Promise<void>((resolve) => {",
            '    pub.once("ready", () => resolve());',
            "    setTimeout(resolve, 5000).unref();",
            "  });",
            '  sub.on("message", (address: string, message: string) => {',
            "    const set = handlers.get(address);",
            "    if (!set) return;",
            "    let envelope: EventEnvelope;",
            "    try {",
            "      envelope = JSON.parse(message) as EventEnvelope;",
            "    } catch {",
            '      baseLogger.warn({ event: "channel_consume_failed", address, error: "malformed envelope" });',
            "      return;",
            "    }",
            "    for (const h of set) {",
            "      void h(envelope).catch((err) => {",
            "        baseLogger.warn({",
            '          event: "channel_consume_failed",',
            "          address,",
            "          type: envelope.type,",
            "          error: err instanceof Error ? err.message : String(err),",
            "        });",
            "      });",
            "    }",
            "  });",
            "  return {",
            "    async publish(address, envelope) {",
            "      await connected;",
            "      await pub.publish(address, JSON.stringify(envelope));",
            "    },",
            "    async subscribe(address, _group, handler) {",
            "      let set = handlers.get(address);",
            "      if (!set) {",
            `        set = new ${jsGlobal("Set")}();`,
            "        handlers.set(address, set);",
            "        await sub.subscribe(address);",
            "      }",
            "      set.add(handler);",
            "      return () => {",
            "        set.delete(handler);",
            "        if (set.size === 0) {",
            "          handlers.delete(address);",
            "          void sub.unsubscribe(address);",
            "        }",
            "      };",
            "    },",
            "    async close() {",
            "      await Promise.allSettled([pub.quit(), sub.quit()]);",
            "    },",
            "  };",
            "}",
          ]
        : []),
      ...(hasRabbit
        ? [
            "",
            "/** Bounded per-message retries before a poisoned message parks in the",
            " * DLQ (mirrors the outbox relay's maxAttempts). */",
            `const CHANNEL_MAX_ATTEMPTS = ${CHANNEL_CONSUMER.maxAttempts};`,
            "",
            "/** RabbitMQ driver — amqplib over AMQP 0-9-1 (design §4 topology):",
            " * a durable fanout exchange per channel address; one durable queue",
            " * per consuming deployable (the consumer group) so replicas compete;",
            " * manual ack; a failed handler re-queues with an attempt header up to",
            ` * CHANNEL_MAX_ATTEMPTS, then parks via DLX \`${topo.deadLetterExchange}\` into`,
            ` * \`${topo.deadLetterQueuePrefix}<address>\`. */`,
            "export function createRabbitTransport(url: string): ChannelTransport {",
            "  type Subscription = {",
            "    address: string;",
            "    queue: string;",
            "    handler: (e: EventEnvelope) => Promise<void>;",
            "    cancelled: boolean;",
            "  };",
            `  let connPromise: Promise<${TT.amqp}.ChannelModel> | null = null;`,
            `  let chPromise: Promise<${TT.amqp}.Channel> | null = null;`,
            "  let closing = false;",
            "  let reconnecting = false;",
            "  // Consume callbacks run in the async context their connection was",
            "  // dialled in.  Any caller may re-dial (the relay, inside its",
            "  // transaction), so every dial runs in the context this was built in.",
            `  const atBoot = ${ref(tsNamed("node:async_hooks", "AsyncLocalStorage"))}.snapshot();`,
            "  // Every live subscription — re-attached to a fresh channel when the broker",
            "  // comes back, so a broker restart never needs a service restart.",
            "  const subscriptions: Subscription[] = [];",
            "  const consumerTags: string[] = [];",
            "  const forget = (): void => {",
            "    const conn = connPromise;",
            "    connPromise = null;",
            "    chPromise = null;",
            "    consumerTags.length = 0;",
            "    void conn?.then((c) => c.close()).catch(() => {});",
            "  };",
            `  const channel = (): Promise<${TT.amqp}.Channel> => {`,
            "    if (!connPromise || !chPromise) {",
            `      const conn = atBoot(() => ${T.amqp}.connect(url));`,
            "      connPromise = conn;",
            "      const ch = conn.then(async (c) => {",
            "        // A dropped connection must not crash the process: forget it and",
            "        // re-attach every subscription once the broker answers again.",
            '        c.on("error", () => {});',
            '        c.on("close", () => {',
            "          if (connPromise !== conn) return;",
            "          connPromise = null;",
            "          chPromise = null;",
            "          consumerTags.length = 0;",
            "          if (!closing) void reconnect();",
            "        });",
            "        const created = await c.createChannel();",
            '        created.on("error", () => {});',
            "        return created;",
            "      });",
            "      chPromise = ch;",
            "      // A failed dial is forgotten, so the next call dials again.",
            "      ch.catch(() => {",
            "        if (connPromise === conn) {",
            "          connPromise = null;",
            "          chPromise = null;",
            "        }",
            "      });",
            "    }",
            "    return chPromise;",
            "  };",
            `  const attach = async (ch: ${TT.amqp}.Channel, sub: Subscription): Promise<void> => {`,
            "    const { address, queue, handler } = sub;",
            '    await ch.assertExchange(address, "fanout", { durable: true });',
            `    await ch.assertExchange("${topo.deadLetterExchange}", "direct", { durable: true });`,
            `    const dlq = \`${topo.deadLetterQueuePrefix}\${address}\`;`,
            "    await ch.assertQueue(dlq, { durable: true });",
            `    await ch.bindQueue(dlq, "${topo.deadLetterExchange}", address);`,
            "    await ch.assertQueue(queue, {",
            "      durable: true,",
            `      deadLetterExchange: "${topo.deadLetterExchange}",`,
            "      deadLetterRoutingKey: address,",
            "    });",
            '    await ch.bindQueue(queue, address, "");',
            `    // The retry route: \`${topo.deadLetterExchange}\` hands a message published under`,
            `    // \`${topo.retryPrefix}<queue>\` back to this queue.  The broker ACL grants`,
            `    // \`${topo.deadLetterExchange}\`; it does not grant the default exchange, which would let`,
            "    // a service publish into any queue by name.",
            `    await ch.bindQueue(queue, "${topo.deadLetterExchange}", \`${topo.retryPrefix}\${queue}\`);`,
            "    await ch.prefetch(1);",
            "    const { consumerTag } = await ch.consume(queue, (msg) => {",
            "      if (!msg || sub.cancelled) return;",
            "      void (async () => {",
            "        let envelope: EventEnvelope;",
            "        try {",
            "          envelope = JSON.parse(msg.content.toString()) as EventEnvelope;",
            "        } catch {",
            "          // Malformed body: no retry can fix it — park immediately.",
            "          ch.nack(msg, false, false);",
            '          baseLogger.warn({ event: "channel_dead_lettered", address, error: "malformed envelope" });',
            "          return;",
            "        }",
            "        try {",
            "          await handler(envelope);",
            "          ch.ack(msg);",
            "        } catch (err) {",
            `          const attempts = Number(msg.properties.headers?.["${RUNTIME_HEADERS.deliveryAttempts}"] ?? 0) + 1;`,
            "          const error = err instanceof Error ? err.message : String(err);",
            "          if (attempts >= CHANNEL_MAX_ATTEMPTS) {",
            "            // nack without requeue routes through the queue's DLX",
            `            // into ${topo.deadLetterQueuePrefix}<address> — parked, not lost.`,
            "            ch.nack(msg, false, false);",
            "            baseLogger.warn({",
            '              event: "channel_dead_lettered",',
            "              address,",
            "              type: envelope.type,",
            "              id: envelope.id,",
            "              attempts,",
            "              error,",
            "            });",
            "          } else {",
            "            // Bounded retry: republish with the attempt header and",
            "            // ack the original (immediate nack-requeue would hot-loop).",
            `            ch.publish("${topo.deadLetterExchange}", \`${topo.retryPrefix}\${queue}\`, msg.content, {`,
            "              persistent: true,",
            `              headers: { ...msg.properties.headers, "${RUNTIME_HEADERS.deliveryAttempts}": attempts },`,
            "            });",
            "            ch.ack(msg);",
            "          }",
            "        }",
            "      })();",
            "    });",
            "    consumerTags.push(consumerTag);",
            "  };",
            "  /** Redial with capped exponential backoff and re-attach every",
            "   *  subscription; runs once at a time, until it succeeds or the",
            "   *  transport closes. */",
            "  const reconnect = async (): Promise<void> => {",
            "    if (reconnecting) return;",
            "    reconnecting = true;",
            `    let delay = ${CHANNEL_RECONNECT.baseDelayMs};`,
            "    for (let attempt = 1; !closing; attempt++) {",
            "      try {",
            "        const ch = await channel();",
            "        for (const sub of subscriptions) if (!sub.cancelled) await attach(ch, sub);",
            '        baseLogger.info({ event: "channel_reconnected", transport: "rabbitmq", attempts: attempt });',
            "        break;",
            "      } catch {",
            "        forget();",
            "        await new Promise((r) => setTimeout(r, delay));",
            `        delay = Math.min(delay * 2, ${CHANNEL_RECONNECT.maxDelayMs});`,
            "      }",
            "    }",
            "    reconnecting = false;",
            "  };",
            "  return {",
            "    async publish(address, envelope) {",
            "      const ch = await channel();",
            '      await ch.assertExchange(address, "fanout", { durable: true });',
            '      ch.publish(address, "", Buffer.from(JSON.stringify(envelope)), {',
            "        persistent: true,",
            '        contentType: "application/json",',
            "      });",
            "    },",
            "    async subscribe(address, group, handler) {",
            "      // The queue name IS the consumer group: replicas of one",
            "      // deployable share it and compete; other deployables bind",
            "      // their own queue to the same exchange (fan-out across",
            "      // deployables, one-of-N within).",
            "      const sub: Subscription = { address, queue: group ?? address, handler, cancelled: false };",
            "      subscriptions.push(sub);",
            "      await attach(await channel(), sub);",
            "      return () => {",
            "        sub.cancelled = true;",
            "      };",
            "    },",
            "    async close() {",
            "      closing = true;",
            "      try {",
            "        const ch = chPromise ? await chPromise : null;",
            "        for (const tag of consumerTags) await ch?.cancel(tag);",
            "        await ch?.close();",
            "        const conn = connPromise ? await connPromise : null;",
            "        await conn?.close();",
            "      } catch {",
            "        // Already closed / never connected — shutdown is best-effort.",
            "      }",
            "    },",
            "  };",
            "}",
          ]
        : []),
      ...(hasKafka
        ? [
            "",
            "/** Kafka driver — kafkajs over the log (design §4 topology): one",
            " * topic per channel address; per-partition ordering with partition",
            ` * key = \`${DELIVERY_ENVELOPE.attr.partitionKey}\` ?? envelope id; consumption always rides a`,
            " * consumer GROUP — the deployable's group realises broadcast",
            " * ACROSS deployables (each group replays the whole log) and",
            " * competition WITHIN one (replicas share it).  Offsets commit",
            " * after the handler resolves.  Dead-letter v1 (design §4): a",
            " * failed or malformed record parks onto `<address>.dlq` and the",
            " * offset advances — logged and kept, never a hot-loop. */",
            "export function createKafkaTransport(url: string): ChannelTransport {",
            "  // `kafka://user:pass@host:port[,host2:port2]` — userinfo (when",
            "  // present) becomes SASL/PLAIN; a credential-less URL",
            "  // stays on PLAINTEXT, the pre-auth contract.",
            '  const bare = url.replace(/^kafka:\\/\\//, "");',
            '  const at = bare.lastIndexOf("@");',
            "  const [userinfo, hosts] = at === -1 ? [null, bare] : [bare.slice(0, at), bare.slice(at + 1)];",
            '  const colon = userinfo?.indexOf(":") ?? -1;',
            "  const sasl =",
            "    userinfo !== null && colon !== -1",
            "      ? ({",
            '          mechanism: "plain" as const,',
            "          username: decodeURIComponent(userinfo.slice(0, colon)),",
            "          password: decodeURIComponent(userinfo.slice(colon + 1)),",
            "        } as const)",
            "      : undefined;",
            `  const kafka = new ${T.Kafka}({`,
            '    clientId: "app-channels",',
            '    brokers: hosts.split(","),',
            `    logLevel: ${T.logLevel}.NOTHING,`,
            "    ...(sasl ? { sasl } : {}),",
            "  });",
            `  let producerPromise: Promise<${TT.Producer}> | null = null;`,
            `  const producer = (): Promise<${TT.Producer}> => {`,
            "    producerPromise ??= (async () => {",
            "      const p = kafka.producer();",
            "      await p.connect();",
            "      return p;",
            "    })();",
            "    return producerPromise;",
            "  };",
            `  const consumers: ${TT.Consumer}[] = [];`,
            "  // Idempotent topic ensure — subscribing to a not-yet-produced topic",
            "  // throws UNKNOWN_TOPIC_OR_PARTITION (consumers don't auto-create),",
            "  // so the first subscriber creates it with the broker's defaults.",
            "  const ensureTopic = async (topic: string): Promise<void> => {",
            "    const admin = kafka.admin();",
            "    await admin.connect();",
            "    try {",
            "      await admin.createTopics({ topics: [{ topic }], waitForLeaders: true });",
            "    } finally {",
            "      await admin.disconnect();",
            "    }",
            "  };",
            "  const park = async (address: string, raw: string, key: string | null): Promise<void> => {",
            "    const p = await producer();",
            "    await p.send({ topic: `${address}.dlq`, messages: [{ key, value: raw }] });",
            "  };",
            "  return {",
            "    async publish(address, envelope) {",
            "      const p = await producer();",
            "      await p.send({",
            "        topic: address,",
            `        messages: [{ key: envelope.${DELIVERY_ENVELOPE.attr.partitionKey} ?? envelope.id, value: JSON.stringify(envelope) }],`,
            "      });",
            "    },",
            "    async subscribe(address, group, handler, opts) {",
            "      const consumer = kafka.consumer({ groupId: group ?? address });",
            "      consumers.push(consumer);",
            "      await (async () => {",
            "        await ensureTopic(address);",
            "        await consumer.connect();",
            "        // A NEW group's start offset (D3): a work-queue channel",
            "        // (`retention: work`) starts at the earliest offset so events",
            "        // published before the group's first join are not lost; a",
            "        // `retention: log` channel starts at the latest.  A group with",
            "        // committed offsets resumes from them either way.",
            "        await consumer.subscribe({ topic: address, fromBeginning: opts?.fromBeginning === true });",
            "        await consumer.run({",
            "          eachMessage: async ({ message }) => {",
            '            const raw = message.value?.toString() ?? "";',
            "            const key = message.key ? message.key.toString() : null;",
            "            let envelope: EventEnvelope;",
            "            try {",
            "              envelope = JSON.parse(raw) as EventEnvelope;",
            "            } catch {",
            "              // Malformed record: no retry can fix it — park + advance.",
            "              await park(address, raw, key);",
            '              baseLogger.warn({ event: "channel_dead_lettered", address, error: "malformed envelope" });',
            "              return;",
            "            }",
            "            try {",
            "              await handler(envelope);",
            "            } catch (err) {",
            "              // v1 log + park: keep the partition moving (a raw retry",
            "              // would stall every record behind the poisoned one).",
            "              await park(address, raw, key);",
            "              baseLogger.warn({",
            '                event: "channel_dead_lettered",',
            "                address,",
            "                type: envelope.type,",
            "                id: envelope.id,",
            "                error: err instanceof Error ? err.message : String(err),",
            "              });",
            "            }",
            "          },",
            "        });",
            "      })().catch((err) => {",
            "        // A failed subscription must not crash the process — log it;",
            "        // the deployable keeps serving and operators see the event.",
            "        baseLogger.warn({",
            '          event: "channel_consume_failed",',
            "          address,",
            "          error: err instanceof Error ? err.message : String(err),",
            "        });",
            "      });",
            "      return () => {",
            "        void consumer.stop();",
            "      };",
            "    },",
            "    async close() {",
            "      try {",
            "        for (const c of consumers) await c.disconnect();",
            "        const p = producerPromise ? await producerPromise : null;",
            "        await p?.disconnect();",
            "      } catch {",
            "        // Already closed / never connected — shutdown is best-effort.",
            "      }",
            "    },",
            "  };",
            "}",
          ]
        : []),
      "",
      "// The deployable's wired bindings: broker address + consumer group per",
      "// channelSource, with the connection URL injected by compose/k8s as",
      "// CHANNEL_<NAME>_URL.",
      "export const CHANNEL_BINDINGS = [",
      ...unique.map(
        (b) =>
          `  { csName: ${JSON.stringify(b.csName)}, address: ${JSON.stringify(b.address)}, envVar: ${JSON.stringify(b.envVar)}, context: ${JSON.stringify(b.contextName)}, transport: ${JSON.stringify(b.transport)}, group: ${JSON.stringify(b.group)}, queue: ${b.delivery === "queue"}${hasKafka ? `, key: ${JSON.stringify(b.key ?? null)}, fromBeginning: ${brokerStartPosition(b) === "earliest"}` : ""}${hasFanOut ? `, fanOut: ${fansOut(b)}` : ""} },`,
      ),
      "] as const;",
      "",
      "/** One wired channel binding. */",
      "export type ChannelBinding = (typeof CHANNEL_BINDINGS)[number];",
      "",
      ...(relayedLossy.length > 0
        ? [
            "/** Channels the relay publishes to at most once. */",
            `const AT_MOST_ONCE: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(relayedLossy)});`,
            "",
          ]
        : []),
      "// event type -> broker address.  Ephemeral events publish inline in the",
      "// tee; durable (`work`) events pass through to the outbox and publish on",
      "// relay drain (design §5).",
      "export const CHANNEL_ROUTING: Record<string, string> = {",
      ...[...ephemeralRouting.entries()].map(([ev, addr]) => `  ${ev}: ${JSON.stringify(addr)},`),
      "};",
      "",
      "export const DURABLE_CHANNEL_ROUTING: Record<string, string> = {",
      ...[...durableRouting.entries()].map(([ev, addr]) => `  ${ev}: ${JSON.stringify(addr)},`),
      "};",
      "",
      ...(carriesOrigin
        ? [
            "/** The event origin as envelope extension attributes — an absent slot",
            " * is omitted, never sent as null (CloudEvents extensions are strings). */",
            "function originAttributes(",
            `  origin: ${TT.EventOrigin} | null,`,
            `): Pick<EventEnvelope, "${DELIVERY_ENVELOPE.attr.tenant}" | "${DELIVERY_ENVELOPE.attr.causedBy}" | "${DELIVERY_ENVELOPE.attr.sentFrom}"> {`,
            "  if (origin === null) return {};",
            "  return {",
            "    // Named on every tenant event: a consumer that finds none does not guess it.",
            `    ...(origin.tenant === null ? {} : { tenantid: origin.tenant }),`,
            "    // An unknown sender stays unknown to the next consumer.",
            `    ...(origin.tenant === null || origin.sentFrom === "" ? {} : { ${DELIVERY_ENVELOPE.attr.sentFrom}: origin.sentFrom ?? origin.tenant }),`,
            `    ...(origin.causedBy === null ? {} : { ${DELIVERY_ENVELOPE.attr.causedBy}: origin.causedBy }),`,
            "  };",
            "}",
            "",
            "/** The sources whose envelopes named no sending tenant, already logged. */",
            `const unnamedSenders = new ${jsGlobal("Set")}<string>();`,
            "",
            "/** The inverse: the origin a received envelope names, or null when it",
            " * names none (a producer without auth, a timer-raised event). */",
            `function originOf(envelope: EventEnvelope): ${TT.EventOrigin} | null {`,
            `  const { tenantid, ${DELIVERY_ENVELOPE.attr.causedBy}, ${DELIVERY_ENVELOPE.attr.sentFrom} } = envelope;`,
            `  if (tenantid === undefined && ${DELIVERY_ENVELOPE.attr.causedBy} === undefined) return null;`,
            "  if (tenantid !== undefined) {",
            "    // Sender unknown: no user of the envelope's is taken on trust.",
            `    if (${DELIVERY_ENVELOPE.attr.sentFrom} === undefined) {`,
            "      // Counted every time, logged once for each source: a mixed system would fill its log.",
            `      ${ref(tsNamed(obsModule("metrics"), "recordDomainFault"))}("${LogEvents.envelopeSenderUnknown.event}");`,
            "      if (!unnamedSenders.has(envelope.source)) {",
            "        unnamedSenders.add(envelope.source);",
            `        ${ref(tsNamed(obsModule("log"), "baseLogger"))}.${LogEvents.envelopeSenderUnknown.level}({ event: "${LogEvents.envelopeSenderUnknown.event}", tenant_context: tenantid, source: envelope.source, type: envelope.type, id: envelope.id });`,
            "      }",
            '      // "" is the unknown sender: no tenant has that id, so it is nobody\'s own.',
            `      return { tenant: tenantid, causedBy: null, sentFrom: "" };`,
            "    }",
            "    // Between two tenants only the system and the sending one cross.",
            `    if (${DELIVERY_ENVELOPE.attr.sentFrom} !== tenantid) return { tenant: tenantid, causedBy: null, actor: null, cause: null, sentFrom: ${DELIVERY_ENVELOPE.attr.sentFrom} };`,
            "  }",
            `  return { tenant: tenantid ?? null, causedBy: ${DELIVERY_ENVELOPE.attr.causedBy} ?? null };`,
            "}",
            "",
          ]
        : []),
      "let counter = 0;",
      // F-046: the event is destructured as the type it IS — no
      // `as unknown as` erasing it (the double-cast shape that hid F-019).
      // The rest is the event's own fields; widening it to the envelope's
      // `Record<string, unknown>` is an ordinary, checked assignment.
      "function envelopeFor(",
      `  event: ${TT.DomainEvent} & { readonly ${DELIVERY_ENVELOPE.eventIdKey}?: string; readonly ${DELIVERY_ENVELOPE.destinationKey}?: string; readonly ${DELIVERY_ENVELOPE.frameKey}?: boolean },`,
      "  address: string,",
      "): EventEnvelope {",
      `  const { type, ${DELIVERY_ENVELOPE.eventIdKey}, ${DELIVERY_ENVELOPE.destinationKey}: _destination, ${DELIVERY_ENVELOPE.frameKey}: _frame, ...fields } = event;`,
      "  const data: Record<string, unknown> = fields;",
      ...(dataEncoders.length === 0
        ? []
        : [
            "  // A datetime and a money cross the broker as a REST read spells them.",
            "  switch (event.type) {",
            ...dataEncoders,
            "  }",
          ]),
      hasKafka
        ? "  const binding = CHANNEL_BINDINGS.find((b) => b.address === address);"
        : '  const context = CHANNEL_BINDINGS.find((b) => b.address === address)?.context ?? "";',
      ...(hasKafka
        ? [
            '  const context = binding?.context ?? "";',
            "  const keyField = binding?.key;",
            "  const keyValue = keyField ? data[keyField] : undefined;",
          ]
        : []),
      "  counter += 1;",
      "  return {",
      '    specversion: "1.0",',
      "    // Relay-published events reuse their outbox row id — the stable",
      "    // consumer-side idempotency key across broker redeliveries.",
      `    id: ${DELIVERY_ENVELOPE.eventIdKey} ?? \`\${Date.now().toString(36)}-\${process.pid.toString(36)}-\${counter.toString(36)}\`,`,
      "    type: `${context}.${type}`,",
      `    source: \`${topo.sourcePrefix}/\${context}\`,`,
      `    time: ${tsEnvelopeInstant("new Date()")},`,
      '    datacontenttype: "application/json",',
      `    ${DELIVERY_ENVELOPE.attr.channel}: address,`,
      ...(carriesOrigin
        ? [
            sharedCarried.length === 0
              ? `    ...originAttributes(${T.currentEventOrigin}()),`
              : `    ...originAttributes(${JSON.stringify(sharedCarried)}.includes(type) ? ${T.orglessOrigin}(${T.currentEventOrigin}()) : ${T.currentEventOrigin}()),`,
          ]
        : []),
      ...(hasKafka
        ? [
            `    ...(keyValue === undefined || keyValue === null ? {} : { ${DELIVERY_ENVELOPE.attr.partitionKey}: String(keyValue) }),`,
          ]
        : []),
      "    data,",
      "  };",
      "}",
      "",
      "/** One shared transport per broker URL for the process (publisher tee +",
      " * consumer loop reuse the same connections).  `transportFor`, when given,",
      " * supplies every binding's transport instead and no broker URL is read —",
      " * the in-process stand-in, or an emulated broker. */",
      "export function createChannelTransports(",
      "  transportFor?: (binding: ChannelBinding) => ChannelTransport,",
      "): Map<string, ChannelTransport> {",
      "  const byUrl = new Map<string, ChannelTransport>();",
      "  const byEnv = new Map<string, ChannelTransport>();",
      "  for (const b of CHANNEL_BINDINGS) {",
      "    if (transportFor) {",
      "      byEnv.set(b.csName, transportFor(b));",
      "      continue;",
      "    }",
      "    const url = process.env[b.envVar];",
      "    if (!url) {",
      "      throw new Error(",
      "        `channel binding '${b.csName}' needs ${b.envVar} (the broker URL compose/k8s injects)`,",
      "      );",
      "    }",
      "    let t = byUrl.get(url);",
      "    if (!t) {",
      transportFactoryLine(hasRedis, hasRabbit, hasKafka),
      "      byUrl.set(url, t);",
      "    }",
      "    byEnv.set(b.csName, t);",
      "  }",
      "  return byEnv;",
      "}",
      "",
      "/** Close every distinct transport (producer-only shutdown; the consumer",
      " * loop's stop function closes them itself). */",
      "export async function closeChannelTransports(",
      "  transports: Map<string, ChannelTransport>,",
      "): Promise<void> {",
      `  await Promise.allSettled([...new ${jsGlobal("Set")}(transports.values())].map((t) => t.close()));`,
      "}",
      "",
      "function transportForAddress(",
      "  transports: Map<string, ChannelTransport>,",
      "  address: string,",
      "): ChannelTransport {",
      "  const binding = CHANNEL_BINDINGS.find((b) => b.address === address);",
      "  const t = binding ? transports.get(binding.csName) : undefined;",
      "  if (!t) throw new Error(`no transport wired for channel address ${address}`);",
      "  return t;",
      "}",
      "",
      "/** A relay publish the broker could not take: the outbox relay halts its",
      " * pass on it and backs off without spending the row's attempt. */",
      "export class BrokerUnavailableError extends Error {",
      "  constructor(cause: unknown) {",
      "    super(`broker unavailable: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });",
      '    this.name = "BrokerUnavailableError";',
      "  }",
      "}",
      "",
      "/** Producer tee — the delivery-uniformity rule (design §4): an event",
      " * carried by a broker-bound channel is PUBLISHED and not fanned out",
      " * locally; co-located consumers receive it through their subscription",
      " * exactly like remote ones.",
      " *",
      " * Two modes (design §5): on the request path (default) ephemeral events",
      " * publish inline while durable events pass to `inner` (the outbox",
      " * dispatcher captures them in the write tx); in relay mode the drained",
      " * durable rows publish here instead of re-entering the local chain. */",
      "export function channelPublishTee(",
      "  transports: Map<string, ChannelTransport>,",
      `  inner: ${TT.DomainEventDispatcher},`,
      "  opts: { fromRelay?: boolean } = {},",
      `): ${TT.DomainEventDispatcher} {`,
      "  return {",
      `    async dispatch(event: ${TT.DomainEvent}): Promise<void> {`,
      // A relayed channel row names the address it is published to; a relayed
      // listener row names no channel and re-enters the local chain.
      `      const destination = (event as { ${DELIVERY_ENVELOPE.destinationKey}?: string }).${DELIVERY_ENVELOPE.destinationKey};`,
      "      const durableAddress =",
      "        destination === undefined",
      "          ? DURABLE_CHANNEL_ROUTING[event.type]",
      "          : CHANNEL_BINDINGS.some((b) => b.address === destination)",
      "            ? destination",
      "            : undefined;",
      "      if (destination !== undefined && durableAddress === undefined) return inner.dispatch(event);",
      "      if (durableAddress) {",
      "        if (!opts.fromRelay) return inner.dispatch(event); // outbox captures; relay publishes",
      "        const envelope = envelopeFor(event, durableAddress);",
      "        try {",
      "          await transportForAddress(transports, durableAddress).publish(durableAddress, envelope);",
      "        } catch (err) {",
      ...(relayedLossy.length > 0
        ? [
            "          if (AT_MOST_ONCE.has(durableAddress)) {",
            "            baseLogger.warn({",
            '              event: "channel_publish_failed",',
            "              address: durableAddress,",
            "              type: event.type,",
            "              id: envelope.id,",
            "              error: err instanceof Error ? err.message : String(err),",
            "            });",
            "            return;",
            "          }",
          ]
        : []),
      "          // The relay halts its pass on this and spends no attempt.",
      "          throw new BrokerUnavailableError(err);",
      "        }",
      '        baseLogger.info({ event: "channel_published", address: durableAddress, type: event.type, id: envelope.id });',
      "        return;",
      "      }",
      "      const address = CHANNEL_ROUTING[event.type];",
      "      if (!address) return inner.dispatch(event);",
      "      const envelope = envelopeFor(event, address);",
      "      // An ephemeral channel is at-most-once and runs after the command",
      "      // committed: a broker that is down loses the envelope, never the",
      "      // command's answer.",
      "      try {",
      "        await transportForAddress(transports, address).publish(address, envelope);",
      "      } catch (err) {",
      "        baseLogger.warn({",
      '          event: "channel_publish_failed",',
      "          address,",
      "          type: event.type,",
      "          id: envelope.id,",
      "          error: err instanceof Error ? err.message : String(err),",
      "        });",
      "        return;",
      "      }",
      '      baseLogger.info({ event: "channel_published", address, type: event.type, id: envelope.id });',
      "    },",
      "    // The write-tx outbox capture passes straight through: the repository",
      "    // calls it inside its save transaction and the outbox dispatcher",
      "    // underneath writes the row on that tx handle (design §1).  Dropping it",
      "    // here would silently demote the durable path back to a second,",
      "    // post-commit transaction.",
      "    recordDurable: inner.recordDurable?.bind(inner),",
      "  };",
      "}",
      "",
      "/** The envelope id, carried alongside the decoded event as the",
      " * consumer-side idempotency marker.  It is NOT a declared field of any",
      " * event, so it is typed on the way in rather than cast past the type",
      " * system — the reactor reads it back off this exact shape. */",
      `type ${consumedType}<E extends ${TT.DomainEvent}> = E & { readonly ${DELIVERY_ENVELOPE.eventIdKey}: string };`,
      "",
      "/** Per-event-type wire decoders — the typed inverse of the envelope",
      " * `data` the producer publishes.",
      " *",
      " * `envelope.data` came off `JSON.parse`, so every field whose JSON form",
      " * differs from its host form arrives in the WRONG one: a `datetime` is an",
      " * ISO-8601 string where the domain field is a `Date`, a `money` a decimal",
      " * string where the field is a `Decimal`.  Spreading that into a",
      " * `DomainEvent` behind a cast type-checks and then fails at the first",
      " * `.toISOString()` — inside the CONSUMER, at warn level, with an",
      " * ephemeral envelope that has no outbox, no retry and no DLQ behind it.",
      " *",
      " * Each decoder is therefore written against the event's DECLARED type:",
      " * the `unknown` is narrowed to the wire form and then converted, and the",
      " * annotated return type makes the compiler check that it landed on the",
      " * host form.  A decoder that stopped at the wire form does not build. */",
      "const CHANNEL_EVENT_DECODERS: Record<",
      "  string,",
      `  ((data: Record<string, unknown>, eventId: string) => ${consumedType}<${TT.DomainEvent}>) | undefined`,
      "> = {",
      ...carried.flatMap((ev) => [
        `  ${ev.name}: (data, eventId): ${consumedType}<${refType(tsNamed(barrel("events"), ev.name))}> => ({`,
        `    type: ${JSON.stringify(ev.name)},`,
        ...ev.fields.map((f) => `    ${f.name}: ${decodeField("data", f, TS_WIRE_DECODE, vos)},`),
        `    ${DELIVERY_ENVELOPE.eventIdKey}: eventId,`,
        "  }),",
      ]),
      "};",
      "",
      "/** Decode one received envelope into a typed event, or `null` when this",
      " * deployable has no decoder for that type (an envelope on an address it",
      " * subscribes but a type it does not carry).  Never a partial event: the",
      " * caller refuses the message rather than dispatching a half-built one. */",
      "export function decodeChannelEvent(",
      "  type: string,",
      "  data: Record<string, unknown>,",
      "  eventId: string,",
      `): ${consumedType}<${TT.DomainEvent}> | null {`,
      "  const decode = CHANNEL_EVENT_DECODERS[type];",
      "  return decode ? decode(data, eventId) : null;",
      "}",
      "",
      "/** Consumer loop — subscribes every wired address (competing-consumer",
      " * group on `queue` channels, broadcast otherwise) and dispatches received",
      " * envelopes into the given (in-process) dispatcher, so reactors and",
      " * event-triggered creates run identically for local and remote events.",
      " * The envelope id rides along as the idempotency marker.",
      " *",
      " * Awaited, not fired-and-forgotten: it resolves once every binding is",
      " * subscribed, so the caller can hold `serve()` — and therefore /ready —",
      " * until the consumer is genuinely listening. */",
      "export async function startChannelConsumers(",
      "  transports: Map<string, ChannelTransport>,",
      `  dispatcher: ${TT.DomainEventDispatcher},`,
      queues
        ? "  /** Writes the listener rows of a durably carried event; false when it has none. */"
        : null,
      queues ? "  queue?: (event: DomainEvent, id: string) => Promise<boolean>," : null,
      "): Promise<() => Promise<void>> {",
      "  const unsubs: Array<() => void> = [];",
      "  for (const b of CHANNEL_BINDINGS) {",
      "    const t = transports.get(b.csName);",
      "    if (!t) continue;",
      "    unsubs.push(",
      hasKafka
        ? // Kafka consumption always rides the deployable's group (design
          // §4: per-deployable groups realise broadcast across deployables).
          '      await t.subscribe(b.address, b.queue || (b.transport as string) === "kafka" ? b.group : null, async (envelope) => {'
        : "      await t.subscribe(b.address, b.queue ? b.group : null, async (envelope) => {",
      '        const bare = envelope.type.includes(".") ? envelope.type.slice(envelope.type.indexOf(".") + 1) : envelope.type;',
      "        // Typed decode, not a cast: `envelope.data` is JSON and the",
      "        // event's fields are not.  `decodeChannelEvent` is the only",
      "        // thing standing between the wire and the domain here, so an",
      "        // envelope it cannot decode is REFUSED loudly rather than",
      "        // dispatched half-built (an ephemeral channel has no redelivery,",
      "        // so a quiet drop here is a permanent one).",
      "        const event = decodeChannelEvent(bare, envelope.data, envelope.id);",
      "        if (event === null) {",
      "          baseLogger.error({",
      '            event: "channel_consume_failed",',
      "            address: b.address,",
      "            type: envelope.type,",
      "            id: envelope.id,",
      '            error: "no decoder for this event type; envelope discarded",',
      "          });",
      "          return;",
      "        }",
      // A fanned-out event reaches the browsers from the replica's own group.
      hasFanOut
        ? "        const delivered = b.fanOut ? { ...event, __streamed: true } : event;"
        : null,
      ...consumeLines({ carriesOrigin, queues, streamsQueued, hasFanOut }),
      "        baseLogger.info({",
      '          event: "channel_consumed",',
      "          address: b.address,",
      "          type: envelope.type,",
      "          id: envelope.id,",
      ...(hasKafka
        ? [
            `          ...(envelope.${DELIVERY_ENVELOPE.attr.partitionKey} ? { key: envelope.${DELIVERY_ENVELOPE.attr.partitionKey} } : {}),`,
          ]
        : []),
      "        });",
      hasKafka ? "      }, { fromBeginning: b.fromBeginning })," : "      }),",
      "    );",
      ...(hasFanOut
        ? [
            "    if (!b.fanOut) continue;",
            "    unsubs.push(",
            `      await t.subscribe(b.address, \`\${b.group}.browsers.\${${ref(tsNamed("node:crypto", "randomUUID"))}()}\`, async (envelope) => {`,
            '        const bare = envelope.type.includes(".") ? envelope.type.slice(envelope.type.indexOf(".") + 1) : envelope.type;',
            "        const event = decodeChannelEvent(bare, envelope.data, envelope.id);",
            "        // An envelope with no decoder is reported by the listeners' consumer.",
            "        if (event === null) return;",
            carriesOrigin
              ? `        await ${T.runAsEventOrigin}(originOf(envelope), async () => ${ref(tsNamed(NODE_MODULES.realtime, "publishRealtime"))}(event));`
              : `        ${ref(tsNamed(NODE_MODULES.realtime, "publishRealtime"))}(event);`,
            "      }),",
            "    );",
          ]
        : []),
      "  }",
      "  return async () => {",
      "    for (const u of unsubs) u();",
      `    await Promise.allSettled([...new ${jsGlobal("Set")}(transports.values())].map((t) => t.close()));`,
      "  };",
      "}",
    ) + "\n"
  );
}
