// The stores of the workflow instances and of the outbox, for
// `workflow-stores.ddd`, run against a database.  The app emits the first; the
// second is rendered here and written beside it.  Each check names what it rests on:
//
//   instances   an instance belongs to the tenant that runs the body; two tenants using
//               one key hold two; a caller lists and reads its own tenant's only; an
//               tenant-less one is read only through a gate on token permissions; one
//               from before instances had a tenant is read and resumed by nobody
//   state       money and decimals come back in the form a body computes with, and
//               a run in a transaction that rolls back leaves nothing; a run reads the
//               stored row, not one this process remembers
//   stream      an event-sourced run appends what it folds, without gaps
//   outbox      rows commit with the write that raised them; a failed send takes
//               its effects back, spends an attempt and parks at the last one; a
//               broker outage ends the pass and spends none
//   per key     (drizzle) a parked message holds back its key for its listener
//               only, the done mark commits with the listener's effects, and a
//               pinned listener runs at its level
//   inbox       a delivery is claimed once per consumer; a body that throws leaves
//               no claim; a second claim made meanwhile waits for the first body
//   overlap     (on Postgres, for drizzle too: PGlite has one connection) a second
//               send under one key waits, and answers the first one's result
//
//   node workflow-stores.mjs              drizzle, on PGlite
//   node workflow-stores.mjs --mikroorm   MikroORM, on the Postgres at DATABASE_URL,
//                                         whose schemas are dropped first
//
// `run.mjs` and `run-mikroorm.mjs` run them after the corpus.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const out = (p) => import(pathToFileURL(join(REPO, "out", p)).href);

/** The stores no generated app uses, as files of the project. */
async function renderedStores(src, usingMikro) {
  const { createDddServices } = await out("language/ddd-module.js");
  const { NodeFileSystem } = await import(pathToFileURL(join(REPO, "node_modules/langium/lib/node/index.js")).href);
  const { URI } = await import(pathToFileURL(join(REPO, "node_modules/vscode-uri/lib/esm/index.mjs")).href);
  const { lowerModel } = await out("ir/lower/lower.js");
  const { enrichLoomModel } = await out("ir/enrich/enrichments.js");
  const { systemTablesOf } = await out("ir/plan/system-tables.js");
  const { NODE_FILES, nodeModuleResolver } = await out("generator/typescript/layout.js");
  const { TsOutputMap } = await out("generator/typescript/ts-output.js");
  const { renderSendOnce, renderSendResultStore } = await out("platform/hono/shared/send-result-store-builder.js");
  const { renderOutboxStore } = await out("platform/hono/shared/outbox-store-builder.js");
  const { shared } = createDddServices(NodeFileSystem).Ddd;
  const doc = await shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(src));
  await shared.workspace.DocumentBuilder.build([doc], { validation: false });
  const sys = enrichLoomModel(lowerModel(doc.parseResult.value)).systems[0];
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const files = new TsOutputMap("outbox store", nodeModuleResolver(contexts));
  // The app's own listeners name no isolation level; the checks give one its own.
  files.set(NODE_FILES.outboxStore, renderOutboxStore({ usingMikro, tables: systemTablesOf(sys.deployables[0]), pinned: true, known: ["one", "two", "pinned"].map((destination) => ["Charged", destination]), together: new Map() }));
  if (!usingMikro) {
    files.set(NODE_FILES.sendResultStore, renderSendResultStore(systemTablesOf(sys.deployables[0])));
    files.set(NODE_FILES.sendOnce, renderSendOnce());
  }
  return files.assertFinal();
}

