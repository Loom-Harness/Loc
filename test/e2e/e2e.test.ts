import { execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs script, no declarations
import { applyGradleMirror } from "../../scripts/gradle-mirror.mjs";
import { factsFor } from "../../src/platform/metadata.js";
import { BUILTIN_AGGREGATES } from "../../src/util/builtin-aggregates.js";
import { plural, snake } from "../../src/util/naming.js";
import { DEV_SCRAPE_TOKEN } from "../../src/util/runtime-wire-names.js";
import {
  type AnyBackendPlatform,
  BACKEND_PLATFORMS,
  onBackend,
  renameDeployable,
} from "../_helpers/backend-system.js";
import { withoutNodeAuthDeclarations } from "../_helpers/openapi-auth-waiver.js";
import {
  collectOps,
  diffSpecs,
  isCleanDiff,
  type OpenApiSpec,
  type ParityDiff,
} from "../_helpers/openapi-normalize.js";
import {
  type BackendCapture,
  diffAllPairs,
  type Json,
  normalizeBody,
  renderReport,
} from "../_helpers/response-diff.js";
import { hasDocker } from "./support/docker-probe.js";
import { writeExternUserModules } from "./support/extern-user-modules.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { declareRunPrecondition } from "./support/run-precondition.js";

// ---------------------------------------------------------------------------
// The conformance harness: one model, shown on every backend.
//
// `examples/showcase.ddd` declares ONE backend deployable, `api`.  A context
// belongs to exactly one backend deployable, so the harness runs the same
// model as N separate stacks: it re-targets `api` at each backend platform
// (`onBackend`), generates each variant into its own out dir, and boots the
// variants one after another as separate compose projects (`loom-e2e-<platform>`)
// — their host ports (db, keycloak, api) collide, so they never run at once.
// Each variant renames the deployable per backend (`VARIANT_NAMES`), so its
// compose service, project directory and contract carry that name's slug.
//
// Per stack: `docker compose up`, poll /health, then run every per-backend
// check — the DSL-emitted `test e2e` suite and the Playwright UI suites (full
// tier only), the served OpenAPI document against the reference contract, the
// guarded-workflow 403 runtime-authorization check — collect what the
// cross-backend comparisons need, and `down -v` before the next stack.  The
// images of every variant are built first, concurrently (builds do not bind
// ports).  After the last stack: pairwise parity over the served documents and
// the response differential report.
//
// The reference contract is each variant's generated
// `contracts/<slug>.openapi.json`; the compiler renders the same document for
// every variant, which the harness asserts before comparing served documents
// against it.
//
// Env knobs:
//   LOOM_E2E=1                 run at all (`npm run test:e2e` sets it).  With it
//                              set, a missing docker daemon FAILS the suite —
//                              `LOOM_E2E_ALLOW_NO_DOCKER=1` opts out locally.
//   LOOM_E2E_PARITY_ONLY=1     per-PR tier: build + boot only the backend service
//                              (and what it depends on), skip the DSL `test e2e`
//                              suite, the Playwright UI suites and the frontend
//                              builds they need.
//   LOOM_E2E_STRICT_PARITY=1   every OpenAPI divergence (served ↔ reference,
//                              served ↔ served) is a hard assertion; unset, the
//                              divergences are only logged (local default).
//   LOOM_E2E_SKIP_PHOENIX=1    drop the elixir variant (local opt-out for the
//                              slowest backend).
//   LOOM_E2E_PLATFORMS=a,b     run only these backend platforms (node, dotnet,
//                              python, java, elixir); default all five.
//   LOOM_DIFF_REPORT=1         capture the cross-backend response differential
//                              (non-blocking) to /tmp/loom-differential-report.md.
//   LOOM_E2E_CA_DIR=<dir>      copy the `*.crt` files there into every
//                              deployable's `certs/` before building — for a
//                              TLS-intercepting proxy.  Unset = no-op.
//
// On a boot / health / spec-fetch / authorization failure the stack's
// `compose ps -a` + `logs --tail=400` go to stderr and are appended to
// /tmp/loom-e2e-diagnostics.log, which the workflows re-print after the run.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");
const example = path.join(repoRoot, "examples", "showcase.ddd");

/** The one backend deployable of `examples/showcase.ddd`. */
const BACKEND = "api";

/** What each variant names that deployable, so its project, compose service
 *  and contract land under a per-backend slug.  A .NET deployable named `api`
 *  gets the root namespace `Api`, which its own `Api.Api` controller namespace
 *  shadows, so no variant keeps the bare name. */
const VARIANT_NAMES: Readonly<Record<AnyBackendPlatform, string>> = {
  node: "honoApi",
  dotnet: "dotnetApi",
  python: "pythonApi",
  java: "javaApi",
  elixir: "phoenixApi",
};

/** A deployable name's compose-service / directory slug (`dotnetApi` → `dotnet_api`). */
const slugOf = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

const DIAGNOSTICS_LOG = "/tmp/loom-e2e-diagnostics.log";

const ENABLED = process.env.LOOM_E2E === "1";
const STRICT_PARITY = process.env.LOOM_E2E_STRICT_PARITY === "1";
const PARITY_ONLY = process.env.LOOM_E2E_PARITY_ONLY === "1";
const SKIP_PHOENIX = process.env.LOOM_E2E_SKIP_PHOENIX === "1";

/** The backend platforms this run boots, in boot order. */
const PLATFORMS: readonly AnyBackendPlatform[] = selectPlatforms();

function selectPlatforms(): AnyBackendPlatform[] {
  const asked = (process.env.LOOM_E2E_PLATFORMS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  for (const p of asked) {
    if (!(BACKEND_PLATFORMS as readonly string[]).includes(p)) {
      throw new Error(
        `LOOM_E2E_PLATFORMS names '${p}', which is not a backend platform (${BACKEND_PLATFORMS.join(", ")})`,
      );
    }
  }
  const chosen = asked.length > 0 ? (asked as AnyBackendPlatform[]) : [...BACKEND_PLATFORMS];
  return chosen.filter((p) => !(SKIP_PHOENIX && p === "elixir"));
}

/** How long each backend may take to answer /health once its container is up. */
const HEALTH_BUDGET_MS: Readonly<Record<AnyBackendPlatform, number>> = {
  node: 60_000,
  python: 120_000,
  dotnet: 120_000,
  elixir: 180_000,
  java: 180_000,
};

const RUN = declareRunPrecondition({
  suite: "e2e",
  gate: "LOOM_E2E=1",
  enabled: ENABLED,
  requirements: [{ name: "a reachable docker daemon", ok: hasDocker() }],
});

// When `LOOM_E2E=1` is set, absence of docker is a FAILURE, not a skip: a lane
// that asked for this tier and then skipped it reports green having proven
// nothing.  `declareRunPrecondition` declares that guard.

/** One generated variant: the showcase with `api` on `platform`. */
interface Variant {
  platform: AnyBackendPlatform;
  /** The backend's compose service and project directory (its slug). */
  service: string;
  outDir: string;
  project: string;
  /** `docker compose -p <project> -f <outDir>/docker-compose.yml` */
  compose: string;
}

describe.skipIf(!RUN)("e2e: the showcase on every backend, one compose stack each", () => {
  let workDir: string;
  const variants = new Map<AnyBackendPlatform, Variant>();
  /** Served OpenAPI documents, collected per stack for the cross-backend checks. */
  const served = new Map<AnyBackendPlatform, OpenApiSpec>();
  /** Response captures for the differential report (LOOM_DIFF_REPORT=1). */
  const captures: BackendCapture[] = [];
  /** Platforms whose stack came up and answered /health. */
  const booted = new Set<AnyBackendPlatform>();

  const variant = (platform: AnyBackendPlatform): Variant => {
    const v = variants.get(platform);
    if (!v) throw new Error(`no generated variant for ${platform}`);
    return v;
  };
  const requireBooted = (platform: AnyBackendPlatform): Variant => {
    if (!booted.has(platform)) {
      throw new Error(`the ${platform} stack did not boot — see the boot case's failure above`);
    }
    return variant(platform);
  };

  beforeAll(() => {
    try {
      fs.rmSync(DIAGNOSTICS_LOG, { force: true });
    } catch {
      /* ignore */
    }
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-e2e-"));
    const showcase = fs.readFileSync(example, "utf8");
    for (const platform of PLATFORMS) {
      const dir = path.join(workDir, platform);
      const outDir = path.join(dir, "out");
      fs.mkdirSync(dir, { recursive: true });
      const source = path.join(dir, "showcase.ddd");
      const name = VARIANT_NAMES[platform];
      fs.writeFileSync(
        source,
        renameDeployable(onBackend(showcase, BACKEND, platform), BACKEND, name),
      );
      execSync(
        `node ${cli} scaffold ${source} -o ${outDir} && node ${cli} generate system ${source} -o ${outDir}`,
        { stdio: "inherit" },
      );
      writeExternUserModules(outDir);
      injectProxyCAsIfPresent(outDir);
      // LOOM_E2E_GRADLE_INIT: resolve Maven Central through a mirror (429s under load).
      applyGradleMirror(outDir);
      const project = `loom-e2e-${platform}`;
      variants.set(platform, {
        platform,
        service: slugOf(name),
        outDir,
        project,
        compose: `docker compose -p ${project} -f ${outDir}/docker-compose.yml`,
      });
    }
  }, 60_000 * Math.max(1, PLATFORMS.length));

  afterAll(() => {
    for (const v of variants.values()) composeDown(v);
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }, 60_000 * Math.max(1, PLATFORMS.length));

  it("the compiler renders the same reference contract for every variant", () => {
    expect(PLATFORMS.length, "LOOM_E2E_PLATFORMS selects at least one backend").toBeGreaterThan(0);
    const docs = PLATFORMS.map((p) => ({ p, doc: referenceContract(variant(p)) }));
    expect(collectOps(docs[0]!.doc).size, "the reference contract has operations").toBeGreaterThan(
      0,
    );
    // `info.title` names the deployable, which each variant names after its
    // backend; everything else is the one contract.
    const untitled = (d: OpenApiSpec) => {
      const { info, ...rest } = d as OpenApiSpec & { info?: Record<string, unknown> };
      return { ...rest, info: { ...info, title: undefined } };
    };
    // node serves the scaffolded handler surface, whose contract is the
    // handlers' own records; the frozen platforms serve the derived surface
    // and agree with each other byte for byte.  node agrees with them on the
    // set of operations (method + path).
    const frozen = docs.filter(({ p }) => p !== "node");
    for (const { p, doc } of frozen.slice(1)) {
      expect(untitled(doc), `${p}'s reference contract ≡ ${frozen[0]!.p}'s`).toEqual(
        untitled(frozen[0]!.doc),
      );
    }
    const node = docs.find(({ p }) => p === "node");
    for (const { p, doc } of node ? frozen : []) {
      expectSameOperations(node!.doc, doc, `node's operations ≡ ${p}'s`);
    }
  });

  it("builds every variant's images", async () => {
    // PARITY_ONLY builds just the backend (the SPA frontends are slow to build
    // and the OpenAPI parity check doesn't need them); the full tier builds all.
    const results = await Promise.all(
      [...variants.values()].map(async (v) => ({
        platform: v.platform,
        code: await runAsync(`${v.compose} build${PARITY_ONLY ? ` ${v.service}` : ""}`, 1_500_000),
      })),
    );
    expect(
      results.filter((r) => r.code !== 0),
      "variants whose `compose build` failed",
    ).toEqual([]);
  }, 1_800_000);

  for (const platform of PLATFORMS) {
    describe(`the ${platform} stack`, () => {
      afterAll(() => {
        composeDown(variant(platform));
      }, 120_000);

      it(`${platform}: brings up the stack and serves /health`, async () => {
        const v = variant(platform);
        const services = PARITY_ONLY ? ` ${v.service}` : "";
        try {
          execSync(`${v.compose} up -d${services}`, { stdio: "inherit", timeout: 180_000 });
        } catch (err) {
          dumpComposeDiagnostics(v, "post-up-failure");
          throw err;
        }
        try {
          await pollHealthy(`${apiOrigin(v)}/health`, HEALTH_BUDGET_MS[platform]);
        } catch (err) {
          // Containers are up (up -d succeeded), but the backend didn't get
          // to "responding on /health" within its budget.
          dumpComposeDiagnostics(v, "post-health-timeout");
          throw err;
        }
        booted.add(platform);
      }, 600_000);

      it.skipIf(PARITY_ONLY)(
        `${platform}: the generated DSL-level e2e suite runs against the live stack`,
        async () => {
          const v = requireBooted(platform);
          const e2eDir = path.join(v.outDir, "e2e");
          // A system with no `test e2e` blocks has nothing to verify.
          if (!fs.existsSync(e2eDir)) return;
          installGeneratedProject(e2eDir, { timeout: 180_000 });
          // When the system requires auth (it ships a Keycloak realm import),
          // the generated harness must present a real bearer token or every
          // request 401s before reaching its create/validation/not-found path.
          // The harness sends no Authorization header when the var is unset.
          const authEnv: NodeJS.ProcessEnv = { ...process.env };
          if (fs.existsSync(path.join(v.outDir, "keycloak", "realm.json"))) {
            authEnv.E2E_BEARER_TOKEN = await keycloakPasswordGrantToken(v.outDir);
          }
          execSync(`npx vitest run`, {
            cwd: e2eDir,
            stdio: "inherit",
            timeout: 120_000,
            env: authEnv,
          });
        },
        600_000,
      );

      it.skipIf(PARITY_ONLY)(
        `${platform}: the generated Playwright UI suites run against the live frontends`,
        () => {
          const v = requireBooted(platform);
          // Every frontend deployable ships a Playwright smoke spec; a UI spec
          // is there when the system declared `test e2e … against <frontend>`.
          const frontendDirs = fs
            .readdirSync(v.outDir, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => path.join(v.outDir, d.name))
            .filter((p) => fs.existsSync(path.join(p, "e2e", "playwright.config.ts")));
          for (const dir of frontendDirs) {
            const e2eDir = path.join(dir, "e2e");
            // The frontend's e2e/ has its own package.json with @playwright/test
            // as a dev dep, keeping it out of the runtime image.
            installGeneratedProject(e2eDir, { timeout: 180_000 });
            // PLAYWRIGHT_BROWSERS_PATH points at a per-host shared cache so
            // repeat runs skip the 100 MB download.
            const env = {
              ...process.env,
              PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? "/opt/pw-browsers",
            };
            execSync(`npx playwright install chromium`, {
              cwd: e2eDir,
              stdio: "inherit",
              env,
              timeout: 300_000,
            });
            execSync(`npx playwright test`, {
              cwd: e2eDir,
              stdio: "inherit",
              env,
              timeout: 300_000,
            });
          }
        },
        900_000,
      );

      it(`${platform}: the served OpenAPI document matches the reference contract`, async () => {
        // The reference is the compiler's `contracts/<slug>.openapi.json`,
        // rendered from the plan facts every backend renders its routes from.
        // Hono serves via @hono/zod-openapi, .NET via Swashbuckle, Phoenix via
        // OpenApiSpex, Python via FastAPI, Java via springdoc-openapi — every
        // one at the root path /openapi.json.
        const v = requireBooted(platform);
        let spec: OpenApiSpec;
        try {
          // A live backend serves it behind the scrape token the compose stack sets.
          spec = await fetchSpec(
            `${apiOrigin(v)}/openapi.json`,
            factsFor(platform)?.frozen === false ? DEV_SCRAPE_TOKEN : undefined,
          );
        } catch (err) {
          // /health succeeded but the spec endpoint didn't — most likely a
          // server-side rendering exception (e.g. an OpenApiSpex schema error).
          dumpComposeDiagnostics(v, "post-spec-fetch");
          throw err;
        }
        served.set(platform, spec);

        // Sanity: the backend publishes a non-empty contract.
        expect(collectOps(spec).size, `${platform} emits at least one operation`).toBeGreaterThan(
          0,
        );

        // `diffSpecs` is pure — see test/_helpers/openapi-normalize.test.ts
        // for the unit-test coverage of each divergence class.
        const diff = diffSpecs(
          { name: "reference", spec: referenceContract(v) },
          { name: platform, spec },
        );
        // The reference declares auth, as node does; the other four do not yet:
        // dated waiver, #6790.  The declaring side is the reference here.
        assertParity(diff, "reference", platform, "node");

        if (process.env.LOOM_DIFF_REPORT === "1") {
          // Non-blocking: only ever warns, never throws.  showcase gates its
          // reads (`auth: required`), so an unauthenticated capture 401s on
          // every collection and diffs nothing — a false green; capture with a
          // real token so the reads are the SEEDED (populated, deterministic)
          // collections, falling back to unauthenticated if the grant fails.
          try {
            let token: string | undefined;
            try {
              token = await keycloakPasswordGrantToken(v.outDir);
            } catch (e) {
              console.warn(`[differential] ${platform}: token grant failed; unauthenticated:`, e);
            }
            captures.push(await captureReads(platform, apiOrigin(v), spec, token));
          } catch (err) {
            console.warn(`[differential] ${platform}: capture failed (ignored):`, err);
          }
        }
      }, 120_000);

      // Runtime authorization — distinct from the OpenAPI parity above.
      // showcase's `registerProject` workflow guards on
      // `currentUser.permissions.contains(permissions.manageProjects)`, and
      // showcase ships OIDC-only auth: the test mints a REAL token from the
      // stack's Keycloak via password grant (demo/demo).  The demo user's realm
      // roles (user/agent) map onto `currentUser.permissions` and do NOT
      // contain "Projects.manageProjects", so every backend must DENY the
      // verified, authenticated request with 403 — not 401 (verification
      // failed), not 400/422 (validation), not 500 (a guard crash).  Runs in
      // parity-only mode too.
      it(`${platform}: a guarded workflow denies with 403 (runtime authorization)`, async () => {
        const v = requireBooted(platform);
        const url = `${apiOrigin(v)}/api/workflows/register_project`;
        const body = JSON.stringify({ name: "Parity Test", visibility: "Public" });

        // Minted first: the grant waits for Keycloak, and until Keycloak answers
        // a backend cannot tell a bad token from a good one (node says 503).
        const token = await keycloakPasswordGrantToken(v.outDir);

        // An unverifiable token must be rejected 401 by the OIDC verifier
        // BEFORE any guard runs — the verifier half of this check.
        const unverified = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer e2e-stub-token" },
          body,
        });
        await unverified.text();
        expect(unverified.status, `${platform} must 401 an unverifiable bearer token`).toBe(401);

        const r = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body,
        });
        const text = (await r.text()).slice(0, 1000);
        if (r.status !== 403) {
          // A guard crash returns a generic 500 body that hides the cause, so
          // dump the body AND the container logs (the .NET DomainExceptionFilter
          // logs the real exception before returning 500; Phoenix prints an
          // Elixir stacktrace).
          dumpComposeDiagnostics(v, "workflow-403", { status: r.status, body: text });
        }
        expect(r.status, `${platform} guarded-workflow status (body: ${text})`).toBe(403);
      }, 60_000);
    });
  }

  it("cross-backend: every pair of served OpenAPI documents agrees", () => {
    for (const p of PLATFORMS) {
      expect(served.has(p), `${p} served an OpenAPI document (see its stack's cases)`).toBe(true);
    }
    // node is put on the reference side of any pair it is in: it is the side
    // that declares auth, which the dated #6790 waiver covers.
    const order = [...served.keys()].sort((a, b) => (a === "node" ? -1 : b === "node" ? 1 : 0));
    let clean = true;
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const ref = order[i]!;
        const other = order[j]!;
        if (ref === "node") {
          // node's handler surface agrees with the derived surface on the
          // operations served; the records behind them are its own.
          expectSameOperations(
            served.get(ref)!,
            served.get(other)!,
            `node's served operations ≡ ${other}'s`,
          );
          continue;
        }
        const diff = diffSpecs(
          { name: ref, spec: served.get(ref)! },
          { name: other, spec: served.get(other)! },
        );
        clean = assertParity(diff, ref, other, ref) && clean;
      }
    }
    if (clean) {
      console.info(
        `[parity] every backend agrees with the reference contract and with each other (${order.join(", ")}).`,
      );
    }
  });

  // Cross-backend response differential (NON-BLOCKING, LOOM_DIFF_REPORT=1):
  // the runtime-value sensor the spec diff is blind to.  Each stack captured
  // its collection (param-less GET) reads above; this diffs all pairs and
  // writes a bucketed report.  It only ever warns + writes a file.
  it.skipIf(process.env.LOOM_DIFF_REPORT !== "1")(
    "cross-backend: response differential report (non-blocking)",
    () => {
      try {
        const md = renderReport(diffAllPairs(captures));
        fs.writeFileSync("/tmp/loom-differential-report.md", md);
        console.warn(`\n${md}`);
      } catch (err) {
        console.warn("[differential] non-blocking report failed (ignored):", err);
      }
    },
  );
});

