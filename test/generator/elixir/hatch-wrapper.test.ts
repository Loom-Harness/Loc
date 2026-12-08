// D-HATCH-CONTRACT on Elixir: a hand-written (`extern`) handler runs inside the
// generated wrapper `handlerHatch` describes — gates, the unit of work, the
// call as `(request, ctx)` inside a log event and a span, commit, events.
//
// The 501 an unimplemented body answers is the `extern-handlers` corpus
// fixture's (booted).  The assertions here are for what no booted tier observes
// while the stub raises: the order and spelling of the wrapper's steps, the
// call shape, the caller on `ctx` only under sign-in, the transaction a query
// does not open, and the gate step (exercised through synthetic IR — a handler
// cannot declare a gate yet).

import { describe, expect, it } from "vitest";
import { renderHatchWrapper } from "../../../src/generator/elixir/vanilla/hatch-wrapper.js";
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

const src = (auth: boolean, events = true): string => `
system S {
  user { id: string }
  subdomain M { context C {
    command Place { code: string }
    query Quote { sku: string }
    aggregate Order with crudish { code: string }
    repository Orders for Order
${events ? "    event Placed { code: string }" : ""}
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
  deployable api { platform: elixir design: coreComponents, contexts: [C], dataSources: [st], serves: Api, port: 3000${auth ? ", auth: required" : ""} }
}`;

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

describe("Elixir hand-written handler wrapper", () => {
  it("calls the body as (request, ctx), the repositories under one member of ctx", async () => {
    const files = await generateSystemFiles(SRC);
    const handler = file(files, "lib/api/c/handlers/place_order.ex");
    expect(handler).toContain("repositories: %{orders: Api.C.OrderRepository},");
    expect(handler).toContain("emit: &Api.Platform.PostCommit.broadcast/1,");
    expect(handler).toContain("handler_impl().handle(request, ctx)");
    // The port the user's module implements takes exactly the request and ctx.
    const port = file(files, "lib/api/c/handlers/place_order_port.ex");
    expect(port).toContain(
      "@callback handle(request(), ctx()) :: {:ok, term()} | {:error, term()}",
    );
    expect(port).toContain("repositories: %{orders: module()}");
    // The stub implements the port, so the body is called the same way.
    const impl = file(files, "lib/api/c/handlers/place_order_impl.ex");
    expect(impl).toContain("@behaviour Api.C.Handlers.PlaceOrderPort");
    expect(impl).toContain("def handle(request, ctx) do");
    expect(impl).toContain("raise Api.Kernel.NotImplementedError,");
  });

  it("a handler declaring plain parameters receives them as one request keyed by name", async () => {
    const files = await generateSystemFiles(SRC);
    const bump = file(files, "lib/api/c/handlers/bump.ex");
    expect(bump).toContain(`n: Map.get(params, "n"),`);
    expect(bump).toContain(`note: Map.get(params, "note")`);
    expect(file(files, "lib/api/c/handlers/bump_port.ex")).toContain(
      "@type request :: %{n: term(), note: term()}",
    );
  });

  it("a record handler is its record's bus entry", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, "lib/api/c/dispatch.ex")).toContain(
      "do: Api.C.Handlers.PlaceOrder.run(record, current_user)",
    );
    expect(file(files, "lib/api/c/bus.ex")).toContain(
      "def dispatch({:place, record}, current_user)",
    );
    // The route reaches the handler through the same entry.
    expect(file(files, "lib/api_web/api/api_routes_controller.ex")).toContain(
      "respond_id(conn, Api.C.Dispatch.place(params, Map.get(conn.assigns, :current_user)), 200)",
    );
  });

  it("orders the steps: events scope, unit of work, log event, span, call, rollback on error", async () => {
    const files = await generateSystemFiles(SRC);
    const handler = file(files, "lib/api/c/handlers/place_order.ex");
    const at = positions(handler, [
      "Api.Platform.PostCommit.transaction(fn ->",
      "Api.Repo.transaction(fn ->",
      'Logger.info("extern_handler_invoked", event: "extern_handler_invoked", handler: "C.PlaceOrder")',
      'OpenTelemetry.Tracer.with_span "C.PlaceOrder" do',
      "handler_impl().handle(request, ctx)",
      "{:error, reason} -> Api.Repo.rollback(reason)",
    ]);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("a context with no event opens no post-commit scope", async () => {
    const files = await generateSystemFiles(src(true, false));
    const handler = file(files, "lib/api/c/handlers/place_order.ex");
    expect(handler).toContain("Api.Repo.transaction(fn ->");
    expect(handler).not.toContain("PostCommit.transaction");
  });

  it("a query handler holds no unit of work and rolls nothing back", async () => {
    const files = await generateSystemFiles(SRC);
    const query = file(files, "lib/api/c/handlers/get_quote.ex");
    expect(query).toContain("handler_impl().handle(request, ctx)");
    expect(query).not.toContain("Repo.transaction");
    expect(query).not.toContain("Repo.rollback");
  });

  it("puts the caller on ctx exactly when the host requires sign-in", async () => {
    const withUser = await generateSystemFiles(SRC);
    expect(file(withUser, "lib/api/c/handlers/place_order.ex")).toContain(
      "def run(params, current_user \\\\ nil) when is_map(params) do",
    );
    expect(file(withUser, "lib/api/c/handlers/place_order.ex")).toContain(
      "current_user: current_user",
    );
    expect(file(withUser, "lib/api/c/handlers/place_order_port.ex")).toContain(
      "current_user: term()",
    );
    const anonymous = await generateSystemFiles(src(false));
    const handler = file(anonymous, "lib/api/c/handlers/place_order.ex");
    expect(handler).toContain("def run(params) when is_map(params) do");
    expect(handler).not.toContain("current_user");
    expect(file(anonymous, "lib/api/c/handlers/place_order_port.ex")).not.toContain("current_user");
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
      appModule: "Api",
      locals: [],
      renderCtx: { thisName: "record", contextModule: "Api.C" },
    } as const;
    const text = renderHatchWrapper(gated, ctx, env).join("\n");
    const gateAt = text.indexOf(":ok <- (if false, do: :ok, else: {:error, ");
    expect(gateAt).toBeGreaterThan(-1);
    expect(text).toContain("role check");
    // Before the unit of work and the call: a denied caller opens no
    // transaction and runs no body.
    expect(gateAt).toBeLessThan(text.indexOf("Repo.transaction"));
    expect(gateAt).toBeLessThan(text.indexOf("handler_impl().handle"));
    // The plan's own (empty) gate list renders no gate.
    expect(renderHatchWrapper(hatch, ctx, env).join("\n")).not.toContain(":ok <- (if");
  });
});
