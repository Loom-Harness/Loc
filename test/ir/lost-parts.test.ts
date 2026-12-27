// A write through a reference whose part the body has taken out (`lost-parts.ts`).

import { describe, expect, it } from "vitest";
import { heldWrites } from "../../src/ir/plan/lost-parts.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

const modelOf = (op: string) =>
  buildLoomModel(`
system S { subdomain D { context C {
  aggregate Order {
    name: string
    contains lines: Line[]  contains bill: Bill?  contains others: Other[]
    entity Line { qty: int  tag: string  contains marks: Mark[] }
    entity Mark { label: string }
    entity Bill { city: string  contains notes: Note[] }
    entity Other { n: int }
    entity Note { text: string }
    operation go(line: Line id, mark: Mark id, note: Note id, n: int) {
      let l = lines.get(line)
      ${op}
    }
    private operation prune() { lines := lines.where(x => x.qty > 0) }
    private operation tidy() { rename()  prune() }
    private operation rename() { name := "x" }
    function big(of: int): bool = of > 1
  }
} } }`);

async function lost(op: string): Promise<number> {
  return validateLoomModel(await modelOf(op)).filter((d) => d.code === "loom.part-write-lost")
    .length;
}

describe("a write through a part that has left", () => {
  it.each([
    ["taken out", "lines -= l  l.qty := 1"],
    ["taken out under another name", "let same = l  lines -= same  l.qty := 1"],
    ["the list emptied", "lines := []  l.qty := 1"],
    ["the list replaced", 'lines := [Line { qty: 1, tag: "", marks: [] }]  l.qty := 1'],
    ["taken out in one branch", "if n > 0 { lines -= l }  l.qty := 1"],
    ["a part inside it", "let m = l.marks.get(mark)  lines -= l  m.label := name"],
    ["its own list replaced", "let m = l.marks.get(mark)  l.marks := []  m.label := name"],
    [
      "the part around it replaced",
      'if bill != null { let t = bill.notes.get(note)  bill := Bill { city: "x", notes: [] }  t.text := name }',
    ],
    [
      "taken out in an earlier turn of a loop",
      "for o in lines.where(x => x.qty > 0) { l.qty := 1  lines -= l }",
    ],
    [
      "taken out in a loop before",
      "for o in lines.where(x => x.qty > 0) { lines -= l }  l.qty := 1",
    ],
    ["an item added to it", "lines -= l  l.marks += Mark { label: name }"],
  ])("is refused: %s", async (_, op) => {
    expect(await lost(op)).toBe(1);
  });

  it.each([
    ["before it leaves", "l.qty := 1  lines -= l"],
    [
      "selected in each turn",
      "for o in lines.where(x => x.qty > 0) { let k = lines.get(line)  k.qty := 1  lines -= k }",
    ],
    ["another part", "let o = lines.where(x => x.qty > 0).first  lines -= o  l.qty := 1"],
    [
      "a value read off it removed elsewhere",
      "lines := lines.where(x => x.tag != l.tag)  l.qty := 1",
    ],
    ["the list made from itself", "lines := lines.where(x => x.qty > 0)  l.qty := 1"],
    ["the list replaced by one that holds it", "lines := [l]  l.qty := 1"],
    ["taken out where the body ended", "if n > 0 { lines -= l } else { l.qty := 1 }"],
    [
      "selected again after",
      'lines := []  lines += Line { qty: 1, tag: "", marks: [] }  let k = lines.get(line)  k.qty := 1',
    ],
  ])("is legal: %s", async (_, op) => {
    expect(await lost(op)).toBe(0);
  });
});

/** How many writes ask the list for their part when they run. */
async function held(op: string): Promise<number> {
  const agg = allContexts(await modelOf(op))[0]!.aggregates[0]!;
  return heldWrites(agg, agg.operations.find((o) => o.name === "go")!.statements).size;
}

describe("a write whose part may have left asks for it when it runs", () => {
  it.each([
    ["after a `where`", "lines := lines.where(x => x.qty > 0)  l.qty := 1", 1],
    ["each write after it", "lines := lines.where(x => x.qty > 0)  l.qty := 1  l.tag := name", 2],
    ["after an operation that removes parts", "prune()  l.qty := 1", 1],
    ["after one that calls such an operation", "tidy()  l.qty := 1", 1],
    ["a part inside it", "let m = l.marks.get(mark)  prune()  m.label := name", 1],
    ["in one branch", "if n > 0 { prune() }  l.qty := 1", 1],
    ["in an earlier turn of a loop", "for o in others { l.qty := 1  prune() }", 1],
    [
      "a part a loop walks, after the part around it may have left",
      "for m in l.marks { prune()  m.label := name }",
      1,
    ],
    ["not a part a loop walks", "for o in lines { o.qty := 1 }", 0],
    [
      "after the part was taken out through another reference",
      "let y = lines.get(line)  lines -= y  l.qty := 1",
      1,
    ],
    ["after a selected part was taken out", "lines -= lines.first  l.qty := 1", 1],
    ["not after an item left another list", "l.marks -= l.marks.first  l.qty := 1", 0],
    ["not before it", "l.qty := 1  prune()", 0],
    ["not after an operation that removes none", "rename()  l.qty := 1", 0],
    ["not after a function", "if big(n) { name := name }  l.qty := 1", 0],
    ["not through a reference selected after", "prune()  let k = lines.get(line)  k.qty := 1", 0],
    [
      "not after another list changed",
      'lines += Line { qty: 1, tag: "", marks: [] }  l.qty := 1',
      0,
    ],
  ])("%s", async (_, op, n) => {
    expect(await held(op)).toBe(n);
  });
});
