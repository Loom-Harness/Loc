// The declarations a body's event name may mean.  A body names an event of
// another context through that context, and the IR carries the bare name, so
// this is the one lookup the mask rules ask.

import type { BoundedContextIR, EventIR } from "../types/loom-ir.js";

/** The events `ctx` declares under `name`; else those the other contexts
 *  declare under it, all of them, since a subscription is matched by the bare
 *  name. */
export function eventsNamed(ctx: BoundedContextIR, name: string): EventIR[] {
  const own = ctx.events.filter((e) => e.name === name);
  return own.length > 0 ? own : (ctx.siblingEvents ?? []).filter((e) => e.name === name);
}

/** Every event name a body of `ctx` may spell. */
export function eventNames(ctx: BoundedContextIR): string[] {
  return [...new Set([...ctx.events, ...(ctx.siblingEvents ?? [])].map((e) => e.name))];
}
