// M-T4.4 slice 7b — RabbitMQ queue transport on the .NET (ASP.NET Core)
// backend, mirroring the Hono pins in ../channels-rabbit-transport.test.ts
// and the Python leg in ../python/channels-rabbit-python.test.ts.
//
// A dotnet deployable that wires a rabbitmq-bound `queue` channelSource via
// `channels:` gets: the RabbitMQ.Client driver in the generated
// ChannelTransport.cs (durable fanout exchange per address, one durable
// queue per consuming deployable — the consumer group replicas compete on —
// manual ack, bounded retry, DLX `acme.dlx` → `acme.dlq.<address>` parking),
// the producer-path split (design §5: `queue`/`work` events reach the outbox
// and publish on relay drain; the inline tee only publishes ephemeral
// events), the wiring-gated RabbitMQ.Client dep, and the workflow-less
// durable producer's outbox + relay shape.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const FIXTURE = `
system Acme {
  subdomain Sales {
    context Orders {
      aggregate Order with crudish {
        customerId: string
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      repository Orders for Order {}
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
      aggregate Shipment with crudish {
        orderRef: Orders.Order id
        status: string
      }
      repository Shipments for Shipment {}
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          let s = Shipment.create(orderRef: p.order, status: "Pending")
        }
      }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: dotnet contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000 }
  deployable shipApi  { platform: dotnet contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

describe("rabbitmq queue transport — dotnet leg (M-T4.4 slice 7b)", () => {
  it("emits the RabbitMQ.Client driver with the §4 topology on both wired deployables", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"] as const) {
      const mod = dotnetFile(files, `${dep}/Infrastructure/Channels/ChannelTransport.cs`) ?? "";
      expect(mod, `${dep} ChannelTransport.cs`).toContain("using RabbitMQ.Client;");
      // IDisposable: the transport owns a SemaphoreSlim connect gate —
      // without it CA1001 fails `dotnet build /warnaserror`.
      expect(mod).toContain(
        "public sealed class RabbitChannelTransport : IChannelTransport, IDisposable",
      );
      expect(mod).toContain("public void Dispose()");
      // Dead-letter topology: DLX exchange + per-address parking queue,
      // wired as the consumer queue's dead-letter target.
      expect(mod).toContain(
        'await ch.ExchangeDeclareAsync("acme.dlx", ExchangeType.Direct, durable: true);',
      );
      expect(mod).toContain('var dlq = $"acme.dlq.{address}";');
      expect(mod).toContain('["x-dead-letter-exchange"] = "acme.dlx",');
      expect(mod).toContain('"channel_dead_lettered"');
      // The redis driver stays out of a rabbit-only module.
      expect(mod).not.toContain("RedisChannelTransport");
      const csproj =
        dotnetFile(files, `${dep}/${dep === "sales_api" ? "SalesApi" : "ShipApi"}.csproj`) ?? "";
      expect(csproj).toContain('PackageReference Include="RabbitMQ.Client"');
      expect(csproj).not.toContain("StackExchange.Redis");
    }
    // The consumer group is the deployable's durable queue name.
    expect(dotnetFile(files, "ship_api/Infrastructure/Channels/ChannelTransport.cs")).toContain(
      '"acme.Orders.Lifecycle.shipApi"',
    );
  });

  it("routes queue/work events through the outbox: tee passes, relay publishes", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const mod = dotnetFile(files, "sales_api/Infrastructure/Channels/ChannelTransport.cs") ?? "";
    // The durable routing table exists and the tee defers those events to the
    // inner dispatcher (design §5 producer split).
    expect(mod).toContain(
      "public static readonly IReadOnlyDictionary<string, string> DurableRouting",
    );
    expect(mod).toContain('        ["OrderPlaced"] = "acme.Orders.Lifecycle",');
    expect(mod).toContain("if (ChannelBindings.DurableRouting.ContainsKey(type)");
    // Relay-published envelopes reuse the outbox row id as the idempotency key.
    expect(mod).toContain("public static class ChannelRelayPublisher");
    // The producer hosts NO workflow, yet gets the outbox + relay (the Hono
    // forceOutbox / python pure-producer twin) wrapping the Noop.
    const dispatcher =
      dotnetFile(files, "sales_api/Infrastructure/Events/OutboxDomainEventDispatcher.cs") ?? "";
    expect(dispatcher).toContain(
      "OutboxDomainEventDispatcher(PlatformDbContext db, NoopDomainEventDispatcher inner)",
    );
    const relay = dotnetFile(files, "sales_api/Infrastructure/Events/OutboxRelayService.cs") ?? "";
    expect(relay).toContain(
      "ChannelRelayPublisher.TryPublishAsync(_transports, ev, row.Id.ToString(), _log)",
    );
    expect(relay).not.toContain("GetRequiredService<InProcessDomainEventDispatcher>");
    const program = dotnetFile(files, "sales_api/Program.cs") ?? "";
    expect(program).toContain("builder.Services.AddSingleton<NoopDomainEventDispatcher>();");
    expect(program).toContain("builder.Services.AddHostedService<OutboxRelayService>();");
  });

  it("subscribes the consumer on its competing group and parks the envelope id for the inbox claim", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const mod = dotnetFile(files, "ship_api/Infrastructure/Channels/ChannelTransport.cs") ?? "";
    // Queue subscriptions ride the strict handler — the driver's bounded
    // retry/park owns failures — with the deployable's consumer group.
    expect(mod).toContain("await transport.SubscribeAsync(binding.Address, binding.Group,");
    // The consumer does not host the durable channel's context, so it runs no
    // outbox tier, but its saga claims each delivery in the consumer inbox:
    // the consumer parks the envelope id for it.
    expect(
      dotnetFile(files, "ship_api/Infrastructure/Events/OutboxRelayService.cs"),
    ).toBeUndefined();
    // Foreign vocabulary still lands: event record + id brand + routing.
    expect(dotnetFile(files, "ship_api/Domain/Events/OrderPlaced.cs")).toBeDefined();
    expect(dotnetFile(files, "ship_api/Domain/Ids/OrderId.cs")).toBeDefined();
  });

  it("provisions the RabbitMQ sidecar and injects the amqp URL in compose", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain("image: rabbitmq:4-management-alpine");
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "amqp://sales_api:dev-bus-sales_api@bus:5672/acme"',
    );
  });

  it("keeps the redis (slice 6a) shape intact — no rabbit artifacts, no outbox forcing", async () => {
    const redisFixture = FIXTURE.replace("type: rabbitmq", "type: redis").replace(
      /delivery: queue\s+retention: work/,
      "delivery: broadcast\n        retention: ephemeral",
    );
    const files = await generateSystemFiles(redisFixture);
    const mod = dotnetFile(files, "sales_api/Infrastructure/Channels/ChannelTransport.cs") ?? "";
    expect(mod).toContain("RedisChannelTransport");
    expect(mod).not.toContain("RabbitMQ.Client");
    // Broadcast/ephemeral events stay on the inline tee; no durable routing.
    expect(mod).toContain('        ["OrderPlaced"] = "acme.Orders.Lifecycle",');
    expect(
      dotnetFile(files, "sales_api/Infrastructure/Events/OutboxRelayService.cs"),
    ).toBeUndefined();
    expect(dotnetFile(files, "sales_api/SalesApi.csproj")).not.toContain("RabbitMQ.Client");
  });
});
