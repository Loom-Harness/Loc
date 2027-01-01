// Gate for D-PROJECTION-FOLD, D-PROJECTION-NOT-AGGREGATE, D-PROJECTION-ROW-SEED (docs/decisions).
// Projection read models (projection.md) — the lowered `ProjectionIR`.
// Covers the grammar surface, state-field lowering, the explicit `key:`
// correlation field, and the pure `on(e: Event)` fold handlers.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { loweredProjectionOn } from "../../src/ir/types/lowered.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const SOURCE = `
system Shop {
  subdomain Sales {
    context Orders {
      enum OrderStatus { Placed Shipped }

      event OrderPlaced  { order: Order id, customer: Customer id }
      event OrderShipped { order: Order id }

      aggregate Customer is optimisticallyConcurrent { name: string }
      aggregate Order is optimisticallyConcurrent {
        status: OrderStatus
        create place(customer: Customer id) {}
      }

      projection OrderBook key: order {
        order:    Order id
        customer: Customer id
        status:   OrderStatus
        on(e: OrderPlaced) {
          customer := e.customer
          status := Placed
        }
        on(e: OrderShipped) {
          status := Shipped
        }
      }
    }
  }
}
`;

async function lowerFirstProjection() {
  const { model } = await parseString(SOURCE, { validate: false });
  const loom = lowerModel(model);
  const ctx = allContexts(loom)[0]!;
  return ctx.projections[0]!;
}

/** Wrap a projection body in a system and return the error codes the IR
 *  validator emits. */
async function projectionErrors(projectionBody: string): Promise<string[]> {
  const source = `
system Shop {
  subdomain Sales {
    context Orders {
      enum OrderStatus { Placed Shipped }
      event OrderPlaced  { order: Order id, customer: Customer id }
      event OrderShipped { order: Order id }
      event StockMoved   { sku: string }
      aggregate Customer { name: string }
      aggregate Order { status: OrderStatus  create place(customer: Customer id) {} }
      ${projectionBody}
    }
  }
}`;
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

describe("projection lowering", () => {
  it("lowers a projection onto ProjectionIR with an explicit correlation field", async () => {
    const p = await lowerFirstProjection();
    expect(p.name).toBe("OrderBook");
    expect(p.correlationField).toBe("order");
    expect(p.stateFields.map((f) => f.name)).toEqual(["order", "customer", "status"]);
  });

  it("lowers one pure fold handler per subscribed event", async () => {
    const p = await lowerFirstProjection();
    expect(p.handlers.map((h) => h.event)).toEqual(["OrderPlaced", "OrderShipped"]);
    const placed = p.handlers.find((h) => h.event === "OrderPlaced")!;
    expect(placed.param).toBe("e");
    // Two assignment folds against the row; the key is stamped by the allocation.
    expect(loweredProjectionOn(placed).statements).toHaveLength(2);
  });

  it("resolves bare state-field assignment targets as this-props", async () => {
    const p = await lowerFirstProjection();
    const shipped = p.handlers.find((h) => h.event === "OrderShipped")!;
    const stmt = loweredProjectionOn(shipped).statements[0]!;
    // `status := Shipped` — an assignment whose target is the `status` state field.
    expect(JSON.stringify(stmt)).toContain("status");
  });
});

describe("projection validation", () => {
  it("refuses a running total over an optional field without a default", async () => {
    const codes = await projectionErrors(`
      projection OrderBook key: order {
        order: Order id
        seen: int?
        started: int? = 0
        count: int
        on(e: OrderPlaced) { seen += 1  started += 1  count += 1 }
      }`);
    expect(codes.filter((c) => c === "loom.projection-accumulate-optional")).toHaveLength(1);
  });

  it("refuses a required fold column with no zero and no default", async () => {
    const codes = await projectionErrors(`
      projection OrderBook key: order {
        order: Order id
        status: OrderStatus
        placedAt: datetime?
        kind: OrderStatus = Placed
        count: int
        on(e: OrderPlaced) { status := Placed  count += 1 }
      }`);
    // Only \`status\`: the optional, the defaulted and the zero-able columns start.
    expect(codes.filter((c) => c === "loom.projection-field-no-start")).toHaveLength(1);
  });

  it("refuses a default that reads the caller, whom an event does not have", async () => {
    const codes = await projectionErrors(`
      projection OrderBook key: order {
        order: Order id
        who: string = currentUser.id
        also: string? = currentUser.id
        count: int = 3
        on(e: OrderPlaced) { count += 1 }
      }`);
    expect(codes.filter((c) => c === "loom.projection-field-no-start")).toHaveLength(2);
  });

  it("refuses an assignment to the key field (loom.projection-key-assign)", async () => {
    const codes = await projectionErrors(`
      projection OrderBook key: order {
        order: Order id
        status: OrderStatus
        on(e: OrderPlaced) { order := e.order  status := Placed }
      }`);
    expect(codes).toContain("loom.projection-key-assign");
  });

  it("accepts a fold that leaves the key to the allocation", async () => {
    const codes = await projectionErrors(`
      projection OrderBook key: order {
        order: Order id
        status: OrderStatus
        on(e: OrderPlaced) { status := Placed }
      }`);
    expect(codes).not.toContain("loom.projection-key-assign");
  });

  it("rejects `key:` naming an undeclared field", async () => {
    const errs = await projectionErrors(`
      projection P key: nope {
        order: Order id
        on(e: OrderPlaced) { order := e.order }
      }`);
    expect(errs).toContain("loom.projection-key-unknown");
  });

  it("rejects a non-id key field", async () => {
    const errs = await projectionErrors(`
      projection P key: status {
        status: OrderStatus
        on(e: OrderPlaced) { }
      }`);
    expect(errs).toContain("loom.projection-key-not-id");
  });

  it("rejects an event with no field routable to the key", async () => {
    const errs = await projectionErrors(`
      projection P key: order {
        order: Order id
        on(e: StockMoved) { }
      }`);
    expect(errs).toContain("loom.projection-event-unkeyed");
  });

  it("rejects an impure fold that emits", async () => {
    const errs = await projectionErrors(`
      projection P key: order {
        order: Order id
        on(e: OrderPlaced) { emit OrderShipped { order: e.order } }
      }`);
    expect(errs).toContain("loom.projection-fold-impure");
  });

  it("rejects duplicate handlers for one event", async () => {
    const errs = await projectionErrors(`
      projection P key: order {
        order: Order id
        on(e: OrderPlaced) { }
        on(e: OrderPlaced) { }
      }`);
    expect(errs).toContain("loom.projection-duplicate-on");
  });
});
