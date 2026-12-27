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
  "the first of a list": "let cs = Cust.all(ByName(n))  let k = cs.first.bump()",
  "a name given to a list's row":
    "let cs = Cust.all(ByName(n))  let d = cs.first  let k = 1 + d.bump()",
  "a lambda's parameter": "let cs = Cust.all(ByName(n))  let k = cs.map(x => x.bump())",
  "a condition": "let cs = Cust.all(ByName(n))  if cs.first.bump() == 1 { emit Seen { n: 1 } }",
};

describe("a call on a row with no name", () => {
  for (const [what, body] of Object.entries(LOST)) {
    it(`is refused in a commandHandler: ${what}`, async () => {
      const errs = await errors(`event Seen { n: int }  commandHandler H(n: string) { ${body} }`);
      expect(errs.map((e) => e.code)).toEqual(["loom.workflow-mutation-unsaved"]);
      expect(errs[0]!.message).toContain("if let row = Cust.find(…) { row.bump(…) }");
    });
  }

  it("is a write in a queryHandler", async () => {
    const errs = await errors(
      "queryHandler H(n: string): int { let cs = Cust.all(ByName(n))  return cs.first.bump() }",
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.query-handler-saves"]);
  });

  it("accepts the two forms the message names, and a function", async () => {
    expect(
      await errors(`
      commandHandler One(n: string) { if let row = Cust.find(ByName(n)) { row.bump() } }
      commandHandler Each(n: string) { let rows = Cust.all(ByName(n))  for row in rows { row.bump() } }
      queryHandler Size(n: string): int { let cs = Cust.all(ByName(n))  return cs.sum(x => x.size()) }`),
    ).toEqual([]);
  });
});
