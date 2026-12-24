// A keyed request to a handler that declares `isolation(serializable)`, booted
// on a real Postgres with each node persistence adapter (two requests at once
// need two connections, which PGlite does not have).  Two requests with
// different keys update one row at once:
//
//   level        the handler's writes run at `serializable` inside the key's
//                transaction                        → the level the route declares
//   refused      one of the two is refused and answers 500, its key unused
//   retried      the same key then runs again and applies once
//   replayed     the winner's key replays without running
//
//   DATABASE_URL=… node keyed-isolation.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus, so the MikroORM leg gates it.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { stopServer, waitForPort } from "./proc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const FIXTURE = join(REPO, "test", "fixtures", "corpus", "workflow-block-transaction.ddd");

/** A port nothing is listening on. */
const probePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

async function query(url, text) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text)).rows;
  } finally {
    await client.end();
  }
}

/** An empty database beside `url`'s, so no earlier case's tables are in it. */
async function freshDatabase(url, name) {
  await query(url, `drop database if exists ${name} with (force)`);
  await query(url, `create database ${name}`);
  const own = new URL(url);
  own.pathname = `/${name}`;
  return own.toString();
}

async function checkAdapter(databaseUrl, persistence) {
  const results = [];
  const check = (name, ok, detail) => results.push({ name: `${persistence}: ${name}`, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-keyed-iso-"));
  let server;
  try {
    const source = readFileSync(FIXTURE, "utf8").replace(
      /__PLATFORM__/,
      persistence === "mikroorm" ? "node { persistence: mikroorm }" : "node",
    );
    const src = join(genDir, "system.ddd");
    writeFileSync(src, source);
    const out = join(genDir, "out");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", out], { stdio: "pipe" });
    const deployable = join(out, "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deployable, stdio: "pipe" });
    const url = await freshDatabase(databaseUrl, `keyed_iso_${persistence}`);
    const port = await probePort();
    server = spawn("npm", ["run", "dev"], {
      cwd: deployable,
      stdio: "pipe",
      detached: true,
      env: { ...process.env, DATABASE_URL: url, PORT: String(port) },
    });
    let log = "";
    server.stdout.on("data", (d) => { log += d; });
    server.stderr.on("data", (d) => { log += d; });
    await waitForPort(port, 90_000);

    const api = `http://127.0.0.1:${port}/api`;
    const post = async (path, body, key) => {
      const res = await fetch(api + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.text() };
    };
    const created = await post("/accounts", { name: "a", bal: 0 });
    const id = JSON.parse(created.body).id;
    // Records the level each update runs at, and holds the row long enough for
    // the two requests to overlap.
    await query(url, `create table ledger.seen(level text);
      create function ledger.stamp() returns trigger language plpgsql as $f$ begin
        insert into ledger.seen values (current_setting('transaction_isolation'));
        perform pg_sleep(1); return new; end $f$;
      create trigger stamp before update on ledger.accounts for each row execute function ledger.stamp()`);
    const balance = async () => (await query(url, "select bal from ledger.accounts"))[0].bal;
    const reserve = (key) => post(`/reserve/${id}`, { n: 1 }, key);

    const [a, b] = await Promise.all([reserve("a"), reserve("b")]);
    const statuses = [a.status, b.status].sort();
    check("refused: one of two concurrent serializable requests answers 500", statuses[0] === 200 && statuses[1] === 500 && (await balance()) === 1, { a, b, log: log.slice(-1500) });
    const [winner, loser] = a.status === 200 ? ["a", "b"] : ["b", "a"];
    const won = a.status === 200 ? a : b;
    const retried = await reserve(loser);
    check("retried: the refused request's key runs again and applies once", retried.status === 200 && (await balance()) === 2, { retried });
    const replayed = await reserve(winner);
    check("replayed: the winner's key answers the first answer and runs nothing", replayed.status === 200 && replayed.body === won.body && (await balance()) === 2, { replayed, won });
    const levels = (await query(url, "select distinct level from ledger.seen")).map((r) => r.level);
    check("level: every keyed write ran serializable", levels.length === 1 && levels[0] === "serializable", { levels });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    if (server) await stopServer(server);
    rmSync(genDir, { recursive: true, force: true });
  }
  return results;
}

/** The checks for both adapters, against the server `databaseUrl` names. */
export async function runKeyedIsolationChecks(databaseUrl) {
  return [...(await checkAdapter(databaseUrl, "drizzle")), ...(await checkAdapter(databaseUrl, "mikroorm"))];
}

/** Print the checks; returns how many failed. */
export async function reportKeyedIsolation(databaseUrl) {
  const checks = await runKeyedIsolationChecks(databaseUrl);
  process.stdout.write("\n▶ keyed-isolation\n");
  for (const c of checks) process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
  return checks.filter((c) => !c.ok).length;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportKeyedIsolation(url)) === 0 ? 0 : 1);
}
