// A keyed request to a handler that declares `isolationLevel: serializable`, booted
// on a real Postgres with each node persistence adapter (two requests at once
// need two connections, which PGlite does not have).  Two requests with
// different keys update one row at once:
//
//   level        the handler's writes run at `serializable` inside the key's
//                transaction                        → the level the route declares
//   refused      one of the two is refused and answers 409, its key unused
//   retried      the same key then runs again and applies once
//   replayed     the winner's key replays without running
//   alone, sent  a level a handler has from its data source holds when it commits by
//                itself; sent from a block it runs at the block's   → `unlessOpen`
//
// and under a key, on the same deployables:
//
//   gate         an `exists` gate reads on the transaction    → the wrapped `db`
//   databases    a second database's rows are still its own   → its handle
//   pool         more requests at once than the pool has connections, each saving
//                in the second database what it checks in the first, all answer
//                                 → `Work.on` finds the open transaction
//   block        the same without a key, for a workflow that creates the row and sends
//                to the second database, whose save checks it: the row is seen, and
//                thirty at once all answer          → the same
//   with         a keyed handler whose `with currentTenant` block saves in the second
//                database what it checks in the first   → the same
//   counted      a `rateLimited` count is taken before the transaction opens:
//                a 500 keeps it, and more requests at once than the pool holds
//                all pass                                     → `countsBefore`
//
//   DATABASE_URL=… node keyed-isolation.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus, so the MikroORM leg gates it.

import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { bearer } from "../support/bearer.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { stopServer, waitForPort } from "./proc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const FIXTURE = join(REPO, "test", "fixtures", "corpus", "workflow-block-transaction.ddd");

/** A port nothing is listening on. */
export const probePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** Not the synchronous one: two apps are tested in one process, and building the second
 *  would hold up the requests of the first until they time out. */
const execute = promisify(execFile);

export async function query(url, text, values) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** An empty database beside `url`'s, so no earlier case's tables are in it. */
export async function freshDatabase(url, name) {
  await query(url, `drop database if exists ${name} with (force)`);
  await query(url, `create database ${name}`);
  const own = new URL(url);
  own.pathname = `/${name}`;
  return own.toString();
}

/** Generate `source` for `persistence`, boot its deployable on an empty
 *  database (and an empty one for each variable in `extra`) and run `body`
 *  with a client for it, signed in with `claims`.  `write` puts the hand-written files
 *  beside the generated ones, `pool` caps its connections, `vars` joins the environment,
 *  `ownRole` runs the app as a role that owns nothing, which an app with an audit trail asks for.
 *  With `second` another process of the same app runs on the same database, which `elsewhere`
 *  posts to. */
