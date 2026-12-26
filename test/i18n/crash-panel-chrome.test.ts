// The crash panel's two strings (`chrome.reload`, `chrome.crashReference`) join
// a catalog only for a ui the reference pack renders: it is the only shell that
// draws the panel, and a frozen frontend's catalog must not change.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { livePages } from "../_helpers/live-pages.js";

const system = (design: string) =>
  livePages(`
system Shop {
  subdomain Sales { context Ordering has handlers {
    aggregate Order is optimisticallyConcurrent, has crud { code: string }
  } }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Ordering, kind: state, use: primary }
  deployable svc { platform: node, contexts: [Ordering], dataSources: [orderState], serves: [SalesApi], port: 3000 }
  ui Web has scaffold(subdomains: [Sales], api: [SalesApi]) { framework: react  page About { route: "/about"  title: "About"  body: Text { "About us" } } }
  deployable fe { platform: web, design: ${design}, targets: svc, ui: Web { SalesApi: svc }, port: 3001 }
}`);

const catalogs = async (design: string) => {
  const files = await generateSystemFiles(system(design));
  return {
    app: JSON.parse(files.get("fe/src/locales/en.json") ?? "{}") as Record<string, string>,
    contract: JSON.parse(files.get("contracts/messages.en.json") ?? "{}") as Record<string, string>,
  };
};

describe("the crash panel's chrome", () => {
  it("is catalogued for the reference pack", async () => {
    const { app, contract } = await catalogs("shadcn");
    for (const c of [app, contract]) {
      expect(c["chrome.reload"]).toBe("Reload");
      expect(c["chrome.crashReference"]).toBe("Reference");
    }
  });

  it("is not catalogued for a frozen pack", async () => {
    const { app, contract } = await catalogs("mantine");
    expect(Object.keys(app).length).toBeGreaterThan(0);
    for (const c of [app, contract]) {
      expect(c).not.toHaveProperty("chrome.reload");
      expect(c).not.toHaveProperty("chrome.crashReference");
    }
  });
});
