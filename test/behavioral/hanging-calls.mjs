// A call on an outside system that never answers (`hanging-calls.ddd`), on both
// adapters: made by a reaction, and by the upload or download of a `File`.  The
// far side here accepts every connection, reads the request and stays silent.
//
//   gives up   the delivery fails after the limit and spends an attempt, so its
//              transaction ends and the relay goes on      → `withinLimit`
//   lets go    the app closes the connection of the call it gave up
//                                                          → the call's signal
//   silence    an upload no byte of which moves, and a download that stops in the
//              middle, answer 502 after one attempt  → the client's socket limit
//   patience   a slow store that keeps moving is waited for longer than the limit
//
//   node hanging-calls.mjs              drizzle, on PGlite
//   node hanging-calls.mjs --postgres   mikroorm, on the Postgres at DATABASE_URL
//
// `run.mjs` runs the first after the corpus, `run-mikroorm.mjs` the second.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const MODEL = join(HERE, "hanging-calls.ddd");
const J = JSON.stringify;
const CALLS = { "Shop.Paid": "/charges", "Shop.Packed": "/hanging-calls/label" };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const UPLOAD = 24 * 1024 * 1024;

/** The store as `far.store` names it: `slow` moves bytes for some three limits, `stalls`
 *  sends the first bytes of a download and stops. */
const STORE = {
  async slow(req, res, limit) {
    if (req.method === "PUT") {
      let read = 0;
      let paused = 0;
      for await (const chunk of req) {
        read += chunk.length;
        const due = (3 * limit * read) / UPLOAD;
        if (due - paused > 20) { await wait(due - paused); paused = due; }
      }
      res.writeHead(200, { etag: '"e"' }).end();
      return;
    }
    res.writeHead(200, { "content-length": "6", "content-type": "text/plain" });
    for (const byte of "abcdef") { res.write(byte); await wait(limit / 2); }
    res.end();
  },
  async stalls(req, res) {
    req.resume();
    res.writeHead(200, { "content-length": "6", "content-type": "text/plain" });
    res.write("abc");
  },
};

/** Run `body` with the app's environment pointing at a server that never answers, but
 *  for a request on the store that `calls.store` gives another manner.
 *  `calls` lists each request it read: its path, and whether the caller hung up. */
async function withSilentServer(limit, body) {
  const calls = [];
  const server = createServer((req, res) => {
    const call = { method: req.method, path: new URL(req.url, "http://x").pathname, closed: false };
    calls.push(call);
    res.on("close", () => { call.closed = true; });
    const manner = STORE[calls.store];
    if (manner && call.path !== CALLS.Paid) manner(req, res, limit).catch(() => undefined);
    else req.resume();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = { PAY_API_URL: url, SHOP_FILES_URL_ENDPOINT: url, AWS_ACCESS_KEY_ID: "k", AWS_SECRET_ACCESS_KEY: "s" };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await body(calls);
  } finally {
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

/** What `work` answers within `ms`, else `late`. */
const soon = (ms, work, late) => Promise.race([work, new Promise((r) => setTimeout(r, Math.max(ms, 0), late))]);

/** The checks, over a running app: `ok` answers a request, `q` a query. */
async function checkCalls({ check, ok, q, calls, limit }) {
  const { id } = await ok("POST", "/api/orders", { code: "c1" });
  await ok("POST", `/api/orders/${id}/pay`, {});
  await ok("POST", `/api/orders/${id}/pack`, {});
  // The two deliveries may follow each other.
  const end = Date.now() + 4 * limit;
  let rows = [];
  for (;;) {
    // PGlite's one session answers no query while a delivery holds it.
    rows = await soon(end - Date.now(), q("select type, attempts from d.__outbox order by type"), rows);
    if (rows.length === 2 && rows.every((r) => r.attempts >= 1)) break;
    if (Date.now() > end) break;
    await wait(200);
  }
  // The far side hears of a closed connection a moment later.
  await wait(300);
  for (const [type, path] of Object.entries(CALLS)) {
    const row = rows.find((r) => r.type === type);
    const first = calls.find((c) => c.path === path);
    check(`gives up: the delivery of ${type} spends an attempt`, first && row?.attempts >= 1, { row, calls });
    check(`lets go: the connection of ${path} is closed`, first?.closed, { calls });
  }
}

/** A `File` moved to and from the store.  `fetchApp` answers the raw response. */
async function checkFiles({ check, ok, fetchApp, calls, limit }) {
  const upload = (size) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(size)], "a.txt", { type: "text/plain" }));
    return fetchApp("/api/files", { method: "POST", body: form });
  };
  const timed = async (work) => {
    const start = Date.now();
    const seen = calls.length;
    const res = await soon(5 * limit, work(), null);
    const text = res && (await soon(limit, res.text(), "unread"));
    await wait(300);
    // The relay may repeat a reaction's call meanwhile.
    const own = calls.slice(seen).filter((c) => !Object.values(CALLS).includes(c.path));
    return { status: res?.status, text: text?.slice(0, 200), ms: Date.now() - start, calls: own };
  };
  const failedOnce = (r) => r.status === 502 && r.calls.length === 1 && r.calls[0].closed && r.ms < 2.5 * limit;

  calls.store = "slow";
  const slowUp = await timed(() => upload(UPLOAD));
  check("patience: a slow upload that keeps moving is stored", slowUp.status === 201 && slowUp.ms > 2 * limit, slowUp);
  if (slowUp.status !== 201) return;
  const doc = JSON.parse((await (await upload(6)).text()));
  await ok("POST", "/api/scans", { doc });
  const download = () => fetchApp(`/api/files/${encodeURIComponent(doc.key)}`, {});
  const slowDown = await timed(download);
  check("patience: a slow download that keeps moving is answered", slowDown.status === 200 && slowDown.text === "abcdef" && slowDown.ms > 2 * limit, slowDown);

  calls.store = "stalls";
  const stalled = await timed(download);
  check("silence: a download that stops in the middle fails after one attempt", failedOnce(stalled), stalled);

  calls.store = undefined;
  const silentUp = await timed(() => upload(6));
  check("silence: an upload nobody answers fails after one attempt", failedOnce(silentUp), silentUp);
  const silentDown = await timed(download);
  check("silence: a download nobody answers fails after one attempt", failedOnce(silentDown), silentDown);
}

