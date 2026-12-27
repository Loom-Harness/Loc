// `loom.route-path-reserved` — a modelled route at an address the generated
// runtime keeps for itself (`src/util/platform-paths.ts`), on every target.
//
// Under `/api` the full served address decides.  Beside it the runtime keeps the
// exact names (`GET /health`), so `/healthz` is free.  The routes Loom writes for a built-in
// aggregate stand under its segment; the same routes written out (`unfold`)
// are those routes, so each is allowed at its own address alone.

import { diagMessage } from "../../../diagnostics/messages.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { builtinAggregate, servedPerContext } from "../../../util/builtin-aggregates.js";
import { snake } from "../../../util/naming.js";
import {
  isNamedBesideApi,
  RESERVED_API_SEGMENTS,
  reservedAddressOf,
} from "../../../util/platform-paths.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { resolveRoute } from "../../plan/route-handler.js";
import type { AggregateIR, BoundedContextIR, RouteIR, SystemIR } from "../../types/loom-ir.js";
import { handlerAction } from "../../util/handler-action.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Whether `route` is the one Loom writes for a built-in: the action its handler
 *  is, at the address the scaffold gives that action. */
function isBuiltinsOwn(route: RouteIR, contexts: readonly BoundedContextIR[]): boolean {
  const target = resolveRoute(route, contexts);
  if (!target) return false;
  const { context, routed } = target;
  // A frozen target's model leaves the built-in out, and its routes with it.
  if (
    routed.handler.statements.some(
      (s) =>
        s.kind === "repo-let" &&
        builtinAggregate(s.aggName) &&
        !context.aggregates.some((a) => a.name === s.aggName),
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

/** An aggregate whose collection address is reserved, by its declared plural.
 *  Its routes are derived or scaffolded from it, so the plural is what to
 *  change, once. */
const reservedCollection = (a: AggregateIR): boolean =>
  !a.builtin && !a.isAbstract && RESERVED_API_SEGMENTS.includes(routeSegmentFor(a.name));

export function validatePlatformPaths(
  sys: Pick<SystemIR, "apis" | "subdomains">,
  diags: LoomDiagnostic[],
): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const taken = new Set<string>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates.filter(reservedCollection)) {
      const address = `${API_BASE_PATH}/${routeSegmentFor(agg.name)}`;
      taken.add(address);
      diags.push({
        severity: "error",
        code: "loom.route-path-reserved",
        message: diagMessage("loom.route-path-reserved#aggregate", { name: agg.name, address }),
        source: `${ctx.name}/${agg.name}`,
        origin: agg.origin,
      });
    }
  }
  for (const api of sys.apis) {
    for (const route of api.routes) {
      if (isNamedBesideApi(route)) {
        const label = `${route.method.toUpperCase()} ${route.path}`;
        diags.push({
          severity: "error",
          code: "loom.route-path-reserved",
          message: diagMessage("loom.route-path-reserved#beside", { api: api.name, route: label }),
          source: `${api.name}/${label}`,
          origin: route.origin,
        });
        continue;
      }
      const address = reservedAddressOf(route.path);
      if (!address || taken.has(address) || isBuiltinsOwn(route, contexts)) continue;
      const label = `${route.method.toUpperCase()} ${route.path}`;
      diags.push({
        severity: "error",
        code: "loom.route-path-reserved",
        message: diagMessage("loom.route-path-reserved", {
          api: api.name,
          route: label,
          served: `${API_BASE_PATH}${route.path}`,
          address,
        }),
        source: `${api.name}/${label}`,
        origin: route.origin,
      });
    }
  }
}
