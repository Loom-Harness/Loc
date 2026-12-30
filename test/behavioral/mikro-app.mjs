// One generated app, on `persistence: mikroorm` unless told otherwise, booted as
// its own process on a real Postgres, for the checks that need SQL beside HTTP.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { resetDatabase } from "./cases.mjs";
import { stopServer, waitForPort, waitForPortFree } from "./proc.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Generate the model at `model` with its node deployable `d` on `persistence`, boot
 *  it and hand `body` the ways in: SQL, HTTP, the server's log so far, the app's
 *  npm scripts, and a way to start another version of the app on the same database;
 *  returns the checks `body` made.  The schemas of
 *  the database are dropped first.  `hatches(out)` writes the hand-written files the
 *  model needs before it is generated. */
export async function runOnMikroApp({ model, databaseUrl, port, persistence = "mikroorm", hatches }, body) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-mikro-app-"));
  const servers = [];
  let client;
  let serverLog = "";
  /** The app of `text` in `dir`, ready to start. */
  const installed = (text, dir) => {
    const source = text.replace("platform: __PLATFORM__", "platform: node");
    const forced = source.replace("platform: node", `platform: node { persistence: ${persistence} }`);
    if (forced === source) throw new Error(`${model} has no \`platform: node\` to force ${persistence} onto`);
    const src = join(dir, "system.ddd");
    mkdirSync(dir, { recursive: true });
    writeFileSync(src, withAuthBlock(forced));
    hatches?.(join(dir, "out"));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(dir, "out")], { stdio: "pipe" });
    const deplDir = join(dir, "out", "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deplDir, stdio: "pipe" });
    return deplDir;
  };
  /** Start the app in `deplDir`; returns its process once it listens on `at`. */
  const started = async (deplDir, at) => {
    await waitForPortFree(at);
    const server = spawn("npm", ["run", "dev"], {
      cwd: deplDir,
      stdio: "pipe",
      detached: true,
      env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(at) },
    });
    servers.push(server);
    server.stdout.on("data", (d) => { serverLog += d; });
    server.stderr.on("data", (d) => { serverLog += d; });
    const exited = new Promise((_, rej) => server.on("exit", (code) => rej(new Error(`the server exited early (code ${code})`))));
    exited.catch(() => {});
    await Promise.race([waitForPort(at, 90_000), exited]);
    return server;
  };
  try {
    const text = readFileSync(model, "utf8");
    const deplDir = installed(text, genDir);
    await resetDatabase(databaseUrl);
    const main = await started(deplDir, port);
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();

    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const send = async (who, method, path, payload, at = port) => {
      const r = await fetch(`http://127.0.0.1:${at}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: who },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const ok = async (who, method, path, payload) => {
      const r = await send(who, method, path, payload);
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    /** One of the app's operator jobs, run to its end. */
    const job = (script, ...args) => {
      const r = spawnSync("npm", ["run", "--silent", script, "--", ...args], {
        cwd: deplDir,
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: databaseUrl },
      });
      return { status: r.status, out: r.stdout, err: r.stderr };
    };
    /** Another version of the app, `edit`ed out of the model, on the same database; and
     *  how a version stops. */
    const version = async (name, edit, at) => started(installed(edit(text), join(genDir, name)), at);
    await body({ check, q, send, ok, job, log: () => serverLog, version, main, stop: stopServer });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : String(err)}\n${serverLog.slice(-2000)}`);
  } finally {
    await client?.end();
    for (const server of servers) await stopServer(server);
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

/** Print the checks; true when every one passed. */
export function reportChecks(checks) {
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}\n`);
  }
  return checks.length > 0 && checks.every((c) => c.ok);
}
