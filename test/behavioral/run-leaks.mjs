// The attack sweep over booted generated node apps (docs/conformance.md →
// "The attack sweep"): each model is generated, booted on PGlite, seeded with
// markers in two tenants, and every route it serves is called by every kind of
// caller who must not see or change what is behind it.
//
//   node run-leaks.mjs                      every model with something to protect
//   node run-leaks.mjs field-mask payroll   by name
//   node run-leaks.mjs path/to/model.ddd    any file
//
// The findings that are already known sit in known-leaks.json: a leak with the
// issue that tracks it, or an opening the model declares with the reason.  The
// list may only shrink: a finding outside it fails the run, and so does an
// entry the swept model no longer shows.
//
//   LOOM_SWEEP_JOBS=4        models at once
//   LOOM_SWEEP_CLI=<cli.js>  generate with another build of the compiler
//   LOOM_SWEEP_TRACE=<file>  append every request and answer (one model at a time)
//   LOOM_SWEEP_JSON=<file>   also write every report as JSON
//   LOOM_NOT_REACHED_UPDATE=1  rewrite not-reached/ for the models swept
//
// A model with nothing to protect (no tenancy, mask or gate) is counted, not
// booted.

import { build } from "esbuild";
import { execFile, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MIGRATOR_IMPORT, applyMigrationsStmt, databasesOfDeployable } from "./emitted-schema.mjs";
import { copyHatches, hatchesBeside, localesBeside, writeCaseSource } from "./case-source.mjs";
import { startSidecars } from "../support/fakes/index.mjs";
import { diffLineFiles, writeLineFiles } from "../_helpers/line-files.ts";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const OUT = (p) => import(new URL(`../../out/${p}`, import.meta.url).href);
const { parseProject } = await OUT("cli/project.js");
const { sweepFacts, hasSomethingToProtect } = await OUT("conformance/sweep-facts.js");
const { findingKey } = await OUT("conformance/sweep.js");
const { readMigrationChain } = await OUT("cli/migrate.js");
const { validateLoomModel } = await OUT("ir/validate/validate.js");
const { generateSystemsFromLoom } = await OUT("system/index.js");
const { serviceSlug } = await OUT("util/service-slug.js");

const CLI = process.env.LOOM_SWEEP_CLI ? resolve(process.env.LOOM_SWEEP_CLI) : undefined;
const JOBS = Number(process.env.LOOM_SWEEP_JOBS ?? 4);
const WORK = mkdtempSync(join(HERE, ".leaks-"));
const CORPUS = join(REPO, "test/fixtures/corpus");
const NOT_REACHED = join(HERE, "not-reached");
const SCRAPE_TOKEN = "sweep-scrape-token";

/** `cron:` timers run in process here, so their durable scheduler is imported
 *  and never used; the behavioural project does not install it. */
const NO_CRON = {
  name: "no-cron",
  setup(b) {
    b.onResolve({ filter: /^pg-boss$/ }, () => ({ path: "pg-boss", namespace: "no-cron" }));
    b.onLoad({ filter: /.*/, namespace: "no-cron" }, () => ({ contents: "export class PgBoss {}\nexport default PgBoss;" }));
  },
};

const ddds = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).flatMap((e) =>
  e.isDirectory() ? [] : e.name.endsWith(".ddd") ? [join(dir, e.name)] : []);

function cases() {
  const all = [
    ...ddds(CORPUS).map((path) => ({ path, hatches: hatchesBeside(path, basename(path, ".ddd"), "node") })),
    ...ddds(join(HERE, "leaks")).map((path) => ({ path, hatches: hatchesBeside(path, basename(path, ".ddd"), "node") })),
    ...ddds(join(HERE, "systems")).map((path) => ({ path })),
    ...ddds(join(REPO, "examples")).map((path) => ({ path })),
    ...ddds(join(REPO, "web/src/examples")).map((path) => ({ path })),
  ].map((c) => ({ ...c, name: basename(c.path, ".ddd") }));
  const only = process.argv.slice(2);
  if (only.length === 0) return all;
  return only.flatMap((o) => {
    if (o.endsWith(".ddd")) return [{ name: basename(o, ".ddd"), path: resolve(o) }];
    const hit = all.filter((c) => c.name === o);
    if (hit.length === 0) throw new Error(`no model named ${o}`);
    return hit;
  });
}

