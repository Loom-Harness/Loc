// One generated app, on `persistence: mikroorm` unless told otherwise, booted as
// its own process on a real Postgres, for the checks that need SQL beside HTTP.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { resetDatabase } from "./cases.mjs";
import { stopServer, waitForPort, waitForPortFree } from "./proc.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Generate the model at `model` with its node deployable `d` on `persistence`, boot
 *  it and hand `body` the ways in: SQL, HTTP, the server's log so far, and the app's
 *  npm scripts; returns the checks `body` made.  The schemas of
 *  the database are dropped first. */
export async function runOnMikroApp({ model, databaseUrl, port, persistence = "mikroorm" }, body) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-mikro-app-"));
  let server;
  let client;
  let serverLog = "";
  try {
    const source = readFileSync(model, "utf8").replace("platform: __PLATFORM__", "platform: node");
    const forced = source.replace("platform: node", `platform: node { persistence: ${persistence} }`);
    if (forced === source) throw new Error(`${model} has no \`platform: node\` to force ${persistence} onto`);
    const src = join(genDir, "system.ddd");
    writeFileSync(src, withAuthBlock(forced));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(genDir, "out")], { stdio: "pipe" });
    const deplDir = join(genDir, "out", "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deplDir, stdio: "pipe" });
    await resetDatabase(databaseUrl);
    await waitForPortFree(port);
    server = spawn("npm", ["run", "dev"], {
      cwd: deplDir,
      stdio: "pipe",
      detached: true,
      env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port) },
    });
    server.stdout.on("data", (d) => { serverLog += d; });
    server.stderr.on("data", (d) => { serverLog += d; });
    const exited = new Promise((_, rej) => server.on("exit", (code) => rej(new Error(`the server exited early (code ${code})`))));
    exited.catch(() => {});
    await Promise.race([waitForPort(port, 90_000), exited]);
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();

    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const send = async (who, method, path, payload) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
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
    await body({ check, q, send, ok, job, log: () => serverLog });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : String(err)}\n${serverLog.slice(-2000)}`);
  } finally {
    await client?.end();
    await stopServer(server);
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
