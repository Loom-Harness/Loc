import type { AuthIR, AuthValueIR, FieldIR, TypeIR, UserIR } from "../../ir/types/loom-ir.js";
import type { OrgContextPlan } from "../../ir/util/org-context.js";
import { wireCode } from "../../ir/util/wire-policy.js";
import { AUTH_BASE_PATH } from "../../util/api-base.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { ORG_CONTEXT_HEADER } from "../../util/principal.js";
import {
  RETURN_ORIGINS_ENV,
  RETURN_TO_COOKIE,
  RETURN_TO_PARAM,
  RETURN_TO_PATH_PATTERN,
  RETURN_TO_URL_PATTERN,
} from "../../util/return-to.js";
import { SECURE_TRANSPORT_ENV } from "../../util/security-headers.js";
import { TEST_RESET_PATH } from "../../util/test-reset.js";
import { audienceDeclared, audienceUnsetReason } from "../_auth/audience.js";
import { bootRequiredAuthEnv } from "../_auth/boot-required.js";
import { claimShapes, UUID_PATTERN } from "../_auth/claim-decode.js";
import { DEV_CLAIMS_HEADER, MALFORMED_DEV_CLAIMS_DETAIL } from "../_auth/dev-claims.js";
import { devStubIdExpr } from "../_auth/dev-stub-id.js";
import { claimFromOriginString } from "../_auth/origin-claim.js";
import { pyRef } from "../_imports/python.js";
import { LogEvents } from "../_obs/log-events.js";
import { registryAncestorsSql } from "../_persistence/registry-walk.js";
import { PYTHON_RUNTIME } from "../_symbols/plan.js";
import { PY_CALENDAR_DATE } from "./emit/calendar-date.js";
import { authFile, authModule, PY_FILES, PYM, vRow } from "./layout.js";
import { PY, pyIdType } from "./py-symbols.js";
import { renderPyType } from "./render-expr.js";

// ---------------------------------------------------------------------------
// Python-side auth scaffolding emitted per deployable when
// `auth: required` (and the system declares a `user { ... }` block).
// Mirrors the Hono trio (auth-emit.ts on hono/shared):
//
//   app/platform/auth/user.py       — frozen dataclass User (claim shape; fields
//                            snake_cased like every domain shape)
//   app/platform/auth/verifier.py   — registry + helper for the user-supplied
//                            verifier function
//   app/platform/auth/middleware.py — Starlette middleware mounted in app/main.py
//   app/platform/auth/routes.py     — /auth/me session probe (the `auth: ui` guard
//                            reads it; works for the verifier AND the stub)
//   app/platform/auth/oidc.py       — (OIDC only) the PyJWT + JWKS token verifier
//                            and the /auth/login|callback|logout handshake
//
// Without an `auth { oidc }` block the user calls `register_user_verifier(fn)`
// by hand (main.py ships a permissive dev stub).  With one, the generated
// OIDC verifier is auto-registered and the handshake router mounted.  The
// middleware bypass list matches the Hono/.NET sides: /health, /ready, /metrics,
// /openapi.json, /swagger (plus /auth/login|callback|logout under OIDC).
// ---------------------------------------------------------------------------

export function emitPyAuthFiles(
  user: UserIR,
  out: Map<string, string>,
  auth?: AuthIR,
  tenantClaim?: string,
  /** The operating-scope facts this deployable emits from (`orgContextPlan`). */
  plan: OrgContextPlan = { gate: false, ancestors: false },
  /** The quoted registry table the ancestors walk reads (`registryTableSql`). */
  registryTable?: string,
): void {
  // The operating-scope switch gate (`organizationContext`) exists only under
  // tenancy and only where something reads the operating org.
  const orgContext = !!tenantClaim && plan.gate;
  out.set(PY_FILES.authInit, "");
  out.set(authFile("user"), renderUserModule(user, tenantClaim, orgContext, plan.ancestors));
  out.set(authFile("verifier"), VERIFIER_PY);
  out.set(
    PY_FILES.authMiddleware,
    renderAuthMiddleware(user, !!auth, tenantClaim, orgContext, plan, registryTable),
  );
  // /auth/me is emitted whenever a backend has auth — the frontend `auth: ui`
  // guard probes it, and it works for both the OIDC verifier and the dev stub.
  out.set(authFile("routes"), renderRoutesPy(user));
  if (auth) {
    out.set(authFile("oidc"), renderOidcModule(user, auth));
  }
}

/** Render an `AuthValueIR` (literal | env) as a Python expression, read at
 *  runtime via os.environ (an unset env → "" so a verify fails loudly). */
function pyAuthValue(v: AuthValueIR | undefined, fallback = '""'): string {
  if (!v) return fallback;
  if (v.kind === "literal") return JSON.stringify(v.value);
  return `os.environ.get(${JSON.stringify(v.env)}, "")`;
}

/** Python kwargs for the dev-stub User — same defaults as Hono's
 *  `renderStubUserLiteral` (string claims "admin", arrays EMPTY — so
 *  permission-guarded surfaces deny by default — optionals None). */
export function renderPyStubUserKwargs(user: UserIR): string {
  return user.fields.map((f) => `${snake(f.name)}=${stubValueFor(f)}`).join(", ");
}

function stubValueFor(f: FieldIR): string {
  if (f.optional) return "None";
  return stubValueForType(f.type);
}

function stubValueForType(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        case "string":
          return '"admin"';
        case "int":
        case "long":
          return "0";
        case "decimal":
          return "0.0";
        case "money":
          return `${PY.Decimal}("0")`;
        case "bool":
          return "False";
        case "datetime":
          return `${PY.datetime}.fromtimestamp(0, tz=${PY.UTC})`;
        case "date":
          return `${PY_CALENDAR_DATE}(1970, 1, 1)`;
        case "guid":
          return '"00000000-0000-0000-0000-000000000000"';
        default:
          return '""';
      }
    // Already constructed through the NewType factory — the only one of the
    // five stub tables that did.  Routed through the shared arm so it stays
    // that way (and widens with the id's value type).
    // The leading `<T>Id` is written as the id-type marker so its import is
    // derived from use.
    case "id":
      return pyIdType(t.targetName) + devStubIdExpr(t, "python").slice(`${t.targetName}Id`.length);
    case "array":
      return "[]";
    default:
      return "None";
  }
}

