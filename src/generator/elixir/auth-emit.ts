import { forwardsCallerCredential } from "../../ir/enrich/hosting-facts.js";
import type {
  AuthIR,
  AuthValueIR,
  DeployableIR,
  FieldIR,
  SystemIR,
  TypeIR,
  UserIR,
} from "../../ir/types/loom-ir.js";
import {
  registryContextName,
  type TenantContextPlan,
  tenantContextPlan,
} from "../../ir/util/current-tenant.js";
import { wireCode } from "../../ir/util/wire-policy.js";
import { AUTH_BASE_PATH } from "../../util/api-base.js";
import { emissionSink } from "../../util/emission-sink.js";
import { elixirString, snake, upperFirst } from "../../util/naming.js";
import { CURRENT_TENANT_HEADER } from "../../util/principal.js";
import {
  RETURN_ORIGINS_ENV,
  RETURN_TO_COOKIE,
  RETURN_TO_PARAM,
  RETURN_TO_PATH_PATTERN,
  RETURN_TO_URL_PATTERN,
} from "../../util/return-to.js";
import { SECURE_TRANSPORT_ENV } from "../../util/security-headers.js";
import { audienceDeclared, audienceUnsetReason } from "../_auth/audience.js";
import { claimShapes, UUID_PATTERN } from "../_auth/claim-decode.js";
import { claimPathFor } from "../_auth/claim-types.js";
import { claimFromOriginString } from "../_auth/origin-claim.js";
import { requiredAuth } from "../_auth/required-auth.js";
import { renderPhoenixLogCall } from "../_obs/render-phoenix.js";
import { registryTableSql } from "../_persistence/registry-table.js";
import { ELIXIR_RUNTIME as RT } from "../_symbols/plan.js";
import { webFile, webPlatformModule } from "./layout.js";

// ---------------------------------------------------------------------------
// Phoenix LiveView auth scaffolding — emitted per deployable when
// `deployable.auth?.required === true`.
//
// Files:
//
//   lib/<app>_web/platform/auth.ex            — Plug; decodes the Authorization
//                                      Bearer token into
//                                      `conn.assigns.current_user`.
//                                      `verify_token/1` delegates to
//                                      `Auth.Token` (joken + joken_jwks — the
//                                      issuer's cached JWKS).
//
//   lib/<app>_web/platform/auth/token.ex      — (OIDC) Joken.Config token config:
//                                      signature via the JokenJwks hook +
//                                      iss/aud/exp/nbf validation.
//   lib/<app>_web/platform/auth/jwks_strategy.ex
//                                    — (OIDC) joken_jwks strategy: the cached,
//                                      periodically-refreshed JWKS keyed by kid.
//
//   lib/<app>_web/live_auth.ex       — Phoenix.LiveView on_mount hook for the
//                                      WebSocket path (session-based stub).
//
//   lib/<app>_web/platform/controllers/auth_controller.ex
//                                    — GET /auth/me session probe; returns the
//                                      verified `current_user` as JSON (the
//                                      `auth: ui` frontend guard reads it).
//
// The router wiring (plug + live_session on_mount + the /auth scope) is
// applied in renderRouter via the `authEnabled` flag.  The OIDC verifier
// pulls in `{:joken, ...}` + `{:joken_jwks, ...}` + `:inets`/`:ssl` (mix.exs)
// — see renderMixExs — and its JWKS strategy GenServer is added to the app
// supervision tree (see vanilla/index.ts `authChildren`).
// ---------------------------------------------------------------------------

export interface AuthEmitArgs {
  sys: SystemIR;
  deployable: DeployableIR;
  appName: string;
  appModule: string;
  /** A hosted aggregate declares a `mask unless` field (authorization.md §5).
   *  The Auth plug then ALSO stashes the resolved principal in the process
   *  dictionary (`Process.put(:current_principal, user)`) so the REST
   *  controllers' `serialize/1` — which has no `conn` in scope — can read it to
   *  redact masked fields fail-closed.  Off ⇒ the plug stays byte-identical. */
  hasFieldMask?: boolean;
}

export interface AuthEmitResult {
  files: Map<string, string>;
  /** True when auth modules were emitted; the router renderer
   *  uses this to splice the Auth plug + LiveAuth on_mount + /auth scope. */
  enabled: boolean;
}

export function emitAuth(args: AuthEmitArgs): AuthEmitResult {
  const { sys, deployable, appName, appModule } = args;
  const files = emissionSink("generator/elixir/auth-emit");

  if (!deployable.auth?.required) {
    return { files, enabled: false };
  }

  const webModule = `${appModule}Web`;
  const auth = requiredAuth(sys);

  // A typed call to an auth-required api forwards the caller's credential.
  // The request process keeps it beside the principal; a LiveView process
  // reads it from the Phoenix session the browser pipeline seeded.
  const forwardCaller = forwardsCallerCredential(deployable, sys);

  files.set(
    webFile(appName, "platform/auth.ex"),
    renderAuthPlug(
      sys.user,
      webModule,
      auth,
      sys.tenancy?.claimField,
      args.hasFieldMask ?? false,
      // The operating-scope switch gate (`currentTenant`) — only where
      // something reads the operating tenant.
      tenantContextPlan(sys, deployable.contextNames),
      forwardCaller,
      orgRegistryModules(sys, appModule),
    ),
  );
  files.set(webFile(appName, "live_auth.ex"), renderLiveAuth(webModule, forwardCaller));
  // The :browser-pipeline plug that seeds the Phoenix session's `current_user`
  // from the verified session cookie so LiveAuth can gate LiveViews (the
  // `auth: ui` frontend guard).
  files.set(
    webFile(appName, "platform/browser_auth.ex"),
    renderBrowserAuth(webModule, forwardCaller),
  );
  // OIDC verifier engine (D-AUTH-OIDC): the Joken.Config token config and the
  // joken_jwks strategy the plug's `verify_token/1` delegates to — the
  // idiomatic library JWKS client the other four backends get out of the box.
  files.set(webFile(appName, "platform/auth/token.ex"), renderOidcToken(webModule));
  files.set(webFile(appName, "platform/auth/jwks_strategy.ex"), renderJwksStrategy(webModule));
  files.set(
    webFile(appName, "platform/controllers/auth_controller.ex"),
    renderAuthController(webModule, sys.user, auth, deployable.port ?? 4000),
  );

  return { files, enabled: true };
}

/** The modules and table the switch gate's registry reads use: the registry's
 *  repository (its `find_by_id/2` applies the registry's read scope), the
 *  Ecto repo, and the quoted registry table. */
function orgRegistryModules(
  sys: AuthEmitArgs["sys"],
  appModule: string,
): { repository: string; repo: string; table: string } | undefined {
  const ctxName = registryContextName(sys);
  const table = registryTableSql(sys);
  if (!ctxName || !table || !sys.tenancy) return undefined;
  return {
    repository: `${appModule}.${upperFirst(ctxName)}.${upperFirst(sys.tenancy.registryName)}Repository`,
    repo: `${appModule}.Repo`,
    table,
  };
}

// ---------------------------------------------------------------------------
// Auth plug — Bearer token path (HTTP API + browser requests that carry
// an Authorization header).
// ---------------------------------------------------------------------------

/**
 * The atom key under which the principal's identifier lives in the
 * `build_user/1` map — the field named `id` if the user shape declares one,
 * else the first declared field, else `id` (the no-user-block passthrough
 * always carries `:id`).  Only this id is stamped into the request context,
 * never the whole principal — minimal PII on the logs.
 */
