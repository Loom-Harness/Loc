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
//   suite       the generated `test e2e` suite, each block against the app it
//               names, `in { tenant }` read in that app's tenancy         → the rendered suite
//   shared      a rename of a shared country, raised in the shared
//               app, reaches a fold of each tenancy, and every tenant
//               reads the same row                                     → an event of no tenancy
//
//   node two-tenancies.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.
// A `test e2e` block calls one deployable, so what involves two is checked here
// and not in the model.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { signIns } from "./principals.mjs";
import { optInTestReset } from "./proc.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const APPS = ["clinics", "labs", "reference"];

function entrySource(genDir, suiteEnv) {
  const at = (app, file) => J(join(genDir, app, file));
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
${APPS.map((a) => `import * as ${a}Schema from ${at(a, "host/schema.ts")};
import { bootApp as ${a}Boot } from ${at(a, "host/boot.ts")};`).join("\n")}
import { loadApiTests } from ${J(join(REPO, "web/src/testing/run-api-tests.ts"))};
import { runTests } from ${J(join(REPO, "web/src/testing/harness.ts"))};
import { transform } from "esbuild";
import { readFileSync } from "node:fs";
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
    const opts = { channelTransport: () => bus };
    ${APPS.map((a) => `pg.${a} = new PGlite();
    { const db = pg.${a}; ${applyMigrationsStmt(join(genDir, a), "db")} }
    booted.${a} = await ${a}Boot(drizzle(pg.${a}, { schema: ${a}Schema }), opts);`).join("\n    ")}

    const who = { nora: { clinic: NORTH }, sam: { clinic: SOUTH }, lena: { lab: DELTA } };
    const send = async (app, user, method, path, body, headers = {}) => {
      const claims = { id: user, email: user + "@example.com", emailVerified: true, permissions: [], ...who[user] };
      const r = await booted[app].app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: bearer(claims), ...headers },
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
    const arrived = (rs) => rs.every((r) => r.body?.items?.length === 1 && r.body.items[0].renames === 1);
    let folds = await reads();
    for (let i = 0; i < 400 && !arrived(folds); i += 1) { await sleep(25); folds = await reads(); }
    check("shared: an event of the shared context reaches a fold of each tenancy, one row for every tenant",
      country.status === 201 && renamed.status < 300 && arrived(folds), { country, renamed, folds });

    // suite: last, since each block may start on emptied tables.
    const source = readFileSync(${J(join(genDir, "e2e", "TwoTenancies.e2e.test.ts"))}, "utf8");
    const ports = { 4000: "clinics", 4001: "labs", 4002: "reference" };
    const cases = await loadApiTests({
      source,
      compile: async (ts) => (await transform(ts, { loader: "ts", format: "cjs" })).code,
      env: { ...${J(suiteEnv)}, TEST_RESET_TOKEN: process.env.TEST_RESET_TOKEN },
      dispatch: async (req) => {
        const app = booted[ports[new URL(req.url).port]].app;
        const r = await app.fetch(new Request(req.url, { method: req.method, headers: req.headers, body: req.body ?? undefined }));
        return { ok: true, response: { status: r.status, statusText: r.statusText, headers: Object.fromEntries(r.headers), body: await r.text() }, durationMs: 0 };
      },
    });
    const ran = await runTests(cases);
    check("suite: the generated tests pass, each in its own app's tenancy (" + ran.length + ")",
      ran.length === 4 && ran.every((t) => t.status === "pass"), ran.filter((t) => t.status !== "pass"));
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
  optInTestReset();
  const genDir = mkdtempSync(join(tmpdir(), "loom-two-tenancies-"));
  const workDir = join(HERE, ".work", "two-tenancies");
  mkdirSync(workDir, { recursive: true });
  try {
    const model = join(HERE, "two-tenancies.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", model, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    const { env } = await signIns(model, readFileSync(model, "utf8"), {});
    writeFileSync(entry, entrySource(genDir, env));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runTwoTenancyChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} two-tenancy checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
