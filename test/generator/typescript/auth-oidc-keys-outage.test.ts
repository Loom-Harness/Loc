// The node token verifier, EXECUTED: signing keys that cannot be read say
// nothing about the caller's token, so the lookup fails as an outage (503); a
// token no key matches is refused (null, a 401).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const ISSUER = "http://idp.test/realms/r";
const SRC = `
system Helpdesk {
  user { id: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: "${ISSUER}" clientId: "app" audience: "app" }
  }
  subdomain S {
    context C has handlers { aggregate Ticket is optimisticallyConcurrent { subject: string } }
  }
  api SApi has routes(of: S)
  storage db { type: postgres }
  resource cState { for: C, kind: state, use: db }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 auth: required }
}
`;

describe("node OIDC verifier with unreadable signing keys", () => {
  // Inside the repository, so the emitted `import "jose"` resolves.
  const dir = mkdtempSync(join(process.cwd(), "node_modules", ".loom-verifier-"));
  // The verifier takes these over what the model declares.
  beforeEach(() => {
    for (const k of ["OIDC_ISSUER", "OIDC_AUDIENCE", "OIDC_CLIENT_ID"]) vi.stubEnv(k, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("tells an outage from a refused token", async () => {
    const files = await generateSystemFiles(SRC);
    const auth = join(dir, "auth");
    mkdirSync(auth);
    mkdirSync(join(dir, "obs"));
    writeFileSync(join(dir, "package.json"), '{ "type": "commonjs" }');
    writeFileSync(
      join(dir, "obs", "als.js"),
      "exports.requestLog = () => ({ debug() {}, warn() {}, error() {} });",
    );
    writeFileSync(join(dir, "obs", "log.js"), "exports.baseLogger = { error() {} };");
    // How a refusal is written is not under test here.
    writeFileSync(join(dir, "wire.js"), "");
    for (const [path, source] of files) {
      if (!/^api\/platform\/auth\/(oidc|provider|session-cookie|verifier)\.ts$/.test(path))
        continue;
      writeFileSync(
        join(auth, basename(path).replace(/\.ts$/, ".js")),
        ts.transpileModule(source, {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      );
    }
    const { oidcVerifier } = createRequire(join(dir, "index.js"))("./auth/oidc.js");

    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const token = (kid: string) =>
      new SignJWT({ sub: "u1" })
        .setProtectedHeader({ alg: "RS256", kid })
        .setIssuer(ISSUER)
        .setAudience("app")
        .setExpirationTime("5m")
        .sign(privateKey);
    const verify = async (kid: string) =>
      oidcVerifier(
        new Request("http://api.test/", {
          headers: { authorization: `Bearer ${await token(kid)}` },
        }),
      );

    const keys = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response("starting", { status: 503 }))
      .mockResolvedValueOnce(new Response("<html>"))
      .mockImplementation(async () =>
        Response.json({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }),
      );
    vi.stubGlobal("fetch", (url: string | URL) =>
      String(url).endsWith("/certs")
        ? keys()
        : Promise.resolve(Response.json({ jwks_uri: `${ISSUER}/certs` })),
    );

    for (const outage of ["no answer", "a 5xx", "not the key set"]) {
      await expect(verify("k1"), outage).rejects.toMatchObject({ name: "ProviderUnavailable" });
    }
    expect(await verify("k1")).toEqual({ id: "u1" });
    expect(await verify("another")).toBeNull();
  });
});
