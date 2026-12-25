// The scaffold's api refusals carry a quick fix: it names the api (or apis) that route the
// scaffolded contexts, and applying it leaves a model that validates clean.  The compiler only
// suggests; nothing here is picked by the toolchain.

import { describe, expect, it } from "vitest";
import { applyPatches } from "../../src/api/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { validate } from "../_helpers/versioned.js";

const model = (apis: string, scaffold: string): string =>
  bindUiApis(`
system S {
  subdomain Sales { context Orders has handlers { aggregate Order has crud { code: string } } }
  subdomain Stock { context Items has handlers { aggregate Item has crud { name: string } } }
  ${apis}
  storage db { type: postgres }
  resource st { for: Orders, kind: state, use: db }
  resource st2 { for: Items, kind: state, use: db }
  deployable svc { platform: node, contexts: [Orders, Items], dataSources: [st, st2], serves: [SalesApi, StockApi], port: 3000 }
  ui Web has ${scaffold} { framework: react }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}`);

const APIS = "api SalesApi has routes(of: Sales)\n  api StockApi has routes(of: Stock)";

const fixed = async (source: string, code: string): Promise<{ text: string; hint: string }> => {
  const report = await validate(source);
  const d = report.diagnostics.find((x) => x.code === code);
  expect(d, `${code} raised`).toBeDefined();
  const hint = d!.fixHint;
  expect(hint, `${code} carries a fix`).toBeDefined();
  const patch = hint!.patch ?? hint!.options![0]!.patch;
  return { text: (await applyPatches(source, [patch!])).text, hint: hint!.kind };
};

describe("loom.scaffold-api-required", () => {
  it("names the api that routes each scaffolded subdomain, and the fixes re-validate clean", async () => {
    const src = model(APIS, "scaffold(subdomains: [Sales, Stock])");
    const { text } = await fixed(src, "loom.scaffold-api-required");
    expect(text).toContain("scaffold(subdomains: [Sales, Stock], api: [SalesApi, StockApi])");
    // The ui names one more api now, so the binding has a fix of its own.
    const bound = await fixed(text, "loom.ui-binding-missing");
    expect((await validate(bound.text)).ok).toBe(true);
  });

  it("states the line to add when no api routes the subdomain, and offers no fix", async () => {
    const src = model(
      "api SalesApi has routes(of: Sales)",
      "scaffold(subdomains: [Sales, Stock])",
    ).replace("serves: [SalesApi, StockApi]", "serves: [SalesApi]");
    const d = (await validate(src)).diagnostics.find(
      (x) => x.code === "loom.scaffold-api-required",
    );
    expect(d?.message).toContain("`api StockApi has routes(of: Stock)`");
    expect(d?.fixHint).toBeUndefined();
  });
});

describe("loom.scaffold-api-unrouted", () => {
  it("adds the api that routes the aggregate no listed api does, and the fixes re-validate clean", async () => {
    const src = model(APIS, "scaffold(subdomains: [Sales, Stock], api: [SalesApi])");
    const d = (await validate(src)).diagnostics.find(
      (x) => x.code === "loom.scaffold-api-unrouted",
    );
    expect(d?.message).toContain("'StockApi'");
    const { text } = await fixed(src, "loom.scaffold-api-unrouted");
    expect(text).toContain("api: [SalesApi, StockApi]");
    // The ui names one more api now, so the binding has a fix of its own.
    const bound = await fixed(text, "loom.ui-binding-missing");
    expect((await validate(bound.text)).ok).toBe(true);
  });
});
