import { audienceDeclared, audienceUnsetReason } from "../../../generator/_auth/audience.js";
import { bootRequiredAuthEnv } from "../../../generator/_auth/boot-required.js";
import {
  type ClaimShape,
  claimShapes,
  UUID_PATTERN,
} from "../../../generator/_auth/claim-decode.js";
import {
  DEV_AUTH_ENV,
  DEV_CLAIMS_HEADER,
  MALFORMED_DEV_CLAIMS_DETAIL,
  nodeDevClaimFields,
} from "../../../generator/_auth/dev-claims.js";
import { devStubIdExpr } from "../../../generator/_auth/dev-stub-id.js";
import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { kitFile } from "../../../generator/_kit/kit.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { TS_MONEY_GRAMMAR } from "../../../generator/typescript/codec-spelling.js";
import { renderPrincipalCopyModule } from "../../../generator/typescript/emit/audit-history.js";
import {
  authFile,
  authModule,
  barrel,
  NODE_MODULES,
  obsModule,
} from "../../../generator/typescript/layout.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { readOnlyListType } from "../../../generator/typescript/render-expr.js";
import { renderModuleType } from "../../../generator/typescript/render-module-expr.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { hostedAskedRegistry, hostedClosableRegistry } from "../../../ir/plan/closed-org.js";
import { systemHasCrossOrgEmits } from "../../../ir/plan/cross-org-emit.js";
import {
  type EffectivePermissionsPlan,
  effectivePermissions,
  roleGrantsTable,
} from "../../../ir/plan/effective-permissions.js";
import { type MembershipBindPlan, membershipRole } from "../../../ir/plan/membership-role.js";
import {
  type OrgAdmission,
  type OrgAdmissionRule,
  orgAdmission,
} from "../../../ir/plan/org-admission.js";
import {
  copiesHomeTenant,
  copiesOperatingTenant,
  principalCopy,
  systemSlots,
} from "../../../ir/plan/principal-copy.js";
import {
  type ServicePrincipalPlan,
  servicePrincipals,
  usesWithUser,
} from "../../../ir/plan/service-principals.js";
import { usesTestClock } from "../../../ir/plan/test-clock.js";
import type {
  AuthIR,
  AuthValueIR,
  FieldIR,
  SystemIR,
  TenantSourceIR,
  TypeIR,
  UserIR,
} from "../../../ir/types/loom-ir.js";
import { type TenantContextPlan, tenantContextPlan } from "../../../ir/util/current-tenant.js";
import {
  frameworkReasonPhrase,
  reasonPhrase,
  wireCode,
  wireStatus,
} from "../../../ir/util/wire-policy.js";
import { AUTH_BASE_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import {
  ACCESS_REASON_HEADER,
  ACCESS_REASON_MAX_LENGTH,
  CURRENT_TENANT_HEADER,
  LINK_TENANT_PARAM,
  PRINCIPAL_ROLE,
  TENANT_PATH_HEADER,
} from "../../../util/principal.js";
import {
  RETURN_ORIGINS_ENV,
  RETURN_TO_COOKIE,
  RETURN_TO_PARAM,
  RETURN_TO_PATH_PATTERN,
  RETURN_TO_URL_PATTERN,
  SIGN_IN_FAILED_PARAM,
} from "../../../util/return-to.js";
import { RUNTIME_HEADERS } from "../../../util/runtime-wire-names.js";
import {
  SECURE_TRANSPORT_ENV,
  SECURE_TRANSPORT_OFF_VALUES,
} from "../../../util/security-headers.js";
import { type CallersPlan, renderCallers } from "./auth-callers.js";

// ---------------------------------------------------------------------------
// Hono-side auth scaffolding emitted per deployable when `auth: required`.
// Three small files always, two more under an OIDC `auth { … }` block:
//
//   auth/user-types.ts — strongly-typed User shape (matches the C#
//                        record one-for-one; cross-platform contract
//                        check verifies)
//   auth/verifier.ts   — registry + helper for the user-supplied
//                        verifier function
//   auth/middleware.ts — Hono middleware mounted in http/index.ts
//   auth/oidc.ts       — (OIDC only) the generated `jose`-backed token
//                        verifier filling the verifier seam (D-AUTH-OIDC)
//   auth/handshake.ts  — (OIDC only) the /auth/login|callback|logout
//                        redirect handlers
//
// Without an `auth { … }` block the user calls `registerUserVerifier(fn)`
// by hand (index.ts ships a permissive dev stub).  With one, the
// generated OIDC verifier is registered automatically.  The routes the
// middleware answers without sign-in are the plan's (`anonymousRoutes`).
// ---------------------------------------------------------------------------

export function emitAuthFiles(
  sys: SystemIR,
  out: Map<string, string>,
  hostedContextNames: readonly string[] = [],
  /** `METHOD /path` of every route answered without sign-in
   *  (`anonymousRoutes`, `src/ir/plan/entry-surface.ts`). */
  anonymous: readonly string[] = [],
  /** `METHOD /path` of the routes that read a missing membership as an absent
   *  role instead of a 403 (`membershipRoleExemptRoutes`). */
  membershipExempt: readonly string[] = [],
  /** How this deployable's request names its tenant (`tenantSourceOf`). */
  tenantSource?: TenantSourceIR,
  /** `METHOD /path` of the routes that enter no tenant, reached by a caller whose
   *  own tenant is closed (`orglessEntryRoutes`). */
  orgless: readonly string[] = [],
  /** Wire paths of the link-only routes, which read the tenant from the query
   *  (`linkOnlyRoutes`, `src/ir/plan/link-tenant.ts`). */
  linkPaths: readonly string[] = [],
  /** `METHOD /path` of the caller's own memberships feed, which binds pending
   *  invites whether or not the caller is a member (`membershipFeedRoutes`). */
  membershipFeed: readonly string[] = [],
  /** Also write `platform/auth/callers.ts`, for a project whose entries hand their
   *  body a `work`. */
  callers = false,
  /** A rule may refuse with `params` inside a block of another tenant or of a service principal. */
  refusesInBlocks = false,
): void {
  if (!sys.user) return;
  const membership = membershipRole(sys) !== undefined;
  const oidc = sys.auth;
  // The tenancy claim field, when the system declares `tenancy using …`.
  const tenantClaim = sys.tenancy?.claimField;
  // The operating-scope facts (`currentTenant`): the switch gate is
  // emitted only when the system declares tenancy and something in it reads
  // the operating scope (a `tenantOwned` floor does).  Otherwise the header is
  // never consulted and the principal is exactly the declared claims.
  const plan = tenantContextPlan(sys, hostedContextNames, tenantSource);
  out.set(authFile("user-types"), renderUserTypes(sys.user, plan, membership));
  out.set(authFile("verifier"), renderVerifier());
  out.set(authFile("principal-copy"), renderPrincipalCopyModule(principalCopy(sys) ?? []));
  // What admits a tenant other than the caller's own, and whether it is recorded.
  const admission = orgAdmission(sys, hostedContextNames, tenantSource);
  const closable = hostedClosableRegistry(sys, hostedContextNames) !== undefined;
  out.set(
    authFile("middleware"),
    renderMiddleware(
      sys.user,
      !!oidc,
      tenantClaim,
      plan,
      anonymous,
      membership,
      membershipExempt,
      admission,
      effectivePermissions(sys),
      membershipRole(sys)?.bind,
      {
        list: servicePrincipals(sys),
        used: usesWithUser(sys),
        keepsHome: copiesHomeTenant(principalCopy(sys)),
        entersTenants: copiesOperatingTenant(principalCopy(sys)),
      },
      systemHasCrossOrgEmits(sys),
      closable ? orgless : undefined,
      hostedAskedRegistry(sys, hostedContextNames) !== undefined,
      tenantSource?.kind === "path" ? [] : linkPaths,
      membershipFeed,
      refusesInBlocks,
      callers,
    ),
  );
  if (callers)
    out.set(
      authFile("callers"),
      renderCallers(
        callersPlan(sys, plan, closable, {
          asksRegistry: hostedAskedRegistry(sys, hostedContextNames) !== undefined,
          refusesInBlocks,
        }),
      ),
    );
  out.set(
    authFile("openapi-security"),
    renderOpenApiSecurity(
      !!oidc,
      plan.gate,
      closable,
      tenantSource?.kind === "path" ? [] : linkPaths,
    ),
  );
  // The session routes (always `/auth/me`, plus the OIDC redirect handshake
  // when an `auth { oidc }` block is present) are emitted whenever a
  // backend has auth — the frontend `auth: ui` guard probes `/auth/me`,
  // which works for both the OIDC verifier and the dev stub.
  out.set(authFile("handshake"), renderHandshake(oidc));
  out.set(authFile("principal.wire"), renderPrincipalWire(sys.user, !!oidc, membership));
  out.set(authFile("session-cookie"), kitFile("node", authFile("session-cookie")));
  // Only the OIDC sign-in issues a cookie, so only it needs the origin check.
  if (oidc) out.set(authFile("cookie-origin"), kitFile("node", authFile("cookie-origin")));
  if (oidc) out.set(authFile("provider"), kitFile("node", authFile("provider")));
  if (oidc) out.set(authFile("oidc"), renderOidcVerifier(sys.user, oidc, usesTestClock(sys)));
  // The dev stub gets its own module for the same reason the OIDC verifier
  // does: anything that boots this project WITHOUT running `index.ts` — the
  // behavioural harness and the playground preview boot `createApp` directly —
  // must be able to register the SAME identity instead of hand-writing a copy
  // (a hand-written `{ id, tenantId }` copy that ignored the declared
  // `user { … }` shape is how a recorded `/api/auth/me` once carried a
  // principal no generated backend produces).
  //
  // Emitted under `auth { oidc }` as well, for the playground preview alone:
  // it runs this backend in a browser worker with no IdP reachable, so the
  // OIDC verifier cannot verify anything there and the preview registers the
  // stub instead.  `index.ts` registers ONLY the OIDC verifier in that case,
  // so the stub is inert in every real run — the compose stack's bundled dev
  // IdP is what local testing signs in with.
  out.set(authFile("dev-stub"), renderDevStubVerifier(sys.user, !!oidc));
}

/** `auth/openapi-security.ts` — what the served OpenAPI document says about
 *  authentication.  The middleware authenticates every request that reaches a
 *  route outside \`ANONYMOUS_ROUTES\` (a refused one is the 401 below), so the
 *  document marks exactly those operations: the security requirement, and the
 *  401 problem the middleware answers.  A 403 is declared by the operation's
 *  own route, where a gate can refuse it.  The scheme is a bearer token; under
 *  \`auth { oidc }\` the verifier also reads the \`session\` cookie the
 *  handshake issues, so that is a second, alternative scheme.  The enforcement
 *  posture (\`denyByDefault\` / \`opt\`) decides which authorization checks
 *  exist, not whether a caller is authenticated, so it does not enter here.
 *
 *  When the system declares the operating-scope switch (\`tenantContext\`), the
 *  middleware honours the \`${CURRENT_TENANT_HEADER}\` header on every request it
 *  authenticates and refuses a tenant outside the caller's scope with a 403, so
 *  each of those operations also lists the optional header and a 403. */
function renderOpenApiSecurity(
  oidc: boolean,
  tenantContext: boolean,
  closable: boolean,
  linkPaths: readonly string[],
): string {
  // A refused tenant switch, and a closed tenant, answer 403 before the route runs.
  const forbids = tenantContext || closable;
  const links = tenantContext ? linkPaths : [];
  const status = wireStatus("unauthenticated");
  const schemes = oidc
    ? `{
  bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
  sessionCookie: { type: "apiKey", in: "cookie", name: "session" },
}`
    : `{
  bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
}`;
  const requirement = oidc ? `[{ bearerAuth: [] }, { sessionCookie: [] }]` : `[{ bearerAuth: [] }]`;
  const linkDoc =
    links.length > 0
      ? `/** Routes a browser follows as links: they read the tenant from the query. */
const LINK_ROUTES: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(links)});
const LINK_TENANT_PARAMETER = {
  name: ${JSON.stringify(LINK_TENANT_PARAM)},
  in: "query",
  required: false,
  schema: { type: "string", format: "uuid" },
};

`
      : "";
  return `// Auto-generated.
import { ANONYMOUS_ROUTES } from "${authModule("middleware")}";

type Operation = {
  security?: unknown;
  parameters?: unknown[];
  responses?: Record<string, unknown>;
};
type Document = {
  paths?: Record<string, Record<string, unknown>>;
  components?: Record<string, unknown>;
};

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

const SECURITY_SCHEMES = ${schemes};

const SECURITY = ${requirement};

${
  tenantContext
    ? `const CURRENT_TENANT_PARAMETER = {
  name: ${JSON.stringify(CURRENT_TENANT_HEADER)},
  in: "header",
  required: false,
  description:
    "Operate in this tenant instead of the caller's home tenant. Admitted when the caller can read the tenant's registry row; any other value is refused with 403.",
  schema: { type: "string", format: "uuid" },
};

`
    : ""
}${
  forbids
    ? `const FORBIDDEN = {
  description: ${JSON.stringify(reasonPhrase(wireStatus("forbidden")))},
  content: {
    "application/problem+json": { schema: { $ref: "#/components/schemas/ProblemDetails" } },
  },
};

`
    : ""
}const UNAUTHORIZED = {
  description: ${JSON.stringify(frameworkReasonPhrase(status))},
  headers: {
    "WWW-Authenticate": {
      description: "The bearer challenge (RFC 6750 §3).",
      schema: { type: "string" },
    },
  },
  content: {
    "application/problem+json": { schema: { $ref: "#/components/schemas/ProblemDetails" } },
  },
};

${linkDoc}/** The document with its security scheme declared and every operation the
 *  middleware authenticates carrying the requirement and the ${status}. */
export function withOpenApiSecurity<D extends object>(document: D): D {
  const doc = document as unknown as Document;
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method] as Operation | undefined;
      if (!op || ANONYMOUS_ROUTES.has(\`\${method.toUpperCase()} \${path}\`)) continue;
      op.security = SECURITY;
      op.responses = { ${forbids ? `${wireStatus("forbidden")}: FORBIDDEN, ` : ""}...op.responses, ${status}: UNAUTHORIZED };${
        tenantContext
          ? `
      op.parameters = [...(op.parameters ?? []), { $ref: "#/components/parameters/TenantContext" }];${
        links.length > 0
          ? `
      if (method === "get" && LINK_ROUTES.has(path)) op.parameters.push(LINK_TENANT_PARAMETER);`
          : ""
      }`
          : ""
      }
    }
  }
  doc.components = {
    ...doc.components,${
      tenantContext
        ? `
    parameters: { ...(doc.components?.parameters as object), TenantContext: CURRENT_TENANT_PARAMETER },`
        : ""
    }
    securitySchemes: SECURITY_SCHEMES,
  };
  return document;
}
`;
}

/** The permissive dev-stub verifier: accepts every request as a built-in
 *  identity filling every field the `user { … }` block declares, with an
 *  optional base64-JSON `x-dev-claims` override merged over it. */
function renderDevStubVerifier(user: UserIR, oidc: boolean): string {
  // The header is read through the shared classifier (src/util/dev-claims.ts):
  // a key it does not carry (undeclared, or declared with another shape) is
  // ignored, and a carried claim whose value does not have its declared shape
  // leaves the header describing no principal, so the stub refuses it (401, as
  // the OIDC verifier answers a token that lacks a required claim).  Keeping
  // the built-in value instead would run the request as the admin-shaped
  // identity.
  const carried = nodeDevClaimFields(user.fields);
  const carriedTable =
    carried.length > 0
      ? `
/** The declared shape of a carried claim. */
type ClaimKind = "string" | "stringList" | "bool";

/** The claims the \`${RUNTIME_HEADERS.devClaims}\` header carries: the declared
 *  \`string\`, \`string[]\` and \`bool\` ones.  Any other key in it is ignored. */
const CARRIED_CLAIMS: readonly { name: string; kind: ClaimKind; optional: boolean }[] = [
${carried
  .map(
    (c) =>
      `  { name: ${JSON.stringify(c.field.name)}, kind: ${JSON.stringify(c.kind)}, optional: ${c.optional} },`,
  )
  .join("\n")}
];

/** Whether a claim value has its declared shape.  A JSON null is the claim
 *  absent, which only an optional one may be. */
function hasClaimShape(value: unknown, kind: ClaimKind, optional: boolean): boolean {
  if (value === null) return optional;
  if (kind === "stringList") return Array.isArray(value) && value.every((v) => typeof v === "string");
  return typeof value === (kind === "bool" ? "boolean" : "string");
}
`
      : "";
  const mergeClaims =
    carried.length > 0
      ? `
    const claims = new Map<string, unknown>(Object.entries(decoded));
    const sent = CARRIED_CLAIMS.filter((c) => claims.has(c.name));
    // A wrong-shaped value describes no principal: refuse the request rather
    // than run it as the built-in identity.
    if (sent.some((c) => !hasClaimShape(claims.get(c.name), c.kind, c.optional))) return null;
    return { ...base, ...Object.fromEntries(sent.map((c) => [c.name, claims.get(c.name)])) };`
      : `
    // No declared claim is carryable, but a malformed header still refuses.
    return base;`;
  const usage = oidc
    ? ` *  PREVIEW-ONLY under this system's \`auth { oidc }\` block: \`bootApp\` registers
 *  the OIDC verifier and calls this only under \`verifier: "dev-stub"\`, which
 *  \`index.ts\` never passes, so a running server ignores \`${RUNTIME_HEADERS.devClaims}\`.
 *  It is for a host that reaches no identity provider.  Locally,
 *  sign in through the compose stack's bundled dev IdP.`
    : ` *  Dev-only: a client can override the claims by sending a
 *  base64-encoded JSON object in \`${RUNTIME_HEADERS.devClaims}\`; absent the header the
 *  built-in identity is used, and a header that is present but does not decode
 *  to a JSON object is refused with 400.
 *
 *  REPLACE for production by calling \`registerUserVerifier(...)\` with a real
 *  JWT-decoding implementation, or declare an \`auth { oidc { … } }\` block to
 *  get the generated OIDC verifier instead.`;
  return `// Auto-generated.
${tsImportSlot(barrel("ids"))}
${tsImportSlot(barrel("value-objects"))}
import type { UserClaims } from "${authModule("user-types")}";
import { registerUserVerifier } from "${authModule("verifier")}";
${carriedTable}
/** Register the DEV-STUB verifier.  \`enabled\` (\`bootApp\` passes it from
 *  ${DEV_AUTH_ENV}=1 or the host's \`verifier: "dev-stub"\`): accept every request
 *  as a built-in identity carrying one value per field the system's
 *  \`user { … }\` block declares, so \`/auth/me\` answers the full declared
 *  shape.  Not enabled: refuse every request.
 *
${usage} */
export function registerDevStubVerifier(enabled: boolean): void {
  registerUserVerifier((req) => {
    // Off: refuse every request (401), a forged dev-claims header included.
    if (!enabled) return null;
    const base = devStubClaims();
    const injected = req.headers.get("${RUNTIME_HEADERS.devClaims}");
    if (!injected) return base;
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(injected, "base64").toString("utf8"));
    } catch {
      throw new MalformedDevClaimsError();
    }
    // A present header that does not decode to a JSON OBJECT is refused (400,
    // see the auth middleware) rather than ignored: falling back to the
    // built-in identity let a test that meant to run as a narrow principal
    // run as this one instead.
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new MalformedDevClaimsError();
    }${mergeClaims}
  });
}

/** The built-in dev-stub identity: one value per declared \`user { … }\` field.
 *  Also the principal a context integration test runs as, with its
 *  \`as { … }\` claims spread over it.
 *
 *  ANNOTATED on purpose: the return type checks the literal against the
 *  declared claim shape, so a raw \`"0000…"\` string in a
 *  \`customerId: Ids.CustomerId\` slot fails \`tsc --noEmit\`. */
export function devStubClaims(): UserClaims {
  return ${indentBy(renderStubUserLiteral(user), "  ")};
}

/** Thrown by the dev stub for a present-but-undecodable \`${RUNTIME_HEADERS.devClaims}\`
 *  header; the auth middleware answers it 400, not 401. */
export class MalformedDevClaimsError extends Error {
  constructor() {
    super(${JSON.stringify(MALFORMED_DEV_CLAIMS_DETAIL)});
    this.name = "MalformedDevClaimsError";
  }
}
`;
}

/** Re-indent a multi-line literal's continuation lines under `pad`. */
function indentBy(s: string, pad: string): string {
  return s.split("\n").join(`\n${pad}`);
}

/** The principal's id key — the claim named `id`, else the first declared
 *  field.  Stamped onto the carrier as `actorId` (the who-computed slice
 *  audit / provenance read); only the id rides it, the full principal stays
 *  on `currentUser`. */
export function actorIdField(user: UserIR): string | null {
  const field = user.fields.find((f) => f.name === "id") ?? user.fields[0];
  return field ? field.name : null;
}

/** Render an `AuthValueIR` (literal | env reference) as a TS expression. */
function authValueExpr(v: AuthValueIR | undefined, fallback = '""'): string {
  if (!v) return fallback;
  if (v.kind === "literal") return JSON.stringify(v.value);
  // Dot access when the env-var name is a valid identifier (biome's
  // useLiteralKeys prefers it); bracket otherwise.
  const access = /^[A-Za-z_$][\w$]*$/.test(v.env)
    ? `process.env.${v.env}`
    : `process.env[${JSON.stringify(v.env)}]`;
  return `${access} ?? ""`;
}

/** `process.env.<canonical var> ?? <declared>` — the deploy environment
 *  overrides the declared auth value (12-factor: the generated compose
 *  repoints OIDC_ISSUER / OIDC_CLIENT_ID at the bundled dev Keycloak, so a
 *  literal must not be baked un-overridably — with it baked, every token
 *  from the bundled IdP fails `iss` validation).  A declared env-kind value
 *  reading the same var stays a single read. */
function envOverridableExpr(envVar: string, v: AuthValueIR | undefined): string {
  if (v?.kind === "env" && v.env === envVar) return authValueExpr(v);
  return `process.env.${envVar} ?? ${authValueExpr(v)}`;
}

function renderUserTypes(user: UserIR, plan: TenantContextPlan, membership: boolean): string {
  const tenantContext = plan.gate;
  // User shape lives in its own module so any per-aggregate file (or
  // workflow route) can `import type { User }` without
  // pulling the verifier registry alongside.
  const fields = user.fields.map((f) => {
    // FieldIR.optional is already encoded via the type when the source
    // wrote `T?`.  For simplicity we surface the raw declared type and
    // let renderModuleType handle `optional` / `array`.
    const t = f.optional
      ? renderModuleType({ kind: "optional", inner: f.type })
      : renderModuleType(f.type);
    return `  ${f.name}: ${t};`;
  });
  // The same, as a body holds them (`principalScope` freezes the user).
  const kept = user.fields.map((f) => {
    const type: TypeIR =
      f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type;
    return `  readonly ${f.name}: ${readOnlyListType(renderModuleType(type), type)};`;
  });
  // `UserClaims` is the raw token→field projection the verifier returns; the
  // request principal `User` extends it with the derived, per-request
  // `operatingTenant` when the operating-scope switch gate is emitted.  The split
  // keeps the verifier free of the derived member (the token does not carry
  // it) while every domain-code `import { User }` sees it.
  // The system principal's two built-in slots (ruling D1): OPTIONAL, so a
  // request principal is built and serialized exactly as before (`/auth/me`
  // is unchanged) — only `systemPrincipal()` (auth/middleware.ts) sets them.
  const slots = systemSlots(user);
  const systemSlotLines = [
    "  /** `currentUser.isSystem` — true only on the system principal an event",
    "   *  reactor runs as; absent (false) on every request principal. */",
    "  readonly isSystem?: boolean;",
    "  /** The originating user's id on the system principal — audit and logs",
    "   *  only, never read by a gate. */",
    "  readonly causedBy?: string | null;",
    "  /** The copy of the originating user on the system principal: what a",
    "   *  `with currentUser = cause` delivery re-checks a registry rule with. */",
    `  readonly ${slots.causeCopy}?: Readonly<Record<string, unknown>> | null;`,
    "  /** On the system principal of a delivery between two orgs: the tenant it",
    "   *  was sent from.  Null within one tenant. */",
    `  readonly ${slots.sentFrom}?: string | null;`,
  ];
  const userDecl = [
    "/** Who a body runs for.  Nothing in it can be changed. */",
    "export interface User {",
    ...kept,
    ...systemSlotLines,
    ...(tenantContext
      ? [
          "  /** The request's OPERATING org (`currentTenant`) — the",
          `   *  caller's home tenant (the tenancy claim), or the tenant a \`${CURRENT_TENANT_HEADER}\``,
          "   *  header names when the caller can read that registry row.  Set once,",
          "   *  by the auth middleware's fail-closed switch gate; never read off the token. */",
          "  readonly operatingTenant: string;",
        ]
      : []),
    ...(membership && !user.fields.some((f) => f.name === "role")
      ? [
          "  /** `currentUser.role` — the role of the caller's active membership in the",
          "   *  operating tenant (`membershipRoleMiddleware`); null on a route that admits a",
          "   *  caller with none. */",
          "  readonly role?: string | null;",
        ]
      : []),
    "}",
  ];
  return (
    lines(
      "// Auto-generated.",
      "// User-claim shape decoded from the inbound JWT.  The verifier",
      "// hook (platform/auth/verifier.ts) returns `UserClaims`; the auth middleware",
      "// derives the request principal `User` from it.  Downstream route",
      "// handlers / workflow handlers reference `User` via the magic",
      "// `currentUser` identifier.",
      tsImportSlot(barrel("ids")),
      tsImportSlot(barrel("value-objects")),
      "export interface UserClaims {",
      ...fields,
      "}",
      "",
      ...userDecl,
    ) + "\n"
  );
}

function renderVerifier(): string {
  return `// Auto-generated.
import type { UserClaims } from "${authModule("user-types")}";

/** Verifier hook the user implements: decode the inbound request's
 *  JWT, return the populated claim shape on success, return null (or
 *  throw) to reject with a 401.  Register your implementation at app
 *  startup, BEFORE calling \`serve(...)\`.  The auth middleware derives
 *  the request principal (\`User\`) from the returned claims. */
export type UserVerifier = (req: Request) => Promise<UserClaims | null> | UserClaims | null;

let registered: UserVerifier | null = null;

/** Register the verifier.  Calling more than once overwrites. */
export function registerUserVerifier(fn: UserVerifier): void {
  registered = fn;
}

/** Internal — called by the middleware on every authenticated request. */
export async function verifyUserOrThrow(req: Request): Promise<UserClaims> {
  if (!registered) {
    throw new Error(
      "No user verifier is registered.  Call registerUserVerifier(...) " +
        "with a function that decodes the request's JWT into a User " +
        "before serving.",
    );
  }
  const result = await registered(req);
  if (result === null || result === undefined) {
    throw new Error("unauthorized");
  }
  return result;
}

/** Verify the verifier was registered.  The HTTP composer calls this
 *  at startup so a missing registration surfaces as a clear error
 *  instead of a 401 storm on the first request. */
export function assertUserVerifierRegistered(): void {
  if (!registered) {
    throw new Error(
      "No user verifier is registered.  Call registerUserVerifier(...) " +
        "with a JWT-decoding function before booting the HTTP server.",
    );
  }
}
`;
}

/** `/api/files/{name}` → a regex literal matching one request path. */
function linkPattern(path: string): string {
  const source = path
    .split(/\{[^}]+\}/)
    .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
    .join("[^/]+");
  return `/^${source.replaceAll("/", "\\/")}$/`;
}

