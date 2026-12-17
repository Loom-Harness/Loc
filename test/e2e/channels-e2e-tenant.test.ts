// A tenantOwned row created by a broker-consumed reactor lands in the tenant
// that raised the event.
//
// The consumer deployable has no request principal: the channel envelope
// carries the raiser's tenant and the consumer runs the reactor as the system
// principal of that tenant (`runAsEventOrigin`).  Boots the GENERATED producer
// and consumer against docker postgres + rabbitmq with dev auth, raises one
// event per tenant and proves the reactor's `Shipment.create` is stamped with
// the raiser's tenant: each tenant reads only its own shipment and no row has
// an empty `tenant_id`.
//
// Opt-in: LOOM_CHANNELS_E2E_TENANT=1 (npm run test:channels-tenant).  Needs
// docker + npm network access.

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { platformSource } from "../fixtures/corpus/backends.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";

const ENABLED = process.env.LOOM_CHANNELS_E2E_TENANT === "1";

const FIXTURE = `
system Acme {
  user { id: string  tenantId: string }
  tenancy by user.tenantId of Org

  subdomain Sales {
    context Orders with scaffoldHandlers {
      aggregate Org with crudish { name: string }
      aggregate Order with tenantOwned, crudish {
        customerId: string
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      repository Orders for Order {}
      repository Orgs for Org {}
      policy { write Org requires currentUser.tenantId == "root" }
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: work
      }
    }
  }
  subdomain Fulfilment {
    context Shipping with scaffoldHandlers {
      aggregate Shipment with tenantOwned, crudish {
        orderRef: Orders.Order id unchecked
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
  storage shipping { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: shipping }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  api SalesApi with scaffoldApi(of: Sales)
  deployable salesApi { platform: ${platformSource("node")} contexts: [Orders] serves: SalesApi dataSources: [ordersState] channels: [lifecycleBus] port: 3000 auth: required }
  api FulfilmentApi with scaffoldApi(of: Fulfilment)
  deployable shipApi  { platform: ${platformSource("node")} contexts: [Shipping] serves: FulfilmentApi dataSources: [shippingState] channels: [lifecycleBus] port: 3001 auth: required }
}
`;

const SALES_PORT = await freePort();
const SHIP_PORT = await freePort();
const PG_PORT = await freePort();
const AMQP_PORT = await freePort();
const PG_NAME = `loom-channels-tn-pg`;
const MQ_NAME = `loom-channels-tn-mq`;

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

const claimsOf = (tenantId: string): string =>
  Buffer.from(JSON.stringify({ id: `user-${tenantId}`, tenantId })).toString("base64");

describe.skipIf(!ENABLED)(
  "broker-consumed reactor stamps its tenantOwned create (channels-e2e)",
  () => {
    let dir: string;
    const apps: ChildProcess[] = [];
    const dockerNames: string[] = [];
    let pgUrl: (db: string) => string;
    let amqpUrl: string;

    const boot = (app: string, port: number, db: string): void => {
      const child = spawn(join(dir, "out", app, "node_modules/.bin/tsx"), ["host/index.ts"], {
        cwd: join(dir, "out", app),
        detached: true,
        env: {
          ...process.env,
          DATABASE_URL: pgUrl(db),
          CHANNEL_LIFECYCLE_BUS_URL: amqpUrl,
          PORT: String(port),
          DEV_AUTH: "1",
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
      dir = mkdtempSync(join(tmpdir(), "loom-channels-e2e-tn-"));
      writeFileSync(join(dir, "sys.ddd"), FIXTURE);
      sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);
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
      sh(
        `docker run -d --name ${MQ_NAME} -p ${AMQP_PORT}:5672 --entrypoint sh rabbitmq:4-management-alpine ` +
          `-c 'mkdir -p /var/lib/rabbitmq && echo loomcookie > /var/lib/rabbitmq/.erlang.cookie && chown -R rabbitmq:rabbitmq /var/lib/rabbitmq && chmod 600 /var/lib/rabbitmq/.erlang.cookie && exec docker-entrypoint.sh rabbitmq-server'`,
      );
      dockerNames.push(MQ_NAME);
      amqpUrl = `amqp://guest:guest@localhost:${AMQP_PORT}`;
      await waitFor(
        async () => {
          sh(`docker exec ${MQ_NAME} rabbitmq-diagnostics -q ping`);
          return true;
        },
        120_000,
        "rabbitmq accepting ping",
      );
      for (const app of ["sales_api", "ship_api"] as const) {
        installGeneratedProject(join(dir, "out", app), { flags: [], timeout: 420_000 });
      }
      boot("sales_api", SALES_PORT, "sales_api");
      boot("ship_api", SHIP_PORT, "ship_api");
      await waitFor(ready(SALES_PORT), 60_000, "salesApi /ready");
      await waitFor(ready(SHIP_PORT), 60_000, "shipApi /ready");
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

    const call = (port: number, tenant: string, method: string, path: string, body?: unknown) =>
      fetch(`http://localhost:${port}${path}`, {
        method,
        headers: { "content-type": "application/json", "x-dev-claims": claimsOf(tenant) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    const place = async (tenant: string, customerId: string): Promise<string> => {
      const created = await call(SALES_PORT, tenant, "POST", "/api/orders", {
        customerId,
        status: "Draft",
      });
      expect(created.status, await created.clone().text()).toBe(201);
      const { id } = (await created.json()) as { id: string };
      const placed = await call(SALES_PORT, tenant, "POST", `/api/orders/${id}/place`, {});
      expect(placed.ok).toBe(true);
      return id;
    };

    const shipments = async (tenant: string): Promise<{ orderRef: string }[]> => {
      const res = await call(SHIP_PORT, tenant, "GET", "/api/shipments?pageSize=50");
      if (!res.ok) return [];
      return ((await res.json()) as { items: { orderRef: string }[] }).items;
    };

    it("stamps the reactor's create with the raiser's tenant", async () => {
      const acme = await place("acme", "c1");
      const globex = await place("globex", "c2");
      await waitFor(
        async () => {
          const [a, g] = [await shipments("acme"), await shipments("globex")];
          return a.length >= 1 && g.length >= 1;
        },
        30_000,
        "both shipments created by the consumer",
      );
      expect((await shipments("acme")).map((s) => s.orderRef)).toEqual([acme]);
      expect((await shipments("globex")).map((s) => s.orderRef)).toEqual([globex]);
      const schema = psqlScalar(
        "ship_api",
        "select table_schema from information_schema.tables where table_name = 'shipments'",
      );
      const orphans = psqlScalar(
        "ship_api",
        `select count(*) from "${schema}".shipments where tenant_id is null or tenant_id = ''`,
      );
      expect(orphans).toBe("0");
    }, 120_000);
  },
);
