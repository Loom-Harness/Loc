import { execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";
import { sampleWireBody, type WireOpenApiDocument } from "../_helpers/wire-sample.js";
import { start as startIssuer } from "../support/fakes/oidc.mjs";
import { hasDocker as dockerAvailable } from "./support/docker-probe.js";
import { type HexMirror, startHexMirror } from "./support/hex-mirror.js";
import { mixDepsGet, mixLocalInstall } from "./support/mix-retry.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { installPlaywrightChromium } from "./support/playwright-install.js";

// ---------------------------------------------------------------------------
// Runtime auth UI-gate smoke — proves the auth gate WORKS at runtime, not just
// that it compiles.  Each frontend serves the shared `auth-gate.ddd` fixture (a
// gated ui: an ungated "Public" link, an "admin"-gated link/page and a
// "superadmin"-gated link/page).  React, the one frontend that renders api calls,
// also serves a job page with an "admin"-gated operation button.  The emitted SPA is built + `vite preview`d; a shared Playwright spec
// (test/e2e/support/auth-gate.spec.ts) mocks `/auth/me` to a chosen role (no
// backend) and asserts each gate site hides/shows correctly — the real
// client-side `currentUser.role === …` evaluation the compile-only build gates
// can't exercise.
//
// The mocked `Job` read body is NOT written by hand: `jobBodyFor` synthesizes
// it from the `contracts/<deployable>.openapi.json` the same generate run emitted and hands it
// to the spec as `AUTH_GATE_JOB_BODY`.  A hand-written body drifts from the
// wire shape, the emitted zod parse then rejects it, the detail page renders
// blank, and the "button hidden" case passes vacuously — so a wire-shape
// change must reach the mock without anyone remembering to edit it.
//
// Opt-in — heavy (npm install + vite build + a Playwright browser download).
//   npm run test:auth-gate-ui      (= LOOM_AUTH_GATE_E2E=1 vitest run …)
// Mirrors the generated-svelte-e2e harness.
//
// CI home: the `auth-gate-ui-e2e` job in auth-oidc-compose-e2e.yml — `push:
// main`, manual dispatch, or the `run-oidc` label on a PR.  Until the
// 2026-09-13 code review, LOOM_AUTH_GATE_E2E was set by no script and no
// workflow, so this whole file skipped silently on every run;
// test/system/skip-gate-reachability.test.ts now fails on that shape.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");
const fixture = path.join(here, "fixtures", "auth-gate-e2e", "auth-gate.ddd");
const sharedSpec = path.join(here, "support", "auth-gate.spec.ts");

const ENABLED = process.env.LOOM_AUTH_GATE_E2E === "1";

function run(cmd: string, cwd: string, env: Record<string, string> = {}): string {
  try {
    return execSync(cmd, {
      cwd,
      encoding: "utf-8",
      stdio: "pipe",
      timeout: 900_000,
      env: { ...process.env, ...env },
    });
  } catch (e) {
    // execSync buries the child's stdout/stderr; surface them so a failing
    // `playwright test` (or build) shows WHICH assertion/step failed.
    const err = e as { stdout?: string; stderr?: string };
    const out = `${err.stdout ?? ""}${err.stderr ?? ""}`.trim();
    throw new Error(`Command failed: ${cmd}\n${out}`);
  }
}

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (typeof addr === "object" && addr) {
        const { port } = addr;
        srv.close(() => resolve(port));
      } else {
        srv.close();
        reject(new Error("could not pick a free port"));
      }
    });
  });
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server at ${url} did not become ready within ${timeoutMs}ms`);
}

/** The design pack each framework renders the fixture with: a deployable that
 *  renders a ui names a pack of that ui's framework. */
const DESIGN_FOR: Readonly<Record<string, string>> = {
  react: "shadcn",
  vue: "shadcnVue",
  svelte: "shadcnSvelte",
  angular: "angularMaterial",
};

/** The job page only React serves: the read of one job, and its operation button,
 *  gated by `approve`'s own `requires`. */
const JOB_PAGE = `
    page Job(id: Job id) {
      route: "/jobs/:id"
      body: QueryView {
        of: OpsApi.getJobById(id: id),
        single: true,
        loading: Loader {},
        empty: Empty { "Not found" },
        data: j => Toolbar {
          Action { j.approve }
        }
      }
    }`;

/** The cases of the shared spec that open the job page. */
const JOB_PAGE_CASES = "op button:";

/** Generate the fixture with its ui rendering `fw` (`framework: <fw>` on the
 *  ui and that framework's pack as the deployable's `design:`, the deployable
 *  stays `platform: web`) into a fresh workdir, returning the emitted `web/`
 *  project dir. */
function generateAs(fw: string, work: string): string {
  const design = DESIGN_FOR[fw];
  if (!design) throw new Error(`no design pack listed for framework '${fw}'`);
  const injected = fs
    .readFileSync(fixture, "utf-8")
    .replace(
      /ui WebApp \{(\n\s*framework: \w+)?/,
      `ui WebApp {\n    framework: ${fw}${fw === "react" ? JOB_PAGE : ""}`,
    )
    .replace(/design: \w+/, `design: ${design}`)
    .replace("ui: WebApp\n", fw === "react" ? "ui: WebApp { OpsApi: api }\n" : "ui: WebApp\n");
  fs.writeFileSync(path.join(work, "main.ddd"), asRoot(injected));
  run(
    `node ${cli} scaffold ${work}/main.ddd -o ${work}/out && node ${cli} generate system ${work}/main.ddd -o ${work}/out`,
    repoRoot,
  );
  return path.join(work, "out", "web");
}

/** The mocked `GET /api/jobs/:id` body: the minimal value the reference
 *  OpenAPI document accepts for `Job`, read from the generate run that built `project`. */
function jobBodyFor(project: string): string {
  const contracts = path.join(path.dirname(project), "contracts");
  const docs = fs.readdirSync(contracts).filter((f) => f.endsWith(".openapi.json"));
  if (docs.length !== 1) throw new Error(`expected one contracts/*.openapi.json, got ${docs}`);
  const spec = JSON.parse(
    fs.readFileSync(path.join(contracts, docs[0] as string), "utf-8"),
  ) as WireOpenApiDocument;
  return JSON.stringify(sampleWireBody(spec, "Job"));
}

/** Copy the shared gate spec into the project's e2e/ dir, install it + a
 *  chromium browser, and run ONLY that spec against the running server, without
 *  the job-page cases where the ui has no job page.  The
 *  JSX frontends emit an `e2e/` harness (fixtures.ts + playwright.config);
 *  Angular doesn't, so synthesize a minimal one when missing. */
function runGateSpec(project: string, baseUrl: string, hasJobPage: boolean): void {
  const e2e = path.join(project, "e2e");
  if (!fs.existsSync(path.join(e2e, "fixtures.ts"))) {
    fs.mkdirSync(e2e, { recursive: true });
    fs.writeFileSync(
      path.join(e2e, "package.json"),
      JSON.stringify({
        name: "gate-e2e",
        private: true,
        devDependencies: { "@playwright/test": "^1.56.0" },
      }),
    );
    fs.writeFileSync(
      path.join(e2e, "playwright.config.ts"),
      'import { defineConfig, devices } from "@playwright/test";\n' +
        'export default defineConfig({ testDir: ".", testMatch: /.*\\.spec\\.ts$/, ' +
        'use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:4200" }, ' +
        'projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }] });\n',
    );
    fs.writeFileSync(
      path.join(e2e, "fixtures.ts"),
      'export { test, expect } from "@playwright/test";\n',
    );
  }
  fs.copyFileSync(sharedSpec, path.join(e2e, "auth-gate.spec.ts"));
  installGeneratedProject(e2e, { timeout: 900_000 });
  installPlaywrightChromium(e2e);
  const skipJobPage = hasJobPage ? "" : ` --grep-invert "${JOB_PAGE_CASES}"`;
  run(`npx playwright test auth-gate.spec.ts${skipJobPage}`, e2e, {
    E2E_BASE_URL: baseUrl,
    AUTH_GATE_JOB_BODY: jobBodyFor(project),
    // The spec mocks `/auth/me` per role and no backend or IdP runs, so the
    // emitted suite's IdP sign-in (global setup) has nothing to sign in to.
    E2E_SIGN_IN: "off",
  });
}

/** Build the project, start its server (vite preview / static SPA serve) on a
 *  free port, run the shared gate spec against it, then tear the server down. */
async function buildServeTest(
  project: string,
  build: () => void,
  buildArtifact: string,
  serverArgv: (port: number) => string[],
  hasJobPage = false,
): Promise<void> {
  build();
  expect(fs.existsSync(path.join(project, buildArtifact)), "frontend build output").toBe(true);
  const port = await freePort();
  const server = spawn("npx", serverArgv(port), { cwd: project, stdio: "pipe", detached: true });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForServer(baseUrl, 60_000);
    runGateSpec(project, baseUrl, hasJobPage);
  } finally {
    if (server.pid !== undefined) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
  }
}

