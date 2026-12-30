// A body changes a contained part in place through a reference to it: its path from
// `this` (`bill.city := t`), or a `let` bound to one part of a list by its id
// (`let l = lines.get(id)`).

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (op: string, more = "") => `
system S { subdomain D { context C {
  aggregate Order has crud {
    name: string
    contains lines: Line[]
    contains bill: Bill?
    entity Line { qty: int  note: string?  contains marks: Mark[]  contains box: Box?  derived twice: int = qty * 2 }
    entity Mark { label: string  tags: string[] }
    entity Box { width: int  contains lid: Lid? }
    entity Lid { color: string }
    entity Bill { city: string }
    operation other() { bill := null }
    operation go(line: Line id, mark: Mark id, order: Order id, t: string, n: int) { ${op} }
    ${more}
  }
} } }
language Domain { term Order { plural: Orders } }`;

const errors = async (op: string, more?: string) =>
  (await parseString(model(op, more), { validate: true })).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: d.code, message: d.message }));
const codes = async (op: string, more?: string) => (await errors(op, more)).map((e) => e.code);

const L = "let l = lines.get(line) ";

describe("a write into a contained part", () => {
  it.each([
    ["a list's part, by its id", `${L} l.qty := n`],
    ["the same, through `this`", "let l = this.lines.get(line)  l.qty := n"],
    ["an optional field", `${L} l.note := null`],
    [
      "a part inside a part",
      `${L} let m = l.marks.get(mark)  m.label := t  m.tags += t  m.tags -= t`,
    ],
    ["a list of parts inside a part", `${L} l.marks += Mark { label: t, tags: [] }`],
    ["a single part inside one", `${L} if l.box != null { l.box.width := n }`],
    ["two levels of them", `${L} if l.box != null and l.box.lid != null { l.box.lid.color := t }`],
    ["a single part, after a test", "if bill != null { bill.city := t }"],
    ["the same, after a precondition", "precondition bill != null  bill.city := t"],
    [
      "the member a local hides",
      "let bill = lines.get(line)  if this.bill != null { this.bill.city := t }  name := `x${bill.qty}`",
    ],
    ["a read between the test and the write", `precondition bill != null  ${L} bill.city := t`],
  ])("is legal: %s", async (_, op) => {
    expect(await errors(op)).toEqual([]);
  });

  it.each([
    [
      "a selection",
      "let l = lines.where(x => x.id == line).first  l.qty := n",
      "loom.assign-through-local",
    ],
    ["a selection's part", "let l = lines.first  l.qty := n", "loom.assign-through-local"],
    ["a local over a single part", "let b = bill  b.city := t", "loom.assign-through-local"],
    [
      "a match's binding",
      "match bill { Bill b => { b.city := t } else => { name := t } }",
      "loom.assign-through-local",
    ],
    ["an untested single part", "bill.city := t", "loom.nullable-receiver"],
    ["an untested part inside one", `${L} l.box.width := n`, "loom.nullable-receiver"],
    [
      "a test an operation may have undone",
      "precondition bill != null  other()  bill.city := t",
      "loom.nullable-receiver",
    ],
    [
      "a test the same part's other name undid",
      `${L} let m = lines.get(line)  if l.note != null { m.note := null  name := l.note }`,
      "loom.assign-type-mismatch",
    ],
    [
      "the same, on a part inside",
      `${L} let m = lines.get(line)  if l.box != null { m.box := null  l.box.width := n }`,
      "loom.nullable-receiver",
    ],
    [
      "a local that hides a member",
      "precondition bill != null  let bill = lines.get(line)  bill.qty := n",
      "loom.assign-through-local",
    ],
    ["a wrong type", `${L} l.qty := t`, "loom.assign-type-mismatch"],
    ["the reference itself", `${L} l := lines.get(line)`, "loom.assign-to-local"],
  ])("is refused through %s", async (_, op, code) => {
    expect(await codes(op)).toEqual([code]);
  });

  it("names the way that works", async () => {
    const [picked] = await errors("let l = lines.first  l.qty := n");
    expect(picked!.message).toContain("`let l = lines.get(id)  l.qty := q`");
    const [untested] = await errors("bill.city := t");
    expect(untested!.message).toContain("`if bill != null { … }`");
  });

  it("does not reach a part's derived value or its id", async () => {
    expect(await codes(`${L} l.twice := n`)).toEqual(["loom.assign-to-derived"]);
    expect(await codes(`${L} l.id := line`)).toEqual(["loom.assign-to-id"]);
    expect(await codes("this.id := order")).toEqual(["loom.assign-to-id"]);
  });
});

describe("`<containment>.get(id)`", () => {
  it.each([
    ["another aggregate's id", "let l = lines.get(order)  name := t", "loom.call-arg-type"],
    ["another part's id", "let l = lines.get(mark)  name := t", "loom.call-arg-type"],
    ["no id", "let l = lines.get()  name := t", "loom.call-arg-count"],
    [
      "a list made from the parts",
      "let l = lines.where(x => x.qty > 0).get(line)  name := t",
      "loom.part-get-placement",
    ],
  ])("refuses %s", async (_, op, code) => {
    expect(await codes(op)).toContain(code);
  });

  it("stands only in a body that may change the part", async () => {
    expect(await codes("name := t", "function find(l: Line id): int = lines.get(l).qty")).toContain(
      "loom.part-get-placement",
    );
  });
});
