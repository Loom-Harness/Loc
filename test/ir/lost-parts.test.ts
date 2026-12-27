// A write through a reference whose part the body has taken out (`lost-parts.ts`).

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

async function lost(op: string): Promise<number> {
  const loom = await buildLoomModel(`
system S { subdomain D { context C {
  aggregate Order {
    name: string
    contains lines: Line[]  contains bill: Bill?
    entity Line { qty: int  tag: string  contains marks: Mark[] }
    entity Mark { label: string }
    entity Bill { city: string  contains notes: Note[] }
    entity Note { text: string }
    operation go(line: Line id, mark: Mark id, note: Note id, n: int) {
      let l = lines.get(line)
      ${op}
    }
  }
} } }`);
  return validateLoomModel(loom).filter((d) => d.code === "loom.part-write-lost").length;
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
    ["an item added to it", "lines -= l  l.marks += Mark { label: name }"],
  ])("is refused: %s", async (_, op) => {
    expect(await lost(op)).toBe(1);
  });

  it.each([
    ["before it leaves", "l.qty := 1  lines -= l"],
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
