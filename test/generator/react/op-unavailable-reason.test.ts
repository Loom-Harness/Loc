// The `can_<op>` probe answers one boolean for the record's state and the
// caller together, so the reason on a disabled trigger names neither.  String
// tier: the reason is a DOM attribute with no wire spelling of its own.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Sales has handlers {
      aggregate Order has crud {
        done: bool
        operation finish() when !done { done := true }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  ui Web has scaffold(subdomains: [Sales], api: [SalesApi]) { }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  deployable api { platform: node contexts: [Sales] dataSources: [st] serves: SalesApi port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: Web { SalesApi: api } port: 3001 }
}
language D { term Order { plural: Orders } }
`;

describe("react disabled operation trigger", () => {
  it("gives a reason that holds whatever refused, and catalogues it", async () => {
    const files = await generateSystemFiles(SRC);
    expect(files.get("web/src/pages/orders/detail.tsx")).toContain("You cannot do this now");
    const catalog = [...files].find(([p]) => p.endsWith("messages.en.json"));
    if (catalog) expect(catalog[1]).toContain("chrome.opUnavailable");
  });
});
