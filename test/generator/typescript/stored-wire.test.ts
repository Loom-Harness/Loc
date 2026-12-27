// The serializer of a read model's stored row, evaluated on rows a migration can
// leave: every column but the key is nullable, whatever its field declares.  A
// required member with no value stops the answer, whatever its type; `Number(null)`
// and a guessed `null` would both be wrong answers.
import { describe, expect, it } from "vitest";
import { storedWire } from "../../../src/generator/typescript/instance-wire.js";
import type { BoundedContextIR, TypeIR } from "../../../src/ir/types/loom-ir.js";
import { withColumnNaming } from "../../../src/ir/util/column-name.js";

const prim = (name: string): TypeIR => ({ kind: "primitive", name }) as TypeIR;
const ctx = {
  aggregates: [],
  enums: [],
  valueObjects: [
    {
      name: "Box",
      fields: [
        { name: "size", type: prim("decimal"), optional: false },
        { name: "note", type: prim("string"), optional: true },
        { name: "pin", type: prim("string"), optional: false, access: "secret" },
        { name: "cost", type: prim("int"), optional: false, access: "internal" },
      ],
    },
  ],
} as unknown as BoundedContextIR;
const box = { kind: "valueobject", name: "Box" } as TypeIR;

/** What the emitted expression answers for `row`. */
function read(type: TypeIR, optional: boolean, row: Record<string, unknown>): unknown {
  const js = withColumnNaming("reference-id", () =>
    storedWire("f", type, optional, true, ctx, 'unset("f")'),
  ).replaceAll(" as Date", "");
  const unset = (member: string): never => {
    throw new Error(`no ${member}`);
  };
  return new Function("r", "unset", `return ${js}`)(row, unset);
}

describe("storedWire over a nullable column", () => {
  it.each([
    "string",
    "bool",
    "int",
    "decimal",
    "money",
    "datetime",
  ])("refuses a required %s that holds no value, and answers null for an optional one", (name) => {
    expect(() => read(prim(name), false, { f: null })).toThrow("no f");
    expect(read(prim(name), true, { f: null })).toBeNull();
  });

  it("answers a stored value in its wire form", () => {
    expect(read(prim("decimal"), false, { f: "4.50" })).toBe(4.5);
    expect(read(prim("bool"), false, { f: false })).toBe(false);
    expect(read(prim("datetime"), false, { f: new Date(0) })).toBe("1970-01-01T00:00:00Z");
  });

  it("refuses a required value object with an empty required leaf", () => {
    expect(() => read(box, false, { fSize: null, fNote: null })).toThrow("no f");
    expect(read(box, true, { fSize: null, fNote: null })).toBeNull();
    expect(read(box, false, { fSize: "2", fNote: null })).toEqual({ size: 2, note: null });
  });

  it("leaves a value object's secret and internal fields out", () => {
    const row = { fSize: "2", fNote: "n", fPin: "1234", fCost: 7 };
    expect(read(box, false, row)).toEqual({ size: 2, note: "n" });
    expect(read(box, true, row)).toEqual({ size: 2, note: "n" });
  });
});
