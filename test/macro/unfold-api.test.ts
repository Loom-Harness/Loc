// Where the unfold of an api's macros writes.  That it changes no meaning is the unfold
// gate's (`unfold-same-meaning-*.test.ts`).

import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { unfoldMacro } from "../../src/api/refactor.js";
import { asRoot, validate } from "../_helpers/versioned.js";

const model = (api: string): string => `system S {
  subdomain Sales {
    context Orders has handlers, getHandler(of: ByCode) {
      aggregate Order has crud { code: string }
      criterion ByCode(c: string) of Order = code == c
    }
  }
  ${api}
}
`;

/** The api of `model(api)` once `macro` is unfolded. */
async function unfolded(api: string, macro: string): Promise<string> {
  const source = asRoot(model(api));
  const result = await unfoldMacro(source, macro, "SalesApi");
  if (!("edits" in result)) throw new Error(JSON.stringify(result));
  const text = TextDocument.applyEdits(TextDocument.create("m", "ddd", 0, source), result.edits);
  const errors = (await validate(text)).diagnostics.filter((d) => d.severity === "error");
  expect(errors).toEqual([]);
  return text.slice(text.indexOf("api SalesApi"), text.lastIndexOf("\n}"));
}

describe("unfolding the macros of an api", () => {
  it("refuses `routes`, which says what the api covers", async () => {
    const source = asRoot(model("api SalesApi has routes(of: Sales)"));
    expect(await unfoldMacro(source, "routes", "SalesApi")).toMatchObject({
      error: "cannot-unfold",
      message: expect.stringContaining("which subdomain the api covers"),
    });
  });

  it("writes the route into the body the api has", async () => {
    const api = `api SalesApi has routes(of: Sales), getRoute(of: ByCode) {
    route DELETE "/order/{id}" send Orders.DestroyOrder
  }`;
    expect(await unfolded(api, "getRoute")).toBe(`api SalesApi has routes(of: Sales) {
    route DELETE "/order/{id}" send Orders.DestroyOrder
    route GET "/order/by_code" send Orders.GetOrderByCode
  }`);
  });

  it("puts a single route in the place of the macro that writes it", async () => {
    expect(
      await unfolded("api SalesApi has routes(of: Sales), getRoute(of: ByCode)", "getRoute"),
    ).toBe(`api SalesApi has routes(of: Sales) {
    route GET "/order/by_code" send Orders.GetOrderByCode
  }`);
  });
});
