import { DELIVERY_ENVELOPE } from "../../ir/plan/delivery.js";
import type { EventIR, ValueObjectIR } from "../../ir/types/loom-ir.js";
import { lines } from "../../util/code-builder.js";
import { pythonIdent } from "../../util/naming.js";
import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import {
  type BrokerBinding,
  brokerStartPosition,
  topologyOf,
  uniqueBindings,
} from "../_channels/bindings.js";
import { CHANNEL_CONSUMER } from "../_channels/delivery-policy.js";
import { pyModule, pyRef } from "../_imports/python.js";
import { ref } from "../_imports/symbol.js";
import { pyEnvelopeInstant } from "./codec-spelling.js";
import { fromPayload, type PyVoFields, toPayload } from "./dispatch-builder.js";
import { eventImportLines, PYM } from "./layout.js";
import { PY } from "./py-symbols.js";

/** The transport symbols, written as markers so each import is derived from
 *  the driver code that uses it. */
const C = {
  asyncio: ref(pyModule("asyncio")),
  Awaitable: pyRef("collections.abc", "Awaitable"),
  Callable: pyRef("collections.abc", "Callable"),
  unquote: pyRef("urllib.parse", "unquote"),
  aio_pika: ref(pyModule("aio_pika")),
  aioredis: ref(pyModule("redis.asyncio", "aioredis")),
  AbstractChannel: pyRef("aio_pika.abc", "AbstractChannel"),
  AbstractIncomingMessage: pyRef("aio_pika.abc", "AbstractIncomingMessage"),
  AbstractRobustConnection: pyRef("aio_pika.abc", "AbstractRobustConnection"),
  AIOKafkaConsumer: pyRef("aiokafka", "AIOKafkaConsumer"),
  AIOKafkaProducer: pyRef("aiokafka", "AIOKafkaProducer"),
  AIOKafkaAdminClient: pyRef("aiokafka.admin", "AIOKafkaAdminClient"),
  NewTopic: pyRef("aiokafka.admin", "NewTopic"),
  TopicAlreadyExistsError: pyRef("aiokafka.errors", "TopicAlreadyExistsError"),
  AsyncSession: pyRef("sqlalchemy.ext.asyncio", "AsyncSession"),
  engine: pyRef(PYM.dbEngine, "engine"),
} as const;

// ---------------------------------------------------------------------------
// `app/host/channels.py` — the broker transport module (M-T4.4 slices 2b + 7a +
// 8a, the Python leg of the Hono reference driver in
// src/generator/typescript/emit/channels.ts).  Emitted only when the
// deployable wires a broker-bound channelSource via `channels:`;
// channel-less projects stay byte-identical.  The kafka arm (8a): aiokafka
// (Apache-2.0, asyncio-native) — one topic per address, partition key =
// `partitionkey` ?? envelope id, consumption always on the deployable's group,
// offset commit after the handler resolves, dead-letter v1 park onto
// `<address>.dlq`.
//
// Carries the CloudEvents 1.0 envelope (same field pin —
// src/util/channels.ts), the redis.asyncio pub/sub driver
// (`broadcast`/`ephemeral` against the compose-provisioned Valkey sidecar),
// the aio-pika RabbitMQ driver (`queue`/`ephemeral`+`work`, design §4
// topology: durable fanout exchange per address, one durable queue per
// consuming deployable — replicas compete — manual ack, bounded retry, DLX
// `<namespace>.dlx` → `<namespace>.dlq.<address>` parking), the producer publish half of
// the delivery-uniformity rule (design §4: a broker-routed event is
// PUBLISHED, not fanned out locally — the tee itself lives in
// app/host/dispatch.py's `make_dispatcher`), and the consumer side feeding
// received envelopes into the same in-process dispatcher local reactors use.
//
// Producer path split (design §5): `publish_event` (the inline tee half)
// only routes EPHEMERAL events; durable (`work`) events fall through to the
// outbox dispatcher and are published by the relay on drain via
// `publish_event_from_relay`, with the outbox row id as the envelope id —
// the stable consumer-side idempotency key across broker redeliveries.
//
// Wire parity with the Hono driver: envelope `data` is keyed by the DSL
// field names (Hono events carry them verbatim; the Python dataclasses are
// snake_case, so the codec arms map both directions), datetimes travel as
// ISO-8601 strings, money as decimal strings.
// ---------------------------------------------------------------------------

/** The per-binding driver pick in `init_channel_transports` — a direct
 *  assignment when one driver is wired, a transport-discriminated
 *  if/elif/else when several are (the last wired driver in
 *  kafka → rabbitmq → redis order is the fallback arm, so the pre-kafka
 *  two-driver output stays byte-identical). */
function transportPickLines(hasRedis: boolean, hasRabbit: boolean, hasKafka: boolean): string {
  const drivers: [string, string][] = [];
  if (hasKafka) drivers.push(["kafka", "KafkaChannelTransport"]);
  if (hasRabbit) drivers.push(["rabbitmq", "RabbitChannelTransport"]);
  if (hasRedis) drivers.push(["redis", "RedisChannelTransport"]);
  const last = drivers[drivers.length - 1];
  if (!last) throw new Error("buildPyChannelsFile called with no wired broker transport");
  if (drivers.length === 1) return `            transport = ${last[1]}(url)`;
  const out: string[] = [];
  for (const [i, [transport, cls]] of drivers.slice(0, -1).entries()) {
    out.push(
      `            ${i === 0 ? "if" : "elif"} binding["transport"] == ${JSON.stringify(transport)}:`,
      `                transport = ${cls}(url)`,
    );
  }
  out.push("            else:", `                transport = ${last[1]}(url)`);
  return lines(...out);
}

