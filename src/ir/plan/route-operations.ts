// The operations an api's explicit `route` entries expose to a page
// (`SalesApi.exportOrders`): the id a caller writes, the wire method and path,
// and the slots the route parses, in the order the handler declares them.
//
// A route is named by the handler it reaches (`camelId(opHandler(<handler>))`,
// the operationId the reference OpenAPI document gives it), so a page and the
// contract name the same operation the same way.

import { API_BASE_PATH } from "../../util/api-base.js";
import { camelId, opHandler } from "../../util/openapi-ids.js";
import type { BoundedContextIR, RouteIR, TypeIR } from "../types/loom-ir.js";
import { type RoutedParamSource, routedParamBindings } from "../util/routed-handler.js";
import { resolveRoute } from "./route-handler.js";

/** One slot a route parses from the request. */
export interface RouteOperationParam {
  readonly name: string;
  readonly type: TypeIR;
  readonly location: RoutedParamSource;
}

/** An explicit route as a page sees it. */
export interface RouteOperation {
  /** The handler's operationId (`exportOrders`). */
  readonly id: string;
  readonly method: string;
  /** Absolute wire path, `API_BASE_PATH` included, `{name}` placeholders kept. */
  readonly path: string;
  readonly params: readonly RouteOperationParam[];
  /** The handler's declared answer. */
  readonly responseType?: TypeIR;
}

/** The explicit routes among `routes` that reach a handler in `contexts`. */
export function routeOperationsOf(
  routes: readonly RouteIR[],
  contexts: readonly BoundedContextIR[],
): RouteOperation[] {
  const out: RouteOperation[] = [];
  for (const route of routes) {
    const resolved = resolveRoute(route, contexts);
    if (!resolved) continue;
    const h = resolved.routed.handler;
    const id = camelId(opHandler(h.name));
    if (out.some((o) => o.id === id)) continue;
    const params = routedParamBindings(route, h, resolved.context).flatMap((b) =>
      b.slots.map((s) => ({ name: s.name, type: s.type, location: s.source })),
    );
    out.push({
      id,
      method: route.method.toUpperCase(),
      path: `${API_BASE_PATH}${route.path}`,
      params,
      ...(h.returnType ? { responseType: h.returnType } : {}),
    });
  }
  return out;
}
