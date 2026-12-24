// The built-in `DeadLetter` aggregate on node with `persistence: mikroorm`,
// checked on the generated server against a real Postgres.
//
// The model is `dead-letters.ddd`, the drizzle checks' own (dead-letters.mjs).
// `Fulfil` fails while the order's gate is shut, so the relay parks its row;
// the checks then read, retry and discard that row over HTTP:
//
//   read        the parked row lists and reads by id, its payload without the
//               row's origin                  → the entity over the outbox table
//   handler     a queryHandler reads it through `DeadLetter.all()`
//   masks       the payload's masked event field is null unless the caller
//               passes its predicate          → eventPayloadMasks
//   scope       a parked row of an event the context does not declare, and a
//               pending row, are not dead letters        → the row filter
//   tenant      another tenant lists none and gets 404   → the tenant floor
//   retry       the row leaves the list with a fresh budget and is delivered
//   discard     the row is gone and its listener never ran
//
// The MikroORM relay delivers per event and records neither the destination,
// the tenant nor the error of a row (#6867), so the checks write those three
// columns onto the parked row themselves.
//
//   node dead-letters-mikroorm.mjs      (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { resetDatabase } from "./cases.mjs";
import { stopServer, waitForPort, waitForPortFree } from "./proc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const claims = (tenantId, permissions) =>
  Buffer.from(JSON.stringify({ id: `u-${tenantId}`, tenantId, permissions })).toString("base64");

