// RST-3 — headless behavioral tier for the Java (Spring Boot + JPA) backend.
//
// The node tier (run.mjs) boots Hono in-process on PGlite and dispatches via
// `app.fetch`. No other backend has an in-process Postgres, so this tier boots
// the GENERATED Java backend as a real process against a real Postgres
// (SPRING_DATASOURCE_URL) and HTTP-dispatches the SAME emitted `test e2e`
// api suite at it — the emitted suite is written against the HTTP contract, so
// it is backend-agnostic (matched on pathname). Sibling of run-dotnet.mjs; see
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/runtime-semantics-tier-followups.md (RST-3).
//
// This gates the *behavioral* runtime-semantics RS-rules (conformance-
// semantics.md) on a FOURTH backend per-PR: camelCase keys both directions
// (RS-1), enum declared casing (RS-2), no leaked columns (RS-3), temporal
// round-trip (RS-4), bool create default (RS-6), value-object survival
// (RS-7), association round-trip (RS-8).
//
// Requires: the JDK the generated build targets (Java 25) + Gradle 9.1+ on PATH
// (`build.gradle.kts` pins a `JavaLanguageVersion.of(25)` toolchain), and a
// reachable Postgres via SPRING_DATASOURCE_URL. CI provides a
// `services: postgres` sidecar; locally, point SPRING_DATASOURCE_URL at any
// Postgres (a jdbc: URL).
//
// Usage:  node run-java.mjs [caseName...]
// Exit code is non-zero if any case errors or any test fails.

import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AUTHZ_LADDERS, declaresE2e, DEV_CLAIMS, featureCases, mountsFileRoutes, otherTenantCredentials, parseJUnitXml, resetDatabase, awaitOutboxDrained, settlesOutbox, sharedSystemCases, unauthorizedCredentials } from "./cases.mjs";
import { writeCaseSource } from "./case-source.mjs";
import { stopServer, waitForPort, waitForPortFree } from "./proc.mjs";
import { startSidecars } from "../support/fakes/index.mjs";
import { makeCaseLoop } from "./case-loop.mjs";
import { makeWireGate, recorderPreamble } from "./wire-differential.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { httpRequest, PROBE_RETURN_ENV, probeCodeFlow } from "../support/oidc-code-flow.mjs";

/** In-process mock OIDC issuer, started when the corpus has an `auth {}` case. */
let oidc = null;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORK = join(HERE, ".work-java");

// Spring Boot's native datasource env vars. CI's `services: postgres` sidecar
// + the workflow set these; locally default to a plain localhost pg.
const DATASOURCE_URL = process.env.SPRING_DATASOURCE_URL ?? "jdbc:postgresql://127.0.0.1:5432/app";
const DATASOURCE_USERNAME = process.env.SPRING_DATASOURCE_USERNAME ?? "postgres";
const DATASOURCE_PASSWORD = process.env.SPRING_DATASOURCE_PASSWORD ?? "postgres";
const PORT = Number(process.env.LOOM_BH_JAVA_PORT ?? "8125");
// LOOM_BH_JAVA_BASE: dispatch against an ALREADY-running Java backend instead
// of booting one (skips gradle bootJar + java -jar). The obs-style external
// hook — used to run the tier against a manually-booted server.
const EXTERNAL_BASE = process.env.LOOM_BH_JAVA_BASE;
const BASE = EXTERNAL_BASE ?? `http://127.0.0.1:${PORT}`;