/** Log a spec diff and, under STRICT_PARITY, assert every divergence class
 *  empty.  `authDeclaringSide` names the side the #6790 waiver treats as the
 *  one declaring auth (`"node"` when that is the reference contract or node).
 *  Returns whether the diff was clean. */
function assertParity(
  diff: ParityDiff,
  refName: string,
  otherName: string,
  authDeclaringSide: string,
): boolean {
  const clean = isCleanDiff(diff);
  if (!clean) {
    console.warn(`[parity] ${refName} ↔ ${otherName} divergence (finding):`);
    if (diff.onlyOther.length) console.warn(`  ops only on ${otherName}:`, diff.onlyOther);
    if (diff.onlyRef.length) console.warn(`  ops only on ${refName}:`, diff.onlyRef);
    if (diff.cardMismatches.length) console.warn("  cardinality:", diff.cardMismatches);
    if (diff.onlySchemasOther.length)
      console.warn(`  schemas only on ${otherName}:`, diff.onlySchemasOther);
    if (diff.onlySchemasRef.length)
      console.warn(`  schemas only on ${refName}:`, diff.onlySchemasRef);
    if (diff.fieldDiffs.length) console.warn("  fields:", diff.fieldDiffs);
    if (diff.requiredDiffs.length) console.warn("  required:", diff.requiredDiffs);
    if (diff.propertyTypeDiffs.length) console.warn("  property types:", diff.propertyTypeDiffs);
    if (diff.propertyFormatDiffs.length)
      console.warn("  property formats:", diff.propertyFormatDiffs);
    if (diff.paramTypeDiffs.length) console.warn("  path-param types:", diff.paramTypeDiffs);
    if (diff.queryParamDiffs.length) console.warn("  query params:", diff.queryParamDiffs);
    if (diff.requestBodyDiffs.length)
      console.warn("  request-body schemas:", diff.requestBodyDiffs);
    if (diff.responseBodyDiffs.length)
      console.warn("  response-body schemas:", diff.responseBodyDiffs);
    if (diff.operationIdDiffs.length) console.warn("  operationIds:", diff.operationIdDiffs);
    if (diff.enumValueDiffs.length) console.warn("  enum value-sets:", diff.enumValueDiffs);
    if (diff.errorResponseDiffs.length) console.warn("  error responses:", diff.errorResponseDiffs);
    if (diff.successStatusDiffs.length)
      console.warn("  success statuses:", diff.successStatusDiffs);
    if (diff.unionDiffs.length) console.warn("  unions:", diff.unionDiffs);
  }

  const pair = `${refName} ↔ ${otherName}`;
  if (STRICT_PARITY) {
    expect(diff.onlyRef, `ops only on ${refName} (${pair})`).toEqual([]);
    expect(diff.onlyOther, `ops only on ${otherName} (${pair})`).toEqual([]);
    expect(diff.cardMismatches, `cardinality drift (${pair})`).toEqual([]);
    expect(diff.onlySchemasRef, `schemas only on ${refName} (${pair})`).toEqual([]);
    expect(diff.onlySchemasOther, `schemas only on ${otherName} (${pair})`).toEqual([]);
    expect(diff.fieldDiffs, `field-set drift (${pair})`).toEqual([]);
    expect(diff.requiredDiffs, `required-set drift (${pair})`).toEqual([]);
    expect(diff.propertyTypeDiffs, `property-type drift (${pair})`).toEqual([]);
    expect(diff.propertyFormatDiffs, `property-format drift (${pair})`).toEqual([]);
    expect(diff.paramTypeDiffs, `path-param type drift (${pair})`).toEqual([]);
    expect(diff.queryParamDiffs, `query-param drift (${pair})`).toEqual([]);
    expect(diff.requestBodyDiffs, `request-body schema drift (${pair})`).toEqual([]);
    expect(diff.responseBodyDiffs, `response-body schema drift (${pair})`).toEqual([]);
    expect(diff.operationIdDiffs, `operationId drift (${pair})`).toEqual([]);
    expect(diff.enumValueDiffs, `enum value-set drift (${pair})`).toEqual([]);
    expect(
      withoutNodeAuthDeclarations(diff.errorResponseDiffs, authDeclaringSide),
      `error-response drift (${pair})`,
    ).toEqual([]);
    expect(diff.successStatusDiffs, `success-status drift (${pair})`).toEqual([]);
    expect(diff.unionDiffs, `union drift (${pair})`).toEqual([]);
  }
  return clean;
}