function renderUserModule(
  user: UserIR,
  tenantClaim?: string,
  orgContext = false,
  ancestors = false,
): string {
  const fields = user.fields.map((f) => {
    const t = renderPyType(f.optional ? { kind: "optional", inner: f.type } : f.type);
    return `    ${snake(f.name)}: ${t}`;
  });
  // `currentUser.operatingOrg` — the request's OPERATING org id, present only
  // when the switch gate is emitted.  A bare class attribute (NOT a dataclass
  // field, so `asdict()` and the `/auth/me` wire skip it) that the auth
  // middleware sets once per request via `object.__setattr__` (this dataclass
  // is frozen); the system principal sets it to its event tenant.
  const operatingOrgAttr = orgContext
    ? [
        "",
        "    # The request's OPERATING org id (`organizationContext.org`): the home",
        `    # org (the tenancy claim), or the org an \`${ORG_CONTEXT_HEADER}\` header names`,
        "    # when the caller can read that registry row.  Set once per request by",
        "    # the auth middleware's fail-closed switch gate (never read off the",
        "    # token); a bare class attribute, so asdict()/the /auth/me wire never",
        "    # carries it.",
        '    operating_org = ""',
        ...(ancestors
          ? [
              "    # `organizationContext.ancestors`: the operating org and every org above",
              "    # it on the registry tree, resolved once per request (same carrier).",
              "    operating_ancestors = ()",
            ]
          : []),
      ]
    : [];
  // `User.guid_claim(name)` — the parse-to-None coercion the registry
  // self-scope reads through when the tenancy claim is declared `string` and
  // the registry's id is a `guid` (M-T3.7(c); the SQLAlchemy analogue of .NET's
  // `Guid.TryParse(...) ? new <Agg>Id(g) : null`).  Comparing a `Uuid` column
  // to raw token text runs `uuid.UUID(value)` in SQLAlchemy's bind processor,
  // so a malformed claim raised `ValueError` and answered an ordinary bad token
  // with a 500; returning None instead renders `IS NULL`, which no row with a
  // NOT NULL primary key matches — the same EMPTY read a foreign claim gives.
  // Emitted unconditionally (a method on the dataclass, not a module function)
  // so no repository gains an import for it; the claim name is generated from
  // the same IR that names the field, so the lookup cannot drift.
  const guidClaimMethod = [
    "",
    "    def guid_claim(self, name: str) -> str | None:",
    '        """The named claim parsed as a canonical UUID string, or None when it',
    "        is absent or malformed — a bad tenant claim scopes a read to nothing",
    '        instead of raising (multi-tenancy)."""',
    "        raw: object = getattr(self, name, None)",
    "        if raw is None:",
    "            return None",
    "        try:",
    "            return str(uuid.UUID(str(raw)))",
    "        except ValueError:",
    "            return None",
  ];
  return lines(
    '"""User-claim shape decoded from the inbound JWT.  Auto-generated.',
    "",
    `The verifier hook (${authFile("verifier")}) returns this exact shape;`,
    "downstream route handlers / workflow handlers / find filters reference",
    "it via the magic `currentUser` identifier.",
    "",
    "Also hosts the ambient principal carrier: the auth middleware stashes the",
    "verified User in `current_user_var` (a module-level ContextVar) alongside",
    "request.state.current_user, and `require_current_user()` reads it from any",
    "layer — so an always-on principal capability filter can scope every read",
    "without threading the principal as a method parameter (the SQLAlchemy",
    "analogue of node's `requireCurrentUser()`).  Fail-closed: an unauthenticated",
    "read raises, never leaks cross-tenant rows.",
    '"""',
    "",
    "import uuid",
    "from collections.abc import Iterator, Mapping",
    "from contextlib import contextmanager",
    "from contextvars import ContextVar",
    "from dataclasses import dataclass",
    "",
    "",
    "@dataclass(frozen=True)",
    "class User:",
    ...fields,
    // The system principal's two slots (ruling D1).  Defaulted, so every
    // verifier keeps building a request principal unchanged; `/auth/me`
    // projects the DECLARED claims only, so neither reaches the wire.
    "    # `currentUser.isSystem` — True only on the system principal an event",
    "    # reactor runs as (`system_principal()` below).",
    "    is_system: bool = False",
    "    # The originating user's id on the system principal — audit and logs",
    "    # only, never read by a gate.",
    "    caused_by: str | None = None",
    ...operatingOrgAttr,
    ...guidClaimMethod,
    "",
    "",
    "# Ambient principal carrier — set by AuthMiddleware on every authenticated",
    "# request, reset in its finally so it never leaks across requests.",
    "current_user_var: ContextVar[User | None] = ContextVar(",
    `    "${PYTHON_RUNTIME.currentPrincipalVar}", default=None`,
    ")",
    "",
    "",
    "def current_user() -> User | None:",
    '    """The ambient verified principal for the current request, or None outside',
    '    an authenticated request."""',
    "    return current_user_var.get()",
    "",
    "",
    "def require_current_user() -> User:",
    '    """The ambient verified principal — raises PermissionError when unset',
    "    (fail-closed: a principal-scoped read with no authenticated principal is",
    '    rejected, never served unscoped)."""',
    "    user = current_user_var.get()",
    "    if user is None:",
    '        raise PermissionError("unauthorized")',
    "    return user",
    ...renderPySystemPrincipal(user, tenantClaim, orgContext),
    "",
  );
}

