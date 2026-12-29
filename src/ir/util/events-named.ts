// The declarations a body's event name may mean: the context's own, or one of
// another context its references reach.

import type { BoundedContextIR, EventIR } from "../types/loom-ir.js";

const reached = (ctx: BoundedContextIR): EventIR[] =>
  ctx.foreignTypes?.flatMap((f) => f.events) ?? [];

/** The events `ctx` declares under `name`; else those of other contexts it
 *  subscribes to or types a value with. */
export function eventsNamed(ctx: BoundedContextIR, name: string): EventIR[] {
  const own = ctx.events.filter((e) => e.name === name);
  return own.length > 0 ? own : reached(ctx).filter((e) => e.name === name);
}

/** Every event name a body of `ctx` may spell. */
export function eventNames(ctx: BoundedContextIR): string[] {
  return [...new Set([...ctx.events, ...reached(ctx)].map((e) => e.name))];
}