export function actorIdKey(user: UserIR | undefined): string {
  if (!user || user.fields.length === 0) return "id";
  const idField = user.fields.find((f) => f.name.toLowerCase() === "id");
  return snake((idField ?? user.fields[0]).name);
}

/** The IdP claim path projected onto a given `user { … }` field.  An
 *  explicit `claims:` mapping wins; otherwise `id` defaults to the standard
 *  `sub` claim and every other field reads its own (snake) name.  Mirrors the
 *  Hono / .NET `claimPathFor`. */
function renderAuthPlug(
  user: UserIR | undefined,
  webModule: string,
  auth: AuthIR,
  tenantClaim?: string,
  hasFieldMask = false,
  plan: TenantContextPlan = { gate: false },
  forwardCaller = false,
  registryModules?: { repository: string; repo: string; table: string },
): string {
  const buildUserBody = renderBuildUser(user, auth);
  const idKey = actorIdKey(user);
  const tenantKey = tenantClaim ? snake(tenantClaim) : undefined;
  // The operating-scope switch gate (`currentTenant`) exists only under
  // tenancy and only where something reads the operating tenant.  Its principal
  // member `:operating_tenant` is seeded by `put_operating_tenant/1` on EVERY
  // principal the plug builds (the API path,
  // the OIDC session identity), so a stamp or operation reading it never meets
  // a missing key.  Only the API `call/2` path can then SWITCH it, through the
  // fail-closed `x-tenant-context` gate.  Without the gate the principal is
  // exactly the declared claims.
  const tenantContext = !!tenantKey && plan.gate;
  // On the deployable that hosts the registry, a requested tenant other than the
  // home tenant is admitted when the caller can read that registry row through
  // the registry's read scope; elsewhere only the home tenant is.
  const host = tenantContext && !!plan.registry && !!registryModules;
  const operatingTenantPipe = tenantContext ? " |> put_operating_tenant()" : "";
  // The gate compares tenant IDS: the caller's home tenant is its tenancy claim.  A
  // request whose `x-tenant-context` names any other tenant, or any tenant at all when
  // the caller has no home tenant, is a 403 before the principal is assigned — no
  // controller runs, nothing is written.  Absent / empty ⇒ the home tenant
  // (already seeded by `put_operating_tenant/1`).
  const tenantContextDef = tenantContext
    ? `
  # The caller's home org: its tenancy claim, "" when absent.
  defp home_org(user), do: to_string(user[:${tenantKey}] || "")

  # Seeds \`current_user.operating_tenant\` — the request's OPERATING org
  # (\`currentTenant\`) — with the caller's home org.  The API plug
  # may then switch it through \`tenant_context_gate/2\`.
  defp put_operating_tenant(user), do: in_org(user, home_org(user))

  # This principal operating in \`org\`.
  defp in_org(user, org), do: Map.put(user, :operating_tenant, org)

  # The fail-closed operating-scope switch gate: a requested \`${CURRENT_TENANT_HEADER}\`
  # org is admitted when it is the caller's home org${
    host ? ",\n  # or a registry row the caller can read through the registry's read scope" : ""
  }.
  defp tenant_context_gate(user, [requested | _]) when is_binary(requested) and requested != "" do
    home = home_org(user)

    cond do
      home == "" -> {:error, requested, "no_principal_scope"}
      requested == home -> {:ok, user}${
        host ? `\n      can_read_org?(user, requested) -> {:ok, in_org(user, requested)}` : ""
      }
      true -> {:error, requested, "outside_scope"}
    end
  end

  defp tenant_context_gate(user, _), do: {:ok, user}
${
  host
    ? `
  # True when \`user\` (the HOME principal) can read the registry row \`org\`
  # through the registry's read scope.  A value that is not a uuid names no row.
  defp can_read_org?(user, org) do
    case Ecto.UUID.cast(org) do
      {:ok, id} -> match?({:ok, _}, ${registryModules!.repository}.find_by_id(id, user))
      :error -> false
    end
  end
`
    : ""
}
  # RFC 7807 403 for a refused operating-scope switch — sent + halted before
  # the principal is assigned, so no controller runs and nothing is written.
  defp send_tenant_context_forbidden(conn, requested, reason) do
    ${renderPhoenixLogCall("tenantContextDenied", [
      { name: "tenant_context", valueExpr: "requested" },
      { name: "reason", valueExpr: "reason" },
      { name: "status", valueExpr: "403" },
    ])}

    body =
      Jason.encode!(%{
        type: "about:blank",
        title: "Forbidden",
        status: 403,
        detail: "the requested tenant context is outside the caller's tenant scope",
        instance: conn.request_path,
        code: ${elixirString(wireCode("forbidden"))}
      })

    conn
    |> put_resp_content_type("application/problem+json")
    |> send_resp(403, body)
    |> halt()
  end
`
    : "";
  const buildUserCall = `build_user(claims)${operatingTenantPipe}`;
  // The authenticated branch of `call/2`.  Under the operating-scope switch
  // gate it moves inside `case tenant_context_gate(...)` (re-indented two
  // levels).
  const authedTail = `          # Principal slice of the execution context: stamp ONLY the actor id
          # into Logger.metadata (the request-context carrier) so audit and log
          # lines can attribute the actor without leaking the rest of the
          # principal (PII) onto every line.  The full principal stays on
          # conn.assigns.current_user.
          Logger.metadata(actor_id: user[:${idKey}])
          # Stash the principal in the process dictionary too: the REST
          # \`serialize/1\` (no conn in scope) reads it to redact \`mask unless\`
          # fields fail-closed${hasFieldMask ? "" : " (none here)"}, and \`system_principal/0\` reads it as
          # the ORIGIN of any event this request raises — the reactor that
          # handles it runs as the system principal in this principal's tenant.
          Process.put(:${RT.currentPrincipal}, user)
${
  forwardCaller
    ? `          # The caller's credential, for a typed call to an api that requires
          # auth: the callee authenticates this same principal.
          Process.put(:${RT.callerCredential}, caller_credential(conn))
`
    : ""
}          assign(conn, :current_user, user)
`;
  const authedBody = tenantContext
    ? `          case tenant_context_gate(user, get_req_header(conn, "${CURRENT_TENANT_HEADER}")) do
            {:ok, user} ->
${indentElixir(authedTail, 4)}
            {:error, requested, reason} ->
              send_tenant_context_forbidden(conn, requested, reason)
          end
`
    : authedTail;
  const verifierSection = renderOidcVerifier(auth, webModule, user?.fields ?? []);
  const asPrincipalFn = `
  # The request principal for a user-shape claims map (atom keys), derived as
  # this plug derives a request's — the seam a context integration test binds
  # its principal through.
  def as_principal(claims) when is_map(claims), do: claims${operatingTenantPipe}
`;
  // The browser LiveView guard reads the verified principal from the
  // `session` cookie (the /auth/callback handshake token) so the :browser
  // pipeline's BrowserAuth plug can seed the Phoenix session before
  // LiveAuth.on_mount gates a LiveView (the `auth: ui` frontend guard).
  const sessionUserFn = `
  @doc """
  The verified principal from the browser \`session\` cookie (the /auth/callback
  handshake token), or nil.  The :browser pipeline's BrowserAuth plug seeds the
  Phoenix session with this so LiveAuth.on_mount can gate LiveViews.
  """
  def session_user(conn) do
    conn = fetch_cookies(conn)

    with token when is_binary(token) and token != "" <- conn.cookies["session"],
         {:ok, claims} <- verify_token(token) do
      build_user(claims)${operatingTenantPipe}
    else
      _ -> nil
    end
  end
`;

  // The token rides the Authorization header OR the `session` cookie the
  // /auth/callback handshake issued (the browser flow), so read both.
  const tokenBlock = `      token = extract_token(conn)`;

  // The /api/auth/login|callback|logout redirect handlers run inside the
  // :api pipeline (so the plug fires) but must be reachable WITHOUT a verified
  // principal — bypass them.  /api/auth/me is deliberately NOT bypassed.
  const handshakeBypass = `  defp bypass_path?("${AUTH_BASE_PATH}/login"), do: true
  defp bypass_path?("${AUTH_BASE_PATH}/callback"), do: true
  defp bypass_path?("${AUTH_BASE_PATH}/logout"), do: true
  defp bypass_path?("${AUTH_BASE_PATH}/refresh"), do: true
`;

  // Header-or-cookie extraction helper.
  const extractTokenDef = `
  # The bearer token from the Authorization header, or the \`session\` cookie
  # issued by the /auth/callback handshake (the browser flow).  nil when
  # neither is present.
  defp extract_token(conn) do
    case get_req_header(conn, "authorization") do
      ["Bearer " <> token | _] ->
        token

      _ ->
        conn = fetch_cookies(conn)

        case conn.cookies["session"] do
          token when is_binary(token) and token != "" -> token
          _ -> nil
        end
    end
  end
`;

  return `# Auto-generated.
defmodule ${webModule}.Platform.Auth do
  @moduledoc """
  Plug that decodes the inbound Authorization: Bearer <token> JWT and
  populates \`conn.assigns.current_user\` from the system's user shape.

  Mount in any pipeline that requires authentication:

      pipeline :api do
        plug :accepts, ["json"]
        plug ${webModule}.Platform.Auth
      end

  \`verify_token/1\` validates the inbound JWT via joken + joken_jwks against the issuer's JWKS.
  """

  @behaviour Plug
  import Plug.Conn
  require Logger

  @impl Plug
  def init(opts), do: opts

  @impl Plug
  def call(conn, _opts) do
    if bypass_path?(conn.request_path) do
      conn
    else
${tokenBlock}

      case verify_token(token) do
        {:ok, claims} ->
          user = ${buildUserCall}
${authedBody}
        _ ->
          send_unauthorized(conn)
      end
    end
  end

  # Bypass list — the openapi spec endpoint must serve without a token
  # so the cross-platform parity check works.  /health and /ready are
  # routed outside the :api pipeline but listed here as belt-and-suspenders.
  defp bypass_path?("/openapi.json"), do: true
  defp bypass_path?("/health"), do: true
  defp bypass_path?("/ready"), do: true
${handshakeBypass}  defp bypass_path?(_), do: false
${extractTokenDef}${forwardCaller ? CALLER_CREDENTIAL_DEF : ""}
  # Sends a proper 401 body + halts — without send_resp/3 the underlying
  # adapter raises Plug.Conn.NotSentError and the response surfaces as a 500.
  defp send_unauthorized(conn) do
    body =
      Jason.encode!(%{
        type: "about:blank",
        title: "Unauthorized",
        status: 401,
        detail: "no valid credentials for #{conn.method} #{conn.request_path}",
        instance: conn.request_path,
        code: ${elixirString(wireCode("unauthenticated"))}
      })

    conn
    |> put_resp_content_type("application/problem+json")
    |> put_resp_header("www-authenticate", ~s(Bearer realm="api", error="invalid_token"))
    |> send_resp(401, body)
    |> halt()
  end
${asPrincipalFn}${sessionUserFn}
${verifierSection}
  # ---------------------------------------------------------------------------
  # Maps verified JWT claims onto the system's user { } shape.  Walks
  # dotted claim paths (e.g. \`realm_access.roles\`) via get_claim/2.
  # ---------------------------------------------------------------------------

  defp build_user(claims) do
${buildUserBody}  end
${tenantContextDef}${renderElixirSystemPrincipal(user, tenantClaim, tenantContext)}end
`;
}