/** `system_principal()` — the principal an event reactor runs as (ruling D1,
 *  `docs/decisions.md` D-REACTOR-SYSTEM-PRINCIPAL).  Every claim EMPTY (never
 *  the dev stub's `"admin"`), `is_system=True`, the tenancy claim (and, under
 *  the switch gate, the operating org) taken from the EVENT ORIGIN — the
 *  ambient principal's `{tenant, causedBy}` snapshot, which in-process
 *  is the request that raised the event, and on the outbox relay / a channel
 *  consumer the origin the row / envelope carried (`event_origin_frame`).
 *  No origin (a timer tick) ⇒ an empty tenant, which matches no tenant-owned
 *  row. */
function renderPySystemPrincipal(
  user: UserIR,
  tenantClaim: string | undefined,
  orgContext: boolean,
): string[] {
  const idField = user.fields.find((f) => f.name === "id") ?? user.fields[0];
  const empty = (f: FieldIR): string => {
    if (f.optional) return "None";
    if (f.type.kind === "primitive" && f.type.name === "string") return '""';
    return stubValueForType(f.type);
  };
  // `tenant` is bound only when something reads it — an auth-less-tenancy
  // principal never does, and ruff's F841 rejects an unused local.
  let kwargsReadTenant = false;
  const kwargs = user.fields.map((f) => {
    if (f.name !== tenantClaim) return `        ${snake(f.name)}=${empty(f)},`;
    const rebuilt = claimFromOriginString(f.type, "tenant", "python");
    if (rebuilt !== null) kwargsReadTenant = true;
    return rebuilt === null
      ? `        ${snake(f.name)}=${empty(f)},`
      : `        ${snake(f.name)}=${empty(f)} if tenant is None else ${rebuilt},`;
  });
  const claim = tenantClaim ? snake(tenantClaim) : undefined;
  const setsOperatingOrg = !!tenantClaim && orgContext;
  return [
    "",
    "",
    "def current_event_origin() -> dict[str, str | None] | None:",
    '    """Where an event came from (ruling D1): the ambient principal\'s tenant',
    "    claim and the originating user id (`causedBy`, audit only).  Captured",
    "    onto the outbox row and the channel envelope so",
    "    a reactor that runs after the request is gone still runs as the system",
    "    principal OF THAT TENANT.  A system principal propagates its own origin;",
    '    None outside any principal (a timer tick, boot)."""',
    "    user = current_user_var.get()",
    "    if user is None:",
    "        return None",
    "    return {",
    // The event's tenant is the OPERATING org of the raising request.
    setsOperatingOrg
      ? '        "tenant": user.operating_org or None,'
      : claim
        ? `        "tenant": None if user.${claim} is None or str(user.${claim}) == "" else str(user.${claim}),`
        : '        "tenant": None,',
    idField
      ? `        "causedBy": user.caused_by if user.is_system else str(user.${snake(idField.name)}),`
      : '        "causedBy": user.caused_by,',
    "    }",
    "",
    "",
    "def system_principal_for(origin: Mapping[str, object] | None) -> User:",
    '    """The system principal of an event origin: no claims, `is_system`, the',
    "    origin's tenant, `caused_by` for audit.  Gates are evaluated against it",
    '    normally — one that admits it says `currentUser.isSystem || …`."""',
    ...(kwargsReadTenant || setsOperatingOrg
      ? [
          '    raw_tenant = None if origin is None else origin.get("tenant")',
          "    tenant = raw_tenant if isinstance(raw_tenant, str) else None",
        ]
      : []),
    '    raw_caused_by = None if origin is None else origin.get("causedBy")',
    `    ${setsOperatingOrg ? "user =" : "return"} User(`,
    ...kwargs,
    "        is_system=True,",
    "        caused_by=raw_caused_by if isinstance(raw_caused_by, str) else None,",
    "    )",
    ...(setsOperatingOrg
      ? ['    object.__setattr__(user, "operating_org", tenant or "")', "    return user"]
      : []),
    "",
    "",
    "def system_principal() -> User:",
    '    """The principal an event reactor binds `current_user` to — the system',
    '    principal of the dispatching frame\'s event origin."""',
    "    return system_principal_for(current_event_origin())",
    "",
    "",
    "@contextmanager",
    "def event_origin_frame(origin: object) -> Iterator[None]:",
    '    """Make the system principal of `origin` the ambient principal for the',
    "    block — the outbox relay and the channel consumer open one per delivered",
    "    event, so the reactor (and every ambient-principal reader under it) sees",
    "    the triggering event's tenant.  No origin ⇒ the block runs as before",
    '    (no principal, tenant-less, fail-closed)."""',
    "    if not isinstance(origin, Mapping):",
    "        yield",
    "        return",
    "    token = current_user_var.set(system_principal_for(origin))",
    "    try:",
    "        yield",
    "    finally:",
    "        current_user_var.reset(token)",
    "",
    "",
    "@contextmanager",
    "def row_tenant_frame(tenant: object) -> Iterator[None]:",
    '    """The event origin of a tenant-owned ROW for the block: the outbox',
    "    capture, the channel envelope and a tenant-scoped fold read the ambient",
    "    origin, so an event raised on a row of another org (a write share) is",
    '    dispatched in the row tenant\'s frame.  Same tenant: the request\'s own."""',
    "    origin = current_event_origin()",
    '    if tenant is None or (origin is not None and origin.get("tenant") == str(tenant)):',
    "        yield",
    "        return",
    '    caused_by = None if origin is None else origin.get("causedBy")',
    '    with event_origin_frame({"tenant": str(tenant), "causedBy": caused_by}):',
    "        yield",
  ];
}