/** How each adapter opens the database, as source of the bundled entry. */
const DRIZZLE = (dir) => ({
  imports: `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
  open: `
  const pg = new PGlite();
  ${applyMigrationsStmt(dir, "pg")}
  const db = drizzle(pg, { schema });
  const q = async (text) => (await pg.query(text)).rows;
  const tx = (fn) => db.transaction(fn);
  const close = () => pg.close();`,
});
const MIKROORM = (dir) => ({
  imports: `
import { MikroORM } from "@mikro-orm/postgresql";
import config from ${J(join(dir, "mikro-orm.config.ts"))};
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};`,
  open: `
  const orm = await MikroORM.init(config);
  const db = orm.em;
  const q = async (text) => db.getConnection().execute(text);
  for (const { nspname } of await q("select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema'"))
    await q('drop schema "' + nspname + '" cascade');
  await q("create schema public");
  await migrate(db, { migrationsFolder: "./migrations" });
  // As a generated body opens it: on the one EntityManager the server shares.
  const tx = (fn) => db.transactional(fn);
  const close = () => orm.close(true);`,
});

function entrySource(dir, usingMikro) {
  const adapter = (usingMikro ? MIKROORM : DRIZZLE)(dir);
  return `
${adapter.imports}
import Decimal from "decimal.js";
import { principalScope, reactionScope, systemScope } from ${J(join(dir, "platform/store.ts"))};
import { withWork } from ${J(join(dir, "platform/work.ts"))};
import * as Stores from ${J(join(dir, "host/workflows.store.ts"))};
import { openOutbox, recordOutbox } from ${J(join(dir, "platform/outbox.store.ts"))};
import { openInbox } from ${J(join(dir, "platform/inbox.store.ts"))};

const BILL = "b0000000-0000-4000-8000-000000000001";
const RULE = "c0000000-0000-4000-8000-000000000001";
const MIKRO = ${usingMikro};
const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b1";
const INITECH = "00000000-0000-4000-8000-0000000000c1";
const LOST = "00000000-0000-4000-8000-0000000000d1";
const KEPT = "00000000-0000-4000-8000-0000000000e1";

const quiet = { record: async (raised) => raised, deliver: async () => {}, failed: () => {}, unwritten: () => {} };
// Each opener takes a handle and its caller here; every member then runs on a work of its own.
const W = Object.fromEntries(Object.entries(Stores).filter(([, open]) => typeof open === "function").map(([name, open]) =>
  [name, (h, caller) => new Proxy({}, { get: (_, member) => (...args) => withWork(h, caller, quiet, (work) => open(work)[member](...args)) })]));

export async function run() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  ${adapter.open}
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const undo = async (fn) => {
    await tx(async (h) => { await fn(h); throw new Error("undo"); }).catch((e) => { if (e.message !== "undo") throw e; });
  };
  try {
    const caller = (tenant) => principalScope({ id: "u", tenantId: tenant, permissions: [] }, tenant);
    const reaction = (tenant) => reactionScope({ id: "", tenantId: tenant ?? "", permissions: [] }, tenant, "a check");
    const entered = (n) => ({ type: "Entered", billId: BILL, price: new Decimal(n) });

    // --- state rows
    const start = async (tenant, total) => tx((h) => W.openTabRun(h, reaction(tenant)).save({ billId: BILL, total: new Decimal(total), rate: 0.5 }));
    await start(ACME, "10.5");
    await start(GLOBEX, "70");
    const rows = await q("select tenant_id, total::text as total from billing.tabs order by tenant_id");
    check("instances: two tenants using one key hold two rows, each its own tenant's",
      same(rows.map((r) => [r.tenant_id, Number(r.total)]), [[ACME, 10.5], [GLOBEX, 70]]), rows);
    const mine = W.openTabInstances(db, caller(ACME));
    const listed = await mine.all();
    const read = await mine.get(BILL);
    check("instances: a caller lists and reads its own tenant's row only",
      listed.length === 1 && Number(listed[0].total) === 10.5 && Number(read?.total) === 10.5, { listed, read });
    check("instances: the tenant does not leave the store",
      !JSON.stringify([listed, read, await W.openTabRun(db, reaction(ACME)).load(BILL)]).includes(ACME), { listed, read });
    const none = W.openTabInstances(db, caller(INITECH));
    check("instances: another tenant lists none and reads none",
      (await none.all()).length === 0 && (await none.get(BILL)) === undefined);

    const state = await W.openTabRun(db, reaction(ACME)).load(BILL);
    check("state: money is a Decimal, a decimal a number, an unset field null",
      state.total instanceof Decimal && state.total.eq("10.5") && state.rate === 0.5 && state.note === null, state);
    await tx(async (h) => {
      const run = W.openTabRun(h, reaction(ACME));
      const s = await run.load(BILL);
      s.total = s.total.plus("0.25");
      s.note = "paid";
      await run.save(s);
    });
    const again = await W.openTabRun(db, reaction(ACME)).load(BILL);
    const other = await W.openTabRun(db, reaction(GLOBEX)).load(BILL);
    check("state: a run updates its own tenant's row", again.total.eq("10.75") && again.note === "paid" && other.total.eq("70") && other.note === null, { again, other });
    await q("update billing.tabs set note = 'elsewhere' where tenant_id = '" + ACME + "'");
    const fresher = await tx((h) => W.openTabRun(h, reaction(ACME)).load(BILL));
    check("state: a run reads what another process stored since its last read", fresher.note === "elsewhere", fresher);
    await undo((h) => W.openTabRun(h, reaction(ACME)).save({ ...again, total: new Decimal(1) }));
    check("state: a run that rolls back leaves the row as it was", (await W.openTabRun(db, reaction(ACME)).load(BILL)).total.eq("10.75"));

    // --- instances no tenant started, and those whose tenant is unknown
    await W.openNoticeRun(db, reaction(null)).save({ ruleId: RULE });
    await W.openNoticeRun(db, reaction(null)).save({ ruleId: RULE });
    const unowned = await q("select tenant_id from billing.notices");
    check("tenant-less: stored with no tenant, one row per key", same(unowned, [{ tenant_id: null }]), unowned);
    const twice = await q("insert into billing.notices (tenant_id, rule_id) values (null, '" + RULE + "')").then(() => "stored", (e) => String(e.cause?.message ?? e.message));
    check("tenant-less: the database refuses a second row of its key", /unique|duplicate/.test(twice), twice);
    await W.openTabRun(db, reaction(null)).save({ billId: RULE, total: new Decimal(3), rate: 1 });
    await W.openDigestRun(db, reaction(null)).append(RULE, [{ type: "Listed", ruleId: RULE }]);
    check("tenant-less: read by any tenant through a gate on token permissions",
      (await W.openNoticeInstances(db, caller(GLOBEX)).all()).length === 1 &&
        (await W.openNoticeInstances(db, caller(GLOBEX)).get(RULE)) !== undefined &&
        (await W.openDigestInstances(db, caller(GLOBEX)).all())[0]?.listed === 1 &&
        (await W.openDigestInstances(db, caller(GLOBEX)).get(RULE))?.listed === 1);
    check("tenant-less: read by nobody without such a gate, a caller with no tenant included",
      (await W.openTabInstances(db, caller(GLOBEX)).get(RULE)) === undefined &&
        (await W.openTabInstances(db, caller(null)).all()).length === 0);
    await W.openDigestRun(db, reaction(ACME)).append(RULE, [{ type: "Listed", ruleId: RULE }, { type: "Listed", ruleId: RULE }]);
    check("tenant-less: a caller's own instance is read before a tenant-less one of its key",
      (await W.openDigestInstances(db, caller(ACME)).get(RULE))?.listed === 2);

    // A stream whose id has no tenant part: nothing says whose it is.
    const OLD = "c0000000-0000-4000-8000-000000000002";
    await q("insert into billing.billing_events (stream_type, stream_id, version, type, data) values ('Digest', '" + OLD + "', 1, 'Listed', '{}')");
    const gated = W.openDigestInstances(db, caller(GLOBEX));
    check("unknown tenant: a stream is neither listed, read nor resumed",
      (await gated.all()).length === 1 && (await gated.get(OLD)) === undefined &&
        !(await W.openDigestRun(db, reaction(null)).load(OLD)).started, await gated.all());

    // --- streams
    const fresh = await W.openJournalRun(db, reaction(ACME)).load(BILL);
    check("stream: a run with no events has not started", !fresh.started && fresh.state.total.isZero(), fresh);
    await tx((h) => W.openJournalRun(h, reaction(ACME)).append(BILL, [entered("1.5"), { type: "Published", rule: RULE }, entered("2")]));
    await tx((h) => W.openJournalRun(h, reaction(ACME)).append(BILL, [entered("4")]));
    await tx((h) => W.openJournalRun(h, reaction(GLOBEX)).append(BILL, [entered("100")]));
    const versions = await q("select version, type from billing.billing_events where stream_type = 'Journal' and tenant_id = '" + ACME + "' order by version");
    check("stream: only what the workflow folds is appended, without gaps",
      same(versions.map((v) => [v.version, v.type]), [[1, "Entered"], [2, "Entered"], [3, "Entered"]]), versions);
    const journals = W.openJournalInstances(db, caller(ACME));
    const folded = await journals.all();
    check("stream: a tenant's instances fold its own streams",
      folded.length === 1 && folded[0].billId === BILL && folded[0].total.eq("7.5") && (await journals.get(BILL)).total.eq("7.5") &&
        (await W.openJournalInstances(db, caller(INITECH)).get(BILL)) === undefined, folded);
    await undo((h) => W.openJournalRun(h, reaction(ACME)).append(BILL, [entered("9")]));
    check("stream: an append that rolls back is gone", (await journals.get(BILL)).total.eq("7.5"));

    // --- the outbox
    let seq = 0;
    const message = (label, destination = "one", orderKey = null) =>
      ({ type: "Charged", payload: { label }, messageId: "d0000000-0000-4000-8000-" + String(++seq).padStart(12, "0"), kind: "listener", destination, orderKey });
    const box = Object.fromEntries(["prune", "deliver", "parkUndeliverable", "parkedCounts"].map((member) =>
      [member, (...args) => withWork(db, systemScope("a check"), quiet, (work) => openOutbox(work)[member](...args))]));
    const stored = async (label) => (await q("select id, attempts, dispatched_at, dead_at from d.__outbox where payload->>'label' = '" + label + "'"))[0];
    // One relay pass: the labels it sent, and what became of them.
    const pass = async (send = async () => {}, { dead = false, down = false, limit = 10, isolation, busy = [] } = {}) => {
      const sent = [], parked = [];
      let held = true;
      const relay = {
        picked: () => { held = true; },
        send: async (m, work) => { sent.push(m.payload.label); await send(m, work); },
        failed: (m, err) => (down ? undefined : { attempts: m.attempts + 1, error: String(err.message), retryAt: dead ? null : new Date() }),
        parked: (m, f) => { parked.push([m.payload.label, f.attempts]); },
        isolation: () => isolation,
      };
      for (let taken = 0; held && taken < limit; taken++) {
        held = false;
        await box.deliver(busy, relay);
      }
      return { sent, parked };
    };
    const fail = async () => { throw new Error("no"); };

    await undo((h) => recordOutbox(h, [message("undone")]));
    check("outbox: rows go with the transaction that raised them", (await stored("undone")) === undefined);
    await tx((h) => recordOutbox(h, [message("a"), message("b")]));
    await recordOutbox(db, []);
    const first = await pass(undefined, { limit: 1 });
    const second = await pass();
    const third = await pass();
    check("outbox: a pass takes at most its limit, and a delivered message once",
      same([first.sent, second.sent, third.sent], [["a"], ["b"], []]) && (await stored("a")).dispatched_at !== null, { first, second, third });

    await recordOutbox(db, [message("f")]);
    const failed = await pass(fail, { limit: 1 });
    const spent = await stored("f");
    check("outbox: a failed send spends an attempt and stays due",
      same(failed, { sent: ["f"], parked: [] }) && spent.attempts === 1 && spent.dispatched_at === null && spent.dead_at === null, { failed, spent });
    const down = await pass(fail, { down: true }).then(() => "resolved", (e) => e.message);
    check("outbox: a broker outage ends the pass with its error and spends no attempt", down === "no" && (await stored("f")).attempts === 1, down);
    const last = await pass(fail, { dead: true, limit: 1 });
    const dead = await stored("f");
    check("outbox: a message at its last attempt is parked, and said so once",
      same(last.parked, [["f", 2]]) && dead.attempts === 2 && dead.dead_at !== null && (await pass()).sent.length === 0, { last, dead });

    await q("update d.__outbox set dispatched_at = now() - interval '30 days' where payload->>'label' = 'a'");
    await box.prune(new Date(Date.now() - 86_400_000));
    check("outbox: a prune drops what was delivered before the cutoff, never a parked message",
      (await stored("a")) === undefined && (await stored("b")) !== undefined && (await stored("f")) !== undefined);

    const effect = (work, total) => Stores.openTabRun(work.as(reaction(INITECH))).save({ billId: BILL, total: new Decimal(total), rate: 1 });
    const effected = async () => (await W.openTabRun(db, reaction(INITECH)).load(BILL))?.total?.toString();
    await recordOutbox(db, [message("e")]);
    await pass(async (m, work) => { await effect(work, 1); throw new Error("no"); }, { limit: 1 });
    check("per key: a failed listener's effects go back", (await effected()) === undefined);
    await pass((m, work) => effect(work, 2));
    check("per key: a listener writes over the transaction that settles its message", (await effected()) === "2" && (await stored("e")).dispatched_at !== null);

    await recordOutbox(db, [message("k1", "one", "k"), message("k2", "one", "k"), message("k1'", "two", "k"), message("j1", "one", "j")]);
    const held = await pass(async (m) => { if (m.payload.label === "k1") throw new Error("no"); }, { dead: true });
    check("per key: a parked message holds back its key for its listener only", same(held.sent, ["k1", "k1'", "j1"]) && same(held.parked, [["k1", 1]]), held);
    await recordOutbox(db, [message("b1", "one"), message("b2", "two")]);
    const others = await pass(undefined, { busy: ["one"] });
    check("lanes: a message to a busy destination stays, and the others go", same(others.sent, ["b2"]) && (await stored("b1")).attempts === 0, others);
    await pass();
    const counts = await box.parkedCounts();
    check("per key: the parked messages are counted by listener", same(counts, [{ listener: "one", count: 2 }]), counts);

    // What a listener raises goes to its own delivery before the message is settled.
    const heard = [];
    const follows = (fails) => ({
      ...quiet,
      deliver: async () => { heard.push("follow"); if (fails) throw new Error("no"); },
      failed: (_, err) => { throw err; },
    });
    const raising = (tenant, fails) => (_, work) => work.enter(reaction(tenant), follows(fails), async (work) => {
      await work.transaction(async (work) => {
        await Stores.openTabRun(work).save({ billId: BILL, total: new Decimal(1), rate: 1 });
        await work.raise([{ event: { type: "Followed" }, origin: null }]);
        heard.push("body");
      });
    });
    const wrote = async (tenant) => (await W.openTabRun(db, reaction(tenant)).load(BILL)) !== undefined;
    await recordOutbox(db, [message("r1"), message("r2")]);
    const lostFollow = await pass(raising(LOST, true), { limit: 1 });
    const spentFollow = await stored("r1");
    await pass(raising(KEPT, false));
    check("per key: what a listener raised is delivered with it, and fails it",
      same(heard.slice(0, 2), ["body", "follow"]) && same(lostFollow.sent, ["r1"]) && !(await wrote(LOST)) && spentFollow.attempts === 1 && spentFollow.dispatched_at === null &&
        (await wrote(KEPT)) && (await stored("r1")).dispatched_at !== null, { heard, lostFollow, spentFollow });

    await recordOutbox(db, [message("s", "pinned")]);
    const levels = [];
    const pinned = await pass(async (m, work) => { const answer = await work.run((h) => h.execute("show transaction_isolation")); levels.push((answer.rows ?? answer)[0].transaction_isolation); }, { isolation: "serializable" });
    check("per key: a pinned listener runs at its level, once", same(levels, ["serializable"]) && same(pinned.sent, ["s"]) && (await stored("s")).dispatched_at !== null, { levels, pinned });

    await q("insert into d.__outbox (type, payload) values ('Charged', '{\\"label\\": \\"lost\\"}')");
    const lost = (await pass()).sent;
    await recordOutbox(db, [message("new", "three"), message("orphan", "three")]);
    await q("update d.__outbox set occurred_at = now() - interval '2 minutes' where payload->>'label' = 'orphan'");
    lost.push(...(await pass()).sent);
    const undelivered = await box.parkUndeliverable(60_000);
    check("per key: a row that names no destination is parked, not sent", lost.length === 0 && (await stored("lost")).dead_at !== null, lost);
    const [unheard, orphan] = [await stored("new"), await stored("orphan")];
    check("undelivered: a row this version has no listener for is left alone, unspent", unheard.dead_at === null && unheard.attempts === 0, unheard);
    check("undelivered: once it is old it parks and says why",
      orphan.dead_at !== null && same(undelivered.map((m) => m.error).sort(), ["no destination", "no destination: this app has no 'three' for Charged"]),
      { orphan, undelivered });
    await q("delete from d.__outbox where destination = 'three'");

    await recordOutbox(db, [message("m1"), message("m2")]);
    const halt = await pass(async (m) => { if (m.payload.label === "m2") throw new Error("no"); }, { down: true }).then(() => "resolved", (e) => e.message);
    check("outbox: what a halted pass delivered stays delivered",
      halt === "no" && (await stored("m1")).dispatched_at !== null && (await stored("m2")).dispatched_at === null && (await stored("m2")).attempts === 0, halt);
    if (MIKRO) {
      // PGlite has one connection.
      const [slow, beside] = [pass(async () => { await new Promise((r) => setTimeout(r, 300)); }), new Promise((r) => setTimeout(r, 100)).then(() => pass())];
      check("outbox: two relays never take one message", same([(await slow).sent, (await beside).sent], [["m2"], []]));
    }

    // --- the inbox
    const claim = (h, consumer, id) => openInbox(h, systemScope("a check")).claim(consumer, id);
    const claims = async (id) => (await q("select consumer from d.__inbox where event_id = '" + id + "' order by consumer")).map((r) => r.consumer);
    check("inbox: a consumer claims a delivery once, and another consumer its own",
      same([await tx((h) => claim(h, "one", "e1")), await tx((h) => claim(h, "one", "e1")), await tx((h) => claim(h, "two", "e1")), await claims("e1")],
        [true, false, true, ["one", "two"]]), await claims("e1"));
    await undo((h) => claim(h, "one", "e2"));
    const left = await claims("e2");
    check("inbox: a body that throws leaves no claim, so the redelivery applies", left.length === 0 && (await tx((h) => claim(h, "one", "e2"))), left);
    if (MIKRO) {
      // PGlite has one connection: drizzle's half of this is runOverlap.
      const body = (ms, fails) => tx(async (h) => {
        const won = await claim(h, "one", "e" + ms);
        await new Promise((r) => setTimeout(r, ms));
        if (fails) throw new Error("no");
        return won;
      }).catch((e) => e.message);
      const pair = async (ms, fails) => {
        const first = body(ms, fails);
        await new Promise((r) => setTimeout(r, 100));
        return [await tx((h) => claim(h, "one", "e" + ms)), await first];
      };
      const [kept, undone] = [await pair(400, false), await pair(401, true)];
      check("inbox: a claim made meanwhile waits, and gets the delivery only if the first body failed",
        same([kept, undone], [[false, true], [true, "no"]]), { kept, undone });
    }
    await q("update d.__inbox set received_at = now() - interval '30 days' where event_id = 'e1'");
    await openInbox(db, systemScope("a check")).prune(new Date(Date.now() - 86_400_000));
    check("inbox: a prune drops the claims received before the cutoff only", same([await claims("e1"), await claims("e2")], [[], ["one"]]));
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await close();
  }
  return checks;
}
`;
}

/** Generate the model, add its stores, bundle the entry, run the checks. */
async function runChecks(usingMikro) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-workflow-stores-"));
  const drizzleWork = join(HERE, ".work", "workflow-stores");
  mkdirSync(drizzleWork, { recursive: true });
  try {
    const src = join(genDir, "system.ddd");
    const model = readFileSync(join(HERE, "workflow-stores.ddd"), "utf8");
    writeFileSync(src, usingMikro ? model.replace("platform: node", "platform: node { persistence: mikroorm }") : model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "d");
    for (const [file, text] of await renderedStores(src, usingMikro)) writeFileSync(join(dir, file), text);
    // The harness installs drizzle and PGlite; MikroORM is the generated project's.
    if (usingMikro) execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
    const workDir = usingMikro ? dir : drizzleWork;
    const entry = join(workDir, "stores-entry.mts");
    const bundle = join(workDir, `stores-bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(dir, usingMikro));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    if (usingMikro) process.chdir(dir);
    try {
      return await run();
    } finally {
      process.chdir(cwd);
    }
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** Two bodies at once on drizzle, over the Postgres at `databaseUrl`, whose schema
 *  the MikroORM checks have just migrated. */
