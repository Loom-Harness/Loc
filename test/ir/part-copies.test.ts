// Which stores of a part take a copy (`src/ir/plan/part-copies.ts`).  The copies
// themselves, and their ids, run in `test/fixtures/corpus/part-writes.ddd`; what is
// here is the part that keeps its id because the body built it, and every order of
// stores that decides it.

import { describe, expect, it } from "vitest";
import { withPartCopies } from "../../src/ir/plan/part-copies.js";
import type { ExprIR, StmtIR } from "../../src/ir/types/loom-ir.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { walkStmtExprsDeep } from "../../src/ir/util/walk.js";
import { PART_COPY } from "../../src/util/collection-ops.js";
import { buildLoomModel } from "../_helpers/index.js";

async function copies(op: string, first = "let r = lines.get(line)"): Promise<number> {
  const loom = await buildLoomModel(`
system S { subdomain D { context C {
  event Added { order: Order id  line: Line id }
  aggregate Order {
    name: string
    contains lines: Line[]  contains others: Line[]  contains main: Line?  contains box: Box?
    entity Line { qty: int }
    entity Box { contains inner: Line? }
    function made(q: int): Line = Line { qty: q }
    function spare(): Line = others.first
    operation go(line: Line id, n: int) { ${first}  ${op} }
  }
} } }`);
  const agg = allContexts(loom)[0]!.aggregates[0]!;
  const body = agg.operations.find((o) => o.name === "go")!.statements;
  let found = 0;
  const see = (e: ExprIR): void => {
    if (e.kind === "method-call" && e.member === PART_COPY) found++;
  };
  for (const s of withPartCopies(agg, body) as StmtIR[]) walkStmtExprsDeep(s, see);
  return found;
}

describe("a store of a part takes a copy", () => {
  it.each([
    ["of a stored part put elsewhere", "others += r", 1],
    ["of a stored part put in its own list again", "lines += r", 1],
    ["of the same, as `list + item`", "lines := lines + r", 1],
    ["of what stays where it is: none", "lines := lines.where(x => x.qty > 0)", 0],
    ["of a part written in place: none", "lines += Line { qty: 1 }", 0],
    [
      "of a built part stored once: none",
      "let b = Line { qty: 1 }  lines += b  emit Added { order: id, line: b.id }",
      0,
    ],
    [
      "of a built part stored twice: the second",
      "let b = Line { qty: 1 }  lines += b  others += b",
      1,
    ],
    [
      "of a built part under two names",
      "let b = Line { qty: 1 }  let c = b  lines += b  others += c",
      1,
    ],
    ["of a part a function builds: none", "let b = made(n)  lines += b", 0],
    ["of a part a function picks", "let b = spare()  lines += b", 1],
    ["of one built or stored", "let b = n > 0 ? Line { qty: 1 } : r  others += b", 1],
    [
      "of a built part one of two branches stores: none",
      "let b = Line { qty: 1 }  if n > 0 { lines += b } else { others += b }",
      0,
    ],
    [
      "of a built part a branch may have stored",
      "let b = Line { qty: 1 }  if n > 0 { lines += b }  others += b",
      1,
    ],
    [
      "of a part built in each turn of a loop: none",
      "for x in others { let b = Line { qty: x.qty }  lines += b }",
      0,
    ],
    ["of a part built before a loop", "let b = Line { qty: 1 }  for x in others { lines += b }", 1],
    ["of each part a loop walks", "for x in others { lines += x }", 1],
    [
      "of a part taken out of a built one",
      "let b = Box { inner: Line { qty: 1 } }  box := b  if b.inner != null { main := b.inner }",
      1,
    ],
  ])("%s", async (_, op, n) => {
    expect(await copies(op)).toBe(n);
  });

  // Two rows of one table cannot have one id, whether or not a body changes the part.
  it.each([
    ["put in a second place", "main := others.first", 1],
    ["in a part built around it", "box := Box { inner: main }", 1],
    ["what stays where it is: none", "lines := lines.where(x => x.qty > 0)", 0],
  ])("where no body changes or selects a part: %s", async (_, op, n) => {
    expect(await copies(op, "")).toBe(n);
  });
});