const VERIFIER_PY = `"""User-verifier registry.  Auto-generated.

Implement a verifier that decodes the inbound request's JWT and returns
a populated User on success (or None to reject with a 401), then
register it at app startup, BEFORE serving:

    from ${authModule("verifier")} import register_user_verifier
    register_user_verifier(my_verifier)
"""

from collections.abc import Awaitable, Callable

from fastapi import Request

from ${authModule("user")} import User

UserVerifier = Callable[[Request], Awaitable[User | None]]

_registered: UserVerifier | None = None


class MalformedDevClaimsError(Exception):
    """A present-but-undecodable \`${DEV_CLAIMS_HEADER}\` header (dev stub only).

    The auth middleware answers it 400 — refused rather than ignored, because
    ignoring it ran the request as the built-in identity.
    """

    def __init__(self) -> None:
        super().__init__(${JSON.stringify(MALFORMED_DEV_CLAIMS_DETAIL)})


def register_user_verifier(fn: UserVerifier) -> None:
    """Register the verifier.  Calling more than once overwrites."""
    global _registered
    _registered = fn


async def verify_user_or_throw(request: Request) -> User:
    """Internal — called by the middleware on every authenticated request."""
    if _registered is None:
        raise RuntimeError(
            "No user verifier is registered.  Call register_user_verifier(...) "
            "with a function that decodes the request's JWT into a User "
            "before serving."
        )
    result = await _registered(request)
    if result is None:
        raise PermissionError("unauthorized")
    return result


def assert_user_verifier_registered() -> None:
    """Verify the verifier was registered.  The app lifespan calls this at
    startup so a missing registration surfaces as a clear error instead of
    a 401 storm on the first request."""
    if _registered is None:
        raise RuntimeError(
            "No user verifier is registered.  Call register_user_verifier(...) "
            "with a JWT-decoding function before booting the HTTP server."
        )
`;

/** The principal's id key — the claim named `id`, else the first declared
 *  field.  Stamped into the RequestContext carrier (only the id rides the
 *  carrier; the full principal stays on request.state.current_user). */
export function actorIdAttr(user: UserIR): string | null {
  const field = user.fields.find((f) => f.name === "id") ?? user.fields[0];
  return field ? snake(field.name) : null;
}

