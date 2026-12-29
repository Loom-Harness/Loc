// M-T4.4 slice 2 — cross-deployable broker delivery, end to end.
//
// Boots the GENERATED two-deployable system (producer salesApi + consumer
// shipApi, each with its OWN database) against real docker sidecars
// (postgres + valkey), fires the choreography over HTTP, and asserts the
// event crossed processes: an `Order.place()` emit on salesApi publishes a
// CloudEvents envelope to the broker; shipApi's consumer loop receives it,
// spawns the correlated `Fulfil` instance, and persists the Shipment — in a
// database the producer never touches.  This is the runtime agreement the
// per-PR generator pins (channels-transport.test.ts) can't prove.
//
// Opt-in: LOOM_CHANNELS_E2E=1 (npm run test:channels).  Needs docker (the
// suite provisions throwaway postgres + valkey containers on random free
// ports) and network access for the generated projects' npm install.
// LOOM_CHANNELS_PG_URL / LOOM_CHANNELS_REDIS_URL skip the sidecars and
// point at existing services (CI or a local stack).

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { databaseOutageWitness } from "./support/database-outage.js";
import { listedRows } from "./support/listed-rows.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";

const ENABLED = process.env.LOOM_CHANNELS_E2E === "1";

// Persistence-adapter variant (M-T6.23 slice 2).  `LOOM_CHANNELS_PERSISTENCE`
// forces a `persistence:` clause onto both node deployables, so the SAME
// cross-process choreography runs on the second node persistence adapter — the
// pattern `run-dapper.mjs` uses (run-dotnet with the clause forced) rather than
// a duplicated harness.
//
// SCOPE, precisely (an owner review caught this claim being wider than the
// boot): this fixture's `channel Lifecycle { carries: OrderPlaced  retention: ephemeral }` defaults to
// `broadcast`/`ephemeral`, so NO event here is durable — `outboxRelay` is false
// on both deployables and the emitted `host/boot.ts` contains no
// `createOutboxDispatcher` / `startOutboxRelay` at all.  What this leg proves is
// the TRANSPORT half on the mikro adapter: the driver, the producer publish tee
// composed over the mikro in-process dispatcher, the consumer loop, and a real
// cross-process + cross-database delivery.  It does NOT exercise the outbox
// relay or the relay→broker hop.
//
// The durable half lives in the RABBIT leg (`channels-e2e-rabbit.test.ts`,
// `queue`/`work` — the only shipped durable broker combo, since
// SHIPPED_COMBOS.redis is `broadcast/ephemeral` only), which carries the same
// `LOOM_CHANNELS_PERSISTENCE` knob and asserts the drain.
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
      // A timer tick, fired on salesApi and consumed only on shipApi: it must
      // ride the broker like any carried event, not the in-process dispatcher.
      published event Beat { at: datetime }
      channel Lifecycle { carries: [OrderPlaced, Beat], retention: ephemeral }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment has crud {
        orderRef: Orders.Order id unchecked
        status: string
      }
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
      aggregate Pulse has crud { at: datetime }
      workflow OnBeat {
        on(b: Orders.Beat) {
          send CreatePulse { at: b.at }
        }
      }
    }
  }
  storage primary { type: postgres }
  // Two services, two databases: each deployable binds a storage of its own.
  storage shipping { type: postgres }
  storage bus { type: redis }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: shipping }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  timerSource beat { for: Beat, every: 2s }
  api SalesApi has routes(of: Sales)
  deployable salesApi { platform: ${platformSource(PLATFORM)} contexts: [Orders] serves: SalesApi dataSources: [ordersState] channels: [lifecycleBus] port: 3000 }
  api FulfilmentApi has routes(of: Fulfilment)
  deployable shipApi  { platform: ${platformSource(PLATFORM)} contexts: [Shipping] serves: FulfilmentApi dataSources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

const SALES_PORT = await freePort();
const SHIP_PORT = await freePort();
const PG_PORT = await freePort();
const REDIS_PORT = await freePort();
const PG_NAME = `loom-channels-pg${NAME_SUFFIX}`;
const VALKEY_NAME = `loom-channels-valkey${NAME_SUFFIX}`;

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

describe.skipIf(!ENABLED)(`cross-deployable broker delivery (channels-e2e, ${LEG})`, () => {
  let dir: string;
  const apps: ChildProcess[] = [];
  const dockerNames: string[] = [];
  let pgUrl: (db: string) => string;
  let redisUrl: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), `loom-channels-e2e${NAME_SUFFIX}-`));
    writeFileSync(join(dir, "sys.ddd"), asRoot(withPlurals(FIXTURE)));
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);

    // Sidecars: env-provided services, else throwaway docker containers.
    const pgOverride = process.env.LOOM_CHANNELS_PG_URL;
    const redisOverride = process.env.LOOM_CHANNELS_REDIS_URL;
    if (pgOverride) {
      pgUrl = (db) => `${pgOverride.replace(/\/[^/]*$/, "")}/${db}`;
    } else {
      sh(
        `docker run -d --rm --name ${PG_NAME} -e POSTGRES_PASSWORD=postgres -p ${PG_PORT}:5432 postgres:18-alpine`,
      );
      dockerNames.push(PG_NAME);
      pgUrl = (db) => `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`;
      // The postgres entrypoint restarts the server after initdb, so a bare
      // pg_isready can pass in the init window — make the CREATE DATABASE
      // itself the retried probe.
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
    if (redisOverride) {
      redisUrl = redisOverride;
    } else {
      sh(`docker run -d --rm --name ${VALKEY_NAME} -p ${REDIS_PORT}:6379 valkey/valkey:8-alpine`);
      dockerNames.push(VALKEY_NAME);
      redisUrl = `redis://localhost:${REDIS_PORT}`;
    }

    for (const app of ["sales_api", "ship_api"] as const) {
      installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
    }
    const boot = (app: string, port: number, db: string): void => {
      // The project-local tsx binary, NOT `npx tsx`: the npx wrapper spawns
      // the server as a grandchild that outlives a kill of the wrapper — the
      // orphan then squats the port and poisons the next run.  `detached`
      // puts the server in its own process group so teardown can kill the
      // whole tree.
      const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["host/index.ts"], {
        cwd: join(dir, "out", app),
        detached: true,
        env: {
          ...process.env,
          DATABASE_URL: pgUrl(db),
          CHANNEL_LIFECYCLE_BUS_URL: redisUrl,
          PORT: String(port),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      // Persist app output — the only debugging seam when a boot or request
      // fails inside the harness (assertions attach the log tail).
      const log = join(dir, `${app}.log`);
      const sink = (d: Buffer): void => appendFileSync(log, d);
      child.stdout?.on("data", sink);
      child.stderr?.on("data", sink);
      apps.push(child);
    };
    boot("sales_api", SALES_PORT, "sales_api");
    boot("ship_api", SHIP_PORT, "ship_api");
    await waitFor(ready(SALES_PORT), 60_000, "salesApi /ready");
    await waitFor(ready(SHIP_PORT), 60_000, "shipApi /ready");
  }, 600_000);

  const killGroup = (app: ChildProcess, signal: NodeJS.Signals): void => {
    if (app.pid === undefined) return;
    try {
      process.kill(-app.pid, signal); // negative pid = the detached group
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

  it("delivers an event across deployables and databases via the broker", async () => {
    // Producer: create a Draft order, then place() it — the operation's emit
    // drains through the repository save into the publish tee.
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
        `create -> ${createRes.status}: ${await createRes.text()}\n--- sales_api log tail ---\n${tail}`,
      );
    }
    const { id } = (await createRes.json()) as { id: string };
    const placeRes = await fetch(`http://localhost:${SALES_PORT}/api/orders/${id}/place`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(placeRes.ok).toBe(true);

    // Consumer: the event-triggered create spawns the correlated Fulfil
    // instance and persists the Shipment — poll until the envelope lands.
    await waitFor(
      async () => {
        const res = await fetch(`http://localhost:${SHIP_PORT}/api/shipments`);
        if (!res.ok) return false;
        const body = (await res.json()) as { items: { orderRef: string; status: string }[] };
        return body.items.some((s) => s.orderRef === id && s.status === "Pending");
      },
      20_000,
      "shipment created on shipApi",
    );
    // The correlated instance row lands in the same consumer drain but after
    // the shipment insert — poll it too rather than racing a single fetch.
    await waitFor(
      async () => {
        const res = await fetch(`http://localhost:${SHIP_PORT}/api/workflows/fulfil/instances`);
        if (!res.ok) return false;
        const instances = listedRows<{ orderId: string }>(await res.json());
        return instances.some((i) => i.orderId === id);
      },
      10_000,
      "correlated Fulfil instance on shipApi",
    );
  }, 120_000);

  databaseOutageWitness({
    producer: `http://localhost:${SALES_PORT}`,
    consumer: `http://localhost:${SHIP_PORT}`,
    postgres: PG_NAME,
    logs: () => readFileSync(join(dir, "ship_api.log"), "utf8"),
  });

  it("carries a timer tick to a consumer on another deployable", async () => {
    // salesApi owns the timer; only shipApi reacts to its tick.  A tick
    // dispatched in-process never leaves salesApi, so no Pulse would appear.
    await waitFor(
      async () => {
        const res = await fetch(`http://localhost:${SHIP_PORT}/api/pulses`);
        if (!res.ok) return false;
        const body = (await res.json()) as { items: unknown[] };
        return body.items.length > 0;
      },
      30_000,
      "a Pulse created on shipApi by the salesApi timer tick",
    );
    const res = await fetch(`http://localhost:${SHIP_PORT}/api/pulses`);
    const body = (await res.json()) as { items: { at: string }[] };
    expect(body.items.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(body.items[0].at))).toBe(false);
  }, 60_000);
});
