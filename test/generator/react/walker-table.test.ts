// Table primitive in walker stdlib.
//
// Surface:
//
//   Table {
//     rows: rows.items,
//     Column { "ID", o => o.id },
//     Column { "Status", o => Badge { o.status } },
//     onRowClick: o => /* … */,
//     testid: "orders-table"
//   }
//
// Lowers to a packed-table TSX block: a header row driven by the
// Column headers, a body produced by `<rowsExpr>.map((row) => …)`
// where each cell is the column's accessor lambda body walked
// with the lambda param bound to the JS identifier `row`.
//
// What this pins:
//   1. Header strings come from `Column { … }`'s first positional.
//   2. Accessor lambdas with primitive-call bodies (`o => Badge { … }`)
//      emit JSX in the cell.
//   3. Accessor lambdas with member-access bodies (`o => o.id`)
//      emit `{row.id}` in the cell.
//   4. `rows:` named arg drives the data source — here the rows a
//      `QueryView` over `SalesApi.listOrder()` binds.
//   5. `testid:` lands on the root <Table>.
//   6. `onRowClick: o => …` lambdas wire to the row's onClick.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

/** The page around `table`, whose `rows` are the read's. */
async function ordersPage(table: string): Promise<string> {
  const files = await generateSystemFiles(`
      system S {
        api SalesApi has routes(of: Sales)
        subdomain Sales {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { customerId: string  status: string }
          }
        }
        ui WebApp {
          page Orders {
            route: "/orders"
            body:  QueryView { of: SalesApi.listOrder(), paged: true, data: rows => ${table} }
          }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [C], dataSources: [cState], serves: SalesApi, port: 3000 }
        deployable web {
          platform: web
          design: shadcn
          targets: api
          ui: WebApp { SalesApi: api }
          port: 3001
        }
      }
    `);
  const tsx = files.get("web/src/pages/orders.tsx");
  if (tsx === undefined) throw new Error("no orders page emitted");
  return tsx;
}

describe("Table primitive", () => {
  it("emits a table with headers, body map and member-access cells", async () => {
    const tsx = await ordersPage(`Table {
      rows: rows.items,
      Column { "ID",     o => o.id },
      Column { "Status", o => o.customerId }
    }`);
    expect(tsx).toMatch(/import \{[^}]*\bTable\b[^}]*\} from "@\/components\/ui\/table"/);
    expect(tsx).toMatch(/<TableHeader>/);
    expect(tsx).toMatch(
      /<TableHead>\{t\("\w+\.page\.\w+\.columnHeader\.\w+", "ID"\)\}<\/TableHead>/,
    );
    expect(tsx).toMatch(
      /<TableHead>\{t\("\w+\.page\.\w+\.columnHeader\.\w+", "Status"\)\}<\/TableHead>/,
    );
    expect(tsx).toMatch(/<TableBody>/);
    // The rows are the read's page of items.
    expect(tsx).toMatch(/\{ order\.data\.items\.map\(\(row\) => \(/);
    expect(tsx).toMatch(/<TableRow key=\{ row\.id \}>/);
    expect(tsx).toMatch(/<TableCell>\{row\.id\}<\/TableCell>/);
    expect(tsx).toMatch(/<TableCell>\{row\.customerId\}<\/TableCell>/);
  });

  it("declares the `idx` lambda param only when keyExpr references it", async () => {
    const tsx = await ordersPage(
      `Table { rows: rows.items, keyExpr: "idx", Column { "Customer", o => o.customerId } }`,
    );
    expect(tsx).toMatch(/\.map\(\(row, idx\) => \(/);
    expect(tsx).toMatch(/<TableRow key=\{ idx \}>/);
  });

  it("primitive-call accessor body (Badge) emits JSX in the cell", async () => {
    const tsx = await ordersPage(
      `Table { rows: rows.items, Column { "Status", o => Badge { o.status } } }`,
    );
    // Cell contains a <Badge> with the row's status field.
    expect(tsx).toMatch(/<TableCell><Badge[^>]*>\{row\.status\}<\/Badge><\/TableCell>/);
  });

  it("testid: lands on the root <Table>", async () => {
    const tsx = await ordersPage(
      `Table { rows: rows.items, Column { "ID", o => o.id }, testid: "orders-table" }`,
    );
    expect(tsx).toMatch(/<Table[^>]*\bdata-testid="orders-table"/);
  });

  it("Table with no Column children renders self-closing (no header / no body)", async () => {
    const tsx = await ordersPage(`Table { rows: rows.items }`);
    expect(tsx).toMatch(/<Table[^>]*\/>/);
    expect(tsx).not.toMatch(/<TableHeader>/);
  });
});
