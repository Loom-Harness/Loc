// Button accepts `disabled:` and `loading:` named args, each a bool expression:
//
//   Button { "Save", disabled: busy, loading: busy, onClick: save }
//
// `loading:` is asserted on the Mantine pack, whose Button has the prop.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const buildAndGenerate = generateSystemFiles;

const SCAFFOLD = `
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent, has crud { name: string }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
`;

describe("Button disabled: + loading: named args", () => {
  it("Button { disabled: <bool-state> } emits the disabled attr", async () => {
    const files = await buildAndGenerate(
      bindUiApis(`
      system S {
        ${SCAFFOLD}
        ui WebApp {
          page X {
            route: "/x"
            state { busy: bool = false }
            body: Button { "Save", disabled: busy }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
      }
    `),
    );
    const content = files.get("web/src/pages/x.tsx")!;
    expect(content).toMatch(/<Button disabled=\{busy\}>\{t\("[^"]*", "Save"\)\}<\/Button>/);
  });

  it("Button { loading: <ref> } emits the loading attr (mantine pack)", async () => {
    const files = await buildAndGenerate(
      bindUiApis(`
      system S {
        ${SCAFFOLD}
        ui WebApp {
          page X {
            route: "/x"
            state { busy: bool = false }
            body: Button { "Save", loading: busy }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    `),
    );
    const content = files.get("web/src/pages/x.tsx")!;
    expect(content).toMatch(/<Button loading=\{busy\}>\{t\("[^"]*", "Save"\)\}<\/Button>/);
  });

  it("disabled + loading + onClick all on one Button — wired together", async () => {
    const files = await buildAndGenerate(
      bindUiApis(`
      system S {
        ${SCAFFOLD}
        ui WebApp {
          page X {
            route: "/x"
            state { busy: bool = false }
            action save() { busy := true }
            body: Button { "Save", disabled: busy, loading: busy, onClick: save }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    `),
    );
    const content = files.get("web/src/pages/x.tsx")!;
    expect(content).toMatch(
      /<Button onClick=\{save\} disabled=\{busy\} loading=\{busy\}>\{t\("[^"]*", "Save"\)\}<\/Button>/,
    );
  });

  it("Button without disabled/loading is unaffected (no extra attrs)", async () => {
    const files = await buildAndGenerate(
      bindUiApis(`
      system S {
        ${SCAFFOLD}
        ui WebApp {
          page X { route: "/x" body: Button { "Plain" } }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
      }
    `),
    );
    const content = files.get("web/src/pages/x.tsx")!;
    expect(content).toMatch(/<Button>\{t\("[^"]*", "Plain"\)\}<\/Button>/);
    expect(content).not.toMatch(/disabled=/);
    expect(content).not.toMatch(/loading=/);
    // a11y: a plain button gets no aria-label (its visible text is the name).
    expect(content).not.toMatch(/aria-label=/);
  });

  it("Button { label: … } emits an aria-label accessible name (a11y)", async () => {
    const files = await buildAndGenerate(
      bindUiApis(`
      system S {
        ${SCAFFOLD}
        ui WebApp {
          page X {
            route: "/x"
            body: Button { icon: "trash", label: "Delete order" }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
      }
    `),
    );
    const content = files.get("web/src/pages/x.tsx")!;
    // The `label:` hint becomes the button's aria-label (its accessible name);
    // the glyph rides the rightSection icon slot.  This app has extractable
    // strings, so i18n is on and the name binds through `t()` (M-T1.11,
    // `buttonAria` slot) — a string-less app keeps the static `aria-label="…"`.
    expect(content).toMatch(
      /<Button[^>]*\baria-label=\{t\("\w+\.page\.X\.buttonAria\.\w+", "Delete order"\)\}/,
    );
  });
});
