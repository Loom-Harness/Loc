// A deployable that only listens, booted beside the one that serves requests
// (`listener-only.ddd`): two apps in one process, one PGlite database each, over
// one in-process transport.  Requests name their tenant by a header, so no
// deployable names a claim and the listening one has no tenant source at all.
//
//   tenant     a note filed in a tenant is copied into that tenant, for two
//              tenants at once                          → the event's tenant
//   request    the listening app still refuses a caller who names a tenant
//                                                       → its own switch gate
//
//   node listener-only.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus.  A `test e2e` block signs in to one
// deployable and the keeper serves no api, so it can't drive this.

import { startMockIssuer } from "./oidc-mock.mjs";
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
const APPS = ["desk", "keeper"];

function entrySource(genDir) {
  const at = (app, file) => J(join(genDir, app, file));
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
${APPS.map((a) => `import * as ${a}Schema from ${at(a, "host/schema.ts")};
import { bootApp as ${a}Boot } from ${at(a, "host/boot.ts")};`).join("\n")}
import { createInProcessTransport } from ${at("desk", "host/channels.ts")};

const NORTH = "00000000-0000-4000-8000-0000000000a1";
const SOUTH = "00000000-0000-4000-8000-0000000000b2";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const pg = {};
  const booted = {};
  try {
    const bus = createInProcessTransport();
    const opts = { channelTransport: () => bus };
    ${APPS.map((a) => `pg.${a} = new PGlite();
    { const db = pg.${a}; ${applyMigrationsStmt(join(genDir, a), "db")} }
    booted.${a} = await ${a}Boot(drizzle(pg.${a}, { schema: ${a}Schema }), opts);`).join("\n    ")}
    await pg.desk.query("insert into directory.orgs (id, name) values ($1, 'North'), ($2, 'South')", [NORTH, SOUTH]);

    const send = async (app, method, path, body, headers = {}) => {
      const claims = { id: "sue", role: "support", tenantId: "" };
      const r = await booted[app].app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: bearer(claims), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };

    // tenant
    const asked = [];
    for (const [tenant, text] of [[NORTH, "from north"], [SOUTH, "from south"]]) {
      const headers = { "x-tenant": tenant, "x-access-reason": "ticket 1" };
      const note = await send("desk", "POST", "/api/notes", { text }, headers);
      asked.push(note, await send("desk", "POST", "/api/notes/" + note.body?.id + "/file", {}, headers));
    }
    const copies = async () => (await pg.keeper.query("select tenant_id, text from archive.copies order by text")).rows;
    let kept = await copies();
    for (let i = 0; i < 400 && kept.length < 2; i += 1) { await sleep(25); kept = await copies(); }
    check("tenant: each copy belongs to the tenant its note was filed in",
      JSON.stringify(kept) === JSON.stringify([{ tenant_id: NORTH, text: "from north" }, { tenant_id: SOUTH, text: "from south" }]),
      { asked, kept });

    // request
    const home = await send("keeper", "GET", "/api/auth/me");
    const named = await send("keeper", "GET", "/api/auth/me", undefined, { "x-tenant-context": NORTH });
    check("request: the listening app admits nobody to a tenant they name",
      home.status === 200 && named.status === 403, { home, named });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    for (const b of Object.values(booted)) await b.stop().catch(() => undefined);
    for (const p of Object.values(pg)) await p.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runListenerOnlyChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-listener-only-"));
  const workDir = join(HERE, ".work", "listener-only");
  mkdirSync(workDir, { recursive: true });
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "listener-only.ddd"), "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(genDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runListenerOnlyChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} listener-only checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
