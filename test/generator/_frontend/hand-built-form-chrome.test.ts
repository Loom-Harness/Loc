// The hand-built forms (Flutter, Feliz, Angular) spell their chrome as whole
// catalog sentences: the dynamic-row "Add <item>" / "Remove" buttons, the
// scalar-array "Add", a required file's guard, the workflow run button
// (`<Ctx>.<Workflow>.op.run`, the key HEEx and the JSX targets read) and the
// create button.  With no translation runtime the same text is literal English.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const SYS = (platform: string, framework: string, literals: boolean) => `
system Shop {
  api ShopApi with scaffoldApi(of: S)
  subdomain S {
    context Ctx with scaffoldHandlers {
      valueObject LineItem { sku: string  qty: int }
      aggregate Order with crudish {
        name: string
        doc: File
        tags: string[]
        lines: LineItem[]
      }
      repository Orders for Order { }
      workflow placeOrder transactional {
        create(customer: string, lines: LineItem[]) {
          let n = customer
        }
      }
    }
  }
  storage db { type: postgres }
  storage blobs { type: localDisk }
  resource st { for: Ctx, kind: state, use: db }
  resource fs { for: Ctx, kind: objectStore, use: blobs }
  ui App {
    framework: ${framework}
    api Shop: ShopApi
    page NewOrder {
      route: "/orders/new"
      body: Stack { ${literals ? 'Heading { "New order", level: 1 },' : ""} CreateForm(of: Order), WorkflowForm { runs: placeOrder } }
    }
    page Blank { route: "/blank" }
  }
  deployable api { platform: node contexts: [Ctx] dataSources: [st, fs] serves: ShopApi port: 3000 }
  deployable app { platform: ${platform}${designClauseFor(framework)} targets: api ui: App { Shop: api } port: 3006 }
}`;

const find = (files: Map<string, string>, suffix: string): string => {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  expect(hit, `missing ${suffix} (have ${[...files.keys()].join(", ")})`).toBeDefined();
  return hit![1];
};

const catalog = (files: Map<string, string>): Record<string, string> =>
  JSON.parse(find(files, "contracts/messages.en.json"));

describe("angular forms", () => {
  it("read the Remove sentence under i18n", async () => {
    const files = await generateSystemFiles(SYS("web", "angular", true));
    const forms = [...files]
      .filter(([p]) => p.endsWith(".ts") && p.includes("/app/"))
      .map(([, c]) => c)
      .join("\n");
    expect(forms).toContain('t("chrome.removeItem.LineItem", "Remove")');
    expect(catalog(files)["chrome.removeItem.LineItem"]).toBe("Remove");
  });
});
