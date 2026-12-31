// A call names a multi-word operation by itself (`addLine`) and a one-word one by
// its aggregate too (`confirmOrder`).  The checks that read a call's operation from
// the model hold for both spellings.

import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

const model = (call: string, page = "") => `system S {
  subdomain Orders { context Orders has handlers {
    aggregate Order has crud {
      code: string
      operation addLine(sku: string) { code := sku }
      operation confirm(sku: string) { code := sku }
    }
  } }
  subdomain Shipping { context Shipping has handlers {
    aggregate Shipment has crud { order: Orders.Order id? unchecked }
    workflow fire {
      create(s: Shipment id) {
        let shipment = Shipment.get(s)
        ${call}
      }
    }
  } }
  api OrdersApi has routes(of: Orders)
  api ShippingApi has routes(of: Shipping)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders { for: Shipping, kind: api, use: OrdersApi }
  deployable ordersSvc { platform: node contexts: [Orders] resources: [ordersState] serves: OrdersApi port: 4000 }
  deployable shippingSvc { platform: node contexts: [Shipping] resources: [shippingState, orders] serves: ShippingApi port: 4001 }
  ${
    page &&
    `ui Web { page P(id: Order id) { route: "/p/:id" body: Stack { ${page} } } }
  deployable web { platform: web design: shadcn targets: ordersSvc ui: Web { OrdersApi: ordersSvc } port: 4002 }`
  }
}
language Words { term Order { plural: Orders } term Shipment { plural: Shipments } }`;

const errors = async (call: string, page?: string) =>
  (await validate(model(call, page))).diagnostics.filter((d) => d.severity === "error");

describe("a call of another deployable's operation", () => {
  for (const call of ["addLine", "confirmOrder"]) {
    it(`refuses a row that may be absent: ${call}`, async () => {
      const found = await errors(`orders.${call}(shipment.order, { sku: "a" })`);
      expect(found.map((d) => d.code)).toContain("loom.resource-api-args");
    });
  }

  it("binds a named row by position, and refuses a name of another place", async () => {
    const codes = async (args: string) =>
      (
        await errors(`if shipment.order != null { orders.confirmOrder(${args}, { sku: "a" }) }`)
      ).map((d) => d.code);
    expect(await codes("shipment.order")).toEqual([]);
    expect(await codes("id: shipment.order")).toEqual([]);
    expect(await codes("zz: shipment.order")).toEqual(["loom.call-arg-unknown"]);
  });
});

it.each([
  ["addLine", "OperationForm { SalesApi.addLine(id: id) }"],
  ["confirm", "OperationForm { SalesApi.confirmOrder(id: id) }"],
])("a page form over the operation %s is refused with the call to write", async (op, written) => {
  const found = await errors("", `OperationForm { of: Order, op: ${op} }`);
  expect(found.map((d) => d.message).join("\n")).toContain(written);
});
