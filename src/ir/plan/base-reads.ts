// A handler that reads an abstract base.
//
// Such a handler is one read and nothing else — the base's whole list, or one
// row by id — and a route to it at the base's own slot is the base read the
// backend's base reader serves: every subtype's gate and mask apply there
// (`repo-polymorphic.ts`).  A deployable therefore emits the base reader for
// that route and neither the route nor the handler; any other use of a base
// read is refused (`loom.repository-base-read`).

import { API_BASE_PATH } from "../../util/api-base.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
  RouteIR,
} from "../types/loom-ir.js";
import { aggregateSegment, explicitRouteSlot, routeSlot } from "../util/api-surface.js";
import { handlerAction } from "../util/handler-action.js";
import { isMiddleTphBase } from "../util/inheritance.js";
import { routeContext, routeHandlerName } from "./route-handler.js";

/** The route slot of the base read `h` is, or undefined when `h` is no base
 *  read of the served shape. */
export function baseReadSlot(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): string | undefined {
  const action = handlerAction(h, ctx);
  if (!action?.aggregate.isAbstract) return undefined;
  const path = `${API_BASE_PATH}/${aggregateSegment(action.aggregate.name)}`;
  if (action.kind === "getById") return routeSlot("get", `${path}/{id}`);
  return action.kind === "find" && action.find.name === "all" ? routeSlot("get", path) : undefined;
}

/** The handlers of `ctx` the base reader stands in for. */
function servedByBaseReader(ctx: BoundedContextIR): Map<string, string> {
  const out = new Map<string, string>();
  for (const h of ctx.queryHandlers ?? []) {
    const slot = baseReadSlot(h, ctx);
    if (slot !== undefined) out.set(h.name, slot);
  }
  return out;
}

/** `ctx` without the handlers the base reader stands in for. */
export function withoutBaseReadHandlers<C extends BoundedContextIR>(ctx: C): C {
  const served = servedByBaseReader(ctx);
  if (served.size === 0) return ctx;
  return { ...ctx, queryHandlers: (ctx.queryHandlers ?? []).filter((h) => !served.has(h.name)) };
}

/** Whether `route` is a written base read: its handler is a base read and it
 *  sits on the base's own slot. */
export function isBaseReadRoute(route: RouteIR, ctx: BoundedContextIR): boolean {
  const name = routeHandlerName(route, ctx);
  const h = (ctx.queryHandlers ?? []).find((q) => q.name === name);
  return h !== undefined && baseReadSlot(h, ctx) === explicitRouteSlot(route);
}

/** The base in the middle of a shared table a written base read of `ctx` reads. */
export function middleBaseReadBy(route: RouteIR, ctx: BoundedContextIR): AggregateIR | undefined {
  if (!isBaseReadRoute(route, ctx)) return undefined;
  const name = routeHandlerName(route, ctx);
  const h = (ctx.queryHandlers ?? []).find((q) => q.name === name);
  const base = h && handlerAction(h, ctx)?.aggregate;
  return base && isMiddleTphBase(base, ctx.aggregates) ? base : undefined;
}

/** The written base reads among `routes`: the handler each names, by slot. */
export function baseReadHandlers(
  routes: readonly RouteIR[],
  contexts: readonly BoundedContextIR[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of routes) {
    const ctx = contexts.find((c) => c.name === routeContext(r));
    const name = ctx && isBaseReadRoute(r, ctx) ? routeHandlerName(r, ctx) : undefined;
    if (name !== undefined) out[explicitRouteSlot(r)] = name;
  }
  return out;
}

/** `api` without the routes the base reader serves, kept on `baseReads`: a live
 *  target mounts the base reader only where one is. */
export function withoutBaseReadRoutes(api: ApiIR, contexts: readonly BoundedContextIR[]): ApiIR {
  const served = api.routes.filter((r) => {
    const ctx = contexts.find((c) => c.name === routeContext(r));
    return ctx !== undefined && isBaseReadRoute(r, ctx);
  });
  return served.length === 0
    ? api
    : {
        ...api,
        routes: api.routes.filter((r) => !served.includes(r)),
        baseReads: baseReadHandlers(served, contexts),
      };
}
