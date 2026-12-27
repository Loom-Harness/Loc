// .NET Mediator emission for the explicit application/transport layer
// (`commandHandler` / `queryHandler` + `route <M> "<path>" -> <Ctx>.<Handler>`
// onto the source-generated martinothamar/Mediator seam).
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
import { dotnetFile, dotnetPaths } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const text = dotnetFile(m, suffix);
  expect(text, `${suffix} not emitted`).toBeDefined();
  return text!;
}

// An `extern` handler is bodyless: the Mediator command/handler + route wire up
// as usual, but the handler delegates to a ctor-injected `I<Name>Handler` port
// the user's scaffold-once `<Name>HandlerImpl` ([ExternHandler]) supplies.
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
  deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}

language Domain { term Order { plural: Orders } }
`;

describe(".NET — extern commandHandler / queryHandler", () => {
  it("the Mediator handler delegates to the injected port", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const handler = fileEndingWith(m, "Application/Handlers/PlaceOrderHandler.cs");
    expect(handler).toContain("private readonly IPlaceOrderHandler _impl;");
    // The body is called as `(request, ctx)`, the request built from the same
    // flat fields the Mediator record carries.
    expect(handler).toContain("new PlaceOrderRequest(command.Code)");
    expect(handler).toContain("await _impl.Handle(request, context, cancellationToken);");
  });

  it("emits a scaffold-once [ExternHandler] impl that throws", async () => {
    const m = await generateSystemFiles(EXTERN_SRC);
    const impl = fileEndingWith(m, "Application/Handlers/PlaceOrderExternHandler.cs");
    expect(impl.split("\n")[0]).toContain("This file is yours");
    expect(impl).toContain("[ExternHandler]");
    expect(impl).toContain("public sealed class PlaceOrderExternHandler : IPlaceOrderHandler");
    expect(impl).toContain("throw new ExternNotImplementedException(");
    // The filter answers that exception 501, so the stub is not a 500 fault.
    const filter = dotnetFile(m, "DomainExceptionFilter.cs") ?? "";
    expect(filter).toContain("context.Exception is ExternNotImplementedException");
    expect(filter).toContain("problem.not-implemented");
    expect([...m.values()].some((c) => c.includes("class ExternNotImplementedException"))).toBe(
      true,
    );
    // Program.cs verifies the impl is registered at startup (Scrutor scan).
    const program = fileEndingWith(m, "Program.cs");
    expect(program).toContain("Api.Ordering.Application.Handlers.IPlaceOrderHandler");
  });
});

// M-T5.10 handler-param rewrite: a scaffolded handler takes a single
// `command`/`query` RECORD param.  On .NET the Mediator record FLATTENS the
// record's fields (byte-identical to the flat form) and `cmd.<field>` renders as
// `command.<Field>`; a read declares `<Agg>Response` but the handler still
// returns the entity (route projects at the boundary).
const SCAFFOLD_SRC = `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent {
        code: string
        status: string
        create(code: string, status: string) { }
        operation setNote(note: string) { status := note }
      }
      criterion OrdersByStatus(status: string) of Order = this.status == status
    }
  }
  api SalesApi has routes(of: Sales) {
    httpStatus CreateOrder -> 201
    route GET "/orders/{id}" send Ordering.GetOrderById
    route POST "/orders" send Ordering.CreateOrder
    route POST "/orders/{id}/set_note" send Ordering.SetNote
    route GET "/orders" send Ordering.ListOrders
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
}

