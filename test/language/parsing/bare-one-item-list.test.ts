// A list setting with one item may be written without brackets
// (target-language.md, "Separators"); two or more need them.  The bare and the
// bracketed spelling lower to the same model.

import { describe, expect, it } from "vitest";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { parseString } from "../../_helpers/parse.js";

const model = (contexts: string, dataSources: string, index: string) => `
system S {
  subdomain M {
    context C has handlers { aggregate Order has crud { code: string } }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, index: ${index} }
  deployable d {
    platform: node
    contexts: ${contexts}
    dataSources: ${dataSources}
    serves: A
    port: 4000
  }
}`;

describe("bare one-item list", () => {
  it("lowers like the bracketed form", async () => {
    const lower = async (src: string) => {
      const { model: ast, errors } = await parseString(src);
      expect(errors).toEqual([]);
      const [sys] = lowerModel(ast).systems;
      return sys!.deployables.map((d) => [d.contextNames, d.dataSourceNames]);
    };
    const bare = await lower(model("C", "st", "Order.code"));
    expect(bare).toEqual(await lower(model("[C]", "[st]", "[Order.code]")));
  });

  it("needs brackets for two items", async () => {
    const { errors } = await parseString(model("C, C", "st", "Order.code"));
    expect(errors.length).toBeGreaterThan(0);
  });
});
