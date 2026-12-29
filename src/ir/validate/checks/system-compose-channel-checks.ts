// -------------------------------------------------------------------------
// System-wide shape checks: aggregate reachability, `docker-compose.yml`
// port/slug uniqueness, and channel wiring / relay-target subscription.
// Split out of system-checks.ts by packet 2.6 (wave-2) — mechanical move,
// no logic change.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { platformOwnsBackend } from "../../../language/validators/data/platform-rules.js";
import { snake } from "../../../util/naming.js";
import { browserBackplaneEvents } from "../../plan/channel-bindings.js";
import { isPublishedDecl } from "../../plan/published-part.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  SystemIR,
  UiIR,
} from "../../types/loom-ir.js";
import { consumedEvents, raisedEvents } from "../../util/channel-consumption.js";
import { eventHomes, eventKey, eventsByKey, relayedEvents } from "../../util/event-key.js";
import { testView } from "../../util/tenancy-view.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { validateE2ETest } from "./test-checks.js";

export function validateSystem(declared: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const t of declared.e2eTests) {
    const sys = testView(declared, t);
    validateE2ETest(t, sys, diags);
  }
}

// ---------------------------------------------------------------------------
// Compose uniqueness — the generated `docker-compose.yml` publishes each
// deployable's `port` on the host and keys every service by its
// `serviceSlug(name)` (= `naming.snake`).  Two deployables sharing a host
// port (e.g. both defaulted to 3000) make
// `docker compose up` abort with a port-in-use error; two deployables whose
// names slug to the same key (`SalesApi2` / `salesApi2` → `sales_api2`)
// silently merge into one output directory + one compose service.  Both are
// deploy-time breakage the IR can catch here (finding 20 / B24).
// ---------------------------------------------------------------------------

export function validateComposeUniqueness(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  // Host-port collisions across deployables (plus the bundled Keycloak port).
  const ownersByPort = new Map<number, string[]>();
  const addOwner = (port: number, owner: string): void => {
    const list = ownersByPort.get(port);
    if (list) list.push(owner);
    else ownersByPort.set(port, [owner]);
  };
  for (const d of sys.deployables) {
    addOwner(d.port, `deployable '${d.name}'`);
    if (d.port < 1 || d.port > 65535)
      diags.push({
        severity: "error",
        code: "loom.deployable-port-range",
        message: diagMessage("loom.deployable-port-range", { deployable: d.name, port: d.port }),
        source: `${sys.name}/${d.name}`,
      });
  }
  // The bundled Keycloak never collides: the emitter (`keycloakHostPort` in
  // src/system/index.ts) publishes it on the first free port >= 8081,
  // stepping past any port a deployable claims.
  for (const [port, owners] of ownersByPort) {
    if (owners.length < 2) continue;
    diags.push({
      severity: "error",
      code: "loom.duplicate-host-port",
      message: diagMessage("loom.duplicate-host-port", { port, owners: owners.join(", ") }),
      source: sys.name,
    });
  }

  // Service-slug collisions across deployables (case-variant names merge dirs).
  const namesBySlug = new Map<string, string[]>();
  for (const d of sys.deployables) {
    const slug = snake(d.name);
    const list = namesBySlug.get(slug);
    if (list) list.push(d.name);
    else namesBySlug.set(slug, [d.name]);
  }
  for (const [slug, names] of namesBySlug) {
    if (names.length < 2) continue;
    diags.push({
      severity: "error",
      code: "loom.duplicate-service-slug",
      message: diagMessage("loom.duplicate-service-slug", {
        names: names.map((n) => `'${n}'`).join(", "),
        slug,
      }),
      source: sys.name,
    });
  }
}

