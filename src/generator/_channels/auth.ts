// Broker service-to-service auth — dev-credential derivation (M-T4.4
// design §7).
//
// v1 stance: broker-level, per-deployable credentials; envelope claims stay
// observability-only (consumers authorize by their OWN scoping, never by
// envelope fields).  Credentials ride the existing `CHANNEL_<NAME>_URL`
// env var — the one seam every driver already consumes — so production
// overrides the URL (secret-classified in the k8s chart) and the drivers
// need no second credential channel:
//
// - redis:    `redis://:<pass>@<svc>:6379` — single credential v1
//             (`requirepass`; ACL-per-service deferred).
// - rabbitmq: `amqp://<user>:<pass>@<svc>:5672/loom` — one vhost `loom`,
//             one user per deployable, permissions scoped to its
//             compiler-known exchanges/queues (definitions.json).
// - kafka:    `kafka://<user>:<pass>@<svc>:9092` — SASL/PLAIN per
//             deployable (topic ACLs deferred); each driver parses the
//             userinfo into its SASL config.  A URL WITHOUT userinfo keeps
//             the driver on plain PLAINTEXT — the pre-auth contract, which
//             is what the native e2e harnesses still use.
//
// The dev credentials are DETERMINISTIC (generation is pure/idempotent —
// the same stance as the compose `POSTGRES_PASSWORD: postgres` dev
// default): they secure the compose-internal network's brokers against
// credential-less access and give each deployable a distinct identity, and
// they are exactly as overridable as every other compose env value.

import type { DeclaredSystemIR } from "../../ir/types/loom-ir.js";
import { consumedEvents, contextsByName } from "../../ir/util/channel-consumption.js";
import { eventKey } from "../../ir/util/event-key.js";
import { type BrokerTopology, brokerTopology } from "../../util/channels.js";
import { sha256 } from "../../util/sha256.js";
import { systemNamespace } from "../../util/system-namespace.js";
import { type BrokerBinding, brokerChannelBindings } from "./bindings.js";
import { RABBIT_DECLARE } from "./delivery-policy.js";

/** The broker names (vhost, dead-letter topology) one deployable uses. */
function topologyFor(sys: DeclaredSystemIR, deployableName: string): BrokerTopology {
  return brokerTopology(systemNamespace(sys.name), deployableName);
}

const slug = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** Deterministic dev password for the broker `storageName` grants
 *  `user` — `dev-<storage>` for the broker-wide redis credential
 *  (user "") or `dev-<storage>-<user>` for a per-deployable one. */
export function devPassword(storageName: string, user = ""): string {
  return user === "" ? `dev-${slug(storageName)}` : `dev-${slug(storageName)}-${user}`;
}

/** Gives the password one broker storage grants `user`.  Compose uses
 *  {@link devPassword}; the chart passes a template expression, since a dev
 *  password is public and must not reach a cluster. */
export type BrokerPassword = (storageName: string, user?: string) => string;

/** The per-deployable broker username — the deployable's service slug (the
 *  same name its compose service and database already use). */
export function brokerUser(deployableName: string): string {
  return slug(deployableName);
}

/** RabbitMQ `password_hash` for definitions.json —
 *  base64(salt ++ sha256(salt ++ utf8(password))), the
 *  `rabbit_password_hashing_sha256` scheme.  The 4-byte salt is fixed
 *  ("SALT"): definitions are generated deterministically and these are dev
 *  credentials (see module header). */
export function rabbitPasswordHash(password: string): string {
  const salt = new Uint8Array([0x53, 0x41, 0x4c, 0x54]);
  const pw = new TextEncoder().encode(password);
  const salted = new Uint8Array(salt.length + pw.length);
  salted.set(salt);
  salted.set(pw, salt.length);
  const digest = sha256(salted);
  const out = new Uint8Array(salt.length + digest.length);
  out.set(salt);
  out.set(digest, salt.length);
  // btoa is browser-global; Buffer is Node-only — build base64 by hand so
  // this stays runnable in both (the playground imports the toolchain).
  let bin = "";
  for (const b of out) bin += String.fromCharCode(b);
  return typeof btoa === "function" ? btoa(bin) : Buffer.from(out).toString("base64");
}