function renderAuthMiddleware(
  user: UserIR,
  oidc: boolean,
  tenantClaim: string | undefined,
  orgContext: boolean,
  plan: OrgContextPlan,
  registryTable: string | undefined,
): string {
  const idAttr = actorIdAttr(user);
  // On the deployable that hosts the registry, a requested org other than the
  // home org is admitted when the caller can read that registry row through
  // the registry's read scope; elsewhere only the home org is admitted.
  const registryRow = orgContext && plan.registry ? `${plan.registry.name}Row` : undefined;
  const ancestors = orgContext && plan.ancestors && !!registryTable;
  const sessionFactory = pyRef(PYM.dbEngine, "session_factory");
  const rowRef = registryRow ? pyRef(vRow(registryRow), registryRow) : "";
  const registrySeam = registryRow
    ? [
        "",
        `_ORG_ID = ${PY.re}.compile(r"${UUID_PATTERN}", ${PY.re}.IGNORECASE)`,
        "",
        "",
        `async def _can_read_org(home: ${pyRef(authModule("user"), "User")}, org: str) -> bool:`,
        '    """True when the caller (its HOME principal) can read the registry row',
        "    `org` through the registry's read scope — the switch gate's admission",
        '    rule.  A value that is not a uuid names no registry row."""',
        "    if not _ORG_ID.match(org):",
        "        return False",
        "    token = current_user_var.set(home)",
        "    try:",
        `        async with ${sessionFactory}() as session:`,
        `            found = await session.scalar(${pyRef("sqlalchemy", "select")}(${rowRef}.id).where(${rowRef}.id == org))`,
        "            return found is not None",
        "    finally:",
        "        current_user_var.reset(token)",
        ...(ancestors
          ? [
              "",
              "",
              "async def operating_ancestors_of(org: str) -> tuple[str, ...]:",
              '    """`organizationContext.ancestors` for `org`: the org and every org above',
              "    it, walked over `parent` with `UNION` so a cycle terminates.  Resolved",
              '    once per request; the principal carries the result."""',
              "    if not _ORG_ID.match(org):",
              "        return ()",
              `    async with ${sessionFactory}() as session:`,
              "        rows = await session.execute(",
              `            ${pyRef("sqlalchemy", "text")}(${JSON.stringify(registryAncestorsSql(registryTable!, ":org"))}),`,
              '            {"org": org},',
              "        )",
              "        return tuple(str(r[0]) for r in rows)",
            ]
          : []),
      ]
    : [];
  const claimAttr = tenantClaim ? snake(tenantClaim) : null;
  // Under OIDC the /auth/login|callback|logout redirect handlers must be
  // reachable without a verified principal — bypass them.  /auth/me is NOT
  // bypassed (the guard reads the verified user).
  // The dev-only state reset (`src/util/test-reset.ts`) is bypassed for the
  // same reason as the probes: it is infra, not domain surface, and an
  // auth-bearing system's e2e suite would otherwise have to mint a principal
  // just to empty a table.  Bypassing the middleware is not bypassing
  // authentication: the route is defined only with an explicit
  // TEST_RESET=1 AND a TEST_RESET_TOKEN, and refuses (403) any
  // request whose `x-test-reset-token` header does not match that secret.
  const bypass = oidc
    ? `("/health", "/ready", "/metrics", "/openapi.json", "/swagger", "${TEST_RESET_PATH}", "${AUTH_BASE_PATH}/login", "${AUTH_BASE_PATH}/callback", "${AUTH_BASE_PATH}/logout", "${AUTH_BASE_PATH}/refresh")`
    : `("/health", "/ready", "/metrics", "/openapi.json", "/swagger", "${TEST_RESET_PATH}")`;
  return lines(
    '"""Auth middleware.  Auto-generated.',
    "",
    "Decodes the request's JWT into a User (via the registered verifier) and",
    "stashes it on the request scope as `request.state.current_user`, then",
    "stamps the principal id into the ambient RequestContext carrier.  The",
    "bypass list matches the Hono/.NET sides — framework endpoints stay",
    "anonymous so smoke tests + the OpenAPI cross-check don't need tokens.",
    '"""',
    "",
    "from fastapi import Request, Response",
    "from fastapi.responses import JSONResponse",
    "from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint",
    "",
    `from ${authModule("user")} import current_user_var`,
    `from ${authModule("verifier")} import MalformedDevClaimsError, verify_user_or_throw`,
    `from ${PYM.obsLog} import set_actor_id`,
    "",
    `BYPASS_PREFIXES = ${bypass}`,
    ...registrySeam,
    "",
    "",
    "class AuthMiddleware(BaseHTTPMiddleware):",
    "    async def dispatch(",
    "        self, request: Request, call_next: RequestResponseEndpoint",
    "    ) -> Response:",
    "        path = request.url.path",
    "        for prefix in BYPASS_PREFIXES:",
    "            if path.startswith(prefix):",
    "                return await call_next(request)",
    "        try:",
    "            user = await verify_user_or_throw(request)",
    // Dev stub only (ruling D6): a present-but-undecodable dev-claims header
    // is a malformed REQUEST, not missing credentials.
    "        except MalformedDevClaimsError as err:",
    "            return JSONResponse(",
    "                {",
    '                    "type": "about:blank",',
    '                    "title": "Bad Request",',
    '                    "status": 400,',
    '                    "detail": str(err),',
    '                    "instance": request.url.path,',
    `                    "code": ${JSON.stringify(wireCode("malformed-body"))},`,
    "                },",
    "                status_code=400,",
    '                media_type="application/problem+json",',
    "            )",
    "        except Exception:",
    // RFC 7807, the envelope every other error on this API sends, plus the
    // `WWW-Authenticate` challenge RFC 9110 §15.5.2 makes a MUST on any 401.
    '            detail = f"no valid credentials for {request.method} {request.url.path}"',
    "            return JSONResponse(",
    "                {",
    '                    "type": "about:blank",',
    '                    "title": "Unauthorized",',
    '                    "status": 401,',
    '                    "detail": detail,',
    '                    "instance": request.url.path,',
    `                    "code": ${JSON.stringify(wireCode("unauthenticated"))},`,
    "                },",
    "                status_code=401,",
    '                media_type="application/problem+json",',
    '                headers={"WWW-Authenticate": \'Bearer realm="api", error="invalid_token"\'},',
    "            )",
    // The operating-scope switch gate (`organizationContext`): after the
    // principal is verified, before it is attached.  The home org is the
    // tenancy claim; an absent / empty header operates in the home org, a
    // header equal to the home org is admitted, and any other org — or any org
    // at all when the caller has no home org — is a 403: no handler runs,
    // nothing is written.
    ...(orgContext && claimAttr
      ? [
          `        home_org = "" if user.${claimAttr} is None else str(user.${claimAttr})`,
          `        requested_org_context = request.headers.get("${ORG_CONTEXT_HEADER}", "")`,
          '        object.__setattr__(user, "operating_org", home_org)',
          "        operating_org = home_org",
          "        if requested_org_context and requested_org_context != home_org:",
          registryRow
            ? "            if not home_org or not await _can_read_org(user, requested_org_context):"
            : "            if requested_org_context != operating_org:  # registry not hosted here: home org only",
          `                ${PY.log}(`,
          `                    "${LogEvents.orgContextDenied.level}",`,
          `                    "${LogEvents.orgContextDenied.event}",`,
          "                    org_context=requested_org_context,",
          '                    reason="no_principal_scope" if not home_org else "outside_scope",',
          "                    status=403,",
          "                )",
          "                return JSONResponse(",
          "                    {",
          '                        "type": "about:blank",',
          '                        "title": "Forbidden",',
          '                        "status": 403,',
          '                        "detail": "the requested organization context is outside the caller\'s organization scope",',
          '                        "instance": request.url.path,',
          `                        "code": ${JSON.stringify(wireCode("forbidden"))},`,
          "                    },",
          "                    status_code=403,",
          '                    media_type="application/problem+json",',
          "                )",
          "            operating_org = requested_org_context",
          '        object.__setattr__(user, "operating_org", operating_org)',
          ...(ancestors
            ? [
                '        object.__setattr__(user, "operating_ancestors", await operating_ancestors_of(operating_org))',
              ]
            : []),
        ]
      : []),
    "        request.state.current_user = user",
    ...(idAttr ? [`        set_actor_id(str(user.${idAttr}))`] : []),
    "        # Stash the full principal in the ambient carrier so always-on",
    "        # principal capability filters can scope reads without a method param;",
    "        # reset in finally so it never leaks across requests.",
    "        token = current_user_var.set(user)",
    "        try:",
    "            return await call_next(request)",
    "        finally:",
    "            current_user_var.reset(token)",
    "",
  );
}

// ---------------------------------------------------------------------------
// /api/auth/me session probe — emitted whenever a backend has auth.  Returns
// the verified principal the middleware stamped onto request.state (the
// `auth: ui` frontend guard reads it); works for the verifier AND the stub.
// Mounted under the shared API base (`/api/auth`), same origin as the domain
// routes — the frontend probes `${API_BASE_URL}/auth/me`.
// ---------------------------------------------------------------------------

/** `app/platform/auth/routes.py` — the `/auth/me` session probe.
 *
 *  The body is the DECLARED `user { … }` shape, BY DECLARED NAME — NOT
 *  `asdict(user)`, which spells every field the way the dataclass does, so
 *  `tenantId` would reach the wire as `tenant_id` while the other four backends
 *  answer the declared name.  `/auth/me` is the one endpoint the
 *  frontends' `auth: ui` guard reads, so its keys are a wire contract like any
 *  other; the per-request operating org (`operating_org`) stays off it for the
 *  same reason it does on the other backends — it is scoping state, not part of
 *  the declared principal. */
function renderRoutesPy(user: UserIR): string {
  const projection = user.fields
    .map((f) => `            ${JSON.stringify(f.name)}: user.${snake(f.name)},`)
    .join("\n");
  return ROUTES_PY.replace("__PROJECTION__", projection);
}

