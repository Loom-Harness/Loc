// The spec generator folds `.nullish()` on a registered schema into the shared
// component, so a nullable enum column would make every use of the enum accept
// `null`.  A named enum, value-object or `<Name>Response` schema is therefore
// wrapped before it is made nullable.  (Absence claim over emitted text: no compile tier reads the
// served components.)

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { nullishZod } from "../../../src/generator/typescript/codec-spelling.js";
import { zodForResponseInner } from "../../../src/platform/hono/shared/routes-builder.js";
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

  /** The components the spec generator serves for a record with one `property`
   *  whose schema is spelled `spelling` over the registered schema `name`. */
  const served = (name: string, property: string, spelling: string) => {
    const shared = z.object({ text: z.string() }).openapi(name);
    const value = new Function("z", name, `return ${spelling}`)(z, shared);
    const Holder = z.object({ [property]: value }).openapi("Holder");
    const app = new OpenAPIHono();
    app.openapi(
      createRoute({
        method: "get",
        path: "/o",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: Holder } } },
        },
      }),
      (c) => c.json({ [property]: null }, 200),
    );
    const info = { title: "t", version: "1" };
    return app.getOpenAPI31Document({ openapi: "3.1.0", info }).components?.schemas;
  };

  it("keeps a contained part's shared response component non-null in the served document", () => {
    const schemas = served("MemoResponse", "note", nullishZod("MemoResponse"));
    expect(schemas?.MemoResponse).toMatchObject({ type: "object" });
    expect(schemas?.Holder).toMatchObject({
      properties: {
        note: { oneOf: [{ $ref: "#/components/schemas/MemoResponse" }, { type: "null" }] },
      },
    });
  });

  it("keeps the shared lineage component non-null, and the property required", () => {
    const field = spellMarkers(
      zodForResponseInner({
        kind: "genericInstance",
        ctor: "provenanced",
        arg: { kind: "primitive", name: "int" },
      }),
    );
    const spelling = /lineage: (.*?\.nullable\(\))/.exec(field)?.[1];
    const schemas = served("ProvenanceLineage", "lineage", spelling ?? "missing");
    expect(schemas?.ProvenanceLineage).toMatchObject({ type: "object" });
    expect(schemas?.Holder).toMatchObject({ required: ["lineage"] });
  });
});
