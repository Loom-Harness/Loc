import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";

// ---------------------------------------------------------------------------
// Money in page `state {}` — the Decimal import + decimal.js dep.
//
// A money-typed state field renders as `<Decimal>` + `new Decimal("0")`
// (react useState / svelte $state / vue ref).  Before this fix the
// shells emitted the `Decimal` reference without importing decimal.js,
// and `contextUsesMoney` (aggregate/wire-shape only) never flipped the
// package.json dep — so the bundle didn't compile.  These pin the import
// + dep across all three JS-family frontends.  (Money in page state is
// niche, so no shipped example exercises it; output stays byte-identical
// vs main.)
// ---------------------------------------------------------------------------

function sysFor(framework: string, design: string): string {
  return bindUiApis(`
system MoneyState {
  subdomain Shop {
    context Cart has handlers {
      aggregate Item is optimisticallyConcurrent { name: string  derived display: string = name }
    }
  }
  api ShopApi has routes(of: Shop)
  storage primary { type: postgres }
  resource cartState { for: Cart, kind: state, use: primary }
  ui Web {
    framework: ${framework}
    page Home {
      route: "/"
      state { total: money }
      body: Stack { Heading { "Total" }, Money { total } }
    }
  }
  deployable api {
    platform: node
    contexts: [Cart]
    dataSources: [cartState]
    serves: ShopApi
    port: 3000
  }
  deployable web {
    platform: web
    targets: api
    ui: Web
    design: ${design}
    port: 3001
  }
}
`);
}

describe("money page-state pulls in decimal.js (import + dep)", () => {
  it("react: page imports Decimal and package.json carries decimal.js", async () => {
    const out = await generateSystemFiles(sysFor("react", "mantine"));
    const page = out.get("web/src/pages/home.tsx") ?? "";
    expect(page).toContain('import Decimal from "decimal.js";');
    expect(page).toContain('useState<Decimal>(new Decimal("0"))');
    expect(out.get("web/package.json") ?? "").toContain('"decimal.js"');
  });
});
