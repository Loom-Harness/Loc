// An explicit route on an abstract base's read slot wins over the derived read
// (D-EXPLICIT-ROUTE-WINS): the base router does not register the same slot,
// which would overwrite the route's entry in the served OpenAPI document.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const source = (route: string): string => `
system S {
  subdomain Fleet {
    context Fleet has handlers {
      abstract aggregate Vehicle { plate: string }
      aggregate Car extends Vehicle has crud { seats: int }
      query Plates { n: int }
      queryHandler plates(q: Plates): int { return q.n }
    }
  }
  api FleetApi has routes(of: Fleet) { ${route} }
  storage pg { type: postgres }
  resource st { for: Fleet, kind: state, use: pg, inheritanceUsing: { Vehicle: sharedTable } }
  deployable d { platform: node contexts: [Fleet] dataSources: [st] serves: FleetApi port: 4000 }
}
language Domain { term Car { plural: Cars } term Vehicle { plural: Vehicles } }
`;

const baseRouter = async (route: string): Promise<string> => {
  const files = await generateSystemFiles(source(route));
  const router = [...files].find(([path]) => path.endsWith("/vehicle.routes.ts"));
  expect(router).toBeDefined();
  return router![1];
};

describe("an explicit route on a base read's slot", () => {
  it("leaves the list read to the route", async () => {
    const router = await baseRouter('route GET "/vehicles" send Fleet.Plates');
    expect(router).not.toContain('path: "/",');
    expect(router).toContain('path: "/{id}",');
  });

  it("keeps both base reads otherwise", async () => {
    const router = await baseRouter('route GET "/plates" send Fleet.Plates');
    expect(router).toContain('path: "/",');
    expect(router).toContain('path: "/{id}",');
  });
});
