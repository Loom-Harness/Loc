// ---------------------------------------------------------------------------
// A ROW-scoped `Action { o.<op> }` — inside a `Table` column or a `For` item —
// renders, and each row's button mutates THAT row.
//
// The row is not a page param or a detail record, so the op's id is the row's
// own `id`.  React gives each row its own component: the op hook binds its id
// when called, and cannot be called per row inside the render loop.  The census
// (`primitive-census.test.ts`) proves the button renders; this file proves it
// addresses the right record.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SYSTEM = withPlurals(
  bindUiApis(`system RowAction {
  subdomain S {
    context C has handlers {
      enum Tier { Bronze, Gold }
      aggregate Customer is optimisticallyConcurrent, has crud {
        name: string
        tier: Tier
        operation activate() { tier := Gold }
      }
    }
  }
  api ShopApi has routes(of: S)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui Web {
    framework: react
    page Rows {
      route: "/rows"
      state { pageNum: int = 1 }
      body: QueryView { of: ShopApi.listCustomers(page: pageNum, pageSize: 20), paged: true, data: rows =>
        Table { rows: rows.items, page: pageNum, serverPaged: true, totalPages: rows.totalPages,
          Column { "Act", o => Action { o.activate } } } }
    }
    page Items {
      route: "/items"
      body: QueryView { of: ShopApi.listCustomers(), data: rows =>
        For { each: rows, o => Action { o.activate, then: toast("activated") } } }
    }
  }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: ShopApi port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: Web port: 3005 }
}`),
);

describe("row-scoped Action — each row's button mutates its own row", () => {
  // [page file, what the row's button carries: the row's own id]
  it.each([
    ["rows", /<ActivateCustomerRowAction id=\{row\.id\} \/>/],
    // The `then:` effect is page code, so it rides in as a callback; its text is a
    // catalog message.
    [
      "items",
      /<ActivateCustomerRowAction id=\{o\.id\} onDone=\{\(\) => \{ toast\(t\("[\w.]+", "activated"\)\); \}\} \/>/,
    ],
  ])("react/shadcn: %s", async (page, button) => {
    const src = (await generateSystemFiles(SYSTEM)).get(`web/src/pages/${page}.tsx`) ?? "";
    expect(src, "page emitted").not.toBe("");
    expect(src).not.toContain("codegen:unrendered");
    expect(src).toMatch(button);
    // The one-time wiring the row buttons share.
    expect(src).toMatch(/function ActivateCustomerRowAction\(\{ id, testid, onDone \}/);
    expect(src).toContain("activateCustomer.click({ id }, {}, onDone)");
  });
});
