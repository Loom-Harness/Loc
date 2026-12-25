// What a reactor raises, on the generated code against PGlite, booted through
// the generated `bootApp` with a loopback transport in the broker's place: the
// reactor that hears its event off the broker, and the one that runs inline
// after the commit, both raise a durable event, and it reaches its channel.
//
//   node reactor-emits.mjs        (from test/behavioral, after `npm ci`)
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
    const published = [];
    const subscribers = new Map();
    const transport = {
      async publish(address, envelope) {
        published.push(envelope.type);
        // Delivered later, as a broker does: never inside the publisher's own call.
        for (const h of subscribers.get(address) ?? []) setTimeout(() => h(envelope).catch((e) => process.stderr.write("CONSUME " + e + String.fromCharCode(10))), 5);
      },
      async subscribe(address, _group, handler) {
        subscribers.set(address, [...(subscribers.get(address) ?? []), handler]);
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
    const seen = async (type) => {
      for (let i = 0; i < 300 && !published.includes(type); i++) await sleep(20);
      return published.filter((p) => p === type).length;
    };
    const { id } = await call("/api/orders");
    await call("/api/orders/" + id + "/place");
    const raised = await seen("Orders.InvoiceRaised");
    check("a consumed reactor's durable event is published, once", raised === 1, published);
    await call("/api/orders/" + id + "/archive");
    const listed = async () => {
      const r = await booted.app.fetch(new Request("http://x/api/projections/billed"));
      return (await r.json()).items;
    };
    let rows = await listed();
    for (let i = 0; i < 300 && rows.length === 0; i++) {
      await sleep(20);
      rows = await listed();
    }
    check("a projection folds what a relayed reactor raised, once", rows.length === 1 && rows[0].count === 1, rows);
    const noted = await seen("Orders.ArchiveNoted");
    check("an inline reactor's durable event is published, once", noted === 1, published);
  } finally {
    await booted?.stop();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runReactorEmitChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-reactor-emits-"));
  const workDir = join(HERE, ".work", "reactor-emits");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "reactor-emits.ddd");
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
  const checks = await runReactorEmitChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} delivery checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
