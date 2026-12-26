// A `Table` over a value-object array (`product.breaks`) keys its rows on the
// row index: a value object has no `id`, so the default `row.id` key was a
// TS2339 in every generated page.  A record list keeps `row.id`; a stated
// `keyExpr:` wins.
//
// String tier by necessity: the claim is the emitted key expression, and the
// failure it prevents is a compile error in the generated page.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const page = (table: string) =>
  bindUiApis(`
  system S {
    api CatalogApi has routes(of: Catalog)
    subdomain Catalog {
      context C has handlers {
        valueObject PriceBreak { minQty: int  price: money }
        aggregate Product is optimisticallyConcurrent {
          name: string
          breaks: PriceBreak[]
          derived display: string = name
        }
      }
    }
    ui WebApp {
      page ProductBreaks(id: Product id) {
        route: "/products/:id"
        body: QueryView {
          of:      CatalogApi.getProductById(id: id),
          single:  true,
          loading: Skeleton {},
          error:   Alert { "err" },
          empty:   Empty { "none" },
          data:    product => ${table}
        }
      }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [C], dataSources: [cState], serves: CatalogApi, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
  }
`);

const emit = async (table: string): Promise<string> =>
  (await generateSystemFiles(page(table))).get("web/src/pages/product-breaks.tsx")!;

describe("Table row key", () => {
  it("keys a value-object array's rows on the index", async () => {
    const tsx = await emit(`Table { rows: product.breaks, Column { "Min", b => b.minQty } }`);
    expect(tsx).toMatch(/\.map\(\(row, idx\) =>/);
    expect(tsx).toContain("key={ idx }");
    expect(tsx).not.toContain("key={ row.id }");
  });

  it("lets an explicit keyExpr win", async () => {
    const tsx = await emit(
      `Table { rows: product.breaks, keyExpr: "row.minQty", Column { "Min", b => b.minQty } }`,
    );
    expect(tsx).toContain("key={ row.minQty }");
  });
});
