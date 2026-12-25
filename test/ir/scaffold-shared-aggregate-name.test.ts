// Two backends may each declare an aggregate `Note`.  A ui scaffolded over one
// subdomain writes bare names, and reads the `Note` of the backend it targets,
// in either declaration order.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";

const source = (subdomain: string, api: string, target: string): string =>
  bindUiApis(`
system M {
  subdomain D2 { context C2 has handlers { aggregate Note has crud { body: string } } }
  subdomain D1 { context C1 has handlers { aggregate Note has crud { title: string } } }
  api X1 has routes(of: D1)
  api X2 has routes(of: D2)
  ui W has scaffold(subdomains: [${subdomain}], api: [${api}]) { }
  storage pg { type: postgres }
  resource s1 { for: C1, kind: state, use: pg }
  resource s2 { for: C2, kind: state, use: pg }
  deployable b1 { platform: node contexts: [C1] dataSources: [s1] serves: X1 port: 4000 }
  deployable b2 { platform: node contexts: [C2] dataSources: [s2] serves: X2 port: 4001 }
  deployable web { platform: web design: shadcn targets: ${target} ui: W port: 3000 }
}
language Domain { term Note { plural: Notes } }
`);

describe("a scaffold over one of two same-named aggregates", () => {
  it.each([
    ["D1", "X1", "b1", "title", "body"],
    ["D2", "X2", "b2", "body", "title"],
  ])("renders %s's fields", async (subdomain, api, target, own, other) => {
    const files = await generateSystemFiles(source(subdomain, api, target));
    const form = files.get("web/src/pages/notes/new.tsx") ?? "";
    expect(form).toContain(`name="${own}"`);
    expect(form).not.toContain(`name="${other}"`);
  });
});
