// How a generated route is registered.  `serve()` is `app.openapi()` with one
// difference: the handler's context cannot write a response.  An answer goes out
// through `answer()`, `answerEmpty()` or `answerProblem()` (`wire.ts`), so an
// exit that skips them does not compile.
import type {
  OpenAPIHono,
  RouteConfig,
  RouteHandler,
} from "@hono/zod-openapi";

/** The methods of hono's context that write a response. */
type Writes = "json" | "body" | "text" | "html" | "newResponse" | "redirect" | "render" | "notFound" | "res";

/** Hono's context `C` without its ways to write a response. */
export type RouteContext<C> = Omit<C, Writes>;

/** Register `route`.  The handler's inputs (`c.req.valid(…)`) and its answers are
 *  typed by the route, as `app.openapi()` types them. */
export function serve<R extends RouteConfig & { getRoutingPath(): string }>(
  app: OpenAPIHono,
  route: R,
  handler: (c: RouteContext<Parameters<RouteHandler<R>>[0]>) => ReturnType<RouteHandler<R>>,
): void {
  app.openapi(route, handler as never);
}
