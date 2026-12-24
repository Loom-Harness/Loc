// Boots one generated app on a fresh database and answers what a scenario needs.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The `x-dev-claims` header of a caller. */
export const as = (id, tenantId, role = "clerk") => Buffer.from(JSON.stringify({ id, tenantId, role })).toString("base64");

export async function boot(dir, url, port) {
  const pg = createRequire(join(dir, "package.json"))("pg");
  const admin = new pg.Client({ connectionString: url.replace(/[^/]*$/, "postgres") });
  await admin.connect();
  const name = url.split("/").pop();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
  await admin.end();
  const state = { log: "" };
  const app = spawn(process.execPath, ["--import", "tsx", "host/index.ts"], {
    cwd: dir,
    env: { ...process.env, DATABASE_URL: url, PORT: port, DEV_AUTH: "1", LOG_LEVEL: "info" },
  });
  process.on("exit", () => app.kill("SIGKILL"));
  process.on("SIGTERM", () => process.exit(1));
  app.stdout.on("data", (d) => (state.log += d));
  app.stderr.on("data", (d) => (state.log += d));
  for (let i = 0; !(await fetch(`http://localhost:${port}/ready`).then((r) => r.ok, () => false)); i++) {
    if (i > 100) throw new Error(`no start: ${state.log.slice(-2000)}`);
    await sleep(100);
  }
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const call = async (who, method, path, body, headers = {}) => {
    const res = await fetch(`http://localhost:${port}/api${path}`, {
      method,
      headers: { "x-dev-claims": who, ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
  const finish = async (out) => {
    if (process.env.KEEP_LOG) (await import("node:fs")).writeFileSync(process.env.KEEP_LOG, state.log);
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  };
  return { db, call, state, finish };
}
