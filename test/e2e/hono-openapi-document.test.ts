// The OpenAPI document a generated `platform: node` backend serves, extracted
// in-process (opt-in: `LOOM_HONO_OPENAPI=1`, `npm run test:hono-openapi`).
// It installs the generated project, so it is not part of `npm test`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mockSystem } from "../_helpers/mock-system.js";
import { platformSource } from "../fixtures/corpus/backends.js";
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

  it("publishes an optional File as `anyOf: [FileRef, null]` and leaves a required one non-null", async () => {
    const { doc } = await extractHonoOpenApi(
      OIDC_SYSTEM.replace(
        "subject: string",
        "subject: string\n        attachment: File?\n        cover: File",
      )
        .replace(
          "storage loomDb { type: postgres }",
          "storage loomDb { type: postgres }\n  storage disk { type: localDisk }\n  resource files { for: C, kind: objectStore, use: disk }",
        )
        .replace("dataSources: [cState]", "dataSources: [cState, files]"),
    );
    expect(Object.keys(doc), JSON.stringify(doc).slice(0, 400)).toContain("components");
    const schemas = doc.components.schemas as Record<
      string,
      { type?: unknown; properties: Record<string, { anyOf?: unknown[]; $ref?: string }> }
    >;
    const props = schemas.TicketResponse.properties;
    expect(props.attachment.anyOf).toContainEqual({ type: "null" });
    expect(props.cover.$ref).toBe("#/components/schemas/FileRef");
    expect(schemas.FileRef.type).toBe("object");
  }, 600_000);

  it("serves a hand-written route's declared status, answer schema and optional defaults", async () => {
    const { doc } = await extractHonoOpenApi(
      readFileSync(
        new URL("../fixtures/corpus/route-declared-answers.ddd", import.meta.url),
        "utf8",
      ).replace("__PLATFORM__", platformSource("node")),
    );
    type Op = {
      parameters: { name: string; required?: boolean }[];
      responses: Record<string, { content: Record<string, { schema: unknown }> }>;
    };
    const publish = doc.paths["/api/publish"].post as unknown as Op;
    expect(Object.keys(publish.responses)).toContain("201");
    expect(Object.keys(publish.responses)).not.toContain("200");
    const quote = doc.paths["/api/quote"].get as unknown as Op;
    expect(quote.parameters.filter((p) => p.required).map((p) => p.name)).toEqual([]);
    expect(quote.responses["200"].content["application/json"].schema).toMatchObject({
      type: "object",
      required: ["total", "tones", "prices", "open"],
    });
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
      const code = `import { registerOidcVerifier } from "./platform/auth/oidc.ts";\nregisterOidcVerifier();\nconsole.log("registered");\n`;
      const bare = runScript(dir, code);
      expect(bare.status).not.toBe(0);
      expect(bare.output).toContain("config_missing");
      expect(bare.output).not.toContain("registered");
      const env = {
        OIDC_ISSUER: "https://idp.invalid/realms/x",
        OIDC_CLIENT_ID: "c",
        OIDC_AUDIENCE: "c",
      };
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
    ).replace("__PLATFORM__", platformSource("node"));

    it("documents the x-tenant-context header, and its 403, on every operation the gate guards", async () => {
      const { doc } = await extractHonoOpenApi(ORG_SYSTEM);
      expect(doc.components.parameters).toMatchObject({
        TenantContext: { name: "x-tenant-context", in: "header", required: false },
      });
      const ops = Object.entries(doc.paths).flatMap(([path, item]) =>
        Object.entries(item).map(([m, op]) => ({ id: `${m} ${path}`, op: op as Op })),
      );
      expect(ops.length).toBeGreaterThan(0);
      for (const { id, op } of ops) {
        expect(op.parameters, id).toContainEqual({ $ref: "#/components/parameters/TenantContext" });
        expect(op.responses["403"], id).toBeDefined();
      }
      // The tenancy claim itself is never a parameter.
      expect(JSON.stringify(doc)).not.toMatch(/tenantId/i);
    }, 600_000);

    it("documents no operating-scope header on a system without the switch", async () => {
      const { doc } = await extractHonoOpenApi(OIDC_SYSTEM);
      expect(JSON.stringify(doc)).not.toContain("x-tenant-context");
    }, 600_000);
  });
});
