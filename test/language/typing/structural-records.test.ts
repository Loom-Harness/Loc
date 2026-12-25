// Payload-family records are structurally typed: exactly the same field names,
// each value field assignable to the slot's (`isAssignable`).

import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";

const system = (platform: string, value: string, body = "return Shop.pull()") => `
language D { term Order { plural: Orders } }
system S {
  subdomain D { context C has handlers {
    payload PartnerLine ${value}
    payload Line { sku: string  qty: int? }
    payload Other = PartnerLine or Line
    port Shop { read pull(): PartnerLine }
    aggregate Order has crud { code: string }
    query Pull { }
    queryHandler Pull(q: Pull): Line { let o = Shop.pull()  ${body.replace("Shop.pull()", "o")} }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  adapter FakeShop for Shop
  deployable d { platform: ${platform} contexts: [C] dataSources: [st] serves: A adapters: [FakeShop] port: 3000 }
}`;

const errors = async (src: string): Promise<string[]> =>
  (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);

describe("structural assignability of payload records", () => {
  it("fits a record with the same fields, a value fitting its slot's field", async () => {
    expect(await errors(system("node", "{ sku: string  qty: int }"))).toEqual([]);
  });

  it.each([
    ["an extra field", "{ sku: string  qty: int  note: string }"],
    ["a missing field", "{ sku: string }"],
    ["a renamed field", "{ sku: string  count: int }"],
    ["a field of another type", "{ sku: int  qty: int }"],
    ["an optional field for a required one", "{ sku: string?  qty: int }"],
  ])("refuses %s", async (_label, value) => {
    expect((await errors(system("node", value))).join("\n")).toContain("PartnerLine");
  });

  it("a union slot stays nominal: the variant's name is the wire tag", async () => {
    const src = system("node", "{ sku: string  qty: int? }")
      .replace("payload Other = PartnerLine or Line", "payload Third { n: int }")
      .replace(
        "query Pull { }  queryHandler Pull(q: Pull): Line",
        "queryHandler Pull(): Line or Third",
      );
    expect((await errors(src)).join("\n")).toContain("PartnerLine");
  });

  it("a frozen backend refuses the crossing", async () => {
    const found = (await errors(system("dotnet", "{ sku: string  qty: int }"))).join("\n");
    expect(found).toContain("handler 'Pull' (answering 'PartnerLine' for 'Line')");
  });
});