/** The RabbitMQ permission regex for one deployable on the `loom` vhost —
 *  an exact-match alternation over its compiler-known resources: the
 *  channel exchanges (`<namespace>.<ctx>.<channel>`), its group queues
 *  (`<address>.<deployable>`), and its own dead-letter topology
 *  (`<namespace>.dlx.<deployable>`, `<namespace>.dlq.<deployable>.<address>`).  Used for configure/write/read
 *  alike: the split per AMQP operation is finer than v1 needs, and the
 *  name scope is what keeps one service out of another's queues. */
/** The credentialed broker URL one deployable's binding rides in compose —
 *  see the module header for the per-transport scheme. */
export function brokerUrl(
  binding: BrokerBinding,
  deployableName: string,
  svc: string,
  password: BrokerPassword = devPassword,
): string {
  const user = brokerUser(deployableName);
  const pass = password(binding.storageName, user);
  switch (binding.transport) {
    case "redis":
      return `redis://:${password(binding.storageName)}@${svc}:6379`;
    case "rabbitmq":
      return `amqp://${user}:${pass}@${svc}:5672/${binding.topology.vhost}`;
    case "kafka":
      return `kafka://${user}:${pass}@${svc}:9092`;
  }
}

/** One deployable's grant on one broker storage — the unit both the
 *  RabbitMQ definitions renderer and the Kafka JAAS line consume. */
export interface BrokerGrant {
  deployableName: string;
  user: string;
  password: string;
  /** Channel addresses the deployable binds on this storage. */
  addresses: string[];
  /** Its consumer groups on this storage (`<address>.<deployable>`). */
  groups: string[];
}

/** Per-deployable grants for one broker storage, in deployable order. */
export function brokerGrants(sys: DeclaredSystemIR, storageName: string): BrokerGrant[] {
  const out: BrokerGrant[] = [];
  for (const d of sys.deployables) {
    const bindings = brokerChannelBindings(d, sys).filter((b) => b.storageName === storageName);
    if (bindings.length === 0) continue;
    const user = brokerUser(d.name);
    out.push({
      deployableName: d.name,
      user,
      password: devPassword(storageName, user),
      addresses: [...new Set(bindings.map((b) => b.address))].sort(),
      groups: [...new Set(bindings.map((b) => b.group))].sort(),
    });
  }
  return out;
}

/** Where a RabbitMQ broker container finds its generated definitions: a
 *  `conf.d` drop-in that loads the definitions file.  Compose and the
 *  Kubernetes manifests mount the same two files at the same paths. */
export const RABBIT_DEFINITIONS_MOUNT = {
  confFile: "10-definitions.conf",
  confPath: "/etc/rabbitmq/conf.d/10-definitions.conf",
  definitionsFile: "definitions.json",
  definitionsPath: "/etc/rabbitmq/definitions.json",
  confContent: "# Auto-generated.\nload_definitions = /etc/rabbitmq/definitions.json\n",
} as const;

/** RabbitMQ definitions.json for one broker storage: the `loom` vhost, one
 *  user per deployable (salted-SHA-256 password hash), and permissions
 *  scoped to each deployable's compiler-known resources (§7 — the
 *  derivable ACL).  Loaded at boot via `load_definitions`, which also
 *  suppresses the image's default open `guest` account. */
export function renderRabbitDefinitions(
  sys: DeclaredSystemIR,
  storageName: string,
  password?: BrokerPassword,
): string {
  const grants = brokerGrants(sys, storageName);
  const vhost = systemNamespace(sys.name);
  const { exchanges, queues, bindings } = rabbitTopology(sys, storageName);
  return `${JSON.stringify(
    {
      vhosts: [{ name: vhost }],
      users: grants.map((g) => ({
        name: g.user,
        // The broker hashes a plain password itself when it imports the file.
        ...(password
          ? { password: password(storageName, g.user) }
          : {
              password_hash: rabbitPasswordHash(g.password),
              hashing_algorithm: "rabbit_password_hashing_sha256",
            }),
        tags: [],
      })),
      permissions: grants.map((g) => {
        const own = rabbitPermissionRegex(
          topologyFor(sys, g.deployableName),
          g.addresses,
          g.groups,
        );
        return { user: g.user, vhost, configure: own, write: own, read: own };
      }),
      exchanges,
      queues,
      bindings,
    },
    null,
    2,
  )}\n`;
}

