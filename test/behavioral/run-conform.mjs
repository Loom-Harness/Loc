// `ddd conform` against the servers Loom generates, over every model: each node
// backend is generated, booted on PGlite behind a port with its own token
// verifier, and judged by the gate exactly as a foreign server is
// (docs/conformance.md → "The gate over the corpus").  A generated server is
// taken to be correct, so a failure is a fault of the gate or a bug of the
// server, and either is named.
//
//   node run-conform.mjs                      every model with a node backend
//   node run-conform.mjs field-mask payroll   by name
//   node run-conform.mjs path/to/model.ddd    any file
//
// What is known to fail sits in known-conform.json, each with its issue.  The
// list may only shrink: a failure outside it fails the run, and so does an
// entry that no longer fails.
//
//   LOOM_CONFORM_JOBS=4      models at once
//   LOOM_CONFORM_ROW_SECURITY=on  judge the models with a tenancy with `rowSecurity: on`,
//                            each on databases of its own on the Postgres DATABASE_URL
//                            names, signed in as a login the policies hold
//   LOOM_CONFORM_SHARD=1/4   the first of four parts, which together are every model
//   LOOM_CONFORM_JSON=<file> also write every report as JSON

import { build } from "esbuild";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt, databasesOfDeployable } from "./emitted-schema.mjs";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { copyHatches, localesBeside, writeCaseSource } from "./case-source.mjs";
import { cases, generateHere } from "./generated-app.mjs";
import { freshDatabases, onNodePg, secureRows } from "./row-security.mjs";
import { startSidecars } from "../support/fakes/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = (p) => import(new URL(`../../out/${p}`, import.meta.url).href);
const { parseProject } = await OUT("cli/project.js");
const { conform } = await OUT("cli/conform/index.js");
const { findingKey } = await OUT("conformance/sweep.js");
const { SERVED_DOCUMENT_NOTE } = await OUT("conformance/gate.js");
const { serviceSlug } = await OUT("util/service-slug.js");
const { setDeclaredPlurals } = await OUT("util/naming.js");

const JOBS = Number(process.env.LOOM_CONFORM_JOBS ?? 4);
const ROW_SECURITY = process.env.LOOM_CONFORM_ROW_SECURITY === "on";
const PG_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const WORK = mkdtempSync(join(HERE, ".conform-"));
const known = JSON.parse(readFileSync(join(HERE, "known-conform.json"), "utf8"));

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

function literal(key, loom) {
  const v = loom.systems[0].auth?.oidc?.[key];
  const text = typeof v === "string" ? v : v?.kind === "literal" ? v.value : undefined;
  return text ? { [key]: text } : {};
}

