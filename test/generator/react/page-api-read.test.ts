// A page's read through an api operation (`SalesApi.allOrder()`,
// `SalesApi.getOrderById(id: id)`) renders the page the aggregate-shaped read
// of the same operation renders: the same hook, the same bindings.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const system = (route: string, of: string) => `
system Shop {
  subdomain Sales {
    context Sales {
      aggregate Order with crudish { status: string }
      repository Orders for Order { }
    }
  }
  api SalesApi from Sales
  storage primary { type: postgres }
  resource orderState { for: Sales, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Sales], dataSources: [orderState], serves: [SalesApi], port: 3000 }
  ui Web {
    api Sales: SalesApi
    page P {
      route: "${route}"
      body: QueryView { of: ${of}, data: rows => Text { "x" } }
    }
  }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web { Sales: svc }, port: 3001 }
}`;

const page = async (route: string, of: string): Promise<string | undefined> =>
  (await generateSystemFiles(system(route, of))).get("fe/src/pages/p.tsx");

describe("a page read through an api operation", () => {
  it("renders the list read as the aggregate-shaped read does", async () => {
    const viaApi = await page("/p", "SalesApi.allOrder()");
    expect(viaApi).toBeDefined();
    expect(viaApi).toBe(await page("/p", "Sales.Order.all"));
  });

  it("renders the by-id read as the aggregate-shaped read does", async () => {
    const viaApi = await page("/p/:id", "SalesApi.getOrderById(id: id)");
    expect(viaApi).toBeDefined();
    expect(viaApi).toBe(await page("/p/:id", "Sales.Order.byId(id)"));
  });
});
