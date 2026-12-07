// D-HATCH-CONTRACT on .NET: a hand-written (`extern`) handler runs inside the
// generated wrapper `handlerHatch` describes — gates, the unit of work, the
// call as `(request, ctx)` inside a log event and a span, commit, events.
//
// The 501 an unimplemented body answers is the `extern-handlers` corpus
// fixture's (booted).  The assertions here are for what no booted tier observes
// while the stub throws: the order and spelling of the wrapper's steps, the
// call shape, the caller on `ctx` only under sign-in, the commit a query does
// not make, and the gate step (exercised through synthetic IR — a handler
// cannot declare a gate yet).

import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { renderHatchWrapper } from "../../../src/generator/dotnet/hatch-wrapper.js";
import {
  renderExprWithCmdParams,
  workflowReadingServiceCallResolver,
} from "../../../src/generator/dotnet/workflow-emit.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import {
  type HandlerHatch,
  type HatchGateIR,
  type HatchStep,
  handlerHatch,
} from "../../../src/ir/plan/handler-hatch.js";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const src = (auth: boolean): string => `
system S {
  user { id: string }
  subdomain M { context C {
    command Place { code: string }
    query Quote { sku: string }
    aggregate Order with crudish { code: string }
    repository Orders for Order
    event Placed { code: string }
    commandHandler PlaceOrder(cmd: Place): Order id extern;
    queryHandler GetQuote(q: Quote): string extern;
    commandHandler Bump(n: int, note: string) extern;
  } }
  api Api from M {
    route POST "/orders" send C.Place
    route GET "/quote" send C.Quote
    route POST "/bump" -> C.Bump
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: dotnet, contexts: [C], dataSources: [st], serves: Api, port: 3000${auth ? ", auth: required" : ""} }
}`;

const SRC = src(true);

const file = (files: Map<string, string>, suffix: string): string => {
  const text = dotnetFile(files, suffix);
  expect(text, `no file ending ${suffix}`).toBeDefined();
  return text!;
};

/** Where each needle first occurs; a missing needle fails here. */
const positions = (text: string, needles: string[]): number[] =>
  needles.map((n) => {
    const i = text.indexOf(n);
    expect(i, `missing ${n}`).toBeGreaterThan(-1);
    return i;
  });

describe(".NET hand-written handler wrapper", () => {
  it("calls the body as (request, ctx), the repositories on its unit of work", async () => {
    const files = await generateSystemFiles(SRC);
    const handler = file(files, "Application/Handlers/PlaceOrderHandler.cs");
    expect(handler).toContain("new PlaceOrderRequest(command.Code)");
    expect(handler).toContain("new PlaceOrderRepositories(_ordersRepository)");
    expect(handler).toContain("await _impl.Handle(__request, __ctx, cancellationToken);");
    // The port takes exactly the request and the context.
    const port = file(files, "Application/Handlers/IPlaceOrderHandler.cs");
    expect(port).toContain(
      "ValueTask<OrderId> Handle(PlaceOrderRequest request, PlaceOrderCtx ctx, CancellationToken cancellationToken);",
    );
    expect(port).toContain("public sealed record PlaceOrderRepositories(IOrderRepository Orders);");
    // The stub implements the port, so the body is called the same way.
    expect(file(files, "Application/Handlers/PlaceOrderExternHandler.cs")).toContain(
      "Handle(PlaceOrderRequest request, PlaceOrderCtx ctx, CancellationToken cancellationToken)",
    );
  });

  it("a handler declaring plain parameters receives them as one request keyed by name", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "Application/Handlers/IBumpHandler.cs")).toContain(
      "public sealed record BumpRequest(int N, string Note);",
    );
    expect(file(files, "Application/Handlers/BumpHandler.cs")).toContain(
      "new BumpRequest(command.N, command.Note)",
    );
  });

  it("orders the steps: unit of work, call, commit, events", async () => {
    const files = await generateSystemFiles(SRC);
    const at = positions(file(files, "Application/Handlers/PlaceOrderHandler.cs"), [
      "DomainEventDeferral.Begin()",
      "_uow.BeginTransactionAsync(",
      '_activity.StartActivity("C.PlaceOrder")',
      '"extern_handler_invoked", "C.PlaceOrder"',
      "await _impl.Handle(",
      "await tx.CommitAsync(",
      "await __deferral.FlushAsync(",
      "await _events.DispatchAsync(ev, cancellationToken);",
    ]);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("a query handler commits nothing and holds no unit of work", async () => {
    const files = await generateSystemFiles(SRC);
    const query = file(files, "Application/Handlers/GetQuoteHandler.cs");
    expect(query).toContain("await _impl.Handle(__request, __ctx, cancellationToken);");
    expect(query).not.toContain("IUnitOfWork");
    expect(query).not.toContain("CommitAsync");
    expect(query).not.toContain("RollbackAsync");
  });

  it("puts the caller on ctx exactly when the host requires sign-in", async () => {
    const withUser = await generateSystemFiles(SRC);
    expect(file(withUser, "Application/Handlers/IPlaceOrderHandler.cs")).toContain(
      "public User CurrentUser { get; }",
    );
    expect(file(withUser, "Application/Handlers/PlaceOrderHandler.cs")).toContain(
      "__emitted.Add, currentUser)",
    );
    const anonymous = await generateSystemFiles(src(false));
    expect(file(anonymous, "Application/Handlers/IPlaceOrderHandler.cs")).not.toContain(
      "CurrentUser",
    );
    expect(file(anonymous, "Application/Handlers/PlaceOrderHandler.cs")).not.toContain(
      "ICurrentUserAccessor",
    );
  });

  it("registers the unit of work and the span source for a hand-written command", async () => {
    const program = file(await generateSystemFiles(SRC), "Program.cs");
    expect(program).toContain("IUnitOfWork, ");
    expect(program).toContain('t.AddSource("Api.Hatch");');
  });

  it("renders a gate in the plan's gate list before the call and the unit of work", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const ctx = enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts[0]!;
    const h = ctx.commandHandlers.find((x) => x.name === "PlaceOrder")!;
    const hatch = handlerHatch(h, ctx, undefined)!;
    const gate: HatchGateIR = {
      kind: "requires",
      expr: { kind: "literal", lit: "bool", value: "false" },
      source: "role check",
    };
    const steps: HatchStep[] = hatch.steps.map((s) =>
      s.kind === "gates" ? { kind: "gates", gates: [gate] } : s,
    );
    const gated: HandlerHatch = { ...hatch, steps };
    const env = {
      ns: "S",
      params: [{ name: "code", type: { kind: "primitive", name: "string" } }],
      renderArg: (e: Parameters<typeof renderExprWithCmdParams>[0]) =>
        renderExprWithCmdParams(
          e,
          new Set(),
          new Map(),
          workflowReadingServiceCallResolver(ctx),
          new Set(),
        ),
    } as const;
    const text = spellMarkers(renderHatchWrapper(h, gated, ctx, env).join("\n"));
    const gateAt = text.indexOf('throw new ForbiddenException("Forbidden: role check")');
    expect(gateAt).toBeGreaterThan(-1);
    // Before the unit of work and the call: a denied caller opens no
    // transaction and runs no body.
    expect(gateAt).toBeLessThan(text.indexOf("BeginTransactionAsync"));
    expect(gateAt).toBeLessThan(text.indexOf("_impl.Handle("));
    // The plan's own (empty) gate list renders no gate.
    expect(renderHatchWrapper(h, hatch, ctx, env).join("\n")).not.toContain("ForbiddenException");
  });
});
