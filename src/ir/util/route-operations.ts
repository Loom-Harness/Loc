// The operations an api's explicit `route` entries expose to a page
// (`SalesApi.exportOrders`): the id a caller writes, the wire method and path,
// and the slots the route parses, in the order the handler declares them.
//
// A route is named by the handler it reaches (`camelId(opHandler(<handler>))`,
// the operationId the reference OpenAPI document gives it), so a page and the
// contract name the same operation the same way.

import { API_BASE_PATH } from "../../util/api-base.js";
import { camelId, opHandler } from "../../util/openapi-ids.js";
import { PAGING_CONTROLS, PAGING_WIRE } from "../../util/paging-controls.js";
import { type RoutedHandler, resolveRoute, startedWorkflow } from "../plan/route-handler.js";
import { workflowRequestParams } from "../plan/workflow-request.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { aggregateBase, routeSlot } from "./api-surface.js";
import { pagingControls, writtenPageControls } from "./paged-run.js";
import { type RoutedParamSource, routedPagedRun, routedParamBindings } from "./routed-handler.js";
import { commandCreateResult } from "./workflow-command-route.js";

/** One slot a route parses from the request. */
export interface RouteOperationParam {
  readonly name: string;
  readonly type: TypeIR;
  readonly location: RoutedParamSource;
  /** The name it carries on the wire: its binding's (`text: query "q"`
   *  rides as `q`), else its own. */
  readonly wire: string;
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
  /** The workflow whose command route this is (`POST /workflows/<w>`): a page
   *  names it only as a `WorkflowForm`'s operand. */
  readonly startsWorkflow?: string;
  /** The aggregate whose create's route this is (`POST /orders`), whatever the
   *  handler does there: a `CreateForm` takes it. */
  readonly creates?: string;
  /** The aggregate whose destroy's route this is (`DELETE /orders/{id}`), when
   *  the request is the `id` alone: a `DestroyForm` takes it. */
  readonly destroys?: string;
}

/** One route that reaches a handler, with the operation a page sees of it. */
export interface ResolvedRouteOperation {
  readonly operation: RouteOperation;
  readonly route: RouteIR;
  readonly context: BoundedContextIR;
  readonly routed: RoutedHandler;
}

/** The query controls a paged handler's route reads beside its own parameters:
 *  the page window, and the order of a run (one row's records, a workflow's
 *  instances and a projection's rows page in the order of their read).  All optional, as the route defaults them. */
function pageControls(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): { name: string; type: TypeIR; location: "query"; wire: string }[] {
  const written = new Set(writtenPageControls(h, ctx).map((c) => c.name));
  const controls = routedPagedRun(h)
    ? pagingControls(h as QueryHandlerIR)
    : PAGING_CONTROLS.filter((c) => written.has(c));
  return controls.map((name) => ({
    name,
    type: {
      kind: "optional",
      inner: { kind: "primitive", name: name === "page" || name === "pageSize" ? "int" : "string" },
    },
    location: "query",
    wire: PAGING_WIRE[name],
  }));
}

/** What the route of a write stands for, read off its slot: the create or the
 *  destroy of one aggregate. */
function lifecyclePlace(
  method: string,
  path: string,
  params: readonly RouteOperationParam[],
  contexts: readonly BoundedContextIR[],
): Pick<RouteOperation, "creates" | "destroys"> {
  const slot = routeSlot(method, path);
  for (const agg of contexts.flatMap((c) => c.aggregates)) {
    if (agg.isAbstract) continue;
    const base = aggregateBase(agg.name);
    if (slot === routeSlot("POST", base)) return { creates: agg.name };
    if (slot !== routeSlot("DELETE", `${base}/{id}`)) continue;
    return params.length === 1 && params[0]!.name === "id" ? { destroys: agg.name } : {};
  }
  return {};
}

/** The routes among `routes` that reach a handler in `contexts`, one per
 *  operation id (the first route of a name is the operation). */
