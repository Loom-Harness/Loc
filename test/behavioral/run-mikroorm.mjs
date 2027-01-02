// M-T6.9 — headless behavioral tier for the node/Hono backend on the
// **MikroORM** persistence adapter (`persistence: mikroorm`).
//
// The default node tier (run.mjs) boots Hono in-process on PGlite with the
// DEFAULT drizzle adapter.  MikroORM uses the `@mikro-orm/postgresql` driver —
// it needs a REAL Postgres, not PGlite — so this tier cannot reuse the
// in-process boot.  Instead it models the boot on the cross-backend runners
// (run-python.mjs / run-dotnet.mjs): generate the node system, boot the
// GENERATED Hono server as a real process against a `services: postgres`
// sidecar, and HTTP-dispatch the SAME emitted `test e2e` api suite at it (the
// emitted suite is written against the HTTP contract, so it is
// backend-agnostic — matched on pathname).
//
// The corpus is LITERALLY the same as the default node tier (run.mjs): the
// manifest-derived feature cases + the shared tokenized systems, with ONE
// source transform — a `persistence: mikroorm` realization clause injected onto
// the `platform: node` deployable before `generate system`.  So this tier
// proves the drained MikroORM adapter RUNS (schema applies via
// `orm.schema.update()` at boot, CRUD round-trips) on the same contract
// the drizzle backend passes, not merely that it tsc-compiles.
//
// Schema: the generated `host/index.ts` calls `await orm.schema.update()`
// before `serve(...)`, so a listening port already implies a migrated schema —
// no separate migration CLI to run.
//
// Requires: node (for the generated project's `tsx` dev boot) + a reachable
// Postgres via DATABASE_URL.  CI provides a `services: postgres` sidecar;
// locally, point DATABASE_URL at any Postgres.
//
// The cases and the run-level checks run on several lanes at once (lanes.mjs), each a process
// with its own database on DATABASE_URL's server and its own port.  LOOM_BH_MIKRO_LANES sets
// how many; 1 runs them in turn.
//
// Usage:  node run-mikroorm.mjs [caseName | checkName ...]
// Exit code is non-zero if any case errors or any api test fails.
// LOOM_BH_MIKRO_BASE dispatches at an ALREADY-running server (skips the
// npm install + boot), mirroring the other runners' BASE env convention.

import { build } from "esbuild";
import { runOpsJobChecks } from "./ops-jobs.mjs";
import { runUploadCleanupChecks } from "./upload-cleanup.mjs";
import pg from "pg";
import { execFileSync, fork, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AUTHZ_LADDERS, declaresE2e, featureCases, fileProbesOf, resetDatabase, awaitOutboxDrained, sharedSystemCases } from "./cases.mjs";
import { copyHatches, writeCaseSource } from "./case-source.mjs";
import { limitMikroPool, reportKeyedIsolation } from "./keyed-isolation.mjs";
import { reportLateStoreCalls } from "./late-store-calls.mjs";
import { reportRequestTransaction } from "./request-transaction.mjs";
import { reportSaveOrder } from "./save-order.mjs";
import { reportKeptRows } from "./kept-rows.mjs";
import { reportParallelAppends } from "./parallel-appends.mjs";
import { reportPartBatches } from "./part-batches.mjs";
import { optInTestReset, stopServer, waitForPort, waitForPortFree } from "./proc.mjs";
import { runRelayLaneChecks } from "./relay-lanes.mjs";
import { runRelayReplicaChecks } from "./relay-replicas.mjs";
import { mayNeedSidecars, startSidecars } from "../support/fakes/index.mjs";
import { runFileAccessChecksOnMikroorm } from "./file-access.mjs";
import { runPartOrderChecksOnMikroorm } from "./part-order.mjs";
import { runForeignDeadLetterChecksOnMikroorm } from "./foreign-dead-letter.mjs";
import { runNamesakeRowChecks } from "./namesake-rows.mjs";
import { runDeliveryChecksOnMikroorm } from "./delivery-relay.mjs";
import { runMikroDeadLetterChecks } from "./dead-letters-mikroorm.mjs";
import { runLetterTextChecks } from "./letter-texts.mjs";
import { runHangingCallChecksOnMikroorm } from "./hanging-calls.mjs";
import { runEffectKeyOwnerChecksOnMikroorm } from "./effect-key-owners.mjs";
import { runFoldConcurrencyChecksOnPostgres } from "./fold-concurrency.mjs";
import { runMikroInstanceFreshnessChecks } from "./instance-freshness-mikroorm.mjs";
import { reportChecks } from "./mikro-app.mjs";
import { runWorkflowStoreChecksOnMikroorm } from "./workflow-stores.mjs";
import { runRepositoryWorkChecks } from "./repository-work.mjs";
import { runSaveAfterDeleteChecksOnPostgres } from "./save-after-delete.mjs";
import { runSeedRefusedChecksOnPostgres } from "./seed-refused.mjs";
import { makeCaseLoop } from "./case-loop.mjs";
import { startLanes } from "./lanes.mjs";
import { makeWireGate, recorderPreamble } from "./wire-differential.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { signIns } from "./principals.mjs";
import { runDbMigrateChecks } from "./db-migrate.mjs";
import { runOneConnectionChecks } from "./one-connection.mjs";
import { runRowSeatChecks } from "./row-seats.mjs";
import { runRowRolloutChecks } from "./row-rollout.mjs";
import { runRowShareChecks } from "./row-shares.mjs";
import { asAppLogin, secureRows, securesRows } from "./row-security.mjs";
import { parseShard, partition } from "./shard.mjs";

