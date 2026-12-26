// `loom.paged-param-reserved` — a paged read's own parameter may not reuse a
// paging query key (`PAGED_QUERY_PARAMS`: page / pageSize / sort / dir).
//
// Before the gate, a paged read with a `page` parameter generated on every
// backend with the key twice: `byRank(page: number, page: number, pageSize…)`
// (TS2300), `byRank(int page, int page, …)` (javac "already defined"),
// `def by_rank(self, page: int, page: int, …)` (Python "duplicate argument"),
// a C# query record with two `Page` properties, and an Elixir repo head binding
// `page` twice.  The refusal is the honest answer: the query key IS the name.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { PAGED_QUERY_PARAMS } from "../../src/ir/stdlib/generics.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.paged-param-reserved";

function handlerModel(handlerParam: string, criterionParam: string, ret = "Thing paged"): string {
  return `
system S {
  subdomain Core {
    context Shop has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string  rank: int }
      criterion Ranked(${criterionParam}: int) of Thing = rank == ${criterionParam}
      query ListRanked { ${handlerParam}: int }
      queryHandler ListRanked(q: ListRanked): ${ret} {
        let r = Thing.all(Ranked(q.${handlerParam}))
        return r
      }
    }
  }
  api A has routes(of: Core) { route GET "/ranked" send Shop.ListRanked }
  storage pg { type: postgres }
  resource s { for: Shop, kind: state, use: pg }
  deployable d { platform: node  contexts: [Shop]  dataSources: [s]  serves: A  port: 3000 }
}`;
}

/** A paged read whose own (handler) parameter is `param`. */
const findModel = (param: string, ret = "Thing paged") => handlerModel(param, "min", ret);

async function reserved(src: string) {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) => d.code === CODE);
}

describe("loom.paged-param-reserved", () => {
  it("the reserved set is the four paging query keys", () => {
    expect([...PAGED_QUERY_PARAMS]).toEqual(["page", "pageSize", "sort", "dir"]);
  });

  it.each([...PAGED_QUERY_PARAMS])("refuses a paged read parameter named '%s'", async (name) => {
    const diags = await reserved(findModel(name));
    expect(diags).toHaveLength(1);
    expect(diags[0]!.severity).toBe("error");
    expect(diags[0]!.message).toContain(`parameter '${name}'`);
    expect(diags[0]!.message).toContain(`paging query parameter '${name}'`);
    expect(diags[0]!.message).toContain("Rename the parameter");
  });

  // Python / Elixir spell the control `page_size`; .NET Pascal-cases the query
  // record's properties — both collide just the same.
  it.each([
    ["page_size", "pageSize"],
    ["Dir", "dir"],
    ["Page", "page"],
  ])("refuses '%s' as the snake-equal twin of '%s'", async (name, key) => {
    const diags = await reserved(findModel(name));
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain(`paging query parameter '${key}'`);
  });

  it("does not fire on a NON-paged read with a parameter named 'page'", async () => {
    expect(await reserved(findModel("page", "Thing[]"))).toEqual([]);
  });

  it.each([
    "pageNo",
    "sortKey",
    "direction",
    "rank",
    "pages",
  ])("does not fire on a paged read parameter named '%s'", async (name) => {
    expect(await reserved(findModel(name))).toEqual([]);
  });

  it("refuses a paged queryHandler parameter that is a paging key", async () => {
    const diags = await reserved(handlerModel("sort", "min"));
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("queryHandler 'ListRanked'");
    expect(diags[0]!.message).toContain("parameter 'sort'");
  });

  /** A paged handler over a `query` record with these further fields. */
  const recordModel = (fields: string, arg = "query.min") =>
    handlerModel("min", "min")
      .replace(
        "queryHandler ListRanked(min: int)",
        `query ListRankedQuery { min: int  ${fields} }\n      queryHandler ListRanked(query: ListRankedQuery)`,
      )
      .replace("Thing.all(Ranked(min))", `Thing.all(Ranked(${arg}))`);

  it.each([
    "page: int  pageSize: int",
    "page: int?  pageSize: int?  sort: string?  dir: string?",
  ])("takes `%s` in the query record as the paging parameters themselves", async (fields) => {
    expect(await reserved(recordModel(fields))).toEqual([]);
  });

  it.each([
    ["a field that only spells like one", "page_size: int", "Write it as 'pageSize'"],
    ["another type", "page: string", "Declare it 'page: int'"],
    ["a default", "pageSize: int = 50", "with no default"],
  ])("refuses %s", async (_label, fields, text) => {
    const diags = await reserved(recordModel(fields));
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining(text)]);
  });

  it("refuses a body that reads a paging field of its record", async () => {
    const diags = await reserved(recordModel("page: int", "query.page"));
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining("reads 'query.page'")]);
  });

  it("refuses a sort field on a read that answers in its own order", async () => {
    const src = recordModel("page: int  sort: string")
      .replace("Thing paged", "Totals paged")
      .replace("let r = Thing.all(Ranked(query.min))", "let r = Totals.all()")
      .replace(
        "criterion Ranked",
        "projection Totals { name: string  n: int  from Thing as t group by t.name select name = t.name, n = count() }\n      criterion Ranked",
      );
    const diags = await reserved(src);
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining("would sort nothing")]);
  });

  it("leaves the parameters of a hand-written body alone", async () => {
    const src = handlerModel("page", "min").replace(
      / \{\s*let r = Thing\.all\(Ranked\(page\)\)\s*return r\s*\}/,
      " extern",
    );
    expect(src).toContain("Thing paged extern");
    expect(await reserved(src)).toEqual([]);
  });

  it("refuses a criterion parameter a paged queryHandler threads into its synthesized find", async () => {
    const diags = await reserved(handlerModel("min", "page"));
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("criterion 'Ranked' parameter 'page'");
    expect(diags[0]!.message).toContain("findAllByRanked");
  });

  it("stays silent on a paged queryHandler + criterion with free names", async () => {
    expect(await reserved(handlerModel("min", "floor"))).toEqual([]);
  });
});
