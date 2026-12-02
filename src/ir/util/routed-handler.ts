// ---------------------------------------------------------------------------
// Routed-handler resolution — the ONE place that answers "does
// `api.<contextSlug>.<handlerName>(…)` name an explicit `route <METHOD> <PATH>
// -> <Context>.<Handler>` binding this compilation emits?".
//
// Shared on purpose by the three readers that must agree:
//   • `src/ir/validate/checks/test-checks.ts`      — is the call addressable?
//   • `src/ir/validate/checks/e2e-route-checks.ts` — does it match the route's
//     own arity / request shape?
//   • `src/system/e2e-render.ts`                   — what request does it emit?
// A second copy of the match is exactly how a validator and an emitter drift
// apart (the `create`-with-no-route case `e2e-route-checks.ts` was minted for),
// so the lookup, the path-token split and the param BINDING all live here and
// the three call sites only decide what to do with the answer.
//
// The binding mirrors what every backend's explicit-route emitter actually
// reads (`src/platform/hono/shared/explicit-handlers-builder.ts` `emitRouteHandler`,
// `src/generator/dotnet/explicit-handlers-emit.ts` `emitExplicitRouteController`,
// and their python / java / elixir twins): a handler param whose NAME is a
// `{token}` in the route path binds from the URL; every other param rides the
// JSON request body — except on the paged-run shape and on a bodyless method
// (`GET` / `DELETE` / `HEAD`), where the emitters put them on the query string
// instead (`routedParamSource`).
// ---------------------------------------------------------------------------

import { lowerFirst, snake } from "../../util/naming.js";
import { routedGates } from "../plan/gate-ladder.js";
import { routeConcurrency } from "../plan/route-concurrency.js";
import { resolveRoute, routeHandler } from "../plan/route-handler.js";
import { pagedReturn } from "../stdlib/generics.js";
import type {
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  DeployableIR,
  ParamIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
} from "../types/loom-ir.js";
import { requestRecordFor } from "./handler-contracts.js";
import { routePathTokens } from "./route-path.js";
import { wireStatus } from "./wire-policy.js";

/** Where one handler param's value rides on the wire. */
export type RoutedParamSource = "path" | "body" | "query";

export interface RoutedHandlerBinding {
  readonly param: ParamIR;
  readonly source: RoutedParamSource;
}

export interface RoutedHandlerTarget {
  readonly apiName: string;
  readonly route: RouteIR;
  readonly context: BoundedContextIR;
  readonly handler: CommandHandlerIR | QueryHandlerIR;
  readonly handlerKind: "command" | "query";
  /** One entry per declared param, in DECLARED order — which is also the
   *  positional order a `test e2e` call passes its arguments in. */
  readonly bindings: readonly RoutedHandlerBinding[];
}

/** `GET`/`DELETE` carry no request body (`fetch` refuses one), so a handler
 *  param that is not path-bound rides their query string. */
const BODYLESS_METHODS = new Set(["GET", "DELETE", "HEAD"]);

/** The paged-run shape the route emitters special-case: a `queryHandler`
 *  returning `<Agg> paged`, whose non-path params ride the QUERY STRING
 *  beside `page`/`pageSize`/`sort`/`dir` rather than a body. */
export function isPagedRun(h: CommandHandlerIR | QueryHandlerIR): boolean {
  const t = (h as QueryHandlerIR).returnType;
  return !!t && t.kind === "genericInstance" && t.ctor === "paged";
}

/** The apis a BACKEND deployable serves, in declaration order. */
export function apisServedBy(d: DeployableIR, apis: readonly ApiIR[]): ApiIR[] {
  const want = new Set(d.serves ?? []);
  return apis.filter((a) => want.has(a.name));
}

/** Spellings a `test e2e` body may use for a bounded-context / handler name.
 *  Deliberately the same shapes the aggregate slug accepts (`lowerFirst` and
 *  `snake`), so one rule covers every magic receiver. */
const matchesName = (name: string, slug: string): boolean =>
  name === slug || lowerFirst(name) === slug || snake(name) === slug;

/**
 * Resolve `api.<contextSlug>.<handlerSlug>(…)` to the routed handler it names.
 *
 * Resolution requires ALL THREE of: a bounded context on this deployable, a
 * command/query handler declared in it, and a `route … -> <Ctx>.<Handler>`
 * binding in an api the deployable serves.  Requiring the ROUTE is what keeps
 * this from shadowing an aggregate whose slug collides with a context name: a
 * handler with no route has no HTTP surface to drive, so it is not addressable
 * and the caller falls through to its ordinary aggregate error.
 */
export function resolveRoutedHandler(
  contextSlug: string,
  handlerSlug: string,
  contexts: readonly BoundedContextIR[],
  apis: readonly ApiIR[],
): RoutedHandlerTarget | undefined {
  for (const api of apis) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      const { context: ctx, routed } = resolved;
      if (!matchesName(ctx.name, contextSlug)) continue;
      if (!matchesName(routed.handler.name, handlerSlug)) continue;
      return {
        apiName: api.name,
        route,
        context: ctx,
        handler: routed.handler,
        handlerKind: routed.kind,
        bindings: bindParams(routed.handler, route),
      };
    }
  }
  return undefined;
}

/** Where one handler param (or request-record field) named `name` rides on
 *  `route`: the URL when it is a `{token}` of the path; else the query string
 *  on the paged-run shape or a bodyless method (`GET` / `DELETE` / `HEAD`,
 *  which `fetch` cannot give a body); else the JSON body.  A single-row read
 *  routed this way (`scaffoldGet`) answers on the same URL a declared find's
 *  `GET /<aggs>/<find>?<param>=…` did.  Every backend's explicit-route emitter
 *  binds by this rule. */
