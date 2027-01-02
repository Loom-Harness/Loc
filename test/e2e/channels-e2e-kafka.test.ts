// Gate for D-CONSUMER-INBOX (docs/decisions).
// M-T4.4 slice 4 — Kafka log semantics on the Hono backend, end to end.
//
// Boots the GENERATED Hono producer plus TWO REPLICAS of the generated Hono
// consumer against docker postgres + apache/kafka (KRaft) sidecars and
// proves the log contract:
//   1. exactly-one-of-N within the deployable's group — every emit lands in
//      `_outbox` via the tee, is published by the relay (design §5,
//      envelope id = row id) onto the topic, and is consumed by exactly one
//      replica of the group;
//   2. ORDERING-PER-KEY — the channel declares `key: order`, so both of an
//      order's events (`OrderPlaced` then `OrderShipped`) carry the same
//      `partitionkey`, land in the same partition, are consumed by the SAME
//      replica, in emit order;
//   3. DLQ parking — a poisoned (malformed) record published straight to the
//      topic parks on `<address>.dlq` (v1 log + park) and the partition
//      keeps moving.
//   4. LATE JOIN on a work queue (ruling D3, eval item 13) — a second system
//      whose channel is `delivery: queue` / `retention: work` publishes
//      BEFORE the consuming deployable has ever booted; the consumer's NEW
//      group must start at the earliest offset and still deliver every
//      event (a `latest` start silently dropped them all).
//   5. redelivery dedupe — one envelope id delivered twice, sequentially, to
//      both replicas at once, or again after a failed application, runs the
//      `Fulfil` and `Track` starters once (`support/redelivery-witness.ts`).
//
// Opt-in: LOOM_CHANNELS_E2E_KAFKA=1 (npm run test:channels-kafka).  Needs
// docker + npm network access.  LOOM_CHANNELS_PG_URL /
// LOOM_CHANNELS_KAFKA_URL point at existing services (the DLQ leg is
// docker-only and skips under a kafka override).

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";
import { databaseOutageWitness } from "./support/database-outage.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";
import { redeliveryWitness, seedInboxForPurge } from "./support/redelivery-witness.js";
import { rollingDeployWitness } from "./support/rolling-deploy.js";

/** Where the consuming node deployable keeps its system tables (its own schema). */
const CONSUMER_TABLES = systemTablesOf({ name: "shipApi", platform: "node" });

const ENABLED = process.env.LOOM_CHANNELS_E2E_KAFKA === "1";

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
      }
      published event OrderPlaced { order: Order id, at: datetime }
      published event OrderShipped { order: Order id, at: datetime }
      channel Lifecycle {
        carries: [OrderPlaced, OrderShipped]
        delivery: broadcast
        retention: log
        key: order
      }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud {
        orderRef: Orders.Order id unchecked
        status: string
      }
      event Tracked { order: Orders.Order id }
      workflow Track persistedAs: eventLog {
        orderId: Orders.Order id
        seen: int = 0
        create(p: Orders.OrderPlaced) by p.order {
          emit Tracked { order: p.order }
        }
        apply(t: Tracked) { seen := seen + 1 }
      }
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          precondition p.at < now() + days(1)
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
    }
  }
  storage primary { type: postgres }
  // Two services, two databases: each deployable binds a storage of its own.
  storage shipping { type: postgres }
  storage bus { type: kafka }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: shipping }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  api SalesApi has routes(of: Sales)
  deployable salesApi { platform: node contexts: [Orders] serves: SalesApi resources: [ordersState] channels: [lifecycleBus] port: 3000 }
  api FulfilmentApi has routes(of: Fulfilment)
  deployable shipApi  { platform: node contexts: [Shipping] serves: FulfilmentApi resources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

const SALES_PORT = await freePort();
const REPLICA_PORTS = await Promise.all([freePort(), freePort()]);
const NEXT_PORT = await freePort();
const PG_PORT = await freePort();
const KAFKA_PORT = await freePort();
const ORDERS = 6;
const ADDRESS = "acme.Orders.Lifecycle";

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

/** channel_consumed entries (type + partition key) in log order. */
function consumedEntries(log: string): { type: string; key: string }[] {
  const out: { type: string; key: string }[] = [];
  for (const line of log.split("\n")) {
    if (!line.includes('"channel_consumed"')) continue;
    const type = /"type":"([^"]+)"/.exec(line)?.[1];
    const key = /"key":"([^"]+)"/.exec(line)?.[1];
    if (type && key) out.push({ type, key });
  }
  return out;
}

