// A live target answers only the routes an api writes; a frozen one still mounts
// the derived reads no written route claims.

import { describe, expect, it } from "vitest";
import { mountedSurfaceView, servesDerivedRoute } from "../../src/ir/plan/derived-surface.js";
import type { ApiIR, DeployableIR } from "../../src/ir/types/loom-ir.js";
import { generateSystemFiles } from "../_helpers/generate.js";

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

// No body can pass an array or value-object parameter on, so nothing can be
// written for such a projection: a live target keeps serving it rather than
// dropping it.
describe("a projection read with no written form", () => {
  it.each(["string[]", "int[]"])("is still served with a `%s` parameter", async (type) => {
    const files = await generateSystemFiles(`
system S {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order has crud { code: string }
      projection Picked(codes: ${type}) { code: string  from Order as o  select code = o.code }
    }
  }
  api A has routes(of: Sales) { }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d { platform: node contexts: [Ordering] dataSources: [st] serves: A port: 4000 }
}`);
    const contract = [...files].find(([path]) => path.endsWith("d.openapi.json"))![1];
    expect(Object.keys(JSON.parse(contract).paths)).toContain("/api/projections/picked");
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
