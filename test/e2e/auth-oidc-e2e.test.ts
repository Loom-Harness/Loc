// Gate for D-AUTH-OIDC (docs/decisions).
import { type ChildProcess, execSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectAudienceEnforced } from "./support/audience-probe.js";
import { hasDocker } from "./support/docker-probe.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { expectEveryPathSpellingGated } from "./support/path-spelling-probe.js";
import { declareRunPrecondition } from "./support/run-precondition.js";

// ---------------------------------------------------------------------------
// OIDC runtime e2e (D-AUTH-OIDC).  Boots a REAL Keycloak (the bundled dev
// realm import from Phase 3) + postgres in docker, runs the generated Hono
// backend natively, gets a real token for the seeded `demo` user via the
// password grant, and asserts the generated OidcUserVerifier validates it
// (JWKS signature + iss/exp) and projects the configured claims onto User
// — including the dotted `realm_access.roles` path.  This is the runtime
// verification the compile-only Hono / .NET OIDC gates couldn't give.
//
// The backend runs natively (host `tsx`) rather than via the generated
// docker image so the suite doesn't depend on in-container npm egress —
// same pattern as the observability-events e2e.  Keycloak / postgres are
// pulled images (no build).  Opt-in via LOOM_AUTH_E2E=1; needs docker.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");
const fixture = path.join(here, "fixtures", "auth-oidc-e2e.ddd");

const ENABLED = process.env.LOOM_AUTH_E2E === "1";

const RUN = declareRunPrecondition({
  suite: "auth OIDC e2e",
  gate: "LOOM_AUTH_E2E=1",
  enabled: ENABLED,
  requirements: [{ name: "a reachable docker daemon", ok: hasDocker() }],
});

/** A browser as far as redirects and cookies go: one jar for the app and the
 *  provider, which share the host name.  A cookie's path decides what is sent. */
function makeBrowser() {
  const jar = new Map<string, { value: string; path: string }>();
  const send = async (url: string | URL, init: RequestInit = {}): Promise<Response> => {
    const { port, pathname } = new URL(url);
    const cookie = [...jar]
      .filter(([k, v]) => k.startsWith(`${port} `) && pathname.startsWith(v.path))
      .map(([k, v]) => `${k.slice(port.length + 1)}=${v.value}`)
      .join("; ");
    const headers = { ...(init.headers as Record<string, string>), cookie };
    const res = await fetch(url, { ...init, headers, redirect: "manual" });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(/;\s*/);
      const [name, value] = [pair!.split("=")[0]!, pair!.slice(pair!.indexOf("=") + 1)];
      const attr = (n: string) =>
        attrs.find((a) => a.toLowerCase().startsWith(`${n}=`))?.slice(n.length + 1);
      if (attr("max-age") === "0") jar.delete(`${port} ${name}`);
      else jar.set(`${port} ${name}`, { value, path: attr("path") ?? "/" });
    }
    return res;
  };
  /** Follow redirects until a page or an address `stop` accepts. */
  const open = async (url: string, stop: (u: string) => boolean = () => false) => {
    let at = url;
    for (let i = 0; i < 10; i++) {
      if (stop(at)) return { url: at, body: "" };
      const res = await send(at);
      const to = res.headers.get("location");
      if (!to) return { url: at, body: await res.text() };
      at = new URL(to, at).toString();
    }
    throw new Error(`too many redirects at ${at}`);
  };
  const cookies = (port: string) =>
    [...jar.keys()].filter((k) => k.startsWith(`${port} `)).map((k) => k.slice(port.length + 1));
  return { send, open, cookies };
}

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