/** A document's operations as sorted `method path` lines, without the probe
 *  endpoints (`/health`, `/ready`) the other backends list in their documents. */
function operationsOf(doc: OpenApiSpec): string[] {
  return [...collectOps(doc)].sort();
}

/** The routes of a built-in aggregate (`DeadLetter`, …): only a live backend
 *  hosts a built-in, so a frozen variant of the same model serves none of
 *  them (`src/ir/enrich/builtin-hosting.ts`). */
function isBuiltinOperation(op: string): boolean {
  const segment = op.split(" ")[1]?.split("/")[1];
  return BUILTIN_AGGREGATES.some((b) => snake(plural(b.name)) === segment);
}

/** node (live) and a frozen variant serve the same operations, apart from the
 *  built-in aggregates' routes, which node alone hosts. */
function expectSameOperations(nodeDoc: OpenApiSpec, frozenDoc: OpenApiSpec, label: string): void {
  const frozenOps = operationsOf(frozenDoc);
  expect(
    frozenOps.filter(isBuiltinOperation),
    `${label}: a frozen variant hosts no built-in`,
  ).toEqual([]);
  expect(
    operationsOf(nodeDoc).filter((op) => !isBuiltinOperation(op)),
    label,
  ).toEqual(frozenOps);
}

/** The compiler's reference contract for a variant. */
function referenceContract(v: Variant): OpenApiSpec {
  return JSON.parse(
    fs.readFileSync(path.join(v.outDir, "contracts", `${v.service}.openapi.json`), "utf8"),
  ) as OpenApiSpec;
}

