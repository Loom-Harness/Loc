// An ordering with an absent side answers false on a React page, as it does on
// the backends: JavaScript itself reads `null` as `0` (`null < 5` holds).  The
// emitted expression is evaluated here, over present and absent values.

import { describe, expect, it } from "vitest";
import { renderJsAbsentOrdering } from "../../../src/generator/_walker/js-expr-leaves.js";
import type { BinOp, ExprIR, PrimitiveName, TypeIR } from "../../../src/ir/types/loom-ir.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";

const prim = (name: PrimitiveName): TypeIR => ({ kind: "primitive", name });
const opt = (name: PrimitiveName): TypeIR => ({ kind: "optional", inner: prim(name) });

const render = (op: BinOp, leftType: TypeIR, rightType: TypeIR) =>
  renderJsAbsentOrdering("l", "r", {
    kind: "binary",
    op,
    left: { kind: "ref", name: "l", refKind: "param", type: leftType },
    right: { kind: "ref", name: "r", refKind: "param", type: rightType },
    leftType,
    rightType,
  } as Extract<ExprIR, { kind: "binary" }>);

const answer = (op: BinOp, type: PrimitiveName, l: unknown, r: unknown): unknown =>
  new Function("l", "r", `return ${render(op, opt(type), opt(type))}`)(l, r);

const ORDERINGS: readonly BinOp[] = ["<", "<=", ">", ">="];

describe("an ordering with an absent side on React", () => {
  it.each<[PrimitiveName, unknown]>([
    ["int", 5],
    ["long", -5],
    ["decimal", 0],
    ["string", ""],
    ["datetime", "2026-01-01T00:00:00Z"],
  ])("is false for %s", (type, value) => {
    for (const op of ORDERINGS)
      for (const absent of [null, undefined])
        for (const [l, r] of [
          [absent, value],
          [value, absent],
          [absent, absent],
        ])
          expect(answer(op, type, l, r), `${l} ${op} ${r}`).toBe(false);
  });

  it("compares present values", () => {
    expect(ORDERINGS.map((op) => answer(op, "int", 9, 10))).toEqual([true, true, false, false]);
    expect(ORDERINGS.map((op) => answer(op, "string", "b", "b"))).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });

  it("leaves present operands, equality and money to the other arms", () => {
    expect(render("<", prim("int"), prim("int"))).toBeNull();
    expect(render("==", opt("int"), prim("int"))).toBeNull();
    expect(render("<", opt("money"), prim("money"))).toBeNull();
  });

  // `long` is a `bigint` where the page holds it as one.
  it.each<[PrimitiveName, string]>([
    ["int", "number"],
    ["long", "number"],
    ["long", "bigint"],
    ["decimal", "number"],
    ["string", "string"],
  ])("type-checks for %s held as %s", (type, held) => {
    const app = new Map(
      ORDERINGS.map((op, i) => [
        `o${i}.ts`,
        `export const f = (l: ${held} | null | undefined, r: ${held}): boolean => ${render(op, opt(type), prim(type))};`,
      ]),
    );
    expect(errorsIn(app, [...app.keys()])).toEqual([]);
  });
});
