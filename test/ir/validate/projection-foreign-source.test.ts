// `loom.projection-foreign-source`: a projection reads only its own
// subdomain's contexts, and only producers its deployable hosts.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseValid } from "../../_helpers/parse.js";

const SRC = `
system S {
  subdomain Sales {
    context Customers has handlers { aggregate Customer is optimisticallyConcurrent, has crud { name: string } }
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { customer: Customers.Customer id  total: int }
      projection OrdersWithName {
        total: int
        name: string
        from Order as o
        join Customers.Customer as c on o.customer
        select total = o.total, name = c.name
      }
    }
  }
  subdomain Ops {
    context Reports {
      projection Names {
        n: int
        from Customers.Customer as c
        select n = count()
      }
    }
  }
  storage pg { type: postgres }
  resource cs { for: Customers, kind: state, use: pg }
  resource os { for: Orders, kind: state, use: pg }
  deployable d { platform: node, contexts: [Customers, Orders, Reports], dataSources: [cs, os], port: 4000, serves: none
}
  deployable e { platform: node, contexts: [Orders], dataSources: [os], port: 4001, serves: none
}
}
`;

async function refused(src: string): Promise<string[]> {
  const model = enrichLoomModel(lowerModel(await parseValid(src)));
  return validateLoomModel(model)
    .filter((d) => d.code === "loom.projection-foreign-source")
    .map((d) => `${d.source}: ${d.message}`);
}

describe("loom.projection-foreign-source", () => {
  it("refuses a source in another subdomain and a sibling producer the deployable does not host", async () => {
    const found = await refused(SRC);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain(
      "Reports/Names: Projection 'Reports.Names' reads 'Customers.Customer', which belongs to subdomain 'Sales', not 'Ops'.",
    );
    expect(found[1]).toContain(
      "S/e: Projection 'Orders.OrdersWithName' reads 'Customers.Customer', but deployable 'e' does not host 'Customers'.",
    );
  });

  it("admits a sibling join in a deployable hosting both contexts", async () => {
    const sibling = SRC.replace(/ {2}subdomain Ops \{[\s\S]*?\n {2}\}\n/, "")
      .replace("contexts: [Customers, Orders, Reports]", "contexts: [Customers, Orders]")
      .replace(/ {2}deployable e [^}]*\}\n/, "");
    expect(await refused(sibling)).toEqual([]);
  });
});
