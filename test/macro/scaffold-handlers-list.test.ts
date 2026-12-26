// `handlers` writes a `List<Aggs>` paged query handler for every
// served single-table relational aggregate — the list read a hand-written
// handler spells `let r = <Repo>.all()  return r` — and none for an aggregate
// whose list read is not paged in SQL.  `routes` routes it at
// `GET /<aggs>`, the path the derived list read served.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isApi, isQueryHandler } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

const SRC = `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order is optimisticallyConcurrent { status: string  operation cancel() { status := "cancelled" } }
        event Posted { ledger: Ledger id  amount: int }
        aggregate Ledger persistedAs: eventLog {
          total: int
          create(amount: int) { emit Posted { ledger: id, amount: amount } }
          apply(e: Posted) { total := e.amount }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }
`;

describe("handlers — the List<Aggs> paged handler", () => {
  it("is written paged for a relational aggregate and unpaged for an event-log one", async () => {
    const { model } = await parseString(withPlurals(SRC), { validate: false });
    const lists = [...AstUtils.streamAllContents(model)]
      .filter(isQueryHandler)
      .filter((q) => q.name.startsWith("List"));
    expect(lists.map((q) => q.name)).toEqual(["ListOrders", "ListLedgers"]);
    expect(printStructural(lists[0]!)).toContain("Order paged");
    expect(printStructural(lists[0]!)).toContain("let result = Orders.all()");
    expect(printStructural(lists[1]!)).toContain("LedgerResponse[]");
    expect(printStructural(lists[1]!)).not.toContain("paged");
    expect(printStructural(lists[1]!)).toContain("let result = Ledgers.all()");
  });

  it("is routed by routes at GET /<aggs>, paged or not", async () => {
    const { model } = await parseString(withPlurals(SRC), { validate: false });
    const api = [...AstUtils.streamAllContents(model)].find(isApi)!;
    const list = api.routes.filter((r) => r.sends.record === "ListOrders");
    expect(list.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /orders"]);
    const ledgers = api.routes.filter((r) => r.sends.record === "ListLedgers");
    expect(ledgers.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /ledgers"]);
  });
});

describe("handlers — the unpaged list of a non-relational aggregate", () => {
  it("validates and generates on the node backend", async () => {
    const src = SRC.replace(
      "resource st { for: Ordering, kind: state, use: pg }",
      "resource st { for: Ordering, kind: state, use: pg }\n    resource ev { for: Ordering, kind: eventLog, use: pg }",
    ).replace("dataSources: [st]", "dataSources: [st, ev]");
    const { errors } = await parseString(withPlurals(src));
    expect(errors).toEqual([]);
    const files = await generateSystemFiles(withPlurals(src));
    const file = (end: string) => [...files].find(([k]) => k.endsWith(end))![1];
    expect(file("sales-api/routes.ts")).toContain('operationId: "listLedgers"');
    expect(file("ordering/dispatch.ts")).toContain("ledgers.findAll()");
  });
});
