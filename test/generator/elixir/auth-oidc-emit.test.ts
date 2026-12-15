// Gate for D-AUTH-OIDC (docs/decisions).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { exGet } from "../../_helpers/elixir-layout.js";
import { generateSystemFilesFromProject } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Phoenix OIDC verifier emission (D-AUTH-OIDC).  An `auth { oidc }` block
// makes the generated ApiWeb.Platform.Auth plug a REAL OIDC verifier delegating to
// `ApiWeb.Platform.Auth.Token` (the idiomatic joken + joken_jwks libraries — the Elixir
// analogue of jose createRemoteJWKSet / Nimbus / PyJWKClient / Configuration-
// Manager); it adds the /auth/me probe and pulls {:joken, ...} + {:joken_jwks,
// ...} + :inets/:ssl into mix.exs.  Without an oidc block (auth: required only)
// the plug stays the permissive dev stub — same out-of-the-box behaviour as the
// Hono / .NET dev-stub verifiers.  Compilation of the emitted Elixir is covered
// by the elixir-vanilla-build gate (the vanilla-auth-oidc.ddd fixture); this
// suite pins the generator-level wiring.
// ---------------------------------------------------------------------------

async function build(source: string): Promise<Map<string, string>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-ph-oidc-"));
  const file = path.join(dir, "auth.ddd");
  fs.writeFileSync(file, source);
  return generateSystemFilesFromProject(file);
}

const USER_AUTH = `
  user {
    id: string
    roles: string[]
    email: string
  }`;

// `enforcement: opt` — the fixtures pin auth wiring, not per-member gates, and
// `crudish` members carry no `requires` (denyByDefault would refuse them).
const OIDC_BLOCK = `
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER"), clientId: env("OIDC_CLIENT_ID") }
    claims: { roles: "realm_access.roles", email: "email" }
  }`;

function source(opts: { oidc: boolean }): string {
  return `system Helpdesk {${USER_AUTH}${opts.oidc ? OIDC_BLOCK : ""}
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket with crudish {
        subject: string
        open: bool
      }
      repository Tickets for Ticket { }
    }
  }
  storage primary { type: postgres }
  resource ticketState { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: Support)
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Tickets]
    serves: SupportApi
    dataSources: [ticketState]
    port: 4000
    auth: required
  }
}`;
}

// A phoenixLiveView deployable that also mounts a HEEx `ui:` — so the router
// emits a `live_session` and the `auth: ui` LiveView guard wiring applies.
function sourceWithUi(opts: { oidc: boolean }): string {
  return `system Helpdesk {${USER_AUTH}${opts.oidc ? OIDC_BLOCK : ""}
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket with crudish {
        subject: string
        open: bool
      }
      repository Tickets for Ticket { }
    }
  }
  storage primary { type: postgres }
  resource ticketState { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: Support)
  ui WebApp {
    api Support: SupportApi
    page Home { route: "/" body: Heading { "Home" } }
  }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Tickets]
    serves: SupportApi
    dataSources: [ticketState]
    ui: WebApp { Support: api }
    port: 4000
    auth: required
  }
}`;
}

