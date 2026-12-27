// node/Hono emission of the query-time projection `requires` gate — a
// 403-before-query check (`ForbiddenError`) mapped to HTTP 403, the read-side
// twin of the find gate.  A gated projection reads `currentUser` and throws
// before the repo call; an ungated sibling has no gate.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
  system S {
    roles { admin }
    user { id: string role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain D { context C has handlers {
      aggregate Order is optimisticallyConcurrent { status: string }
      projection AdminOrders requires currentUser.role == admin {
        status: string
        from Order as o
        select status = o.status
      }
      projection LiveOrders {
        status: string
        from Order as o where o.status == "open"
        select status = o.status
      }
    }}
    storage primary { type: postgres }
    resource cState { for: C, kind: state, use: primary }
    api Api has routes(of: D)
    deployable api { platform: node  contexts: [C]  dataSources: [cState]  serves: Api  port: 3000  auth: required }
  }
`;

let cache: Map<string, string> | undefined;
async function file(path: string): Promise<string> {
  cache ??= await generateSystemFiles(SRC);
  const k = [...cache.keys()].find((key) => key.endsWith(path));
  expect(k, `${path} not emitted`).toBeDefined();
  return cache.get(k!)!;
}
const routes = (): Promise<string> => file("api/api/routes.ts");
const errorAnswers = (): Promise<string> => file("platform/error-answers.ts");

function handlerBody(src: string, projName: string): string {
  // Each route is `serve(app, createRoute({ … operationId: "list<Name>" …`.
  const marker = `operationId: "list${projName}"`;
  const start = src.indexOf(marker);
  expect(start, `route ${projName} not found`).toBeGreaterThanOrEqual(0);
  const next = src.indexOf("serve(app,", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

describe("node/Hono projection `requires` gate emission", () => {
  it("a gated projection reads currentUser and throws 403 before the query", async () => {
    const r = await routes();
    const body = handlerBody(r, "AdminOrders");
    expect(body).toContain('.get("currentUser")');
    expect(body).toMatch(
      /if \(!\(.*currentUser\.role === "admin"\)\)+ throw new ForbiddenError\("Forbidden: projection AdminOrders"\);/,
    );
    // The gate precedes the read the route hands to the projection's reader.
    expect(body.indexOf("ForbiddenError")).toBeLessThan(
      body.indexOf("await readQueryAdminOrdersPage("),
    );
  });

  it("only the gated projection emits a `throw new ForbiddenError` (LiveOrders is ungated)", async () => {
    const r = await routes();
    // The shared onError block references `err instanceof ForbiddenError`; the
    // GATE is the only `throw new ForbiddenError`, and there is exactly one.
    const throws =
      r.match(/throw new ForbiddenError\("Forbidden: projection AdminOrders"\)/g) ?? [];
    expect(throws.length).toBe(1);
    // LiveOrders' handler (up to its read) carries no gate.
    const live = handlerBody(r, "LiveOrders");
    const liveGate = live.slice(0, live.indexOf("await readQueryLiveOrdersPage("));
    expect(liveGate).not.toContain("ForbiddenError");
  });

  it("ForbiddenError maps to a 403 problem response", async () => {
    const r = await errorAnswers();
    // The gate text goes to the `forbidden` log line; the body carries
    // `err.detail` (the constant `Forbidden`, never the gate source).
    expect(r).toMatch(
      /if \(err instanceof ForbiddenError\) \{\s*c\.get\("log"\)\.warn\(\{ event: "forbidden", \.\.\.named, message: err\.message, status: 403 \}\);\s*recordDomainFault\("forbidden"\);\s*return problem\(403, "Forbidden", err\.detail, "problem\.forbidden"\);/,
    );
  });
});
