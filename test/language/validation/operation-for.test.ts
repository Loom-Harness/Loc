// Gate for D-FOR-IN-DOMAIN (docs/decisions).
//
// A `for` in an aggregate operation: what it may walk, what its variable is, and
// what its body may not change.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

const model = (op: string, more = "", platform = "node") => `
system S { subdomain D { context C has handlers {
  event Done { order: Order id  tag: string }
  aggregate Order has crud {
    name: string  n: int  tags: string[]
    contains lines: Line[]
    contains bill: Bill?
    derived open: Line[] = lines.where(l => l.qty > 0)
    entity Line { qty: int  note: string?  contains marks: Mark[] }
    entity Mark { label: string }
    entity Bill { city: string }
    operation go(xs: string[], n0: int) { ${op} }
    private operation clear() { reset() }
    private operation reset() { lines := [] }
    private operation rename() { name := "x" }
    ${more}
  }
} }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}
language Domain { term Order { plural: Orders } }`;

/** The errors of the first phase that has any. */
async function errors(op: string, more?: string, platform?: string) {
  const { model: ast, diagnostics } = await parseString(model(op, more, platform), {
    validate: true,
  });
  const first = diagnostics.filter((d) => d.severity === 1);
  if (first.length > 0) return first.map((d) => ({ code: d.code, message: String(d.message) }));
  return validateLoomModel(enrichLoomModel(lowerModel(ast)))
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code, message: d.message }));
}
const codes = async (...args: Parameters<typeof errors>) =>
  (await errors(...args)).map((e) => e.code);

