// What the explicit work costs: today's app and the converted one, booted side
// by side, asked for the same thing in turns so machine noise hits both.
//   node cost.mjs <today dir> <converted dir> <pg url without db>
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const [today, converted, server] = process.argv.slice(2);
const pg = createRequire(join(today, "package.json"))("pg");
const admin = new pg.Client({ connectionString: `${server}/postgres` });
await admin.connect();
const who = Buffer.from(JSON.stringify({ id: "ann", tenantId: "acme", role: "clerk" })).toString("base64");
const headers = { "x-dev-claims": who, "content-type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const apps = [];
process.on("exit", () => apps.forEach((a) => a.proc.kill("SIGKILL")));
for (const [i, [name, dir]] of [["today", today], ["converted", converted]].entries()) {
  const db = `cost_${name}`;
  await admin.query(`drop database if exists ${db} with (force)`);
  await admin.query(`create database ${db}`);
  const port = 4501 + i;
  const proc = spawn(process.execPath, ["--import", "tsx", "host/index.ts"], { cwd: dir, stdio: "ignore", env: { ...process.env, DATABASE_URL: `${server}/${db}`, PORT: port, DEV_AUTH: "1", LOG_LEVEL: "silent" } });
  apps.push({ name, proc, base: `http://localhost:${port}/api`, db });
}
for (const a of apps) {
  while (!(await fetch(`${a.base.slice(0, -4)}/ready`).then((r) => r.ok, () => false))) await sleep(100);
  a.id = (await (await fetch(`${a.base}/orders`, { method: "POST", headers, body: '{"code":"x","owner":"o"}' })).json()).id;
}
const requests = {
  "GET one order": (a) => fetch(`${a.base}/orders/${a.id}`, { headers }).then((r) => r.text()),
  "POST an order": (a) => fetch(`${a.base}/orders`, { method: "POST", headers, body: '{"code":"x","owner":"o"}' }).then((r) => r.text()),
  "POST /place (3 nested sends)": (a) => fetch(`${a.base}/place`, { method: "POST", headers, body: '{"code":"x","partner":"globex","reject":false}' }).then((r) => r.text()),
};
for (const [name, send] of Object.entries(requests)) {
  const took = new Map(apps.map((a) => [a.name, []]));
  for (const a of apps) for (let i = 0; i < 300; i++) await send(a); // warm up
  for (let round = 0; round < 1500; round++)
    for (const a of round % 2 ? apps : [...apps].reverse()) {
      const from = performance.now();
      await send(a);
      took.get(a.name).push(performance.now() - from);
    }
  const at = (n, q) => took.get(n).sort((x, y) => x - y)[Math.floor(took.get(n).length * q)].toFixed(2);
  console.log(`${name}: median ${at("today", 0.5)} -> ${at("converted", 0.5)} ms, p95 ${at("today", 0.95)} -> ${at("converted", 0.95)} ms`);
}
await admin.end();
process.exit(0);
