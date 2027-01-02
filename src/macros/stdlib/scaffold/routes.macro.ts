import { diagMessage } from "../../../diagnostics/messages.js";
import {
  type Api,
  type ApiStatus,
  type BoundedContext,
  isAggregate,
  isPayloadDecl,
  type Route,
  type Subdomain,
} from "../../../language/generated/ast.js";
import { isServedOperation } from "../../../language/served-operation.js";
import { type BoundDecl, isBoundDecl } from "../../../language/tenancy-scope.js";
import { plural } from "../../../util/naming.js";
import { MEMBERSHIP_FEED_HANDLER, MEMBERSHIP_FEED_PATH } from "../../../util/principal.js";
import { defineMacro, httpStatus, sendRoute } from "../../api/index.js";
import {
  canHandlerName,
  canRecordName,
  canRoutePath,
  collectionPath,
  eventStreamHandlerName,
  eventStreamReadTargets,
  eventStreamRoutePath,
  handlerMismatches,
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
  targetAction,
  targetMethod,
  targetPath,
  targetRecordName,
  unpagedListTargets,
  workflowStartRoutePath,
  workflowStartTargets,
} from "./_handlers-shared.js";
import { handlersCalls, operationBaseName, writesHandlers } from "./_operation-names.js";

/** The record a route the author wrote sends. */
const routedName = (r: Route): string | undefined => r.sends?.record;

/** `GET /<registry>/search`, where `ctx` holds the registry's `Search<Registries>`
 *  query and handler (`src/macros/stdlib/registry-search.ts`). */
function registrySearchOf(
  ctx: BoundedContext,
  registries: readonly BoundDecl[] | undefined,
): { name: string; path: string } | undefined {
  const members = ctx.members ?? [];
  const registry = members
    .filter(isAggregate)
    .find((m) => registries?.some((r) => isBoundDecl(m, r)));
  if (!registry) return undefined;
  const name = `Search${plural(registry.name)}`;
  const has = (type: string) =>
    members.some((m) => m.$type === type && "name" in m && m.name === name);
  if (!has("QueryHandler") || !has("PayloadDecl")) return undefined;
  return { name, path: `${collectionPath(registry.name)}/search` };
}

