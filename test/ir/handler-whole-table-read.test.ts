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
      "query AllItems { }  queryHandler AllItems(q: AllItems): Item[] { let x = Item.all()  return x }",
      "Shop/AllItems",
    ],
    [
      "a `return`",
      "query AllItems { }  queryHandler AllItems(q: AllItems): Item[] { return Item.all() }",
      "Shop/AllItems",
    ],
    [
      "a `for` iterable",
      "command Sweep { }  commandHandler Sweep(cmd: Sweep) { for o in Item.all() { o.update(o.sku, 0) } }",
      "Shop/Sweep",
    ],
  ])("refuses %s", async (_label, handler, where) => {
    const found = await hits(handler);
    expect(found).toHaveLength(1);
    expect(found[0]!.source).toBe(where);
    expect(found[0]!.message).toContain("Item.all(<Criterion>(…))");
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
      await hits(
        "query BigItems { n: int }  queryHandler BigItems(q: BigItems): Item[] { let x = Item.all(Big(q.n))  return x }",
      ),
    ).toEqual([]);
  });
});

/** Every error of a workflow / handler body over `Item`. */
async function errors(body: string, itemClauses = "") {
  const { model, errors: parseErrors } = await parseString(`
    context Shop {
      aggregate Item ${itemClauses} { sku: string  qty: int
        operation bump() { qty := qty + 1 } }
      criterion Big(n: int) of Item = this.qty > n
      criterion Every of Item = true
      event Seen { sku: string }
      ${body}
    }
`);
  expect(parseErrors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.severity === "error",
  );
}

describe("a loop over a bare list read: one error, and its advice validates", () => {
  it.each([
    ["inline", "for x in Item.all() { emit Seen { sku: x.sku } }"],
    ["let-bound", "let xs = Item.all()  for x in xs { emit Seen { sku: x.sku } }"],
  ])("refuses the %s form once, naming the read as the author writes it", async (_label, body) => {
    const found = await errors(`workflow W { create(n: int) { ${body} } }`);
    expect(found.map((d) => d.code)).toEqual([CODE]);
    expect(found[0]!.message).toContain("'Item.all(<Criterion>(…))'");
    expect(found[0]!.message).toContain("'criterion Every of Item = true'");
    expect(found[0]!.message).not.toContain("findAll");
  });

  it.each([
    ["a criterion read after `for x in`", "for x in Item.all(Big(n)) { emit Seen { sku: x.sku } }"],
    [
      "the same read bound first",
      "let xs = Item.all(Big(n))  for x in xs { emit Seen { sku: x.sku } }",
    ],
    [
      "every row through a `true` criterion",
      "for x in Item.all(Every) { emit Seen { sku: x.sku } }",
    ],
  ])("accepts the advised form: %s", async (_label, body) => {
    expect(await errors(`workflow W { create(n: int) { ${body} } }`)).toEqual([]);
  });

  it("accepts the advised forms over an event-sourced aggregate", async () => {
    const { model, errors: parseErrors } = await parseString(`
      context Shop {
        event Opened { note: Note id }
        aggregate Note persistedAs: eventLog { title: string
          create(title: string) { emit Opened { note: id } }
          apply(e: Opened) { title := "x" } }
        criterion Every of Note = true
        workflow W { create(n: int) { for x in Note.all(Every) { let t = x.title } } }
      }
`);
    expect(parseErrors).toEqual([]);
    const found = validateLoomModel(enrichLoomModel(lowerModel(model)));
    // A bare context has no deployable to host the event log; that refusal is
    // about hosting, not about the read.
    expect(
      found
        .filter((d) => d.severity === "error")
        .filter((d) => d.code !== "loom.event-sourcing-backend-unsupported"),
    ).toEqual([]);
  });

  it("accepts the handler message's advised forms", async () => {
    expect(
      await errors(
        "query All { }  queryHandler All(q: All): Item[] { let xs = Item.all(Every)  return xs }",
      ),
    ).toEqual([]);
    expect(
      await errors(
        "command Sweep { n: int }  commandHandler Sweep(cmd: Sweep) { for x in Item.all(Big(cmd.n)) { x.bump() } }",
      ),
    ).toEqual([]);
  });

  it("refuses a loop over anything else, advising a read that validates", async () => {
    const found = await errors("workflow W { create(tags: string[]) { for t in tags { } } }");
    expect(found.map((d) => d.code)).toEqual(["loom.workflow-foreach-source"]);
    expect(found[0]!.message).toContain("'<Aggregate>.all(<Criterion>(…))'");
    expect(found[0]!.message).not.toContain("Repo.all");
  });
});
