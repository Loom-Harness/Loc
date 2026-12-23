// Java / Spring emission for the explicit application/transport layer
// (`commandHandler` / `queryHandler` + `route <M> "<path>" -> <Ctx>.<Handler>`
// onto a `@Service` bean per handler and one `@RestController` per served api).
//
// The runtime claims — load → mutate → save → return, the router under `/api`,
// path/body param binding with a value-object body, an aggregate return
// projected to its response, a repository delete, the not-found rung, and a
// paged `queryHandler` over `run(<Criterion>)` answering its filtered envelope —
// are driven on every backend by the corpus fixtures `handler-aggregate-ops`
// (a live row), `handler-triad` (an empty table) and `handler-paged-run`,
// against one wire golden each.  What stays here is what no booted request
// can observe:
//   • the `extern` scaffold-once impl: `extern-handlers` proves the routed
//     handler fails loudly, but a 500 cannot tell the stub's throw from any
//     other server error, so the delegation stays pinned here;
//   • scaffolded record-param flattening: a `routes` create answers a
//     bare id where the derived create answered `{ id }` (#4299), so no
//     `test e2e` block can hold the row it creates;
//   • the paged route's `page`/`pageSize`/`sort`/`dir` binding and bounds — a
//     routed handler's e2e arguments are its declared params only — and that
//     the synthesized find gets no route of its own.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}
// M-T5.10 handler-param rewrite: a scaffolded handler takes a single
// `command`/`query` RECORD param.  On Java the `@Service handle(...)` FLATTENS
// the record's fields (byte-identical to the flat-param form) and `cmd.<field>`
// reads the flattened flat param; a read declares `<Agg>Response` but the
// handler still returns the ENTITY (the controller projects at the boundary).
const SCAFFOLD_SRC = `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      valueObject Cost { amount: decimal  currency: string }
      aggregate Order is optimisticallyConcurrent {
        code: string
        status: string
        total: Cost
        create(code: string, status: string, total: Cost) { }
        operation setNote(note: string) { status := note }
        operation reprice(newTotal: Cost) { total := newTotal }
        operation cancel() { status := "cancelled" }
        destroy { }
      }
      criterion OrdersByStatus(status: string) of Order = this.status == status
    }
  }
  api SalesApi has routes(of: Sales) {
    httpStatus CreateOrderCommand -> 201
    route GET "/orders/{id}" send Ordering.GetOrderByIdQuery
    route POST "/orders" send Ordering.CreateOrderCommand
    route POST "/orders/{id}/set_note" send Ordering.SetNoteOrderCommand
    route POST "/orders/{id}/reprice" send Ordering.RepriceOrderCommand
    route POST "/orders/{id}/cancel" send Ordering.CancelOrderCommand
    route DELETE "/orders/{id}" send Ordering.DestroyOrderCommand
    route GET "/orders" -> Ordering.ListOrders
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: java, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}
`;

describe("java — scaffolded handlers consume command/query record params", () => {
  it("flattens a command record into the handle() signature + body record and reads the flat field", async () => {
    const m = await generateSystemFiles(withPlurals(SCAFFOLD_SRC));
    // Create: the command record's fields flatten into the handle() params, and
    // `cmd.<field>` reads them bare (no `cmd.code()` accessor).
    const createH = fileEndingWith(m, "CreateOrderHandler.java");
    expect(createH).toContain("public OrderId handle(String code, String status, Cost total) {");
    expect(createH).toContain("var order = Order.create(code, status, total);");
    expect(createH).not.toContain("cmd.");
    // Operation: the id stays a flat param, the op's params ride the record.
    const setNoteH = fileEndingWith(m, "SetNoteOrderHandler.java");
    expect(setNoteH).toContain("public void handle(OrderId id, String note) {");
    expect(setNoteH).toContain("order.setNote(note);");
    expect(setNoteH).not.toContain("cmd.");
  });

  it("the controller reads the record's fields + projects the response at the boundary", async () => {
    const ctrl = fileEndingWith(
      await generateSystemFiles(withPlurals(SCAFFOLD_SRC)),
      "SalesApiRoutesController.java",
    );
    // Body records carry the flattened fields, byte-identical to the flat form.
    expect(ctrl).toContain(
      "record CreateOrderBody(@NotNull String code, @NotNull String status, @NotNull Cost total) {}",
    );
    expect(ctrl).toContain("@RequestBody CreateOrderBody body");
    // The request record builds from the body's fields, and the route
    // dispatches it through the context's dispatch bean.
    expect(ctrl).toContain(
      "var result = orderingDispatch.createOrderCommand(new CreateOrderCommand(body.code(), body.status(), body.total()));",
    );
    // An operation's record carries the path id and the op's params, so the
    // body is the derived `SetNoteOrderRequest` (its validator runs at `@Valid`)
    // and the id rides the path.
    expect(ctrl).toContain("@Valid @RequestBody SetNoteOrderRequest body");
    expect(ctrl).toContain(
      "orderingDispatch.setNoteOrderCommand(new SetNoteOrderCommand(new OrderId(id), body.note()), IfMatch.expectedVersion(ifMatch));",
    );
    // getById projects the entity to its wire DTO at the boundary.
    expect(ctrl).toContain("return ResponseEntity.ok(OrderResponse.from(result));");
  });
});