const entrySource = (dir) => `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { createInProcessDispatcher } from ${J(join(dir, "host/workflows.ts"))};
import { startOutboxRelay } from ${J(join(dir, "host/outbox.ts"))};

export async function run(body) {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  ${applyMigrationsStmt(dir)}
  const app = createApp(db);
  const stop = startOutboxRelay(db, (work) => createInProcessDispatcher(work), { intervalMs: 10, maxAttempts: 1 });
  const ok = async (method, path, payload) => {
    const r = await app.fetch(new Request("http://x" + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));
    const text = await r.text();
    if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
    return text ? JSON.parse(text) : null;
  };
  try {
    const fetchApp = (path, init) => Promise.resolve(app.fetch(new Request("http://x" + path, init)));
    await body({ ok, fetchApp, q: async (sql) => (await pglite.query(sql)).rows });
  } finally {
    stop();
    // One attempt parks a row, so nothing is being delivered now.  A call that was not
    // given up still holds PGlite's one session: closing it then would spin for good,
    // in the process of the checks that follow.
    const idle = await Promise.race([
      pglite.query("select 1").then(() => true),
      new Promise((r) => setTimeout(r, 2000, false)),
    ]);
    if (idle) await pglite.close();
  }
}
`;

/** The checks on drizzle over PGlite. */
export async function runHangingCallChecks() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-hanging-calls-"));
  const work = join(HERE, ".work", "hanging-calls");
  mkdirSync(work, { recursive: true });
  process.env.LOG_LEVEL ??= "silent";
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", MODEL, "-o", genDir], { stdio: "pipe" });
    // One second in place of ten: the wait is the same code.
    for (const [file, limit] of [["port-kit", "}, 10000);"], ["s3", "socketTimeout: 10000 "]]) {
      const at = join(genDir, "d", `platform/resources/${file}.ts`);
      const text = readFileSync(at, "utf8");
      if (!text.includes(limit)) throw new Error(`${file}.ts has no 10-second limit`);
      writeFileSync(at, text.replace(limit, limit.replace("10000", "1000")));
    }
    const entry = join(work, "entry.mts");
    const bundle = join(work, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "d")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    await withSilentServer(1000, async (calls) => {
      const { run } = await import(pathToFileURL(bundle).href);
      await run(async (app) => {
        await checkCalls({ ...app, check, calls, limit: 1000 });
        await checkFiles({ ...app, check, calls, limit: 1000 });
      });
    });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

/** The checks on mikroorm, over the Postgres at `databaseUrl`. */
export const runHangingCallChecksOnMikroorm = ({ databaseUrl, port }) =>
  withSilentServer(10_000, (calls) =>
    runOnMikroApp({ model: MODEL, databaseUrl, port }, async ({ check, ok, q }) => {
      const app = {
        check, q, calls, limit: 10_000,
        ok: (...request) => ok("", ...request),
        fetchApp: (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init),
      };
      await checkCalls(app);
      await checkFiles(app);
    }),
  );

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  const checks = process.argv.includes("--postgres")
    ? await runHangingCallChecksOnMikroorm({ databaseUrl, port: 8131 })
    : await runHangingCallChecks();
  process.exit(reportChecks(checks) ? 0 : 1);
}