export function resolvedRouteOperations(
  routes: readonly RouteIR[],
  contexts: readonly BoundedContextIR[],
): ResolvedRouteOperation[] {
  const out: ResolvedRouteOperation[] = [];
  for (const route of routes) {
    const resolved = resolveRoute(route, contexts);
    if (!resolved) continue;
    const h = resolved.routed.handler;
    const id = camelId(opHandler(h.name));
    if (out.some((o) => o.operation.id === id)) continue;
    const params = routedParamBindings(route, h, resolved.context).flatMap((b) =>
      b.slots.map((s) => ({ name: s.name, type: s.type, location: s.source, wire: s.wire })),
    );
    const path = `${API_BASE_PATH}${route.path}`;
    out.push({
      route,
      context: resolved.context,
      routed: resolved.routed,
      operation: {
        id,
        method: route.method.toUpperCase(),
        path,
        params,
        ...lifecyclePlace(route.method, path, params, [
          resolved.context,
          ...contexts.filter((c) => c !== resolved.context),
        ]),
        ...(h.returnType ? { responseType: h.returnType } : {}),
      },
    });
  }
  return out;
}

/** The explicit routes among `routes` that reach a handler in `contexts`. */
export function routeOperationsOf(
  routes: readonly RouteIR[],
  contexts: readonly BoundedContextIR[],
): RouteOperation[] {
  const out: RouteOperation[] = resolvedRouteOperations(routes, contexts).map((r) => r.operation);
  for (const { id, route, context, workflow, beside } of workflowStartRoutes(routes, contexts)) {
    if (out.some((o) => o.id === id)) continue;
    out.push({
      id,
      method: "POST",
      path: `${API_BASE_PATH}${route.path}`,
      params: beside
        ? workflowRequestParams(workflow, context).map((p) => ({
            name: p.name,
            type: p.type,
            location: "body" as const,
            wire: p.name,
          }))
        : [],
      // A `WorkflowForm` is the form of the workflow's own start.  One beside it
      // (`/workflows/<w>/<name>`) is a write like any other: an `OperationForm` takes it.
      ...(beside ? besideAnswer(workflow) : { startsWorkflow: workflow.name }),
    });
  }
  return out;
}

/** What a named start answers a page: its create's declared result. */
function besideAnswer(workflow: WorkflowIR): Pick<RouteOperation, "responseType"> {
  const result = commandCreateResult(workflow);
  return result ? { responseType: result.type } : {};
}

/** A route that is a workflow's own command route. */
export interface WorkflowStartRoute {
  /** The operation id: it reaches no handler (the command route answers its
   *  slot), so it is named by the start record it sends. */
  readonly id: string;
  readonly route: RouteIR;
  readonly context: BoundedContextIR;
  /** The workflow as this start runs it: with its `create`'s parameters and result. */
  readonly workflow: WorkflowIR;
  /** A named `create` beside the workflow's own start. */
  readonly beside: boolean;
}

/** The workflow command routes among `routes`. */
export function workflowStartRoutes(
  routes: readonly RouteIR[],
  contexts: readonly BoundedContextIR[],
): WorkflowStartRoute[] {
  return routes.flatMap((route) => {
    const b = route.binding;
    const context = b.kind === "send" ? contexts.find((c) => c.name === b.context) : undefined;
    const workflow = context && startedWorkflow(route, context);
    return b.kind === "send" && context && workflow
      ? [
          {
            id: camelId(opHandler(b.record)),
            route,
            context,
            workflow,
            beside: !context.workflows.includes(workflow),
          },
        ]
      : [];
  });
}

/** The same operations as a page calls them: a paged handler's also takes its
 *  route's page controls (`SalesApi.getOrderHistory(id: id, page: p)`). */
export function pageRouteOperationsOf(
  routes: readonly RouteIR[],
  contexts: readonly BoundedContextIR[],
): RouteOperation[] {
  const resolved = new Map(
    resolvedRouteOperations(routes, contexts).map((r) => [r.operation.id, r]),
  );
  return routeOperationsOf(routes, contexts).map((operation) => {
    const at = resolved.get(operation.id);
    if (!at) return operation;
    const own = new Set(operation.params.map((p) => p.name));
    return {
      ...operation,
      params: [
        ...operation.params,
        ...pageControls(at.routed.handler, at.context).filter((c) => !own.has(c.name)),
      ],
    };
  });
}
