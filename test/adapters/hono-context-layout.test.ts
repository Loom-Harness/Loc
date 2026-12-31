// The node backend's context-first layout (src/generator/typescript/layout.ts):
// where each per-aggregate file lands, and how a virtual module resolves for
// the file that imports it.

import { describe, expect, it } from "vitest";
import type { EmitCtx } from "../../src/generator/_adapters/index.js";
import {
  apiFiles,
  contextFiles,
  contextLayoutAdapter,
  type HonoArtifact,
  NODE_FILES,
  nodeModuleResolver,
  resourceClientModule,
  unitFolder,
} from "../../src/generator/typescript/layout.js";

const ctx = {} as EmitCtx;

function p(a: Partial<HonoArtifact> & Pick<HonoArtifact, "category" | "aggregateName">): string {
  return contextLayoutAdapter.pathFor(
    { name: "", content: "", context: "Orders", ...a } as HonoArtifact,
    ctx,
  );
}

describe("node context layout — placement", () => {
  it("folds a context or api name to its kebab folder", () => {
    expect(unitFolder("Orders")).toBe("orders");
    expect(unitFolder("CustomerMgmt")).toBe("customer-mgmt");
    expect(unitFolder("SalesApi")).toBe("sales-api");
  });

  it("places an aggregate's own files in its context folder", () => {
    expect(p({ category: "domain-aggregate", aggregateName: "OrderLine" })).toBe(
      "orders/orderLine.ts",
    );
    expect(p({ category: "domain-aggregate-base", aggregateName: "Order" })).toBe(
      "orders/order.base.ts",
    );
    expect(p({ category: "domain-aggregate-extern", aggregateName: "Order" })).toBe(
      "orders/order.extern.ts",
    );
    expect(p({ category: "domain-test", aggregateName: "Order" })).toBe("orders/order.test.ts");
    expect(p({ category: "drizzle-repository", aggregateName: "Order" })).toBe(
      "orders/order.repository.ts",
    );
  });

  it("places an aggregate's routes in the api unit that serves them, and refuses none", () => {
    expect(p({ category: "aggregate-schemas", aggregateName: "Order", api: "SalesApi" })).toBe(
      "sales-api/order.schemas.ts",
    );
    expect(() => p({ category: "aggregate-schemas", aggregateName: "Order" })).toThrow(
      /no api unit/,
    );
  });

  it("keeps the shared units beside the context folders", () => {
    expect(NODE_FILES.hostApp).toBe("host/app.ts");
    expect(NODE_FILES.errors).toBe("kernel/errors.ts");
    expect(NODE_FILES.problemDetails).toBe("platform/problem-details.ts");
    expect(contextFiles("Orders").published).toBe("orders/public.ts");
    expect(apiFiles("SalesApi").routes).toBe("sales-api/routes.ts");
  });
});

describe("node context layout — virtual modules", () => {
  const resolve = nodeModuleResolver(
    [
      { name: "Orders", aggregates: [{ name: "Order", parts: [{ name: "OrderLine" }] }] },
      { name: "Products", aggregates: [{ name: "Product", parts: [] }] },
    ],
    (c) => (c === "Orders" ? "SalesApi" : "CatalogApi"),
    (r) => (r === "invoices" ? "s3" : undefined),
  );

  it("finds a resource's client by its storage, and refuses a name no resource has", () => {
    expect(resolve(resourceClientModule("invoices"), "orders/dispatch.ts")).toBe(
      "~/platform/resources/s3",
    );
    expect(() => resolve(resourceClientModule("receipts"), "orders/dispatch.ts")).toThrow(
      "resource 'receipts' has no client",
    );
  });

  it("reads a model barrel from the importing file's own context, else the host's", () => {
    expect(resolve("~@ids", "orders/order.ts")).toBe("~/orders/ids");
    expect(resolve("~@schema", "products/product.repository.ts")).toBe("~/products/schema");
    expect(resolve("~@ids", "sales-api/order.schemas.ts")).toBe("~/host/ids");
    expect(resolve("~@events", "host/workflows.ts")).toBe("~/host/events");
    expect(resolve("~@ids", "kernel/value-objects.ts")).toBe("~/kernel/ids");
  });

  it("finds an aggregate's or part's modules in the context declaring it", () => {
    expect(resolve("~@aggregate/OrderLine", "host/seed.ts")).toBe("~/orders/orderLine");
    expect(resolve("~@repository/Product", "orders/order.repository.ts")).toBe(
      "~/products/product.repository",
    );
    expect(resolve("~@schemas/Order", "host/app.ts")).toBe("~/sales-api/order.schemas");
    expect(resolve("~@dispatch/Orders", "sales-api/routes.ts")).toBe("~/orders/dispatch");
  });

  it("refuses a name no hosted context declares", () => {
    expect(() => resolve("~@aggregate/Invoice", "host/app.ts")).toThrow(/no hosted context/);
  });
});
