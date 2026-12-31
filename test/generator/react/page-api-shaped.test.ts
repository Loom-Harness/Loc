// A page calls an api, never an aggregate, a workflow or a projection by name: the
// refusal covers reads and calls wherever they stand, on every target, and names
// the api form to write.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFilesUnchecked, parseString } from "../../_helpers/index.js";

const system = (page: string, design = "shadcn") =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Sales has handlers {
      aggregate Order is changeAudited has crud {
        status: string
        operation confirm() { status := "confirmed" }
      }
      workflow Ship {
        create(note: string) { precondition note != "" }
      }
      projection OrderTotals {
        orders: int
        from Order as o
        select orders = count
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Sales, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Sales], resources: [orderState], serves: [SalesApi], port: 3000 }
  ui Web {
    page P(id: Order id) {
      route: "/orders/:id"
      ${page}
    }
  }
  deployable fe { platform: web, design: ${design}, targets: svc, ui: Web, port: 3001 }
}`);

const shaped = async (page: string, design?: string): Promise<string[]> => {
  const { model, errors } = await parseString(system(page, design));
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.ui-call-api-shaped" || d.code === "loom.ui-read-api-shaped")
    .map((d) => `${d.code}: ${d.message}`);
};

const act = (call: string) => `
      action go() { match await ${call} { } }
      body: Stack { Button { "Go", onClick: go } }`;

const read = (of: string) => `
      body: QueryView { of: ${of}, data: rows => Text { "x" } }`;

describe("aggregate-shaped calls on a page", () => {
  it("refuses an awaited operation and names the api call", async () => {
    for (const call of ["SalesApi.Order.confirm()", "Order.confirm()"]) {
      const found = await shaped(act(call));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("loom.ui-call-api-shaped");
      expect(found[0]).toContain("SalesApi.confirmOrder(id: id");
    }
  });

  it("refuses a projection read and a history read, naming each api form", async () => {
    const projection = await shaped(read("SalesApi.OrderTotals"));
    expect(projection).toHaveLength(1);
    expect(projection[0]).toContain("loom.ui-read-api-shaped");
    expect((await shaped(read("OrderTotals")))[0]).toContain("loom.ui-read-api-shaped");
    const history = await shaped(`
      derived past: string = Order.history(id)
      body: Stack { Text { "x" } }`);
    expect(history).toHaveLength(1);
    expect(history[0]).toContain("getOrderHistory(id: id)");
  });

  it("takes the api call", async () => {
    expect(await shaped(act("SalesApi.confirmOrder(id: id)"))).toEqual([]);
  });

  it("suggests a projection operation the api routes", async () => {
    const [found] = await shaped(read("SalesApi.OrderTotals"));
    expect(found).toContain("`SalesApi.getOrderTotals()`");
    const { model } = await parseString(system(read("SalesApi.getOrderTotals()")));
    const errors = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.severity === "error",
    );
    expect(errors).toEqual([]);
  });

  it("refuses a form that names its aggregate, and takes the api's operation", async () => {
    const forms: [string, string][] = [
      ["CreateForm { of: Order }", "CreateForm { SalesApi.createOrder }"],
      ["DestroyForm { of: Order }", "DestroyForm { SalesApi.destroyOrder(id: id) }"],
      [
        "OperationForm { of: Order, op: confirm }",
        "OperationForm { SalesApi.confirmOrder(id: id) }",
      ],
      ["WorkflowForm { runs: Ship }", "WorkflowForm { SalesApi.startShip }"],
    ];
    for (const [written, api] of forms) {
      const [found] = await shaped(`body: ${written}`);
      expect(found).toContain(`\`${api}\``);
      expect(await shaped(`body: ${api}`)).toEqual([]);
      expect(await shaped(`body: ${written}`, "mantine")).toEqual([found]);
    }
  });

  it("renders the api-named form as it rendered the aggregate-named one", async () => {
    for (const [written, api] of [
      ["CreateForm { of: Order }", "CreateForm { SalesApi.createOrder }"],
      ["DestroyForm { of: Order }", "DestroyForm { SalesApi.destroyOrder(id: id) }"],
      ["WorkflowForm { runs: Ship }", "WorkflowForm { SalesApi.startShip }"],
    ]) {
      const page = async (body: string) =>
        (
          await generateSystemFilesUnchecked(
            system(`body: ${body}`),
            "the aggregate-named form is the comparator for the api-named one",
          )
        ).get("fe/src/pages/p.tsx");
      const viaApi = await page(api!);
      expect(viaApi).toBeDefined();
      expect(viaApi).toBe(await page(written!));
    }
  });

  it("refuses them on a frozen design pack as well", async () => {
    expect(await shaped(act("SalesApi.Order.confirm()"), "mantine")).toEqual(
      await shaped(act("SalesApi.Order.confirm()")),
    );
    const [found] = await shaped(read("SalesApi.OrderTotals"), "mantine");
    expect(found).toContain("`SalesApi.getOrderTotals()`");
  });
});
