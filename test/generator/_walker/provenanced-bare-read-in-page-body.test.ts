// ---------------------------------------------------------------------------
// A HAND-WRITTEN page body reading a `provenanced` field bare (`row.total`, not
// `row.total.value`) gets the `.value` hop, same as a scaffolded body does.
//
// `scaffoldDetails` spells the hop itself, so a scaffolded page never exercises
// the auto-unwrap path.  Here the walker (`src/generator/_walker/walker-core.ts`,
// `emitMemberAccess` / `isProvenancedCarrierRead`) must unwrap on its own — the
// wire type is the `{ value, lineage }` carrier, so a bare read puts the whole
// object into a text slot (TS2322), with no diagnostic anywhere to catch it.
// The other frontends are in `provenance-info-cross-target.test.ts`.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SYS = bindUiApis(`
system ProvBody {
  subdomain Ordering {
    context Ordering has handlers {
      aggregate Order {
        reference: string
        total: int provenanced
        create(reference: string, total: int) { }
        operation reprice(t: int) { total := t }
      }
    }
  }
  ui Web {
    framework: react
    page OrderDetail(id: Order id) {
      route: "/orders/:id"
      body: Stack {
        QueryView {
          of: OrdersApi.getOrderById(id: id),
          single: true,
          data: row => Card {
            Text { row.reference },
            Text { row.total },
            Text { row.total.value }
          }
        }
      }
    }
  }
  api OrdersApi has routes(of: Ordering)
  storage primary { type: postgres }
  resource orderingState { for: Ordering, kind: state, use: primary }
  deployable api {
    platform: node, contexts: [Ordering], dataSources: [orderingState], serves: OrdersApi, port: 4100
  }
  deployable web { platform: web design: shadcn, targets: api, ui: Web, port: 4101 }
}
`);

/** The page's own rendered source. */
async function pageSource(): Promise<string> {
  const files = await generateSystemFiles(SYS);
  const key = [...files.keys()].find(
    (p) => p.startsWith("web/") && /order[-_]detail\.tsx$/.test(p),
  );
  expect(key, "page file emitted").toBeDefined();
  return files.get(key!)!;
}

describe("a bare provenanced read in a page body — react", () => {
  it("auto-unwraps the bare read to `.value`, leaves the explicit hop single, and leaves a plain field untouched", async () => {
    const src = await pageSource();
    expect(src).toContain("{order.data.reference}");
    // Bare `row.total` gained the `.value` hop the wire carrier needs.
    expect(src).toContain("{order.data.total.value}");
    // The explicit `.value` did NOT double-hop to `.value.value`.
    expect(src).not.toContain("total.value.value");
    // Exactly two `.total.value` reads (bare + explicit), never a bare
    // `.total}` reaching the carrier object directly.
    const bareCarrier = src.match(/order\.data\.total\}/g) ?? [];
    expect(bareCarrier).toHaveLength(0);
    const hopped = src.match(/order\.data\.total\.value\}/g) ?? [];
    expect(hopped).toHaveLength(2);
  });
});
