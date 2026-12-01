// The OpenAPI document a generated `platform: node` backend serves, extracted
// in-process (opt-in: `LOOM_HONO_OPENAPI=1`, `npm run test:hono-openapi`).
// It installs the generated project, so it is not part of `npm test`.

import { describe, expect, it } from "vitest";
import { mockSystem } from "../_helpers/mock-system.js";
import { extractHonoOpenApi, nullableKeywordPaths } from "./support/hono-openapi-extract.js";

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
});