export async function booted(databaseUrl, persistence, source, { dir, name, extra = [], claims, write, pool, vars, ownRole, second = false }, body) {
  const results = [];
  const check = (label, ok, detail) => results.push({ name: `${persistence}: ${label}`, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), `loom-${name}-`));
  const servers = [];
  let log = "";
  try {
    const src = join(genDir, "system.ddd");
    writeFileSync(
      src,
      withAuthBlock(source).replace(/__PLATFORM__/, persistence === "mikroorm" ? "node { persistence: mikroorm }" : "node"),
    );
    const out = join(genDir, "out");
    if (write) await execute("node", [join(REPO, "bin/cli.js"), "scaffold", src, "-o", out]);
    await execute("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", out]);
    const deployable = join(out, dir);
    write?.(deployable);
    if (pool && persistence === "mikroorm") limitMikroPool(deployable, pool);
    await execute("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: deployable });
    const url = await freshDatabase(databaseUrl, `${name}_${persistence}`);
    const env = { ...process.env, DATABASE_URL: url, SCRAPE_TOKEN: "scrape", LOG_LEVEL: "info", ...vars };
    if (ownRole) {
      const role = `${name}_${persistence}`;
      await query(url, `drop role if exists ${role}`);
      await query(url, `create role ${role} login password '${role}'`);
      const app = Object.assign(new URL(url), { username: role, password: role });
      Object.assign(env, { DATABASE_URL: app.toString(), MIGRATOR_DATABASE_URL: url, RUNTIME_DB_ROLE: role });
    }
    if (pool) env.DATABASE_POOL_MAX = String(pool);
    for (const variable of extra)
      env[variable] = await freshDatabase(databaseUrl, `${name}_${persistence}_${variable.toLowerCase()}`);
    const start = async () => {
      const port = await probePort();
      env.PORT = String(port);
      const server = spawn("npm", ["run", "dev"], { cwd: deployable, stdio: "pipe", detached: true, env: { ...env } });
      servers.push(server);
      const ended = new Promise((done) => server.once("exit", done));
      server.stdout.on("data", (d) => { log += d; });
      server.stderr.on("data", (d) => { log += d; });
      await waitForPort(port, 90_000);
      return { port, ended };
    };
    // One after the other: each migrates the database before it listens.
    const other = second ? await start() : undefined;
    const { port, ended } = await start();

    const sendTo = async (at, method, path, body, key, headers = {}) => {
      const res = await fetch(`http://127.0.0.1:${at}/api${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...headers,
          ...(claims ? { authorization: bearer(claims) } : {}),
          ...(key ? { "idempotency-key": key } : {}),
        },
        signal: AbortSignal.timeout(20_000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.text() };
    };
    const send = (...request) => sendTo(port, ...request);
    const post = (path, body, key) => send("POST", path, body, key);
    const elsewhere = other && ((path, body) => sendTo(other.port, "POST", path, body));
    await body({ url, env, post, send, elsewhere, check, ended, log: (last = 1500) => log.slice(-last) });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : String(err)}\n${log.slice(-1500)}`);
  } finally {
    for (const server of servers) await stopServer(server);
    rmSync(genDir, { recursive: true, force: true });
  }
  return results;
}

/** Cap the MikroORM deployable's pool at `max`.  (The drizzle host reads
 *  `DATABASE_POOL_MAX`.) */
export function limitMikroPool(deployable, max) {
  const config = join(deployable, "mikro-orm.config.ts");
  const find = /^( *)clientUrl: (process\.env\.DATABASE_URL|url),$/m;
  const source = readFileSync(config, "utf8");
  if (!find.test(source)) throw new Error("expected the pool's clientUrl in mikro-orm.config.ts");
  writeFileSync(config, source.replace(find, `$&\n  pool: { min: 0, max: ${max} },`));
}

export const idOf = (res) => JSON.parse(res.body).id;

/** Two keyed requests at once on a `serializable` handler. */
const checkIsolation = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, readFileSync(FIXTURE, "utf8"), { dir: "d", name: "keyed_iso" }, async ({ url, post, check, log }) => {
    const id = idOf(await post("/accounts", { name: "a", bal: 0 }));
    // Records the level each update runs at, and holds the row long enough for
    // the two requests to overlap.
    await query(url, `create table ledger.seen(level text);
      create function ledger.stamp() returns trigger language plpgsql as $f$ begin
        insert into ledger.seen values (current_setting('transaction_isolation'));
        perform pg_sleep(1); return new; end $f$;
      create trigger stamp before update on ledger.accounts for each row execute function ledger.stamp()`);
    const balance = async () => (await query(url, "select bal from ledger.accounts"))[0].bal;
    const reserve = (key) => post(`/reserve/${id}`, { n: 1 }, key);

    const [a, b] = await Promise.all([reserve("a"), reserve("b")]);
    const statuses = [a.status, b.status].sort();
    check("refused: one of two concurrent serializable requests answers 409", statuses[0] === 200 && statuses[1] === 409 && (await balance()) === 1, { a, b, log: log() });
    const [winner, loser] = a.status === 200 ? ["a", "b"] : ["b", "a"];
    const won = a.status === 200 ? a : b;
    const retried = await reserve(loser);
    check("retried: the refused request's key runs again and applies once", retried.status === 200 && (await balance()) === 2, { retried });
    const replayed = await reserve(winner);
    check("replayed: the winner's key answers the first answer and runs nothing", replayed.status === 200 && replayed.body === won.body && (await balance()) === 2, { replayed, won });
    const levels = (await query(url, "select distinct level from ledger.seen")).map((r) => r.level);
    check("level: every keyed write ran serializable", levels.length === 1 && levels[0] === "serializable", { levels });

    // `Credit` names no level: its data source's `repeatableRead` is for a handler that
    // commits alone.  Sent from a block, it joins the block's transaction.
    const levelOf = async (send) => {
      await query(url, "truncate ledger.seen");
      const answer = await send();
      const seen = (await query(url, "select distinct level from ledger.seen")).map((r) => r.level);
      return { status: answer.status, seen, body: answer.body };
    };
    const alone = await levelOf(() => post(`/credit/${id}`, { n: 1 }));
    check("alone: a handler runs at its data source's level", alone.status === 200 && alone.seen.join() === "repeatable read", alone);
    const sent = await levelOf(() => post("/workflows/pair", { acct: id, first: 1, second: 1 }));
    check("sent: the same handler joins the block's transaction at its level", sent.status < 300 && sent.seen.join() === "read committed", sent);
  });

