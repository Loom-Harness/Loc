// The default sidebar of the generated shell: the frame `pages(of:)` writes
// links the api's list pages and merges a hand-written page in under "Pages";
// a ui with no frame gets the same "Pages" section derived by the shell emitter.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const system = (design: string, scaffold: string, bind: string) => `
  system S {
    subdomain M {
      context C has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { x: int }
      }
    }
    api A has routes(of: M)
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    ui WebApp${scaffold} {
      page Reports {
        route: "/reports"
        title: "Daily Stats"
        body: Heading { "Reports" }
      }
    }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web {
      platform: web
      design: ${design}
      targets: api
      ui: WebApp${bind}
      port: 3001
    }
  }
`;

/** The api's own pages on the reference pack, in the frame `pages(of:)` writes. */
const FRAMED = system("shadcn", " has pages(of: [A]), home", " { A: api }");
/** The hand-written page alone, in a shell the emitter derives. */
const DERIVED = system("mantine", "", "");

describe("the default sidebar", () => {
  it("groups the list pages and hides the create / detail pages", async () => {
    const files = await generateSystemFiles(withPlurals(FRAMED));
    const appTsx = files.get("web/src/App.tsx")!;
    expect(appTsx).toBeDefined();
    expect(appTsx).toMatch(/data-testid="nav-orders"/);
    expect(appTsx).not.toMatch(/data-testid="nav-orders-new"/);
    expect(appTsx).not.toMatch(/data-testid="nav-orders-detail"/);
  });

  it("merges a hand-written page into the frame's Pages section, labelled by its title", async () => {
    const files = await generateSystemFiles(withPlurals(FRAMED));
    const appTsx = files.get("web/src/App.tsx")!;
    expect(appTsx).toMatch(/<NavSection label=\{<>\{t\("[^"]*", "Pages"\)\}<\/>\}>/);
    expect(appTsx).toMatch(/<NavLink to="\/reports"[^\n]*"Daily Stats"/);
  });

  it("derives a Pages section for a hand-written page with no frame", async () => {
    const files = await generateSystemFiles(withPlurals(DERIVED));
    const appTsx = files.get("web/src/App.tsx")!;
    expect(appTsx).toContain("Pages</div>");
    expect(appTsx).toMatch(/to="\/reports"[^\n]*"Daily Stats"/);
  });
});
