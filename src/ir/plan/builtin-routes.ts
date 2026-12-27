// Which written routes are the ones Loom writes for a built-in aggregate.

import { builtinAggregate, servedPerContext } from "../../util/builtin-aggregates.js";
import { snake } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import type { BoundedContextIR, RouteIR } from "../types/loom-ir.js";
import { handlerAction } from "../util/handler-action.js";
import { declaringContext } from "../util/projection-source.js";
import { resolveRoute } from "./route-handler.js";

/** Whether `route` is the one Loom writes for a built-in: the action its handler
 *  is, at the address the scaffold gives that action. */
export function isBuiltinsOwnRoute(route: RouteIR, contexts: readonly BoundedContextIR[]): boolean {
  const target = resolveRoute(route, contexts);
  if (!target) return false;
  const { context, routed } = target;
  // A frozen target's model leaves the built-in out, and its routes with it.
  if (
    routed.handler.statements.some(
      (s) =>
        s.kind === "repo-let" &&
        builtinAggregate(s.aggName) &&
        !declaringContext(s.aggName, context, []),
    )
  )
    return true;
  const action = handlerAction(routed.handler, context);
  if (!action?.aggregate.builtin) return false;
  const base = `/${routeSegmentFor(action.aggregate.name)}${
    servedPerContext(action.aggregate) ? `/${snake(context.name)}` : ""
  }`;
  const written = route.path.replace(/\{\w+\}/g, "{}");
  if (action.kind === "find") return written === base;
  if (action.kind === "operation") return written === `${base}/{}/${snake(action.operation.name)}`;
  return action.kind === "getById" && written === `${base}/{}`;
}
