import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

// The scaffold renders a bool cell through a ternary, whose condition has to be
// `bool` — an optional field is `bool?`.

const src = `
  system S {
    subdomain M {
      context C has handlers {
        aggregate Note is optimisticallyConcurrent, has crud { title: string  active: bool? }
      }
    }
    api A has routes(of: M)
    ui W has scaffold(subdomains: [M], api: [A]) { }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001 }
  }
`;

describe("scaffold over an optional bool", () => {
  it("validates", async () => {
    const { model, errors } = await parseString(src);
    expect(errors).toEqual([]);
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
