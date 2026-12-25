// M-T4.4 slice 3 — RabbitMQ queue transport on the Hono backend.
//
// A deployable that wires a rabbitmq-bound `queue` channelSource via
// `channels:` gets: the amqplib driver in the generated `host/channels.ts`
// (durable fanout exchange per address, one durable queue per consuming
// deployable — the consumer group replicas compete on — manual ack, bounded
// retry, DLX `acme.dlx` → `acme.dlq.<address>` parking), the producer-path
// split (design §5: `queue`/`work` events reach the outbox and publish on
// relay drain; the inline tee only publishes ephemeral events), the
// wiring-gated amqplib dep, and — in docker-compose.yml — the official
// `rabbitmq:` sidecar (MPL 2.0, §6a licensing) with the amqp URL env.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const FIXTURE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        customerId: string
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: work
      }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      aggregate Shipment has crud {
        orderRef: string
        status: string
      }
      command CreateShipment { orderRef: string  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
        return o.id
      }

      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          send CreateShipment { orderRef: \`{p.order}\`, status: "Pending" }
        }
      }
      response ShipmentResponse { orderRef: string, status: string }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: node contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000   serves: none
}
  deployable shipApi  { platform: node contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001   serves: none
}
}
`;

describe("rabbitmq queue transport (M-T4.4 slice 3)", () => {
  it("emits the amqplib driver with the §4 topology on both wired deployables", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const mod = files.get(`${dep}/host/channels.ts`) ?? "";
      expect(mod).toContain('import amqp from "amqplib";');
      expect(mod).toContain("createRabbitTransport");
      // Dead-letter topology: DLX exchange + per-address parking queue,
      // wired as the consumer queue's dead-letter target.
      expect(mod).toContain('await ch.assertExchange("acme.dlx", "direct", { durable: true });');
      expect(mod).toContain("const dlq = `acme.dlq.${address}`;");
      expect(mod).toContain('deadLetterExchange: "acme.dlx",');
      expect(mod).toContain('event: "channel_dead_lettered",');
      // The redis driver stays out of a rabbit-only module.
      expect(mod).not.toContain("createRedisTransport");
      expect(files.get(`${dep}/package.json`)).toContain('"amqplib"');
      expect(files.get(`${dep}/package.json`)).toContain('"@types/amqplib"');
      expect(files.get(`${dep}/package.json`)).not.toContain('"ioredis"');
    }
    // The consumer group is the deployable's durable queue name.
    expect(files.get("ship_api/host/channels.ts")).toContain(
      'group: "acme.Orders.Lifecycle.shipApi"',
    );
  });

  it("routes queue/work events through the outbox: tee passes, relay publishes", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const mod = files.get("sales_api/host/channels.ts") ?? "";
    // The durable routing table exists and the tee defers to the outbox on
    // the request path (design §5 producer split).
    expect(mod).toContain("export const DURABLE_CHANNEL_ROUTING: Record<string, string> = {");
    expect(mod).toContain('  OrderPlaced: "acme.Orders.Lifecycle",');
    expect(mod).toContain(
      "if (!opts.fromRelay) return inner.dispatch(event); // outbox captures; relay publishes",
    );
    // Relay-published envelopes reuse the outbox row id as the idempotency key.
    expect(mod).toContain("id: eventId ??");
    // The producer hosts NO workflow, yet boots the outbox + relay: the
    // workflow-less producer shape emits the machinery and boot.ts wires
    // the relay dispatcher through the tee in relay mode.
    const workflows = files.get("sales_api/host/workflows.ts") ?? "";
    expect(workflows).toContain("export function createOutboxDispatcher(");
    expect(workflows).toContain("export function startOutboxRelay(");
    const index = files.get("sales_api/host/boot.ts") ?? "";
    expect(index).toContain(
      "startOutboxRelay(db, (handle) => channelPublishTee(channelTransports, ",
    );
    expect(index).toContain(
      "createApp(db, channelPublishTee(channelTransports, createOutboxDispatcher(db, requestEvents)))",
    );
  });

  it("subscribes the consumer with its competing-consumer group and the id marker", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const mod = files.get("ship_api/host/channels.ts") ?? "";
    expect(mod).toContain("t.subscribe(b.address, b.queue ? b.group : null, async (envelope) => {");
    // The envelope id rides into the dispatcher as the idempotency marker —
    // now handed to the typed decoder rather than spread in behind a cast
    // (F-019), so the marker travels on the DECODED event.
    expect(mod).toContain("decodeChannelEvent(bare, envelope.data, envelope.id)");
    expect(mod).toContain("__eventId: eventId,");
  });

  it("provisions the RabbitMQ sidecar and injects the amqp URL in compose", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain("image: rabbitmq:4-management-alpine");
    expect(compose).toContain('test: ["CMD", "rabbitmq-diagnostics", "-q", "ping"]');
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "amqp://sales_api:dev-bus-sales_api@bus:5672/acme"',
    );
    expect(compose.split("bus:\n        condition: service_healthy").length - 1).toBe(2);
  });

  it("keeps the redis (slice 2) shape intact — no rabbit artifacts, no outbox forcing", async () => {
    const redisFixture = FIXTURE.replace("type: rabbitmq", "type: redis").replace(
      /delivery: queue\s+retention: work/,
      "delivery: broadcast\n        retention: ephemeral",
    );
    const files = await generateSystemFiles(redisFixture);
    const mod = files.get("sales_api/host/channels.ts") ?? "";
    expect(mod).toContain("createRedisTransport");
    expect(mod).not.toContain("amqplib");
    // Broadcast/ephemeral events stay on the inline tee; no durable routing.
    expect(mod).toContain('  OrderPlaced: "acme.Orders.Lifecycle",');
    const index = files.get("sales_api/host/boot.ts") ?? "";
    expect(index).not.toContain("startOutboxRelay");
    expect(files.get("sales_api/host/workflows.ts")).toBeUndefined();
  });
});