// A gate that reads the database (`exists`), on a route that declares a level.
// The only other free seat is the one the same transaction has just freed, so
// the gate passes only when its read runs on that transaction.
const GATE = `
system KeyedGate {
  subdomain Office {
    context Desks has handlers {
      aggregate Seat has crud {
        name: string
        taken: bool
        operation free() { taken := false }
        operation give() requires exists Seat as s where s.taken == false and s.id != this.id {
          taken := true
        }
      }
      command Free { seat: Seat id }
      commandHandler Free(cmd: Free): bool {
        let s = Seat.get(cmd.seat)
        s.free()
        return true
      }
      command Give { seat: Seat id }
      commandHandler Give(cmd: Give): bool {
        let s = Seat.get(cmd.seat)
        s.give()
        return true
      }
      workflow Swap transactional: serializable {
        create(seat: Seat id, other: Seat id) {
          send Free { seat: other }
          send Give { seat: seat }
        }
      }
    }
  }
  api DesksApi has routes(of: Office)
  storage primary { type: postgres }
  resource desksState { for: Desks, kind: state, use: primary }
  deployable d { platform: __PLATFORM__ contexts: [Desks] resources: [desksState] serves: DesksApi port: 4000 }
}
language Domain { term Seat { plural: Seats } term Swap { plural: Swaps } }
`;

const checkGate = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, GATE, { dir: "d", name: "keyed_gate" }, async ({ post, send, check, log }) => {
    const seat = idOf(await post("/seats", { name: "A", taken: false }));
    const other = idOf(await post("/seats", { name: "B", taken: true }));
    const swapped = await post("/workflows/swap", { seat, other }, "swap-1");
    const after = JSON.parse((await send("GET", `/seats/${seat}`)).body);
    check("gate: an exists read under a key sees the transaction's own write", swapped.status === 204 && after.taken === true, { swapped, after, log: log() });
  });

// A limit on a `serializable` start: every call of one caller writes one
// counter row, and each writes its own seat.
const COUNTED = `
system KeyedCount {
  subdomain Office {
    context Desks has handlers {
      aggregate Seat has crud {
        uses: int
        operation touch() { uses := uses + 1 }
      }
      command Touch { seat: Seat id }
      commandHandler Touch(cmd: Touch): bool {
        let s = Seat.get(cmd.seat)
        s.touch()
        return true
      }
      workflow Tick transactional: serializable {
        create(seat: Seat id, who: string)
            requires who != "blocked" rateLimited(20, per: days(1), by: who) {
          send Touch { seat: seat }
        }
      }
    }
  }
  api DesksApi has routes(of: Office)
  storage primary { type: postgres }
  resource desksState { for: Desks, kind: state, use: primary }
  deployable d { platform: __PLATFORM__ contexts: [Desks] resources: [desksState] serves: DesksApi port: 4000 }
}
language Domain { term Seat { plural: Seats } term Tick { plural: Ticks } }
`;

/** Keyed requests to a `rateLimited` entry: more of them at once than the pool
 *  has connections, then one that fails, one replayed and one refused by the
 *  gate ahead of the count. */
