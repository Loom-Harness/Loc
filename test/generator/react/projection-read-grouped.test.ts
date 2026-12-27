// The GROUPED (`group by`) projection read: one row PER GROUP, served a page at a
// time.  The client's row schema mirrors the projection's row, the route client
// reads the page envelope around it, and a `QueryView` or `Chart` binds the rows
// as a list.  Sibling of `projection-read.test.ts`, which pins the singleton.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

/** One grouped projection; `page` supplies the binding under test. */
const src = (page: string) =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order is optimisticallyConcurrent {
        code: string
        total: money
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
        ${page}
      }
    }
  }

  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: shadcn targets: api ui: WebApp port: 3000 }
}
`);

const CHART_PAGE = `Chart { kind: "bar", of: SalesApi.listSalesByStatus(), x: r => r.status, y: r => r.revenue }`;

/** The react deployable's files, path-prefixed off the system tree. */
async function files(page = CHART_PAGE): Promise<Map<string, string>> {
  const all = await generateSystemFiles(src(page));
  const out = new Map<string, string>();
  for (const [path, content] of all) {
    if (path.startsWith("web/")) out.set(path.slice("web/".length), content);
  }
  return out;
}

describe("react grouped projection client", () => {
  it("wires the projections module for a grouped-only inventory", async () => {
    // A grouped projection alone is enough for the module.
    expect((await files()).has("src/api/projections.ts")).toBe(true);
  });

  it("emits the row schema and wraps it in z.array — the LIST response", async () => {
    const m = (await files()).get("src/api/projections.ts")!;
    expect(m).toContain("export const SalesByStatusRow = z.object({");
    expect(m).toContain("orders: z.number().int(),");
    expect(m).toContain("revenue: moneySchema,");
    expect(m).toContain("export const SalesByStatusResponse = z.array(SalesByStatusRow);");
    // The enum KEY renders INLINE (`z.enum([...])`), never as a reference to a
    // per-aggregate `<Enum>Schema` const this module doesn't import.
    expect(m).toContain('status: z.enum(["Draft", "Confirmed"])');
    expect(m).not.toContain("OrderStatusSchema");
  });

  it("hook hits the projection route and parses the page of rows", async () => {
    const m = (await files()).get("src/api/routes.ts")!;
    expect(m).toContain('import { SalesByStatusResponse } from "./projections";');
    expect(m).toMatch(
      /export function useListSalesByStatus\(page\?: [^,]+, pageSize\?: [^)]+\) \{/,
    );
    expect(m).toContain('queryKey: ["route", "listSalesByStatus", page, pageSize],');
    expect(m).toMatch(/await api\.get\(`\/projections\/sales_by_status\$\{search/);
    expect(m).toMatch(
      /return z\.object\(\{ items: SalesByStatusResponse, [^\n]*\}\)\.parse\(response\);/,
    );
  });
});

describe("grouped projection bindings in a page", () => {
  it("binds through Chart — hook hoisted, list data, no unresolved receiver", async () => {
    const page = (await files()).get("src/pages/dash.tsx")!;
    expect(page).toContain('import { useListSalesByStatus } from "../api/routes";');
    // A chart plots every group, so it asks for the largest page.
    expect(page).toContain("const listSalesByStatus = useListSalesByStatus(null, 500);");
    // The hook's LIST data reaches the chart projected to its two plotted
    // columns, with the series coerced to a number — a `money` series parses
    // into a `Decimal` no chart library can plot (see walker-chart.test.ts).
    expect(page).toContain("(listSalesByStatus.data?.items ?? []).map((r) => ({");
    expect(page).toContain("Number(r.revenue)");
    expect(page).not.toContain("unresolved");
    expect(page).not.toContain("undefined.SalesByStatus");
  });

  it("list-binds through QueryView like an aggregate list read", async () => {
    // The COLLECTION arms render: emptiness is the page's `items.length === 0`,
    // not the singleton's `.data &&` object check.
    const page = (
      await files(
        `QueryView { of: SalesApi.listSalesByStatus(page: 1, pageSize: 5), paged: true,
          empty: Text { "No data" },
<<<<<<< HEAD
          data: rows => For { each: rows, o => Text { o.status } } }`,
||||||| 58b1d3d0d8
          data: rows => Table {
            Column { "Status", o => o.status },
            Column { "Revenue", o => o.revenue },
            rows: rows } }`,
=======
          data: rows => Table {
            Column { "Status", o => o.status },
            Column { "Revenue", o => o.revenue },
            rows: rows.items } }`,
>>>>>>> origin/claude/fix2-train-9
      )
    ).get("src/pages/dash.tsx")!;
    expect(page).toContain("const listSalesByStatus = useListSalesByStatus(1, 5);");
    expect(page).toContain("listSalesByStatus.data && listSalesByStatus.data.items.length === 0");
    expect(page).toContain("listSalesByStatus.data && listSalesByStatus.data.items.length > 0");
    expect(page).not.toContain("unresolved");
  });
});
