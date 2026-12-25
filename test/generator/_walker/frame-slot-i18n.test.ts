// The text of a frame's regions is catalogued under `<Ui>.frame` and rendered
// through the translation runtime — and a string that exists ONLY in a frame
// still turns the runtime on.

import { describe, expect, it } from "vitest";
import { messageKey } from "../../../src/generator/_walker/i18n-extract.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const system = (pageBody: string): string =>
  bindUiApis(`
system S {
  subdomain Shop { context Cart has handlers { aggregate Item is optimisticallyConcurrent, has crud { name: string } } }
  api ShopApi has routes(of: Shop)
  storage primary { type: postgres }
  resource cartState { for: Cart, kind: state, use: primary }
  ui Web {
    frame: Frame {
      banner: { start: Heading { "Acme", level: 3 } },
      footer: Text { "Read the ", Bold { "terms" }, " first" }
    }
    page Landing { route: "/" body: ${pageBody} }
  }
  deployable api { platform: node contexts: [Cart] dataSources: [cartState] serves: ShopApi port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: Web port: 3001 }
}`);

describe("frame region text", () => {
  it("is catalogued under the frame key prefix, even when it is the only text", async () => {
    // The page body carries no string at all.
    const files = await generateSystemFiles(system("Stack { }"));
    const catalog = JSON.parse(files.get("contracts/messages.en.json") ?? "{}") as Record<
      string,
      string
    >;
    expect(catalog[messageKey("Web.frame", "heading", "Acme")]).toBe("Acme");
    expect(catalog[messageKey("Web.frame", "text", "Read the <b>terms</b> first")]).toBe(
      "Read the <b>terms</b> first",
    );
    // The runtime ships because of it.
    expect([...files.keys()].some((p) => p.endsWith("src/i18n.ts"))).toBe(true);
  });

  it("react renders the regions through t / tRich with the same keys", async () => {
    const files = await generateSystemFiles(system("Stack { }"));
    const app = files.get("web/src/App.tsx") ?? "";
    expect(app).toContain(`t("${messageKey("Web.frame", "heading", "Acme")}", "Acme")`);
    expect(app).toContain(
      `tRich("${messageKey("Web.frame", "text", "Read the <b>terms</b> first")}"`,
    );
    expect(app).toMatch(/import \{[^}]*tRich[^}]*\} from "\.\/i18n"/);
  });
});
