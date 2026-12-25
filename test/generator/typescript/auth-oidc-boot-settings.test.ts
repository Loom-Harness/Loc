// The node boot check of the sign-in settings, EXECUTED: every setting with no
// usable fallback is named, then the process exits.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Helpdesk {
  user { id: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("IDP") clientId: env("IDP_CLIENT") audience: "app" }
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
const GOOD = {
  NODE_ENV: "production",
  IDP: "http://idp.test",
  IDP_CLIENT: "app",
  OIDC_REDIRECT_URI: "https://app.test/api/auth/callback",
};

describe("node sign-in settings at boot", () => {
  const dir = mkdtempSync(join(process.cwd(), "node_modules", ".loom-boot-settings-"));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("names each missing setting and exits, and starts with all of them", async () => {
    const files = await generateSystemFiles(SRC);
    mkdirSync(join(dir, "auth"));
    mkdirSync(join(dir, "obs"));
    writeFileSync(join(dir, "package.json"), '{ "type": "commonjs" }');
    writeFileSync(join(dir, "obs", "als.js"), "");
    writeFileSync(
      join(dir, "obs", "log.js"),
      "exports.lines = []; exports.baseLogger = { error: (l) => exports.lines.push(l) };",
    );
    // How a refusal is written is not under test here.
    writeFileSync(join(dir, "wire.js"), "");
    for (const [path, source] of files) {
      if (!/^api\/platform\/auth\/(oidc|provider|session-cookie|verifier)\.ts$/.test(path))
        continue;
      writeFileSync(
        join(dir, "auth", basename(path).replace(/\.ts$/, ".js")),
        ts.transpileModule(source, {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      );
    }
    const load = createRequire(join(dir, "index.js"));
    const { registerOidcVerifier } = load("./auth/oidc.js");
    const { lines } = load("./obs/log.js") as { lines: { setting: string; vars: string }[] };
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    const missingWith = (env: Record<string, string | undefined>): string[] => {
      vi.unstubAllEnvs();
      for (const [k, v] of Object.entries({ ...GOOD, ...env })) vi.stubEnv(k, v);
      lines.length = 0;
      exit.mockClear();
      registerOidcVerifier();
      expect(exit).toHaveBeenCalledTimes(lines.length > 0 ? 1 : 0);
      return lines.map((l) => `${l.setting}: ${l.vars}`);
    };
    const redirect = "redirectUri: OIDC_REDIRECT_URI";
    expect(missingWith({})).toEqual([]);
    expect(missingWith({ IDP_CLIENT: "" })).toEqual(["clientId: OIDC_CLIENT_ID, IDP_CLIENT"]);
    expect(missingWith({ IDP_CLIENT: "", OIDC_CLIENT_ID: "app" })).toEqual([]);
    expect(missingWith({ OIDC_REDIRECT_URI: undefined })).toEqual([redirect]);
    expect(missingWith({ OIDC_REDIRECT_URI: "" })).toEqual([redirect]);
    // On a developer's machine the localhost fallback is right.
    expect(missingWith({ OIDC_REDIRECT_URI: undefined, NODE_ENV: undefined })).toEqual([]);
    expect(missingWith({ OIDC_REDIRECT_URI: "", NODE_ENV: undefined })).toEqual([redirect]);
    expect(missingWith({ IDP: "", IDP_CLIENT: "", OIDC_REDIRECT_URI: "" })).toHaveLength(3);
  });
});
