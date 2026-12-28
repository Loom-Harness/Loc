import { z } from "@hono/zod-openapi";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { renderLongModule } from "../../../src/generator/typescript/emit/long.js";

// The generated `platform/lib/long.ts`, run rather than read: what a request
// may send for a `long`, and what a `bigint` is in JSON.

const native = Object.getOwnPropertyDescriptor(BigInt.prototype, "toJSON");
afterAll(() => {
  if (native) Object.defineProperty(BigInt.prototype, "toJSON", native);
  else delete (BigInt.prototype as { toJSON?: unknown }).toJSON;
});

const source = renderLongModule().replace(/^import .*$/m, "");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const exported: { longSchema?: z.ZodType<bigint> } = {};
new Function("z", "exports", outputText)(z, exported);
const longSchema = exported.longSchema!;

const refusal = (v: unknown) => {
  const r = longSchema.safeParse(v);
  return r.success ? undefined : r.error.issues[0];
};

describe("a `long` in a request", () => {
  it("is its decimal digits, both ends of int64 included", () => {
    for (const s of ["0", "-7", "9007199254740993", "9223372036854775807", "-9223372036854775808"])
      expect(longSchema.parse(s)).toBe(BigInt(s));
  });

  it("is refused as a JSON number, and as text that is no integer", () => {
    for (const v of [120, 1.5, null, true, "", " 1", "+1", "1.0", "1e3", "0x10", "1,000"])
      expect(refusal(v), String(v)).toBeDefined();
  });

  it("is refused outside int64, with its bounds as text", () => {
    for (const s of ["9223372036854775808", "-9223372036854775809"])
      expect(refusal(s)).toMatchObject({
        message: "Integer out of range",
        params: {
          code: "field.integer-range",
          values: { min: "-9223372036854775808", max: "9223372036854775807" },
        },
      });
  });
});

describe("a `bigint` in JSON", () => {
  it("is its digits, at any depth", () => {
    expect(JSON.stringify({ views: 120n, marks: [9007199254740993n] })).toBe(
      '{"views":"120","marks":["9007199254740993"]}',
    );
  });
});