// A delivery that waits for its next try would outlast the checks: at the default of 12
// tries it parks after half an hour, at 5 after 15 seconds.
process.env.OUTBOX_MAX_ATTEMPTS ??= "5";

/** In-process mock OIDC issuer of a lane. */
let oidc = null;

// The generated reset seam is opt-in and token-gated (H-30, src/util/test-reset.ts);
// this leg relied on it being on by default, so it now opts in explicitly.
optInTestReset();

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const PORT = Number(process.env.LOOM_BH_MIKRO_PORT ?? "8125");
// LOOM_BH_SHARD=i/N runs a slice of the corpus (shard.mjs).
const SHARD = parseShard(process.env.LOOM_BH_SHARD);
// LOOM_BH_PERSISTENCE=drizzle runs the corpus on the other adapter.
const PERSISTENCE = process.env.LOOM_BH_PERSISTENCE ?? "mikroorm";
/** Whose registers and waivers hold for the run (registers.mjs). */
const LEG = PERSISTENCE === "mikroorm" ? "mikroorm" : "node";
// LOOM_BH_ROW_SECURITY=on turns `rowSecurity: on` in each context that holds rows of a
// tenant, and starts the app on a login that owns nothing (row-security.mjs).
const ROW_SECURITY = process.env.LOOM_BH_ROW_SECURITY === "on";
const WORK = join(HERE, `.work-${PERSISTENCE === "mikroorm" ? "" : "pg-"}${PERSISTENCE}${ROW_SECURITY ? "-rows" : ""}-${PORT}`);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
// LOOM_BH_MIKRO_BASE: dispatch against an ALREADY-running node/mikroorm backend
// instead of booting one (skips npm install + tsx boot). The obs-style external
// hook — used to run the tier against a manually-booted server.
// LOOM_BH_MIKRO_POOL caps the connections of each booted app.  With 1, a request that waits
// for a second connection while it holds one hangs, and its case fails.
const POOL = Number(process.env.LOOM_BH_MIKRO_POOL ?? "0");
const EXTERNAL_BASE = process.env.LOOM_BH_MIKRO_BASE;
const BASE = EXTERNAL_BASE ?? `http://127.0.0.1:${PORT}`;
/** How many cases run at once.  An external server is one, so its cases run in turn. */
const LANES = EXTERNAL_BASE ? 1 : Number(process.env.LOOM_BH_MIKRO_LANES ?? Math.min(4, availableParallelism()));
if (!Number.isInteger(LANES) || LANES < 1) throw new Error("LOOM_BH_MIKRO_LANES must be a whole number above 0");

/** Create database `name` on DATABASE_URL's server, if it is not there. */
async function ensureDatabase(name) {
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  try {
    const exists = await admin.query("select 1 from pg_database where datname = $1", [name]);
    if (exists.rows.length === 0) await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
}

/** Recursively collect files under `dir` matching `pred`. */
function walk(dir, pred, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules") continue;
      walk(p, pred, out);
    } else if (pred(p)) out.push(p);
  }
  return out;
}