/** The host port a service publishes, read off the variant's
 *  docker-compose.yml (the first `- "<host>:<container>"` in its block). */
function hostPort(outDir: string, service: string): string {
  const compose = fs.readFileSync(path.join(outDir, "docker-compose.yml"), "utf8");
  const block =
    new RegExp(`(^|\\n)\\s{2}${service}:\\n([\\s\\S]*?)(\\n\\s{2}\\S|$)`).exec(compose)?.[2] ?? "";
  const port = /- "(\d+):\d+"/.exec(block)?.[1];
  if (!port) throw new Error(`could not derive the ${service} host port from docker-compose.yml`);
  return port;
}

/** The origin the variant's backend is published on. */
function apiOrigin(v: Variant): string {
  return `http://localhost:${hostPort(v.outDir, v.service)}`;
}

/** Mint a real access token from the stack's dev Keycloak via the password
 *  grant (fixture user demo/demo, client `<realm>-app` — the realm import the
 *  generator writes to <outDir>/keycloak/realm.json).  The Keycloak host port
 *  is read off docker-compose.yml (the generator picks the first free port
 *  ≥8081, so it shifts with the deployable set).  Retries while Keycloak
 *  finishes its realm import: the backend's /health proves the container is
 *  up, not that the token endpoint is serving yet. */
