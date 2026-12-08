// M-T4.4 slice 8d — Kafka log transport on the Phoenix (Elixir) backend,
// mirroring the Hono pins in ../channels-kafka-transport.test.ts and the
// Python/.NET/Java legs — the final cell of the broker × backend matrix.
//
// An elixir deployable that wires a kafka-bound `log` channelSource via
// `channels:` gets: the brod driver (Apache 2.0 — Klarna's plain Erlang
// client, the Redix/amqp plain-driver choice; pulls the crc32cer C NIF, so
// the generated Dockerfile gains cmake), topic-per-address with idempotent
// admin creation (3 partitions / rf 1, the compose sidecar's defaults),
// `partitionkey` partition-key stamping from the channel's `key:` field
// (partition key = partitionkey ?? envelope id via brod's :hash partitioner), a
// `brod_group_subscriber_v2` consumer on the deployable's group
// (`<address>.<deployable>` — broadcast ACROSS deployables, competing
// WITHIN), commit-after-handler offsets, and dead-letter v1 (log + park
// onto `<address>.dlq` and advance).  The producer path reuses the 7d
// outbox tier (design §5: log events are durable).
//
// Two brod-specific pins encode runtime findings, not style: the
// subscriber MUST set `message_type: :message` (the message_set default
// hands handle_message/2 a batch record) and `group_instance_id: :null`
// (brod defaults to a STATIC id derived from node()/pid — unnamed nodes
// collide across replicas and fence each other out of the group).

