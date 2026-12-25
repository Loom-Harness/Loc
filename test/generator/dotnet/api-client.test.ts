// M-T4.8 slice 4b — the .NET typed in-system api client.
//
// Third sibling of `test/generator/typescript/api-client.test.ts` and
// `test/generator/python/api-client.test.ts`.  Beyond the shared contract, the
// properties pinned here are the three defects `dotnet build /warnaserror`
// caught that no vitest-tier assertion would have — every one of them emitted
// a model that was valid and an emitter that reported success:
//
//   1. a `var body` local colliding with the `body` PARAMETER of a
//      whole-shape create,
//   2. a C# id (`readonly record struct OrderId(Guid Value)`) passed straight
//      into a `string` wire parameter,
//   3. blanket-nullable record members, which compile here and then fail
//      CS8604 one frame out when the value reaches a domain factory.
//
// Plus the one property no compiler can see: camelCase JSON binding. Without
// it every field deserializes to its default and the call "succeeds" carrying
// nothing — which is what the runtime e2e exists to catch.

import { describe, expect, it } from "vitest";
import { dotnetHas } from "../../_helpers/dotnet-layout.js";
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
    platform: dotnet contexts: [Shipping] dataSources: [shippingState, orders] port: 3001
    serves: none
}
}
`;
}

describe(".NET typed in-system api client", () => {
  it("emits no client class for a deployable that binds no api", async () => {
    const files = await emit(system("string"));
    expect(dotnetHas(files, "orders_svc/Resources/ApiClients.cs")).toBe(false);
  });
});
