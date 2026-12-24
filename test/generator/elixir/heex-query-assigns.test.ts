// Two `QueryView`s on one LiveView page each load into their own assign.
//
// The assign a read loads into is named after its `data:` lambda param (`rows`
// reads as `items`).  Two reads whose lambdas share the param used to load
// into ONE assign: both `handle_params` loads wrote `:items`, both ladders
// read `@items`, and the second load overwrote the first, so the Customers
// table showed Orders.
//
// Why emitted text: the booted LiveView tiers drive scaffolded pages only (the
// `test e2e` DSL creates and reads records through the scaffold's page
// objects), so a hand-written page carrying two reads is out of their reach.
// What is pinned is the WIRING — which assign each load fills and which assign
// each ladder reads — collected structurally rather than by substring.
// `vanilla-control-flow.ddd` carries the same page through `mix compile`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYSTEM = `
system TwoReads {
  subdomain Core {
    context Shop has handlers {
      aggregate Customer is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
      aggregate Order is optimisticallyConcurrent, has crud { code: string  derived display: string = code }
    }
  }
  api ShopApi has routes(of: Core)
  ui Web {
    api S: ShopApi
    page Both {
      route: "/both"
      title: "Both"
      state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc", orderPageNum: int = 1, orderSortKey: string = "", orderSortDir: string = "asc" }
      body: Stack {
        QueryView {
          of: S.Customer.all(pageNum, 20, sortKey, sortDir),
          paged: true,
          data: rows => Table { rows: rows.items, page: pageNum, sortKey: sortKey, sortDir: sortDir, serverPaged: true, totalPages: rows.totalPages, Column { "Name", c => Text { c.name }, sortable: true, field: "name" } }
        },
        QueryView {
          of: S.Order.all(orderPageNum, 20, orderSortKey, orderSortDir),
          paged: true,
          data: rows => Table { rows: rows.items, page: orderPageNum, sortKey: orderSortKey, sortDir: orderSortDir, serverPaged: true, totalPages: rows.totalPages, Column { "Code", o => Text { o.code }, sortable: true, field: "code" } }
        }
      }
    }
  }
  storage primary { type: postgres }
  resource s { for: Shop, kind: state, use: primary }
  deployable app {
    platform: elixir
    design: coreComponents
    contexts: [Shop]
    dataSources: [s]
    serves: ShopApi
    ui: Web { S: app }
    port: 4000
  }
}
`;

/** `function -> assign` for every successful load (the page reloads from
 *  more than one callback, so the same pair recurs). */
function loads(live: string): Set<string> {
  const re = /case \S+\.(list_\w+)\([^)]*\) do\n\s*\{:ok, \w+\} -> assign\(socket, :(\w+),/g;
  return new Set([...live.matchAll(re)].map((m) => `${m[1]} -> ${m[2]}`));
}

/** The assign each ladder tests for "still loading". */
function ladders(live: string): string[] {
  return [...live.matchAll(/<% is_nil\(@(\w+)\) -> %>/g)].map((m) => m[1]!);
}

describe("HEEx: two QueryViews with the same data param", () => {
  it("each read loads into, and its ladder reads, its own assign", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const live = files.get("app/lib/app_web/live/both_live.ex") ?? "";
    expect(loads(live)).toEqual(new Set(["list_customers -> items", "list_orders -> items_2"]));
    expect(ladders(live)).toEqual(["items", "items_2"]);
  });
});
