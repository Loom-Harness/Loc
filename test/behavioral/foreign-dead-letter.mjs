// A listener of another service's event, on the generated code of `billing` in
// `foreign-dead-letter.ddd`: `billing` declares no channel, and the event's context is
// not in it.  The in-memory transport stands in for the broker, and the checks publish
// the envelopes that `shop` would.
//
//   parks     the refused delivery is a dead letter of the listener's own context
//   payload   it shows the event's declared fields, each under its mask, and nothing the
//             runtime keeps beside them
//   undeclared  a letter of an event, or with a field, that this version does not declare
//             is listed, and shows neither
//   retry     it applies once
//   foreign id  an envelope whose id is no uuid runs its listener once, sent twice; two
//             senders may use one id
//   error     a letter names the field of a value its listener could not store, not the
//             value: a masked, a secret and an internal one, each to who may list letters
//   version   an event this version does not carry waits, unspent, and after an hour is a
//             letter that shows its type alone; the next version applies one that waits,
//             and one that is retried, once, and drops the letter of an event nobody hears
//
//   node foreign-dead-letter.mjs [--mikroorm]     (from test/behavioral, after `npm ci`;
//                                                 `--mikroorm` with DATABASE_URL set)
//
// `run.mjs` and `run-mikroorm.mjs` run it after the corpus.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resetDatabase } from "./cases.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const ADDRESS = "foreign_dead_letter.Orders.Lifecycle";

/** How each adapter opens the database, as source of the bundled entry. */
const DRIZZLE = (dir) => ({
  imports: `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
  open: `
  const pglite = before?.engine ?? new PGlite();
  const db = drizzle(pglite, { schema });
  const q = async (sql) => (await pglite.query(sql)).rows;
  const engine = pglite;
  const close = () => pglite.close();
  if (before === undefined) { ${applyMigrationsStmt(dir)} }`,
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
  const engine = undefined;
  const close = () => orm.close(true);
  await migrate(db, { migrationsFolder: ${J(join(dir, "migrations"))} });`,
});

