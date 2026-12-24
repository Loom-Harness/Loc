// Folds of one projection row that run at once, each kept
// (`projection-store-builder.ts`): a fold computes from the row it reads, so two
// that read the same version would keep only the later write.
//
// Every order raises four events; its four folds run together, half of them over
// a second connection, as deliveries by different routes or to different replicas
// do.  Each counter then reads what a one-by-one delivery gives:
//
//   claiming    one of the events rides a durable channel, so the folds take
//               their event ids to the inbox; each event is also delivered
//               twice and counts once
//   plain       no event is durable, so no fold claims anything
//
//   node fold-concurrency.mjs              drizzle, on PGlite: one session, so it
//                                          shows only that a fold is one transaction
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

export async function run() {
  ${open}
  try {
    const folds = [P.foldKeptIntoBoard, P.foldPackedIntoBoard, P.foldPaidIntoBoard, P.foldSentIntoBoard];
    const orders = Array.from({ length: ${ORDERS} }, () => randomUUID());
    const place = async (order) => {
      const events = folds.map(() => ({ order, price: new Decimal("1.25")${claiming ? ", __eventId: randomUUID()" : ""} }));
      const deliver = (shift) => folds.map((fold, i) => fold(replicas[(i + shift) % 2], events[i]));
      await Promise.all([...deliver(0)${claiming ? ", ...deliver(1)" : ""}]);
    };
    // Twice per order: the first round starts the row, the second continues it.
    for (const order of orders) {
      await place(order);
      await place(order);
    }
    const [sums] = await q(
      "select count(*)::int as rows, sum(kept)::int as kept, sum(packed)::float8 as packed, sum(paid)::int as paid, sum(sent)::int as sent from shop.boards",
    );
    return sums;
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
  const want = { rows: ORDERS, kept: 2 * ORDERS, packed: 2.5 * ORDERS, paid: 2 * ORDERS, sent: 2 * ORDERS };
  for (const claiming of [true, false]) {
    const genDir = mkdtempSync(join(tmpdir(), "loom-fold-concurrency-"));
    const name = `${database}: ${claiming ? "claiming" : "plain"} folds of one row at once are each kept`;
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
        checks.push({ name, ok: J(got) === J(want), detail: { got, want } });
      } finally {
        process.chdir(cwd);
      }
    } catch (err) {
      checks.push({ name, ok: false, detail: err instanceof Error ? err.stack : String(err) });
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
