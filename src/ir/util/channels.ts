// Channel-derived helpers (docs/channels.md).
//
// Pure over the IR — shared by the schema emitter, the migrations builder,
// and the per-backend dispatch wiring, so "which events are durable" has one
// definition.

import { factsFor } from "../../platform/metadata.js";
import type { BoundedContextIR, Platform } from "../types/loom-ir.js";

/** Whether a platform emits the realtime SSE wire (`GET /realtime/events`) —
 *  its `servesRealtime` fact.  The frontend realtime client
 *  (`src/generator/_frontend/realtime.ts`) is byte-identical against every
 *  such backend, so its emit gate keys on this rather than on one backend.  A
 *  HEEx/LiveView ui does NOT go through here: it subscribes to the `"events"`
 *  PubSub topic in-process. */
export function backendServesRealtime(platform: Platform | undefined): boolean {
  return factsFor(platform)?.servesRealtime ?? false;
}

/** Whether a deployable delivers an in-process listener of an event no
 *  broker carries through the outbox: its platform's `durableListeners` fact,
 *  on a persistence whose relay delivers one row per listener.  The mikroorm
 *  relay delivers one row per event, so a mikroorm deployable keeps the inline
 *  delivery (docs/channels.md). */
export function backendListenersDurable(
  platform: Platform | undefined,
  persistence?: string,
): boolean {
  return (factsFor(platform)?.durableListeners ?? false) && persistence !== "mikroorm";
}

/** Whether a backend's replicas must apply a broker event once between them
 *  even when the broker hands each of them a copy.  A frozen backend does not
 *  claim such a delivery. */
export function backendClaimsReplicatedDeliveries(platform: Platform | undefined): boolean {
  return factsFor(platform)?.frozen === false;
}

/** Event types carried by a channel that asks for durability
 *  (`retention: log | work`).  These route through the transactional
 *  outbox (`_outbox` + relay) instead of the inline in-process
 *  dispatch; an `ephemeral` channel keeps the at-most-once path.
 *  (docs/channels.md — `retention` is the opt-in knob.) */
export function durableEventTypes(ctx: BoundedContextIR): ReadonlySet<string> {
  const out = new Set<string>();
  for (const ch of ctx.channels ?? []) {
    if (ch.retention === "log" || ch.retention === "work") {
      for (const ev of ch.carries) out.add(ev);
    }
  }
  return out;
}

/** Event types carried by a `delivery: broadcast` channel — the
 *  UI-observable set (channels.md, Part I realtime).  The backend exposes
 *  these on the SSE wire (`GET /realtime/events`); `queue` channels are
 *  work distribution, never browser-observable. */
export function realtimeEventTypes(ctx: BoundedContextIR): ReadonlySet<string> {
  const out = new Set<string>();
  for (const ch of ctx.channels ?? []) {
    if (ch.delivery === "broadcast") {
      for (const ev of ch.carries) out.add(ev);
    }
  }
  return out;
}
