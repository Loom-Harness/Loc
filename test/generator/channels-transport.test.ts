// M-T4.4 slice 2 — Redis/Valkey broker transport on the Hono backend.
//
// A deployable that wires a redis-bound `broadcast`/`ephemeral`
// channelSource via `channels:` gets: the generated `host/channels.ts`
// transport module (ChannelTransport seam + ioredis driver + producer tee +
// consumer loop), the boot wiring in host/index.ts, the `ioredis` dep, and — in
// docker-compose.yml — a `valkey/valkey` sidecar (design §6a licensing:
// never the relicensed `redis:` images) plus the `CHANNEL_*_URL` env.
//
// The cross-deployable half: the CONSUMER deployable does not host the
// channel's owning context — the wired binding carries the routing
// knowledge, the foreign event joins the `host/events.ts` vocabulary
// (with the foreign id brand in `kernel/ids.ts`), and the in-process
// dispatcher routes the received event to the hosted reactor.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { nodeFile } from "../_helpers/node-layout.js";

const FIXTURE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { customerId: string }
      published event OrderPlaced { orderId: Order id }
      channel Lifecycle { carries: OrderPlaced  retention: ephemeral }
      workflow placeOrder {
        orderId: Order id
        create(orderId: Order id) {
          emit OrderPlaced { orderId: orderId }
        }
      }
    }
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent { orderRef: string }
      command CreateShipment { orderRef: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderRef: cmd.orderRef)
        return o.id
      }

      workflow Fulfil {
        orderId: Orders.Order id
        create(orderId: Orders.Order id) { }
        on(e: Orders.OrderPlaced) by e.orderId {
          send CreateShipment { orderRef: "from-broker" }
        }
      }
    }
  }
  storage primary { type: postgres }
  storage bus { type: redis }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: node contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000   serves: none
}
  deployable shipApi  { platform: node contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001   serves: none
}
}
`;

describe("redis broker transport (M-T4.4 slice 2)", () => {
  it("emits the transport module on both wired deployables", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const mod = files.get(`${dep}/host/channels.ts`);
      expect(mod, `${dep}/host/channels.ts`).toBeDefined();
      expect(mod).toContain("export interface ChannelTransport");
      expect(mod).toContain("channel: string;");
      expect(mod).toContain('address: "acme.Orders.Lifecycle"');
      expect(mod).toContain('envVar: "CHANNEL_LIFECYCLE_BUS_URL"');
      expect(mod).toContain("createRedisTransport");
      // The delivery-uniformity rule: broker-routed events publish and skip
      // the local fan-out; consumers receive via the subscription.
      expect(mod).toContain("channelPublishTee");
      expect(mod).toContain("startChannelConsumers");
      expect(files.get(`${dep}/package.json`)).toContain('"ioredis"');
    }
  });

  it("boots the tee in both deployables; the consumer loop where a reactor or browser stream consumes", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const boot = files.get(`${dep}/host/boot.ts`) ?? "";
      expect(boot).toContain("const channelTransports = createChannelTransports(");
      expect(boot).toContain("channelPublishTee(channelTransports,");
    }
    // salesApi hosts no reactor, but `Lifecycle` is a broadcast channel its
    // browser stream serves: the publish goes to the broker only, so the
    // consumer loop brings it back to every replica's browsers.
    const producer = files.get("sales_api/host/boot.ts") ?? "";
    expect(producer).toContain("await startChannelConsumers(channelTransports, inProcessEvents)");
    // shipApi hosts the Fulfil reactor: the consumer loop starts at boot and
    // its stop function (which closes the transports) runs at shutdown.
    const consumer = files.get("ship_api/host/boot.ts") ?? "";
    expect(consumer).toContain("await startChannelConsumers(channelTransports, inProcessEvents)");
    expect(consumer).toContain("stopChannelConsumers()");
  });

  it("finishes subscribing before the port opens", async () => {
    // The readiness race: `serve()` opens the port — and /ready starts
    // answering 200 — the instant it is called.  A consumer still
    // subscribing at that point silently drops every envelope published
    // into the window, and an ephemeral pub/sub channel cannot replay
    // them, so no consumer-side timeout recovers the loss.  `subscribe`
    // must therefore resolve on the broker's ACK, and boot must await it.
    const files = await generateSystemFiles(FIXTURE);
    const mod = files.get("ship_api/host/channels.ts") ?? "";
    const boot = files.get("ship_api/host/boot.ts") ?? "";
    const index = files.get("ship_api/host/index.ts") ?? "";

    // The seam is awaitable — a synchronous unsubscribe handle cannot
    // carry "the broker has acknowledged me".
    expect(mod).toContain("): Promise<() => void>;");
    expect(mod).toContain("async subscribe(address");
    expect(mod).toContain("export async function startChannelConsumers(");
    expect(mod).toContain("await t.subscribe(b.address");

    // ...and boot blocks on it, and the server awaits boot BEFORE the port
    // opens.
    expect(boot, "the consumer must start at boot").toContain(
      "const stopChannelConsumers = await startChannelConsumers(",
    );
    const bootAt = index.indexOf("await underBootLock(() => bootApp(db");
    const serveAt = index.indexOf("const server = serve(");
    expect(bootAt, "index.ts must await the boot sequence").toBeGreaterThan(-1);
    expect(serveAt).toBeGreaterThan(bootAt);
  });

  it("gives the consumer the foreign event vocabulary and reactor routing", async () => {
    const files = await generateSystemFiles(FIXTURE);
    // shipApi does NOT host Orders, yet consumes OrderPlaced via the wired
    // channel: the event type + id brand + dispatcher arm must all exist.
    expect(nodeFile(files, "ship_api/domain/events.ts")).toContain("export interface OrderPlaced");
    expect(nodeFile(files, "ship_api/domain/ids.ts")).toContain("export type OrderId");
    const workflows = files.get("ship_api/host/workflows.ts") ?? "";
    expect(workflows).toContain('case "OrderPlaced"');
  });

  it("provisions the Valkey sidecar and injects the broker URL in compose", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain("image: valkey/valkey:8-alpine");
    expect(compose).not.toContain("image: redis:");
    expect(compose).toContain('CHANNEL_LIFECYCLE_BUS_URL: "redis://:dev-bus@bus:6379"');
    // Both deployables order startup after the sidecar's healthcheck.
    expect(compose.split("bus:\n        condition: service_healthy").length - 1).toBe(2);
    expect(compose).toContain('command: ["valkey-server", "--requirepass", "dev-bus"]');
    expect(compose).toContain('test: ["CMD", "valkey-cli", "-a", "dev-bus", "ping"]');
  });

  it("keeps a channel-less system free of transport artifacts", async () => {
    const bare = `
system Bare {
  subdomain S {
    context C has handlers {
      aggregate Item is optimisticallyConcurrent, has crud { name: string }
    }
  }
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  deployable api { platform: node contexts: [C] dataSources: [cState] port: 3000   serves: none
}
}
`;
    const files = await generateSystemFiles(bare);
    expect(files.get("api/host/channels.ts")).toBeUndefined();
    expect(files.get("api/package.json")).not.toContain("ioredis");
    expect(files.get("api/host/index.ts")).not.toContain("channelPublishTee");
    expect(files.get("docker-compose.yml")).not.toContain("valkey");
  });
});