describe("a `for` in an operation", () => {
  it.each([
    ["a list parameter", "for x in xs { tags += x }"],
    ["a list field", "for t in tags { name := t }"],
    ["a contained list, changing each part", "for l in lines { l.qty := n0 }"],
    ["the same through `this`", "for l in this.lines { l.qty := n0 }"],
    ["a part's own list", "for l in lines { for m in l.marks { m.label := name } }"],
    ["the list of a part taken by its id", "for l in lines { l.marks += Mark { label: name } }"],
    ["a list made from the parts, read", "for l in lines.where(x => x.qty > 1) { n := n + l.qty }"],
    ["a derived list, read", "for l in open { n := n + l.qty }"],
    ["a list held by a `let`", "let some = xs.take(2)  for x in some { name := x }"],
    [
      "a list made from the one the body changes",
      "for l in lines.where(x => x.qty == 0) { lines -= l }",
    ],
    ["two loops with one name", "for x in xs { name := x }  for x in xs { tags += x }"],
    ["a local per turn", "for x in xs { let y = `{x}!`  tags += y }"],
    [
      "a branch, a call and an event",
      "for x in xs { if x != name { rename()  emit Done { order: id, tag: x } } }",
    ],
    ["another list changed", "for t in tags { lines += Line { qty: 1, marks: [] } }"],
    ["a test inside the loop", "for l in lines { if l.note != null { name := l.note } }"],
  ])("walks %s", async (_, op) => {
    expect(await errors(op)).toEqual([]);
  });

  it.each([
    ["a value that is no list", "for x in n { name := name }", "loom.for-not-list"],
    ["a write through a derived list", "for l in open { l.qty := 1 }", "loom.assign-through-local"],
    [
      "a write through a selection",
      "for l in lines.where(x => x.qty > 0) { l.qty := 1 }",
      "loom.assign-through-local",
    ],
    ["the variable itself assigned", "for x in xs { x := name }", "loom.assign-to-local"],
    [
      "a variable named like the parameter it walks",
      "for xs in xs { name := xs }",
      "loom.duplicate-let",
    ],
    [
      "a variable named like the loop around it",
      "for l in lines { for l in l.marks { name := l.label } }",
      "loom.duplicate-let",
    ],
    [
      "a local named like the variable",
      "for x in xs { let x = name  tags += x }",
      "loom.duplicate-let",
    ],
    [
      "a variable that hides a member",
      "for bill in lines { bill.qty := 1 }",
      "loom.nullable-receiver",
    ],
    ["a wrong type", "for l in lines { l.qty := name }", "loom.assign-type-mismatch"],
    [
      "a test another reference undid",
      "for l in lines { for k in lines { if l.note != null { k.note := null  name := l.note } } }",
      "loom.assign-type-mismatch",
    ],
    [
      "the row of a read",
      "for o in Order.all() { name := o.name }",
      "loom.repository-access-outside-workflow",
    ],
  ])("refuses %s", async (_, op, code) => {
    expect(await codes(op)).toContain(code);
  });

  it.each([
    ["a removal", "for l in lines { lines -= l }", "writes that list"],
    ["an append", "for t in tags { if t != name { tags += t } }", "writes that list"],
    ["a replacement", "for l in this.lines { lines := [] }", "writes that list"],
    ["the same under a local", "let held = tags  for t in held { tags += t }", "writes that list"],
    [
      "one of two lists a local may be",
      "let held = n > 0 ? tags : xs  for t in held { tags += t }",
      "writes that list",
    ],
    [
      "the walked part's own list",
      "for l in lines { for m in l.marks { l.marks -= m } }",
      "writes that list",
    ],
    ["an operation that ends in one", "for l in lines { clear() }", "calls 'clear'"],
  ])("refuses a loop that changes the list it walks: %s", async (_, op, how) => {
    const found = await errors(op);
    expect(found.map((e) => e.code)).toEqual(["loom.for-changes-list"]);
    expect(found[0]!.message).toContain(how);
  });

  it("refuses a loop whose event changes the walked list in its fold", async () => {
    const src = (event: string) => `
system S { subdomain D { context C has handlers {
  event Opened { log: Log id }  event Added { log: Log id }  event Named { log: Log id }
  aggregate Log persistedAs: eventLog {
    name: string  contains lines: Line[]
    entity Line { qty: int }
    create open() { emit Opened { log: id } }
    operation go() { for l in lines { emit ${event} { log: id } } }
    apply(e: Opened) { name := "" }
    apply(e: Added) { lines += Line { qty: 1 } }
    apply(e: Named) { name := "n" }
  }
} } api A has routes(of: D) }
language Domain { term Log { plural: Logs } }`;
    const refused = async (event: string) => {
      const { model: ast } = await parseString(src(event), { validate: true });
      return validateLoomModel(enrichLoomModel(lowerModel(ast)))
        .filter((d) => d.code === "loom.for-changes-list")
        .map((d) => d.message);
    };
    expect(await refused("Named")).toEqual([]);
    const [message] = await refused("Added");
    expect(message).toContain("emits 'Added'");
  });

  it("stands in the fold of an event, over the event's list or the row's own", async () => {
    const src = (fold: string, platform = "node") => `
system S { subdomain D { context C has handlers {
  valueObject Item { sku: string  qty: int }
  event Placed { order: Order id  items: Item[] }
  aggregate Order persistedAs: eventLog {
    total: int  contains lines: Line[]
    entity Line { sku: string  qty: int }
    create place(items: Item[]) { emit Placed { order: id, items: items } }
    apply(e: Placed) { total := 0  ${fold} }
  }
} } api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: eventLog, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000 } }
language Domain { term Order { plural: Orders } }`;
    const found = async (fold: string, platform?: string) => {
      const { model: ast, diagnostics } = await parseString(src(fold, platform), {
        validate: true,
      });
      const first = diagnostics.filter((d) => d.severity === 1).map((d) => d.code);
      if (first.length > 0) return first;
      return validateLoomModel(enrichLoomModel(lowerModel(ast)))
        .filter((d) => d.severity === "error")
        .map((d) => d.code);
    };
    const build = "for i in e.items { lines += Line { sku: i.sku, qty: i.qty }  total += i.qty }";
    expect(await found(build)).toEqual([]);
    expect(await found("for l in lines { l.qty := 0 }")).toEqual([]);
    // The rules of a fold hold inside the loop, and those of a loop inside the fold.
    expect(await found("for i in e.items { emit Placed { order: id, items: [] } }")).toEqual([
      "loom.applier-emits",
    ]);
    expect(await found("for e in e.items { total += e.qty }")).toEqual(["loom.duplicate-let"]);
    expect(await found("for i in e.items { return i.sku }")).toContain("loom.applier-stmt-invalid");
    expect(await found("for l in lines { lines -= l }")).toEqual(["loom.for-changes-list"]);
    expect(await found("for i in e.items { i.qty := 0 }")).toContain(
      "loom.assign-into-value-object",
    );
    expect(await found(build, "python")).toEqual(["loom.target-frozen-unsupported"]);
  });

  it("stands in no other domain body", async () => {
    for (const member of [
      'function first(ys: string[]): string { for y in ys { return y } return "" }',
      "create make(name: string) { for t in tags { name := t } }",
      "destroy { for t in tags { name := t } }",
    ])
      expect(await codes("name := name", member)).toContain("loom.for-placement");
  });

  it("is refused on a frozen backend", async () => {
    const found = await errors("for x in xs { name := x }", "", "python");
    expect(found.map((e) => e.code)).toEqual(["loom.target-frozen-unsupported"]);
    expect(found[0]!.message).toContain("operation 'Order.go' uses `for` over a held list");
  });
});