// Per-case mikroorm skips: corpus cases whose feature has a genuine, tracked
// RUNTIME gap on the MikroORM adapter (the M-T6.9 drain was tsc-verified only —
// this tier is what surfaced them). Each still runs on the DEFAULT node/drizzle
// tier (run.mjs), and the skip is honest+documented, not a silent drop —
// removing an entry re-arms the boot once the mikroorm emitter fix lands. These
// are mikroorm-adapter-specific, so they live HERE, not in cases.mjs's shared
// BEHAVIOURAL_SKIP (which is keyed by platform clause and would wrongly skip the
// drizzle tier too). See the PR body's "MikroORM runtime gaps" register.
// A new entry here is a newly-found, tracked mikroorm-adapter runtime gap —
// never a silent drop.
const MIKRO_SKIP = {
  // (Folded projections now emit on the mikroorm adapter too — the `<Proj>Row`
  // EntitySchema + `em.upsert` fold + `em.find`/`em.findOne` read routes land
  // via `buildProjectionsFile(..., usingMikro)`, so the `projection` case's FOLD
  // is supported here; what skips it is the sibling broadcast channel below.)
  //
  // --- M-T6.23: features the adapter never emitted, now honest errors ---------
  // The `outbox` (slice 1) and `channels-broker` (slice 2) entries are GONE:
  // both emitters landed, so neither is a gap to skip any more.  Removing an
  // entry is the re-arm — and for those two it was doubly warranted, since the
  // register had been claiming a checked gap that this runner never even
  // collected (neither fixture carries a behavioural block; see the ratchet
  // below).  The broker's runtime home is `npm run test:channels-mikroorm`,
  // which provisions a real broker — something no behavioural leg does.
  //
  // The `projection` / `saga` / `eventsourced-workflow` cases are deliberately
  // NOT here: their `delivery: broadcast` channel is only missing the SSE wire
  // (a WARNING, since no frontend consumes it in these fixtures), while the
  // fold/saga routing they actually assert rides the in-process dispatcher and
  // works on this adapter.  They keep booting here.
  // (`projection-aggregation` / `projection-groupby` were here until M-T6.23
  // slice 4: the adapter now emits the QUERY-time projection reads — the
  // aggregation shapes push down through the mikro QueryBuilder — so both cases
  // RUN here again, and their wire responses are diffed against the same
  // canonical golden the drizzle leg produces.  That diff is the point: an
  // aggregate that coerced a numeric differently, or a filter that silently
  // stopped applying, is a VALUE divergence no compile tier can see.)
  // (`prefix-filter` was here, and its entry said to delete it "when
  // `whereToMikroFilter` grows an intrinsic arm (and drop the `MIKROORM_SUBSET`
  // narrowing that declares its absence in the same change)".  Both landed:
  // `MIKRO_INTRINSIC_SQL` renders every `queryable` catalogue row as a `raw()`
  // fragment — the same Postgres calls the drizzle twin makes, `starts_with`
  // for the prefix match — and the table is now listed in
  // `intrinsic-completeness.test.ts`, whose absence is what let the narrowing
  // sit unexamined while every other SQL renderer had an arm.  The fixture
  // boots here and its responses are diffed against the same canonical golden
  // the drizzle leg produces — which is the point, since the delimiter and
  // wildcard traps it asserts are VALUE divergences no compile tier can see.)
  // (`policy-deny` was here until the mikroorm authz slice: the adapter had no
  // `authz-filter` arm, so the deny sentinel could not lower and
  // `loom.find-predicate-unsupported` refused the whole system — while the deny
  // WRITE half generated clean and did NOTHING, since `writeScopeFilter` had
  // zero readers in the adapter.  Both are closed: the sentinel lowers to the
  // always-false FilterQuery contradiction and `getById` carries the
  // write-scope existence pre-guard, so the fixture boots and its responses are
  // diffed against the same canonical golden the drizzle leg produces.)
};

/** The further databases of a deployable that keeps state in several (the
 *  generated `platform/databases.ts`, first one first), each created beside
 *  DATABASE_URL's, named after it, and emptied; answers the variables naming them. */
