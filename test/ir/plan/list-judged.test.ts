// Which operations decide something by the parts and lists of their aggregate
// (`src/ir/plan/list-judged.ts`).  That their save is refused on a row somebody saved since
// runs on a real Postgres: `test/behavioral/parallel-appends.mjs`.

import { expect, it } from "vitest";
import { judgesByLists } from "../../../src/ir/plan/list-judged.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const MODEL = `
system S { subdomain D { context C {
  aggregate Cart {
    title: string
    total: int = 0
    capacity: int = 9
    tags: string[]
    contains lines: Line[]
    entity Line { price: int }
    derived size: int = lines.count
    function roomy(): bool = size < 3
    invariant fits: lines.count <= capacity
    operation sum() { total := lines.sum(l => l.price) }
    operation viaDerived() { total := size }
    operation viaFunction() { precondition roomy()  title := "x" }
    operation viaCall() { sum() }
    operation inBranch(full: bool) { if full { total := tags.count } }
    operation gated() when lines.count > 0 { title := "x" }
    operation shrink(to: int) { capacity := to }
    operation rename(to: string) { title := to }
    operation count(by: int) { total := total + by }
  }
} } }
language D { term Cart { plural: Carts } term Line { plural: Lines } }
`;

it("are those that read one, by any way, and those that assign a field an invariant ties to one", async () => {
  const loom = await buildLoomModel(MODEL);
  const agg = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
    (a) => a.name === "Cart",
  )!;
  const judging = agg.operations.filter((op) => judgesByLists(agg, op)).map((op) => op.name);
  expect(judging).toEqual([
    "sum",
    "viaDerived",
    "viaFunction",
    "viaCall",
    "inBranch",
    "gated",
    "shrink",
  ]);
});