describe("Phoenix LiveView auth: ui guard (D-AUTH-OIDC, M-T3.5)", () => {
  it("gates the live_session with LiveAuth + seeds the session via BrowserAuth (OIDC)", async () => {
    const files = await build(sourceWithUi({ oidc: true }));
    const router = files.get("api/lib/api_web/router.ex")!;
    // LiveAuth runs FIRST in the on_mount chain (gates), Nav second.
    expect(router).toContain("on_mount: [ApiWeb.LiveAuth, ApiWeb.Nav]");
    // The :browser pipeline seeds the session from the verified cookie.
    expect(router).toContain("plug ApiWeb.Platform.BrowserAuth");
    // The plug module + its session-seeding call.
    const browserAuth = files.get("api/lib/api_web/platform/browser_auth.ex")!;
    expect(browserAuth).toContain("defmodule ApiWeb.Platform.BrowserAuth");
    expect(browserAuth).toContain("ApiWeb.Platform.Auth.session_user(conn)");
    expect(browserAuth).toContain('put_session(conn, "current_user", user)');
    // Auth module exposes session_user/1 (reads + verifies the session cookie).
    expect(files.get("api/lib/api_web/platform/auth.ex")!).toContain("def session_user(conn)");
    // A gated LiveView bounces to the real login handshake, not a bare /login.
    expect(files.get("api/lib/api_web/live_auth.ex")!).toContain(
      'Phoenix.LiveView.redirect(socket, to: "/api/auth/login")',
    );
  });

  it("dev stub: LiveAuth still gates (dev_user fallback), no BrowserAuth plug", async () => {
    const files = await build(sourceWithUi({ oidc: false }));
    const router = files.get("api/lib/api_web/router.ex")!;
    // LiveAuth is wired even for the dev stub (assigns @current_user), but no
    // BrowserAuth plug — the dev_user fallback needs no session seeding.
    expect(router).toContain("on_mount: [ApiWeb.LiveAuth, ApiWeb.Nav]");
    expect(router).not.toContain("plug ApiWeb.Platform.BrowserAuth");
    expect(files.has("api/lib/api_web/platform/browser_auth.ex")).toBe(false);
    // The dev-stub LiveAuth grants the built-in admin rather than redirecting.
    expect(files.get("api/lib/api_web/live_auth.ex")!).toContain("ApiWeb.Platform.Auth.dev_user()");
  });
});