export async function runMikroDeadLetterChecks(databaseUrl, port) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-dead-letters-mikro-"));
  let server;
  let client;
  let serverLog = "";
  try {
    const source = readFileSync(join(HERE, "dead-letters.ddd"), "utf8");
    const forced = source.replace("platform: node", "platform: node { persistence: mikroorm }");
    if (forced === source) throw new Error("dead-letters.ddd has no `platform: node` to force mikroorm onto");
    const src = join(genDir, "dead-letters.ddd");
    writeFileSync(src, forced);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(genDir, "out")], { stdio: "pipe" });
    const deplDir = join(genDir, "out", "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deplDir, stdio: "pipe" });
    await resetDatabase(databaseUrl);
    await waitForPortFree(port);
    server = spawn("npm", ["run", "dev"], {
      cwd: deplDir,
      stdio: "pipe",
      detached: true,
      env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port) },
    });
    server.stdout.on("data", (d) => { serverLog += d; });
    server.stderr.on("data", (d) => { serverLog += d; });
    const exited = new Promise((_, rej) => server.on("exit", (code) => rej(new Error(`the server exited early (code ${code})`))));
    exited.catch(() => {});
    await Promise.race([waitForPort(port, 90_000), exited]);
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();

    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const send = async (who, method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { "content-type": "application/json", "x-dev-claims": who },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const ok = async (who, method, path, body) => {
      const r = await send(who, method, path, body);
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const until = async (pred, ms = 60_000) => {
      const end = Date.now() + ms;
      while (!(await pred())) {
        if (Date.now() > end) throw new Error("timed out waiting for the relay");
        await sleep(100);
      }
    };
    const clerk = claims("acme", ["ops.shop"]);
    const reader = claims("acme", ["ops.opsRead"]);
    const operator = claims("acme", ["ops.opsRead", "ops.opsRetry"]);
    const stranger = claims("globex", ["ops.opsRead", "ops.opsRetry"]);

    /** Place an order at a shut gate and wait until its row parks. */
    const park = async () => {
      const gate = (await ok(clerk, "POST", "/api/gates", { open: false, passed: 0 })).id;
      const order = (await ok(clerk, "POST", "/api/orders", { gate })).id;
      await ok(clerk, "POST", `/api/orders/${order}/place`, {});
      const row = () => q("select id from d.__outbox where dead_at is not null and payload->>'order' = $1", [order]);
      await until(async () => (await row()).length === 1);
      const [{ id }] = await row();
      await q("update d.__outbox set tenant = 'acme', destination = 'Fulfil', last_error = 'the gate is shut' where id = $1", [id]);
      return { gate, order, id };
    };
    const first = await park();
    await q("insert into d.__outbox (id, occurred_at, type, payload, attempts, tenant, dead_at) values (gen_random_uuid(), now(), 'OtherEvent', '{}', 5, 'acme', now())");
    await q("insert into d.__outbox (id, occurred_at, type, payload, attempts, tenant, dispatched_at) values (gen_random_uuid(), now(), 'OrderPlaced', '{}', 1, 'acme', now())");

    const list = await send(reader, "GET", "/api/dead_letters");
    const letter = list.body?.items?.[0];
    check("read: the parked row lists as a DeadLetter, its payload without the row's origin",
      list.status === 200 && letter?.id === first.id && letter.type === "OrderPlaced" && letter.destination === "Fulfil" &&
        letter.attempts === 5 && letter.error === "the gate is shut" && letter.payload?.order === first.order &&
        !("__origin" in letter.payload) && typeof letter.occurredAt === "string" && typeof letter.deadAt === "string", list);
    check("scope: another event's parked row and a delivered row are not listed", list.body?.total === 1, list);
    const byId = await send(operator, "GET", `/api/dead_letters/${first.id}`);
    check("masks: the payload's masked field reaches only a caller its predicate admits",
      letter?.payload?.note === null && byId.status === 200 && byId.body.payload?.note === "confidential", { letter, byId });
    const stuck = await send(reader, "GET", "/api/ops/stuck");
    check("handler: a queryHandler reads it through DeadLetter.all()", stuck.status === 200 && stuck.body.items?.[0]?.id === first.id, stuck);

    const other = await send(stranger, "GET", "/api/dead_letters");
    const otherRetry = await send(stranger, "POST", `/api/dead_letters/${first.id}/retry`, {});
    check("tenant: another tenant lists none and cannot retry", other.status === 200 && other.body.total === 0 && otherRetry.status === 404, { other, otherRetry });

    await ok(clerk, "POST", `/api/gates/${first.gate}/update`, { open: true });
    await q("update d.__outbox set next_attempt_at = now() + interval '1 day' where id = $1", [first.id]);
    const retried = await send(operator, "POST", `/api/dead_letters/${first.id}/retry`, {});
    await until(async () => (await q("select 1 from d.__outbox where id = $1 and dispatched_at is not null", [first.id])).length === 1);
    const [row] = await q("select attempts, dead_at, next_attempt_at, payload->>'order' as order from d.__outbox where id = $1", [first.id]);
    check("retry: the row is delivered on a fresh budget and leaves the list",
      retried.status === 204 && row.attempts === 0 && row.dead_at === null && row.next_attempt_at === null && row.order === first.order &&
        (await ok(clerk, "GET", `/api/gates/${first.gate}`)).passed === 1 && (await ok(reader, "GET", "/api/dead_letters")).total === 0,
      { retried, row });

    const second = await park();
    const discarded = await send(operator, "POST", `/api/dead_letters/${second.id}/discard`, {});
    check("discard: the row is gone and its listener never ran",
      discarded.status === 204 && (await q("select 1 from d.__outbox where id = $1", [second.id])).length === 0 &&
        (await send(reader, "GET", `/api/dead_letters/${second.id}`)).status === 404 &&
        (await ok(clerk, "GET", `/api/gates/${second.gate}`)).passed === 0, { discarded });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : String(err)}\n${serverLog.slice(-2000)}`);
  } finally {
    await client?.end();
    await stopServer(server);
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

/** Print the checks; true when every one passed. */
export function reportChecks(checks) {
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}\n`);
  }
  return checks.length > 0 && checks.every((c) => c.ok);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit(reportChecks(await runMikroDeadLetterChecks(url, 8125)) ? 0 : 1);
}
