// The spec generator folds `.nullish()` on a registered schema into the shared
// component, so a nullable enum column would make every use of the enum accept
// `null`.  A named enum / value-object schema is therefore wrapped before it is
// made nullable.  (Absence claim over emitted text: no compile tier reads the
// served components.)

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
});
