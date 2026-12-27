// The node sign-in handshake, EXECUTED against an IdP that comes up late: a
// failed discovery must not be cached, or every sign-in fails until the process
// restarts.  A successful one is cached.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { Hono } from "hono";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Helpdesk {
  user { id: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: "http://idp.test/realms/r" clientId: "app" }
  }
  subdomain S {
    context C has handlers { aggregate Ticket is optimisticallyConcurrent { subject: string } }
  }
  api SApi has routes(of: S)
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 auth: required }
}
`;

describe("node OIDC handshake discovery", () => {
  // Inside the repository, so the emitted `import "hono"` resolves.
  const dir = mkdtempSync(join(process.cwd(), "node_modules", ".loom-handshake-"));
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("retries after a failure and caches a success", async () => {
    const files = await generateSystemFiles(SRC);
    // The sign-in modules as emitted, beside the log and the caller that `/me` reads.
    const auth = join(dir, "auth");
    mkdirSync(auth);
    mkdirSync(join(dir, "obs"));
    writeFileSync(join(dir, "package.json"), '{ "type": "commonjs" }');
    writeFileSync(
      join(dir, "obs", "als.js"),
      "exports.requestLog = () => ({ warn() {}, error() {} });",
    );
    writeFileSync(join(auth, "callers.js"), "exports.requestWork = () => ({});");
    for (const [path, source] of files) {
      // The answer door sits one folder up from the auth modules.
      const sibling =
        /^api\/platform\/auth\/(handshake|provider|session-cookie|principal\.wire)\.ts$/.test(path);
      if (!sibling && path !== "api/platform/wire.ts") continue;
      writeFileSync(
        join(sibling ? auth : dir, basename(path).replace(/\.ts$/, ".js")),
        ts.transpileModule(source, {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      );
    }
    const { authRoutes } = createRequire(join(dir, "index.js"))("./auth/handshake.js");
    // Mounted as host/app.ts mounts it, under the app's own error handler.
    const app = new Hono();
    app.route("/", authRoutes());
    app.onError((_e, c) => c.text("down", 500));

    const discovery = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response("starting", { status: 503 }))
      .mockImplementation(async () =>
        Response.json({
          authorization_endpoint: "http://idp.test/authorize",
          token_endpoint: "http://idp.test/token",
        }),
      );
    vi.stubGlobal("fetch", discovery);

    const login = async () => (await app.request("/login")).status;
    expect(await login()).toBe(503);
    expect(await login()).toBe(503);
    expect(await login()).toBe(302);
    expect(await login()).toBe(302);
    expect(discovery).toHaveBeenCalledTimes(3);
  });
});
