// The default sidebar of the generated shell: the scaffold's per-page menu
// metadata groups and labels the scaffolded pages, and a hand-written page is
// merged in under "Pages".

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SYSTEM = `
  system S {
    subdomain M {
      context C has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { x: int }
      }
    }
    api A has routes(of: M)
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    ui WebApp has scaffold(aggregates: [Order], api: [A]) {
      api Sales: A
      page Reports {
        route: "/reports"
        title: "Daily Stats"
        body: Heading { "Reports" }
      }
    }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web {
      platform: web
      design: mantine
      targets: api
      ui: WebApp { Sales: api }
      port: 3001
    }
  }
`;

describe("the default sidebar", () => {
  it("groups the scaffolded list pages and hides the create / detail pages", async () => {
    const files = await generateSystemFiles(withPlurals(SYSTEM));
    const appTsx = files.get("web/src/App.tsx")!;
    expect(appTsx).toBeDefined();
    expect(appTsx).toMatch(/data-testid="nav-orders"/);
    expect(appTsx).not.toMatch(/data-testid="nav-orders-new"/);
    expect(appTsx).not.toMatch(/data-testid="nav-orders-detail"/);
  });

  it("merges a hand-written page into a derived Pages section, labelled by its title", async () => {
    const files = await generateSystemFiles(withPlurals(SYSTEM));
    const appTsx = files.get("web/src/App.tsx")!;
    expect(appTsx).toContain("Pages</div>");
    expect(appTsx).toMatch(/Daily Stats/);
    expect(appTsx).toMatch(/to="\/reports"/);
  });
});
