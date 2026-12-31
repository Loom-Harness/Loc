// Deliveries about one order that run at once, each kept.  A fold computes from
// the projection row it reads (`projection-store-builder.ts`), a reaction from the
// workflow instance it loads (`workflow-store-builder.ts`): two that read the same
// version would keep only the later write, and two that append to one stream would
// take the same version.
//
// Every order raises its events twice.  What listens to them runs together, half
// of it over a second connection, as deliveries by different routes or to
// different replicas do.  Each counter then reads what a one-by-one delivery gives:
//
//   claiming    one of the events rides a durable channel, so listeners take
//               their event ids to the inbox; each event is also delivered twice
//               at once, over both connections, and counts once
//   plain       no event is durable, so nothing claims
//
// A workflow's request starts are called over HTTP, two at once beside a reaction
// of the same instance: one start per instance is answered, the others get 409 and
// change nothing.
//
//   node fold-concurrency.mjs              drizzle, on PGlite: one session, so it
//                                          shows only that each is one transaction
//   node fold-concurrency.mjs --postgres   both adapters, on the Postgres at
//                                          DATABASE_URL, whose schemas are dropped first
//
// `run.mjs` runs the first after the corpus, `run-mikroorm.mjs` the second.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resetDatabase } from "./cases.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const ORDERS = 40;

