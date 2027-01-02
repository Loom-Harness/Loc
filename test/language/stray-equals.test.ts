// A `=` where `:=` or `==` was meant says so (`src/language/parse-errors.ts`).

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/parse.js";

const ADVICE = "Unexpected '='. Write ':=' to assign a field, '==' to compare.";
const errorsOf = async (member: string, at = "aggregate"): Promise<string[]> => {
  const inside =
    at === "aggregate" ? `aggregate Item { n: int  title: string  ${member} }` : member;
  const { errors } = await parseString(
    `system S { subdomain D { context C has handlers { ${inside} } } }`,
  );
  return errors;
};

describe("a stray `=`", () => {
  it.each([
    `operation t() { title = "x" }`,
    `operation t() { n := 1  title = "x" }`,
    "operation t() { precondition n = 1 }",
    "operation t() { if n = 1 { n := 2 } }",
    "operation t() requires n = 1 { }",
    "operation t() { let same = (n = 1) }",
    "invariant n = 1",
  ])("in `%s` names both operators", async (member) => {
    expect((await errorsOf(member)).join("\n")).toContain(ADVICE);
  });

  it.each([
    ["n = 1", "aggregate"],
    ["enum Mood { Good = 1 }", "context"],
    ["operation t() { emit Done { n = 1 } }", "aggregate"],
  ])("in `%s`, where neither fits, keeps the parser's words", async (member, at) => {
    const errors = (await errorsOf(member, at)).join("\n");
    expect(errors).not.toBe("");
    expect(errors).not.toContain(ADVICE);
  });
});
