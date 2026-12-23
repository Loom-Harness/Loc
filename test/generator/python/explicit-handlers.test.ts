// Python / FastAPI emission for the explicit application/transport layer
// (`commandHandler` / `queryHandler` → `app/application/<name>.py`, and
// `route <M> "<path>" -> <Ctx>.<Handler>` → one APIRouter per served api).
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
import { pyFile, pyHas } from "../../_helpers/python-layout.js";

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = pyHas(m, suffix) ? suffix : undefined;
  expect(key, `${suffix} not emitted`).toBeDefined();
  return pyFile(m, key!)!;
}

// M-T5.10 handler-param rewrite — a scaffolded handler takes a SINGLE
// `command`/`query` RECORD param.  The Python handler FLATTENS the record into
// its fields as flat domain-typed `def` params (byte-identical to the flat-param
// form), renders the body's `cmd.<field>` as the flat field local, and — for a
// read — declares `<Agg>Response`, mapped back to the entity and projected via
// `repo.to_wire(...)` (a collection read comprehends each element).  The router's
// `<Handler>Body` Pydantic model carries the SAME flat fields, so the wire is
// unchanged.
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
        operation reprice(newTotal: Cost) { total := newTotal }
      }
      criterion OrdersByStatus(status: string) of Order = this.status == status
    }
  }
  api SalesApi has routes(of: Sales) {
    httpStatus CreateOrderCommand -> 201
    route GET "/orders/{id}" send Ordering.GetOrderByIdQuery
    route POST "/orders" send Ordering.CreateOrderCommand
    route POST "/orders/{id}/reprice" send Ordering.RepriceOrderCommand
    route GET "/orders" -> Ordering.ListOrders
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: python, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}
`;

describe("python — scaffolded handlers consume record params (M-T5.10)", () => {
  it("create handler flattens the command record into flat def params + reads cmd.<field>", async () => {
    const m = await generateSystemFiles(withPlurals(SCAFFOLD_SRC));
    const h = fileEndingWith(m, "app/application/create_order.py");
    // The `cmd: CreateOrderCommand` record is FLATTENED into its fields as flat
    // domain-typed def params (not a single `cmd` object param).
    expect(h).toContain(
      "async def create_order(session: AsyncSession, code: str, status: str, total: Cost) -> OrderId:",
    );
    // Body reads `cmd.code` / `cmd.status` / `cmd.total` as the flat field locals.
    expect(h).toContain("order = Order.create(code=code, status=status, total=total)");
    expect(h).toContain("return order.id");
    // The aggregate domain class is imported for the `Order.create(...)` factory.
    expect(h).toMatch(/from app\.\w+\.domain import [^\n]*\bOrder\b/);
  });

  it("the router's <Handler>Body carries the SAME flat fields as the record (wire-invariant)", async () => {
    const m = await generateSystemFiles(withPlurals(SCAFFOLD_SRC));
    const ctrl = fileEndingWith(m, "app/http/sales_api_routes.py");
    // The command record's fields ARE the request body fields (byte-identical to
    // the flat-param form); Cost rides as its wire model CostModel.
    // The body is the derived router's own request model for the slot.
    expect(ctrl).toContain("body: CreateOrderRequest");
    expect(ctrl).not.toContain("class CreateOrderBody");
    // The record builds from the flat fields in declared order; the VO field
    // coerces to the domain class.
    expect(ctrl).toContain(
      "result = await dispatch_create_order_command(session, CreateOrderCommand(code=body.code, status=body.status, total=Cost(body.total.amount, body.total.currency)))",
    );
  });
});
