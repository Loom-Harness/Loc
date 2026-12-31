// The built-in `DeadLetter` aggregate on node, checked on the generated code
// against PGlite.
//
// `dead-letters.ddd` raises one durable event, `OrderPlaced`, heard by the
// workflow `Fulfil`, which passes the order's `Gate` — and fails while the gate
// is shut.  The relay under test is the generated `startOutboxRelay`, driven
// with a short interval and the shipped five attempts, so a failing delivery
// parks within the run.  Each check names the mechanism it rests on:
//
//   parks       the failing listener's row parks after five attempts
//                                                        → the relay's policy
//   read        the parked row lists and reads by id as a DeadLetter, with its
//               event, destination, attempts and error  → the built-in reader
//   masks       the payload's masked event field is null unless the caller
//               passes its predicate                     → eventPayloadMasks
//   sort        no list orders by the payload, whose masked fields the
//               database would compare                   → sortableFields
//   handler     a queryHandler reads it through `DeadLetter.all()`
//                                                        → the ambient repository
//   read gate   a caller without `opsRead` gets 403      → `read DeadLetter requires`
//   tenant      another tenant lists none and reads 404  → the tenant floor
//   write gate  a caller without `opsRetry` gets 403 and the row stays parked
//                                                        → `write DeadLetter requires`
//   retry       once the gate opens, a permitted retry delivers it as its
//               original origin, and it leaves the list  → the retry effect
//   discard     a discarded row is gone and its listener never ran
//                                                        → the discard effect
//   retention   with DEAD_LETTER_RETENTION_DAYS the relay deletes the older
//               letters and says how many of which event; without it none goes
//                                                        → `expireLetters`
//   no write    with no `write DeadLetter` line, retry and discard are 403 even
//               for a permitted reader                   → refused until gated
//
// Not a corpus `test e2e`: a park needs five failed attempts on the relay's
// backoff, which outlasts the harness's per-request settle.
//
//   node dead-letters.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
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

// `unwritten` is the same model without its `write DeadLetter` line: the
// operations of a built-in are refused until one gates them.
function entrySource(deplDir, unwritten) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { createInProcessDispatcher } from ${J(join(deplDir, "host/workflows.ts"))};
import { startOutboxRelay } from ${J(join(deplDir, "host/outbox.ts"))};
import { baseLogger } from ${J(join(deplDir, "platform/obs/log.ts"))};