/** A queue a deployable consumes a RabbitMQ channel from, the address it is bound to,
 *  and the broker it is on: two storages can carry the same address. */
export interface RabbitConsumerQueue {
  queue: string;
  address: string;
  broker: string;
  /** The consuming deployable, whose dead-letter exchange the queue uses. */
  deployableName: string;
}

export function rabbitConsumerQueues(sys: DeclaredSystemIR): RabbitConsumerQueue[] {
  const ctxByName = contextsByName(sys);
  const queues: RabbitConsumerQueue[] = [];
  for (const d of sys.deployables) {
    const consumed = consumedEvents(d, ctxByName);
    for (const b of brokerChannelBindings(d, sys))
      if (
        b.transport === "rabbitmq" &&
        b.events.some((e) => consumed.has(eventKey(b.contextName, e)))
      )
        queues.push({
          queue: b.group,
          address: b.address,
          broker: b.storageName,
          deployableName: d.name,
        });
  }
  return queues;
}

/** The RabbitMQ topology this storage needs, declared UP FRONT in the
 *  definitions file rather than left to whichever client connects first.
 *
 *  Each consuming deployable's client already declares its own queue at boot
 *  — but a fanout exchange only copies to the queues bound AT PUBLISH TIME, so
 *  anything published before a consumer's first boot goes nowhere.  Measured
 *  against a live stack: with the consumer not yet started, the producer's
 *  `ClaimApproved` left the outbox marked delivered (`dispatched = t`) and
 *  existed in no queue and no dead-letter queue.  That is a lost event on a
 *  `retention: work` channel, whose entire promise is at-least-once — and the
 *  ordinary deploy order (producer up first) is enough to trigger it.
 *
 *  The shapes here MUST match what the clients assert, or the first client to
 *  connect gets `PRECONDITION_FAILED` on the redeclare and the channel dies
 *  instead of merely losing a message.  Pinned against the node emitter
 *  (`typescript/emit/channels.ts`) and cross-checked with java's
 *  (`java/emit/channels.ts`): fanout+durable per address, one durable
 *  consumer queue per consuming deployable carrying the two dead-letter
 *  arguments, and beside it that deployable's dead-letter queue for the address,
 *  bound to its own direct `<namespace>.dlx.<deployable>` by the address as
 *  routing key.
 *
 *  Only deployables that actually CONSUME get a queue: `brokerChannelBindings`
 *  emits a group name for every listed channelSource, producer side included,
 *  and a durable queue bound to a fanout that nothing drains grows without
 *  bound.  `consumedEvents` is the same derivation
 *  `loom.deployable-channel-unrelated` reads. */