describe.skipIf(!RUN)("auth OIDC e2e: real Keycloak token flow (LOOM_AUTH_E2E=1)", () => {
  let outDir = "";
  let backend: ChildProcess | undefined;
  let startBackend: (port: number, extraEnv: Record<string, string>) => ChildProcess = () => {
    throw new Error("startBackend used before beforeAll");
  };
  let backendLog = "";
  const pgName = `loom-auth-pg-${process.pid}`;
  const kcName = `loom-auth-kc-${process.pid}`;
  let apiBase = "";
  let kcBase = "";

  beforeAll(async () => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-auth-e2e-"));
    execSync(
      `node ${cli} scaffold ${fixture} -o ${outDir} && node ${cli} generate system ${fixture} -o ${outDir}`,
      { stdio: "inherit" },
    );
    const apiDir = path.join(outDir, "api");
    installGeneratedProject(apiDir, { timeout: 240_000 });

    const pgPort = await freePort();
    const kcPort = await freePort();
    const apiPort = await freePort();
    apiBase = `http://localhost:${apiPort}`;
    kcBase = `http://localhost:${kcPort}`;

    // Postgres (the backend migrates at boot) + Keycloak (the bundled dev
    // realm import).  KC_HOSTNAME pins the issuer/endpoints to the same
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
    // project with one env var changed (CR1-b / P0-4) — env is fixed at boot,
    // so the check cannot be exercised against the primary.
    startBackend = (port, extraEnv) =>
      spawn("npx", ["tsx", "host/index.ts"], {
        cwd: apiDir,
        env: {
          ...process.env,
          PORT: String(port),
          DATABASE_URL: `postgres://postgres:postgres@localhost:${pgPort}/api`,
          OIDC_ISSUER: `${kcBase}/realms/helpdesk`,
          OIDC_CLIENT_ID: "helpdesk-app",
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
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
      60_000,
      "backend /health",
    );
  }, 600_000);

  afterAll(() => {
    if (backend?.pid) {
      try {
        backend.kill("SIGKILL");
      } catch {
        /* ignore */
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

  it("the generated OIDC verifier validates a real Keycloak token + maps claims", async () => {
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

      // --- Negative-authz runtime gate (M-T3.13): the emitted `requires` filter
      // must ENFORCE at runtime, not merely compile.  The demo user's realm
      // roles are [user, agent] (no admin), so the two gated reads split:
      // Authorized (role present) → 200 — the gate-satisfied control that proves
      // the gate isn't always-deny.
      expect((await fetch(`${apiBase}/api/tickets`, { headers: bearer })).status).toBe(200);
      // Authenticated but UNauthorized (role absent) → 403 — the deny half; a
      // forgetful backend emitting a no-op gate would return 200 here.
      expect(
        (await fetch(`${apiBase}/api/projections/admin_scoped`, { headers: bearer })).status,
      ).toBe(403);
      // Unauthenticated hitting the gated route → 401 (authn precedes authz; the
      // unscoped call is rejected before the gate is even reached).
      expect((await fetch(`${apiBase}/api/projections/admin_scoped`)).status).toBe(401);
      // The gate decides on the path the router dispatches: no encoded,
      // parameterised or dot-segmented spelling of a protected route (or of a
      // bypass prefix) reaches a handler without credentials.
      await expectEveryPathSpellingGated(apiBase, "tickets");

      // --- Realtime stream authentication (M-T4.12), the two rules the shared
      // realtime plan states (src/ir/util/realtime-rooms.ts), run against the
      // live backend.  Before this landed, the emitted SPA opened a BARE
      // `new EventSource(...)` and node's verifier read only the Authorization
      // header — so the stream 401'd on every `auth: required` deployable and
      // nothing in the suite noticed.
      //
      // RULE 1 — the SSE route inherits the deployable's auth mode: it is on no
      // bypass list, so an uncredentialed stream is rejected like any read.
      expect((await fetch(`${apiBase}/api/realtime/events`)).status).toBe(401);

      // RULE 2 — it authenticates by the HttpOnly `session` cookie, the ONLY
      // credential a browser `EventSource` can present (it cannot set a header
      // by construction), and exactly what the emitted client's
      // `withCredentials: true` attaches.
      const cookie = { cookie: `session=${token}` };
      const meByCookie = await fetch(`${apiBase}/api/auth/me`, { headers: cookie });
      expect(meByCookie.status).toBe(200);
      expect(((await meByCookie.json()) as { roles?: string[] }).roles).toContain("agent");

      // …and the stream opens on that same cookie.  Abort once the headers
      // land — an SSE response never completes on its own.
      const streamAbort = new AbortController();
      try {
        const stream = await fetch(`${apiBase}/api/realtime/events`, {
          headers: cookie,
          signal: streamAbort.signal,
        });
        expect(stream.status).toBe(200);
        expect(stream.headers.get("content-type") ?? "").toContain("text/event-stream");
      } finally {
        streamAbort.abort();
      }

      // --- Audience enforcement (CR1-b / P0-4).  The primary backend above ran
      // with no OIDC_AUDIENCE, so it accepted this token (the 200s above).  node
      // used to emit `{ issuer: ISSUER }` with NO audience term and no env path
      // whenever the `.ddd` declared no `audience:` — so an operator who set
      // OIDC_AUDIENCE in compose got audience isolation on the other four
      // backends and silently none here.  One more instance of the SAME build,
      // one env var changed, and the SAME token must now be rejected.
      await expectAudienceEnforced({ start: startBackend, token, readyTimeoutMs: 60_000 });
    } catch (err) {
      console.error(`\n===== backend log =====\n${backendLog}\n=======================\n`);
      throw err;
    }
  }, 60_000);

  // Signing out has to reach the provider: with only the app's cookies gone,
  // its own session signs the next person at this browser straight back in.
  it.each([
    ["ends the provider's session", true],
    ["asks for the password again when the provider offers no end_session_endpoint", false],
  ])(
    "sign-out %s",
    async (_name, offersEndSession) => {
      const realm = `${kcBase}/realms/helpdesk`;
      // The same Keycloak, behind a discovery document with or without the endpoint.
      // Neither names a revocation endpoint: Keycloak ends the session when a
      // refresh token is revoked, which another provider need not do.
      const discovery = createServer(async (_req, res) => {
        const doc = (await (
          await fetch(`${realm}/.well-known/openid-configuration`)
        ).json()) as Record<string, unknown>;
        delete doc.revocation_endpoint;
        if (!offersEndSession) delete doc.end_session_endpoint;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(doc));
      });
      await new Promise<void>((resolve) => discovery.listen(0, "127.0.0.1", resolve));
      const issuer = `http://127.0.0.1:${(discovery.address() as net.AddressInfo).port}`;
      const port = await freePort();
      const app = `http://localhost:${port}`;
      const instance = startBackend(port, {
        OIDC_ISSUER: issuer,
        OIDC_REDIRECT_URI: `${app}/api/auth/callback`,
        OIDC_POST_LOGIN_REDIRECT: `${app}/signed-in`,
        SECURE_TRANSPORT: "false",
      });
      try {
        await pollUntil(async () => (await fetch(`${app}/health`)).ok, 60_000, "backend /health");
        const browser = makeBrowser();
        const home = (u: string) => u.startsWith(`${app}/signed-in`);
        const login = `${app}/api/auth/login`;
        const isLoginPage = (body: string) => body.includes('id="kc-form-login"');

        const page = await browser.open(login);
        expect(isLoginPage(page.body), page.url).toBe(true);
        const action = /action="([^"]+)"/.exec(page.body)![1]!.replaceAll("&amp;", "&");
        const submitted = await browser.send(action, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ username: "demo", password: "demo" }).toString(),
        });
        expect((await browser.open(submitted.headers.get("location")!, home)).url).toBe(
          `${app}/signed-in`,
        );
        expect(browser.cookies(String(port))).toEqual(
          expect.arrayContaining(["session", "refresh", "id_token"]),
        );

        // The control: while the provider's session lives, signing in asks nothing.
        expect(home((await browser.open(login, home)).url)).toBe(true);

        // Sign out, through the provider where it offers that, and back to the app
        // without a question.
        const out = await browser.open(`${app}/api/auth/logout`, home);
        expect(out.url, out.body.slice(0, 300)).toBe(`${app}/signed-in`);
        expect(browser.cookies(String(port))).toEqual(offersEndSession ? [] : ["ask_again"]);

        const again = await browser.open(login, home);
        expect(isLoginPage(again.body), again.url).toBe(true);
        expect(
          new URL((await browser.send(login)).headers.get("location")!).searchParams.get("prompt"),
        ).toBe(offersEndSession ? null : "login");
      } finally {
        if (instance.pid) process.kill(-instance.pid, "SIGKILL");
        discovery.close();
        discovery.closeAllConnections();
      }
    },
    120_000,
  );
});
