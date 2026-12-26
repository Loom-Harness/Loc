// The lines of an api: `route` and `httpStatus`.
//
// The path a route is served at: it starts with `/` and writes a parameter as
// `{id}`.  The path is appended to the api's base as it stands, so `"orders"`
// would be served at `/apiorders`.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { type Api, isApi, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

function isRoutePath(path: string): boolean {
  const fixed = path.replace(/\{[A-Za-z_]\w*\}/g, "x");
  return fixed.startsWith("/") && !/[{}?#\s]|\/:/.test(fixed);
}

function checkPaths(api: Api, accept: ValidationAcceptor): void {
  for (const route of api.routes) {
    if (isRoutePath(route.path)) continue;
    const braces = route.path.replace(/\/:([A-Za-z_]\w*)/g, "/{$1}");
    const wanted = braces.startsWith("/") ? braces : `/${braces}`;
    accept(
      "error",
      diagMessage("loom.route-path-invalid", {
        method: route.method,
        path: route.path,
        wanted: isRoutePath(wanted) ? wanted : undefined,
      }),
      { node: route, property: "path", code: "loom.route-path-invalid" },
    );
  }
}

/** One `httpStatus` line per record: a second replaces the first. */
function checkStatusLines(api: Api, accept: ValidationAcceptor): void {
  const seen = new Set<string>();
  for (const line of api.statuses) {
    if (seen.has(line.error))
      accept(
        "error",
        diagMessage("loom.api-status-duplicate", { api: api.name, record: line.error }),
        { node: line, property: "error", code: "loom.api-status-duplicate" },
      );
    seen.add(line.error);
  }
}

export function checkApiRoutes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isApi(node)) continue;
    checkPaths(node, accept);
    checkStatusLines(node, accept);
  }
}
