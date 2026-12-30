// A paged read's param (a criterion a paged queryHandler runs, read through the
// synthesised `findAllBy<Criterion>` method) that shares a name with one of the paged method's own
// bookkeeping locals (`offset`, `total`, `totalPages`, `items`, the sort
// whitelist, the in-memory `matched` list, …).
//
// Every node repository builder declared those locals in the same function
// scope as the find's params, so `find byTotal(total: int): X?` emitted
//
//     async byTotal(total: number, page: number, …) {
//       …
//       const total = Number(countRows[0]?.value ?? 0);
//
// — TS2300 "Duplicate identifier 'total'" in the generated project, on every
// saving shape (relational / embedded / document / event-log) and on both
// persistence adapters (drizzle / mikroorm), with `ddd parse` clean.  The fix
// renames the METHOD's local on collision (`__total`), so the param — the
// route's query field and what the `where` reads — keeps its name, and a find
// with no collision emits byte-identical output.
//
// The same holds for the `run<Retrieval>` method a non-paged read calls
// (`query`, `rootRows`, `rootIds`, `result`, the document load's `rows`, and its
// trailing call-site `page?` parameter), on every saving shape and adapter.
//
// The oracle is the binder (`unboundSymbols` reads TS2300/2451 off a real
// `ts.createProgram` over the emitted files), not a text match: a text match
// would have to know every local of every builder in advance.

