// A document and an embedded save with a durable event, on the generated code
// against PGlite: when the outbox record cannot be written, the row is not
// written either.  The same holds for an event a handler raises itself, in a generated
// body and in a hand-written one.
//
//   node save-outbox-atomic.mjs        (from test/behavioral, after `npm ci`)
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
    const transport = {
      async publish() {},
      async subscribe() {
        return async () => {};
      },
      async close() {},
    };
    booted = await bootApp(db, { channelTransport: () => transport });
    const post = async (path, body = {}) => {
      const r = await booted.app.fetch(new Request("http://x" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const tables = async (name) => (await pglite.query("select table_schema s from information_schema.tables where table_name = $1", [name])).rows.map((r) => r.s);
    const count = async (table) => {
      const [s] = await tables(table);
      return (await pglite.query(\`select * from "\${s}"."\${table}"\`)).rows;
    };
    const [outboxSchema] = await tables("__outbox");
    for (const [route, table] of [["/api/carts", "carts"], ["/api/wishlists", "wishlists"]]) {
      const created = await post(route);
      const before = JSON.stringify(await count(table));
      await pglite.exec(\`alter table "\${outboxSchema}".__outbox rename to outbox_away\`);
      const failed = await post(route + "/" + created.body.id + "/touch");
      await pglite.exec(\`alter table "\${outboxSchema}".outbox_away rename to __outbox\`);
      const after = JSON.stringify(await count(table));
      check(\`\${table}: a save whose outbox record fails leaves the row as it was\`, failed.status === 500 && after === before, { status: failed.status, before, after });
      const ok = await post(route + "/" + created.body.id + "/touch");
      const written = JSON.stringify(await count(table));
      const owed = (await count("__outbox")).filter((r) => JSON.stringify(r).includes(created.body.id));
      check(\`\${table}: the row and its outbox record are written together\`, ok.status < 300 && written !== before && owed.length > 0, { status: ok.status, written, owed: owed.length });
    }
    for (const route of ["/api/stocked", "/api/imported"]) {
      const before = JSON.stringify(await count("carts"));
      await pglite.exec(\`alter table "\${outboxSchema}".__outbox rename to outbox_away\`);
      const failed = await post(route);
      await pglite.exec(\`alter table "\${outboxSchema}".outbox_away rename to __outbox\`);
      const after = JSON.stringify(await count("carts"));
      check(\`\${route}: a handler whose own event cannot be recorded stores nothing\`, failed.status === 500 && after === before, { status: failed.status, before, after });
      const ok = await post(route);
      const owed = (await count("__outbox")).filter((r) => JSON.stringify(r).includes(ok.body.id ?? ok.body));
      check(\`\${route}: the row and the handler's event are written together\`, ok.status < 300 && owed.length > 0, { ok, owed: owed.length });
    }
  } finally {
    await booted?.stop();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runSaveOutboxChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-save-outbox-"));
  const workDir = join(HERE, ".work", "save-outbox-atomic");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "save-outbox-atomic.ddd");
    mkdirSync(join(genDir, "d", "shopping"), { recursive: true });
    writeFileSync(
      join(genDir, "d", "shopping", "imported-handler-impl.ts"),
      `import { newCart } from "./cart.gates";
import type { ImportedCtx, ImportedResult } from "./imported-handler-contract";

export async function importedImpl(_request: object, ctx: ImportedCtx): Promise<ImportedResult> {
  const cart = await newCart(ctx.work, {});
  await ctx.repositories.carts.insert(cart);
  ctx.emit({ type: "CartTouched", cart: cart.id });
  return cart.id;
}
`,
    );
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
  const checks = await runSaveOutboxChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} delivery checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
