// A query condition that reads only parameters (`src/ir/util/param-term.ts`):
// admitted on the reference backend, refused on a frozen one, and a condition
// with no parameter at all stays refused.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

const model = (platform: string, filter: string): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Item has crud { kind: string }
    criterion By(kind: string?) of Item = ${filter}
    query Search { kind: string? }
    queryHandler Search(q: Search): Item paged { let r = Item.all(By(q.kind))  return r }
  } }
  api A has routes(of: D) { route GET "/search" send C.Search }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}
language D { term Item { plural: Items } }`;

const codes = async (platform: string, filter: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(model(platform, filter)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");

describe("parameter-only query conditions", () => {
  it("admits a null test on an optional parameter on node", async () => {
    expect(await codes("node", "kind == null || this.kind == kind")).toEqual([]);
  });

  it("refuses it on a frozen backend", async () => {
    expect(await codes("dotnet", "kind == null || this.kind == kind")).toContain(
      "loom.target-frozen-unsupported",
    );
  });

  it("still refuses a condition with no column and no parameter", async () => {
    expect(await codes("node", '"a" == "a" || this.kind == kind')).toContain(
      "loom.retrieval-where-not-queryable",
    );
  });

  it("does not read a bool parameter compared with a column as a condition of its own", async () => {
    const src = model("dotnet", "this.done == d")
      .replaceAll("kind: string?", "d: bool")
      .replace("By(q.kind))", "By(q.d))");
    expect(
      validateLoomModel(
        await buildLoomModel(src.replace("kind: string }", "kind: string  done: bool }")),
      ).filter((x) => x.severity === "error"),
    ).toEqual([]);
  });
});
