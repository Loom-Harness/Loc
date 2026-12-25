// String-tier by necessity: no compile or booted tier observes a paint colour
// (an invalid SVG `fill`/`stroke` is accepted and silently falls back to
// black / draws nothing), so the absence of the bare-token form is asserted
// on the emitted source.
//
// shadcn stores its tokens as bare HSL components (`--primary: 240 5.9% 10%`),
// valid only inside `hsl(...)`.  A recharts `fill="var(--primary)"` is not a
// colour: bars paint black and a `<Line stroke="var(--primary)">` draws nothing.

import { describe, expect, it } from "vitest";
import { forReferencePair } from "../../_helpers/api-reads.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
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
  ui WebApp {
    page Dash {
      route: "/dash"
      body: Stack {
        Chart { kind: "bar", of: SalesApi.SalesByStatus, x: r => r.status, y: r => r.orders },
        Chart { kind: "line", of: SalesApi.SalesByStatus, x: r => r.status, y: r => r.revenue }
      }
    }
  }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: "shadcn@v4" targets: api ui: WebApp { SalesApi: api } port: 3000 }
}
`;

describe("shadcn v4 chart colours", () => {
  it("wraps every bare-HSL token in hsl() — bars and line paint, grid and axes show", async () => {
    const page = (await generateSystemFiles(forReferencePair(SRC))).get("web/src/pages/dash.tsx")!;
    expect(page).toContain('fill="hsl(var(--primary))"');
    expect(page).toContain('stroke="hsl(var(--primary))"');
    expect(page).toContain('stroke="hsl(var(--border))"');
    expect(page).toContain('stroke="hsl(var(--muted-foreground))"');
    // No token reaches a colour slot unwrapped.
    expect(page).not.toMatch(
      /(?<!hsl\()var\(--(primary|border|muted-foreground|popover|popover-foreground)\)/,
    );
  });
});

// A grouped projection's `<Name>Response` already is the array, so the route hook the
// chart reads parses with it as it stands (a second `z.array` does not type-check; no
// compiled or booted tier renders this chart).
describe("a chart over a grouped projection's route read", () => {
  it("does not wrap the list schema in a second array", async () => {
    const files = await generateSystemFiles(forReferencePair(SRC));
    const routes = files.get("web/src/api/routes.ts")!;
    expect(routes).toContain("items: SalesByStatusResponse,");
    expect(routes).not.toContain("z.array(SalesByStatusResponse)");
  });

  it("plots the largest page the route answers", async () => {
    const files = await generateSystemFiles(forReferencePair(SRC));
    const page = files.get("web/src/pages/dash.tsx")!;
    expect(page).toContain("useListSalesByStatus(null, 500)");
    expect(page).toContain("data={ (listSalesByStatus.data?.items ?? []).map(");
  });
});