/** Sweep every node deployable of one model. */
async function sweepCase(c) {
  const work = join(WORK, c.name);
  const gen = join(work, "gen");
  mkdirSync(gen, { recursive: true });
  // A multi-file model stays where its imports are; a corpus fixture is
  // written out with its platform filled in.
  const text = readFileSync(c.path, "utf8");
  let src = c.path;
  if (text.includes("__PLATFORM__")) {
    src = join(work, "model.ddd");
    writeCaseSource(src, text.replaceAll("__PLATFORM__", "node"), localesBeside(c.path));
  }
  const parsed = await parseProject(src);
  // Another build may accept a model this one refuses; its own `generate` says so.
  if (!parsed.loom || (parsed.errorCount > 0 && !process.env.LOOM_SWEEP_CLI)) return [{ skipped: "does not validate on node" }];
  const targets = parsed.loom.systems.flatMap((sys) =>
    sys.deployables
      .filter((d) => d.platform === "node" || d.platform.startsWith("node@"))
      .map((d) => {
        const contexts = sys.subdomains.flatMap((s) => s.contexts).filter((x) => d.contextNames.includes(x.name));
        return { deployable: d, facts: sweepFacts(sys, d, contexts) };
      }),
  );
  if (targets.length === 0) return [{ skipped: "no node backend" }];
  const live = targets.filter((t) => t.facts.signIn && hasSomethingToProtect(t.facts));
  if (live.length === 0) return [{ skipped: "nothing to protect" }];
  copyHatches(c.hatches, gen);
  const refused = process.env.LOOM_SWEEP_CLI ? await generateWith(CLI, src, gen) : generateHere(parsed, src, gen);
  if (refused) return [{ skipped: `refused by the compiler: ${refused}` }];
  const reports = [];
  for (const t of live) {
    const fakes = await startSidecars(src, text, { genDir: gen, caseName: c.name });
    try {
      const dir = join(gen, serviceSlug(t.deployable.name));
      const bundle = join(work, `${t.deployable.name}.mjs`);
      const entry = join(work, `${t.deployable.name}.entry.mts`);
      writeFileSync(entry, entrySource(dir, t.facts));
      await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "error", plugins: [NO_CRON] });
      fakes.backendStarting();
      reports.push(await inWorker(bundle, { ...fakes.env, SCRAPE_TOKEN, LOG_LEVEL: "silent", SECURE_TRANSPORT: "false", OIDC_ISSUER: "http://127.0.0.1:1", OIDC_CLIENT_ID: "sweep" }));
    } finally {
      await fakes.stop();
    }
  }
  rmSync(work, { recursive: true, force: true });
  return reports;
}

/** Generate in this process: `ddd scaffold` + `ddd generate system`, without
 *  two CLI start-ups per model.  Returns why the compiler refused, if it did. */
function generateHere(parsed, src, gen) {
  const errors = validateLoomModel(parsed.loom).filter((d) => d.severity === "error");
  if (errors.length > 0) return errors.map((d) => d.code).join(", ");
  const emission = generateSystemsFromLoom(parsed.loom, { migrationChain: readMigrationChain(src), sourceTexts: parsed.sourceTexts });
  const put = (path, text) => {
    mkdirSync(dirname(join(gen, path)), { recursive: true });
    writeFileSync(join(gen, path), text);
  };
  for (const [path, text] of emission.files) put(path, text);
  for (const [path, h] of emission.hatches) if (!existsSync(join(gen, path))) put(path, h.stub);
  return undefined;
}

async function generateWith(cli, src, gen) {
  for (const args of [["scaffold"], ["generate", "system"]]) {
    try {
      await run("node", [cli, ...args, src, "-o", gen], { maxBuffer: 1 << 26 });
    } catch (e) {
      const said = (e.stdout + e.stderr).split("\n").filter((l) => !/ warning:/.test(l));
      return [...new Set(said.flatMap((l) => l.match(/loom\.[a-z0-9-]+/g) ?? []))].join(", ") || said.join(" ").slice(0, 300);
    }
  }
  return undefined;
}

