// `destroy` on an event-sourced aggregate (eventlog-destroy.ddd), on the
// generated node code against PGlite.
//
//   removed       the stream is gone and the row reads as not found
//   no revival    a handle folded before the destroy cannot append to it
//
//   node eventlog-destroy.mjs        (from test/behavioral, after `npm ci`)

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
import { AccountRepository } from ${J(join(deplDir, "books/account.repository.ts"))};
import { depositAccount } from ${J(join(deplDir, "books/account.gates.ts"))};
import { deliveryOf } from ${J(join(deplDir, "platform/delivery.ts"))};
import { anonymousScope } from ${J(join(deplDir, "platform/store.ts"))};
import { withWork } from ${J(join(deplDir, "platform/work.ts"))};

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    const app = createApp(db);
    const call = async (method, path, body) => {
      const r = await app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const count = async (id) =>
      (await pglite.query("select count(*)::int as n from books.books_events where stream_id = '" + id + "'")).rows[0].n;

    const id = (await call("POST", "/api/accounts", {})).body.id;
    await call("POST", "/api/accounts/" + id + "/deposit", { amount: 5 });
    await withWork(db, anonymousScope(), deliveryOf({ dispatch: async () => {} }), async (work) => {
      const stale = await new AccountRepository(work).getById(id);

      const destroyed = await call("DELETE", "/api/accounts/" + id);
      const read = await call("GET", "/api/accounts/" + id);
      check("removed: the stream is gone and the row is not found",
        destroyed.status === 204 && read.status === 404 && (await count(id)) === 0,
        { destroyed, read: read.status, rows: await count(id) });

      const changed = await depositAccount(work, stale, 1);
      let refused;
      try {
        await work.transaction((tx) => new AccountRepository(tx).save(changed));
      } catch (err) {
        refused = err.constructor.name;
      }
      check("no revival: a handle folded before the destroy cannot append",
        refused === "ConcurrencyError" && (await count(id)) === 0, { refused, rows: await count(id) });
    });
  } finally {
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runEventlogDestroyChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-es-destroy-"));
  const workDir = join(HERE, ".work", "eventlog-destroy");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "eventlog-destroy.ddd");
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
  const checks = await runEventlogDestroyChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} destroy checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
