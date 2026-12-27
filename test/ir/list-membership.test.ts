// A column tested against a list parameter (`src/ir/util/list-membership.ts`):
// admitted on the reference backend, refused on a frozen one, and refused where
// the value looked for is not a column.  What it answers is the corpus fixture
// `query-conditions`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

const model = (platform: string, filter: string, extra = ""): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Item has crud { kind: string  tag: string? }
    criterion By(kinds: string[], k: string) of Item = ${filter}
    query Search { kinds: string[]  k: string }
    queryHandler Search(q: Search): Item paged { let r = Item.all(By(q.kinds, q.k))  return r }
    ${extra}
  } }
  api A has routes(of: D) { route POST "/search" send C.Search }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}
language D { term Item { plural: Items } }`;

const errors = async (platform: string, filter: string, extra?: string) =>
  validateLoomModel(await buildLoomModel(model(platform, filter, extra))).filter(
    (d) => d.severity === "error",
  );

describe("list membership in a query condition", () => {
  it.each([
    "kinds.contains(this.kind)",
    "not kinds.contains(this.tag)",
    "this.kind == k or (kinds.contains(this.kind) and this.tag == null)",
  ])("admits `%s` on node", async (filter) => {
    expect(await errors("node", filter)).toEqual([]);
  });

  it.each([
    "kinds.contains(this.kind)",
    "this.kind == k and not kinds.contains(this.kind)",
  ])("refuses `%s` on a frozen backend", async (filter) => {
    const found = (await errors("dotnet", filter)).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(found.map((d) => d.message)).toContainEqual(
      expect.stringContaining("a list parameter (`ids.contains(this.id)`)"),
    );
  });

  it("refuses a membership that reads no column", async () => {
    const found = await errors("node", "kinds.contains(k)");
    expect(found.map((d) => d.code)).toEqual(["loom.retrieval-where-not-queryable"]);
    expect(found[0]!.message).toContain("something other than a column");
  });
});
