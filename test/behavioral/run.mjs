// Headless behavioral test tier.
//
// For each curated corpus case: generate the system with the repo
// toolchain, then boot its single `platform: node` (Hono) deployable on
// PGlite (Postgres-in-WASM, in-process — no docker) and run its EMITTED
// suites:
//   - api : the generated `e2e/<Sys>.e2e.test.ts` (`test e2e … against
//           <node backend>`), dispatched straight into `app.fetch`.
//   - unit: the generated pure-domain `*.test.ts` (`test "…"` blocks).
//
// It then joins the outcomes onto the generated requirements graph
// (docs/traceability.json) via `computeVerification` for a per-system
// Definition-of-Done verdict.
//
// This promotes the behavioral domain assertions — which otherwise only
// run nightly in the docker `conformance-full` leg — to a fast, per-PR,
// docker-free gate for the Hono/TS backend.  It reuses the playground's
// own runners (web/src/testing/*, web/src/runtime/ddl, src/verify) so the
// node tier and the in-browser Tests tab share one execution path.
//
// Usage:  npm ci  (in this dir, once) ; node run.mjs [caseName...]
// Exit code is non-zero if any case errors, any test fails, or any
// requirement is FAILING in the rollup.

import { PROBE_RETURN_ENV } from "../support/oidc-code-flow.mjs";
import { build, transform } from "esbuild";
import { execFileSync, fork } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AUTHZ_LADDERS, declaresE2e, featureCases, fileProbesOf, sharedSystemCases } from "./cases.mjs";
import { copyHatches, localesBeside, writeCaseSource } from "./case-source.mjs";
import { replaceAmbientCaller } from "./ambient-caller.mjs";
import { makeCaseLoop } from "./case-loop.mjs";
const { OUTBOX_PENDING_PREDICATE } = await import(new URL("../../out/util/channels.js", import.meta.url).href);
import { authzLadderTail, makeWireGate, recorderPreamble } from "./wire-differential.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { signIns } from "./principals.mjs";
import {
  MIGRATOR_IMPORT,
  SCHEMA_AGREEMENT_IMPORT,
  applyMigrationsStmt,
  databasesOfDeployable,
  schemaAgreementStmt,
} from "./emitted-schema.mjs";
import { optInTestReset } from "./proc.mjs";
import { startSidecars } from "../support/fakes/index.mjs";
import { runBrokerDeadLetterChecks } from "./broker-dead-letter.mjs";
import { runForeignDeadLetterChecks } from "./foreign-dead-letter.mjs";
import { runBrowserBackplaneChecks } from "./browser-backplane.mjs";
import { runRealtimeGateChecks } from "./realtime-gate.mjs";
import { runRealtimeOrgChecks } from "./realtime-org.mjs";
import { runTenantGateChecks } from "./tenant-gate.mjs";
import { runTestMemberHookChecks } from "./test-member-hook.mjs";
import { runDeadLetterChecks } from "./dead-letters.mjs";
import { runClosedOrgChecks } from "./closed-org.mjs";
import { runPublicRoutesChecks } from "./public-routes.mjs";
import { runRouteMatchChecks } from "./route-match.mjs";
import { runUnknownInputChecks } from "./unknown-input.mjs";
import { runHandlerHistoryChecks } from "./handler-history.mjs";
import { runCallerCopyRenameChecks } from "./caller-copy-rename.mjs";
import { runHistoryActorChecks } from "./history-actors.mjs";
import { runHistoryReadGateChecks } from "./history-read-gate.mjs";
import { runHistoryStoreChecks } from "./history-store.mjs";
import { runMembershipDefaultDenyChecks } from "./membership-default-deny.mjs";
import { runNestedSensitiveChecks } from "./nested-sensitive.mjs";
import { runWorkflowStoreChecks } from "./workflow-stores.mjs";
import { runConsumedFoldChecks } from "./consumed-fold.mjs";
import { runNamesakeEventChecks } from "./namesake-events.mjs";
import { runFoldConcurrencyChecks } from "./fold-concurrency.mjs";
import { runSaveAfterDeleteChecks } from "./save-after-delete.mjs";
import { runSeedRefusedChecks } from "./seed-refused.mjs";
import { hostsSeveralContexts, unbundledLoadError } from "./unbundled-load.mjs";
import { runDeliveryChecks } from "./delivery-relay.mjs";
import { runHangingCallChecks } from "./hanging-calls.mjs";
import { runEventlogDestroyChecks } from "./eventlog-destroy.mjs";
import { runTimerPrincipalChecks } from "./timer-principal.mjs";
import { runMixedDurabilityChecks } from "./mixed-durability.mjs";
import { runEnvelopeSenderChecks } from "./envelope-sender.mjs";
import { runEraseClosedTenantChecks } from "./erase-closed-tenant.mjs";
import { runParkStampChecks } from "./park-stamp.mjs";
import { runSaveOutboxChecks } from "./save-outbox-atomic.mjs";
import { runReactorEmitChecks } from "./reactor-emits.mjs";
import { runRedisPublishReadyChecks } from "./redis-publish-ready.mjs";
import { runApiCallStepChecks } from "./api-call-steps.mjs";
import { runNamedStartChecks } from "./named-starts.mjs";
import { runWorkflowReactionChecks } from "./workflow-reactions.mjs";
import { runCrossDatabaseSendChecks } from "./cross-database-sends.mjs";
import { runEffectKeyOwnerChecks } from "./effect-key-owners.mjs";
import { runListenerOnlyChecks } from "./listener-only.mjs";
import { runTwoTenancyChecks } from "./two-tenancies.mjs";
import { runMaskResultChecks } from "./mask-results.mjs";
import { runFileAccessChecks } from "./file-access.mjs";
import { reportChecks } from "./mikro-app.mjs";
import { runPartOrderChecks } from "./part-order.mjs";
import { runFileLinkChecks } from "./file-link.mjs";
import { runMaskedReaderChecks } from "./masked-readers.mjs";
import { runRequestDedupeChecks } from "./request-dedupe.mjs";
import { runWorkflowStartAnswerChecks } from "./workflow-start-answer.mjs";
import { runCronTickChecks } from "./cron-tick.mjs";
import { closeFastHost, compareFastRun, comparesFast, FAST_CASES, runFastRunChecks } from "./fast-run.mjs";
import { checkDealer, coverageProblems, parseShard, partition, shardOf } from "./shard.mjs";

// A delivery that waits for its next try would outlast the checks: at the default of 12
// tries it parks after half an hour, at 5 after 15 seconds.
process.env.OUTBOX_MAX_ATTEMPTS ??= "5";