const ROUTES_PY = `"""Auth session-probe route.  Auto-generated.

GET /api/auth/me echoes the verified current_user (the \`auth: ui\` frontend
guard reads it).  Runs through AuthMiddleware, so the principal is verified (or
the request 401'd) before this handler sees it.
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ${authModule("user")} import User

router = APIRouter(prefix="${AUTH_BASE_PATH}", tags=["auth"])


# include_in_schema=False — auth endpoints are not business operations, so they
# stay out of the OpenAPI contract (cross-backend parity: .NET excludes via
# ExcludeFromDescription, Java via @Hidden, Hono never adds them to its spec).
@router.get("/me", include_in_schema=False)
async def me(request: Request) -> JSONResponse:
    user: User | None = getattr(request.state, "current_user", None)
    if user is None:
        return JSONResponse(None)
    # The declared \`user { … }\` shape, by DECLARED name — the dataclass spells
    # its attributes snake_case, the wire spells them as the source declared
    # them (the other four backends agree on this).
    return JSONResponse(
        {
__PROJECTION__
        }
    )
`;

// ---------------------------------------------------------------------------
// OIDC verifier + redirect handshake (D-AUTH-OIDC).  PyJWT validates the
// bearer token's signature against the issuer's JWKS (discovered + cached via
// PyJWKClient), checks iss / exp / aud, and maps the configured claims onto the
// typed User.  The handshake router runs the authorization-code flow.  Config
// is read at runtime from os.environ (issuer read lazily — a module attribute
// would freeze the empty import-time env).  PyJWKClient / urllib impose no
// https requirement, so a plain-http dev issuer (the bundled Keycloak) works.
// ---------------------------------------------------------------------------

/** One `field=cast(T, <read>),` kwarg per user field.  An identifier claim
 *  (`claimShapes`) is read through `_claim_as` / `_claim_list`, so a malformed
 *  value is None (a list drops it) rather than a non-None string that would
 *  pass `currentUser.x != None`. */
function renderBuildUserKwargs(user: UserIR, auth: AuthIR): string {
  return claimShapes(user.fields, auth)
    .map(({ field: f, path, optional, list, format }) => {
      const key = snake(f.name);
      const pyType = renderPyType(f.optional ? { kind: "optional", inner: f.type } : f.type);
      const raw = `_claim(payload, ${JSON.stringify(path)})`;
      let read: string;
      if (format !== null && list) {
        const decoded = `_claim_list(${raw}, ${JSON.stringify(format)})`;
        read = optional ? `None if ${raw} is None else ${decoded}` : decoded;
      } else if (format !== null) {
        read = `_claim_as(${raw}, ${JSON.stringify(format)})`;
      } else {
        read = list ? `${raw} or []` : raw;
      }
      return `        ${key}=cast(${pyType}, ${read}),`;
    })
    .join("\n");
}

/** `_REQUIRED_CLAIMS` + the format helpers.  A required scalar claim that is
 *  absent or malformed rejects the token (→ 401); a required list is exempt
 *  (an IdP omits an empty list, read as `[]`). */
function renderClaimChecks(user: UserIR, auth: AuthIR): { defs: string; check: string } {
  const shapes = claimShapes(user.fields, auth);
  const formatted = shapes.some((s) => s.format !== null);
  const required = shapes
    .filter((s) => !s.optional && !s.list)
    .map(
      (s) =>
        `(${JSON.stringify(s.path)}, ${s.format === null ? "None" : JSON.stringify(s.format)})`,
    );
  const helpers = formatted
    ? `

_CLAIM_FORMATS: dict[str, ${PY.re}.Pattern[str]] = {
    "uuid": ${PY.re}.compile(r"${UUID_PATTERN}"),
}


def _claim_as(value: Any, fmt: str) -> str | None:
    """A claim value in its declared wire format (a UUID for a guid id), or
    None when it is absent or malformed."""
    if isinstance(value, str) and _CLAIM_FORMATS[fmt].fullmatch(value):
        return value
    return None


def _claim_list(value: Any, fmt: str) -> list[str]:
    """A list claim with its malformed elements dropped; not a list → empty."""
    if not isinstance(value, list):
        return []
    return [v for v in (_claim_as(e, fmt) for e in value) if v is not None]`
    : "";
  const read = formatted
    ? "_claim(payload, path) if fmt is None else _claim_as(_claim(payload, path), fmt)"
    : "_claim(payload, path)";
  const defs = `

# Every REQUIRED scalar claim, with its wire format for an identifier claim.  A
# verified token where one is absent or malformed does not describe a principal
# the model declares, so it is rejected (→ 401).
_REQUIRED_CLAIMS: list[tuple[str, str | None]] = [${required.join(", ")}]${helpers}`;
  const check = `    for path, fmt in _REQUIRED_CLAIMS:
        if (${read}) is None:
            ${PY.log}("debug", "auth_token_rejected", reason=f"claim {path} absent or malformed")
            return None
`;
  return { defs, check };
}

