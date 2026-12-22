// What an api serves: one operation per written route that reaches a handler,
// with everything a consumer of the route needs.
//
// The route's identity and slots are `routeOperationsOf`'s; this adds what the
// handler and the api's declarations say about the answer.  Nothing here reads
// the derived aggregate surface (`util/api-surface.ts`): the routed list is the
// one a written api states, and `test/system/routed-operations-census.test.ts`
// holds it against the derived list.
//
// `ir/lower/` reads `routeOperationsOf` and not this module: the statuses need
// enriched contexts, which lowering does not have.

import type {
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
  RouteIR,
} from "../types/loom-ir.js";
import { entryErrorTags, entryResult } from "../util/entry-result.js";
import { type HandlerAction, handlerAction } from "../util/handler-action.js";
import { type RouteOperation, resolvedRouteOperations } from "../util/route-operations.js";
import { routedErrorStatuses } from "../util/routed-handler.js";
import { errorVariantResponse } from "../util/wire-policy.js";
import { type RouteSuccess, routeSuccess } from "./route-success.js";

/** One operation a written api serves. */
export interface RoutedOperation extends RouteOperation {
  /** The bounded context whose handler answers. */
  readonly context: string;
  /** The handler's name, the workflow's for a workflow start. */
  readonly handler: string;
  /** The aggregate action the handler body is (`handlerAction`); absent when
   *  the body is no single action. */
  readonly kind?: HandlerAction["kind"];
  /** The aggregate of that action. */
  readonly aggregate?: string;
  /** The 2xx status and body shape (`routeSuccess`). */
  readonly success: RouteSuccess;
  /** The non-2xx statuses the route declares, ascending: what it parses and
   *  its handler can raise (`routedErrorStatuses`), plus, for an
   *  expected-failure result (`T or E`), the status each `error` arm answers
   *  at. */
  readonly errorStatuses: readonly number[];
}

/** Every operation `api` serves through a handler in `contexts`, one per
 *  written route that reaches one, in the order the routes are written.  Unlike
 *  `routeOperationsOf`, two routes reaching one handler name are both listed. */
export function routedOperations(
  api: Pick<ApiIR, "routes" | "routeStatuses">,
  contexts: readonly BoundedContextIR[],
): RoutedOperation[] {
  return api.routes
    .flatMap((r) => resolvedRouteOperations([r], contexts))
    .map(({ operation, route, context, routed }) => {
      const action = handlerAction(routed.handler, context);
      return {
        ...operation,
        context: context.name,
        handler: routed.handler.name,
        ...(action ? { kind: action.kind, aggregate: action.aggregate.name } : {}),
        success: routeSuccess(api, route, routed.handler),
        errorStatuses: declaredStatuses(route, routed.handler, context),
      };
    });
}

function declaredStatuses(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): number[] {
  const result = entryResult(h);
  const arms = result
    ? entryErrorTags(result).map(
        (name) => errorVariantResponse(name, ctx.errorStatusOverrides).status,
      )
    : [];
  return [...new Set([...routedErrorStatuses(route, h, ctx), ...arms])].sort((a, b) => a - b);
}