// Gradle flags shared by every per-case build.  THE DAEMON IS LOAD-BEARING, not
// a preference: this tier builds ~53 separate generated Spring Boot projects
// back to back, and `--no-daemon` paid a cold JVM + Gradle-runtime bootstrap +
// Kotlin-DSL script classpath warm-up for EVERY one of them.  Worse, it did not
// even avoid the fork it names — the client JVM's heap does not meet the build's
// requirement, so Gradle logs "a single-use Daemon process will be forked" and
// starts a throwaway daemon anyway, per build.  Measured back to back on one
// host, four generated corpus projects, warm `~/.gradle/caches`, `build/` and
// `.gradle/` wiped between arms so both do a full compile:
//
//     --no-daemon   13.4 / 10.9 / 11.7 / 10.8 s   (mean 11.7 s)
//     daemon        10.5 /  3.1 /  2.8 /  2.6 s   (2.84 s steady state; the
//                                                  first build pays the one
//                                                  daemon start for the run)
//
// i.e. ~4.1× on the step that dominates the leg, ~8.9 s off every case (see the
// workflow header for the end-to-end numbers).  The same pair re-measured with
// the host under heavy load reads 36.3 s vs 10.6 s — same ratio, so the win is
// not an artifact of a quiet machine.  `--daemon` is Gradle's default, so it is passed
// explicitly only to defend against an ambient `GRADLE_OPTS=-Dorg.gradle.daemon=false`.
// The heap/metaspace bump keeps ONE daemon serving all ~53 projects instead of
// letting it expire and re-fork part-way through (each project loads its own
// compiled build-script classloaders, so metaspace is the binding constraint);
// it must be identical on every invocation or Gradle forks a second daemon for
// the differing JVM args.  `stopGradleDaemon()` reaps it at the end of the run.
const GRADLE_BASE = ["--daemon", "-q", "-Dorg.gradle.jvmargs=-Xmx2g -XX:MaxMetaspaceSize=1g"];
// javac at `-Xlint:all -Werror`, the same init script the java compile legs
// install (java-build.yml, corpus-build.yml).  This leg is the ONLY java
// compile of the shared `systems/*.ddd` models, so without it their warnings
// never fail anything — the same reason the .NET and Elixir boot legs build
// with warnings fatal.
const JAVA_WERROR_INIT = join(REPO, "test", "e2e", "support", "java-werror.init.gradle");

/** Reap the daemon at the end of the run so a local invocation leaves no JVM
 *  behind. `gradle --stop` stops every compatible daemon, not just ours — the
 *  same thing CI's `setup-gradle` post-step does on this runner, and the reason
 *  not to run this tier alongside another Gradle build on one machine. Never
 *  fatal: a missing daemon or no `gradle` on PATH is nothing to clean up. */
function stopGradleDaemon() {
  if (EXTERNAL_BASE) return;
  try {
    execFileSync("gradle", ["--stop"], { stdio: "pipe" });
  } catch {
    /* no daemon, or no gradle on PATH — nothing to reap */
  }
}

/** Recursively collect files under `dir` matching `pred`. */
function walk(dir, pred, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "build" || e.name === ".gradle") continue;
      walk(p, pred, out);
    } else if (pred(p)) out.push(p);
  }
  return out;
}

/** The one `platform: java` deployable dir: has a build.gradle(.kts) + a
 *  Spring `…Application.java` under src/main. */
function findJavaDeployable(genDir) {
  const gradles = walk(genDir, (p) => p.endsWith("build.gradle") || p.endsWith("build.gradle.kts"));
  const dirs = [...new Set(gradles.map((p) => dirname(p)))].filter(
    (d) => existsSync(join(d, "src", "main", "java")) && walk(d, (p) => p.endsWith("Application.java")).length > 0,
  );
  if (dirs.length !== 1) {
    throw new Error(`expected exactly one java deployable, found ${dirs.length}: ${dirs.join(", ")}`);
  }
  return dirs[0];
}

