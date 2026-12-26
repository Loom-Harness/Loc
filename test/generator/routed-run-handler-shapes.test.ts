// A routed queryHandler over `Repo.run(<Criterion>(…))` — the read a removed
// list find migrates to — compiles on node and .NET.
//
//   node: a path token is text, so a `datetime` / `money` / enum param is
//     parsed by the query-value schema; `z.string()` handed the raw text to a
//     repository method typed `Date` / `Decimal` / the enum (TS2345).
//   .NET: the run binding is the repository's `IReadOnlyList<T>` while the
//     Mediator record returns `List<T>` (CS0266), and the handler must inject
//     the repository the run reads (CS0103 on `_orders`).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system Shop {
  subdomain S {
    context Sales has handlers {
      enum Status { Open Closed }
      aggregate Order has crud {
        status: Status
        placedAt: datetime
        total: money
      }
      criterion OrdersByStatus(s: Status) of Order = this.status == s
      criterion OrdersPlacedBefore(t: datetime) of Order = this.placedAt < t
      criterion OrdersOver(m: money) of Order = this.total > m
      query ListOrdersByStatus { s: Status }
      queryHandler ListOrdersByStatus(q: ListOrdersByStatus): Order[] {
        let r = Order.all(OrdersByStatus(q.s))
        return r
      }
      query ListOrdersPlacedBefore { t: datetime }
      queryHandler ListOrdersPlacedBefore(q: ListOrdersPlacedBefore): Order[] {
        let r = Order.all(OrdersPlacedBefore(q.t))
        return r
      }
      query ListOrdersOver { m: money }
      queryHandler ListOrdersOver(q: ListOrdersOver): Order[] {
        let r = Order.all(OrdersOver(q.m))
        return r
      }
    }
  }
  api ShopApi has routes(of: S) {
    route GET "/orders/by_status/{s}" send Sales.ListOrdersByStatus
    route GET "/orders/placed_before/{t}" send Sales.ListOrdersPlacedBefore
    route GET "/orders/over/{m}" send Sales.ListOrdersOver
  }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [Sales] dataSources: [st] serves: ShopApi port: 4000 }
}
`;

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

describe("routed Repo.run handlers", () => {
  it("node: typed path tokens parse to the domain type", async () => {
    const routes = fileEndingWith(await generateSystemFiles(src("node")), "shop-api/routes.ts");
    expect(routes).toContain('params: z.object({ s: z.enum(["Open", "Closed"]) })');
    expect(routes).toContain(
      'params: z.object({ t: z.coerce.date({ error: "Expected an ISO 8601 date-time." }).openapi({ type: "string", format: "date-time", param: { required: true } }) })',
    );
    expect(routes).toContain("params: z.object({ m: moneySchema })");
    expect(routes).toContain('import { moneySchema } from "../platform/lib/schemas";');
  });
});