const checkCounted = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, COUNTED, { dir: "d", name: "keyed_count", pool: 2 }, async ({ url, post, check, log }) => {
    const seats = [];
    for (let i = 0; i < 15; i++) seats.push(idOf(await post("/seats", { uses: 0 })));
    await query(url, `create table desks.seen(n int);
      create function desks.slow() returns trigger language plpgsql as $f$ begin
        if new.uses > 1 then raise exception 'refused by the test'; end if;
        perform pg_sleep(0.2); return new; end $f$;
      create trigger slow before update on desks.seats for each row execute function desks.slow()`);
    const counted = async () => Number((await query(url, "select coalesce(sum(count), 0) as n from d.__rate_limit"))[0].n);
    const tick = (seat, key) => post("/workflows/tick", { seat, who: "x" }, key);
    const hung = new Promise((done) => setTimeout(() => done("hung"), 30_000).unref());

    const all = await Promise.race([Promise.all(seats.map((seat, i) => tick(seat, `tick-${i}`))), hung]);
    const statuses = all === "hung" ? all : all.map((r) => r.status);
    check("counted: more requests at once than the pool holds all pass at serializable", all !== "hung" && statuses.every((n) => n === 204) && (await counted()) === 15, { statuses, log: log() });
    const failed = await tick(seats[0], "tick-fails");
    check("counted: a request that answers 500 keeps its count", failed.status === 500 && (await counted()) === 16, { failed, n: await counted() });
    const replayed = await tick(seats[1], "tick-1");
    check("counted: a replayed key counts nothing", replayed.status === 204 && (await counted()) === 16, { replayed, n: await counted() });
    const refused = await post("/workflows/tick", { seat: seats[1], who: "blocked" }, "tick-blocked");
    check("counted: a request the gate refuses counts nothing", refused.status === 403 && (await counted()) === 16, { refused, n: await counted() });
    const late = idOf(await post("/seats", { uses: 0 }));
    await query(url, "update d.__rate_limit set count = 20");
    const over = await tick(late, "tick-late");
    await query(url, "delete from d.__rate_limit"); // the window is over
    const passes = await tick(late, "tick-late");
    check("counted: a 429 is not stored under its key", over.status === 429 && passes.status === 204, { over, passes, log: log() });
  });

/** A keyed request on a deployable keeping state in two databases. */
const checkDatabases = (databaseUrl, persistence) =>
  booted(
    databaseUrl,
    persistence,
    readFileSync(join(REPO, "test", "fixtures", "corpus", "several-databases.ddd"), "utf8"),
    { dir: "shop", name: "keyed_dbs", extra: ["DATABASE_URL_LEDGER"] },
    async ({ env, post, check, log }) => {
      const first = await post("/bills", { ref: "b1", amt: 2 }, "bill-1");
      const again = await post("/bills", { ref: "b1", amt: 2 }, "bill-1");
      const order = await post("/orders", { ref: "o1", amt: 5 }, "order-1");
      const rows = async (url, table) => (await query(url, `select count(*)::int as n from ${table}`))[0].n;
      check(
        "databases: a keyed write of the second database lands there once, and the first one's beside it",
        first.status === 201 && again.body === first.body && order.status === 201 &&
          (await rows(env.DATABASE_URL_LEDGER, "billing.bills")) === 1 && (await rows(env.DATABASE_URL, "sales.orders")) === 1,
        { first, again, order, log: log() },
      );
    },
  );

/** Keyed requests that each hold a connection of the first database while the save
 *  in the second reads the first again, through the producer's read port: three
 *  times as many at once as either adapter's pool has connections. */
const checkPool = (databaseUrl, persistence) =>
  booted(
    databaseUrl,
    persistence,
    readFileSync(join(REPO, "test", "fixtures", "corpus", "foreign-id-two-databases.ddd"), "utf8"),
    { dir: "d", name: "keyed_pool", extra: ["DATABASE_URL_PG"], claims: { id: "mona", tenantId: "00000000-0000-4000-8000-0000000000a1", role: "manager" } },
    async ({ env, post, check, log }) => {
      const customer = idOf(await post("/customers", { name: "Ada" }));
      const save = (i) =>
        post("/orders", { item: `i${i}`, customer, regions: [] }, `pool-${i}`).then((r) => r.status, (e) => e.name);
      const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => save(i)));
      const [{ n }] = await query(env.DATABASE_URL_PG, "select count(*)::int as n from orders.orders");
      check("pool: thirty keyed requests at once all answer, each with its row", answers.every((s) => s === 201) && n === 30, { answers, n, log: log() });
    },
  );

