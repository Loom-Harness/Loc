// The node sign-in handshake, EXECUTED against an IdP that comes up late: a
// failed discovery must not be cached, or every sign-in fails until the process
// restarts.  A successful one is cached.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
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
    const [, source] = [...files.entries()].find(
      ([, body]) => body.includes("export function authRoutes") && body.includes('"/login"'),
    )!;
    writeFileSync(
      join(dir, "handshake.cjs"),
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    );
    const { authRoutes } = createRequire(join(dir, "index.js"))("./handshake.cjs");
    const app = authRoutes();
    app.onError((_e: Error, c: { text(b: string, s: number): Response }) => c.text("down", 500));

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
    expect(await login()).toBe(500);
    expect(await login()).toBe(500);
    expect(await login()).toBe(302);
    expect(await login()).toBe(302);
    expect(discovery).toHaveBeenCalledTimes(3);
  });
});