function rabbitTopology(
  sys: DeclaredSystemIR,
  storageName: string,
): {
  exchanges: ({ name: string; vhost: string; type: string } & typeof RABBIT_DECLARE.exchange & {
      arguments: Record<string, string>;
    })[];
  queues: ({ name: string; vhost: string } & typeof RABBIT_DECLARE.queue & {
      arguments: Record<string, string>;
    })[];
  bindings: {
    source: string;
    vhost: string;
    destination: string;
    destination_type: string;
    routing_key: string;
  }[];
} {
  const vhost = systemNamespace(sys.name);
  const addresses = new Set<string>();
  for (const d of sys.deployables)
    for (const b of brokerChannelBindings(d, sys))
      if (b.storageName === storageName && b.transport === "rabbitmq") addresses.add(b.address);
  // Keyed by queue name, so a deployable consuming two channels contributes two
  // distinct queues and neither is emitted twice.
  const consumers = [
    ...new Map(
      rabbitConsumerQueues(sys)
        .filter((q) => q.broker === storageName)
        .map((q) => [q.queue, q] as const),
    ).values(),
  ]
    .sort((a, b) => a.queue.localeCompare(b.queue))
    .map((q) => ({ ...q, topo: topologyFor(sys, q.deployableName) }));
  if (addresses.size === 0) return { exchanges: [], queues: [], bindings: [] };
  const exchange = (name: string, type: string) => ({
    name,
    vhost,
    type,
    ...RABBIT_DECLARE.exchange,
    arguments: {},
  });
  const queue = (name: string, args: Record<string, string> = {}) => ({
    name,
    vhost,
    ...RABBIT_DECLARE.queue,
    arguments: args,
  });
  const binding = (source: string, destination: string, routing_key: string) => ({
    source,
    vhost,
    destination,
    destination_type: "queue",
    routing_key,
  });
  const exchanges = [
    // One dead-letter exchange per consuming deployable, which alone may write to it.
    ...[...new Set(consumers.map((c) => c.topo.deadLetterExchange))]
      .sort()
      .map((name) => exchange(name, "direct")),
    ...[...addresses].sort().map((name) => exchange(name, "fanout")),
  ];
  const queues = [
    ...consumers.map((c) => queue(`${c.topo.deadLetterQueuePrefix}${c.address}`)),
    ...consumers.map((c) =>
      queue(c.queue, {
        "x-dead-letter-exchange": c.topo.deadLetterExchange,
        "x-dead-letter-routing-key": c.address,
      }),
    ),
  ];
  const bindings = [
    ...consumers.map((c) =>
      binding(c.topo.deadLetterExchange, `${c.topo.deadLetterQueuePrefix}${c.address}`, c.address),
    ),
    // Fanout ignores the routing key; the clients bind with "" and the
    // definitions must say the same or the binding is a DIFFERENT one.
    ...consumers.map((c) => binding(c.address, c.queue, "")),
    // The bounded-retry route: a consumer republishes a failed delivery to its
    // own dead-letter exchange under `<namespace>.retry.<queue>`, which lands back
    // on its own queue — through an exchange the ACL grants, never the default one.
    ...consumers.map((c) =>
      binding(c.topo.deadLetterExchange, c.queue, rabbitRetryRoutingKey(c.topo, c.queue)),
    ),
  ];
  return { exchanges, queues, bindings };
}

/** The Kafka SASL/PLAIN JAAS line for the client listener — one
 *  `user_<name>="<pass>"` entry per granted deployable. */
export function kafkaJaasConfig(
  sys: DeclaredSystemIR,
  storageName: string,
  password: BrokerPassword = devPassword,
): string {
  const users = brokerGrants(sys, storageName)
    .map((g) => ` user_${g.user}="${password(storageName, g.user)}"`)
    .join("");
  return `org.apache.kafka.common.security.plain.PlainLoginModule required${users};`;
}

/** The routing key a consumer republishes a failed delivery under, on the
 *  dead-letter exchange, to retry it on its own queue (`queue` is the
 *  consumer group). */
export function rabbitRetryRoutingKey(topo: BrokerTopology, queue: string): string {
  return `${topo.retryPrefix}${queue}`;
}

export function rabbitPermissionRegex(
  topo: BrokerTopology,
  addresses: string[],
  groups: string[],
): string {
  // Addresses/groups are `[A-Za-z0-9._]` by construction (<namespace>.<Ctx>.<Name>
  // from identifier parts) — escaping the dots makes them regex-literal.
  const lit = (s: string): string => s.replace(/\./g, "\\.");
  const names = [
    lit(topo.deadLetterExchange),
    ...addresses.map(lit),
    ...addresses.map((a) => lit(`${topo.deadLetterQueuePrefix}${a}`)),
    ...groups.map(lit),
  ];
  return `^(${[...new Set(names)].sort().join("|")})$`;
}
