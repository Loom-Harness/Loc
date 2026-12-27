// A ui that declares its OWN page at `/` (under any name) gets no `Home` beside
// it: two pages at the root would leave one unrouted.  The declared page wins, as
// override-by-name (`page Home { … }`) does.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";

function source(uiExtra: string): string {
  return bindUiApis(`
    system Shop {
      subdomain Sales { context Orders has handlers {
        aggregate Customer { name: string }
      } }
      api SalesApi has routes(of: Sales)
      storage db { type: postgres }
      resource st { for: Orders, kind: state, use: db }
      ui WebApp has pages(of: [SalesApi]), home {
        ${uiExtra}
      }
      deployable api { platform: node, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 8080 }
      deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3000 }
    }`);
}

const WELCOME = `page Welcome { route: "/" body: Stack { Heading { "Mine", level: 1 } } }`;
const AREA_WELCOME = `area Front { page Welcome { route: "/" body: Stack { Heading { "Mine", level: 1 } } } }`;

describe("Home yields to a user page routed at `/` (F2)", () => {
  it("one page at `/`, and no unrouted home.tsx", async () => {
    const files = await generateSystemFiles(source(WELCOME));
    expect(files.has("web/src/pages/welcome.tsx")).toBe(true);
    expect(files.has("web/src/pages/home.tsx")).toBe(false);
  });

  it("a root page inside an area also owns `/`", async () => {
    const files = await generateSystemFiles(source(AREA_WELCOME));
    expect(files.has("web/src/pages/home.tsx")).toBe(false);
    expect(files.get("web/src/App.tsx")!.match(/path="\/"/g)).toHaveLength(1);
  });

  it("without a declared root page Home is still synthesised", async () => {
    const files = await generateSystemFiles(source(""));
    expect(files.has("web/src/pages/home.tsx")).toBe(true);
  });
});