function renderMiddleware(
  user: UserIR,
  oidc: boolean,
  tenantClaim: string | undefined,
  plan: TenantContextPlan,
  anonymous: readonly string[],
  membership: boolean,
  membershipExempt: readonly string[],
  admission: OrgAdmission | undefined,
  grants: EffectivePermissionsPlan | undefined,
  bindPlan: MembershipBindPlan | undefined,
  principals: PrincipalsSeam,
  crossOrg: boolean,
  /** Set when a tenant can be closed and this deployable hosts the registry: the
   *  routes that enter no tenant. */
  closedOrgless: readonly string[] | undefined,
  /** Set when this deployable asks its registry whether a tenant may be entered. */
  asksRegistry: boolean,
  linkPaths: readonly string[],
  membershipFeed: readonly string[],
  /** A rule may refuse with `params` inside a block of another tenant or of a service principal. */
  refusesInBlocks: boolean,
  /** `callers.ts` shares the role tables and helpers. */
  shared = false,
): string {
  const tenantContext = plan.gate;
  const host = admission !== undefined;
  const recordsAccess = admission?.recorded ?? false;
  const admitsMember = admission?.by.includes("activeMembership") ?? false;
  // A closed tenant is refused once the operating tenant is known and before the entry
  // is recorded or the principal attached.
  const refuseClosed = (org: string): string[] =>
    closedOrgless === undefined
      ? []
      : [
          `  if (!ORGLESS_ENTRY_ROUTES.has(route) && (await orgIsClosed(${org}))) {`,
          `    return orgClosedForbidden(c, ${org});`,
          "  }",
        ];
  // A switch admitted by a crossTenant rule (access-recorded) marks the request,
  // and the membership middleware lets it through with no membership.
  const accessVar =
    recordsAccess && admitsMember
      ? "; /** Entered the operating tenant by a crossTenant rule: no membership is needed there. */ accessEntry: boolean"
      : "";
  const idField = actorIdField(user);
  const stampActorId = idField ? `\n  if (ctx) ctx.actorId = String(user.${idField});` : "";
  // The caller's home tenant: the tenancy claim value, "" when absent.  Read only
  // by the operating-scope switch gate.
  // A header or path source names the tenant and has no home tenant.
  const named = plan.named;
  const homeTenantExpr = !named && tenantClaim ? `String(claims.${tenantClaim} ?? "")` : `""`;
  // A link-only route names its tenant in the query when no header did.
  const links = tenantContext ? linkPaths : [];
  const requestedHeader = `c.req.header(${JSON.stringify(
    named?.kind === "path"
      ? TENANT_PATH_HEADER
      : named
        ? named.name.toLowerCase()
        : CURRENT_TENANT_HEADER,
  )})`;
  const requestedExpr = links.length > 0 ? `${requestedHeader} ?? linkTenant(c)` : requestedHeader;
  const linkSeam =
    links.length > 0
      ? `/** Link-only routes: a browser follows them with no header, so they read the
 *  tenant from the query. */
const LINK_ROUTE_PATHS: readonly RegExp[] = [${links.map(linkPattern).join(", ")}];

function linkTenant(c: Context): string | undefined {
  if (c.req.method !== "GET" || !LINK_ROUTE_PATHS.some((r) => r.test(c.req.path))) return undefined;
  return c.req.query(${JSON.stringify(LINK_TENANT_PARAM)});
}

`
      : "";
  // A declared NON-OPTIONAL array claim absent from the token is the EMPTY SET,
  // not `undefined`.  The verifier projects claims with a bare cast
  // (`permissions: claim(payload, "permissions") as string[]`), so a token that
  // simply omits the claim — routine: an IdP emits `permissions` only for users
  // who have any — produced a principal whose declared `string[]` field was
  // undefined.  Everything that consumes it calls a method on it (`mask unless
  // currentUser.permissions.contains(…)` → `.includes(…)`, the same for a
  // `requires` gate or a policy), so the read answered **500** instead of
  // redacting: the fail-OPEN-shaped crash of the one feature whose failure is a
  // data leak.  Normalising here covers every verifier — the OIDC one, the dev
  // stub, and any hand-written registration — because it is the single place
  // the request principal is built.  Found by field-mask's first runtime
  // caller.
  const arrayClaimDefaults = user.fields
    .filter((f) => !f.optional && f.type.kind === "array")
    .map((f) => `${f.name}: claims.${f.name} ?? []`);
  const claimsSpread =
    arrayClaimDefaults.length > 0 ? `...claims, ${arrayClaimDefaults.join(", ")}` : "...claims";
  // The operating-scope switch gate runs BEFORE the principal is attached: a
  // refused switch answers 403 before any handler — and no write — runs.  The
  // admission check reads the registry under the HOME principal (the caller's
  // own read scope), so it is bound to the ambient frame first.
  const buildUser = tenantContext
    ? [
        `const homeTenant = ${homeTenantExpr};`,
        `  const requestedTenantContext = ${requestedExpr};`,
        `  const homeUser: User = { ${claimsSpread}, operatingTenant: homeTenant };`,
        "  const frame = requestContext();",
        "  if (frame) frame.currentUser = homeUser;",
        `  const operatingTenant = await tenantContextFor(homeTenant, requestedTenantContext${admitsMember ? `, String(claims.${idField ?? "id"}), homeUser` : ""});`,
        '  if (operatingTenant === null) return tenantContextForbidden(c, requestedTenantContext ?? "", homeTenant);',
        ...refuseClosed("operatingTenant"),
        ...(recordsAccess
          ? [
              // A caller with an active membership in the tenant is a member there:
              // no reason, no record.  Anyone else outside their home tenant was
              // admitted by a crossTenant rule, and that entry is access: it
              // needs a reason, is recorded, and needs no membership.
              ...(admitsMember
                ? [
                    "  let viaAccess = false;",
                    `  if (operatingTenant !== homeTenant && !(orgRegistry !== null && (await orgRegistry.isMember(String(claims.${idField ?? "id"}), operatingTenant)))) {`,
                    "    viaAccess = true;",
                  ]
                : ["  if (operatingTenant !== homeTenant) {"]),
              `    const reason = (c.req.header("${ACCESS_REASON_HEADER}") ?? "").trim();`,
              '    if (reason === "" || reason.length > ACCESS_REASON_MAX_LENGTH) return accessReasonRefused(c);',
              `    await recordAccess(String(claims.${idField ?? "id"}), operatingTenant, reason);`,
              "  }",
            ]
          : []),
        "  const user: User = { ...homeUser, operatingTenant };",
        ...(recordsAccess && admitsMember ? ['  if (viaAccess) c.set("accessEntry", true);'] : []),
      ].join("\n")
    : [
        arrayClaimDefaults.length > 0
          ? `const user: User = { ${claimsSpread} };`
          : `const user: User = { ...claims };`,
        ...refuseClosed(homeTenantExpr),
      ].join("\n");
  // Without a membership aggregate the token's role is the caller's role, and
  // its catalogue grants join the token's permissions (`effectivePermissions`).
  const granted = (statement: string): string =>
    grants?.source === "token-role"
      ? statement.replace(/const user: User = (\{.*\});/, "const user = withRoleGrants($1);")
      : statement;
  // The same derivation for a principal built OUTSIDE a request (a context
  // integration test): no header, so the operating tenant is the home tenant.
  const buildPrincipal = tenantContext
    ? `const user: User = { ${claimsSpread}, operatingTenant: ${homeTenantExpr} };`
    : arrayClaimDefaults.length > 0
      ? `const user: User = { ${claimsSpread} };`
      : `const user: User = { ...claims };`;
  // The operating-scope switch gate (`currentTenant`).  A request-level
  // fact: the `x-tenant-context` header names the tenant the request operates
  // in.  Absent (or empty) ⇒ the caller's home tenant (the tenancy claim).
  // Present ⇒ admitted when it names the home tenant, or — on the deployable
  // that hosts the registry — a registry row the caller can read through the
  // registry's own read scope.  Refused outright when the principal has no
  // home tenant.  Refusal is a pre-body 403, logged through the neutral catalog
  // (`tenant_context_denied`).
  const registrySeam = host
    ? `
/** The registry reads the switch gate needs, bound to the database at boot
 *  (boot.ts).  \`canRead\` loads the requested registry row through the
 *  registry's read scope under the ambient (home) principal. */
export interface OrgRegistry {
  canRead(org: string, handle?: unknown): Promise<boolean>;
${
  admitsMember
    ? `
  /** Does the user hold an active membership in the tenant? */
  isMember(user: string, org: string): Promise<boolean>;`
    : ""
}
}

let orgRegistry: OrgRegistry | null = null;
${
  recordsAccess
    ? `
/** The access-record write the switch gate needs, bound to the database at boot
 *  (boot.ts): one row per actor, reason and UTC day in the operating tenant. */
export interface AccessRecorder {
  record(actor: string, org: string, reason: string): Promise<void>;
}

let accessRecorder: AccessRecorder | null = null;

/** Bind the access-record write (boot.ts).  Unbound, a switch away from the home
 *  tenant fails rather than go unrecorded. */
export function registerAccessRecorder(recorder: AccessRecorder): void {
  accessRecorder = recorder;
}

/** The longest access reason, in characters after trimming. */
const ACCESS_REASON_MAX_LENGTH = ${ACCESS_REASON_MAX_LENGTH};

async function recordAccess(actor: string, org: string, reason: string): Promise<void> {
  if (accessRecorder === null) throw new Error("access recorder is not registered");
  await accessRecorder.record(actor, org, reason);
}

/** RFC 7807 400 for a switch to a tenant other than the caller's own that gives no reason
 *  (or one too long) — answered before any handler runs, with nothing written. */
function accessReasonRefused(c: Context) {
  return answerProblem(
    c,
    400,
    {
      title: "Bad Request",
      detail: "switching to a tenant outside your own requires a reason of 1 to ${ACCESS_REASON_MAX_LENGTH} characters in the ${ACCESS_REASON_HEADER} header",
      code: ${JSON.stringify(wireCode("malformed-body"))},
    },
  );
}
`
    : ""
}
/** Bind the registry reads (boot.ts).  Unbound, only the home tenant is admitted
 *  — fail-closed. */
export function registerOrgRegistry(registry: OrgRegistry): void {
  orgRegistry = registry;
}
`
    : "";
  const admittedBy = (rule: OrgAdmissionRule): string[] => {
    switch (rule) {
      case "registryRow":
        return ["if (await orgRegistry.canRead(requested)) return requested;"];
      case "activeMembership":
        return [
          "if (await orgRegistry.isMember(userId, requested)) return requested;",
          "// An invite this request's verified e-mail claims is bound first, so the",
          "// switch admits the caller into the tenant that just invited them.",
          "if ((await bindPendingInvites(principal)) && (await orgRegistry.isMember(userId, requested))) return requested;",
        ];
      default: {
        const _exhaustive: never = rule;
        return _exhaustive;
      }
    }
  };
  const tenantContextSeam = tenantContext
    ? `${registrySeam}
/** The request's operating tenant (\`currentTenant\`): the caller's
 *  home tenant when none is requested or the request names it, ${
   host
     ? admitsMember
       ? "the requested tenant when the caller can read that registry row or holds an\n *  active membership in it,"
       : "the requested tenant when the caller can read that registry row,"
     : "no other tenant (this deployable does not host the registry),"
}
 *  and \`null\` (refuse) otherwise — fail-closed. */
async function tenantContextFor(homeTenant: string, requested: string | undefined${admitsMember ? ", userId: string, principal: User" : ""}): Promise<string | null> {
  if (requested === undefined || requested === "") return homeTenant;
  ${named ? "" : 'if (homeTenant === "") return null;'}
  if (requested === homeTenant) return requested;
  ${
    !admission
      ? "return null;"
      : [
          "if (orgRegistry === null) return null;",
          ...admission.by.flatMap(admittedBy),
          "return null;",
        ].join("\n  ")
  }
}

/** RFC 7807 403 for a refused operating-scope switch — answered before the
 *  principal is attached, so no handler runs and nothing is written. */
function tenantContextForbidden(c: Context, requested: string, homeTenant: string) {
  ${renderHonoStoreLogCall("tenantContextDenied", 'tenant_context: requested, reason: homeTenant === "" ? "no_principal_scope" : "outside_scope", status: 403')}
  return answerProblem(
    c,
    403,
    {
      title: "Forbidden",
      detail: "the requested tenant context is outside the caller's tenant scope",
      code: ${JSON.stringify(wireCode("forbidden"))},
    },
  );
}
`
    : "";
  // The routes answered without sign-in are the plan's (`anonymousRoutes`):
  // the probes, the sign-in handshake, the dev-only test reset (registered only
  // with TEST_RESET=1 and a TEST_RESET_TOKEN, and refusing any request without
  // that secret) and every route whose only gate is `requires true`.
  // `/api/auth/me` (the session probe the frontend guard reads) is not one, so
  // the middleware populates `currentUser` or rejects with 401.
  // Ruling D6 (#23): the dev stub refuses a present-but-undecodable
  // `x-dev-claims` header; this is the 400 it answers with.  Not emitted
  // under OIDC — there is no dev stub to throw it.
  const malformedDevClaimsFn = `
/** RFC 7807 400 for a present-but-undecodable \`${DEV_CLAIMS_HEADER}\` header
 *  (dev stub only).  Refused rather than ignored: ignoring it ran the request
 *  as the built-in identity, so a test meant for a narrow principal could pass
 *  as the broad one. */
function malformedDevClaims(c: Context, detail: string) {
  return answerProblem(
    c,
    400,
    {
      title: "Bad Request",
      detail,
      code: ${JSON.stringify(wireCode("malformed-body"))},
    },
  );
}
`;
  // `currentUser.role` in a system with a membership aggregate: the role of the
  // caller's active membership in the operating tenant.  The lookup is the
  // deployable's (`createApp` passes it, bound to its db).  This middleware runs
  // after authentication and the operating-tenant switch: a caller with no active
  // membership there is refused 403 before any handler runs, except on the
  // exempt routes, where `role` reads null and the route's own gate decides.
  const membershipIdField = idField ?? "id";
  const bindEmail = bindPlan?.emailClaim ?? "email";
  const bindVerified = bindPlan?.verifiedClaim ?? "emailVerified";
  const bindName = bindPlan?.nameClaim
    ? `user.${bindPlan.nameClaim} == null ? null : String(user.${bindPlan.nameClaim})`
    : "null";
  const membershipOrgExpr = tenantContext
    ? "user.operatingTenant"
    : tenantClaim
      ? `String(user.${tenantClaim} ?? "")`
      : `""`;
  const membershipMiddleware = `
/** The routes that admit a caller with no membership, reading their role as
 *  null: the registry's create route (the founder has no membership yet and the
 *  route's own gate decides), the caller's own memberships feed, and the
 *  session probe \`/api/auth/me\`. */
export const MEMBERSHIP_ROLE_EXEMPT_ROUTES: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(membershipExempt)});

/** The caller's own memberships feed: it binds their pending invites in every
 *  tenant, whether or not they are a member of the operating one. */
export const MEMBERSHIP_FEED_ROUTES: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(membershipFeed)});

/** The membership read, bound to the database by \`createApp\`: the role of
 *  \`userId\`'s active membership in \`tenant\` (the request's operating tenant), or null. */
export interface MembershipRoles {
  roleOf(userId: string, org: string, handle?: unknown): Promise<string | null>;
  /** Bind every pending membership invited by \`email\` (case-insensitive,
   *  not expired) to \`userId\`, copying \`name\` when given. */
  bind(userId: string, email: string, name: string | null): Promise<void>;
}

${
  admitsMember
    ? `/** The invite bind the operating-org switch runs, registered by
 *  \`membershipRoleMiddleware\`; unbound, no invite is claimed. */
let pendingBinder: MembershipRoles["bind"] | null = null;

/** Claim the invites addressed to the caller's verified e-mail; false when
 *  there is nothing to claim them with. */
async function bindPendingInvites(user: User): Promise<boolean> {
  if (pendingBinder === null || user.isSystem === true) return false;
  if (user.${bindEmail} == null || user.${bindVerified} !== true) return false;
  await pendingBinder(String(user.${membershipIdField}), String(user.${bindEmail}), ${bindName});
  return true;
}

`
    : ""
}/** Binds \`currentUser.role\` to the caller's active membership in the operating
 *  tenant; the token's own role claim is never read.  A caller with no active
 *  membership there is refused 403 (RFC 7807), whether or not the request reads
 *  the role, except on \`MEMBERSHIP_ROLE_EXEMPT_ROUTES\`. */
export function membershipRoleMiddleware(roles: MembershipRoles) {
  bindOrgRoleLookup((userId, org, handle) => roles.roleOf(userId, org, handle));${admitsMember ? "\n  pendingBinder = (userId, email, name) => roles.bind(userId, email, name);" : ""}
  return createMiddleware<{ Variables: { currentUser: User${accessVar} } }>(async (c, next) => {
    const user = c.get("currentUser");
    if (!user) {
      await next();
      return;
    }
    const org = ${membershipOrgExpr};
    let role = user.isSystem === true || org === "" ? null : await roles.roleOf(String(user.${membershipIdField}), org);
    // The miss path binds the caller's pending invites first, and so does the
    // own-memberships feed: a verified e-mail claims the invited rows addressed
    // to it, one per tenant where the caller is not already active.
    const feed = MEMBERSHIP_FEED_ROUTES.has(answeringRoute(c) ?? "");
    if ((role === null || feed) && user.isSystem !== true && user.${bindEmail} != null && user.${bindVerified} === true) {
      await roles.bind(String(user.${membershipIdField}), String(user.${bindEmail}), ${bindName});
      if (org !== "") role = await roles.roleOf(String(user.${membershipIdField}), org);
    }
    if (role === null) {
      const exempt = MEMBERSHIP_ROLE_EXEMPT_ROUTES.has(answeringRoute(c) ?? "");
      if (!exempt${recordsAccess && admitsMember ? ' && c.get("accessEntry") !== true' : ""}) return membershipForbidden(c);
    }
    const member = ${grants?.source === "membership" ? "withRole(user, role)" : "{ ...user, role } as User"};
    const frame = requestContext();
    if (frame) frame.currentUser = member;
    c.set("currentUser", member);
    await next();
  });
}

/** RFC 7807 403 for a caller with no active membership in the operating tenant. */
function membershipForbidden(c: Context) {
  return answerProblem(
    c,
    403,
    {
      title: "Forbidden",
      detail: "the caller has no active membership in the operating tenant",
      code: ${JSON.stringify(wireCode("forbidden"))},
    },
  );
}
`;
  return `// Auto-generated.
import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import { ${tenantContext ? "requestContext, requestContextStore, requestLog" : "requestContext, requestContextStore"} } from "${obsModule("als")}";
import { baseLogger } from "${obsModule("log")}";
import { answerProblem } from "${NODE_MODULES.wire}";
import { principalCopy } from "${authModule("principal-copy")}";
import type { User, UserClaims } from "${authModule("user-types")}";
import { verifyUserOrThrow } from "${authModule("verifier")}";

/** The routes the middleware lets through without sign-in, as \`METHOD /path\`
 *  in the OpenAPI spelling; the served OpenAPI document marks every other
 *  operation as protected (\`openapi-security.ts\`). */
export const ANONYMOUS_ROUTES: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(anonymous)});

${linkSeam}/** The \`METHOD /path\` key of a router path (\`/api/orders/:id\`). */
export function routeKey(method: string, path: string): string {
  return \`\${method.toUpperCase()} \${path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")}\`;
}

/** The key of the route that answers the request, or undefined when none does:
 *  the first the router matched, which is the one the dispatcher runs (middleware
 *  registers under \`ALL\`).  Another route whose pattern also fits the path
 *  (\`/api/orders/:id\` beside \`/api/orders/export\`) says nothing about it. */
function answeringRoute(c: Context): string | undefined {
  const first = matchedRoutes(c).find((r) => r.method !== "ALL");
  return first === undefined ? undefined : routeKey(first.method, first.path);
}

${tenantContextSeam}${asksRegistry ? renderTenantStateSeam() : ""}${closedOrgless === undefined ? "" : renderClosedOrgSeam(closedOrgless)}
${grants ? renderRoleGrantsSeam(grants, shared) : ""}
/** Decodes the request's JWT into a User and binds it twice: to the ambient
 *  RequestContext, read by \`requireCurrentUser()\`, and to the request scope as
 *  "currentUser".  Framework endpoints stay anonymous, so that a health check or
 *  a client reading the OpenAPI document needs no token. */
/** The 401 problem body.  \`WWW-Authenticate\` is required on every 401 (RFC 9110
 *  §15.5.2): it tells the client how to authenticate. */
function unauthorized(c: Context) {
  const detail = \`no valid credentials for \${c.req.method} \${c.req.path}\`;
  return answerProblem(
    c,
    401,
    {
      title: "Unauthorized",
      detail,
      code: ${JSON.stringify(wireCode("unauthenticated"))},
    },
    { "www-authenticate": 'Bearer realm="api", error="invalid_token"' },
  );
}
${oidc ? "" : malformedDevClaimsFn}
export const authMiddleware = createMiddleware<{
  Variables: { currentUser: User${accessVar} };
}>(async (c, next) => {
  // \`c.req.path\` is the path the router dispatched on (percent-decoded);
  // the raw pathname is how the client spelled it.  An anonymous route admits
  // only its canonical spelling — an encoded spelling of one is gated like
  // any other route.
  // Routing comes before authentication (RFC 9110 §15.5.2, §15.5.4): a path
  // nothing serves falls through to the 404 handler, and a wrong verb to the 405
  // one, rather than being challenged.
  const route = answeringRoute(c);
  if (c.req.path === new URL(c.req.url).pathname && ANONYMOUS_ROUTES.has(route ?? "")) {
    await next();
    return;
  }
  if (route === undefined) {
    await next();
    return;
  }
  let claims: UserClaims;
  try {
    claims = await verifyUserOrThrow(c.req.raw);
  } catch (err) {
${oidc ? `    if (err instanceof ${T.ProviderUnavailable}) return err.answer(c);\n` : `    if (err instanceof ${ref(tsNamed(authModule("dev-stub"), "MalformedDevClaimsError"))}) return malformedDevClaims(c, err.message);\n`}    return unauthorized(c);
  }
  ${granted(buildUser)}
  // Attach the principal to the ambient frame (read by non-HTTP code via
  // requireCurrentUser) and to the Hono context (read by route handlers
  // that hold \`c\`).
  const ctx = requestContext();
  if (ctx) ctx.currentUser = user;${stampActorId}
  c.set("currentUser", user);
  await next();
});
${membership ? membershipMiddleware : ""}
/** The verified principal for the current request, read from the ambient
 *  RequestContext.  Throws when no principal is bound, so anonymous / bypassed paths must
 *  not call it. */
export function requireCurrentUser(): User {
  const user = requestContext()?.currentUser;
  if (user == null) {
    throw new Error(
      "currentUser is not available — ensure authMiddleware ran for this route.",
    );
  }
  return user as User;
}

/** Run \`fn\` in a fresh ambient frame whose principal is built from \`claims\`
 *  exactly as the middleware builds a request's — the seam a context
 *  integration test binds its principal through, so every
 *  \`requireCurrentUser()\` reader under it (tenant stamps, scope filters,
 *  gates) sees that principal. */
export async function runAsUser<T>(claims: UserClaims, fn: () => Promise<T>): Promise<T> {
  ${granted(buildPrincipal)}
  return requestContextStore.run(
    {
      correlationId: randomUUID(),
      currentUser: user,
      actorId: ${idField ? `String(user.${idField})` : "null"},
      locale: "en",
      startedAt: Date.now(),
      scopeId: randomUUID(),
      parentId: null,
      traceId: "",
      spanId: "",
      log: baseLogger,
    },
    fn,
  );
}

/** Rebind the principal of the CURRENT ambient frame (opened by
 *  \`runAsUser\`) — a test body's \`as { … }\` line, after which every
 *  ambient-principal reader sees the new principal. */
export async function actAsUser(claims: UserClaims): Promise<void> {
  ${granted(buildPrincipal)}
  const ctx = requestContext();
  if (ctx == null) throw new Error("actAsUser needs an ambient frame — call it inside runAsUser.");
  ctx.currentUser = user;${
    idField
      ? `
  ctx.actorId = String(user.${idField});`
      : ""
  }
}
${renderSystemPrincipal(user, tenantClaim, plan, grants, principals, crossOrg, closedOrgless !== undefined, asksRegistry, refusesInBlocks, shared)}`;
}

