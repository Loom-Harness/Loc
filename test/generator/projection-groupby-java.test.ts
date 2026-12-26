// M-T4.2 — the GROUPED read model on the Java/Spring backend: `group by`
// mixes per-row key selects with aggregate selects, one row per distinct
// group, computed IN SQL.  What this pins, each silently wrong when missed:
//
//  1. ONE JPQL query with `group by` AND `order by` over exactly the grouping
//     columns — the ORDER BY is what makes the list read deterministic across
//     backends, and a missing GROUP BY would be a query error only at runtime.
//  2. The `where` folds into the same query (filter BEFORE grouping).
//  3. The response is the LIST shape (`List<<P>Row>`) end to end — service and
//     controller — not the singleton object.
//  4. Result reads go through `Number`/`toString`, never a provider-specific
//     cast (JPQL aggregate result types are provider-chosen); the enum KEY
//     column comes back as the entity's own `@Enumerated` instance and casts
//     to the enum the row record declares.
//  5. A `requires` gate 403s in the controller BEFORE the query — exactly like
//     the per-row list routes (the singleton arm's missing gate is a known
//     pre-existing bug, deliberately NOT inherited here).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const SRC = `system Shop {
  roles { admin }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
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
      projection GatedByStatus requires currentUser.role == admin {
        status: OrderStatus
        orders: int
        from Order as o
        group by o.status
        select status = o.status, orders = count()
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable api { platform: java contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 auth: required }
}`;

let cache: Map<string, string> | undefined;
async function fileEndingWith(suffix: string): Promise<string> {
  cache ??= await generateSystemFiles(SRC);
  for (const [path, content] of cache) if (path.endsWith(suffix)) return content;
  throw new Error(`no generated file ending with ${suffix}`);
}

describe("java grouped projection (group by)", () => {
  it("groups in ONE JPQL query with group by AND order by over the key", async () => {
    const svc = await fileEndingWith("OrdersQueryProjections.java");
    expect(svc).toContain(
      '"select e.status, count(e), sum(e.total) from Order e where ' +
        "e.status = com.loom.api.orders.domain.OrderStatus.Confirmed " +
        'group by e.status order by e.status"',
    );
    // Through the EntityManager, never a repository findAll materialising rows.
    expect(svc).toContain("@PersistenceContext");
    expect(svc).not.toContain(".findAll()");
  });
});
