import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { startIssuer } from "../../src/cli/conform/issuer.js";
import { mintSuiteTokens } from "../../src/cli/conform/suite.js";
import { backendProbeSets } from "../../src/conformance/model.js";
import { e2ePrincipalKey, e2ePrincipals } from "../../src/ir/plan/test-principal.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { theSystem } from "../_helpers/system-view.js";

// `ddd conform --suite`: one token per `as { … }` principal the model's
// backend `test e2e` blocks declare (ruling 906), found by the suite through
// the claims' JSON.

const SRC = `
system H {
  user { id: guid  role: string  roles: string[]  tenantId: Org id }
  auth { enforcement: opt  oidc { issuer: "https://idp.example.com/realms/x"  clientId: "web" } }
  subdomain S {
    tenancy using Org
    context Desk has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      aggregate Ticket is tenantOwned, optimisticallyConcurrent has crud { title: string }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: node  contexts: [Desk]  dataSources: [st]  serves: A  port: 4000  auth: required tenant: user.tenantId }

  test e2e "a clerk" against d as { role: "clerk" } {
    let t = A.createTicket(title: "a")
    as { role: "agent", roles: ["x", "y"] }
    let r = A.getTicketById(id: t.id)
  }
  test e2e "a clerk again" against d as { role: "clerk" } {
    let t = A.createTicket(title: "b")
  }
}`;

const payload = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8"));

describe("conform --suite: principals", () => {
  it("collects each distinct principal once, by its claims", async () => {
    const loom = await buildLoomModel(withPlurals(SRC));
    const keys = [...e2ePrincipals(theSystem(loom)).keys()];
    expect(keys).toEqual([`{"role":"clerk"}`, `{"role":"agent","roles":["x","y"]}`]);
  });

  it("leaves a member's role off the token: the suite seats the member instead", async () => {
    const source = await readFile(
      new URL("../fixtures/corpus/test-members.ddd", import.meta.url),
      "utf8",
    );
    const loom = await buildLoomModel(source.replaceAll("__PLATFORM__", "node"));
    const keys = [...e2ePrincipals(theSystem(loom)).keys()];
    expect(keys).toContain(`{"id":"cleo","tenantId":"00000000-0000-4000-8000-0000000000a1"}`);
    expect(keys.filter((k) => k.includes("role"))).toEqual([]);
  });

  it("mints a token carrying the declared claims over the default identity", async () => {
    const loom = await buildLoomModel(withPlurals(SRC));
    const sys = theSystem(loom);
    const { set } = backendProbeSets(sys)[0]!;
    const issuer = await startIssuer({ clientId: "c", token: { audienceClaim: "aud" } });
    try {
      const m = await mintSuiteTokens(sys, set, issuer);
      const clerk = payload(m.byKey[`{"role":"clerk"}`]!);
      expect(clerk.role).toBe("clerk");
      expect(clerk.roles).toEqual(["roles"]);
      const agent = payload(m.byKey[`{"role":"agent","roles":["x","y"]}`]!);
      expect(agent.role).toBe("agent");
      expect(agent.roles).toEqual(["x", "y"]);
      expect(m.principals.map((p) => p.declared)).toEqual([
        null,
        { role: "clerk" },
        { role: "agent", roles: ["x", "y"] },
      ]);
      expect(payload(m.bearer).role).toBe("role");
    } finally {
      await issuer.stop();
    }
  });

  it("the generated suite computes the key the minter files tokens under", async () => {
    const loom = await buildLoomModel(withPlurals(SRC));
    const files = await generateSystemFiles(withPlurals(SRC));
    const f = [...files.entries()].find(([p]) => p.endsWith(".e2e.test.ts"))![1];
    const fn = /function principalToken[\s\S]*?\n}\n/
      .exec(f)![0]
      .replace("(p: Record<string, unknown>): string", "(p)")
      .replace("as Record<string, string>", "")
      .replace(/\) as /, ") ;//");
    // The suite also signs principals in at the bundled dev IdP; nothing is
    // minted and no realm user is listed here.
    const run = new Function(
      "process",
      `const principalTokens = {}; const DEV_IDP_USERS = []; ${fn}; return principalToken;`,
    ) as (p: unknown) => (claims: Record<string, unknown>) => string;
    for (const [key, p] of e2ePrincipals(theSystem(loom))) {
      const claims = Object.fromEntries(p.claims.map((c) => [c.name, c.value]));
      const tokenFor = run({ env: { E2E_PRINCIPAL_TOKENS: JSON.stringify({ [key]: "T" }) } });
      expect(tokenFor(claims)).toBe("T");
      expect(e2ePrincipalKey(p)).toBe(key);
    }
    const none = run({ env: {} });
    expect(() => none({ role: "clerk" })).toThrow(/no token for the principal/);
  });
});

