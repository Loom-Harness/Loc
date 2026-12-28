// The `Chart` primitive on react + shadcn.
//
// `Chart { kind: "bar", of: SalesApi.listSalesByStatus(), x: r => r.status, y: r
// => r.revenue }` plots a GROUPED query-time projection's LIST response.  What
// this pins, per piece:
//
//   - the `of:` read is HOISTED (`useListSalesByStatus(…)`) and the chart reads
//     the hook variable — never an unresolved receiver;
//   - the data binding falls back to `[]` (an empty chart mid-load, not a crash);
//   - the `x:`/`y:` lambdas unwrap to accessor field STRINGS — the chart's
//     `dataKey` and series name;
//   - the kind discriminator picks `<BarChart>` vs `<LineChart>`, and the
//     import merge registers only what renders;
//   - a chart is an image of data: `role="img"` + a derived `aria-label` on
//     the wrapper (the registry's a11y contract).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order is optimisticallyConcurrent {
        code: string
        total: money
        lineCount: int
        status: OrderStatus
        derived display: string = code
      }
      projection SalesByStatus {
        status: OrderStatus
        orders: int
        revenue: money
        from Order as o
        group by o.status
        select status = o.status, orders = count(), revenue = sum(o.total)
      }
    }
  }

  api SalesApi has routes(of: Sales)
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }

  ui WebApp has pages(of: [SalesApi]), home {
    page Dash {
      route: "/dash"
      title: "Dashboard"
      body: Stack {
        Chart { kind: "bar", of: SalesApi.listSalesByStatus(), x: r => r.status, y: r => r.revenue },
        Chart { kind: "line", of: SalesApi.listSalesByStatus(), x: r => r.status, y: r => r.orders, testid: "orders-chart" }
      }
    }
  }

  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: shadcn targets: api ui: WebApp { SalesApi: api } port: 3000 }
}
`;

/** The react deployable's emitted page, path-stripped off the system tree. */
async function dashPage(): Promise<string> {
  const all = await generateSystemFiles(SRC);
  const page = all.get("web/src/pages/dash.tsx");
  expect(page, "expected web/src/pages/dash.tsx to be emitted").toBeDefined();
  return page!;
}

describe("Chart walker emit (react + shadcn)", () => {
  it("hoists the projection read and binds its rows, `[]` while it loads", async () => {
    const page = await dashPage();
    expect(page).toContain('import { useListSalesByStatus } from "../api/routes";');
    expect(page).toMatch(/const listSalesByStatus = useListSalesByStatus\([^)]*\);/);
    // One hook for the two charts over the same read.
    expect(page.match(/= useListSalesByStatus\(/g)).toHaveLength(1);
    // The row is projected to the two plotted columns, with the SERIES coerced
    // to a number: a `money` field parses client-side into a `Decimal`, which
    // recharts accepts and then renders nothing.  Projecting (rather than
    // spreading `...r`) also drops the sibling money columns.
    // The enum column shows its label.
    expect(page).toMatch(
      /data=\{ \(listSalesByStatus\.data\?\.items \?\? \[\]\)\.map\(\(r\) => \(\{ status: .*\(r\.status\), revenue: Number\(r\.revenue\) \}\)\) \}/,
    );
    expect(page).not.toContain("unresolved");
    expect(page).not.toContain("undefined.");
  });

  it("discriminates the kind — <BarChart> for bar, <LineChart> for line", async () => {
    const page = await dashPage();
    expect(page).toContain("<BarChart data=");
    expect(page).toContain("<LineChart data=");
    expect(page).toMatch(/import \{[^}]*\bBarChart\b[^}]*\bLineChart\b[^}]*\} from "recharts";/);
  });

  it("unwraps x/y accessor lambdas to the dataKey and series field strings", async () => {
    const page = await dashPage();
    expect(page).toContain('<XAxis dataKey="status"');
    expect(page).toContain('<Bar dataKey="revenue"');
    expect(page).toContain('dataKey="orders"');
  });

  it("wraps the chart in role=img with a derived aria-label", async () => {
    const page = await dashPage();
    expect(page).toContain('role="img"');
    const name = (kind: string, y: string) =>
      new RegExp(
        `aria-label=\\{ \\[t\\("chrome\\.\\w+", "${kind}"\\), t\\([^)]*"${y}"\\), t\\([^)]*"Status"\\)\\]`,
      );
    expect(page).toMatch(name("Bar chart", "Revenue"));
    expect(page).toMatch(name("Line chart", "Orders"));
  });

  it("passes testid: through to the wrapper", async () => {
    expect(await dashPage()).toContain('data-testid="orders-chart"');
  });

  it("adds the chart dependency to package.json", async () => {
    const all = await generateSystemFiles(SRC);
    const pkg = all.get("web/package.json")!;
    expect(pkg).toContain('"recharts"');
  });
});