/** The registry read of the middleware module, which `createApp` binds. */
function renderTenantStateSeam(): string {
  return `
/** Where a tenant stands in the registry (\`platform/orgs.store.ts\`), bound to
 *  the database by \`createApp\`.  Read through \`handle\`, the transaction of the
 *  body that asks, when there is one. */
type TenantState = "open" | "closed" | "unknown";
let tenantStates: ((org: string, handle?: unknown) => Promise<TenantState>) | null = null;
export function bindTenantStates(f: (org: string, handle?: unknown) => Promise<TenantState>): void {
  tenantStates = f;
}

async function tenantState(org: string, handle?: unknown): Promise<TenantState> {
  if (tenantStates === null) throw new Error("the registry read is not bound");
  return tenantStates(org, handle);
}
`;
}

/** The closed-tenant section of the middleware module: the question every request
 *  and delivery into a tenant asks, and the 403. */
function renderClosedOrgSeam(orgless: readonly string[]): string {
  return `
/** The routes that enter no tenant, so a caller whose own tenant is closed still
 *  reaches them. */
const ORGLESS_ENTRY_ROUTES: ReadonlySet<string> = new ${jsGlobal("Set")}(${JSON.stringify(orgless)});

/** Is \`tenant\` closed: its registry row soft-deleted?  Read through \`handle\`, the
 *  transaction of the body that asks, when there is one.  No tenant is never closed. */
export async function orgIsClosed(org: string | null, handle?: unknown): Promise<boolean> {
  if (org === null || org === "") return false;
  return (await tenantState(org, handle)) === "closed";
}

/** RFC 7807 403 for a request into a closed tenant — answered before the principal
 *  is attached, so no handler runs and nothing is written. */
function orgClosedForbidden(c: Context, org: string) {
  ${renderHonoStoreLogCall("orgClosedDenied", "tenant_context: org, status: 403", T.requestLog)}
  return answerProblem(
    c,
    403,
    {
      title: "Forbidden",
      detail: "the tenant is closed",
      code: ${JSON.stringify(wireCode("forbidden"))},
    },
  );
}
`;
}