describe.skipIf(!ENABLED)("kafka log semantics (M-T4.4 slice 4)", () => {
  let dir: string;
  const apps: ChildProcess[] = [];
  const dockerNames: string[] = [];
  let pgUrl: (db: string) => string;
  let kafkaUrl: string;
  let dlqProbe = false;

  const boot = (app: string, port: number, db: string): void => {
    // Detached process group so teardown can kill the whole tree.
    const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["host/index.ts"], {
      cwd: join(dir, "out", app),
      detached: true,
      env: {
        ...process.env,
        DATABASE_URL: pgUrl(db),
        CHANNEL_LIFECYCLE_BUS_URL: kafkaUrl,
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const log = join(dir, `${app}-${port}.log`);
    const sink = (d: Buffer): void => appendFileSync(log, d);
    child.stdout?.on("data", sink);
    child.stderr?.on("data", sink);
    apps.push(child);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "loom-channels-e2e-kf-"));
    writeFileSync(join(dir, "sys.ddd"), asRoot(withPlurals(FIXTURE)));
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);

    const pgOverride = process.env.LOOM_CHANNELS_PG_URL;
    const kafkaOverride = process.env.LOOM_CHANNELS_KAFKA_URL;
    if (pgOverride) {
      pgUrl = (db) => `${pgOverride.replace(/\/[^/]*$/, "")}/${db}`;
    } else {
      sh(
        `docker run -d --rm --name loom-channels-kf-pg -e POSTGRES_PASSWORD=postgres -p ${PG_PORT}:5432 postgres:18-alpine`,
      );
      dockerNames.push("loom-channels-kf-pg");
      pgUrl = (db) => `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`;
      // The postgres entrypoint restarts after initdb — make CREATE DATABASE
      // itself the retried probe (see channels-e2e.test.ts).
      await waitFor(
        async () => {
          sh(
            `docker exec loom-channels-kf-pg psql -U postgres -c "CREATE DATABASE sales_api;" -c "CREATE DATABASE ship_api;"`,
          );
          return true;
        },
        60_000,
        "postgres accepting CREATE DATABASE",
      );
    }
    if (kafkaOverride) {
      kafkaUrl = kafkaOverride;
    } else {
      // Single-node KRaft apache/kafka (Apache 2.0 — §6a licensing, never
      // bitnami).  Dual data listeners: PLAINTEXT (advertised
      // localhost:9092) keeps the in-container console tools working for
      // the DLQ probe, HOST (advertised at the published host port) serves
      // the native apps — a single advertised listener can't do both.
      sh(
        `docker run -d --name loom-channels-kf-kafka -p ${KAFKA_PORT}:19092 ` +
          `-e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller ` +
          `-e KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093,HOST://:19092 ` +
          `-e KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://localhost:9092,HOST://localhost:${KAFKA_PORT} ` +
          `-e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER ` +
          `-e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 ` +
          `-e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,HOST:PLAINTEXT ` +
          `-e KAFKA_INTER_BROKER_LISTENER_NAME=PLAINTEXT ` +
          `-e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 ` +
          `-e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 ` +
          `-e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 ` +
          `-e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 ` +
          `-e KAFKA_NUM_PARTITIONS=3 ` +
          `apache/kafka:4.1.0`,
      );
      dockerNames.push("loom-channels-kf-kafka");
      kafkaUrl = `localhost:${KAFKA_PORT}`;
      dlqProbe = true;
      await waitFor(
        async () => {
          sh(
            `docker exec loom-channels-kf-kafka /opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092`,
          );
          return true;
        },
        120_000,
        "kafka accepting api-versions",
      );
    }

    for (const app of ["sales-api", "ship-api"] as const) {
      installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
    }
    boot("sales-api", SALES_PORT, "sales_api");
    // Replica 1 boots first and owns the migration run; replica 2 joins after.
    boot("ship-api", REPLICA_PORTS[0], "ship_api");
    await waitFor(ready(SALES_PORT), 120_000, "salesApi /ready");
    await waitFor(ready(REPLICA_PORTS[0]), 120_000, "shipApi replica 1 /ready");
    // The next replica's boot purges the consumer inbox (redelivery witness).
    seedInboxForPurge("loom-channels-kf-pg", CONSUMER_TABLES.ref("inbox"));
    boot("ship-api", REPLICA_PORTS[1], "ship_api");
    await waitFor(ready(REPLICA_PORTS[1]), 120_000, "shipApi replica 2 /ready");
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

  it("delivers relay-published events exactly once per group, ordered per key", async () => {
    const ids: string[] = [];
    for (let i = 0; i < ORDERS; i++) {
      const createRes = await fetch(`http://localhost:${SALES_PORT}/api/orders`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ customerId: `c${i}`, status: "Draft" }),
      });
      if (createRes.status !== 201) {
        const tail = readFileSync(join(dir, `sales-api-${SALES_PORT}.log`), "utf8")
          .split("\n")
          .slice(-12)
          .join("\n");
        throw new Error(
          `create -> ${createRes.status}: ${await createRes.text()}\n--- sales log tail ---\n${tail}`,
        );
      }
      const { id } = (await createRes.json()) as { id: string };
      ids.push(id);
      for (const op of ["place", "ship_it"]) {
        const res = await fetch(`http://localhost:${SALES_PORT}/api/orders/${id}/${op}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        expect(res.ok, `${op} ${id}`).toBe(true);
      }
    }

    // No loss: every OrderPlaced spawned a Fulfil shipment.
    await waitFor(
      async () => {
        const res = await fetch(`http://localhost:${REPLICA_PORTS[0]}/api/shipments?pageSize=50`);
        if (!res.ok) return false;
        const body = (await res.json()) as { total: number };
        return body.total >= ORDERS;
      },
      30_000,
      `all ${ORDERS} shipments created across the fleet`,
    );
    const body = (await (
      await fetch(`http://localhost:${REPLICA_PORTS[0]}/api/shipments?pageSize=50`)
    ).json()) as { total: number; items: { orderRef: string }[] };
    // No dupes: the replicas COMPETE within their group — a broadcast-to-
    // every-replica regression would double up here.
    expect(body.total).toBe(ORDERS);
    expect(new Set(body.items.map((s) => s.orderRef)).size).toBe(ORDERS);

    // All 2×ORDERS events consumed exactly once across the group…
    await waitFor(
      async () =>
        REPLICA_PORTS.flatMap((p) =>
          consumedEntries(readFileSync(join(dir, `ship-api-${p}.log`), "utf8")),
        ).length >=
        ORDERS * 2,
      20_000,
      "all events consumed across the fleet",
    );
    const perReplica = REPLICA_PORTS.map((p) =>
      consumedEntries(readFileSync(join(dir, `ship-api-${p}.log`), "utf8")),
    );
    expect(perReplica.flat().length).toBe(ORDERS * 2);
    // …and ORDERED PER KEY: both of an order's events carry its id as the
    // partition key, so they land on the SAME replica with OrderPlaced
    // strictly before OrderShipped.
    for (const id of ids) {
      const owners = perReplica.filter((entries) => entries.some((e) => e.key === id));
      expect(owners.length, `order ${id} consumed by exactly one replica`).toBe(1);
      const seq = (owners[0] ?? []).filter((e) => e.key === id).map((e) => e.type);
      expect(seq, `order ${id} per-key order`).toEqual([
        "Orders.OrderPlaced",
        "Orders.OrderShipped",
      ]);
    }
    // The producer relay announced every publish (design §5: all durable).
    const salesLog = readFileSync(join(dir, `sales-api-${SALES_PORT}.log`), "utf8");
    expect((salesLog.match(/channel_published/g) ?? []).length).toBe(ORDERS * 2);
  }, 120_000);

  databaseOutageWitness({
    producer: `http://localhost:${SALES_PORT}`,
    consumer: `http://localhost:${REPLICA_PORTS[0]}`,
    postgres: "loom-channels-kf-pg",
    logs: () =>
      REPLICA_PORTS.map((p) => readFileSync(join(dir, `ship-api-${p}.log`), "utf8")).join(""),
  });

  redeliveryWitness({
    inbox: CONSUMER_TABLES.ref("inbox"),
    outbox: CONSUMER_TABLES.ref("outbox"),
    broker: "kafka",
    container: () => (dlqProbe ? "loom-channels-kf-kafka" : undefined),
    address: ADDRESS,
    consumer: () => `http://localhost:${REPLICA_PORTS[0]}`,
    postgres: () => "loom-channels-kf-pg",
  });

  it("parks a poisoned record on <address>.dlq instead of stalling the partition", async () => {
    if (!dlqProbe) return; // kafka override: no container to drive the console tools in
    sh(
      `docker exec loom-channels-kf-kafka sh -c 'printf "%s\\n" "not-json{{" null 7 "[]" true | /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server localhost:9092 --topic ${ADDRESS}'`,
    );
    // Three consumer groups read the topic, and each parks its own copy: the listeners of
    // shipApi, and salesApi's own group and its browsers', since the channel is a broadcast.
    const POISONED = ["not-json{{", "null", "7", "[]", "true"].flatMap((v) => [v, v, v]).sort();
    let parked: string[] = [];
    await waitFor(
      async () => {
        const out = sh(
          `docker exec loom-channels-kf-kafka sh -c '/opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic ${ADDRESS}.dlq --from-beginning --timeout-ms 5000 2>/dev/null || true'`,
        );
        // No more: a record that blocks its partition is parked over and over.
        parked = out.split("\n").filter(Boolean).sort();
        return parked.length >= POISONED.length;
      },
      // 90s, not 30s: each poll shells a console-consumer JVM into the
      // container with --timeout-ms 5000, so a 30s budget bought only ~3
      // attempts and flaked under a contended runner (run 42 took node +
      // java red here; a plain re-run took both green).  This cannot mask a
      // broken park: a working park lands in well under a second — verified
      // against a real broker — so the extra budget only forgives a slow
      // PROBE, never a consumer that is failing to park.
      90_000,
      "poisoned record parked on the dlq topic",
    );
    expect(parked).toEqual(POISONED);
    // The parking was announced on the consumer side.  Polled: piped stdout
    // can flush a beat after the broker shows the parked record.
    await waitFor(
      async () =>
        REPLICA_PORTS.some((p) =>
          readFileSync(join(dir, `ship-api-${p}.log`), "utf8").includes("channel_dead_lettered"),
        ),
      10_000,
      "channel_dead_lettered announced by a replica",
    );
  }, 90_000);

  rollingDeployWitness({
    broker: "kafka",
    container: () => (dlqProbe ? "loom-channels-kf-kafka" : undefined),
    address: ADDRESS,
    fixture: FIXTURE,
    source: (fixture) => asRoot(withPlurals(fixture)),
    dir: () => dir,
    boot: async (app) => {
      boot(app, NEXT_PORT, "ship_api");
      await waitFor(ready(NEXT_PORT), 120_000, "the new version of shipApi /ready");
    },
    consumer: () => `http://localhost:${REPLICA_PORTS[0]}`,
    postgres: () => "loom-channels-kf-pg",
    outbox: CONSUMER_TABLES.ref("outbox"),
  });
});

