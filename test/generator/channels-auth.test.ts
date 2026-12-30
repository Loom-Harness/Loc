// M-T4.4 slice 5a — broker service-to-service auth (design §7).
//
// v1 stance, pinned per broker: credentials ride the one seam every driver
// already consumes — the `CHANNEL_<NAME>_URL` env — so production
// overrides the URL and no second credential channel exists.
//
// - redis:    `requirepass` on the Valkey sidecar; single credential v1
//             (`redis://:<pass>@…`; ACL-per-service deferred).
// - rabbitmq: one vhost `loom`, one user per deployable with permissions
//             scoped to its compiler-known exchanges/queues, provisioned by
//             a mounted `load_definitions` file (which also suppresses the
//             image's default open `guest` account).
// - kafka:    SASL/PLAIN on the CLIENT listener (`kafka://user:pass@…`,
//             each driver parses the userinfo into its SASL config); topic
//             ACLs deferred.  Inter-broker + healthcheck stay on the
//             loopback PLAINTEXT listener.
//
// A credential-LESS URL keeps every driver on the pre-auth plain contract —
// that back-compat arm is what keeps the native e2e harnesses (which run
// unauthed brokers on localhost) green, and it's pinned here per backend.

import { describe, expect, it } from "vitest";
import {
  brokerUser,
  devPassword,
  rabbitPasswordHash,
  rabbitPermissionRegex,
} from "../../src/generator/_channels/auth.js";
import { brokerTopology } from "../../src/util/channels.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const fixture = (storageType: string, channel: string): string => `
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
        ${channel}
      }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      response ShipmentResponse { orderRef: string  status: string }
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
    }
  }
  storage primary { type: postgres }
  storage bus { type: ${storageType} }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: node contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000  serves: none }
  deployable shipApi  { platform: node contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001  serves: none }
}
`;

const REDIS = fixture(
  "redis",
  "carries: OrderPlaced\n        delivery: broadcast\n        retention: ephemeral",
);
const RABBIT = fixture(
  "rabbitmq",
  "carries: OrderPlaced\n        delivery: queue\n        retention: work",
);
const KAFKA = fixture(
  "kafka",
  "carries: OrderPlaced\n        delivery: broadcast\n        retention: log",
);

describe("broker auth — credential derivation (M-T4.4 slice 5a §7)", () => {
  it("derives deterministic dev identities", () => {
    expect(brokerUser("salesApi")).toBe("sales_api");
    expect(devPassword("bus")).toBe("dev-bus");
    expect(devPassword("bus", "sales_api")).toBe("dev-bus-sales_api");
  });

  it("hashes rabbit passwords with the salted-SHA-256 definitions scheme", () => {
    // base64("SALT" ++ sha256("SALT" ++ password)) — cross-checked against
    // hashlib; rabbit verifies by re-hashing with the embedded salt.
    expect(rabbitPasswordHash("dev-bus-sales_api")).toBe(
      "U0FMVMA2bBWGzt03I04MoBCBzNEIGvgb0DTirHKon7ibnFWD",
    );
  });

  it("scopes the rabbit permission regex to the deployable's compiler-known names", () => {
    const rx = rabbitPermissionRegex(
      brokerTopology("acme", "shipApi"),
      ["acme.Orders.Lifecycle"],
      ["acme.Orders.Lifecycle.shipApi"],
    );
    expect(rx).toBe(
      "^(acme\\.Orders\\.Lifecycle|acme\\.Orders\\.Lifecycle\\.shipApi|acme\\.dlq\\.shipApi\\.acme\\.Orders\\.Lifecycle|acme\\.dlx\\.shipApi)$",
    );
    const re = new RegExp(rx);
    expect(re.test("acme.Orders.Lifecycle")).toBe(true);
    expect(re.test("acme.dlx.shipApi")).toBe(true);
    expect(re.test("acme.dlq.shipApi.acme.Orders.Lifecycle")).toBe(true);
    // Nor does another service's dead-letter exchange or queue.
    expect(re.test("acme.dlx")).toBe(false);
    expect(re.test("acme.dlx.salesApi")).toBe(false);
    expect(re.test("acme.dlq.salesApi.acme.Orders.Lifecycle")).toBe(false);
    // Another service's queue does NOT match — the isolation the ACL buys.
    expect(re.test("acme.Orders.Lifecycle.salesApi")).toBe(false);
    expect(re.test("acme.Other.Channel")).toBe(false);
  });
});

describe("broker auth — redis (requirepass)", () => {
  it("locks the valkey sidecar and rides the password in the URL", async () => {
    const files = await generateSystemFiles(REDIS);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain('command: ["valkey-server", "--requirepass", "dev-bus"]');
    expect(compose).toContain('test: ["CMD", "valkey-cli", "-a", "dev-bus", "ping"]');
    expect(compose).toContain('CHANNEL_LIFECYCLE_BUS_URL: "redis://:dev-bus@bus:6379"');
  });
});

describe("broker auth — rabbitmq (vhost + per-deployable users)", () => {
  it("provisions the loom vhost + scoped users via a mounted definitions file", async () => {
    const files = await generateSystemFiles(RABBIT);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain(
      "- ./broker-init/bus.conf:/etc/rabbitmq/conf.d/10-definitions.conf:ro",
    );
    expect(compose).toContain(
      "- ./broker-init/bus-definitions.json:/etc/rabbitmq/definitions.json:ro",
    );
    // Per-deployable identity in each service's URL, on the loom vhost.
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "amqp://sales_api:dev-bus-sales_api@bus:5672/acme"',
    );
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "amqp://ship_api:dev-bus-ship_api@bus:5672/acme"',
    );
    expect(files.get("broker-init/bus.conf")).toContain(
      "load_definitions = /etc/rabbitmq/definitions.json",
    );
    const defs = JSON.parse(files.get("broker-init/bus-definitions.json") ?? "{}") as {
      vhosts: { name: string }[];
      users: { name: string; password_hash: string; hashing_algorithm: string }[];
      permissions: {
        user: string;
        vhost: string;
        configure: string;
        write: string;
        read: string;
      }[];
    };
    expect(defs.vhosts).toEqual([{ name: "acme" }]);
    expect(defs.users.map((u) => u.name)).toEqual(["sales_api", "ship_api"]);
    for (const u of defs.users) {
      expect(u.hashing_algorithm).toBe("rabbit_password_hashing_sha256");
      expect(u.password_hash).toBe(rabbitPasswordHash(devPassword("bus", u.name)));
    }
    // The consumer's grant admits its own group queue, the exchange, and
    // the dead-letter topology — and nothing else.
    const ship = defs.permissions.find((p) => p.user === "ship_api");
    expect(ship?.vhost).toBe("acme");
    expect(ship?.read).toBe(
      rabbitPermissionRegex(
        brokerTopology("acme", "shipApi"),
        ["acme.Orders.Lifecycle"],
        ["acme.Orders.Lifecycle.shipApi"],
      ),
    );
  });
});

describe("broker topology — declared up front, not left to the first client", () => {
  // A fanout exchange copies only to the queues bound AT PUBLISH TIME, and the
  // consumer queue was declared by the CONSUMER at its own boot — so anything
  // published before that first boot went nowhere.  Measured against a live
  // stack: the producer's event left the outbox marked delivered and existed in
  // no queue and no DLQ.  On a `retention: work` channel, whose whole promise
  // is at-least-once, the ordinary deploy order is enough to lose it.
  it("declares the exchange, the DLQ and every CONSUMER's queue in the definitions", async () => {
    const files = await generateSystemFiles(RABBIT);
    const defs = JSON.parse(files.get("broker-init/bus-definitions.json") ?? "{}") as {
      exchanges: { name: string; vhost: string; type: string; durable: boolean }[];
      queues: { name: string; durable: boolean; arguments: Record<string, string> }[];
      bindings: { source: string; destination: string; routing_key: string }[];
    };
    const address = "acme.Orders.Lifecycle";

    // Every flag spelled out: RabbitMQ 4.1 records an omitted one as
    // `undefined`, and a client's declare (auto_delete false) is then refused.
    const flags = { durable: true, auto_delete: false, internal: false, arguments: {} };
    expect(defs.exchanges).toEqual([
      { name: "acme.dlx.shipApi", vhost: "acme", type: "direct", ...flags },
      { name: address, vhost: "acme", type: "fanout", ...flags },
    ]);
    for (const q of defs.queues)
      expect(q).toMatchObject({ durable: true, auto_delete: false, exclusive: false });

    // `ship_api` CONSUMES; `sales_api` only produces.  A durable queue bound to
    // a fanout that nothing drains grows without bound, so the producer must
    // NOT get one — `brokerChannelBindings` mints a group name for every listed
    // channelSource, producer side included, which is why the queue set is
    // derived from `consumedEventNames` instead.
    expect(defs.queues.map((q) => q.name)).toEqual([
      `acme.dlq.shipApi.${address}`,
      `${address}.shipApi`,
    ]);
    const consumerQueue = defs.queues.find((q) => q.name === `${address}.shipApi`);
    expect(consumerQueue?.arguments).toEqual({
      "x-dead-letter-exchange": "acme.dlx.shipApi",
      "x-dead-letter-routing-key": address,
    });

    expect(defs.bindings).toEqual([
      {
        source: "acme.dlx.shipApi",
        vhost: "acme",
        destination: `acme.dlq.shipApi.${address}`,
        destination_type: "queue",
        routing_key: address,
      },
      {
        source: address,
        vhost: "acme",
        destination: `${address}.shipApi`,
        destination_type: "queue",
        routing_key: "",
      },
      // The bounded-retry route back onto the consumer's own queue.
      {
        source: "acme.dlx.shipApi",
        vhost: "acme",
        destination: `${address}.shipApi`,
        destination_type: "queue",
        routing_key: `acme.retry.${address}.shipApi`,
      },
    ]);
  });

  // The shapes above must match what the emitted clients ASSERT, or the first
  // one to connect gets PRECONDITION_FAILED on the redeclare and the channel
  // dies — a worse failure than the lost message this is fixing.  Rather than
  // restate the arguments (a second copy drifts), read them back out of the
  // node emitter's own text.
  // The queue exists before its consumer first starts only if both files name it, and
  // nothing booted runs a producer alone.
  it.each([
    "drizzle",
    "mikroorm",
  ])("names the queue of a consumer that hosts an event of the same name (%s)", async (persistence) => {
    const awaited = async (own: string): Promise<unknown[]> => {
      const files = await generateSystemFiles(`