export function routedParamSource(name: string, route: RouteIR, paged: boolean): RoutedParamSource {
  if (routePathTokens(route.path).includes(name)) return "path";
  if (paged || BODYLESS_METHODS.has(route.method.toUpperCase())) return "query";
  return "body";
}

/** Per-param wire source, in declared order.  See the file header for why this
 *  mirrors the emitters rather than restating the wire in its own words. */
function bindParams(
  handler: CommandHandlerIR | QueryHandlerIR,
  route: RouteIR,
): RoutedHandlerBinding[] {
  const paged = isPagedRun(handler);
  return handler.params.map((param) => ({
    param,
    source: routedParamSource(param.name, route, paged),
  }));
}

/** Every `api.<ctx>.<handler>(…)` spelling this deployable answers — the
 *  "Available:" tail of an unresolved-call diagnostic. */
export function routedHandlerCallHints(
  contexts: readonly BoundedContextIR[],
  apis: readonly ApiIR[],
): string[] {
  const out: string[] = [];
  for (const api of apis) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      out.push(
        `api.${lowerFirst(resolved.context.name)}.${lowerFirst(resolved.routed.handler.name)}`,
      );
    }
  }
  return [...new Set(out)].sort();
}

/** One wire value a routed handler's route parses: a handler param, or one
 *  field of a `command`/`query` record param (a record binds field by field,
 *  each from where an equivalent flat param would ride). */
export interface RoutedRequestSlot {
  readonly name: string;
  readonly type: TypeIR;
  readonly source: RoutedParamSource;
}

/** How one handler param binds from the request: a flat param is one slot;
 *  a `command` / `query` record param is one slot per field, and the handler
 *  sees the record rebuilt from them.  `record` names the record then. */
export interface RoutedParamBinding {
  readonly param: ParamIR;
  readonly record?: string;
  readonly slots: readonly RoutedRequestSlot[];
}

/** Every handler param of `h` with the wire slots `route` parses for it, in
 *  declared order.  A paged run reads its non-path slots from the query
 *  string beside `page` / `pageSize` / `sort` / `dir`.  Every backend's
 *  explicit-route and paged-run emitter binds by this. */
export function routedParamBindings(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): RoutedParamBinding[] {
  const paged = routedPagedRun(h);
  return h.params.map((p) => {
    const rec = requestRecordFor(p.type, ctx);
    const fields = rec ? rec.fields.map((f) => ({ name: f.name, type: f.type })) : [p];
    const slots = fields.map((f) => ({
      name: f.name,
      type: f.type,
      source: routedParamSource(f.name, route, paged),
    }));
    return rec ? { param: p, record: rec.name, slots } : { param: p, slots };
  });
}

/** Every wire value `route` parses for handler `h`, in declared order.  Empty
 *  for a param-less handler, whose route parses nothing. */
function routedRequestSlots(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): RoutedRequestSlot[] {
  return routedParamBindings(route, h, ctx).flatMap((b) => b.slots);
}

/** The paged-run route shape: a DSL-bodied `queryHandler` returning
 *  `<Agg> paged`, whose route parses `page` / `pageSize` / `sort` / `dir` on
 *  top of its own params.  An extern handler's body is not the `Repo.run`
 *  the paged route is built around, so it binds like any other handler. */
export function routedPagedRun(h: CommandHandlerIR | QueryHandlerIR): boolean {
  return !h.extern && !!h.returnType && pagedReturn(h.returnType) !== null;
}

/** The error statuses a routed handler's route declares, ascending — the one
 *  set every backend publishes for it, because every backend's routed route
 *  answers each of them:
 *   - 400, a body the framework cannot parse;
 *   - the context's not-found status (`httpStatus NotFound` resolved), which a
 *     handler body that loads an absent row raises;
 *   - 415 where a JSON body is read (the media-type guard runs only then);
 *   - 403 where the body refuses a caller (`routedGates`: its own
 *     `requires`, its call-site gates, a query's by-id read deny);
 *   - 409 where the route reads `If-Match` (`routeConcurrency`);
 *   - 422 where any request part is parsed — a typed path / query param, a
 *     body field, or a paged run's `page` / `pageSize` — since a value that
 *     fails its type answers the shared wire-validation 422.  A param-less,
 *     un-paged route parses nothing and declares none. */
export function routedErrorStatuses(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): number[] {
  const paged = routedPagedRun(h);
  const slots = routedRequestSlots(route, h, ctx);
  const hasBody = !paged && slots.some((s) => s.source === "body");
  const validates = paged || slots.length > 0;
  const routed = routeHandler(route, ctx);
  const gated = routed !== undefined && routedGates(routed, ctx).length > 0;
  const statuses = [
    wireStatus("malformed-body"),
    ...(gated ? [wireStatus("forbidden", ctx.structuralErrorStatuses)] : []),
    wireStatus("not-found", ctx.structuralErrorStatuses),
    ...(hasBody ? [wireStatus("unsupported-media-type")] : []),
    ...(validates ? [wireStatus("field-invalid")] : []),
    ...(routeConcurrency(route, ctx, h)?.readsIfMatch ? [wireStatus("version-conflict")] : []),
  ];
  return [...new Set(statuses)].sort((a, b) => a - b);
}