/** Re-indent every non-empty line of an Elixir block by `n` spaces. */
function indentElixir(block: string, n: number): string {
  const pad = " ".repeat(n);
  return block
    .split("\n")
    .map((l) => (l.length > 0 ? pad + l : l))
    .join("\n");
}

// ---------------------------------------------------------------------------
// OIDC verifier section (D-AUTH-OIDC) — the batteries-included fill-in.
// Signature verification + the cached, periodically-refreshed JWKS (keyed by
// `kid`, with key-rotation healing) are owned by the idiomatic `joken` +
// `joken_jwks` libraries (rendered into `Auth.Token` / `Auth.JwksStrategy`) —
// the Elixir analogue of jose createRemoteJWKSet / Nimbus / PyJWKClient /
// ConfigurationManager.  The plug's `verify_token/1` delegates to
// `Auth.Token.verify_and_validate/1` and enforces required-claim presence; the
// issuer is read at RUNTIME (a module attribute would freeze the empty
// compile-time env into the release).
// ---------------------------------------------------------------------------

function renderOidcVerifier(auth: AuthIR, webModule: string, fields: readonly FieldIR[]): string {
  // Audience parity: the token's `aud` must CARRY the configured audience —
  // the other four backends validate it, and a verifier that skips the check
  // accepts tokens the rest of the system rejects.  The value check rides
  // Auth.Token's `aud` validator; here we only enforce that the claim is
  // PRESENT (joken skips validators for absent claims).  Both are gated on a
  // non-empty runtime `audience()`, which IS the escape hatch
  // (OIDC_AUDIENCE="" disables the aud check) — but only for a model that
  // declares no audience; a declared one fails closed in `audience_configured`.
  //
  // Emitted UNCONDITIONALLY (CR1-b / P0-4).  It used to be gated on a declared
  // `audience:`, so a `.ddd` without one produced a Phoenix release with no
  // OIDC_AUDIENCE path at all — an operator setting OIDC_AUDIENCE in compose
  // got audience isolation on python/java/dotnet and silently none here, from
  // the same model.  `envOrDeclared` collapses both cases: undeclared →
  // `System.get_env("OIDC_AUDIENCE", "")`, i.e. unset is still the no-check
  // default, so nothing changes for a stack that sets nothing.
  const audiencePresence = ` and aud_present?(claims)`;
  const audPresentDef = `
  # Enforce aud PRESENCE only when an audience is actually configured — an
  # empty runtime \`audience()\` disables the aud check (the escape hatch the
  # hand-rolled verifier had; Auth.Token's aud validator honours the same "").
  defp aud_present?(claims) do
    case audience() do
      "" -> true
      _ -> Map.has_key?(claims, "aud")
    end
  end
`;
  const audienceFn = `
  @doc false
  def audience, do: ${envOrDeclared("OIDC_AUDIENCE", auth.oidc.audience)}
`;
  // A DECLARED audience that resolves empty fails closed: the first `with`
  // step rejects every token instead of letting the "" escape hatch above
  // turn the aud check off (see `_auth/audience.ts`).
  const declared = audienceDeclared(auth);
  const audienceGate = declared ? `:ok <- audience_configured(),\n         ` : "";
  const audienceConfiguredDef = declared
    ? `
  # The model declares an audience, so an empty runtime \`audience()\` rejects
  # every token — it never disables the aud check.
  defp audience_configured do
    case audience() do
      "" -> {:error, ${elixirString(audienceUnsetReason(auth))}}
      _ -> :ok
    end
  end
`
    : "";
  return `  # ---------------------------------------------------------------------------
  # OIDC token verification — delegated to joken + joken_jwks.
  # ---------------------------------------------------------------------------

  # Trailing-slash-trimmed issuer, read at runtime (NOT a module attribute —
  # that would bake the empty compile-time env into the release).  The env
  # override wins; the declared \`issuer:\` is the fallback (12-factor).  Public
  # so Auth.Token / Auth.JwksStrategy read the same value.
  @doc false
  def issuer, do: (${envOrDeclared("OIDC_ISSUER", auth.oidc.issuer)}) |> String.trim_trailing("/")
${audienceFn}
  defp verify_token(nil), do: {:error, :no_token}

  defp verify_token(token) when is_binary(token) do
    # joken_jwks supplies the signer by \`kid\` from the issuer's cached JWKS and
    # joken verifies the signature (alg = the IdP's published asymmetric keys,
    # so no symmetric/\`none\` alg-confusion path) + validates iss / exp / nbf
    # (+ aud when configured); \`require_claims/1\` enforces required-claim
    # presence.
    with ${audienceGate}{:ok, claims} <- ${webModule}.Platform.Auth.Token.verify_and_validate(token),
         :ok <- require_claims(claims) do
      {:ok, claims}
    else
      # A rejected token is a 401 — but say WHY at debug, so a misconfigured
      # issuer / audience is diagnosable from the log stream.
      reason ->
        ${renderPhoenixLogCall("authTokenRejected", [{ name: "reason", valueExpr: "inspect(reason)" }])}
        {:error, :invalid_token}
    end
  rescue
    # A STRUCTURALLY-malformed token (undecodable header, missing \`kid\`, JWKS
    # signer lookup) makes joken / joken_jwks RAISE rather than return an error
    # tuple — the \`with\` above only catches error tuples, so an unguarded raise
    # escapes the plug as a 500.  Any verification exception is an invalid token:
    # reject with 401, matching the other four backends (which 401 on a thrown
    # verify).
    e ->
      ${renderPhoenixLogCall("authTokenRejected", [{ name: "reason", valueExpr: "Exception.message(e)" }])}
      {:error, :invalid_token}
  end

  # joken's validators only run for claims PRESENT in the token, so enforce the
  # required-claim presence the other backends do — a token missing iss / exp
  # (or aud when an audience is configured) is rejected, not silently accepted.
  defp require_claims(claims) do
    if is_binary(Map.get(claims, "iss")) and is_integer(Map.get(claims, "exp"))${audiencePresence} and
         user_claims_present?(claims),
       do: :ok,
       else: :error
  end
${audPresentDef}${audienceConfiguredDef}${renderUserClaimChecks(fields, auth)}
  # Reads a dotted claim path off the (string-keyed) claims map; nil when any
  # segment is missing.
  defp get_claim(claims, path) do
    path
    |> String.split(".")
    |> Enum.reduce(claims, fn
      _key, nil -> nil
      key, acc when is_map(acc) -> Map.get(acc, key)
      _key, _acc -> nil
    end)
  end
`;
}

