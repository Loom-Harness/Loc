import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

// A `create` over an api answers `{ id }` on the wire (RS-13), so only `.id` is
// there to read.

const src = (read: string) => `
  system A {
    subdomain Core { context Orders has handlers { aggregate Order is optimisticallyConcurrent, has crud { code: string  status: string } } }
    subdomain Ship { context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud { orderCode: string }
      workflow fulfil {
        create(code: string) {
          let first = orders.createOrder({ code: code, status: "Draft" })
          send Ship { orderCode: ${read} }
        }
      }
      command Ship { orderCode: string }
      commandHandler ShipHandler(cmd: Ship) { let s = Shipment.create(orderCode: cmd.orderCode) }
    } }
    api OrdersApi has routes(of: Core)
    api ShipApi has routes(of: Ship)
    storage primary { type: postgres }
    resource ordersState   { for: Orders,   kind: state, use: primary }
    resource shippingState { for: Shipping, kind: state, use: primary }
    resource orders        { for: Shipping, kind: api,   use: OrdersApi }
    deployable ordersSvc { platform: node contexts: [Orders] dataSources: [ordersState] serves: OrdersApi port: 8080 }
    deployable shippingSvc { platform: node contexts: [Shipping] dataSources: [shippingState, orders] serves: ShipApi port: 8000 }
  }
`;

const errors = async (read: string) => {
  const { model, errors: parse } = await parseString(src(read));
  expect(parse).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
};

describe("the answer of a create over an api", () => {
  it("gives its id", async () => {
    expect(await errors("string(first.id)")).toEqual([]);
  });

  it("refuses any other member, once", async () => {
    expect(await errors("first.status")).toEqual(["loom.member-unresolved"]);
  });
});
