// The small spellings of the node emitters.  A wrong one changes what the generated code
// does (precedence, escaping), so each case evaluates the spelled text.

import { describe, expect, it } from "vitest";
import {
  tsAndOperand,
  tsBare,
  tsEntry,
  tsNot,
  tsTemplate,
} from "../../../src/generator/typescript/ts-syntax.js";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";

const STRING = { kind: "primitive", name: "string" } as const;
const lit = (value: string): ExprIR => ({ kind: "literal", lit: "string", value });
const x: ExprIR = { kind: "ref", name: "x", refKind: "param", type: STRING };
const join = (left: ExprIR, right: ExprIR) =>
  ({ kind: "binary", op: "+", left, right, leftType: STRING, resultType: STRING }) as const;

const render = (e: ExprIR): string => {
  if (e.kind === "literal") return JSON.stringify(e.value);
  if (e.kind !== "binary") return "x";
  const [left, right] = [render(e.left), render(e.right)];
  return tsTemplate(left, right, e) ?? `${left} + ${right}`;
};
const run = (text: string, value: unknown): unknown => new Function("x", `return ${text};`)(value);

describe("tsNot", () => {
  it.each([
    ["x", "!x"],
    ["this.isMutable()", "!this.isMutable()"],
    ['a.b.gt(new Decimal("0"))', '!a.b.gt(new Decimal("0"))'],
    ["(a || b)", "!(a || b)"],
    ["a || b", "!(a || b)"],
    ["(a) || (b)", "!((a) || (b))"],
    ["a === b", "a !== b"],
    ["a !== null", "a === null"],
    ["a === b && c", "!(a === b && c)"],
    ["a === b === c", "!(a === b === c)"],
    ["a ? b : c === d", "!(a ? b : c === d)"],
    ["a > b", "!(a > b)"],
    ["await f()", "!(await f())"],
    ["f(a === b)", "!f(a === b)"],
  ])("negates %s as %s", (text, negated) => {
    expect(tsNot(text)).toBe(negated);
  });
});

describe("tsAndOperand, tsBare, tsEntry", () => {
  it("keeps the parentheses an operand of && needs", () => {
    const eq: ExprIR = { kind: "binary", op: "==", left: x, right: x };
    expect(tsAndOperand("a === b", eq)).toBe("a === b");
    expect(tsAndOperand("a ?? b === c", eq)).toBe("(a ?? b === c)");
    expect(tsAndOperand("a || b", x)).toBe("(a || b)");
  });

  it("drops only parentheses around the whole text", () => {
    expect(tsBare("(a && b(c))")).toBe("a && b(c)");
    expect(tsBare("(a) && (b)")).toBe("(a) && (b)");
    expect(tsBare("(a).b")).toBe("(a).b");
  });

  it("writes shorthand, plain and quoted entries", () => {
    expect([tsEntry("a", "a"), tsEntry("a", "b"), tsEntry("a-b", "b")]).toEqual([
      "a",
      "a: b",
      '"a-b": b',
    ]);
  });
});

describe("tsTemplate", () => {
  it.each([
    ["plain", join(join(lit("Order "), x), lit("!")), "Order v!"],
    ["backtick, backslash and quotes", join(lit("`\\\"'\n"), x), "`\\\"'\nv"],
    ["a hole written as text", join(lit("${x}"), x), "${x}v"],
    ["a dollar before a brace of the next text", join(join(lit("$"), lit("{x}")), x), "${x}v"],
    ["a dollar before a hole", join(lit("$"), x), "$v"],
  ])("%s", (_name, e, expected) => {
    const text = render(e);
    expect(text.startsWith("`")).toBe(true);
    expect(run(text, "v")).toBe(expected);
  });

  it("leaves a sum of numbers and a join without a text of the model alone", () => {
    expect(render(join(x, x))).toBe("x + x");
  });
});
