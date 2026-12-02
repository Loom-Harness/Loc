// A context has one storage: every deployable hosting it binds its state,
// snapshot and eventLog resources of that context to the same storage.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

function system(resources: string, deployables: string): string {
  return `
system P {
  subdomain D {
    context Orders {
      aggregate Order with crudish { name: string }
      repository Orders for Order
    }
  }
  api OrdersApi from D
  storage pg { type: postgres }
  storage pg2 { type: postgres }
${resources}
${deployables}
}`;
}

async function split(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.datasource-context-split")
    .map((d) => d.message);
}

describe("loom.datasource-context-split", () => {
  it("refuses one context hosted by two deployables on two storages", async () => {
    const out = await split(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Orders, kind: state, use: pg2 }`,
        `  deployable a { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  deployable b { platform: python contexts: [Orders] dataSources: [st2] serves: OrdersApi port: 3001 }`,
      ),
    );
    expect(out).toEqual([
      "Context 'Orders' keeps its state on two storages: 'a' on 'pg'; 'b' on 'pg2'. A context has one database — one migration chain and one set of rows. Bind every deployable that hosts 'Orders' to one storage, or split the context so each deployable hosts its own.",
    ]);
  });

  it("accepts two deployables hosting one context on one storage", async () => {
    const out = await split(
      system(
        "  resource st { for: Orders, kind: state, use: pg }",
        `  deployable a { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  deployable b { platform: python contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3001 }`,
      ),
    );
    expect(out).toEqual([]);
  });
});
