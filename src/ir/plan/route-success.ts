// What an explicit route answers on success: the status and the body shape.
//
// One fact for every backend, read off two declarations and nothing else:
//
//   - the BODY follows the handler's result type.  A result of type `X id`
//     (an aggregate id) is always serialised as the object `{ "id": … }`, on
//     every route; any other result is the value itself; no result is no body.
//   - the STATUS is 200 (204 when there is no body) unless the api declares
//     `httpStatus <Record> -> 201` for the command record the route sends.
//
// The handler body is never inspected, so a hand-written route and a macro's
// route with the same declarations answer alike.

import type {
  ApiIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  RouteIR,
} from "../types/loom-ir.js";

/** The only status a `httpStatus <CommandRecord> -> <code>` line may declare. */
export const ROUTE_CREATED_STATUS = 201;

export type RouteBodyShape = "id-object" | "value" | "none";

export interface RouteSuccess {
  readonly status: 200 | 201 | 204 | RedirectStatus;
  readonly body: RouteBodyShape;
  /** The aggregate whose id the `{ id }` body carries; set iff `body` is
   *  `"id-object"`.  The body's schema is that aggregate's
   *  `Create<Agg>Response`, the one the derived create declares. */
  readonly idOf?: string;
}

/** The aggregate whose id `handler` answers (its result type is `X id`), or
 *  undefined.  Every route of such a handler serialises `{ "id": … }`, so the
 *  aggregate's `Create<Agg>Response` schema exists wherever one is declared. */
export function idResultOf(handler: CommandHandlerIR | QueryHandlerIR): string | undefined {
  const type = handler.returnType;
  return type?.kind === "id" ? type.targetName : undefined;
}

/** Whether a handler of `ctx` answers an id of `aggregate`: the aggregate's
 *  `Create<Agg>Response` schema is then declared even where no derived create
 *  is, since the `{ id }` body of those routes is typed through it. */
export function answersIdOf(
  ctx: Pick<EnrichedBoundedContextIR, "commandHandlers" | "queryHandlers">,
  aggregate: string,
): boolean {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].some(
    (h) => idResultOf(h) === aggregate,
  );
}

/** A redirect a route may answer (`httpStatus <Record> -> 3xx`). */
export type RedirectStatus = 301 | 302 | 303 | 307 | 308;

/** The success answer of `route`, which the api serves through `handler`. */
export function routeSuccess(
  api: Pick<ApiIR, "routeStatuses">,
  route: RouteIR,
  handler: CommandHandlerIR | QueryHandlerIR,
): RouteSuccess {
  const hasResult = handler.extern ? !!handler.returnType : !!handler.returnValue;
  const idOf = idResultOf(handler);
  const body: RouteBodyShape = !hasResult ? "none" : idOf ? "id-object" : "value";
  const declared =
    route.binding.kind === "send" ? api.routeStatuses[route.binding.record] : undefined;
  // A redirect answers its declared 3xx (the reply's `Location` names the
  // target); otherwise a declared 201, or 200 / 204 by whether there is a body.
  const status: RouteSuccess["status"] =
    declared === ROUTE_CREATED_STATUS
      ? 201
      : declared !== undefined && [301, 302, 303, 307, 308].includes(declared)
        ? (declared as RedirectStatus)
        : body === "none"
          ? 204
          : 200;
  return body === "id-object" && idOf ? { status, body, idOf } : { status, body };
}
