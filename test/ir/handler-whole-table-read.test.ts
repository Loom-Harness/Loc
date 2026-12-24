// `loom.workflow-load-array-unsupported` over handler and domain-service
// bodies: a bare `Repo.all()` read — in a handler bound by a `let`, returned, or
// iterated (the last two hoist into a `let`), in a `domainService` operation
// bound or returned — reads the whole table, and no repository emits an unbounded load for it: the implicit
// relational `all()` is the paged `all(page, pageSize, sort, dir)`.  Every
// backend rendered the read against a method its repository does not declare
// (node `items.findAll()`, TS2339), so the read is refused and the rows come
// from `Repo.all(<Criterion>(…))`, which runs a retrieval every backend emits.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.workflow-load-array-unsupported";

async function hits(body: string) {
  const { model, errors } = await parseString(`
    context Shop {
      aggregate Item has crud { sku: string  qty: int }
      criterion Big(n: int) of Item = this.qty > n
      ${body}
    }
  
language Domain { term Item { plural: Items } }
`);
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) => d.code === CODE);
}

describe(`${CODE} — a whole-table read in a handler body`, () => {
  it.each([
    [
      "a `let`",
      "queryHandler AllItems(): Item[] { let x = Item.all()  return x }",
      "Shop/AllItems",
    ],
    ["a `return`", "queryHandler AllItems(): Item[] { return Item.all() }", "Shop/AllItems"],
    [
      "a `for` iterable",
      "commandHandler Sweep() { for o in Item.all() { o.update(o.sku, 0) } }",
      "Shop/Sweep",
    ],
  ])("refuses %s", async (_label, handler, where) => {
    const found = await hits(handler);
    expect(found).toHaveLength(1);
    expect(found[0]!.source).toBe(where);
    expect(found[0]!.message).toContain("Items.all(<Criterion>(…))");
  });

  it("refuses it in a workflow body the same way", async () => {
    const found = await hits("workflow W { create(n: int) { let xs = Item.all() } }");
    expect(found).toHaveLength(1);
  });

  it.each([
    ["a `let`", "operation total(): int { let f = Item.all()  return f.count }"],
    ["a `return`", "operation total(): Item[] { return Item.all() }"],
    [
      "a branch",
      "operation total(n: int): Item[] { if n > 0 { return Item.all() }  return Item.all(Big(n)) }",
    ],
    [
      "a paged read",
      "operation total(): int { let f = Item.all(page: { offset: 0, limit: 5 })  return f.count }",
    ],
  ])("refuses it in a domainService operation: %s", async (_label, op) => {
    const found = await hits(`domainService Stock { ${op} }`);
    expect(found).toHaveLength(1);
    expect(found[0]!.source).toBe("Shop/Stock.total");
    expect(found[0]!.origin).toBeDefined();
  });

  it("leaves a domain service's criterion read alone", async () => {
    expect(
      await hits(
        "domainService Stock { operation big(n: int): Item[] { return Item.all(Big(n)) } }",
      ),
    ).toEqual([]);
  });

  it("leaves a criterion read alone", async () => {
    expect(
      await hits("queryHandler BigItems(n: int): Item[] { let x = Item.all(Big(n))  return x }"),
    ).toEqual([]);
  });
});