async function keycloakPasswordGrantToken(outDir: string): Promise<string> {
  const port = hostPort(outDir, "keycloak");
  const realmJson = JSON.parse(
    fs.readFileSync(path.join(outDir, "keycloak", "realm.json"), "utf8"),
  ) as { realm: string };
  const realm = realmJson.realm;
  const body = new URLSearchParams({
    grant_type: "password",
    client_id: `${realm}-app`,
    username: "demo",
    password: "demo",
    scope: "openid",
  });
  let lastError: unknown;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const r = await fetch(
        `http://localhost:${port}/realms/${realm}/protocol/openid-connect/token`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        },
      );
      if (r.ok) {
        const json = (await r.json()) as { access_token?: string };
        if (json.access_token) return json.access_token;
        throw new Error("token grant returned no access_token");
      }
      lastError = new Error(`token grant → ${r.status} ${await r.text()}`);
    } catch (e) {
      lastError = e;
    }
    await new Promise((res) => setTimeout(res, 2_000));
  }
  throw new Error(`keycloak token grant never succeeded: ${String(lastError)}`);
}

/** Capture the stack's compose ps + logs (and any extra context) to
 *  console.error and append them to /tmp/loom-e2e-diagnostics.log, which the
 *  workflows' post-failure step re-prints after `afterAll` deletes the out
 *  dirs.  Appended, not overwritten: each stack's failure is kept. */