/** The tenant a block enters: one the registry holds. */
const TENANT = "a0000000-0000-4000-8000-000000000001";

/** `foreign-id-two-databases.ddd` with a workflow that creates a customer in one database
 *  and orders for it in the other. */
function blockSource() {
  let source = readFileSync(join(REPO, "test", "fixtures", "corpus", "foreign-id-two-databases.ddd"), "utf8");
  const insert = (before, text) => {
    if (!source.includes(before)) throw new Error(`the fixture has no '${before}'`);
    source = source.replace(before, () => `${text}\n${before}`);
  };
  insert("      aggregate Vault is", `      workflow Welcome {
        create(name: string) {
          let c = send CreateCustomer { name: name }
          send Orders.Place { item: name, customer: c }
        }
      }`);
  insert("      aggregate Order is", `      published command Place { item: string, customer: Customers.Customer id }
      commandHandler PlaceIt(cmd: Place) {
        let o = Order.create(item: cmd.item, customer: cmd.customer, regions: [])
      }
      command PlaceIn { tenant: string, item: string, customer: Customers.Customer id }
      commandHandler PlaceInIt(cmd: PlaceIn): int {
        with currentTenant = cmd.tenant {
          let o = Order.create(item: cmd.item, customer: cmd.customer, regions: [])
        }
        return 1
      }`);
  insert("  term Order {", "  term Welcome { plural: Welcomes }");
  source = source.replace("api SalesApi has routes(of: Sales)", `api SalesApi has routes(of: Sales) {
    route POST "/place-in" send Orders.PlaceIn
  }`);
  return source;
}

/** A block that holds a transaction of one database and sends to another, where the
 *  save reads the first again.  MikroORM refuses the send
 *  (`loom.resource-several-databases-unsupported`). */
const checkBlock = (databaseUrl) =>
  booted(
    databaseUrl,
    "drizzle",
    blockSource(),
    { dir: "d", name: "block_pool", extra: ["DATABASE_URL_PG"], claims: { id: "mona", tenantId: TENANT, role: "manager" } },
    async ({ env, post, check, log }) => {
      const run = (name) => post("/workflows/welcome", { name }).then((r) => r.status, (e) => e.name);
      const one = await run("one");
      check("block: the other database's save sees the row the block has just created", one === 204, { one, log: log() });
      const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => run(`n${i}`)));
      const [{ n }] = await query(env.DATABASE_URL_PG, "select count(*)::int as n from orders.orders");
      check("block: thirty at once all answer, each with its row", answers.every((s) => s === 204) && n === 31, { answers, n, log: log() });
      const customer = idOf(await post("/customers", { name: "Ada" }));
      const place = (i) =>
        post("/place-in", { tenant: TENANT, item: `t${i}`, customer }, `with-${i}`).then((r) => r.status, (e) => e.name);
      const placed = await Promise.all(Array.from({ length: 30 }, (_, i) => place(i)));
      const [{ m }] = await query(env.DATABASE_URL_PG, "select count(*)::int as m from orders.orders where item like 't%'");
      check("with: thirty keyed `with currentTenant` blocks at once all answer, each with its row", placed.every((s) => s === 200) && m === 30, { placed, m, log: log() });
    },
  );

/** The checks for both adapters, against the server `databaseUrl` names. */
export async function runKeyedIsolationChecks(databaseUrl) {
  const results = [];
  for (const persistence of ["drizzle", "mikroorm"])
    for (const check of [checkIsolation, checkGate, checkDatabases, checkPool, checkCounted])
      results.push(...(await check(databaseUrl, persistence)));
  results.push(...(await checkBlock(databaseUrl)));
  return results;
}

/** Print the checks; returns how many failed. */
export async function reportKeyedIsolation(databaseUrl) {
  const checks = await runKeyedIsolationChecks(databaseUrl);
  process.stdout.write("\n▶ keyed-isolation\n");
  for (const c of checks) process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
  return checks.filter((c) => !c.ok).length;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportKeyedIsolation(url)) === 0 ? 0 : 1);
}
