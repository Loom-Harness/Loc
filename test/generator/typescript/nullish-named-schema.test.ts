// The spec generator folds `.nullish()` on a registered schema into the shared
// component, so a nullable enum column would make every use of the enum accept
// `null`.  A named enum, value-object or `<Name>Response` schema is therefore
// wrapped before it is made nullable.  (Absence claim over emitted text: no compile tier reads the
// served components.)

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { nullishZod } from "../../../src/generator/typescript/codec-spelling.js";
import { wireSchemaRef } from "../../../src/platform/hono/shared/wire-schema-decls.js";

describe("nullishZod", () => {
  it("never applies .nullish() to a named schema itself", () => {
    const named = wireSchemaRef("BoardStatus");
    expect(nullishZod(named)).toBe(`z.lazy(() => ${named}).nullish()`);
  });

  it("leaves an inline schema as it is", () => {
    expect(nullishZod("z.string()")).toBe("z.string().nullish()");
    const array = `z.array(${wireSchemaRef("BoardStatus")})`;
    expect(nullishZod(array)).toBe(`${array}.nullish()`);
  });

  it("keeps a contained part's shared response component non-null in the served document", () => {
    const MemoResponse = z.object({ text: z.string() }).openapi("MemoResponse");
    const optional = new Function("z", "MemoResponse", `return ${nullishZod("MemoResponse")}`)(
      z,
      MemoResponse,
    );
    const OrderResponse = z.object({ note: optional }).openapi("OrderResponse");
    const app = new OpenAPIHono();
    app.openapi(
      createRoute({
        method: "get",
        path: "/o",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: OrderResponse } } },
        },
      }),
      (c) => c.json({ note: null }, 200),
    );
    const info = { title: "t", version: "1" };
    const schemas = app.getOpenAPI31Document({ openapi: "3.1.0", info }).components?.schemas;
    expect(schemas?.MemoResponse).toMatchObject({ type: "object" });
    expect(schemas?.OrderResponse).toMatchObject({
      properties: {
        note: { oneOf: [{ $ref: "#/components/schemas/MemoResponse" }, { type: "null" }] },
      },
    });
  });
});
