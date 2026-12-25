// A form dialog taller than the window scrolls, so its submit button stays
// reachable.  String tier: the layout has no wire effect.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system S {
  subdomain Sales {
    context C has handlers {
      aggregate Order has crud { code: string  operation note(t: string) { code := t } }
    }
  }
  api A has routes(of: Sales)
  ui W has scaffold(subdomains: [Sales], api: [A]) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: W { A: api } port: 3001 }
}
language Domain { term Order { plural: Orders } }
`;

describe("shadcn dialog", () => {
  it("is capped to the window height and scrolls", async () => {
    const files = await generateSystemFiles(SRC);
    const dialog = files.get("web/src/components/ui/dialog.tsx") ?? "";
    expect(dialog).toContain("max-h-[90vh]");
    expect(dialog).toContain("overflow-y-auto");
  });
});