// ---------------------------------------------------------------------------
// Auth.Token — the Joken.Config token config (D-AUTH-OIDC).  Signature is
// supplied per request by the JokenJwks hook (the cached JWKS keyed by kid);
// the validators check the standard claims with a small clock-skew leeway.
// ---------------------------------------------------------------------------

function renderOidcToken(webModule: string): string {
  // Audience: the `aud` claim must CARRY the configured audience (parity with
  // the other backends' ValidateAudience).  Emitted unconditionally — the
  // runtime `audience()` (declared value, or OIDC_AUDIENCE, or "") decides
  // whether the check applies; see renderOidcVerifier (CR1-b / P0-4).
  const audClaim = `
    |> add_claim("aud", nil, fn aud, _claims, _ctx ->
      case ${webModule}.Platform.Auth.audience() do
        "" -> true
        expected -> aud |> List.wrap() |> Enum.member?(expected)
      end
    end)`;
  return `# Auto-generated.
defmodule ${webModule}.Platform.Auth.Token do
  @moduledoc """
  Joken token config for the inbound OIDC access token.

  Signature verification is supplied per-request by the \`JokenJwks\` hook +
  \`${webModule}.Platform.Auth.JwksStrategy\` (the cached, periodically-refreshed JWKS,
  keyed by the token's \`kid\`).  The strategy derives each signer from the
  issuer's PUBLISHED asymmetric keys, so only the IdP's real signing
  algorithms verify — there is no symmetric / \`none\` alg-confusion path.

  \`token_config/0\` validates the standard claims (iss / exp / nbf, plus aud
  when an audience is configured) with a small clock-skew leeway; required-claim
  PRESENCE is enforced by \`${webModule}.Platform.Auth.verify_token/1\` (joken skips
  validators for absent claims).
  """

  use Joken.Config

  # The JWKS strategy supplies the signer keyed by the token's \`kid\`.
  add_hook(JokenJwks, strategy: ${webModule}.Platform.Auth.JwksStrategy)

  # Clock-skew leeway (seconds) applied to the exp / nbf time checks.
  @leeway 30

  def token_config do
    %{}
    |> add_claim("iss", nil, fn iss, _claims, _ctx -> iss == ${webModule}.Platform.Auth.issuer() end)
    |> add_claim("exp", nil, fn exp, _claims, _ctx ->
      is_integer(exp) and exp + @leeway > System.system_time(:second)
    end)
    |> add_claim("nbf", nil, fn nbf, _claims, _ctx ->
      not is_integer(nbf) or nbf - @leeway <= System.system_time(:second)
    end)${audClaim}
  end
end
`;
}

// ---------------------------------------------------------------------------
// Auth.JwksStrategy — the joken_jwks strategy (D-AUTH-OIDC).  Fetches +
// caches + periodically refreshes the issuer's JWKS, so key rotation heals
// without a restart (what the other backends' JWKS clients do out of the box).
// Started in the app supervision tree (vanilla/index.ts `authChildren`).
// ---------------------------------------------------------------------------

function renderJwksStrategy(webModule: string): string {
  return `# Auto-generated.
defmodule ${webModule}.Platform.Auth.JwksStrategy do
  @moduledoc """
  \`joken_jwks\` strategy: fetches the issuer's JWKS, caches the
  signers keyed by \`kid\`, and refreshes them periodically — so IdP key
  rotation heals without a restart (the same guarantee the other backends'
  JWKS clients give out of the box).  Started in the app supervision tree.
  """

  use JokenJwks.DefaultStrategyTemplate

  # Resolve the JWKS URL from the issuer's OIDC discovery document at strategy
  # start (the env override rides through \`${webModule}.Platform.Auth.issuer/0\`).  Falls
  # back to the standard certs path when discovery is unreachable at boot — the
  # \`depends_on: keycloak\` compose ordering only waits for the container to
  # START, so the first request can race the realm import; the polling fetcher
  # then retries once the IdP answers.
  def init_opts(opts) do
    Keyword.merge(opts, jwks_url: jwks_url())
  end

  defp jwks_url do
    issuer = ${webModule}.Platform.Auth.issuer()

    case discover(issuer <> "/.well-known/openid-configuration") do
      {:ok, %{"jwks_uri" => uri}} when is_binary(uri) -> uri
      _ -> issuer <> "/protocol/openid-connect/certs"
    end
  end

  # GET + JSON-decode via OTP's :httpc (no extra HTTP-client dep).  https
  # verifies against the system CA store; plain http (dev) needs no ssl opts.
  defp discover(url) do
    _ = :inets.start()
    _ = :ssl.start()

    http_opts =
      if String.starts_with?(url, "https"),
        do: [ssl: [verify: :verify_peer, cacerts: :public_key.cacerts_get()], timeout: 5_000],
        else: [timeout: 5_000]

    case :httpc.request(:get, {String.to_charlist(url), []}, http_opts, body_format: :binary) do
      {:ok, {{_, 200, _}, _headers, body}} -> Jason.decode(body)
      _ -> :error
    end
  end
end
`;
}

