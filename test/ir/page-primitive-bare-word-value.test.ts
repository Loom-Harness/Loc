import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";

// The walker reads a closed-vocabulary argument from a string literal only, so a
// bare word would render as the default.

const src = (value: string) => `
  system S {
    subdomain M { context C { } }
    ui W { page P { route: "/p"  state { v: string = "ghost" }
      body: Button { "Save", variant: ${value} } } }
    deployable api { platform: node, contexts: [C], port: 3000, serves: none }
    deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
  }
`;

const codes = async (value: string) => {
  const { model } = await parseString(src(value), { validate: false });
  expect(await parseErrorsOf(src(value))).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
};

describe("a bare word as a closed-vocabulary argument", () => {
  it("is refused", async () => {
    expect(await codes("primary")).toEqual(["loom.page-primitive-unknown-arg-value"]);
  });

  it("admits the string, and no computed value, which every pack drops", async () => {
    expect(await codes('"primary"')).toEqual([]);
    expect(await codes("v")).toEqual(["loom.page-primitive-arg-form"]);
  });
});