/** Poll GET /ready until it 200s (DB reachable + schema migrated), or give up
 *  after the deadline. Flyway migrations apply at startup (before the server
 *  listens), so a listening port already implies a migrated schema — this is
 *  belt-and-braces. */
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
 *  dispatches each request over real HTTP at the booted Java server. */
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
  // pathname). Re-point every request at the booted Java server.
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
  const genDir = mkdtempSync(join(tmpdir(), `loom-bhjv-${c.name}-`));
  const workDir = join(WORK, c.name);
  mkdirSync(workDir, { recursive: true });
  let server;
  // Set when the JVM exits, whenever that is: the seeded-row stamp failure
  // (#7067) kills the app AFTER its port opens, so a request racing the exit
  // sees `fetch failed` and the case would settle as a per-test `fail` or a
  // setup `error` by timing alone.  The exit is the one stable fact.
  let serverExit = null;
  let serverExited = null;
  const failIfServerExited = async () => {
    if (!serverExited) return;
    await Promise.race([serverExited, new Promise((r) => setTimeout(r, 5_000))]);
    if (serverExit) throw serverExit;
  };
  // The fake services the case's model needs (test/support/fakes/), up
  // before the boot so their env reaches it.
  let fakes = null;
  try {
    const srcPath = join(workDir, "system.ddd");
    writeCaseSource(srcPath, c.source, c.locales);
    execFileSync("node", [join(REPO, "bin/cli.js"), "scaffold", srcPath, "-o", genDir], { stdio: "pipe" });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", srcPath, "-o", genDir], { stdio: "pipe" });
    fakes = await startSidecars(srcPath, c.source, { genDir, caseName: c.name });
    const deplDir = findJavaDeployable(genDir);
    const e2eDir = join(genDir, "e2e");
    const e2eFile = existsSync(e2eDir) ? (walk(e2eDir, (p) => p.endsWith(".e2e.test.ts"))[0] ?? null) : null;
    // A UNIT-ONLY case (domain `test "…"`, no `test e2e`) emits no e2e suite —
    // that is the declared shape, not an error: run the DB-free unit tier and
    // skip the api/wire legs, the node oracle's derive-from-the-file-map
    // posture (M-T6.44's numeric-operands is the first such fixture).  A case
    // that DECLARES e2e and emits nothing is still an error.
    if (!e2eFile && declaresE2e(c.source)) throw new Error("no emitted e2e suite (the system declares no `test e2e … against <java>`)");

    // OIDC (`auth {}` block) → point the backend at the in-process mock issuer
    // + forward its signed token.  NO_PROXY keeps the loopback JWKS fetch off
    // any ambient proxy.  Detect from source (verifier path is backend-specific).
    // The JVM ignores NO_PROXY — a proxy in JAVA_TOOL_OPTIONS (set for gradle's
    // dep fetch) would route the booted app's loopback JWKS fetch through it, so
    // also add http(s).nonProxyHosts for the app process.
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
        ? {
            OIDC_ISSUER: oidc.issuer,
            OIDC_CLIENT_ID: "loom-behavioural",
            ...PROBE_RETURN_ENV,
            NO_PROXY: "127.0.0.1,localhost",
            no_proxy: "127.0.0.1,localhost",
            JAVA_TOOL_OPTIONS: `${process.env.JAVA_TOOL_OPTIONS ?? ""} -Dhttp.nonProxyHosts=127.0.0.1|localhost -Dhttps.nonProxyHosts=127.0.0.1|localhost`.trim(),
          }
        : {};
    const bearerToken = isOidc && oidc ? oidc.token : null;

    // Pure-domain unit tier (`test "…"` → JUnit), collected in the gradle pass
    // below and prepended to the api results.
    const unitResults = [];

    if (!EXTERNAL_BASE) {
      // Clean schema per case: each case emits its own migrations at a fixed
      // version, so a shared DB would fail Flyway validation on the 2nd case.
      const pgUrl = DATASOURCE_URL.replace(
        /^jdbc:postgresql:\/\//,
        `postgresql://${DATASOURCE_USERNAME}:${DATASOURCE_PASSWORD}@`,
      );
      await resetDatabase(pgUrl);
      // Build the runnable jar, then boot it. Flyway migrations auto-apply at
      // startup (before the server listens), so a listening port already
      // implies a migrated schema.  When the system declared domain `test "…"`
      // blocks (→ src/test/java), run them in the SAME gradle pass: `test`
      // executes the pure-domain JUnit suite (DB-free), `--continue` still
      // produces the jar even if a unit test fails, so the api tier below still
      // boots and reports.  Results parsed from build/test-results/test/*.xml.
      const hasUnit = existsSync(join(deplDir, "src", "test", "java"));
      const gradleArgs = [...GRADLE_BASE, "-I", JAVA_WERROR_INIT, ...(hasUnit ? ["--continue", "test", "bootJar"] : ["bootJar"])];
      let gradleErr = null;
      try {
        execFileSync("gradle", gradleArgs, { cwd: deplDir, stdio: "pipe" });
      } catch (e) {
        gradleErr = e;
        if (!hasUnit) throw e; // no unit tests → a bootJar failure is fatal as before
      }
      if (hasUnit) {
        const xmlDir = join(deplDir, "build", "test-results", "test");
        if (existsSync(xmlDir)) {
          for (const x of walk(xmlDir, (p) => p.endsWith(".xml"))) unitResults.push(...parseJUnitXml(readFileSync(x, "utf8")));
        }
        // A gradle throw with no parsed cases means the test task never ran
        // (e.g. a test-source compile error) — surface it rather than silently
        // dropping the unit tier.
        if (unitResults.length === 0 && gradleErr) {
          unitResults.push({ tier: "unit", name: "gradle test", status: "fail", error: "gradle test produced no results (compile error?)" });
        }
      }

      // Unit-only case: the unit tier IS the case — no api/wire legs (and no
      // jar/boot requirement; the gradle pass above already ran `test`).
      if (!e2eFile) return { results: unitResults, error: null };
      const jar = readdirSync(join(deplDir, "build", "libs")).find(
        (f) => f.endsWith(".jar") && !f.endsWith("-plain.jar"),
      );
      if (!jar) throw new Error("no jar produced by gradle bootJar");
      // Boot with the JDK that gradle's toolchain compiled against (Java 25):
      // the generated classes are class-file v69, so a stale PATH `java` (the
      // CI runner ships an older default) throws UnsupportedClassVersionError.
      // JAVA_HOME is set to the toolchain JDK by setup-java; fall back to PATH.
      const javaBin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
      // Nothing may still be listening on PORT: `waitForPort` below cannot tell
      // this case's server from a previous case's leftover, and answering with
      // the wrong app against a freshly-dropped schema is exactly the 500 this
      // guards (see proc.mjs).
      await waitForPortFree(PORT);
      // A gated broker counts the backend's boot from here.
      fakes.backendStarting();
      server = spawn(javaBin, ["-jar", join("build", "libs", jar)], {
        cwd: deplDir,
        stdio: "pipe",
        detached: true, // own process group so we can SIGTERM the whole app
        env: {
          ...process.env,
          SERVER_PORT: String(PORT),
          SPRING_DATASOURCE_URL: DATASOURCE_URL,
          SPRING_DATASOURCE_USERNAME: DATASOURCE_USERNAME,
          SPRING_DATASOURCE_PASSWORD: DATASOURCE_PASSWORD,
          ...oidcEnv, ...fakes.env,
        },
      });
      let serverLog = "";
      server.stdout.on("data", (d) => { serverLog += d; });
      server.stderr.on("data", (d) => { serverLog += d; });
      const exited = new Promise((_, rej) => server.on("exit", (code) => rej(new Error(`java -jar exited early (code ${code})\n${serverLog.slice(-2000)}`))));
      serverExited = new Promise((res) => server.on("exit", (code) => {
        serverExit = new Error(`java -jar exited early (code ${code})\n${serverLog.slice(-2000)}`);
        res();
      }));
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
    globalThis.__loomSettle = !EXTERNAL_BASE && settlesOutbox(c.source) ? () => awaitOutboxDrained(DATASOURCE_URL.replace(/^jdbc:postgresql:\/\//, `postgresql://${DATASOURCE_USERNAME}:${DATASOURCE_PASSWORD}@`)) : undefined;
    const { run } = await import(pathToFileURL(bundle).href);
    let api;
    try {
      api = await run();
    } catch (e) {
      await failIfServerExited();
      throw e;
    }
    if (api.results.some((r) => r.status === "fail")) await failIfServerExited();
    // The OIDC authorization-code handshake against the fake issuer (off the recorder).
    const codeFlow = isOidc && oidc ? await probeCodeFlow({ request: httpRequest(BASE), oidc }) : [];
    // A durable event reaches the broker on the relay's own poll: read the
    // broker effects once the outbox holds nothing still owed delivery.
    if (!EXTERNAL_BASE && fakes.kinds.includes("broker")) await awaitOutboxDrained(DATASOURCE_URL.replace(/^jdbc:postgresql:\/\//, `postgresql://${DATASOURCE_USERNAME}:${DATASOURCE_PASSWORD}@`));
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
// Manifest-derived corpus features (java) + the shared tokenized systems — the
// same two sources every backend runner uses. No per-backend allowlist.
const corpus = [...(await featureCases("java", "java", WORK, "java")), ...sharedSystemCases("java")].filter(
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
const wire = makeWireGate("java", WORK);
const loop = makeCaseLoop("java", wire);
for (const c of corpus) {
  await loop.run(c, runCase, { header: `java → ${BASE}` });
}

await oidc?.stop();
stopGradleDaemon();

const wireBad = await wire.finish();

process.exit(loop.finish(wireBad));
