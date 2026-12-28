// M-T4.4 slice 5a — broker auth (design §7), end to end: channels-e2e WITH
// AUTH ON.
//
// Generates ONE system that wires all three brokers at once (redis
// broadcast/ephemeral + rabbitmq queue/work + kafka broadcast/log — also the
// first runtime proof of the multi-transport factory dispatch), provisions
// each broker container EXACTLY as the generated artifacts say —
// `--requirepass` from the compose command line, the generated
// `broker-init/` definitions file mounted into rabbitmq, the generated JAAS
// line on kafka's SASL listener — and boots the two generated Hono
// deployables with the generated credentialed URLs (host-rewritten).  Then:
//
//   1. POSITIVE — each broker delivers its event across deployables under
//      auth: place()/shipIt()/archive() on salesApi each spawn their
//      workflow Shipment on shipApi, one per broker.
//   2. NEGATIVE — credential-less access is refused per broker: valkey
//      answers NOAUTH, rabbitmq's default `guest` account is gone
//      (definitions suppress it), kafka's client listener rejects a
//      SASL-less client.
//   3. CARRIES — on every broker an event runs only off the channel that
//      carries its type; on another one it is refused and logged.
//   4. RIGHTS — a service may write to no other service's dead-letter
//      exchange, and so into no other service's queue.
//
// Opt-in: LOOM_CHANNELS_E2E_AUTH=1 (npm run test:channels-auth; with
// LOOM_CHANNELS_PERSISTENCE=mikroorm for the other adapter).  Docker
// required (the negative probes drive the containers' own CLIs).

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";

const ENABLED = process.env.LOOM_CHANNELS_E2E_AUTH === "1";
// Forces a `persistence:` clause onto both deployables, as channels-e2e-rabbit does.
const PERSISTENCE = process.env.LOOM_CHANNELS_PERSISTENCE;
const PLATFORM = PERSISTENCE ? `node { persistence: ${PERSISTENCE} }` : "node";

const FIXTURE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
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
        operation archive() {
          precondition status == "Shipped"
          status := "Archived"
          emit OrderArchived { order: id, at: now() }
        }
      }
      published event OrderPlaced { order: Order id, at: datetime }
      published event OrderShipped { order: Order id, at: datetime }
      published event OrderArchived { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: broadcast
        retention: ephemeral
      }
      channel Handoff {
        carries: OrderShipped
        delivery: queue
        retention: work
      }
      channel Archive {
        carries: OrderArchived
        delivery: broadcast
        retention: log
      }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud {
        orderRef: Orders.Order id unchecked
        status: string
      }
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
      workflow Handover {
        orderId: Orders.Order id
        create(p: Orders.OrderShipped) by p.order {
          send CreateShipment { orderRef: p.order, status: "Handed" }
        }
      }
      workflow Archivist {
        orderId: Orders.Order id
        create(p: Orders.OrderArchived) by p.order {
          send CreateShipment { orderRef: p.order, status: "Archived" }
        }
      }
    }
  }
  storage primary { type: postgres }
  // Two services, two databases: each deployable binds a storage of its own.
  storage shipping { type: postgres }
  storage busRedis { type: redis }
  storage busRabbit { type: rabbitmq }
  storage busKafka { type: kafka }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: shipping }
  channelSource lifecycleBus { for: Lifecycle, use: busRedis }
  channelSource handoffBus { for: Handoff, use: busRabbit }
  channelSource archiveBus { for: Archive, use: busKafka }
  api SalesApi has routes(of: Sales)
  deployable salesApi { platform: ${platformSource(PLATFORM)} contexts: [Orders] serves: SalesApi dataSources: [ordersState] channels: [lifecycleBus, handoffBus, archiveBus] port: 3000 }
  api FulfilmentApi has routes(of: Fulfilment)
  deployable shipApi  { platform: ${platformSource(PLATFORM)} contexts: [Shipping] serves: FulfilmentApi dataSources: [shippingState] channels: [lifecycleBus, handoffBus, archiveBus] port: 3001 }
}
`;

// A variant leg's containers have names of their own, so both can run at once.
const NAME = `loom-channels-auth${PERSISTENCE ? `-${PERSISTENCE}` : ""}`;

const SALES_PORT = await freePort();
const SHIP_PORT = await freePort();
const PG_PORT = await freePort();
const REDIS_PORT = await freePort();
const AMQP_PORT = await freePort();
const KAFKA_PORT = await freePort();

const sh = (cmd: string, cwd?: string): string =>
  execSync(cmd, { cwd, stdio: ["ignore", "pipe", "pipe"], timeout: 420_000 }).toString();

async function waitFor(probe: () => Promise<boolean>, ms: number, label: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await probe().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const ready = (port: number) => async (): Promise<boolean> =>
  (await fetch(`http://localhost:${port}/ready`)).ok;