/** `system_principal/0` — the principal an event reactor runs as (ruling D1,
 *  `docs/decisions.md` D-REACTOR-SYSTEM-PRINCIPAL).  Every claim EMPTY, `is_system: true`, the tenancy claim (and, under
 *  the operating-scope switch gate, `operating_tenant`) taken from the EVENT
 *  ORIGIN — the ambient principal's `{tenant, causedBy}` snapshot: in-process the request that raised the event (the auth
 *  plug stashed it in the process dictionary), on the outbox relay / a channel
 *  consumer the origin the row / envelope carried (`with_event_origin/2`).
 *  No origin (a timer tick, a LiveView-raised event) ⇒ an empty tenant, which
 *  matches no tenant-owned row. */
function renderElixirSystemPrincipal(
  user: UserIR | undefined,
  tenantClaim: string | undefined,
  tenantContext: boolean,
): string {
  if (!user) return "";
  const idKey = actorIdKey(user);
  const tenantKey = tenantClaim ? snake(tenantClaim) : undefined;
  let rebuildsTenant = false;
  const entries = user.fields.map((f) => {
    const k = snake(f.name);
    const empty = f.optional
      ? "nil"
      : f.type.kind === "primitive" && f.type.name === "string"
        ? `""`
        : emptyValue(f.type);
    if (k !== tenantKey) return `      ${k}: ${empty},`;
    const rebuilt = claimFromOriginString(f.type, "tenant", "elixir");
    if (rebuilt !== null) rebuildsTenant = true;
    return rebuilt === null
      ? `      ${k}: ${empty},`
      : `      ${k}: if(tenant in [nil, ""], do: ${empty}, else: ${rebuilt}),`;
  });
  // The system principal's operating tenant is its event tenant.
  const operatingTenant =
    tenantKey && tenantContext
      ? `
    |> Map.put(:operating_tenant, tenant || "")`
      : "";
  // `tenant` is bound only where something reads it: unbound otherwise, it is
  // an unused-variable warning that `--warnings-as-errors` rejects.
  const bindsTenant = !!tenantKey && (rebuildsTenant || tenantContext);
  return `
  @doc """
  Where an event came from (ruling D1): the ambient principal's tenant claim and
  the originating user id (\`causedBy\`, audit only) — captured onto the outbox
  row and the channel envelope so a reactor that runs after the request is gone
  still runs as the system principal OF THAT TENANT.
  A system principal propagates its own origin; nil outside any principal.
  """
  def current_event_origin do
    case Process.get(:${RT.currentPrincipal}) do
      nil ->
        nil

      user ->
        %{
          "tenant" => ${
            tenantKey && tenantContext
              ? "blank_to_nil(origin_claim(user, :operating_tenant))"
              : tenantKey
                ? `blank_to_nil(origin_claim(user, :${tenantKey}))`
                : "nil"
          },
          "causedBy" =>
            if(origin_claim(user, :is_system) == true,
              do: origin_claim(user, :caused_by),
              else: blank_to_nil(origin_claim(user, :${idKey}))
            )
        }
    end
  end

  @doc """
  The principal an event reactor runs as: no claims, \`is_system\`, the
  originating request's tenant, \`caused_by\` for audit.  Gates are evaluated
  against it normally — one that admits it says \`currentUser.isSystem || …\`.
  """
  def system_principal, do: system_principal_for(current_event_origin())

  @doc "The system principal of an event origin map (or nil)."
  def system_principal_for(origin) do
    origin = origin || %{}${
      bindsTenant
        ? `
    tenant = string_or_nil(Map.get(origin, "tenant"))`
        : ""
    }

    %{
${entries.join("\n")}
      is_system: true,
      caused_by: string_or_nil(Map.get(origin, "causedBy"))
    }${operatingTenant}
  end

  @doc """
  Run \`fun\` with the system principal of \`origin\` as the ambient principal —
  the outbox relay and the channel consumer open one per delivered event, so
  the reactor (and every ambient-principal reader under it) sees the
  triggering event's tenant.  No origin ⇒ \`fun\` runs as before.
  """
  def with_event_origin(nil, fun), do: fun.()

  def with_event_origin(origin, fun) when is_map(origin) do
    prev = Process.get(:${RT.currentPrincipal})
    Process.put(:${RT.currentPrincipal}, system_principal_for(origin))

    try do
      fun.()
    after
      if prev == nil,
        do: Process.delete(:${RT.currentPrincipal}),
        else: Process.put(:${RT.currentPrincipal}, prev)
    end
  end

  def with_event_origin(_origin, fun), do: fun.()

  @doc """
  Run \`fun\` with the event origin of a tenant-owned ROW: the outbox capture,
  the channel envelope and a tenant-scoped fold read the ambient origin, so an
  event raised on a row of another org (a write share) is dispatched in the
  row tenant's frame.  Same tenant: the request's own.
  """
  def in_row_tenant(nil, fun), do: fun.()

  def in_row_tenant(tenant, fun) do
    origin = current_event_origin()
    row = to_string(tenant)

    if origin != nil and origin["tenant"] == row do
      fun.()
    else
      with_event_origin(%{"tenant" => row, "causedBy" => origin && origin["causedBy"]}, fun)
    end
  end

  defp origin_claim(origin, key), do: Map.get(origin, key, Map.get(origin, Atom.to_string(key)))

  defp blank_to_nil(nil), do: nil
  defp blank_to_nil(""), do: nil
  defp blank_to_nil(v), do: to_string(v)

  defp string_or_nil(v) when is_binary(v) and v != "", do: v
  defp string_or_nil(_), do: nil
`;
}

/** The empty value of a required claim that is not text. */
function emptyValue(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        case "int":
        case "long":
          return "0";
        // Jason encodes a Decimal through its String.Chars impl, so this rides
        // the wire as "0" — the same shape node's `"0"` sends.
        case "decimal":
        case "money":
          return `Decimal.new("0")`;
        case "bool":
          return "false";
        case "datetime":
          return "~U[1970-01-01 00:00:00Z]";
        case "date":
          return "~D[1970-01-01]";
        case "guid":
          return `"00000000-0000-0000-0000-000000000000"`;
        default:
          return `""`;
      }
    // The principal is an untyped map: the claim rides as its guid string.
    case "id":
      return `"00000000-0000-0000-0000-000000000000"`;
    case "array":
      return "[]";
    default:
      return "nil";
  }
}

/** `user_claims_present?/1` + the identifier-claim decoders.  Every REQUIRED
 *  scalar user claim must be present — and, for an identifier claim
 *  (`claimShapes`), well-formed — or the token is rejected (→ 401); a required
 *  list is exempt (an IdP omits an empty list, read as `[]`). */