// The generated reset seam is opt-in and token-gated (H-30, src/util/test-reset.ts);
// this leg relied on it being on by default, so it now opts in explicitly.
optInTestReset();
// The generated `/openapi.json` answers a scrape credential only.
process.env.SCRAPE_TOKEN ??= "behavioural-scrape";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work");
const SHIM = join(HERE, "vitest-shim.mjs");
const WORKER = join(HERE, "case-worker.mjs");
// The generated tree's top-level folders that hold derived artifacts, not projects.
const ARTIFACT_DIRS = new Set(["docs", "contracts", "debug"]);

// Memory ceilings, in MB.  Each case runs in its own worker process, so neither
// number grows with the corpus; past either one the leg fails by name instead
// of growing until the CI runner is killed with no failing test.  Measured over
// the full node leg: one case peaks at ≤ 0.85 GB (PGlite's WASM heap is most
// of it), the runner stays under 0.1 GB.  In ONE process the same corpus keeps
// a ~230 MB database alive per leaking case (module-level state in the bundle
// — the recorder's dispatch, for one — reaches
// the app), which the runner ceiling catches within a few dozen cases.
const CASE_RSS_LIMIT_MB = Number(process.env.LOOM_BH_CASE_RSS_LIMIT_MB ?? 1536);
const RUNNER_RSS_LIMIT_MB = Number(process.env.LOOM_BH_RUNNER_RSS_LIMIT_MB ?? 1024);
/** The last worker's peak RSS, for the `LOOM_BH_MEMLOG` line. */
let lastCaseMaxRssMb = null;

/** The in-process mock OIDC issuer, started on demand when the corpus contains
 *  an `auth {}` (OIDC) system.  `null` until then; runCase reads its token. */
let oidc = null;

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

/** The one `platform: node` deployable dir: has both host/app.ts and host/schema.ts. */
function findNodeDeployable(genDir) {
  const hits = walk(genDir, (p) => p.endsWith("/host/app.ts")).map((p) =>
    resolve(p, "..", ".."),
  );
  const dirs = [...new Set(hits)].filter((d) => existsSync(join(d, "host", "schema.ts")));
  if (dirs.length !== 1) {
    throw new Error(
      `expected exactly one node (Hono) deployable, found ${dirs.length}: ${dirs.join(", ")}`,
    );
  }
  return dirs[0];
}

/** The `bootApp` options argument, or nothing when there is none. */
function bootOptions(options) {
  return options.length === 0 ? "" : `, { ${options.join(", ")} }`;
}

