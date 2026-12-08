// D-HATCH-CONTRACT on python: a hand-written (`extern`) handler runs inside the
// generated wrapper `handlerHatch` describes — gates, the unit of work, the
// call as `(request, ctx)` inside a log event and a span, commit, events.
//
// The 501 an unimplemented body answers is the `extern-handlers` corpus
// fixture's (booted).  The assertions here are for what no booted tier observes
// while the stub raises: the order and spelling of the wrapper's steps, the
// call shape, and the gate step (exercised through synthetic IR — a handler
// cannot declare a gate yet).

import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { renderHatchWrapper } from "../../../src/generator/python/hatch-wrapper.js";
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
import { pyFile } from "../../_helpers/python-layout.js";

const SRC = `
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
  deployable api { platform: python, contexts: [C], dataSources: [st], serves: Api, port: 3000, auth: required }
}`;

const file = (files: Map<string, string>, suffix: string): string => {
  const hit = pyFile(files, suffix);
  expect(hit, `no file for ${suffix}`).toBeDefined();
  return hit!;
};

describe("python hand-written handler wrapper", () => {
  it("dispatches the record through the bus and the wrapper", async () => {
    const files = await generateSystemFiles(SRC);
    const bus = file(files, "app/application/c_bus.py");
    expect(bus).toContain("case Place():");
    expect(bus).toContain("case Quote():");
    const place = file(files, "app/application/place_order.py");
    expect(place).toMatch(/^async def dispatch_place\(/m);
    // The call is `(request, ctx)`: the record, then the context whose
    // repositories sit on the session, with the caller (the host requires sign-in).
    expect(place).toContain("await place_order_impl(");
    expect(place).toContain("Place(code=code),");
    expect(place).toContain("orders=OrderRepository(session, dispatcher)");
    expect(place).toContain("current_user=current_user,");
    // A query is dispatched too.
    expect(file(files, "app/application/get_quote.py")).toMatch(/^async def dispatch_quote\(/m);
  });

  it("orders the steps: unit of work, call, commit, events", async () => {
    const files = await generateSystemFiles(SRC);
    const place = file(files, "app/application/place_order.py");
    const order = [
      "workflow_events: list[DomainEvent] = []",
      "dispatcher = ",
      '"extern_handler_invoked", handler="C.PlaceOrder"',
      'tracer.start_as_current_span("C.PlaceOrder")',
      "await place_order_impl(",
      "await session.commit()",
      "for ev in workflow_events:",
    ].map((n) => {
      const i = place.indexOf(n);
      expect(i, `missing ${n}`).toBeGreaterThan(-1);
      return i;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("a handler declaring plain parameters receives them as one object keyed by name", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "app/application/bump.py")).toContain("BumpRequest(n=n, note=note)");
    const stub = file(files, "app/application/impl/bump_impl.py");
    expect(stub).toContain("async def bump_impl(request: BumpRequest, ctx: BumpCtx)");
    expect(stub).toContain("raise ExternNotImplementedError(");
  });

  it("renders a gate in the plan's gate list before the call", async () => {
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
      implFn: "place_order_impl",
      hasReturn: true,
      dispatcherExpr: "NoopDomainEventDispatcher()",
      rctx: { thisName: "self" },
    };
    const text = spellMarkers(renderHatchWrapper(h, gated, ctx, env).join("\n"));
    const gateAt = text.indexOf('raise ForbiddenError("Forbidden: role check")');
    const callAt = text.indexOf("await place_order_impl(");
    expect(gateAt).toBeGreaterThan(-1);
    expect(gateAt).toBeLessThan(callAt);
    // Before the unit of work: a denied caller builds no repository.
    expect(gateAt).toBeLessThan(text.indexOf("workflow_events"));
    // The plan's own (empty) gate list renders no gate.
    const plain = renderHatchWrapper(h, hatch, ctx, env).join("\n");
    expect(plain).not.toContain("ForbiddenError");
  });
});