function dumpComposeDiagnostics(v: Variant, tag: string, extra?: Record<string, unknown>): void {
  const capture = (cmd: string): string => {
    try {
      return execSync(cmd, {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: 30_000,
      });
    } catch (e: unknown) {
      const ex = e as { stdout?: string; stderr?: string; message?: string };
      return `[capture failed] ${ex.message ?? "unknown"}\nstdout: ${ex.stdout ?? ""}\nstderr: ${ex.stderr ?? ""}`;
    }
  };
  const label = `${v.platform} ${tag}`;
  const sections = [
    `===== ${label}: context =====`,
    extra ? JSON.stringify(extra, null, 2) : "(none)",
    `===== ${label}: compose ps -a =====`,
    capture(`${v.compose} ps -a`),
    `===== ${label}: compose logs --tail=400 =====`,
    capture(`${v.compose} logs --tail=400`),
    `===== end ${label} diagnostics =====`,
  ];
  const body = sections.join("\n");
  console.error("\n" + body + "\n");
  try {
    fs.appendFileSync(DIAGNOSTICS_LOG, `${body}\n`);
  } catch {
    /* ignore */
  }
}

/** `down -v` a variant's stack; idempotent, never throws. */
function composeDown(v: Variant): void {
  try {
    execSync(`${v.compose} down -v --remove-orphans`, { stdio: "inherit", timeout: 120_000 });
  } catch {
    /* ignore */
  }
}

