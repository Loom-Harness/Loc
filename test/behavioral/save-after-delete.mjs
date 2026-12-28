// A row whose delete was answered stays deleted (`save-after-delete.ddd`): a
// request that loaded the row before the delete and saves it after must not
// insert it again.  Per way a repository saves:
//
//   in turn     load, delete by another repository, save: the save is refused, a
//               versioned one as a conflict, any other as not found, and neither
//               the row nor a part of it is back
//   new row     a row just saved, deleted elsewhere and saved again, likewise
//   at once     (Postgres) one DELETE and three operations over HTTP, half of them
//               over a second connection: no row whose delete answered 204 is read
//               again, and no request answers a 500
//
//   node save-after-delete.mjs              drizzle, on PGlite: `in turn`, `new row`
//   node save-after-delete.mjs --postgres   both adapters, on the Postgres at
//                                           DATABASE_URL, whose schemas are dropped first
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

/** Aggregate → the table of its parts, if any. */
const SHAPES = {
  Versioned: null,
  VersionedBox: "notes",
  VersionedDocument: null,
  VersionedEmbedded: null,
  Plain: null,
  PlainStamped: null,
  PlainBox: "marks",
  PlainBare: "dots",
  PlainList: null,
  PlainDocument: null,
  PlainEmbedded: null,
  Guarded: null,
};

/** The create body of a shape that takes something other than its name alone. */
const CREATED = { PlainBare: {}, PlainList: { name: "a", others: [] } };

