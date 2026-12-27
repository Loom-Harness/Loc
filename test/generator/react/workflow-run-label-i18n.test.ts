// A `WorkflowForm`'s run button is the identity-keyed message
// `<Ctx>.<Workflow>.op.run`, the key the workflow declares once for every page that runs it.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = (body: string): string =>
  bindUiApis(`
system Shop {
  subdomain S {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
      workflow PlaceOrder transactional: default {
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
      SRC(`Stack { Heading { "Place" }, WorkflowForm { SalesApi.startPlaceOrder } }`),
    );
    expect(page(files)).toContain(`t("Sales.PlaceOrder.op.run", "Place Order")`);
    const catalog = JSON.parse(
      [...files].find(([p]) => p.endsWith("locales/en.json"))![1],
    ) as Record<string, string>;
    expect(catalog["Sales.PlaceOrder.op.run"]).toBe("Place Order");
  });

  it("names the workflow literally when nothing in the app is translatable", async () => {
    const files = await generateSystemFiles(SRC(`WorkflowForm { SalesApi.startPlaceOrder }`));
    expect(page(files)).toContain(">Place Order<");
    expect(page(files)).not.toContain("op.run");
  });
});
