// A live target answers only the routes an api writes; a frozen one still mounts
// the derived reads no written route claims.

import { describe, expect, it } from "vitest";
import { mountedSurfaceView, servesDerivedRoute } from "../../src/ir/plan/derived-surface.js";
import type { ApiIR, DeployableIR } from "../../src/ir/types/loom-ir.js";

const api = {
  name: "SalesApi",
  sourceModule: "Sales",
  routes: [],
  routeStatuses: [],
} as unknown as ApiIR;
const sys = { apis: [api], subdomains: [{ name: "Sales", contexts: [{ name: "Ordering" }] }] };

function served(platform: DeployableIR["platform"]): boolean {
  const [ctx] = mountedSurfaceView({ platform, serves: ["SalesApi"] }, sys, [
    { name: "Ordering", aggregates: [], explicitRouteSlots: [] as string[] },
  ]);
  return servesDerivedRoute(ctx!, "get", "/api/projections/open_orders");
}

describe("an abstract base's read", () => {
  const mounts = (baseReadSlots: string[]): boolean => {
    const [ctx] = mountedSurfaceView(
      { platform: "node", serves: ["SalesApi"] },
      { ...sys, apis: [{ ...api, baseReadSlots }] },
      [{ name: "Ordering", aggregates: [], explicitRouteSlots: [] as string[] }],
    );
    return servesDerivedRoute(ctx!, "get", "/api/party");
  };

  it("is served by the base reader where the api writes it, and only there", () => {
    expect(mounts(["get /api/party"])).toBe(true);
    expect(mounts([])).toBe(false);
  });
});

describe("a read no written route claims", () => {
  it("is not mounted on a live target", () => {
    expect(served("node")).toBe(false);
  });

  it("is still mounted on a frozen target", () => {
    expect(served("python")).toBe(true);
  });
});
