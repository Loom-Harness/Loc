// `navigate` to a path computed at run time navigates there.  No booted tier
// clicks a scaffold-free action, so the claim is on the emitted handler.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system S {
  subdomain D { context C has handlers { aggregate Order has crud { name: string } } }
  api Api has routes(of: D)
  ui App {
    page Item(id: Order id) { route: "/orders2/:id" body: Text { "x" } }
    page X { route: "/x" state { oid: string = "7" }
      action go() { navigate("/orders/" + oid) }
      body: Button { "go", onClick: go } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 4000 }
  deployable web { platform: web targets: api ui: App design: shadcn port: 3000 }
}
`;

describe("react navigate with a computed path", () => {
  it("renders the expression, never the root", async () => {
    const files = await generateSystemFiles(SRC);
    const page = files.get("web/src/pages/x.tsx")!;
    expect(page).toContain('navigate(("/orders/" + oid))');
    expect(page).not.toContain('navigate("/")');
  });
});
