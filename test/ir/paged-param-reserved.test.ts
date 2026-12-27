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
import { pageRouteOperationsOf } from "../../src/ir/util/route-operations.js";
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

/** A paged read whose query record holds the field `param`. */
const findModel = (param: string, ret = "Thing paged") => handlerModel(param, "min", ret);

async function reserved(src: string) {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) => d.code === CODE);
}

describe("loom.paged-param-reserved", () => {
  it("the reserved set is the four paging query keys", () => {
    expect([...PAGED_QUERY_PARAMS]).toEqual(["page", "pageSize", "sort", "dir"]);
  });

  // Python / Elixir spell the control `page_size`; .NET Pascal-cases the query
  // record's properties — both collide just the same.
  it.each([
    ["page_size", "pageSize"],
    ["Page", "page"],
  ])("refuses '%s' as the snake-equal twin of '%s'", async (name, key) => {
    const diags = await reserved(recordModel(`${name}: int`));
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain(`paging query parameter '${key}'`);
  });

  it("does not fire on a NON-paged read with a field named 'page'", async () => {
    expect(await reserved(findModel("page", "Thing[]"))).toEqual([]);
  });

  it.each([
    "sortKey",
    "sortDir",
  ])("refuses a criterion parameter '%s', the name a call gives the control", async (name) => {
    const diags = await reserved(handlerModel("min", name));
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining(`parameter '${name}'`)]);
  });

  it.each([
    "pageNo",
    "sorting",
    "direction",
    "rank",
    "pages",
  ])("does not fire on a paged read's field named '%s'", async (name) => {
    expect(await reserved(findModel(name))).toEqual([]);
  });

  /** A paged handler over a `query` record with these further fields. */
  const recordModel = (fields: string, arg = "q.min") =>
    handlerModel("min", "min")
      .replace("query ListRanked { min: int }", `query ListRanked { min: int  ${fields} }`)
      .replace("Thing.all(Ranked(q.min))", `Thing.all(Ranked(${arg}))`);

  it.each([
    "page: int  pageSize: int",
    "page: int?  pageSize: int?  sortKey: string?  sortDir: string?",
  ])("takes `%s` in the query record as the paging parameters themselves", async (fields) => {
    expect(await reserved(recordModel(fields))).toEqual([]);
  });

  it.each([
    ["a field that only spells like one", "page_size: int", "Write it as 'pageSize'"],
    ["another type", "page: string", "Declare it 'page: int'"],
    ["the query key of the sort column", "sort: string?", "Write 'sortKey: string'"],
    ["the query key of the direction", "dir: string?", "Write 'sortDir: string'"],
    ["the snake-equal twin of a query key", "Dir: string?", "Write 'sortDir: string'"],
    ["a default", "pageSize: int = 50", "with no default"],
  ])("refuses %s", async (_label, fields, text) => {
    const diags = await reserved(recordModel(fields));
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining(text)]);
  });

  it("refuses a body that reads a paging field of its record", async () => {
    const diags = await reserved(recordModel("page: int", "q.page"));
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining("reads 'q.page'")]);
  });

  it("refuses a sort field on a read that answers in its own order", async () => {
    const src = recordModel("page: int  sortKey: string")
      .replace("Thing paged", "Totals paged")
      .replace("let r = Thing.all(Ranked(q.min))", "let r = Totals.all()")
      .replace(
        "criterion Ranked",
        "projection Totals { name: string  n: int  from Thing as t group by t.name select name = t.name, n = count() }\n      criterion Ranked",
      );
    const diags = await reserved(src);
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining("would sort nothing")]);
  });

  it("leaves the record of a hand-written body alone", async () => {
    const src = handlerModel("page", "min").replace(
      / \{\s*let r = Thing\.all\(Ranked\(q\.page\)\)\s*return r\s*\}/,
      " extern",
    );
    expect(src).toContain("Thing paged extern");
    expect(await reserved(src)).toEqual([]);
  });

  it("refuses the query key in the record of a hand-written body", async () => {
    const src = handlerModel("sort", "min").replace(
      / \{\s*let r = Thing\.all\(Ranked\(q\.sort\)\)\s*return r\s*\}/,
      " extern",
    );
    expect(src).toContain("Thing paged extern");
    const diags = await reserved(src);
    expect(diags.map((d) => d.message)).toEqual([expect.stringContaining("Write 'sortKey: ")]);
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

// Gate for the one spelling of the sort pair in a model: a page or a `test e2e`
// names `sortKey` / `sortDir` on every paged operation, and the request carries
// `sort` / `dir`.
describe("the sort pair of a paged operation", () => {
  const model = (args: string) =>
    handlerModel("min", "min").replace(
      /\}$/,
      `  ui Web { framework: react
    page Home { route: "/" state { k: string = "name"  dir: string = "asc" }
      body: QueryView { of: A.listRanked(min: 1, ${args}), data: ts => Text { string(ts.length) } } }
  }
}`,
    );

  it("is `sortKey` and `sortDir` on a call, `sort` and `dir` on the wire", async () => {
    const { model: ast } = await parseString(model("sortKey: k, sortDir: dir"), {
      validate: false,
    });
    const loom = enrichLoomModel(lowerModel(ast));
    expect(validateLoomModel(loom).filter((d) => d.severity === "error")).toEqual([]);
    const sys = loom.systems[0]!;
    const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
    const op = pageRouteOperationsOf(sys.apis[0]!.routes, contexts).find(
      (o) => o.id === "listRanked",
    )!;
    expect(op.params.map((p) => [p.name, p.wire])).toEqual([
      ["min", "min"],
      ["page", "page"],
      ["pageSize", "pageSize"],
      ["sortKey", "sort"],
      ["sortDir", "dir"],
    ]);
  });

  it("names the word to write when a call passes the query key", async () => {
    const { model: ast } = await parseString(model("sortKey: k, dir: dir"), { validate: false });
    const messages = validateLoomModel(enrichLoomModel(lowerModel(ast)))
      .filter((d) => d.severity === "error")
      .map((d) => d.message);
    expect(messages).toEqual([expect.stringContaining("Did you mean 'sortDir'?")]);
  });

  it("names the word to write for a `sort:` slot holding a text", async () => {
    const { errors } = await parseString(model('sort: "name"'), { validate: true });
    expect(errors.join("\n")).toContain("'sortKey:'");
  });
});
