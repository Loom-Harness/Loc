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
//   failing fold  a fold that failed leaves its event owed    → the propagated failure
//   unsayable     a failure whose text a row cannot hold
//                 parks like any other                       → letterText
//   unrouted      an event its broker has no queue for waits,
//                 spending no attempt; later rows of its key
//                 wait too, everything else goes out         → UnroutedEventError
//   undestined    a row written before the delivery columns
//                 parks                                      → parkUndeliverableSql
//   older shape   a row whose event lacks a required field,
//                 parks at once and is not applied; a field
//                 with a default reads it                    → reviveRelayed
//   undelivered   a row of an event declared no more waits, unspent,
//                 for a version that has it, then parks      → parkUndeliverableSql
//   end-commit    a workflow's writes, state row and outbox
//                 rows commit together; when its one commit
//                 fails after its earlier writes ran, nothing
//                 persists and nothing is delivered          → workflowWritePoint
//   retention     with DEAD_LETTER_RETENTION_DAYS the older
//                 letters go, with one log line that counts
//                 them by event; without it none goes        → expireLetters
//
//   node delivery-relay.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resetDatabase } from "./cases.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

/** How each adapter opens the database, as source of the bundled entry. */
const DRIZZLE = (dir) => ({
  imports: `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
  open: `
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  const q = async (sql) => (await pglite.query(sql)).rows;
  const close = () => pglite.close();`,
  migrate: `${applyMigrationsStmt(dir)}`,
});
const MIKROORM = (dir) => ({
  imports: `
import { MikroORM } from "@mikro-orm/postgresql";
import config from ${J(join(dir, "mikro-orm.config.ts"))};
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};`,
  open: `
  const orm = await MikroORM.init(config);
  const db = orm.em;
  const q = async (sql) => db.getConnection().execute(sql);
  const close = () => orm.close(true);`,
  migrate: 'await migrate(db, { migrationsFolder: "./migrations" });',
});

function entrySource(deplDir, adapter) {
  return `
${adapter.imports}
import { createApp } from ${J(join(deplDir, "host/app.ts"))};
import { createInProcessDispatcher } from ${J(join(deplDir, "host/workflows.ts"))};
import { startOutboxRelay } from ${J(join(deplDir, "host/outbox.ts"))};
import { baseLogger } from ${J(join(deplDir, "platform/obs/log.ts"))};
import { projectionTee } from ${J(join(deplDir, "host/projections.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  ${adapter.open}
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${adapter.migrate}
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
    const relays = [];
    let noQueueFor;
    const chain = (h) => {
      const next = projectionTee(h, createInProcessDispatcher(h));
      return { ...next, dispatch: async (e, origin) => {
        if (e.label === "unsayable" && e.__destination === "Ledger/create/Audit.Ledger.Posted") throw new Error("a \\0 byte" + "x".repeat(5000));
        if (e.__destination === noQueueFor) throw Object.assign(new Error("no queue is bound"), { name: "UnroutedEventError" });
        return next.dispatch(e, origin);
      } };
    };
    const relay = (n = 1) => {
      for (let i = 0; i < n; i++)
        relays.push(startOutboxRelay(db, chain, { intervalMs: 10, maxAttempts: 3 }));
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
      (await q("select count(*)::int as n from d.__outbox where destination = '" + dest + "' and dispatched_at is null and dead_at is null"))[0].n;
    const trail = async (id) => (await call("GET", "/api/projections/trail/" + id)).seen;
    const entries = async (id) => (await call("GET", "/api/entries?pageSize=100")).items.filter((e) => e.account === id).map((e) => e.label);

    const a = (await call("POST", "/api/accounts", { name: "a" })).id;
    const b = (await call("POST", "/api/accounts", { name: "b" })).id;
    const post = (id, label, poison = false) => call("POST", "/api/accounts/" + id + "/post", { label, poison, ghost: "00000000-0000-4000-8000-000000000000" });
    const FOLD = "Ledger/fold/Trail.Ledger.Posted";
    const AUDIT = "Ledger/create/Audit.Ledger.Posted";

    // rows: written at commit, before any relay runs.
    await post(a, "a1");
    const rows = await q("select destination, message_id, order_key from d.__outbox order by position");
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
    await until("poison parked", async () => (await q("select count(*)::int as n from d.__outbox where destination = '" + AUDIT + "' and dead_at is not null"))[0].n === 1);
    const parked = await q("select attempts, last_error from d.__outbox where destination = '" + AUDIT + "' and dead_at is not null");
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
    await q("update d.__outbox set dispatched_at = null where destination = '" + FOLD + "' and payload->>'label' = 'a1'");
    const before = await trail(a);
    relay();
    await until("redelivered", async () => (await pendingFor(FOLD)) === 0);
    check("dedupe: a redelivered row applies once (inbox claim)", (await trail(a)) === before, { before, after: await trail(a) });

    // failing fold: its table refuses the row for a while.  The event stays owed, and is
    // folded, with the later one of its key behind it, once the table takes it.
    const f = (await call("POST", "/api/accounts", { name: "f" })).id;
    await q("alter table ledger.trails add constraint refuses check (seen not like '%f1%')");
    await post(f, "f1");
    await post(f, "f2");
    const owed = () => q("select attempts, dispatched_at from d.__outbox where destination = '" + FOLD + "' and order_key = '" + f + "' order by position");
    await until("the fold failed", async () => (await owed())[0].attempts > 0);
    const refused = await owed();
    await q("alter table ledger.trails drop constraint refuses");
    await until("f folded", async () => (await pendingFor(FOLD)) === 0);
    const folded = await trail(f).catch(() => null);
    check("failing fold: its event is not marked as delivered, and is folded in order later",
      refused[0].attempts > 0 && refused.every((r) => r.dispatched_at === null) && folded === ",f1,f2", { refused, folded });

    // unsayable: a failure whose text no row can hold is recorded all the same.
    const un = (await call("POST", "/api/accounts", { name: "un" })).id;
    await post(un, "unsayable");
    const said = () => q("select attempts, last_error from d.__outbox where destination = '" + AUDIT + "' and order_key = '" + un + "' and dead_at is not null");
    await until("unsayable parked", async () => (await said()).length === 1, 10000);
    const [why] = await said();
    check("unsayable: a failure whose text a row cannot hold spends its attempts and parks",
      why?.attempts === 3 && why.last_error === "Error; the log has its text", why);

    // unrouted: the fold's rows find no queue; the workflow's of the same events do.
    stopRelays();
    const u = (await call("POST", "/api/accounts", { name: "u" })).id;
    await post(u, "u1");
    await post(u, "u2");
    noQueueFor = FOLD;
    relay();
    await until("audit of u", async () => (await entries(u)).join() === "u1,u2");
    const held = await q("select attempts, dead_at, next_attempt_at, last_error from d.__outbox where order_key = '" + u + "' and dispatched_at is null order by position");
    check("unrouted: an event no queue takes waits without an attempt, with its key's later rows, and the others go out",
      (await entries(u)).join() === "u1,u2" && held.length === 2 && held.every((r) => r.attempts === 0 && r.dead_at === null) &&
        held[0].last_error === "no queue is bound for the event" && held[0].next_attempt_at !== null && held[1].next_attempt_at === null,
      { entries: await entries(u), held });
    noQueueFor = undefined;
    await until("u folded", async () => (await pendingFor(FOLD)) === 0);
    check("unrouted: it goes out in order once there is a queue", (await trail(u)) === ",u1,u2", await trail(u));

    // undestined: a row from before the delivery columns parks.
    await q("insert into d.__outbox (type, payload) values ('Posted', '{}'::jsonb)");
    await until("legacy parked", async () => (await q("select count(*)::int as n from d.__outbox where destination is null and dead_at is not null"))[0].n === 1, 5000);
    const legacy = await q("select last_error, dispatched_at from d.__outbox where destination is null");
    check("undestined: a row with no destination parks as a dead letter", legacy.length === 1 && legacy[0].last_error === "no destination" && legacy[0].dispatched_at === null, legacy);
    stopRelays();

    // older shape: rows a previous version of the app left behind.
    const old = (await call("POST", "/api/accounts", { name: "old" })).id;
    const gone = (await call("POST", "/api/accounts", { name: "gone" })).id;
    await post(old, "o1");
    await q("update d.__outbox set payload = payload - 'label' where order_key = '" + old + "'");
    const journal = (await call("POST", "/api/journals", { title: "j" })).id;
    await q("update d.__outbox set payload = payload - 'via' where type = 'Ledger.Opened'");
    await post(gone, "g1");
    await q("update d.__outbox set type = 'Ledger.Sent' where order_key = '" + gone + "'");
    relay();
    const parkedOf = async (id) => (await q("select last_error from d.__outbox where order_key = '" + id + "' and dead_at is not null")).map((r) => r.last_error);
    await until("old parked", async () => (await parkedOf(old)).length === 2);
    const seen = async (id) => call("GET", "/api/projections/trail/" + id).then((t) => t.seen, () => null);
    check("older shape: an event without a required field parks, and no listener applies it",
      (await parkedOf(old)).length === 2 && (await parkedOf(old)).every((e) => e.includes("the stored Ledger.Posted has no 'label'")) &&
        (await seen(old)) === null && (await entries(old)).length === 0,
      { parked: await parkedOf(old), trail: await seen(old), entries: await entries(old) });
    const tries = (await q("select max(attempts)::int as n from d.__outbox where order_key = '" + old + "' and dead_at is not null"))[0].n;
    check("older shape: a stored event that does not decode parks at its first try", tries === 1, tries);
    const waiting = await q("select attempts, dead_at from d.__outbox where order_key = '" + gone + "'");
    check("undelivered: an event this app has no listener for waits, unspent, as a newer version beside it may have one",
      waiting.length === 2 && waiting.every((r) => r.attempts === 0 && r.dead_at === null), waiting);
    await q("update d.__outbox set occurred_at = now() - interval '61 minutes' where order_key = '" + gone + "'");
    await until("gone parked", async () => (await parkedOf(gone)).length === 2, 5000);
    check("undelivered: after an hour it parks, and says why",
      (await parkedOf(gone)).length === 2 && (await parkedOf(gone)).every((e) => e.includes("no destination: this app has no 'Ledger/") && e.endsWith("for Ledger.Sent")), await parkedOf(gone));
    const via = async () => call("GET", "/api/projections/openings/" + journal).then((o) => o.via, () => null);
    await until("opened", async () => (await via()) !== null);
    check("older shape: a field added with a default reads it", (await via()) === "web", { via: await via(), outbox: await q("select last_error from d.__outbox where type = 'Ledger.Opened'") });
    stopRelays();

    // end-commit: a workflow command writes once, at its end.  Stamp posts
    // on the account (two outbox rows), creates a tag, emits Posted (two
    // more) and keeps an instance row — all in one transaction.
    const c = (await call("POST", "/api/accounts", { name: "c" })).id;
    const d = (await call("POST", "/api/accounts", { name: "d" })).id;
    const outboxFor = async (id) => (await q("select count(*)::int as n from d.__outbox where order_key = '" + id + "'"))[0].n;
    const tags = async (name) => (await call("GET", "/api/tags?pageSize=100")).items.filter((t) => t.name === name).length;
    const instance = async (id) => (await app.fetch(new Request("http://x/api/workflows/stamp/instances/" + id))).status;
    await call("POST", "/api/workflows/stamp", { account: c, label: "s1" });
    check("end-commit: the writes, the state row and the outbox rows commit together",
      (await outboxFor(c)) === 4 && (await tags("s1")) === 1 && (await instance(c)) === 200,
      { outbox: await outboxFor(c), tags: await tags("s1"), instance: await instance(c) });
    // The same label for another account: the post and the outbox rows are
    // written inside the transaction, then the tag's unique name refuses the
    // commit.  Nothing of the run persists, and the relay delivers nothing.
    const crash = await app.fetch(new Request("http://x/api/workflows/stamp", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: d, label: "s1" }),
    }));
    relay();
    await until("c delivered", async () => (await trail(c).catch(() => "")) === ",s1,s1");
    await sleep(300);
    const trailD = await call("GET", "/api/projections/trail/" + d).then((t) => t.seen, () => null);
    check("end-commit: a failed commit persists nothing and delivers nothing",
      crash.status >= 400 && (await outboxFor(d)) === 0 && (await tags("s1")) === 1 &&
        (await instance(d)) === 404 && (await entries(d)).length === 0 && trailD === null,
      { status: crash.status, outbox: await outboxFor(d), tags: await tags("s1"), instance: await instance(d), entries: await entries(d), trail: trailD });
    // A delete is a write like any other: a failure after it keeps the row.
    const tagId = (await call("GET", "/api/tags?pageSize=100")).items.find((t) => t.name === "s1").id;
    const untag = await app.fetch(new Request("http://x/api/workflows/untag", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tag: tagId, ghost: "00000000-0000-4000-8000-000000000000" }),
    }));
    check("end-commit: a failure after a delete keeps the row", untag.status === 404 && (await tags("s1")) === 1, { status: untag.status, tags: await tags("s1") });
    stopRelays();

    // retention: letters of two events, three days old and one day old.
    await q("delete from d.__outbox");
    for (const [type, days] of [["Ledger.Posted", 3], ["Ledger.Posted", 3], ["Old.Gone", 3], ["Ledger.Posted", 1]])
      await q("insert into d.__outbox (id, occurred_at, type, payload, attempts, dead_at) values (gen_random_uuid(), now(), '" + type + "', '{}', 3, now() - interval '" + days + " days')");
    const purging = async (days) => {
      if (days === undefined) delete process.env.DEAD_LETTER_RETENTION_DAYS;
      else process.env.DEAD_LETTER_RETENTION_DAYS = days;
      relays.push(startOutboxRelay(db, chain, { intervalMs: 10, maxAttempts: 3, purgeMs: 20 }));
      await sleep(1500);
      stopRelays();
      await sleep(100);
      return (await q("select count(*)::int as n from d.__outbox where dead_at is not null"))[0].n;
    };
    const logged = [];
    const warn = baseLogger.warn;
    baseLogger.warn = (line) => logged.push(line);
    const unset = await purging(undefined);
    const young = await purging("4");
    const stops = [];
    for (const days of ["1.5", "1e3", "30abc", "0", "-1"]) {
      process.env.DEAD_LETTER_RETENTION_DAYS = days;
      try { relay(); } catch (err) { stops.push(err.message); }
    }
    stopRelays();
    const quiet = logged.length;
    const left = await purging("2");
    baseLogger.warn = warn;
    delete process.env.DEAD_LETTER_RETENTION_DAYS;
    check("retention: a letter stays without DEAD_LETTER_RETENTION_DAYS and until its age, then goes with one log line that counts by event; no other value starts",
      unset === 4 && young === 4 && stops.length === 5 && stops.every((m) => m.startsWith("DEAD_LETTER_RETENTION_DAYS is '")) && quiet === 0 && left === 1 &&
        JSON.stringify(logged) === JSON.stringify([{ event: "dead_letters_expired", count: 3, events: { "Ledger.Posted": 2, "Old.Gone": 1 } }]),
      { unset, young, stops, left, logged });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await sleep(50);
    await close();
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
async function runChecks(usingMikro) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-delivery-"));
  const drizzleWork = join(HERE, ".work", "delivery-relay");
  mkdirSync(drizzleWork, { recursive: true });
  try {
    const src = join(genDir, "system.ddd");
    const model = readFileSync(join(HERE, "delivery-relay.ddd"), "utf8");
    writeFileSync(src, usingMikro ? model.replace("platform: node ", "platform: node { persistence: mikroorm } ") : model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    // The harness installs drizzle and PGlite; MikroORM is the generated project's.
    if (usingMikro) execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deplDir, stdio: "pipe" });
    const workDir = usingMikro ? deplDir : drizzleWork;
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir, (usingMikro ? MIKROORM : DRIZZLE)(deplDir)));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    if (usingMikro) process.chdir(deplDir);
    try {
      return await run();
    } finally {
      process.chdir(cwd);
    }
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

export const runDeliveryChecks = () => runChecks(false);

/** The checks on MikroORM, over the Postgres at `databaseUrl`, whose schemas are
 *  dropped first. */
export async function runDeliveryChecksOnMikroorm({ databaseUrl }) {
  await resetDatabase(databaseUrl);
  process.env.DATABASE_URL = databaseUrl;
  return runChecks(true);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--mikroorm")
    ? await runDeliveryChecksOnMikroorm({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runDeliveryChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} delivery checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