function renderUserClaimChecks(fields: readonly FieldIR[], auth: AuthIR): string {
  const shapes = claimShapes(fields, auth);
  const requiredShapes = shapes.filter((s) => !s.optional && !s.list);
  const required = requiredShapes.map(
    (s) => `{${elixirString(s.path)}, ${s.format === null ? "nil" : `:${s.format}`}}`,
  );
  const formattedClause = requiredShapes.some((s) => s.format !== null)
    ? `
      {path, format} -> not is_nil(claim_as(get_claim(claims, path), format))`
    : "";
  const formats = new Set(shapes.flatMap((s) => (s.format === null ? [] : [s.format])));
  const uuidClause = formats.has("uuid")
    ? `
  defp claim_as(value, :uuid) when is_binary(value) do
    if Regex.match?(${elixirRegex(UUID_PATTERN)}, value), do: value, else: nil
  end
`
    : "";
  const listClauses = shapes.some((s) => s.format !== null && s.list)
    ? `
  # A list claim with its malformed elements dropped; not a list → empty.
  defp claim_list(values, format) when is_list(values),
    do: values |> Enum.map(&claim_as(&1, format)) |> Enum.reject(&is_nil/1)

  defp claim_list(_values, _format), do: []
`
    : "";
  const decoders =
    formats.size > 0
      ? `
  # An identifier claim in its declared wire format (a UUID for a guid id), or
  # nil when it is absent or malformed.  A malformed value must not reach the
  # principal: it is non-nil, so a not-nil gate would admit it.${uuidClause}
  defp claim_as(_value, _format), do: nil
${listClauses}`
      : "";
  return `
  # Every REQUIRED scalar user claim (with its wire format for an identifier
  # claim): a verified token where one is absent or malformed does not describe
  # a principal the model declares.
  @required_user_claims [${required.join(", ")}]

  defp user_claims_present?(claims) do
    Enum.all?(@required_user_claims, fn
      {path, nil} -> not is_nil(get_claim(claims, path))${formattedClause}
    end)
  end
${decoders}`;
}

/** An anchored Elixir regex literal for a `^…$` pattern: `\A` / `\z`, because
 *  `$` also matches before a trailing newline. */
function elixirRegex(pattern: string): string {
  return `~r/\\A${pattern.replace(/^\^/, "").replace(/\$$/, "")}\\z/`;
}

function renderBuildUser(user: UserIR | undefined, auth: AuthIR): string {
  if (!user || user.fields.length === 0) {
    // No user block declared — emit a minimal passthrough map.
    return `    %{id: claims["sub"], permissions: claims["permissions"] || []}\n`;
  }

  const shapes = claimShapes(user.fields, auth);
  const fieldLines = user.fields.map((f: FieldIR) => {
    const key = snake(f.name);
    const isArray =
      f.type.kind === "array" || (f.type.kind === "optional" && f.type.inner.kind === "array");
    // The claim PATH is `.ddd` text (`claims: { role: "realm_access.roles" }`,
    // id→sub by default), so it goes through the shared escaping funnel like
    // every other authored string.
    const read = `get_claim(claims, ${elixirString(claimPathFor(f.name, auth))})`;
    // An identifier claim is decoded, so a malformed value is nil (a list
    // drops it).
    const format = shapes.find((s) => s.field === f)?.format ?? null;
    if (format !== null && isArray) {
      const decoded = `claim_list(${read}, :${format})`;
      const optional = f.optional || f.type.kind === "optional";
      return `      ${key}: ${optional ? `if(is_nil(${read}), do: nil, else: ${decoded})` : decoded}`;
    }
    if (format !== null) return `      ${key}: claim_as(${read}, :${format})`;
    // An absent REQUIRED list is the empty set; an absent OPTIONAL list stays
    // nil — `[]` would answer `!= null` as present for a caller lacking it.
    const optionalList = isArray && (f.optional || f.type.kind === "optional");
    const rhs = isArray && !optionalList ? `${read} || []` : read;
    return `      ${key}: ${rhs}`;
  });

  return `    %{\n${fieldLines.join(",\n")}\n    }\n`;
}

/** Render an `AuthValueIR` (literal | env reference) as an Elixir expression,
 *  read at runtime.  Env reads default to "" so an unset var fails the verify
 *  loudly rather than mis-resolving. */
function elixirAuthValue(v: AuthValueIR | undefined, fallback = '""'): string {
  if (!v) return fallback;
  // Through the shared escaping funnel: an auth `issuer:` / `clientId:` literal
  // is `.ddd` text, and a raw `#{` in it would INTERPOLATE as Elixir in the
  // emitted auth config (read on every request).  The env NAME is an `ID`-shaped
  // `env("…")` argument, but funnelled too so the seam has one spelling.
  if (v.kind === "literal") return elixirString(v.value);
  return `System.get_env(${elixirString(v.env)}, "")`;
}

/** `System.get_env(<canonical var>, <declared>)` — the deploy env overrides
 *  the declared auth value (12-factor; the generated compose repoints
 *  OIDC_ISSUER / OIDC_CLIENT_ID at the bundled dev Keycloak).  A declared
 *  env-kind value reading the same var stays a single read; a custom var
 *  becomes the fallback read. */
function envOrDeclared(envVar: string, v: AuthValueIR | undefined): string {
  if (v?.kind === "env" && v.env !== envVar) {
    return `System.get_env(${elixirString(envVar)}) || System.get_env(${elixirString(v.env)}, "")`;
  }
  // Same funnel as `elixirAuthValue` — the declared literal is author text.
  const fallback = v?.kind === "literal" ? elixirString(v.value) : '""';
  return `System.get_env(${elixirString(envVar)}, ${fallback})`;
}

// ---------------------------------------------------------------------------
// AuthController — GET /auth/me session probe, plus the OIDC redirect
// handshake (/auth/login|callback|logout).  /auth/me returns the verified principal the Auth plug stamped onto
// conn.assigns (the `auth: ui` frontend guard reads it).  The handshake mirrors the Hono / .NET one:
// login starts the authorization-code flow, callback exchanges the code and
// issues the HttpOnly `session` cookie the verifier reads, logout clears it.
// No login form — the IdP hosts the credential pages.
// ---------------------------------------------------------------------------

