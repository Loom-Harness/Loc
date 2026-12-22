// A handler that reads an abstract base.
//
// Such a handler is one read and nothing else — the base's whole list, or one
// row by id — and a route to it at the base's own slot is the base read the
// backend's base reader serves: every subtype's gate and mask apply there
// (`repo-polymorphic.ts`).  A deployable therefore emits the base reader for
// that route and neither the route nor the handler; any other use of a base
// read is refused (`loom.base-read-shape`).

import { API_BASE_PATH } from "../../util/api-base.js";
import type {
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
  RouteIR,
} from "../types/loom-ir.js";
import { aggregateSegment, explicitRouteSlot, routeSlot } from "../util/api-surface.js";
import { handlerAction } from "../util/handler-action.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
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

/** True when `h`'s body reads an abstract base of `ctx`. */
export function readsBase(h: CommandHandlerIR | QueryHandlerIR, ctx: BoundedContextIR): boolean {
  const abstract = new Set(ctx.aggregates.filter((a) => a.isAbstract).map((a) => a.name));
  if (abstract.size === 0) return false;
  let reads = false;
  for (const top of h.statements)
    walkWorkflowStmtsDeep(top, (s) => {
      if ((s.kind === "repo-let" || s.kind === "repo-run") && abstract.has(s.aggName)) reads = true;
    });
  return reads;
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

/** `api` without the routes the base reader serves. */
export function withoutBaseReadRoutes(api: ApiIR, contexts: readonly BoundedContextIR[]): ApiIR {
  const served = new Map(contexts.map((c) => [c.name, { ctx: c, slots: servedByBaseReader(c) }]));
  const reaches = (r: RouteIR): boolean => {
    const at = served.get(routeContext(r));
    if (!at || at.slots.size === 0) return false;
    const name = routeHandlerName(r, at.ctx);
    return name !== undefined && at.slots.get(name) === explicitRouteSlot(r);
  };
  const routes = api.routes.filter((r) => !reaches(r));
  return routes.length === api.routes.length ? api : { ...api, routes };
}
