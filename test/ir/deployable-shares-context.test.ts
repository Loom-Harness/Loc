// A context belongs to exactly one backend deployable.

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
  }
  api OrdersApi with scaffoldApi(of: D)
  storage pg { type: postgres }
  storage pg2 { type: postgres }
${resources}
${deployables}
}`;
}

async function shared(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.deployable-shares-context")
    .map((d) => d.message);
}

describe("loom.deployable-shares-context", () => {
  it("refuses one context hosted by two deployables", async () => {
    const out = await shared(
      system(
        `  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Orders, kind: state, use: pg2 }`,
        `  deployable a { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  deployable b { platform: python contexts: [Orders] dataSources: [st2] serves: OrdersApi port: 3001 }`,
      ),
    );
    expect(out).toEqual([
      "Context 'Orders' is hosted by 'a', 'b'. A context belongs to exactly one deployable: its tables, migrations and rows live in that deployable's database. Host it on one; another deployable calls its api or receives its events.",
    ]);
  });

  it("refuses it on one storage too", async () => {
    const out = await shared(
      system(
        "  resource st { for: Orders, kind: state, use: pg }",
        `  deployable a { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  deployable b { platform: python contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3001 }`,
      ),
    );
    expect(out).toHaveLength(1);
  });

  it("accepts a frontend that targets the one host", async () => {
    const out = await shared(
      system(
        "  resource st { for: Orders, kind: state, use: pg }",
        `  deployable a { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  ui Web { api D: OrdersApi }
  deployable w { platform: web targets: a ui: Web { D: a } port: 3001 }`,
      ),
    );
    expect(out).toEqual([]);
  });
});
