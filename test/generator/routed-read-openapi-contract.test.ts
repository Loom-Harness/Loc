// A routed read (`scaffoldGet` + `scaffoldGetApi`, or a hand-written
// `route GET … -> Ctx.Handler`) publishes the same OpenAPI contract on every
// backend: operationId = the bare lower-first handler name, the single-entity
// return's `<Agg>Response` at 200, and the shared RFC 7807 set — 400, the
// not-found status, 422 for the `?code=` it parses.  The 5-way parity gate
// (`test/e2e/e2e.test.ts`) only sees this on a booted stack; these pin each
// backend's emitted declaration.
// (.NET's half lives beside its routes controller, in
// `dotnet/explicit-handlers.test.ts`.)
import { describe, expect, it } from "vitest";
import { elixirDocumentedOperations } from "../_helpers/elixir-openapi-ops.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { javaDocumentedRoutes } from "../_helpers/java-openapi-annotations.js";

const src = (platform: string) => `
system S {
  subdomain Sales {
    context Orders with scaffoldGet(of: ByCode) {
      aggregate Order with crudish { code: string  total: int }
      repository Orders for Order
      criterion ByCode(code: string) of Order = this.code == code
    }
  }
  api A with scaffoldGetApi(of: ByCode) from Sales
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}
`;

async function fileEndingWith(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(src(platform));
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

describe("routed read — the OpenAPI contract every backend declares", () => {
  it("node: operationId is the bare handler name", async () => {
    const routes = await fileEndingWith("node", "http/a-routes.ts");
    expect(routes).toContain('operationId: "getOrderByCode",');
    expect(routes).toContain("schema: OrderResponse");
  });

  it("python: the decorator declares the 200 model and 404 — a read has no body, so no 400", async () => {
    const routes = await fileEndingWith("python", "app/http/a_routes.py");
    // The router also carries the `from Sales` CRUD routes (whose bodies do
    // declare 400), so read the routed read's own decorator.
    const decorator = routes.split("\n").find((l) => l.includes('operation_id="getOrderByCode"'));
    expect(decorator, "the getOrderByCode decorator").toBeDefined();
    expect(decorator).toContain('200: {"model": OrderResponse, "description": "OK"}');
    expect(decorator).not.toContain('400: {"model": ProblemDetails');
    expect(decorator).toContain('404: {"model": ProblemDetails');
    // The response model is imported from the aggregate's routes module (one
    // import statement, which the CRUD routes' request models share).
    expect(routes).toMatch(/^from app\.http\.order_routes import \([^)]*\bOrderResponse,/m);
  });

  it("java: the contract customizer pins the 200 body and the error set", async () => {
    const files = await generateSystemFiles(src("java"));
    const route = javaDocumentedRoutes(files).get("get /api/orders/by_code");
    expect(route).toBeDefined();
    expect(route?.errors).toEqual([404, 422]);
    expect(route?.success).toEqual([200]);
    expect(route?.successSchema).toBe("OrderResponse");
  });

  it("elixir: the routed action declares the operation", async () => {
    const files = await generateSystemFiles(src("elixir"));
    const item = elixirDocumentedOperations(files).get("get /api/orders/by_code") ?? "";
    expect(item, "routed action declares no operation").not.toBe("");
    expect(item).toContain('operation_id: "getOrderByCode"');
    expect(item).toContain("name: :code, in: :query, required: true");
    expect(item).toMatch(/schema: \w+Web\.Api\.Schemas\.OrderResponse\}/);
    expect(item).not.toMatch(/400 => %OpenApiSpex\.Response/);
    expect(item).toMatch(/404 => %OpenApiSpex\.Response/);
  });
});
