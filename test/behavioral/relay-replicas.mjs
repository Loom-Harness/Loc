// The delivery relay with several replicas of one node app on a real Postgres, on each
// persistence adapter.  Three processes serve `delivery-relay.ddd` and drain one outbox;
// one of them is killed while events are still being posted:
//
//   folded    every event is in its account's fold once, in the order it was committed
//   reacted   every event's workflow wrote its entry once
//   settled   no delivery is left pending or parked
//   stall     while deliveries were owed, the relays never stood still for `STALL_MS`
//
// PGlite has one connection and one process, so these need a server.
//
//   LOOM_PG_URL=postgres://postgres:pw@127.0.0.1:55432/postgres \
//     node relay-replicas.mjs [--runs 1] [--pool 10,2] [--adapter mikroorm,drizzle]

import { execFile, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { limitMikroPool, query } from "./keyed-isolation.mjs";
import { waitForPort, waitForPortFree } from "./proc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const execute = promisify(execFile);

const REPLICAS = 3;
const POSTS = 120;
const ACCOUNTS = 4;
/** When the first replica is killed, counted from the first post. */
const KILL_AFTER_MS = 700;
const STALL_MS = 2_000;
const GHOST = "00000000-0000-4000-8000-000000000000";

/** The generated app of `adapter`, installed once and booted for every run. */
async function generated(adapter) {
  const root = mkdtempSync(join(tmpdir(), "loom-relay-replicas-"));
  const src = join(root, "system.ddd");
  const model = readFileSync(join(HERE, "delivery-relay.ddd"), "utf8");
  const forced = model.replace("platform: node ", `platform: node { persistence: ${adapter} } `);
  if (forced === model) throw new Error("delivery-relay.ddd has no `platform: node` to choose an adapter on");
  writeFileSync(src, forced);
  await execute("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(root, "out")]);
  const app = join(root, "out", "d");
  await execute("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: app });
  return { root, app };
}

/** One run: `POSTS` events over `ACCOUNTS` accounts, `REPLICAS` replicas, one killed. */
async function run({ app, adapter, pool, base, port }) {
  const name = `relay_replicas_${adapter}`;
  await query(base, `drop database if exists ${name} with (force)`);
  await query(base, `create database ${name}`);
  const url = Object.assign(new URL(base), { pathname: `/${name}` }).toString();
  let log = "";
  const replicas = [];
  const start = async (at) => {
    await waitForPortFree(at);
    const server = spawn("node", ["--import", "tsx", "host/index.ts"], {
      cwd: app,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: url, DATABASE_POOL_MAX: String(pool), PORT: String(at), LOG_LEVEL: "warn" },
    });
    server.stdout.on("data", (d) => { log += d; });
    server.stderr.on("data", (d) => { log += d; });
    replicas.push(server);
    await waitForPort(at, 60_000);
  };
  try {
    // The first applies the migrations.
    await start(port);
    await Promise.all(Array.from({ length: REPLICAS - 1 }, (_, i) => start(port + i + 1)));
    const call = async (at, method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${at}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
      return text ? JSON.parse(text) : null;
    };
    const live = port + 1;
    const accounts = [];
    for (let i = 0; i < ACCOUNTS; i++) accounts.push((await call(live, "POST", "/api/accounts", { name: `a${i}` })).id);
    const killed = new Promise((done) => setTimeout(() => done(replicas[0].kill("SIGKILL")), KILL_AFTER_MS));
    // One poster per account, so the order an account's events commit in is known.
    await Promise.all(
      accounts.map(async (id, a) => {
        for (let n = a; n < POSTS; n += ACCOUNTS)
          await call(live + (n % (REPLICAS - 1)), "POST", `/api/accounts/${id}/post`, { label: `p${n}`, poison: false, ghost: GHOST });
      }),
    );
    await killed;
    const open = async () =>
      (await query(url, "select count(*)::int as n from d.__outbox where dispatched_at is null and dead_at is null"))[0].n;
    const end = Date.now() + 60_000;
    while ((await open()) > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));

    const seen = await Promise.all(accounts.map(async (id) => (await call(live, "GET", `/api/projections/trail/${id}`)).seen));
    const expected = accounts.map((_, a) => Array.from({ length: POSTS / ACCOUNTS }, (_, i) => `,p${a + i * ACCOUNTS}`).join(""));
    const labels = await query(url, "select label, count(*)::int as n from ledger.entries group by label");
    const [{ pending, parked, stood }] = await query(url, `select
        count(*) filter (where dispatched_at is null and dead_at is null)::int as pending,
        count(*) filter (where dead_at is not null)::int as parked,
        coalesce(extract(epoch from max(idle)) * 1000, 0)::int as stood
      from (select *, dispatched_at - greatest(occurred_at, lag(dispatched_at) over (order by dispatched_at)) as idle from d.__outbox) o`);
    const folded = seen.join("").split(",p").length - 1;
    return {
      folded,
      ordered: JSON.stringify(seen) === JSON.stringify(expected),
      reacted: labels.length === POSTS && labels.every((l) => l.n === 1),
      pending,
      parked,
      stood,
      failures: log.split("\n").filter((l) => /reactor_failed|deadlock|outbox_relay_error/.test(l)).slice(0, 3),
    };
  } finally {
    await Promise.all(
      replicas.map(
        (server) =>
          server.exitCode !== null || server.signalCode !== null ||
          new Promise((done) => server.once("exit", done) && server.kill("SIGKILL")),
      ),
    );
    await query(base, `drop database if exists ${name} with (force)`);
  }
}

export async function runRelayReplicaChecks(base, { runs = 1, pools = [10, 2], adapters = ["mikroorm", "drizzle"], port = 8300, onCheck } = {}) {
  const checks = [];
  for (const adapter of adapters) {
    const { root, app } = await generated(adapter);
    try {
      for (const pool of pools) {
        // MikroORM reads its pool from its config file.
        const copy = join(root, `pool-${pool}`);
        cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
        if (adapter === "mikroorm") limitMikroPool(copy, pool);
        for (let i = 1; i <= runs; i++) {
          const got = await run({ app: copy, adapter, pool, base, port }).catch((err) => ({ error: String(err?.stack ?? err) }));
          const ok = got.folded === POSTS && got.ordered && got.reacted && got.pending === 0 && got.parked === 0 && got.stood <= STALL_MS;
          checks.push({ name: `${adapter}, pool ${pool}, run ${i}: ${got.folded}/${POSTS} folded, longest pause ${got.stood} ms`, ok, detail: got });
          onCheck?.(checks.at(-1));
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  return checks;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.LOOM_PG_URL) {
    console.error("relay-replicas needs LOOM_PG_URL (a Postgres server it may create a database on)");
    process.exit(2);
  }
  const { values } = parseArgs({
    options: {
      runs: { type: "string", default: "1" },
      pool: { type: "string", default: "10,2" },
      adapter: { type: "string", default: "mikroorm,drizzle" },
      port: { type: "string", default: "8300" },
    },
  });
  const checks = await runRelayReplicaChecks(process.env.LOOM_PG_URL, {
    runs: Number(values.runs),
    pools: values.pool.split(",").map(Number),
    adapters: values.adapter.split(","),
    port: Number(values.port),
    onCheck: (c) => console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`),
  });
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} replica runs passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
