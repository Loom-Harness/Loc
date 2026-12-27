import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

// A `match` / `?:` / `??` has one type to the typing pass, so a gate that only
// asked about that type let every other branch through.  Each branch is judged
// against the expected type on its own.

const model = (body: string, members = "") => `
system S {
  subdomain Sd { context C {
    error Rejected { }
    event Priced { amount: decimal }
    valueObject Tag { label: string }
    aggregate Item has crud {
      name: string
      ${members}
    }
    ${body}
  } }
}`;

async function errors(src: string): Promise<{ code: string; message: string }[]> {
  const { diagnostics } = await parseString(src);
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: String(d.code), message: String(d.message) }));
}

const pick = (value: string, result = "string or Rejected") =>
  `command Pick { x: bool  s: string  n: int? }  commandHandler Pick(p: Pick): ${result} { return ${value} }`;

describe("every branch is judged against the expected type", () => {
  it.each([
    ["last arm", "match { p.x => p.s, else => 3 }", "else => 3"],
    ["first arm", "match { p.x => 3, else => p.s }", "p.x => 3"],
    ["nested arm", "match { p.x => p.s, else => match { p.x => p.s, else => 3 } }", "else => 3"],
  ])("refuses a union result whose %s fits no variant", async (_, value, branch) => {
    const errs = await errors(model(pick(value)));
    expect(errs.map((e) => e.code)).toEqual(["loom.return-type-mismatch"]);
    expect(errs[0]!.message).toContain("returns 'int'");
    expect(errs[0]!.message).toContain(`does not fit is '${branch}'`);
  });

  const unfit: [string, string, string, string?][] = [
    [
      "loom.assign-type-mismatch",
      "match arm on assignment",
      "operation o(x: bool) { name := match { x => name, else => 3 } }",
    ],
    [
      "loom.derived-type-mismatch",
      "derived",
      'derived d: string = match { name == "" => name, else => 3 }',
    ],
    [
      "loom.function-return-type-mismatch",
      "function",
      "function f(x: bool): string = match { x => name, else => 3 }",
    ],
    [
      "loom.let-type-mismatch",
      "annotated let",
      "operation o(x: bool) { let a: string = match { x => name, else => 3 }  name := a }",
    ],
    [
      "loom.construction-field-type",
      "record field",
      "operation o(x: bool) { let t = Tag { label: match { x => name, else => 3 } }  name := t.label }",
    ],
    [
      "loom.emit-field-type",
      "emit field",
      "operation o(x: bool) { emit Priced { amount: match { x => 1, else => name } } }",
    ],
    [
      "loom.call-arg-type",
      "argument",
      "function g(v: string): string = v  operation o(x: bool) { name := g(match { x => name, else => 3 }) }",
    ],
    [
      "loom.precondition-not-bool",
      "condition",
      "operation o(x: bool) { precondition match { x => true, else => name } }",
    ],
  ];

  it.each(unfit)("raises %s for a %s", async (code, _, members) => {
    const errs = await errors(model("", members));
    expect(errs.map((e) => e.code)).toContain(code);
    expect(errs.find((e) => e.code === code)!.message).toContain("does not fit is 'else =>");
  });

  it("judges both sides of `??`", async () => {
    const errs = await errors(model(pick("p.n ?? p.s", "string")));
    expect(errs.map((e) => e.code)).toEqual([
      "loom.operator-operand-mismatch",
      "loom.return-type-mismatch",
    ]);
    expect(errs[1]!.message).toContain("returns 'int'");
    expect(errs[1]!.message).toContain("does not fit is 'p.n'");
  });

  it.each([
    ["int widening to decimal", "match { p.x => 1, else => 2.5 }", "decimal"],
    ["a value and null giving an optional", "match { p.x => p.s, else => null }", "string?"],
    [
      "variants of the declared union",
      "match { p.x => p.s, else => 3 }",
      "string or int or Rejected",
    ],
    ["a `??` with a default", "p.n ?? 0", "int"],
    ["a `?:` of one type", 'p.x ? p.s : "a"', "string"],
  ])("accepts %s", async (_, value, result) => {
    expect(await errors(model(pick(value, result)))).toEqual([]);
  });
});

describe("a save-time precondition is judged on every branch", () => {
  const COND = 'precondition onUpdate match { name == "" => true, else => 3 }';

  it.each([
    ["on an aggregate", model("", COND)],
    ["on a context, typed per aggregate", model(COND)],
  ])("%s", async (_, src) => {
    const errs = await errors(src);
    expect(errs.map((e) => e.code)).toEqual(["loom.precondition-not-bool"]);
    expect(errs[0]!.message).toContain("else => 3");
  });
});