async function conformCase(c) {
  const work = join(WORK, c.name);
  const gen = join(work, "gen");
  mkdirSync(gen, { recursive: true });
  const text = readFileSync(c.path, "utf8");
  const named = text.replaceAll("__PLATFORM__", "node");
  // Of several files, the model is not rewritten.
  const secured = ROW_SECURITY && !/^\s*import\s+"/m.test(text) ? await secureRows(named) : undefined;
  if (ROW_SECURITY && secured === undefined) return [{ skipped: "no rows of a tenant" }];
  // Its `/ready` asks for the policies, which hold no login on PGlite.
  if (!ROW_SECURITY && /\browSecurity: on\b/.test(text)) return [{ skipped: "runs with LOOM_CONFORM_ROW_SECURITY=on" }];
  const own = withAuthBlock(secured ?? named);
  let src = c.path;
  if (own !== text) {
    // A copy beside its imports would be needed, and the source tree is not ours.
    if (/^\s*import\s+"/m.test(text)) return [{ skipped: "several files, and no auth block of its own" }];
    src = join(work, "model.ddd");
    writeCaseSource(src, own, localesBeside(c.path));
  }
  const parsed = await parseProject(src);
  if (!parsed.loom || parsed.errorCount > 0) return [{ skipped: "does not validate on node" }];
  const node = (d) => d.platform === "node" || d.platform.startsWith("node@");
  if (!parsed.loom.systems.some((s) => s.deployables.some(node))) return [{ skipped: "no node backend" }];
  copyHatches(c.hatches, gen);
  const refused = generateHere(parsed, src, gen);
  if (refused) return [{ skipped: `refused by the compiler: ${refused}` }];
  const reports = [];
  // The gate reads one system: the first.
  for (const d of parsed.loom.systems[0].deployables.filter(node)) {
    const fakes = await startSidecars(src, own, { genDir: gen, caseName: c.name });
    let databases;
    try {
      const dir = join(gen, serviceSlug(d.name));
      if (ROW_SECURITY) databases = await freshDatabases(dir, PG_URL, { appLogin: true });
      const bundle = join(work, `${d.name}.mjs`);
      const entry = join(work, `${d.name}.entry.mts`);
      writeFileSync(entry, entrySource(dir, databases));
      await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "error" });
      fakes.backendStarting();
      const port = await freePort();
      const app = `${c.name}/${d.name}`;
      // Another model may have been read meanwhile, and names are spelled with
      // the plurals of the last one; `conform` names everything before it waits.
      setDeclaredPlurals(new Map(parsed.loom.language.flatMap((t) => (t.plural ? [[t.name, t.plural]] : []))));
      const report = await conform(parsed.loom, {
        config: {
          harnessContract: 6,
          deployable: d.name,
          // What the model itself asks of a token.
          issuer: { audience: "conform-api", ...literal("clientId", parsed.loom), ...literal("audience", parsed.loom) },
          baseUrl: `http://127.0.0.1:${port}`,
          server: {
            command: `exec node ${JSON.stringify(bundle)}`,
            // `/ready` compares the policies with the app's own list of them.
            cwd: dir,
            env: { ...fakes.env, ...databases?.env, PORT: String(port), OIDC_ISSUER: "{issuer}", OIDC_CLIENT_ID: "{clientId}", OIDC_AUDIENCE: "{audience}", OIDC_CLIENT_SECRET: "conform", SECURE_TRANSPORT: "false", SCRAPE_TOKEN: "conform", LOG_LEVEL: "silent" },
            readyPath: "/ready",
            readyTimeoutMs: 60_000,
          },
        },
      });
      reports.push({ app, report });
    } catch (e) {
      reports.push({ app: `${c.name}/${d.name}`, error: e.message });
    } finally {
      await databases?.drop();
      await fakes.stop();
    }
  }
  rmSync(work, { recursive: true, force: true });
  return reports;
}

function entrySource(dir, databases) {
  const J = JSON.stringify;
  const dbs = databasesOfDeployable(dir);
  const names = dbs.length > 0 ? dbs : [undefined];
  const more = names.slice(1).map((n, i) => `${J(n)}: dbs[${i + 1}]`).join(", ");
  const store = databases
    ? onNodePg(dir, names, databases)
    : {
        imports: `
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};`,
        open: `const pglites = [${names.map(() => "new PGlite()").join(", ")}];
${!existsSync(join(dir, "migrations")) ? "" : names.map((n, i) => `{ const pg = pglites[${i}]; ${applyMigrationsStmt(dir, "pg", n)} }`).join("\n")}`,
        connect: "const dbs = pglites.map((pg) => drizzle(pg, { schema }));",
      };
  return `
${MIGRATOR_IMPORT}
import { serve } from "@hono/node-server";${store.imports}
import { bootApp } from ${J(join(dir, "host/boot.ts"))};

${store.open}
${store.connect}
const { app } = await bootApp(dbs[0], { ${more ? `databases: { ${more} }, ` : ""}infra: "in-process" });
serve({ fetch: app.fetch, port: Number(process.env.PORT) });
process.on("SIGTERM", () => process.exit(0));
`;
}

