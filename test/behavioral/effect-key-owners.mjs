// Whose an effect key is (`src/ir/plan/effect-key.ts`, `EFFECT_KEY_PARTS`), on the
// generated node apps of `effect-key-owners.ddd` (calls to another deployable, both
// adapters) and `leaks/effect-key-sends.ddd` (sends to another database, drizzle only):
//
//   caller     two callers whose requests carry one `Idempotency-Key` each cause
//              their own effect and get its answer        → the `caller` part
//   workflow   one caller's key at two workflows, or at two starts of one, is two
//              keys                                       → the `handler` part
//   reactions  two workflows that react to one event each cause their effect
//                                                          → the `handler` part
//   retry      a caller's request that runs again under its key repeats its effect
//              under the same key, so it happens once     → the `id` part
//   port       the same three, for the key a port adapter is handed
//   purge      a result is dropped with what it answers: 24 hours for a request's,
//              the outbox's window for a message's        → `SEND_RESULT_RETENTION`
//
// A request key is forgotten by deleting its row, as the key store does once it has
// expired: it then takes the next request that carries the key for a new one.
//
//   node effect-key-owners.mjs              drizzle, on PGlite
//   node effect-key-owners.mjs --mikroorm   MikroORM, on the Postgres at DATABASE_URL,
//                                           whose schemas are dropped first
//
// `run.mjs` and `run-mikroorm.mjs` run them after the corpus.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resetDatabase } from "./cases.mjs";
import { applyMigrationsStmt, databasesOfDeployable, MIGRATOR_IMPORT } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const LEDGER_URL = "http://ledger.test";

/** The `FakeBank` adapter: records the key of each payment by its `ref`. */
const BANK = `import type { Sales$Bank } from "../platform/resources/ports";
export const payments: { ref: string; key: string }[] = ((globalThis as any).__payments = []);
export const fakeBank = (): Sales$Bank => ({
  async pay(ref, opts) { payments.push({ ref, key: opts.idempotencyKey }); },
});
`;

/** What both entries share: requests as a tenant's user, and waiting. */
const SHARED = `
const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b1";
const claims = (tenant) => bearer({ id: "u-" + tenant, tenantId: tenant, role: "admin", permissions: [] });
const until = async (pred) => {
  for (let i = 0; i < 600; i += 1) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting for the relay");
};
const caller = (app) => async (tenant, path, body, key) => {
  const r = await app.fetch(new Request("http://x/api" + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: claims(tenant), ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  }));
  const text = await r.text();
  if (r.status >= 300) throw new Error(tenant + " POST " + path + " → " + r.status + " " + text);
  return text ? JSON.parse(text) : undefined;
};
const delivered = (q) => async () => {
  const rows = await q("select dispatched_at, dead_at, last_error from shop.__outbox");
  const parked = rows.find((r) => r.dead_at !== null);
  if (parked) throw new Error("a delivery parked: " + parked.last_error);
  return rows.length > 0 && rows.every((r) => r.dispatched_at !== null);
};
`;

