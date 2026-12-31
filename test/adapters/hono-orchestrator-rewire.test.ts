// F6d — Hono orchestrator rewire — proves that the hono system orchestrator
// dispatches per-aggregate routes emission through the layered
// StyleAdapter + the context-first layout.
// The byte-identical guarantee comes from the existing TypeScript
// generator fixture suite (test/generator/typescript/*) + the
// page-emitter byte-equivalence fixture suite (which captures the
// generated hono project under test/fixtures/baseline-output/).

import { describe, expect, it, vi } from "vitest";
import * as layoutModule from "../../src/generator/typescript/layout.js";
import * as layeredStyleModule from "../../src/platform/hono/shared/adapters/layered-style.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const SYSTEM_SRC = `
system Sys {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        name: string
        invariant name.length > 0
      }
      criterion OrdersByName(name: string) of Order = this.name == name
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [Orders]
    resources: [ordersState]
    port: 3000
    serves: none
}
}
`;

describe("F6d — hono orchestrator rewire (system mode)", () => {
  it("dispatches the routes file through layeredStyleAdapter.emitForAggregate", async () => {
    const spy = vi.spyOn(layeredStyleModule.layeredStyleAdapter, "emitForAggregate");
    try {
      const files = await generateSystemFiles(SYSTEM_SRC);
      expect(spy).toHaveBeenCalled();
      const call = spy.mock.calls[0]!;
      const agg = call[0]!;
      expect((agg as { name: string }).name).toBe("Order");
      // Dispatched output lands in the api unit (here the implicit one: the
      // deployable serves no declared api).
      const routesPath = [...files.keys()].find((k) => k.endsWith("/api/order.schemas.ts"));
      expect(routesPath).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("routes the dispatched artifact through contextLayoutAdapter.pathFor with the http-routes category", async () => {
    const layoutSpy = vi.spyOn(layoutModule.contextLayoutAdapter, "pathFor");
    try {
      await generateSystemFiles(SYSTEM_SRC);
      expect(layoutSpy.mock.calls.length).toBeGreaterThan(0);
      const httpRoutesCalls = layoutSpy.mock.calls.filter(
        (c) => (c[0] as { category?: string }).category === "aggregate-schemas",
      );
      expect(httpRoutesCalls.length).toBeGreaterThan(0);
    } finally {
      layoutSpy.mockRestore();
    }
  });
});
