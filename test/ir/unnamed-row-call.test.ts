// An operation called on a row the body has no name for changes that row in
// memory only: nothing saves it (`loom.workflow-mutation-unsaved`).  Neither
// does anything save a change the `return` itself makes.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const WHY = "asserts on the diagnostics of a refused body";

const errors = async (member: string) =>
  validateLoomModel(
    await buildLoomModelUnchecked(
      `
  context C {
    aggregate Cust {
      name: string
      create(name: string) { }
      operation rename(n: string) { name := n }
      operation bump(): int { name := "x"  return 1 }
      function size(): int = name.length
    }
    criterion ByName(n: string) of Cust = name == n
    ${member}
  }`,
      WHY,
    ),
  )
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code, message: d.message }));

const LOST: Record<string, string> = {
  "the first of a list": "let cs = Cust.all(ByName(q.n))  let k = cs.first.bump()",
  "a name given to a list's row":
    "let cs = Cust.all(ByName(q.n))  let d = cs.first  let k = 1 + d.bump()",
  "a lambda's parameter": "let cs = Cust.all(ByName(q.n))  let k = cs.map(x => x.bump())",
  "a condition": "let cs = Cust.all(ByName(q.n))  if cs.first.bump() == 1 { emit Seen { n: 1 } }",
};

describe("a call on a row with no name", () => {
  for (const [what, body] of Object.entries(LOST)) {
    it(`is refused in a commandHandler: ${what}`, async () => {
      const errs = await errors(
        `event Seen { n: int }  command H { n: string }  commandHandler H(q: H) { ${body} }`,
      );
      expect(errs.map((e) => e.code)).toEqual(["loom.workflow-mutation-unsaved"]);
      expect(errs[0]!.message).toContain("if let row = Cust.find(…) { row.bump(…) }");
    });
  }

  // The body has saved by the time it evaluates its `return`.
  it.each([
    ["a created row", 'let c = Cust.create(name: "a")  return c.bump()'],
    ["a created row, in a sum", 'let c = Cust.create(name: "a")  return c.bump() + 1'],
    ["a row changed before", "let c = Cust.get(q.id)  c.rename(q.n)  return c.bump()"],
    [
      "a name two scopes use",
      'if let c = Cust.find(q.id) { c.rename(q.n) }  let c = Cust.create(name: "a")  return c.bump()',
    ],
    ["a row only read before", "let c = Cust.get(q.id)  return c.bump()"],
  ])("is refused in the return: %s", async (_what, body) => {
    const errs = await errors(
      `command H { n: string  id: Cust id }  commandHandler H(q: H): int { ${body} }`,
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.workflow-mutation-unsaved"]);
    expect(errs[0]!.message).toContain("let r = c.bump(…)  return r");
  });

  it("is saved when a `let` before the return makes the call", async () => {
    expect(
      await errors(
        "command H { id: Cust id }  commandHandler H(q: H): int { let c = Cust.get(q.id)  let r = c.bump()  return r }",
      ),
    ).toEqual([]);
  });

  it("is a write in a queryHandler", async () => {
    const errs = await errors(
      "query H { n: string }  queryHandler H(q: H): int { let cs = Cust.all(ByName(q.n))  return cs.first.bump() }",
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.query-handler-saves"]);
  });

  it("accepts the two forms the message names, and a function", async () => {
    expect(
      await errors(`
      command One { n: string }  commandHandler One(q: One) { if let row = Cust.find(ByName(q.n)) { row.bump() } }
      command Each { n: string }  commandHandler Each(q: Each) { let rows = Cust.all(ByName(q.n))  for row in rows { row.bump() } }
      query Size { n: string }  queryHandler Size(q: Size): int { let cs = Cust.all(ByName(q.n))  return cs.sum(x => x.size()) }`),
    ).toEqual([]);
  });
});