const vitePreview = (port: number): string[] => [
  "vite",
  "preview",
  "--host",
  "127.0.0.1",
  "--port",
  String(port),
  "--strictPort",
];

describe.skipIf(!ENABLED)("auth UI-gate runtime smoke", () => {
  it("svelte: menu / page-guard gate by role", { timeout: 900_000 }, async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "loom-gate-svelte-"));
    const project = generateAs("svelte", work);
    expect(fs.existsSync(path.join(project, "svelte.config.js")), "svelte project emitted").toBe(
      true,
    );
    installGeneratedProject(project, { timeout: 900_000 });
    run("npx svelte-kit sync", project);
    await buildServeTest(project, () => run("npx vite build", project), "build", vitePreview);
  });

  // react + vue are plain Vite SPAs — same `vite preview` of the `dist/`
  // build, no svelte-kit sync.  Only react has the job page, so only it runs the
  // operation-button cases.
  for (const [fw, gates] of [
    ["vue", "menu / page-guard"],
    ["react", "menu / page-guard / op-button"],
  ] as const) {
    it(`${fw}: ${gates} gate by role`, { timeout: 900_000 }, async () => {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), `loom-gate-${fw}-`));
      const project = generateAs(fw, work);
      expect(fs.existsSync(path.join(project, "vite.config.ts")), `${fw} project emitted`).toBe(
        true,
      );
      installGeneratedProject(project, { timeout: 900_000 });
      await buildServeTest(
        project,
        () => run("npx vite build", project),
        "dist",
        vitePreview,
        fw === "react",
      );
    });
  }

  // Angular: `ng build` → dist/browser, served as a SPA (serve -s falls back to
  // index.html for client routes).  No emitted e2e/ harness — runGateSpec
  // synthesizes one.  NB: the Angular CLI requires
  // Node >= 22.22.3; on an older patch the `ng build` step fails the version
  // gate (CI runs a current Node, so this leg is green there).
  it("angular: menu / page-guard gate by role", { timeout: 900_000 }, async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "loom-gate-angular-"));
    const project = generateAs("angular", work);
    expect(fs.existsSync(path.join(project, "angular.json")), "angular project emitted").toBe(true);
    installGeneratedProject(project, { timeout: 900_000 });
    await buildServeTest(
      project,
      () => run("npx ng build", project),
      path.join("dist", "browser", "index.html"),
      (port) => ["serve", "-s", path.join("dist", "browser"), "-l", String(port)],
    );
  });
});

