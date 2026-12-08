import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// The vanilla `WorkflowsController` fronts the command workflows of the
// contexts one api unit holds.  A deployable hosting N contexts that each
// declare a command workflow emits one `workflows_controller.ex` per api unit,
// holding only that api's contexts' actions, so no context clobbers another's
// (the routed action would then be undefined -> runtime 500, compile-clean since
// Phoenix doesn't verify route actions at compile).  Each workflow stays
// context-local; the controller only composes the contexts of its api.
// ---------------------------------------------------------------------------

const SOURCE = `
system MultiCtxWf {
  subdomain Sales {
    context Orders {
      aggregate Order { code: string  active: bool }
      repository Orders for Order { }
      workflow placeOrder {
        create(code: string) {
          precondition code.length > 0
          let o = Order.create(code: code, active: true)
        }
      }
    }
  }
  subdomain Delivery {
    context Shipments {
      aggregate Shipment { tracking: string }
      repository Shipments for Shipment { }
      workflow scheduleShipment {
        create(tracking: string) {
          precondition tracking.length > 0
          let s = Shipment.create(tracking: tracking)
        }
      }
    }
  }
  api SalesApi from Sales
  api DeliveryApi from Delivery
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource shipmentsState { for: Shipments, kind: state, use: pg }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Orders, Shipments]
    dataSources: [ordersState, shipmentsState]
    serves: [SalesApi, DeliveryApi]
    port: 4000
  }
}
`;

function file(files: Map<string, string>, suffix: string): string {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

describe("vanilla WorkflowsController per api unit", () => {
  it("emits one workflows_controller.ex per api unit (no per-context clobber)", async () => {
    const files = await generateSystemFiles(SOURCE);
    const controllers = [...files.keys()].filter((k) => k.endsWith("workflows_controller.ex"));
    expect(controllers.sort()).toEqual([
      "api/lib/api_web/delivery_api/workflows_controller.ex",
      "api/lib/api_web/sales_api/workflows_controller.ex",
    ]);
  });

  it("each controller defines its api's context actions, routed to the context's own module", async () => {
    const files = await generateSystemFiles(SOURCE);
    const sales = files.get("api/lib/api_web/sales_api/workflows_controller.ex")!;
    expect(sales).toContain("def place_order(conn, params)");
    expect(sales).toContain("Api.Orders.Workflows.PlaceOrder.run(params)");
    expect(sales).not.toContain("schedule_shipment");
    const delivery = files.get("api/lib/api_web/delivery_api/workflows_controller.ex")!;
    expect(delivery).toContain("def schedule_shipment(conn, params)");
    expect(delivery).toContain("Api.Shipments.Workflows.ScheduleShipment.run(params)");
    expect(delivery).not.toContain("place_order");
  });

  it("each route mounts on its api's controller", async () => {
    const router = file(await generateSystemFiles(SOURCE), "router.ex");
    expect(router).toContain('scope "/api", ApiWeb.SalesApi do');
    expect(router).toContain('scope "/api", ApiWeb.DeliveryApi do');
    expect(router).toContain('post "/workflows/place_order", WorkflowsController, :place_order');
    expect(router).toContain(
      'post "/workflows/schedule_shipment", WorkflowsController, :schedule_shipment',
    );
  });
});
