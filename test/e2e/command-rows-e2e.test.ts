// Gate for command rows (`src/ir/plan/command-delivery.ts`): a workflow `send`
// to a context another deployable hosts, end to end on rabbitmq.
//
// Boots the GENERATED sender (`salesApi`, hosts Orders) and receiver
// (`stockApi`, hosts Stock and the `ReserveStock` handler) against docker
// postgres + rabbitmq and proves:
//   1. exactly once — every `Checkout` run and every `Restock` reaction writes
//      one command row in the sender's `_outbox`; the relay publishes it on
//      `StockCommands`; the receiver claims it in `_inbox` and runs the handler
//      once: one Reservation per send;
//   2. a crash between commit and delivery — with the broker down the rows stay
//      undelivered; the sender is SIGKILLed; once the broker and the sender are
//      back the relay delivers each row, and each runs once;
//   3. a duplicate delivery runs once — one envelope id published twice
//      straight to the exchange creates one Reservation (mutation: drop the
//      receiver's inbox claim and this case fails with two).
//
// Opt-in: LOOM_CHANNELS_E2E_RABBIT=1 (npm run test:channels-rabbit).  Needs
// docker + npm network access.

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";

const ENABLED = process.env.LOOM_CHANNELS_E2E_RABBIT === "1";

const FIXTURE = `
system Acme {
  subdomain Sales {
    context Orders {
      aggregate Order with crudish {
        item: string
        qty: int
        operation place() {
          emit OrderPlaced { order: id, item: item, qty: qty }
        }
      }
      repository Orders for Order { }
      event OrderPlaced { order: Order id, item: string, qty: int }
      workflow Checkout {
        create(item: string, qty: int) {
          send Stock.ReserveStock { item: item, qty: qty }
        }
      }
      workflow Restock {
        on(e: OrderPlaced) {
          send Stock.ReserveStock { item: e.item, qty: e.qty }
        }
      }
    }
  }
  subdomain Warehouse {
    context Stock {
      aggregate Reservation with crudish {
        item: string
        qty: int
      }
      repository Reservations for Reservation { }
      published command ReserveStock { item: string, qty: int }
      commandHandler ReserveHandler(cmd: ReserveStock) {
        let r = Reservation.create(item: cmd.item, qty: cmd.qty)
      }
      channel StockCommands {
        carries: ReserveStock
        delivery: queue
        retention: work
      }
    }
  }
  api SalesApi from Sales
  api StockApi from Warehouse
  storage sales { type: postgres }
  storage stock { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: sales }
  resource stockState { for: Stock, kind: state, use: stock }
  channelSource stockBus { for: StockCommands, use: bus }
  deployable salesApi { platform: node contexts: [Orders] dataSources: [ordersState] channels: [stockBus] serves: SalesApi port: 3000 }
  deployable stockApi { platform: node contexts: [Stock] dataSources: [stockState] channels: [stockBus] serves: StockApi port: 3001 }
}
`;

const SALES_PORT = await freePort();
const STOCK_PORT = await freePort();
const PG_PORT = await freePort();
const AMQP_PORT = await freePort();
const PG_NAME = "loom-command-rows-pg";
const MQ_NAME = "loom-command-rows-mq";
const ADDRESS = "acme.Stock.StockCommands";
const CLAIM_KEY = "Stock/command/ReserveStock";

const sh = (cmd: string, cwd?: string): string =>
  execSync(cmd, { cwd, stdio: ["ignore", "pipe", "pipe"], timeout: 420_000 }).toString();

