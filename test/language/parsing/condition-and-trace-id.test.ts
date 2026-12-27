// Two spellings that end early: `qty-1`, whose characters are also a trace id's,
// and an `if` condition, whose body opens at the first `{`.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isBinaryChain, isRequirement, isTestCase } from "../../../src/language/generated/ast.js";
import { printExpr } from "../../../src/language/print/index.js";
import { parseErrorsOf, parseString } from "../../_helpers/parse.js";

const body = (statement: string) => `context C {
  valueObject P { n: int }
  aggregate O { qty: int  spare: int?  note: string?  alt: string  flag: bool?  b: bool  p: P
    operation go(a: int, x: int) { ${statement} } } }`;

async function errorsOf(source: string): Promise<string[]> {
  return (await parseString(source)).errors;
}

/** The first operator expression of the statement: its operators and operands. */
async function chain(statement: string) {
  const { model, errors } = await parseString(body(statement));
  expect(errors).toEqual([]);
  const c = [...AstUtils.streamAllContents(model)].find(isBinaryChain)!;
  return { ops: c.ops, operands: [c.head, ...c.rest].map(printExpr) };
}

describe("a subtraction written without spaces", () => {
  it.each([
    ["qty := qty-1", ["-"], ["qty", "1"]],
    ["qty := a-x-1", ["-", "-"], ["a", "x", "1"]],
    ["precondition x-1 > 0", [">"], ["x - 1", "0"]],
    ["let y = [x-1]", ["-"], ["x", "1"]],
    ["let s = `n: {x-1}`", ["-"], ["x", "1"]],
    ["if x-1 == 0 { qty := 1 }", ["=="], ["x - 1", "0"]],
  ])("%s", async (statement, ops, operands) => {
    expect(await chain(statement)).toEqual({ ops, operands });
  });
});

describe("a trace id, in each place the grammar takes one", () => {
  it("keeps its hyphens and leading zeros", async () => {
    const source = `
      requirement US-001 { title: "a" }
      requirement /* why */ AC-01-2 parent US-001 { title: "b" }
      solution SOL-001 for AC-01-2 { title: "s" }
      testCase TC-007 verifies AC-01-2 { title: "t" }
      ${body("qty := qty-1").replace("operation go", 'test "x" verifies TC-007 { let k = 3-1 }  operation go')}`;
    expect(await parseErrorsOf(source)).toEqual([]);
    const { model } = await parseString(source, { validate: false });
    const names = [...AstUtils.streamAllContents(model)]
      .filter((n) => isRequirement(n) || isTestCase(n))
      .map((n) => n.name);
    expect(names).toEqual(["US-001", "AC-01-2", "TC-007"]);
  });
});

describe("`??` in an `if` condition", () => {
  it("binds as it does in any expression", async () => {
    const inIf = await chain('if flag ?? alt == "x" { qty := 1 }');
    expect(inIf).toEqual(await chain('let y = flag ?? alt == "x"'));
    expect(inIf).toEqual({ ops: ["??"], operands: ["flag", 'alt == "x"'] });
  });

  it("chains, and leaves the body to the `if`", async () => {
    expect(await errorsOf(body("if b ?? b ?? false { qty := 1 } else { qty := 2 }"))).toEqual([]);
  });
});

describe("a form an `if` condition leaves out", () => {
  it.each([
    ["b ? b : false", "(b ? b : false)"],
    ["(b) ? b : false", "((b) ? b : false)"],
    ["match { b => true else => false }", "(match { b => true else => false })"],
    ["b and match { b => true else => false }", "b and (match { b => true else => false })"],
    ["p == P { n: 1 }", "p == (P { n: 1 })"],
    ["P { n: 1 } == p", "(P { n: 1 }) == p"],
  ])("says to parenthesise it: `%s`", async (form, fixed) => {
    const [error, ...rest] = await errorsOf(body(`if ${form} { qty := 1 }`));
    expect(rest).toEqual([]);
    expect(error).toContain("Put that part in parentheses");
    expect(await errorsOf(body(`if ${fixed} { qty := 1 }`))).toEqual([]);
  });

  it("does not claim a mistyped assignment in the body", async () => {
    const errors = await errorsOf(body("if b { qty: 1 }"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain("parentheses");
  });
});