function renderOidcModule(user: UserIR, auth: AuthIR): string {
  // Env override first (12-factor): the generated compose repoints
  // OIDC_ISSUER at the bundled dev Keycloak, so a literal issuer must not
  // be baked un-overridably — with it baked, every token from the bundled
  // IdP fails `iss` validation (401, caught live by the parity 403 test).
  // A declared env-kind value reading the same var stays a single read.
  const pyEnvOverridable = (envVar: string, v: AuthValueIR | undefined): string =>
    v?.kind === "env" && v.env === envVar
      ? pyAuthValue(v)
      : `os.environ.get(${JSON.stringify(envVar)}) or ${pyAuthValue(v)}`;
  const issuerExpr = pyEnvOverridable("OIDC_ISSUER", auth.oidc.issuer);
  const clientIdExpr = pyEnvOverridable("OIDC_CLIENT_ID", auth.oidc.clientId);
  // A public client has no secret: default to the env read (None when unset)
  // so the token exchange omits client_secret rather than sending "".
  const clientSecretExpr = auth.oidc.clientSecret
    ? pyAuthValue(auth.oidc.clientSecret)
    : `os.environ.get("OIDC_CLIENT_SECRET")`;
  // `offline_access` asks the IdP for a refresh token so /refresh can rotate
  // it (M-T3.5).  Idempotent.
  const scopeList = (auth.oidc.scopes.length ? auth.oidc.scopes : ["openid"]).slice();
  if (!scopeList.includes("offline_access")) scopeList.push("offline_access");
  const scopes = scopeList.join(" ");
  const buildUser = renderBuildUserKwargs(user, auth);
  const claimChecks = renderClaimChecks(user, auth);
  const moduleText = `"""Generated OIDC verifier + redirect handshake.  Auto-generated.

Validates the inbound JWT against the issuer's JWKS and maps the configured
claims onto User; the handshake router runs the authorization-code flow and
issues the HttpOnly \`session\` cookie the verifier reads.  Loom owns no auth
runtime beyond "validate a token / drive the redirect" — the IdP owns the rest.
"""

import base64
import hashlib
import json
import os
import re
import secrets
import urllib.parse
import urllib.request
from typing import Any, cast

import jwt
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response

from ${authModule("user")} import User
from ${authModule("verifier")} import register_user_verifier
from ${PYM.httpSecurityHeaders} import SECURE_TRANSPORT

_SCOPES = ${JSON.stringify(scopes)}
${
  audienceDeclared(auth)
    ? `# The model declares an audience: one that resolves EMPTY (OIDC_AUDIENCE
# unset or "") is folded to None and rejects every token in the verifier —
# it never turns the aud check off.`
    : `# An EMPTY audience (OIDC_AUDIENCE unset or "") means "no aud check" — the
# opt-out for a model that declares no audience.  Folded to None: PyJWT given
# audience="" with verify_aud on rejects EVERY token.`
}
_AUDIENCE: str | None = (${auth.oidc.audience ? pyEnvOverridable("OIDC_AUDIENCE", auth.oidc.audience) : 'os.environ.get("OIDC_AUDIENCE")'}) or None
${
  bootRequiredAuthEnv(auth).length > 0
    ? `
# The model binds these settings to env(…), so there is no fallback: refuse to
# boot without them rather than answer every request with a 401.
for _setting, _vars in (${bootRequiredAuthEnv(auth)
        .map(
          (r) =>
            `(${JSON.stringify(r.setting)}, (${r.vars.map((v) => JSON.stringify(v)).join(", ")},))`,
        )
        .join(", ")},):
    if not any(os.environ.get(_var) for _var in _vars):
        ${PY.log}("error", "config_missing", setting=_setting, vars=", ".join(_vars))
        raise SystemExit(1)
`
    : ""
}

def _issuer() -> str:
    return (${issuerExpr}).rstrip("/")


def _client_id() -> str:
    return ${clientIdExpr}


def _client_secret() -> str | None:
    return ${clientSecretExpr}


def _redirect_uri() -> str:
    return os.environ.get("OIDC_REDIRECT_URI", "http://localhost:8000${AUTH_BASE_PATH}/callback")


def _post_login() -> str:
    return os.environ.get("OIDC_POST_LOGIN_REDIRECT", "/")


# Where a sign-in may return to: a same-origin relative path (never "//host"),
# or an absolute URL whose origin is exactly one of ${RETURN_ORIGINS_ENV}.
# Anything else returns to _post_login().
_RETURN_TO_PATH = re.compile(${JSON.stringify(RETURN_TO_PATH_PATTERN)})
_RETURN_TO_URL = re.compile(${JSON.stringify(RETURN_TO_URL_PATTERN)})
_RETURN_ORIGINS = {
    o.strip()
    for o in os.environ.get(${JSON.stringify(RETURN_ORIGINS_ENV)}, "").split(",")
    if o.strip()
}


def _returnable(value: str | None) -> bool:
    if value is None:
        return False
    if _RETURN_TO_PATH.fullmatch(value):
        return True
    m = _RETURN_TO_URL.fullmatch(value)
    return m is not None and m.group(1) in _RETURN_ORIGINS


def _get_json(url: str) -> dict[str, Any]:
    with urllib.request.urlopen(url) as resp:
        return cast(dict[str, Any], json.loads(resp.read()))


def _discovery() -> dict[str, Any]:
    return _get_json(_issuer() + "/.well-known/openid-configuration")


_jwk_client: jwt.PyJWKClient | None = None


def _jwks_client() -> jwt.PyJWKClient:
    global _jwk_client
    if _jwk_client is None:
        _jwk_client = jwt.PyJWKClient(cast(str, _discovery()["jwks_uri"]))
    return _jwk_client


def _claim(payload: dict[str, Any], path: str) -> Any:
    current: Any = payload
    for segment in path.split("."):
        if isinstance(current, dict) and segment in current:
            current = current[segment]
        else:
            return None
    return current${claimChecks.defs}


def _token_from(request: Request) -> str | None:
    header = request.headers.get("authorization")
    if header is not None and header.lower().startswith("bearer "):
        return header[7:]
    cookie = request.cookies.get("session")
    return cookie if cookie else None


async def _oidc_verifier(request: Request) -> User | None:
    token = _token_from(request)
    if token is None:
        return None${
          audienceDeclared(auth)
            ? `
    if _AUDIENCE is None:
        # A declared audience that resolves empty fails closed.
        ${PY.log}(
            "debug",
            "auth_token_rejected",
            reason=${JSON.stringify(audienceUnsetReason(auth))},
        )
        return None`
            : ""
        }
    try:
        signing_key = _jwks_client().get_signing_key_from_jwt(token)
        payload: dict[str, Any] = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256", "RS384", "RS512", "ES256", "ES384"],
            issuer=_issuer(),
            audience=_AUDIENCE,
            options={"verify_aud": _AUDIENCE is not None},
        )
    except Exception as err:
        # A rejected token is a 401, never a 500 — but say WHY at debug, so a
        # misconfigured issuer / audience is diagnosable from the log stream.
        ${PY.log}("debug", "auth_token_rejected", reason=str(err))
        return None
