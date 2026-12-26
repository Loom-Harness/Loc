// The paged envelope's page metadata is reachable from the DSL.
//
// A list operation answers one page, so its wire response is
// `{items, page, pageSize, total, totalPages}`.  A page body reads the rows and
// the metadata off the one `QueryView` `data:` binding, and React holds the
// whole object, so each is a plain member access.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

/** A list page reading the metadata beside its rows, over the same binding.
 *  `explicitPaged` picks the two modes apart: with the flag the binding is the
 *  envelope (the scaffold's shape, `rows: rows.items`); without it the binding
 *  is unwrapped to the row array, which a `For` iterates (a `Table` declares its
 *  pager, so it binds the envelope). */
const sys = (explicitPaged: boolean): string =>
  bindUiApis(`
system S {
  subdomain Sales {
    context Orders has handlers {
      aggregate Product { name: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  ui WebApp {
    framework: react
    page ProductList {
      route: "/products"
      state { pageNum: int = 1 }
      body: QueryView {
        ${
          explicitPaged
            ? "of: SalesApi.listProducts(page: pageNum, pageSize: 20), paged: true,"
            : "of: SalesApi.listProducts(),"
        }
        data: rows => Stack {
          Text { rows.page }, Text { rows.pageSize },
          Text { rows.total }, Text { rows.totalPages },
          ${
            explicitPaged
              ? 'Table { rows: rows.items, page: pageNum, serverPaged: true, totalPages: rows.totalPages, Column { "Name", o => Text { o.name } } }'
              : "For { each: rows, o => Text { o.name } }"
          }
        }
      }
    }
  }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, port: 3001, ui: WebApp }
}
`);

async function pageSource(explicitPaged: boolean): Promise<string> {
  const files = await generateSystemFiles(withPlurals(sys(explicitPaged)));
  const page = files.get("web/src/pages/product-list.tsx");
  if (!page) throw new Error(`no page source found among: ${[...files.keys()]}`);
  return page;
}

describe("paged envelope — page metadata off the QueryView binding (react)", () => {
  // ALL FOUR page-metadata members, each as its own displayed text: `page` is a
  // grammar keyword, and `totalPages` also feeds the pager.
  const MEMBERS = ["page", "pageSize", "total", "totalPages"];

  for (const explicitPaged of [true, false]) {
    it(`resolves every metadata member${explicitPaged ? "" : " (auto-paged)"}`, async () => {
      const src = await pageSource(explicitPaged);
      for (const m of MEMBERS) expect(src, m).toContain(`>{products.data.${m}}</p>`);
    });
  }

  // Under auto-paging the binding is the row ARRAY, so a metadata read that is
  // not re-rooted lands one level too deep: `undefined` at runtime, a type error
  // at build.
  it("never reads metadata off the row array", async () => {
    expect(await pageSource(false)).not.toContain("data.items.total");
  });
});
