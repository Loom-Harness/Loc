// RST-2 — headless behavioral tier for the .NET (ASP.NET + EF Core) backend.
//
// The node tier (run.mjs) boots Hono in-process on PGlite and dispatches via
// `app.fetch`. No other backend has an in-process Postgres, so this tier boots
// the GENERATED .NET backend as a real process against a real Postgres
// (ConnectionStrings__Default) and HTTP-dispatches the SAME emitted `test e2e`
// api suite at it — the emitted suite is written against the HTTP contract, so
// it is backend-agnostic (matched on pathname). Sibling of run-python.mjs; see
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/runtime-semantics-tier-followups.md (RST-2).
//
// This gates the *behavioral* runtime-semantics RS-rules (conformance-
// semantics.md) on a THIRD backend per-PR: camelCase keys both directions
// (RS-1), enum declared casing (RS-2), no leaked columns (RS-3), temporal
// round-trip (RS-4), bool create default (RS-6), value-object survival (RS-7),
// association round-trip (RS-8).
//
// Requires: the .NET SDK (`dotnet`) on PATH and a reachable Postgres via
// ConnectionStrings__Default. CI provides a `services: postgres` sidecar;
// locally, point ConnectionStrings__Default at any Postgres.
//
// Usage:  node run-dotnet.mjs [caseName...]
// Exit code is non-zero if any case errors or any test fails.

import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AUTHZ_LADDERS, declaresE2e, DEV_CLAIMS, featureCases, mountsFileRoutes, otherTenantCredentials, parseTrx, resetDatabase, awaitOutboxDrained, settlesOutbox, sharedSystemCases, unauthorizedCredentials } from "./cases.mjs";
import { writeCaseSource } from "./case-source.mjs";
import { stopServer, waitForPort, waitForPortFree } from "./proc.mjs";
import { startSidecars } from "../support/fakes/index.mjs";
import { makeCaseLoop } from "./case-loop.mjs";
import { makeWireGate, recorderPreamble } from "./wire-differential.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { httpRequest, PROBE_RETURN_ENV, probeCodeFlow } from "../support/oidc-code-flow.mjs";

/** In-process mock OIDC issuer, started when the corpus has an `auth {}` case. */
let oidc = null;

/** .NET `Host=…;Port=…;Database=…;Username=…;Password=…` → a `pg` URL. */
function dotnetPgUrl(cs) {
  const kv = Object.fromEntries(cs.split(";").filter(Boolean).map((p) => p.split("=")));
  return `postgresql://${kv.Username}:${kv.Password}@${kv.Host}:${kv.Port ?? 5432}/${kv.Database}`;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work-dotnet");

// The .NET connection string (its native env var). CI's `services: postgres`
// sidecar + the workflow set this; locally default to a plain localhost pg.
const CONNECTION_STRING =
  process.env.ConnectionStrings__Default ??
  "Host=127.0.0.1;Port=5432;Database=app;Username=postgres;Password=postgres";
const PORT = Number(process.env.LOOM_BH_DOTNET_PORT ?? "8124");
// LOOM_BH_DOTNET_BASE: dispatch against an ALREADY-running .NET backend instead
// of booting one (skips dotnet restore + dotnet run). The obs-style external
// hook — used to run the tier against a manually-booted server.
const EXTERNAL_BASE = process.env.LOOM_BH_DOTNET_BASE;
const BASE = EXTERNAL_BASE ?? `http://127.0.0.1:${PORT}`;

/** Recursively collect files under `dir` matching `pred`. */
function walk(dir, pred, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "bin" || e.name === "obj") continue;
      walk(p, pred, out);
    } else if (pred(p)) out.push(p);
  }
  return out;
}

/** The one `platform: dotnet` deployable dir: the solution folder (its
 *  `*.slnx`), whose `Host/` project boots the app. */
function findDotnetDeployable(genDir) {
  const slnx = walk(genDir, (p) => p.endsWith(".slnx"));
  const dirs = [...new Set(slnx.map((p) => dirname(p)))];
  if (dirs.length !== 1) {
    throw new Error(`expected exactly one dotnet deployable, found ${dirs.length}: ${dirs.join(", ")}`);
  }
  return dirs[0];
}