const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b1";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const claims = (tenantId, permissions) =>
  bearer({ id: "u-" + tenantId, tenantId, permissions });

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop = () => {};
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    process.env.SCRAPE_TOKEN = "scrape";
    // Boot as deployed (the sign-in, the tenancy registry), then
    // swap boot's relay for one with a short interval.
    const booted = await bootApp(db, { infra: "in-process" });
    await booted.stop();
    const app = booted.app;
    const send = async (who, method, path, body) => {
      const r = await app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: who },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const ok = async (who, method, path, body) => {
      const r = await send(who, method, path, body);
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + JSON.stringify(r.body));
      return r.body;
    };
    const q = async (sql) => (await pglite.query(sql)).rows;
    const until = async (pred, ms = 20000) => {
      const end = Date.now() + ms;
      for (;;) {
        if (await pred()) return true;
        if (Date.now() > end) return false;
        await sleep(25);
      }
    };

    const SHOP = "ops.shop", READ = "ops.opsRead", RETRY = "ops.opsRetry";
    const clerk = claims(ACME, [SHOP]);
    const reader = claims(ACME, [READ]);
    const operator = claims(ACME, [READ, RETRY]);
    const stranger = claims(GLOBEX, [READ, RETRY]);

    stop = startOutboxRelay(db, (work) => createInProcessDispatcher(work), { intervalMs: 5, maxAttempts: 5 });
    const parkedCount = async () => (await q("select count(*)::int as n from d.__outbox where dead_at is not null"))[0].n;

    // parks
    const gate = (await ok(clerk, "POST", "/api/gates", { open: false, passed: 0 })).id;
    const order = (await ok(clerk, "POST", "/api/orders", { gate })).id;
    await ok(clerk, "POST", "/api/orders/" + order + "/place", {});
    await until(async () => (await parkedCount()) === 1);
    const raw = await q("select attempts, last_error from d.__outbox where dead_at is not null");
    check("parks: a listener refused by its own rule parks its row at the first attempt", raw.length === 1 && raw[0].attempts === 1 && raw[0].last_error, raw);

    if (${unwritten}) {
      const [row] = (await ok(reader, "GET", "/api/dead_letters/orders")).items;
      const retried = await send(operator, "POST", "/api/dead_letters/orders/" + row.id + "/retry", {});
      const discarded = await send(operator, "POST", "/api/dead_letters/orders/" + row.id + "/discard", {});
      await sleep(100);
      check("no write line: a permitted reader cannot retry or discard, and the row stays parked",
        retried.status === 403 && discarded.status === 403 && (await parkedCount()) === 1, { retried, discarded });
      return checks;
    }

    // metric: the parked gauge per listener, read off the scrape route.
    const parkedSamples = async () => {
      const r = await app.fetch(new Request("http://x/metrics", { headers: { authorization: "Bearer scrape" } }));
      return (await r.text()).split(String.fromCharCode(10)).filter((l) => l.startsWith("outbox_parked_deliveries{"));
    };
    const LABEL = 'outbox_parked_deliveries{listener="Orders/create/Fulfil.Orders.OrderPlaced"} 1';
    const counted = await parkedSamples();
    check("metric: the parked row is counted under its listener", counted.length === 1 && counted[0] === LABEL, counted);

    // read
    const list = await send(reader, "GET", "/api/dead_letters/orders");
    const letter = list.body?.items?.[0];
    check("read: the parked row lists as a DeadLetter of its event, destination, attempts and error, its payload without the row's origin",
      list.status === 200 && list.body.items.length === 1 && letter.type === "Orders.OrderPlaced" &&
        letter.attempts === 1 && typeof letter.error === "string" && letter.destination === "Orders/create/Fulfil.Orders.OrderPlaced" &&
        letter.payload?.order === order && !("__origin" in letter.payload) && typeof letter.deadAt === "string", list);
    const byId = await send(reader, "GET", "/api/dead_letters/orders/" + letter?.id);
    check("read: the dead letter reads by id", byId.status === 200 && byId.body.id === letter?.id, byId);

    // masks
    const asOperator = await send(operator, "GET", "/api/dead_letters/orders/" + letter?.id);
    check("masks: an event field's mask unless redacts the payload for a caller it does not admit",
      letter?.payload?.note === null && asOperator.body?.payload?.note === "confidential", { reader: letter?.payload, operator: asOperator.body?.payload });

    // sort: the database would order by the event as stored, masked note included.
    const sorted = await Promise.all(["/api/dead_letters/orders", "/api/ops/stuck"].flatMap((path) =>
      ["payload", "deadAt"].map(async (key) => (await send(reader, "GET", path + "?sort=" + key)).status)));
    check("sort: neither list orders by the payload, and both order by when it parked",
      sorted[0] >= 400 && sorted[0] < 500 && sorted[1] === 200 && sorted[2] >= 400 && sorted[2] < 500 && sorted[3] === 200, sorted);

    // handler
    const stuck = await send(reader, "GET", "/api/ops/stuck");
    check("handler: a queryHandler reads it through DeadLetter.all()", stuck.status === 200 && stuck.body.items?.length === 1 && stuck.body.items[0].id === letter?.id, stuck);

    // read gate
    const noRead = await send(clerk, "GET", "/api/dead_letters/orders");
    const noReadById = await send(clerk, "GET", "/api/dead_letters/orders/" + letter?.id);
    check("read gate: a caller without opsRead gets 403 on the list and by id", noRead.status === 403 && noReadById.status === 403, { noRead, noReadById });

    // tenant
    const other = await send(stranger, "GET", "/api/dead_letters/orders");
    const otherById = await send(stranger, "GET", "/api/dead_letters/orders/" + letter?.id);
    const otherRetry = await send(stranger, "POST", "/api/dead_letters/orders/" + letter?.id + "/retry", {});
    check("tenant: another tenant lists none, and reads and retries 404", other.status === 200 && other.body.items.length === 0 && otherById.status === 404 && otherRetry.status === 404, { other, otherById, otherRetry });

    // write gate
    const noRetry = await send(reader, "POST", "/api/dead_letters/orders/" + letter?.id + "/retry", {});
    const noDiscard = await send(reader, "POST", "/api/dead_letters/orders/" + letter?.id + "/discard", {});
    await sleep(100);
    check("write gate: a caller without opsRetry gets 403 and the row stays parked",
      noRetry.status === 403 && noDiscard.status === 403 && (await parkedCount()) === 1, { noRetry, noDiscard });

    // retry
    await ok(clerk, "POST", "/api/gates/" + gate + "/update", { open: true });
    const retried = await send(operator, "POST", "/api/dead_letters/orders/" + letter?.id + "/retry", {});
    await until(async () => (await ok(clerk, "GET", "/api/gates/" + gate)).passed === 1);
    const after = await send(reader, "GET", "/api/dead_letters/orders");
    const delivered = await q("select dispatched_at, dead_at, attempts from d.__outbox where id = '" + letter?.id + "'");
    check("retry: a permitted retry delivers it as its origin, and it leaves the list",
      retried.status === 204 && (await ok(clerk, "GET", "/api/gates/" + gate)).passed === 1 &&
        after.body.items.length === 0 && delivered[0]?.dispatched_at !== null && delivered[0]?.dead_at === null,
      { retried, after, delivered });

    // discard
    const shut = (await ok(clerk, "POST", "/api/gates", { open: false, passed: 0 })).id;
    const order2 = (await ok(clerk, "POST", "/api/orders", { gate: shut })).id;
    await ok(clerk, "POST", "/api/orders/" + order2 + "/place", {});
    await until(async () => (await parkedCount()) === 1);
    const second = (await ok(reader, "GET", "/api/dead_letters/orders")).items[0];
    const discarded = await send(operator, "POST", "/api/dead_letters/orders/" + second?.id + "/discard", {});
    const gone = await send(reader, "GET", "/api/dead_letters/orders/" + second?.id);
    await sleep(100);
    const drained = await parkedSamples();
    check("metric: with no parked row left the listener drops out", drained.length === 0, drained);
    check("discard: a discarded row is gone and its listener never ran",
      discarded.status === 204 && gone.status === 404 && (await q("select count(*)::int as n from d.__outbox where id = '" + second?.id + "'"))[0].n === 0 &&
        (await ok(clerk, "GET", "/api/gates/" + shut)).passed === 0,
      { discarded, gone });

    // bulk retry: the hand-written handler over a paged read and a loop.
    const third = (await ok(clerk, "POST", "/api/orders", { gate: shut })).id;
    await ok(clerk, "POST", "/api/orders/" + third + "/place", {});
    await until(async () => (await parkedCount()) === 1);
    const bulk = (who, qs) => send(who, "POST", "/api/ops/dead-letters/retry" + qs);
    const noFilter = await bulk(operator, "");
    const noGrant = await bulk(reader, "?type=Orders.OrderPlaced");
    const foreign = await bulk(stranger, "?type=Orders.OrderPlaced");
    const miss = await bulk(operator, "?destination=nowhere");
    check("bulk retry: no filter is 422, no write grant 403, another tenant or a filter matching nothing retries none",
      noFilter.status === 422 && noGrant.status === 403 && foreign.status === 200 && foreign.body.retried === 0 &&
        miss.status === 200 && miss.body.retried === 0 && (await parkedCount()) === 1,
      { noFilter, noGrant, foreign, miss });
    await ok(clerk, "POST", "/api/gates/" + shut + "/update", { open: true });
    const all = await bulk(operator, "?type=Orders.OrderPlaced");
    await until(async () => (await ok(clerk, "GET", "/api/gates/" + shut)).passed === 1);
    const twice = await bulk(operator, "?type=Orders.OrderPlaced");
    check("bulk retry: re-queues the matching rows, answers { retried, more }, and a repeat counts none",
      all.status === 200 && all.body.retried === 1 && all.body.more === false &&
        twice.body.retried === 0 && (await ok(clerk, "GET", "/api/gates/" + shut)).passed === 1,
      { all, twice });

    // retention
    const orders = [];
    for (let i = 0; i < 2; i++) {
      const closed = (await ok(clerk, "POST", "/api/gates", { open: false, passed: 0 })).id;
      const o = (await ok(clerk, "POST", "/api/orders", { gate: closed })).id;
      await ok(clerk, "POST", "/api/orders/" + o + "/place", {});
      orders.push(o);
    }
    await until(async () => (await parkedCount()) === 2);
    await q("update d.__outbox set dead_at = now() - interval '3 days' where payload->>'order' = '" + orders[0] + "'");
    const parkedOrders = async () => (await q("select payload->>'order' as o from d.__outbox where dead_at is not null")).map((r) => r.o);
    const purging = async (days) => {
      stop();
      if (days === undefined) delete process.env.DEAD_LETTER_RETENTION_DAYS;
      else process.env.DEAD_LETTER_RETENTION_DAYS = days;
      stop = startOutboxRelay(db, (work) => createInProcessDispatcher(work), { intervalMs: 5, maxAttempts: 5, purgeMs: 20 });
      await sleep(1500);
      return parkedOrders();
    };
    const unset = await purging(undefined);
    const logged = [];
    const warn = baseLogger.warn;
    baseLogger.warn = (line) => logged.push(line);
    const kept = await purging("4");
    const quiet = logged.length;
    const left = await purging("2");
    baseLogger.warn = warn;
    delete process.env.DEAD_LETTER_RETENTION_DAYS;
    check("retention: a letter stays without DEAD_LETTER_RETENTION_DAYS and until its age, then goes with one log line",
      unset.length === 2 && kept.length === 2 && quiet === 0 && left.length === 1 && left[0] === orders[1] &&
        JSON.stringify(logged) === JSON.stringify([{ event: "dead_letters_expired", count: 1, events: { "Orders.OrderPlaced": 1 } }]),
      { unset, kept, left, logged });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    stop();
    await sleep(50);
    await pglite.close();
  }
  return checks;
}
`;
}

/** Generate one variant of the model, bundle the entry, run its checks. */
async function runVariant(source, unwritten) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-dead-letters-"));
  const workDir = join(HERE, ".work", "dead-letters");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(genDir, "dead-letters.ddd");
    writeFileSync(src, source);
    const out = join(genDir, "out");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", out], { stdio: "pipe" });
    const deplDir = join(out, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir, unwritten));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks of the gated model, then of the same model without its write line. */
export async function runDeadLetterChecks() {
  const source = readFileSync(join(HERE, "dead-letters.ddd"), "utf8");
  const noWrite = source.replace(/^\s*write DeadLetter requires .*\n/m, "");
  if (noWrite === source) throw new Error("dead-letters.ddd has no `write DeadLetter` line to drop");
  return [...(await runVariant(source, false)), ...(await runVariant(noWrite, true))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runDeadLetterChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} dead-letter checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