/** The role-grants module section (`effectivePermissions`): the catalogue's
 *  grants table and the helpers that compose a frame's permissions from it. */
function renderRoleGrantsSeam(plan: EffectivePermissionsPlan, shared: boolean): string {
  const fn = shared ? "export function" : "function";
  const field = plan.field;
  const table = `/** The grants of each role of the \`roles { … }\` catalogue. */
const ROLE_GRANTS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(roleGrantsTable(plan))};
`;
  if (plan.source === "token-role") {
    return `${table}
/** Without a membership aggregate the token's \`role\` is the caller's role:
 *  its catalogue grants join the token's permissions.  A role outside the
 *  catalogue grants nothing. */
${fn} withRoleGrants(user: User): User {
  const role: unknown = user.role;
  const extra = typeof role === "string" && Object.hasOwn(ROLE_GRANTS, role) ? ROLE_GRANTS[role] : [];
  return { ...user, ${field}: [...new ${jsGlobal("Set")}([...(user.${field} ?? []), ...extra])] };
}
`;
  }
  return `${table}
/** The token's own permissions, kept on the principal (a symbol key: never
 *  serialized) so a frame in which the caller is no member restores them. */
const TOKEN_PERMISSIONS: unique symbol = Symbol("tokenPermissions");

/** \`user\` with its role in the operating tenant and the permissions it has there: a member's
 *  permissions are the role's grants, which replace the token's; a caller with
 *  no membership there (an exempt tenant-less route, a registry-rung entry, a
 *  \`with currentTenant\` frame in a tenant they do not belong to) keeps the
 *  token's.  A role outside the catalogue grants nothing. */
${fn} withRole(user: User, role: string | null): User {
  const token = (user as { [TOKEN_PERMISSIONS]?: readonly string[] })[TOKEN_PERMISSIONS] ?? user.${field} ?? [];
  const ${field} = role === null ? [...token] : Object.hasOwn(ROLE_GRANTS, role) ? [...ROLE_GRANTS[role]] : [];
  return { ...user, role, ${field}, [TOKEN_PERMISSIONS]: token } as User;
}
`;
}

/** `systemPrincipal()` — the principal an event reactor runs as (ruling D1,
 *  `docs/decisions.md` D-REACTOR-SYSTEM-PRINCIPAL).  Every claim is EMPTY (so
 *  a claims gate cannot pass by accident — the dev stub's `"admin"` strings
 *  are deliberately not reused), `isSystem` is true, the tenant claim (and the
 *  operating tenant, when the switch gate is emitted) is the triggering event's
 *  tenant (read off the dispatching request's principal — the event was raised
 *  inside it), and `causedBy` is
 *  that request's user id (or its own `causedBy` when the dispatcher is itself
 *  a reactor).  With no dispatching principal (a timer tick) the tenant is
 *  empty, which matches no tenant-owned row. */