describe("Phoenix OIDC verifier emission", () => {
  it("emits a joken + joken_jwks verifier when an auth { oidc } block is present", async () => {
    const files = await build(source({ oidc: true }));
    const auth = files.get("api/lib/api_web/platform/auth.ex");
    expect(auth, "auth.ex should be emitted").toBeDefined();
    // The plug delegates signature + claim validation to the joken token config
    // (no hand-rolled JOSE.JWT.verify_strict / kid extraction).
    expect(auth!).toContain("ApiWeb.Platform.Auth.Token.verify_and_validate(token)");
    expect(auth!).not.toContain("JOSE.JWT.verify_strict");
    expect(auth!).not.toContain("token_kid");
    // Issuer read at RUNTIME (a module attribute would freeze the empty
    // compile-time env into the release), and PUBLIC so Auth.Token /
    // Auth.JwksStrategy read the same value; OIDC_ISSUER env override wins.
    expect(auth!).toContain('def issuer, do: (System.get_env("OIDC_ISSUER"');
    expect(auth!).not.toContain("DEV STUB");

    // The token config: signature via the JokenJwks hook + iss/exp/nbf(/aud)
    // validators (with a clock-skew leeway).
    const token = files.get("api/lib/api_web/platform/auth/token.ex");
    expect(token, "auth/token.ex should be emitted").toBeDefined();
    expect(token!).toContain("use Joken.Config");
    expect(token!).toContain("add_hook(JokenJwks, strategy: ApiWeb.Platform.Auth.JwksStrategy)");
    expect(token!).toContain(
      'add_claim("iss", nil, fn iss, _claims, _ctx -> iss == ApiWeb.Platform.Auth.issuer()',
    );
    expect(token!).toContain('add_claim("exp"');
    expect(token!).toContain('add_claim("nbf"');
    expect(token!).toContain("@leeway 30");
  });

  // CR1-b / P0-4.  The `aud` path used to be emitted ONLY when the `.ddd`
  // declared an `audience:`, so a model without one produced a Phoenix release
  // with no OIDC_AUDIENCE path at all — python/java/dotnet read that variable
  // regardless, so one model deployed with enforceable audience isolation on
  // three backends and an unenforceable one here.  The check is now always
  // emitted and gated on the RUNTIME value: unset (or `OIDC_AUDIENCE=""`) is
  // still the no-check default, so nothing changes for a stack that sets
  // nothing.
  it("reads OIDC_AUDIENCE even when the .ddd declares no audience:", async () => {
    const files = await build(source({ oidc: true }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).toContain('def audience, do: System.get_env("OIDC_AUDIENCE", "")');
    // …and the presence check the verifier applies when that value is non-empty.
    expect(auth).toContain("and aud_present?(claims)");
    expect(auth).toContain("defp aud_present?(claims) do");

    // The VALUE check lives on the joken token config, likewise unconditional
    // and likewise gated on a non-empty runtime audience().
    const token = files.get("api/lib/api_web/platform/auth/token.ex")!;
    expect(token).toContain('add_claim("aud"');
    expect(token).toContain("expected -> aud |> List.wrap() |> Enum.member?(expected)");
  });

  it("keeps a DECLARED audience: as the env fallback (12-factor, unchanged)", async () => {
    const withAud = source({ oidc: true }).replace(
      'clientId: env("OIDC_CLIENT_ID")',
      'clientId: env("OIDC_CLIENT_ID"), audience: "helpdesk-api"',
    );
    const auth = (await build(withAud)).get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).toContain('def audience, do: System.get_env("OIDC_AUDIENCE", "helpdesk-api")');
  });

  it("owns the JWKS via a joken_jwks strategy (cached + periodically refreshed, no persistent_term)", async () => {
    const files = await build(source({ oidc: true }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    // No hand-rolled JWKS cache / rotation in the plug — the library owns it.
    expect(auth).not.toContain(":persistent_term");
    expect(auth).not.toContain("refreshed_jwks");
    expect(auth).not.toContain("fetch_jwks");

    // The joken_jwks strategy: fetch + cache + periodic refresh keyed by kid.
    const strat = files.get("api/lib/api_web/platform/auth/jwks_strategy.ex");
    expect(strat, "auth/jwks_strategy.ex should be emitted").toBeDefined();
    expect(strat!).toContain("use JokenJwks.DefaultStrategyTemplate");
    // JWKS URL resolved from the issuer's OIDC discovery document at start,
    // with a certs-path fallback so a boot race against the IdP self-heals.
    expect(strat!).toContain("/.well-known/openid-configuration");
    expect(strat!).toContain('issuer <> "/protocol/openid-connect/certs"');
  });

  it("warms the JWKS synchronously BEFORE the Endpoint (no cold-cache 401 window)", async () => {
    const files = await build(source({ oidc: true }));
    const app = files.get("api/lib/api/application.ex")!;
    // first_fetch_sync fetches the keys at start; the retry budget rides out the
    // IdP's boot/realm-import.
    expect(app).toContain(
      "{ApiWeb.Platform.Auth.JwksStrategy, first_fetch_sync: true, time_interval: 30_000, " +
        "http_max_retries_per_fetch: 30, http_delay_per_retry: 1_000}",
    );
    // It must be placed BEFORE the Endpoint IN THE SUPERVISION TREE so /health
    // only serves once the signer cache is warm (the other backends fetch
    // lazily on first verify).  Scope the ordering check to the `children`
    // list — `ApiWeb.Endpoint` also appears earlier in the port-config read.
    const children = app.slice(
      app.indexOf("children = ["),
      app.indexOf("]", app.indexOf("children = [")),
    );
    expect(children).toContain("JwksStrategy");
    expect(children.indexOf("JwksStrategy")).toBeLessThan(children.indexOf("ApiWeb.Endpoint"));
  });

  it("pins Tesla to the built-in :httpc adapter so the joken_jwks fetch works (not Hackney)", async () => {
    const files = await build(source({ oidc: true }));
    // joken_jwks fetches the JWKS via Tesla, whose default adapter is Hackney
    // (not a dependency); left unset the fetch raises at runtime and every token
    // 401s.  Pin it to OTP's :httpc, verifying the peer for an https issuer.
    const config = files.get("api/config/config.exs")!;
    expect(config).toContain("config :tesla,");
    expect(config).toContain(
      "adapter: {Tesla.Adapter.Httpc, [ssl: [verify: :verify_peer, cacerts: :public_key.cacerts_get()]]}",
    );
    // Only under OIDC (no joken_jwks ⇒ no Tesla ⇒ byte-identical config).
    const stub = await build(source({ oidc: false }));
    expect(stub.get("api/config/config.exs")!).not.toContain("config :tesla,");
  });

  it("maps claims onto the user shape via dotted paths (id ← sub)", async () => {
    const files = await build(source({ oidc: true }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    // id defaults to the `sub` claim; the explicit mapping wins for roles.
    expect(auth).toContain('id: get_claim(claims, "sub")');
    expect(auth).toContain('roles: get_claim(claims, "realm_access.roles") || []');
    expect(auth).toContain('email: get_claim(claims, "email")');
  });

  it("rescues a raising verify so a malformed token is 401, not 500", async () => {
    const files = await build(source({ oidc: true }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    // A structurally-malformed token (undecodable header / missing kid) makes
    // joken / joken_jwks RAISE, which the `with/else` (error-tuple only) can't
    // catch — an unguarded raise escapes the plug as a 500.  verify_token/1 must
    // carry a `rescue` clause funnelling any verify exception to {:error, ...}
    // (→ send_unauthorized → 401), matching the other four backends.
    const verify = auth.slice(
      auth.indexOf("defp verify_token(token) when is_binary(token) do"),
      auth.indexOf("defp require_claims"),
    );
    expect(verify).toContain("rescue");
    // The rescue arm binds the exception (to log `auth_token_rejected` with its
    // message, claims-eval D7) and still answers the invalid-token tuple.
    expect(verify).toMatch(/rescue[\s\S]*\be ->[\s\S]*\{:error, :invalid_token\}\s*end/);
    // The rescue must sit AFTER the `with` body (function-level rescue), so it
    // guards the verify_and_validate call itself.
    expect(verify.indexOf("verify_and_validate")).toBeLessThan(verify.indexOf("rescue"));
  });

  it("emits the /auth/me probe controller + route", async () => {
    const files = await build(source({ oidc: true }));
    expect(exGet(files, "api/lib/api_web/platform/controllers/auth_controller.ex")).toContain(
      "def me(conn, _params)",
    );
    const router = files.get("api/lib/api_web/router.ex")!;
    expect(router).toContain('scope "/api/auth", ApiWeb do');
    expect(router).toContain('get "/me", Platform.AuthController, :me');
  });

  it("emits the /auth/login|callback|logout redirect handshake under OIDC", async () => {
    const files = await build(source({ oidc: true }));
    const ctrl = exGet(files, "api/lib/api_web/platform/controllers/auth_controller.ex")!;
    // The three handshake actions + the code→token exchange.
    expect(ctrl).toContain("def login(conn, _params)");
    expect(ctrl).toContain('def callback(conn, %{"code" => code, "state" => state})');
    expect(ctrl).toContain("def logout(conn, _params)");
    expect(ctrl).toContain('put_resp_cookie(conn, "session", Map.get(tokens, "access_token"');
    expect(ctrl).toContain('"grant_type" => "authorization_code"');
    // Routed.
    const router = files.get("api/lib/api_web/router.ex")!;
    expect(router).toContain('get "/login", Platform.AuthController, :login');
    expect(router).toContain('get "/callback", Platform.AuthController, :callback');
    expect(router).toContain('get "/logout", Platform.AuthController, :logout');
    // The plug bypasses the three redirect endpoints (no principal yet) and
    // reads the token from the Bearer header OR the handshake's session cookie.
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).toContain('defp bypass_path?("/api/auth/login"), do: true');
    expect(auth).toContain('defp bypass_path?("/api/auth/callback"), do: true');
    expect(auth).toContain('defp bypass_path?("/api/auth/logout"), do: true');
    expect(auth).toContain("defp extract_token(conn)");
    expect(auth).toContain('conn.cookies["session"]');
  });

  it("drives login with PKCE and rotates refresh tokens under OIDC", async () => {
    const files = await build(source({ oidc: true }));
    const ctrl = exGet(files, "api/lib/api_web/platform/controllers/auth_controller.ex")!;
    // PKCE (RFC 7636): S256 challenge, verifier cookie, code_verifier on exchange.
    expect(ctrl).toContain(":crypto.hash(:sha256, verifier)");
    expect(ctrl).toContain('"code_challenge_method" => "S256"');
    expect(ctrl).toContain('put_resp_cookie("oidc_verifier", verifier');
    expect(ctrl).toContain('"code_verifier" => verifier');
    // Refresh rotation: offline_access scope, refresh action, refresh cookie.
    expect(ctrl).toContain("offline_access");
    expect(ctrl).toContain("def refresh(conn, _params)");
    expect(ctrl).toContain('"grant_type" => "refresh_token"');
    expect(ctrl).toContain('put_resp_cookie(conn, "refresh"');
    // Routed + bypassed (no valid access token yet).
    const router = files.get("api/lib/api_web/router.ex")!;
    expect(router).toContain('post "/refresh", Platform.AuthController, :refresh');
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).toContain('defp bypass_path?("/api/auth/refresh"), do: true');
  });

  it("emits NO handshake on the dev-stub path (auth required, no oidc)", async () => {
    const files = await build(source({ oidc: false }));
    const ctrl = exGet(files, "api/lib/api_web/platform/controllers/auth_controller.ex")!;
    expect(ctrl).not.toContain("def login(");
    expect(ctrl).not.toContain("def callback(");
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).not.toContain("extract_token");
    expect(auth).not.toContain('bypass_path?("/api/auth/login")');
    const router = files.get("api/lib/api_web/router.ex")!;
    expect(router).not.toContain(":login");
  });

  it("pulls {:joken} + {:joken_jwks} + :inets/:ssl into mix.exs only under OIDC", async () => {
    const oidcMix = (await build(source({ oidc: true }))).get("api/mix.exs")!;
    expect(oidcMix).toContain("{:joken,");
    expect(oidcMix).toContain("{:joken_jwks,");
    expect(oidcMix).not.toContain("{:jose,");
    expect(oidcMix).toContain("extra_applications: [:logger, :runtime_tools, :inets, :ssl]");

    const stubMix = (await build(source({ oidc: false }))).get("api/mix.exs")!;
    expect(stubMix).not.toContain("{:joken,");
    expect(stubMix).not.toContain("{:joken_jwks,");
    expect(stubMix).toContain("extra_applications: [:logger, :runtime_tools]");
  });

  it("keeps the permissive dev stub when auth is required but no oidc block", async () => {
    const files = await build(source({ oidc: false }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).toContain("DEV STUB");
    expect(auth).not.toContain("verify_and_validate");
    // No joken token config / strategy on the dev-stub path.
    expect(files.has("api/lib/api_web/platform/auth/token.ex")).toBe(false);
    expect(files.has("api/lib/api_web/platform/auth/jwks_strategy.ex")).toBe(false);
    // The /auth/me probe is still emitted (works for both verifier + stub).
    expect(exGet(files, "api/lib/api_web/platform/controllers/auth_controller.ex")).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// LiveView dev-stub auth + the LiveView dead-render signing salt — without
// either, a generated Phoenix LiveView UI doesn't render in dev: every page
// 302s to /login (the dev stub never seeds the browser session, only the :api
// pipeline) and the first dead-render raises with no `live_view:` salt.
// ---------------------------------------------------------------------------
describe("Phoenix LiveView dev-stub auth", () => {
  it("dev stub: the :api Auth plug falls back to the built-in admin", async () => {
    const files = await build(source({ oidc: false }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    // The plug exposes the built-in principal (dev has no /auth/callback
    // handshake to seed a real one).
    expect(auth).toContain("if dev_auth?(), do: build_user(dev_claims())");
    // …but only as a development login: off unless DEV_AUTH=1.
    expect(auth).toContain('def dev_auth?, do: System.get_env("DEV_AUTH") == "1"');
    expect(auth).toContain(
      "if dev_auth?(), do: {:ok, dev_claims()}, else: {:error, :dev_auth_off}",
    );
  });

  it("oidc: the :api Auth plug stays strict — no dev_user fallback", async () => {
    const files = await build(source({ oidc: true }));
    const auth = files.get("api/lib/api_web/platform/auth.ex")!;
    expect(auth).not.toContain("def dev_user");
  });

  it("emits the live_view dead-render signing salt in config.exs", async () => {
    const config = (await build(source({ oidc: false }))).get("api/config/config.exs")!;
    expect(config).toContain("live_view: [signing_salt:");
  });
});