/** Synthesise the per-case boot+run entry (bundled by esbuild). */
function entrySource({ deplDir, e2eFile, unitFiles, traceFile, serviceSlugs, caller, authzLadder, seedFile, fileProbes, channelBoot, outboxDrain, inProcessInfra }) {
  const decimalSetup = join(deplDir, "platform/lib/decimal-setup.ts");
  const unitSetup = existsSync(decimalSetup) ? `import ${JSON.stringify(decimalSetup)};` : "";
  // The databases of a deployable that keeps state in several (empty for one).
  const dbNames = databasesOfDeployable(deplDir);
  const extraDbs = dbNames.slice(1).map((name, i) => ({ name, pg: `__pg${i + 1}`, db: `__db${i + 1}` }));
  const J = JSON.stringify;
  // When the deployable is `auth: required` the generated boot module
  // (host/index.ts) registers a verifier before serving — but we boot via
  // `createApp` (host/app.ts), which does NOT, so `verifyUserOrThrow` would
  // throw "No user verifier is registered".  Re-register the SAME verifier the
  // generated boot module would: it validates each bearer token against the
  // tier's fake issuer (oidc-mock.mjs) through discovery and JWKS.
  const authImport = caller.signsIn
    ? `import { registerOidcVerifier } from ${J(join(deplDir, "platform", "auth", "oidc.ts"))};`
    : "";
  const authRegister = caller.signsIn ? "registerOidcVerifier();" : "";
  // FIRST-BOOT SEEDS.  The generated entrypoint (host/index.ts) runs
  // `migrate` → `runSeeds` → `createApp`; booting via `createApp` skipped the
  // middle step, so a system carrying `seed` datasets started with EMPTY tables
  // here and with the `default` dataset's rows on the four cross-backend legs
  // (which boot the real entrypoint).  That divergence made every collection
  // read on a seeded aggregate unassertable — the wire golden compares whole
  // bodies, so one `all()` would have recorded the harness gap as a four-way
  // wire divergence (`R.unseededListRead` in test/ir/api-caller-census-pins.ts).
  // Running the EMITTED seeder — not a re-implementation — is what makes the
  // oracle leg start from the same table as the others; it also gives `seed`
  // datasets their first runtime coverage on this leg at all.
  // CHANNEL BINDINGS.  A broker-bound event reaches the broker only through
  // the transports the generated `bootApp` (host/boot.ts) creates — `createApp`
  // alone hands every event to the in-process dispatcher, so the oracle would
  // record no publish where the four entrypoint-booted legs record one.  A
  // deployable with channel bindings therefore boots through `bootApp`, like
  // its entrypoint; every other deployable keeps `createApp`, byte-identical.
  // `bootApp` runs the first-boot seeds and registers its own verifier, so
  // the harness skips its seed call there and registers its verifier AFTER,
  // which keeps the harness's verifier the one in force.
  const seedImport = seedFile && !channelBoot ? `import { runSeeds } from ${J(seedFile)};` : "";
  const seedRun = seedFile && !channelBoot ? "await runSeeds(db);" : "";
  const appImport = channelBoot
    ? `import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};`
    : `import { createApp } from ${J(join(deplDir, "host/app.ts"))};`;
  const bootedDecl = channelBoot ? "\n  let booted;" : "";
  const appBoot = channelBoot
    ? `\n  booted = await bootApp(db${bootOptions([
        ...(dbNames.length > 1 ? [`databases: { ${dbNames.slice(1).map((n, i) => `${J(n)}: __db${i + 1}`).join(", ")} }`] : []),
        ...(inProcessInfra ? [`infra: "in-process"`] : []),
      ])});\n  const app = booted.app;`
    : "";
  const appCreate = channelBoot ? "" : "\n  const app = createApp(db);";
  // A durable event leaves through the outbox relay, on its own poll; the
  // entrypoint-booted legs keep serving while it drains, but this worker ends
  // as soon as its requests do.  So before stopping, it waits (bounded) until
  // no outbox row is pending, as a running server would have let it.
  const drain = outboxDrain
    ? `\n    if (booted) { const __until = Date.now() + 15000; for (;;) { let __n = 0; for (const __pg of [pglite${extraDbs.map((x) => `, ${x.pg}`).join("")}]) __n += (await __pg.query(${J(`SELECT count(*)::int AS n FROM ${outboxDrain.table} WHERE ${outboxDrain.predicate}`)})).rows[0].n; if (__n === 0 || Date.now() > __until) break; await new Promise((r) => setTimeout(r, 100)); } }`
    : "";
  const appStop = channelBoot ? `${drain}\n    await booted?.stop();` : "";
  // The HTTP reply does not wait for listeners; the test language's \`settle\`
  // is what waits for them.  Until it parses, a deployable whose boot starts
  // the delivery relay settles after every request: the harness waits
  // (bounded) until no deliverable row is left, so the next statement reads
  // what the listeners wrote.
  const settle = outboxDrain?.settle
    ? `\n    { const __until = Date.now() + 15000; for (;;) { let __n = 0; for (const __pg of [pglite${extraDbs.map((x) => `, ${x.pg}`).join("")}]) __n += (await __pg.query(${J(`SELECT count(*)::int AS n FROM ${outboxDrain.table} WHERE ${outboxDrain.predicate}`)})).rows[0].n; if (__n === 0 || Date.now() > __until) break; await new Promise((r) => setTimeout(r, 20)); } }`
    : "";
  // A deployable that keeps state in several databases gets one PGlite each,
  // migrated with the chains that go in it, and registers each connection
  // (platform/databases.ts) as its boot does; `bootApp` takes the rest.
  const extraOpen = extraDbs
    .map((x) => `\n  const ${x.db} = drizzle(${x.pg}, { schema });\n  ${applyMigrationsStmt(deplDir, x.pg, x.name)}\n  ${schemaAgreementStmt("schema", x.pg)}`)
    .join("");
  // Opened beside the first one, outside the \`try\`, so its \`finally\` closes them.
  const extraPglites = extraDbs.map((x) => `\n  const ${x.pg} = new PGlite();`).join("");
  const registerImport =
    dbNames.length > 1 && !channelBoot
      ? `import { registerDatabase } from ${J(join(deplDir, "platform/databases.ts"))};`
      : "";
  const registerRun =
    dbNames.length > 1 && !channelBoot
      ? [`registerDatabase(${J(dbNames[0])}, db);`, ...extraDbs.map((x) => `registerDatabase(${J(x.name)}, ${x.db});`)].join("\n  ")
      : "";
  const extraClose = extraDbs.map((x) => `\n    await ${x.pg}.close?.();`).join("");
  return `
${recorderPreamble()}
${MIGRATOR_IMPORT}
${SCHEMA_AGREEMENT_IMPORT}
import { servedDocumentGaps } from ${J(join(REPO, "src/conformance/served-document.ts"))};
import { loadApiTests } from ${J(join(REPO, "web/src/testing/run-api-tests.ts"))};
import { createHarness, runTests } from ${J(join(REPO, "web/src/testing/harness.ts"))};
import { computeVerification } from ${J(join(REPO, "src/verify/verification.ts"))};
${appImport}
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
${authImport}
${caller.own ? `import { probeCodeFlow } from ${J(join(REPO, "test/support/oidc-code-flow.mjs"))};` : ""}
${seedImport}
${registerImport}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { build as esbuildBuild, transform as esbuildTransform } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const E2E_FILE = ${J(e2eFile)};
const RUNNER_BEARER = ${J(caller.bearer)};
const AUTHZ_LADDER = ${J(authzLadder ?? null)};
const UNAUTHORIZED_CREDS = ${J(caller.unauthorized)};
const OTHER_TENANT_CREDS = ${J(caller.otherTenant)};
const UNIT_FILES = ${J(unitFiles)};
const TRACE_FILE = ${J(traceFile)};
const SERVICE_SLUGS = ${J(serviceSlugs)};
const SHIM = ${J(SHIM)};

export async function run() {
  const pglite = new PGlite();${extraPglites}
  const out = [];${bootedDecl}
  // try/finally: a case that throws must still release its WASM Postgres.
  try {
  const db = drizzle(pglite, { schema });
  ${applyMigrationsStmt(deplDir, "pglite", dbNames[0])}
  ${schemaAgreementStmt()}${extraOpen}
  ${registerRun}
  ${seedRun}${appBoot}
  ${authRegister}${appCreate}
  // The migrated database must pass the app's own readiness check, which
  // compares it with the tables the app was built with.  Off the recorder, so it
  // adds no wire ordinals.
  { const __r = await app.fetch(new Request("http://localhost:3000/ready")); if (__r.status !== 200) throw new Error("/ready answered " + __r.status + ": " + (await __r.text())); }

  // Recorded at the ONE dispatch chokepoint — see wire-differential.mjs.
  const dispatch = __record(async (req) => {
    const r = await app.fetch(new Request(req.url, { method: req.method, headers: req.headers, body: req.body ?? undefined }));
    const headers = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    const body = await r.text();${settle}
    return { ok: true, response: { status: r.status, statusText: r.statusText, headers, body }, durationMs: 0 };
  });

  if (E2E_FILE) {
    const compile = async (ts) => (await esbuildTransform(ts, { loader: "ts", format: "cjs" })).code;
    const cases = await loadApiTests({ source: readFileSync(E2E_FILE, "utf8"), compile, dispatch, env: { ...${J(caller.env)}, TEST_RESET_TOKEN: process.env.TEST_RESET_TOKEN } });
    for (const r of await runTests(cases)) out.push({ tier: "api", ...r });
    // RS-9 — appended AFTER the tier so the probes never shift the ordinals the
    // golden aligns on, and so a failing tier is diagnosed on its own requests.
    await __frameworkProbes(dispatch, { auth: ${J(caller.signsIn)}, files: ${J(fileProbes)}, filesBase: "/api" });
    // The asserting probes (the two-writer probe) settle like the tier's own tests.
    for (const r of __probeResults) out.push(r);
    // M-T9.28 / M-T9.11 — the authorization ladder, on the cases that declare
    // one.  RECORDED through the same dispatch, so its 401/403/2xx enter the wire
    // golden; runs last, after the framework probes, so it only appends trailing
    // ordinals rather than shifting the ones the golden already aligns on.
    ${authzLadderTail("out")}
    // The OIDC authorization-code handshake against the fake issuer — straight
    // into app.fetch, off the recorder, so it adds no wire ordinals.
    ${caller.own ? `for (const r of await probeCodeFlow({ request: (p, init) => app.fetch(new Request("http://localhost:3000" + p, init)), oidc: ${J({ issuer: oidc?.issuer, principals: oidc?.principals, token: oidc?.token, idToken: oidc?.idToken })}, sessionDepth: true })) out.push(r);` : ""}
  }

  // The document the app serves, held against the reference its model renders.
  {
    const __served = await (await app.fetch(new Request("http://localhost:3000/openapi.json", { headers: { authorization: "Bearer " + process.env.SCRAPE_TOKEN } }))).json();
    const __reference = JSON.parse(readFileSync(${J(join(deplDir, "..", "contracts", `${basename(deplDir)}.openapi.json`))}, "utf8"));
    const __gaps = servedDocumentGaps(__served, __reference);
    out.push({ tier: "probe", name: "the served document answers what the reference declares", status: __gaps.length === 0 ? "pass" : "fail", ...(__gaps.length === 0 ? {} : { error: __gaps.join("\\n") }) });
  }
  const req = createRequire(import.meta.url);
  for (const uf of UNIT_FILES) {
    // The project's vitest config loads the decimal setup before every suite.
    const contents = ${J(unitSetup)} + "import " + JSON.stringify(uf) + ";";
    const built = await esbuildBuild({ stdin: { contents, resolveDir: ${J(deplDir)}, loader: "ts" }, bundle: true, format: "cjs", platform: "node", packages: "external", alias: { vitest: SHIM }, write: false, logLevel: "silent" });
    const harness = createHarness();
    globalThis.__loomUnit = harness;
    const mod = { exports: {} };
    new Function("module", "exports", "require", built.outputFiles[0].text)(mod, mod.exports, req);
    // Keep __loomUnit set THROUGH runTests — the shim reads expect at
    // body-run time, not registration time.
    for (const r of await runTests(harness.tests)) out.push({ tier: "unit", ...r });
    delete globalThis.__loomUnit;
  }
  // And it must FAIL once the database is missing what the app expects: a
  // required column the app does not write, added after everything else ran.
  ${channelBoot ? "" : `for (const __t of Object.values(schema)) {
    if (!__drizzleIs(__t, __PgTable)) continue;
    const __c = __getTableConfig(__t);
    const __qual = (__c.schema ? '"' + __c.schema + '".' : "") + '"' + __c.name + '"';
    try { await pglite.exec("ALTER TABLE " + __qual + " ADD COLUMN __unwritten int NOT NULL DEFAULT 0; ALTER TABLE " + __qual + " ALTER COLUMN __unwritten DROP DEFAULT;"); }
    catch { continue; } // a typing-only table has no relation to alter
    const __r = await createApp(db).fetch(new Request("http://localhost:3000/ready"));
    if (__r.status !== 503) throw new Error("/ready answered " + __r.status + " over a database with a column the app cannot write on " + __qual);
    break;
  }`}
  } finally {${appStop}
    __releaseDispatch();
    await pglite.close?.();${extraClose}
  }

  // Definition-of-Done rollup: join these outcomes onto the generated
  // requirements graph (docs/traceability.json) via the same
  // computeVerification the playground Tests tab uses.  Null when the
  // source declares no requirements/testCases.
  let verification = null;
  try {
    const trace = JSON.parse(readFileSync(TRACE_FILE, "utf8"));
    // Harness probes are not DSL test cases — they have no requirement to join
    // onto, so they stay out of the Definition-of-Done rollup entirely rather
    // than arriving as unmatched (or, worse, skip-status) outcomes.
    const outcomes = out
      .filter((r) => r.tier !== "authz" && r.tier !== "probe")
      .map((r) => ({ name: r.name, suite: r.suite, status: r.status }));
    // An api-e2e title carries an " against <serviceSlug>" suffix
    // (e2e-render.ts replays one e2e block per compatible backend), so the
    // join needs the slug set to undo it — without it every "verifies" on a
    // "test e2e" block stayed UNVERIFIED while its test passed.
    // (No backticks in this comment: it lives inside a template literal.)
    verification = computeVerification(
      trace.index,
      trace.requirements.map((r) => r.id),
      outcomes,
      { serviceSlugs: SERVICE_SLUGS },
    );
  } catch {
    /* no traceability emitted — verification stays null */
  }

  return { results: out, verification, wire: __wire };
}
`;
}

