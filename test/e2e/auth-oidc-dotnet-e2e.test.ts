import { type ChildProcess, execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectAudienceEnforced } from "./support/audience-probe.js";
import { hasDocker } from "./support/docker-probe.js";
import { declareRunPrecondition } from "./support/run-precondition.js";

// ---------------------------------------------------------------------------
// OIDC runtime e2e on the .NET backend (D-AUTH-OIDC).  The .NET sibling of
// auth-oidc-e2e.test.ts (Hono): boots a REAL Keycloak (the bundled dev realm
// import from Phase 3) + postgres in docker, runs the generated .NET backend
// natively (`dotnet run`), gets a real token for the seeded `demo` user via
// the password grant, and asserts the generated OidcUserVerifier validates it
// (JWKS signature + iss/exp) and projects the configured claims onto User —
// including the dotted `realm_access.roles` path.  This is the runtime
// verification the compile-only .NET OIDC build gate (`dotnet build
// /warnaserror`) couldn't give.
//
// The backend runs natively (host `dotnet`) rather than via the generated
// docker image so the suite doesn't depend on in-container NuGet egress —
// same pattern as observability-events-dotnet.  Keycloak / postgres are
// pulled images (no build).  Opt-in via LOOM_AUTH_E2E_DOTNET=1; needs docker
// + the .NET SDK 8+.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");
const fixture = path.join(here, "fixtures", "auth-oidc-e2e-dotnet.ddd");

const ENABLED = process.env.LOOM_AUTH_E2E_DOTNET === "1";

function hasDotnet(): boolean {
  try {
    execSync("dotnet --version", { stdio: "pipe", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const RUN = declareRunPrecondition({
  suite: "auth OIDC e2e (.NET)",
  gate: "LOOM_AUTH_E2E_DOTNET=1",
  enabled: ENABLED,
  requirements: [
    { name: "a reachable docker daemon", ok: hasDocker() },
    { name: "the dotnet SDK on PATH", ok: hasDotnet() },
  ],
});

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (typeof addr === "object" && addr) {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close();
        reject(new Error("could not pick a free port"));
      }
    });
  });
}

async function pollUntil(
  fn: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`${label} never ready within ${timeoutMs}ms: ${String(lastError)}`);
}

