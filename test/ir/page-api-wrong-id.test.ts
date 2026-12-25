import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";

// A page's api call takes the id of the aggregate its operation is about.

const src = (param: string) =>
  bindUiApis(`
  system S {
    subdomain M { context C has handlers {
      aggregate A is optimisticallyConcurrent, has crud { n: string }
      aggregate Z is optimisticallyConcurrent, has crud { m: string }
    } }
    api Q has routes(of: M)
    ui W {
      page P(id: ${param}) {
        route: "/a/:id"
        title: "A"
        body: QueryView { of: Q.getZById(id: id), single: true, data: z => Stack { Text { z.m } } }
      }
    }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: Q, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
  }
`);

const codes = async (param: string) => {
  const { model, errors } = await parseString(src(param));
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
};

describe("an id passed to a page's api call", () => {
  it("admits the operation's own aggregate", async () => {
    expect(await codes("Z id")).toEqual([]);
  });

  it("refuses a value of another kind", async () => {
    expect(await codes("int")).toEqual(["loom.api-call-argument"]);
  });

  it("admits the id as the text a route carries", async () => {
    expect(await codes("string")).toEqual([]);
  });

  it("refuses another aggregate's", async () => {
    expect(await codes("A id")).toEqual(["loom.api-call-argument"]);
  });
});