/** Import + run one case's bundle in a fresh child process (case-worker.mjs)
 *  and resolve with its `run()` result.  The process exits after the case, so
 *  the case's module graph and PGlite heap are released before the next case
 *  starts — in-process, every bundle stayed in the ESM cache for the whole run
 *  and the leg was OOM-killed partway through the corpus.  A `run()` throw
 *  re-throws here with the same message; a worker that dies without answering
 *  is a case error naming its exit code/signal. */
function runInWorker(bundle, env = {}) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [bundle], { cwd: HERE, stdio: "inherit", serialization: "advanced", env: { ...process.env, ...env } });
    let reply = null;
    child.once("message", (m) => {
      reply = m;
      lastCaseMaxRssMb = m?.maxRssMb ?? null;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (reply && reply.maxRssMb > CASE_RSS_LIMIT_MB) {
        reject(new Error(`case peaked at ${reply.maxRssMb} MB RSS, over the ${CASE_RSS_LIMIT_MB} MB per-case ceiling (LOOM_BH_CASE_RSS_LIMIT_MB)`));
      } else if (reply?.ok) resolve(reply.out);
      else if (reply) reject(new Error(reply.message));
      else reject(new Error(`case worker exited without a result (code ${code}, signal ${signal})`));
    });
  });
}

/** After each case: print its memory under `LOOM_BH_MEMLOG=1`, and fail the leg
 *  by name once the runner's own RSS passes RUNNER_RSS_LIMIT_MB.  Every case's
 *  bundle and database live and die in its worker, so growth HERE means
 *  something a case produced is being kept in this process again. */
function assertRunnerBounded(caseName, ms) {
  const rss = Math.round(process.memoryUsage().rss / 1048576);
  if (process.env.LOOM_BH_MEMLOG) {
    process.stdout.write(`  [mem] ${caseName} ms=${ms} caseMaxRss=${lastCaseMaxRssMb ?? "-"} runnerRss=${rss}\n`);
  }
  lastCaseMaxRssMb = null;
  if (rss <= RUNNER_RSS_LIMIT_MB) return;
  process.stdout.write(
    `\n✗ the runner's RSS is ${rss} MB after ${caseName}, over the ${RUNNER_RSS_LIMIT_MB} MB ceiling ` +
      "(LOOM_BH_RUNNER_RSS_LIMIT_MB): memory is accumulating across cases in run.mjs itself; " +
      "a case's bundle and database must not outlive its worker process (case-worker.mjs)\n",
  );
  process.exit(1);
}

/** What the current case's normal run answered; the fast run is compared with it. */
let normal = null;
let fastFailed = 0;
// 1 once an app's own modules, unbundled, did not load (unbundled-load.mjs).
let loadFailed = 0;

/** Load the typed feature corpus (`test/fixtures/corpus/manifest.ts`) via a
 *  one-shot esbuild bundle — the SAME single source of truth the generation and
 *  compile tiers iterate, so the behavioural tier needs no hand-maintained
 *  per-backend allowlist. */