async function prepareExtraDatabases(deplDir) {
  const file = join(deplDir, "platform/databases.ts");
  if (!existsSync(file)) return {};
  const rows = [...readFileSync(file, "utf8").matchAll(/\{ name: "([^"]+)", url: "([^"]+)"/g)].slice(1);
  const env = {};
  for (const [, name, variable] of rows) {
    const url = new URL(DATABASE_URL);
    url.pathname += `_${name}`;
    await ensureDatabase(url.pathname.slice(1));
    env[variable] = url.toString();
    await resetDatabase(env[variable]);
  }
  return env;
}

/** The case on the adapter this run asks for. */
const onAdapter = (src) => (PERSISTENCE === "mikroorm" ? forceMikroorm(src) : src);

/** Inject a `persistence: mikroorm` realization clause onto the `platform: node`
 *  deployable so the SAME corpus source generates the MikroORM db/ layer instead
 *  of the default drizzle.  The corpus fixtures declare no explicit persistence
 *  (→ drizzle), so the clause is `platform: node` (post token-swap); rewrite it
 *  to `platform: node { persistence: mikroorm }`.  If a realization block already
 *  exists, splice the axis in.  Throws if there is no node deployable to force. */
function forceMikroorm(src) {
  // The corpus fixtures declare no explicit persistence, so the node clause is a
  // bare `platform: node` (no realization block). The negative lookahead avoids
  // re-forcing one that already has a `{ … }` block, and — by not consuming the
  // trailing whitespace — keeps the following clause on its own line.
  let injected = false;
  const out = src.replace(/(platform\s*:\s*node)\b(?!\s*[{@])/g, (m) => {
    injected = true;
    return `${m} { persistence: mikroorm }`;
  });
  if (!injected) throw new Error("no `platform: node` deployable to force mikroorm onto");
  return out;
}

/** The one `platform: node` deployable dir: has host/index.ts beside the adapter's
 *  configuration. */
function findNodeDeployable(genDir) {
  const config = PERSISTENCE === "mikroorm" ? "/mikro-orm.config.ts" : "/drizzle.config.ts";
  const configs = walk(genDir, (p) => p.endsWith(config)).map((p) => dirname(p));
  const dirs = [...new Set(configs)].filter((d) => existsSync(join(d, "host/index.ts")));
  if (dirs.length !== 1) {
    throw new Error(`expected exactly one node (${PERSISTENCE}) deployable, found ${dirs.length}: ${dirs.join(", ")}`);
  }
  return dirs[0];
}

/** Poll GET /health until it 200s (server up + schema applied), or give up after
 *  the deadline.  `schema.update()` runs before serve(), so a listening port
 *  already implies a migrated schema — this is belt-and-braces. */
async function waitForHealth(base, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) return; // fall through — the suite surfaces any real failure
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** The e2e-run entry (bundled by esbuild): loads the emitted api suite and
 *  dispatches each request over real HTTP at the booted Hono/mikroorm server. */
function entrySource(e2eFile, caller, authzLadder, fileProbes) {
  const J = JSON.stringify;
  return `
${recorderPreamble()}
import { loadApiTests } from ${J(join(REPO, "web/src/testing/run-api-tests.ts"))};
import { runTests } from ${J(join(REPO, "web/src/testing/harness.ts"))};
import { transform as esbuildTransform } from "esbuild";
import { readFileSync } from "node:fs";

const E2E_FILE = ${J(e2eFile)};
const RUNNER_BEARER = ${J(caller.bearer)};
const BEARER_ENV = { ...${J(caller.env)}, TEST_RESET_TOKEN: process.env.TEST_RESET_TOKEN };
const AUTHZ_LADDER = ${J(authzLadder ?? null)};
const UNAUTHORIZED_CREDS = ${J(caller.unauthorized)};
const OTHER_TENANT_CREDS = ${J(caller.otherTenant)};
const BASE = ${J(BASE)};

export async function run() {
  const compile = async (ts) => (await esbuildTransform(ts, { loader: "ts", format: "cjs" })).code;
  // The emitted suite calls absolute URLs (host/port irrelevant — matched on
  // pathname). Re-point every request at the booted node/mikroorm server.
  // Recorded at the ONE dispatch chokepoint — see wire-differential.mjs.
  const dispatch = __record(async (req) => {
    const u = new URL(req.url);
    // A redirect is answered as it is, as the in-process dispatch answers it:
    // the suite reads the status and Location itself.
    const r = await fetch(BASE + u.pathname + u.search, {
      method: req.method,
      headers: req.headers,
      body: req.body ?? undefined,
      redirect: "manual",
    });
    const headers = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    const body = await r.text();
    return { ok: true, response: { status: r.status, statusText: r.statusText, headers, body } };
  });
  const cases = await loadApiTests({ source: readFileSync(E2E_FILE, "utf8"), compile, dispatch, env: BEARER_ENV });
  const results = await runTests(cases);
  // RS-9 — appended AFTER the tier so the probes never shift the ordinals the
  // golden aligns on, and so a failing tier is diagnosed on its own requests.
  await __frameworkProbes(dispatch, { auth: ${J(caller.signsIn)}, files: ${J(fileProbes)}, filesBase: "/api" });
  // M-T9.28 — the authorization ladder, on the cases that declare one.  Runs
  // last and off the RECORDER (see __authzLadder) so it neither shifts wire
  // ordinals nor perturbs the tier it follows.
  const authz = AUTHZ_LADDER && UNAUTHORIZED_CREDS
    ? await __authzLadder(AUTHZ_LADDER, { authorized: __authHeaders, unauthorized: UNAUTHORIZED_CREDS, otherTenant: OTHER_TENANT_CREDS }, dispatch)
    : [];
  // The asserting probes (the two-writer probe) settle like the tier's own tests.
  return { results: [...results, ...__probeResults], authz, wire: __wire };
}
`;
}

/** Where the dependency sets are installed, one directory per set.  The process that starts
 *  the lanes makes it and removes it; the lanes share it. */
const INSTALLS = process.env.LOOM_BH_MIKRO_INSTALLS;

/** The project's dependencies, installed once per distinct set: most cases
 *  generate the same one, and an install takes longer than the case. */
async function installDeps(deplDir) {
  const { dependencies, devDependencies, optionalDependencies, overrides } = JSON.parse(
    readFileSync(join(deplDir, "package.json"), "utf8"),
  );
  const set = JSON.stringify([dependencies, devDependencies, optionalDependencies, overrides]);
  const dir = join(INSTALLS, createHash("sha256").update(set).digest("hex"));
  const deadline = Date.now() + 300_000;
  while (!existsSync(join(dir, "installed"))) {
    try {
      // The lane that makes the directory installs the set; the others wait for it.
      mkdirSync(dir);
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      if (Date.now() > deadline) throw new Error(`another lane never finished installing ${set}`);
      await new Promise((r) => setTimeout(r, 200));
      continue;
    }
    try {
      copyFileSync(join(deplDir, "package.json"), join(dir, "package.json"));
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
      writeFileSync(join(dir, "installed"), "");
    } catch (err) {
      // Out of the way, so the next case with this set tries again.
      renameSync(dir, `${dir}-failed-${process.pid}-${Date.now()}`);
      throw err;
    }
  }
  symlinkSync(join(dir, "node_modules"), join(deplDir, "node_modules"), "dir");
}

async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-bhmk-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  let server;
  let extraDbEnv = {};
  // The fake services the case's model needs (test/support/fakes/), up
  // before the boot so their env reaches it.
  let fakes = null;
  try {
    const srcPath = join(workDir, "system.ddd");
    writeCaseSource(srcPath, onAdapter(c.source), c.locales);
    copyHatches(c.hatches, genDir);
    // Only a model with an extern member or a test case has files to scaffold;
    // `generate` refuses a missing extern file.
    if (/\b(extern|testCase)\b/.test(c.source)) {
      execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", srcPath, "-o", genDir], { stdio: "pipe" });
    }
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", srcPath, "-o", genDir], { stdio: "pipe" });
    fakes = await startSidecars(srcPath, c.source, { genDir, caseName: c.name });
    const deplDir = findNodeDeployable(genDir);
    const e2eDir = join(genDir, "e2e");
    const e2eFile = existsSync(e2eDir) ? (walk(e2eDir, (p) => p.endsWith(".e2e.test.ts"))[0] ?? null) : null;
    // A UNIT-ONLY case (domain `test "…"`, no `test e2e`) emits no e2e suite —
    // that is the declared shape, not an error: run the DB-free unit tier and
    // skip the api/wire legs, the node oracle's derive-from-the-file-map
    // posture (M-T6.44's numeric-operands is the first such fixture).  A case
    // that DECLARES e2e and emits nothing is still an error.
    if (!e2eFile && declaresE2e(c.source)) throw new Error("no emitted e2e suite (the system declares no `test e2e … against <node>`)");
    // Unit-only case: nothing for the api tier to dispatch — the unit tier is
    // pure-domain (persistence-independent) and already covered by run.mjs,
    // exactly as the corpus comment below promises.
    if (!e2eFile) return { results: [], wire: [] };

    // Who calls: signed tokens of the in-process issuer, which the backend
    // checks against its JWKS (principals.mjs).  NO_PROXY keeps that fetch on
    // the loopback.
    const caller = await signIns(srcPath, c.source, oidc);
    // Does this deployable mount the /files pair (M-T6.39)?  Drives the
    // file probes — see __frameworkProbes.
    const fileProbes = fileProbesOf(c);
    const oidcEnv =
      caller.signsIn
        ? { ...oidc.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" }
        : {};

    if (!EXTERNAL_BASE) {
      // Install the generated project's deps (incl. @mikro-orm/*) then boot it.
      await installDeps(deplDir);
      if (POOL > 0) limitMikroPool(deplDir, POOL);

      // Clean DB per case (mikroorm schema.update is additive, so a stale table
      // from the previous case would otherwise linger), else the 2nd case sees
      // rows/columns it didn't create.
      await resetDatabase(DATABASE_URL);
      // A deployable that keeps state in several databases connects to each
      // further one through its own variable: each is created beside
      // DATABASE_URL's on the same server and cleaned the same way.
      extraDbEnv = await prepareExtraDatabases(deplDir);

      const databases = { DATABASE_URL, ...extraDbEnv };
      // Boot the generated Hono server (`npm run dev`).  `schema.update()` runs
      // before serve(), so a listening port implies a migrated schema.
      // Nothing may still be listening on PORT: `waitForPort` below cannot tell
      // this case's server from a previous case's leftover, and answering with
      // the wrong app against a freshly-dropped schema is exactly the 500 this
      // guards (see proc.mjs).
      await waitForPortFree(PORT);
      // A gated broker counts the backend's boot from here.
      fakes.backendStarting();
      server = spawn("npm", ["run", "dev"], {
        cwd: deplDir,
        stdio: "pipe",
        detached: true, // own process group so we can SIGTERM tsx + its child
        env: { ...process.env, ...(securesRows(deplDir) ? await asAppLogin(databases) : databases), PORT: String(PORT), ...oidcEnv, ...fakes.env },
      });
      let serverLog = "";
      server.stdout.on("data", (d) => { serverLog += d; });
      server.stderr.on("data", (d) => { serverLog += d; });
      const exited = new Promise((_, rej) => server.on("exit", (code) => rej(new Error(`node/mikroorm server exited early (code ${code})\n${serverLog.slice(-2000)}`))));
      await Promise.race([waitForPort(PORT, 90_000), exited]);
      await waitForHealth(BASE);
    }

    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, "bundle.mjs");
    writeFileSync(
      entry,
      entrySource(
        e2eFile,
        caller,
        AUTHZ_LADDERS[c.name] ?? null,
        fileProbes,
      ),
    );
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    const api = await run();
    const indexProbe = EXTERNAL_BASE ? [] : await outboxIndexProbe(deplDir);
    // A durable event reaches the broker on the relay's own poll: read the
    // broker effects once the outbox holds nothing still owed delivery.
    if (!EXTERNAL_BASE && fakes.kinds.includes("broker")) await awaitOutboxDrained(DATABASE_URL);
    return {
      results: [...api.results.map((r) => ({ tier: "api", ...r })), ...(api.authz ?? []), ...indexProbe],
      wire: api.wire, effects: await fakes.effects(),
    };
  } finally {
    // AWAIT the exit — firing SIGTERM and moving on leaves the port occupied
    // into the next case, which then talks to the wrong app (see proc.mjs).
    await stopServer(server);
    await fakes?.stop();
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The relay polls `__outbox` through its pending-row partial index, which
 *  the migration chain gives every other adapter; here `schema.update()` cannot
 *  declare it, so boot creates it.  Probed on the booted database for every
 *  deployable that maps the outbox table. */
async function outboxIndexProbe(deplDir) {
  const entities = join(deplDir, "host", "entities.ts");
  if (!existsSync(entities) || !readFileSync(entities, "utf8").includes('"__outbox"')) return [];
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const r = await client.query(
      "SELECT indexdef FROM pg_indexes WHERE tablename = '__outbox' AND indexname = '__outbox_pending_idx'",
    );
    const def = r.rows[0]?.indexdef ?? "";
    const ok = /\(occurred_at\)/.test(def) && /dispatched_at IS NULL/.test(def) && /dead_at IS NULL/.test(def);
    return [{ tier: "probe", name: "outbox pending index exists", status: ok ? "pass" : "fail", ...(ok ? {} : { error: def || "__outbox_pending_idx is missing" }) }];
  } finally {
    await client.end();
  }
}

/** A check that prints its own heading and answers how many of its parts failed. */
const counted = (report) => async () => (await report(DATABASE_URL)) === 0;
/** One heading and its checks; true when every one passed. */
const reported = async (heading, run) => {
  process.stdout.write(`\n▶ ${heading}\n`);
  return reportChecks(await run());
};
/** `check` on each adapter under a heading of its own; true when all passed. */
const onEach = async (name, adapters, run) => {
  let ok = true;
  for (const adapter of adapters) ok = (await reported(`${name}  [${adapter}]`, () => run(adapter))) && ok;
  return ok;
};
const at = { databaseUrl: DATABASE_URL, port: PORT };

/** The run-level checks: what a `test e2e` block cannot show, each in its own module.  Each
 *  runs as a process of its own (`--check=<name>`), since a check may hold up its
 *  process while a program runs, and answers whether all of it passed. */
const CHECKS = {
  // Who is answered an uploaded file, which a `test e2e` block cannot upload.
  "file-access": () => reported("file-access  [mikroorm]", () => runFileAccessChecksOnMikroorm(at)),
  // The order of a part list: a few hundred requests, and rows moved about between the write
  // and the read.
  "part-order": () => reported("part-order  [mikroorm]", () => runPartOrderChecksOnMikroorm(at)),
  // Reading, retrying and discarding a dead letter: a row parks only after five failed
  // attempts, which outlasts a `test e2e` block.
  "dead-letters": () =>
    onEach("dead-letters", ["mikroorm", "drizzle"], (adapter) => runMikroDeadLetterChecks(DATABASE_URL, PORT, adapter)),
  // What a letter and the log say when hand-written code fails.
  "letter-texts": () =>
    onEach("letter-texts", ["mikroorm", "drizzle"], (adapter) => runLetterTextChecks(DATABASE_URL, PORT, adapter)),
  // Rows an event left while it was the only one of its name, which no running app writes.
  "namesake-rows": () =>
    onEach("namesake-rows", ["drizzle", "mikroorm"], (adapter) => runNamesakeRowChecks(DATABASE_URL, PORT, adapter)),
  // The relay's order, unique delivery and rollback, which need the real Postgres this leg has.
  "delivery-relay": () => reported("delivery-relay  [mikroorm]", () => runDeliveryChecksOnMikroorm({ databaseUrl: DATABASE_URL })),
  // A listener of another service's event.
  "foreign-dead-letter": () =>
    reported("foreign-dead-letter  [mikroorm]", () => runForeignDeadLetterChecksOnMikroorm({ databaseUrl: DATABASE_URL })),
  // The relay with three replicas and one of them killed.
  "relay-replicas": () => reported("relay-replicas  [mikroorm and drizzle]", () => runRelayReplicaChecks(DATABASE_URL)),
  // The relay with a listener that hangs.
  "relay-lanes": () => reported("relay-lanes  [drizzle and mikroorm]", () => runRelayLaneChecks(DATABASE_URL)),
  // An app with one pooled connection starts, and `npm run db:seed` seeds as the migrator.
  "one-connection": () => reported("one-connection  [drizzle and mikroorm]", () => runOneConnectionChecks(DATABASE_URL)),
  // With `rowSecurity: on` each statement runs as its caller, and nothing of it stays on a
  // pooled connection.
  "row-seats": () => reported("row-seats  [drizzle and mikroorm]", () => runRowSeatChecks(DATABASE_URL)),
  // The rows a share opens beyond their tenant.
  "row-shares": () => reported("row-shares  [drizzle and mikroorm]", () => runRowShareChecks(DATABASE_URL)),
  // One database through versions that turn it on and off.
  "row-rollout": () => reported("row-rollout  [drizzle and mikroorm]", () => runRowRolloutChecks(DATABASE_URL)),
  // A reaction's call on an outside system that never answers is given up.
  "hanging-calls": () => reported("hanging-calls  [mikroorm]", () => runHangingCallChecksOnMikroorm(at)),
  // Whose an effect key is: one `Idempotency-Key` from two callers and at two workflows,
  // which a `test e2e` block cannot send.
  "effect-key-owners": () =>
    reported("effect-key-owners  [mikroorm]", () => runEffectKeyOwnerChecksOnMikroorm({ databaseUrl: DATABASE_URL })),
  // Folds of one row over two connections are each kept: the row lock needs the real Postgres.
  "fold-concurrency": () =>
    reported("fold-concurrency  [drizzle and mikroorm]", () => runFoldConcurrencyChecksOnPostgres({ databaseUrl: DATABASE_URL })),
  // A reaction continues the stored instance, not the copy this process loaded: the case
  // needs a write beside the server.
  "instance-freshness": () =>
    reported("instance-freshness  [mikroorm]", () => runMikroInstanceFreshnessChecks(DATABASE_URL, PORT)),
  // The workflow instances' and the outbox's stores: the outbox's is a rendered module no
  // generated app emits.
  "workflow-stores": () =>
    reported("workflow-stores  [mikroorm]", () => runWorkflowStoreChecksOnMikroorm({ databaseUrl: DATABASE_URL })),
  // How a repository works through its `work`: for its caller, whoever the ambient frame
  // names, and in one transaction.  The reader beside an open transaction needs the real
  // Postgres.
  "repository-work": () =>
    onEach("repository-work", ["drizzle", "mikroorm"], (adapter) => runRepositoryWorkChecks({ databaseUrl: DATABASE_URL, adapter })),
  // A deleted row stays deleted when a save races the delete.
  "save-after-delete": () =>
    reported("save-after-delete  [drizzle and mikroorm]", () => runSaveAfterDeleteChecksOnPostgres({ databaseUrl: DATABASE_URL })),
  // A refused seed row stops the start and is named.
  "seed-refused": () =>
    reported("seed-refused  [drizzle and mikroorm]", () => runSeedRefusedChecksOnPostgres({ databaseUrl: DATABASE_URL })),
  // Two keyed requests at once.
  "keyed-isolation": counted(reportKeyedIsolation),
  // A store kept past its request, in a booted server of each adapter.
  "late-store-calls": counted(reportLateStoreCalls),
  // Two requests at once that change the same rows.
  "save-order": counted(reportSaveOrder),
  // What one transaction per request keeps.
  "request-transaction": counted(reportRequestTransaction),
  // The statements a save of many parts sends.
  "part-batches": counted(reportPartBatches),
  "kept-rows": counted(reportKeptRows),
  // Requests that change one row at once, on two processes.
  "parallel-appends": counted(reportParallelAppends),
  // The operator jobs: this leg has the Postgres they need, with two roles in it.
  "ops-jobs": () => reported("ops-jobs", runOpsJobChecks),
  // The deletion of uploads no row holds: this leg has the Postgres its two databases need.
  "upload-cleanup": () => reported("upload-cleanup", runUploadCleanupChecks),
  // `npm run db:migrate` over two databases.
  "db-migrate": () => reported("db-migrate", runDbMigrateChecks),
};

/** One check in a process of its own, on a lane: what it printed, and whether it passed. */
function runCheck(name, { env }) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), `--check=${name}`], {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("error", fail);
    child.on("close", (code) => done({ out, ok: code === 0 }));
  });
}