/** Run a shell command without blocking the event loop (so several variants
 *  build at once); resolves with its exit code, output inherited. */
function runAsync(cmd: string, timeoutMs: number): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, stdio: "inherit" });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(1);
    });
  });
}

async function fetchSpec(url: string, scrapeToken?: string): Promise<OpenApiSpec> {
  // Retry on transient socket errors: undici pools a keep-alive connection per
  // origin from the /health polls, and an idle pooled socket may have been
  // closed server-side by the time the spec is fetched (`UND_ERR_SOCKET: other
  // side closed`).  `connection: close` keeps each attempt from re-pooling.
  // Real failures (non-2xx, malformed JSON, a down backend) still surface.
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url, {
        headers: {
          connection: "close",
          ...(scrapeToken ? { authorization: `Bearer ${scrapeToken}` } : {}),
        },
      });
      if (!r.ok) throw new Error(`GET ${url} → ${r.status}`);
      return (await r.json()) as OpenApiSpec;
    } catch (err) {
      lastErr = err;
      await new Promise((res) => setTimeout(res, 250 * (attempt + 1)));
    }
  }
  throw lastErr;
}

/** Collection (findAll) endpoints from a spec: GET paths with no path param
 *  and no infra prefix.  The read surface the differential compares. */
function collectionPaths(spec: OpenApiSpec): string[] {
  const out: string[] = [];
  for (const [p, item] of Object.entries(spec.paths ?? {})) {
    if (p.includes("{") || p === "/health" || p === "/ready" || p === "/openapi.json") continue;
    if (item && typeof item === "object" && "get" in item) out.push(p);
  }
  return out.sort();
}