function renderSystemPrincipal(
  user: UserIR,
  tenantClaim: string | undefined,
  plan: TenantContextPlan,
  grants: EffectivePermissionsPlan | undefined,
  principals: PrincipalsSeam,
  crossOrg: boolean,
  closable: boolean,
  asksRegistry: boolean,
  refusesInBlocks: boolean,
  shared: boolean,
): string {
  const slots = systemSlots(user);
  const tenantContext = plan.gate;
  const idField = actorIdField(user);
  const entries = user.fields.map((f) => {
    const v =
      f.name === tenantClaim
        ? `(origin?.tenant ?? "") as unknown as UserClaims["${f.name}"]`
        : systemValueFor(f);
    return `    ${f.name}: ${v},`;
  });
  const tenantSlots = [...(tenantContext ? ['    operatingTenant: origin?.tenant ?? "",'] : [])];
  // The event's tenant is the OPERATING tenant of the raising request: a reactor
  // runs in the tenant the triggering write happened in, switched or not.
  const tenantOf = tenantOfUser(tenantClaim, tenantContext);
  const causedByOf = idField
    ? `user.isSystem ? (user.causedBy ?? null) : String(user.${idField})`
    : "user.causedBy ?? null";
  return lines(
    "",
    "/** Where an event came from (ruling D1): the raising principal's tenant",
    " *  claim and the originating user id (`causedBy`, audit only).  Captured",
    " *  onto the outbox row and the channel envelope (`tenantid` /",
    " *  `causedby`) so a reactor that runs",
    " *  after the request is gone — on the outbox relay, or in another",
    " *  deployable — still runs as the system principal OF THAT TENANT.  An",
    " *  event delivered from one tenant into another carries only the system and",
    " *  the sending org (`deliveredInto`): no user crosses between orgs. */",
    "export interface EventOrigin {",
    "  tenant: string | null;",
    "  causedBy: string | null;",
    "  /** The copy of the raising principal (`principalCopy`): audit and logs",
    "   *  only; absent on an origin read back off a channel envelope. */",
    "  actor?: Record<string, unknown> | null;",
    "  /** The copy of the user whose request started the chain — the actor, or",
    "   *  the cause a system principal carries; absent off a channel envelope. */",
    "  cause?: Record<string, unknown> | null;",
    "  /** The org an event delivered between two orgs was sent from; absent",
    "   *  within one tenant. */",
    "  sentFrom?: string | null;",
    "}",
    "",
    "/** The tenant each `with currentTenant = …` frame was entered from, by the",
    " *  frame's principal: what the frame raises crosses from there. */",
    "const sendingOrg = new WeakMap<object, string | null>();",
    "",
    "/** The origin of what the ambient frame raises, as its delivery may carry it —",
    " *  null outside any principal (a timer tick, boot).  A frame that entered",
    " *  another tenant raises there on behalf of the one it came from, so the user",
    " *  stays behind (`deliveredInto`), however the event is raised: by an `emit` or",
    " *  by a save.  A system principal propagates its own origin, so an event",
    " *  a reactor raises keeps the first user as `causedBy` (none after a",
    " *  delivery between orgs) and the tenant a delivery was sent from. */",
    "export function currentEventOrigin(): EventOrigin | null {",
    "  const origin = frameOrigin();",
    "  if (origin === null || origin.tenant === null) return origin;",
    "  const from = sendingOrg.get(requestContext()?.currentUser as object) ?? null;",
    "  return deliveredInto(origin, from, origin.tenant);",
    "}",
    "",
    "/** Who the ambient frame runs for, the user included: what `causedBy`, a",
    " *  `with currentUser = cause` block and an audit line read.  Never put on an event. */",
    "function frameOrigin(): EventOrigin | null {",
    "  const user = (requestContext()?.currentUser ?? null) as User | null;",
    "  if (user === null) return null;",
    "  return {",
    `    tenant: ${tenantOf},`,
    `    causedBy: ${causedByOf},`,
    "    actor: principalCopy(user as unknown as Record<string, unknown>),",
    `    cause: user.isSystem ? (user.${slots.causeCopy} ?? null) : principalCopy(user as unknown as Record<string, unknown>),`,
    `    ...(user.isSystem && user.${slots.sentFrom} != null ? { sentFrom: user.${slots.sentFrom} } : {}),`,
    "  };",
    "}",
    "",
    "/** The system principal for an event origin: no claims, `isSystem`, the",
    " *  origin's tenant, `causedBy` and the tenant a delivery between orgs was",
    " *  sent from for audit.  Gates are evaluated against it",
    " *  normally — a gate that admits it says `currentUser.isSystem || …`.  No",
    " *  origin (a timer tick) ⇒ an empty tenant, which matches no tenant-owned",
    " *  row. */",
    "export function systemPrincipalFor(origin: EventOrigin | null): User {",
    "  return {",
    ...entries,
    ...tenantSlots,
    "    isSystem: true,",
    "    causedBy: origin?.causedBy ?? null,",
    `    ${slots.causeCopy}: origin?.cause ?? null,`,
    `    ${slots.sentFrom}: origin?.sentFrom ?? null,`,
    "  };",
    "}",
    "",
    "/** The system principal an event reactor binds `currentUser` to — built",
    " *  from the dispatching frame's origin: the request that raised the event",
    " *  in-process, or the frame `runAsEventOrigin` opened for a relayed or",
    " *  broker-consumed one. */",
    "export function systemPrincipal(): User {",
    "  return systemPrincipalFor(currentEventOrigin());",
    "}",
    "",
    "/** Run `fn` in a fresh ambient frame whose principal is the system",
    " *  principal of `origin`.  The outbox relay and the channel consumer open",
    " *  one per delivered event, so the reactor (and every ambient-principal",
    " *  reader under it) sees the triggering event's tenant.  No origin (the",
    " *  event was raised by a request with no principal) is a system principal",
    " *  with no tenant: a listener always has one, and it matches no",
    " *  tenant-owned row. */",
    "export function runAsEventOrigin<T>(",
    "  origin: EventOrigin | null | undefined,",
    "  fn: () => Promise<T>,",
    "): Promise<T> {",
    "  return requestContextStore.run(",
    "    {",
    "      correlationId: randomUUID(),",
    "      currentUser: systemPrincipalFor(origin ?? null),",
    "      actorId: origin?.causedBy ?? null,",
    '      locale: "en",',
    "      startedAt: Date.now(),",
    "      scopeId: randomUUID(),",
    "      parentId: null,",
    '      traceId: "",',
    '      spanId: "",',
    "      log: baseLogger,",
    "    },",
    "    fn,",
    "  );",
    "}",
    "",
    "/** The origin a tenant-less (shared) event carries: the raiser's `causedBy`",
    " *  and actor, and no tenant.  A reaction to it runs as the system principal",
    " *  with no tenant, whichever org the raising request operated in — also for",
    " *  an event no principal raised (a timer tick), whose reads and gates need",
    " *  that principal as much. */",
    "export function orglessOrigin(origin: EventOrigin | null): EventOrigin {",
    "  return { ...(origin ?? { causedBy: null }), tenant: null };",
    "}",
    "",
    "/** The origin of an event raised in org `to` on behalf of org `from`, from",
    " *  a frame whose origin is `origin`.  Within one tenant, or from no tenant, it is",
    " *  that origin in `to`.  A delivery between two orgs carries only the",
    " *  system and the sending org: no user id (`causedBy`), no copy of the",
    " *  raiser or of the cause, and `sentFrom` names the sending org. */",
    "export function deliveredInto(origin: EventOrigin | null, from: string | null, to: string): EventOrigin {",
    '  if (from === null || from === "" || from === to) return { ...(origin ?? { causedBy: null }), tenant: to };',
    "  return { tenant: to, causedBy: null, actor: null, cause: null, sentFrom: from };",
    "}",
    "",
    "/** The membership role lookup `membershipRoleMiddleware` binds; null in a",
    " *  system without a membership aggregate. */",
    "let orgRoleLookup: ((userId: string, org: string, handle?: unknown) => Promise<string | null>) | null = null;",
    "export function bindOrgRoleLookup(f: (userId: string, org: string, handle?: unknown) => Promise<string | null>): void {",
    "  orgRoleLookup = f;",
    "}",
    "",
    "/** `with currentTenant = x { … }`: run `fn` in a frame whose",
    " *  operating tenant is `x`.  The caller stays the caller — nothing becomes the",
    " *  system principal; a system principal (a reactor, a timer tick) stays one, now",
    " *  in `x`, and keeps its cause only when they worked in `x`.  An event the frame",
    " *  raises in `x` on behalf of another tenant reaches `x` without the user",
    " *  (`raiseInFrame`).  Inside the frame filters,",
    " *  stamps, gates, masks and emits read `x`, and `currentUser.role` is the",
    " *  caller's membership role IN `x` (null when they are no member there).",
    " *  `fn` receives the frame's principal.  The entry writes one structured",
    " *  `tenant-override` log line (provider, value, site, `causedBy`) and says whether",
    ...(asksRegistry
      ? [
          " *  the frame had a tenant before (`fromOrgless` false: it replaced one).",
          " *  A tenant that is closed, or has no registry row, is not entered (403, in",
          " *  the same words: only the log says which it was). */",
        ]
      : [" *  the frame had a tenant before (`fromOrgless` false: it replaced one). */"]),
    "export async function runInOrg<T>(",
    "  org: unknown,",
    "  entry: { site: string },",
    "  fn: (currentUser: User) => Promise<T>,",
    "  /** The body's transaction: the entry's own reads run in it. */",
    "  handle?: unknown,",
    "): Promise<T> {",
    "  const target = String(org);",
    ...(asksRegistry
      ? [
          "  const state = await tenantState(target, handle);",
          `  if (state === "closed") ${renderHonoStoreLogCall("orgClosedDenied", "tenant_context: target, status: 403", T.requestLog)}`,
          `  if (state === "unknown") ${renderHonoStoreLogCall("orgUnknownDenied", "tenant_context: target, status: 403", T.requestLog)}`,
          `  if (state !== "open") throw new ${T.ForbiddenError}("Forbidden: the tenant cannot be entered");`,
        ]
      : []),
    "  const ctx = requestContext();",
    "  const user = (ctx?.currentUser ?? null) as User | null;",
    "  const before = frameOrigin();",
    "  const causedBy = before?.causedBy ?? null;",
    "  let next: User;",
    "  if (user === null || user.isSystem) {",
    principals.entersTenants
      ? `    next = systemPrincipalFor({ tenant: target, ...${copyFn("enteringCause")}(before, before?.tenant ?? null, target) });`
      : "    next = systemPrincipalFor({ tenant: target, causedBy, cause: before?.cause ?? null });",
    "  } else {",
    `    next = { ...user${tenantClaim ? `, ${tenantClaim}: target as unknown as UserClaims["${tenantClaim}"]` : ""}${tenantContext ? ", operatingTenant: target" : ""} };`,
    ...(idField
      ? [
          principals.list.length > 0
            ? `    if (orgRoleLookup !== null && !Object.hasOwn(SERVICE_PRINCIPALS, String(user.${idField}))) {`
            : "    if (orgRoleLookup !== null) {",
          "      // Asked inside the tenant's own frame: the membership read keeps its tenant",
          "      // floor, which there is this tenant.",
          "      const roleIn = orgRoleLookup;",
          "      // The role held in the tenant they come from is none there.",
          `      const asking = ${grants?.source === "membership" ? "withRole(next, null)" : "{ ...next, role: null as string | null } as User"};`,
          "      const role = await requestContextStore.run(",
          "        { ...ctx!, currentUser: asking },",
          `        () => roleIn(String(user.${idField}), target, handle),`,
          "      );",
          `      next = ${grants?.source === "membership" ? "withRole(next, role)" : "{ ...next, role } as User"};`,
          "    }",
        ]
      : []),
    ...(principals.keepsHome
      ? [
          `    ${copyFn("keepHomeTenant")}(next, ${copyFn("homeTenantOf")}(user as unknown as Record<string, unknown>));`,
        ]
      : []),
    "  }",
    "  (ctx?.log ?? baseLogger).info(",
    '    { event: "tenant-override", provider: "currentTenant", value: target, site: entry.site, fromOrgless: before?.tenant == null, causedBy },',
    '    "tenant override",',
    "  );",
    "  sendingOrg.set(next, before?.tenant ?? null);",
    ...(refusesInBlocks
      ? [
          "  // What a rule read in this tenant stays in it, whoever the answer goes to.",
          `  const body = async (): Promise<T> => { try { return await fn(next); } catch (err) { throw ${T.withoutParams}(err); } };`,
        ]
      : ["  const body = (): Promise<T> => fn(next);"]),
    "  if (ctx === undefined || ctx === null) return runAsEventOrigin({ tenant: target, causedBy }, body);",
    principals.entersTenants
      ? "  return requestContextStore.run({ ...ctx, currentUser: next, actorId: next.isSystem ? (next.causedBy ?? null) : ctx.actorId }, body);"
      : "  return requestContextStore.run({ ...ctx, currentUser: next }, body);",
    "}",
    ...renderRunAsPrincipal(
      user,
      grants,
      principals,
      plan.registry ? { tenantClaim } : undefined,
      refusesInBlocks,
      shared,
    ),
    ...(crossOrg ? renderCrossOrgEmit(closable) : []),
    "",
    "/** Run `fn` with the event origin of a tenant-owned ROW: the outbox capture,",
    " *  the channel envelope and a tenant-scoped fold read the ambient origin, so",
    " *  an event raised on a row of another tenant (a write share) is recorded and",
    " *  dispatched in the row tenant's frame, as a delivery between the two orgs",
    " *  (`deliveredInto`: the user stays behind).  Same tenant: the request's own,",
    " *  as for a row that names no tenant yet: a new aggregate is stamped on its",
    " *  insert from the request, so the object the create body built still holds",
    ' *  `""`. */',
    "export function runInRowTenant<T>(tenant: unknown, fn: () => Promise<T>): Promise<T> {",
    "  const origin = currentEventOrigin();",
    '  if (tenant == null || tenant === "" || (origin?.tenant ?? null) === String(tenant)) return fn();',
    "  return runAsEventOrigin(deliveredInto(origin, origin?.tenant ?? null, String(tenant)), fn);",
    "}",
  );
}

/** The tenant the principal `user` works in, as an expression over it; null when it
 *  has none. */
function tenantOfUser(tenantClaim: string | undefined, operating: boolean): string {
  if (operating) return `user.operatingTenant === "" ? null : user.operatingTenant`;
  return tenantClaim
    ? `user.${tenantClaim} == null || String(user.${tenantClaim}) === "" ? null : String(user.${tenantClaim})`
    : "null";
}

function callersPlan(
  sys: SystemIR,
  plan: TenantContextPlan,
  closable: boolean,
  { asksRegistry, refusesInBlocks }: Pick<CallersPlan, "asksRegistry" | "refusesInBlocks">,
): CallersPlan {
  const user = sys.user!;
  const claim = sys.tenancy?.claimField;
  const member = claim;
  const id = actorIdField(user);
  const named = (name: string) => user.fields.some((f) => f.name === name);
  return {
    tenantOf: tenantOfUser(claim, plan.gate),
    tenantMembers: [
      ...(member
        ? [
            {
              name: member,
              cast: ` as unknown as ${refType(tsNamed(authModule("user-types"), "UserClaims"))}["${member}"]`,
            },
          ]
        : []),
      ...(plan.gate ? [{ name: "operatingTenant", cast: "" }] : []),
    ],
    idField: id === null ? null : id,
    membership: membershipRole(sys) !== undefined,
    grants: effectivePermissions(sys)?.source,
    closable,
    asksRegistry,
    crossTenant: systemHasCrossOrgEmits(sys),
    principals: usesWithUser(sys) || servicePrincipals(sys).length > 0,
    keepsHome: copiesHomeTenant(principalCopy(sys)),
    entersTenants: copiesOperatingTenant(principalCopy(sys)),
    registry: plan.registry !== undefined,
    slots: systemSlots(user),
    refusesInBlocks,
    causeMembers: ([PRINCIPAL_ROLE, "permissions"] as const).filter(named),
  };
}

const copyFn = (name: string): string => ref(tsNamed(authModule("principal-copy"), name));

/** The EMPTY value of one claim on the system principal: the zero of its
 *  type, never a value a gate would read as a grant. */
function systemValueFor(f: FieldIR): string {
  if (f.optional) return "null";
  const t = f.type;
  if (t.kind === "primitive" && t.name === "string") return `""`;
  // An id claim is a branded string: the empty id, cast to the claim's own
  // type — `middleware.ts` has no `Ids` import, and the dev stub's zero GUID
  // would be a real-looking id rather than "no claim".
  if (t.kind === "id") return `"" as UserClaims["${f.name}"]`;
  if (t.kind === "enum") return noEnumClaim(f);
  return stubValueForType(t);
}

// ---------------------------------------------------------------------------
// OIDC verifier (D-AUTH-OIDC) — the batteries-included fill-in for the
// verifier seam.  Validates the bearer token's signature against the
// issuer's JWKS (discovered lazily), checks `iss` / `exp` (and `aud` only
// when the model declares `auth { oidc { audience: … } }` — see the
// conditional below), and
// projects the configured claims onto the typed User shape.  Loom owns no
// auth runtime beyond "validate a token"; the IdP owns everything else.
// ---------------------------------------------------------------------------

/** A money value that arrives as text or a number. */
const moneyIn = (e: string): string => numericEncode(TS_NUMERIC, "money", "find-param", e);

/** How node reads a claim of each shape: the value, or null when the token's
 *  does not have that shape.  A number may arrive as a numeric string and a
 *  `datetime` as epoch seconds; text is read only from text. */
const CLAIM_READERS = {
  uuid: () => `(v: unknown) => (typeof v === "string" && /${UUID_PATTERN}/.test(v) ? v : null)`,
  string: () => `(v: unknown) => (typeof v === "string" ? v : null)`,
  bool: () =>
    `(v: unknown) => (v === true || v === "true" ? true : v === false || v === "false" ? false : null)`,
  int: () => `(v: unknown) => {
    const n = claimNumber(v);
    return n !== null && (n | 0) === n ? n : null;
  }`,
  long: () => `(v: unknown) => {
    const n = claimNumber(v);
    return n !== null && Number.isSafeInteger(n) ? n : null;
  }`,
  decimal: () => `(v: unknown) => claimNumber(v)`,
  money: () =>
    `(v: unknown) => (claimNumber(v) === null ? null : ${moneyIn("v as string | number")})`,
  date: () => `(v: unknown) => claimDay(v)`,
  datetime: () => `(v: unknown) => {
    if (typeof v === "string") {
      const at = /^(\\d{4}-\\d{2}-\\d{2})(T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}:?\\d{2})?)?$/.exec(v);
      if (!at || claimDay(at[1]) === null) return null;
      // A time that names no offset is UTC.
      const date = new Date(at[2] && !at[5] ? \`\${v}Z\` : v);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    const date = new Date(Number.isInteger(v) ? (v as number) * 1000 : Number.NaN);
    return Number.isNaN(date.getTime()) ? null : date;
  }`,
} as const;
type NodeClaimFormat = keyof typeof CLAIM_READERS;

const NUMERIC_FORMATS: readonly NodeClaimFormat[] = ["int", "long", "decimal", "money"];
const DAY_FORMATS: readonly NodeClaimFormat[] = ["date", "datetime"];

/** The shape node checks a claim, or each element of a list claim, against.
 *  Null only for a type whose inside this file does not read: `json`, `File`,
 *  and a value object. */
function nodeClaimFormat(s: ClaimShape): NodeClaimFormat | null {
  if (s.format !== null) return s.format;
  const bare = s.field.type.kind === "optional" ? s.field.type.inner : s.field.type;
  const element = bare.kind === "array" ? bare.element : bare;
  if (element.kind === "enum") return "string";
  if (element.kind !== "primitive") return null;
  return element.name in CLAIM_READERS ? (element.name as NodeClaimFormat) : null;
}