function renderAuthController(
  webModule: string,
  user: UserIR | undefined,
  auth: AuthIR,
  port: number,
): string {
  // The DECLARED `user { … }` shape, BY DECLARED NAME, and nothing else
  // — never the internal map's snake_case keys (`tenant_id`), and never the
  // derived `operating_tenant`, which is per-request scoping state rather than
  // part of the declared principal.  The other four backends project the same
  // way.
  const meProjection = (user?.fields ?? [])
    .map((f) => `          ${JSON.stringify(f.name)} => user[:${snake(f.name)}]`)
    .join(",\n");
  const me = `  @doc "GET /auth/me — the declared \`user { … }\` shape, or null."
  def me(conn, _params) do
    case conn.assigns[:current_user] do
      nil ->
        json(conn, nil)

      user ->
        json(conn, %{
${meProjection}
        })
    end
  end`;

  const issuerExpr = envOrDeclared("OIDC_ISSUER", auth.oidc.issuer);
  const clientIdExpr = envOrDeclared("OIDC_CLIENT_ID", auth.oidc.clientId);
  // A public client has no secret: default to the env read (nil when unset) so
  // base_form/1 omits client_secret rather than sending an empty one.
  const clientSecretExpr = auth.oidc.clientSecret
    ? elixirAuthValue(auth.oidc.clientSecret)
    : `System.get_env("OIDC_CLIENT_SECRET")`;
  // `offline_access` asks the IdP for a refresh token so /refresh can rotate
  // it (M-T3.5).  Idempotent.
  const scopeList = (auth.oidc.scopes.length ? auth.oidc.scopes : ["openid"]).slice();
  if (!scopeList.includes("offline_access")) scopeList.push("offline_access");
  const scopes = scopeList.join(" ");

  return `# Auto-generated.
defmodule ${webModule}.Platform.AuthController do
  use ${webModule}, :controller

  @moduledoc """
  Session probe + OIDC redirect handshake.

  GET  /auth/me      — the verified current_user (the \`auth: ui\` guard reads it).
  GET  /auth/login   — starts the authorization-code flow with PKCE (redirect to the IdP).
  GET  /auth/callback — exchanges the code, sets the HttpOnly \`session\` + \`refresh\`
                     cookies ${webModule}.Platform.Auth reads, redirects post-login.
  POST /auth/refresh — rotates the refresh token → a fresh session, no IdP round-trip.
  GET  /auth/logout  — clears the \`session\` + \`refresh\` cookies.

  No login form — the IdP hosts the credential pages.
  """

  @scopes ${elixirString(scopes)}

  # Where a sign-in returns to: a same-origin path, or an absolute URL whose
  # origin is exactly one of ${RETURN_ORIGINS_ENV}.  The patterns are held as
  # strings and compiled where used.
  @return_path_pattern ${elixirString(RETURN_TO_PATH_PATTERN)}
  @return_url_pattern ${elixirString(RETURN_TO_URL_PATTERN)}

${me}

  @doc "GET /auth/login — redirect to the IdP's authorization endpoint."
  def login(conn, _params) do
    conn = fetch_query_params(conn)

    case discovery() do
      {:ok, %{"authorization_endpoint" => authorize}} ->
        state = :crypto.strong_rand_bytes(16) |> Base.url_encode64(padding: false)
        # PKCE (RFC 7636): mint a verifier, send only its S256 challenge to the
        # IdP, stash the verifier in an HttpOnly cookie for /callback.
        verifier = :crypto.strong_rand_bytes(32) |> Base.url_encode64(padding: false)
        challenge = :crypto.hash(:sha256, verifier) |> Base.url_encode64(padding: false)

        query =
          URI.encode_query(%{
            "response_type" => "code",
            "client_id" => client_id(),
            "redirect_uri" => redirect_uri(),
            "scope" => @scopes,
            "state" => state,
            "code_challenge" => challenge,
            "code_challenge_method" => "S256"
          })

        conn
        |> put_resp_cookie("oidc_state", state, cookie_opts())
        |> put_resp_cookie("oidc_verifier", verifier, cookie_opts())
        |> keep_return_to(conn.query_params[${elixirString(RETURN_TO_PARAM)}])
        |> redirect(external: authorize <> "?" <> query)

      _ ->
        conn |> put_status(502) |> json(%{error: "discovery_failed"})
    end
  end

  @doc "GET /auth/callback — exchange the code, issue the session + refresh cookies."
  def callback(conn, %{"code" => code, "state" => state}) do
    conn = fetch_cookies(conn)
    verifier = conn.cookies["oidc_verifier"]
    return_to = conn.cookies[${elixirString(RETURN_TO_COOKIE)}]

    if state != "" and state == conn.cookies["oidc_state"] and is_binary(verifier) do
      case exchange_code(code, verifier) do
        {:ok, tokens} ->
          conn
          |> store_tokens(tokens)
          |> delete_resp_cookie("oidc_state")
          |> delete_resp_cookie("oidc_verifier")
          |> delete_resp_cookie(${elixirString(RETURN_TO_COOKIE)})
          |> redirect_after_login(return_to)

        _ ->
          conn |> put_status(401) |> json(%{error: "token_exchange_failed"})
      end
    else
      conn |> put_status(400) |> json(%{error: "invalid_state"})
    end
  end

  def callback(conn, _params) do
    conn |> put_status(400) |> json(%{error: "invalid_request"})
  end

  @doc """
  POST /auth/refresh — silent renewal.  Exchange the stored refresh token for a
  fresh access token WITHOUT another IdP round-trip, and ROTATE it (the IdP
  returns a new refresh token; store_tokens overwrites the cookie → single-use).
  """
  def refresh(conn, _params) do
    conn = fetch_cookies(conn)

    case conn.cookies["refresh"] do
      token when is_binary(token) and token != "" ->
        case exchange_refresh(token) do
          {:ok, tokens} ->
            conn |> store_tokens(tokens) |> json(%{ok: true})

          _ ->
            # Spent or revoked — clear both cookies so the SPA falls back to a
            # full /login instead of looping on a dead token.
            conn
            |> delete_resp_cookie("session")
            |> delete_resp_cookie("refresh")
            |> put_status(401)
            |> json(%{error: "refresh_failed"})
        end

      _ ->
        conn |> put_status(401) |> json(%{error: "no_refresh_token"})
    end
  end

  @doc "GET /auth/logout — clear the session + refresh cookies."
  def logout(conn, _params) do
    conn
    |> delete_resp_cookie("session")
    |> delete_resp_cookie("refresh")
    |> redirect_post_login()
  end

  # Persist the access token as the browser session and the refresh token (when
  # the IdP granted one) for /refresh.  Both HttpOnly — the SPA never sees them.
  defp store_tokens(conn, tokens) do
    conn = put_resp_cookie(conn, "session", Map.get(tokens, "access_token", ""), cookie_opts())

    case Map.get(tokens, "refresh_token") do
      refresh when is_binary(refresh) and refresh != "" ->
        put_resp_cookie(conn, "refresh", refresh, cookie_opts())

      _ ->
        conn
    end
  end

  # HttpOnly, SameSite=Lax (the IdP's redirect back to /callback still carries
  # them), and Secure unless ${SECURE_TRANSPORT_ENV} is off (the local compose stack
  # serves plain http), so the tokens never ride cleartext in a TLS deployment.
  defp cookie_opts do
    [http_only: true, same_site: "Lax", secure: ${webPlatformModule(webModule, "SecurityHeaders")}.secure_transport?()]
  end

  # --- OIDC config (read at runtime) -----------------------------------------

  defp issuer, do: (${issuerExpr}) |> String.trim_trailing("/")
  defp client_id, do: ${clientIdExpr}
  defp client_secret, do: ${clientSecretExpr}

  defp redirect_uri,
    do: System.get_env("OIDC_REDIRECT_URI", "http://localhost:${port}${AUTH_BASE_PATH}/callback")

  defp post_login, do: System.get_env("OIDC_POST_LOGIN_REDIRECT", "/")

  # An acceptable returnTo rides an HttpOnly cookie across the IdP round trip
  # (same options as the state cookie); an unacceptable one clears any earlier.
  defp keep_return_to(conn, value) do
    if return_to_ok?(value),
      do: put_resp_cookie(conn, ${elixirString(RETURN_TO_COOKIE)}, value, cookie_opts()),
      else: delete_resp_cookie(conn, ${elixirString(RETURN_TO_COOKIE)})
  end

  # The callback re-checks the cookie value; its own query is never read.
  defp redirect_after_login(conn, value) do
    cond do
      not return_to_ok?(value) -> redirect_post_login(conn)
      String.starts_with?(value, "/") -> redirect(conn, to: value)
      true -> redirect(conn, external: value)
    end
  end

  # Acceptable: a same-origin path, or an absolute URL whose origin is, character
  # for character, one of the comma-separated ${RETURN_ORIGINS_ENV} entries.
  defp return_to_ok?(value) when is_binary(value) do
    path = Regex.compile!(@return_path_pattern)
    url = Regex.compile!(@return_url_pattern)

    Regex.match?(path, value) or
      case Regex.run(url, value) do
        [_, origin | _] -> origin in return_origins()
        _ -> false
      end
  end

  defp return_to_ok?(_), do: false

  defp return_origins do
    System.get_env(${elixirString(RETURN_ORIGINS_ENV)}, "")
    |> String.split(",")
    |> Enum.map(&String.trim/1)
    |> Enum.reject(&(&1 == ""))
  end

  # The IdP's own session lives at its end-session endpoint, which the SPA can
  # link to directly; here we only clear the local cookie and bounce home.
  defp redirect_post_login(conn) do
    target = post_login()

    if String.starts_with?(target, "http"),
      do: redirect(conn, external: target),
      else: redirect(conn, to: target)
  end

  # --- OIDC discovery + token exchange (OTP :httpc) --------------------------

  defp discovery, do: http_get_json(issuer() <> "/.well-known/openid-configuration")

  defp exchange_code(code, verifier) do
    token_request(%{
      "grant_type" => "authorization_code",
      "code" => code,
      "redirect_uri" => redirect_uri(),
      "client_id" => client_id(),
      "code_verifier" => verifier
    })
  end

  defp exchange_refresh(refresh_token) do
    token_request(%{
      "grant_type" => "refresh_token",
      "refresh_token" => refresh_token,
      "client_id" => client_id()
    })
  end

  # POST a form-urlencoded token request; {:ok, token_map} on 200, :error otherwise.
  defp token_request(form) do
    with {:ok, %{"token_endpoint" => token_endpoint}} <- discovery() do
      body = URI.encode_query(with_secret(form))

      _ = :inets.start()
      _ = :ssl.start()

      request =
        {String.to_charlist(token_endpoint), [], ~c"application/x-www-form-urlencoded", body}

      case :httpc.request(:post, request, http_opts(token_endpoint), body_format: :binary) do
        {:ok, {{_, 200, _}, _headers, resp}} ->
          case Jason.decode(resp) do
            {:ok, %{"access_token" => token} = tokens} when is_binary(token) -> {:ok, tokens}
            _ -> :error
          end

        _ ->
          :error
      end
    else
      _ -> :error
    end
  end

  defp with_secret(form) do
    case client_secret() do
      secret when is_binary(secret) and secret != "" -> Map.put(form, "client_secret", secret)
      _ -> form
    end
  end

  defp http_get_json(url) do
    _ = :inets.start()
    _ = :ssl.start()

    case :httpc.request(:get, {String.to_charlist(url), []}, http_opts(url), body_format: :binary) do
      {:ok, {{_, 200, _}, _headers, body}} -> Jason.decode(body)
      _ -> :error
    end
  end

  # https issuers verify against the system CA store; plain http (dev) needs no
  # ssl opts — :httpc imposes no https requirement, so the dev IdP works.
  defp http_opts(url) do
    if String.starts_with?(url, "https"),
      do: [ssl: [verify: :verify_peer, cacerts: :public_key.cacerts_get()]],
      else: []
  end
end
`;
}

