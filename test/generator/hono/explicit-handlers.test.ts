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
// test/e2e/generated-build.test.ts).
const TYPED_200_SRC = `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent {
        code: string
        status: string
        operation abandon() { status := "cancelled" }
      }
      query GetOrder { orderId: Order id }
      queryHandler GetOrder(q: GetOrder): Order { let o = Order.get(q.orderId)  return o }
      query CountOrders { }
      queryHandler CountOrders(q: CountOrders): int { return 0 }
      command CancelOrder { orderId: Order id }
      commandHandler CancelOrder(cmd: CancelOrder): Order id {
        let o = Order.get(cmd.orderId)
        o.abandon()
        return o.id
      }
      command Purge { orderId: Order id }
      commandHandler Purge(cmd: Purge) { let o = Order.get(cmd.orderId)  o.abandon() }
    }
  }
  api SalesApi has routes(of: Sales) {
    route GET  "/orders/{orderId}"        send Ordering.GetOrder
    route GET  "/orders/count"            send Ordering.CountOrders
    route POST "/orders/{orderId}/cancel" send Ordering.CancelOrder
    route POST "/orders/{orderId}/purge"  send Ordering.Purge
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}
`;

describe("hono — explicit handler 200 body typing (M-T5.10)", () => {
  it("types a single-entity 200 as <Agg>Response (imported) and a scalar as its own schema", async () => {
    const router = fileEndingWith(await generateSystemFiles(TYPED_200_SRC), "sales-api/routes.ts");
    // Single-entity return → `<Agg>Response`, imported once from the aggregate
    // routes file (the views.ts pattern) — not re-declared here.
    expect(router).toContain(
      '200: { description: "OK", content: { "application/json": { schema: OrderResponse } } }',
    );
    expect(router).toMatch(/import \{[^}]*\bOrderResponse\b[^}]*\} from "\.\/order\.routes";/);
    expect(router).not.toContain("const OrderResponse =");
    expect(router).not.toContain("OrderResponseResponse");
    // A scalar (int) return declares its own schema, as the reference contract
    // does, and answers it bare (wiring).
    expect(router).toContain(
      '200: { description: "OK", content: { "application/json": { schema: z.number().int().openapi({ format: "int32" }) } } }',
    );
    expect(router).toContain("return answer(c, result, 200);");
    // An `X id` return is the `{ id }` object at 200, typed by the aggregate's
    // `Create<Agg>Response` (behaviour: the `id-result-answers-object` corpus
    // fixture; this pins the emitted wiring).
    expect(router).toContain(
      '200: { description: "OK", content: { "application/json": { schema: CreateOrderResponse } } }',
    );
    expect(router).toContain("return answer(c, wireId(result), 200);");
    // The void handler keeps its 204.
    expect(router).toContain('204: { description: "No content" }');
  });
});

// An `extern` handler is bodyless: the route still wires up, but instead of a
// rendered load→mutate→save body it calls a scaffold-once, user-owned impl
// module (`<context>/<kebab>-handler-impl.ts`) inside the generated wrapper.
const EXTERN_SRC = `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent { code: string }
      command PlaceOrder { code: string }
      commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern;
      query GetQuote { orderId: Order id }
      queryHandler GetQuote(q: GetQuote): string extern;
    }
  }
  api SalesApi has routes(of: Sales) {
    route POST "/orders" send Ordering.PlaceOrder
    route GET  "/orders/{orderId}/quote" send Ordering.GetQuote
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}
`;

describe("hono — extern commandHandler / queryHandler", () => {
  it("the record's dispatch calls the scaffold-once impl, and the route answers its value", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const dispatch = fileEndingWith(m, "ordering/dispatch.ts");
    // Imports + calls the user impl module (not an inline repo/workflow body).
    expect(dispatch).toContain('import { placeOrderImpl } from "./place-order-handler-impl";');
    // Called as `(<record>, ctx)` inside the generated wrapper (`hatch-wrapper.test.ts`).
    expect(dispatch).toContain("result = await placeOrderImpl(cmd, ctx);");
    // The extern query dispatches likewise .
    expect(dispatch).toContain("result = await getQuoteImpl(q, ctx);");
    const router = fileEndingWith(m, "sales-api/routes.ts");
    expect(router).toContain("await dispatchPlaceOrder(db, events, cmd");
    expect(router).toContain("await dispatchGetQuote(db, events, q");
  });

  it("emits a scaffold-once impl stub that throws loudly", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const impl = fileEndingWith(m, "ordering/place-order-handler-impl.ts");
    expect(impl.split("\n")[0]).toContain("This file is yours");
    // Its types are imported from the generated contract, never declared in
    // the user's file (an absence no compile can see).
    expect(impl).toContain('from "./place-order-handler-contract";');
    expect(impl).not.toContain("interface ");
    expect(impl).toContain("throw new NotImplementedError(");
    expect(impl).not.toContain("ExternHandlerError");
    expect(impl).toContain("is not implemented");
  });

  it("answers the unfilled stub 501 problem.not-implemented, not the generic 500", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const router = fileEndingWith(m, "sales-api/routes.ts");
    expect(router).toContain("if (err instanceof NotImplementedError)");
    expect(router).toContain('"problem.not-implemented"');
    expect(router).toContain('"This operation is not implemented."');
    const errors = fileEndingWith(m, "kernel/errors.ts");
    expect(errors).toContain("export class NotImplementedError");
  });
});
