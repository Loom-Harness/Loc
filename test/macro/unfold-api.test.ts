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

const ROUTES = `    route GET "/order/{id}" send Orders.GetOrderById
    route POST "/order" send Orders.CreateOrder
    httpStatus CreateOrder -> 201
    route POST "/order/{id}/update" send Orders.UpdateOrder
    route DELETE "/order/{id}" send Orders.DestroyOrder
    route GET "/order" send Orders.ListOrder
  }`;

describe("unfolding the macros of an api", () => {
  it("writes the routes into a body of its own, and keeps what the api covers", async () => {
    expect(await unfolded("api SalesApi has routes(of: Sales)", "routes")).toBe(
      `api SalesApi has routes(of: Sales) {\n${ROUTES}`,
    );
  });

  it("offers `routes` nothing where every route is written", async () => {
    const api = await unfolded("api SalesApi has routes(of: Sales)", "routes");
    expect(await unfoldMacro(asRoot(model(api)), "routes", "SalesApi")).toMatchObject({
      error: "cannot-unfold",
    });
  });

  it("leaves out the route and the status the author wrote", async () => {
    const api = `api SalesApi has routes(of: Sales) {
    route DELETE "/order/{id}" send Orders.DestroyOrder
    httpStatus CreateOrder -> 201
  }`;
    const out = await unfolded(api, "routes");
    expect(out.match(/DestroyOrder/g)).toHaveLength(1);
    expect(out.match(/httpStatus/g)).toHaveLength(1);
    expect(out).toContain("Orders.UpdateOrder");
  });

  it("puts a single route in the place of the macro that writes it", async () => {
    expect(
      await unfolded("api SalesApi has routes(of: Sales), getRoute(of: ByCode)", "getRoute"),
    ).toBe(`api SalesApi has routes(of: Sales) {
    route GET "/order/by_code" send Orders.GetOrderByCode
  }`);
  });
});
