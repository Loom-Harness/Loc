// The routes a deployable mounts that read no request body.
//
// A route reads a JSON body only where a handler parameter (or a request-record
// field) rides it, or where it stands in for the derived create.  Every other
// route with a body-carrying method — a parameterless operation above all —
// answers any request, whatever its content type or body: it declares neither
// the malformed-body 400 nor the media-type 415, and a backend's request-body
// contract (the media-type refusal a framework layer applies ahead of the
// action) lets the request through to it.  A backend whose contract sits ahead
// of routing reads this list; one that binds the body per action needs no list.

import { API_BASE_PATH } from "../../util/api-base.js";
import type { ApiIR, BoundedContextIR } from "../types/loom-ir.js";
import { servedOperations } from "../util/api-surface.js";
import { routeReadsBody } from "../util/routed-handler.js";
import { contextOperations } from "./repo-polymorphic.js";
import { resolveRoute } from "./route-handler.js";

/** One route that reads no body: its method (upper case) and its absolute path
 *  with `{param}` segments. */
export interface BodylessRoute {
  readonly method: "POST" | "PUT" | "PATCH";
  readonly path: string;
}

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

/** The body-carrying-method routes `contexts` and the served `apis` mount that
 *  read no body — the derived operations that take no parameter and the
 *  explicit routes whose handler binds nothing from the body. */
export function bodylessRoutes(
  contexts: readonly BoundedContextIR[],
  apis: readonly ApiIR[],
): BodylessRoute[] {
  const out: BodylessRoute[] = [];
  const add = (method: string, path: string): void => {
    const m = method.toUpperCase();
    if (!BODY_METHODS.has(m)) return;
    if (!out.some((r) => r.method === m && r.path === path)) {
      out.push({ method: m as BodylessRoute["method"], path });
    }
  };
  for (const ctx of contexts) {
    for (const op of servedOperations(contextOperations(ctx))) {
      if (op.kind === "operation" && !op.params.some((p) => p.location === "body")) {
        add(op.method, op.path);
      }
    }
  }
  for (const api of apis) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      if (!routeReadsBody(route, resolved.routed.handler, resolved.context)) {
        add(route.method, `${API_BASE_PATH}${route.path}`);
      }
    }
  }
  return out;
}
