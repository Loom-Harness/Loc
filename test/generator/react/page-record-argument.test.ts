// A record built in a page, and a start form over a union.  The fixture's ui
// stands in a file of its own, and its `Card` is a page primitive's name too.
// What the app does is `test/behavioral/visitor-checkout-ui.mjs`; here, the
// shape sent for each spelling, and what is refused.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles, generateSystemFilesFromProject } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../behavioral/visitor-checkout-ui/main.ddd",
);

const system = (pay: string, body = "", before = "") => `
version 0
system S {
  subdomain Shop {
    context Sales has handlers {
      valueObject Stat { label: string }
      aggregate Sale has crud { bike: string }
      payload Card { token: string }
      payload Cash { note: string? }
      payload Stray { x: string }
      payload Pay = Card or Cash or Stat
      workflow checkout { create(pay: Pay, alt: Pay?) { send CreateSale { bike: "b" } } }
    }
  }
  api ShopApi has routes(of: Shop)
  storage db { type: postgres }
  resource state { for: Sales, kind: state, use: db }
  deployable api { platform: node  contexts: [Sales]  resources: [state]  serves: ShopApi  port: 3000 }
  ui Web {
    page Go {
      route: "/go"
      state { n: int = 0 }
      action go() { ${before} match await ShopApi.startCheckout(pay: ${pay}) { } }
      body: Stack { Button { "Go", onClick: go }, ${body} }
    }
  }
  deployable web { platform: web  design: shadcn  targets: api  ui: Web { ShopApi: api }  port: 3001 }
}
language Domain { term Sale { plural: Sales } }
`;

const pageOf = async (pay: string, body?: string): Promise<string> =>
  (await generateSystemFiles(system(pay, body))).get("web/src/pages/go.tsx")!;

describe("a record built in a page", () => {
  it.each([
    ['Card { token: "t" }', '{ type: "Card", token: "t" }'],
    ["Cash { }", '{ type: "Cash", note: null }'],
    ['Stat { label: "s" }', '{ type: "Stat", label: "s" }'],
    [
      'n > 0 ? Card { token: "t" } : Card { token: "u" }',
      '((nNow.current > 0) ? { type: "Card", token: "t" } : { type: "Card", token: "u" })',
    ],
    [
      'match { n > 0 => Card { token: "t" }  else => Cash { } }',
      '((nNow.current > 0) ? { type: "Card", token: "t" } : { type: "Cash", note: null })',
    ],
  ])("%s is sent as its variant", async (written, sent) => {
    expect((await pageOf(written)).replaceAll(/\s+/g, " ")).toContain(`pay: ${sent}`);
  });

  it("keeps the page primitive of the same name in a body", async () => {
    const page = await pageOf("Cash { }", 'Card { "Title", Stat { "Sold", n } }');
    expect(page).toContain("<Card");
    expect(page).not.toContain('type: "Card"');
  });

  it.each([
    ["a record", 'let c = Card { token: "t" }'],
    ["a value object", 'let c = Stat { label: "s" }'],
  ])("refuses %s the page holds, which does not say its variant", async (_what, held) => {
    const diags = validateLoomModel(await buildLoomModel(system("c", "", held)));
    expect(diags.filter((d) => d.code === "loom.api-call-argument").map((d) => d.message)).toEqual([
      "page Go (/go): `ShopApi.startCheckout(…)` takes one of several records as 'pay', and is given a value the page holds. Build the record in the call: `pay: <Record> { … }`.",
    ]);
  });

  it.each([
    'Stray { x: "s" }',
    'n > 0 ? Stray { x: "s" } : Stray { x: "u" }',
  ])("refuses a record that is no variant of the union: %s", async (written) => {
    const diags = validateLoomModel(await buildLoomModel(system(written)));
    expect(diags.filter((d) => d.code === "loom.api-call-argument").map((d) => d.message)).toEqual([
      "page Go (/go): `ShopApi.startCheckout(…)` takes 'Card or Cash or Stat' as 'pay', and is given 'Stray'.",
    ]);
  });
});

describe("a ui in a file of its own", () => {
  it("reads the root file's api through a `use` handle, and builds its records", async () => {
    const files = await generateSystemFilesFromProject(FIXTURE);
    expect(files.get("web/src/pages/look.tsx")).toContain("sale.data.paid");
    expect(files.get("web/src/pages/pay.tsx")).toContain('pay: { type: "Later" }');
  });
});
