// Gate for D-CONSUMER-INBOX (docs/decisions).
// M-T4.4 slice 3 — RabbitMQ queue semantics, end to end.
//
// Boots the GENERATED producer plus THREE REPLICAS of the generated
// consumer against docker postgres + rabbitmq sidecars and proves the
// `queue`/`work` contract (design §8 row 3 gate):
//   1. exactly-one-of-N — every `Order.place()` emit is captured in the
//      producer's outbox, published by the relay, and consumed by exactly
//      one replica of the competing-consumer fleet (no loss, no dupes);
//   2. DLQ parking — a poisoned (malformed) message published straight to
//      the channel exchange parks in `acme.dlq.shipApi.<address>` instead of being
//      lost or wedging the queue;
//   3. redelivery dedupe — the consumer hosts no durable channel of its own,
//      but it consumes one, so a redelivery of one envelope id (the
//      producer's outbox row id), sequential or to two replicas at once, runs
//      the `Fulfil` starter once (`support/redelivery-witness.ts`).
//
// Opt-in: LOOM_CHANNELS_E2E_RABBIT=1 (npm run test:channels-rabbit).
// Needs docker + npm network access.  LOOM_CHANNELS_PG_URL /
// LOOM_CHANNELS_AMQP_URL point at existing services instead (the DLQ leg
// is docker-only — it drives rabbitmqadmin inside the sidecar container —
// and skips under an AMQP override).

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { databaseOutageWitness } from "./support/database-outage.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";
import { redeliveryWitness, seedInboxForPurge } from "./support/redelivery-witness.js";
import { rollingDeployWitness } from "./support/rolling-deploy.js";

/** Where the node deployables keep their system tables (their own schemas). */
const PRODUCER_TABLES = systemTablesOf({ name: "salesApi", platform: "node" });
const CONSUMER_TABLES = systemTablesOf({ name: "shipApi", platform: "node" });

const ENABLED = process.env.LOOM_CHANNELS_E2E_RABBIT === "1";

