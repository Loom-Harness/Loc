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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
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
  const pool = new pg.Pool({ connectionString: target.href, max: 20 });
  const migrator = { exec: (q) => pool.query(q) };
  const stops = [];
  let release = () => {};
  const gate = new Promise((r) => (release = r));
  try {
    ${applyMigrationsStmt(deplDir, "migrator")}
    const db = drizzle(pool, { schema });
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
    const busy = new Map();
    const most = new Map();
    const chain = (work) => {
      const inner = projectionTee(work, createInProcessDispatcher(work));
      return {
        dispatch: async (event) => {
          const destination = event.__destination;
          busy.set(destination, (busy.get(destination) ?? 0) + 1);
          most.set(destination, Math.max(most.get(destination) ?? 0, busy.get(destination)));
          try {
            if (destination.includes("Audit") && event.label.startsWith("hang")) await gate;
            await inner.dispatch(event);
          } finally {
            busy.set(destination, busy.get(destination) - 1);
          }
        },
      };
    };
    const FOLD = "Ledger/fold/Trail.Posted";
    const AUDIT = "Ledger/create/Audit.Posted";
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
  } finally {
    release();
    for (const stop of stops) stop();
    await sleep(300);
    await pool.end();
    await admin.query("drop database if exists loom_relay_lanes with (force)");
    await admin.end();
  }
  return checks;
}
`;
}

export async function runRelayLaneChecks(url) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-relay-lanes-"));
  const workDir = join(HERE, ".work", "relay-lanes");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "delivery-relay.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run(url);
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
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
