// The node request schemas, run rather than read: an empty query value is no
// number, and a required `json` field is published as required.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { JsonValue } from "../../../kit/node/platform/json-value.js";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import type { TypeIR } from "../../../src/ir/types/loom-ir.js";
import { requiredParam, zodFor } from "../../../src/platform/hono/shared/routes-builder.js";

const prim = (name: "int" | "long" | "decimal" | "json"): TypeIR => ({ kind: "primitive", name });
const opt = (inner: TypeIR): TypeIR => ({ kind: "optional", inner });

/** Evaluates an emitted schema; a source that does not parse throws. */
const evaluate = (source: string): z.ZodType => {
  const { outputText, diagnostics } = ts.transpileModule(`return ${spellMarkers(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  expect(diagnostics, source).toEqual([]);
  return new Function("z", "JsonValue", outputText)(z, JsonValue) as z.ZodType;
};

const schema = (t: TypeIR, context: "body" | "query"): z.ZodType => evaluate(zodFor(t, context));

describe("an empty query value", () => {
  it.each(["int", "long", "decimal"] as const)("is refused for an %s, optional or not", (name) => {
    for (const t of [prim(name), opt(prim(name))]) {
      expect(schema(t, "query").safeParse("").success).toBe(false);
      expect(schema(t, "query").parse("3")).toBe(3);
    }
    expect(schema(opt(prim(name)), "query").parse(undefined)).toBeUndefined();
  });
});

describe("a required json body field", () => {
  // zod refuses the missing key either way; the served document calls the field
  // required only for the schema that does not accept `undefined`.
  const required = (source: string): unknown => {
    const app = new OpenAPIHono();
    const body = z.object({ label: z.string(), meta: evaluate(source) });
    app.openapi(
      createRoute({
        method: "post",
        path: "/p",
        request: { body: { content: { "application/json": { schema: body } } } },
        responses: { 200: { description: "ok" } },
      }),
      (c) => c.text("ok"),
    );
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "1" } });
    const content = doc.paths!["/p"]!.post!.requestBody as {
      content: { "application/json": { schema: { required?: string[] } } };
    };
    return content.content["application/json"].schema.required;
  };

  it("is published as required, and an optional one is not", () => {
    expect(required(zodFor(prim("json"), "body"))).toEqual(["label", "meta"]);
    expect(required(zodFor(opt(prim("json")), "body"))).toEqual(["label"]);
  });
});

/** The document a query parameter parsed by `source` publishes. */
function published(source: string): unknown {
  const n = evaluate(source);
  const app = new OpenAPIHono();
  app.openapi(
    createRoute({
      method: "get",
      path: "/q",
      request: { query: z.object({ n }) },
      responses: { 200: { description: "ok" } },
    }),
    (c) => c.text("ok"),
  );
  return app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "1" } }).paths![
    "/q"
  ]!.get!.parameters;
}

describe("the served document", () => {
  // Refusing the empty value wraps the coercion; what is published is unchanged.
  const unwrapped = (source: string): string => {
    const wrapped =
      /^z\.preprocess\(\(v\) => \(v === "" \? Number\.NaN : v\), (.*?)\)(\.nullish\(\))?$/;
    const [, parse, suffix = ""] = wrapped.exec(source) ?? [];
    expect(parse, source).toBeDefined();
    return `${parse}${suffix}`;
  };

  it.each(["int", "long", "decimal"] as const)("is unchanged for a %s parameter", (name) => {
    for (const t of [prim(name), opt(prim(name))]) {
      const now = zodFor(t, "query");
      const routed = (s: string): string => (t.kind === "optional" ? s : requiredParam(s, t));
      expect(published(routed(now))).toEqual(published(routed(unwrapped(now))));
    }
  });
});