function entrySource(dir, facts) {
  const J = JSON.stringify;
  const dbs = databasesOfDeployable(dir);
  const names = dbs.length > 0 ? dbs : [undefined];
  const more = names.slice(1).map((n, i) => `${J(n)}: dbs[${i + 1}]`).join(", ");
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { bootApp } from ${J(join(dir, "host/boot.ts"))};
import { registerUserVerifier } from ${J(join(dir, "platform/auth/verifier.ts"))};
import { runSweep } from ${J(join(REPO, "src/conformance/sweep.ts"))};
import { sweepHost, sweepVerifier } from ${J(join(HERE, "leak-host.mjs"))};

export async function run() {
  // Awaiting an unref'd timer inside the app must not end the process.
  setInterval(() => {}, 1000);
  // Seeded, so a finding is the same on the next run.
  let s = 0x5eed;
  const random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pglites = [${names.map(() => "new PGlite()").join(", ")}];
  ${names.map((n, i) => `{ const pg = pglites[${i}]; ${applyMigrationsStmt(dir, "pg", n)} }`).join("\n  ")}
  const dbs = pglites.map((pg) => drizzle(pg, { schema }));
  const booted = await bootApp(dbs[0]${more ? `, { databases: { ${more} }, infra: "in-process" }` : `, { infra: "in-process" }`});
  registerUserVerifier(sweepVerifier);
  try {
    return await runSweep(${J(facts)}, await sweepHost({ app: booted.app, pglites, scrapeToken: ${J(SCRAPE_TOKEN)}, random }));
  } finally {
    await booted.stop();
  }
}
`;
}

function inWorker(bundle, env) {
  return new Promise((done, fail) => {
    const child = fork(join(HERE, "case-worker.mjs"), [bundle], {
      cwd: dirname(bundle), stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced",
      env: { ...process.env, ...env },
    });
    let err = "";
    child.stderr.on("data", (b) => { err = (err + b).slice(-2000); });
    const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error("timed out after 180 s")); }, 180_000);
    // The reply may arrive after the exit event, so an exit alone only fails
    // the case once the channel is closed too.
    let exit;
    const lost = () => { clearTimeout(timer); fail(new Error(`worker exited ${exit}: ${err}`)); };
    child.on("message", (m) => { clearTimeout(timer); if (m.ok) done(m.out); else fail(new Error(m.message)); });
    child.on("exit", (code) => { exit = code; if (!child.connected) lost(); else child.once("disconnect", lost); });
  });
}

/** Routes some caller got a success from: the ones the attack got into. */
const attacked = (r) => r.routes - r.notReached.length;
/** What the model declares and the sweep cannot judge, with the reason. */
const notProbed = (r) => [...r.notJudged, ...r.unmarked.map((f) => `${f}: the field carries no marker`)];

const queue = cases();
const results = [];
const started = Date.now();
await Promise.all(Array.from({ length: JOBS }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const t = Date.now();
    let reports;
    try {
      reports = await sweepCase(c);
    } catch (e) {
      reports = [{ error: e.message }];
    }
    for (const r of reports) {
      results.push({ model: c.name, ms: Date.now() - t, ...r });
      if (r.skipped) { if (process.argv.length > 2) console.log(`skip  ${c.name}: ${r.skipped}`); continue; }
      if (r.error) continue;
      console.log(`${r.findings.length ? "LEAK " : "ok   "} ${c.name}/${r.deployable}: ${attacked(r)} of ${r.routes} routes attacked, ${r.notReached.length} not reached, ${notProbed(r).length} not probed, ${r.findings.length} finding(s); ${r.callers.length} callers, ${r.requests} requests, ${Date.now() - t} ms`);
      for (const f of r.findings) console.log(`     ${findingKey(f)}\n       ${f.message}`);
      if (process.argv.length > 2) {
        for (const n of r.notReached) console.log(`     not reached: ${n.route} (${n.why})`);
        for (const n of r.unlisted) console.log(`     not in the served document: ${n}`);
        for (const n of notProbed(r)) console.log(`     not probed: ${n}`);
        for (const n of r.crashed) console.log(`     answered 500: ${n}`);
      }
    }
  }
}));
rmSync(WORK, { recursive: true, force: true });
if (process.env.LOOM_SWEEP_JSON) writeFileSync(process.env.LOOM_SWEEP_JSON, JSON.stringify(results, null, 1));

const count = (p) => results.filter(p).length;
const sum = (f) => results.reduce((n, r) => n + (r.findings ? f(r) : 0), 0);
const known = JSON.parse(readFileSync(join(HERE, "known-leaks.json"), "utf8"));
// Another build has its own leaks: list them, and judge nothing.
const problems = CLI ? [] : judge(results, known, process.argv.length > 2);
console.log(`\n${count((r) => r.findings)} app(s) swept, ${count((r) => r.skipped)} model(s) skipped, ${sum((r) => r.requests)} requests, ${sum((r) => r.notReached.length)} of ${sum((r) => r.routes)} routes not reached, ${sum((r) => r.findings.length)} finding(s), ${Math.round((Date.now() - started) / 1000)} s`);
console.log(`not reached: ${Object.entries(causes(results)).map(([why, n]) => `${why} ${n}`).join(", ") || "none"}`);
for (const g of known.gaps) console.log(`never seen by this sweep: ${g.what} — ${g.why}`);
for (const p of problems) console.log(`FAIL ${p}`);
process.exitCode = problems.length > 0 ? 1 : 0;

/** Unreached routes by the closest answer they gave. */
function causes(results) {
  const out = {};
  for (const n of results.flatMap((r) => r.notReached ?? [])) out[n.why] = (out[n.why] ?? 0) + 1;
  return out;
}

/** Every route no caller got a success from, one file per model and one line
 *  per route with the closest answer it gave: a route nobody reaches is not
 *  tested, so a new one has to be written down by name. */
function judgeReach(swept, partial) {
  const names = existsSync(NOT_REACHED) ? readdirSync(NOT_REACHED) : [];
  const ran = new Set(swept.map((r) => `${r.model}.txt`));
  // A run over some models says nothing about the others.
  const expected = new Map(partial ? names.filter((n) => !ran.has(n)).map((n) => [n, readFileSync(join(NOT_REACHED, n), "utf8")]) : []);
  for (const name of ran) {
    const lines = swept.filter((r) => `${r.model}.txt` === name).flatMap((r) => r.notReached.map((n) => `${r.deployable} ${n.route} (${n.why})`));
    if (lines.length > 0) expected.set(name, `${lines.sort().join("\n")}\n`);
  }
  if (process.env.LOOM_NOT_REACHED_UPDATE) writeLineFiles(NOT_REACHED, expected);
  return diffLineFiles(NOT_REACHED, expected).map((d) => `not reached (LOOM_NOT_REACHED_UPDATE=1 rewrites the files): ${d}`);
}

/** What the run may not pass with, against the known list. */
function judge(results, known, partial) {
  const out = [];
  const app = (r) => `${r.model}/${r.deployable}`;
  for (const r of results.filter((x) => x.error)) out.push(`${r.model}: ${r.error.slice(0, 300)}`);
  const swept = results.filter((r) => r.findings);
  const listed = (r, key) => [...known.leaks, ...known.declared].some((k) => k.app === app(r) && k.finding === key);
  for (const r of swept) {
    for (const route of r.unlisted) {
      if (!known.unlisted.some((k) => k.route === route)) out.push(`unlisted: ${app(r)} mounts ${route}, which its /openapi.json does not list`);
    }
    if (r.notReached.length + notProbed(r).length > attacked(r)) out.push(`mostly untested: ${app(r)}: ${attacked(r)} attacked, ${r.notReached.length} not reached, ${notProbed(r).length} not probed`);
    for (const f of r.findings) if (!listed(r, findingKey(f))) out.push(`new: ${app(r)}: ${findingKey(f)} — ${f.message}`);
  }
  for (const k of [...known.leaks, ...known.declared]) {
    const r = swept.find((x) => app(x) === k.app);
    if (!r && partial) continue;
    if (!r?.findings.some((f) => findingKey(f) === k.finding)) out.push(`stale: ${k.app} no longer shows "${k.finding}" (${k.issue ?? k.why}); remove it from known-leaks.json`);
  }
  // A leak model the compiler refuses proves nothing until that is written down.
  for (const r of results.filter((x) => x.skipped && ddds(join(HERE, "leaks")).some((p) => basename(p, ".ddd") === x.model))) {
    if (!known.refused.some((k) => k.model === r.model && r.skipped.includes(k.code))) out.push(`${r.model}: ${r.skipped}`);
  }
  return [...out, ...judgeReach(swept, partial)];
}
