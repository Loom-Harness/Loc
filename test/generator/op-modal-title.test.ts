// The op-dialog Modal's `title:` — authored, honoured, translated.
//
// `Modal { OperationForm(…), trigger: Button(…), title: "…" }` is the scaffold's
// operation dialog.  Its `title:` is a user-visible slot (`modalTitle` in
// `USER_VISIBLE_SLOTS`), so the extraction pass keys it into
// `contracts/messages.en.json`, and the dialog must read it: a dialog showing
// the humanized OPERATION NAME instead leaves a translator translating text no
// app shows.
//
// (The sibling `user-visible-slot-coverage.test.ts` gates the same slot on the
// STATE-CONTROLLED Modal — `Modal { …, open: <bool> }` — which is a different
// primitive template.  This file covers the op-dialog shape, which needs an
// api operation and so can't ride that generic harness.)

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/index.js";

const SYSTEM = (title: string): string =>
  bindUiApis(`
  system Shop {
    api ShopApi has routes(of: Catalog)
    subdomain Catalog {
      context Cat has handlers {
        aggregate Product {
          name: string
          operation archive(reason: string) { }
        }
      }
    }
    storage db { type: postgres }
    resource s { for: Cat, kind: state, use: db }
    ui WebApp {
      framework: react
      page Detail(id: string) {
        route: "/p/:id"
        body: Modal {
          OperationForm { ShopApi.archiveProduct(id: id) },
          ${title}
          trigger: Button { "Archive it" }
        }
      }
    }
    deployable api { platform: node contexts: [Cat] resources: [s] serves: ShopApi port: 3000 }
    deployable web {
      platform: web design: shadcn targets: api ui: WebApp port: 3005
    }
  }
`);

/** The emitted detail page, which holds the op dialog. */
async function detailPage(title: string): Promise<string> {
  const files = await generateSystemFiles(SYSTEM(title));
  const page = files.get("web/src/pages/detail.tsx");
  expect(page, "detail page emitted").toBeDefined();
  return page!;
}

describe("op-dialog Modal — the authored title: is the dialog title (react/shadcn)", () => {
  it("renders the authored title, translated", async () => {
    const src = await detailPage(`title: "Archive product",`);
    // Under i18n the title binds through `t(key, default)` keyed to the
    // `modalTitle` catalog slot — the same key the extraction pass emits.
    expect(src).toMatch(
      /<DialogTitle>\{t\("\w+\.page\.Detail\.modalTitle\.\w+", "Archive product"\)\}<\/DialogTitle>/,
    );
  });

  it("falls back to the humanized op name with no title:", async () => {
    const src = await detailPage("");
    expect(src).not.toContain("modalTitle");
    expect(src).toMatch(
      /<DialogTitle>\{t\("Cat\.Product\.op\.archive", "Archive"\)\}<\/DialogTitle>/,
    );
  });
});
