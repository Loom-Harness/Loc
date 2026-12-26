// `npm run db:migrate` on a deployable with two databases, checked against what
// the server's own boot makes of two empty ones (docs/migrations.md): each
// database holds the same tables either way, and a missing address changes
// nothing.  Run on both node adapters, over the `several-databases` fixture.
//
// Needs Postgres at DATABASE_URL, where it creates databases of its own;
// `run-mikroorm.mjs` runs it after its cases, because that leg has one.
//
//   node db-migrate.mjs     (from test/behavioral)

import { startMockIssuer } from "./oidc-mock.mjs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const ADMIN_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
const PORT = Number(process.env.DB_MIGRATE_PORT ?? "8132");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const urlOf = (name) => Object.assign(new URL(ADMIN_URL), { pathname: `/${name}` }).toString();

async function query(url, text) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text)).rows;
  } finally {
    await c.end();
  }
}

/** Every table of a database, schema-qualified. */
const tablesOf = async (name) =>
  (await query(urlOf(name), "select schemaname || '.' || tablename as t from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1")).map((r) => r.t);

async function runOn(persistence) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name: `${persistence}: ${name}`, ok: !!ok, detail });
  const dir = mkdtempSync(join(tmpdir(), "loom-db-migrate-"));
  const dbs = { cli: ["db_migrate_cli_0", "db_migrate_cli_1"], boot: ["db_migrate_boot_0", "db_migrate_boot_1"] };
  const drop = async () => {
    for (const n of [...dbs.cli, ...dbs.boot]) await query(ADMIN_URL, `drop database if exists ${n} with (force)`);
  };
  let server;
  try {
    await drop();
    for (const n of [...dbs.cli, ...dbs.boot]) await query(ADMIN_URL, `create database ${n}`);
    const src = join(dir, "system.ddd");
    const clause = persistence === "mikroorm" ? "node { persistence: mikroorm }" : "node";
    writeFileSync(src, readFileSync(join(REPO, "test/fixtures/corpus/several-databases.ddd"), "utf8").replaceAll("__PLATFORM__", clause));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", dir], { stdio: "pipe" });
    const cwd = join(dir, "shop");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd, stdio: "pipe" });
    execFileSync("npm", ["run", "build"], { cwd, stdio: "pipe" });
    // The variables naming the databases, as the app reads them.
    const urls = [...readFileSync(join(cwd, "platform/databases.ts"), "utf8").matchAll(/, url: "([^"]+)"/g)].map((m) => m[1]);
    check("the fixture has two databases", urls.length === 2, urls);
    const envOf = (names) => ({ ...process.env, MIGRATOR_DATABASE_URL: "", PORT: String(PORT), ...Object.fromEntries(urls.map((u, i) => [u, urlOf(names[i])])) });
    const migrate = (env) => spawnSync("npm", ["run", "db:migrate"], { cwd, env, encoding: "utf8", timeout: 60_000 });

    const partial = envOf(dbs.cli);
    delete partial[urls[1]];
    const refused = migrate(partial);
    check("without the second address it refuses, and migrates neither",
      refused.status !== 0 && refused.stderr.includes(urls[1]) && (await tablesOf(dbs.cli[0])).length === 0, refused);

    const ran = migrate(envOf(dbs.cli));
    server = spawn("node", ["dist/index.js"], { cwd, env: envOf(dbs.boot), stdio: "ignore" });
    for (let i = 0; i < 200 && server.exitCode === null; i++) {
      if (await fetch(`http://127.0.0.1:${PORT}/ready`).then((r) => r.ok, () => false)) break;
      await sleep(100);
    }
    const found = { cli: [], boot: [] };
    for (const side of ["cli", "boot"]) for (const n of dbs[side]) found[side].push(await tablesOf(n));
    check("each database holds what the server's boot gives it",
      ran.status === 0 && found.boot.every((t) => t.length > 0) && JSON.stringify(found.cli) === JSON.stringify(found.boot), { ran, found });
    const again = migrate(envOf(dbs.cli));
    check("run again, it changes nothing", again.status === 0 && JSON.stringify(await tablesOf(dbs.cli[1])) === JSON.stringify(found.cli[1]), again);
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : err}\n${err?.stdout ?? ""}${err?.stderr ?? ""}`);
  } finally {
    if (server && server.exitCode === null) {
      const gone = new Promise((r) => server.once("exit", r));
      server.kill("SIGKILL");
      await gone;
    }
    await drop().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
  return checks;
}

export async function runDbMigrateChecks() {
  return [...(await runOn("drizzle")), ...(await runOn("mikroorm"))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runDbMigrateChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} db:migrate checks passed`);
  process.exit(failed === 0 ? 0 : 1);
}