// Ruling D3 (eval item 13): a NEW consumer group on a kafka WORK QUEUE starts
// at the earliest offset.  The producer publishes while the consumer has never
// booted (its group does not exist yet); the consumer then boots and must
// still receive every event.  On a `latest` start the backlog is skipped and
// no shipment is ever created.  A distinct channel name (address) keeps this
// group isolated from the log scenario above, even on a shared broker.
const LATE_FIXTURE = FIXTURE.replace("channel Lifecycle {", "channel Backlog {")
  .replace("delivery: broadcast", "delivery: queue")
  .replace("retention: log", "retention: work")
  .replace(
    "channelSource lifecycleBus { for: Lifecycle, use: bus }",
    "channelSource backlogBus { for: Backlog, use: bus }",
  )
  .replaceAll("channels: [lifecycleBus]", "channels: [backlogBus]");
const LATE_SALES_PORT = await freePort();
const LATE_SHIP_PORT = await freePort();
const LATE_PG_PORT = await freePort();
const LATE_KAFKA_PORT = await freePort();
const LATE_ORDERS = 4;

describe.skipIf(!ENABLED)("kafka work queue: a late-joining group starts at earliest (D3)", () => {
  let dir: string;
  const apps: ChildProcess[] = [];
  const dockerNames: string[] = [];
  let pgUrl: (db: string) => string;
  let kafkaUrl: string;

  const boot = (app: string, port: number, db: string): void => {
    const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["host/index.ts"], {
      cwd: join(dir, "out", app),
      detached: true,
      env: {
        ...process.env,
        DATABASE_URL: pgUrl(db),
        CHANNEL_BACKLOG_BUS_URL: kafkaUrl,
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const log = join(dir, `${app}-${port}.log`);
    // Output still buffered when afterAll removes `dir` must not crash the
    // run (an unhandled ENOENT fails vitest even with every test green).
    const sink = (d: Buffer): void => {
      try {
        appendFileSync(log, d);
      } catch {
        /* dir already removed during teardown */
      }
    };
    child.stdout?.on("data", sink);
    child.stderr?.on("data", sink);
    apps.push(child);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "loom-channels-e2e-kf-late-"));
    writeFileSync(join(dir, "sys.ddd"), asRoot(withPlurals(LATE_FIXTURE)));
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);
    const pgOverride = process.env.LOOM_CHANNELS_PG_URL;
    const kafkaOverride = process.env.LOOM_CHANNELS_KAFKA_URL;
    if (pgOverride) {
      pgUrl = (db) => `${pgOverride.replace(/\/[^/]*$/, "")}/${db}`;
    } else {
      sh(
        `docker run -d --rm --name loom-channels-kf-late-pg -e POSTGRES_PASSWORD=postgres -p ${LATE_PG_PORT}:5432 postgres:18-alpine`,
      );
      dockerNames.push("loom-channels-kf-late-pg");
      pgUrl = (db) => `postgres://postgres:postgres@localhost:${LATE_PG_PORT}/${db}`;
      await waitFor(
        async () => {
          sh(
            `docker exec loom-channels-kf-late-pg psql -U postgres -c "CREATE DATABASE sales_api;" -c "CREATE DATABASE ship_api;"`,
          );
          return true;
        },
        60_000,
        "postgres accepting CREATE DATABASE",
      );
    }
    if (kafkaOverride) {
      kafkaUrl = kafkaOverride;
    } else {
      sh(
        `docker run -d --name loom-channels-kf-late-kafka -p ${LATE_KAFKA_PORT}:19092 ` +
          `-e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller ` +
          `-e KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093,HOST://:19092 ` +
          `-e KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://localhost:9092,HOST://localhost:${LATE_KAFKA_PORT} ` +
          `-e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER ` +
          `-e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 ` +
          `-e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,HOST:PLAINTEXT ` +
          `-e KAFKA_INTER_BROKER_LISTENER_NAME=PLAINTEXT ` +
          `-e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 ` +
          `-e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 ` +
          `-e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 ` +
          `-e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 ` +
          `-e KAFKA_NUM_PARTITIONS=3 ` +
          `apache/kafka:4.1.0`,
      );
      dockerNames.push("loom-channels-kf-late-kafka");
      kafkaUrl = `localhost:${LATE_KAFKA_PORT}`;
      await waitFor(
        async () => {
          sh(
            `docker exec loom-channels-kf-late-kafka /opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092`,
          );
          return true;
        },
        120_000,
        "kafka accepting api-versions",
      );
    }
    for (const app of ["sales-api", "ship-api"] as const) {
      installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
    }
    // ONLY the producer boots here — the consumer's group must not exist
    // until after the events are on the topic.
    boot("sales-api", LATE_SALES_PORT, "sales_api");
    await waitFor(ready(LATE_SALES_PORT), 120_000, "salesApi /ready");
  }, 900_000);

  afterAll(async () => {
    for (const app of apps) {
      if (app.pid === undefined) continue;
      try {
        process.kill(-app.pid, "SIGKILL");
      } catch {
        app.kill("SIGKILL");
      }
    }
    for (const name of dockerNames) {
      try {
        sh(`docker rm -f ${name}`);
      } catch {
        /* already gone */
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it("delivers events published before the consumer's group first joined", async () => {
    const lateIds: string[] = [];
    for (let i = 0; i < LATE_ORDERS; i++) {
      const createRes = await fetch(`http://localhost:${LATE_SALES_PORT}/api/orders`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ customerId: `late${i}`, status: "Draft" }),
      });
      expect(createRes.status).toBe(201);
      const { id } = (await createRes.json()) as { id: string };
      lateIds.push(id);
      const res = await fetch(`http://localhost:${LATE_SALES_PORT}/api/orders/${id}/place`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(res.ok, `place ${id}`).toBe(true);
    }
    // Every event is on the topic (the relay announced each publish) BEFORE
    // the consumer exists.
    await waitFor(
      async () =>
        (
          readFileSync(join(dir, `sales-api-${LATE_SALES_PORT}.log`), "utf8").match(
            /channel_published/g,
          ) ?? []
        ).length >= LATE_ORDERS,
      30_000,
      "every OrderPlaced published by the relay",
    );
    // Now the consumer boots for the first time — a brand-new group.
    boot("ship-api", LATE_SHIP_PORT, "ship_api");
    await waitFor(ready(LATE_SHIP_PORT), 120_000, "shipApi /ready");
    // Count ONLY this scenario's shipments: under LOOM_CHANNELS_PG_URL (CI)
    // both describes share the `ship-api` database, so the log scenario's
    // shipments are already in the table.
    const lateShipments = async (): Promise<string[]> => {
      const res = await fetch(`http://localhost:${LATE_SHIP_PORT}/api/shipments?pageSize=100`);
      if (!res.ok) return [];
      const body = (await res.json()) as { items: { orderRef: string }[] };
      return body.items.map((s) => s.orderRef).filter((ref) => lateIds.includes(ref));
    };
    await waitFor(
      async () => (await lateShipments()).length >= LATE_ORDERS,
      30_000,
      `all ${LATE_ORDERS} backlog shipments created by the late-joining group`,
    );
    const refs = await lateShipments();
    expect(refs.length).toBe(LATE_ORDERS);
    expect(new Set(refs)).toEqual(new Set(lateIds));
  }, 240_000);
});
