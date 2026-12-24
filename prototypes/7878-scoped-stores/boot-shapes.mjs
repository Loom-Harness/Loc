// The same comparison for shapes.ddd: a document aggregate, an event-sourced one,
// a fold and a query-time projection, for two tenants.
//   node boot-shapes.mjs <app dir> <database url> <port>
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const [dir, url, port] = process.argv.slice(2);
const pg = createRequire(join(dir, "package.json"))("pg");
const admin = new pg.Client({ connectionString: url.replace(/[^/]*$/, "postgres") });
await admin.connect();
const name = url.split("/").pop();
await admin.query(`drop database if exists "${name}" with (force)`);
await admin.query(`create database "${name}"`);
await admin.end();
let log = "";
const app = spawn(process.execPath, ["--import", "tsx", "host/index.ts"], { cwd: dir, env: { ...process.env, DATABASE_URL: url, PORT: port, DEV_AUTH: "1" } });
process.on("exit", () => app.kill("SIGKILL"));
process.on("SIGTERM", () => process.exit(1));
app.stdout.on("data", (d) => (log += d));
app.stderr.on("data", (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; !(await fetch(`http://localhost:${port}/ready`).then((r) => r.ok, () => false)); i++) {
  if (i > 100) throw new Error(`no start: ${log.slice(-2000)}`);
  await sleep(100);
}
const db = new pg.Client({ connectionString: url });
await db.connect();
const as = (id, tenantId) => Buffer.from(JSON.stringify({ id, tenantId, role: "clerk" })).toString("base64");
const call = async (who, method, path, body) => {
  const res = await fetch(`http://localhost:${port}/api${path}`, { method, headers: { "x-dev-claims": who, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
};
const ann = as("ann", "acme"), bob = as("bob", "globex");
const st = (r) => r.status;
const size = (r) => (Array.isArray(r.json) ? r.json : (r.json.items ?? [])).length;
const out = {};

// Document: the row filter runs on the loaded rows, not in SQL.
const cart = await call(ann, "POST", "/carts", { title: "A", total: 5 });
await call(bob, "POST", "/carts", { title: "B", total: 7 });
out.document = {
  own: st(await call(ann, "GET", `/carts/${cart.json.id}`)),
  other: st(await call(bob, "GET", `/carts/${cart.json.id}`)),
  otherUpdate: st(await call(bob, "POST", `/carts/${cart.json.id}/update`, { title: "stolen" })),
  update: st(await call(ann, "POST", `/carts/${cart.json.id}/update`, { title: "A2" })),
  lists: [size(await call(ann, "GET", "/carts")), size(await call(bob, "GET", "/carts"))],
  stored: (await db.query(`select data->>'title' t, data->>'tenantId' o, data->>'createdBy' c, data->>'updatedBy' u from shop.carts order by 1`)).rows,
};

// Query-time projections: one through the repository, one computed in SQL.
for (const [who, price] of [[ann, 3], [ann, 4], [bob, 10]]) await call(who, "POST", "/items", { sku: "s", price });
out.projections = {
  titles: [(await call(ann, "GET", "/projections/cart_titles")).json, (await call(bob, "GET", "/projections/cart_titles")).json],
  totals: [(await call(ann, "GET", "/projections/item_totals")).json, (await call(bob, "GET", "/projections/item_totals")).json],
};

// Event-sourced, and the row its events fold into.
const ledger = await call(ann, "POST", "/ledgers", { owner: "ann" });
const other = await call(bob, "POST", "/ledgers", { owner: "bob" });
const id = ledger.json.id;
const paid = st(await call(ann, "POST", `/ledgers/${id}/pay`, { amount: 5 }));
const otherPays = st(await call(bob, "POST", `/ledgers/${id}/pay`, { amount: 99 }));
// 12 at once on one stream: each either lands or answers 409, and none is lost.
const race = (await Promise.all(Array.from({ length: 12 }, () => call(ann, "POST", `/ledgers/${id}/pay`, { amount: 1 })))).map(st);
const landed = race.filter((s) => s < 300).length;
const seen = (await call(ann, "GET", `/ledgers/${id}`)).json;
let balance;
for (let i = 0; i < 50 && balance?.status !== 200; i++) {
  balance = await call(ann, "GET", `/projections/balance/${id}`);
  if (balance.status !== 200) await sleep(100);
}
await sleep(1500); // the relay's later folds
const events = (await db.query(`select count(*)::int n from books.books_events where stream_id = $1`, [id])).rows[0].n;
out.eventSourced = {
  paid, otherPays,
  raceOnly: race.every((s) => s < 300 || s === 409),
  paidMatchesLanded: seen.paid === 5 + landed,
  eventsMatchLanded: events === 2 + landed,
  otherReads: st(await call(bob, "GET", `/ledgers/${id}`)),
  lists: [size(await call(ann, "GET", "/ledgers")), size(await call(bob, "GET", "/ledgers"))],
  balance: st(balance),
  otherBalance: st(await call(bob, "GET", `/projections/balance/${id}`)),
};
void other;
// What the database logged as an error on our side.
out.errors = [...new Set([...log.matchAll(/"level":"error"[^\n]*"event":"(\w+)"/g)].map((m) => m[1]))];
if (process.env.KEEP_LOG) (await import("node:fs")).writeFileSync(process.env.KEEP_LOG, log);
console.log(JSON.stringify(out, null, 2));
await db.end();
process.exit(0);