/** Poll GET /ready until it 200s (DB reachable + schema migrated), or give up
 *  after the deadline. Migrations apply before app.Run() in Program.cs, so a
 *  listening port already implies a migrated schema — this is belt-and-braces. */
async function waitForReady(base, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const r = await fetch(`${base}/ready`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) return; // fall through — the suite will surface any real failure
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** The e2e-run entry (bundled by esbuild): loads the emitted api suite and
 *  dispatches each request over real HTTP at the booted .NET server. */
function entrySource(e2eFile, bearerToken, hasAuth, authzLadder, unauthorizedCreds, otherTenantCreds, mountsFiles) {
  const J = JSON.stringify;
  const bearerEnv = bearerToken ? `, E2E_BEARER_TOKEN: ${J(bearerToken)}` : "";
  return `
${recorderPreamble()}
import { loadApiTests } from ${J(join(REPO, "web/src/testing/run-api-tests.ts"))};
import { runTests } from ${J(join(REPO, "web/src/testing/harness.ts"))};
import { transform as esbuildTransform } from "esbuild";
import { readFileSync } from "node:fs";

const E2E_FILE = ${J(e2eFile)};
const DEV_CLAIMS = ${J(DEV_CLAIMS)};
const BEARER_ENV = { E2E_DEV_CLAIMS: DEV_CLAIMS${bearerEnv} };
const AUTHZ_LADDER = ${J(authzLadder ?? null)};
const UNAUTHORIZED_CREDS = ${J(unauthorizedCreds ?? null)};
const OTHER_TENANT_CREDS = ${J(otherTenantCreds ?? null)};
const BASE = ${J(BASE)};

export async function run() {
  const compile = async (ts) => (await esbuildTransform(ts, { loader: "ts", format: "cjs" })).code;
  // The emitted suite calls absolute URLs (host/port irrelevant — matched on
  // pathname). Re-point every request at the booted .NET server.
  // Recorded at the ONE dispatch chokepoint — see wire-differential.mjs.
  const dispatch = __record(async (req) => {
    const u = new URL(req.url);
    const r = await fetch(BASE + u.pathname + u.search, {
      method: req.method,
      headers: req.headers,
      body: req.body ?? undefined,
    });
    const headers = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    const body = await r.text();
    await globalThis.__loomSettle?.();
    return { ok: true, response: { status: r.status, statusText: r.statusText, headers, body } };
  });
  const cases = await loadApiTests({ source: readFileSync(E2E_FILE, "utf8"), compile, dispatch, env: BEARER_ENV });
  const results = await runTests(cases);
  // RS-9 — appended AFTER the tier so the probes never shift the ordinals the
  // golden aligns on, and so a failing tier is diagnosed on its own requests.
  await __frameworkProbes(dispatch, { auth: ${J(!!hasAuth)}, files: ${J(!!mountsFiles)} });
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

async function runCase(c) {
  const genDir = mkdtempSync(join(tmpdir(), `loom-bhdn-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  let server;
  // The fake services the case's model needs (test/support/fakes/), up
  // before the boot so their env reaches it.
  let fakes = null;
  try {
    const srcPath = join(workDir, "system.ddd");
    writeCaseSource(srcPath, c.source, c.locales);
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", srcPath, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", srcPath, "-o", genDir], { stdio: "pipe" });
    fakes = await startSidecars(srcPath, c.source, { genDir, caseName: c.name });
    const deplDir = findDotnetDeployable(genDir);
    const e2eDir = join(genDir, "e2e");
    const e2eFile = existsSync(e2eDir) ? (walk(e2eDir, (p) => p.endsWith(".e2e.test.ts"))[0] ?? null) : null;
    // A UNIT-ONLY case (domain `test "…"`, no `test e2e`) emits no e2e suite —
    // that is the declared shape, not an error: run the DB-free unit tier and
    // skip the api/wire legs, the node oracle's derive-from-the-file-map
    // posture (M-T6.44's numeric-operands is the first such fixture).  A case
    // that DECLARES e2e and emits nothing is still an error.
    if (!e2eFile && declaresE2e(c.source)) throw new Error("no emitted e2e suite (the system declares no `test e2e … against <dotnet>`)");

    // OIDC (`auth {}` block) → point the backend at the in-process mock issuer
    // + forward its signed token.  NO_PROXY keeps the loopback JWKS fetch off
    // any ambient proxy.  Detect from source (the emitted verifier path is
    // backend-specific).
    const isOidc = /\n\s*auth\s*\{/.test(c.source);
    // Does this case's backend deployable enforce auth (either flavour —
    // dev stub or OIDC)?  A frontend's `auth: ui` rides its target's.
    // Drives the anonymous `/api/auth/me` probe — see __frameworkProbes.
    const hasAuth = /\n\s*auth:\s*required\b/.test(c.source);
    // Does this deployable mount the root /files pair (M-T6.39)?  Drives the
    // absent-file probe — see __frameworkProbes.
    const mountsFiles = mountsFileRoutes(c.source);
    const oidcEnv =
      isOidc && oidc
        ? { OIDC_ISSUER: oidc.issuer, OIDC_CLIENT_ID: "loom-behavioural", ...PROBE_RETURN_ENV, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" }
        : {};
    const bearerToken = isOidc && oidc ? oidc.token : null;

    // Pure-domain unit tier (`test "…"` → xUnit).  DB-free; collected before
    // the api boot and prepended to the results.
    const unitResults = [];

    if (!EXTERNAL_BASE) {
      // Warnings are fatal, exactly as the build gates compile (`dotnet build
      // --no-restore /warnaserror`, corpus-dotnet-build / generated-dotnet-build).
      // This leg compiles models NO build gate does — the five shared
      // systems/*.ddd (sales, payments, ledger, shapes, wire-contract) — and
      // `dotnet run` / `dotnet test` alone
      // let a warning through (#2994: "a green booted app is not a green
      // compile").  It runs FIRST: the test/run builds below are then
      // incremental no-ops, and an incremental build re-emits no warnings, so
      // the flag on a later build would pass vacuously.
      execFileSync("dotnet", ["restore"], { cwd: deplDir, stdio: "pipe" });
      try {
        execFileSync("dotnet", ["build", "--no-restore", "--nologo", "/warnaserror"], { cwd: deplDir, stdio: "pipe" });
      } catch (e) {
        // MSBuild prints compiler diagnostics (CSxxxx) on stdout, which the
        // thrown message omits; an expected-failure `match` reads them there.
        e.message += `\n${e.stdout ?? ""}`;
        throw e;
      }

      // Run the emitted domain xUnit suite (if any) — pure domain, no DB.  TRX
      // logger gives per-test outcomes; a build/run throw with no parsed cases
      // is surfaced rather than silently dropped.
      const testProj = walk(deplDir, (p) => p.endsWith("Tests.csproj"))[0] ?? null;
      if (testProj) {
        const trxDir = join(deplDir, ".loom-trx");
        rmSync(trxDir, { recursive: true, force: true });
        let dotnetErr = null;
        try {
          execFileSync("dotnet", ["test", testProj, "--logger", "trx;LogFileName=results.trx", "--results-directory", trxDir], { cwd: deplDir, stdio: "pipe" });
        } catch (e) {
          dotnetErr = e;
        }
        const trx = existsSync(trxDir) ? walk(trxDir, (p) => p.endsWith(".trx"))[0] : null;
        if (trx) unitResults.push(...parseTrx(readFileSync(trx, "utf8")));
        if (unitResults.length === 0 && dotnetErr) {
          unitResults.push({ tier: "unit", name: "dotnet test", status: "fail", error: "dotnet test produced no results (build error?)" });
        }
      }

      // Unit-only case: the unit tier IS the case — no api/wire legs.
      if (!e2eFile) return { results: unitResults, error: null };

      // Clean DB per case (context-named schemas), else the 2nd case collides.
      await resetDatabase(dotnetPgUrl(CONNECTION_STRING));
      // Restore then boot the app. Migrations auto-apply at startup (before
      // app.Run()), so a listening port already implies a migrated schema.
      execFileSync("dotnet", ["restore"], { cwd: deplDir, stdio: "pipe" });
      // Nothing may still be listening on PORT: `waitForPort` below cannot tell
      // this case's server from a previous case's leftover, and answering with
      // the wrong app against a freshly-dropped schema is exactly the 500 this
      // guards (see proc.mjs).
      await waitForPortFree(PORT);
      // A gated broker counts the backend's boot from here.
      fakes.backendStarting();
      server = spawn("dotnet", ["run", "--project", "Host/Host.csproj", "--no-restore", "--no-launch-profile"], {
        cwd: deplDir,
        stdio: "pipe",
        detached: true, // own process group so we can SIGTERM the whole app, not just the wrapper
        env: {
          ...process.env,
          PORT: String(PORT),
          ASPNETCORE_URLS: `http://127.0.0.1:${PORT}`,
          ConnectionStrings__Default: CONNECTION_STRING,
          ...oidcEnv, ...fakes.env,
        },
      });
      let serverLog = "";
      server.stdout.on("data", (d) => { serverLog += d; });
      server.stderr.on("data", (d) => { serverLog += d; });
      const exited = new Promise((_, rej) => server.on("exit", (code) => rej(new Error(`dotnet run exited early (code ${code})\n${serverLog.slice(-2000)}`))));
      await Promise.race([waitForPort(PORT), exited]);
      await waitForReady(BASE);
    }

    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, "bundle.mjs");
    writeFileSync(
      entry,
      entrySource(
        e2eFile,
        bearerToken,
        hasAuth,
        AUTHZ_LADDERS[c.name] ?? null,
        unauthorizedCredentials(isOidc ? "oidc" : hasAuth ? "devstub" : "none", isOidc && oidc ? oidc.unauthorizedToken : null),
        otherTenantCredentials(isOidc ? "oidc" : hasAuth ? "devstub" : "none"),
        mountsFiles,
      ),
    );
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    globalThis.__loomSettle = !EXTERNAL_BASE && settlesOutbox(c.source) ? () => awaitOutboxDrained(dotnetPgUrl(CONNECTION_STRING)) : undefined;
    const { run } = await import(pathToFileURL(bundle).href);
    const api = await run();
    // The OIDC authorization-code handshake against the fake issuer (off the recorder).
    const codeFlow = isOidc && oidc ? await probeCodeFlow({ request: httpRequest(BASE), oidc }) : [];
    // A durable event reaches the broker on the relay's own poll: read the
    // broker effects once the outbox holds nothing still owed delivery.
    if (!EXTERNAL_BASE && fakes.kinds.includes("broker")) await awaitOutboxDrained(dotnetPgUrl(CONNECTION_STRING));
    return { results: [...unitResults, ...api.results, ...(api.authz ?? []), ...codeFlow], wire: api.wire, effects: await fakes.effects() };
  } finally {
    // AWAIT the exit — firing SIGTERM and moving on leaves the port occupied
    // into the next case, which then talks to the wrong app (see proc.mjs).
    await stopServer(server);
    await fakes?.stop();
    rmSync(genDir, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
// Manifest-derived corpus features (dotnet) + shared tokenized systems.
const corpus = [...(await featureCases("dotnet", "dotnet", WORK, "dotnet")), ...sharedSystemCases("dotnet")].filter(
  (c) => only.length === 0 || only.includes(c.name),
);

// Stand up the mock OIDC issuer once if any case carries an `auth {}` block.
if (corpus.some((c) => /\n\s*auth\s*\{/.test(c.source))) {
  oidc = await startMockIssuer();
}

// Cross-backend runtime wire differential (M-T9.11): every request this tier
// makes is recorded at the dispatch chokepoint and compared to the committed
// canonical golden (test/behavioral/wire-golden/), so a runtime-VALUE drift
// this backend alone introduces fails HERE, per-PR — not in a nightly report.
const wire = makeWireGate("dotnet", WORK);
const loop = makeCaseLoop("dotnet", wire);
for (const c of corpus) {
  await loop.run(c, runCase, { header: `dotnet → ${BASE}` });
}

await oidc?.stop();

const wireBad = await wire.finish();

process.exit(loop.finish(wireBad));
