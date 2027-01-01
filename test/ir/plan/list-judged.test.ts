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
    fee: int = 0
    operation add(price: int, called: string) { lines += Line { price: price }  total := total + price  title := called }
    operation charge() { fee := total * 2 }
    operation closeIf() { precondition total == 0  opens := 0 }
    operation refee(to: int) { fee := to }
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
  criterion Without(tag: string) of Cart = not this.tags.contains(tag)
  criterion Called(title: string) of Cart = this.title == title
  command Sweep { tag: string }
  commandHandler Sweep(c: Sweep) {
    let bare = Cart.all(Without(c.tag))
    for b in bare { b.rename("x") }
    let same = Cart.all(Called(c.tag))
    for s in same { s.rename("x") }
    if let one = Cart.find(Without(c.tag)) { one.rename("x") }
  }
  command Settle { cart: Cart id }
  commandHandler Settle(c: Settle) { let t = Cart.get(c.cart)  if t.total == 0 { t.rename("x") } }
} } }
language D { term Cart { plural: Carts } term Plain { plural: Plains } term Line { plural: Lines } }
`;

const context = async () => (await buildLoomModel(MODEL)).systems[0]!.subdomains[0]!.contexts[0]!;
const named = async (name: string) => (await context()).aggregates.find((a) => a.name === name)!;

it("an operation that reads one by any way, or assigns what an invariant ties to one or to a total", async () => {
  const agg = await named("Cart");
  const judging = agg.operations.filter((op) => judgesByLists(agg, op)).map((op) => op.name);
  expect(judging.sort()).toEqual([
    "add",
    "charge",
    "closeIf",
    "count",
    "gated",
    "inBranch",
    "raise",
    "shrink",
    "sum",
    "viaCall",
    "viaDerived",
    "viaFunction",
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
  expect([...rowsReadByLists(seal.statements, ctx)]).toEqual(["read"]);
});

it("a handler that reads a stored total, or found the row by a query over a list", async () => {
  const ctx = await context();
  const rows = (name: string) =>
    [...rowsReadByLists(ctx.commandHandlers.find((h) => h.name === name)!.statements, ctx)].sort();
  expect(rows("Settle")).toEqual(["t"]);
  expect(rows("Sweep")).toEqual(["b", "bare", "one"]);
});

it("ties the plain fields of an invariant, but not one kept in step with the parts", async () => {
  const groups = plainFieldGroups(await named("Cart")).map((g) => g.map((f) => f.name));
  expect(groups).toEqual([
    ["title"],
    ["total"],
    ["capacity"],
    ["limit"],
    ["opens", "closes"],
    ["fee"],
  ]);
});
