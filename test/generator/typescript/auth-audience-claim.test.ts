// The node verifier and sign-in of a provider that names a token's audience in
// another claim than `aud`, EXECUTED against tokens of the shape AWS documents
// for a Cognito user pool
// (docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const ISSUER = "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_example";
const CLIENT = "xxxxxxxxxxxxexample";
const model = (auth: string) => `
system Helpdesk {
  user { id: string }
  auth { enforcement: opt ${auth} }
  subdomain S {
    context C has handlers { aggregate Ticket is optimisticallyConcurrent { subject: string } }
  }
  api SApi has routes(of: S)
  storage db { type: postgres }
  resource cState { for: C, kind: state, use: db }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 auth: required }
}
`;
const COGNITO = model(`provider: cognito oidc { issuer: "${ISSUER}" audience: "${CLIENT}" }`);

/** The documented access token's claims, less those that name no audience. */
const ACCESS: JWTPayload = {
  sub: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  "cognito:groups": ["testgroup"],
  iss: ISSUER,
  version: 2,
  client_id: CLIENT,
  token_use: "access",
  scope: "openid profile email",
  username: "my-test-user",
};

describe("an audience in another claim than `aud`", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** What the emitted verifier of `source` answers for a token of `claims`. */
  async function verifierOf(source: string) {
    // Inside the repository, so the emitted `import "jose"` resolves.
    const dir = mkdtempSync(join(process.cwd(), "node_modules", ".loom-verifier-"));
    dirs.push(dir);
    const files = await generateSystemFiles(source);
    mkdirSync(join(dir, "auth"));
    mkdirSync(join(dir, "obs"));
    writeFileSync(join(dir, "package.json"), '{ "type": "commonjs" }');
    const quiet = "() => ({ debug() {}, warn() {}, error() {} })";
    writeFileSync(join(dir, "obs", "als.js"), `exports.requestLog = ${quiet};`);
    writeFileSync(join(dir, "obs", "log.js"), "exports.baseLogger = { error() {} };");
    writeFileSync(join(dir, "wire.js"), "");
    for (const [path, text] of files) {
      if (!/^api\/platform\/auth\/(oidc|provider|session-cookie|verifier)\.ts$/.test(path))
        continue;
      writeFileSync(
        join(dir, "auth", basename(path).replace(/\.ts$/, ".js")),
        ts.transpileModule(text, {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      );
    }
    const { oidcVerifier } = createRequire(join(dir, "index.js"))("./auth/oidc.js");
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    vi.stubGlobal("fetch", async (url: string | URL) =>
      Response.json(
        String(url).endsWith("/jwks.json")
          ? { keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }
          : { jwks_uri: `${ISSUER}/.well-known/jwks.json` },
      ),
    );
    return async (claims: JWTPayload) => {
      const token = await new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setExpirationTime("5m")
        .sign(privateKey);
      const headers = { authorization: `Bearer ${token}` };
      return oidcVerifier(new Request("http://api.test/", { headers }));
    };
  }

  it("signs in the documented Cognito access token, and no other", async () => {
    const verify = await verifierOf(COGNITO);
    const { client_id: _client, token_use: _use, ...bare } = ACCESS;
    expect(await verify(ACCESS)).toEqual({ id: ACCESS.sub });
    // A token bound to a resource carries an `aud` too.
    expect(await verify({ ...ACCESS, aud: "https://api.example.com" })).toEqual({ id: ACCESS.sub });
    // For another app client of the same pool.
    expect(await verify({ ...ACCESS, client_id: "another" })).toBeNull();
    // The documented ID token: the client is in `aud`, and `token_use` is `id`.
    expect(await verify({ ...bare, aud: CLIENT, token_use: "id" })).toBeNull();
    expect(await verify({ ...ACCESS, token_use: "id" })).toBeNull();
    expect(await verify({ ...bare, client_id: CLIENT })).toBeNull();
    // `aud` does not stand in for the claim.
    expect(await verify({ ...bare, aud: CLIENT, token_use: "access" })).toBeNull();
    expect(await verify({ ...ACCESS, iss: "https://other.example" })).toBeNull();
  });

  it("reads the claim the model names, one value or a list, and asks for no `token_use`", async () => {
    const verify = await verifierOf(
      model(`provider: custom oidc { issuer: "${ISSUER}" audience: "api" audienceClaim: "cid" }`),
    );
    const claims = { sub: "u1", iss: ISSUER };
    expect(await verify({ ...claims, cid: "api" })).toEqual({ id: "u1" });
    expect(await verify({ ...claims, cid: ["web", "api"] })).toEqual({ id: "u1" });
    expect(await verify({ ...claims, cid: "web" })).toBeNull();
    expect(await verify({ ...claims, aud: "api" })).toBeNull();
    expect(await verify(claims)).toBeNull();
  });

  // Spelling with no effect a local provider shows: Cognito refuses an unknown
  // scope, and its sign-out reads `logout_uri`.
  it("asks Cognito for no `offline_access`, and names its sign-out parameter", async () => {
    const handshake = async (source: string) =>
      (await generateSystemFiles(source)).get("api/platform/auth/handshake.ts")!;
    const cognito = await handshake(COGNITO);
    expect(cognito).not.toContain("offline_access");
    expect(cognito).toContain('url.searchParams.set("logout_uri", back)');
    const standard = await handshake(COGNITO.replace("cognito oidc", "keycloak oidc"));
    expect(standard).toContain("offline_access");
    expect(standard).not.toContain("logout_uri");
  });
});
