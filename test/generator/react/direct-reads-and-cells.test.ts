// What a booted page does not show: which hook a page binds, that a value cell
// keeps its spelling, and where the whole-list read is NOT taken.  The rows, the
// cells and the navigation themselves are driven in a browser
// (`test/behavioral/route-read-ui.pw.ts`, `test/behavioral/paged-ui.pw.ts`).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const page = async (body: string, file = "x"): Promise<string> => {
  const files = await generateSystemFiles(`
system S {
  subdomain D { context C has handlers { aggregate Order has crud { name: string  qty: int } } }
  api Api has routes(of: D)
  ui App {
    page Item(id: Order id) { route: "/order/:id" body: Text { "x" } }
    page X { route: "/x" 
      body: ${body} }
    page Y(id: Order id) { route: "/y/:id"
      action plain() { navigate(X()) }
      action filled() { navigate(Item(id)) }
      body: Stack { Button { "p", onClick: plain }, Button { "f", onClick: filled } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 4000 }
  deployable web { platform: web targets: api ui: App { Api: api } design: shadcn port: 3000 }
}
language Domain { term Order { plural: Orders } }
`);
  return files.get(`web/src/pages/${file}.tsx`)!;
};

const GRID = `DataGrid { rows: rows, Column { "N", o => o.name } }`;
const view = (of: string, data: string): string => `QueryView { of: ${of}, data: rows => ${data} }`;

describe("a grid's view reads the whole list", () => {
  it("binds the read of every page, beside the paged one of another view", async () => {
    const tsx = await page(
      `Stack { ${view("Api.listOrders()", `Stack { Text { rows.total }, ${GRID} }`)},
        ${view("Api.listOrders()", "Text { rows.total }")} }`,
    );
    expect(tsx).toContain("const allOrders = useOrderOptions();");
    expect(tsx).toContain("{allOrders.data.length}");
    expect(tsx).toContain("const orders = useOrderList();");
    expect(tsx).toContain("{orders.data.total}");
  });

  it.each([
    ["asks for a page", view("Api.listOrders(page: 2, pageSize: 5)", GRID)],
    [
      "says it is paged",
      `QueryView { of: Api.listOrders(), paged: true, data: rows => ${GRID.replace("rows: rows", "rows: rows.items")} }`,
    ],
    ["has no grid", view("Api.listOrders()", "Text { rows.total }")],
  ])("keeps one page for a view that %s", async (_name, body) => {
    expect(await page(body)).not.toContain("useOrderOptions");
  });
});

describe("a column that chooses", () => {
  it("keeps a choice between values an expression", async () => {
    const tsx = await page(
      view(
        "Api.listOrders(page: 1, pageSize: 5)",
        `Table { rows: rows, Column { "Q", o => match { o.qty > 1 => "many", else => "one" } } }`,
      ),
    );
    expect(tsx).toMatch(
      /<TableCell>\{\(\(row\.qty > 1\) \? t\("[^"]+", "many"\) : t\("[^"]+", "one"\)\)\}<\/TableCell>/,
    );
  });
});

describe("navigate", () => {
  it("fills a typed page link's parameter, and keeps a plain page a literal route", async () => {
    const tsx = await page(view("Api.listOrders()", "Text { rows.total }"), "y");
    expect(tsx).toContain('navigate("/x")');
    expect(tsx).toContain('navigate(("/order/" + String(id)))');
  });
});