import { describe, expect, it } from "vitest";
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
        operation shipIt() {
          precondition status == "Placed"
          status := "Shipped"
          emit OrderShipped { order: id, at: now() }
        }
      }
      repository Orders for Order {}
      published event OrderPlaced { order: Order id, at: datetime }
      event OrderShipped { order: Order id, at: datetime }
      channel Lifecycle {
        carries: [OrderPlaced, OrderShipped]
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
  deployable salesApi { platform: elixir design: coreComponents contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000 }
  deployable shipApi  { platform: elixir design: coreComponents contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

describe("kafka log transport — elixir leg (M-T4.4 slice 8d)", () => {
  it("routes log events through the outbox tee and stamps partitionkey on the envelope", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const tee = files.get("sales_api/lib/sales_api/platform/channels.ex") ?? "";
    // log retention is durable: both events ride the 7d outbox tier.
    expect(tee).toContain(
      '"OrderPlaced" => {"acme.Orders.Lifecycle", "Orders", :loom_channels_0, :kafka}',
    );
    expect(tee).toContain(
      '"OrderShipped" => {"acme.Orders.Lifecycle", "Orders", :loom_channels_0, :kafka}',
    );
    expect(tee).toContain("record_durable(type, ev)");
    // The channel's `key:` field per address → `partitionkey` on the envelope.
    expect(tee).toContain('@channel_keys %{\n    "acme.Orders.Lifecycle" => "order"\n  }');
    expect(tee).toContain('Map.put(envelope, "partitionkey", to_string(key_value))');
    // Transmit goes 5-arity when kafka is wired: partition key =
    // partitionkey ?? envelope id.
    expect(tee).toContain(
      'transmit(transport, conn, address, Map.get(envelope, "partitionkey", event_id), Jason.encode!(envelope))',
    );
    expect(tee).toContain("defp transmit(:kafka, conn, address, key, json) do");
    expect(tee).toContain("call_broker(conn, {:publish, address, key, json}, 30_000)");
    const outbox = files.get("sales_api/lib/sales_api/platform/loom_outbox.ex") ?? "";
    expect(outbox).toContain('schema "_outbox"');
  });

  it("emits the brod publisher: keyed produce_sync via :hash + idempotent topic ensure", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const broker = files.get("sales_api/lib/sales_api/platform/kafka_broker.ex") ?? "";
    expect(broker).toContain("[auto_start_producers: true] ++ state.conn_config");
    // One aggregate's events keep order: :hash partitioner over the key.
    expect(broker).toContain("case :brod.produce_sync(state.client, address, :hash, key, json) do");
    // Idempotent admin create before first publish — 3 partitions / rf 1
    // matches the compose sidecar's KAFKA_NUM_PARTITIONS.
    expect(broker).toContain(
      "%{name: address, num_partitions: 3, replication_factor: 1, assignments: [], configs: []}",
    );
    expect(broker).toContain('String.replace_prefix(url, "kafka://", "")');
    // §7 SASL/PLAIN from the URL's userinfo; credential-less URLs keep the
    // empty conn config (plain PLAINTEXT — the pre-auth contract the native
    // e2e harnesses still use).
    expect(broker).toContain(
      "[user, pass] -> [sasl: {:plain, URI.decode(user), URI.decode(pass)}]",
    );
    const app = files.get("sales_api/lib/sales_api/application.ex") ?? "";
    expect(app).toContain(
      'Supervisor.child_spec({SalesApi.Platform.KafkaBroker, [env_var: "CHANNEL_LIFECYCLE_BUS_URL", name: :loom_channels_0]}, id: :loom_channels_0)',
    );
  });

  it("emits the group subscriber with the §4 group topology and the two brod runtime pins", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const wiring = files.get("ship_api/lib/ship_api/platform/channel_consumer.ex") ?? "";
    // Consumption is ALWAYS on the deployable's group.
    expect(wiring).toContain(
      '{:ok, _} = ShipApi.Platform.KafkaConsumer.start("CHANNEL_LIFECYCLE_BUS_URL", :loom_kafka_sub_0, "acme.Orders.Lifecycle", "acme.Orders.Lifecycle.shipApi", :latest)',
    );
    expect(wiring).toContain("def route_decoded(ev), do: route(ev)");
    const consumer = files.get("ship_api/lib/ship_api/platform/kafka_consumer.ex") ?? "";
    expect(consumer).toContain("@behaviour :brod_group_subscriber_v2");
    // Runtime finding #1: single-message delivery, not message sets.
    expect(consumer).toContain("message_type: :message");
    // Runtime finding #2: dynamic membership — brod's static default
    // (node()/pid) fences unnamed-node replicas out of the group.
    expect(consumer).toContain(
      "group_config: [offset_commit_policy: :commit_to_kafka_v2, group_instance_id: :null]",
    );
    // Offsets commit after the handler resolves.
    expect(consumer).toContain("{:ok, :commit, state}");
    // Consumed log carries the partition key for the ordering e2e probe.
    expect(consumer).toContain('key: Map.get(envelope, "partitionkey")');
    // Dead-letter v1: park onto <address>.dlq.  The create+retry fallback
    // survives a topic deleted under a running consumer — but it is NOT what
    // makes the first park work; see the startup-ensure test below.
    expect(consumer).toContain(
      ':brod.produce_sync(client, address <> ".dlq", :hash, key || "", raw)',
    );
    expect(consumer).toContain("retry_park(client, address, key, raw, 5)");
    expect(consumer).toContain('"channel_dead_lettered"');
    // The new-group start offset is per binding (D3): this `retention: log`
    // channel passes :latest — a fresh group does not replay the whole log.
    expect(consumer).toContain("consumer_config: [begin_offset: begin_offset]");
  });

  it("starts a NEW group at :earliest on a work-queue channel (D3, item 13)", async () => {
    // retention: work is a work queue: an event published before the
    // consuming deployable's group first joins must still be delivered.
    const files = await generateSystemFiles(
      FIXTURE.replace("delivery: broadcast", "delivery: queue").replace(
        "retention: log",
        "retention: work",
      ),
    );
    const wiring = files.get("ship_api/lib/ship_api/platform/channel_consumer.ex") ?? "";
    expect(wiring).toContain(
      '{:ok, _} = ShipApi.Platform.KafkaConsumer.start("CHANNEL_LIFECYCLE_BUS_URL", :loom_kafka_sub_0, "acme.Orders.Lifecycle", "acme.Orders.Lifecycle.shipApi", :earliest)',
    );
  });

  it("gates the brod hex dep + Dockerfile cmake (crc32cer NIF) on the kafka wiring", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const mix = files.get(`${dep}/mix.exs`) ?? "";
      expect(mix).toContain('{:brod, "4.7.0"}');
      expect(mix).not.toContain(":redix");
      expect(mix).not.toContain(":amqp");
      // brod pulls crc32cer — a C NIF whose build needs cmake on top of
      // build-essential in the builder stage.
      const dockerfile = files.get(`${dep}/Dockerfile`) ?? "";
      expect(dockerfile).toContain("build-essential cmake git ca-certificates");
    }
  });

  it("provisions the apache/kafka KRaft sidecar and injects the broker URL in compose", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const compose = files.get("docker-compose.yml") ?? "";
    // Apache 2.0 image (§6a licensing — never bitnami).
    expect(compose).toContain("image: apache/kafka:4.1.0");
    expect(compose).toContain("KAFKA_NUM_PARTITIONS: 3");
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "kafka://sales_api:dev-bus-sales_api@bus:9092"',
    );
  });

  it("keeps the rabbit (7d) shape intact — 4-arity transmit, no kafka artifacts, no cmake", async () => {
    const rabbitFixture = FIXTURE.replace("type: kafka", "type: rabbitmq")
      .replace(
        /delivery: broadcast\s+retention: log\s+key: order/,
        "delivery: queue\n        retention: work",
      )
      .replace(/\s*operation shipIt\(\) \{[\s\S]*?\n {8}\}/, "")
      .replace(/\s*carries: \[OrderPlaced, OrderShipped\]/, "\n        carries: OrderPlaced")
      .replace(/\s*event OrderShipped \{[^}]*\}/, "");
    const files = await generateSystemFiles(rabbitFixture);
    const tee = files.get("sales_api/lib/sales_api/platform/channels.ex") ?? "";
    // No kafka in the wiring → the transmit spine stays 4-arity and
    // key-less, byte-identical to the 7d shape.
    expect(tee).toContain("call_broker(conn, {:publish, address, json}, 5_000)");
    expect(tee).not.toContain("@channel_keys");
    expect(tee).not.toContain("partitionkey");
    expect(files.has("sales_api/lib/sales_api/platform/kafka_broker.ex")).toBe(false);
    expect(files.has("ship_api/lib/ship_api/platform/kafka_consumer.ex")).toBe(false);
    const mix = files.get("sales_api/mix.exs") ?? "";
    expect(mix).toContain('{:amqp, "4.3.0"}');
    expect(mix).not.toContain(":brod");
    const dockerfile = files.get("sales_api/Dockerfile") ?? "";
    expect(dockerfile).toContain("build-essential git ca-certificates");
    expect(dockerfile).not.toContain("cmake");
  });

  it("ensures the DLQ topic at STARTUP, not on the first park", async () => {
    // Regression: `channels-e2e-kafka (elixir)` failed its DLQ assertion on
    // every run the workflow ever had.  Reproduced against a fresh broker:
    //
    //   dlq park failed: :unknown_topic_or_partition   (mfa: retry_park/5)
    //
    // brod's client caches a topic it could not resolve as UNKNOWN, and that
    // negative entry outlives the 5x1s retry ladder.  So when the first park
    // is also what creates `<address>.dlq`, its produce_sync misses, poisons
    // the cache, and every later park misses too — the ladder can never win.
    // Confirmed both directions on a real broker: with the topic absent at
    // client start the park never lands, with it present it lands first try.
    //
    // The fix is ordering: ensure the dlq topic alongside the address topic
    // BEFORE the client is ever asked to produce to it.
    const files = await generateSystemFiles(FIXTURE);
    const consumer = files.get("ship_api/lib/ship_api/platform/kafka_consumer.ex") ?? "";

    const startBody = consumer.slice(
      consumer.indexOf("def start(env_var, client, address, group, begin_offset) do"),
      consumer.indexOf(":brod.start_link_group_subscriber_v2"),
    );
    expect(startBody).not.toBe("");
    // Both topics ensured in the startup call, before any produce.
    expect(startBody).toContain("%{name: address,");
    expect(startBody).toContain('name: address <> ".dlq"');
    // And the ensure precedes the subscriber actually joining.
    expect(consumer.indexOf('name: address <> ".dlq"')).toBeLessThan(
      consumer.indexOf(":brod.start_link_group_subscriber_v2"),
    );
  });

  it("waits for the partition ASSIGNMENT, not just the subscriber process", async () => {
    // `start_link_group_subscriber_v2` returns as soon as the supervision
    // tree is up; the group join runs asynchronously in the coordinator.
    // A replica that reports ready before its join lands makes the group
    // rebalance mid-flight, and a rebalance MOVES partitions between
    // replicas: a partition key's events then split across two consumers,
    // breaking the same-replica ordering the key exists to provide.
    // (Observed on the .NET leg as `expected 2 to be 1` in
    // channels-e2e-kafka's per-key ownership assertion.)
    const files = await generateSystemFiles(FIXTURE);
    const consumer = files.get("ship_api/lib/ship_api/platform/kafka_consumer.ex") ?? "";

    // brod creates one worker per ASSIGNED partition, so a non-empty worker
    // map is the assignment — that is what start/4 blocks on.
    // get_workers/1 only — brod does not export the 2-arity timeout variant,
    // and `mix compile --warnings-as-errors` fails on the private call.
    expect(consumer).toContain(":brod_group_subscriber_v2.get_workers(pid)");
    expect(consumer).toContain("if map_size(workers) > 0 do");
    expect(consumer).toContain("await_assignment(pid, 30_000, address)");
    // Bounded and non-fatal: a broker that never assigns must not wedge boot.
    expect(consumer).toContain("channel_subscribe_slow");
    expect(consumer).toContain("defp await_assignment(_pid, remaining_ms, address)");
    // The gate runs AFTER the subscriber starts, and start/4 still returns
    // the {:ok, pid} its caller pattern-matches on.
    expect(consumer.indexOf(":brod.start_link_group_subscriber_v2")).toBeLessThan(
      consumer.indexOf("await_assignment(pid, 30_000, address)"),
    );
  });
});
