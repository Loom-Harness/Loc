// `has scaffold(…)` on a ui whose pages call apis is refused with the line to write
// instead, and the quick fix writes it: applying it leaves a model that validates clean.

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

const CODE = "loom.removed-scaffold";
const refusal = async (src: string) =>
  (await validate(src)).diagnostics.filter((d) => d.code === CODE);

describe(CODE, () => {
  it("writes the apis the call names, with `home`, and the model validates", async () => {
    const src = model(APIS, "scaffold(subdomains: [Sales, Stock], api: [SalesApi, StockApi])");
    const { text } = await fixed(src, CODE);
    expect(text).toContain("ui Web has pages(of: [SalesApi, StockApi]), home {");
    expect((await validate(text)).ok).toBe(true);
  });

  it("finds the api that routes each context when the call names none", async () => {
    const src = model(APIS, "scaffold(contexts: [Orders])").replace(
      "ui: Web",
      "ui: Web { SalesApi: svc }",
    );
    const { text } = await fixed(src, CODE);
    expect(text).toContain("ui Web has pages(of: [SalesApi]), home {");
    expect((await validate(text)).ok).toBe(true);
  });

  it("replaces every page macro of the header once, and keeps a `home` that stands there", async () => {
    const src = model(
      APIS,
      "scaffoldAggregate(of: Order, api: [SalesApi]), home, scaffoldAggregate(of: Item, api: [StockApi])",
    );
    expect(await refusal(src)).toHaveLength(1);
    const { text } = await fixed(src, CODE);
    expect(text).toContain("ui Web has pages(of: [SalesApi, StockApi]), home {");
  });

  it("says which pages come along when the api routes more than was scaffolded", async () => {
    const two = model(APIS, "scaffold(aggregates: [Order], api: [SalesApi])").replace(
      "aggregate Order has crud { code: string }",
      "aggregate Order has crud { code: string } aggregate Note has crud { text: string }",
    );
    expect((await refusal(two))[0]?.message).toContain("It builds pages for 'Note' too");
    const all = model(APIS, "scaffold(aggregates: [Order], api: [SalesApi])");
    expect((await refusal(all))[0]?.message).not.toContain("too");
  });

  it("states the declaration to add when no api routes a context, and offers no fix", async () => {
    const src = model(
      "api SalesApi has routes(of: Sales)",
      "scaffold(subdomains: [Sales, Stock])",
    ).replace("serves: [SalesApi, StockApi]", "serves: [SalesApi]");
    const [d] = await refusal(src);
    expect(d?.message).toContain("`api StockApi has routes(of: Stock)`");
    expect(d?.fixHint).toBeUndefined();
  });

  it("asks which api the pages call when several route a context, and offers no fix", async () => {
    const src = model(
      `${APIS}\n  api OtherApi has routes(of: Sales)`,
      "scaffold(subdomains: [Sales])",
    );
    const [d] = await refusal(src);
    expect(d?.message).toContain("Several apis route 'Orders'");
    expect(d?.fixHint).toBeUndefined();
  });

  it("leaves a ui a frozen target renders alone", async () => {
    const src = model(APIS, "scaffold(subdomains: [Sales, Stock], api: [SalesApi, StockApi])");
    expect(await refusal(src.replace("design: shadcn", "design: mantine"))).toEqual([]);
    expect(
      await refusal(
        src
          .replace("framework: react", "framework: vue")
          .replace("design: shadcn", "design: vuetify"),
      ),
    ).toEqual([]);
  });
});
