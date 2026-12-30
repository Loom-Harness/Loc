// Broker-binding resolution.
//
// The one decision tree every consumer of a deployable's `channels:` wiring
// shares: which of the deployable's channelSource bindings target a broker
// transport a shipped driver provisions, which channel/context each binds, the
// derived broker address + consumer group, and the carried event types.  Read
// by every backend's channel emitter, the per-deployable `channelPlan`, and the
// system compose renderer (sidecars + `CHANNEL_*_URL` env).  It is a plan
// fact (pure over the IR), so it lives in `src/ir/plan/`;
// `src/generator/_channels/bindings.ts` re-exports it for the emitters.

import {
  type BrokerTopology,
  brokerTopology,
  channelAddress,
  channelSourceEnvVar,
  consumerGroup,
  SHIPPED_COMBOS,
} from "../../util/channels.js";
import { systemNamespace } from "../../util/system-namespace.js";
import type { DeclaredSystemIR, DeployableIR } from "../types/loom-ir.js";
import { eventHomes, eventKey } from "../util/event-key.js";

/** The transports a shipped broker driver provisions. */
export type BrokerTransport = "redis" | "rabbitmq" | "kafka";

/** One broker-bound channel wiring on a deployable. */
export interface BrokerBinding {
  /** The `channelSource` declaration's name (the `channels:` list entry). */
  csName: string;
  /** Bare channel name (`cs.channelName`). */
  channelName: string;
  /** The channel's owning bounded context. */
  contextName: string;
  /** The bound `storage` instance name (the compose service). */
  storageName: string;
  /** Which driver realises the binding (from the storage's type). */
  transport: BrokerTransport;
  /** The channel's declared delivery semantics — the binding only picks the
   *  machinery that enforces them (design §4). */
  delivery: "broadcast" | "queue";
  retention: "ephemeral" | "log" | "work";
  /** The stack's broker names (exchanges, dead letters, vhost, event source). */
  topology: BrokerTopology;
  /** Derived broker address — `<namespace>.<context>.<channel>`. */
  address: string;
  /** The consumer group this deployable's replicas share on the channel —
   *  `<address>.<deployable>`.  Replicas compete within the group (`queue`);
   *  distinct deployables get distinct groups. */
  group: string;
  /** `CHANNEL_<NAME>_URL` — the env var carrying the broker URL. */
  envVar: string;
  /** The carried events by name, minus {@link namesakes}. */
  events: string[];
  /** The carried events whose name stands for another context's event on this
   *  deployable (`eventHomes`).  In the deployable's own view nothing listens to
   *  one, so a consumer passes over it; in the system as declared a listener may
   *  hear it by its context (`carriedEvents`).  Absent when there is none. */
  namesakes?: string[];
  /** The channel's declared partition/ordering key field (`key:`) — a
   *  field common to the carried events.  Kafka partitions by its value
   *  (`partitionkey` ?? envelope id, design §4); other transports ignore it. */
  key?: string;
}

/** Every event `b`'s channel carries, by key, whichever names its system uses. */
export const carriedEvents = (
  b: Pick<BrokerBinding, "contextName" | "events" | "namesakes">,
): string[] => [...b.events, ...(b.namesakes ?? [])].map((e) => eventKey(b.contextName, e));

// The delivery/retention combos each shipped transport realises live in
// `src/util/channels.ts` (`SHIPPED_COMBOS`), so the language validator gates a
// compatible-but-not-yet-shipped binding off the same list this resolver
// skips on.

/** The deployable's broker-bound channel wirings across every shipped
 *  transport.  Unresolved names, non-broker storages, and not-yet-shipped
 *  delivery combos are skipped silently here: the validators
 *  (`loom.channelsource-*`) already surface them as diagnostics, and
 *  generation must not throw on a model that only carries warnings. */
export function brokerChannelBindings(
  deployable: DeployableIR,
  sys: DeclaredSystemIR,
): BrokerBinding[] {
  const storageType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  const topology = brokerTopology(systemNamespace(sys.name), deployable.name);
  // A name neither hosted nor listened to is the first binding's that carries it.
  const homes = eventHomes(sys, deployable);
  const out: BrokerBinding[] = [];
  for (const csName of deployable.channelSourceNames ?? []) {
    const cs = sys.channelSources.find((c) => c.name === csName);
    if (!cs) continue;
    const type = storageType.get(cs.storageName);
    if (type !== "redis" && type !== "rabbitmq" && type !== "kafka") continue;
    const transport: BrokerTransport = type;
    for (const sub of sys.subdomains) {
      for (const ctx of sub.contexts) {
        const ch = (ctx.channels ?? []).find((c) => c.name === cs.channelName);
        if (!ch) continue;
        if (!SHIPPED_COMBOS[transport].has(`${ch.delivery}/${ch.retention}`)) continue;
        const address = channelAddress(topology, ctx.name, ch.name);
        for (const e of ch.carries) if (!homes.has(e)) homes.set(e, ctx.name);
        const namesakes = ch.carries.filter((e) => homes.get(e) !== ctx.name);
        out.push({
          csName: cs.name,
          channelName: ch.name,
          contextName: ctx.name,
          storageName: cs.storageName,
          transport,
          topology,
          delivery: ch.delivery,
          retention: ch.retention,
          address,
          group: consumerGroup(address, deployable.name),
          envVar: channelSourceEnvVar(cs.name),
          events: ch.carries.filter((e) => homes.get(e) === ctx.name),
          ...(namesakes.length > 0 ? { namesakes } : {}),
          key: ch.key,
        });
      }
    }
  }
  return out;
}

/** The broker names a deployable's bindings share — every binding of one
 *  deployable carries the same topology.  A deployable with no binding renders no
 *  broker code; its topology has an empty namespace, which no emitted name
 *  can reach. */
export function topologyOf(bindings: readonly BrokerBinding[]): BrokerTopology {
  return bindings[0]?.topology ?? brokerTopology("", "");
}

/** One binding per channelSource — the set a broker client connects.  A
 *  channelSource names one channel, so a second binding for the same name only
 *  arises from a duplicate `channels:` entry. */
export function uniqueBindings(bindings: readonly BrokerBinding[]): BrokerBinding[] {
  const seen = new Set<string>();
  return bindings.filter((b) => {
    if (seen.has(b.csName)) return false;
    seen.add(b.csName);
    return true;
  });
}

/** Names of broker-type storages that back a channelSource some deployable
 *  actually wires — exactly the set the compose renderer provisions a
 *  sidecar for (design §6a: `valkey/valkey` for redis, the official
 *  `rabbitmq:` image (MPL 2.0) for rabbitmq; never the relicensed `redis:`
 *  images). */
export function channelTransportStorageNames(sys: DeclaredSystemIR): Set<string> {
  const out = new Set<string>();
  for (const d of sys.deployables) {
    for (const b of brokerChannelBindings(d, sys)) out.add(b.storageName);
  }
  return out;
}

/** The events that reach browsers on every replica (ruling 797), by key: carried by a
 *  `delivery: broadcast` channel that some deployable binds to a broker
 *  through a listed `channelSource`.  Any other event a ui listens to reaches
 *  only the browsers connected to the replica that raised it. */
export function browserBackplaneEvents(sys: DeclaredSystemIR): ReadonlySet<string> {
  const out = new Set<string>();
  for (const d of sys.deployables)
    for (const b of brokerChannelBindings(d, sys))
      if (b.delivery === "broadcast")
        for (const ev of b.events) out.add(eventKey(b.contextName, ev));
  return out;
}