describe.skipIf(!RUN)(
  "auth OIDC e2e (.NET): real Keycloak token flow (LOOM_AUTH_E2E_DOTNET=1)",
  () => {
    let outDir = "";
    let apiDir = "";
    let backend: ChildProcess | undefined;
    let startBackend: (port: number, extraEnv: Record<string, string>) => ChildProcess = () => {
      throw new Error("startBackend used before beforeAll");
    };
    let backendLog = "";
    const pgName = `loom-auth-dn-pg-${process.pid}`;
    const kcName = `loom-auth-dn-kc-${process.pid}`;
    let apiBase = "";
    let kcBase = "";

    beforeAll(async () => {
      outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-auth-dn-e2e-"));
      execSync(
        `node ${cli} scaffold ${fixture} -o ${outDir} && node ${cli} generate system ${fixture} -o ${outDir}`,
        { stdio: "inherit" },
      );
      apiDir = path.join(outDir, "api");
      execSync("dotnet restore", { cwd: apiDir, stdio: "inherit", timeout: 300_000 });

      const pgPort = await freePort();
      const kcPort = await freePort();
      const apiPort = await freePort();
      apiBase = `http://127.0.0.1:${apiPort}`;
      kcBase = `http://localhost:${kcPort}`;

      // Postgres (the .NET backend migrates at boot) + Keycloak (the bundled
      // dev realm import).  KC_HOSTNAME pins the issuer/endpoints to the same
      // host-reachable URL the native backend validates against.
      execSync(
        `docker run -d --name ${pgName} -p ${pgPort}:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=api postgres:18-alpine`,
        { stdio: "inherit", timeout: 120_000 },
      );
      execSync(
        `docker run -d --name ${kcName} -p ${kcPort}:8080 ` +
          `-e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin ` +
          `-e KC_HOSTNAME=${kcBase} ` +
          `-v ${path.join(outDir, "keycloak")}:/opt/keycloak/data/import:ro ` +
          `quay.io/keycloak/keycloak:26.0 start-dev --import-realm`,
        { stdio: "inherit", timeout: 180_000 },
      );

      await pollUntil(
        async () => {
          try {
            execSync(`docker exec ${pgName} pg_isready -U postgres`, { stdio: "ignore" });
            return true;
          } catch {
            return false;
          }
        },
        60_000,
        "postgres",
      );
      await pollUntil(
        async () => (await fetch(`${kcBase}/realms/helpdesk/.well-known/openid-configuration`)).ok,
        180_000,
        "keycloak discovery",
      );

      // Hoisted so the audience row can boot a SECOND instance of the same
      // build with one env var changed (CR1-b / P0-4) — env is fixed at boot.
      startBackend = (port, extraEnv) =>
        spawn(
          "dotnet",
          ["run", "--project", "Host/Host.csproj", "--no-restore", "--no-launch-profile"],
          {
            cwd: apiDir,
            env: {
              ...process.env,
              PORT: String(port),
              ASPNETCORE_URLS: `http://127.0.0.1:${port}`,
              ConnectionStrings__Default: `Host=127.0.0.1;Port=${pgPort};Database=api;Username=postgres;Password=postgres`,
              OIDC_ISSUER: `${kcBase}/realms/helpdesk`,
              OIDC_CLIENT_ID: "helpdesk-app",
              ...extraEnv,
            },
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          },
        );
      backend = startBackend(apiPort, {});
      backend.stdout?.on("data", (d: Buffer) => {
        backendLog += d.toString();
      });
      backend.stderr?.on("data", (d: Buffer) => {
        backendLog += d.toString();
      });
      await pollUntil(
        async () => {
          const r = await fetch(`${apiBase}/health`);
          return r.ok && ((await r.json()) as { status?: string }).status === "ok";
        },
        120_000,
        "backend /health",
      );
    }, 600_000);

    afterAll(() => {
      if (backend?.pid) {
        try {
          process.kill(-backend.pid, "SIGKILL");
        } catch {
          try {
            backend.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }
      for (const name of [kcName, pgName]) {
        try {
          execSync(`docker rm -f ${name}`, { stdio: "ignore" });
        } catch {
          /* ignore */
        }
      }
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }, 60_000);

    async function passwordGrantToken(): Promise<string> {
      const body = new URLSearchParams({
        grant_type: "password",
        client_id: "helpdesk-app",
        username: "demo",
        password: "demo",
        scope: "openid",
      });
      const r = await fetch(`${kcBase}/realms/helpdesk/protocol/openid-connect/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!r.ok) throw new Error(`token grant failed: ${r.status} ${await r.text()}`);
      const json = (await r.json()) as { access_token?: string };
      if (!json.access_token) throw new Error("token grant returned no access_token");
      return json.access_token;
    }

    it("the generated .NET OIDC verifier validates a real Keycloak token + maps claims", async () => {
      try {
        // Unauthenticated → 401 (middleware + verifier reject).
        expect((await fetch(`${apiBase}/api/tickets`)).status).toBe(401);

        const token = await passwordGrantToken();
        const bearer = { authorization: `Bearer ${token}` };

        // Authenticated with the real token → 200 (verifier validated it
        // against Keycloak's live JWKS).
        expect((await fetch(`${apiBase}/api/tickets`, { headers: bearer })).status).toBe(200);

        // /auth/me projects the verified claims onto User: id ← sub, the roles
        // array ← realm_access.roles (a dotted path), email ← email.
        const me = await fetch(`${apiBase}/api/auth/me`, { headers: bearer });
        expect(me.status).toBe(200);
        const user = (await me.json()) as { id?: string; roles?: string[]; email?: string };
        expect(user.id).toBeTruthy();
        expect(user.roles).toContain("agent");
        expect(user.email).toBe("demo@example.com");

        // A forged token is rejected (signature fails against the JWKS).
        expect(
          (
            await fetch(`${apiBase}/api/auth/me`, {
              headers: { authorization: "Bearer not.a.token" },
            })
          ).status,
        ).toBe(401);

        // --- Negative-authz runtime gate (M-T3.13): the emitted `requires`
        // filter must ENFORCE at runtime, not merely compile.  The demo user's
        // realm roles are [user, agent] (no admin), so the two gated reads split:
        // Authorized (role present) → 200 — the gate-satisfied control that
        // proves the gate isn't always-deny.
        expect((await fetch(`${apiBase}/api/tickets`, { headers: bearer })).status).toBe(200);
        // Authenticated but UNauthorized (role absent) → 403 — the deny half; a
        // forgetful backend emitting a no-op gate would return 200 here.
        expect(
          (await fetch(`${apiBase}/api/projections/admin_scoped`, { headers: bearer })).status,
        ).toBe(403);
        // Unauthenticated hitting the gated route → 401 (authn precedes authz;
        // the unscoped call is rejected before the gate is even reached).
        expect((await fetch(`${apiBase}/api/projections/admin_scoped`)).status).toBe(401);
        // --- Audience enforcement (CR1-b / P0-4).  The primary backend ran with
        // no OIDC_AUDIENCE, so it accepted this token.  All five backends resolve
        // the audience as "declared value, overridden by OIDC_AUDIENCE, empty =>
        // skip" — this boots one more instance of the SAME build with the
        // variable set to an audience the token cannot carry, and asserts the
        // SAME token is now rejected.  (node emitted no audience term at all
        // before CR1-b; this row is what would have caught that.)
        await expectAudienceEnforced({ start: startBackend, token, readyTimeoutMs: 120_000 });
      } catch (err) {
        console.error(`\n===== backend log =====\n${backendLog}\n=======================\n`);
        throw err;
      }
    }, 60_000);
  },
);
