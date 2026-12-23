// The explicit routes a page reaches only as a link, and the `tenant` query
// parameter such a link names its tenant with.
//
// A browser following a link sends no request header, so a link-only route (a
// GET answering a raw body or a redirect) reads the tab's tenant from the query
// string in place of the switch header.  One list, read by the frontend
// contract (which links carry the parameter), the node middleware (which
// routes read it), the reference OpenAPI document and the validator.

import type { ApiIR, BoundedContextIR } from "../types/loom-ir.js";
import { routeOperationsOf } from "../util/route-operations.js";
import { routeReadRefusal } from "./page-calls.js";

/** The query parameter a link names its tenant with. */
export const LINK_TENANT_PARAM = "tenant";

export interface LinkOnlyRoute {
  api: string;
  operationId: string;
  /** Wire path, `API_BASE_PATH` included, `{name}` placeholders kept. */
  path: string;
  /** The wire names of the query parameters the route binds itself. */
  queryParams: readonly string[];
}

export function linkOnlyRoutes(
  apis: readonly ApiIR[],
  contexts: readonly BoundedContextIR[],
  subdomains: readonly { contexts: readonly BoundedContextIR[] }[],
): LinkOnlyRoute[] {
  const out: LinkOnlyRoute[] = [];
  for (const api of apis) {
    for (const op of routeOperationsOf(api.routes, contexts)) {
      const refusal = routeReadRefusal(
        { kind: "route", method: op.method, apiName: api.name, operationId: op.id } as Parameters<
          typeof routeReadRefusal
        >[0],
        {
          apis: [api],
          subdomains: subdomains as Parameters<typeof routeReadRefusal>[1]["subdomains"],
        },
      );
      if (refusal !== "raw-body" && refusal !== "redirect") continue;
      out.push({
        api: api.name,
        operationId: op.id,
        path: op.path,
        queryParams: op.params.filter((p) => p.location === "query").map((p) => p.wire),
      });
    }
  }
  return out;
}
