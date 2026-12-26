import {
  type Api,
  type ApiStatus,
  type BoundedContext,
  isAggregate,
  type Route,
  type Subdomain,
} from "../../../language/generated/ast.js";
import { plural } from "../../../util/naming.js";
import { MEMBERSHIP_FEED_HANDLER, MEMBERSHIP_FEED_PATH } from "../../../util/principal.js";
import { defineMacro, handlerRef, httpStatus, route, sendRoute } from "../../api/index.js";
import {
  canHandlerName,
  canRecordName,
  canRoutePath,
  collectionPath,
  eventStreamHandlerName,
  eventStreamReadTargets,
  eventStreamRoutePath,
  handlerTargets,
  historyHandlerName,
  historyReadTargets,
  historyRoutePath,
  ID_PARAM,
  instanceGetHandlerName,
  instanceListHandlerName,
  instanceReadTargets,
  instanceRoutePath,
  listHandlerName,
  listReadTargets,
  listRoutePath,
  PROJECTION_KEY_PARAM,
  permissionQueryTargets,
  projectionGetHandlerName,
  projectionListHandlerName,
  projectionReadTargets,
  projectionRoutePath,
  queryProjectionReadTargets,
  queryRecordName,
  routeSlotOf,
  scaffoldNameConflicts,
  targetMethod,
  targetPath,
  targetRecordName,
  unpagedListTargets,
  workflowStartRoutePath,
  workflowStartTargets,
} from "./_handlers-shared.js";
import { operationBaseName } from "./_operation-names.js";

/** The handler or record a route the author wrote reaches. */
const routedName = (r: Route): string | undefined => r.target?.handler ?? r.sends?.record;

/** `GET /<registry>/search`, where `ctx` holds the registry's `Search<Registries>`
 *  query and handler (`src/macros/stdlib/registry-search.ts`). */
function registrySearchOf(
  ctx: BoundedContext,
  registries: ReadonlySet<string> | undefined,
): { name: string; path: string } | undefined {
  const members = ctx.members ?? [];
  const registry = members.find((m) => isAggregate(m) && registries?.has(m.name));
  if (!registry || !isAggregate(registry)) return undefined;
  const name = `Search${plural(registry.name)}`;
  const has = (type: string) =>
    members.some((m) => m.$type === type && "name" in m && m.name === name);
  if (!has("QueryHandler") || !has("PayloadDecl")) return undefined;
  return { name, path: `${collectionPath(registry.name)}/search` };
}

/** Emit a `route <METHOD> <path> -> <Context>.<Handler>` for every eligible
 * source of every aggregate across the named subdomain's contexts
 * (unfoldable-api-derivation.md, A3 + A3.2).  The HTTP method and path depend on
 * the source kind:
 *
 *   api SalesApi has routes(of: Sales)
 *
 *   ↓ SalesApi gains
 *
 *   route GET  "/orders/by_status"          -> Ordering.ByStatus
 *   route GET  "/orders/{id}"               -> Ordering.GetOrderById
 *   route POST "/orders"                    -> Ordering.CreateOrder
 *   route POST "/orders/{id}/cancel"        -> Ordering.CancelOrder
 *   route GET  "/orders/{id}/can_ship"      -> Ordering.canShipOrder
 *   route POST "/workflows/ship"            send Ordering.StartShip
 *
 * Host-local: the routes splice into the api's own `routes[]`.  The route's
 * method, path, and handler segment are all derived from the SAME
 * `handlerTargets` selection + `target*` helpers that `handlers` uses,
 * so a route always resolves to a handler that macro emitted.
 *
 * Each aggregate's finds are emitted BEFORE its get-by-id.  These routes own
 * their slots outright (D-EXPLICIT-ROUTE-WINS), and node, python and elixir
 * match in registration order — `GET /orders/{id}` registered first would
 * swallow `GET /orders/by_status`.
 * `handlers` must be applied to each targeted context
 * (`context X has handlers`) to supply those handlers. */
