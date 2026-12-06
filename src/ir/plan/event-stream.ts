// The event-stream reads a context serves (`src/util/event-stream.ts`).
//
// `let e = Accounts.events(id)` pages one row's stored events.  A backend
// renders the read as a repository method beside the aggregate's fold, so it
// asks here which aggregates of a context have their stream read — one
// answer for every backend, and none for a context that reads no stream.

import { eventStreamUnionName } from "../../util/event-stream.js";
import type { BoundedContextIR } from "../types/loom-ir.js";
import { eventStreamReadStmt } from "../util/paged-run.js";

/** The aggregates of `ctx` whose event stream a query handler reads. */
export function eventStreamReadAggregates(
  ctx: Pick<BoundedContextIR, "queryHandlers">,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const h of ctx.queryHandlers ?? []) {
    const read = h.extern ? undefined : eventStreamReadStmt(h);
    if (read) out.add(read.aggName);
  }
  return out;
}

/** The event-sourced aggregate whose built-in stream union is named `name`
 *  (`<Aggregate>Event`, reserved for event-sourced aggregates), if any.  Each
 *  element of that union carries the log row's members
 *  (`EVENT_STREAM_META_FIELDS`) beside its event's fields. */
export function eventStreamUnionAggregate(
  ctx: Pick<BoundedContextIR, "aggregates">,
  name: string,
): string | undefined {
  return ctx.aggregates.find(
    (a) => a.persistedAs === "eventLog" && eventStreamUnionName(a.name) === name,
  )?.name;
}
