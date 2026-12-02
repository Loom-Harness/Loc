// The delivery relay on node, checked on the generated code against PGlite.
//
// `delivery-relay.ddd` raises one durable event, `Posted`, heard by two
// listeners: the keyed fold `Trail`, which appends each label it folds (so its
// row is the arrival order of one key), and the keyed workflow `Audit`, which
// creates an `Entry` and then fails when the event is poison — after the
// Entry insert, so a failure that leaked effects would leave Entries behind.
//
// The relay under test is the generated `startOutboxRelay`, driven with a
// short interval and three attempts.  Each check names the mechanism it rests
// on; breaking that mechanism makes it fail:
//
//   rows          one row per listener, one message id      → deliveryRows capture
//   delivered     both listeners run once, effects committed → relay + done mark
//   order         a key's rows arrive in commit order across
//                 three concurrent relays                    → the per-key pick
//   rollback      a poison listener's effects roll back and
//                 its row parks; its sibling fold still runs → the savepoint
//   hold-back     a parked row holds back later rows of its
//                 key for its listener only                  → the per-key pick
//   dedupe        a redelivered row applies once             → the inbox claim
//   undestined    a row written before the delivery columns
//                 parks                                      → parkUndestinedSql
//
//   node delivery-relay.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "db/schema.ts"))};
import { createApp } from ${J(join(deplDir, "http/index.ts"))};
import { createInProcessDispatcher, startOutboxRelay } from ${J(join(deplDir, "http/workflows.ts"))};
import { projectionTee } from ${J(join(deplDir, "http/projections.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    const app = createApp(db);
    const call = async (method, path, body) => {
      const r = await app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const q = async (sql) => (await pglite.query(sql)).rows;
    const relays = [];
    const relay = (n = 1) => {
      for (let i = 0; i < n; i++)
        relays.push(startOutboxRelay(db, (h) => projectionTee(h, createInProcessDispatcher(h)), { intervalMs: 10, maxAttempts: 3 }));
    };
    const stopRelays = () => { for (const stop of relays.splice(0)) stop(); };
    const until = async (what, pred, ms = 20000) => {
      const end = Date.now() + ms;
      for (;;) {
        if (await pred()) return true;
        if (Date.now() > end) return false;
        await sleep(25);
      }
    };
    const pendingFor = async (dest) =>
      (await q("select count(*)::int as n from _outbox where destination = '" + dest + "' and dispatched_at is null and dead_at is null"))[0].n;
    const trail = async (id) => (await call("GET", "/api/projections/trail/" + id)).seen;
    const entries = async (id) => (await call("GET", "/api/entries?pageSize=100")).items.filter((e) => e.account === id).map((e) => e.label);

    const a = (await call("POST", "/api/accounts", { name: "a" })).id;
    const b = (await call("POST", "/api/accounts", { name: "b" })).id;
    const post = (id, label, poison = false) => call("POST", "/api/accounts/" + id + "/post", { label, poison, ghost: "00000000-0000-4000-8000-000000000000" });
    const FOLD = "Ledger/fold/Trail.Posted";
    const AUDIT = "Ledger/create/Audit.Posted";

    // rows: written at commit, before any relay runs.
    await post(a, "a1");
    const rows = await q("select destination, message_id, order_key from _outbox order by position");
    check("rows: one per listener, one message id, keyed",
      rows.length === 2 && new Set(rows.map((r) => r.message_id)).size === 1 &&
        rows.every((r) => r.order_key === a) &&
        rows.map((r) => r.destination).sort().join("|") === [AUDIT, FOLD].sort().join("|"),
      rows);

    // delivered: both listeners, once.
    relay();
    await until("a1", async () => (await pendingFor(FOLD)) === 0 && (await pendingFor(AUDIT)) === 0);
    check("delivered: the fold and the workflow each applied once", (await trail(a)) === ",a1" && (await entries(a)).join() === "a1", { trail: await trail(a), entries: await entries(a) });

    // order: a key's rows in commit order across three relays.
    stopRelays();
    for (const l of ["a2", "a3", "a4", "a5", "a6"]) await post(a, l);
    relay(3);
    await until("order", async () => (await pendingFor(FOLD)) === 0);
    check("order: one key's rows arrive in commit order across three relays", (await trail(a)) === ",a1,a2,a3,a4,a5,a6", await trail(a));

    // rollback: a poison event's workflow effects roll back and its row parks;
    // the sibling fold of the same event runs.
    await until("audit drained", async () => (await pendingFor(AUDIT)) === 0);
    await post(a, "p", true);
    await until("poison parked", async () => (await q("select count(*)::int as n from _outbox where destination = '" + AUDIT + "' and dead_at is not null"))[0].n === 1);
    const parked = await q("select attempts, last_error from _outbox where destination = '" + AUDIT + "' and dead_at is not null");
    const after = await entries(a);
    check("rollback: the poison listener's effects roll back and its row parks after the policy",
      parked.length === 1 && parked[0].attempts === 3 && !after.includes("p") && after.length === 6, { parked, entries: after });
    await until("fold p", async () => (await trail(a)).endsWith(",p"));
    check("rollback: the sibling fold of the poison event still runs", (await trail(a)) === ",a1,a2,a3,a4,a5,a6,p", await trail(a));

    // hold-back: the parked row holds back a later row of its key for its
    // listener only — not the fold of that key, not the listener's other keys.
    await post(a, "a7");
    await post(b, "b1");
    await until("b1", async () => (await entries(b)).join() === "b1" && (await trail(a)).endsWith(",a7"));
    await sleep(300);
    check("hold-back: a parked row holds back later rows of its key for that listener",
      (await pendingFor(AUDIT)) === 1 && !(await entries(a)).includes("a7"), { pending: await pendingFor(AUDIT), entries: await entries(a) });
    check("hold-back: other keys and other listeners of the key keep flowing",
      (await entries(b)).join() === "b1" && (await trail(a)).endsWith(",p,a7"), { b: await entries(b), trail: await trail(a) });

    // dedupe: a delivered row redelivered applies once.
    stopRelays();
    await q("update _outbox set dispatched_at = null where destination = '" + FOLD + "' and payload->>'label' = 'a1'");
    const before = await trail(a);
    relay();
    await until("redelivered", async () => (await pendingFor(FOLD)) === 0);
    check("dedupe: a redelivered row applies once (inbox claim)", (await trail(a)) === before, { before, after: await trail(a) });

    // undestined: a row from before the delivery columns parks.
    await q("insert into _outbox (type, payload) values ('Posted', '{}'::jsonb)");
    await until("legacy parked", async () => (await q("select count(*)::int as n from _outbox where destination is null and dead_at is not null"))[0].n === 1, 5000);
    const legacy = await q("select last_error, dispatched_at from _outbox where destination is null");
    check("undestined: a row with no destination parks as a dead letter", legacy.length === 1 && legacy[0].last_error === "no destination" && legacy[0].dispatched_at === null, legacy);
    stopRelays();
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await sleep(50);
    await pglite.close();
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runDeliveryChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-delivery-"));
  const workDir = join(HERE, ".work", "delivery-relay");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "delivery-relay.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runDeliveryChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} delivery checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
