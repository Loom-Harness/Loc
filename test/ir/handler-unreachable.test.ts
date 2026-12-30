// `loom.handler-unreachable`: a hand-written handler that no route and no
// `send` reaches never runs.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

interface Model {
  record?: string;
  context?: string;
  routes?: string;
  hosted?: boolean;
}

const model = (m: Model): string => `
system S {
  subdomain Store { context Ordering has handlers {
    aggregate Order is optimisticallyConcurrent has crud {
      units: int
      operation add(n: int) { units := units + n }
    }
    ${m.record ?? "command AddBook { order: Order id, n: int }"}
    commandHandler AddBook(cmd: AddBook) {
      let o = Order.get(cmd.order)
      o.add(cmd.n)
    }
    ${m.context ?? ""}
  } }
  api StoreApi has routes(of: Store) { ${m.routes ?? ""} }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  ${
    m.hosted === false
      ? ""
      : "deployable d { platform: node, contexts: [Ordering], resources: [st], serves: StoreApi, port: 3000 }"
  }
}
`;

async function found(m: Model): Promise<string[]> {
  const parsed = await parseString(model(m));
  if (parsed.errors.length) throw new Error(parsed.errors.join("\n"));
  const diags = validateLoomModel(enrichLoomModel(lowerModel(parsed.model)));
  const errors = diags.filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return diags
    .filter((d) => d.code === "loom.handler-unreachable")
    .map((d) => `${d.severity} ${d.source}: ${d.message}`);
}

const ADD_BOOK =
  "warning Ordering/AddBook: commandHandler 'Ordering.AddBook' can never run: no api routes 'AddBook' and nothing sends it. Add 'route POST \"…\" send Ordering.AddBook' to an api, or remove the handler.";

describe("loom.handler-unreachable", () => {
  it("names a command handler beside `has routes`, which does not route it", async () => {
    expect(await found({})).toEqual([ADD_BOOK]);
  });

  it("names a query handler", async () => {
    expect(
      await found({
        routes: 'route POST "/books" send Ordering.AddBook',
        context: "query Twice { n: int }  queryHandler Twice(q: Twice): int { return q.n * 2 }",
      }),
    ).toEqual([
      "warning Ordering/Twice: queryHandler 'Ordering.Twice' can never run: no api routes 'Twice' and nothing sends it. Add 'route GET \"…\" send Ordering.Twice' to an api, or remove the handler.",
    ]);
  });

  it("is cleared by a route", async () => {
    expect(await found({ routes: 'route POST "/books" send Ordering.AddBook' })).toEqual([]);
  });

  it("is cleared by a `send`, also inside a branch", async () => {
    expect(
      await found({
        context: `workflow Restock transactional: default {
          create(order: Order id, n: int) { if n > 0 { send AddBook { order: order, n: n } } }
        }`,
      }),
    ).toEqual([]);
  });

  it("stays silent for a published record and for a context nothing hosts", async () => {
    expect(
      await found({ record: "published command AddBook { order: Order id, n: int }" }),
    ).toEqual([]);
    expect(await found({ hosted: false })).toEqual([]);
  });

  it("stays silent for the handlers a macro wrote, routed or not", async () => {
    // `has handlers` writes one for the internal operation, which no api may serve.
    expect(
      await found({
        routes: 'route POST "/books" send Ordering.AddBook',
        context: `aggregate Shelf is optimisticallyConcurrent has crud {
          n: int
          internal operation bump() { n := n + 1 }
        }`,
      }),
    ).toEqual([]);
  });
});