// ---------------------------------------------------------------------------
// Phoenix (LiveView) leg — server-rendered gate, separate mechanics.
//
// The JSX frontends above evaluate `currentUser.role === …` CLIENT-side (vite
// preview + Playwright mocking /auth/me).  Phoenix renders the gate
// SERVER-side: the sidebar wraps the admin/super links in
// `<%= if @current_user.role == "…" do %>` and each gated LiveView's
// handle_params redirects a non-matching role.  So this leg boots the actual
// generated Phoenix/Ash app and asserts the dead-render HTML over plain HTTP —
// no browser, no Playwright.
//
// Boot path (the in-sandbox recipe, mirroring generated-elixir-vanilla-build):
//   docker (hexpm/elixir) + LOOM_HEX_MIRROR (hex.pm via the loopback TLS mirror)
//   + a postgres:16 sidecar + `mix deps.get / ecto.create / ecto.migrate /
//   phx.server` on :4000, then curl from the host (--network host).
//
// The app signs its caller in through the emulated identity provider, which
// answers as one admin without a login page: `signIn()` follows the generated
// login redirects and keeps the session cookie they set.
//
// With the one fixed admin identity this proves BOTH gate branches per site:
//   GET /public → 200, sidebar shows nav-public + nav-admin (admin sees admin
//                 link) but NOT nav-super (admin is not superadmin);
//   GET /admin  → 200, renders "Admin Area", not the deny path;
//   GET /super  → 302 to "/" (the page-guard redirects a non-superadmin — the
//                 server-render equivalent of the JSX "forbidden" stub).
//
// Opt-in (LOOM_AUTH_GATE_E2E) AND skipped unless docker + LOOM_HEX_MIRROR are
// available — the same prerequisites the elixir-ash compile gate guards on.
// ---------------------------------------------------------------------------