function psqlScalar(db: string, sql: string): string {
  return sh(
    `docker exec ${PG_NAME} psql -U postgres -d ${db} -tAc "${sql.replace(/"/g, '\\"')}"`,
  ).trim();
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

/** The Reservations the receiver holds, by item. */
async function reservations(): Promise<Map<string, number>> {
  const res = await fetch(`http://localhost:${STOCK_PORT}/api/reservations?pageSize=200`);
  const body = (await res.json()) as { items: { item: string }[] };
  const out = new Map<string, number>();
  for (const r of body.items) out.set(r.item, (out.get(r.item) ?? 0) + 1);
  return out;
}

async function checkout(item: string, qty: number): Promise<void> {
  const res = await fetch(`http://localhost:${SALES_PORT}/api/workflows/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item, qty }),
  });
  if (!res.ok) throw new Error(`checkout ${item} -> ${res.status}: ${await res.text()}`);
}

describe.skipIf(!ENABLED)("command rows: a send to another deployable runs once (rabbitmq)", () => {
  let dir: string;
  const apps = new Map<string, ChildProcess>();

  const boot = (app: "sales_api" | "stock_api", port: number): void => {
    const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["index.ts"], {
      cwd: join(dir, "out", app),
      detached: true,
      env: {
        ...process.env,
        DATABASE_URL: `postgres://postgres:postgres@localhost:${PG_PORT}/${app}`,
        CHANNEL_STOCK_BUS_URL: `amqp://guest:guest@localhost:${AMQP_PORT}`,
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const log = join(dir, `${app}.log`);
    child.stdout?.on("data", (d: Buffer) => appendFileSync(log, d));
    child.stderr?.on("data", (d: Buffer) => appendFileSync(log, d));
    apps.set(app, child);
  };

  const kill = (app: string, signal: NodeJS.Signals): void => {
    const child = apps.get(app);
    if (child?.pid === undefined) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };

  const rabbitUp = async (): Promise<void> =>
    waitFor(
      async () => {
        sh(`docker exec ${MQ_NAME} rabbitmq-diagnostics -q ping`);
        return true;
      },
      120_000,
      "rabbitmq accepting ping",
    );

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "loom-command-rows-"));
    writeFileSync(join(dir, "sys.ddd"), FIXTURE);
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);
    sh(
      `docker run -d --rm --name ${PG_NAME} -e POSTGRES_PASSWORD=postgres -p ${PG_PORT}:5432 postgres:18-alpine`,
    );
    await waitFor(
      async () => {
        sh(
          `docker exec ${PG_NAME} psql -U postgres -c "CREATE DATABASE sales_api;" -c "CREATE DATABASE stock_api;"`,
        );
        return true;
      },
      60_000,
      "postgres accepting CREATE DATABASE",
    );
    // The cookie pre-seed of channels-e2e-rabbit.test.ts: some docker storage
    // drivers surface the image's cookie with unreadable ownership.
    sh(
      `docker run -d --name ${MQ_NAME} -p ${AMQP_PORT}:5672 --entrypoint sh rabbitmq:4-management-alpine ` +
        `-c 'mkdir -p /var/lib/rabbitmq && echo loomcookie > /var/lib/rabbitmq/.erlang.cookie && chown -R rabbitmq:rabbitmq /var/lib/rabbitmq && chmod 600 /var/lib/rabbitmq/.erlang.cookie && exec docker-entrypoint.sh rabbitmq-server'`,
    );
    await rabbitUp();
    for (const app of ["sales_api", "stock_api"] as const)
      installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
    boot("stock_api", STOCK_PORT);
    await waitFor(ready(STOCK_PORT), 60_000, "stockApi /ready");
    boot("sales_api", SALES_PORT);
    await waitFor(ready(SALES_PORT), 60_000, "salesApi /ready");
  }, 900_000);

  afterAll(async () => {
    for (const app of apps.keys()) kill(app, "SIGKILL");
    for (const name of [PG_NAME, MQ_NAME]) {
      try {
        sh(`docker rm -f ${name}`);
      } catch {
        /* already gone */
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it("delivers each send to the receiver's handler exactly once", async () => {
    const items = ["a1", "a2", "a3", "a4"];
    for (const item of items) await checkout(item, 1);
    // The reaction path: placing an order raises OrderPlaced, whose `on`
    // reaction writes the command row in its own transaction.
    const created = await fetch(`http://localhost:${SALES_PORT}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item: "r1", qty: 2 }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const placed = await fetch(`http://localhost:${SALES_PORT}/api/orders/${id}/place`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(placed.ok).toBe(true);

    await waitFor(
      async () => (await reservations()).size >= items.length + 1,
      30_000,
      "every command handled",
    );
    // Several more relay ticks: nothing is redelivered into a second run.
    await new Promise((r) => setTimeout(r, 2_500));
    const got = await reservations();
    for (const item of [...items, "r1"]) expect(got.get(item)).toBe(1);
    expect(
      psqlScalar(
        "sales_api",
        "select count(*) from _outbox where kind = 'command' and dispatched_at is null",
      ),
    ).toBe("0");
    expect(
      psqlScalar("stock_api", `select count(*) from _inbox where consumer = '${CLAIM_KEY}'`),
    ).toBe(String(items.length + 1));
  }, 120_000);

  it("delivers rows committed before a crash once the sender is back", async () => {
    // The broker is down: each send commits its row, and the relay cannot
    // publish it.
    sh(`docker stop ${MQ_NAME}`);
    const items = ["c1", "c2", "c3"];
    for (const item of items) await checkout(item, 1);
    expect(
      Number(
        psqlScalar(
          "sales_api",
          "select count(*) from _outbox where kind = 'command' and dispatched_at is null",
        ),
      ),
    ).toBe(items.length);
    // The crash: committed, never delivered.
    kill("sales_api", "SIGKILL");
    sh(`docker start ${MQ_NAME}`);
    await rabbitUp();
    boot("sales_api", SALES_PORT);
    await waitFor(ready(SALES_PORT), 60_000, "salesApi /ready after the crash");
    await waitFor(
      async () => {
        const got = await reservations();
        return items.every((i) => got.has(i));
      },
      60_000,
      "the rows committed before the crash handled",
    );
    await new Promise((r) => setTimeout(r, 2_500));
    const got = await reservations();
    for (const item of items) expect(got.get(item)).toBe(1);
  }, 240_000);

  it("runs a command delivered twice once", async () => {
    const id = randomUUID();
    const envelope = JSON.stringify({
      specversion: "1.0",
      id,
      type: "Stock.ReserveStock",
      source: "/acme/Stock",
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      channel: ADDRESS,
      data: { item: "dup", qty: 1 },
    });
    for (let i = 0; i < 2; i++)
      sh(
        `docker exec ${MQ_NAME} rabbitmqadmin publish message --exchange ${ADDRESS} --payload '${envelope}'`,
      );
    await waitFor(
      async () =>
        psqlScalar("stock_api", `select count(*) from _inbox where event_id = '${id}'`) === "1",
      30_000,
      "the duplicated command claimed",
    );
    await new Promise((r) => setTimeout(r, 2_500));
    expect((await reservations()).get("dup")).toBe(1);
  }, 60_000);
});
