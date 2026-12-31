// The `id` of a row a route answers as its response record.  The browser reads
// it in `test/behavioral/route-read-ui.ddd`; these are the refusals beside it.
import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (body: string, server = "") => `
system S {
  subdomain Shop {
    context Sales has handlers {
      aggregate Order has crud { code: string }
      response Note { label: string }
      query Rows { page: int?  pageSize: int? }
      queryHandler Rows(q: Rows): OrderResponse paged { return Order.all() }
      query Notes { }
      queryHandler Notes(q: Notes): Note { return Note { label: "n" } }
      ${server}
    }
  }
  api SalesApi has routes(of: Shop) {
    route GET "/rows" send Sales.Rows
    route GET "/notes" send Sales.Notes
  }
  storage db { type: postgres }
  resource st { for: Sales, kind: state, use: db }
  ui Web { page Home { route: "/" body: ${body} } }
  deployable api { platform: node contexts: [Sales] resources: [st] serves: SalesApi port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: Web { SalesApi: api } port: 3001 }
}
language Domain { term Order { plural: Orders } }
`;

const rows =
  "QueryView { of: SalesApi.rows(page: 1), data: rows => For { rows, o => Text { o.id } } }";

describe("the id of an answered row", () => {
  it("is a member of an aggregate's response record on a page", async () => {
    expect((await parseString(model(rows))).errors).toEqual([]);
  });

  it("is none of a record no aggregate has", async () => {
    const note = "QueryView { of: SalesApi.notes(), single: true, data: n => Text { n.id } }";
    expect((await parseString(model(note))).errors.join("\n")).toContain(
      "'id' is not a member of 'Note'",
    );
  });

  it("is none of the record in a server body, which holds what the body wrote", async () => {
    const server =
      "domainService Refs { operation ref(o: OrderResponse): string { return string(o.id) } }";
    expect((await parseString(model(rows, server))).errors.join("\n")).toContain(
      "'id' is not a member of 'OrderResponse'",
    );
  });
});
