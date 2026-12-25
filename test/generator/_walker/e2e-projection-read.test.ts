// The reads of a folded projection a `test e2e` calls: one row by its key, and
// the list, each on its `GET /api/projections/<snake(name)>` route.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SYS = `
  system Shop {
    subdomain Orders {
      context Orders has handlers {
        enum BoardStatus { Placed Shipped }
        aggregate Order is optimisticallyConcurrent, has crud {
          status: string
          operation place() {
            precondition status == "Draft"
            status := "Placed"
            emit OrderPlaced { order: id }
          }
        }
        event OrderPlaced { order: Order id }
        channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
        projection OrderBoard keyed by order {
          order: Order id
          status: BoardStatus?
          on(e: OrderPlaced) { status := Placed }
        }
      }
    }
    api OrdersApi has routes(of: Orders)
    storage pg { type: postgres }
    resource s { for: Orders, kind: state, use: pg }
    deployable d {
      platform: node
      contexts: [Orders]
      dataSources: [s]
      serves: OrdersApi
      port: 4000
    }
    test e2e "read the folded row by key and as a list" against d {
      let ord = OrdersApi.createOrder(status: "Draft")
      OrdersApi.placeOrder(id: ord.id)
      let one = OrdersApi.getOrderBoard(key: ord.id)
      expect(one.status).toBe(Placed)
      let all = OrdersApi.listOrderBoard()
      expect(all.items.length).toBeGreaterThanOrEqual(1)
    }
  }
`;

describe("e2e projection-read surface", () => {
  it("byKey renders GET /api/projections/<snake>/{key} with the correlation id", async () => {
    const files = await generateSystemFiles(withPlurals(SYS));
    const e2e = files.get("e2e/Shop.e2e.test.ts")!;
    expect(e2e).toContain("await get(`${base}/api/projections/order_board/${ord.id}`)");
  });

  it("list renders GET /api/projections/<snake> (no key)", async () => {
    const files = await generateSystemFiles(withPlurals(SYS));
    const e2e = files.get("e2e/Shop.e2e.test.ts")!;
    expect(e2e).toContain("await getRows(`${base}/api/projections/order_board`)");
  });
});
