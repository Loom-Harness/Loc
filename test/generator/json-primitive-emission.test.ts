// Alignment test for the `json` primitive type (opaque JSON blob).
// Uses `examples/json-primitive.ddd` and asserts each backend emits the
// documented per-platform leaf mapping: domain/DTO type, Zod schema,
// Drizzle column, OpenAPI shape, and that the IR carries the primitive.
//
// One fixture, the cross-backend contract in a single file — mirrors
// `money-emission.test.ts`.  See
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/document-and-json-hierarchies.md (Option 1,
// D-DOCUMENT-AXIS).

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../src/generator/_imports/symbol.js";
import { renderCsType } from "../../src/generator/dotnet/render-expr.js";
import { mapTypeToEcto } from "../../src/generator/elixir/vanilla/schema-emit.js";
import { renderModuleType } from "../../src/generator/typescript/render-module-expr.js";
import type { EnrichedBoundedContextIR } from "../../src/ir/types/loom-ir.js";
import { withColumnNaming } from "../../src/ir/util/column-name.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/index.js";

async function webhooksCtx(): Promise<EnrichedBoundedContextIR> {
  const src = fs.readFileSync(
    path.resolve(__dirname, "..", "..", "examples/json-primitive.ddd"),
    "utf8",
  );
  const loom = await buildLoomModel(src);
  const ctx = enrichedContexts(loom).find((c) => c.name === "Webhooks");
  expect(ctx, "Webhooks context").toBeDefined();
  return ctx!;
}

describe("json emission — type mappings per backend", () => {
  it("TS renderModuleType('json') → 'unknown'", () => {
    expect(renderModuleType({ kind: "primitive", name: "json" })).toBe("unknown");
  });

  it(".NET renderCsType('json') → 'System.Text.Json.JsonElement'", () => {
    expect(renderCsType({ kind: "primitive", name: "json" })).toBe("System.Text.Json.JsonElement");
  });

  it("Phoenix mapTypeToEcto('json') → ':map'", () => {
    expect(mapTypeToEcto({ kind: "primitive", name: "json" }, new Map())).toBe(":map");
  });
});

describe("json emission — IR + wire shape", () => {
  it("a `json` field lowers to a primitive `json` TypeIR", async () => {
    const ctx = await webhooksCtx();
    const agg = ctx.aggregates.find((a) => a.name === "Delivery")!;
    const payload = agg.fields.find((f) => f.name === "payload")!;
    expect(payload.type).toEqual({ kind: "primitive", name: "json" });
  });
});

describe("json emission — Hono Zod schema", () => {
  it("zodFor(json) → the shared schema of any value, bounded in depth", async () => {
    const { zodFor } = await import("../../src/platform/hono/shared/routes-builder.js");
    expect(spellMarkers(zodFor({ kind: "primitive", name: "json" }))).toBe("JsonValue");
  });
});

describe("json emission — Drizzle schema column", () => {
  it("emits a `jsonb` column for json fields via renderSchema", async () => {
    const { renderSchema } = await import("../../src/generator/typescript/emit.js");
    const { systemTablesOf } = await import("../../src/ir/plan/system-tables.js");
    const ctx = await webhooksCtx();
    const out = spellMarkers(
      withColumnNaming("reference-id", () =>
        renderSchema(ctx, {
          systemTables: systemTablesOf({ name: "api", platform: "node" }),
          ownEnum: () => true,
          enumModule: (name) => name,
        }),
      ),
    );
    expect(out).toContain('payload: jsonb("payload")');
    expect(out).toContain('headers: jsonb("headers")');
  });
});