/** How each database is opened: two handles, `replicas`, as source of the bundle. */
export const OPENED = {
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
  const close = () => Promise.all(orms.map((orm) => orm.close(true)));`,
  }),
};

const stem = (name) => name[0].toLowerCase() + name.slice(1);

const entrySource = (dir, database) => {
  const { imports, open } = OPENED[database](dir);
  return `
${imports}
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { ambientWork } from ${J(join(dir, "platform/ambient-work.ts"))};
import { pass as mark } from ${J(join(dir, "platform/gate.ts"))};
import { unboundedWork } from ${J(join(dir, "platform/work.ts"))};
${Object.keys(SHAPES)
  .map((n) => `import { ${n} } from ${J(join(dir, `bank/${stem(n)}.ts`))};\nimport { ${n}Repository } from ${J(join(dir, `bank/${stem(n)}.repository.ts`))};`)
  .join("\n")}

// A row as its gates module marks it, for a store without an entry.
const pass = (row, as) => mark(unboundedWork(null, () => null, null), row, as);

export async function run() {
  const checks = [];
  ${open}
  try {
    const events = { dispatch: async () => {} };
    const shapes = { ${Object.keys(SHAPES).map((n) => `${n}: [${n}, ${n}Repository, ${n.startsWith("Versioned")}]`).join(", ")} };
    for (const [name, [Row, Repository, versioned]] of Object.entries(shapes)) {
      const [here, there] = replicas.map((db) => new Repository(ambientWork(db, events)));
      const refused = async (row) => {
        const error = await here.save(pass(row, "changed")).then(() => "saved", (e) => e.constructor.name + ": " + e.message);
        return { error, back: (await there.findById(row.id)) !== null };
      };
      // The words of a load that finds nothing, or of a stale write.
      const ok = (row, got) =>
        !got.back && (versioned ? got.error.startsWith("ConcurrencyError: ") : got.error === "AggregateNotFoundError: " + name + " " + row.id + " not found");
      const fresh = () => Row.create({ name: "a", others: [] });

      const first = fresh();
      await here.insert(pass(first, "new"));
      const loaded = await here.findById(first.id);
      loaded.touch();
      await there.remove(pass(first, "removed"));
      const inTurn = await refused(loaded);
      checks.push({ name: "in turn: " + name, ok: ok(first, inTurn), detail: inTurn });

      const again = fresh();
      await here.insert(pass(again, "new"));
      await there.remove(pass(again, "removed"));
      again.touch();
      const newRow = await refused(again);
      checks.push({ name: "new row: " + name, ok: ok(again, newRow), detail: newRow });

      // A row nobody deleted still saves, twice.
      const kept = fresh();
      await here.insert(pass(kept, "new"));
      kept.touch();
      await here.save(pass(kept, "changed"));
      const stored = await there.findById(kept.id);
      stored.touch();
      await there.save(pass(stored, "changed"));
      checks.push({ name: "kept: " + name, ok: (await here.findById(kept.id)) !== null });
    }
    if (${database !== "pglite"}) {
      const CREATED = ${J(CREATED)};
      const apps = replicas.map((db) => createApp(db));
      const call = (i, method, path, body) =>
        apps[i % 2].fetch(new Request("http://x/api/" + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }));
      const paths = ${J(Object.keys(SHAPES))}.map((n) => [n, PATHS[n]]);
      for (const [name, path] of paths) {
        const codes = {};
        let back = 0;
        let deleted = 0;
        for (let i = 0; i < 30; i++) {
          const made = await call(0, "POST", path, CREATED[name] ?? { name: "a" });
          if (made.status >= 300) throw new Error(name + ": " + made.status + " " + (await made.text()));
          const { id } = await made.json();
          const answers = await Promise.all([1, 2, 3, 4].map((k) => (k === 2 ? call(k, "DELETE", path + "/" + id) : call(k, "POST", path + "/" + id + "/touch", {}))));
          for (const a of answers) codes[a.status] = (codes[a.status] ?? 0) + 1;
          if (answers[1].status !== 204) continue;
          deleted++;
          if ((await call(0, "GET", path + "/" + id)).status !== 404) back++;
        }
        const strange = Object.keys(codes).filter((c) => !["204", "404", "409"].includes(c));
        checks.push({ name: "at once: " + name, ok: back === 0 && deleted > 0 && strange.length === 0, detail: { deleted, back, codes } });
      }
    }
  } catch (err) {
    checks.push({ name: "harness", ok: false, detail: err instanceof Error ? err.stack : String(err) });
  } finally {
    await close();
  }
  return checks;
}
`;
};

async function check(database) {
  const mikro = database === "mikroorm";
  const work = join(HERE, ".work", "save-after-delete");
  mkdirSync(work, { recursive: true });
  const genDir = mkdtempSync(join(tmpdir(), "loom-save-after-delete-"));
  try {
    const model = readFileSync(join(HERE, "save-after-delete.ddd"), "utf8");
    const src = join(genDir, "system.ddd");
    writeFileSync(src, mikro ? model.replace("platform: node", "platform: node { persistence: mikroorm }") : model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "d");
    // The harness installs drizzle and PGlite; MikroORM is the generated project's.
    if (mikro) execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
    if (database !== "pglite") await resetDatabase(process.env.DATABASE_URL);
    // Each aggregate's collection path, as its repository's table is named.
    const served = Object.keys(JSON.parse(readFileSync(join(genDir, "contracts/d.openapi.json"), "utf8")).paths);
    const paths = Object.fromEntries(
      Object.keys(SHAPES).map((n) => {
        const plural = model.match(new RegExp(`term ${n} \\{ plural: (\\w+) \\}`))[1].replace(/(?<!^)([A-Z])/g, "_$1").toLowerCase();
        const path = served.find((p) => p === `/api/${plural}` || p === `/${plural}`);
        if (!path) throw new Error(`no route for ${n}: ${served.join(" ")}`);
        return [n, plural];
      }),
    );
    const at = mikro ? dir : work;
    const entry = join(at, "deletes-entry.mts");
    const bundle = join(at, `deletes-${database}-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(dir, database).replace("PATHS[n]", `(${J(paths)})[n]`));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return (await run()).map((c) => ({ ...c, name: `${database}: ${c.name}` }));
    } finally {
      process.chdir(cwd);
    }
  } catch (err) {
    return [{ name: `${database}: harness`, ok: false, detail: err instanceof Error ? err.stack : String(err) }];
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks on drizzle over PGlite. */
export const runSaveAfterDeleteChecks = () => check("pglite");

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export async function runSaveAfterDeleteChecksOnPostgres({ databaseUrl }) {
  process.env.DATABASE_URL = databaseUrl;
  return [...(await check("drizzle")), ...(await check("mikroorm"))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--postgres")
    ? await runSaveAfterDeleteChecksOnPostgres({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runSaveAfterDeleteChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`}`);
  process.exit(checks.length > 0 && checks.every((c) => c.ok) ? 0 : 1);
}