async function runOverlap(databaseUrl) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-store-overlap-"));
  const workDir = join(HERE, ".work", "store-overlap");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(genDir, "system.ddd");
    writeFileSync(src, readFileSync(join(HERE, "workflow-stores.ddd"), "utf8"));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "d");
    for (const [file, text] of await renderedStores(src, false)) writeFileSync(join(dir, file), text);
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { systemScope } from ${J(join(dir, "platform/store.ts"))};
import { openInbox } from ${J(join(dir, "platform/inbox.store.ts"))};
import { withWork } from ${J(join(dir, "platform/work.ts"))};
import * as Sends from ${J(join(dir, "platform/send-once.ts"))};
const quiet = { record: async (raised) => raised, deliver: async () => {}, failed: () => {}, unwritten: () => {} };
const sendOnce = (db, key, send) => withWork(db, null, quiet, (work) => Sends.sendOnce(work, key, send));
export async function run() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const pool = new pg.Pool({ connectionString: ${J(databaseUrl)}, max: 4 });
  const db = drizzle(pool);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await pool.query("create table if not exists d.__send_result (key text primary key, result jsonb, created_at timestamptz not null default now())");
    await pool.query("delete from d.__inbox");
    await pool.query("delete from d.__send_result");
    const claim = (tx, id) => openInbox(tx, systemScope("a check")).claim("one", id);
    const claims = async (id, fails) => {
      const first = db.transaction(async (tx) => {
        const won = await claim(tx, id);
        await sleep(400);
        if (fails) throw new Error("no");
        return won;
      }).catch((e) => e.message);
      await sleep(100);
      return [await db.transaction((tx) => claim(tx, id)), await first];
    };
    const [kept, undone] = [await claims("kept", false), await claims("undone", true)];
    check("overlap (drizzle): a claim made meanwhile waits, and gets the delivery only if the first body failed",
      same([kept, undone], [[false, true], [true, "no"]]), { kept, undone });

    const sends = async (key, fails) => {
      const first = sendOnce(db, key, async () => { await sleep(400); if (fails) throw new Error("no"); return "first"; }).catch((e) => e.message);
      await sleep(100);
      return [await sendOnce(db, key, async () => "second"), await first];
    };
    const [answered, retried] = [await sends("kept", false), await sends("undone", true)];
    check("overlap (drizzle): a send made meanwhile under one key waits, and runs only if the first one failed",
      same([answered, retried], [["first", "first"], ["second", "no"]]), { answered, retried });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await pool.end();
  }
  return checks;
}
`);
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks on drizzle, in process over PGlite. */
export const runWorkflowStoreChecks = () => runChecks(false);

/** The checks on MikroORM, over the Postgres at `databaseUrl`, whose schemas are
 *  dropped first, and drizzle's that need more than one connection. */
export async function runWorkflowStoreChecksOnMikroorm({ databaseUrl }) {
  process.env.DATABASE_URL = databaseUrl;
  return [...(await runChecks(true)), ...(await runOverlap(databaseUrl))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--mikroorm")
    ? await runWorkflowStoreChecksOnMikroorm({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runWorkflowStoreChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} workflow-store checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
