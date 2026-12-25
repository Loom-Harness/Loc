// A page reads a folded projection through a route: the client has no hook for
// the projection, so the route module needs its row schema from the
// projections module.  Nothing boots a browser over a folded projection, so the
// wiring is asserted on the emitted text.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const MODEL = `
system P {
  subdomain S {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        operation place() { emit OrderPlaced { order: id } }
      }
      published event OrderPlaced { order: Order id }
      channel Live { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
      projection OrderBoard keyed by order {
        order: Order id
        placed: int
        on(e: OrderPlaced) { placed := placed + 1 }
      }
      query BoardRows { }
      queryHandler boardRows(q: BoardRows): OrderBoard paged {
        let rows = OrderBoard.all()
        return rows
      }
    }
  }
  api SalesApi has routes(of: S) {
    route GET "/board" send Orders.BoardRows
  }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui Web {
    page Board {
      route: "/board"
      use rows = SalesApi.boardRows()
      body: Stack { Text { match { rows.isLoading => "…"  else => "ready" } } }
    }
  }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: SalesApi port: 3000 }
  deployable web { platform: web design: shadcn targets: d ui: Web { SalesApi: d } port: 3001 }
}
`;

describe("a route read of a folded projection on React", () => {
  it("parses with the projection's row schema", async () => {
    const files = await generateSystemFiles(MODEL);
    const projections = files.get("web/src/api/projections.ts")!;
    expect(projections).toContain("export const OrderBoardResponse = z.object({");
    expect(projections).not.toContain("useOrderBoard");
    const routes = files.get("web/src/api/routes.ts")!;
    expect(routes).toContain('import { OrderBoardResponse } from "./projections";');
    expect(routes).toContain("items: z.array(OrderBoardResponse)");
  });
});