const check = process.argv.find((a) => a.startsWith("--check="))?.slice("--check=".length);
if (check !== undefined) {
  if (!Object.hasOwn(CHECKS, check)) throw new Error(`no run-level check is named ${check}`);
  // Several of them have their callers' tokens signed by it.
  await startMockIssuer();
  process.exit((await CHECKS[check]()) ? 0 : 1);
}

/** A lane's process (`--lane`): runs the cases it is sent, one after another, and sends back
 *  what each gave.  A process, and not a promise of the starting one, because a case starts
 *  programs and sidecars synchronously: in one process that would stop the requests of every
 *  other lane for longer than a server keeps an idle connection, and the next of them fail. */
if (process.argv.includes("--lane")) {
  oidc = await startMockIssuer();
  process.on("disconnect", () => process.exit());
  process.on("message", async (c) => {
    const answer = await runCase(c).then(
      (out) => ({ out }),
      (err) => ({ error: err?.message ?? String(err) }),
    );
    process.send(answer);
  });
  process.send("ready");
  // Its work comes from the process that started it.
  await new Promise(() => {});
}

/** The lanes: the first has DATABASE_URL and PORT, each other a database beside that one and
 *  a port far enough away for a check that takes a few. */
async function prepareLanes() {
  const installs = mkdtempSync(join(tmpdir(), "loom-bhmk-deps-"));
  process.on("exit", () => rmSync(installs, { recursive: true, force: true }));
  const lanes = [];
  for (let i = 0; i < LANES; i++) {
    const url = new URL(DATABASE_URL);
    if (i > 0) {
      url.pathname += `_lane${i}`;
      await ensureDatabase(url.pathname.slice(1));
    }
    lanes.push({
      env: { ...process.env, DATABASE_URL: url.toString(), LOOM_BH_MIKRO_PORT: String(PORT + 100 * i), LOOM_BH_MIKRO_INSTALLS: installs },
      worker: null,
    });
  }
  return lanes;
}

