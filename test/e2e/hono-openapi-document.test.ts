// The OpenAPI document a generated `platform: node` backend serves, extracted
// in-process (opt-in: `LOOM_HONO_OPENAPI=1`, `npm run test:hono-openapi`).
// It installs the generated project, so it is not part of `npm test`.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { mockSystem } from "../_helpers/mock-system.js";
import {
  extractHonoOpenApi,
  nullableKeywordPaths,
  OIDC_SYSTEM,
  type OpenApiDoc,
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

  describe("auth", () => {
    type Op = { security?: unknown; responses: Record<string, unknown> };
    const operations = (doc: OpenApiDoc): { id: string; op: Op }[] =>
      Object.entries(doc.paths).flatMap(([path, item]) =>
        Object.entries(item).map(([method, op]) => ({ id: `${method} ${path}`, op: op as Op })),
      );

    it("declares the bearer + session-cookie schemes and a 401 on every protected operation", async () => {
      const { doc } = await extractHonoOpenApi(OIDC_SYSTEM);
      expect(doc.components.securitySchemes).toEqual({
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        sessionCookie: { type: "apiKey", in: "cookie", name: "session" },
      });
      const ops = operations(doc);
      expect(ops.length).toBeGreaterThan(0);
      for (const { id, op } of ops) {
        expect(op.security, id).toEqual([{ bearerAuth: [] }, { sessionCookie: [] }]);
        expect(op.responses["401"], id).toMatchObject({
          description: "Unauthorized",
          content: {
            "application/problem+json": { schema: { $ref: "#/components/schemas/ProblemDetails" } },
          },
        });
      }
    }, 600_000);

    it("declares a 403 only where a gate can refuse", async () => {
      const { doc } = await extractHonoOpenApi(OIDC_SYSTEM);
      const forbidden = operations(doc)
        .filter(({ op }) => "403" in op.responses)
        .map(({ id }) => id);
      expect(forbidden).toContain("post /api/tickets/{id}/close");
      expect(forbidden).not.toContain("get /api/tickets");
    }, 600_000);

    it("leaves a deployable without `auth: required` unprotected", async () => {
      const { doc } = await extractHonoOpenApi(mockSystem("node"));
      expect(doc.components.securitySchemes).toBeUndefined();
      for (const { id, op } of operations(doc)) {
        expect(op.security, id).toBeUndefined();
        expect(op.responses["401"], id).toBeUndefined();
      }
    }, 600_000);
  });

  describe("tenancy operating scope", () => {
    type Op = { parameters?: unknown[]; responses: Record<string, unknown> };
    const ORG_SYSTEM = readFileSync(
      new URL("../fixtures/corpus/org-context.ddd", import.meta.url),
      "utf8",
    ).replace("__PLATFORM__", "node");

    it("documents the x-org-context header, and its 403, on every operation the gate guards", async () => {
      const { doc } = await extractHonoOpenApi(ORG_SYSTEM);
      expect(doc.components.parameters).toMatchObject({
        OrgContext: { name: "x-org-context", in: "header", required: false },
      });
      const ops = Object.entries(doc.paths).flatMap(([path, item]) =>
        Object.entries(item).map(([m, op]) => ({ id: `${m} ${path}`, op: op as Op })),
      );
      expect(ops.length).toBeGreaterThan(0);
      for (const { id, op } of ops) {
        expect(op.parameters, id).toContainEqual({ $ref: "#/components/parameters/OrgContext" });
        expect(op.responses["403"], id).toBeDefined();
      }
      // The tenancy claim itself is never a parameter.
      expect(JSON.stringify(doc)).not.toMatch(/tenantId/i);
    }, 600_000);

    it("documents no operating-scope header on a system without the switch", async () => {
      const { doc } = await extractHonoOpenApi(OIDC_SYSTEM);
      expect(JSON.stringify(doc)).not.toContain("x-org-context");
    }, 600_000);
  });

  describe("generate system --openapi", () => {
    const cli = new URL("../../bin/cli.js", import.meta.url).pathname;

    function generateWithOpenApi(
      model: string,
      cache: string,
      env: Record<string, string>,
    ): string {
      const out = join(dirname(model), `out-${Math.random().toString(36).slice(2)}`);
      execFileSync("node", [cli, "generate", "system", model, "-o", out, "--openapi"], {
        stdio: "pipe",
        timeout: 600_000,
        env: { ...process.env, LOOM_CACHE_DIR: cache, ...env },
      });
      return readFileSync(join(out, "contracts", "api.openapi.json"), "utf8");
    }

    it("writes the document the backend serves, whatever the developer's env, byte-stable", async () => {
      const dir = mkdtempSync(join(tmpdir(), "loom-openapi-artifact-"));
      try {
        const model = join(dir, "main.ddd");
        writeFileSync(model, OIDC_SYSTEM);
        const cache = join(dir, "cache");
        const first = generateWithOpenApi(model, cache, {});
        const second = generateWithOpenApi(model, cache, {
          OIDC_ISSUER: "https://idp.invalid/realms/x",
          OIDC_CLIENT_ID: "c",
          DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
        });
        expect(second).toBe(first);
        const { doc } = await extractHonoOpenApi(OIDC_SYSTEM);
        expect(JSON.parse(first)).toEqual(doc);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 900_000);
  });
});
