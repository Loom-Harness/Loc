// M-T4.8 slice 4c — the Java/Spring Boot typed in-system api client.
//
// Fourth sibling of the hono / python / .NET client tests.  Beyond the shared
// contract, this pins the two Java-specific decisions and the ONE defect
// `gradle testClasses` caught that no vitest-tier assertion would have:
//
//   - SYNCHRONOUS: Spring workflow beans block, so the call site carries no
//     await wrapper (the .NET arm parenthesises `(await …)` because C# needs
//     it).
//   - A foreign aggregate id emitted its BRAND only when the project also used
//     channels — so `create(orderId: Order id)` in a channel-less project
//     compiled to `new OrderId(...)` with no `OrderId.java` anywhere.  Valid
//     model, emitter reports success, javac says "cannot find symbol".

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { hasJavaFile, javaFile } from "../../_helpers/java-layout.js";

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
    platform: node contexts: [Orders]   dataSources: [ordersState] serves: OrdersApi port: 3000
  }
  deployable shippingSvc {
    platform: java contexts: [Shipping] dataSources: [shippingState, orders] port: 3001
    serves: none
}
}
`;
}
const WORKFLOW =
  "shipping_svc/src/main/java/com/loom/shippingsvc/application/workflows/ShippingWorkflows.java";

describe("Java typed in-system api client", () => {
  it("imports the api client class even with no sourceType-routed resource", async () => {
    // An api-bound resource has no `storage`, so `resourceClasses` stays empty
    // and the resource-op import gate never fires for it.
    const files = await emit(system("string"));
    expect(javaFile(files, WORKFLOW) ?? "").toContain(
      "import com.loom.shippingsvc.platform.resources.ApiClients;",
    );
  });

  it("brands a foreign aggregate id in a CHANNEL-LESS project", async () => {
    // Regression: this emission used to sit inside `if (hasChannels && system)`,
    // so any channel-less project referencing a foreign id failed javac.
    const files = await emit(system("Orders.Order id"));
    expect(
      hasJavaFile(files, "shipping_svc/src/main/java/com/loom/shippingsvc/domain/ids/OrderId.java"),
    ).toBe(true);
  });

  it("emits no client class for a deployable that binds no api", async () => {
    const files = await emit(system("string"));
    expect(
      [...files.keys()].some((k) => k.startsWith("orders_svc") && k.endsWith("ApiClients.java")),
    ).toBe(false);
  });
});
