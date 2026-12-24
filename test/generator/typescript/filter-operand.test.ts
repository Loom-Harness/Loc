import { describe, expect, it } from "vitest";
import { filterOperand } from "../../../src/generator/typescript/filter-operand.js";
import type { TypeIR } from "../../../src/ir/types/loom-ir.js";

const money: TypeIR = { kind: "primitive", name: "money" };

/** Runs the rendered operand with `name` bound to `value`. */
const bound = (column: TypeIR, name: string, value: unknown, nullable = false): unknown =>
  new Function(name, `return ${filterOperand(column, name, nullable)};`)(value);

describe("a value bound against a numeric column", () => {
  it("is its text, and stays null where it can be null", () => {
    expect(bound(money, "x", 9.5)).toBe("9.5");
    expect(bound(money, "x", null, true)).toBeNull();
    expect(bound({ kind: "optional", inner: money }, "x", undefined, true)).toBeNull();
  });

  it("reads an author's `__v` as the list, not as the item", () => {
    expect(bound({ kind: "array", element: money }, "__v", [1, 2])).toEqual(["1", "2"]);
  });
});