${claimChecks.check}    return User(
${buildUser}
    )


def register_oidc_verifier() -> None:
    """Register the generated verifier.  Called from main.py at startup."""
    register_user_verifier(_oidc_verifier)


router = APIRouter(prefix="${AUTH_BASE_PATH}", tags=["auth"])


def _base64url(raw: bytes) -> str:
    """Base64url with no padding — PKCE (RFC 7636) verifier + challenge."""
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _set_cookie(response: Response, name: str, value: str) -> None:
    """HttpOnly, SameSite=Lax (the IdP's redirect back to /callback still carries
    it), and Secure unless ${SECURE_TRANSPORT_ENV} is off (the local compose stack
    serves plain http), so the tokens never ride cleartext in a TLS deployment."""
    response.set_cookie(name, value, httponly=True, samesite="lax", secure=SECURE_TRANSPORT)


@router.get("/login", include_in_schema=False)
async def login(request: Request) -> RedirectResponse:
    authorize = cast(str, _discovery()["authorization_endpoint"])
    state = secrets.token_urlsafe(16)
    # PKCE (RFC 7636): mint a verifier, send only its S256 challenge to the IdP,
    # stash the verifier in an HttpOnly cookie for /callback.
    verifier = _base64url(secrets.token_bytes(32))
    challenge = _base64url(hashlib.sha256(verifier.encode("ascii")).digest())
    query = urllib.parse.urlencode(
        {
            "response_type": "code",
            "client_id": _client_id(),
            "redirect_uri": _redirect_uri(),
            "scope": _SCOPES,
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    response = RedirectResponse(authorize + "?" + query)
    _set_cookie(response, "oidc_state", state)
    _set_cookie(response, "oidc_verifier", verifier)
    # Remember where the user was, when it is a path this origin may return to.
    return_to = request.query_params.get(${JSON.stringify(RETURN_TO_PARAM)})
    if return_to is not None and _returnable(return_to):
        _set_cookie(response, ${JSON.stringify(RETURN_TO_COOKIE)}, return_to)
    else:
        response.delete_cookie(${JSON.stringify(RETURN_TO_COOKIE)})
    return response


@router.get("/callback", include_in_schema=False)
async def callback(request: Request) -> Response:
    code = request.query_params.get("code")
    state = request.query_params.get("state")
    verifier = request.cookies.get("oidc_verifier")
    if not code or not state or state != request.cookies.get("oidc_state") or not verifier:
        return JSONResponse({"error": "invalid_state"}, status_code=400)
    tokens = _exchange_code(code, verifier)
    if tokens is None:
        return JSONResponse({"error": "token_exchange_failed"}, status_code=401)
    return_to = request.cookies.get(${JSON.stringify(RETURN_TO_COOKIE)})
    target = return_to if return_to is not None and _returnable(return_to) else _post_login()
    response: Response = RedirectResponse(target)
    _store_tokens(response, tokens)
    response.delete_cookie("oidc_state")
    response.delete_cookie("oidc_verifier")
    response.delete_cookie(${JSON.stringify(RETURN_TO_COOKIE)})
    return response


@router.post("/refresh", include_in_schema=False)
async def refresh(request: Request) -> Response:
    """Silent renewal — exchange the stored refresh token for a fresh access
    token WITHOUT another IdP round-trip, and ROTATE it (the IdP returns a new
    refresh token; _store_tokens overwrites the cookie → single-use)."""
    token = request.cookies.get("refresh")
    if not token:
        return JSONResponse({"error": "no_refresh_token"}, status_code=401)
    tokens = _exchange_refresh(token)
    if tokens is None:
        # Spent or revoked — clear both cookies so the SPA falls back to a full
        # /login instead of looping on a dead token.
        response: Response = JSONResponse({"error": "refresh_failed"}, status_code=401)
        response.delete_cookie("session")
        response.delete_cookie("refresh")
        return response
    ok: Response = JSONResponse({"ok": True})
    _store_tokens(ok, tokens)
    return ok


@router.get("/logout", include_in_schema=False)
async def logout() -> RedirectResponse:
    response = RedirectResponse(_post_login())
    response.delete_cookie("session")
    response.delete_cookie("refresh")
    return response


def _store_tokens(response: Response, tokens: dict[str, Any]) -> None:
    """Persist the access token as the session cookie and the refresh token
    (when granted) for /refresh.  Both HttpOnly — the SPA never sees them."""
    access = tokens.get("access_token")
    _set_cookie(response, "session", access if isinstance(access, str) else "")
    refresh_token = tokens.get("refresh_token")
    if isinstance(refresh_token, str) and refresh_token:
        _set_cookie(response, "refresh", refresh_token)


def _token_request(form: dict[str, str]) -> dict[str, Any] | None:
    """POST a form-urlencoded token request; None on any failure."""
    secret = _client_secret()
    if secret:
        form["client_secret"] = secret
    data = urllib.parse.urlencode(form).encode()
    headers = {"content-type": "application/x-www-form-urlencoded"}
    token_request = urllib.request.Request(
        cast(str, _discovery()["token_endpoint"]), data=data, headers=headers
    )
    try:
        with urllib.request.urlopen(token_request) as resp:
            return cast(dict[str, Any], json.loads(resp.read()))
    except Exception:
        return None


def _exchange_code(code: str, verifier: str) -> dict[str, Any] | None:
    return _token_request(
        {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": _redirect_uri(),
            "client_id": _client_id(),
            "code_verifier": verifier,
        }
    )


def _exchange_refresh(refresh_token: str) -> dict[str, Any] | None:
    return _token_request(
        {
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": _client_id(),
        }
    )
`;
  return moduleText;
}
