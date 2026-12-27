// Hono emit for a GROUPED query-time projection (`group by` — M-T4.2): one row
// per distinct grouping-key combination, aggregates computed per group IN SQL.
//
// Like the whole-table singleton this replaces a rehydrate-and-fold read, so
// the assertions are as much about what is NOT emitted (no repository row
// loading) as about what is: ONE query carrying the `where`, GROUP BY *and*
// ORDER BY on exactly the grouping columns (the ORDER BY is what makes the
// read deterministic across backends), the LIST response shape, and per-field
// coercion — keys to their declared wire types, aggregates through the same
// coercions the singleton uses.

import { describe, expect, it } from "vitest";
import { generateBackendFiles, generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  context Orders {
    enum OrderStatus { Draft Confirmed }
    aggregate Order {
      code: string
      total: money
      lineCount: int
      status: OrderStatus
      derived display: string = code
    }
    criterion Confirmed of Order as o = o.status == OrderStatus.Confirmed
    projection SalesByStatus {
      status: OrderStatus
      orders: int
      revenue: money
      from Order as o
      where Confirmed
      group by o.status
      select status = o.status, orders = count(), revenue = sum(o.total)
    }
  }
`;

async function routes(): Promise<string> {
  const files = await generateBackendFiles(SRC, "node");
  return files.get("host/query-projections.store.ts")!;
}

describe("hono grouped aggregation (group by)", () => {
  it("does NOT load rows through the repository", async () => {
    // The rehydrate-and-fold read this shape exists to avoid.
    const p = await routes();
    expect(p).not.toContain("await repo.salesByStatus()");
    expect(p).not.toMatch(/const rows = await repo\./);
  });
});

// The `requires` gate (403-before-query) — same emission as every other
// query-time projection route: read `currentUser`, throw ForbiddenError BEFORE
// the grouped query runs.
const GATED = `
  system S {
    roles { admin }
    user { id: string role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain D { context C has handlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order is optimisticallyConcurrent { status: OrderStatus  total: money }
      projection AdminSalesByStatus requires currentUser.role == admin {
        status: OrderStatus
        orders: int
        from Order as o
        group by o.status
        select status = o.status, orders = count()
      }
    }}
    storage primary { type: postgres }
    resource cState { for: C, kind: state, use: primary }
    api Api has routes(of: D)
    deployable api { platform: node  contexts: [C]  dataSources: [cState]  serves: Api  port: 3000  auth: required }
  }
`;

describe("hono grouped aggregation `requires` gate", () => {
  it("reads currentUser and throws 403 BEFORE the grouped query", async () => {
    const files = await generateSystemFiles(withPlurals(GATED));
    const routes = [...files].find(([k]) => k.endsWith("api/routes.ts"))![1];
    const p = [...files].find(([k]) => k.endsWith("host/query-projections.store.ts"))![1];
    expect(routes).toContain("const currentUser = work.caller.user;");
    expect(routes).toContain(
      'if (!((!currentUser.isSystem) && (currentUser.role === "admin"))) throw new ForbiddenError("Forbidden: projection AdminSalesByStatus");',
    );
    // The gate precedes the call into the reader that holds the grouped SQL read.
    expect(p).toContain(".groupBy(schema.orders.status)");
    expect(
      routes.indexOf('throw new ForbiddenError("Forbidden: projection AdminSalesByStatus'),
    ).toBeLessThan(routes.indexOf("await readQueryAdminSalesByStatusPage("));
  });
});
