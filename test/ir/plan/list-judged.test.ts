// Which operations decide something by the parts and lists of their aggregate
// (`src/ir/plan/list-judged.ts`).  That their save is refused on a row somebody saved since
// runs on a real Postgres: `test/behavioral/parallel-appends.mjs`.

import { expect, it } from "vitest";
import { destroyGates } from "../../../src/generator/typescript/gates-builder.js";
import {
  destroyJudgesByLists,
  judgesByLists,
  plainFieldGroups,
  rowsReadByLists,
} from "../../../src/ir/plan/list-judged.js";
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
    limit: int = 9
    opens: int = 1
    closes: int = 2
    invariant within: total <= limit
    invariant ordered: opens < closes
    operation raise(to: int) { limit := to }
    operation reopen(at: int) { opens := at }
    destroy requires lines.count == 0 { }
    operation shrink(to: int) { capacity := to }
    operation rename(to: string) { title := to }
    operation count(by: int) { total := total + by }
  }
  aggregate Plain { name: string  destroy { } }
  command Seal { cart: Cart id  other: Cart id }
  commandHandler Seal(c: Seal) {
    let read = Cart.get(c.cart)
    let unread = Cart.get(c.other)
    if read.size == 0 { read.rename("x") }
    unread.rename(unread.title)
  }
} } }
language D { term Cart { plural: Carts } term Plain { plural: Plains } term Line { plural: Lines } }
`;

const context = async () => (await buildLoomModel(MODEL)).systems[0]!.subdomains[0]!.contexts[0]!;
const named = async (name: string) => (await context()).aggregates.find((a) => a.name === name)!;

it("an operation that reads one by any way, or assigns what an invariant ties to one or to a total", async () => {
  const agg = await named("Cart");
  const judging = agg.operations.filter((op) => judgesByLists(agg, op)).map((op) => op.name);
  expect(judging).toEqual([
    "sum",
    "viaDerived",
    "viaFunction",
    "viaCall",
    "inBranch",
    "gated",
    "raise",
    "shrink",
    "count",
  ]);
});

it("a destroy whose rule reads one", async () => {
  const judges = async (name: string) => {
    const agg = await named(name);
    return destroyJudgesByLists(agg, destroyGates(agg).early.concat(destroyGates(agg).late));
  };
  expect([await judges("Cart"), await judges("Plain")]).toEqual([true, false]);
});

it("a handler that reads one of a row, by the name it gives the row", async () => {
  const ctx = await context();
  const seal = ctx.commandHandlers.find((h) => h.name === "Seal")!;
  expect([...rowsReadByLists(seal.statements, ctx.aggregates)]).toEqual(["read"]);
});

it("ties the plain fields of an invariant, but not one kept in step with the parts", async () => {
  const groups = plainFieldGroups(await named("Cart")).map((g) => g.map((f) => f.name));
  expect(groups).toEqual([["title"], ["total"], ["capacity"], ["limit"], ["opens", "closes"]]);
});
