// Boots one generated app on a real Postgres, sends it the same requests as the
// other apps get, and prints what it answered and what it stored as JSON.
//   node boot.mjs <app dir> <database url> <port>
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
process.on("exit", () => app?.kill("SIGKILL"));
process.on("SIGTERM", () => process.exit(1));
var app = spawn(process.execPath, ["--import", "tsx", "host/index.ts"], {
  cwd: dir,
  env: { ...process.env, DATABASE_URL: url, PORT: port, DEV_AUTH: "1", LOG_LEVEL: "info" },
});
app.stdout.on("data", (d) => (log += d));
app.stderr.on("data", (d) => (log += d));
const base = `http://localhost:${port}/api`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; ; i++) {
  const up = await fetch(`http://localhost:${port}/ready`).then((r) => r.ok, () => false);
  if (up) break;
  if (i > 100) throw new Error(`no start: ${log.slice(-2000)}`);
  await sleep(100);
}
const db = new pg.Client({ connectionString: url });
await db.connect();

const as = (id, tenantId, role = "clerk") =>
  Buffer.from(JSON.stringify({ id, tenantId, role })).toString("base64");
const call = async (who, method, path, body, headers = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { "x-dev-claims": who, ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
};
const one = async (sql, ...args) => (await db.query(sql, args)).rows;
const notes = async (like) =>
  (await one(`select text, tenant_id, created_by from sales.notes where text like $1 order by text, tenant_id`, like))
    .map((r) => `${r.text} | ${r.tenant_id} | ${r.created_by}`);
const orders = async (like) =>
  (await one(`select code, tenant_id, created_by, updated_by, closed from sales.orders where code like $1 order by code`, like))
    .map((r) => `${r.code} | ${r.tenant_id} | ${r.created_by} | ${r.updated_by} | ${r.closed}`);
const settled = async () => {
  for (let i = 0; i < 60; i++) {
    const [{ n }] = await one(`select count(*)::int n from d.__outbox where dispatched_at is null and dead_at is null and type = 'OrderPlaced'`);
    if (n === 0) return;
    await sleep(100);
  }
  throw new Error("the outbox did not drain");
};

const ann = as("ann", "acme"), bob = as("bob", "globex"), jan = as("jan", "acme", "janitor");
const out = {};
const st = (r) => r.status;

// Two tenants.
const a = await call(ann, "POST", "/orders", { code: "A-1", owner: "ann" });
out.isolation = {
  own: st(await call(ann, "GET", `/orders/${a.json.id}`)),
  other: st(await call(bob, "GET", `/orders/${a.json.id}`)),
  otherUpdate: st(await call(bob, "POST", `/orders/${a.json.id}/update`, { owner: "bob" })),
  otherList: (await call(bob, "GET", "/orders")).json.total,
  signedOut: st(await call("bad", "GET", "/orders")),
  foreignSwitch: st(await call(ann, "GET", "/orders", undefined, { "x-tenant-context": "globex" })),
};

// 200 requests at once, two tenants interleaved: each lists only its own.
const many = await Promise.all(
  Array.from({ length: 200 }, async (_, i) => {
    const [who, tenant] = i % 2 ? [ann, "acme"] : [bob, "globex"];
    const placed = await call(who, "POST", "/orders", { code: `C-${tenant}-${i}`, owner: tenant });
    const list = await call(who, "GET", "/orders?pageSize=500");
    return st(placed) === 201 && list.json.items.every((o) => o.code === "A-1" ? tenant === "acme" : o.owner === tenant);
  }),
);
out.concurrent = {
  allOwn: many.every(Boolean),
  stored: await one(`select tenant_id, count(*)::int n from sales.orders where code like 'C-%' group by 1 order by 1`),
};

// Nested sends in one transaction, one of them in another tenant; then a refusal.
out.nested = {
  ok: st(await call(ann, "POST", "/place", { code: "P-1", partner: "globex", reject: false })),
  refused: st(await call(ann, "POST", "/place", { code: "P-2", partner: "globex", reject: true })),
};
await settled();
Object.assign(out.nested, { orders: await orders("P-%"), notes: await notes("% P-%"), events: (await one(`select payload->>'code' c, payload->'__origin'->>'tenant' t, payload->'__origin'->>'causedBy' b from d.__outbox where type = 'OrderPlaced' and payload->>'code' like 'P-%'`)) });

// The constructs that change the caller.
const sweep = await call(ann, "POST", "/orders", { code: "S-1", owner: "ann" });
out.callers = {
  noteFor: st(await call(ann, "POST", "/note-for", { org: "globex", text: "hello" })),
  notes: await notes("%hello"),
  closeAsClerk: st(await call(ann, "POST", "/orders/" + sweep.json.id + "/close", {})),
  sweep: st(await call(ann, "POST", "/sweep", { order: sweep.json.id })),
  sweepOther: st(await call(bob, "POST", "/sweep", { order: sweep.json.id })),
  swept: await orders("S-1"),
  countAsClerk: st(await call(ann, "GET", "/open-count")),
  count: (await call(jan, "GET", "/open-count")).json,
};

// The hand-written handler: a good import, a failing one, and three mistakes.
out.hand = { ok: st(await call(ann, "POST", "/import", { code: "I-1", reject: false })), failed: st(await call(ann, "POST", "/import", { code: "I-2", reject: true })) };
await settled();
Object.assign(out.hand, { stored: await orders("I-%"), notes: await notes("% I-%") });
out.mistakes = {};
for (const [name, who, code, reject] of [
  ["forgotAwait", ann, "forgot-1", false],
  ["forgotAwaitThenFailed", ann, "forgot-2", true],
  ["keptFirst", ann, "kept-1", false],
  ["keptUsedByOtherTenant", bob, "kept-2", false],
]) {
  out.mistakes[name] = st(await call(who, "POST", "/import", { code, reject }));
  await sleep(150); // what still runs after the answer
}
out.mistakes.stored = [...(await orders("forgot%")), ...(await orders("kept%"))].map((r) => r.split(" | ").slice(0, 2).join(" | "));

// A keyed request: its answer commits with its effect.
const key = { "idempotency-key": "k-1" };
const first = await call(ann, "POST", "/orders", { code: "K-1", owner: "ann" }, key);
const again = await call(ann, "POST", "/orders", { code: "K-1", owner: "ann" }, key);
await db.query(`create function fail_once() returns trigger language plpgsql as $$ begin
  if new.status is not null and new.key = 'k-2' and nextval('fail_seq') = 1 then raise exception 'answer lost'; end if; return new; end $$`);
await db.query(`create sequence fail_seq`);
await db.query(`create trigger fail_once before update on d.__idempotency_key for each row execute function fail_once()`);
const key2 = { "idempotency-key": "k-2" };
const lost = await call(ann, "POST", "/orders", { code: "K-2", owner: "ann" }, key2);
await db.query(`update d.__idempotency_key set locked_until = now() - interval '1 minute' where status is null`);
const retried = await call(ann, "POST", "/orders", { code: "K-2", owner: "ann" }, key2);
// The commit itself fails, after the answer was written.
await db.query(`create sequence commit_seq`);
await db.query(`create function fail_commit() returns trigger language plpgsql as $$ begin
  if new.code = 'K-3' and nextval('commit_seq') = 1 then raise exception 'commit refused'; end if; return null; end $$`);
await db.query(`create constraint trigger fail_commit after insert on sales.orders deferrable initially deferred for each row execute function fail_commit()`);
const key3 = { "idempotency-key": "k-3" };
const refused = await call(ann, "POST", "/orders", { code: "K-3", owner: "ann" }, key3);
const after = await call(ann, "POST", "/orders", { code: "K-3", owner: "ann" }, key3);
out.keyed = {
  commitRefused: st(refused), afterwards: st(after), storedThen: (await orders("K-3")).length,
  first: st(first), again: st(again), sameId: first.json.id === again.json.id, storedOnce: (await orders("K-1")).length,
  answerLost: st(lost), retried: st(retried), storedAfterRetry: (await orders("K-2")).length,
};

// The outbox refuses an event: the write that raised it must not stay without it.
await db.query(`create function fail_event() returns trigger language plpgsql as $$ begin
  if new.payload->>'code' like 'E-%' then raise exception 'event refused'; end if; return new; end $$`);
await db.query(`create trigger fail_event before insert on d.__outbox for each row execute function fail_event()`);
out.eventLost = {
  handWritten: st(await call(ann, "POST", "/import", { code: "E-1", reject: false })),
  workflow: st(await call(ann, "POST", "/place", { code: "E-2", partner: "globex", reject: false })),
  storedWithoutEvent: (await orders("E-%")).map((r) => r.split(" | ")[0]),
};

// The timer: its listener reads the registry as the system, in no tenant.
for (let i = 0; i < 60 && (await notes("night%")).length < 2; i++) await sleep(100);
out.timer = [...new Set((await one(`select n.text from sales.notes n join directory.orgs o on o.id::text = n.tenant_id where n.text = 'night ' || o.name`)).map((r) => r.text))].sort();
out.timerErrors = [...new Set([...log.matchAll(/"event":"(?:timer_emit_failed|reactor_failed|outbox_relay_error)"[^}]*"error":"([^"]*)"/g)].map((m) => m[1]))];

if (process.env.KEEP_LOG) (await import("node:fs")).writeFileSync(process.env.KEEP_LOG, log);
console.log(JSON.stringify(out, null, 2));
app.kill("SIGTERM");
await db.end();