export function buildPyChannelsFile(
  bindings: BrokerBinding[],
  /** The carried events' IRs (foreign ones already resolved system-wide by
   *  the orchestrator) — drives the envelope (de)serialiser arms. */
  carriedEvents: EventIR[],
  /** True when a hosted workflow reactor subscribes to a carried event —
   *  gates the consumer side (a pure producer ships publish-only). */
  hasChannelConsumers: boolean,
  /** True when THIS deployable publishes durable events from its outbox
   *  relay — gates the relay publisher. */
  hasDurable = false,
  /** The value objects in scope (hosted + the foreign-event closure) — a
   *  carried VO is encoded as a DSL-keyed record and rebuilt on decode. */
  valueObjects: readonly ValueObjectIR[] = [],
  /** The deployable carries auth: every envelope carries the raising frame's
   *  EVENT ORIGIN (`tenantid` / `causedby`, ruling D1)
   *  and the consumer delivers each event inside the system principal of
   *  that origin (`app.platform.auth.user.event_origin_frame`). */
  carriesOrigin = false,
  /** The consumer parks the envelope id on `_current_event_id` for the
   *  dispatch it runs: a consumer claims in the inbox, or the relay publishes
   *  the same carrier.  Defaults to `hasDurable`. */
  parksEventId = hasDurable,
): string {
  const topo = topologyOf(bindings);
  const vos: PyVoFields = new Map(valueObjects.map((v) => [v.name, v.fields] as const));
  const unique = uniqueBindings(bindings);
  const hasRedis = unique.some((b) => b.transport === "redis");
  const hasRabbit = unique.some((b) => b.transport === "rabbitmq");
  const hasKafka = unique.some((b) => b.transport === "kafka");
  // event type -> address, split by durability (design §5): ephemeral events
  // publish inline in the tee; durable (`work`) events ride the outbox relay.
  // First-by-declaration within each tier, mirroring the in-process
  // dispatcher's routing rule.
  const ephemeralRouting = new Map<string, string>();
  const durableRouting = new Map<string, string>();
  for (const b of unique) {
    const target = b.retention === "ephemeral" ? ephemeralRouting : durableRouting;
    for (const ev of b.events) {
      if (!target.has(ev)) target.set(ev, b.address);
    }
  }
  const routed = new Set([...ephemeralRouting.keys(), ...durableRouting.keys()]);
  const carried = carriedEvents.filter((e) => routed.has(e.name));
  const toArms = carried.flatMap((ev, i) => [
    `    ${i === 0 ? "if" : "elif"} isinstance(event, ${ev.name}):`,
    `        return {${ev.fields.map((f) => `"${f.name}": ${toPayload(`event.${pythonIdent(f.name)}`, f.type, vos)}`).join(", ")}}`,
  ]);
  const fromArms = carried.flatMap((ev, i) => [
    `    ${i === 0 ? "if" : "elif"} event_type == "${ev.name}":`,
    `        return ${ev.name}(${ev.fields.map((f) => `${pythonIdent(f.name)}=${fromPayload(f.name, f.type, vos)}`).join(", ")})`,
  ]);
  const codec = lines(
    "def _event_to_data(event: DomainEvent) -> dict[str, object]:",
    ...toArms,
    `    raise ValueError(f"event not carried by a wired channel: {type(event).__name__}")`,
    "",
    "",
    "def _event_from_data(event_type: str, payload: dict[str, object]) -> DomainEvent:",
    ...fromArms,
    `    raise ValueError(f"unknown carried event type: {event_type}")`,
  );

  const eventNames = carried.map((e) => e.name).sort();

  const transportNames = [
    ...(hasRedis ? ["RedisChannelTransport"] : []),
    ...(hasRabbit ? ["RabbitChannelTransport"] : []),
    ...(hasKafka ? ["KafkaChannelTransport"] : []),
  ];
  const transportUnion =
    transportNames.length > 1 ? `"${transportNames.join(" | ")}"` : (transportNames[0] ?? "");

  return lines(
    `"""Broker channel transport (channels.md).  Auto-generated.`,
    "",
    hasRabbit && hasRedis && !hasKafka
      ? "Redis/Valkey pub/sub and RabbitMQ queues carry CloudEvents 1.0"
      : hasKafka && transportNames.length > 1
        ? "The wired broker transports carry CloudEvents 1.0"
        : hasKafka
          ? "Kafka topics (design §4 topology) carry CloudEvents 1.0"
          : hasRabbit
            ? "RabbitMQ queues (design §4 topology) carry CloudEvents 1.0"
            : "Redis/Valkey pub/sub carries CloudEvents 1.0",
    "envelopes between deployables; the consumer side feeds received events",
    "into the same in-process dispatcher local reactors use.  The publish",
    "half of the delivery-uniformity tee lives here (`publish_event`); the",
    `tee itself wraps \`make_dispatcher\` in ${PYM.dispatch}.`,
    `"""`,
    "",
    "import json",
    "import os",
    "from datetime import UTC, datetime",
    // `get_message` narrows redis-py's Any-typed pubsub surface with `cast`
    // in every shape; the consumer block adds the envelope-field narrows.
    "from typing import cast",
    "",
    "from uuid6 import uuid7",
    "",
    ...eventImportLines({ domainEvent: true, events: eventNames }),
    `from ${PYM.obsLog} import log`,
    "",
    "# The deployable's wired bindings: broker address per channelSource, with",
    "# the connection URL injected by compose/k8s as CHANNEL_<NAME>_URL.",
    "# `group` is the durable queue the deployable's replicas COMPETE on for",
    "# `queue` channels (design §4: one queue per consuming deployable).",
    hasKafka
      ? // The kafka rows also carry the channel's partition-key field
        // (`key:`, "" when undeclared) — kafka partitions by its value.
        "CHANNEL_BINDINGS: list[dict[str, str]] = ["
      : "CHANNEL_BINDINGS: list[dict[str, str]] = [",
    ...unique.map(
      (b) =>
        `    {"cs_name": ${JSON.stringify(b.csName)}, "address": ${JSON.stringify(b.address)}, "env_var": ${JSON.stringify(b.envVar)}, "context": ${JSON.stringify(b.contextName)}, "transport": ${JSON.stringify(b.transport)}, "group": ${JSON.stringify(b.group)}${hasKafka ? `, "key": ${JSON.stringify(b.key ?? "")}, "offset_reset": ${JSON.stringify(brokerStartPosition(b))}` : ""}},`,
    ),
    "]",
    "",
    "# event type -> broker address (first carrying broker-bound channel,",
    "# mirroring the in-process dispatcher's first-by-declaration rule).",
    "# Ephemeral events publish inline in the tee; durable (`work`) events",
    "# pass through to the outbox and publish on relay drain (design §5).",
    "CHANNEL_ROUTING: dict[str, str] = {",
    ...[...ephemeralRouting.entries()].map(([ev, addr]) => `    "${ev}": ${JSON.stringify(addr)},`),
    "}",
    "",
    "DURABLE_CHANNEL_ROUTING: dict[str, str] = {",
    ...[...durableRouting.entries()].map(([ev, addr]) => `    "${ev}": ${JSON.stringify(addr)},`),
    "}",
    "",
    "",
    codec,
    "",
    "",
    ...(hasRedis
      ? [
          "class RedisChannelTransport:",
          `    """Redis (Valkey) driver — pub/sub over redis.asyncio.  A dedicated`,
          "    connection is required for subscribe mode by the redis protocol.",
          `    """`,
          "",
          "    def __init__(self, url: str) -> None:",
          `        self._pub = ${C.aioredis}.Redis.from_url(url)`,
          "        self._sub = self._pub.pubsub()",
          "        self._addresses: list[str] = []",
          "",
          "    async def publish(self, address: str, envelope: dict[str, object]) -> None:",
          "        await self._pub.publish(address, json.dumps(envelope))",
          "",
          "    async def subscribe(self, *addresses: str) -> None:",
          "        self._addresses.extend(addresses)",
          "        await self._sub.subscribe(*addresses)",
          "",
          "    async def resubscribe(self) -> None:",
          '        """Replace the pub/sub connection and subscribe every address again —',
          "        a restarted broker has forgotten the subscriptions, and the old",
          '        connection is dead."""',
          "        try:",
          "            await self._sub.aclose()",
          "        except Exception:  # noqa: BLE001 — the old connection may already be gone",
          "            pass",
          "        self._sub = self._pub.pubsub()",
          "        if self._addresses:",
          "            await self._sub.subscribe(*self._addresses)",
          "",
          "    @property",
          "    def addresses(self) -> str:",
          '        return ",".join(self._addresses)',
          "",
          '    async def get_message(self, timeout: float) -> "dict[str, object] | None":',
          "        # redis-py's pubsub surface is Any-typed; narrow at the boundary.",
          "        message = await self._sub.get_message(ignore_subscribe_messages=True, timeout=timeout)",
          '        return cast("dict[str, object] | None", message)',
          "",
          "    async def close(self) -> None:",
          "        await self._sub.aclose()",
          "        await self._pub.aclose()",
          "",
          "",
        ]
      : []),
    ...(hasRabbit
      ? [
          "# Bounded per-message retries before a poisoned message parks in the",
          "# DLQ (mirrors the outbox relay's max_attempts).",
          `CHANNEL_MAX_ATTEMPTS = ${CHANNEL_CONSUMER.maxAttempts}`,
          "",
          "# The rabbit consumer callback contract (subscribe's handler param).",
          `ChannelEnvelopeHandler = ${C.Callable}[[dict[str, object]], ${C.Awaitable}[None]]`,
          "",
          "",
          "class RabbitChannelTransport:",
          `    """RabbitMQ driver — aio-pika over AMQP 0-9-1 (design §4 topology):`,
          "    a durable fanout exchange per channel address; one durable queue per",
          "    consuming deployable (the consumer group) so replicas compete;",
          "    manual ack; a failed handler republishes with an attempt header up",
          `    to CHANNEL_MAX_ATTEMPTS, then parks via DLX \`${topo.deadLetterExchange}\` into`,
          `    \`${topo.deadLetterQueuePrefix}<address>\`.`,
          `    """`,
          "",
          "    def __init__(self, url: str) -> None:",
          "        self._url = url",
          `        self._conn: "${C.AbstractRobustConnection} | None" = None`,
          `        self._ch: "${C.AbstractChannel} | None" = None`,
          "",
          `    async def _channel(self) -> ${C.AbstractChannel}:`,
          "        if self._conn is None:",
          `            self._conn = await ${C.aio_pika}.connect_robust(self._url)`,
          "        if self._ch is None:",
          "            self._ch = await self._conn.channel()",
          "            await self._ch.set_qos(prefetch_count=1)",
          "        return self._ch",
          "",
          "    async def publish(self, address: str, envelope: dict[str, object]) -> None:",
          "        ch = await self._channel()",
          "        exchange = await ch.declare_exchange(",
          `            address, ${C.aio_pika}.ExchangeType.FANOUT, durable=True`,
          "        )",
          "        await exchange.publish(",
          `            ${C.aio_pika}.Message(`,
          "                body=json.dumps(envelope).encode(),",
          '                content_type="application/json",',
          `                delivery_mode=${C.aio_pika}.DeliveryMode.PERSISTENT,`,
          "            ),",
          '            routing_key="",',
          "        )",
          "",
          "    async def subscribe(",
          "        self,",
          "        address: str,",
          "        group: str,",
          "        handler: ChannelEnvelopeHandler,",
          "    ) -> None:",
          "        # The queue name IS the consumer group: replicas of one deployable",
          "        # share it and compete; other deployables bind their own queue to",
          "        # the same exchange (fan-out across deployables, one-of-N within).",
          "        ch = await self._channel()",
          "        exchange = await ch.declare_exchange(",
          `            address, ${C.aio_pika}.ExchangeType.FANOUT, durable=True`,
          "        )",
          `        dlx = await ch.declare_exchange("${topo.deadLetterExchange}", ${C.aio_pika}.ExchangeType.DIRECT, durable=True)`,
          `        dlq = await ch.declare_queue(f"${topo.deadLetterQueuePrefix}{address}", durable=True)`,
          "        await dlq.bind(dlx, routing_key=address)",
          "        queue = await ch.declare_queue(",
          "            group,",
          "            durable=True,",
          "            arguments={",
          `                "x-dead-letter-exchange": "${topo.deadLetterExchange}",`,
          '                "x-dead-letter-routing-key": address,',
          "            },",
          "        )",
          '        await queue.bind(exchange, routing_key="")',
          `        # The retry route: ${topo.deadLetterExchange} hands a message published under`,
          `        # ${topo.retryPrefix}<queue> back to this queue (the broker ACL grants`,
          `        # ${topo.deadLetterExchange}, not the default exchange).`,
          `        await queue.bind(dlx, routing_key=f"${topo.retryPrefix}{group}")`,
          "",
          `        async def _on_message(message: ${C.AbstractIncomingMessage}) -> None:`,
          "            try:",
          '                envelope = cast("dict[str, object]", json.loads(message.body))',
          "            except Exception:  # noqa: BLE001 — malformed body: no retry can fix it",
          "                # nack without requeue routes through the queue's DLX into",
          `                # ${topo.deadLetterQueuePrefix}<address> — parked, not lost.`,
          "                await message.reject(requeue=False)",
          '                log("warn", "channel_dead_lettered", address=address, error="malformed envelope")',
          "                return",
          "            try:",
          "                await handler(envelope)",
          "                await message.ack()",
          "            except Exception as exc:  # noqa: BLE001 — bounded retry, then park",
          "                headers = dict(message.headers or {})",
          `                attempts = int(cast("int | str", headers.get("${RUNTIME_HEADERS.deliveryAttempts}", 0))) + 1`,
          "                if attempts >= CHANNEL_MAX_ATTEMPTS:",
          "                    await message.reject(requeue=False)",
          "                    log(",
          '                        "warn",',
          '                        "channel_dead_lettered",',
          "                        address=address,",
          '                        type=str(envelope.get("type")),',
          '                        id=str(envelope.get("id")),',
          "                        attempts=attempts,",
          "                        error=str(exc),",
          "                    )",
          "                else:",
          "                    # Bounded retry: republish with the attempt header and ack",
          "                    # the original (immediate nack-requeue would hot-loop).",
          `                    headers["${RUNTIME_HEADERS.deliveryAttempts}"] = attempts`,
          "                    await dlx.publish(",
          `                        ${C.aio_pika}.Message(`,
          "                            body=message.body,",
          '                            content_type="application/json",',
          `                            delivery_mode=${C.aio_pika}.DeliveryMode.PERSISTENT,`,
          "                            headers=headers,",
          "                        ),",
          `                        routing_key=f"${topo.retryPrefix}{group}",`,
          "                    )",
          "                    await message.ack()",
          "",
          "        await queue.consume(_on_message)",
          "",
          "    async def close(self) -> None:",
          "        if self._ch is not None:",
          "            await self._ch.close()",
          "        if self._conn is not None:",
          "            await self._conn.close()",
          "",
          "",
        ]
      : []),
    ...(hasKafka
      ? [
          ...(hasRabbit
            ? []
            : [
                "# The consumer callback contract (subscribe's handler param).",
                `ChannelEnvelopeHandler = ${C.Callable}[[dict[str, object]], ${C.Awaitable}[None]]`,
                "",
                "",
              ]),
          "class KafkaChannelTransport:",
          `    """Kafka driver — aiokafka over the log (design §4 topology): one`,
          "    topic per channel address; per-partition ordering with partition",
          `    key = \`${DELIVERY_ENVELOPE.attr.partitionKey}\` ?? envelope id; consumption always rides the`,
          "    deployable's consumer GROUP (broadcast ACROSS deployables — each",
          "    group replays the whole log — and competition WITHIN one).",
          "    Offsets commit after the handler resolves.  Dead-letter v1",
          "    (design §4): a failed or malformed record parks onto",
          "    `<address>.dlq` and the offset advances — logged and kept, never",
          "    a hot-loop.",
          `    """`,
          "",
          "    def __init__(self, url: str) -> None:",
          "        # `kafka://user:pass@host:port[,host2]` — userinfo (when present)",
          "        # becomes SASL/PLAIN; a credential-less URL stays on",
          "        # PLAINTEXT, the pre-auth contract.",
          '        bare = url.removeprefix("kafka://")',
          '        creds, _, hosts = bare.rpartition("@")',
          "        self._bootstrap = hosts",
          "        self._sasl: dict[str, object] = {}",
          "        if creds:",
          '            user, _, password = creds.partition(":")',
          "            self._sasl = {",
          '                "security_protocol": "SASL_PLAINTEXT",',
          '                "sasl_mechanism": "PLAIN",',
          `                "sasl_plain_username": ${C.unquote}(user),`,
          `                "sasl_plain_password": ${C.unquote}(password),`,
          "            }",
          `        self._producer: "${C.AIOKafkaProducer} | None" = None`,
          `        self._consumers: list[${C.AIOKafkaConsumer}] = []`,
          `        self._tasks: list["${C.asyncio}.Task[None]"] = []`,
          "",
          `    async def _get_producer(self) -> ${C.AIOKafkaProducer}:`,
          "        if self._producer is None:",
          `            self._producer = ${C.AIOKafkaProducer}(bootstrap_servers=self._bootstrap, **self._sasl)`,
          "            await self._producer.start()",
          "        return self._producer",
          "",
          "    async def _ensure_topic(self, topic: str) -> None:",
          "        # Subscribing to a not-yet-produced topic stalls the group join;",
          "        # idempotently create it (3 partitions / rf 1 — the compose",
          "        # sidecar's defaults; an existing topic keeps its own shape).",
          `        admin = ${C.AIOKafkaAdminClient}(bootstrap_servers=self._bootstrap, **self._sasl)`,
          "        await admin.start()",
          "        try:",
          "            await admin.create_topics(",
          `                [${C.NewTopic}(name=topic, num_partitions=3, replication_factor=1)]`,
          "            )",
          `        except ${C.TopicAlreadyExistsError}:`,
          "            pass",
          "        finally:",
          "            await admin.close()",
          "",
          "    async def publish(self, address: str, envelope: dict[str, object]) -> None:",
          "        producer = await self._get_producer()",
          `        key = str(envelope.get("${DELIVERY_ENVELOPE.attr.partitionKey}") or envelope["id"])`,
          "        await producer.send_and_wait(",
          "            address, json.dumps(envelope).encode(), key=key.encode()",
          "        )",
          "",
          '    async def _park(self, address: str, raw: bytes, key: "bytes | None") -> None:',
          "        producer = await self._get_producer()",
          '        await producer.send_and_wait(f"{address}.dlq", raw, key=key)',
          "",
          "    async def subscribe(",
          "        self,",
          "        address: str,",
          "        group: str,",
          "        handler: ChannelEnvelopeHandler,",
          '        offset_reset: str = "latest",',
          "    ) -> None:",
          "        await self._ensure_topic(address)",
          "        # A NEW group's start offset (D3): a work-queue channel starts at",
          "        # the earliest offset so events published before the group's",
          "        # first join are not lost; a log channel starts at the latest.",
          "        # A group with committed offsets resumes from them either way.",
          `        consumer = ${C.AIOKafkaConsumer}(`,
          "            address,",
          "            bootstrap_servers=self._bootstrap,",
          "            **self._sasl,",
          "            group_id=group,",
          "            enable_auto_commit=False,",
          "            auto_offset_reset=offset_reset,",
          "        )",
          "        await consumer.start()",
          "        self._consumers.append(consumer)",
          "",
          "        async def _run() -> None:",
          "            async for message in consumer:",
          '                raw = cast(bytes, message.value or b"")',
          '                key = cast("bytes | None", message.key)',
          "                try:",
          '                    envelope = cast("dict[str, object]", json.loads(raw))',
          "                except Exception:  # noqa: BLE001 — malformed record: park + advance",
          "                    await self._park(address, raw, key)",
          '                    log("warn", "channel_dead_lettered", address=address, error="malformed envelope")',
          "                    await consumer.commit()",
          "                    continue",
          "                try:",
          "                    await handler(envelope)",
          "                except Exception as exc:  # noqa: BLE001 — v1 log + park keeps the partition moving",
          "                    await self._park(address, raw, key)",
          "                    log(",
          '                        "warn",',
          '                        "channel_dead_lettered",',
          "                        address=address,",
          '                        type=str(envelope.get("type")),',
          '                        id=str(envelope.get("id")),',
          "                        error=str(exc),",
          "                    )",
          "                # Offset commits after the handler resolves (or the record",
          "                # parked) — at-least-once with the envelope id as the",
          "                # consumer-side dedup key.",
          "                await consumer.commit()",
          "",
          `        self._tasks.append(${C.asyncio}.create_task(_run()))`,
          "",
          "    async def close(self) -> None:",
          "        for task in self._tasks:",
          "            task.cancel()",
          "        for consumer in self._consumers:",
          "            await consumer.stop()",
          "        if self._producer is not None:",
          "            await self._producer.stop()",
          "",
          "",
        ]
      : []),
    "# One shared transport per broker URL for the process (publisher tee and",
    "# consumer side reuse the same connections), keyed by channelSource name.",
    `_transports: dict[str, ${transportUnion}] = {}`,
    "",
    "",
    "def init_channel_transports() -> None:",
    `    by_url: dict[str, ${transportUnion}] = {}`,
    "    for binding in CHANNEL_BINDINGS:",
    '        url = os.environ.get(binding["env_var"])',
    "        if not url:",
    "            raise RuntimeError(",
    "                f\"channel binding '{binding['cs_name']}' needs {binding['env_var']} \"",
    '                "(the broker URL compose/k8s injects)"',
    "            )",
    "        transport = by_url.get(url)",
    "        if transport is None:",
    transportPickLines(hasRedis, hasRabbit, hasKafka),
    "            by_url[url] = transport",
    '        _transports[binding["cs_name"]] = transport',
    "",
    "",
    "async def close_channel_transports() -> None:",
    "    for transport in {id(t): t for t in _transports.values()}.values():",
    "        await transport.close()",
    "    _transports.clear()",
    "",
    "",
    ...(carriesOrigin
      ? [
          "# Envelope extension attribute -> event-origin key (ruling D1).",
          "_ORIGIN_ATTRIBUTES: tuple[tuple[str, str], ...] = (",
          '    ("tenantid", "tenant"),',
          `    ("${DELIVERY_ENVELOPE.attr.causedBy}", "causedBy"),`,
          ")",
          "",
          "",
          ...(hasChannelConsumers
            ? [
                "def _origin_of(envelope: dict[str, object]) -> dict[str, object] | None:",
                '    """The event origin a received envelope names, or None (a producer',
                '    without auth, a timer-raised event)."""',
                "    origin: dict[str, object] = {",
                "        key: envelope[attr] for attr, key in _ORIGIN_ATTRIBUTES if isinstance(envelope.get(attr), str)",
                "    }",
                "    return origin or None",
                "",
                "",
              ]
            : []),
        ]
      : []),
    "def _envelope_for(",
    '    event: DomainEvent, address: str, event_id: "str | None" = None',
    ") -> dict[str, object]:",
    ...(hasKafka
      ? [
          '    binding = next((b for b in CHANNEL_BINDINGS if b["address"] == address), None)',
          '    context = binding["context"] if binding else ""',
          "    data = _event_to_data(event)",
          "    envelope: dict[str, object] = {",
        ]
      : [
          '    context = next((b["context"] for b in CHANNEL_BINDINGS if b["address"] == address), "")',
          carriesOrigin ? "    envelope: dict[str, object] = {" : "    return {",
        ]),
    '        "specversion": "1.0",',
    "        # Relay-published (durable) events reuse their outbox row id — the",
    "        # stable consumer-side idempotency key across broker redeliveries.",
    '        "id": event_id if event_id is not None else str(uuid7()),',
    '        "type": f"{context}.{event.type}",',
    `        "source": f"${topo.sourcePrefix}/{context}",`,
    `        "time": ${pyEnvelopeInstant("datetime.now(UTC)")},`,
    '        "datacontenttype": "application/json",',
    `        "${DELIVERY_ENVELOPE.attr.channel}": address,`,
    ...(hasKafka ? ['        "data": data,'] : ['        "data": _event_to_data(event),']),
    "    }",
    ...(hasKafka
      ? [
          `    # The channel's \`key:\` field value rides as \`${DELIVERY_ENVELOPE.attr.partitionKey}\` — kafka's`,
          "    # partition key (design §4), so one aggregate's events keep order.",
          '    key_field = binding["key"] if binding else ""',
          "    key_value = data.get(key_field) if key_field else None",
          "    if key_value is not None:",
          `        envelope["${DELIVERY_ENVELOPE.attr.partitionKey}"] = str(key_value)`,
        ]
      : []),
    ...(carriesOrigin
      ? [
          "    # The raising frame's event origin (ruling D1) — the consumer's",
          "    # reactor runs as the system principal of this tenant.",
          `    origin = ${PY.current_event_origin}()`,
          "    if origin is not None:",
          "        for attr, key in _ORIGIN_ATTRIBUTES:",
          "            value = origin.get(key)",
          "            if value is not None:",
          "                envelope[attr] = value",
        ]
      : []),
    ...(hasKafka || carriesOrigin ? ["    return envelope"] : []),
    "",
    "",
    "async def _publish_to(address: str, envelope: dict[str, object], event_type: str) -> None:",
    '    binding = next((b for b in CHANNEL_BINDINGS if b["address"] == address), None)',
    '    transport = _transports.get(binding["cs_name"]) if binding else None',
    "    if transport is None:",
    '        raise RuntimeError(f"no transport wired for channel address {address}")',
    "    await transport.publish(address, envelope)",
    '    log("info", "channel_published", address=address, type=event_type, id=envelope["id"])',
    "",
    "",
    "async def publish_event(event: DomainEvent) -> bool:",
    `    """The publish half of the delivery-uniformity rule (design §4): an`,
    "    EPHEMERAL broker-routed event is published — co-located consumers",
    "    receive it through their subscription, never a local shortcut.",
    "    Returns False for everything else: unrouted events fall through to the",
    "    in-process dispatch, and durable (`work`) events fall through to the",
    "    outbox dispatcher, publishing on relay drain instead (design §5).",
    `    """`,
    "    address = CHANNEL_ROUTING.get(event.type)",
    "    if address is None:",
    "        return False",
    "    envelope = _envelope_for(event, address)",
    "    # An ephemeral channel is at-most-once and publishes after the command",
    "    # committed: a broker that is down loses the envelope, never the",
    "    # command's answer.",
    "    try:",
    "        await _publish_to(address, envelope, event.type)",
    "    except Exception as err:  # noqa: BLE001 — any transport failure",
    '        log("warn", "channel_publish_failed", address=address, type=event.type, id=envelope["id"], error=str(err))',
    "    return True",
    ...(hasDurable
      ? [
          "",
          "",
          "async def publish_event_from_relay(event: DomainEvent, event_id: str) -> bool:",
          `    """Design §5, the relay half of the producer split: a drained durable`,
          "    outbox row whose channel is broker-bound publishes here, carrying its",
          "    outbox row id as the envelope id (the consumer-side idempotency key).",
          "    Rows on non-broker durable channels return False and stay on the",
          "    local redelivery path.",
          `    """`,
          "    address = DURABLE_CHANNEL_ROUTING.get(event.type)",
          "    if address is None:",
          "        return False",
          "    try:",
          "        await _publish_to(address, _envelope_for(event, address, event_id), event.type)",
          "    except Exception as err:  # noqa: BLE001 — any transport failure",
          "        # The relay halts its pass on this and spends no attempt.",
          "        raise BrokerUnavailable(str(err)) from err",
          "    return True",
          "",
          "",
          "class BrokerUnavailable(Exception):",
          `    """A relay publish the broker could not take: the outbox relay halts`,
          "    its pass on it and backs off without spending the row's attempt.",
          `    """`,
        ]
      : []),
    ...(hasChannelConsumers
      ? [
          "",
          "",
          "async def _consume_one(envelope: dict[str, object]) -> None:",
          `    # Deferred import: ${PYM.dispatch} imports this module for the tee, so`,
          "    # the reverse edge must not exist at module-load time.",
          ...(parksEventId
            ? [`    from ${PYM.dispatch} import InProcessDispatcher, _current_event_id`]
            : [`    from ${PYM.dispatch} import InProcessDispatcher`]),
          "",
          '    full_type = cast(str, envelope["type"])',
          '    bare = full_type.split(".", 1)[-1]',
          '    event = _event_from_data(bare, cast("dict[str, object]", envelope["data"]))',
          ...(parksEventId
            ? [
                "    # The envelope id rides in as the delivery id: every consumer that",
                "    # claims in the inbox claims it, so a redelivery applies once.",
                '    token = _current_event_id.set(cast(str, envelope["id"]))',
                "    try:",
                `        async with ${C.AsyncSession}(${C.engine}) as session:`,
                ...(carriesOrigin
                  ? [
                      `            with ${PY.event_origin_frame}(_origin_of(envelope)):`,
                      "                await InProcessDispatcher(session).dispatch(event)",
                    ]
                  : ["            await InProcessDispatcher(session).dispatch(event)"]),
                "            await session.commit()",
                "    finally:",
                "        _current_event_id.reset(token)",
              ]
            : [
                `    async with ${C.AsyncSession}(${C.engine}) as session:`,
                ...(carriesOrigin
                  ? [
                      `        with ${PY.event_origin_frame}(_origin_of(envelope)):`,
                      "            await InProcessDispatcher(session).dispatch(event)",
                    ]
                  : ["        await InProcessDispatcher(session).dispatch(event)"]),
                "        await session.commit()",
              ]),
          "    log(",
          '        "info",',
          '        "channel_consumed",',
          `        address=cast(str, envelope["${DELIVERY_ENVELOPE.attr.channel}"]),`,
          "        type=full_type,",
          '        id=cast(str, envelope["id"]),',
          ...(hasKafka
            ? [
                `        **({"key": cast(str, envelope["${DELIVERY_ENVELOPE.attr.partitionKey}"])} if "${DELIVERY_ENVELOPE.attr.partitionKey}" in envelope else {}),`,
              ]
            : []),
          "    )",
          ...(hasRedis
            ? [
                "",
                "",
                "async def _consume_redis_raw(raw: object) -> None:",
                '    await _consume_one(cast("dict[str, object]", json.loads(cast(bytes, raw))))',
              ]
            : []),
          "",
          "",
          "async def _run_channel_consumers() -> None:",
          `    """Consumer side: subscribes every wired address (competing-consumer`,
          "    group on `queue` channels, broadcast otherwise) and dispatches",
          "    received envelopes into the in-process dispatcher, so reactors and",
          "    event-triggered creates run identically for local and remote events.",
          `    """`,
          ...(hasRedis
            ? [
                "    subscribed: set[int] = set()",
                "    transports: list[RedisChannelTransport] = []",
              ]
            : []),
          "    for binding in CHANNEL_BINDINGS:",
          '        transport = _transports[binding["cs_name"]]',
          ...(hasRedis && (hasRabbit || hasKafka)
            ? [
                ...(hasKafka
                  ? [
                      "        if isinstance(transport, KafkaChannelTransport):",
                      "            await transport.subscribe(",
                      '                binding["address"], binding["group"], _consume_one, offset_reset=binding["offset_reset"]',
                      "            )",
                      "            continue",
                    ]
                  : []),
                ...(hasRabbit
                  ? [
                      "        if isinstance(transport, RabbitChannelTransport):",
                      '            await transport.subscribe(binding["address"], binding["group"], _consume_one)',
                      "            continue",
                    ]
                  : []),
                "        if id(transport) not in subscribed:",
                "            subscribed.add(id(transport))",
                "            transports.append(transport)",
                '        await transport.subscribe(binding["address"])',
              ]
            : hasRabbit || hasKafka
              ? [
                  // rabbit and kafka share the (address, group, handler)
                  // subscribe shape; kafka additionally takes the new-group
                  // start offset (D3), so a mixed rabbit+kafka deployable
                  // branches on the driver.
                  ...(hasKafka && hasRabbit
                    ? [
                        "        if isinstance(transport, KafkaChannelTransport):",
                        "            await transport.subscribe(",
                        '                binding["address"], binding["group"], _consume_one, offset_reset=binding["offset_reset"]',
                        "            )",
                        "            continue",
                        '        await transport.subscribe(binding["address"], binding["group"], _consume_one)',
                      ]
                    : hasKafka
                      ? [
                          "        await transport.subscribe(",
                          '            binding["address"], binding["group"], _consume_one, offset_reset=binding["offset_reset"]',
                          "        )",
                        ]
                      : [
                          '        await transport.subscribe(binding["address"], binding["group"], _consume_one)',
                        ]),
                ]
              : [
                  "        if id(transport) not in subscribed:",
                  "            subscribed.add(id(transport))",
                  "            transports.append(transport)",
                  '        await transport.subscribe(binding["address"])',
                ]),
          ...(hasRedis
            ? [
                "    _subscribed.set()",
                "    backoff = 0.5",
                "    while True:",
                "        for transport in transports:",
                "            try:",
                "                message = await transport.get_message(timeout=0.25)",
                "                backoff = 0.5",
                "            except Exception as exc:  # noqa: BLE001 — a broker restart must not end the subscriber",
                "                log(",
                '                    "warn",',
                '                    "channel_consume_failed",',
                "                    address=transport.addresses,",
                "                    error=str(exc),",
                "                )",
                `                await ${C.asyncio}.sleep(backoff)`,
                "                backoff = min(backoff * 2, 30.0)",
                "                try:",
                "                    await transport.resubscribe()",
                "                except Exception as exc2:  # noqa: BLE001 — retried on the next pass",
                "                    log(",
                '                        "warn",',
                '                        "channel_consume_failed",',
                "                        address=transport.addresses,",
                "                        error=str(exc2),",
                "                    )",
                "                continue",
                "            if message is None:",
                "                continue",
                "            try:",
                '                await _consume_redis_raw(message["data"])',
                "            except Exception as exc:  # noqa: BLE001 — keep the subscription alive",
                '                raw_addr = message.get("channel")',
                "                addr = raw_addr.decode() if isinstance(raw_addr, bytes) else str(raw_addr)",
                "                log(",
                '                    "warn",',
                '                    "channel_consume_failed",',
                "                    address=addr,",
                "                    error=str(exc),",
                "                )",
              ]
            : hasKafka && !hasRabbit
              ? [
                  "    _subscribed.set()",
                  "    # aiokafka consumption runs in per-consumer tasks; keep this task",
                  "    # alive so cancellation on shutdown tears the group down with it.",
                  `    await ${C.asyncio}.Event().wait()`,
                ]
              : [
                  "    _subscribed.set()",
                  "    # aio-pika consumption is callback-driven; keep the task alive so",
                  "    # cancellation on shutdown tears the subscriptions down with it.",
                  `    await ${C.asyncio}.Event().wait()`,
                ]),
          "",
          "",
          // Readiness ordering: the lifespan must not reach `yield` — which is
          // what makes uvicorn start accepting requests — until every binding is
          // actually subscribed.  A bare `create_task` only SCHEDULES the
          // coroutine, so the port could open with no consumer attached, and an
          // ephemeral pub/sub envelope published into that window is dropped by
          // the broker and never redelivered (java: #2350, elixir/dotnet: #2386).
          `_subscribed = ${C.asyncio}.Event()`,
          "",
          "",
          `async def start_channel_consumers() -> "${C.asyncio}.Task[None]":`,
          `    task = ${C.asyncio}.create_task(_run_channel_consumers())`,
          `    waiter = ${C.asyncio}.create_task(_subscribed.wait())`,
          `    done, _pending = await ${C.asyncio}.wait(`,
          `        {task, waiter}, return_when=${C.asyncio}.FIRST_COMPLETED`,
          "    )",
          "    if task in done:",
          "        # Subscribing failed (or returned early); surface it at boot",
          "        # rather than waiting on an event that will never be set.",
          "        waiter.cancel()",
          "        task.result()",
          "    return task",
        ]
      : []),
    "",
  );
}