function renderOidcVerifier(user: UserIR, auth: AuthIR, testClock: boolean): string {
  const bootRequired = [
    ...bootRequiredAuthEnv(auth).map((r) => [r.setting, r.vars]),
    // This backend also runs the sign-in, which needs two more: without them
    // every sign-in would fail at the identity provider.
    ...(auth.oidc.clientId?.kind === "env"
      ? [["clientId", [...new Set(["OIDC_CLIENT_ID", auth.oidc.clientId.env])]]]
      : []),
  ];
  // Deploy env overrides the declared value — see envOverridableExpr (the
  // 401-from-the-bundled-IdP failure mode caught live by the parity 403 test).
  const issuerExpr = envOverridableExpr("OIDC_ISSUER", auth.oidc.issuer);
  // Audience is ALWAYS env-reachable, declared or not (CR1-b / P0-4).  The
  // other four backends read OIDC_AUDIENCE even with no `audience:` in the
  // `.ddd`, so node used to be the one deployment where an operator could set
  // OIDC_AUDIENCE in compose and get no `aud` check, no error, no log line —
  // the same model shipping enforceable isolation on four backends and an
  // unenforceable one on the fifth.  `envOverridableExpr` already collapses
  // both cases: declared → `process.env.OIDC_AUDIENCE ?? "<declared>"`,
  // undeclared → `process.env.OIDC_AUDIENCE ?? ""`.  An EMPTY value skips the
  // `aud` check only when nothing is declared; under a declared `audience:` it
  // rejects every token (see `_auth/audience.ts`).
  const declared = audienceDeclared(auth);
  const audienceConst = `\nconst AUDIENCE = ${envOverridableExpr("OIDC_AUDIENCE", auth.oidc.audience)};`;
  // The doc comment must describe the options actually emitted above — a
  // comment asserting a control the file does not implement is worse than no
  // comment, and reading the generated source is how an engineer audits this.
  // The "not verified" wording is deliberately the thing a reviewer greps for.
  //
  // COMPOSED with the honesty fix that landed on main while this branch was
  // open (both sides answered the same finding; neither alone is right now).
  // That fix split the doc on `auth.oidc.audience` — a COMPILE-time question —
  // because when it was written an undeclared audience meant the check could
  // not be turned on at all.  CR1-b made it a RUNTIME one: `AUDIENCE` is now
  // always emitted, so an undeclared audience is off *by default* rather than
  // off *by construction*, and the remedy is no longer only "edit the .ddd".
  // Keeping main's two arms verbatim would now state something false on the
  // undeclared arm — it would send an operator to the `.ddd` when setting
  // OIDC_AUDIENCE in the deploy env is enough.
  const verifierDoc = auth.oidc.audience
    ? `/** Generated OIDC verifier — validates signature (JWKS), issuer and
 *  audience, then maps claims onto User.  Returns null to reject (→ 401).
 *
 *  \`audience:\` is declared, so the \`aud\` check is always ON —
 *  \`OIDC_AUDIENCE\` replaces the declared value, and an audience that
 *  resolves EMPTY rejects every token (fail closed), it never skips the check. */`
    : `/** Generated OIDC verifier — validates signature (JWKS) and issuer, then
 *  maps claims onto User.  Returns null to reject (→ 401).
 *
 *  The \`aud\` claim is NOT verified BY DEFAULT: this system's
 *  \`auth { oidc { … } }\` block declares no \`audience:\`, so unless the deploy
 *  env sets one, any token this issuer minted is accepted here — including one
 *  issued to a DIFFERENT client of the same realm, carrying that client's
 *  roles.  Where one IdP realm serves several applications (the shape the
 *  generated Keycloak realm sets up), turn the check on EITHER by setting
 *  \`OIDC_AUDIENCE\` in this service's environment — no regeneration needed,
 *  \`AUDIENCE\` above already reads it — or by declaring
 *  \`audience: env("OIDC_AUDIENCE")\` in the \`oidc { … }\` block. */`;
  // One `field: <read> as <T>` line per user field.
  //
  // `claim()` answers `undefined` for a claim the token does not carry, and a
  // bare cast would let that `undefined` sit in a `T | null` slot that every
  // gate reads with `!== null` — so an absent optional claim folds onto `null`.
  //
  // Every claim is read in its declared type, since JavaScript answers for the
  // wrong one: the string "false" is truthy, `"1" + 1 > 10` and
  // `"flowRunAudit".includes("flowRun")` hold, and a list differs from every
  // string, so each would let a caller through a gate.
  const shapes = claimShapes(user.fields, auth);
  const formats = new Set(shapes.map(nodeClaimFormat).filter((x) => x !== null)).add("string");
  const toUserLines = shapes.map((s) => {
    const { field: f, path, optional, list } = s;
    const t = f.optional
      ? renderModuleType({ kind: "optional", inner: f.type })
      : renderModuleType(f.type);
    const raw = `claim(payload, ${JSON.stringify(path)})`;
    const format = JSON.stringify(nodeClaimFormat(s));
    if (list) {
      const read = `claimList(payload, ${JSON.stringify(path)}, ${format})`;
      return optional
        ? `    ${f.name}: (${raw} == null ? null : ${read}) as ${t},`
        : `    ${f.name}: ${read} as ${t},`;
    }
    const read = format === "null" ? raw : `claimAs(${raw}, ${format})`;
    return optional
      ? `    ${f.name}: (${read} ?? null) as ${t},`
      : `    ${f.name}: ${read} as ${t},`;
  });
  const claimRules = shapes.map((s) =>
    [s.path, nodeClaimFormat(s), s.list ? "list" : s.optional ? "optional" : "required"]
      .map((x) => JSON.stringify(x))
      .join(", "),
  );
  const uses = (group: readonly NodeClaimFormat[]) => group.some((x) => formats.has(x));
  const claimReaders = [
    uses(NUMERIC_FORMATS)
      ? `
/** A number, from a JSON number or a plain numeric string; else null. */
function claimNumber(v: unknown): number | null {
  const n = typeof v === "string" && ${TS_MONEY_GRAMMAR}.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}
`
      : "",
    uses(DAY_FORMATS)
      ? `
/** A calendar day (\`2026-01-31\`) that exists; else null. */
function claimDay(v: unknown): string | null {
  if (typeof v !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(v)) return null;
  return new Date(v).toJSON()?.startsWith(v) ? v : null;
}
`
      : "",
    `
/** How a claim of each declared type is read: the value, or null when the
 *  token's is not of that type. */
const CLAIM_FORMATS = {
${[...formats].map((x) => `  ${x}: ${CLAIM_READERS[x]()},`).join("\n")}
} as const;
type ClaimFormat = keyof typeof CLAIM_FORMATS;

function claimAs(value: unknown, format: ClaimFormat): unknown {
  return CLAIM_FORMATS[format](value);
}

/** The elements of a list claim.  A provider may send a list of one as the bare
 *  value, and \`scope\` (Entra: \`scp\`) holds its names in one string (RFC 9068).
 *  No other claim is split: a role may hold a space. */
function claimElements(payload: JWTPayload, path: string): unknown[] {
  const value = claim(payload, path);
  if (Array.isArray(value)) return value.filter((v) => v != null);
  if (value == null || value === "") return [];
  return typeof value === "string" && /(^|\\.)(scope|scp)$/.test(path)
    ? value.split(" ").filter((v) => v !== "")
    : [value];
}

function claimList(payload: JWTPayload, path: string, format: ClaimFormat | null): unknown[] {
  const all = claimElements(payload, path);
  return format === null ? all : all.map((v) => claimAs(v, format)).filter((v) => v !== null);
}
`,
  ].join("");
  return `// Auto-generated.
import { createRemoteJWKSet, errors, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";${
    testClock ? `\nimport { realNow } from "${NODE_MODULES.testClock}";` : ""
  }
${tsImportSlot(barrel("ids"))}
${tsImportSlot(barrel("value-objects"))}
import { requestLog } from "${obsModule("als")}";
import { baseLogger } from "${obsModule("log")}";
import type { UserClaims } from "${authModule("user-types")}";
import { registerUserVerifier } from "${authModule("verifier")}";

// Resolved from the system \`auth { oidc { … } }\` block.  Env-bound values
// read process.env at boot; an empty issuer fails loudly at first verify.
const ISSUER = ${issuerExpr};${audienceConst}
// Settings with no fallback: boot refuses to register the verifier without
// them rather than answer every request with a 401, or send every sign-in to
// the identity provider with a blank.  The check runs in
// \`registerOidcVerifier\`, never at import, so loading this module (to read
// the served document) needs no env.
const REQUIRED_AUTH_ENV: readonly (readonly [string, readonly string[]])[] = ${JSON.stringify(bootRequired)};
function assertAuthEnv(): void {
  const missing = REQUIRED_AUTH_ENV.filter(([, vars]) => !vars.some((v) => process.env[v]));
  // The callback address falls back to localhost, which is right only on a
  // developer's machine.
  const redirectUri = process.env.OIDC_REDIRECT_URI;
  if (redirectUri === "" || (redirectUri === undefined && process.env.NODE_ENV === "production")) {
    missing.push(["redirectUri", ["OIDC_REDIRECT_URI"]]);
  }
  for (const [setting, vars] of missing) {
    baseLogger.error({ event: "config_missing", setting, vars: vars.join(", ") });
  }
  if (missing.length > 0) process.exit(1);
}
${
  declared
    ? `// The model declares an audience, so \`aud\` is always validated: a token minted
// for a DIFFERENT client of the same issuer is rejected, and an EMPTY AUDIENCE
// (OIDC_AUDIENCE unset or "") rejects every token rather than skip the check.
const VERIFY_OPTIONS = { issuer: ISSUER, audience: AUDIENCE };`
    : `// \`aud\` is validated only when an audience is actually configured — an empty
// AUDIENCE (nothing declared and OIDC_AUDIENCE unset, or an explicit
// OIDC_AUDIENCE="") skips the check, which is the documented opt-out.  With one
// set, a token minted for a DIFFERENT client of the same issuer is rejected.
const VERIFY_OPTIONS = AUDIENCE ? { issuer: ISSUER, audience: AUDIENCE } : { issuer: ISSUER };`
}

/** Does a failed key lookup say something about the token (no key matches it),
 *  or only that the keys could not be read?  jose has a class or code of its
 *  own for the first; a timeout, a bad answer (the generic code) and a network
 *  error are the second. */
function aboutTheToken(err: unknown): boolean {
  return (
    err instanceof errors.JOSEError &&
    !(err instanceof errors.JWKSTimeout) &&
    err.code !== errors.JOSEError.code
  );
}

// Lazily discover the issuer's JWKS endpoint via the OIDC discovery
// document, then cache a remote JWK set (jose refreshes + caches keys).
// Only a SUCCESSFUL discovery is cached: a failed fetch resets the slot so
// the next request retries — caching the rejected promise would poison
// every later verify with a permanent 401, for example when the first
// request arrives before the identity provider has started.
let jwksPromise: Promise<JWTVerifyGetKey> | null = null;
async function getJwks(): Promise<JWTVerifyGetKey> {
  if (!jwksPromise) {
    jwksPromise = (async (): Promise<JWTVerifyGetKey> => {
      const { jwks_uri } = await ${T.discover}<{ jwks_uri: string }>(ISSUER);
      const keys = createRemoteJWKSet(new URL(jwks_uri));
      return async (header, token) => {
        try {
          return await keys(header, token);
        } catch (err) {
          throw aboutTheToken(err) ? err : ${T.providerUnavailable}(jwks_uri, err);
        }
      };
    })();
    jwksPromise.catch(() => {
      jwksPromise = null;
    });
  }
  return jwksPromise;
}

/** The token from the \`Authorization: Bearer\` header, or from the HttpOnly
 *  \`session\` cookie /auth/callback issues; null when neither is present.  A
 *  browser never sees the raw token, and \`EventSource\` cannot set a header, so
 *  its requests carry only the cookie. */
function bearer(req: Request): string | null {
  const header = req.headers.get("authorization") ?? req.headers.get("Authorization");
  const match = header ? /^Bearer\\s+(.+)$/i.exec(header) : null;
  if (match) return match[1]!;
  return ${T.sessionToken}(req.headers.get("cookie"));
}

/** Read a dotted claim path (e.g. \`realm_access.roles\`) off a payload. */
function claim(payload: JWTPayload, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc !== null && typeof acc === "object" && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, payload);
}

${claimReaders}
/** Every claim the principal has: its path in the token, its declared type (null:
 *  not checked) and whether the token must carry it.  A required list is a
 *  "list" too: a provider leaves an empty one out. */
const CLAIMS: readonly (readonly [
  path: string,
  format: ClaimFormat | null,
  as: "required" | "optional" | "list",
])[] = [
${claimRules.map((rule) => `  [${rule}],`).join("\n")}
];

/** The type a claim arrived in, for the log: never its value. */
function arrivedAs(value: unknown): string {
  if (value == null) return "nothing";
  return Array.isArray(value) ? "list" : typeof value;
}

const logged = new Set<string>();
/** Logs a claim that is missing or of another type, once per kind: a provider
 *  that sends one sends it with every token. */
function logMismatch(path: string, declared: string, arrived: string): void {
  const kind = [path, arrived].join(" ");
  if (logged.has(kind)) return;
  logged.add(kind);
  ${renderHonoStoreLogCall("authClaimMismatch", "claim: path, declared, arrived", T.requestLog)}
}

/** Whether the token describes a principal.  One that lacks a required claim
 *  does not, nor does one with a claim of another type than the declared: read
 *  as absent, it would pass a gate that asks for \`null\`. */
function describesPrincipal(payload: JWTPayload): boolean {
  let whole = true;
  for (const [path, format, as] of CLAIMS) {
    const value = claim(payload, path);
    if (as === "list") {
      if (format === null) continue;
      const bad = claimElements(payload, path).find((v) => claimAs(v, format) === null);
      if (bad === undefined) continue;
      logMismatch(path, \`list of \${format}\`, Array.isArray(value) ? \`list with \${arrivedAs(bad)}\` : arrivedAs(value));
      whole = false;
      continue;
    }
    // An empty text is how some providers send "no value".
    const absent = value == null || (value === "" && format !== "string");
    if (absent ? as === "optional" : format === null || claimAs(value, format) !== null) continue;
    logMismatch(path, format ?? "json", absent ? "nothing" : arrivedAs(value));
    whole = false;
  }
  return whole;
}

/** Project verified claims onto the typed claim shape, or null when the token
 *  does not describe a principal.  An absent OPTIONAL claim is \`null\`, never
 *  \`undefined\`: gates compare with \`!== null\`, which \`undefined\` would
 *  pass.  The auth middleware derives the request principal from this. */
function toUser(payload: JWTPayload): UserClaims | null {
  if (!describesPrincipal(payload)) return null;
  return {
${toUserLines.join("\n")}
  };
}

${verifierDoc}
export const oidcVerifier = async (req: Request): Promise<UserClaims | null> => {
  const token = bearer(req);
  if (!token) return null;${
    declared
      ? `
  // A declared audience that resolves empty fails closed: jose skips the
  // \`aud\` check for an empty \`audience\` option, so refuse here instead.
  if (!AUDIENCE) {
    ${renderHonoStoreLogCall("authTokenRejected", `reason: ${JSON.stringify(audienceUnsetReason(auth))}`)}
    return null;
  }`
      : ""
  }
  try {
    const { payload } = await jwtVerify(token, await getJwks(), ${
      testClock
        ? // Expiry is judged on the wall clock: advancing the test clock must
          // not sign the caller out.
          "{ ...VERIFY_OPTIONS, currentDate: realNow() }"
        : "VERIFY_OPTIONS"
    });
    // An ID token says who signed in, to the app that asked; it is not a
    // credential for this api, even when its audience matches.
    if (payload.typ === "ID") throw new Error("an ID token is not an access token");
    return toUser(payload);
  } catch (err) {
    // No keys to check the token with: that says nothing about the token.
    if (err instanceof ${T.ProviderUnavailable}) throw err;
    // A rejected token is a 401, never a 500 — but say WHY at debug, so a
    // misconfigured issuer / audience is diagnosable from the log stream.
    ${renderHonoStoreLogCall("authTokenRejected", "reason: err instanceof Error ? err.message : String(err)")}
    return null;
  }
};

/** Register the generated verifier.  Called from index.ts at boot,
 *  BEFORE \`serve(...)\`.  Override by registering your own afterwards. */
export function registerOidcVerifier(): void {
  assertAuthEnv();
  registerUserVerifier(oidcVerifier);
}
`;
}

/** `auth/principal.wire.ts` — what the session routes answer: the declared
 *  `user { … }` shape by declared name, and the renewed-session
 *  acknowledgement.  The principal object also carries server-side members (the
 *  derived `operatingTenant`, the system principal's slots) that are no part of
 *  the contract, so each answered field is named here. */
function renderPrincipalWire(user: UserIR, oidc: boolean, membership: boolean): string {
  // A membership system's `role` is the active membership row's, so the probe
  // reports it (null for a caller with none) whether or not `user` declares it.
  const fields = user.fields.map((f) => f.name);
  if (membership && !fields.includes("role")) fields.push("role");
  return lines(
    "// Auto-generated.",
    `import { wire } from "${NODE_MODULES.wire}";`,
    "",
    "/** The caller, as `GET /auth/me` answers them. */",
    "export function principalWire(user: Record<string, unknown>) {",
    "  return wire({",
    fields.map((f) => `    ${f}: user.${f} ?? null,`),
    "  });",
    "}",
    oidc && [
      "",
      "/** `POST /auth/refresh` renewed the session. */",
      "export function sessionRenewedWire() {",
      "  return wire({ ok: true });",
      "}",
    ],
  );
}

// ---------------------------------------------------------------------------
// OIDC redirect handshake (D-AUTH-OIDC) — /auth/login starts the
// authorization-code flow, /auth/callback exchanges the code and issues a
// local session cookie, /auth/logout clears it.  No login form: the IdP
// hosts the credential pages.
// ---------------------------------------------------------------------------