async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-bh-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  // The fake services the case's model needs (test/support/fakes/).  They
  // listen in THIS process; the case's worker reaches them through the env
  // its generated resource clients read at module load.
  let fakes = null;
  try {
    const srcPath = join(workDir, "system.ddd");
    writeCaseSource(srcPath, c.source, c.locales);
    copyHatches(c.hatches, genDir);
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", srcPath, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", srcPath, "-o", genDir], { stdio: "pipe" });
    fakes = await startSidecars(srcPath, c.source, { genDir, caseName: c.name });
    const deplDir = findNodeDeployable(genDir);
    // `run-ambient-caller.mjs` sets it.
    if (process.env.LOOM_OTHER_AMBIENT_CALLER === "1" && !replaceAmbientCaller(deplDir))
      process.stdout.write("  ambient caller: not replaced, nobody signs in\n");
    const e2eDir = join(genDir, "e2e");
    // Tiers are DERIVED from the emitted file map, not declared: a system that
    // emits an e2e suite runs the api tier; one that emits unit tests runs the
    // unit tier. No api/unit flags to drift out of sync.
    const e2eFile = existsSync(e2eDir)
      ? walk(e2eDir, (p) => p.endsWith(".e2e.test.ts"))[0] ?? null
      : null;
    const unitFiles = walk(deplDir, (p) => p.endsWith(".test.ts") && !p.includes("/e2e/"));

    const traceFile = join(genDir, "docs", "traceability.json");
    // The ` against <serviceSlug>` suffix set for the verification join (see
    // the `computeVerification` call in entrySource).  Every emitted project
    // dir is named `serviceSlug(<deployable|storage>.name)`, so the tree's
    // top-level dirs ARE that set — derived from the file map for the same
    // reason the tiers above are, rather than re-parsing the `.ddd`.  A
    // storage slug riding along is harmless: the join only ever strips a
    // suffix that leaves a declared api-e2e name behind, and refuses any
    // title that would resolve to two of them.
    const serviceSlugs = readdirSync(genDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !ARTIFACT_DIRS.has(e.name))
      .map((e) => e.name);
    const caller = await signIns(srcPath, c.source, oidc);
    // Does this deployable mount the /files pair (M-T6.39)?  Drives the
    // file probes — see __frameworkProbes.  Same shared source predicate
    // the four cross-backend legs use, so the ORACLE and the legs comparing
    // against its golden cannot disagree about whether the probe fired.
    const fileProbes = fileProbesOf(c);
    // `host/seed.ts` exists iff the system declares `seed` datasets — same
    // derived-from-the-file-map rule as the tiers above, so a system without
    // seeds boots byte-identically to before.
    const seedPath = join(deplDir, "host", "seed.ts");
    const seedFile = existsSync(seedPath) ? seedPath : null;
    // Channel-bound deployables boot through the generated `bootApp` (see
    // entrySource): the transports exist only there.
    const channelsPath = join(deplDir, "host", "channels.ts");
    const bootPath = join(deplDir, "host/boot.ts");
    const relayBoot = existsSync(bootPath) && /\bstartOutboxRelay\((?:db|\(name\) => databaseHandle\(name as never\)), \(work\)/.test(readFileSync(bootPath, "utf8"));
    const channelBoot =
      (existsSync(channelsPath) &&
        /export function createChannelTransports\b/.test(readFileSync(channelsPath, "utf8")) &&
        existsSync(bootPath)) ||
      relayBoot;
    // A model whose tests move time runs its timers: they start in `bootApp`.
    const clockBoot = existsSync(join(deplDir, "platform", "test-clock.ts")) && existsSync(bootPath);
    // The operating-tenant switch gate reads the registry and writes the access
    // record through what `bootApp` binds (`registerOrgRegistry`,
    // `registerAccessRecorder`); booted through `createApp` alone it admits no
    // foreign tenant.  Such a deployable boots like its entrypoint too.
    const registryBoot =
      existsSync(bootPath) && /\bregisterOrgRegistry\(/.test(readFileSync(bootPath, "utf8"));
    // The outbox a channel-bound deployable's relay drains: its table as the
    // generated schema names it, its pending rows as every backend selects them.
    // `host/schema.ts` is the barrel over the contexts' and the platform's
    // schema modules, so the table is read from what it re-exports.
    const schemaSrc = channelBoot ? schemaSourceOf(join(deplDir, "host", "schema.ts")) : "";
    // The outbox sits in public (`pgTable("…")`) or in the deployable's own
    // schema (`<x>Schema.table("…")` over `pgSchema("<schema>")`); the drain
    // queries name it quoted and qualified as the generated SQL does.
    const outboxTable = outboxTableRef(schemaSrc);
    // A model whose tests write `settle` waits for its listeners itself, so the
    // harness's wait after each request would hide a broken one.
    const appPath = join(deplDir, "host", "app.ts");
    const settlesItself = existsSync(appPath) && readFileSync(appPath, "utf8").includes("/__test/settle");
    const outboxDrain = outboxTable ? { table: outboxTable, predicate: OUTBOX_PENDING_PREDICATE, settle: relayBoot && !settlesItself } : null;
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, "bundle.mjs");
    writeFileSync(entry, entrySource({
      deplDir, e2eFile, unitFiles, traceFile, serviceSlugs, caller,
      authzLadder: AUTHZ_LADDERS[c.name] ?? null,
      seedFile, fileProbes, channelBoot: channelBoot || registryBoot || clockBoot, outboxDrain,
      inProcessInfra: clockBoot,
    }));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    // A gated broker counts the backend's boot from here (the worker boots it).
    fakes.backendStarting();
    const out = await runInWorker(bundle, fakes.env);
    normal = {
      results: out.results,
      waits: !!outboxDrain?.settle,
      loadError: hostsSeveralContexts(deplDir)
        ? await unbundledLoadError(deplDir, join(workDir, "unbundled"))
        : undefined,
    };
    return { ...out, effects: await fakes.effects() };
  } finally {
    await fakes?.stop();
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The outbox table a generated drizzle schema declares, quoted as SQL names
 *  it: `"__outbox"` in public, `"<schema>"."__outbox"` in a declared schema. */
function outboxTableRef(schemaSrc) {
  const inPublic = /pgTable\("([^"]*outbox[^"]*)"/.exec(schemaSrc);
  if (inPublic) return `"${inPublic[1]}"`;
  const inSchema = /\b(\w+)\.table\("([^"]*outbox[^"]*)"/.exec(schemaSrc);
  if (!inSchema) return undefined;
  const decl = new RegExp(`const ${inSchema[1]} = pgSchema\\("([^"]+)"\\)`).exec(schemaSrc);
  return decl ? `"${decl[1]}"."${inSchema[2]}"` : undefined;
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));

// Feature cases — DERIVED from the typed corpus manifest: every feature that
// declares the `node` backend AND carries a behavioural block. One source of
// truth (manifest.ts + the `.ddd`), swapped to `node` in-process. No allowlist.
const features = await featureCases("node", "node", WORK, "node");

// Shared tokenized systems (systems/*.ddd) — run on every backend.  ALL of them
// run here, `sales` included: node is the ORACLE the wire goldens are captured
// from (M-T9.11), so it must exercise every shared case the other four backends
// are gated against — an oracle with a blind spot is the coverage hole this
// gate exists to close.  (The richer UI-carrying `sales-system` example below
// still runs too; it drives the requirements-verification rollup.  The overlap
// costs one extra in-process PGlite case.)
const shared = sharedSystemCases("node");

// Example cases — the small curated set of broad, multi-aggregate systems that
// aren't single-feature corpus fixtures; the one thing left in corpus.json. Its
// UI-only entries are run-ui.mjs's job and are filtered out here.
const exampleCases = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8")).cases
  .filter((c) => !String(c.ddd).startsWith("corpus:") && (c.api || c.unit))
  .map((c) => ({ name: c.name, source: readFileSync(join(REPO, c.ddd), "utf8"), locales: localesBeside(join(REPO, c.ddd)) }));

// CI runs this leg as `LOOM_BH_SHARD=i/N` slices (shard.mjs); unset, one slice
// holds every case.  Every shard re-proves the split covers the whole list
// exactly once before running its own slice, so a split that drops or repeats
// a case fails the leg on every shard rather than passing with a hole.
const SHARD = parseShard(process.env.LOOM_BH_SHARD);
const allCases = [...features, ...shared, ...exampleCases];
const unknownFast = [...FAST_CASES].filter((n) => !allCases.some((c) => c.name === n));
if (unknownFast.length) {
  process.stdout.write(`\n✗ fast-run.mjs names no such case: ${unknownFast.join(", ")}\n`);
  process.exit(1);
}
const slices = partition(allCases, SHARD.count);
const splitProblems = coverageProblems(allCases, slices);
if (splitProblems.length) {
  process.stdout.write(`\n✗ the shard split is unsound:\n${splitProblems.map((p) => `    - ${p}`).join("\n")}\n`);
  process.exit(1);
}
const corpus = slices[SHARD.index].filter((c) => only.length === 0 || only.includes(c.name));
if (SHARD.count > 1) {
  process.stdout.write(
    `shard ${SHARD.index}/${SHARD.count}: ${corpus.length} of ${allCases.length} case(s), ` +
      `plus its share of the run-level checks\n`,
  );
}
// `--list` prints this slice's case names and stops (the split's local check).
if (process.argv.includes("--list")) {
  process.stdout.write(`${corpus.map((c) => c.name).join("\n")}\n`);
  process.exit(0);
}
const dealt = checkDealer(SHARD);
/** Whether this shard runs the run-level check `name`.  Asked once per check, at top
 *  level, on every shard: the shards share the checks by the order of asking. */
const runsCheck = (name) => dealt() && (only.length === 0 || only.includes(name));

// One issuer for the whole run.  Its address is in the environment before any
// generated `auth/oidc.ts` module is imported, which reads it as it loads.
oidc = await startMockIssuer();
Object.assign(process.env, PROBE_RETURN_ENV);

// Both tiers gate: `api` (emitted `test e2e`) and `unit` (emitted
// aggregate `test`). A boot/infra error, or a FAILING requirement in the
// Definition-of-Done rollup, fails the case.
let reqFailing = 0;
/** The Definition-of-Done rollup of one case: printed, and each FAILING
 *  requirement returned as a failure the case loop settles like a test's. */
function requirementFailures(out) {
  const v = out.verification;
  if (!v || v.summary.total === 0) return [];
  const s = v.summary;
  reqFailing += s.failing;
  process.stdout.write(
    `  ⟐ requirements: ${s.verified}/${s.total} verified` +
      `${s.failing ? `, ${s.failing} FAILING` : ""}` +
      `${s.unverified ? `, ${s.unverified} unverified` : ""}` +
      `${s.untested ? `, ${s.untested} untested` : ""}\n`,
  );
  const failing = [];
  for (const [id, r] of Object.entries(v.requirements)) {
    if (r.verdict !== "FAILING") continue;
    process.stdout.write(`      ✗ ${id} FAILING (${r.failingTestCaseIds.join(", ")})\n`);
    failing.push(`requirement ${id} FAILING`);
  }
  return failing;
}
// Cross-backend runtime wire differential (M-T9.11): every request this tier
// makes is recorded at the dispatch chokepoint and compared to the committed
// canonical golden.  node is the ORACLE the goldens are captured from, so here
// the gate doubles as "the golden still describes the reference backend".
const allNames = allCases.map((c) => c.name);
const wire = makeWireGate("node", WORK, {
  owns: (name) => shardOf(name, allNames, SHARD.count) === SHARD.index,
  sharded: SHARD.count > 1,
});
const loop = makeCaseLoop("node", wire);
for (const c of corpus) {
  // A unit-only case (a `test` block, no `test e2e`) stays OUT of the wire
  // differential: the oracle's auto probes still exercise it, but recording
  // them would demand a node-only golden no other leg compares — every other
  // runner skips unit-only cases entirely (their `declaresE2e` arm), and the
  // static coverage gates require goldens only of e2e-declaring cases.  One
  // rule, all seven legs.
  const t0 = Date.now();
  normal = null;
  await loop.run(c, runCase, { header: "node", compareWire: declaresE2e(c.source), extra: requirementFailures });
  assertRunnerBounded(c.name, Date.now() - t0);
  if (normal?.loadError) {
    process.stdout.write(`  ✗ [load] \`npm run dev\` would not start: ${normal.loadError}\n`);
    loadFailed = 1;
  }
  // The same model through `ddd test`'s in-process run gets the same verdicts.
  if (normal && comparesFast(c.name)) {
    const fast = await compareFastRun(c, normal);
    for (const p of fast.problems) process.stdout.write(`  ✗ [fast] ${p}\n`);
    for (const w of fast.waited) process.stdout.write(`  ○ [fast] needs a \`settle\`, which this leg's own wait hides: ${w}\n`);
    for (const r of fast.skips) process.stdout.write(`  ○ [fast] ${r.name}: ${r.reason}\n`);
    if (fast.problems.length === 0) process.stdout.write(`  ⟐ fast run: same verdicts${fast.waited.length > 0 ? " otherwise" : ""} (${fast.ms} ms)\n`);
    else fastFailed = 1;
  }
}


// The delivery relay's runtime checks (delivery-relay.mjs): ordering, unique
// delivery and rollback on the generated relay, which no `test e2e` block can
// drive (it needs a stopped relay, a redelivery and a poison event).
let deliveryFailed = 0;
// `ddd test` agrees with the normal run on tests that FAIL (fast-run.mjs).
if (runsCheck("fast-run")) {
  process.stdout.write("\n▶ fast-run\n");
  const checks = await runFastRunChecks(runCase);
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.some((c) => !c.ok)) fastFailed = 1;
}
await closeFastHost();
// A single-row save and its outbox record commit together (save-outbox-atomic.mjs).
if (runsCheck("save-outbox-atomic")) {
  process.stdout.write("\n▶ save-outbox-atomic\n");
  const checks = await runSaveOutboxChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A consumed fold that fails, fails its delivery (consumed-fold.mjs).
if (runsCheck("consumed-fold")) {
  process.stdout.write("\n▶ consumed-fold\n");
  const checks = await runConsumedFoldChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A listener is never handed another context's event of its name (namesake-events.mjs).
if (runsCheck("namesake-events")) {
  process.stdout.write("\n▶ namesake-events\n");
  const checks = await runNamesakeEventChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// `destroy` removes an event-sourced row's stream (eventlog-destroy.mjs).
if (runsCheck("eventlog-destroy")) {
  process.stdout.write("\n▶ eventlog-destroy\n");
  const checks = await runEventlogDestroyChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// What a second start of a workflow instance answers (workflow-start-answer.mjs).
if (runsCheck("workflow-start-answer")) {
  process.stdout.write("\n▶ workflow-start-answer\n");
  const checks = await runWorkflowStartAnswerChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A `cron:` tick is claimed once per scheduled time, with its delivery rows (cron-tick.mjs).
if (runsCheck("cron-tick")) {
  process.stdout.write("\n▶ cron-tick\n");
  const checks = await runCronTickChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A timer's listener runs as the system principal (timer-principal.mjs).
if (runsCheck("timer-principal")) {
  process.stdout.write("\n▶ timer-principal\n");
  const checks = await runTimerPrincipalChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

if (runsCheck("delivery-relay")) {
  process.stdout.write("\n▶ delivery-relay\n");
  const checks = await runDeliveryChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A reaction's call on an outside system that never answers is given up (hanging-calls.mjs).
if (runsCheck("hanging-calls")) {
  process.stdout.write("\n▶ hanging-calls\n");
  if (!reportChecks(await runHangingCallChecks())) deliveryFailed = 1;
}

// A publish ahead of the broker connection waits for it (redis-publish-ready.mjs).
if (runsCheck("redis-publish-ready")) {
  process.stdout.write("\n▶ redis-publish-ready\n");
  const checks = await runRedisPublishReadyChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// What a reactor raises reaches its channel (reactor-emits.mjs).
if (runsCheck("reactor-emits")) {
  process.stdout.write("\n▶ reactor-emits\n");
  const checks = await runReactorEmitChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// One event on a durable and an ephemeral channel (mixed-durability.mjs): which
// channel receives it, which no `test e2e` block can see without a broker.
if (runsCheck("mixed-durability")) {
  process.stdout.write("\n▶ mixed-durability\n");
  const checks = await runMixedDurabilityChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// What a consumer takes from an envelope about its sender (envelope-sender.mjs).
if (runsCheck("envelope-sender")) {
  process.stdout.write("\n▶ envelope-sender\n");
  const checks = await runEnvelopeSenderChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A parked erasure retried after an operator reopens its tenant.
if (runsCheck("erase-closed-tenant-retry")) {
  process.stdout.write("\n▶ erase-closed-tenant-retry\n");
  const checks = await runEraseClosedTenantChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// Which parked deliveries a closed tenant is handed (park-stamp.mjs).
if (runsCheck("park-stamp")) {
  process.stdout.write("\n▶ park-stamp\n");
  const checks = await runParkStampChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The built-in DeadLetter aggregate's runtime checks (dead-letters.mjs): a
// park needs the relay between two requests, which outlasts a
// `test e2e` block's per-request settle.
if (runsCheck("dead-letters")) {
  process.stdout.write("\n▶ dead-letters\n");
  const checks = await runDeadLetterChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The handler-history checks (handler-history.mjs): the order of a handler's
// saves and history rows, which is not on the wire.
if (runsCheck("handler-history")) {
  process.stdout.write("\n▶ handler-history\n");
  const checks = await runHandlerHistoryChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The history actors' runtime checks (history-actors.mjs): the pseudonym arm
// needs the tenant-switch headers, which no `test e2e` block can send.
if (runsCheck("history-actors")) {
  process.stdout.write("\n▶ history-actors\n");
  const checks = await runHistoryActorChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The membership entry's listeners under default-deny (membership-default-deny.mjs):
// a signed-in caller of the emulated issuer per step, which no corpus `as` gives.
if (runsCheck("membership-default-deny")) {
  process.stdout.write("\n▶ membership-default-deny\n");
  const checks = await runMembershipDefaultDenyChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The member-seating test hook (test-member-hook.mjs): an app started as it
// ships has no such route, which a suite that needs the hook cannot show.
if (runsCheck("test-member-hook")) {
  process.stdout.write("\n▶ test-member-hook\n");
  const checks = await runTestMemberHookChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The closed-tenant checks (closed-tenant.mjs): the switch header, the live stream and
// the log line, counter and outbox row of a dropped delivery, which no
// `test e2e` block can reach.
if (runsCheck("closed-org")) {
  process.stdout.write("\n▶ closed-org\n");
  const checks = await runClosedOrgChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// Who a `requires true` route takes its caller for (public-routes.mjs): every kind
// of caller and credential, where a `test e2e` block has one principal.
if (runsCheck("public-routes")) {
  process.stdout.write("\n▶ public-routes\n");
  const checks = await runPublicRoutesChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// Which route's rule a request is held to (route-match.mjs), with no token and
// with one, which a `test e2e` block's one signed-in principal cannot tell.
if (runsCheck("route-match")) {
  process.stdout.write("\n▶ route-match\n");
  const checks = await runRouteMatchChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// What a request may not carry (unknown-input.mjs): a typed client cannot send it.
if (runsCheck("unknown-input")) {
  process.stdout.write("\n▶ unknown-input\n");
  const checks = await runUnknownInputChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The history-store checks (history-store.mjs): the stored rows, and a frame
// handed in, are not on the wire.
if (runsCheck("history-store")) {
  process.stdout.write("\n▶ history-store\n");
  const checks = await runHistoryStoreChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The rename of a field of the caller's copy, on stored rows
// (caller-copy-rename.mjs).
if (runsCheck("caller-copy-rename")) {
  process.stdout.write("\n▶ caller-copy-rename\n");
  const checks = await runCallerCopyRenameChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// Who may read a row's history (history-read-gate.mjs): `policy { read AuditEntry … }`.
if (runsCheck("history-read-gate")) {
  process.stdout.write("\n▶ history-read-gate\n");
  const checks = await runHistoryReadGateChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The nested-sensitive checks (nested-sensitive.mjs): what a read and a
// browser push show of a tagged value inside a value object or a part.
if (runsCheck("nested-sensitive")) {
  process.stdout.write("\n▶ nested-sensitive\n");
  const checks = await runNestedSensitiveChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The checks of the workflow instances' and the outbox's stores
// (workflow-stores.mjs): rendered modules no generated app emits.
if (runsCheck("workflow-stores")) {
  process.stdout.write("\n▶ workflow-stores\n");
  const checks = await runWorkflowStoreChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The workflow-reaction checks (workflow-reactions.mjs): a crash is a request
// that never returns and a redelivery of the event, which no `test e2e` block
// can drive.
if (runsCheck("workflow-reactions")) {
  process.stdout.write("\n▶ workflow-reactions\n");
  const checks = await runWorkflowReactionChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The named-start checks (named-starts.mjs): a `test e2e` block calls a
// workflow by its name alone, so no corpus block reaches a named create.
if (runsCheck("named-starts")) {
  process.stdout.write("\n▶ named-starts\n");
  const checks = await runNamedStartChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The api-call-step checks (api-call-steps.mjs): two deployables in one
// process, and a crash between a call and the commit after it, which no
// `test e2e` block can drive.
if (runsCheck("api-call-steps")) {
  process.stdout.write("\n▶ api-call-steps\n");
  const checks = await runApiCallStepChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The cross-database send checks (cross-database-sends.mjs): a request
// retried with its key, against two databases, which a \`test e2e\` block
// cannot send.
if (runsCheck("cross-database-sends")) {
  process.stdout.write("\n▶ cross-database-sends\n");
  const checks = await runCrossDatabaseSendChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// Whose an effect key is (effect-key-owners.mjs): one `Idempotency-Key` from two
// callers and at two workflows, which a `test e2e` block cannot send.
if (runsCheck("effect-key-owners")) {
  process.stdout.write("\n▶ effect-key-owners\n");
  const checks = await runEffectKeyOwnerChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The two-tenancy checks (two-tenancies.mjs): three apps in one process, and a
// token of one tenancy at the other's app, which no `test e2e` block can send.
if (runsCheck("two-tenancies")) {
  process.stdout.write("\n▶ two-tenancies\n");
  const checks = await runTwoTenancyChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The listener-only checks (listener-only.mjs): two apps in one process, one of
// which takes no request, so no `test e2e` block can reach what it wrote.
if (runsCheck("listener-only")) {
  process.stdout.write("\n▶ listener-only\n");
  const checks = await runListenerOnlyChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The masked-result checks (mask-results.mjs): the same route asked by a
// caller the mask admits and one it refuses.
if (runsCheck("mask-results")) {
  process.stdout.write("\n▶ mask-results\n");
  const checks = await runMaskResultChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The masked-reader checks (masked-readers.mjs): an event stream and a read
// port, asked by a caller the mask admits and one it refuses.
if (runsCheck("masked-readers")) {
  process.stdout.write("\n▶ masked-readers\n");
  const checks = await runMaskedReaderChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The request-dedupe checks (request-dedupe.mjs): a request repeated with its
// key, which a `test e2e` block cannot send.
if (runsCheck("request-dedupe")) {
  process.stdout.write("\n▶ request-dedupe\n");
  const checks = await runRequestDedupeChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The part-order checks (part-order.mjs): a part list reads back in the order
// its parts were added, a few hundred times over and with its rows moved about,
// which one `test e2e` block cannot do.
if (runsCheck("part-order")) {
  process.stdout.write("\n▶ part-order\n");
  if (!reportChecks(await runPartOrderChecks())) deliveryFailed = 1;
}

// The file-access checks (file-access.mjs): who is answered an uploaded file,
// which a `test e2e` block cannot upload.
if (runsCheck("file-access")) {
  process.stdout.write("\n▶ file-access\n");
  const checks = await runFileAccessChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The file-link checks (file-link.mjs): a stored file's address opens it with the
// sign-in alone, however the deployable's request names its tenant.
if (runsCheck("file-link")) {
  process.stdout.write("\n▶ file-link\n");
  const checks = await runFileLinkChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The browser-backplane checks (browser-backplane.mjs): two replicas over one
// broker, a browser on each, which a single-app \`test e2e\` block cannot boot.
if (runsCheck("browser-backplane")) {
  process.stdout.write("\n▶ browser-backplane\n");
  const checks = await runBrowserBackplaneChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A failing listener of a broker event parks as a dead letter and applies on
// retry (broker-dead-letter.mjs).
if (runsCheck("broker-dead-letter")) {
  process.stdout.write("\n▶ broker-dead-letter\n");
  const checks = await runBrokerDeadLetterChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The same where another service hosts the event and the listener's declares no channel
// (foreign-dead-letter.mjs).
if (runsCheck("foreign-dead-letter")) {
  process.stdout.write("\n▶ foreign-dead-letter\n");
  const checks = await runForeignDeadLetterChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// Folds of one row that run at once are each kept (fold-concurrency.mjs): the
// case calls the folds together, which a `test e2e` block cannot.
if (runsCheck("fold-concurrency")) {
  process.stdout.write("\n▶ fold-concurrency\n");
  const checks = await runFoldConcurrencyChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A seed row the database makes its gate refuse stops the start (seed-refused.mjs),
// which no case that boots can say.
if (runsCheck("seed-refused")) {
  process.stdout.write("\n▶ seed-refused\n");
  const checks = await runSeedRefusedChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A row whose delete was answered stays deleted (save-after-delete.mjs): the case
// saves a row it loaded before the delete, which a `test e2e` block cannot.
if (runsCheck("save-after-delete")) {
  process.stdout.write("\n▶ save-after-delete\n");
  const checks = await runSaveAfterDeleteChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// A read gate holds on the event stream too (realtime-gate.mjs).
if (runsCheck("realtime-gate")) {
  process.stdout.write("\n▶ realtime-gate\n");
  const checks = await runRealtimeGateChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The realtime-tenant checks (realtime-tenant.mjs): the stream room is keyed on the
// tenant the request operates in, which a single-app \`test e2e\` block cannot read.
if (only.length === 0 || only.includes("realtime-org")) {
  process.stdout.write("\n▶ realtime-org\n");
  const checks = await runRealtimeOrgChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

// The tenant-gate checks (tenant-gate.mjs): every route, the file and stream
// routes included, refuses a caller who only names a tenant.
if (only.length === 0 || only.includes("tenant-gate")) {
  process.stdout.write("\n▶ tenant-gate\n");
  const checks = await runTenantGateChecks();
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${JSON.stringify(c.detail)}\n`);
  }
  if (checks.length === 0 || checks.some((c) => !c.ok)) deliveryFailed = 1;
}

const wireBad = await wire.finish();

process.exit(
  loop.finish(wireBad, reqFailing ? `, ${reqFailing} requirement(s) FAILING` : "") || deliveryFailed || fastFailed || loadFailed,
);

/** A schema module's source with the modules it re-exports (`export * from`)
 *  inlined, so a table declared behind the barrel is visible. */
function schemaSourceOf(file, seen = new Set()) {
  // Context schema modules re-export one another, so each is read once.
  if (seen.has(file)) return "";
  seen.add(file);
  const src = readFileSync(file, "utf8");
  const reexported = [...src.matchAll(/^export \* from "([^"]+)";/gm)].map((m) => {
    const target = resolve(dirname(file), `${m[1]}.ts`);
    return existsSync(target) ? schemaSourceOf(target, seen) : "";
  });
  return [src, ...reexported].join("\n");
}
