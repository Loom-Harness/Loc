// The browser backplane on node (ruling 797), checked on the generated code of
// `browser-backplane.ddd`: two replicas of one deployable boot over one
// database and one broker (the in-memory transport standing in for redis
// pub/sub), each with a browser on its `/api/realtime/events` stream.  The
// order is placed through replica A.
//
//   every-replica   the browsers of A and B each receive the event exactly
//                   once                                      → the consumer the
//                                                               deployable runs for an
//                                                               event it streams
//                                                               (`streamedFromBroker`)
//
//   two channels    a durable channel beside the broadcast one: still one
//                   frame                                       → one path
//                                                               streams an event
//
//   notices         the fold of an event no channel carries runs on one
//                   replica; its completion notice reaches the browsers of
//                   both exactly once                          → `noticeBackplane`
//
//   node browser-backplane.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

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

/** One replica: the generated app, bundled on its own so each replica holds
 *  its own module state (its own browser subscribers), as a process does. */
function replicaSource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
export { createInProcessTransport } from ${J(join(deplDir, "host/channels.ts"))};

export async function migrate(pglite) {
  ${applyMigrationsStmt(deplDir)}
}

export function boot(pglite, broker) {
  return bootApp(drizzle(pglite, { schema }), { channelTransport: () => broker });
}
`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A browser on \`app\`'s stream: counts the frames of \`type\` it reads. */
async function browser(app, ...types) {
  const abort = new AbortController();
  const res = await app.fetch(new Request("http://x/api/realtime/events", { signal: abort.signal }));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const state = { frames: 0, notices: 0, status: res.status };
  let text = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      text += decoder.decode(value, { stream: true });
      const count = (type) => text.split("\n").filter((l) => l === "event: " + type).length;
      state.frames = count(types[0]);
      state.notices = count(types[1]);
    }
  })();
  return {
    state,
    close: () => {
      abort.abort();
      void reader.cancel().catch(() => undefined);
    },
  };
}

async function run(a, b, model) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const stops = [];
  const browsers = [];
  try {
    await a.migrate(pglite);
    const broker = a.createInProcessTransport();
    const replicaA = await a.boot(pglite, broker);
    const replicaB = await b.boot(pglite, broker);
    stops.push(replicaA.stop, replicaB.stop);
    const onA = await browser(replicaA.app, "OrderPlaced", "OrderBoard.updated");
    const onB = await browser(replicaB.app, "OrderPlaced", "OrderBoard.updated");
    browsers.push(onA, onB);
    const post = async (path, body) => {
      const r = await replicaA.app.fetch(
        new Request("http://x" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body ?? {}),
        }),
      );
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    };
    const { id } = await post("/api/orders", { customerId: "c1" });
    await post("/api/orders/" + id + "/place");
    for (let i = 0; i < 300 && (onA.state.frames < 1 || onB.state.frames < 1 || (model.notices && (onA.state.notices < 2 || onB.state.notices < 2))); i += 1) await sleep(20);
    await sleep(100);
    check(
      "every-replica: the browsers of both replicas receive the event exactly once",
      onA.state.frames === 1 && onB.state.frames === 1,
      { a: onA.state, b: onB.state },
    );
    if (model.notices)
    check(
        "notices: one per fold, and the browsers of both replicas are told each exactly once",
        onA.state.notices === 2 && onB.state.notices === 2,
        { a: onA.state, b: onB.state },
      );
    const read = async (path) =>
      (await replicaA.app.fetch(new Request("http://x" + path))).json();
    // The relay applies a queued event after the consumer has acknowledged it.
    let rows = (await read("/api/order-board")).items;
    for (let i = 0; i < 100 && rows[0]?.broadcast !== 1; i += 1) {
      await sleep(50);
      rows = (await read("/api/order-board")).items;
    }
    check(
      "the relayed fold and the broadcast fold each apply their event once",
      rows.length === 1 && rows[0].broadcast === 1 && (!model.counted || rows[0].placed === 1),
      { rows },
    );
    if (model.counted) {
      const { items: instances } = await read("/api/workflows/count/instances");
      check(
        "a reaction fed by the broadcast runs once",
        instances.length === 1 && instances[0].times === 1,
        { instances },
      );
    }
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    for (const br of browsers) br.close();
    for (const stop of stops) await stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runBrowserBackplaneChecks() {
  const redis = await checksFor({ file: "browser-backplane.ddd", notices: true, counted: true });
  const kafka = await checksFor({ file: "browser-backplane-kafka.ddd", notices: false, counted: false });
  // The documented pair: a `retention: work` channel keeps the server listeners
  // durable beside the `broadcast` one that feeds the browsers.  (A deployable
  // cannot bind both: `loom.channel-duplicate-carrier`.)
  const pair = await checksFor({ file: "browser-backplane.ddd", notices: true, counted: true, edit: withDurableChannel });
  const channels = pair.map((c) => ({ ...c, name: "durable beside broadcast: " + c.name }));
  return [...redis, ...kafka.map((c) => ({ ...c, name: "kafka: " + c.name })), ...channels];
}

/** `browser-backplane.ddd` with an unbound durable channel carrying the event
 *  the browsers read. */
function withDurableChannel(src) {
  const at = "      channel Live {";
  if (!src.includes(at)) throw new Error("browser-backplane.ddd no longer holds " + at);
  return src.replace(at, "      channel Work { carries: OrderPlaced  delivery: queue  retention: work }\n" + at);
}

async function checksFor(model) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-backplane-"));
  const workDir = join(HERE, ".work", "browser-backplane");
  mkdirSync(workDir, { recursive: true });
  try {
    let src = join(HERE, model.file);
    if (model.edit) {
      src = join(genDir, "model.ddd");
      writeFileSync(src, model.edit(readFileSync(join(HERE, model.file), "utf8")));
    }
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "replica.mts");
    writeFileSync(entry, replicaSource(deplDir));
    process.env.LOG_LEVEL ??= "silent";
    const replicas = [];
    for (const name of ["a", "b"]) {
      const bundle = join(workDir, `replica-${name}-${Date.now()}.mjs`);
      await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
      replicas.push(await import(pathToFileURL(bundle).href));
    }
    return await run(replicas[0], replicas[1], model);
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runBrowserBackplaneChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} browser-backplane checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
