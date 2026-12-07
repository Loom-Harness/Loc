// M-T4.4 slice 8b — Kafka log transport on the .NET (ASP.NET Core)
// backend, mirroring the Hono pins in ../channels-kafka-transport.test.ts
// and the python leg.
//
// A dotnet deployable that wires a kafka-bound channelSource via
// `channels:` gets: the Confluent.Kafka driver (Apache 2.0 — the design
// §6a pick) in the generated ChannelTransport.cs — one topic per channel
// address (idempotently admin-created before the group join), partition
// key = `partitionkey` ?? envelope id (the envelope stamps the channel's
// `key:` field value via the binding row), consumption ALWAYS on the
// deployable's consumer group (kafka bindings take the strict subscribe
// path), EnableAutoCommit=false with a commit after the handler resolves,
// dead-letter v1 park onto `<address>.dlq` — plus the §5 producer split
// (`log` retention is durable: tee → outbox → relay publish with the row
// id) and the wiring-gated Confluent.Kafka csproj ref.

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
        delivery: broadcast
        retention: log
        key: order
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
  storage bus { type: kafka }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: dotnet contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000 }
  deployable shipApi  { platform: dotnet contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

/** Finds the single generated file whose path ends with the given suffix. */
function find(files: Map<string, string>, dep: string, suffix: string): string {
  for (const [path, content] of files) {
    if (path.startsWith(`${dep}/`) && path.endsWith(suffix)) return content;
  }
  return "";
}

describe("kafka log transport — dotnet leg (M-T4.4 slice 8b)", () => {
  it("emits the Confluent.Kafka driver with the §4 topology on both wired deployables", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const mod = find(files, dep, "ChannelTransport.cs");
      expect(mod).toContain("using Confluent.Kafka;");
      expect(mod).toContain("public sealed class KafkaChannelTransport : IChannelTransport");
      // Partition key = partitionkey ?? envelope id (per-key ordering); the
      // binding row carries the channel's declared key field.
      expect(mod).toContain("var key = envelope.PartitionKey ?? envelope.Id;");
      expect(mod).toContain(
        '"acme.Orders.Lifecycle.' +
          (dep === "sales_api" ? "salesApi" : "shipApi") +
          '", false, "order", false)',
      );
      // Idempotent topic ensure before the group join.
      expect(mod).toContain("await EnsureTopicAsync(address);");
      expect(mod).toContain("r.Error.Code == ErrorCode.TopicAlreadyExists");
      // Offset commit after the handler resolves; dead-letter v1 park.
      expect(mod).toContain("EnableAutoCommit = false,");
      expect(mod).toContain("await ParkAsync(address, result.Message);");
      expect(mod).toContain('"channel_dead_lettered"');
      // The other drivers stay out of a kafka-only module.
      expect(mod).not.toContain("RedisChannelTransport");
      expect(mod).not.toContain("RabbitChannelTransport");
      const csproj = dotnetFile(
        files,
        `${dep}/${dep === "sales_api" ? "SalesApi" : "ShipApi"}.csproj`,
      );
      expect(csproj).toContain('<PackageReference Include="Confluent.Kafka" Version="2.6.1" />');
      expect(csproj).not.toContain("StackExchange.Redis");
      expect(csproj).not.toContain("RabbitMQ.Client");
    }
  });

  it("waits for the partition ASSIGNMENT, not just the Subscribe call", async () => {
    // `Subscribe` only records intent — the group join happens on the first
    // `Consume`, inside the detached loop.  A replica that reports ready
    // before its join lands makes the group rebalance mid-flight, and a
    // rebalance MOVES partitions between replicas: a partition key's events
    // then split across two consumers, breaking the same-replica ordering
    // the key exists to provide.  (Observed as `expected 2 to be 1` in
    // channels-e2e-kafka-dotnet's per-key ownership assertion.)
    const files = await generateSystemFiles(FIXTURE);
    const mod = find(files, "ship_api", "ChannelTransport.cs");
    expect(mod).toContain(".SetPartitionsAssignedHandler((_, _parts) => assigned.TrySetResult())");
    // The await is what makes it a gate — the handler alone changes nothing.
    expect(mod).toContain("await assigned.Task.WaitAsync(");
    // ...and it is bounded, so a broker that never assigns cannot wedge boot.
    expect(mod).toContain("WaitAsync(TimeSpan.FromSeconds(30))");
    expect(mod).toContain("catch (TimeoutException)");
    expect(mod).toContain('"channel_subscribe_slow"');
    // The gate must sit in SubscribeAsync, ahead of the method's close —
    // i.e. after the loop is registered, before the caller is released.
    const subscribeAt = mod.indexOf("public async Task SubscribeAsync(");
    const gateAt = mod.indexOf("await assigned.Task.WaitAsync(");
    const parkAt = mod.indexOf("private async Task ParkAsync(");
    expect(gateAt).toBeGreaterThan(subscribeAt);
    expect(gateAt).toBeLessThan(parkAt);
  });

  it("routes broadcast/log events through the outbox and stamps PartitionKey", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const mod = find(files, "sales_api", "ChannelTransport.cs");
    // `log` retention is durable — the §5 split: the tee defers, the relay
    // publishes with the outbox row id.
    expect(mod).toContain(
      '[property: JsonPropertyName("partitionkey"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PartitionKey',
    );
    expect(mod).toContain('["OrderPlaced"] = "acme.Orders.Lifecycle",');
    expect(mod).toContain(
      "if (bound.Key is not null && raw.TryGetValue(bound.Key, out var keyValue) && keyValue is not null)",
    );
    // The consumer (ship side): kafka bindings take the strict (group)
    // subscribe path, and the consumed log carries the partition key (the
    // e2e ordering probe reads it).
    const consumer = find(files, "ship_api", "ChannelTransport.cs");
    expect(consumer).toContain('if (binding.Queue || binding.Transport == "kafka")');
    expect(consumer).toContain(
      '"channel_consumed", binding.Address, envelope.Type, envelope.Id, envelope.PartitionKey',
    );
    // The new-group start offset rides the binding (D3); `retention: log`
    // keeps the latest.
    expect(consumer).toContain(
      "await transport.SubscribeAsync(binding.Address, binding.Group, binding.FromBeginning,",
    );
    expect(consumer).toContain(
      "AutoOffsetReset = fromBeginning ? AutoOffsetReset.Earliest : AutoOffsetReset.Latest,",
    );
  });

  it("starts a NEW group at earliest on a work-queue channel (D3, item 13)", async () => {
    const files = await generateSystemFiles(
      FIXTURE.replace("delivery: broadcast", "delivery: queue").replace(
        "retention: log",
        "retention: work",
      ),
    );
    const mod = find(files, "ship_api", "ChannelTransport.cs");
    expect(mod).toContain('"acme.Orders.Lifecycle.shipApi", true, "order", true)');
    // Other transports inherit the interface's default 4-arg overload.
    expect(mod).toContain(
      "Task SubscribeAsync(string address, string? group, bool fromBeginning, Func<LoomEventEnvelope, Task> handler) =>",
    );
  });

  it("keeps the rabbit (7b) shape stable — no kafka artifacts leak", async () => {
    const rabbitFixture = FIXTURE.replace("type: kafka", "type: rabbitmq")
      .replace("delivery: broadcast", "delivery: queue")
      .replace("retention: log", "retention: work")
      .replace(/\s*key: order/, "");
    const files = await generateSystemFiles(rabbitFixture);
    const mod = find(files, "sales_api", "ChannelTransport.cs");
    expect(mod).toContain("RabbitChannelTransport");
    expect(mod).not.toContain("Kafka");
    expect(mod).not.toContain("PartitionKey");
    expect(dotnetFile(files, "sales_api/SalesApi.csproj")).not.toContain("Confluent.Kafka");
  });
});
