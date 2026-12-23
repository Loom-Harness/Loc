// A `Tab` whose caption is an EXPRESSION (`Tab { name, … }`) shows the
// expression's value on the reference pair: the trigger renders the walked
// caption, not the indexed fallback "Tab N".  The tab's value stays the
// positional `tab-N` slug, so selectors and deep links do not move with the
// caption.  String-tier on purpose: the trigger's text is a render-time
// binding no compile tier observes.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SYS = `
system TabCaption {
  subdomain S { context Ops has handlers { aggregate Job is optimisticallyConcurrent { name: string } } }
  api OpsApi has routes(of: S)
  storage primary { type: postgres }
  resource st { for: Ops, kind: state, use: primary }
  ui App {
    page Home {
      route: "/"
      state { label: string = "x" }
      body: Tabs { Tab { label, Text { "y" } }, Tab { "Plain", Text { "z" } } }
    }
  }
  deployable api { platform: node contexts: [Ops] dataSources: [st] serves: OpsApi port: 4400 }
  deployable app { platform: web design: shadcn targets: api ui: App port: 3007 }
}`;

describe("a Tab with a non-literal caption (shadcn)", () => {
  it("renders the caption expression, keeps the positional value", async () => {
    const files = await generateSystemFiles(SYS);
    const page = [...files].find(([p]) => p.endsWith("pages/home.tsx"))?.[1] ?? "";
    expect(page).toContain('<TabsTrigger value="tab-1">{label}</TabsTrigger>');
    expect(page).not.toContain("Tab 1");
    expect(page).toContain('<TabsTrigger value="plain">');
  });
});
