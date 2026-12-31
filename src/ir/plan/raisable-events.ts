// Who may raise a shared event (docs/tenancy.md → "Tenant-less bodies"): the one
// answer the check of a `.ddd` body (`loom.cross-tenant-event-raised`) and the
// types of a hand-written one read, so an `extern` body raises what the same body
// written in the model could.

import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { isTenantData } from "../util/tenant-stance.js";
import { orglessEventNames } from "./event-org.js";

/** May a body of `aggregate`, or of no aggregate (a handler), raise a shared
 *  event?  Only a shared aggregate's may.  A reaction to another shared event may
 *  too, which the reader judges: it is no declaration's property. */
export const raisesSharedEvents = (
  aggregate: Pick<AggregateIR, "capabilities"> | undefined,
): boolean => aggregate !== undefined && !isTenantData(aggregate);

/** Does the context stand outside every tenancy of a system that has several?
 *  Its events are shared, and none can be made a tenant's
 *  (`loom.tenancy-owned-unjoined`). */
export const isUnjoined = (sys: Pick<SystemIR, "unjoined"> | undefined, context: string): boolean =>
  sys?.unjoined?.includes(context) ?? false;

/** The events of `ctx` a hand-written body may raise, by name: an operation of
 *  `aggregate`, or a handler without one.  Without tenancy that is each of them. */
export function raisableEvents(
  ctx: Pick<BoundedContextIR, "name" | "events">,
  sys: Pick<SystemIR, "tenancy" | "unjoined"> | undefined,
  aggregate?: Pick<AggregateIR, "capabilities">,
): string[] {
  const all = ctx.events.map((e) => e.name);
  if (!sys || raisesSharedEvents(aggregate)) return all;
  if (isUnjoined(sys, ctx.name)) return [];
  const shared = orglessEventNames(sys, ctx.events);
  return all.filter((name) => !shared.has(name));
}
