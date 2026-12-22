import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { declareRunPrecondition } from "./support/run-precondition.js";

// ---------------------------------------------------------------------------
// FULL-COMPOSE OIDC runtime e2e (D-AUTH-OIDC).  Where the native suites
// (auth-oidc-e2e / auth-oidc-dotnet-e2e) run the generated backend on the
// HOST against a dockerized Keycloak, this one boots the generated
// `docker-compose.yml` *as-is* — the turnkey `docker compose up` a user
// gets — so the generated compose wiring itself is under test: the
// containerized backend's `build: ./api`, the `host.docker.internal`
// extra_hosts / KC_HOSTNAME bridge, depends_on health gating, and the OIDC
// env block.  The test then gets a real token for the seeded `demo` user
// and asserts the backend (inside its container) validates it against
// Keycloak (reached over host.docker.internal) and maps the claims.
//
// This is the integration the native suites can't reach: there the backend
// talks to Keycloak over plain localhost; here it's the cross-container
// host-gateway path the emitted compose actually ships.
//
// Opt-in via LOOM_AUTH_E2E_COMPOSE=1; needs docker + the compose plugin and
// the ability to BUILD the backend image (in-container package egress) — so
// this is effectively a CI-only gate (the dev sandbox blocks container
// registry egress; the inner build would hang on `npm install`).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");
const fixture = path.join(here, "fixtures", "auth-oidc-e2e.ddd");

const ENABLED = process.env.LOOM_AUTH_E2E_COMPOSE === "1";

