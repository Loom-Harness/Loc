// Two tenancies in one system, booted: the three generated apps of
// `two-tenancies.ddd` in one process, one PGlite database each, over one
// in-process transport.  Both tenancies read their tenant from one claim, the
// shape in which a token of one could be taken for a tenant of the other.
//
//   own         a member works in his own tenant                      → the tenant floor
//   apart       a tenant sees none of another tenant's rows           → the tenant floor
//   crossed     a clinic's token at the labs app, and a lab's at the
//               clinics app, is refused 403 (never an empty 200) on
//               a read and on a write, and nothing is stored           → each app's own membership
//   switch      naming a clinic in `x-tenant-context` at the labs app is
//               refused 403                                            → each app's own registry
//   shared      a rename of a shared country, raised in the shared
//               app, reaches a fold of each tenancy, and every tenant
//               reads the same row                                     → an event of no tenancy
//
//   node two-tenancies.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.  A
// `test e2e` block signs in to one deployable, so it can't drive this.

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
const APPS = ["clinics", "labs", "reference"];

function entrySource(genDir) {
  const at = (app, file) => J(join(genDir, app, file));
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
${APPS.map((a) => `import * as ${a}Schema from ${at(a, "host/schema.ts")};
import { bootApp as ${a}Boot } from ${at(a, "host/boot.ts")};`).join("\n")}
import { createInProcessTransport } from ${at("reference", "host/channels.ts")};

const NORTH = "00000000-0000-4000-8000-00000000c001";
const SOUTH = "00000000-0000-4000-8000-00000000c002";
const DELTA = "00000000-0000-4000-8000-00000000ab01";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const pg = {};
  const booted = {};
  try {
    const bus = createInProcessTransport();
    const opts = { verifier: "dev-stub", channelTransport: () => bus };
    ${APPS.map((a) => `pg.${a} = new PGlite();
    { const db = pg.${a}; ${applyMigrationsStmt(join(genDir, a), "db")} }
    booted.${a} = await ${a}Boot(drizzle(pg.${a}, { schema: ${a}Schema }), opts);`).join("\n    ")}

    // The two registries and one member each, as an onboarded system holds them.
    await pg.clinics.query("insert into clinic_directory.clinics (id, name) values ($1, 'North'), ($2, 'South')", [NORTH, SOUTH]);
    await pg.labs.query("insert into lab_directory.labs (id, name) values ($1, 'Delta')", [DELTA]);
    const member = (app, table, tenant, user, role) =>
      pg[app].query(\`insert into \${table} (id, tenant_id, "user", role, name, email, invited_at, status) values ($1, $2, $3, $4, $3, $3 || '@example.com', now(), 'active')\`, [crypto.randomUUID(), tenant, user, role]);
    await member("clinics", "clinic_people.doctors", NORTH, "nora", "doctor");
    await member("clinics", "clinic_people.doctors", SOUTH, "sam", "doctor");
    await member("labs", "lab_people.technicians", DELTA, "lena", "technician");

    const who = { nora: NORTH, sam: SOUTH, lena: DELTA };
    const send = async (app, user, method, path, body, headers = {}) => {
      const claims = { id: user, email: user + "@example.com", emailVerified: true, permissions: [], tenantId: who[user] };
      const r = await booted[app].app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", "x-dev-claims": btoa(JSON.stringify(claims)), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const count = async (app, table) => (await pg[app].query("select count(*)::int as n from " + table)).rows[0].n;

    // own
    const visit = await send("clinics", "nora", "POST", "/api/visits", { patient: "Ada" });
    const sample = await send("labs", "lena", "POST", "/api/samples", { code: "S-1" });
    const visits = await send("clinics", "nora", "GET", "/api/visits");
    const samples = await send("labs", "lena", "GET", "/api/samples");
    check("own: a member creates and reads a row in his own tenant, in each tenancy",
      visit.status === 201 && sample.status === 201 && visits.body?.total === 1 && samples.body?.total === 1,
      { visit, sample, visits, samples });

    // apart
    const other = await send("clinics", "sam", "GET", "/api/visits");
    const byId = await send("clinics", "sam", "GET", "/api/visits/" + visit.body?.id);
    check("apart: another clinic sees none of it",
      other.status === 200 && other.body.total === 0 && byId.status === 404, { other, byId });

    // crossed
    const tries = [
      await send("labs", "nora", "GET", "/api/samples"),
      await send("labs", "nora", "GET", "/api/samples/" + sample.body?.id),
      await send("labs", "nora", "POST", "/api/samples", { code: "S-2" }),
      await send("clinics", "lena", "GET", "/api/visits"),
      await send("clinics", "lena", "POST", "/api/visits", { patient: "Bob" }),
    ];
    check("crossed: a token of one tenancy is refused 403 at the other's app, and stores nothing",
      tries.every((t) => t.status === 403) && (await count("labs", "samples.samples")) === 1 && (await count("clinics", "visits.visits")) === 1,
      { tries });

    // switch
    const switched = await send("labs", "lena", "GET", "/api/samples", undefined, { "x-tenant-context": NORTH });
    check("switch: a clinic named in x-tenant-context at the labs app is refused 403", switched.status === 403, { switched });

    // shared
    const country = await send("reference", "nora", "POST", "/api/countries", { code: "PL" });
    const id = country.body?.id;
    const renamed = await send("reference", "nora", "POST", "/api/countries/" + id + "/rename", { to: "PLN" });
    const reads = () => Promise.all([
      send("clinics", "nora", "GET", "/api/projections/visit_countries"),
      send("clinics", "sam", "GET", "/api/projections/visit_countries"),
      send("labs", "lena", "GET", "/api/projections/sample_countries"),
    ]);
    const arrived = (rs) => rs.every((r) => Array.isArray(r.body) && r.body.length === 1 && r.body[0].renames === 1);
    let folds = await reads();
    for (let i = 0; i < 400 && !arrived(folds); i += 1) { await sleep(25); folds = await reads(); }
    check("shared: an event of the shared context reaches a fold of each tenancy, one row for every tenant",
      country.status === 201 && renamed.status < 300 && arrived(folds), { country, renamed, folds });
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
export async function runTwoTenancyChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-two-tenancies-"));
  const workDir = join(HERE, ".work", "two-tenancies");
  mkdirSync(workDir, { recursive: true });
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "two-tenancies.ddd"), "-o", genDir], { stdio: "pipe" });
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
  const checks = await runTwoTenancyChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} two-tenancy checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
