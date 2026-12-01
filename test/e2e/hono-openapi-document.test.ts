// The OpenAPI document a generated `platform: node` backend serves, extracted
// in-process (opt-in: `LOOM_HONO_OPENAPI=1`, `npm run test:hono-openapi`).
// It installs the generated project, so it is not part of `npm test`.

import { describe, expect, it } from "vitest";
import { mockSystem } from "../_helpers/mock-system.js";
import {
  extractHonoOpenApi,
  nullableKeywordPaths,
  OIDC_SYSTEM,
  readServedDocument,
  runScript,
  withHonoProject,
} from "./support/hono-openapi-extract.js";

const ENABLED = process.env.LOOM_HONO_OPENAPI === "1";

describe.skipIf(!ENABLED)("node: the served OpenAPI document", () => {
  it("is valid 3.1: a nullable property is a type union, not `nullable: true`", async () => {
    const { doc } = await extractHonoOpenApi(mockSystem("node"));
    expect(doc.openapi).toBe("3.1.0");
    expect(nullableKeywordPaths(doc)).toEqual([]);
    const problem = doc.components.schemas as Record<
      string,
      { properties: Record<string, { type: unknown }> }
    >;
    expect(problem.ProblemDetails?.properties.title.type).toEqual(["string", "null"]);
  }, 600_000);

  it("is constructible with no verifier, no OIDC env, no database", async () => {
    await withHonoProject(OIDC_SYSTEM, (dir) => {
      const { doc } = readServedDocument(dir);
      expect(doc.openapi).toBe("3.1.0");
      expect(Object.keys(doc.paths).length).toBeGreaterThan(0);
    });
  }, 600_000);

  it("still refuses to boot without the OIDC env, and with it registers", async () => {
    await withHonoProject(OIDC_SYSTEM, (dir) => {
      // Importing the module exits nothing; registering the verifier is the boot step.
      const code = `import { registerOidcVerifier } from "./auth/oidc.ts";\nregisterOidcVerifier();\nconsole.log("registered");\n`;
      const bare = runScript(dir, code);
      expect(bare.status).not.toBe(0);
      expect(bare.output).toContain("config_missing");
      expect(bare.output).not.toContain("registered");
      const env = { OIDC_ISSUER: "https://idp.invalid/realms/x", OIDC_CLIENT_ID: "c" };
      const set = runScript(dir, code, env);
      expect(set.status).toBe(0);
      expect(set.output).toContain("registered");
    });
  }, 600_000);
});