import { beforeAll, describe, expect, it } from "vitest";
import {
  pagedEnvelopeLiteral,
  pagedLocalNames,
} from "../../../src/generator/typescript/paged-locals.js";
import {
  assertNodeTypesAvailable,
  formatUnbound,
  honoProjectDirs,
  unboundSymbols,
} from "../../_helpers/emitted-binding.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SOURCE = (persistence: string) => `
system PagedLocals {
  subdomain S {
    context C has handlers {
      aggregate Order has crud {
        code: string  region: string  offset: int  total: int  totalPages: int  items: int
      }
      criterion OrderPlain(region: string) of Order = this.region == region
      query PageOrderPlain { region: string }
      queryHandler PageOrderPlain(q: PageOrderPlain): Order paged { let r = Order.all(OrderPlain(q.region))  return r }
      criterion OrderByOffset(offset: int) of Order = this.offset == offset
      query PageOrderByOffset { offset: int }
      queryHandler PageOrderByOffset(q: PageOrderByOffset): Order paged { let r = Order.all(OrderByOffset(q.offset))  return r }
      criterion OrderByTotal(total: int, totalPages: int) of Order = this.total == total and this.totalPages == totalPages
      query PageOrderByTotal { total: int  totalPages: int }
      queryHandler PageOrderByTotal(q: PageOrderByTotal): Order paged { let r = Order.all(OrderByTotal(q.total, q.totalPages))  return r }
      criterion OrderByItems(items: int, countRows: int, rootRows: int, sortColumns: string, sortColumn: string, orderBy: string) of Order = this.items == items and this.region == sortColumn
      query PageOrderByItems { items: int  countRows: int  rootRows: int  sortColumns: string  sortColumn: string  orderBy: string }
      queryHandler PageOrderByItems(q: PageOrderByItems): Order paged { let r = Order.all(OrderByItems(q.items, q.countRows, q.rootRows, q.sortColumns, q.sortColumn, q.orderBy))  return r }
      criterion OrderRun(query: int, result: int, rootRows: int, rootIds: int, page: int) of Order = this.items == query and this.total == result and this.offset == rootRows and this.totalPages == rootIds and this.items == page
      query RunOrder { query: int  result: int  rootRows: int  rootIds: int  page: int }
      queryHandler RunOrder(q: RunOrder): Order[] { let r = Order.all(OrderRun(q.query, q.result, q.rootRows, q.rootIds, q.page))  return r }
      query OneOrder { query: int  result: int  rootRows: int  rootIds: int  page: int }
      queryHandler OneOrder(q: OneOrder): Order? { let r = Order.find(OrderRun(q.query, q.result, q.rootRows, q.rootIds, q.page))  return r }
      aggregate Basket has crud {
        n: int
        contains lines: BasketLine[]
        entity BasketLine { sku: string }
      }
      criterion BasketRun(query: int, result: int, rootRows: int, rootIds: int, page: int) of Basket = this.n == query and this.n == result and this.n == rootRows and this.n == rootIds and this.n == page
      query RunBasket { query: int  result: int  rootRows: int  rootIds: int  page: int }
      queryHandler RunBasket(q: RunBasket): Basket[] { let r = Basket.all(BasketRun(q.query, q.result, q.rootRows, q.rootIds, q.page))  return r }
      criterion BasketPaged(query: int, result: int, rootRows: int, rootIds: int) of Basket = this.n == query and this.n == result and this.n == rootRows and this.n == rootIds
      query PageBasket { query: int  result: int  rootRows: int  rootIds: int }
      queryHandler PageBasket(q: PageBasket): Basket paged { let r = Basket.all(BasketPaged(q.query, q.result, q.rootRows, q.rootIds))  return r }
      criterion OrderBySort(sortable: string, sortField: string, orderBy: string, total: int, items: int) of Order = this.code == sortable and this.region == sortField and this.total == total
      query PageOrderBySort { sortable: string  sortField: string  orderBy: string  total: int  items: int }
      queryHandler PageOrderBySort(q: PageOrderBySort): Order paged { let r = Order.all(OrderBySort(q.sortable, q.sortField, q.orderBy, q.total, q.items))  return r }
      aggregate Doc has crud { total: int  offset: int }
      criterion DocByTotal(total: int, offset: int, totalPages: int, items: int, matched: int) of Doc = this.total == total and this.offset == offset
      query PageDocByTotal { total: int  offset: int  totalPages: int  items: int  matched: int }
      queryHandler PageDocByTotal(q: PageDocByTotal): Doc paged { let r = Doc.all(DocByTotal(q.total, q.offset, q.totalPages, q.items, q.matched))  return r }
      criterion DocRun(query: int, result: int, rootRows: int, rootIds: int, page: int, rows: int) of Doc = this.total == query and this.offset == result and this.total == rootRows and this.total == rootIds and this.total == page and this.total == rows
      query RunDoc { query: int  result: int  rootRows: int  rootIds: int  page: int  rows: int }
      queryHandler RunDoc(q: RunDoc): Doc[] { let r = Doc.all(DocRun(q.query, q.result, q.rootRows, q.rootIds, q.page, q.rows))  return r }
      aggregate Emb has crud {
        total: int  offset: int
        contains lines: Line[]
        entity Line { sku: string }
      }
      criterion EmbByTotal(total: int, offset: int, totalPages: int, items: int, countRows: int) of Emb = this.total == total and this.offset == offset
      query PageEmbByTotal { total: int  offset: int  totalPages: int  items: int  countRows: int }
      queryHandler PageEmbByTotal(q: PageEmbByTotal): Emb paged { let r = Emb.all(EmbByTotal(q.total, q.offset, q.totalPages, q.items, q.countRows))  return r }
      criterion EmbRun(query: int, result: int, rootRows: int, rootIds: int, page: int) of Emb = this.total == query and this.offset == result and this.total == rootRows and this.total == rootIds and this.total == page
      query RunEmb { query: int  result: int  rootRows: int  rootIds: int  page: int }
      queryHandler RunEmb(q: RunEmb): Emb[] { let r = Emb.all(EmbRun(q.query, q.result, q.rootRows, q.rootIds, q.page))  return r }
      aggregate Account persistedAs: eventLog {
        owner: string
        balance: int
        create() { emit AccountOpened { accountRef: id, owner: "x" } }
        apply(e: AccountOpened) { owner := e.owner  balance := 0 }
      }
      event AccountOpened { accountRef: Account id, owner: string }
      criterion AccountByOwner(owner: string, total: int, offset: int, totalPages: int, items: int, matched: int) of Account = this.owner == owner and this.balance == total
      query PageAccountByOwner { owner: string  total: int  offset: int  totalPages: int  items: int  matched: int }
      queryHandler PageAccountByOwner(q: PageAccountByOwner): Account paged { let r = Account.all(AccountByOwner(q.owner, q.total, q.offset, q.totalPages, q.items, q.matched))  return r }
      criterion AccountRun(query: int, result: int, rootRows: int, rootIds: int, page: int, rows: int, all: int) of Account = this.balance == query and this.balance == result and this.balance == rootRows and this.balance == rootIds and this.balance == page and this.balance == rows and this.balance == all
      query RunAccount { query: int  result: int  rootRows: int  rootIds: int  page: int  rows: int  all: int }
      queryHandler RunAccount(q: RunAccount): Account[] { let r = Account.all(AccountRun(q.query, q.result, q.rootRows, q.rootIds, q.page, q.rows, q.all))  return r }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, shape: { Doc: document, Emb: embedded } }
  resource lg { for: C, kind: eventLog, use: pg }
  deployable d {
    platform: node${persistence}
    contexts: [C]
    dataSources: [st, lg]
    serves: A
    port: 4000
  }
}`;

describe("pagedLocalNames", () => {
  it("is the identity when no param collides", () => {
    expect(pagedLocalNames(["total", "items"] as const, ["region"])).toEqual({
      total: "total",
      items: "items",
    });
  });
  it("renames only the colliding local, past every taken name", () => {
    expect(pagedLocalNames(["total", "items"] as const, ["total", "__total"])).toEqual({
      total: "___total",
      items: "items",
    });
  });
  it("keeps the envelope shorthand unless a value moved", () => {
    expect(pagedEnvelopeLiteral({ items: "items", total: "total", totalPages: "totalPages" })).toBe(
      "{ items, page, pageSize, total, totalPages }",
    );
    expect(pagedEnvelopeLiteral({ items: "[]", total: "__total", totalPages: "totalPages" })).toBe(
      "{ items: [], page, pageSize, total: __total, totalPages }",
    );
  });
});

for (const [label, persistence] of [
  ["drizzle (default)", ""],
  ["mikroorm", " { persistence: mikroorm }"],
] as const) {
  describe(`node paged read locals step aside for same-named params — ${label}`, () => {
    let files: Map<string, string>;
    beforeAll(async () => {
      files = await generateSystemFiles(SOURCE(persistence));
    });

    it("emits no duplicate identifier in any repository", () => {
      assertNodeTypesAvailable();
      const dirs = honoProjectDirs(files);
      expect(dirs).toEqual(["d"]);
      const dup = unboundSymbols(files, "d").filter((f) => f.file.endsWith(".repository.ts"));
      expect(dup, formatUnbound(dup)).toEqual([]);
    });

    it("keeps the param name and renames the local, envelope keys unchanged", () => {
      const order = files.get("d/c/order.repository.ts")!;
      expect(order).toContain("async pageOrderByTotal(total: number, totalPages: number,");
      expect(order).toContain("total: total2, totalPages: totalPages2 }");
      // A find with no collision is untouched (byte-identity for every model
      // that never names a param after a local).
      const plain = order.slice(
        order.indexOf("async pageOrderPlain("),
        order.indexOf("async pageOrderByOffset("),
      );
      expect(plain).toContain("return { items, page, pageSize, total, totalPages };");
      expect(plain).not.toContain("__");
    });

    it("renames a run method's call-site page and locals, never its params", () => {
      const order = files.get("d/c/order.repository.ts")!;
      const run = order.slice(order.indexOf("async findOrderRun("));
      expect(run).toMatch(
        /^async findOrderRun\(query: number, result: number, rootRows: number, rootIds: number, page: number, page2\?: \{/,
      );
      // No collision: the run method keeps its plain names.
      const plainRun = order.slice(order.indexOf("async findOrderPlain("));
      expect(plainRun).toMatch(/^async findOrderPlain\(region: string, page\?: \{/);
    });
  });
}
