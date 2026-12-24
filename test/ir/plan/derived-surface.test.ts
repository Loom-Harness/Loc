// A deployable mounts the derived REST surface of a hosted context only when an
// api it serves covers the context's subdomain; the aggregates of any other
// hosted context stay in its project and mount nothing.  A covered context's
// aggregates carry the covering api, which is their OpenAPI tag.

import { describe, expect, it } from "vitest";
import { derivedSurfaceOf, mountedSurfaceView } from "../../../src/ir/plan/derived-surface.js";
import { withScaffoldedApiDerived } from "../../../src/ir/plan/frozen-scaffold.js";
import { contextOperations } from "../../../src/ir/plan/repo-polymorphic.js";
import type { SystemIR } from "../../../src/ir/types/loom-ir.js";
import { derivedRouteTag, servedOperations } from "../../../src/ir/util/api-surface.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { theSystem } from "../../_helpers/system-view.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud { carrier: string }
    }
  }
  api SalesApi has routes(of: Sales)
  api ShippingApi has routes(of: Fulfilment)
  storage pg { type: postgres }
  resource orderState { for: Ordering, kind: state, use: pg }
  resource shipState { for: Shipping, kind: state, use: pg }
  deployable both { platform: dotnet, contexts: [Ordering, Shipping], dataSources: [orderState, shipState], serves: SalesApi }
  deployable neither { platform: dotnet, contexts: [Ordering], dataSources: [orderState], serves: none
}
}
`;

// Both deployables are frozen dotnet backends: they serve a `routes` api
// through its derived surface, so the system is read as they see it.
async function system(): Promise<SystemIR> {
  const sys = theSystem(await buildLoomModel(withPlurals(SRC)));
  return { ...sys, apis: sys.apis.map(withScaffoldedApiDerived) };
}

describe("derived surface of a hosted context", () => {
  it("is mounted only where a served api covers the context's subdomain", async () => {
    const sys = await system();
    const both = sys.deployables.find((d) => d.name === "both")!;
    const neither = sys.deployables.find((d) => d.name === "neither")!;
    expect(derivedSurfaceOf(both, sys, "Ordering")).toMatchObject({
      mounted: true,
      api: "SalesApi",
    });
    // `both` serves no api over Shipping, so it hosts the context and mounts none of it.
    expect(derivedSurfaceOf(both, sys, "Shipping")).toEqual({ mounted: false });
    expect(derivedSurfaceOf(neither, sys, "Ordering")).toEqual({ mounted: false });
  });

  it("marks the aggregates of an uncovered context unmounted and yields no served operation", async () => {
    const sys = await system();
    const both = sys.deployables.find((d) => d.name === "both")!;
    const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
    const view = mountedSurfaceView(both, sys, contexts);
    const ordering = view.find((c) => c.name === "Ordering")!;
    const shipping = view.find((c) => c.name === "Shipping")!;
    expect(servedOperations(contextOperations(ordering)).length).toBeGreaterThan(0);
    expect(servedOperations(contextOperations(shipping))).toEqual([]);
    expect(shipping.aggregates.every((a) => a.derivedSurface === "unmounted")).toBe(true);
  });

  it("tags a covered aggregate's routes with the covering api", async () => {
    const sys = await system();
    const both = sys.deployables.find((d) => d.name === "both")!;
    const view = mountedSurfaceView(
      both,
      sys,
      sys.subdomains.flatMap((sd) => sd.contexts),
    );
    const order = view.find((c) => c.name === "Ordering")!.aggregates[0]!;
    expect(derivedRouteTag(order)).toBe("SalesApi");
    // Outside a deployable's view the collection segment names the tag.
    const bare = sys.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(derivedRouteTag(bare)).toBe("orders");
  });
});
