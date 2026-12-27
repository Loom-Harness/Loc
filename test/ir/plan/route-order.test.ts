// Which of two routes for one path answers (`src/ir/plan/route-order.ts`).
// That the generated node app agrees is run by `test/behavioral/route-match.mjs`
// and held over every model by `test/system/entry-surface-census.test.ts`.

import { describe, expect, it } from "vitest";
import { inMatchOrder, mountRounds, routeAnswering } from "../../../src/ir/plan/route-order.js";

const get = (...paths: string[]) => paths.map((path) => ({ method: "GET", path }));
const at = <T>(r: T): T => r;
const ordered = (...paths: string[]) => inMatchOrder(get(...paths), at).map((r) => r.path);

describe("the order routes are matched in", () => {
  it("puts a fixed path before a pattern that fits it, and moves nothing else", () => {
    expect(ordered("/b", "/signs/{name}", "/a", "/signs/summary")).toEqual([
      "/b",
      "/signs/summary",
      "/signs/{name}",
      "/a",
    ]);
    expect(ordered("/signs/summary", "/signs/{name}", "/signs")).toEqual([
      "/signs/summary",
      "/signs/{name}",
      "/signs",
    ]);
  });

  it("reads the paths segment by segment", () => {
    // Both fit `/x/y`: the first segment decides, not the count of fixed ones.
    expect(ordered("/{a}/y/z", "/x/{b}/{c}")).toEqual(["/x/{b}/{c}", "/{a}/y/z"]);
    expect(ordered("/{a}/{b}", "/{a}/y", "/x/{b}", "/x/y")).toEqual([
      "/x/y",
      "/x/{b}",
      "/{a}/y",
      "/{a}/{b}",
    ]);
  });

  it("leaves two verbs, two lengths and two equal patterns as declared", () => {
    const routes = [
      { method: "GET", path: "/signs/{name}" },
      { method: "POST", path: "/signs/summary" },
      { method: "GET", path: "/signs/summary/all" },
      { method: "GET", path: "/signs/:other" },
    ];
    expect(inMatchOrder(routes, at)).toEqual(routes);
  });

  it("names the route a request reaches", () => {
    const routes = get("/signs/{name}", "/signs/summary", "/{a}/exit");
    const reached = (path: string, method = "get") =>
      routeAnswering(routes, at, { method, path })?.path;
    expect(reached("/signs/summary")).toBe("/signs/summary");
    expect(reached("/signs/exit")).toBe("/signs/{name}");
    expect(reached("/doors/exit")).toBe("/{a}/exit");
    expect(reached("/signs/summary", "post")).toBeUndefined();
  });
});

describe("the rounds an app mounts its routers in", () => {
  const roundsOf = (apis: string[][], mounted: string[]) => {
    const routes = apis.map((paths) => get(...paths));
    const rounds = mountRounds(routes, at, get(...mounted));
    return routes.map((api) => api.map((r) => rounds.get(r)));
  };

  it("mounts a route after a closer one of another file, and no other", () => {
    expect(roundsOf([["/signs/{name}", "/signs/a"], ["/signs/b"]], [])).toEqual([[1, 0], [0]]);
    expect(roundsOf([["/projections/{x}", "/signs/{name}"]], ["/projections/board"])).toEqual([
      [1, 0],
    ]);
  });

  it("mounts a written pattern after the generator's own routes it fits", () => {
    const own = [
      "/api/audit_entries/orders",
      "/api/dead_letters/{id}",
      "/api/files/{key}",
      "/api/realtime/events",
      "/api/auth/me",
    ];
    for (const route of own) {
      const last = route.endsWith("}") ? "{name}" : route.split("/").at(-1);
      expect(roundsOf([[`/api/{tenant}/${last}`]], [route]), route).toEqual([[1]]);
    }
    expect(roundsOf([["/api/{tenant}/orders"]], ["/health", "/api/auth/me"])).toEqual([[0]]);
  });

  it("keeps the order among the routes that wait", () => {
    expect(roundsOf([["/{a}/{b}"], ["/x/{b}"]], ["/x/y"])).toEqual([[2], [1]]);
  });
});
