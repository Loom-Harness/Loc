// Ruling 797: a ui listener reaches browsers on every replica only through a
// `delivery: broadcast` channel bound to a broker by a listed `channelSource`.
// Without one the event reaches only the browsers of the replica that raised
// it, and the validator warns.  The runtime half (two replicas, a browser on
// each) is test/behavioral/browser-backplane.mjs.

import { describe, expect, it } from "vitest";
import { browserBackplaneEvents } from "../../src/ir/plan/channel-bindings.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

function shop(bound: boolean): string {
  return `
    system RealtimeShop {
      subdomain Shipping {
        context Fulfillment with scaffoldHandlers {
          aggregate Order { customerId: string  status: string }
          repository Orders for Order { }
          event OrderPlaced { order: Order id }
          channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
        }
      }
      api FulfillmentApi with scaffoldApi(of: Shipping)
      storage bus { type: redis }
      ${bound ? "channelSource lifecycleBus { for: Lifecycle, use: bus }" : ""}
      ui WebApp {
        api Fulfillment: FulfillmentApi
        channel Orders: Fulfillment.Lifecycle
        on Orders.OrderPlaced(e) { toast("placed") }
        page Home { route: "/" body: Heading { "hi" } }
      }
      deployable backend {
        platform: node
        contexts: [Fulfillment]
        ${bound ? "channels: [lifecycleBus]" : ""}
        serves: FulfillmentApi
        port: 3000
      }
    }`;
}

async function warnings(bound: boolean) {
  const model = await buildLoomModel(shop(bound));
  return {
    model,
    codes: validateLoomModel(model)
      .filter((d) => d.code === "loom.ui-event-single-replica")
      .map((d) => `${d.severity} ${d.source}`),
  };
}

describe("browser backplane (ruling 797)", () => {
  it("warns when a ui listens to an event no broker-bound broadcast channel carries", async () => {
    const { model, codes } = await warnings(false);
    expect(browserBackplaneEvents(model.systems[0]!).size).toBe(0);
    expect(codes).toEqual(["warning RealtimeShop/WebApp"]);
  });

  it("is quiet once the broadcast channel is bound to a broker and listed", async () => {
    const { model, codes } = await warnings(true);
    expect([...browserBackplaneEvents(model.systems[0]!)]).toEqual(["OrderPlaced"]);
    expect(codes).toEqual([]);
  });
});
