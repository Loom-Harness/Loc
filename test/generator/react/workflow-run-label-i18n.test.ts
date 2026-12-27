// A `WorkflowForm`'s run button is the identity-keyed message
// `<Ctx>.<Workflow>.op.run`, the key the HEEx form reads too, so the React and
// Phoenix targets share one catalog entry.

import { describe, expect, it } from "vitest";
import { forReferencePair } from "../../_helpers/api-reads.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = (body: string): string =>
  bindUiApis(`
system Shop {
  subdomain S {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
      workflow PlaceOrder transactional {
        create(ref: string) {
          send CreateOrder { code: ref }
        }
      }
    }
  }
  api SalesApi has routes(of: S)
  ui Web {
    page Home { route: "/" body: ${body} }
  }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  deployable api { platform: node contexts: [Sales] dataSources: [st] serves: SalesApi port: 3000 }
  deployable web { platform: web targets: api ui: Web design: shadcn port: 3100 }
}
`);

const page = (files: Map<string, string>): string => {
  const hit = [...files].find(([p]) => p.endsWith("home.tsx"));
  expect(hit).toBeDefined();
  return hit![1];
};

describe("WorkflowForm run button", () => {
  it("binds through t() under i18n and is catalogued under the workflow's identity key", async () => {
    const files = await generateSystemFiles(
      forReferencePair(SRC(`Stack { Heading { "Place" }, WorkflowForm { runs: PlaceOrder } }`)),
    );
    expect(page(files)).toContain(`t("Sales.PlaceOrder.op.run", "Place Order")`);
    const catalog = JSON.parse(
      [...files].find(([p]) => p.endsWith("locales/en.json"))![1],
    ) as Record<string, string>;
    expect(catalog["Sales.PlaceOrder.op.run"]).toBe("Place Order");
  });

  it("names the workflow literally when nothing in the app is translatable", async () => {
    const files = await generateSystemFiles(
      forReferencePair(SRC(`WorkflowForm { runs: PlaceOrder }`)),
    );
    expect(page(files)).toContain(">Place Order<");
    expect(page(files)).not.toContain("op.run");
  });
});

// Every JSX-family frontend reads the same identity key — React, Vue and Svelte
// through the shared walker form, Angular through its hand-built workflow form.
describe("WorkflowForm run button on every JSX-family frontend", () => {
  const FRONTENDS: Array<[framework: string, design: string, file: RegExp]> = [
    ["react", "shadcn", /home\.tsx$/],
    ["vue", "vuetify", /home\.vue$/i],
    ["svelte", "shadcnSvelte", /\+page\.svelte$/],
    ["angular", "angularMaterial", /home\.component\.(html|ts)$/i],
  ];
  for (const [framework, design, file] of FRONTENDS) {
    it(`${framework} looks the run label up under Sales.PlaceOrder.op.run`, async () => {
      const files = await generateSystemFiles(
        forReferencePair(
          SRC(`Stack { Heading { "Place" }, WorkflowForm { runs: PlaceOrder } }`)
            .replace("ui Web {", `ui Web { framework: ${framework}`)
            .replace("design: shadcn", `design: ${design}`),
        ),
      );
      const pages = [...files].filter(([p]) => p.startsWith("web/") && file.test(p));
      expect(pages.length, `no ${file} under web/`).toBeGreaterThan(0);
      // A frozen frontend keeps the word it was frozen with.
      const label = framework === "react" ? "Place Order" : "Run";
      expect(pages.map(([, c]) => c).join("\n")).toContain(
        `t("Sales.PlaceOrder.op.run", "${label}")`,
      );
    });
  }
});