// ---------------------------------------------------------------------------
// Channel wiring (channels.md §"Surface — transport binding").
// Cross-file/system-level twins of the AST-level channelSource matrix checks:
//
//   - `loom.channelsource-unbound` (warning) — a channelSource no deployable
//     lists in `channels:`.  Declared but inert: no broker is provisioned and
//     no client emitted for it.  Only fires when the system declares
//     deployables at all (legacy single-project generation has nowhere to
//     wire a binding).
//   - `loom.deployable-channel-unrelated` (warning) — a deployable lists a
//     channelSource but neither hosts the channel's owning context (producer
//     side) nor consumes any carried event via a reactor / event-triggered
//     create / projection fold in a hosted context.  Dead wiring.
//   - `loom.channel-consumer-unwired` (error) — a deployable consumes a
//     channel's events, some deployable binds that channel to a broker, but
//     this consumer doesn't list the binding: once the channel's traffic
//     rides the broker, this consumer would silently never receive it.
//     (The producer side stays a local re-entry fallback, so only the
//     consumer gap is a delivery hole — M-T4.4 design §5.)
// ---------------------------------------------------------------------------

export function validateChannelWiring(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  // channel name -> owning context (channels are context members; bare names
  // are system-unique per the channelSource resolution rule).
  const channelOwner = new Map<
    string,
    { ctxName: string; carries: string[]; backplane: boolean; durable: boolean }
  >();
  for (const m of sys.subdomains)
    for (const c of m.contexts)
      for (const ch of c.channels ?? [])
        channelOwner.set(ch.name, {
          ctxName: c.name,
          carries: ch.carries.map((e) => eventKey(c.name, e)),
          // The browser backplane fans out to browsers; beside a durable channel
          // of the same event it feeds no server listener.
          backplane: ch.delivery === "broadcast" && ch.retention === "ephemeral",
          durable: ch.retention !== "ephemeral",
        });
  const csByName = new Map((sys.channelSources ?? []).map((cs) => [cs.name, cs]));

  // A `channelSource` names its channel by the bare name, so a name two contexts
  // give a channel would bind both of them to it.
  for (const cs of sys.channelSources ?? []) {
    const owners = [...ctxByName.values()].filter((c) =>
      (c.channels ?? []).some((ch) => ch.name === cs.channelName),
    );
    if (owners.length < 2) continue;
    diags.push({
      severity: "error",
      code: "loom.channelsource-ambiguous",
      message: diagMessage("loom.channelsource-ambiguous", {
        name: cs.name,
        channelName: cs.channelName,
        contexts: owners.map((c) => `'${c.name}'`).join(" and "),
      }),
      source: `${sys.name}/${cs.name}`,
    });
  }

  // The events a deployable's hosted contexts consume, by key (`eventKey`): a
  // channel feeds a listener only if it carries that very event (reactor `on`,
  // event-triggered `create … by`, projection folds) — the same trigger set
  // `deriveEventSubscriptions` wires for in-process dispatch.
  // Shared with the broker-topology renderer (`_channels/auth.ts`), which
  // must pre-declare a queue for exactly the deployables that DRAIN one.
  const consumedEventsOf = (dep: DeployableIR): Set<string> => consumedEvents(dep, ctxByName);

  // 1. Unbound channelSource.
  if (sys.deployables.length > 0) {
    const wired = new Set(sys.deployables.flatMap((d) => d.channelSourceNames ?? []));
    for (const cs of sys.channelSources ?? []) {
      if (wired.has(cs.name)) continue;
      diags.push({
        severity: "warning",
        code: "loom.channelsource-unbound",
        message: diagMessage("loom.channelsource-unbound", {
          name: cs.name,
          channelName: cs.channelName,
        }),
        source: `${sys.name}/${cs.name}`,
      });
    }
  }

  // channel name -> the channelSource names some deployable actually wires.
  const activeBindings = new Map<string, string[]>();
  for (const dep of sys.deployables) {
    for (const csName of dep.channelSourceNames ?? []) {
      const cs = csByName.get(csName);
      if (!cs) continue;
      const list = activeBindings.get(cs.channelName) ?? [];
      if (!list.includes(cs.name)) list.push(cs.name);
      activeBindings.set(cs.channelName, list);
    }
  }

  // Every publisher and consumer of a channel meets at one broker: a publisher sends
  // each event to one binding, so a consumer at another would never hear of it.
  const storageOf = new Map((sys.channelSources ?? []).map((cs) => [cs.name, cs.storageName]));
  for (const [chName, csNames] of activeBindings) {
    if (new Set(csNames.map((n) => storageOf.get(n))).size < 2) continue;
    diags.push({
      severity: "error",
      code: "loom.channel-two-brokers",
      message: diagMessage("loom.channel-two-brokers", {
        chName,
        csNames: csNames.map((n) => `'${n}' (${storageOf.get(n)})`).join(" and "),
      }),
      source: `${channelOwner.get(chName)?.ctxName ?? sys.name}/${chName}`,
    });
  }

  const declared = eventsByKey([...ctxByName.values()]);
  // A message names the context too where another one declares the same name.
  const nameOf = (key: string): string => key.slice(key.indexOf(".") + 1);
  const shown = (key: string): string =>
    [...declared.keys()].filter((k) => nameOf(k) === nameOf(key)).length > 1 ? key : nameOf(key);
  const carriersOf = (key: string): string[] =>
    [...ctxByName.values()].flatMap((c) =>
      (c.channels ?? [])
        .filter((ch) => ch.carries.some((e) => eventKey(c.name, e) === key))
        .map((ch) => ch.name),
    );

  // An event no deployable reads off its bound channel is read outside the
  // system, so it is part of what the context publishes.
  const readHere = new Set(
    sys.deployables.flatMap((d) => [...consumedEventsOf(d), ...relayedEvents(sys, d)]),
  );
  for (const [chName, csNames] of activeBindings) {
    const owner = channelOwner.get(chName);
    for (const key of owner?.carries ?? []) {
      const event = declared.get(key);
      if (!event || isPublishedDecl(event) || readHere.has(key)) continue;
      diags.push({
        severity: "error",
        code: "loom.channel-internal-event",
        message: diagMessage("loom.channel-internal-event", {
          event: event.name,
          chName,
          csName: csNames[0],
        }),
        source: `${owner!.ctxName}/${chName}`,
      });
    }
  }

  for (const dep of sys.deployables) {
    const consumed = consumedEventsOf(dep);
    const raised = raisedEvents(dep, ctxByName);
    const hosted = new Set(dep.contextNames);
    const listed = new Set(dep.channelSourceNames ?? []);
    const listedChannels = new Set(
      [...listed].map((n) => csByName.get(n)?.channelName).filter((n): n is string => !!n),
    );
    const relayed = relayedEvents(sys, dep);
    const at = { source: `${sys.name}/${dep.name}`, origin: dep.origin };

    // 2. A listed channel the deployable neither reads nor publishes.
    for (const csName of dep.channelSourceNames ?? []) {
      const cs = csByName.get(csName);
      if (!cs) continue;
      const owner = channelOwner.get(cs.channelName);
      if (!owner) continue; // unresolved channel name — AST/linker reports it
      // Hosting the channel's context is the publishing side.
      if (hosted.has(owner.ctxName)) continue;
      if (owner.carries.some((e) => consumed.has(e) || relayed.has(e))) continue;
      diags.push({
        ...at,
        severity: "error",
        code: "loom.deployable-channel-unrelated",
        message: diagMessage("loom.deployable-channel-unrelated", {
          name: dep.name,
          csName: cs.name,
          channelName: cs.channelName,
          carries: owner.carries.map(shown).join(", ") || "none",
        }),
      });
    }

    if (!platformOwnsBackend(dep.platform)) continue; // frontends consume via M-T1.10 realtime

    // 3. A listened event that reaches this deployable on no listed channel.
    // 4. …or on two of them.
    for (const event of consumed) {
      const carriers = carriersOf(event);
      const mine = carriers.filter((c) => listedChannels.has(c));
      // A durable channel feeds the listeners, so a backplane listed beside it
      // only feeds browsers.
      const hasDurable = mine.some((c) => channelOwner.get(c)?.durable);
      const feeding = hasDurable ? mine.filter((c) => !channelOwner.get(c)?.backplane) : mine;
      if (feeding.length > 1) {
        diags.push({
          ...at,
          severity: "error",
          code: "loom.channel-duplicate-carrier",
          message: diagMessage("loom.channel-duplicate-carrier", {
            name: dep.name,
            event: shown(event),
            channels: feeding.join("' and '"),
          }),
        });
      }
      if (mine.length > 0) continue;
      const bound = carriers.find((c) => activeBindings.has(c));
      if (bound) {
        diags.push({
          ...at,
          severity: "error",
          code: "loom.channel-consumer-unwired",
          message: diagMessage("loom.channel-consumer-unwired", {
            name: dep.name,
            chName: bound,
            carries: shown(event),
            csNames: activeBindings.get(bound)![0],
          }),
        });
        continue;
      }
      // Unbound: the event only travels in-process.
      const home = event.slice(0, event.indexOf("."));
      if (hosted.has(home)) continue;
      if (!sys.deployables.some((d) => d.contextNames.includes(home))) continue;
      diags.push({
        ...at,
        severity: "error",
        code: "loom.channel-consumer-unwired",
        message: carriers[0]
          ? diagMessage("loom.channel-consumer-unwired#unbound", {
              name: dep.name,
              chName: carriers[0],
              carries: shown(event),
              ctxName: home,
            })
          : diagMessage("loom.channel-consumer-unwired#no-channel", {
              name: dep.name,
              event: shown(event),
              ctxName: home,
            }),
      });
    }

    // 5. A raised event on a carrying channel this deployable does not list:
    // the channel's readers would never see it.
    for (const event of raised) {
      for (const chName of carriersOf(event)) {
        const csNames = activeBindings.get(chName);
        if (!csNames || listedChannels.has(chName)) continue;
        diags.push({
          ...at,
          severity: "error",
          code: "loom.channel-producer-unlisted",
          message: diagMessage("loom.channel-producer-unlisted", {
            name: dep.name,
            event: shown(event),
            chName,
            csName: csNames[0],
          }),
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Realtime relay obligation (channels.md — "the edge relay").  A browser
// speaks SSE only to the backend its frontend `targets:`, so for that backend
// to relay a channel to the UI it must itself SUBSCRIBE the channel — either
// by hosting the channel's owning context (today's single-hop wire) or by
// wiring a `channelSource` binding for it (the broker relay, M-T4.4 redis
// bindings).  A UI whose target does neither can't legally be served the
// events, so the `on <Context>.<Event>` handlers would silently receive
// nothing — error rather than drop.
//
// This is the frontend-relay half `validateChannelWiring` explicitly defers
// (its `loom.channel-consumer-unwired` skips frontends "consume via M-T1.10
// realtime").

export function validateRelayTargetNotSubscribed(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const byName = new Map(sys.deployables.map((d) => [d.name, d]));
  // channel name -> owning context (channels are context members; bare names
  // are system-unique per the channelSource resolution rule).
  const channelByName = new Map(
    sys.subdomains.flatMap((m) =>
      m.contexts.flatMap((c) =>
        (c.channels ?? []).map(
          (ch) => [ch.name, ch.carries.map((e) => eventKey(c.name, e))] as const,
        ),
      ),
    ),
  );
  const csByName = new Map((sys.channelSources ?? []).map((cs) => [cs.name, cs]));

  for (const d of sys.deployables) {
    const uiNames = d.hostedUiNames.length > 0 ? d.hostedUiNames : d.uiName ? [d.uiName] : [];
    for (const uiName of uiNames) {
      const ui = sys.uis.find((u) => u.name === uiName);
      if (!ui) continue;
      // Each listened event must reach the relay.
      if ((ui.notifications ?? []).length === 0) continue;
      // The relay is the target backend (a `static` frontend), or the
      // deployable itself when a backend hosts its own ui (dotnet/phoenix).
      const relay = (d.targetName ? byName.get(d.targetName) : undefined) ?? d;
      const relayHosts = new Set(relay.contextNames);
      const homes = eventHomes(sys, relay);
      const relayed = new Set<string>();
      for (const csName of relay.channelSourceNames ?? []) {
        const cs = csByName.get(csName);
        for (const key of (cs && channelByName.get(cs.channelName)) ?? []) relayed.add(key);
      }
      for (const n of ui.notifications ?? []) {
        const owner = n.contextName;
        // A frame names its event by the bare name, so the relay must mean this one.
        const meant = homes.get(n.eventType);
        if (meant !== undefined && meant !== owner) {
          diags.push({
            severity: "error",
            code: "loom.foreign-name-clash",
            message: diagMessage("loom.foreign-name-clash#relayed-events", {
              name: n.eventType,
              ui: uiName,
              context: owner,
              relay: relay.name,
              other: meant,
            }),
            source: d.name,
          });
          continue;
        }
        if (relayHosts.has(owner) || relayed.has(eventKey(owner, n.eventType))) continue;
        diags.push({
          severity: "error",
          code: "loom.relay-target-not-subscribed",
          message: diagMessage("loom.relay-target-not-subscribed", {
            name: d.name,
            uiName,
            eventType: n.eventType,
            owner,
            relayName: relay.name,
          }),
          source: d.name,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Browser backplane (ruling 797) — a ui listener reaches browsers on every
// replica only through a `delivery: broadcast` channel bound to a broker by a
// listed `channelSource`.  Without one the event reaches only the browsers of
// the replica that raised it: legal, and warned.
// ---------------------------------------------------------------------------

export function validateBrowserBackplane(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const everywhere = browserBackplaneEvents(sys);
  for (const ui of sys.uis ?? []) {
    const warned = new Set<string>();
    for (const n of ui.notifications ?? []) {
      const key = eventKey(n.contextName, n.eventType);
      if (everywhere.has(key) || warned.has(key)) continue;
      warned.add(key);
      diags.push({
        severity: "warning",
        code: "loom.ui-event-single-replica",
        message: diagMessage("loom.ui-event-single-replica", {
          ui: ui.name,
          event: n.eventType,
        }),
        source: `${sys.name}/${ui.name}`,
      });
    }
    warnSingleReplicaNotices(sys, ui, diags);
  }
}

/** A completion notice crosses replicas only over a listed redis broadcast
 *  `channelSource` (`noticeBackplane`). */
function warnSingleReplicaNotices(sys: SystemIR, ui: UiIR, diags: LoomDiagnostic[]): void {
  const listened = [...new Set((ui.readModelListeners ?? []).map((n) => n.source))];
  if (listened.length === 0) return;
  const hosted = new Set((ui.readModelListeners ?? []).map((n) => n.contextName));
  for (const d of sys.deployables) {
    // A frontend inherits its target's contexts; the backend does the work.
    if (d.targetName || !d.contextNames.some((c) => hosted.has(c))) continue;
    const crosses = (d.channelSourceNames ?? []).some((csName) => {
      const cs = sys.channelSources.find((s) => s.name === csName);
      const redis = sys.storages.find((s) => s.name === cs?.storageName)?.type === "redis";
      const channel = sys.subdomains
        .flatMap((sd) => sd.contexts)
        .flatMap((c) => c.channels)
        .find((ch) => ch.name === cs?.channelName);
      return redis && channel?.delivery === "broadcast";
    });
    if (crosses) continue;
    diags.push({
      severity: "warning",
      code: "loom.ui-event-single-replica",
      message: diagMessage("loom.ui-event-single-replica#notice", {
        ui: ui.name,
        name: listened.join("', '"),
        deployable: d.name,
      }),
      source: `${sys.name}/${ui.name}`,
    });
  }
}
