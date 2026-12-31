// The delivery relay's lanes on node (#8300), on the generated code of
// `delivery-relay.ddd` against a real Postgres: a listener whose outside call
// hangs holds its own lanes, not the whole relay.
//
// PGlite has one connection, so two deliveries never run at once on it: these
// checks need a server.
//
//   LOOM_PG_URL=postgres://postgres:pw@127.0.0.1:55432/postgres node relay-lanes.mjs

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

/** How each adapter opens the database at `target`, as source of the bundled entry. */
const DRIZZLE = (dir) => ({
  imports: `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/node-postgres";
import { watchDatabase } from ${J(join(dir, "platform/obs/database.ts"))};
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
  open: `
  const pool = watchDatabase(new pg.Pool({ connectionString: target.href, max: 20 }));
  pool.on("error", () => {});
  const migrator = { exec: (q) => pool.query(q) };
  const db = drizzle(pool, { schema });
  const close = () => pool.end();`,
  migrate: `${applyMigrationsStmt(dir, "migrator")}`,
});
const MIKROORM = (dir) => ({
  imports: `
import { MikroORM } from "@mikro-orm/postgresql";
import config from ${J(join(dir, "mikro-orm.config.ts"))};
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};`,
  open: `
  const orm = await MikroORM.init({ ...config, clientUrl: target.href, pool: { min: 0, max: 20 } });
  const db = orm.em;
  const close = () => orm.close(true);`,
  migrate: 'await migrate(db, { migrationsFolder: "./migrations" });',
});

function entrySource(deplDir, adapter) {
  return `
${adapter.imports}
import pg from "pg";
import { createApp } from ${J(join(deplDir, "host/app.ts"))};
import { createInProcessDispatcher } from ${J(join(deplDir, "host/workflows.ts"))};
import { startOutboxRelay } from ${J(join(deplDir, "host/outbox.ts"))};
import { projectionTee } from ${J(join(deplDir, "host/projections.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

export async function run(url) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query("drop database if exists loom_relay_lanes with (force)");
  await admin.query("create database loom_relay_lanes");
  const target = new URL(url);
  target.pathname = "/loom_relay_lanes";
  ${adapter.open}
  const rows = new pg.Client({ connectionString: target.href });
  await rows.connect();
  const stops = [];
  let release = () => {};
  const gate = new Promise((r) => (release = r));
  try {
    ${adapter.migrate}
    const app = createApp(db);
    const call = async (method, path, body) => {
      const r = await app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const until = async (pred, ms) => {
      const end = Date.now() + ms;
      for (;;) {
        if (await pred()) return true;
        if (Date.now() > end) return false;
        await sleep(25);
      }
    };

    // The workflow's delivery of a "hang" label never ends until released:
    // the stand-in for an outside call that does not answer.
    let failedOnce = false;
    const busy = new Map();
    const most = new Map();
    const chain = (work) => {
      const inner = projectionTee(work, createInProcessDispatcher(work));
      return {
        dispatch: async (event, origin) => {
          const destination = event.__destination;
          busy.set(destination, (busy.get(destination) ?? 0) + 1);
          most.set(destination, Math.max(most.get(destination) ?? 0, busy.get(destination)));
          try {
            if (destination.includes("Audit") && event.label.startsWith("hang")) await gate;
            // Slower than the second event of its parcel is to arrive.
            if (event.type === "Placed") await sleep(30);
            if (destination.includes("Track") && event.type === "Placed" && event.code === "again" && !failedOnce) {
              failedOnce = true;
              throw new Error("the first try fails");
            }
            await inner.dispatch(event, origin);
          } finally {
            busy.set(destination, busy.get(destination) - 1);
          }
        },
      };
    };
    const FOLD = "Ledger/fold/Trail.Ledger.Posted";
    const AUDIT = "Ledger/create/Audit.Ledger.Posted";
    const account = async (name) => (await call("POST", "/api/accounts", { name })).id;
    const post = (id, label) => call("POST", "/api/accounts/" + id + "/post", { label, poison: false, ghost: "00000000-0000-4000-8000-000000000000" });
    const trail = (id) => call("GET", "/api/projections/trail/" + id).then((t) => t.seen, () => "");
    const entries = async () => (await call("GET", "/api/entries?pageSize=100")).items.map((e) => e.label).sort();

    const hung = [await account("h1"), await account("h2"), await account("h3")];
    const free = await account("free");
    const ordered = await account("ordered");
    for (const [i, id] of hung.entries()) await post(id, "hang" + i);
    stops.push(startOutboxRelay(db, chain, { intervalMs: 25 }));
    await until(async () => (busy.get(AUDIT) ?? 0) > 0, 5000);

    await post(free, "ok");
    for (const label of ["e1", "e2", "e3"]) await post(ordered, label);
    check("a hanging reaction does not hold up another listener",
      await until(async () => (await trail(free)) === ",ok", 2000), { free: await trail(free) });
    await sleep(500);
    check("a hanging reaction takes two lanes, not one and not all", most.get(AUDIT) === 2, Object.fromEntries(most));
    check("one key's rows still arrive in commit order",
      await until(async () => (await trail(ordered)) === ",e1,e2,e3", 2000), { ordered: await trail(ordered) });
    check("one fold row is delivered at a time", most.get(FOLD) === 1, Object.fromEntries(most));

    release();
    const all = ["e1", "e2", "e3", "hang0", "hang1", "hang2", "ok"];
    await until(async () => (await entries()).length >= all.length, 10000);
    await sleep(300);
    check("once released, every reaction has run exactly once", J(await entries()) === J(all), await entries());

    // Two events of one parcel, one right after the other, by four clients at once.
    const parcel = async (code) => {
      const { id } = await call("POST", "/api/parcels", { code });
      await call("POST", "/api/parcels/" + id + "/place", {});
      await call("POST", "/api/parcels/" + id + "/pay", {});
      return id;
    };
    const parcels = [];
    await Promise.all([0, 1, 2, 3].map(async (client) => {
      for (let n = 0; n < 10; n++) parcels.push(await parcel(client + "-" + n));
    }));
    const settled = async () => (await call("GET", "/api/tags?pageSize=200")).items.map((t) => t.name);
    const owed = async () => (await rows.query("select 1 from d.__outbox where dispatched_at is null and dead_at is null limit 1")).rowCount;
    await until(async () => (await owed()) === 0, 20000);
    const boards = await Promise.all(parcels.map((id) => call("GET", "/api/projections/parcel_board/" + id).then((b) => b.status, () => null)));
    const tags = await settled();
    check("two events of one key are folded in the order they were raised", boards.every((s) => s === "paid"), boards);
    check("and each is heard by the workflow, the second after the first", tags.length === 80, tags.length);
    await parcel("again");
    await until(async () => (await settled()).includes("paid again"), 8000);
    check("an event waits for the one that starts its instance to be tried again",
      failedOnce && (await settled()).filter((n) => n.endsWith("again")).sort().join() === "paid again,placed again", (await settled()).filter((n) => n.endsWith("again")));
  } finally {
    release();
    for (const stop of stops) stop();
    await sleep(300);
    await rows.end();
    await close();
    await admin.query("drop database if exists loom_relay_lanes with (force)");
    await admin.end();
  }
  return checks;
}
`;
}

async function runChecks(url, usingMikro) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-relay-lanes-"));
  const drizzleWork = join(HERE, ".work", "relay-lanes");
  mkdirSync(drizzleWork, { recursive: true });
  try {
    const src = join(genDir, "system.ddd");
    const model = readFileSync(join(HERE, "delivery-relay.ddd"), "utf8");
    writeFileSync(src, usingMikro ? model.replace("platform: node ", "platform: node { persistence: mikroorm } ") : model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    // The harness installs drizzle; MikroORM is the generated project's.
    if (usingMikro) execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deplDir, stdio: "pipe" });
    const workDir = usingMikro ? deplDir : drizzleWork;
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir, (usingMikro ? MIKROORM : DRIZZLE)(deplDir)));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.DATABASE_URL ??= url;
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    if (usingMikro) process.chdir(deplDir);
    try {
      return await run(url);
    } finally {
      process.chdir(cwd);
    }
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks on both adapters, on a database of their own on the server at `url`. */
export async function runRelayLaneChecks(url) {
  const checks = [];
  for (const [adapter, usingMikro] of [["drizzle", false], ["mikroorm", true]])
    checks.push(...(await runChecks(url, usingMikro)).map((c) => ({ ...c, name: `${adapter}: ${c.name}` })));
  return checks;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.LOOM_PG_URL) {
    console.error("relay-lanes needs LOOM_PG_URL (a Postgres server it may create a database on)");
    process.exit(2);
  }
  const checks = await runRelayLaneChecks(process.env.LOOM_PG_URL);
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} relay-lane checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
