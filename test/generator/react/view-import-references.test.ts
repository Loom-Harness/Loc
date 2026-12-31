// A page or component file imports what its code references: a user component,
// a view effect, decimal.js.  A model name that meets one of them keeps its own
// spelling, and the reference takes another.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const app = (ui: string): string => `
  system S {
    user { id: string }
    auth {
      enforcement: opt
      oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }
    }
    subdomain M { context Sales has handlers { aggregate Order { code: string  operation close() { } } } }
    api SalesApi has routes(of: M)
    ui WebApp { ${ui} }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [Sales], resources: [salesState], serves: SalesApi, port: 3000, auth: required }
    deployable web { platform: web, design: shadcn, targets: api, ui: WebApp${ui.includes("SalesApi.") ? " { SalesApi: api }" : ""}, port: 3001, auth: ui }
  }
`;

const page = async (ui: string, path = "web/src/pages/home.tsx"): Promise<string> =>
  (await generateSystemFiles(app(ui))).get(path)!;

describe("the imports of a view follow from its references", () => {
  it("a component named like another binding of the file is imported under a second name", async () => {
    const home = await page(`
      component Fragment(label: string) { body: Text { label } }
      page Home {
        route: "/"
        state { names: string[] = ["a"] }
        body: Stack { Fragment { "one" }, For { each: names, n => Text { n } } }
      }`);
    expect(home).toContain('import { Fragment, useState } from "react";');
    expect(home).toContain('import FragmentView from "../components/Fragment";');
    expect(home).toContain("<FragmentView label=");
    expect(home).toContain("<Fragment key=");
  });

  it("an effect a state cell hides is imported and called under its other name", async () => {
    const home = await page(`
      page Home {
        route: "/"
        state { toast: string = "", signOut: bool = false }
        body: Stack { Text { toast }, Button { "Go", onClick: go } }
        action go() { toast("Saved") signOut() }
      }`);
    expect(home).toContain('import { toast as showToast } from "../lib/toast";');
    expect(home).toContain('import { signOut as endSession } from "../auth/session";');
    expect(home).toContain("showToast(t(");
    expect(home).toContain("endSession()");
    expect(home).toContain("const [toast, setToast] = useState");
  });

  it("an action named like an effect is called under its own name", async () => {
    const home = await page(`
      page Home {
        route: "/"
        body: Button { "Go", onClick: go }
        action toast() { signOut() }
        action go() { toast() }
      }`);
    expect(home).not.toContain("lib/toast");
    expect(home).toContain('import { signOut } from "../auth/session";');
  });

  it("the translation function a state cell hides is renamed in the pack's text too", async () => {
    const home = await page(
      `
      page Home(id: Order id) {
        route: "/orders/:id"
        state { t: string = "a" }
        body: Stack {
          Text { "Hello" }, Text { t }, OperationForm { SalesApi.closeOrder(id: id) }
        }
      }`,
    );
    expect(home).toContain('import { t as translate } from "../i18n";');
    expect(home).toContain('translate("pack.shadcn.noParameters.');
    expect(home).toContain('translate("WebApp.page.Home.text.');
    expect(home).not.toMatch(/(?<![\w$.])t\(/);
  });

  it("the translation function an action's parameter hides is renamed in a store", async () => {
    const cart = await page(
      `
      store Cart {
        state { note: string = "", title: string = "" }
        action write(t: string) { note := t  title := label(Order) }
      }
      page Home { route: "/" body: Button { "Go", onClick: go } action go() { Cart.write("x") } }`,
      "web/src/stores/cart.ts",
    );
    expect(cart).toContain('import { t as translate } from "../i18n";');
    expect(cart).toContain("translate(");
  });

  it("decimal.js is imported where a component's prop names the class", async () => {
    const files = await generateSystemFiles(
      app(`
      component Price(amount: money) { body: Text { "x" } }
      page Home { route: "/" body: Price { money("1.50") } }`),
    );
    for (const path of ["web/src/pages/home.tsx", "web/src/components/Price.tsx"])
      expect(files.get(path), path).toContain('import Decimal from "decimal.js";');
  });
});