/** Emit a `route <METHOD> <path> send <Context>.<Record>` for every eligible
 * source of every aggregate across the named subdomain's contexts
 * (unfoldable-api-derivation.md, A3 + A3.2).  The HTTP method and path depend on
 * the source kind:
 *
 *   api SalesApi has routes(of: Sales)
 *
 *   ↓ SalesApi gains
 *
 *   route GET  "/orders/by_status"          send Ordering.ByStatus
 *   route GET  "/orders/{id}"               send Ordering.GetOrderById
 *   route POST "/orders"                    send Ordering.CreateOrder
 *   route POST "/orders/{id}/cancel"        send Ordering.CancelOrder
 *   route GET  "/orders/{id}/can_ship"      send Ordering.CanShipOrder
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
  noUnfold:
    "'routes(of: …)' also says which subdomain the api covers, and no list of routes says that.",
  apiVersion: 1,
  description:
    "Emits a route per operation, create, and get-by-id read of every " +
    "aggregate in the named subdomain — POST for writes, GET for reads — " +
    "targeting the handler handlers emits for it.",
  params: {
    of: { kind: "ref", of: "Subdomain" },
  },
  expand({ args, target, error, facts }) {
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
      // A handler of the source is the route's only when it acts on the route's
      // aggregate; any other would run on a row the path does not name.
      const mismatches = new Map(handlerMismatches(ctx).map((m) => [m.record, m.message]));
      const refused = (record: string): boolean => {
        const message = mismatches.get(record);
        if (message !== undefined) error?.("loom.route-handler-mismatch", message);
        return message !== undefined;
      };
      // A header that names its handlers one by one may leave out a declaration whose
      // requests are routed here: the error names it, once.
      const named = handlersCalls(ctx);
      const leftOut = new Map<string, string[]>();
      const sends = (owner: string, record: string): string => {
        const held = (ctx.members ?? []).some((m) => isPayloadDecl(m) && m.name === record);
        if (named.length > 0 && !writesHandlers(ctx, owner) && !held)
          leftOut.set(owner, [...(leftOut.get(owner) ?? []), record]);
        return record;
      };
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
        const action = targetAction(t);
        if (action && !isServedOperation(action)) continue;
        if (authored.has(routeSlotOf(targetMethod(t), targetPath(t)))) continue;
        if (refused(targetRecordName(t))) continue;
        out.push(
          sendRoute(
            targetMethod(t),
            targetPath(t),
            ctx.name,
            sends(t.agg.name, targetRecordName(t)),
          ),
        );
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
        if (refused(canRecordName(operationBaseName(op.name, agg)))) continue;
        out.push(
          sendRoute(
            "GET",
            canRoutePath(agg.name, op.name),
            ctx.name,
            sends(agg.name, canRecordName(operationBaseName(op.name, agg))),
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
      // derived surface serves them on.  Each is sent
      // the record its handler takes.
      const reads: { owner: string; path: string; handler: string }[] = [
        ...[...listReadTargets(ctx, facts), ...unpagedListTargets(ctx, facts)].map(({ agg }) => ({
          owner: agg.name,
          path: listRoutePath(agg, ctx),
          handler: listHandlerName(agg, ctx),
        })),
        ...historyReadTargets(ctx).map(({ agg }) => ({
          owner: agg.name,
          path: historyRoutePath(agg.name),
          handler: historyHandlerName(agg.name),
        })),
        ...eventStreamReadTargets(ctx).map(({ agg }) => ({
          owner: agg.name,
          path: eventStreamRoutePath(agg.name),
          handler: eventStreamHandlerName(agg.name),
        })),
        ...projectionReadTargets(ctx).flatMap(({ projection: p }) => [
          {
            owner: p.name,
            path: projectionRoutePath(p.name),
            handler: projectionListHandlerName(p.name),
          },
          {
            owner: p.name,
            path: `${projectionRoutePath(p.name)}/{${PROJECTION_KEY_PARAM}}`,
            handler: projectionGetHandlerName(p.name),
          },
        ]),
        ...queryProjectionReadTargets(ctx).map(({ projection: p, handler }) => ({
          owner: p.name,
          path: projectionRoutePath(p.name),
          handler,
        })),
        ...instanceReadTargets(ctx).flatMap(({ workflow: w }) => [
          {
            owner: w.name,
            path: instanceRoutePath(w.name),
            handler: instanceListHandlerName(w.name),
          },
          {
            owner: w.name,
            path: `${instanceRoutePath(w.name)}/{${ID_PARAM}}`,
            handler: instanceGetHandlerName(w.name),
          },
        ]),
      ];
      for (const { owner, path, handler } of reads) {
        if (taken.has(handler) || taken.has(queryRecordName(handler))) continue;
        if (authored.has(routeSlotOf("GET", path))) continue;
        if (refused(queryRecordName(handler))) continue;
        out.push(sendRoute("GET", path, ctx.name, sends(owner, queryRecordName(handler))));
      }
      for (const [name, records] of leftOut)
        error?.(
          "loom.route-send-record",
          diagMessage("loom.route-send-record#by-name", {
            context: ctx.name,
            name,
            records: records.map((record) => `'${record}'`).join(", "),
          }),
        );
      // The tenancy's membership feed, tenant-less: the tenant switcher's "your
      // tenants" source.  The membership macro emits its handler.
      const holdsMembership = (ctx.members ?? []).some(
        (m) => isAggregate(m) && facts?.memberships?.some((b) => isBoundDecl(m, b)),
      );
      if (holdsMembership && !authored.has(routeSlotOf("GET", MEMBERSHIP_FEED_PATH))) {
        out.push(sendRoute("GET", MEMBERSHIP_FEED_PATH, ctx.name, MEMBERSHIP_FEED_HANDLER));
      }
    }
    return out;
  },
});
