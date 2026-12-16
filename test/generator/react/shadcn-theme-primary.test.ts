// `theme { primary }` reaches the shadcn pack's CSS tokens: `--primary` and
// `--ring` carry the brand as bare HSL components (the pack's token form) and
// `--primary-foreground` is whichever of near-white / near-black reads better
// on it.  A system with no theme keeps shadcn's stock zinc palette.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const sys = (theme: string) => `
system Shop {
  ${theme}
  subdomain Sales {
    context Orders with scaffoldHandlers {
      aggregate Order { code: string  create() { } }
      repository Orders for Order {}
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }
  ui WebApp with scaffold(subdomains: [Sales]) { api Sales: SalesApi }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: "shadcn@v4" targets: api ui: WebApp { Sales: api } port: 3000 }
}
`;

const css = async (theme: string) =>
  (await generateSystemFiles(sys(theme))).get("web/src/globals.css")!;

describe("shadcn v4 theme { primary }", () => {
  it("projects a dark brand into --primary / --ring with a light foreground", async () => {
    const c = await css('theme { primary: "#0f766e" }');
    expect(c).toContain("--primary: 175 77% 26%;");
    expect(c).toContain("--ring: 175 77% 26%;");
    expect(c).toContain("--primary-foreground: 0 0% 98%;");
  });

  it("gives a pale brand a dark foreground", async () => {
    const c = await css('theme { primary: "#fde047" }');
    expect(c).toContain("--primary-foreground: 240 10% 3.9%;");
  });

  it("keeps the stock palette when no primary is declared", async () => {
    const c = await css("");
    expect(c).toContain("--primary: 240 5.9% 10%;");
    expect(c).toContain("--primary-foreground: 0 0% 98%;");
    expect(c).toContain("--ring: 240 5.9% 10%;");
  });
});