export default defineMacro({
  name: "routes",
  target: "api",
  late: true,
  apiVersion: 1,
  description:
    "Emits a route per operation, create, and get-by-id read of every " +
    "aggregate in the named subdomain — POST for writes, GET for reads — " +
    "targeting the handler handlers emits for it.",
  params: {
    of: { kind: "ref", of: "Subdomain" },
  },
  expand({ args, target, facts }) {
    const sub = args.of as Subdomain;
    const out: (Route | ApiStatus)[] = [];
    // A route the api's author wrote owns its slot (D-EXPLICIT-ROUTE-WINS), so
    // the scaffold leaves that slot alone rather than mount a second route on it.
    const authored = new Set(
      ((target as Api).routes ?? []).map((r) => routeSlotOf(r.method, r.path)),
    );
    for (const ctx of sub.contexts ?? []) {
      // A name an authored declaration holds is refused by `handlers`,
      // which emits nothing under it; the route to it is not emitted either.
      const taken = new Set(scaffoldNameConflicts(ctx).map((c) => c.name));
      // The registry search, before the registry's `/{id}` read so `search` is
      // never taken for an id.  The tenancy block writes its handler.
      const search = registrySearchOf(ctx, facts?.registries);
      if (
        search &&
        !authored.has(routeSlotOf("GET", search.path)) &&
        !((target as Api).routes ?? []).some((r) => routedName(r) === search.name)
      ) {
        out.push(sendRoute("GET", search.path, ctx.name, search.name));
      }
      for (const t of handlerTargets(ctx)) {
        if (authored.has(routeSlotOf(targetMethod(t), targetPath(t)))) continue;
        out.push(sendRoute(targetMethod(t), targetPath(t), ctx.name, targetRecordName(t)));
        // A create answers `201 { id }`; the status is declared on the api, not
        // read off the handler body.
        if (t.kind === "create") out.push(httpStatus(targetRecordName(t), 201));
      }
      // The permission queries: `GET /<coll>/{id}/can_<op>`, the slot the
      // derived probe would otherwise serve (an explicit route claims it).
      for (const { agg, op } of permissionQueryTargets(ctx)) {
        if (taken.has(canHandlerName(operationBaseName(op.name, agg)))) continue;
        if (taken.has(canRecordName(operationBaseName(op.name, agg)))) continue;
        if (authored.has(routeSlotOf("GET", canRoutePath(agg.name, op.name)))) continue;
        out.push(
          sendRoute(
            "GET",
            canRoutePath(agg.name, op.name),
            ctx.name,
            canRecordName(operationBaseName(op.name, agg)),
          ),
        );
      }
      // A workflow start sends the record its primary create catches (the
      // implicit `Start<W>`, or the declared command record) at the workflow's
      // command route path, which that route answers.
      for (const { workflow: w, record, createName } of workflowStartTargets(ctx)) {
        const path = workflowStartRoutePath(w.name, createName);
        if (taken.has(record) || authored.has(routeSlotOf("POST", path))) continue;
        out.push(sendRoute("POST", path, ctx.name, record));
      }
      // The history reads and a folded projection's reads, at the paths the
      // derived surface serves them on.  A read with a request record is sent
      // its record; the list read takes none and is routed to its handler.
      const reads: { path: string; handler: string; record: boolean }[] = [
        ...[...listReadTargets(ctx), ...unpagedListTargets(ctx)].map(({ agg }) => ({
          path: listRoutePath(agg, ctx),
          handler: listHandlerName(agg, ctx),
          record: false,
        })),
        ...historyReadTargets(ctx).map(({ agg }) => ({
          path: historyRoutePath(agg.name),
          handler: historyHandlerName(agg.name),
          record: true,
        })),
        ...eventStreamReadTargets(ctx).map(({ agg }) => ({
          path: eventStreamRoutePath(agg.name),
          handler: eventStreamHandlerName(agg.name),
          record: false,
        })),
        ...projectionReadTargets(ctx).flatMap(({ projection: p }) => [
          {
            path: projectionRoutePath(p.name),
            handler: projectionListHandlerName(p.name),
            record: false,
          },
          {
            path: `${projectionRoutePath(p.name)}/{${PROJECTION_KEY_PARAM}}`,
            handler: projectionGetHandlerName(p.name),
            record: true,
          },
        ]),
        ...queryProjectionReadTargets(ctx).map(({ projection: p, handler, params }) => ({
          path: projectionRoutePath(p.name),
          handler,
          record: params.length > 0,
        })),
        ...instanceReadTargets(ctx).flatMap(({ workflow: w }) => [
          {
            path: instanceRoutePath(w.name),
            handler: instanceListHandlerName(w.name),
            record: false,
          },
          {
            path: `${instanceRoutePath(w.name)}/{${ID_PARAM}}`,
            handler: instanceGetHandlerName(w.name),
            record: true,
          },
        ]),
      ];
      for (const { path, handler, record } of reads) {
        if (taken.has(handler) || (record && taken.has(queryRecordName(handler)))) continue;
        if (authored.has(routeSlotOf("GET", path))) continue;
        out.push(
          record
            ? sendRoute("GET", path, ctx.name, queryRecordName(handler))
            : route("GET", path, handlerRef(ctx.name, handler)),
        );
      }
      // The tenancy's membership feed, tenant-less: the tenant switcher's "your
      // tenants" source.  The membership macro emits its handler.
      const holdsMembership = (ctx.members ?? []).some(
        (m) => isAggregate(m) && facts?.memberships?.has(m.name),
      );
      if (holdsMembership && !authored.has(routeSlotOf("GET", MEMBERSHIP_FEED_PATH))) {
        out.push(route("GET", MEMBERSHIP_FEED_PATH, handlerRef(ctx.name, MEMBERSHIP_FEED_HANDLER)));
      }
    }
    return out;
  },
});
