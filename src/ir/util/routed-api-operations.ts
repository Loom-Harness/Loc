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

import { upperFirst } from "../../util/naming.js";
import type { BoundedContextIR, RouteIR } from "../types/loom-ir.js";
import {
  type ApiOperationIR,
  apiStatusContext,
  operationCallName,
  routeSlot,
} from "./api-surface.js";
import type { HandlerAction } from "./handler-action.js";
import { handlerAction } from "./handler-action.js";
import {
  commandOperation,
  createOperation,
  destroyOperation,
  gateProbeOperation,
  getByIdOperation,
  listOperation,
} from "./operation-shape.js";
import { resolvedRouteOperations } from "./route-operations.js";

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
      // An operation and its permission query are called by their long name, or
      // by the operation's own where that is unambiguous (`addLine`,
      // `canAddLine`); the route's spelling is the one kept.
      const name = shape.operation?.name;
      const own =
        (shape.kind === "operation" && name === operation.id) ||
        (shape.kind === "gateProbe" && !!name && `can${upperFirst(name)}` === operation.id);
      if (operationCallName(shape) !== operation.id && !own) continue;
      if (routeSlot(shape.method, shape.path) !== routeSlot(operation.method, operation.path))
        continue;
      // An `operation all` and the list read share the token `all<Agg>`.
      found.set(
        `${shape.kind} ${shape.method} ${shape.path}`,
        own ? { ...shape, id: operation.id, idTokens: [operation.id] } : shape,
      );
    }
  }
  const at = (op: ApiOperationIR): readonly number[] => {
    const agg = ctx.aggregates.findIndex((a) => a.name === op.aggregate);
    const member = op.operation ? ctx.aggregates[agg]!.operations.indexOf(op.operation) : -1;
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
