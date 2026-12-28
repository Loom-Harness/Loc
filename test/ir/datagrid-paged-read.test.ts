// A view that needs every row of a paged handler's read (a `DataGrid`, a count):
// walked page by page where the route takes the page controls, refused where it
// does not.  The walk itself is driven
// in a browser (`test/behavioral/paged-ui.pw.ts`).

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { generateSystemFiles } from "../_helpers/index.js";

const CODE = "loom.datagrid-paged-read";
const GRID = `Column { "N", o => o.name }`;

const model = (path: string, body: string) => `
system S {
  subdomain D { context C has handlers {
    aggregate Order has crud { name: string  qty: int }
    query BigPage { page: int?  pageSize: int?  min: int }
    queryHandler BigPage(q: BigPage): Order paged extern;
  } }
  api Api { route GET "${path}" send C.BigPage }
  ui App { page M { route: "/m" body: ${body} } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 4000 }
  deployable web { platform: web targets: api ui: App { Api: api } design: shadcn port: 3000 }
}
`;
const codes = async (path: string, body: string) =>
  (await validate(model(path, body))).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

const view = (read: string, rows = "rows") =>
  `QueryView { of: ${read}, data: rows => DataGrid { rows: ${rows}, ${GRID} } }`;

describe(CODE, () => {
  it.each([
    ["in a view", view("Api.bigPage(min: 1)")],
    ["taking the read itself", `DataGrid { rows: Api.bigPage(min: 1), ${GRID} }`],
  ])("refuses a grid %s when the page is not a query parameter", async (_name, body) => {
    const found = (await validate(model("/big/{page}", body))).diagnostics.filter(
      (d) => d.code === CODE,
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("`Api.bigPage(…)`");
    expect(found[0]!.message).toContain("paged `Table`");
  });

  const counted = (read: string) => `QueryView { of: ${read}, data: rows => Text { rows.count } }`;

  it("refuses a count of the rows the same way", async () => {
    expect(await codes("/big/{page}", counted("Api.bigPage(min: 1)"))).toContain(CODE);
    expect(await codes("/big", counted("Api.bigPage(min: 1)"))).toEqual([]);
  });

  it("accepts it when the route takes both", async () => {
    expect(await codes("/big", view("Api.bigPage(min: 1)"))).toEqual([]);
  });

  it("leaves a view alone that asks for one page", async () => {
    expect(await codes("/big/{page}", view("Api.bigPage(page: 2, min: 1)"))).not.toContain(CODE);
  });
});

describe("the read a grid binds", () => {
  const files = async (body: string) => {
    const out = await generateSystemFiles(model("/big", body));
    return { page: out.get("web/src/pages/m.tsx")!, routes: out.get("web/src/api/routes.ts")! };
  };

  it("walks the pages, passing the handler's own argument", async () => {
    const { page, routes } = await files(view("Api.bigPage(min: 1)"));
    expect(page).toContain("useBigPageRows(1)");
    expect(routes).not.toContain("export function useBigPage(");
  });

  it.each([
    ["counts them", "Text { rows.count }"],
    ["filters them", 'Text { rows.where(r => r.name == "a").count }'],
    ["repeats them", "For { each: rows, r => Text { r.name } }"],
  ])("walks the pages for a body that %s", async (_name, body) => {
    const { page } = await files(`QueryView { of: Api.bigPage(min: 1), data: rows => ${body} }`);
    expect(page).toContain("useBigPageRows(1)");
  });

  it("keeps the one page of a body that reads the page itself", async () => {
    const { page } = await files(
      "QueryView { of: Api.bigPage(min: 1), data: rows => Text { rows.total } }",
    );
    expect(page).not.toContain("useBigPageRows");
  });

  it("keeps both hooks where another view reads one page", async () => {
    const { page, routes } = await files(
      `Stack { ${view("Api.bigPage(min: 1)")}, QueryView { of: Api.bigPage(page: 1, pageSize: 5, min: 1), data: rows => Text { rows.total } } }`,
    );
    expect(page).toContain("useBigPageRows(1)");
    expect(page).toContain("useBigPage(1, 5, 1)");
    expect(routes).toContain("export function useBigPage(");
    expect(routes).toContain("export function useBigPageRows(");
  });
});
