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
  valueObject Tag { label: string }
  aggregate Shop has crud { name: string }
  aggregate Order has crud { code: string  qty: int  stage: Stage
    price: money  weight: decimal  at: datetime  note: string?  tags: string[]  tag: Tag  shop: Shop id
    operation bump(n: int) { qty := qty + n }
    test "t" {
      let o = Order.create(code: "a", qty: 1, stage: Open, price: 1.0, weight: 1.0,
        at: "2026-01-01T00:00:00Z", tags: ["x"], tag: Tag { label: "l" },
        shop: "00000000-0000-0000-0000-000000000001")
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

  it.each([
    ["expect(o.qty).toBe(o.code)", "int", "string"],
    ["expect(o.code).not.toBe(o.stage)", "string", "Stage"],
    ["expect(o.stage).toBe(o.qty)", "Stage", "int"],
    ["expect(o.price).toBe(o.qty)", "money", "int"],
    ["expect(o.qty).toBeGreaterThan(o.at)", "int", "datetime"],
    ["expect(o.shop).toBe(o.id)", "Shop id", "Order id"],
    ["expect(o.tag).toBe(o.code)", "Tag", "string"],
    ["expect(o.tags).toContain(o.qty)", "string", "int"],
    ["expect(o.code).toContain(o.qty)", "string", "int"],
  ])("refuses `%s`", async (body, subject, arg) => {
    const { diagnostics } = await parseString(source(body), { validate: true });
    const found = diagnostics.filter((d) => d.severity === 1);
    expect(found.map((d) => d.code)).toEqual(["loom.matcher-type-mismatch"]);
    expect(found[0]!.message).toContain(`compares '${subject}' with '${arg}'`);
  });

  it("admits fitting matchers and known operations", async () => {
    const body = `o.bump(1)
      expect(o.qty).toBe(2)
      expect(o.qty).toBeGreaterThan(1)
      expect(o.stage).toBe(Open)
      expect(o.code).not.toBe("b")
      expect(o.weight).toBe(o.qty)
      expect(o.price).toBe(2)
      expect(o.note).toBe(o.code)
      expect(o.code).toBe(o.note)
      expect(o.at).toBe("2026-01-01T00:00:00Z")
      expect(o.shop).toBe("00000000-0000-0000-0000-000000000001")
      expect(o.tags).toContain(o.code)
      expect(o.tags).toBe(["x"])
      expect(o.tags).toBe([])
      expect(o.tag).toBe(Tag { label: "l" })
      expect(o.tag.label).toBe(o.qty > 1 ? "l" : o.code)`;
    const { errors } = await parseString(source(body), { validate: true });
    expect(errors).toEqual([]);
    const diags = validateLoomModel(await buildLoomModel(source(body)));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