system Acme {
  subdomain S {
    context Alpha has handlers {
      aggregate Note is optimisticallyConcurrent { n: int  operation tell() { emit Noted { note: id } } }
      published event Noted { note: Note id }
      channel Out { carries: Noted  delivery: queue  retention: work }
    }
    context Gamma has handlers {
      aggregate Row is optimisticallyConcurrent { n: int  operation tell() { emit ${own} { row: id } } }
      event ${own} { row: Row id }
      projection Codes key: note { note: Alpha.Note id  seen: int  on(e: Alpha.Noted) by e.note { seen += 1 } }
    }
  }
  storage pg { type: postgres }
  storage bus { type: rabbitmq }
  resource a { for: Alpha, kind: state, use: pg }
  resource g { for: Gamma, kind: state, use: pg }
  channelSource out { for: Out, use: bus }
  deployable tells { platform: node { persistence: ${persistence} }  contexts: [Alpha]  dataSources: [a]  channels: [out]  serves: none  port: 3000 }
  deployable hears { platform: node { persistence: ${persistence} }  contexts: [Gamma]  dataSources: [g]  channels: [out]  serves: none  port: 3001 }
}`);
      const defs = JSON.parse(files.get("broker-init/bus-definitions.json")!) as {
        queues: { name: string }[];
      };
      const [, publisher] = [...files].find(
        ([p, text]) => p.startsWith("tells/") && text.includes("const AWAITED_QUEUES"),
      )!;
      return [
        defs.queues.map((q) => q.name),
        JSON.parse(/const AWAITED_QUEUES[^=]*= (.*);/.exec(publisher)![1]!),
      ];
    };
    const queue = "acme.Alpha.Out.hears";
    const shared = await awaited("Noted");
    expect(shared).toEqual([
      ["acme.dlq.hears.acme.Alpha.Out", queue],
      { "acme.Alpha.Out": [queue] },
    ]);
    expect(shared).toEqual(await awaited("Told"));
  });

  it("matches the declares the node client emits, argument for argument", async () => {
    const files = await generateSystemFiles(RABBIT);
    const consumer = [...files.entries()].find(
      ([path, body]) => path.includes("ship_api/") && body.includes("assertQueue(queue"),
    )?.[1];
    expect(consumer, "expected the consumer's emitted channel wiring").toBeDefined();
    const src = consumer ?? "";
    expect(src).toContain('assertExchange(address, "fanout", { durable: true })');
    expect(src).toContain("const dlx = `acme.dlx.${service}`;");
    expect(src).toContain('assertExchange(dlx, "direct", { durable: true })');
    expect(src).toContain("assertQueue(dlq, { durable: true })");
    expect(src).toContain("bindQueue(dlq, dlx, address)");
    expect(src).toContain("deadLetterExchange: dlx");
    expect(src).toContain("deadLetterRoutingKey: address");
    expect(src).toContain('bindQueue(queue, address, "")');
  });
});

describe("broker auth — kafka (SASL/PLAIN)", () => {
  it("runs the client listener on SASL/PLAIN with one JAAS user per deployable", async () => {
    const files = await generateSystemFiles(KAFKA);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain(
      "KAFKA_LISTENERS: CLIENT://:9092,PLAINTEXT://:9094,CONTROLLER://:9093",
    );
    expect(compose).toContain(
      'KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: "CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,CLIENT:SASL_PLAINTEXT"',
    );
    expect(compose).toContain("KAFKA_INTER_BROKER_LISTENER_NAME: PLAINTEXT");
    expect(compose).toContain("KAFKA_LISTENER_NAME_CLIENT_SASL_ENABLED_MECHANISMS: PLAIN");
    expect(compose).toContain(
      'KAFKA_LISTENER_NAME_CLIENT_PLAIN_SASL_JAAS_CONFIG: "org.apache.kafka.common.security.plain.PlainLoginModule required user_sales_api=\\"dev-bus-sales_api\\" user_ship_api=\\"dev-bus-ship_api\\";"',
    );
    // Healthcheck rides the auth-free loopback listener.
    expect(compose).toContain(
      'test: ["CMD", "/opt/kafka/bin/kafka-broker-api-versions.sh", "--bootstrap-server", "localhost:9094"]',
    );
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "kafka://sales_api:dev-bus-sales_api@bus:9092"',
    );
    expect(compose).toContain(
      'CHANNEL_LIFECYCLE_BUS_URL: "kafka://ship_api:dev-bus-ship_api@bus:9092"',
    );
  });

  it("parses the URL userinfo into kafkajs SASL config (hono driver)", async () => {
    const files = await generateSystemFiles(KAFKA);
    const channels = files.get("sales_api/host/channels.ts") ?? "";
    expect(channels).toContain('mechanism: "plain" as const');
    expect(channels).toContain("username: decodeURIComponent(userinfo.slice(0, colon))");
    // Credential-less URLs keep sasl undefined — the pre-auth contract.
    expect(channels).toContain("...(sasl ? { sasl } : {})");
  });

  it("parses the URL userinfo into each backend driver's SASL config", async () => {
    const on = (platform: string): string =>
      KAFKA.replace(
        "platform: node contexts: [Orders]",
        `platform: ${platformSource(platform)} contexts: [Orders]`,
      ).replace(
        "platform: node contexts: [Shipping]",
        `platform: ${platformSource(platform)} contexts: [Shipping]`,
      );
    const find = (files: Map<string, string>, dep: string, suffix: string): string => {
      for (const [path, content] of files) {
        if (path.startsWith(`${dep}/`) && path.endsWith(suffix)) return content;
      }
      return "";
    };

    const py = await generateSystemFiles(on("python"));
    const pyMod = pyFile(py, "sales_api/app/channels.py") ?? "";
    expect(pyMod).toContain('"sasl_plain_username": unquote(user),');
    expect(pyMod).toContain("AIOKafkaProducer(bootstrap_servers=self._bootstrap, **self._sasl)");

    const cs = await generateSystemFiles(on("dotnet"));
    const csMod = find(cs, "sales_api", "ChannelTransport.cs");
    expect(csMod).toContain("config.SecurityProtocol = SecurityProtocol.SaslPlaintext;");
    expect(csMod).toContain(
      "new ProducerBuilder<string, string>(ApplySasl(new ProducerConfig { BootstrapServers = _bootstrap })).Build()",
    );

    const jv = await generateSystemFiles(on("java"));
    const jvMod = find(jv, "sales_api", "KafkaChannelTransport.java");
    expect(jvMod).toContain('props.put("security.protocol", "SASL_PLAINTEXT");');
    expect(jvMod).toContain(
      '"org.apache.kafka.common.security.plain.PlainLoginModule required username=\\""',
    );

    const ex = await generateSystemFiles(on("elixir"));
    const exMod = ex.get("sales_api/lib/sales_api/platform/kafka_broker.ex") ?? "";
    expect(exMod).toContain("[user, pass] -> [sasl: {:plain, URI.decode(user), URI.decode(pass)}]");
  });

  it("parses a redis URL password into the SE.Redis config string (.NET driver)", async () => {
    const files = await generateSystemFiles(REDIS.replace(/platform: node/g, "platform: dotnet"));
    let mod = "";
    for (const [path, content] of files) {
      if (path.startsWith("sales_api/") && path.endsWith("ChannelTransport.cs")) mod = content;
    }
    expect(mod).toContain(
      'config = $"{config[(at + 1)..]},password={Uri.UnescapeDataString(pass)}";',
    );
  });
});
