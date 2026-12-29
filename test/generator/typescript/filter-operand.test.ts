import { describe, expect, it } from "vitest";
import {
  columnOperand,
  filterOperand,
  wideningCast,
} from "../../../src/generator/typescript/filter-operand.js";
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
    const text = columnOperand(column, param, "x", nullable);
    return new Function("x", `return ${text};`)(value);
  };

  it("is a `bigint` for a `long` column", () => {
    expect(operand(long, int, 5)).toBe(5n);
  });

  it("is compared at its own type where the column's holds less", () => {
    const ref = (type: TypeIR): ExprIR => ({ kind: "ref", name: "x", refKind: "param", type });
    const decimal: TypeIR = { kind: "primitive", name: "decimal" };
    expect(wideningCast(ref(int), ref(long))).toBe("bigint");
    expect(wideningCast(ref(int), ref({ kind: "optional", inner: decimal }))).toBe("numeric");
    expect(wideningCast(ref(long), ref(decimal))).toBe("numeric");
    expect(wideningCast(ref(long), ref(int))).toBeUndefined();
    expect(wideningCast(ref(decimal), ref(long))).toBeUndefined();
  });

  it("stays null where it can be null", () => {
    const maybe: TypeIR = { kind: "optional", inner: int };
    expect(operand(long, maybe, null, true)).toBeNull();
    expect(operand({ kind: "optional", inner: long }, maybe, 5, true)).toBe(5n);
  });

  it("is spelled as the column's literal", () => {
    const five: ExprIR = { kind: "literal", lit: "int", value: "5" };
    expect(columnOperand(long, five, "5", false)).toBe("5n");
  });

  it("is left alone when the two types agree", () => {
    expect(operand(long, long, 5n)).toBe(5n);
    expect(operand(int, int, 5)).toBe(5);
  });
});
