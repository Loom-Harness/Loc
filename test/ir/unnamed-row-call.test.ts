// An operation called on a row the body has no name for changes that row in
// memory only: nothing saves it (`loom.workflow-mutation-unsaved`).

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
