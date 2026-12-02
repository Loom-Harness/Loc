// Hono/TS emission for the explicit application/transport layer
// (`commandHandler` / `queryHandler` + `route <M> "<path>" -> <Ctx>.<Handler>`).
//
// The runtime claims — load → mutate → save → return, a scalar or aggregate
// return projected through `toWire`, a value-object body param, a repository
// delete, the RFC 7807 404, and the router mounted under `/api` — are driven
// on every backend by the corpus fixtures `handler-aggregate-ops` (a live
// row) and `handler-triad` (an empty table) against one wire golden each.
// What stays here is what no booted request can observe:
//   • the 200-schema typing (an OpenAPI/tsc contract, not a value);
//   • the `extern` scaffold-once impl: `extern-handlers` proves the routed
//     handler fails loudly, but a 500 cannot tell the stub's throw from any
//     other server error, so the delegation stays pinned here.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

// M-T5.10: a SINGLE aggregate/entity return types its 200 as that entity's
// `<Agg>Response`, imported from the aggregate's own routes file (the
// `http/views.ts` pattern — single-registered there, so the spec keeps one
// `$ref`).  Collection / id / scalar returns keep `z.unknown()`: their
// `<expr> as unknown` body cast is deliberately loose, and a typed schema would
// reject the handler's return value under strict tsc (compile-gated in
// test/e2e/generated-build.test.ts).  The id-returning handler is
// `CancelById`, not `CancelOrder`: `api SalesApi from Sales` scaffolds a
// `CancelOrder` handler for `operation cancel()`.
const TYPED_200_SRC = `
system Shop {
  subdomain Sales {
    context Ordering {
      aggregate Order {
        code: string
        status: string
        operation cancel() { status := "cancelled" }
      }
      repository Orders for Order { }
      queryHandler GetOrder(orderId: Order id): Order { let o = Orders.get(orderId)  return o }
      queryHandler CountOrders(): int { return 0 }
      commandHandler CancelById(orderId: Order id): Order id {
        let o = Orders.get(orderId)
        o.cancel()
        return o.id
      }
      commandHandler Purge(orderId: Order id) { let o = Orders.get(orderId)  o.cancel() }
    }
  }
  api SalesApi from Sales {
    route GET  "/orders/{orderId}"        -> Ordering.GetOrder
    route GET  "/orders/count"            -> Ordering.CountOrders
    route POST "/orders/{orderId}/cancel" -> Ordering.CancelById
    route POST "/orders/{orderId}/purge"  -> Ordering.Purge
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}
`;

describe("hono — explicit handler 200 body typing (M-T5.10)", () => {
  it("types a single-entity 200 as <Agg>Response (imported) and leaves scalar/id as z.unknown()", async () => {
    const router = fileEndingWith(
      await generateSystemFiles(TYPED_200_SRC),
      "http/salesApi-routes.ts",
    );
    // Single-entity return → `<Agg>Response`, imported once from the aggregate
    // routes file (the views.ts pattern) — not re-declared here.
    expect(router).toContain(
      '200: { description: "OK", content: { "application/json": { schema: OrderResponse } } }',
    );
    expect(router).toContain('import { OrderResponse } from "./order.routes";');
    expect(router).not.toContain("const OrderResponse =");
    expect(router).not.toContain("OrderResponseResponse");
    // A scalar (int) return keeps `z.unknown()` — its `as unknown` body cast is
    // loose; a typed schema would break the return under strict tsc.
    expect(router).toContain(
      '200: { description: "OK", content: { "application/json": { schema: z.unknown() } } }',
    );
    expect(router).toContain("return httpCtx.json(0 as unknown, 200);");
    // An `X id` return is the `{ id }` object at 200, typed by the aggregate's
    // `Create<Agg>Response` (behaviour: the `id-result-answers-object` corpus
    // fixture; this pins the emitted wiring).
    expect(router).toContain(
      '200: { description: "OK", content: { "application/json": { schema: CreateOrderResponse } } }',
    );
    expect(router).toContain("return httpCtx.json({ id: o.id as string }, 200);");
    // The void handler keeps its 204.
    expect(router).toContain('204: { description: "No content" }');
  });
});

// An `extern` handler is bodyless: the route still wires up, but instead of a
// rendered load→mutate→save body it calls a scaffold-once, user-owned impl
// module (`src/application/<kebab>-handler-impl.ts`) inside the generated wrapper.
const EXTERN_SRC = `
system Shop {
  subdomain Sales {
    context Ordering {
      aggregate Order { code: string }
      repository Orders for Order { }
      extern commandHandler PlaceOrder(code: string): Order id;
      extern queryHandler GetQuote(orderId: Order id): string;
    }
  }
  api SalesApi from Sales {
    route POST "/orders" -> Ordering.PlaceOrder
    route GET  "/orders/{orderId}/quote" -> Ordering.GetQuote
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}
`;

describe("hono — extern commandHandler / queryHandler", () => {
  it("route dispatch calls the scaffold-once impl and returns its value", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const router = fileEndingWith(m, "http/salesApi-routes.ts");
    // Imports + calls the user impl module (not an inline repo/workflow body).
    expect(router).toContain(
      'import { placeOrderImpl } from "../application/place-order-handler-impl";',
    );
    // Called as `(request, ctx)` inside the generated wrapper (`hatch-wrapper.test.ts`).
    expect(router).toContain("__result = await placeOrderImpl({ code }, {");
    expect(router).toContain("return httpCtx.json(__result as unknown, 200);");
    // The extern query dispatches likewise (path-coerced id passed through).
    expect(router).toContain("__result = await getQuoteImpl({ orderId }, {");
  });

  it("emits a scaffold-once impl stub that throws loudly", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const impl = fileEndingWith(m, "application/place-order-handler-impl.ts");
    expect(impl.split("\n")[0]).toContain("This file is yours");
    expect(impl).toContain(
      "export async function placeOrderImpl(request: { code: string }, ctx: PlaceOrderCtx): Promise<Ids.OrderId>",
    );
    expect(impl).toContain("export interface PlaceOrderCtx");
    expect(impl).toContain("throw new NotImplementedError(");
    expect(impl).not.toContain("ExternHandlerError");
    expect(impl).toContain("is not implemented");
  });

  it("answers the unfilled stub 501 problem.not-implemented, not the generic 500", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const router = fileEndingWith(m, "http/salesApi-routes.ts");
    expect(router).toContain("if (err instanceof NotImplementedError)");
    expect(router).toContain('"problem.not-implemented"');
    expect(router).toContain('"This operation is not implemented."');
    const errors = fileEndingWith(m, "domain/errors.ts");
    expect(errors).toContain("export class NotImplementedError");
  });
});
