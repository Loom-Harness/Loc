// D-HATCH-CONTRACT on Java: a hand-written (`extern`) handler runs inside the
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
import {
  hatchRequestField,
  renderHatchWrapper,
} from "../../../src/generator/java/hatch-wrapper.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import {
  type HandlerHatch,
  type HatchGateIR,
  type HatchStep,
  handlerHatch,
} from "../../../src/ir/plan/handler-hatch.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const src = (auth: boolean): string => `
system S {
  user { id: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    command Place { code: string }
    query Quote { sku: string }
    aggregate Order has crud { code: string }
    event Placed { code: string }
    commandHandler PlaceOrder(cmd: Place): Order id extern;
    queryHandler GetQuote(q: Quote): string extern;
    commandHandler Bump(n: int, note: string) extern;
  } }
  api Api has routes(of: M) {
    route POST "/orders" send C.Place
    route GET "/quote" send C.Quote
    route POST "/bump" -> C.Bump
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: java, contexts: [C], dataSources: [st], serves: Api, port: 3000${auth ? ", auth: required" : ""} }
}
language Domain { term Order { plural: Orders } }
`;

const SRC = src(true);

const file = (files: Map<string, string>, suffix: string): string => {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(hit, `no file ending ${suffix}`).toBeDefined();
  return hit![1];
};

/** Where each needle first occurs; a missing needle fails here. */
const positions = (text: string, needles: string[]): number[] =>
  needles.map((n) => {
    const i = text.indexOf(n);
    expect(i, `missing ${n}`).toBeGreaterThan(-1);
    return i;
  });

describe("Java hand-written handler wrapper", () => {
  it("calls the body as (request, ctx), the repositories on its unit of work", async () => {
    const files = await generateSystemFiles(SRC);
    const handler = file(files, "PlaceOrderHandler.java");
    expect(handler).toContain(
      "new PlaceOrderCtx(new PlaceOrderRepositories(orderRepository), events::add, currentUser)",
    );
    expect(handler).toContain("return placeOrderPort.handle(request, ctx);");
    // The port takes exactly the request and the context.
    expect(file(files, "PlaceOrderPort.java")).toContain(
      "OrderId handle(Place request, PlaceOrderCtx ctx);",
    );
    // The repositories sit under one member of ctx, beside `emit`.
    expect(file(files, "PlaceOrderRepositories.java")).toContain(
      "public record PlaceOrderRepositories(OrderRepository orders) {}",
    );
    const ctx = file(files, "PlaceOrderCtx.java");
    expect(ctx).toContain("public PlaceOrderRepositories repositories()");
    expect(ctx).toContain("public void emit(DomainEvent event)");
    // The stub implements the port, so the body is called the same way.
    expect(file(files, "PlaceOrderHandlerImpl.java")).toContain(
      "public OrderId handle(Place request, PlaceOrderCtx ctx) {",
    );
  });

  it("a handler declaring plain parameters receives them as one request keyed by name", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "BumpInput.java")).toContain(
      "public record BumpInput(int n, String note) {}",
    );
    expect(file(files, "BumpHandler.java")).toContain("public void handle(BumpInput request) {");
    expect(file(files, "ApiRoutesController.java")).toContain(
      "bumpHandler.handle(new BumpInput(body.n(), body.note()));",
    );
  });

  it("a record handler is its record's bus entry and takes the record", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "CMessageRouter.java")).toContain(
      "return placeOrderHandler.handle(command);",
    );
    expect(file(files, "PlaceOrderHandler.java")).toContain(
      "public OrderId handle(Place request) {",
    );
  });

  it("orders the steps: unit of work, call, commit, events", async () => {
    const files = await generateSystemFiles(SRC);
    const handler = file(files, "PlaceOrderHandler.java");
    const at = positions(handler, [
      "transactionManager.getTransaction(",
      "result = invoke(request, ctx);",
      "transactionManager.rollback(transaction);",
      "transactionManager.commit(transaction);",
      "eventPublisher.publishEvent(event);",
    ]);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // The log event and the span open before the body is called.
    const inner = positions(handler, [
      '"extern_handler_invoked", "info", "handler", "C.PlaceOrder"',
      'Tracing.TRACER.spanBuilder("C.PlaceOrder")',
      "placeOrderPort.handle(request, ctx)",
    ]);
    expect(inner).toEqual([...inner].sort((a, b) => a - b));
  });

  it("a query handler commits nothing and holds no unit of work", async () => {
    const files = await generateSystemFiles(SRC);
    const query = file(files, "GetQuoteHandler.java");
    expect(query).toContain("return getQuotePort.handle(request, ctx);");
    expect(query).not.toContain("PlatformTransactionManager");
    expect(query).not.toContain("getTransaction");
    expect(query).not.toContain(".commit(");
    expect(query).not.toContain(".rollback(");
  });

  it("puts the caller on ctx exactly when the host requires sign-in", async () => {
    const withUser = await generateSystemFiles(SRC);
    expect(file(withUser, "PlaceOrderCtx.java")).toContain("public User currentUser()");
    expect(file(withUser, "PlaceOrderHandler.java")).toContain("events::add, currentUser)");
    const anonymous = await generateSystemFiles(src(false));
    expect(file(anonymous, "PlaceOrderCtx.java")).not.toContain("currentUser");
    expect(file(anonymous, "PlaceOrderHandler.java")).not.toContain("CurrentUserAccessor");
  });

  it("renders a gate in the plan's gate list before the unit of work and the call", async () => {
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
      portField: "placeOrderPort",
      ctxName: "PlaceOrderCtx",
      reposName: "PlaceOrderRepositories",
      returnType: "OrderId",
      renderCtx: { thisName: "this", paramExpr: hatchRequestField },
    } as const;
    const text = spellMarkers(renderHatchWrapper(gated, ctx, env).join("\n"));
    const gateAt = text.indexOf('throw new ForbiddenException("Forbidden: role check")');
    expect(gateAt).toBeGreaterThan(-1);
    // Before the unit of work and the call: a denied caller opens no
    // transaction and runs no body.
    expect(gateAt).toBeLessThan(text.indexOf("getTransaction"));
    expect(gateAt).toBeLessThan(text.indexOf("invoke(request, ctx)"));
    // The plan's own (empty) gate list renders no gate.
    expect(renderHatchWrapper(hatch, ctx, env).join("\n")).not.toContain("ForbiddenException");
  });
});
