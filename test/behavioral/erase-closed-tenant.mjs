// An erasure owed to a closed tenant waits there, on the generated code of
// `erase-closed-tenant.ddd`.  Reopening a tenant is an operator's act outside
// the app, which no `test e2e` can perform: here it is one SQL update.  The
// reopened tenant's admin then lists the parked erasure, retries it, and the
// row is blanked.  The person is then a member nowhere.
//
//   node erase-closed-tenant.mjs      (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";

// A delivery that waits for its next try would outlast the checks: at the default of 12
// tries it parks after half an hour, at 5 after 15 seconds.
process.env.OUTBOX_MAX_ATTEMPTS ??= "5";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const TENANT = (n) => `00000000-0000-4000-8000-0000000000${n}`;
const ROW = (n) => `00000000-0000-4000-8000-0000000000${n}`;

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { bearer } from ${JSON.stringify(join(REPO, "test/support/bearer.mjs"))};
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { runSeeds } from ${J(join(deplDir, "host/seed.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop = async () => {};
  try {
    ${applyMigrationsStmt(deplDir)}
    const db = drizzle(pglite, { schema });
    await runSeeds(db);
    const booted = await bootApp(db);
    stop = booted.stop;
    const q = async (sql) => (await pglite.query(sql)).rows;
    const as = (id, tenant, extra = {}) => ({ id, tenantId: tenant, email: id + "@x.test", emailVerified: true, ...extra });
    const call = async (claims, method, path, body) => {
      const r = await booted.app.fetch(new Request("http://x/api" + path, {
        method,
        headers: { "content-type": "application/json", authorization: bearer(claims) },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      }));
      const text = await r.text();
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const settled = async () => {
      for (let i = 0; i < 1500; i++) {
        const [{ n }] = await q("select count(*)::int as n from d.__outbox where dispatched_at is null and dead_at is null");
        if (n === 0) return;
        await sleep(20);
      }
      throw new Error("the outbox did not settle");
    };
    const statuses = async () =>
      (await q("select tenant_id, status from people.members where \\"user\\" = 'fay' order by tenant_id")).map((r) => r.status);
    const dead = () => q("select tenant_id as tenant, type from d.__outbox where dead_at is not null");

    await call(as("admin", ${J(TENANT("c3"))}), "POST", "/orgs/${TENANT("c3")}/soft_delete");
    await call(as("fay", ${J(TENANT("a1"))}), "POST", "/member_erasures", { user: "fay" });
    await settled();
    check("the open tenants are erased, the closed one is not", J(await statuses()) === J(["erased", "erased", "active"]), await statuses());
    const parked = await dead();
    check("its delivery parks as that tenant's", parked.length === 1 && parked[0].tenant === ${J(TENANT("c3"))}, parked);

    // The operator reopens the tenant.
    await pglite.query("update directory.orgs set is_deleted = false, deleted_at = null where id = '${TENANT("c3")}'");
    const admin = as("admin", ${J(TENANT("c3"))});
    const listed = await call(admin, "GET", "/ops/stuck");
    check("its admin lists the parked erasure", listed.total === 1, listed);
    await call(admin, "POST", "/ops/redrive/" + listed.items[0].id);
    await settled();
    check("the retry erases the third row", J(await statuses()) === J(["erased", "erased", "erased"]), await statuses());

    // Erased everywhere, the person is a member nowhere: a second request is
    // refused, and nothing is left parked.
    const again = await call(as("fay", ${J(TENANT("a1"))}), "POST", "/member_erasures", { user: "fay" }).catch((e) => e.message);
    await settled();
    check("a second request is refused", String(again).includes("403"), again);
    check("and leaves nothing parked", (await dead()).length === 0, await dead());
  } finally {
    await stop();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runEraseClosedTenantChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-erase-closed-"));
  const workDir = join(HERE, ".work", "erase-closed-tenant-retry");
  mkdirSync(workDir, { recursive: true });
  try {
    const model = readFileSync(join(REPO, "test/fixtures/corpus/erase-closed-tenant.ddd"), "utf8");
    const src = join(genDir, "model.ddd");
    writeFileSync(src, model.replace("__PLATFORM__", "node"));
    const out = join(genDir, "out");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", out], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(out, "d")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runEraseClosedTenantChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} erasure checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