function appSource(deplDir, adapter) {
  return `
${adapter.imports}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { createInProcessTransport } from ${J(join(deplDir, "host/channels.ts"))};

export const authorization = (id) => bearer({ id });

/** \`before\`: the app that ran on this database so far. */
export async function boot(before) {
  ${adapter.open}
  const broker = createInProcessTransport();
  return { ...(await bootApp(db, { channelTransport: () => broker })), broker, q, engine, close };
}
`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mod, next) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let booted;
  try {
    booted = await mod.boot();
    const call = async (method, path, body, who = "ann") => {
      const r = await booted.app.fetch(
        new Request("http://x" + path, {
          method,
          headers: { "content-type": "application/json", authorization: mod.authorization(who) },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      const t = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${t}`);
      return t ? JSON.parse(t) : null;
    };
    const until = async (probe, ms = 15_000) => {
      const end = Date.now() + ms;
      let value = await probe();
      while (!value && Date.now() < end) {
        await sleep(200);
        value = await probe();
      }
      return value;
    };
    const publish = (id, order, source = "/foreigndeadletter/Orders", type = "Orders.OrderPlaced", data = { order, note: "n", margin: 7 }, attributes = {}) =>
      booted.broker.publish(ADDRESS, {
        specversion: "1.0",
        id,
        type,
        source,
        time: new Date().toISOString(),
        datacontenttype: "application/json",
        channel: ADDRESS,
        ...attributes,
        data,
      });
    const letters = (who) => call("GET", "/api/dead_letters/billing", undefined, who);
    const invoicesOf = async (order) =>
      (await call("GET", "/api/invoices?pageSize=100")).items.filter((i) => i.order === order).length;

    const gate = await call("POST", "/api/gates", {});
    const first = randomUUID();
    await publish(randomUUID(), first);
    const parked = await until(async () => {
      const list = await letters();
      return list.total > 0 ? list.items : undefined;
    });
    check(
      "parks: the refused delivery of another service's event is a letter of the listener's context",
      parked?.length === 1 && parked[0].type === "Orders.OrderPlaced" && parked[0].destination.startsWith("Billing/create/Bill."),
      parked,
    );
    check(
      "payload: a caller the mask refuses sees the event without the masked value, and no key of the runtime",
      J(Object.entries(parked?.[0].payload ?? {}).sort()) === J([["margin", null], ["note", "n"], ["order", first], ["type", "Orders.OrderPlaced"]]),
      parked?.[0].payload,
    );
    check("payload: a caller the mask admits sees the value", (await letters("bob")).items[0]?.payload.margin === 7, {});
    const stored = async (type, destination, payload) =>
      booted.q(`insert into billing.__outbox (id, occurred_at, type, payload, attempts, dead_at, message_id, kind, destination) values ('${randomUUID()}', now(), '${type}', '${J({ ...payload, type })}', 12, now(), '${randomUUID()}', 'listener', '${destination}')`);
    await stored("Orders.OrderGone", "Billing/on/Old.Orders.OrderGone", { pin: "1234" });
    await stored("Orders.OrderPlaced", "Billing/create/Bill.Orders.OrderPlaced", { note: "older", pin: "1234" });
    await stored("Orders.OrderTagged", "Billing/create/TagPin.Orders.OrderTagged", { card: { pan: "1", cvv: "9" }, cards: [{ pan: "2", cvv: "8" }] });
    await stored("Orders.OrderPlaced", "Shipping/create/Send.Orders.OrderPlaced", { note: "elsewhere" });
    const shown = (await letters("bob")).items.filter((l) => l.id !== parked?.[0].id).map((l) => J(l.payload)).sort();
    check(
      "undeclared: the letters are listed without what this version does not declare, inside a value and a list too, and another listener's is not",
      J(shown) === J([J({ type: "Orders.OrderGone" }), J({ type: "Orders.OrderPlaced", note: "older" }), J({ type: "Orders.OrderTagged", card: { pan: "1" }, cards: [{ pan: "2" }] })].sort()),
      shown,
    );
    await booted.q("delete from billing.__outbox where attempts = 12");
    await call("POST", `/api/gates/${gate.id}/flip`);
    if (parked) await call("POST", `/api/dead_letters/billing/${parked[0].id}/retry`);
    await until(async () => (await invoicesOf(first)) > 0);
    check("retry: once its cause is gone it applies once", (await invoicesOf(first)) === 1 && (await letters()).total === 0, {});

    const [second, third] = [randomUUID(), randomUUID()];
    await publish("order-1", second);
    await publish("order-1", second);
    await publish("order-1", third, "/another/sender");
    await until(async () => (await invoicesOf(second)) > 0 && (await invoicesOf(third)) > 0);
    await sleep(1500);
    check("foreign id: an envelope whose id is no uuid runs its listener once, sent twice", (await invoicesOf(second)) === 1, await invoicesOf(second));
    check("foreign id: the same id from another sender is another event", (await invoicesOf(third)) === 1, await invoicesOf(third));

    const bad = { desk: "masked-value", pin: "secret-value", slip: "internal-value" };
    await publish(randomUUID(), randomUUID(), undefined, "Orders.OrderTagged", { order: randomUUID(), ...bad, card: { pan: "1" }, cards: [] });
    const tagged = await until(async () => {
      const { items } = await letters();
      return items.length === 3 ? items : undefined;
    }, 30_000);
    const reasons = Object.fromEntries((tagged ?? []).map((l) => [l.destination.split(/[/.]/)[2], l.error]));
    check(
      "error: a letter names the field, not the value the database refused",
      Object.values(bad).every((v) => !J(tagged ?? v).includes(v)) &&
        Object.entries({ TagDesk: "desk", TagPin: "pin", TagSlip: "slip" }).every(([listener, field]) => reasons[listener]?.endsWith(`[22P02] (about the value of '${field}')`)),
      tagged,
    );
    await booted.q("delete from billing.__outbox where dead_at is not null");

    const [cancelled, late] = [randomUUID(), randomUUID()];
    const unknown = async () =>
      booted.q("select type, attempts, dispatched_at, dead_at, payload from billing.__outbox where kind = 'received' order by position");
    await publish(randomUUID(), cancelled, undefined, "Orders.OrderCancelled");
    await publish(randomUUID(), randomUUID(), undefined, "Orders.OrderNoted");
    await until(async () => (await unknown()).length === 2);
    await sleep(1500);
    check(
      "version: an event this version does not carry waits, unspent",
      (await unknown()).every((r) => r.attempts === 0 && r.dispatched_at === null && r.dead_at === null) && (await letters()).total === 0,
      await unknown(),
    );
    await booted.q("update billing.__outbox set occurred_at = now() - interval '61 minutes' where kind = 'received'");
    await until(async () => (await letters()).total === 2);
    const given = (await letters()).items;
    check(
      "version: after an hour it is a letter that says why, and shows its type alone",
      given.length === 2 && given.every((l) => J(l.payload) === J({ type: l.type }) && l.error === `this version of the app does not know ${l.type} on the channel it came from; deploy the newer version, or discard the letter`),
      given,
    );
    const lateId = randomUUID();
    const causesOfLate = async () =>
      (await booted.q(`select kind, payload from billing.__outbox where message_id = '${lateId}' order by position`)).map((r) => [r.kind, r.payload.__origin?.causedBy]);
    await publish(lateId, late, undefined, "Orders.OrderCancelled", { order: late, note: "n", margin: 7 }, { causedby: "ann" });
    await until(async () => (await unknown()).length === 3);
    check("version: a waiting event keeps who caused it", J(await causesOfLate()) === J([["received", "ann"]]), await causesOfLate());

    await booted.stop();
    booted = await (await next()).boot(booted);
    await until(async () => (await invoicesOf(late)) > 0);
    check("version: the next version applies one that waited", (await invoicesOf(late)) === 1, await unknown());
    check(
      "version: and its listeners run for whoever caused it",
      (await causesOfLate()).filter(([kind]) => kind !== "received").length > 0 && (await causesOfLate()).every(([, by]) => by === "ann"),
      await causesOfLate(),
    );
    const letter = (await letters()).items.find((l) => l.type === "Orders.OrderCancelled");
    await call("POST", `/api/dead_letters/billing/${letter.id}/retry`);
    await until(async () => (await invoicesOf(cancelled)) > 0);
    check("version: and one that is retried", (await invoicesOf(cancelled)) === 1, await unknown());
    // The relay cleans up every five minutes.
    const now = Date.now;
    Date.now = () => now() + 6 * 60_000;
    await until(async () => (await letters()).total === 0);
    Date.now = now;
    check("version: a letter of an event nobody hears is gone", (await letters()).total === 0, await letters());
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop().catch(() => undefined);
    await booted?.close().catch(() => undefined);
  }
  return checks;
}

/** The model of the next version: two more events on the channel, one of them heard.  Its
 *  tables are the same. */
function nextVersion(text) {
  const edits = [
    ["published event OrderPlaced", "published event OrderCancelled { order: Order id }\n      published event OrderNoted { order: Order id }\n      published event OrderPlaced"],
    ["carries: [OrderPlaced", "carries: [OrderPlaced, OrderCancelled, OrderNoted"],
    ["create(e: Orders.OrderPlaced) by e.order {", "create cancelled(c: Orders.OrderCancelled) by c.order { send NoteInvoice { order: c.order } }\n        create(e: Orders.OrderPlaced) by e.order {"],
  ];
  return edits.reduce((t, [from, to]) => {
    if (!t.includes(from)) throw new Error(`the model has no \`${from}\``);
    return t.replace(from, to);
  }, text);
}

/** Generate `billing` of the model `text` and bundle its entry; returns the module. */
async function bundled(name, text, mikroorm) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-foreign-dead-letter-"));
  const workDir = join(HERE, ".work", `${name}${mikroorm ? "-mikroorm" : ""}`);
  mkdirSync(workDir, { recursive: true });
  const model = join(genDir, "system.ddd");
  writeFileSync(model, mikroorm ? text.replaceAll("platform: node", "platform: node { persistence: mikroorm }") : text);
  execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", model, "-o", genDir], { stdio: "pipe" });
  const entry = join(workDir, "app.mts");
  writeFileSync(entry, appSource(join(genDir, "billing"), (mikroorm ? MIKROORM : DRIZZLE)(join(genDir, "billing"))));
  const bundle = join(workDir, `app-${Date.now()}.mjs`);
  await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
  // The migrations are read from it at boot.
  const drop = () => rmSync(genDir, { recursive: true, force: true });
  // Loaded only when it runs: each app sets the shared driver up for itself.
  return { load: () => import(pathToFileURL(bundle).href), drop };
}

/** Run the checks on the app of the model and its next version; returns the checks. */
async function runChecks(mikroorm) {
  await startMockIssuer();
  process.env.LOG_LEVEL ??= "silent";
  process.env.OUTBOX_MAX_ATTEMPTS ??= "2";
  const text = readFileSync(join(HERE, "foreign-dead-letter.ddd"), "utf8");
  const app = await bundled("foreign-dead-letter", text, mikroorm);
  const next = await bundled("foreign-dead-letter-next", nextVersion(text), mikroorm);
  try {
    return await run(await app.load(), next.load);
  } finally {
    app.drop();
    next.drop();
  }
}

export const runForeignDeadLetterChecks = () => runChecks(false);

/** The same checks on `persistence: mikroorm`, over the real Postgres at `databaseUrl`. */
export async function runForeignDeadLetterChecksOnMikroorm({ databaseUrl }) {
  await resetDatabase(databaseUrl);
  process.env.DATABASE_URL = databaseUrl;
  return runChecks(true);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--mikroorm")
    ? await runForeignDeadLetterChecksOnMikroorm({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runForeignDeadLetterChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} foreign-dead-letter checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