function hasComposeDocker(): boolean {
  try {
    execSync("docker compose version", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const RUN = declareRunPrecondition({
  suite: "auth OIDC e2e (compose)",
  gate: "LOOM_AUTH_E2E_COMPOSE=1",
  enabled: ENABLED,
  requirements: [{ name: "a reachable docker daemon with compose", ok: hasComposeDocker() }],
});

// The generated compose pins host ports (the turnkey defaults): the Hono
// backend on 3000, Keycloak on 8081 with issuer host.docker.internal:8081.
const API_BASE = "http://localhost:3000";
const KC_BASE = "http://localhost:8081";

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
  "auth OIDC e2e (full compose): turnkey stack (LOOM_AUTH_E2E_COMPOSE=1)",
  () => {
    let outDir = "";

    function composeLogs(): string {
      try {
        return execSync("docker compose logs --no-color --tail=200", {
          cwd: outDir,
          encoding: "utf8",
        });
      } catch {
        return "(could not capture compose logs)";
      }
    }

    beforeAll(async () => {
      outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-auth-compose-e2e-"));
      execSync(
        `node ${cli} scaffold ${fixture} -o ${outDir} && node ${cli} generate system ${fixture} -o ${outDir}`,
        { stdio: "inherit" },
      );

      // Boot the WHOLE generated stack — db + keycloak + the containerized
      // backend (built from ./api).  `--build` forces a fresh image so the
      // emitted Dockerfile is exercised; `--wait` blocks on the compose
      // healthchecks (db pg_isready + api /ready), so a return here means the
      // backend is already up and the host.docker.internal bridge resolved.
      execSync("docker compose up -d --build --wait", {
        cwd: outDir,
        stdio: "inherit",
        timeout: 540_000,
      });

      // The compose `--wait` gates db + api health, but Keycloak has no
      // healthcheck (started, not healthy) — wait on its discovery doc here.
      await pollUntil(
        async () => (await fetch(`${KC_BASE}/realms/helpdesk/.well-known/openid-configuration`)).ok,
        180_000,
        "keycloak discovery",
      );
      await pollUntil(
        async () => {
          const r = await fetch(`${API_BASE}/health`);
          return r.ok && ((await r.json()) as { status?: string }).status === "ok";
        },
        60_000,
        "backend /health",
      );
    }, 800_000);

    afterAll(() => {
      if (outDir) {
        try {
          execSync("docker compose down -v", { cwd: outDir, stdio: "ignore", timeout: 120_000 });
        } catch {
          /* ignore */
        }
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 180_000);

    async function passwordGrantToken(): Promise<string> {
      const body = new URLSearchParams({
        grant_type: "password",
        client_id: "helpdesk-app",
        username: "demo",
        password: "demo",
        scope: "openid",
      });
      const r = await fetch(`${KC_BASE}/realms/helpdesk/protocol/openid-connect/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!r.ok) throw new Error(`token grant failed: ${r.status} ${await r.text()}`);
      const json = (await r.json()) as { access_token?: string };
      if (!json.access_token) throw new Error("token grant returned no access_token");
      return json.access_token;
    }

    it("the compose-booted backend validates a real Keycloak token over host.docker.internal", async () => {
      try {
        // Unauthenticated → 401 (middleware + verifier reject).
        expect((await fetch(`${API_BASE}/api/tickets`)).status).toBe(401);

        const token = await passwordGrantToken();
        const bearer = { authorization: `Bearer ${token}` };

        // Authenticated → 200.  The backend (in its container) validated the
        // token against Keycloak's JWKS reached over host.docker.internal —
        // the cross-container bridge the generated compose wires.
        expect((await fetch(`${API_BASE}/api/tickets`, { headers: bearer })).status).toBe(200);

        // /auth/me projects the verified claims: id ← sub, roles ←
        // realm_access.roles (dotted), email ← email.
        const me = await fetch(`${API_BASE}/api/auth/me`, { headers: bearer });
        expect(me.status).toBe(200);
        const user = (await me.json()) as { id?: string; roles?: string[]; email?: string };
        expect(user.id).toBeTruthy();
        expect(user.roles).toContain("agent");
        expect(user.email).toBe("demo@example.com");

        // A forged token is rejected (signature fails against the JWKS).
        expect(
          (
            await fetch(`${API_BASE}/api/auth/me`, {
              headers: { authorization: "Bearer not.a.token" },
            })
          ).status,
        ).toBe(401);

        // --- Negative-authz runtime gate (M-T3.13): the emitted `requires`
        // filter must ENFORCE at runtime, not merely compile.  The demo user's
        // realm roles are [user, agent] (no admin), so the two gated reads split:
        // Authorized (role present) → 200 — the gate-satisfied control that
        // proves the gate isn't always-deny.
        expect((await fetch(`${API_BASE}/api/tickets`, { headers: bearer })).status).toBe(200);
        // Authenticated but UNauthorized (role absent) → 403 — the deny half; a
        // forgetful backend emitting a no-op gate would return 200 here.
        expect(
          (await fetch(`${API_BASE}/api/projections/admin_scoped`, { headers: bearer })).status,
        ).toBe(403);
        // Unauthenticated hitting the gated route → 401 (authn precedes authz;
        // the unscoped call is rejected before the gate is even reached).
        expect((await fetch(`${API_BASE}/api/projections/admin_scoped`)).status).toBe(401);

        // --- Realtime stream authentication (M-T4.12), the two plan rules
        // (src/ir/util/realtime-rooms.ts) exercised against the live backend.
        //
        // RULE 1 — the SSE route inherits the deployable's auth mode: it is on
        // no bypass list, so an uncredentialed stream is 401'd like any read.
        expect((await fetch(`${API_BASE}/api/realtime/events`)).status).toBe(401);

        // RULE 2 — it authenticates by the HttpOnly `session` cookie, which is
        // the ONLY credential a browser `EventSource` can present (it cannot
        // set an Authorization header by construction), and is what the emitted
        // client's `withCredentials: true` attaches.  A header-only verifier —
        // which is what node shipped — 401s here, so no generated SPA could
        // connect on any `auth: required` deployable.
        const cookie = { cookie: `session=${token}` };
        const meByCookie = await fetch(`${API_BASE}/api/auth/me`, { headers: cookie });
        expect(meByCookie.status).toBe(200);
        expect(((await meByCookie.json()) as { roles?: string[] }).roles).toContain("agent");

        // …and the stream itself opens on that same cookie.  Abort as soon as
        // the headers land — an SSE response never completes.
        const streamAbort = new AbortController();
        try {
          const stream = await fetch(`${API_BASE}/api/realtime/events`, {
            headers: cookie,
            signal: streamAbort.signal,
          });
          expect(stream.status).toBe(200);
          expect(stream.headers.get("content-type") ?? "").toContain("text/event-stream");
        } finally {
          streamAbort.abort();
        }
      } catch (err) {
        console.error(`\n===== compose logs =====\n${composeLogs()}\n========================\n`);
        throw err;
      }
    }, 60_000);
  },
);

// The realm of a model with a role catalogue lets a person register.  Only
// Keycloak boots here (no backend image): what is under test is that a
// registered user's token carries every claim the verifier requires, which the
// user has no attribute for and takes from the realm's default group.
describe.skipIf(!RUN)("dev realm self-registration (full compose)", () => {
  let outDir = "";
  const REALM = `${KC_BASE}/realms/dev_realm`;

  beforeAll(async () => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dev-realm-"));
    const model = path.join(here, "fixtures", "dev-realm-registration.ddd");
    execSync(`node ${cli} generate system ${model} -o ${outDir}`, { stdio: "inherit" });
    execSync("docker compose up -d keycloak", { cwd: outDir, stdio: "inherit", timeout: 300_000 });
    await pollUntil(
      async () => (await fetch(`${REALM}/.well-known/openid-configuration`)).ok,
      180_000,
      "keycloak discovery",
    );
  }, 500_000);

  afterAll(() => {
    if (!outDir) return;
    try {
      execSync("docker compose down -v", { cwd: outDir, stdio: "ignore", timeout: 120_000 });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 180_000);

  /** Fill Keycloak's registration form as a browser would. */
  async function register(username: string, password: string): Promise<void> {
    const jar = new Map<string, string>();
    // Keycloak links to its public hostname, which only containers resolve.
    const local = (url: string) =>
      url.replaceAll("&amp;", "&").replace(/^https?:\/\/[^/]+/, KC_BASE);
    const send = async (url: string, init: RequestInit = {}): Promise<Response> => {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(local(url), {
        ...init,
        redirect: "manual",
        headers: { ...(init.headers as Record<string, string>), cookie },
      });
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const at = pair!.indexOf("=");
        jar.set(pair!.slice(0, at), pair!.slice(at + 1));
      }
      return res;
    };
    const authorize = new URLSearchParams({
      client_id: "dev_realm-app",
      response_type: "code",
      redirect_uri: "http://localhost:3000/api/auth/callback",
      scope: "openid",
    });
    const login = await (await send(`${REALM}/protocol/openid-connect/auth?${authorize}`)).text();
    const link = /href="([^"]*login-actions\/registration[^"]*)"/.exec(login)?.[1];
    expect(link, "the login page offers registration").toBeTruthy();
    const form = await (await send(new URL(link!.replaceAll("&amp;", "&"), KC_BASE).href)).text();
    const action = /action="([^"]+)"/.exec(form)?.[1];
    expect(action, "the registration form posts somewhere").toBeTruthy();
    const done = await send(action!, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        username,
        password,
        "password-confirm": password,
        email: `${username}@example.com`,
        firstName: "Self",
        lastName: "Registered",
      }),
    });
    // A refused form re-renders (200); an accepted one redirects with a code.
    expect(done.status, await done.clone().text()).toBe(302);
    expect(done.headers.get("location")).toContain("code=");
  }

  it("a registered user's token carries the required claims and no authority", async () => {
    await register("newcomer", "newcomer-pw-1");
    const r = await fetch(`${REALM}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "dev_realm-app",
        username: "newcomer",
        password: "newcomer-pw-1",
        scope: "openid",
      }),
    });
    expect(r.status, await r.clone().text()).toBe(200);
    const { access_token } = (await r.json()) as { access_token: string };
    const claims = JSON.parse(
      Buffer.from(access_token.split(".")[1]!, "base64url").toString(),
    ) as Record<string, unknown>;
    expect(claims.tenantId).toBe("00000000-0000-4000-8000-00000000de40");
    expect(claims.role).toBe("none");
    expect(claims.permissions).toBeUndefined();
  }, 60_000);
});
