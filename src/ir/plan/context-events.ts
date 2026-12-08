// Whether a context routes any event through the transactional outbox: some
// channel it publishes on asks for durability (`retention: log | work`).  The
// outbox table, its capture and the migration that creates them hang on this
// one answer, so a backend that asked it differently would capture into a
// table the migrations never created.

import type { BoundedContextIR } from "../types/loom-ir.js";
import { durableEventTypes } from "../util/channels.js";
import type { ChannelPlan } from "./channel-plan.js";

/** True when `ctx` carries at least one durable event type. */
export function hasDurableEvents(ctx: BoundedContextIR): boolean {
  return durableEventTypes(ctx).size > 0;
}

/** True when `ctx` raises an event the deployable delivers through the outbox:
 *  its own durable channels carry one, or an in-process listener of the
 *  deployable consumes one (`plan.listenerDurable`).  The append of an
 *  event-sourced aggregate captures the outbox rows on this answer. */
export function raisesDurableEvents(
  ctx: BoundedContextIR,
  plan: Pick<ChannelPlan, "listenerDurable">,
): boolean {
  return hasDurableEvents(ctx) || ctx.events.some((e) => plan.listenerDurable.has(e.name));
}
