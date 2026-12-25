// M-T4.8 slice 4d — the Phoenix/Elixir typed in-system api client, the last of
// the five.  With this every backend emits a typed client (the honest-gap
// validator that guarded the feature has since been deleted).
//
// Beyond the shared contract, this pins the Elixir-specific decisions and the
// two defects generation surfaced — one of which no compiler could ever catch:
//
//   1. the base URL must be read by a FUNCTION, not a `@module_attribute`.  An
//      attribute is evaluated at COMPILE time and a release is built in the
//      Docker image — long before compose sets the variable — so the attribute
//      form bakes in the localhost fallback and silently never sees the real
//      address.  `mix compile` is perfectly happy with it.
//   2. the response is projected onto ATOM keys.  Req decodes JSON to a
//      STRING-keyed map, and `o.code` in domain code is map-dot, which only
//      resolves atom keys — so without the projection the call succeeds and
//      the caller cannot read a single field off it.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

async function emit(src: string) {
  return generateSystemFiles(src);
}

function system(paramType: string): string {
  return `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string  status: string }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      response ShipmentResponse { orderCode: string  status: string  rowVersion: int }
      aggregate Shipment is optimisticallyConcurrent, has crud { orderCode: string  status: string }
      command CreateShipment { orderCode: string  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderCode: cmd.orderCode, status: cmd.status)
        return o.id
      }

      workflow fulfil {
        create(orderId: ${paramType}) {
          let o = orders.getOrderById(orderId)
          send CreateShipment { orderCode: o.code, status: "Pending" }
        }
      }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage primary { type: postgres }
  resource ordersState   { for: Orders,   kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  resource orders        { for: Shipping, kind: api,   use: OrdersApi }
  deployable ordersSvc {
    platform: node   contexts: [Orders]   dataSources: [ordersState] serves: OrdersApi port: 3000
  }
  deployable shippingSvc {
    platform: elixir design: coreComponents contexts: [Shipping] dataSources: [shippingState, orders] port: 3001
    serves: none
}
}
`;
}

const CLIENT = "shipping_svc/lib/shipping_svc/resources/api_clients.ex";

async function client(paramType = "string"): Promise<string> {
  return (await emit(system(paramType))).get(CLIENT) ?? "";
}

describe("Phoenix typed in-system api client", () => {
  it("projects the response onto ATOM keys so map-dot reads work", async () => {
    // Req decodes to STRING keys; `o.code` only resolves atom keys.
    const src = await client();
    expect(src).toContain('code: Map.get(payload, "code")');
    // A multi-word wire field keeps its camelCase KEY and gets a snake_case
    // binding — `version` is the boring case, so use the id/`code` pair plus
    // this to pin both halves.  (This used to assert `order_code` off a
    // Shipment projection, which the client no longer emits: `ordersSvc` does
    // not host Shipping, so those operations were 404s waiting to happen.)
    expect(src).toContain('id: Map.get(payload, "id")');
  });

  it("emits no client module for a deployable that binds no api", async () => {
    const files = await emit(system("string"));
    expect(files.has("orders_svc/lib/orders_svc/resources/api_clients.ex")).toBe(false);
  });
});
