// A schema that coerces or preprocesses accepts `undefined`, so the served
// document would publish a required path or query parameter as optional and
// nullable.  The parameter's parse says what it is.  (The claim is about the
// served document, which no compile tier reads.)

import { describe, expect, it } from "vitest";
import type { TypeIR } from "../../../src/ir/types/loom-ir.js";
import { pathParamZod } from "../../../src/platform/hono/shared/explicit-handlers-builder.js";
import { requiredParam } from "../../../src/platform/hono/shared/routes-builder.js";

const int: TypeIR = { kind: "primitive", name: "int" };
const ctx = {} as Parameters<typeof pathParamZod>[1];

describe("a published parameter", () => {
  it("is required and non-null when its type is not optional", () => {
    const published = '.openapi({ type: "integer", param: { required: true } })';
    expect(requiredParam("P", int)).toBe(`P${published}`);
    expect(pathParamZod(int, ctx)).toContain(published);
  });

  it("stays optional when its type is", () => {
    expect(requiredParam("P", { kind: "optional", inner: int })).toBe("P");
    expect(pathParamZod({ kind: "optional", inner: int }, ctx)).not.toContain("required: true");
  });
});
