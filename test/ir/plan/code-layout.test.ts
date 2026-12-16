// `codeLayout`: the hosted contexts a backend lays out one folder each, the
// home of every type (its declaring context, or the kernel for a root-level
// declaration), and the part each role of it lives in.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { codeLayout, sharedPlace } from "../../../src/ir/plan/code-layout.js";
import { parseValid } from "../../_helpers/parse.js";

const SRC = `
valueObject Cost { amount: decimal  currency: string }
enum Region { North, South }
error Overdrawn { reason: string }
system S {
  subdomain Catalog {
    context Products {
      enum Tier { Basic, Premium }
      valueObject Dimensions { width: int  height: int }
      aggregate Product with crudish { name: string  price: Cost  tier: Tier }
      repository Products for Product
    }
  }
  subdomain Sales {
    context Orders with scaffoldHandlers {
      published event OrderPlaced { order: Order id }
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
  deployable api { platform: node contexts: [Orders, Products, Loose] port: 3000  serves: none }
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
    expect(l.homeOf("value-object", "Cost")).toEqual({ unit: "kernel" });
    expect(l.homeOf("enum", "Region")).toEqual({ unit: "kernel" });
    expect(l.homeOf("record", "Overdrawn")).toEqual({ unit: "kernel" });
    expect(l.homeOf("aggregate", "Nope")).toBeUndefined();
  });

  it("places each role of a context's code in that context; the kernel keeps root declarations", async () => {
    const l = await layout();
    const orders = l.homeOf("aggregate", "Order")!;
    expect(l.placeOf("aggregate", orders)).toEqual({
      unit: "context",
      context: "Orders",
      role: "aggregate",
      published: false,
      entryPoint: false,
    });
    expect(l.placeOf("value-object", l.homeOf("value-object", "Cost")!)).toEqual({
      unit: "kernel",
    });
  });

  it("publishes an aggregate's id and the declarations isPublishedDecl admits, nothing else", async () => {
    const l = await layout();
    const orders = l.homeOf("aggregate", "Order")!;
    const products = l.homeOf("aggregate", "Product")!;
    expect(l.placeOf("aggregate-id", orders, "Order")).toMatchObject({ published: true });
    expect(l.placeOf("event", orders, "OrderPlaced")).toMatchObject({ published: true });
    expect(l.placeOf("enum", products, "Tier")).toMatchObject({ published: false });
    expect(l.placeOf("value-object", products, "Dimensions")).toMatchObject({ published: false });
    expect(l.placeOf("aggregate", orders, "Order")).toMatchObject({ published: false });
    expect(l.placeOf("repository", orders, "Order")).toMatchObject({ published: false });
  });

  it("puts code no context owns in host, platform or kernel", () => {
    expect(sharedPlace("composition")).toEqual({ unit: "host" });
    expect(sharedPlace("runtime")).toEqual({ unit: "platform" });
    expect(sharedPlace("kernel")).toEqual({ unit: "kernel" });
  });

  it("lets an api unit import a context's entry points and records, nothing deeper", async () => {
    const l = await layout();
    const orders = l.homeOf("aggregate", "Order")!;
    for (const role of ["command-handler", "query-handler", "workflow", "record"] as const)
      expect(l.placeOf(role, orders)).toMatchObject({ entryPoint: true });
    for (const role of ["aggregate", "repository", "table-mapping", "repository-port"] as const)
      expect(l.placeOf(role, orders)).toMatchObject({ entryPoint: false });
  });
});

const GROUPS = `
system S {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      published enum Priority { Low, High }
      published valueObject Stamp { by: string  tier: Tier }
      published enum Tier { A, B }
      enum Internal { X, Y }
      published event OrderPlaced { order: Order id, customer: Customers.Customer id, priority: Priority, stamp: Stamp }
      event OrderNoted { order: Order id, customer: Customers.Customer id }
      aggregate Order with crudish { note: string }
      repository Orders for Order
    }
    context Customers with scaffoldHandlers {
      published event CustomerFlagged { customer: Customer id, lastOrder: Orders.Order id }
      aggregate Customer with crudish { name: string }
      repository Customers for Customer
    }
    context Billing with scaffoldHandlers {
      published event Billed { invoice: Invoice id, ledger: Ledger.Entry id }
      aggregate Invoice with crudish { total: int }
      repository Invoices for Invoice
    }
    context Ledger with scaffoldHandlers {
      published event Posted { entry: Entry id, shipment: Shipping.Shipment id }
      aggregate Entry with crudish { amount: int }
      repository Entries for Entry
    }
    context Shipping with scaffoldHandlers {
      published event Shipped { shipment: Shipment id, invoice: Billing.Invoice id }
      aggregate Shipment with crudish { ref: string }
      repository Shipments for Shipment
    }
    context Catalog with scaffoldHandlers {
      published event Listed { order: Orders.Order id }
      aggregate Item with crudish { sku: string }
      repository Items for Item
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  deployable d {
    platform: node
    contexts: [Orders, Customers, Billing, Ledger, Shipping, Catalog]
    serves: SalesApi
    port: 3000
  }
}
`;

async function groupsLayout() {
  const model = enrichLoomModel(lowerModel(await parseValid(GROUPS)));
  const sys = model.systems[0];
  return codeLayout({
    deployable: sys.deployables[0],
    contexts: sys.subdomains.flatMap((s) => s.contexts),
    subdomains: sys.subdomains,
    rootPayloads: model.rootPayloads,
    apis: sys.apis,
  });
}

describe("codeLayout: published parts", () => {
  it("publishes each aggregate's id and the declarations marked published, nothing else", async () => {
    const l = await groupsLayout();
    expect([...l.publishedTypes("Orders")].sort()).toEqual([
      "Order",
      "OrderPlaced",
      "Priority",
      "Stamp",
      "Tier",
    ]);
  });

  it("groups contexts whose published types name each other; names a group alphabetically", async () => {
    const l = await groupsLayout();
    expect(l.publishedGroups).toEqual([
      // 2-cycle: OrderPlaced names Customer id, CustomerFlagged names Order id.
      { name: "CustomersOrders", contexts: ["Orders", "Customers"] },
      // 3-cycle: Billing -> Ledger -> Shipping -> Billing.
      { name: "BillingLedgerShipping", contexts: ["Billing", "Ledger", "Shipping"] },
      // Catalog names Orders, nobody names Catalog back: no merge.
      { name: "Catalog", contexts: ["Catalog"] },
    ]);
  });

  it("gives each served api a unit exposing the hosted contexts it dispatches into", async () => {
    const l = await groupsLayout();
    expect(l.apis).toEqual([
      {
        name: "SalesApi",
        exposes: ["Orders", "Customers", "Billing", "Ledger", "Shipping", "Catalog"],
      },
    ]);
  });
});
