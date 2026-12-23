// A unit `test` body renders verbatim into the compiled test, so a name, an
// operation or a matcher argument that cannot hold is refused at the source.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { diagCodes, lspCodes } from "../_helpers/diagnostics.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const source = (body: string) => `
context C {
  enum Stage { Open, Closed }
  aggregate Order has crud { code: string  qty: int  stage: Stage
    operation bump(n: int) { qty := qty + n }
    test "t" {
      let o = Order.create(code: "a", qty: 1, stage: Open)
      ${body}
    }
  }
}`;

describe("unit test bodies", () => {
  it.each([
    ["an unknown function", "let gone = Order.find(newId())", "loom.unknown-name"],
    ["an unknown operation statement", "o.explode()", "loom.unresolved-member"],
  ])("refuses %s", async (_what, body, code) => {
    const { diagnostics } = await parseString(source(body), { validate: true });
    expect(lspCodes(diagnostics)).toContain(code);
  });

  it.each([
    'expect(o.qty).toBe("one")',
    "expect(o.code).toBe(1)",
    'expect(o.stage).toBe("Open")',
    "expect(o.code).toBeGreaterThan(3)",
    "expect(o.code).not.toBe(true)",
  ])("refuses `%s`", async (body) => {
    const diags = validateLoomModel(await buildLoomModel(source(body)));
    expect(diagCodes(diags.filter((d) => d.severity === "error"))).toEqual([
      "loom.matcher-type-mismatch",
    ]);
  });

  it("admits fitting matchers and known operations", async () => {
    const body = `o.bump(1)
      expect(o.qty).toBe(2)
      expect(o.qty).toBeGreaterThan(1)
      expect(o.stage).toBe(Open)
      expect(o.code).not.toBe("b")`;
    const diags = validateLoomModel(await buildLoomModel(source(body)));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