describe("conform --suite: running the suite", () => {
  it("runs the suite with the minted tokens and folds pass and fail into the report", async () => {
    const { mkdtempSync, rmSync, symlinkSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { createServer } = await import("node:http");
    const { join } = await import("node:path");
    const { runSuite } = await import("../../src/cli/conform/suite.js");
    const { withSuite, renderGateReport } = await import("../../src/conformance/gate.js");
    const loom = await buildLoomModel(withPlurals(SRC));
    const sys = theSystem(loom);
    const { set } = backendProbeSets(sys)[0]!;
    // The server answers with the role claim of the bearer token it was sent.
    const server = createServer((req, res) => {
      const jwt = (req.headers.authorization ?? "").replace("Bearer ", "");
      res.end(jwt ? String(payload(jwt).role) : "none");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    // Outside the repo, so its own vitest config does not apply to the suite.
    const root = mkdtempSync(join(tmpdir(), "conform-suite-"));
    symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"));
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    writeFileSync(
      join(root, "s.test.ts"),
      `import { expect, it } from "vitest";
const tokens = JSON.parse(process.env.E2E_PRINCIPAL_TOKENS ?? "{}");
const ask = async (jwt?: string) =>
  (await fetch(process.env.E2E_D_BASE!, { headers: jwt ? { authorization: "Bearer " + jwt } : {} })).text();
it("clerk against d", async () => expect(await ask(tokens['{"role":"clerk"}'])).toBe("clerk"));
it("env principal against d", async () => expect(await ask(process.env.E2E_BEARER_TOKEN)).toBe("role"));
it("wrong against d", async () => expect(await ask(tokens['{"role":"clerk"}'])).toBe("agent"));
// Another deployable's block: this server can't answer it, so it doesn't run.
it("clerk against other", async () => expect(await ask()).toBe("other"));
`,
    );
    const issuer = await startIssuer({ clientId: "c", token: { audienceClaim: "aud" } });
    try {
      const suite = await runSuite({
        dir: root,
        sys,
        deployable: sys.deployables[0]!,
        set,
        baseUrl: `http://127.0.0.1:${port}`,
        issuer,
      });
      expect(suite.error).toBeUndefined();
      expect(suite.tests.map((t) => `${t.name}:${t.verdict}`).sort()).toEqual([
        "clerk against d:pass",
        "env principal against d:pass",
        "wrong against d:fail",
      ]);
      const folded = withSuite(
        {
          deployable: "d",
          verdict: "pass",
          tiers: {
            model: { passed: 0, failed: 0, binding: true },
            oracle: { passed: 0, failed: 0, binding: true },
            contract: { passed: 0, failed: 0, binding: true },
            convention: { passed: 0, failed: 0, binding: false },
          },
          results: [],
          expected: [],
          stale: [],
          wire: [],
          conventions: [],
          notProbed: [],
          unprobed: [],
        },
        suite,
      );
      expect(folded.verdict).toBe("fail");
      const text = renderGateReport(folded);
      expect(text).toContain("FAIL suite wrong against d");
      expect(text).toContain(`minted {"role":"clerk"}`);
    } finally {
      await issuer.stop();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