/** The findings the leak run already lists, by app: not named twice. */
const listed = JSON.parse(readFileSync(join(HERE, "known-leaks.json"), "utf8"));
const isListed = (app, f) => [...listed.leaks, ...listed.declared].some((l) => l.app === app && l.finding === findingKey(f));

/** What fails, by the name the list knows it under: a probe by its rule and
 *  entry, a contract violation by its operation, a finding by its key.  A note on
 *  the served document counts here: this server's document is the compiler's. */
function failuresOf(app, r) {
  return [
    ...r.results
      .filter((x) => x.verdict !== "pass" && x.tier !== "convention")
      .map((x) => ({ key: `${x.rule.statement} @ ${x.entry}`, say: x.failures.map((f) => f.message).join(" | ") })),
    ...r.wire.map((w) => ({ key: `wire: ${w.operation} ${w.message}`, say: `probe ${w.probe}` })),
    ...r.conventions.filter((c) => c.startsWith(SERVED_DOCUMENT_NOTE)).map((c) => ({ key: c, say: "the served OpenAPI document falls short of the reference" })),
    ...(r.sweep?.findings ?? []).filter((f) => !isListed(app, f)).map((f) => ({ key: `sweep: ${findingKey(f)}`, say: f.message })),
  ];
}

/** `failures` less the listed ones, and the listed ones that are gone. */
function judge(app, failures) {
  const mine = known.filter((k) => k.app === app);
  const seen = new Set(failures.map((f) => f.key));
  const names = new Set(mine.map((k) => k.failure));
  return [
    ...[...seen].filter((k) => !names.has(k)).map((k) => `${k} — ${failures.find((f) => f.key === k).say.slice(0, 600)}`),
    ...mine.filter((k) => !seen.has(k.failure)).map((k) => `stale: "${k.failure}" (${k.issue ?? k.why}) no longer fails; remove it from known-conform.json`),
  ];
}

const [shard, shards] = (process.env.LOOM_CONFORM_SHARD ?? "1/1").split("/").map(Number);
if (!(Number.isInteger(shard) && Number.isInteger(shards) && shard >= 1 && shard <= shards)) {
  throw new Error(`LOOM_CONFORM_SHARD is part/parts, as in 1/4: ${process.env.LOOM_CONFORM_SHARD}`);
}
const queue = cases(process.argv.slice(2)).filter((_, i) => i % shards === shard - 1);
const results = [];
const started = Date.now();
await Promise.all(
  Array.from({ length: JOBS }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const t = Date.now();
      let reports;
      try {
        reports = await conformCase(c);
      } catch (e) {
        reports = [{ app: c.name, error: e.message }];
      }
      for (const r of reports) {
        const found = r.error ? [{ key: "does not start", say: r.error }] : r.report ? failuresOf(r.app, r.report) : [];
        const failures = r.skipped ? [] : judge(r.app ?? c.name, found);
        results.push({ model: c.name, ms: Date.now() - t, ...r, found, failures });
        if (r.skipped) {
          if (process.argv.length > 2) console.log(`skip  ${c.name}: ${r.skipped}`);
          continue;
        }
        console.log(`${failures.length > 0 ? "FAIL " : "ok   "} ${r.app}: ${r.report ? `${r.report.results.length} probes, ${r.report.notProbed.length} not probed` : "no report"}, ${Date.now() - t} ms`);
        for (const f of failures) console.log(`     ${f}`);
      }
    }
  }),
);
rmSync(WORK, { recursive: true, force: true });
if (process.env.LOOM_CONFORM_JSON) writeFileSync(process.env.LOOM_CONFORM_JSON, JSON.stringify(results, null, 1));
const failed = results.filter((r) => r.failures.length > 0);
console.log(`\n${results.filter((r) => r.report).length} server(s) judged, ${results.filter((r) => r.skipped).length} model(s) skipped, ${failed.length} failed, ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed.length > 0 ? 1 : 0);