function renderHandshake(auth?: AuthIR): string {
  // `/auth/me` (the session probe the frontend guard reads) is always
  // emitted when a backend has auth — it works for both the OIDC verifier
  // and the dev stub.  The OIDC redirect handshake (login/callback/logout)
  // is added only when an `auth { oidc }` block is present; the dev-stub
  // path (e.g. the in-browser playground, where no IdP is reachable) has
  // no IdP to redirect to.
  const meRoute = `  // Session probe for the frontend guard — NOT bypassed, so the auth
  // middleware has already verified the principal (or returned 401) by
  // the time this runs.  Answers the declared \`user { … }\` shape as plain
  // JSON — a per-request derived member (operatingTenant) is server-side scoping
  // state, not part of the declared principal.
  app.get("/me", (c) => {
    const user = (c as unknown as { get(k: "currentUser"): Record<string, unknown> | undefined }).get(
      "currentUser",
    );
    if (!user) return answer(c, null, 200);
    return answer(c, principalWire(user), 200);
  });`;

  if (!auth) {
    return `// Auto-generated.
import { Hono } from "hono";
import { principalWire } from "${authModule("principal.wire")}";
import { answer } from "${NODE_MODULES.wire}";

/** Auth session routes.  Mounted at "/auth" by createApp. */
export function authRoutes(): Hono {
  const app = new Hono();

${meRoute}

  return app;
}
`;
  }

  // Env override first (12-factor) — same contract as the verifier's ISSUER:
  // the generated compose repoints OIDC_ISSUER at the bundled dev Keycloak.
  const issuerExpr = envOverridableExpr("OIDC_ISSUER", auth.oidc.issuer);
  const clientIdExpr = envOverridableExpr("OIDC_CLIENT_ID", auth.oidc.clientId);
  // A client secret is only present for confidential clients; omit the
  // const + the token-request line entirely for public (PKCE-less) ones
  // so the generated code carries no always-falsy constant.
  const hasSecret = !!auth.oidc.clientSecret;
  const clientSecretConst = hasSecret
    ? `const CLIENT_SECRET = ${authValueExpr(auth.oidc.clientSecret)};\n`
    : "";
  const secretBodyLine = hasSecret ? '\n    body.set("client_secret", CLIENT_SECRET);' : "";
  const refreshSecretLine = hasSecret ? '\n  body.set("client_secret", CLIENT_SECRET);' : "";
  const scopes = (auth.oidc.scopes.length ? auth.oidc.scopes : ["openid"]).join(" ");
  // `offline_access` asks the IdP for a refresh token; add it (idempotently)
  // so the /refresh rotation below has something to rotate.  Confidential and
  // public clients both benefit — refresh rotation is the "session depth"
  // this handshake was missing.
  const scopeList = scopes.split(/\s+/).filter(Boolean);
  if (!scopeList.includes("offline_access")) scopeList.push("offline_access");
  const finalScopes = scopeList.join(" ");
  return `// Auto-generated.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { principalWire, sessionRenewedWire } from "${authModule("principal.wire")}";
import { requestLog } from "${obsModule("als")}";
import { answer, answerRedirect, answerAuthError } from "${NODE_MODULES.wire}";

const ISSUER = ${issuerExpr};
const CLIENT_ID = ${clientIdExpr};
${clientSecretConst}const SCOPES = ${JSON.stringify(finalScopes)};
const REDIRECT_URI = process.env.OIDC_REDIRECT_URI ?? "http://localhost:3000${AUTH_BASE_PATH}/callback";
const POST_LOGIN = process.env.OIDC_POST_LOGIN_REDIRECT ?? "/";
// Where a sign-in may return to: a same-origin relative path (never
// \`//host\`), or an absolute URL whose origin is exactly one of
// ${RETURN_ORIGINS_ENV}.  Anything else returns to
// POST_LOGIN.
const RETURN_TO_PATH = new RegExp(${JSON.stringify(RETURN_TO_PATH_PATTERN)});
const RETURN_TO_URL = new RegExp(${JSON.stringify(RETURN_TO_URL_PATTERN)});
const RETURN_ORIGINS = new ${jsGlobal("Set")}(
  (process.env.${RETURN_ORIGINS_ENV} ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o !== ""),
);
function returnable(value: string | undefined): value is string {
  if (value === undefined) return false;
  if (RETURN_TO_PATH.test(value)) return true;
  const m = RETURN_TO_URL.exec(value);
  return m !== null && RETURN_ORIGINS.has(m[1] as string);
}

// HttpOnly cookie options shared by the session + refresh + transient PKCE
// cookies.  SameSite=Lax so the IdP's cross-site redirect back to /callback
// still carries them.  Secure unless ${SECURE_TRANSPORT_ENV} is off (the local
// compose stack serves plain http), so the tokens never ride cleartext in a
// TLS deployment.
const SECURE_TRANSPORT = ![${SECURE_TRANSPORT_OFF_VALUES.map((v) => JSON.stringify(v)).join(", ")}].includes(
  (process.env.${SECURE_TRANSPORT_ENV} ?? "").trim().toLowerCase(),
);
const COOKIE = { httpOnly: true, secure: SECURE_TRANSPORT, sameSite: "Lax", path: "/" } as const;
// A sign-in left open longer than this starts over.
const LOGIN_COOKIE = { ...COOKIE, maxAge: 1800 } as const;

interface Endpoints {
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  end_session_endpoint?: string;
}

// Only a SUCCESSFUL discovery is cached: a sign-in that raced the IdP's boot
// must not fail every later one until this process restarts.
let discoPromise: Promise<Endpoints> | null = null;
async function disco(): Promise<Endpoints> {
  if (!discoPromise) {
    discoPromise = ${T.discover}<Endpoints>(ISSUER);
    discoPromise.catch(() => {
      discoPromise = null;
    });
  }
  return discoPromise;
}

/** Base64url with no padding — the encoding PKCE (RFC 7636) mandates for the
 *  verifier and the challenge. */
function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
}

/** The tokens an authorization-code / refresh exchange returns.  \`refresh_token\`
 *  is present only when the IdP grants one (the \`offline_access\` scope). */
interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
}

/** Only sign-out reads the ID token: it tells the IdP whose session to end, so
 *  the IdP does not have to ask.  The path keeps it off every other request. */
const ID_TOKEN_COOKIE = { ...COOKIE, path: "${AUTH_BASE_PATH}/logout" } as const;
/** Set by a sign-out that could not end the IdP's session: the next sign-in
 *  asks for the password.  It outlives the IdP's session, which may be kept
 *  for weeks. */
const ASK_AGAIN_COOKIE = { ...COOKIE, path: "${AUTH_BASE_PATH}", maxAge: 30 * 24 * 3600 } as const;

/** Persist the access token as the browser session and the refresh token (when
 *  present) for the /refresh rotation.  Both are HttpOnly — the SPA never sees
 *  the raw tokens, it only rides the session cookie as a Bearer. */
function storeTokens(c: Context, tokens: TokenResponse): void {
  ${T.setSessionCookie}(c, tokens.access_token, COOKIE);
  if (tokens.refresh_token) setCookie(c, "refresh", tokens.refresh_token, COOKIE);
  // A browser drops a longer cookie; the IdP then asks before it signs out.
  if (tokens.id_token && tokens.id_token.length <= 4000) {
    setCookie(c, "id_token", tokens.id_token, ID_TOKEN_COOKIE);
  }
}

/** Redeem a refresh token; null when the IdP refuses it. */
async function redeem(refresh: string): Promise<TokenResponse | null> {
  const { token_endpoint } = await disco();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refresh,
    client_id: CLIENT_ID,
  });${refreshSecretLine}
  const res = await ${T.askProvider}(token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  return res.ok ? ((await res.json()) as TokenResponse) : null;
}

/** The exchanges under way, by refresh token.  Tabs share the cookie, so two of
 *  them can ask with the same token at once; it is good for one exchange, and
 *  both get its answer. */
const refreshing = new Map<string, Promise<TokenResponse | null>>();

/** How long sign-out waits for the IdP. */
const SIGN_OUT_TIMEOUT_MS = 2000;

/** \`work\`, given up when \`signal\` aborts. */
function before<R>(signal: AbortSignal, work: Promise<R>): Promise<R> {
  const late = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason));
  });
  return Promise.race([work, late]);
}

/** Revoke a refresh token (RFC 7009) where the IdP offers it.  Never throws and
 *  never waits longer than the timeout: sign-out goes ahead either way. */
async function revoke(refresh: string, signal: AbortSignal): Promise<void> {
  const send = async (): Promise<void> => {
    const { revocation_endpoint } = await disco();
    if (!revocation_endpoint) return;
    const body = new URLSearchParams({
      token: refresh,
      token_type_hint: "refresh_token",
      client_id: CLIENT_ID,
    });${secretBodyLine}
    const res = await fetch(revocation_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal,
    });
    if (!res.ok) throw new Error(\`the identity provider answered \${res.status}\`);
  };
  try {
    await before(signal, send());
  } catch (err) {
    ${renderHonoStoreLogCall("authRevokeFailed", "reason: err instanceof Error ? err.message : String(err)")}
  }
}

/** Where the browser ends the IdP's own session (OpenID Connect RP-Initiated
 *  Logout), which then sends it back to the app; null when the IdP offers no
 *  such place or does not say in time. */
async function endSessionUrl(idToken: string | undefined, signal: AbortSignal): Promise<string | null> {
  try {
    const { end_session_endpoint } = await before(signal, disco());
    if (!end_session_endpoint) return null;
    const url = new URL(end_session_endpoint);
    url.searchParams.set("client_id", CLIENT_ID);
    url.searchParams.set("post_logout_redirect_uri", new URL(POST_LOGIN, REDIRECT_URI).toString());
    if (idToken) url.searchParams.set("id_token_hint", idToken);
    return url.toString();
  } catch {
    return null;
  }
}

/** Send the browser back to the app, which offers Sign in again; the mark in the
 *  query lets it say why it is asking. */
function signInFailed(c: Context, to: string, reason: string) {
  ${renderHonoStoreLogCall("authSignInFailed", "reason")}
  const [page, hash] = to.split("#", 2) as [string, string?];
  const mark = \`\${page.includes("?") ? "&" : "?"}${SIGN_IN_FAILED_PARAM}=1\`;
  return answerRedirect(c, page + mark + (hash === undefined ? "" : \`#\${hash}\`));
}

/** The /auth/* redirect handshake + session probe.  Mounted at "/auth"
 *  by createApp. */
export function authRoutes(): Hono {
  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof ${T.ProviderUnavailable}) return err.answer(c);
    throw err;
  });

  // Start the authorization-code flow — redirect to the IdP's login page.
  // PKCE (RFC 7636): mint a per-login code verifier, send only its SHA-256
  // challenge to the IdP, and stash the verifier in an HttpOnly cookie so the
  // /callback exchange can prove possession.  Unconditional (OAuth 2.1 makes
  // PKCE mandatory) — it costs nothing for confidential clients and closes the
  // authorization-code-interception hole for public ones.
  app.get("/login", async (c) => {
    const { authorization_endpoint } = await disco();
    const state = randomUUID();
    const verifier = base64url(randomBytes(32));
    const challenge = base64url(createHash("sha256").update(verifier).digest());
    // Named for this login, so a second one in another tab does not replace it.
    setCookie(c, \`oidc_state.\${state}\`, state, LOGIN_COOKIE);
    setCookie(c, \`oidc_verifier.\${state}\`, verifier, LOGIN_COOKIE);
    // Remember where the user was, when it is a path this origin may return to.
    const returnTo = c.req.query(${JSON.stringify(RETURN_TO_PARAM)});
    if (returnable(returnTo)) setCookie(c, \`${RETURN_TO_COOKIE}.\${state}\`, returnTo, LOGIN_COOKIE);
    const url = new URL(authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", CLIENT_ID);
    url.searchParams.set("redirect_uri", REDIRECT_URI);
    url.searchParams.set("scope", SCOPES);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (getCookie(c, "ask_again")) url.searchParams.set("prompt", "login");
    return answerRedirect(c, url.toString());
  });

  // Exchange the code for tokens and issue the local session.
  app.get("/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!state || state !== getCookie(c, \`oidc_state.\${state}\`)) {
      return signInFailed(c, POST_LOGIN, "the state matches no sign-in this browser started");
    }
    const verifier = getCookie(c, \`oidc_verifier.\${state}\`);
    const asked = getCookie(c, \`${RETURN_TO_COOKIE}.\${state}\`);
    const returnTo = returnable(asked) ? asked : POST_LOGIN;
    for (const name of ["oidc_state", "oidc_verifier", ${JSON.stringify(RETURN_TO_COOKIE)}]) {
      deleteCookie(c, \`\${name}.\${state}\`, { path: "/" });
    }
    if (!code || !verifier) {
      return signInFailed(c, returnTo, \`the identity provider answered \${c.req.query("error") ?? "no code"}\`);
    }
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    });${secretBodyLine}
    const exchange = async (): Promise<Response | null> => {
      try {
        return await ${T.askProvider}((await disco()).token_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        });
      } catch (err) {
        if (err instanceof ${T.ProviderUnavailable}) return null;
        throw err;
      }
    };
    const res = await exchange();
    if (!res) return signInFailed(c, returnTo, "the identity provider cannot be reached");
    if (!res.ok) return signInFailed(c, returnTo, \`the code exchange answered \${res.status}\`);
    const tokens = (await res.json()) as TokenResponse;
    if (!${T.fitsSessionCookie}(tokens.access_token)) {
      return signInFailed(c, returnTo, \`the access token is too large for a cookie: \${tokens.access_token.length} bytes\`);
    }
    // Session: stash the access token in an HttpOnly cookie, which the
    // verifier (auth/oidc.ts) reads.  The refresh token (when granted) rides
    // its own HttpOnly cookie for /refresh.
    storeTokens(c, tokens);
    if (getCookie(c, "ask_again")) deleteCookie(c, "ask_again", ASK_AGAIN_COOKIE);
    return answerRedirect(c, returnTo);
  });

  // Silent renewal — exchange the stored refresh token for a fresh access
  // token WITHOUT another IdP round-trip, and ROTATE the refresh token (the
  // IdP hands back a new one; storeTokens overwrites the cookie so a stolen
  // token is single-use).  The SPA calls this on a 401 to extend the session.
  // Bypassed by the auth middleware — the caller has no valid access token yet.
  app.post("/refresh", async (c) => {
    const refresh = getCookie(c, "refresh");
    if (!refresh) return answerAuthError(c, { error: "no_refresh_token" }, 401);
    let exchange = refreshing.get(refresh);
    if (!exchange) {
      exchange = redeem(refresh).finally(() => refreshing.delete(refresh));
      refreshing.set(refresh, exchange);
    }
    const tokens = await exchange;
    if (!tokens || !${T.fitsSessionCookie}(tokens.access_token)) {
      // The refresh token is spent or revoked, or the new access token no
      // longer fits — clear the cookies so the SPA
      // falls back to a full /login rather than looping on a dead token.
      ${T.clearSessionCookie}(c);
      deleteCookie(c, "refresh", { path: "/" });
      return answerAuthError(c, { error: "refresh_failed" }, 401);
    }
    storeTokens(c, tokens);
    return answer(c, sessionRenewedWire(), 200);
  });

  // End the session: the refresh token is revoked at the IdP, so a copy of it
  // cannot open a new one, the cookies are cleared whatever the IdP answers, and
  // the browser goes on to the IdP to end the session there.  Otherwise the next
  // person at this browser would be signed straight back in.  The access token
  // stays valid until it expires.
  app.get("/logout", async (c) => {
    const refresh = getCookie(c, "refresh");
    const idToken = getCookie(c, "id_token");
    const signedIn = refresh || idToken || ${T.sessionToken}(c.req.header("cookie"));
    ${T.clearSessionCookie}(c);
    deleteCookie(c, "refresh", { path: "/" });
    deleteCookie(c, "id_token", ID_TOKEN_COOKIE);
    // Signed out already, in another tab: the IdP has nothing to end.
    if (!signedIn) return answerRedirect(c, POST_LOGIN);
    const signal = globalThis.AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS);
    if (refresh) await revoke(refresh, signal);
    const end = await endSessionUrl(idToken, signal);
    if (end) return answerRedirect(c, end);
    setCookie(c, "ask_again", "1", ASK_AGAIN_COOKIE);
    return answerRedirect(c, POST_LOGIN);
  });

${meRoute}

  return app;
}
`;
}

/** Build a TS object literal matching the system's `user {}` shape, with
 *  sensible defaults per primitive type — used as the body of the dev-stub
 *  user verifier so a generated app boots without the caller having to wire
 *  a JWT decoder. */
function renderStubUserLiteral(userShape: UserIR): string {
  const entries = userShape.fields.map((f) => `  ${f.name}: ${stubValueFor(f)}`);
  return `{\n${entries.join(",\n")},\n}`;
}

