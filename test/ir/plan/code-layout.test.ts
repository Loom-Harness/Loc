// `codeLayout`: the hosted contexts a backend lays out one folder each, the
// home of every type (its declaring context, or the kernel for a root-level
// declaration), and the part each role of it lives in.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { codeLayout, partOf, sharedPlace } from "../../../src/ir/plan/code-layout.js";
import { parseValid } from "../../_helpers/parse.js";

const SRC = `
valueobject Money { amount: decimal  currency: string }
enum Region { North, South }
error Overdrawn { reason: string }
system S {
  subdomain Catalog {
    context Products {
      enum Tier { Basic, Premium }
      valueobject Dimensions { width: int  height: int }
      aggregate Product with crudish { name: string  price: Money  tier: Tier }
      repository Products for Product
    }
  }
  subdomain Sales {
    context Orders {
      event OrderPlaced { order: Order id }
      aggregate Order with crudish {
        product: Products.Product id
        region: Region
        lines: OrderLine[]
        entity OrderLine { qty: int }
      }
      repository Orders for Order
    }
  }
  context Loose {
    aggregate Note with crudish { text: string }
    repository Notes for Note
  }
  deployable api { platform: node contexts: [Orders, Products, Loose] port: 3000 }
}
`;

async function layout() {
  const model = enrichLoomModel(lowerModel(await parseValid(SRC)));
  const sys = model.systems[0];
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  return codeLayout({
    deployable: sys.deployables.find((d) => d.name === "api")!,
    contexts,
    subdomains: sys.subdomains,
    rootPayloads: model.rootPayloads,
  });
}

describe("codeLayout", () => {
  it("lists the hosted contexts in the deployable's order, with their subdomain", async () => {
    const l = await layout();
    expect(l.contexts.map((c) => [c.name, c.subdomain, c.segments])).toEqual([
      ["Orders", "Sales", ["Orders"]],
      ["Products", "Catalog", ["Products"]],
      ["Loose", undefined, ["Loose"]],
    ]);
  });

  it("homes a type in the context declaring it, a root-level one in the kernel", async () => {
    const l = await layout();
    expect(l.homeOf("aggregate", "Product")).toEqual({ unit: "context", context: "Products" });
    expect(l.homeOf("entity-part", "OrderLine")).toEqual({ unit: "context", context: "Orders" });
    expect(l.homeOf("event", "OrderPlaced")).toEqual({ unit: "context", context: "Orders" });
    expect(l.homeOf("enum", "Tier")).toEqual({ unit: "context", context: "Products" });
    expect(l.homeOf("value-object", "Dimensions")).toEqual({
      unit: "context",
      context: "Products",
    });
    // Folded into every context by enrichment, declared at the root.
    expect(l.homeOf("value-object", "Money")).toEqual({ unit: "kernel" });
    expect(l.homeOf("enum", "Region")).toEqual({ unit: "kernel" });
    expect(l.homeOf("record", "Overdrawn")).toEqual({ unit: "kernel" });
    expect(l.homeOf("aggregate", "Nope")).toBeUndefined();
  });

  it("places each role of a context's code in one part; the kernel has none", async () => {
    const l = await layout();
    const orders = l.homeOf("aggregate", "Order")!;
    expect(l.placeOf("aggregate", orders)).toEqual({
      unit: "context",
      context: "Orders",
      part: "domain",
    });
    expect(l.placeOf("aggregate-id", orders)).toMatchObject({ part: "published" });
    expect(l.placeOf("repository", orders)).toMatchObject({ part: "db" });
    expect(l.placeOf("routes", orders)).toMatchObject({ part: "http" });
    expect(l.placeOf("workflow", orders)).toMatchObject({ part: "handlers" });
    expect(l.placeOf("value-object", l.homeOf("value-object", "Money")!)).toEqual({
      unit: "kernel",
    });
  });

  it("keeps domain code out of the parts domain may not import", () => {
    for (const role of [
      "aggregate",
      "entity-part",
      "enum",
      "value-object",
      "criterion",
      "domain-service",
      "repository-port",
    ] as const)
      expect(partOf(role)).toBe("domain");
  });

  it("puts code no context owns in host, platform or kernel", () => {
    expect(sharedPlace("composition")).toEqual({ unit: "host" });
    expect(sharedPlace("system-api")).toEqual({ unit: "host" });
    expect(sharedPlace("runtime")).toEqual({ unit: "platform" });
    expect(sharedPlace("kernel")).toEqual({ unit: "kernel" });
  });
});
