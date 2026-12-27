// Table props beyond its columns: `rowTestid:` puts a test id on each row, and
// `striped` / `highlight` / `sticky` are the Mantine Table's `striped` /
// `highlightOnHover` / `stickyHeader`.
//
// What this test pins:
//   1. `striped: true` adds `striped` to the root `<Table>` opening tag.
//   2. `highlight: true` adds `highlightOnHover`.
//   3. `sticky: true` adds `stickyHeader`.
//   4. `rowTestid: r => <expr>` binds `r` to the row and emits
//      `data-testid={<expr>}` on each row.
//   5. A Table without these props carries none of them.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const buildAndGenerate = generateSystemFiles;

const ordersTableBody = (tableBody: string, actions = "") =>
  bindUiApis(`
  system S {
    api SalesApi has routes(of: Sales)
    subdomain Sales {
      context C has handlers {
        aggregate Order {
          customerId: string
          derived display: string = customerId
          status:     string
        }
      }
    }
    ui WebApp {
      page OrdersList { route: "/orders"  ${actions}  body: ${tableBody} }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [C], dataSources: [cState], serves: SalesApi, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
  }
`);

/** A Mantine table of literal rows: the style props belong to that pack's Table,
 *  and a frozen pack renders no api read. */
const mantineTable = async (props: string): Promise<string> => {
  const files = await buildAndGenerate(
    ordersTableBody(`Table { rows: ["a", "b"], ${props} Column { "ID", o => o } }`).replace(
      "design: shadcn",
      "design: mantine",
    ),
  );
  return files.get("web/src/pages/orders-list.tsx")!;
};

const ordersTable = async (props: string, actions = ""): Promise<string> => {
  const files = await buildAndGenerate(
    ordersTableBody(
      `QueryView { of: SalesApi.listOrder(), paged: true, data: rows => Table {
          rows: rows.items, ${props}
          Column { "ID", o => o.id }
        } }`,
      actions,
    ),
  );
  return files.get("web/src/pages/orders-list.tsx")!;
};

describe("Table style props (mantine)", () => {
  it("striped: true adds `striped` to the <Table> opening tag", async () => {
    const tsx = await mantineTable("striped: true,");
    expect(tsx).toMatch(/<Table[^>]*\bstriped\b/);
    expect(tsx).not.toMatch(/<Table[^>]*\bhighlightOnHover\b/);
    expect(tsx).not.toMatch(/<Table[^>]*\bstickyHeader\b/);
  });

  it("highlight: true adds `highlightOnHover`", async () => {
    expect(await mantineTable("highlight: true,")).toMatch(/<Table[^>]*\bhighlightOnHover\b/);
  });

  it("sticky: true adds `stickyHeader`", async () => {
    expect(await mantineTable("sticky: true,")).toMatch(/<Table[^>]*\bstickyHeader\b/);
  });

  it("all three style toggles combine without losing ordering", async () => {
    expect(await mantineTable("striped: true, highlight: true, sticky: true,")).toMatch(
      /<Table striped highlightOnHover stickyHeader>/,
    );
  });

  it("a Table without style props carries none", async () => {
    expect(await mantineTable("")).toMatch(/<Table>\s/);
  });
});

describe("Table row props", () => {
  it('rowTestid: r => "prefix-" + r.id emits data-testid={…} on each <TableRow>', async () => {
    expect(await ordersTable(`rowTestid: r => "orders-row-" + r.id,`)).toMatch(
      /<TableRow key=\{ row\.id \} data-testid=\{ \("orders-row-" \+ row\.id\) \}>/,
    );
  });

  it("rowTestid + onRowClick compose on the same <TableRow>", async () => {
    const tsx = await ordersTable(
      `rowTestid: r => "orders-row-" + r.id, onRowClick: openRow,`,
      `action openRow(o: Order) { navigate("/orders") }`,
    );
    // Both attrs land on the same opening tag.
    expect(tsx).toMatch(/<TableRow[^>]*\bdata-testid=\{[^>]*\bonClick=\{/);
  });

  it("a Table without row props emits a bare <Table> and a keyed row", async () => {
    const tsx = await ordersTable("");
    expect(tsx).toMatch(/<Table>\s/);
    expect(tsx).toMatch(/<TableRow key=\{ row\.id \}>/);
  });
});