language Domain { term Order { plural: Orders } }
`;

describe("dotnet — scaffolded handlers consume command/query record params", () => {
  it("flattens a command record into the Mediator record + body and reads command.<Field>", async () => {
    const files = await generateSystemFiles(SCAFFOLD_SRC);
    // Create: the command record's fields flatten into the Mediator record ctor.
    const createRec = fileEndingWith(files, "Application/Orders/Commands/CreateOrderCommand.cs");
    expect(createRec).toContain(
      "public sealed record CreateOrderCommand(string Code, string Status)",
    );
    const createH = fileEndingWith(files, "Application/Orders/Commands/CreateOrderHandler.cs");
    expect(createH).toContain("Order.Create(code: command.Code, status: command.Status)");
    // Operation: id stays a path param, the op's params ride the record → command.<Field>.
    const setNoteH = fileEndingWith(files, "Application/Orders/Commands/SetNoteOrderHandler.cs");
    expect(setNoteH).toContain("order.SetNote(command.Note)");
    // getById: the path id is the record's one field; the handler returns the
    // ENTITY and the route projects to OrderResponse.  The derived by-id read
    // already holds `GetOrderByIdQuery : IQuery<OrderResponse?>`, so the routed
    // handler's types take the `<Name>Entry` stem and both slices stand.
    const getRec = fileEndingWith(files, "Application/Orders/Queries/GetOrderByIdEntryQuery.cs");
    expect(getRec).toContain(
      "public sealed record GetOrderByIdEntryQuery(OrderId Id) : IQuery<Order>",
    );
    const ctrl = fileEndingWith(files, "Api/SalesApiRoutesController.cs");
    // A body that is a derived slot's request binds the derived controller's own
    // request DTO, so the NUL refusal and the rules judge it as they judge the
    // derived route's.
    expect(ctrl).toContain("[FromBody] CreateOrderRequest request");
    expect(ctrl).toContain("new CreateOrderCommand(request.Code, request.Status)");
    expect(ctrl).toContain("new SetNoteOrderCommand(new OrderId(id), request.Note)");
  });
});

// paged-run queryHandler (`queryHandler H(...): <Agg> paged { let r =
// Repo.run(<Criterion>(args))  return r }`) → a dedicated Mediator Query +
// Handler over the synthesized paged FIND repo method (returning the
// wire-projected `Paged<Agg>Response`), plus a GET controller action with
// [FromQuery] page/pageSize/sort/dir + the criterion params.
const PAGED_SRC = `
system S {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { code: string  region: string }
      criterion InRegion(rgn: string) of Order = region == rgn
      query ListInRegion { rgn: string }
      queryHandler ListInRegion(q: ListInRegion): Order paged {
        let r = Order.all(InRegion(q.rgn))
        return r
      }
    }
  }
  api A has routes(of: Sales) { route GET "/orders/projections/in_region" send Orders.ListInRegion }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: dotnet, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}

language Domain { term Order { plural: Orders } }
`;
describe("dotnet — paged-run queryHandler over run(criterion)", () => {
  it("the controller action exposes [FromQuery] page/pageSize/sort/dir and dispatches the Query", async () => {
    const ctrl = fileEndingWith(await generateSystemFiles(PAGED_SRC), "Api/ARoutesController.cs");
    expect(ctrl).toContain('[HttpGet("/api/orders/projections/in_region")]');
    expect(ctrl).toContain(
      "[FromQuery] [System.ComponentModel.DataAnnotations.Range(1, 1000000)] int page = 1",
    );
    expect(ctrl).toContain(
      "await _mediator.Send(new ListInRegionQuery(rgn, page, pageSize, sort, dir))",
    );
  });

  it("the aggregate controller does NOT auto-expose the synthesized find", async () => {
    const m = await generateSystemFiles(PAGED_SRC);
    const key = dotnetPaths(m, "Api/OrdersController.cs")[0];
    if (key) expect(m.get(key)!).not.toContain("PageInRegion");
  });
});

// A routed read's response projection names `Domain.Common` types the plain
// projection never does — a `provenanced` field's `Provenanced<T>` carrier, a
// `mask unless` field's `RequestContext` principal read — so the routes
// controller has to import that namespace exactly when its actions use one
// (CS0246 / CS0103 under `/warnaserror` otherwise).
const routedReadSrc = (field: string, auth = false) => `
system S {
  ${auth ? "user { id: string  permissions: string[] }  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain Sales {
    permissions { unmask }
    context Orders has handlers, getHandler(of: ByCode) {
      aggregate Order has crud { code: string  ${field} }
      criterion ByCode(code: string) of Order = this.code == code
    }
  }
  api A has routes(of: Sales), getRoute(of: ByCode)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: dotnet, contexts: [Orders], dataSources: [s], serves: A, port: 5001
    ${auth ? "auth: required" : ""}
  }
}

language Domain { term Order { plural: Orders } }
`;
describe("dotnet — routed read controller imports what its projection names", () => {
  it("a provenanced field's Provenanced<T> brings in Domain.Common", async () => {
    const ctrl = fileEndingWith(
      await generateSystemFiles(routedReadSrc("total: int provenanced")),
      "Api/ARoutesController.cs",
    );
    expect(ctrl).toContain("new Provenanced<int>(");
    expect(ctrl).toMatch(/^using \w+\.Kernel;$/m);
  });

  it("a masked field's RequestContext read brings in Domain.Common", async () => {
    const ctrl = fileEndingWith(
      await generateSystemFiles(
        routedReadSrc("secret: string mask unless currentUser.permissions.contains(unmask)", true),
      ),
      "Api/ARoutesController.cs",
    );
    expect(ctrl).toContain("RequestContext.Current");
    expect(ctrl).toMatch(/^using \w+\.Kernel;$/m);
  });

  it("a plain projection does not import Domain.Common", async () => {
    const ctrl = fileEndingWith(
      await generateSystemFiles(routedReadSrc("total: int")),
      "Api/ARoutesController.cs",
    );
    expect(ctrl).not.toMatch(/^using \w+\.Kernel;$/m);
  });
});

// A routed action returns `IActionResult`, which Swashbuckle cannot see
// through, so the action declares its responses the way node's routed handler
// does: the success body (`<Agg>Response` for a single entity, 204 for a void
// command), 400, the not-found status, and 415 where a JSON body is read.
describe("dotnet — a routed action declares its OpenAPI responses", () => {
  it("a single-entity read declares <Agg>Response at 200 plus 404 — it reads no body, so no 400", async () => {
    const ctrl = fileEndingWith(
      await generateSystemFiles(routedReadSrc("total: int")),
      "Api/ARoutesController.cs",
    );
    const action = ctrl.slice(ctrl.indexOf("[HttpGet("), ctrl.indexOf("public async Task"));
    expect(action).toContain("[ProducesResponseType(typeof(OrderResponse), 200)]");
    expect(action).not.toContain(", 400,");
    expect(action).toContain(
      '[ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]',
    );
    expect(action).not.toContain(", 415)]");
  });

  it("a void command with a body declares 204 and 415", async () => {
    const ctrl = fileEndingWith(
      await generateSystemFiles(SCAFFOLD_SRC),
      "Api/SalesApiRoutesController.cs",
    );
    const start = ctrl.indexOf('/set_note")]');
    const head = ctrl.slice(start, ctrl.indexOf("public async Task", start));
    expect(head).toContain("[ProducesResponseType(204)]");
    expect(head).toContain(
      '[ProducesResponseType(typeof(ProblemResponse), 415, "application/problem+json")]',
    );
  });

  it("a paged-run read declares an untyped 200 plus the 422 its paging parameters answer", async () => {
    const ctrl = fileEndingWith(await generateSystemFiles(PAGED_SRC), "Api/ARoutesController.cs");
    expect(ctrl).toContain("[ProducesResponseType(200)]");
    // It reads no body and loads no single row: neither 400 nor 404.
    expect(ctrl).toContain(
      '[ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")]',
    );
    expect(ctrl).not.toContain(
      '[ProducesResponseType(typeof(ProblemResponse), 404, "application/problem+json")]',
    );
  });
});
