// A routed read (`getHandler` + `getRoute`, or a hand-written
// `route GET … send Ctx.Record`) publishes the same OpenAPI contract on every
// backend: operationId = the bare lower-first handler name, the single-entity
// return's `<Agg>Response` at 200, and the shared RFC 7807 set — 400, the
// not-found status, 422 for the `?code=` it parses.  The 5-way parity gate
// (`test/e2e/e2e.test.ts`) only sees this on a booted stack; these pin each
// backend's emitted declaration.
// (.NET's half lives beside its routes controller, in
// `dotnet/explicit-handlers.test.ts`.)
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { javaDocumentedRoutes } from "../_helpers/java-openapi-annotations.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system S {
  subdomain Sales {
    context Orders has handlers, getHandler(of: ByCode) {
      aggregate Order has crud { code: string  total: int }
      criterion ByCode(code: string) of Order = this.code == code
    }
  }
  api A has routes(of: Sales), getRoute(of: ByCode)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}
`;

async function fileEndingWith(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src(platform)));
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

describe("routed read — the OpenAPI contract every backend declares", () => {
  it("node: operationId is the bare handler name", async () => {
    const routes = await fileEndingWith("node", "/a/routes.ts");
    expect(routes).toContain('operationId: "getOrderByCode",');
    expect(routes).toContain("schema: OrderResponse");
  });

  it("java: the contract customizer pins the 200 body and the error set", async () => {
    const files = await generateSystemFiles(withPlurals(src("java")));
    const route = javaDocumentedRoutes(files).get("get /api/orders/by_code");
    expect(route).toBeDefined();
    expect(route?.errors).toEqual([404, 422]);
    expect(route?.success).toEqual([200]);
    expect(route?.successSchema).toBe("OrderResponse");
  });
});