// Persistence-adapter variant (M-T6.23 slice 2, widened after an owner review).
// `LOOM_CHANNELS_PERSISTENCE` forces a `persistence:` clause onto both node
// deployables — the `run-dapper.mjs` pattern (same harness, clause forced)
// rather than a duplicated suite.
//
// THIS is the leg that boots the durable path, and it is why the knob belongs
// here as well as on the redis suite.  The channel below is `queue`/`work`, the
// only shipped durable broker combo (SHIPPED_COMBOS.redis is
// `broadcast/ephemeral` only), so on the producer `durableBrokerEvents` is
// non-empty ⇒ `outboxRelay` is TRUE ⇒ the emitted `host/boot.ts` really does wire
//
//   createApp(db, channelPublishTee(t, createOutboxDispatcher(inProcess)))
//   startOutboxRelay(db, (work) => channelPublishTee(t, inProcess(work), { fromRelay: true }))
//
// so the capture → drain → BROKER-publish hop executes.  Two failure modes the
// transport-only redis leg cannot see are covered here: a payload spread into
// the CloudEvents `data` wrongly (the consumer's `Shipment.create` would get a
// junk `orderRef`, caught by the per-order assertions) and a done mark
// that never lands (an infinite re-publish,
// caught by the exact-count assertions plus the explicit outbox check below).
const PERSISTENCE = process.env.LOOM_CHANNELS_PERSISTENCE;
const PLATFORM = PERSISTENCE ? `node { persistence: ${PERSISTENCE} }` : "node";
const LEG = PERSISTENCE ?? "drizzle";
// Container names shift for a variant leg so it can run beside the default
// one locally; ports are allocated, so they never collide.
const NAME_SUFFIX = PERSISTENCE ? `-${PERSISTENCE}` : "";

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
    context Shipping has handlers {
      aggregate Shipment has crud {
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
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: shipping }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  api SalesApi has routes(of: Sales)
  deployable salesApi { platform: ${platformSource(PLATFORM)} contexts: [Orders] serves: SalesApi resources: [ordersState] channels: [lifecycleBus] port: 3000 }
  api FulfilmentApi has routes(of: Fulfilment)
  deployable shipApi  { platform: ${platformSource(PLATFORM)} contexts: [Shipping] serves: FulfilmentApi resources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

const SALES_PORT = await freePort();
const REPLICA_PORTS = await Promise.all([freePort(), freePort(), freePort()]);
const NEXT_PORT = await freePort();
const PG_PORT = await freePort();
const AMQP_PORT = await freePort();
const PG_NAME = `loom-channels-rb-pg${NAME_SUFFIX}`;
const MQ_NAME = `loom-channels-rb-mq${NAME_SUFFIX}`;
const ORDERS = 6;
const ADDRESS = "acme.Orders.Lifecycle";

const sh = (cmd: string, cwd?: string): string =>
  execSync(cmd, { cwd, stdio: ["ignore", "pipe", "pipe"], timeout: 420_000 }).toString();

/** One-row-one-column `psql` against a per-deployable database, whichever way
 *  Postgres was provided: the suite's own docker sidecar locally, or the
 *  `services:` container CI points at with `LOOM_CHANNELS_PG_URL`.  Used to read
 *  the producer's outbox directly — the relay's bookkeeping has no HTTP
 *  surface, and asserting it is the difference between "the event arrived" and
 *  "the event arrived THROUGH the outbox, exactly once". */
function psqlScalar(db: string, sql: string): string {
  const override = process.env.LOOM_CHANNELS_PG_URL;
  const q = sql.replace(/"/g, '\\"');
  const cmd = override
    ? `psql "${override.replace(/\/[^/]*$/, "")}/${db}" -tAc "${q}"`
    : `docker exec ${PG_NAME} psql -U postgres -d ${db} -tAc "${q}"`;
  return sh(cmd).trim();
}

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

describe.skipIf(!ENABLED)(`rabbitmq queue semantics (channels-e2e, M-T4.4 slice 3, ${LEG})`, () => {
  let dir: string;
  const apps: ChildProcess[] = [];
  const dockerNames: string[] = [];
  let pgUrl: (db: string) => string;
  let amqpUrl: string;
  let dlqProbe = false;

  const boot = (app: string, port: number, db: string): void => {
    // Project-local tsx in a detached process group (see channels-e2e.test.ts
    // — the npx wrapper orphans the server; detached lets teardown kill the
    // whole tree).
    const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["host/index.ts"], {
      cwd: join(dir, "out", app),
      detached: true,
      env: {
        ...process.env,
        DATABASE_URL: pgUrl(db),
        CHANNEL_LIFECYCLE_BUS_URL: amqpUrl,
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
    dir = mkdtempSync(join(tmpdir(), `loom-channels-e2e-rb${NAME_SUFFIX}-`));
    writeFileSync(join(dir, "sys.ddd"), asRoot(withPlurals(FIXTURE)));
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);

    const pgOverride = process.env.LOOM_CHANNELS_PG_URL;
    const amqpOverride = process.env.LOOM_CHANNELS_AMQP_URL;
    if (pgOverride) {
      pgUrl = (db) => `${pgOverride.replace(/\/[^/]*$/, "")}/${db}`;
    } else {
      sh(
        `docker run -d --rm --name ${PG_NAME} -e POSTGRES_PASSWORD=postgres -p ${PG_PORT}:5432 postgres:18-alpine`,
      );
      dockerNames.push(PG_NAME);
      pgUrl = (db) => `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`;
      await waitFor(
        async () => {
          sh(
            `docker exec ${PG_NAME} psql -U postgres -c "CREATE DATABASE sales_api;" -c "CREATE DATABASE ship_api;"`,
          );
          return true;
        },
        60_000,
        "postgres accepting CREATE DATABASE",
      );
    }
    if (amqpOverride) {
      amqpUrl = amqpOverride;
    } else {
      // Cookie pre-seed: under sandboxed docker storage drivers the image's
      // .erlang.cookie can surface with unreadable ownership and rabbit
      // crash-loops on eacces — seed it with the right owner before the
      // stock entrypoint runs.  Harmless where the stock boot already works.
      sh(
        `docker run -d --name ${MQ_NAME} -p ${AMQP_PORT}:5672 --entrypoint sh rabbitmq:4-management-alpine ` +
          `-c 'mkdir -p /var/lib/rabbitmq && echo loomcookie > /var/lib/rabbitmq/.erlang.cookie && chown -R rabbitmq:rabbitmq /var/lib/rabbitmq && chmod 600 /var/lib/rabbitmq/.erlang.cookie && exec docker-entrypoint.sh rabbitmq-server'`,
      );
      dockerNames.push(MQ_NAME);
      amqpUrl = `amqp://guest:guest@localhost:${AMQP_PORT}`;
      dlqProbe = true;
      await waitFor(
        async () => {
          sh(`docker exec ${MQ_NAME} rabbitmq-diagnostics -q ping`);
          return true;
        },
        120_000,
        "rabbitmq accepting ping",
      );
    }

    for (const app of ["sales-api", "ship-api"] as const) {
      installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
    }
    boot("sales-api", SALES_PORT, "sales_api");
    // Replica 1 boots first and owns the migration run; 2 and 3 join after —
    // concurrent first-boot DDL races the migrator (drizzle has no advisory
    // lock around it), which is a real-deployment concern, not this gate's.
    boot("ship-api", REPLICA_PORTS[0], "ship_api");
    await waitFor(ready(SALES_PORT), 60_000, "salesApi /ready");
    await waitFor(ready(REPLICA_PORTS[0]), 60_000, "shipApi replica 1 /ready");
    // The next replica's boot purges the consumer inbox (redelivery witness).
    seedInboxForPurge(PG_NAME, CONSUMER_TABLES.ref("inbox"));
    boot("ship-api", REPLICA_PORTS[1], "ship_api");
    boot("ship-api", REPLICA_PORTS[2], "ship_api");
    await waitFor(ready(REPLICA_PORTS[1]), 60_000, "shipApi replica 2 /ready");
    await waitFor(ready(REPLICA_PORTS[2]), 60_000, "shipApi replica 3 /ready");
  }, 600_000);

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

  it("delivers each event to exactly one replica of the competing-consumer fleet", async () => {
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
      const placeRes = await fetch(`http://localhost:${SALES_PORT}/api/orders/${id}/place`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(placeRes.ok).toBe(true);
    }

    // No loss: all ORDERS events land (outbox → relay → broker → a replica).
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
    // No dupes: exactly one shipment per order (the replicas COMPETE on one
    // durable queue — a broadcast regression would give up to 3× here).
    const body = (await (
      await fetch(`http://localhost:${REPLICA_PORTS[0]}/api/shipments?pageSize=50`)
    ).json()) as { total: number; items: { orderRef: string }[] };
    expect(body.total).toBe(ORDERS);
    expect(new Set(body.items.map((s) => s.orderRef)).size).toBe(ORDERS);
    for (const id of ids) {
      expect(body.items.some((s) => s.orderRef === id)).toBe(true);
    }
    // Work was actually SHARED: total consumed across replica logs == ORDERS.
    const consumedPerReplica = REPLICA_PORTS.map((p) => {
      const log = readFileSync(join(dir, `ship-api-${p}.log`), "utf8");
      return (log.match(/channel_consumed/g) ?? []).length;
    });
    expect(consumedPerReplica.reduce((a, b) => a + b, 0)).toBe(ORDERS);

    // ── the outbox itself: capture → drain → mark, once each ────────────────
    // The assertions above prove the event ARRIVED; these prove it arrived
    // THROUGH the outbox and that the relay's bookkeeping landed.  Without the
    // mark the relay re-selects the same row every tick and re-publishes
    // forever — which is invisible in a "did it arrive" assertion and is exactly
    // the failure mode an owner review named for the mikroorm port (the
    // `nativeUpdate` running on a fresh fork).
    expect(psqlScalar("sales_api", `select count(*) from ${PRODUCER_TABLES.ref("outbox")}`)).toBe(
      String(ORDERS),
    );
    expect(
      psqlScalar(
        "sales_api",
        `select count(*) from ${PRODUCER_TABLES.ref("outbox")} where dispatched_at is null`,
      ),
    ).toBe("0");
    // No retry storm either: a drained row that threw would carry attempts > 0.
    expect(
      psqlScalar(
        "sales_api",
        `select coalesce(max(attempts), 0) from ${PRODUCER_TABLES.ref("outbox")}`,
      ),
    ).toBe("0");
    // And the relay is still running — give it several more ticks (500ms each)
    // and the counts must not move.  A re-publish would raise both the consumed
    // total and the shipment count.
    await new Promise((r) => setTimeout(r, 2_500));
    expect(psqlScalar("sales_api", `select count(*) from ${PRODUCER_TABLES.ref("outbox")}`)).toBe(
      String(ORDERS),
    );
    const after = (await (
      await fetch(`http://localhost:${REPLICA_PORTS[0]}/api/shipments?pageSize=50`)
    ).json()) as { total: number };
    expect(after.total).toBe(ORDERS);
    const consumedAfter = REPLICA_PORTS.map((p) => {
      const log = readFileSync(join(dir, `ship-api-${p}.log`), "utf8");
      return (log.match(/channel_consumed/g) ?? []).length;
    }).reduce((a, b) => a + b, 0);
    expect(consumedAfter).toBe(ORDERS);
  }, 150_000);

  databaseOutageWitness({
    producer: `http://localhost:${SALES_PORT}`,
    consumer: `http://localhost:${REPLICA_PORTS[0]}`,
    postgres: PG_NAME,
    logs: () =>
      REPLICA_PORTS.map((p) => readFileSync(join(dir, `ship-api-${p}.log`), "utf8")).join(""),
  });

  redeliveryWitness({
    inbox: CONSUMER_TABLES.ref("inbox"),
    outbox: CONSUMER_TABLES.ref("outbox"),
    container: () => (dlqProbe ? MQ_NAME : undefined),
    address: ADDRESS,
    consumer: () => `http://localhost:${REPLICA_PORTS[0]}`,
    postgres: () => PG_NAME,
  });

  it("parks a poisoned message in the DLQ instead of losing it", async () => {
    if (!dlqProbe) return; // AMQP override: no container to drive rabbitmqadmin in
    const dlq = `acme.dlq.shipApi.${ADDRESS}`;
    const parked = (): number => {
      const queues = sh(`docker exec ${MQ_NAME} rabbitmqctl -q list_queues name messages`);
      const row = queues.split("\n").find((line) => line.trim().split(/\s+/)[0] === dlq);
      return Number(row?.trim().split(/\s+/)[1] ?? 0);
    };
    const before = parked();
    // JSON that is no envelope is as malformed as text that is no JSON.
    const poisoned = ["null", "7", "[]", "not-json{{"];
    for (const payload of poisoned)
      sh(
        `docker exec ${MQ_NAME} rabbitmqadmin publish message --exchange ${ADDRESS} --payload '${payload}'`,
      );
    await waitFor(
      async () => parked() === before + poisoned.length,
      20_000,
      "poisoned messages parked in the DLQ",
    );
    // The parking was announced on the consumer side.  Polled: the replica's
    // piped stdout can flush a beat after the broker shows the parked message.
    await waitFor(
      async () =>
        REPLICA_PORTS.some((p) =>
          readFileSync(join(dir, `ship-api-${p}.log`), "utf8").includes("channel_dead_lettered"),
        ),
      10_000,
      "channel_dead_lettered announced by a replica",
    );
  }, 60_000);

  rollingDeployWitness({
    broker: "rabbitmq",
    container: () => (dlqProbe ? MQ_NAME : undefined),
    address: ADDRESS,
    fixture: FIXTURE,
    source: (fixture) => asRoot(withPlurals(fixture)),
    dir: () => dir,
    boot: async (app) => {
      boot(app, NEXT_PORT, "ship_api");
      await waitFor(ready(NEXT_PORT), 120_000, "the new version of shipApi /ready");
    },
    consumer: () => `http://localhost:${REPLICA_PORTS[0]}`,
    postgres: () => PG_NAME,
    outbox: CONSUMER_TABLES.ref("outbox"),
  });
});
