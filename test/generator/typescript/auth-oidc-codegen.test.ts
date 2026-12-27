// Hono OIDC turnkey-auth codegen (D-AUTH-OIDC, Phase 1).  Compiles a
// system carrying a `auth { oidc { … } }` block and locks the emitted
// shape: the generated jose-backed verifier, the /auth/* handshake, the
// `jose` dep, automatic verifier registration (replacing the dev stub),
// and the createApp route mount + middleware bypass.

import { Decimal } from "decimal.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const OIDC = `
system Helpdesk {
  roles { agent }
  user { id: string role: string email: string permissions: string[] }
  auth {
    enforcement: opt
    provider: keycloak
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
    }
    sessions: cookie
    claims: { role: "realm_access.roles" }
  }
  subdomain S {
    context C has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud {
        subject: string
        operation close() requires currentUser.role == agent {
        }
      }
    }
  }
  api SApi has routes(of: S)
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 auth: required }
}
`;

// Same system minus the `auth { … }` block — `auth: required` only, so the
// hand-registered dev stub stays and no OIDC file is emitted.
const STUB_ONLY = `
system Helpdesk {
  roles { agent }
  user { id: string role: string }
  subdomain S {
    context C has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud { subject: string }
    }
  }
  api SApi has routes(of: S)
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 auth: required }
}
`;

// An OPTIONAL scalar claim and an optional id-typed one beside the required
// set — the H-10 shape (`requires currentUser.agentId != null`).
const OPTIONAL_CLAIMS = OIDC.replace(
  "user { id: string role: string email: string permissions: string[] }",
  "user { id: string role: string email: string permissions: string[] agentId: string? customerId: Ticket id? }",
).replace("requires currentUser.role == agent", "requires currentUser.agentId != null");

/** Run the emitted `toUser` projection, with the claim readers above it, on a
 *  decoded payload.  Transpiled, not string-matched: what is under test is the
 *  VALUE a claim becomes. */
function emittedToUser(oidc: string): (payload: Record<string, unknown>) => unknown {
  const from = oidc.indexOf("function claim(");
  const at = oidc.indexOf("function toUser(");
  if (from < 0 || at < from) throw new Error("oidc.ts has no claim projection");
  const src = `${oidc.slice(from, oidc.indexOf("\n}\n", at) + 3)}\nreturn toUser;`;
  const js = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const log = () => ({ debug: () => {} });
  return new Function("Decimal", "requestLog", js)(Decimal, log) as (
    payload: Record<string, unknown>,
  ) => unknown;
}

function findFile(files: Map<string, string>, pattern: RegExp): string {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  throw new Error(`no generated file matched ${pattern}`);
}

function hasFile(files: Map<string, string>, pattern: RegExp): boolean {
  for (const k of files.keys()) if (pattern.test(k)) return true;
  return false;
}

// The project entry (root `index.ts`) — distinguished from `http/index.ts`
// by the node-server boot it owns.
function entryIndex(files: Map<string, string>): string {
  for (const [k, v] of files) {
    if (/(^|\/)index\.ts$/.test(k) && v.includes('from "@hono/node-server"')) return v;
  }
  throw new Error("no entry index.ts found");
}

// The start-up sequence `index.ts` runs (and the playground runs too).
function bootModule(files: Map<string, string>): string {
  return findFile(files, /(^|\/)boot\.ts$/);
}

describe("hono OIDC turnkey auth — codegen", () => {
  it("emits a jose-backed verifier that maps the configured claims", async () => {
    const files = await generateSystemFiles(OIDC);
    const oidc = findFile(files, /auth\/oidc\.ts$/);
    expect(oidc).toContain('from "jose"');
    expect(oidc).toContain("createRemoteJWKSet");
    expect(oidc).toContain('const ISSUER = process.env.OIDC_ISSUER ?? "";');
    // explicit claim mapping wins; id defaults to `sub`; others read own name
    expect(oidc).toContain('role: claimAs(claim(payload, "realm_access.roles"), "text")');
    expect(oidc).toContain('id: claimAs(claim(payload, "sub"), "text")');
    expect(oidc).toContain('email: claimAs(claim(payload, "email"), "text")');
    expect(oidc).toContain('permissions: claimList(claim(payload, "permissions"), "text")');
    expect(oidc).toContain("export function registerOidcVerifier()");
  });

  // H-10: `claim()` answers `undefined` for a claim the token lacks, and a gate
  // lowers `!= null` to `!== null` — so an optional claim that was simply ABSENT
  // passed `requires currentUser.agentId != null` (a customer token took an
  // agent-only action: 204, not 403).
  it("an absent optional claim is null (not undefined), so a `!= null` gate refuses it", async () => {
    const files = await generateSystemFiles(OPTIONAL_CLAIMS);
    const toUser = emittedToUser(findFile(files, /auth\/oidc\.ts$/));
    const base = { sub: "u1", realm_access: { roles: "agent" }, email: "a@b.c" };
    const user = toUser(base) as Record<string, unknown>;
    expect(user.agentId).toBeNull();
    expect(user.customerId).toBeNull();
    // The gate the emitter writes for `requires currentUser.agentId != null`.
    expect(user.agentId !== null).toBe(false);
    const agent = toUser({
      ...base,
      agentId: "ag-1",
      customerId: "00000000-0000-0000-0000-0000000000c1",
    }) as Record<string, unknown>;
    expect(agent.agentId).toBe("ag-1");
    expect(agent.customerId).toBe("00000000-0000-0000-0000-0000000000c1");
  });

  // An identifier claim is checked against its wire format: a value that is
  // present but not a UUID is non-null, so passed through raw it would satisfy
  // `requires currentUser.x != null` and fail the first query that uses it.
  it("a malformed id claim is null when optional, rejects the token when required, and is dropped from a list", async () => {
    const files = await generateSystemFiles(
      OIDC.replace(
        "user { id: string role: string email: string permissions: string[] }",
        "user { id: string role: string email: string permissions: string[] owner: Ticket id watched: Ticket id[] customerId: Ticket id? }",
      ),
    );
    const toUser = emittedToUser(findFile(files, /auth\/oidc\.ts$/));
    const base = {
      sub: "u1",
      realm_access: { roles: "agent" },
      email: "a@b.c",
      owner: "00000000-0000-0000-0000-0000000000c1",
    };
    const ok = toUser({
      ...base,
      customerId: "c-1",
      watched: ["00000000-0000-0000-0000-0000000000c1", "nope", 7],
    }) as Record<string, unknown>;
    expect(ok.customerId).toBeNull();
    expect(ok.watched).toEqual(["00000000-0000-0000-0000-0000000000c1"]);
    expect(
      toUser({ ...base, customerId: "00000000-0000-0000-0000-0000000000c1\n" }) as Record<
        string,
        unknown
      >,
    ).toMatchObject({ customerId: null });
    expect(toUser({ ...base, owner: "demo-owner" }), "required id malformed").toBeNull();
    expect(toUser({ ...base, owner: undefined }), "required id absent").toBeNull();
    expect((toUser(base) as Record<string, unknown>).watched).toEqual([]);
  });

  // JavaScript answers for the wrong shape: a string has an `includes` of its own,
  // which finds "flow.run" in "flow.runAudit", and the string "false" is truthy.
  it("a list claim is a list and a bool a bool, whatever shape the token sends", async () => {
    const files = await generateSystemFiles(
      OIDC.replace(
        "user { id: string role: string email: string permissions: string[] }",
        "user { id: string role: string email: string permissions: string[] scopes: string[] groups: string[]? emailVerified: bool vip: bool? levels: int[] }",
      ).replace(
        'claims: { role: "realm_access.roles" }',
        'claims: { role: "realm_access.roles", scopes: "scope" }',
      ),
    );
    const toUser = emittedToUser(findFile(files, /auth\/oidc\.ts$/));
    const base = { sub: "u1", realm_access: { roles: "agent" }, email: "a@b.c" };
    const user = (claims: object) =>
      toUser({ ...base, emailVerified: true, ...claims }) as Record<string, unknown> | null;

    // `scope` is one string of names; no other claim is split.
    const scoped = user({ scope: "flow.runAudit  openid" })!;
    expect(scoped.scopes).toEqual(["flow.runAudit", "openid"]);
    expect((scoped.scopes as string[]).includes("flow.run")).toBe(false);
    expect(user({ scope: ["a", "b"] })!.scopes).toEqual(["a", "b"]);
    expect(user({ permissions: "site admin", groups: "staff" })).toMatchObject({
      permissions: ["site admin"],
      groups: ["staff"],
    });
    expect(user({ permissions: ["a", 7, { a: 1 }, null], levels: 3 })).toMatchObject({
      permissions: ["a"],
      levels: [3],
    });
    expect(user({ permissions: { admin: true } })!.permissions).toEqual([]);
    expect(user({})).toMatchObject({ permissions: [], scopes: [], groups: null, vip: null });

    for (const [sent, read] of [
      [false, false],
      ["false", false],
      ["true", true],
      ["yes", null],
      [1, null],
    ] as const) {
      expect(user({ vip: sent })!.vip, `vip: ${JSON.stringify(sent)}`).toBe(read);
    }
    expect(user({ emailVerified: "false" })!.emailVerified).toBe(false);
    expect(user({ emailVerified: "no" }), "a required bool that is none").toBeNull();
  });

  it("a scalar claim reaches a gate in its declared type, or not at all", async () => {
    const files = await generateSystemFiles(
      OIDC.replace(
        "user { id: string role: string email: string permissions: string[] }",
        "user { id: string role: string email: string permissions: string[] level: int? big: long? ratio: decimal? budget: money? since: datetime? born: date? dept: string? lvls: long[] }",
      ),
    );
    const toUser = emittedToUser(findFile(files, /auth\/oidc\.ts$/));
    const base = { sub: "u1", realm_access: { roles: "agent" }, email: "a@b.c" };
    const read = (field: string, sent: unknown) => {
      const value = (toUser({ ...base, [field]: sent }) as Record<string, unknown>)[field];
      return value instanceof Date
        ? value.toISOString()
        : value instanceof Decimal
          ? `Decimal ${value.toString()}`
          : value;
    };
    const cases: Record<string, readonly (readonly [unknown, unknown])[]> = {
      level: [
        [1, 1],
        ["1", 1], // `level + 1 > 10` on the text would be "11" > 10
        ["-7", -7],
        ["abc", null],
        ["", null],
        [1.5, null],
        [2 ** 31, null],
        [true, null],
        [[1], null],
      ],
      big: [
        ["9007199254740991", 9007199254740991],
        ["9007199254740993", null], // a number cannot hold it
      ],
      ratio: [
        [1.5, 1.5],
        ["1.5", 1.5],
        ["1,5", null],
      ],
      budget: [
        [3, "Decimal 3"],
        ["12345678901234567890.12", "Decimal 12345678901234567890.12"],
        ["lots", null],
      ],
      since: [
        [4102444800, "2100-01-01T00:00:00.000Z"], // epoch seconds
        ["2100-01-01T00:00:00Z", "2100-01-01T00:00:00.000Z"],
        ["2100-01-01T02:00:00+02:00", "2100-01-01T00:00:00.000Z"],
        ["2100-01-01T00:00:00", "2100-01-01T00:00:00.000Z"],
        ["2100-01-01", "2100-01-01T00:00:00.000Z"],
        ["2100-02-30T00:00:00Z", null],
        ["tomorrow", null],
        [1e300, null],
      ],
      born: [
        ["2000-02-29", "2000-02-29"],
        ["2001-02-29", null],
        [20000229, null],
      ],
      dept: [
        ["hr", "hr"],
        [["hr"], null], // a list differs from every string
        [7, null],
      ],
      lvls: [
        [
          [4, "10", "x"],
          [4, 10],
        ],
        ["10", [10]],
      ],
    };
    for (const [field, rows] of Object.entries(cases)) {
      for (const [sent, value] of rows) {
        expect(read(field, sent), `${field}: ${JSON.stringify(sent)}`).toEqual(value);
      }
    }
    expect(toUser({ ...base, email: ["a@b.c"] }), "a required string sent as a list").toBeNull();
  });

  it("a verified token missing a REQUIRED scalar claim is rejected; a missing required array is not", async () => {
    const files = await generateSystemFiles(OPTIONAL_CLAIMS);
    const toUser = emittedToUser(findFile(files, /auth\/oidc\.ts$/));
    const base: Record<string, unknown> = {
      sub: "u1",
      realm_access: { roles: "agent" },
      email: "a@b.c",
    };
    // `permissions` is absent from `base`: an IdP omits an empty list, and the
    // middleware reads it as `[]` — not a reason to 401.
    expect(toUser(base)).not.toBeNull();
    for (const drop of ["sub", "email"]) {
      const { [drop]: _gone, ...rest } = base;
      expect(toUser(rest), `without ${drop}`).toBeNull();
    }
    expect(toUser({ ...base, realm_access: {} }), "without realm_access.roles").toBeNull();
    expect(toUser({ ...base, email: null }), "email: null").toBeNull();
  });

  it("makes a LITERAL issuer/audience env-overridable (bundled-Keycloak repoint)", async () => {
    // The generated compose repoints OIDC_ISSUER at the bundled dev
    // Keycloak — a baked literal would 401 every bundled-IdP token
    // (caught live by the parity 403 test).
    const literal = OIDC.replace(
      'issuer: env("OIDC_ISSUER")',
      'issuer: "https://idp.example.com"\n      audience: "my-api"',
    );
    const files = await generateSystemFiles(literal);
    const oidc = findFile(files, /auth\/oidc\.ts$/);
    expect(oidc).toContain('const ISSUER = process.env.OIDC_ISSUER ?? "https://idp.example.com";');
    expect(oidc).toContain('const AUDIENCE = process.env.OIDC_AUDIENCE ?? "my-api";');
  });

  // CR1-b / P0-4.  node used to emit `{ issuer: ISSUER }` with NO audience term
  // and NO env path whenever the `.ddd` declared no `audience:` — python, java
  // and dotnet all read OIDC_AUDIENCE regardless, so one model deployed with
  // enforceable audience isolation on those and an unenforceable one here, with
  // no error and no log line.  The const is now always emitted; an empty value
  // (unset, or an explicit OIDC_AUDIENCE="") is still the no-check default.
  it("reads OIDC_AUDIENCE even when the .ddd declares no audience:", async () => {
    const files = await generateSystemFiles(OIDC);
    const oidc = findFile(files, /auth\/oidc\.ts$/);
    expect(oidc).toContain('const AUDIENCE = process.env.OIDC_AUDIENCE ?? "";');
    expect(oidc).toContain(
      "const VERIFY_OPTIONS = AUDIENCE ? { issuer: ISSUER, audience: AUDIENCE } : " +
        "{ issuer: ISSUER };",
    );
    // …and the verifier must actually USE it — a const nothing reads is the
    // same silent non-enforcement in a new costume.
    expect(oidc).toContain("await jwtVerify(token, await getJwks(), VERIFY_OPTIONS)");
    expect(oidc).not.toContain("jwtVerify(token, await getJwks(), { issuer: ISSUER })");
  });

  it("never caches a failed JWKS discovery (IdP-not-up-yet must not brick auth)", async () => {
    const files = await generateSystemFiles(OIDC);
    const oidc = findFile(files, /auth\/oidc\.ts$/);
    // A rejected discovery promise clears the cache so the next request
    // retries — a request racing the dev Keycloak's boot would otherwise
    // pin every later verify to 401 until restart.
    expect(oidc).toContain("jwksPromise.catch(() => {");
    expect(oidc).toContain("jwksPromise = null;");
  });

  it("emits the /auth/login|callback|logout handshake", async () => {
    const files = await generateSystemFiles(OIDC);
    const hs = findFile(files, /auth\/handshake\.ts$/);
    expect(hs).toContain('app.get("/login"');
    expect(hs).toContain('app.get("/callback"');
    expect(hs).toContain('app.get("/logout"');
    expect(hs).toContain('const CLIENT_ID = process.env.OIDC_CLIENT_ID ?? "";');
    expect(hs).toContain('grant_type: "authorization_code"');
    expect(hs).toContain("export function authRoutes()");
  });

  it("drives the login with PKCE (S256 challenge, verifier cookie, code_verifier on exchange)", async () => {
    const files = await generateSystemFiles(OIDC);
    const hs = findFile(files, /auth\/handshake\.ts$/);
    // Login mints a verifier + sends only the SHA-256 challenge.
    expect(hs).toContain('createHash("sha256")');
    expect(hs).toContain('url.searchParams.set("code_challenge_method", "S256")');
    expect(hs).toContain("setCookie(c, `oidc_verifier.${state}`");
    // The callback proves possession with the stored verifier.
    expect(hs).toContain("code_verifier: verifier");
  });

  it("rotates refresh tokens: offline_access scope, /refresh endpoint, both cookies stored", async () => {
    const files = await generateSystemFiles(OIDC);
    const hs = findFile(files, /auth\/handshake\.ts$/);
    // Ask the IdP for a refresh token, then expose the rotation endpoint.
    expect(hs).toContain("offline_access");
    expect(hs).toContain('app.post("/refresh"');
    expect(hs).toContain('grant_type: "refresh_token"');
    // Rotation overwrites the refresh cookie (single-use), and logout clears it.
    expect(hs).toContain('setCookie(c, "refresh"');
    expect(hs).toContain('deleteCookie(c, "refresh"');
    // /refresh must be reachable without a valid access token.
    const mw = findFile(files, /auth\/middleware\.ts$/);
    expect(mw).toContain('"POST /api/auth/refresh"');
  });

  it("adds the jose dependency", async () => {
    const files = await generateSystemFiles(OIDC);
    const pkg = JSON.parse(findFile(files, /package\.json$/)) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.jose).toBeDefined();
  });

  it("registers the OIDC verifier at boot instead of the dev stub", async () => {
    const files = await generateSystemFiles(OIDC);
    const boot = bootModule(files);
    expect(boot).toContain('import { registerOidcVerifier } from "../platform/auth/oidc";');
    expect(boot).toContain("registerOidcVerifier();");
    // The dev stub is the `verifier: "dev-stub"` branch only — and the
    // deployed server boots with no options, so it takes the OIDC branch.
    expect(boot).toMatch(
      /if \(opts\.verifier === "dev-stub"\) \{\n\s+registerDevStubVerifier\(true\);\n\s+baseLogger\.warn\(\{ event: "auth_dev_stub_registered" \}\);\n\s+\} else \{\n\s+registerOidcVerifier\(\);/,
    );
    expect(entryIndex(files)).toContain("await underBootLock(() => bootApp(db));");
  });

  // The playground preview boots in a browser worker, where no IdP is
  // reachable, so it asks `bootApp` for the dev stub instead — which therefore
  // has to exist under OIDC too.  What keeps that preview-only: only boot.ts
  // imports it, behind the `verifier: "dev-stub"` option the server never sets.
  it("emits the dev stub for the preview, imported by boot.ts alone", async () => {
    const files = await generateSystemFiles(OIDC);
    const devStub = findFile(files, /auth\/dev-stub\.ts$/);
    expect(devStub).toContain("export function registerDevStubVerifier(enabled: boolean)");
    expect(devStub).toContain("PREVIEW-ONLY");
    const importers = [...files]
      .filter(([p]) => p.endsWith(".ts") && !p.endsWith("auth/dev-stub.ts"))
      .filter(([, src]) => /from "[./]+(platform\/)?(auth\/)?dev-stub"/.test(src))
      .map(([p]) => p);
    expect(importers).toEqual(["api/host/boot.ts"]);
  });

  it("mounts the handshake routes and lets the redirect endpoints through the middleware", async () => {
    const files = await generateSystemFiles(OIDC);
    const httpIndex = findFile(files, /host\/app\.ts$/);
    expect(httpIndex).toContain('import { authRoutes } from "../platform/auth/handshake";');
    expect(httpIndex).toContain('app.route("/api/auth", authRoutes());');
    const mw = findFile(files, /auth\/middleware\.ts$/);
    // Only the redirect endpoints bypass auth; /api/auth/me stays protected.
    expect(mw).toContain('"GET /api/auth/login"');
    expect(mw).not.toContain('"GET /api/auth/me"');
  });

  it("without an auth{} block keeps the dev stub and emits /auth/me but no OIDC", async () => {
    const files = await generateSystemFiles(STUB_ONLY);
    // No OIDC verifier, no redirect handshake — but /auth/me still exists so
    // a frontend guard can probe the (dev-stub) session.
    expect(hasFile(files, /auth\/oidc\.ts$/)).toBe(false);
    const handshake = findFile(files, /auth\/handshake\.ts$/);
    expect(handshake).toContain('app.get("/me"');
    expect(handshake).not.toContain('app.get("/login"');
    const boot = bootModule(files);
    expect(boot).toContain("auth_dev_stub_registered");
    // The stub itself lives in `auth/dev-stub.ts` — its own module, so a
    // harness that boots `createApp` instead of `bootApp` registers THE
    // generated identity rather than hand-writing a copy of it.
    // A development login: on only under the playground's `verifier:
    // "dev-stub"` or DEV_AUTH=1, and refusing every request otherwise.
    expect(boot).toContain(
      'const devAuth = opts.verifier === "dev-stub" || process.env.DEV_AUTH === "1";',
    );
    expect(boot).toContain("registerDevStubVerifier(devAuth);");
    expect(boot).toContain('baseLogger.error({ event: "auth_dev_stub_disabled"');
    expect(findFile(files, /auth\/dev-stub\.ts$/)).toContain("if (!enabled) return null;");
    const devStub = findFile(files, /auth\/dev-stub\.ts$/);
    // The dev stub honours an injected x-dev-claims header (the
    // playground identity-injection seam) — dev-only, merged over the
    // built-in identity.
    expect(devStub).toContain('req.headers.get("x-dev-claims")');
    expect(devStub).toContain('Buffer.from(injected, "base64")');
    const pkg = JSON.parse(findFile(files, /package\.json$/)) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.jose).toBeUndefined();
  });
});