/** Every `KEY: <json-string>` env line in compose, decoded.  The emitter
 *  writes env values via JSON.stringify, so values with embedded escaped
 *  quotes (the kafka JAAS line) MUST be JSON-parsed, not regex-captured —
 *  a naive capture truncates at the first inner quote and hands the broker
 *  a malformed JAAS config (a silent boot-crash, found the hard way). */
function composeEnv(compose: string, key: string): string[] {
  return compose
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(`${key}: `))
    .map((l) => JSON.parse(l.slice(key.length + 1).trim()) as string);
}

type BusUrl = "CHANNEL_LIFECYCLE_BUS_URL" | "CHANNEL_HANDOFF_BUS_URL" | "CHANNEL_ARCHIVE_BUS_URL";

describe.skipIf(!ENABLED)("broker auth e2e — all three brokers authed (M-T4.4 slice 5a)", () => {
  let dir: string;
  let urlFor: (app: string, env: BusUrl) => string;
  const apps: ChildProcess[] = [];
  const dockerNames: string[] = [];

  /** Run `body` as a script beside the producer's own broker clients. */
  const asClient = (name: string, body: string): string => {
    const file = join(dir, "out", "sales_api", `${name}.mjs`);
    writeFileSync(file, body);
    return sh(`node ${file}`);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "loom-channels-auth-"));
    writeFileSync(join(dir, "sys.ddd"), asRoot(withPlurals(FIXTURE)));
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);
    const compose = readFileSync(join(dir, "out", "docker-compose.yml"), "utf8");

    // --- postgres ---
    sh(
      `docker run -d --rm --name ${NAME}-pg -e POSTGRES_PASSWORD=postgres -p ${PG_PORT}:5432 postgres:18-alpine`,
    );
    dockerNames.push(`${NAME}-pg`);
    await waitFor(
      async () => {
        sh(
          `docker exec ${NAME}-pg psql -U postgres -c "CREATE DATABASE sales_api;" -c "CREATE DATABASE ship_api;"`,
        );
        return true;
      },
      60_000,
      "postgres accepting CREATE DATABASE",
    );

    // --- valkey, locked with the GENERATED requirepass ---
    const requirepass = /"--requirepass", "([^"]+)"/.exec(compose)?.[1];
    expect(requirepass, "compose carries the valkey requirepass").toBeTruthy();
    sh(
      `docker run -d --rm --name ${NAME}-valkey -p ${REDIS_PORT}:6379 valkey/valkey:8-alpine valkey-server --requirepass ${requirepass}`,
    );
    dockerNames.push(`${NAME}-valkey`);

    // --- rabbitmq, provisioned by the GENERATED definitions file ---
    // (cookie pre-seed: see channels-e2e-rabbit.test.ts)
    sh(
      `docker run -d --name ${NAME}-mq -p ${AMQP_PORT}:5672 ` +
        `-v ${join(dir, "out", "broker-init", "bus_rabbit.conf")}:/etc/rabbitmq/conf.d/10-definitions.conf:ro ` +
        `-v ${join(dir, "out", "broker-init", "bus_rabbit-definitions.json")}:/etc/rabbitmq/definitions.json:ro ` +
        `--entrypoint sh rabbitmq:4-management-alpine ` +
        `-c 'mkdir -p /var/lib/rabbitmq && echo loomcookie > /var/lib/rabbitmq/.erlang.cookie && chown -R rabbitmq:rabbitmq /var/lib/rabbitmq && chmod 600 /var/lib/rabbitmq/.erlang.cookie && exec docker-entrypoint.sh rabbitmq-server'`,
    );
    dockerNames.push(`${NAME}-mq`);
    await waitFor(
      async () => {
        sh(`docker exec ${NAME}-mq rabbitmq-diagnostics -q ping`);
        return true;
      },
      120_000,
      "rabbitmq accepting ping",
    );

    // --- kafka, SASL/PLAIN on the client-facing listener with the
    // GENERATED JAAS line (HOST listener for the native apps; PLAINTEXT
    // stays loopback-only for inter-broker + healthcheck, as in compose) ---
    const jaas = composeEnv(compose, "KAFKA_LISTENER_NAME_CLIENT_PLAIN_SASL_JAAS_CONFIG")[0];
    expect(jaas, "compose carries the kafka JAAS config").toBeTruthy();
    sh(
      `docker run -d --name ${NAME}-kafka -p ${KAFKA_PORT}:19092 ` +
        `-e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller ` +
        `-e KAFKA_LISTENERS=HOST://:19092,PLAINTEXT://:9094,CONTROLLER://:9093 ` +
        `-e KAFKA_ADVERTISED_LISTENERS=HOST://localhost:${KAFKA_PORT},PLAINTEXT://localhost:9094 ` +
        `-e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER ` +
        `-e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 ` +
        `-e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,HOST:SASL_PLAINTEXT ` +
        `-e KAFKA_INTER_BROKER_LISTENER_NAME=PLAINTEXT ` +
        `-e KAFKA_LISTENER_NAME_HOST_SASL_ENABLED_MECHANISMS=PLAIN ` +
        `-e KAFKA_LISTENER_NAME_HOST_PLAIN_SASL_JAAS_CONFIG='${jaas}' ` +
        `-e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 ` +
        `-e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 ` +
        `-e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 ` +
        `-e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 ` +
        `-e KAFKA_NUM_PARTITIONS=3 ` +
        `apache/kafka:4.1.0`,
    );
    dockerNames.push(`${NAME}-kafka`);
    await waitFor(
      async () => {
        sh(
          `docker exec ${NAME}-kafka /opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9094`,
        );
        return true;
      },
      120_000,
      "kafka accepting api-versions on the plaintext listener",
    );

    // --- the generated apps, on the generated credentialed URLs ---
    for (const app of ["sales_api", "ship_api"] as const) {
      installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
    }
    // Compose injects per-service URLs; host-rewrite the broker address
    // to the published ports, keeping the generated credentials intact.
    urlFor = (app, env) => {
      const port = {
        CHANNEL_LIFECYCLE_BUS_URL: REDIS_PORT,
        CHANNEL_HANDOFF_BUS_URL: AMQP_PORT,
        CHANNEL_ARCHIVE_BUS_URL: KAFKA_PORT,
      }[env];
      const urls = composeEnv(compose, env);
      const own = urls[app === "sales_api" ? 0 : 1] ?? urls[0];
      return own.replace(/@[^:@]+:\d+/, `@localhost:${port}`);
    };
    const boot = (app: string, port: number, db: string): void => {
      const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["host/index.ts"], {
        cwd: join(dir, "out", app),
        detached: true,
        env: {
          ...process.env,
          DATABASE_URL: `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`,
          CHANNEL_LIFECYCLE_BUS_URL: urlFor(app, "CHANNEL_LIFECYCLE_BUS_URL"),
          CHANNEL_HANDOFF_BUS_URL: urlFor(app, "CHANNEL_HANDOFF_BUS_URL"),
          CHANNEL_ARCHIVE_BUS_URL: urlFor(app, "CHANNEL_ARCHIVE_BUS_URL"),
          PORT: String(port),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const log = join(dir, `${app}.log`);
      const sink = (d: Buffer): void => appendFileSync(log, d);
      child.stdout?.on("data", sink);
      child.stderr?.on("data", sink);
      apps.push(child);
    };
    boot("sales_api", SALES_PORT, "sales_api");
    boot("ship_api", SHIP_PORT, "ship_api");
    await waitFor(ready(SALES_PORT), 120_000, "salesApi /ready");
    await waitFor(ready(SHIP_PORT), 120_000, "shipApi /ready");

    // /ready precedes the consumers actually being attached, and all three
    // transports drop (redis, rabbit fanout with no bound queue) or skip
    // (kafka `latest` offsets) records published before attachment — so
    // gate on each broker's own view of its consumers before the test
    // fires.  The loopback control surfaces need no credentials.
    await waitFor(
      async () =>
        sh(`docker exec ${NAME}-valkey valkey-cli -a ${requirepass} pubsub channels`).includes(
          "acme.Orders.Lifecycle",
        ),
      60_000,
      "redis subscriber attached",
    );
    await waitFor(
      async () =>
        sh(`docker exec ${NAME}-mq rabbitmqctl list_consumers -p acme --quiet`).includes(
          "acme.Orders.Handoff.shipApi",
        ),
      60_000,
      "rabbit consumer attached to the group queue",
    );
    await waitFor(
      async () =>
        sh(
          `docker exec ${NAME}-kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9094 --describe --group acme.Orders.Archive.shipApi --members`,
        ).includes("app-channels"),
      60_000,
      "kafka group member joined",
    );
  }, 900_000);

  const killGroup = (app: ChildProcess, signal: NodeJS.Signals): void => {
    if (app.pid === undefined) return;
    try {
      process.kill(-app.pid, signal);
    } catch {
      app.kill(signal);
    }
  };

  afterAll(async () => {
    for (const app of apps) killGroup(app, "SIGTERM");
    await new Promise((r) => setTimeout(r, 1_000));
    for (const app of apps) killGroup(app, "SIGKILL");
    for (const name of dockerNames) {
      try {
        sh(`docker rm -f ${name}`);
      } catch {
        /* already gone */
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it("delivers one event per authed broker across deployables", async () => {
    const createRes = await fetch(`http://localhost:${SALES_PORT}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerId: "c1", status: "Draft" }),
    });
    if (createRes.status !== 201) {
      const tail = readFileSync(join(dir, "sales_api.log"), "utf8")
        .split("\n")
        .slice(-12)
        .join("\n");
      throw new Error(
        `create -> ${createRes.status}: ${await createRes.text()}\n--- sales log tail ---\n${tail}`,
      );
    }
    const { id } = (await createRes.json()) as { id: string };
    for (const op of ["place", "ship_it", "archive"]) {
      const res = await fetch(`http://localhost:${SALES_PORT}/api/orders/${id}/${op}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(res.ok, op).toBe(true);
    }
    // One Shipment per broker-carried event: redis (Pending), rabbit
    // (Handed), kafka (Archived).
    await waitFor(
      async () => {
        const res = await fetch(`http://localhost:${SHIP_PORT}/api/shipments?pageSize=50`);
        if (!res.ok) return false;
        const body = (await res.json()) as { total: number };
        return body.total >= 3;
      },
      30_000,
      "all three brokers delivered under auth",
    );
    const body = (await (
      await fetch(`http://localhost:${SHIP_PORT}/api/shipments?pageSize=50`)
    ).json()) as { total: number; items: { orderRef: string; status: string }[] };
    expect(body.total).toBe(3);
    expect(body.items.map((s) => s.status).sort()).toEqual(["Archived", "Handed", "Pending"]);
    for (const s of body.items) expect(s.orderRef).toBe(id);
  }, 120_000);

  it("runs an event only off the channel that carries it", async () => {
    const shipments = async (): Promise<number> =>
      (
        (await (await fetch(`http://localhost:${SHIP_PORT}/api/shipments?pageSize=50`)).json()) as {
          total: number;
        }
      ).total;
    const logged = (event: string): number =>
      readFileSync(join(dir, "ship_api.log"), "utf8")
        .split("\n")
        .filter((l) => l.includes(event) && l.includes("stray-")).length;
    const before = await shipments();
    // Each broker gets, on its one channel, an event of another channel.
    asClient(
      "stray",
      `
import { randomUUID } from "node:crypto";
import amqp from "amqplib";
import { Redis } from "ioredis";
import { Kafka, logLevel } from "kafkajs";
const envelope = (n, type, address) => JSON.stringify({
  specversion: "1.0", id: "stray-" + n, type, source: "/acme/Orders", time: new Date().toISOString(),
  datacontenttype: "application/json", channeladdress: address,
  data: { order: randomUUID(), at: new Date().toISOString() },
});
const redis = new Redis(${JSON.stringify(urlFor("sales_api", "CHANNEL_LIFECYCLE_BUS_URL"))});
await redis.publish("acme.Orders.Lifecycle", envelope(1, "Orders.OrderShipped", "acme.Orders.Lifecycle"));
await redis.quit();
const conn = await amqp.connect(${JSON.stringify(urlFor("sales_api", "CHANNEL_HANDOFF_BUS_URL"))});
const ch = await conn.createConfirmChannel();
ch.publish("acme.Orders.Handoff", "", Buffer.from(envelope(2, "Orders.OrderPlaced", "acme.Orders.Handoff")));
await ch.waitForConfirms();
await conn.close();
const at = new URL(${JSON.stringify(urlFor("sales_api", "CHANNEL_ARCHIVE_BUS_URL"))}.replace("kafka:", "http:"));
const kafka = new Kafka({ clientId: "stray", brokers: [at.host], logLevel: logLevel.NOTHING,
  sasl: { mechanism: "plain", username: at.username, password: at.password } });
const producer = kafka.producer();
await producer.connect();
await producer.send({ topic: "acme.Orders.Archive", messages: [{ value: envelope(3, "Orders.OrderShipped", "acme.Orders.Archive") }] });
await producer.disconnect();
`,
    );
    await waitFor(
      async () => logged("channel_consume_failed") + logged("channel_consumed") >= 3,
      30_000,
      "the consumer took all three",
    );
    expect({
      refused: logged("channel_consume_failed"),
      consumed: logged("channel_consumed"),
      shipments: await shipments(),
    }).toEqual({ refused: 3, consumed: 0, shipments: before });
  }, 60_000);

  it("lets a service write to no other service's dead-letter exchange", () => {
    const exchanges = sh(`docker exec ${NAME}-mq rabbitmqctl list_exchanges -p acme name --quiet`);
    const out = asClient(
      "rights",
      `
import amqp from "amqplib";
const code = async (exchange) => {
  const conn = await amqp.connect(${JSON.stringify(urlFor("sales_api", "CHANNEL_HANDOFF_BUS_URL"))});
  conn.on("error", () => {});
  const ch = await conn.createConfirmChannel();
  const closed = new Promise((resolve) => ch.on("error", (err) => resolve(err.code)));
  ch.publish(exchange, "acme.retry.acme.Orders.Handoff.shipApi", Buffer.from("{}"));
  const answer = await Promise.race([closed, ch.waitForConfirms().then(() => "taken", () => closed)]);
  await conn.close().catch(() => {});
  return answer;
};
const names = ${JSON.stringify(exchanges.split("\n").filter((n) => n.includes(".dlx")))};
console.log(JSON.stringify(Object.fromEntries(await Promise.all(names.map(async (n) => [n, await code(n)])))));
`,
    );
    // Its own it may: that is how it retries a delivery.
    expect(JSON.parse(out)).toEqual({ "acme.dlx.salesApi": "taken", "acme.dlx.shipApi": 403 });
  }, 60_000);

  it("refuses credential-less access on every broker", async () => {
    // valkey: unauthenticated PING answers NOAUTH.
    const noauth = sh(`docker exec ${NAME}-valkey sh -c 'valkey-cli ping 2>&1 || true'`);
    expect(noauth).toContain("NOAUTH");
    // rabbitmq: definitions suppressed the default open guest account, and
    // the per-deployable users exist in its place.
    const users = sh(`docker exec ${NAME}-mq rabbitmqctl list_users --quiet`);
    expect(users).not.toContain("guest");
    expect(users).toContain("sales_api");
    expect(users).toContain("ship_api");
    expect(() => sh(`docker exec ${NAME}-mq rabbitmqctl authenticate_user guest guest`)).toThrow();
    // kafka: a SASL-less client is rejected by the SASL listener (the
    // loopback PLAINTEXT listener used by the healthcheck stays open).
    expect(() =>
      sh(
        `docker exec ${NAME}-kafka /opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:19092 --command-config /dev/null`,
      ),
    ).toThrow();
  }, 90_000);
});