const PGLITE = (dir) => ({
  imports: `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
  open: `
  const pg = new PGlite();
  ${applyMigrationsStmt(dir, "pg")}
  const db = drizzle(pg, { schema });
  const q = async (text) => (await pg.query(text)).rows;
  const close = () => pg.close();`,
});
const MIKROORM = (dir) => ({
  imports: `
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { MikroORM } from "@mikro-orm/postgresql";
import config from ${J(join(dir, "mikro-orm.config.ts"))};
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};`,
  open: `
  const orm = await MikroORM.init(config);
  const db = orm.em;
  await migrate(db, { migrationsFolder: "./migrations" });
  const q = async (text) => db.getConnection().execute(text);
  const close = () => orm.close(true);`,
});

/** The calls: `ledger` is answered here, and each call's key recorded by \`ref\`. */
function callsEntry(dir, mikro) {
  const { imports, open } = (mikro ? MIKROORM : PGLITE)(dir);
  return `
${imports}
import { bootApp } from ${J(join(dir, "host/boot.ts"))};
${SHARED}
export async function run() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const realFetch = globalThis.fetch;
  ${open}
  let stop = async () => {};
  try {
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== ${J(LEDGER_URL)}) return realFetch(input, init);
      calls.push({ ref: JSON.parse(init.body).ref, key: new Headers(init.headers).get("idempotency-key") });
      return new Response(JSON.stringify({ id: crypto.randomUUID() }), { status: 201, headers: { "content-type": "application/json" } });
    };
    const booted = await bootApp(db);
    stop = booted.stop;
    const call = caller(booted.app);
    const keysOf = (...refs) => calls.filter((c) => refs.includes(c.ref)).map((c) => c.key);
    const forget = () => q("delete from shop.__idempotency_key");

    await call(ACME, "/workflows/ask", { ref: "a1" }, "k1");
    await forget();
    await call(GLOBEX, "/workflows/ask", { ref: "b1" }, "k1");
    const owners = keysOf("a1", "b1");
    check("caller: two callers' requests under one key call with two keys", owners.length === 2 && owners[0] !== owners[1], owners);

    await forget();
    await call(ACME, "/workflows/ask", { ref: "a1" }, "k1");
    const [first, again] = keysOf("a1");
    check("retry: a caller's request that runs again calls with the same key", first !== null && first === again, { first, again });

    await forget();
    await call(ACME, "/workflows/ask_again", { ref: "a2" }, "k1");
    check("workflow: one caller's key at two workflows calls with two keys", keysOf("a2").length === 1 && keysOf("a2")[0] !== first, { first, second: keysOf("a2") });

    await forget();
    await call(ACME, "/workflows/ask/twice", { ref: "a3" }, "k1");
    check("workflow: one caller's key at two starts of one workflow calls with two keys", keysOf("a3").length === 1 && keysOf("a3")[0] !== first, { first, named: keysOf("a3") });

    const { id } = await call(ACME, "/orders", { ref: "o1" });
    await call(ACME, "/orders/" + id + "/place", {});
    await until(delivered(q));
    const reactions = [...keysOf("first"), ...keysOf("second")];
    check("reactions: two workflows on one event call with two keys", reactions.length === 2 && reactions[0] !== reactions[1], reactions);
    // The port: the same keys, handed to an adapter.
    const payments = globalThis.__payments;
    const paid = (ref) => payments.filter((c) => c.ref === ref).map((c) => c.key);
    await forget();
    await call(ACME, "/pay-one", { ref: "p1" }, "k1");
    await forget();
    await call(ACME, "/pay-one", { ref: "p1" }, "k1");
    await forget();
    await call(GLOBEX, "/pay-one", { ref: "p2" }, "k1");
    await forget();
    await call(ACME, "/pay-two", { ref: "p3" }, "k1");
    const [own, repeated] = paid("p1");
    check("port: a caller's request that runs again pays under the same key", paid("p1").length === 2 && own === repeated, payments);
    check("port: another caller's request, and another handler, pay under their own", new Set([own, ...paid("p2"), ...paid("p3")]).size === 3, payments);
    check("port: two workflows on one event pay under two keys", new Set([...paid("first"), ...paid("second")]).size === 2, payments);

    // A start a send reaches keys under its sender's key, the step that sent it.
    const twiceRun = async (path, body) => {
      await forget();
      await call(ACME, path, body, "k2");
      await forget();
      await call(ACME, path, body, "k2");
    };
    const both = (ref) => [keysOf(ref), paid(ref)];
    const repeats = (keys) => keys.length === 2 && keys[0] === keys[1];
    await twiceRun("/workflows/outer", { ref: "outer" });
    const sent = [...both("inner-a"), ...both("inner-b")];
    check("sent: a retried request's sent starts call and pay under the same keys", sent.every(repeats), sent);
    check("sent: two sends of one record are two keys", new Set(sent.map((k) => k[0])).size === 4, sent);
    const own2 = both("outer");
    check("sent: the sender's own call and payment keep the sender's base and first position",
      own2.every(repeats) && own2[0][0].endsWith(":ledger.createEntry:0") && !own2[0][0].includes("StartInner") && !own2[1][0].includes("StartInner"), own2);
    await twiceRun("/inner", { ref: "routed" });
    check("sent: a route that sends the start repeats its keys", both("routed").every(repeats), both("routed"));

    calls.push(...payments);
    check("no key shows the client's key or who called", calls.every((c) => !/k1|acme|globex/.test(c.key)), calls);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    globalThis.fetch = realFetch;
    await stop();
    await close();
  }
  return checks;
}
`;
}

/** The sends, on two databases. */
function sendsEntry(dir, [main, ledger]) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { bootApp } from ${J(join(dir, "host/boot.ts"))};
import { systemScope } from ${J(join(dir, "platform/store.ts"))};
import { startSendResultPurge } from ${J(join(dir, "platform/send-results-purge.ts"))};
${SHARED}
export async function run() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const mainPg = new PGlite();
  const ledgerPg = new PGlite();
  let stop = async () => {};
  try {
    ${applyMigrationsStmt(dir, "mainPg", main)}
    ${applyMigrationsStmt(dir, "ledgerPg", ledger)}
    const ledgerDb = drizzle(ledgerPg, { schema });
    const booted = await bootApp(drizzle(mainPg, { schema }), { databases: { ${J(ledger)}: ledgerDb } });
    stop = booted.stop;
    const call = caller(booted.app);
    const q = async (text) => (await mainPg.query(text)).rows;
    const l = async (text) => (await ledgerPg.query(text)).rows;
    const bills = async (...refs) => (await l("select tenant_id, ref, id from billing.bills order by ref, tenant_id")).filter((b) => refs.includes(b.ref));
    const forget = () => q("delete from shop.__idempotency_key");
    const run = (tenant, ref) => call(tenant, "/workflows/open_only", { ref, amt: 1 }, "k1");

    const mine = await run(ACME, "r1");
    await forget();
    const theirs = await run(GLOBEX, "r1");
    const both = await bills("r1");
    check("caller: two callers' requests under one key each open a bill and get its id",
      both.length === 2 && both[0].tenant_id === ACME && both[0].id === mine && both[1].tenant_id === GLOBEX && both[1].id === theirs, { mine, theirs, both });

    await forget();
    const again = await run(ACME, "r1");
    check("retry: a caller's request that runs again gets the stored result", again === mine && (await bills("r1")).length === 2, { mine, again });

    const { id } = await call(ACME, "/orders", { ref: "o1" });
    await call(ACME, "/orders/" + id + "/place", {});
    await until(delivered(q));
    const opened = await bills("first", "second");
    check("reactions: two workflows on one event each open their bill", opened.map((b) => b.ref).join() === "first,second", opened);

    await forget();
    const outer = () => call(ACME, "/workflows/outer", { ref: "n1" }, "k2");
    await outer();
    await forget();
    await outer();
    check("sent: a sent start's write to another database happens once when the request runs again", (await bills("n1")).length === 1, await bills("n1"));

    // purge: \`old\` is a row from before a key named its kind.
    await l("delete from shop.__send_result");
    const rows = { "request-key:23h": 23, "request-key:25h": 25, "message:25h": 25, "message:6d": 144, "message:8d": 192, "old:Billing.OpenBill:0": 25 };
    const fill = async () => { for (const [key, hours] of Object.entries(rows)) await l("insert into shop.__send_result (key, created_at) values ('" + key + "', now() - interval '" + hours + " hours') on conflict do nothing"); };
    const left = async (days) => {
      await fill();
      if (days === undefined) delete process.env.OUTBOX_RETENTION_DAYS;
      else process.env.OUTBOX_RETENTION_DAYS = days;
      const before = (await l("select key from shop.__send_result")).length;
      startSendResultPurge(ledgerDb)();
      await until(async () => (await l("select key from shop.__send_result")).length < before);
      return (await l("select key from shop.__send_result order by key")).map((r) => r.key).join(" ");
    };
    const [byDefault, twoDays, never] = [await left(), await left("2"), await left("0.1")];
    check("purge: a request's result goes after 24 hours, a message's with the outbox's window",
      byDefault === "message:25h message:6d request-key:23h" && twoDays === "message:25h request-key:23h", { byDefault, twoDays });
    check("purge: a shorter outbox window keeps a message's result 24 hours all the same", never === "request-key:23h", never);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await stop();
    await mainPg.close();
    await ledgerPg.close();
  }
  return checks;
}
`;
}

