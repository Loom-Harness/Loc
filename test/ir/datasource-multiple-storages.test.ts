// A deployable keeps state in one database per Postgres storage it binds, and
// a context lives in one of them; any other storage type is reached through
// one connection, so the resources it lists bind one storage of that type.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

function system(resources: string, deployables: string): string {
  return `
system P {
  subdomain D {
    context Orders with scaffoldHandlers {
      aggregate Order with crudish { name: string }
      repository Orders for Order
    }
    context Billing with scaffoldHandlers {
      aggregate Invoice with crudish { total: int }
      repository Invoices for Invoice
    }
  }
  api OrdersApi with scaffoldApi(of: D)
  storage pg { type: postgres }
  storage pg2 { type: postgres }
  storage ev { type: kafka }
${resources}
${deployables}
}`;
}

async function multipleStorages(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.datasource-multiple-storages")
    .map((d) => d.message);
}

describe("loom.datasource-multiple-storages", () => {
  it("keeps two contexts on two postgres storages as two databases", async () => {
    const out = await multipleStorages(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Billing, kind: state, use: pg2 }`,
        "  deployable api { platform: node contexts: [Orders, Billing] dataSources: [st, st2] serves: OrdersApi port: 3000 }",
      ),
    );
    expect(out).toEqual([]);
  });

  it("refuses one context's eventLog on another postgres storage than its state", async () => {
    const out = await multipleStorages(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource log { for: Orders, kind: eventLog, use: pg2 }`,
        "  deployable api { platform: node contexts: [Orders] dataSources: [st, log] serves: OrdersApi port: 3000 }",
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("context 'Orders' to 'pg' and 'pg2'");
  });

  it("refuses two kafka storages for eventLog resources of one deployable", async () => {
    const out = await multipleStorages(
      system(
        `  storage ev2 { type: kafka }
  resource st { for: Orders, kind: state, use: pg }
  resource log { for: Orders, kind: eventLog, use: ev }
  resource st2 { for: Billing, kind: state, use: pg }
  resource log2 { for: Billing, kind: eventLog, use: ev2 }`,
        "  deployable api { platform: node contexts: [Orders, Billing] dataSources: [st, log, st2, log2] serves: OrdersApi port: 3000 }",
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("two 'kafka' storages");
  });

  it("accepts two resources of one storage", async () => {
    const out = await multipleStorages(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Billing, kind: state, use: pg }`,
        "  deployable api { platform: node contexts: [Orders, Billing] dataSources: [st, st2] serves: OrdersApi port: 3000 }",
      ),
    );
    expect(out).toEqual([]);
  });

  it("accepts storages of different types", async () => {
    const out = await multipleStorages(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource log { for: Billing, kind: eventLog, use: ev }`,
        "  deployable api { platform: node contexts: [Orders, Billing] dataSources: [st, log] serves: OrdersApi port: 3000 }",
      ),
    );
    expect(out).toEqual([]);
  });

  it("accepts a second storage on its own deployable", async () => {
    const out = await multipleStorages(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Billing, kind: state, use: pg2 }`,
        `  deployable api { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  deployable billing { platform: node contexts: [Billing] dataSources: [st2] port: 3001  serves: none }`,
      ),
    );
    expect(out).toEqual([]);
  });
});
