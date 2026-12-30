// One event on a durable AND an ephemeral channel, on the generated code
// against PGlite with recording transports in the brokers' place.  "Durable
// stays durable": the event is published to BOTH channels, from delivery rows
// that share one message id; and an event whose durable channel the deployable
// does not list is still delivered to its local listener and published to the
// ephemeral channel it does list.  A broker that refuses the ephemeral publish
// loses that message only: the row is done and the durable one goes out.  The
// envelope's `data` carries the wire forms (RS-12, RS-38).
//
//   node mixed-durability.mjs        (from test/behavioral, after `npm ci`)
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
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { createApp } from ${J(join(deplDir, "host/app.ts"))};
import { createInProcessDispatcher } from ${J(join(deplDir, "host/workflows.ts"))};
import { createOutboxDispatcher, startOutboxRelay } from ${J(join(deplDir, "host/outbox.ts"))};
import { channelPublishTee } from ${J(join(deplDir, "host/channels.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop = async () => {};
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    const published = [];
    let refusePings = false;
    const transport = {
      async publish(address, envelope) {
        if (refusePings && address.endsWith(".Pings")) throw new Error("broker down");
        published.push({ channel: address.split(".").at(-1), type: envelope.type, id: envelope.id, data: envelope.data });
      },
      async subscribe() { return async () => {}; },
      async close() {},
    };
    const transports = new Map([["lifecycleBus", transport], ["pingBus", transport]]);
    const app = createApp(db, channelPublishTee(transports, createOutboxDispatcher(createInProcessDispatcher(db))));
    const call = async (path, sent = {}) => {
      const r = await app.fetch(new Request("http://x" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) }));
      const text = await r.text();
      if (r.status >= 300) throw new Error("POST " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const q = async (sql) => (await pglite.query(sql)).rows;
    stop = startOutboxRelay(db, (work) => channelPublishTee(transports, createInProcessDispatcher(work), { fromRelay: true }), { intervalMs: 10, maxAttempts: 3 });
    const drained = async () => {
      for (let i = 0; i < 300; i++) {
        const [{ n }] = await q("select count(*)::int as n from d.__outbox where dispatched_at is null and dead_at is null");
        if (n === 0) return;
        await sleep(20);
      }
      throw new Error("the outbox did not drain");
    };
    const on = (channel, type) => published.filter((p) => p.channel === channel && p.type === "Orders." + type);

    const { id } = await call("/api/orders");
    await call("/api/orders/" + id + "/place", { at: "2026-01-02T03:04:05.000Z", fee: "12.5" });
    await drained();
    const durable = on("Lifecycle", "OrderPlaced");
    const ephemeral = on("Pings", "OrderPlaced");
    check("an event on both channels reaches the durable one once", durable.length === 1, published);
    check("and the ephemeral one once", ephemeral.length === 1, published);
    check(
      "the envelope spells a datetime and a money as a REST read does",
      [...durable, ...ephemeral].every((p) => p.data.at === "2026-01-02T03:04:05Z" && p.data.fee === "12.5000"),
      published,
    );
    check("under one message id", durable[0] && ephemeral[0] && durable[0].id === ephemeral[0].id, published);

    await call("/api/orders/" + id + "/archive");
    await drained();
    const [{ notes }] = await q("select count(*)::int as notes from orders.notes");
    check("an unlisted durable channel still runs the local listener", notes === 1, { notes });
    check("and publishes to the listed ephemeral channel", on("Pings", "OrderArchived").length === 1, published);

    published.length = 0;
    refusePings = true;
    await call("/api/orders/" + id + "/place", { at: "2026-01-02T03:04:05.000Z", fee: "12.5" });
    await drained();
    const parked = await q("select destination, last_error from d.__outbox where dead_at is not null");
    check("a refused ephemeral publish parks nothing", parked.length === 0, parked);
    check("and the durable publish still goes out", on("Lifecycle", "OrderPlaced").length === 1, published);
  } finally {
    await stop();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runMixedDurabilityChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-mixed-durability-"));
  const workDir = join(HERE, ".work", "mixed-durability");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "mixed-durability.ddd");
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
  const checks = await runMixedDurabilityChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} delivery checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