/** GET every collection endpoint of one backend and normalize the bodies.
 *  Best-effort per request — a non-200 or failed read is skipped. */
async function captureReads(
  backend: string,
  origin: string,
  spec: OpenApiSpec,
  token?: string,
): Promise<BackendCapture> {
  const headers: Record<string, string> = { connection: "close" };
  if (token) headers.authorization = `Bearer ${token}`;
  const reads: Record<string, Json> = {};
  for (const p of collectionPaths(spec)) {
    try {
      const r = await fetch(origin + p, { headers });
      if (!r.ok) continue;
      reads[p] = normalizeBody((await r.json()) as Json);
    } catch {
      /* backend didn't serve this read — skip, don't fail the report */
    }
  }
  return { backend, reads };
}

async function pollHealthy(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) {
        const body = (await r.json()) as { status?: string };
        if (body.status === "ok") return;
      }
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`/health never responded ok at ${url}: ${String(lastError)}`);
}

/**
 * Behind a TLS-intercepting proxy the image builds need the proxy CA inside
 * the build context.  Each generated Dockerfile declares `COPY certs/ …` and
 * the generator emits an empty `<deployable>/certs/.gitkeep`, so this drops
 * the `*.crt` files of `LOOM_E2E_CA_DIR` into every deployable's `certs/`.  An
 * empty `certs/` is a no-op at build time.  Unset = no-op.
 */
function injectProxyCAsIfPresent(outDir: string): void {
  const caDir = process.env.LOOM_E2E_CA_DIR;
  if (!caDir || !fs.existsSync(caDir)) return;
  const crts = fs.readdirSync(caDir).filter((f) => f.endsWith(".crt"));
  if (crts.length === 0) return;
  for (const d of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const certsDir = path.join(outDir, d.name, "certs");
    if (!fs.existsSync(certsDir)) continue; // not a generated deployable
    for (const crt of crts) {
      fs.copyFileSync(path.join(caDir, crt), path.join(certsDir, crt));
    }
  }
}