/** How each database is opened: two handles, `replicas`, as source of the bundle. */
const OPENED = {
  pglite: (dir) => ({
    imports: `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
    open: `
  const pg = new PGlite();
  ${applyMigrationsStmt(dir, "pg")}
  const db = drizzle(pg, { schema });
  const replicas = [db, db];
  const q = async (text) => (await pg.query(text)).rows;
  const close = () => pg.close();`,
  }),
  drizzle: (dir) => ({
    imports: `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};`,
    open: `
  const pools = [0, 1].map(() => new pg.Pool({ connectionString: process.env.DATABASE_URL }));
  const replicas = pools.map((pool) => drizzle(pool, { schema }));
  await migrate(replicas[0], { migrationsFolder: "./migrations" });
  const q = async (text) => (await pools[0].query(text)).rows;
  const close = () => Promise.all(pools.map((pool) => pool.end()));`,
  }),
  mikroorm: (dir) => ({
    imports: `
import { MikroORM } from "@mikro-orm/postgresql";
import config from ${J(join(dir, "mikro-orm.config.ts"))};
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};`,
    open: `
  const orms = [await MikroORM.init(config), await MikroORM.init(config)];
  const replicas = orms.map((orm) => orm.em);
  await migrate(replicas[0], { migrationsFolder: "./migrations" });
  const q = async (text) => replicas[0].getConnection().execute(text);
  const close = () => Promise.all(orms.map((orm) => orm.close(true)));`,
  }),
};

const entrySource = (dir, database, claiming) => {
  const { imports, open } = OPENED[database](dir);
  return `
${imports}
import Decimal from "decimal.js";
import { randomUUID } from "node:crypto";
import * as P from ${J(join(dir, "host/projections.ts"))};
import { ledgerOnPaid, ledgerStartKept, ledgerStartPacked } from ${J(join(dir, "shop/ledger.workflow.ts"))};
import { tallyOnPaid, tallyOnSent, tallyStartKept, tallyStartPacked } from ${J(join(dir, "shop/tally.workflow.ts"))};
import { visitOnPaid } from ${J(join(dir, "shop/visit.workflow.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { reacting } from ${J(join(dir, "host/reactions.ts"))};

// As the dispatchers call a listener: each on a work of its own.
const silent = { dispatch: async () => {} };
const listen = (db, listener, event) => reacting(db, silent, "a check", null, (work) => listener(work, event));

export async function run() {
  ${open}
  try {
    const folds = [P.foldKeptIntoOverview, P.foldPackedIntoOverview, P.foldPaidIntoOverview, P.foldSentIntoOverview];
    const orders = Array.from({ length: ${ORDERS} }, () => randomUUID());
    const place = async (order) => {
      const events = folds.map(() => ({ order, price: new Decimal("1.25")${claiming ? ", __eventId: randomUUID()" : ""} }));
      const deliver = (shift) => folds.map((fold, i) => listen(replicas[(i + shift) % 2], fold, events[i]));
      await Promise.all([...deliver(0)${claiming ? ", ...deliver(1)" : ""}]);
    };
    // Twice per order: the first round starts the row, the second continues it.
    for (const order of orders) {
      await place(order);
      await place(order);
    }
    const [sums] = await q(
      "select count(*)::int as rows, sum(kept)::int as kept, sum(packed)::float8 as packed, sum(paid)::int as paid, sum(sent)::int as sent from shop.overviews",
    );
    // The workflows' reactions, the two starts of an instance at once first.
    const failed = [];
    const together = async (order, handlers) => {
      const made = handlers.map(() => ({ order, price: new Decimal(1)${claiming ? ", __eventId: randomUUID()" : ""} }));
      const deliver = (shift) => handlers.map((handle, i) => listen(replicas[(i + shift) % 2], handle, made[i]));
      const runs = [...deliver(0)${claiming ? ", ...deliver(1)" : ""}];
      for (const r of await Promise.allSettled(runs)) if (r.status === "rejected") failed.push(String(r.reason?.cause ?? r.reason).slice(0, 200));
    };
    for (const order of orders) {
      const starts = [tallyStartKept, tallyStartPacked, ledgerStartKept, ledgerStartPacked];
      await together(order, starts);
      await together(order, [...starts, tallyOnPaid, tallyOnSent, ledgerOnPaid]);
    }
    const [tallies] = await q("select sum(kept)::int as kept, sum(packed)::int as packed, sum(paid)::int as paid, sum(sent)::int as sent from shop.tallies");
    // Two more starts and a reaction of one instance at once, after its start.
    const apps = replicas.map((db) => createApp(db));
    const codes = {};
    const logged = {};
    const start = async (i, workflow, body, answers) => {
      const { status } = await apps[i].fetch(new Request("http://x/api/workflows/" + workflow, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      answers[status] = (answers[status] ?? 0) + 1;
    };
    const visit = (i, orderId) => start(i, "visit", { orderId, n: 1 }, codes);
    for (const order of orders) {
      await visit(0, order);
      await Promise.all([visit(0, order), visit(1, order), together(order, [visitOnPaid])]);
    }
    // Two requests that start one stream at once, then two more.
    for (const orderId of orders)
      for (let round = 0; round < 2; round++) await Promise.all([0, 1].map((i) => start(i, "log", { orderId }, logged)));
    const [calls] = await q("select count(*)::int as calls from shop.shop_events where stream_type = 'Log'");
    const [visited] = await q("select sum(visits)::int as visits, sum(paid)::int as paid from shop.visits");
    const [ledger] = await q("select count(*)::int as counted from shop.shop_events where stream_type = 'Ledger'");
    return { folds: sums, state: tallies, requests: { ...visited, codes }, streamRequests: { ...calls, codes: logged }, stream: { ...ledger, failed: failed.length, first: failed[0] } };
  } finally {
    await close();
  }
}
`;
};

/** Generate the model twice, with and without the durable channel, run both. */
async function check(database) {
  const mikro = database === "mikroorm";
  const work = join(HERE, ".work", "fold-concurrency");
  mkdirSync(work, { recursive: true });
  const checks = [];
  const want = {
    folds: { rows: ORDERS, kept: 2 * ORDERS, packed: 2.5 * ORDERS, paid: 2 * ORDERS, sent: 2 * ORDERS },
    state: { kept: 2 * ORDERS, packed: 2 * ORDERS, paid: ORDERS, sent: ORDERS },
    requests: { visits: ORDERS, paid: ORDERS, codes: { 204: ORDERS, 409: 2 * ORDERS } },
    streamRequests: { calls: ORDERS, codes: { 204: ORDERS, 409: 3 * ORDERS } },
    stream: { counted: 5 * ORDERS, failed: 0 },
  };
  const said = {
    folds: "folds of one projection row at once are each kept",
    state: "reactions of one workflow instance at once are each kept",
    requests: "of the starts of one workflow instance one is answered, and a reaction beside them is kept",
    streamRequests: "of the starts of one event-sourced instance at once one is answered",
    stream: "reactions of one event-sourced instance at once are each kept",
  };
  for (const claiming of [true, false]) {
    const genDir = mkdtempSync(join(tmpdir(), "loom-fold-concurrency-"));
    const mode = `${database}, ${claiming ? "claiming" : "plain"}`;
    try {
      let model = readFileSync(join(HERE, "fold-concurrency.ddd"), "utf8");
      if (!claiming) model = model.replace("delivery: queue  retention: work", "delivery: broadcast  retention: ephemeral");
      if (mikro) model = model.replace("platform: node", "platform: node { persistence: mikroorm }");
      const src = join(genDir, "system.ddd");
      writeFileSync(src, model);
      execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
      const dir = join(genDir, "d");
      const claims = readFileSync(join(dir, "host/projections.store.ts"), "utf8").includes("__inbox");
      if (claims !== claiming) throw new Error(`the ${claiming ? "claiming" : "plain"} model's folds ${claims ? "" : "do not "}claim`);
      // The harness installs drizzle and PGlite; MikroORM is the generated project's.
      if (mikro) execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
      if (database !== "pglite") await resetDatabase(process.env.DATABASE_URL);
      const at = mikro ? dir : work;
      const entry = join(at, "folds-entry.mts");
      const bundle = join(at, `folds-${database}-${claiming}-${Date.now()}.mjs`);
      writeFileSync(entry, entrySource(dir, database, claiming));
      await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
      process.env.LOG_LEVEL ??= "silent";
      const { run } = await import(pathToFileURL(bundle).href);
      // The migration runner reads `migrations/` from the working directory.
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        const got = await run();
        for (const [part, name] of Object.entries(said))
          checks.push({ name: `${mode}: ${name}`, ok: J(got[part]) === J(want[part]), detail: { got: got[part], want: want[part] } });
      } finally {
        process.chdir(cwd);
      }
    } catch (err) {
      checks.push({ name: `${mode}: harness`, ok: false, detail: err instanceof Error ? err.stack : String(err) });
    } finally {
      rmSync(genDir, { recursive: true, force: true });
    }
  }
  return checks;
}

/** The checks on drizzle over PGlite. */
export const runFoldConcurrencyChecks = () => check("pglite");

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export async function runFoldConcurrencyChecksOnPostgres({ databaseUrl }) {
  process.env.DATABASE_URL = databaseUrl;
  return [...(await check("drizzle")), ...(await check("mikroorm"))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--postgres")
    ? await runFoldConcurrencyChecksOnPostgres({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runFoldConcurrencyChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`}`);
  process.exit(checks.length > 0 && checks.every((c) => c.ok) ? 0 : 1);
}