const phoenixFixture = path.join(here, "fixtures", "auth-gate-e2e", "auth-gate-phoenix.ddd");
const ELIXIR_IMAGE = "hexpm/elixir:1.17.2-erlang-27.0.1-debian-bookworm-20240722-slim";

// The native-mix boot needs hex.pm reachable from the container.  In this
// sandbox that means LOOM_HEX_MIRROR=1 (the loopback TLS mirror) — without it
// `mix deps.get` can't fetch through the fingerprinting proxy, so skip rather
// than hang.  (CI runners with direct hex access would set neither and use the
// compose gate instead; this leg is the in-sandbox runtime proof.)
const PHX_RUN = ENABLED && process.env.LOOM_HEX_MIRROR === "1" && dockerAvailable();

describe.skipIf(!PHX_RUN)("auth UI-gate runtime smoke (phoenix / server-rendered)", () => {
  let mirror: HexMirror | undefined;
  let workDir = "";
  let projDir = "";
  const pgName = `loom-gate-pg-${process.pid}`;
  const phxName = `loom-gate-phx-${process.pid}`;
  let phxLog = "";
  const APP = "http://localhost:4000";
  let issuer: Awaited<ReturnType<typeof startIssuer>> | undefined;

  /** Follow the generated login redirects; the cookie header of the session. */
  async function signIn(): Promise<string> {
    const jar = new Map<string, string>();
    const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    let url = `${APP}/api/auth/login`;
    for (let hop = 0; hop < 10; hop++) {
      const res = await fetch(url, { redirect: "manual", headers: { cookie: cookie() } });
      for (const set of res.headers.getSetCookie()) {
        const [pair] = set.split(";");
        const at = pair.indexOf("=");
        jar.set(pair.slice(0, at), pair.slice(at + 1));
      }
      const next = res.headers.get("location");
      if (next === null) throw new Error(`sign-in stopped at ${url}: ${res.status}`);
      url = new URL(next, url).href;
      if (url === `${APP}/`) return cookie();
    }
    throw new Error("sign-in did not finish in 10 redirects");
  }

  function sh(cmd: string, opts: Parameters<typeof execSync>[1] = {}): string {
    return execSync(cmd, { encoding: "utf-8", timeout: 900_000, ...opts }) as string;
  }

  /** Tail the phoenix server log (captured to a file) for failure triage. */
  function serverLogs(): string {
    try {
      const lines = fs.readFileSync(phxLog, "utf-8").split("\n");
      return lines.slice(-120).join("\n");
    } catch {
      return "(no phoenix log captured)";
    }
  }

  async function pollHttp(url: string, ok: (code: number) => boolean, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    let last = "never reached";
    while (Date.now() < deadline) {
      try {
        const res = await fetch(url);
        if (ok(res.status)) return;
        last = `status ${res.status}`;
      } catch (e) {
        last = String(e);
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
    throw new Error(`${url} not ready within ${timeoutMs}ms (${last})\n${serverLogs()}`);
  }

  beforeAll(async () => {
    mirror = await startHexMirror();
    if (!mirror) throw new Error("LOOM_HEX_MIRROR mirror failed to start");

    // 1. Generate the Phoenix project.
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-gate-phoenix-"));
    sh(
      `node ${cli} scaffold ${phoenixFixture} -o ${workDir}/out && node ${cli} generate system ${phoenixFixture} -o ${workDir}/out`,
      {
        cwd: repoRoot,
        stdio: "pipe",
      },
    );
    projDir = path.join(workDir, "out", "phoenix_app");
    expect(fs.existsSync(path.join(projDir, "mix.exs")), "phoenix project emitted").toBe(true);

    // 2. Postgres sidecar on the host (the app's dev default is
    //    postgres:postgres@localhost:5432/phoenix_app_dev; --network host below
    //    lets the container reach it on localhost).
    try {
      execSync(`docker rm -f ${pgName}`, { stdio: "ignore" });
    } catch {
      /* no stale container */
    }
    sh(
      `docker run -d --name ${pgName} -e POSTGRES_USER=postgres ` +
        `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=phoenix_app_dev ` +
        `-p 5432:5432 postgres:16`,
      { stdio: "pipe" },
    );
    for (let i = 0; i < 60; i++) {
      try {
        sh(`docker exec ${pgName} pg_isready -U postgres`, { stdio: "ignore" });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 1_000));
      }
    }

    const dockerArgs = mirror.dockerArgs.join(" ");
    const shellPrefix = mirror.shellPrefix;
    const dbUrl = "ecto://postgres:postgres@localhost:5432/phoenix_app_dev";

    // 3. Fetch deps + create/migrate the DB + boot phx.server (background),
    //    inside the elixir image with the hex mirror's docker args + shell
    //    prefix, trusting the emulated identity provider.
    issuer = await startIssuer({
      personas: [
        {
          username: "admin",
          claims: { sub: "00000000-0000-4000-8000-0000000000aa", role: "admin" },
        },
      ],
      autoLogin: "admin",
      audience: "loom-gate",
    });
    const signInEnv = {
      ...issuer.env,
      OIDC_REDIRECT_URI: `${APP}/api/auth/callback`,
      OIDC_POST_LOGIN_REDIRECT: `${APP}/`,
      SECURE_TRANSPORT: "off",
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    };
    phxLog = path.join(workDir, "phx.log");
    const bootCmd =
      `${shellPrefix}${mixLocalInstall()} && ` +
      `${mixDepsGet()} && mix ecto.create && mix ecto.migrate && ` +
      `mix phx.server`;
    const dockerRun = [
      "docker",
      "run",
      "--rm",
      `--name ${phxName}`,
      dockerArgs,
      `-v ${projDir}:/app`,
      "-w /app",
      "-e MIX_ENV=dev",
      "-e PORT=4000",
      `-e DATABASE_URL=${dbUrl}`,
      ...Object.entries(signInEnv).map(([k, v]) => `-e '${k}=${v}'`),
      ELIXIR_IMAGE,
      `bash -c '${bootCmd}'`,
    ].join(" ");
    const out = fs.openSync(phxLog, "w");
    spawn("bash", ["-c", dockerRun], { stdio: ["ignore", out, out], detached: true }).unref();

    // 6. Wait for the server (dep compile is heavy cold — generous window).
    await pollHttp("http://localhost:4000/health", (c) => c === 200, 720_000);
  }, 900_000);

  afterAll(() => {
    for (const name of [phxName, pgName]) {
      try {
        execSync(`docker rm -f ${name}`, { stdio: "ignore" });
      } catch {
        /* ignore */
      }
    }
    mirror?.stop();
    void issuer?.stop();
    if (workDir) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }, 120_000);

  it("phoenix: server-rendered menu + page-guard gate by role", { timeout: 120_000 }, async () => {
    try {
      const headers = { cookie: await signIn() };
      const pub = await fetch(`${APP}/public`, { headers });
      expect(pub.status, "/public renders for the signed-in admin").toBe(200);
      const pubHtml = await pub.text();
      // Sidebar shows the admin link but hides the super link — both gate
      // branches in one render (admin sees admin, admin is not superadmin).
      expect(pubHtml).toContain('data-testid="nav-public"');
      expect(pubHtml).toContain('data-testid="nav-admin"');
      expect(pubHtml).not.toContain('data-testid="nav-super"');

      // /admin — the page-guard ALLOWS admin: renders the page, no redirect.
      const adm = await fetch(`${APP}/admin`, { headers });
      expect(adm.status).toBe(200);
      expect(await adm.text()).toContain("Admin Area");

      // /super — the page-guard DENIES a non-superadmin: 302 back to "/".
      const sup = await fetch(`${APP}/super`, { headers, redirect: "manual" });
      expect(sup.status).toBe(302);
      expect(sup.headers.get("location")).toBe("/");
    } catch (err) {
      console.error(
        `\n===== phoenix server logs =====\n${serverLogs()}\n===============================\n`,
      );
      throw err;
    }
  });
});
