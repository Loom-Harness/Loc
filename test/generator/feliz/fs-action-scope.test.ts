// Feliz — names and scopes in component and page actions, each a shape only
// `dotnet fable` would reject:
//
// 1. A component `state {}` cell seeded from a component param
//    (`component Tag(start: int) { state { n: int = start } }`).  The app-level
//    `init` has no props, so the agreeing call-site constant substitutes
//    (`N = 7`), and call sites that do not agree are a
//    `loom.user-component-deferred-target`.
// 2. A `let` in an action that shares a STATE cell's name reads the local, not
//    the Model field.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { buildLoomModel, generateSystemFilesUnchecked } from "../../_helpers/index.js";

const sys = (tagCalls: string) =>
  bindUiApis(`
system Shop {
  subdomain Sales { context Orders has handlers {
    error Rejected { reason: string }
    aggregate Order has crud {
      code: string
      operation confirm(): Order or Rejected { code := "c" }
    }
  } }
  api ShopApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  ui App {
    store Cart {
      state { count: int = 0 }
      action base(done: int) { let val = done + 1  count := val }
      action fixed() { count := 0 }
    }
    component Tag(start: int, label: string) {
      state { n: int = start * 2  total: int = 0 }
      action bump() { let total = n + 10  n := total }
      body: Card { Stack {
        Text { \`{label} {n} {total}\` },
        Button { "bump", onClick: bump }
      } }
    }
    page Home {
      route: "/"
      state { count: int = 0  v: int = 5 }
      action shadow() { let v = 100  count := v }
      body: Stack {
        Text { \`{count} {Cart.count} {v}\` },
        ${tagCalls},
        Button { "shadow", onClick: shadow },
        Button { "cm", onClick: Cart.fixed }
      }
    }
  }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: ShopApi port: 3000 }
  deployable web { platform: feliz design: corporate targets: api ui: App port: 3005 }
}`);

describe("feliz — a component `state {}` cell seeded from a param", () => {
  it("call sites that disagree are a deferral diagnostic, not a broken init", async () => {
    const loom = await buildLoomModel(sys(`Tag(start: 7, label: "t"), Tag(start: 8, label: "u")`));
    const diags = validateLoomModel(loom).filter(
      (d) => d.code === "loom.user-component-deferred-target",
    );
    expect(diags.map((d) => d.message).join("\n")).toMatch(
      /component 'Tag'[\s\S]*seeded from param 'start'[\s\S]*different values/,
    );
  });

  it("the emitter defers that component and seeds its cell with the zero", async () => {
    const files = await generateSystemFilesUnchecked(
      sys(`Tag(start: 7, label: "t"), Tag(start: 8, label: "u")`),
      "the emitter's deferral of a component whose param-seeded state has no single init value is the subject; loom.user-component-deferred-target rejects this model and documents that same deferral",
    );
    const fs = files.get("web/src/App.fs")!;
    expect(fs).not.toContain("let Tag (model: Model)");
    expect(fs).toContain("unknown layout component: Tag");
    expect(fs).toContain("      N = 0\n");
  });

  it("a non-constant argument is a deferral diagnostic too", async () => {
    const loom = await buildLoomModel(sys(`Tag(start: count, label: "t")`));
    const diags = validateLoomModel(loom).filter(
      (d) => d.code === "loom.user-component-deferred-target",
    );
    expect(diags.map((d) => d.message).join("\n")).toMatch(/not a constant/);
  });
});
