// Which stored events the dead letters of a context hold (`DeadLetter`).
//
// A context's letters are the parked deliveries of its own events and those its own
// listeners were owed: a listener may hear an event of a context another deployable
// hosts, and nobody else could list or retry its letter.  The event's stored name starts
// with the context that declares it (`storedEventNames`), and a listener's destination
// with the context that declares the listener (`inboxConsumerKey`), so both stay true
// for a row of an event or a listener this version of the app has no more.

import type { BoundedContextIR, EventIR } from "../types/loom-ir.js";
import { eventKey, heardIn, heardKey } from "../util/event-key.js";

/** The events whose letters `ctx` serves and whose declaration it has: its own, under
 *  the name `ctx` gives them, and those of other contexts its listeners hear, under
 *  their key.  `eventKey(ctx.name, e.name)` is the stored name of each. */
export function letterEvents(
  ctx: Pick<BoundedContextIR, "name" | "events" | "workflows" | "projections" | "foreignTypes">,
): EventIR[] {
  const heard = new Set(heardIn(ctx).map((h) => heardKey(h, ctx.name)));
  const foreign = (ctx.foreignTypes ?? []).flatMap((f) =>
    f.events
      .map((e) => ({ ...e, name: eventKey(f.context, e.name) }))
      .filter((e) => heard.has(e.name)),
  );
  return [...ctx.events, ...foreign];
}

/** `name.` or `name/` and anything after it, as a LIKE pattern. */
const startsWith = (name: string, mark: string): string =>
  `${name.replace(/[\\%_]/g, (c) => `\\${c}`)}${mark}%`;

/** The rows of the outbox that are letters of the context `name` once parked, as LIKE
 *  patterns: one of the two holds. */
export const letterRows = (
  name: string,
): { readonly type: string; readonly destination: string } => ({
  type: startsWith(name, "."),
  destination: startsWith(name, "/"),
});
