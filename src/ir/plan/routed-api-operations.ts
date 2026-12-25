// The aggregate operations a context's written routes serve, in the shape a
// client types a call from.
//
// A route whose handler body is one aggregate action (`handlerAction`), written
// at that operation's slot under its call name, IS that operation.  Nothing is
// listed that no route reaches.  Every other route is the author's own
// operation (`routeOperationsOf`).
//
// The order is the model's, not the routes': per aggregate, create, by-id
// read, destroy, each operation with its permission query, then the list read,
// so a static path is registered before `/{id}` can shadow it.

import type { BoundedContextIR, RouteIR } from "../types/loom-ir.js";
import {
  type ApiOperationIR,
  apiStatusContext,
  operationCallName,
  routeSlot,
} from "../util/api-surface.js";
import type { HandlerAction } from "../util/handler-action.js";
import { handlerAction } from "../util/handler-action.js";
import {
  commandOperation,
  createOperation,
  destroyOperation,
  gateProbeOperation,
  getByIdOperation,
  listOperation,
} from "../util/operation-shape.js";
import { resolvedRouteOperations } from "../util/route-operations.js";

export function routedApiOperations(
  routes: readonly RouteIR[],
  ctx: BoundedContextIR,
): ApiOperationIR[] {
  const statuses = apiStatusContext(ctx);
  const found = new Map<string, ApiOperationIR>();
  // One route at a time: two routes reaching one handler name are both read.
  for (const route of routes) {
    for (const { operation, routed, context } of resolvedRouteOperations([route], [ctx])) {
      const action = handlerAction(routed.handler, context);
      // An abstract base's reads are polymorphic (`polymorphicReadOperations`).
      if (!action || action.aggregate.isAbstract) continue;
      const shape = shapeOf(action, ctx, statuses);
      if (!shape) continue;
      if (operationCallName(shape) !== operation.id) continue;
      if (routeSlot(shape.method, shape.path) !== routeSlot(operation.method, operation.path))
        continue;
      // An `operation all` and the list read share the token `all<Agg>`.
      found.set(`${shape.kind} ${shape.method} ${shape.path}`, shape);
    }
  }
  const at = (op: ApiOperationIR): readonly number[] => {
    const agg = ctx.aggregates.findIndex((a) => a.name === op.aggregate);
    const member = ctx.aggregates[agg]!.operations.findIndex((o) => o === op.operation);
    const rank = { create: 0, getById: 1, destroy: 2, operation: 3, gateProbe: 3, find: 4 };
    return [agg, rank[op.kind], member, op.kind === "gateProbe" ? 1 : 0];
  };
  return [...found.values()].sort((x, y) => {
    const a = at(x);
    const b = at(y);
    const i = a.findIndex((v, k) => v !== b[k]);
    return i < 0 ? 0 : a[i]! - b[i]!;
  });
}

function shapeOf(
  action: HandlerAction,
  ctx: BoundedContextIR,
  statuses: ReturnType<typeof apiStatusContext>,
): ApiOperationIR | undefined {
  const agg = action.aggregate;
  const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
  switch (action.kind) {
    case "create":
      return createOperation(agg, statuses);
    case "getById":
      return getByIdOperation(agg, repo, statuses);
    case "destroy":
      return destroyOperation(agg, repo, statuses);
    case "operation":
      return commandOperation(agg, repo, action.operation, statuses);
    case "gateProbe":
      return gateProbeOperation(agg, repo, action.operation, statuses);
    case "find":
      // A declared find is the author's own route; the list read is the
      // aggregate's.
      return action.find.name === "all" ? listOperation(agg, repo, statuses) : undefined;
  }
}
