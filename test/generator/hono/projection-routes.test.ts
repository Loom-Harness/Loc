// Hono runtime for projection read models (projection.md, v1 slice 2).
// Covers `host/projections.ts`: the pure fold handlers (load-or-allocate →
// apply → upsert), the `projectionTee` dispatcher decorator, and the read
// routes; plus the `createApp` composition in `host/app.ts`.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  context Orders {
    enum OrderStatus { Placed Shipped }
    event OrderPlaced  { order: Order id, customer: Customer id }
    event OrderShipped { order: Order id }
    aggregate Customer { name: string }
    aggregate Order {
      status: OrderStatus
      create() {}
      operation ship() { emit OrderShipped { order: id } }
    }
    channel Lifecycle { carries: [OrderPlaced, OrderShipped]  retention: log  key: order }
    projection OrderBook keyed by order {
      order: Order id
      customer: Customer id?
      status: OrderStatus?
      on(e: OrderPlaced)  { customer := e.customer  status := Placed }
      on(e: OrderShipped) { status := Shipped }
    }
  }
`;

async function files(): Promise<Map<string, string>> {
  return await generateBackendFiles(withPlurals(SRC), "node");
}

describe("hono projection runtime", () => {
  it("emits a fold handler that loads-or-allocates the row and upserts", async () => {
    const p = (await files()).get("host/projections.ts")!;
    expect(p).toContain("export async function foldOrderPlacedIntoOrderBook(");
    expect(p).toContain("const __key = e.order;");
    expect(p).toContain("(await loadOrderBook(__db, __key)) ?? { order: __key }");
    expect(p).toContain("state.status = OrderStatus.Placed;");
    expect(p).toContain("onConflictDoUpdate({ target: schema.orderBooks.order, set: state })");
  });

  it("emits the projectionTee dispatcher decorator routing each event", async () => {
    const p = (await files()).get("host/projections.ts")!;
    expect(p).toContain("export function projectionTee(");
    expect(p).toContain('case "OrderPlaced":');
    expect(p).toContain('case "OrderShipped":');
    expect(p).toContain("await inner.dispatch(event);");
  });

  it("emits list + by-key read routes", async () => {
    const all = await files();
    const routes = [...all].find(([k]) => k.endsWith("-api/routes.ts"))![1];
    expect(routes).toContain('path: "/projections/order_book",');
    expect(routes).toContain('path: "/projections/order_book/{key}",');
    expect(all.get("host/projections.ts")!).toContain("export function projectionsRoutes(");
  });

  it("composes projectionTee into createApp and mounts the routes", async () => {
    const idx = (await files()).get("host/app.ts")!;
    expect(idx).toContain(
      'import {\n  projectionsRoutes,\n  projectionTee,\n} from "./projections";',
    );
    expect(idx).toContain("projectionTee(db,");
    expect(idx).toContain('app.route("/api/projections", projectionsRoutes(db));');
  });

  it("emits a nullable non-key read-model column in the drizzle schema", async () => {
    const schema = (await files()).get("orders/schema.ts")!;
    // `order` is the PK; `customer` is a non-key column and must be nullable
    // (a fold upserts partial rows) — i.e. no `.notNull()`.
    expect(schema).toMatch(/customer: uuid\("customer"\),/);
  });
});
