// How a generated route is registered.  `serve()` is `app.openapi()` with two
// differences.  The handler's context cannot write a response: an answer goes out
// through `answer()`, `answerEmpty()` or `answerProblem()` (`wire.ts`), so an
// exit that skips them does not compile.  And a request that carries a query key
// or a JSON field the route does not declare is refused (`known-input.ts`).
import {
  createRoute,
  type OpenAPIHono,
  type RouteConfig,
  type RouteHandler,
} from "@hono/zod-openapi";
import { refuseUnknown } from "./known-input";

/** The methods of hono's context that write a response. */
type Writes = "json" | "body" | "text" | "html" | "newResponse" | "redirect" | "render" | "notFound" | "res";

/** Hono's context `C` without its ways to write a response. */
export type RouteContext<C> = Omit<C, Writes>;

/** Register `route`.  The handler's inputs (`c.req.valid(…)`) and its answers are
 *  typed by the route, as `app.openapi()` types them.  `runtimeQuery` names the
 *  query keys the runtime reads on this route beside the declared ones. */
export function serve<R extends RouteConfig & { getRoutingPath(): string }>(
  app: OpenAPIHono,
  route: R,
  handler: (c: RouteContext<Parameters<RouteHandler<R>>[0]>) => ReturnType<RouteHandler<R>>,
  runtimeQuery: readonly string[] = [],
): void {
  const check = refuseUnknown(route.request, app.defaultHook ?? (() => undefined), runtimeQuery);
  const own = route.middleware ?? [];
  const middleware = [...(check ? [check] : []), ...(Array.isArray(own) ? own : [own])];
  app.openapi(createRoute({ ...route, middleware }), handler as never);
}