/** Case `c` on a lane, whose process starts with its first case (and again after it died). */
async function runOnLane(c, lane) {
  /** The next message of the lane's process; fails when it ends first. */
  const next = () =>
    new Promise((done, fail) => {
      const { worker } = lane;
      const ended = (code, signal) => {
        lane.worker = null;
        fail(new Error(`the lane's process ended (${signal ?? `code ${code}`})`));
      };
      worker.once("exit", ended);
      worker.once("message", (m) => {
        worker.off("exit", ended);
        done(m);
      });
    });
  if (!lane.worker) {
    lane.worker = fork(fileURLToPath(import.meta.url), ["--lane"], { env: lane.env });
    await next();
  }
  lane.worker.send(c);
  const { out, error } = await next();
  if (error !== undefined) throw new Error(error);
  return out;
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
// Manifest-derived corpus features (node) + shared tokenized systems — the SAME
// corpus the default node tier (run.mjs) boots, just forced onto mikroorm.  Only
// the api tier gates here: the unit tier is pure-domain (persistence-independent)
// and already covered by run.mjs.  A case that emits no `test e2e` suite is
// skipped (nothing for the api tier to dispatch).
const allCases = [...(await featureCases("node", "node", WORK, LEG)), ...sharedSystemCases("node")];
const dealt = only.length > 0 ? allCases.filter((c) => only.includes(c.name)) : partition(allCases, SHARD.count)[SHARD.index];
const corpus = [];
for (const c of dealt) {
  const source = ROW_SECURITY ? await secureRows(c.source) : c.source;
  if (source !== undefined) corpus.push({ ...c, source });
}

// Ratchet on the register itself: a MIKRO_SKIP key that names no COLLECTED case
// is dead weight — the entry keeps CLAIMING a checked gap while nothing runs.
// Both entries were exactly that until M-T6.23 slice 1 looked: their corpus
// fixtures carry no behavioural block, so `featureCases` never collected them
// and the skip was silently inert (the mission's "hollow cell" was hollower
// still).  A key naming no fixture at all is a typo and fails the run; a key
// whose fixture exists but has no `test e2e` block prints INERT, so the claim is
// visible instead of silent — and still guards the day that fixture grows one.
for (const key of Object.keys(MIKRO_SKIP)) {
  if (allCases.some((c) => c.name === key)) continue;
  const fixture = join(REPO, "test", "fixtures", "corpus", `${key}.ddd`);
  if (!existsSync(fixture)) {
    process.stdout.write(`\nMIKRO_SKIP key '${key}' names no corpus fixture — stale register entry.\n`);
    process.exit(1);
  }
  process.stdout.write(
    `\n▶ ${key}  [mikroorm]\n  ⤼ INERT skip (${key}.ddd carries no behavioural block, so no case is collected): ${MIKRO_SKIP[key]}\n`,
  );
}

// Drop the tracked mikroorm-gap cases (unless one is named explicitly, so a fix
// can be re-checked with `node run-mikroorm.mjs value-collections`).
const skipped = only.length === 0 ? corpus.filter((c) => c.name in MIKRO_SKIP) : [];
const active = corpus.filter((c) => only.length > 0 || !(LEG === "mikroorm" && c.name in MIKRO_SKIP));
for (const c of skipped) {
  process.stdout.write(`\n▶ ${c.name}  [mikroorm]\n  ⤼ SKIPPED (tracked gap): ${MIKRO_SKIP[c.name]}\n`);
}

// Cross-backend runtime wire differential (M-T9.11).  The persistence adapter
// must not change the WIRE: this leg is byte-compared against the SAME
// canonical golden the default-adapter legs are, so an adapter that serializes
// a decimal/absence/enum differently fails here, per-PR.
const wire = makeWireGate(LEG, WORK, { sharded: SHARD.count > 1 || ROW_SECURITY });
const loop = makeCaseLoop(LEG, wire);
// The run-level checks bring models of their own, most of them on both adapters, so they are
// no part of a slice, of the other adapter's run or of one with the switch on, unless named.
const noChecks = EXTERNAL_BASE || (only.length === 0 && (SHARD.count > 1 || PERSISTENCE !== "mikroorm" || ROW_SECURITY));
const checks = noChecks ? [] : Object.keys(CHECKS).filter((name) => only.length === 0 || only.includes(name));

// A sidecar wipes the one server CI has of its kind, so two cases with one never overlap.
const jobs = [
  ...active.map((c) => ({ name: c.name, exclusive: mayNeedSidecars(c.source), run: (lane) => runOnLane(c, lane) })),
  ...checks.map((name) => ({ name, run: (lane) => runCheck(name, lane) })),
];
const seconds = new Map();
const outcomes = startLanes(jobs, await prepareLanes(), async (job, lane) => {
  const t0 = Date.now();
  try {
    return await job.run(lane);
  } finally {
    seconds.set(job.name, Math.round((Date.now() - t0) / 1000));
  }
});

// Read and printed in the order of the list, whichever finished first.
for (const [i, c] of active.entries()) {
  await loop.run(c, () => outcomes[i], {
    header: `${PERSISTENCE}${ROW_SECURITY ? ", rowSecurity: on" : ""}${EXTERNAL_BASE ? ` → ${EXTERNAL_BASE}` : ""}`,
    compareWire: declaresE2e(c.source),
  });
}
const failedChecks = [];
for (const [i, name] of checks.entries()) {
  const { out, ok } = await outcomes[active.length + i];
  process.stdout.write(out);
  if (!ok) failedChecks.push(name);
}

const wireBad = await wire.finish();
if (failedChecks.length > 0) process.stdout.write(`\n✗ run-level check(s) failed: ${failedChecks.join(", ")}\n`);
const slowest = [...seconds].sort((a, b) => b[1] - a[1]).slice(0, 10);
process.stdout.write(`\n${LANES} lane(s); the slowest: ${slowest.map(([name, s]) => `${name} ${s} s`).join(", ")}\n`);
const failed = loop.finish(wireBad);
process.exit(failed || failedChecks.length > 0 ? 1 : 0);