/** "No claim" for an enum-typed field: the declared type has no null member,
 *  so the null is cast to the claim's own type.  A gate comparing the claim to
 *  an enum value never matches it. */
function noEnumClaim(f: FieldIR): string {
  return `null as unknown as UserClaims["${f.name}"]`;
}

function stubValueFor(f: FieldIR): string {
  if (f.optional) return "null";
  if (f.type.kind === "enum") return noEnumClaim(f);
  return stubValueForType(f.type);
}

function stubValueForType(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        case "string":
          return `"admin"`;
        case "int":
        case "long":
        case "decimal":
          return "0";
        case "money":
          return moneyIn("0");
        case "bool":
          return "false";
        case "datetime":
          return `new Date(0)`;
        case "date":
          return `"1970-01-01"`;
        case "guid":
          return `"00000000-0000-0000-0000-000000000000"`;
        default:
          return `""`;
      }
    // The id is a BRANDED string (`domain/ids.ts`), so a raw literal is
    // `TS2322: Type 'string' is not assignable to type 'CustomerId'` — it must
    // go through the emitted factory.
    case "id":
      return `${T.Ids}.${devStubIdExpr(t, "ts")}`;
    case "array":
      return "[]";
    default:
      return "null";
  }
}

/** The service principals the middleware module carries, and whether a body
 *  runs a `with currentUser = …` frame. */
interface PrincipalsSeam {
  /** The caller's copy names their home tenant, so a frame that works in
   *  another one keeps it (`copiesHomeTenant`). */
  readonly keepsHome: boolean;
  /** The system has tenants, so a frame that enters one decides whether its
   *  cause goes with it (`CAUSE_WORKED_IN`). */
  readonly entersTenants: boolean;
  readonly list: readonly ServicePrincipalPlan[];
  readonly used: boolean;
}

/** `runAsPrincipal` — the runtime of `with currentUser = Janitor | cause`.
 *  Emitted only when a body uses it or the system declares a service
 *  principal, so every other project is unchanged. */
function renderRunAsPrincipal(
  user: UserIR,
  grants: EffectivePermissionsPlan | undefined,
  principals: PrincipalsSeam,
  /** Present when this deployable hosts the registry: a cause with no live
   *  membership is re-checked against its read rules. */
  registry: { tenantClaim: string | undefined } | undefined,
  /** A rule may refuse with `params` inside a block of another tenant or of a service principal. */
  refusesInBlocks: boolean,
  shared: boolean,
): string[] {
  if (!principals.used && principals.list.length === 0) return [];
  const idField = actorIdField(user);
  // A cause with no active membership in the frame's tenant entered it by a
  // registry rule, or no longer may enter it (a removed member).  The rule is
  // re-read under the cause's copy: admitted, the frame runs with no role and
  // the cause's token permissions; refused, the delivery fails (#7378 Q5).
  const recheck = grants?.source === "membership";
  const permsField = user.fields.find((f) => f.name === "permissions");
  const hasRole = user.fields.some((f) => f.name === PRINCIPAL_ROLE);
  const own = [
    ...(idField ? [idField === "id" ? "id" : `${idField}: id`] : []),
    ...(hasRole || grants !== undefined ? ["role"] : []),
  ];
  const fields = ["...systemPrincipalFor(origin)", "isSystem: false", ...own].join(", ");
  const next = `{ ${fields} } as User`;
  const build =
    grants === undefined
      ? next
      : grants.source === "membership"
        ? `withRole(${next}, role)`
        : `withRoleGrants(${next})`;
  const table = Object.fromEntries(
    principals.list.map((p) => [p.id, { name: p.name, role: p.role }]),
  );
  return [
    "",
    "/** The declared service principals by id: each one's name and the catalogue",
    " *  role it holds in every tenant (implied, no membership row). */",
    `${shared ? "export " : ""}const SERVICE_PRINCIPALS: Readonly<Record<string, { name: string; role: string }>> = ${JSON.stringify(table)};`,
    "",
    "/** `with currentUser = Janitor | cause { … }`: run `fn` as another",
    " *  principal.  A service principal acts with its role's grants in the frame's",
    " *  tenant; `cause` is the user whose request raised the event, with their",
    " *  membership role there (no claims beyond the id: the token is gone).  The",
    " *  operating tenant and `causedBy` do not change.  With no cause (a timer",
    " *  tick, an event delivered from another tenant) the frame's principal has no",
    " *  id, role or permission, so every gate but an `isSystem` one refuses it. */",
    "export async function runAsPrincipal<T>(",
    '  principal: { service: string } | "cause",',
    "  entry: { site: string },",
    "  fn: (currentUser: User) => Promise<T>,",
    "  /** The body's transaction: a cause's lookups read through it. */",
    "  handle?: unknown,",
    "): Promise<T> {",
    "  const ctx = requestContext();",
    "  const origin = frameOrigin();",
    "  let id: string | null = null;",
    "  let role: string | null = null;",
    ...(recheck ? ["  let ruleEntry: Record<string, unknown> | null = null;"] : []),
    '  if (principal === "cause") {',
    "    id = origin?.causedBy ?? null;",
    "    if (id !== null && origin?.tenant != null && orgRoleLookup !== null) role = await orgRoleLookup(id, origin.tenant, handle);",
    ...(recheck
      ? [
          "    if (id !== null && origin?.tenant != null && orgRoleLookup !== null && role === null) ruleEntry = await causeAdmittedByRule(origin, handle);",
        ]
      : []),
    "  } else {",
    "    const found = Object.entries(SERVICE_PRINCIPALS).find(([, p]) => p.name === principal.service);",
    "    if (found !== undefined) [id, role] = [found[0], found[1].role];",
    "  }",
    recheck && permsField
      ? `  const next = ruleEntry === null ? ${build} : ({ ${fields}, ${permsField.name}: Array.isArray(ruleEntry.permissions) ? [...ruleEntry.permissions] : [] } as User);`
      : `  const next = ${build};`,
    "  // The block stays in the frame's tenant, so what it raises crosses as the frame's does.",
    "  if (ctx?.currentUser != null) sendingOrg.set(next, sendingOrg.get(ctx.currentUser as object) ?? null);",
    ...(principals.keepsHome
      ? [
          "  // The frame works in the event's tenant; the person's own is on their copy.",
          `  if (principal === "cause" && origin?.cause != null) ${copyFn("keepHomeTenant")}(next, origin.cause.homeTenant);`,
        ]
      : []),
    "  (ctx?.log ?? baseLogger).info(",
    '    { event: "principal-override", principal: principal === "cause" ? "cause" : `service:${principal.service}`, site: entry.site, causedBy: origin?.causedBy ?? null },',
    '    "principal override",',
    "  );",
    "  const frame = ctx ?? {",
    "    correlationId: randomUUID(),",
    "    currentUser: next,",
    "    actorId: id,",
    '    locale: "en",',
    "    startedAt: Date.now(),",
    "    scopeId: randomUUID(),",
    "    parentId: null,",
    '    traceId: "",',
    '    spanId: "",',
    "    log: baseLogger,",
    "  };",
    ...(refusesInBlocks
      ? [
          "  // What a rule read as a service principal stays in the block, whoever the answer goes to.",
          `  const body = async (): Promise<T> => { try { return await fn(next); } catch (err) { throw principal === "cause" ? err : ${T.withoutParams}(err); } };`,
        ]
      : ["  const body = (): Promise<T> => fn(next);"]),
    "  return requestContextStore.run({ ...frame, currentUser: next, actorId: id }, body);",
    "}",
    ...(recheck ? renderCauseRecheck(user, registry) : []),
  ];
}

/** `causeAdmittedByRule` — a `cause` delivery into a tenant where the cause
 *  holds no active membership.  The registry's read rules are evaluated under
 *  the cause's home principal rebuilt from its copy (id, home tenant, role,
 *  permissions; no other claim, so a rule reading one fails closed).  Not
 *  hosting the registry, or no copy (an origin read off a channel envelope),
 *  refuses too. */
function renderCauseRecheck(
  user: UserIR,
  registry: { tenantClaim: string | undefined } | undefined,
): string[] {
  const idField = actorIdField(user) ?? undefined;
  const slot = (claim: string | undefined, from: string): string[] =>
    claim && user.fields.some((f) => f.name === claim)
      ? [`  (home as unknown as Record<string, unknown>)["${claim}"] = ${from};`]
      : [];
  return [
    "",
    "/** Re-read the registry rule that let a cause with no membership into",
    " *  `origin.tenant`.  Returns the cause's copy when the rule still admits it;",
    " *  otherwise throws, so a relayed event lands in the dead letters. */",
    "async function causeAdmittedByRule(origin: EventOrigin, handle?: unknown): Promise<Record<string, unknown>> {",
    "  const org = String(origin.tenant);",
    "  const copy = origin.cause ?? null;",
    '  const homeTenant = copy === null || copy.homeTenant == null ? "" : String(copy.homeTenant);',
    "  const refuse = (): never => {",
    "    (requestContext()?.log ?? baseLogger).warn(",
    '      { event: "cause-not-admitted", org, causedBy: origin.causedBy ?? null },',
    '      "cause not admitted",',
    "    );",
    '    throw Object.assign(new Error(`the cause ${origin.causedBy ?? ""} is no longer admitted to org ${org}`), { name: "CauseNotAdmittedError" });',
    "  };",
    ...(registry
      ? [
          "  if (copy === null || orgRegistry === null || homeTenant === org) return refuse();",
          `  const home: User = { ...systemPrincipalFor(null), isSystem: false, ${systemSlots(user).causeCopy}: null };`,
          ...slot(idField, "copy.id"),
          ...slot(registry.tenantClaim, "homeTenant"),
          ...slot(PRINCIPAL_ROLE, "copy.role ?? null"),
          ...slot("permissions", "Array.isArray(copy.permissions) ? [...copy.permissions] : []"),
          "  (home as { operatingTenant?: string }).operatingTenant = homeTenant;",
          "  const frame = requestContext();",
          "  const registryRead = orgRegistry;",
          "  const admitted = frame",
          "    ? await requestContextStore.run({ ...frame, currentUser: home }, () => registryRead.canRead(org, handle))",
          "    : await runAsEventOrigin({ tenant: homeTenant, causedBy: null }, () => {",
          "        const f = requestContext();",
          "        return f ? requestContextStore.run({ ...f, currentUser: home }, () => registryRead.canRead(org, handle)) : Promise.resolve(false);",
          "      });",
          "  if (!admitted) return refuse();",
          "  return copy;",
        ]
      : ["  return refuse();"]),
    "}",
  ];
}

/** The cross-tenant emit runtime (`src/ir/plan/cross-org-emit.ts`): the tenant each
 *  `with` frame was entered from, the partner check an emit inside it runs,
 *  and the origin its event is raised with. */
function renderCrossOrgEmit(closable: boolean): string[] {
  return [
    "",
    "/** The partner read, bound to the database by `createApp`: true when the",
    " *  operating tenant holds a partner row naming `from`, read through `handle`",
    " *  (the emitting body's transaction) when one is given. */",
    "let partnerLookup: ((from: string, handle?: unknown) => Promise<boolean>) | null = null;",
    "export function bindPartnerLookup(f: (from: string, handle?: unknown) => Promise<boolean>): void {",
    "  partnerLookup = f;",
    "}",
    "",
    "/** May an event of type `eventType` be raised in the operating tenant on",
    " *  behalf of the tenant the frame was entered from?  Yes when the two are the",
    " *  same tenant, when the frame was entered from no tenant, or while the operating",
    " *  org holds a partner row naming the sending org, as the rows stand inside",
    " *  the emitting transaction (`handle`).  An admitted emit between two orgs",
    " *  writes a `cross_org_emit` audit line. */",
    "export async function crossOrgAllowed(handle: unknown, eventType: string): Promise<boolean> {",
    "  const user = requestContext()?.currentUser;",
    "  const from = user == null ? null : (sendingOrg.get(user as object) ?? null);",
    "  const to = currentEventOrigin()?.tenant ?? null;",
    '  if (from === null || from === "" || to === null || to === from) return true;',
    "  const allowed = partnerLookup !== null && (await partnerLookup(from, handle));",
    "  if (allowed) auditCrossOrgEmit(eventType, from, to);",
    "  return allowed;",
    "}",
    "",
    "/** The audit line of an event raised in org `to` on behalf of org `from`:",
    " *  written on the sending side, so it names the user who sent it",
    " *  (`causedBy`), whom the delivery into `to` leaves behind. */",
    "function auditCrossOrgEmit(eventType: string, from: string, to: string): void {",
    "  (requestContext()?.log ?? baseLogger).info(",
    '    { event: "cross_org_emit", event_type: eventType, from, to, causedBy: frameOrigin()?.causedBy ?? null },',
    '    "cross-org emit",',
    "  );",
    "}",
    "",
    "/** The org each event an aggregate operation raised in another tenant was",
    " *  sent from: the tenant the operation ran in. */",
    "const sentFrom = new WeakMap<object, string | null>();",
    "",
    "/** Tag `event`, raised by an aggregate operation inside",
    " *  `with currentTenant = org { … }`, with the tenant it is raised in",
    " *  and the tenant it is sent from.  The operation's save checks the two",
    " *  (`crossOrgRaiseAllowed`) and dispatches the event in `org`, as a",
    " *  delivery between the two orgs (`deliveredInto`). */",
    "export function raiseInOrg<E extends object>(org: unknown, event: E): E {",
    "  const before = currentEventOrigin();",
    "  raisedIn.set(event, deliveredInto(before, before?.tenant ?? null, String(org)));",
    "  sentFrom.set(event, before?.tenant ?? null);",
    "  return event;",
    "}",
    "",
    "/** May `event` be raised where `raiseInOrg` tagged it?  Yes for an untagged",
    " *  event, when the two orgs are the same, when it was sent from no tenant, or",
    " *  while the tenant it is raised in holds a partner row naming the sending org,",
    " *  read in that tenant through the saving transaction (`handle`).  An admitted",
    " *  event between two orgs writes a `cross_org_emit` audit line. */",
    "export async function crossOrgRaiseAllowed(event: object, handle?: unknown): Promise<boolean> {",
    "  if (!sentFrom.has(event)) return true;",
    "  const from = sentFrom.get(event) ?? null;",
    "  const origin = raisedIn.get(event) ?? null;",
    "  const to = origin?.tenant ?? null;",
    '  if (from === null || from === "" || to === null || to === from) return true;',
    ...(closable ? ["  if (await orgIsClosed(to, handle)) return false;"] : []),
    "  const lookup = partnerLookup;",
    "  const allowed = lookup !== null && (await runAsEventOrigin(origin, () => lookup(from, handle)));",
    '  if (allowed) auditCrossOrgEmit((event as { type?: string }).type ?? "", from, to);',
    "  return allowed;",
    "}",
    "",
    "/** The origin each cross-org event was raised with: its body records and",
    " *  dispatches it after the `with` frame has closed. */",
    "const raisedIn = new WeakMap<object, EventOrigin | null>();",
    "",
    "/** Tag `event` with the operating tenant it is raised in, on behalf of the tenant",
    " *  the frame was entered from: between two orgs it carries only the system",
    " *  and the sending org (`deliveredInto`). */",
    "export function raiseInFrame<E extends object>(event: E): E {",
    "  raisedIn.set(event, currentEventOrigin());",
    "  return event;",
    "}",
    "",
    "/** The origin `event` was raised with, else the ambient frame's. */",
    "export function raisedOrigin(event: object): EventOrigin | null {",
    "  return raisedIn.has(event) ? (raisedIn.get(event) ?? null) : currentEventOrigin();",
    "}",
    "",
    "/** Run `fn` (the dispatch of `event`) in the frame `event` was raised in. */",
    "export function runAsRaised<T>(event: object, fn: () => Promise<T>): Promise<T> {",
    "  return raisedIn.has(event) ? runAsEventOrigin(raisedIn.get(event), fn) : fn();",
    "}",
  ];
}
