// M-T4.4 slice 6a — CROSS-BACKEND broker delivery, end to end (.NET leg).
//
// The .NET sibling of channels-e2e-python.test.ts: the GENERATED Hono
// producer (salesApi) publishes a CloudEvents envelope to a docker valkey
// sidecar; the GENERATED .NET consumer (shipApi) receives it, spawns the
// correlated `Fulfil` instance, and persists the Shipment in its OWN
// database — envelope parity three backends deep, no shared code.
//
// Opt-in: LOOM_CHANNELS_E2E_DOTNET=1 (npm run test:channels-dotnet).
// Needs docker, npm network access, and the .NET SDK on PATH (`dotnet run`
// boots the generated consumer — the tenancy-isolation-dotnet pattern).
// LOOM_CHANNELS_PG_URL / LOOM_CHANNELS_REDIS_URL point at existing
// services instead.

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { freePort } from "./support/ports.js";

const ENABLED = process.env.LOOM_CHANNELS_E2E_DOTNET === "1";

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
      }
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle { carries: OrderPlaced  retention: ephemeral }
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud {
        orderRef: Orders.Order id
        status: string
      }
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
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
  api SalesApi has routes(of: Sales)
  deployable salesApi { platform: node contexts: [Orders] serves: SalesApi dataSources: [ordersState] channels: [lifecycleBus] port: 3000 }
  api FulfilmentApi has routes(of: Fulfilment)
  deployable shipApi  { platform: dotnet contexts: [Shipping] serves: FulfilmentApi dataSources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

const SALES_PORT = await freePort();
const SHIP_PORT = await freePort();
const PG_PORT = await freePort();
const REDIS_PORT = await freePort();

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

describe.skipIf(!ENABLED)("cross-backend broker delivery (channels-e2e, dotnet consumer)", () => {
  let dir: string;
  const apps: ChildProcess[] = [];
  const dockerNames: string[] = [];
  let pgUrl: (db: string) => string;
  let pgConn: (db: string) => string;
  let redisUrl: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "loom-channels-e2e-dn-"));
    writeFileSync(join(dir, "sys.ddd"), asRoot(withPlurals(FIXTURE)));
    sh(`node ${join(process.cwd(), "bin/cli.js")} generate system sys.ddd -o out`, dir);

    const pgOverride = process.env.LOOM_CHANNELS_PG_URL;
    const redisOverride = process.env.LOOM_CHANNELS_REDIS_URL;
    const toConn = (url: string, db: string): string => {
      const u = new URL(url.replace(/^postgres(ql)?:/, "http:"));
      return `Host=${u.hostname};Port=${u.port || "5432"};Database=${db};Username=${decodeURIComponent(u.username)};Password=${decodeURIComponent(u.password)}`;
    };
    if (pgOverride) {
      pgUrl = (db) => `${pgOverride.replace(/\/[^/]*$/, "")}/${db}`;
      pgConn = (db) => toConn(pgOverride, db);
    } else {
      sh(
        `docker run -d --rm --name loom-channels-dn-pg -e POSTGRES_PASSWORD=postgres -p ${PG_PORT}:5432 postgres:18-alpine`,
      );
      dockerNames.push("loom-channels-dn-pg");
      pgUrl = (db) => `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`;
      pgConn = (db) =>
        `Host=localhost;Port=${PG_PORT};Database=${db};Username=postgres;Password=postgres`;
      // The postgres entrypoint restarts the server after initdb — make the
      // CREATE DATABASE itself the retried probe (see channels-e2e.test.ts).
      await waitFor(
        async () => {
          sh(
            `docker exec loom-channels-dn-pg psql -U postgres -c "CREATE DATABASE sales_api;" -c "CREATE DATABASE ship_api;"`,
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
      sh(
        `docker run -d --rm --name loom-channels-dn-valkey -p ${REDIS_PORT}:6379 valkey/valkey:8-alpine`,
      );
      dockerNames.push("loom-channels-dn-valkey");
      redisUrl = `redis://localhost:${REDIS_PORT}`;
    }

    installGeneratedProject(join(dir, "out", "sales_api"), { flags: [], timeout: 420_000 });
    sh("dotnet restore", join(dir, "out", "ship_api"));

    const boot = (
      app: string,
      cmd: string,
      cmdArgs: string[],
      env: Record<string, string>,
    ): void => {
      // Detached process group so teardown can kill the whole tree (see
      // channels-e2e.test.ts — wrappers orphan the server otherwise).
      const child = spawn(cmd, cmdArgs, {
        cwd: join(dir, "out", app),
        detached: true,
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const log = join(dir, `${app}.log`);
      const sink = (d: Buffer): void => appendFileSync(log, d);
      child.stdout?.on("data", sink);
      child.stderr?.on("data", sink);
      apps.push(child);
    };
    boot("sales_api", join(dir, "out", "sales_api", "node_modules/.bin/tsx"), ["host/index.ts"], {
      DATABASE_URL: pgUrl("sales_api"),
      CHANNEL_LIFECYCLE_BUS_URL: redisUrl,
      PORT: String(SALES_PORT),
    });
    boot(
      "ship_api",
      "dotnet",
      ["run", "--project", "Host/Host.csproj", "--no-restore", "--no-launch-profile"],
      {
        ConnectionStrings__Default: pgConn("ship_api"),
        CHANNEL_LIFECYCLE_BUS_URL: redisUrl,
        ASPNETCORE_URLS: `http://0.0.0.0:${SHIP_PORT}`,
      },
    );
    await waitFor(ready(SALES_PORT), 60_000, "salesApi /ready");
    await waitFor(ready(SHIP_PORT), 180_000, "shipApi (dotnet) /ready");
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

  /** A timeout carries both hosts' captured output: a consumer that never
   *  receives is otherwise undiagnosable from the CI log. */
  const withHostLogs = async (run: () => Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (e) {
      const tail = (app: string): string => {
        try {
          // EF command chatter would bury the consumer's own lines.
          return readFileSync(join(dir, `${app}.log`), "utf8")
            .split("\n")
            .filter(
              (l) =>
                /"level":"(warn|error|fail|crit)/i.test(l) ||
                /INSERT INTO|Transaction(Started|Committed|RolledBack)|ROLLBACK/i.test(l) ||
                // Everything the consumer's own scope logged: no HTTP request id.
                (!l.includes('"request_id"') && !l.includes("/ready")) ||
                (!l.includes("Microsoft.EntityFrameworkCore") &&
                  !l.includes('"path":"/api/shipments"')),
            )
            .join("\n")
            .slice(-8_000);
        } catch {
          return "(no output captured)";
        }
      };
      const shipments = await fetch(`http://localhost:${SHIP_PORT}/api/shipments`)
        .then((r) => r.text())
        .catch((err: unknown) => String(err));
      throw new Error(
        `${(e as Error).message}\n--- GET /api/shipments ---\n${shipments.slice(0, 1_000)}\n--- sales_api ---\n${tail("sales_api")}\n--- ship_api ---\n${tail("ship_api")}`,
      );
    }
  };

  it(
    "delivers a Hono-published envelope into the .NET consumer",
    () =>
      withHostLogs(async () => {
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

        await waitFor(
          async () => {
            const res = await fetch(`http://localhost:${SHIP_PORT}/api/shipments`);
            if (!res.ok) return false;
            const body = (await res.json()) as { items: { orderRef: string; status: string }[] };
            return body.items.some((s) => s.orderRef === id && s.status === "Pending");
          },
          20_000,
          "shipment created on the dotnet shipApi",
        );
        await waitFor(
          async () => {
            const res = await fetch(`http://localhost:${SHIP_PORT}/api/workflows/fulfil/instances`);
            if (!res.ok) return false;
            const instances = (await res.json()) as { orderId: string }[];
            return instances.some((i) => i.orderId === id);
          },
          10_000,
          "correlated Fulfil instance on the dotnet shipApi",
        );
      }),
    120_000,
  );
});
