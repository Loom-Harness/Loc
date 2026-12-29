import { describe, expect, it } from "vitest";
import { filterOperand, integerOperand } from "../../../src/generator/typescript/filter-operand.js";
import type { ExprIR, TypeIR } from "../../../src/ir/types/loom-ir.js";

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

describe("a value bound against an integer column", () => {
  const int: TypeIR = { kind: "primitive", name: "int" };
  const long: TypeIR = { kind: "primitive", name: "long" };
  const operand = (column: TypeIR, type: TypeIR, value: unknown, nullable = false): unknown => {
    const param: ExprIR = { kind: "ref", name: "x", refKind: "param", type };
    const text = integerOperand(column, param, "x", nullable);
    return text && new Function("x", `return ${text};`)(value);
  };

  it("is a `bigint` for a `long` column and a `number` for an `int` one", () => {
    expect(operand(long, int, 5)).toBe(5n);
    expect(operand(int, long, 5n)).toBe(5);
  });

  it("stays null where it can be null", () => {
    const maybe: TypeIR = { kind: "optional", inner: int };
    expect(operand(long, maybe, null, true)).toBeNull();
    expect(operand({ kind: "optional", inner: long }, maybe, 5, true)).toBe(5n);
  });

  it("is spelled as the column's literal", () => {
    const five: ExprIR = { kind: "literal", lit: "int", value: "5" };
    expect(integerOperand(long, five, "5", false)).toBe("5n");
  });

  it("is left alone when the two types agree", () => {
    expect(operand(long, long, 5n)).toBeUndefined();
    expect(operand(int, int, 5)).toBeUndefined();
  });
});
