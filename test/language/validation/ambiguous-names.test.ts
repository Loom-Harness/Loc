// A name written outside the contexts that declare it (`loom.ambiguous-name`): the
// argument of a macro, and the id a page takes.  The enclosing context's declaration
// comes first; of two in other contexts neither is meant.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isApi } from "../../../src/language/generated/ast.js";
import { parseString } from "../../_helpers/parse.js";

const NAMESAKE = `subdomain Other { context Zoo has handlers {
    aggregate Item is optimisticallyConcurrent, has crud { zz: string }
  } }`;

const model = (o: { of?: string; page?: string; other?: "first" | "last" }): string => `system S {
  ${o.other === "first" ? NAMESAKE : ""}
  subdomain Shop {
    context Sales has handlers, getHandler(of: Item, key: "sku") {
      aggregate Item is optimisticallyConcurrent, has crud { sku: string  unique (sku) }
    }
  }
  ${o.other === "last" ? NAMESAKE : ""}
  api ShopApi has routes(of: Shop), getRoute(of: ${o.of ?? "Item"}, key: "sku")
  storage pg { type: postgres }
  resource sales { for: Sales, kind: state, use: pg }
  deployable api { platform: node, contexts: [Sales], resources: [sales], serves: ShopApi, port: 4000 }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web { ShopApi: api }, port: 4001 }
  ui Web has pages(of: [ShopApi]) {
    page Look(id: ${o.page ?? "Item"} id) { route: "/look/:id"  body: Text { "x" } }
  }
}
language Domain { term Item { plural: Items } }`;

const errors = async (source: string): Promise<string[]> =>
  (await parseString(source, { validate: true })).errors;

const HOMES = { first: "`Zoo.Item` or `Sales.Item`", last: "`Sales.Item` or `Zoo.Item`" };

describe("a name two contexts declare, written outside both", () => {
  it("means the one declaration while there is one", async () => {
    expect(await errors(model({}))).toEqual([]);
  });

  it.each(["first", "last"] as const)("is refused with both spellings (%s)", async (other) => {
    const refused = expect.stringContaining(`Name the context: ${HOMES[other]}`);
    expect(await errors(model({ other, page: "Sales.Item" }))).toEqual([refused]);
    expect(await errors(model({ other, of: "Sales.Item" }))).toEqual([refused]);
  });

  it.each(["first", "last"] as const)("is accepted with its context (%s)", async (other) => {
    // `getHandler(of: Item)` stands in `Sales`, whose own `Item` it means.
    expect(await errors(model({ other, of: "Sales.Item", page: "Sales.Item" }))).toEqual([]);
    for (const of of ["Sales", "Zoo"]) {
      const parsed = await parseString(model({ other, of: `${of}.Item`, page: "Sales.Item" }));
      const routes = AstUtils.streamAllContents(parsed.model).filter(isApi).toArray()[0]!.routes;
      const read = routes.find((r) => r.sends?.record === "GetItemBySku");
      expect(read?.sends?.context?.$refText).toBe(of);
    }
  });
});