/** Generate \`model\`, bundle its entry, run it. */
async function runModel(model, label, mikro, entrySource) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-effect-keys-"));
  const work = join(HERE, ".work", "effect-key-owners");
  mkdirSync(work, { recursive: true });
  try {
    const text = readFileSync(join(HERE, model), "utf8");
    const src = join(genDir, "system.ddd");
    writeFileSync(src, mikro ? text.replace("platform: node", "platform: node { persistence: mikroorm }") : text);
    if (model === "effect-key-owners.ddd") {
      mkdirSync(join(genDir, "shop", "adapters"), { recursive: true });
      writeFileSync(join(genDir, "shop", "adapters", "fake-bank.ts"), BANK);
    }
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "shop");
    // The harness installs drizzle and PGlite; MikroORM is the generated project's.
    if (mikro) {
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
      await resetDatabase(process.env.DATABASE_URL);
    }
    const at = mikro ? dir : work;
    const entry = join(at, "effect-keys-entry.mts");
    const bundle = join(at, `effect-keys-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(dir, mikro));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    process.env.LEDGER_URL = LEDGER_URL;
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return (await run()).map((c) => ({ ...c, name: `${label}: ${c.name}` }));
    } finally {
      process.chdir(cwd);
    }
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks on drizzle, in process over PGlite. */
export async function runEffectKeyOwnerChecks() {
  return [
    ...(await runModel("effect-key-owners.ddd", "calls", false, callsEntry)),
    ...(await runModel("leaks/effect-key-sends.ddd", "sends", false, (dir) => sendsEntry(dir, databasesOfDeployable(dir)))),
  ];
}

/** The calls on MikroORM, over the Postgres at `databaseUrl`. */
export async function runEffectKeyOwnerChecksOnMikroorm({ databaseUrl }) {
  process.env.DATABASE_URL = databaseUrl;
  return runModel("effect-key-owners.ddd", "calls", true, callsEntry);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = process.argv.includes("--mikroorm")
    ? await runEffectKeyOwnerChecksOnMikroorm({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runEffectKeyOwnerChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} effect-key checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