// ---------------------------------------------------------------------------
// LiveAuth on_mount hook — WebSocket / LiveView path.
// Mirrors Auth but reads from the session instead of an Authorization header.
// ---------------------------------------------------------------------------

function renderLiveAuth(webModule: string, forwardCaller = false): string {
  const verifyDoc = `reads \\\`current_user\\\` from the session map, seeded per-request by the
  :browser pipeline's BrowserAuth plug from the verified /auth/callback session
  cookie.  A missing session bounces to the login handshake.`;
  return `# Auto-generated.
defmodule ${webModule}.LiveAuth do
  @moduledoc """
  Phoenix.LiveView on_mount hook that authenticates LiveView connections.

  Mount in a live_session to gate all LiveViews in that scope:

      live_session :default, on_mount: [${webModule}.LiveAuth] do
        live "/", DashboardLive
        ...
      end

  The \`verify_session/1\` private function ${verifyDoc}
  """

  import Phoenix.Component, only: [assign: 3]

  def on_mount(:default, _params, session, socket) do
    case verify_session(session) do
      {:ok, user} ->
        # The LiveView is its own process: make the user its ambient principal
        # too, so a scoped read (\`Repo.prepare_query/3\`) that is not handed
        # the actor explicitly reads under this user rather than raising.
        Process.put(:${RT.currentPrincipal}, user)
${
  forwardCaller
    ? `        # A typed call made from this LiveView forwards the credential the
        # browser pipeline kept in the session.
        Process.put(:${RT.callerCredential}, Map.get(session, "${RT.callerCredential}", []))
`
    : ""
}        {:cont, assign(socket, :current_user, user)}

      _ ->
        {:halt, Phoenix.LiveView.redirect(socket, to: "${AUTH_BASE_PATH}/login")}
    end
  end

  # ---------------------------------------------------------------------------
  # Mirrors Auth.verify_token but reads from session["current_user"].
  # ---------------------------------------------------------------------------

  defp verify_session(session) do
    case session do
      %{"current_user" => user} -> {:ok, user}
      _ -> {:error, :unauthenticated}
    end
  end
end
`;
}

// ---------------------------------------------------------------------------
// BrowserAuth plug (OIDC only) — the HTTP-request half of the `auth: ui`
// LiveView guard.  Runs in the `:browser` pipeline AFTER `:fetch_session`:
// it verifies the `session` cookie the /auth/callback handshake issued and
// writes the resolved principal into the Phoenix session under
// `"current_user"`, so LiveAuth.on_mount (which reads the session map) sees a
// signed-in user on the live connect.  A missing / invalid cookie leaves the
// session untouched, and LiveAuth bounces the LiveView to the login handshake.
// ---------------------------------------------------------------------------

function renderBrowserAuth(webModule: string, forwardCaller = false): string {
  return `# Auto-generated.
defmodule ${webModule}.Platform.BrowserAuth do
  @moduledoc """
  Plug (\`:browser\` pipeline) that seeds the Phoenix session's \`current_user\`
  from the verified \`session\` cookie the /auth/callback handshake issued, so
  \`${webModule}.LiveAuth.on_mount/4\` can gate LiveViews (the \`auth: ui\`
  frontend guard).  Runs after \`:fetch_session\`; a missing / invalid cookie
  leaves the session untouched (LiveAuth then redirects to the login handshake).
  """

  @behaviour Plug
  import Plug.Conn

  @impl Plug
  def init(opts), do: opts

  @impl Plug
  def call(conn, _opts) do
    case ${webModule}.Platform.Auth.session_user(conn) do
      nil -> conn
${
  forwardCaller
    ? `      user ->
        conn
        |> put_session("current_user", user)
        |> put_session("${RT.callerCredential}", ${webModule}.Platform.Auth.caller_credential(conn))
    end`
    : `      user -> put_session(conn, "current_user", user)
    end`
}
  end
end
`;
}

/** The caller's credential as outbound headers: the bearer token the plug
 *  accepted (an `Authorization` header, or the HttpOnly `session` cookie), plus the requested operating-tenant
 *  switch.  Public so `BrowserAuth` can keep
 *  it in the Phoenix session for a LiveView process. */
const CALLER_CREDENTIAL_DEF = `
  @doc false
  def caller_credential(conn) do
    bearer =
      case get_req_header(conn, "authorization") do
        [value | _] when value != "" ->
          [{"authorization", value}]

        _ ->
          conn = fetch_cookies(conn)

          case conn.cookies["session"] do
            token when is_binary(token) and token != "" -> [{"authorization", "Bearer " <> token}]
            _ -> []
          end
      end

    case get_req_header(conn, "${CURRENT_TENANT_HEADER}") do
      [org | _] when org != "" -> bearer ++ [{"${CURRENT_TENANT_HEADER}", org}]
      _ -> bearer
    end
  end
`;
