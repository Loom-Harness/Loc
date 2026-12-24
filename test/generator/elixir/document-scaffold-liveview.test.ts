import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// A scaffolded LiveView over a `shape: document` aggregate: the form lifecycle
// calls `<Ctx>.change_<agg>/1,2` (so the facade must define it, over the
// embedded `Data` changeset) and every field read goes through `record.data` —
// a document record keeps its fields under the embedded `data` struct.

const SRC = `
  system Shop {
    subdomain S {
      context Shop has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { code: string  total: int }
      }
    }
    api ShopApi has routes(of: S)
    ui Web has scaffold(aggregates: [Order], api: [ShopApi]) { api S: ShopApi }
    storage pg { type: postgres }
    resource st { for: Shop, kind: state, use: pg, shape: { Order: document } }
    deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [st], serves: ShopApi, port: 4000, ui: Web { S: api } }
  }
`;

describe("elixir LiveView scaffold over a document aggregate", () => {
  it("reads fields off the document, never the document root", async () => {
    const files = await generateSystemFiles(SRC);
    const detail = files.get("api/lib/api_web/live/order_detail_live.ex")!;
    const list = files.get("api/lib/api_web/live/order_list_live.ex")!;
    expect(detail).toContain("@order.data.code");
    expect(list).toContain("row.data.code");
    expect(detail).not.toMatch(/@order\.code/);
    expect(list).not.toMatch(/\bo\.code\b/);
  });
});
