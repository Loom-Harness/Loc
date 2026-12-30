// A projection fold fed by the broker consumer, on the generated code against
// PGlite, booted through the generated `bootApp` with a loopback transport.  The
// deployable queues the event and its relay retries the fold, whether it hosts the
// event (`consumed-fold.ddd`) or another one does (`consumed-fold-foreign.ddd`).
//
//   node consumed-fold.mjs        (from test/behavioral, after `npm ci`)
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
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let booted;
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    const deliveries = [];
    const handlers = [];
    let last;
    const deliver = (envelope) =>
      Promise.all(handlers.map((h) => h(envelope))).then(
        () => deliveries.push("ok"),
        () => deliveries.push("failed"),
      );
    const transport = {
      async publish(_address, envelope) {
        last = envelope;
        setTimeout(() => deliver(envelope), 5);
      },
      async subscribe(_address, _group, handler) {
        handlers.push(handler);
        return async () => {};
      },
      async close() {},
    };
    booted = await bootApp(db, { channelTransport: () => transport });
    const call = async (path) => {
      const r = await booted.app.fetch(new Request("http://x" + path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
      const text = await r.text();
      if (r.status >= 300) throw new Error("POST " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const until = async (n) => {
      for (let i = 0; i < 300 && deliveries.length < n; i++) await sleep(20);
    };
    const found = await pglite.query("select table_schema s, table_name t from information_schema.tables where table_name like 'order_board%'");
    const { s: schemaName, t: table } = found.rows[0];
    await pglite.exec(\`alter table "\${schemaName}"."\${table}" rename to board_away\`);
    const { id } = await call("/api/orders");
    await call("/api/orders/" + id + "/place");
    await until(1);
    // The consumer queued the fold and acknowledged the broker; the relay
    // retries it from the outbox until it applies.
    check("a durable event is acknowledged once it is queued", deliveries[0] === "ok", deliveries);
    await sleep(1500);
    await pglite.exec(\`alter table "\${schemaName}".board_away rename to "\${table}"\`);
    const board = async () => (await pglite.query(\`select * from "\${schemaName}"."\${table}"\`)).rows;
    for (let i = 0; i < 1500 && (await board()).length === 0; i++) await sleep(20);
    await deliver(last);
    await deliver(last);
    await sleep(2000);
    const rows = await board();
    check(
      "the relay applies it once, redeliveries included",
      rows.length === 1 && rows[0].placed === 1,
      { deliveries, rows },
    );
  } finally {
    await booted?.stop();
    await pglite.close();
  }
  return checks;
}
`;
}

function foreignSource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  let booted;
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    const handlers = [];
    const transport = {
      async publish() {},
      async subscribe(address, _group, handler) {
        handlers.push({ address, handler });
        return async () => {};
      },
      async close() {},
    };
    booted = await bootApp(db, { channelTransport: () => transport });
    const found = await pglite.query("select table_schema s, table_name t from information_schema.tables where table_name like 'order_board%'");
    const { s: schemaName, t: table } = found.rows[0];
    await pglite.exec(\`alter table "\${schemaName}"."\${table}" rename to board_away\`);
    const { address, handler } = handlers[0];
    const envelope = {
      specversion: "1.0",
      id: "00000000-0000-4000-8000-0000000000e1",
      type: "Orders.OrderPlaced",
      source: "/consumed_foreign_sys/Orders",
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      channel: address,
      data: { order: "00000000-0000-4000-8000-0000000000f1" },
    };
    const taken = await handler(envelope).then(() => true, () => false);
    checks.push({ name: "another app's event is acknowledged once it is queued, whatever its fold does", ok: taken });
    await sleep(1500);
    await pglite.exec(\`alter table "\${schemaName}".board_away rename to "\${table}"\`);
    const board = async () => (await pglite.query(\`select * from "\${schemaName}"."\${table}"\`)).rows;
    for (let i = 0; i < 1500 && (await board()).length === 0; i++) await sleep(20);
    await handler(envelope);
    await handler(envelope);
    await sleep(2000);
    const rows = await board();
    checks.push({ name: "the relay applies it once its cause is gone, redeliveries included", ok: rows.length === 1 && rows[0].placed === 1, detail: rows });
  } finally {
    await booted?.stop();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runConsumedFoldChecks() {
  return [
    ...(await checksFor("consumed-fold.ddd", entrySource)),
    ...(await checksFor("consumed-fold-foreign.ddd", foreignSource)),
  ];
}

async function checksFor(model, source) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-consumed-fold-"));
  const workDir = join(HERE, ".work", "consumed-fold");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, source(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runConsumedFoldChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} delivery checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
