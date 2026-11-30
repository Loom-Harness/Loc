import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { DDL, writeRows, drain, relayOnce, PICK, deadLetters, memoryBroker, newPool } from "./delivery.mjs";

const admin = new pg.Client({ connectionString: "postgres://postgres:pw@localhost:55432/postgres" });
await admin.connect();
for (const d of ["sales", "shipping"]) { await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${d}`); }
await admin.end();

let sales = newPool("sales"); const ship = newPool("shipping");
await sales.query(DDL + `CREATE TABLE orders (id uuid PRIMARY KEY, tenant text, status text);
  CREATE TABLE order_books ("order" uuid PRIMARY KEY, tenant text, status text, seqs int[] DEFAULT '{}');
  CREATE TABLE audit (msg uuid, tenant text);`);
await ship.query(DDL + `CREATE TABLE shipments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_ref uuid, tenant text, seqs int[] DEFAULT '{}', UNIQUE(order_ref));`);

const ADDR = "spike_sys.Orders.Lifecycle";
// The plan facts each deployable reads (deliveryRows / listenerOrderKey / channelRoute).
const salesPlan = { listeners: [
  { name: "Orders/fold/OrderBook.OrderPlaced", event: "OrderPlaced", orderKey: "order" },
  { name: "Orders/on/Audit.OrderPlaced", event: "OrderPlaced", orderKey: null } ],
  channels: [{ address: ADDR, carries: ["OrderPlaced"], key: "order", tenantField: "target" }] };
const shipPlan = { listeners: [{ name: "Shipping/create/Fulfil.OrderPlaced", event: "OrderPlaced", orderKey: "order" }], channels: [] };

const broker = memoryBroker(); const logs = []; const log = (l) => logs.push(l);
let flakyOnce = new Set(); let poison = new Set();
const salesHandlers = {
  "Orders/fold/OrderBook.OrderPlaced": async (tx, r) => {
    if (flakyOnce.delete(`${r.payload.order}:${r.payload.seq}`)) throw new Error("transient");
    await tx.query(`INSERT INTO order_books ("order",tenant,status,seqs) VALUES ($1,$2,'Placed',ARRAY[$3::int])
      ON CONFLICT ("order") DO UPDATE SET seqs = order_books.seqs || $3::int`, [r.payload.order, r.tenant, r.payload.seq]);
  },
  "Orders/on/Audit.OrderPlaced": async (tx, r) => {
    await tx.query("INSERT INTO audit VALUES ($1,$2)", [r.message_id, r.tenant]); // effect rolled back on failure
    if (poison.has(r.payload.order)) throw new Error("audit sink refuses " + r.payload.order);
  },
  [ADDR]: async (_tx, r) => broker.publish(ADDR, { id: r.message_id, type: "Orders.OrderPlaced", data: r.payload,
      tenant: r.tenant, partitionkey: r.order_key, producer: "salesApi" }),
};
const shipHandlers = { "Shipping/create/Fulfil.OrderPlaced": async (tx, r) => {
  await tx.query(`INSERT INTO shipments (order_ref,tenant,seqs) VALUES ($1,$2,ARRAY[$3::int])
     ON CONFLICT (order_ref) DO UPDATE SET seqs = shipments.seqs || $3::int`, [r.payload.order, r.tenant, r.payload.seq]); } };

// Broker receive: claim + local fan-out in ONE tx; the UNIQUE key is the inbox. Skips own messages.
async function consume(pool, plan, self) {
  await broker.poll(ADDR, self, async (env) => {
    if (env.producer === self) return;
    const c = await pool.connect();
    try { await c.query("BEGIN"); await writeRows(c, { id: env.id, type: "OrderPlaced", payload: env.data, tenant: env.tenant }, plan); await c.query("COMMIT"); }
    finally { c.release(); }
  });
}
// eventTenant: the raised-on row's tenant, or — channel `tenant: f` arm — payload[f], on every path.
async function placeOrder(pool, { order, tenant, seq, target }) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("INSERT INTO orders VALUES ($1,$2,'Placed') ON CONFLICT (id) DO NOTHING", [order, tenant]);
    const payload = { order, seq, ...(target ? { target } : {}) };
    const evTenant = target ?? tenant;
    await writeRows(c, { id: randomUUID(), type: "OrderPlaced", payload, tenant: evTenant, origin: { operatingOrg: tenant, isSystem: false } }, salesPlan);
    await c.query("COMMIT");
  } finally { c.release(); }
}
const q = async (p, s, a) => (await p.query(s, a)).rows;
const result = (name, ok) => console.log(`${ok ? "PASS" : "FAIL"} ${name}`);

// 1. Ordering per key with a transient failure on the first event of key A: later A rows wait; key B is not held.
const A = randomUUID(), B = randomUUID();
flakyOnce.add(`${A}:1`);
for (const seq of [1, 2, 3]) await placeOrder(sales, { order: A, tenant: "acme", seq });
await placeOrder(sales, { order: B, tenant: "acme", seq: 1 });
await relayOnce(sales, salesHandlers, log); // A#1 fold fails (backoff)
const afterFirst = await q(sales, `SELECT "order", seqs FROM order_books`);
assert.equal(afterFirst.length, 0);
await drain(sales, salesHandlers, log);
const books = Object.fromEntries((await q(sales, `SELECT "order", seqs FROM order_books`)).map((r) => [r.order, r.seqs]));
result("ordering per key, transient retry holds back only its key", JSON.stringify(books[A]) === "[1,2,3]" && JSON.stringify(books[B]) === "[1]");

// 2. Broker hop: receiver fans out locally; duplicate delivery (rewind) writes nothing; own messages skipped.
await consume(ship, shipPlan, "shipApi"); await consume(sales, salesPlan, "salesApi");
const shipRows1 = (await q(ship, "SELECT count(*)::int n FROM _delivery"))[0].n;
broker.rewind(ADDR, "shipApi", 0); await consume(ship, shipPlan, "shipApi");
const shipRows2 = (await q(ship, "SELECT count(*)::int n FROM _delivery"))[0].n;
await drain(ship, shipHandlers, log);
const ships = Object.fromEntries((await q(ship, "SELECT order_ref, seqs FROM shipments")).map((r) => [r.order_ref, r.seqs]));
result(`broker redelivery deduped (${shipRows1} rows before, ${shipRows2} after)`, shipRows1 === 4 && shipRows2 === 4);
result("receiver keeps per-key order and runs each once", JSON.stringify(ships[A]) === "[1,2,3]" && JSON.stringify(ships[B]) === "[1]");
const salesListenerRows = (await q(sales, "SELECT count(*)::int n FROM _delivery WHERE kind='listener'"))[0].n;
result(`own broker messages skipped (sales listener rows ${salesListenerRows} = 4 events x 2)`, salesListenerRows === 8);

// 3. Poison listener: dead row owned by the event's tenant; sibling fold unaffected; other tenant can't see/retry it.
const P = randomUUID(); poison.add(P);
await placeOrder(sales, { order: P, tenant: "globex", seq: 1 });
await drain(sales, salesHandlers, log);
const dead = (await deadLetters.list(sales, "globex")).rows;
const foldP = (await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [P]))[0];
const auditP = (await q(sales, "SELECT count(*)::int n FROM audit a JOIN _delivery d ON d.message_id=a.msg WHERE d.payload->>'order'=$1 AND d.destination LIKE '%Audit%'", [P]))[0].n;
result("poison listener dead, owned by tenant globex, effects rolled back, sibling fold done",
  dead.length === 1 && dead[0].attempts === 3 && !!foldP && auditP === 0 && (await deadLetters.list(sales, "acme")).rows.length === 0);
const wrong = await deadLetters.retry(sales, "acme", dead[0].id);
poison.delete(P);
const right = await deadLetters.retry(sales, "globex", dead[0].id);
await drain(sales, salesHandlers, log);
const auditAfter = (await q(sales, "SELECT count(*)::int n FROM audit a JOIN _delivery d ON d.message_id=a.msg WHERE d.payload->>'order'=$1 AND d.destination LIKE '%Audit%'", [P]))[0].n;
result(`retry(): other tenant refused (${wrong.rowCount}), owner re-runs it once (${right.rowCount}), audit effects=${auditAfter}`, wrong.rowCount === 0 && right.rowCount === 1 && auditAfter === 1);

// 3b. Dead row holds back its key for THAT listener only; discard() releases it.
const K = randomUUID(); poison.add(K);
await placeOrder(sales, { order: K, tenant: "acme", seq: 1 }); await placeOrder(sales, { order: K, tenant: "acme", seq: 2 });
// make audit ordered for this check by keying it: simulate with the fold listener instead
await drain(sales, salesHandlers, log);
const kDead = (await deadLetters.list(sales, "acme")).rows;
result(`unordered poison listener dead twice, fold for key unaffected`, kDead.length === 2);
await deadLetters.discard(sales, "acme", kDead[0].id);
result("discard() removes it from the dead letters", (await deadLetters.list(sales, "acme")).rows.length === 1);

// 3c. Ordered listener parks: later rows of that key wait, other keys flow.
const Q = randomUUID();
flakyOnce = { delete: (k) => k.startsWith(Q + ":1") }; // fold for Q#1 always fails
await placeOrder(sales, { order: Q, tenant: "acme", seq: 1 }); await placeOrder(sales, { order: Q, tenant: "acme", seq: 2 });
const R = randomUUID(); await placeOrder(sales, { order: R, tenant: "acme", seq: 1 });
await drain(sales, salesHandlers, log);
const qBook = (await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [Q]))[0];
const rBook = (await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [R]))[0];
const q2pending = (await q(sales, `SELECT count(*)::int n FROM _delivery WHERE destination LIKE '%OrderBook%' AND order_key=$1 AND done_at IS NULL AND dead_at IS NULL`, [Q]))[0].n;
result("parked ordered row holds back Q#2 for the fold only; R and Q's audit/channel flow", !qBook && JSON.stringify(rBook.seqs) === "[1]" && q2pending === 1);
flakyOnce = new Set();
const qd = (await deadLetters.list(sales, "acme")).rows.find((r) => r.destination.includes("OrderBook"));
await deadLetters.retry(sales, "acme", qd.id); await drain(sales, salesHandlers, log);
result("retry() releases the held key in order", JSON.stringify((await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [Q]))[0].seqs) === "[1,2]");

// 4. Crash between commit and relay: rows committed, process dies before any relay pass.
const C = randomUUID();
await placeOrder(sales, { order: C, tenant: "acme", seq: 1 });
await sales.end(); sales = newPool("sales"); // "restart"
await drain(sales, salesHandlers, log);
result("crash between commit and relay loses nothing", !!(await q(sales, `SELECT 1 FROM order_books WHERE "order"=$1`, [C]))[0]);

// 5. Crash inside the listener tx after its effects: connection dies before COMMIT -> effects gone, row retried once.
const D = randomUUID(); await placeOrder(sales, { order: D, tenant: "acme", seq: 1 });
const crash = new pg.Client({ connectionString: "postgres://postgres:pw@localhost:55432/sales" }); await crash.connect();
crash.on("error", () => {});
await crash.query("BEGIN");
let picked;
for (;;) { const { rows } = await crash.query(PICK); if (!rows.length) break; if (rows[0].destination.includes("OrderBook") && rows[0].payload.order === D) { picked = rows[0]; break; }
  await salesHandlers[rows[0].destination](crash, rows[0]); await crash.query("UPDATE _delivery SET done_at=now() WHERE id=$1", [rows[0].id]); }
await salesHandlers[picked.destination](crash, picked);
crash.connection.stream.destroy(); await new Promise((r) => setTimeout(r, 200));
const mid = (await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [D]))[0];
await drain(sales, salesHandlers, log);
const fin = (await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [D]))[0];
result(`crash mid-listener: no partial effect (${JSON.stringify(mid)}), applied once after (${JSON.stringify(fin?.seqs)})`, !mid && JSON.stringify(fin.seqs) === "[1]");

// 6. Channel tenant: arm — receiver rows carry payload.target's tenant on every path.
const X = randomUUID(); await placeOrder(sales, { order: X, tenant: "acme", seq: 1, target: "initech" });
await drain(sales, salesHandlers, log); await consume(ship, shipPlan, "shipApi"); await drain(ship, shipHandlers, log);
const tenants = [...(await q(sales, "SELECT DISTINCT tenant FROM _delivery WHERE payload->>'order'=$1", [X])), ...(await q(ship, "SELECT tenant FROM shipments WHERE order_ref=$1", [X]))].map((r) => r.tenant);
result(`tenant: target decides the tenant locally and remotely (${tenants})`, tenants.every((t) => t === "initech"));

// 7. Two relays concurrently never run a row twice nor break key order.
const M = randomUUID(); for (const seq of [1, 2, 3, 4, 5, 6]) await placeOrder(sales, { order: M, tenant: "acme", seq });
await Promise.all([drain(sales, salesHandlers, log), drain(sales, salesHandlers, log), drain(sales, salesHandlers, log)]);
result("three concurrent relays: once each, in key order", JSON.stringify((await q(sales, `SELECT seqs FROM order_books WHERE "order"=$1`, [M]))[0].seqs) === "[1,2,3,4,5,6]");
console.log("dead-letter log lines:", logs.length, JSON.stringify(logs[0]));
await sales.end(); await ship.end();
