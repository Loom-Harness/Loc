// D-HATCH-CONTRACT on node: a hand-written (`extern`) handler runs inside the
// generated wrapper `handlerHatch` describes — gates, the unit of work, the
// call as `(request, ctx)` inside a log event and a span, commit, events.
//
// The 501 an unimplemented body answers is the `extern-handlers` corpus
// fixture's (booted, on every backend).  The assertions here are for what no
// booted tier observes while the stub throws: the order and spelling of the
// wrapper's steps, the call shape, and the gate step (exercised through
// synthetic IR — a handler cannot declare a gate yet).

import { beforeAll, describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import {
  type HandlerHatch,
  type HatchGateIR,
  type HatchStep,
  handlerHatch,
} from "../../../src/ir/plan/handler-hatch.js";
import { renderHatchWrapper } from "../../../src/platform/hono/shared/hatch-wrapper.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { parseString } from "../../_helpers/parse.js";

const SRC = `
system S {
  subdomain M { context C has handlers {
    command Place { code: string }
    query Quote { sku: string }
    aggregate Order is optimisticallyConcurrent, has crud { code: string }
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
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
}
language Domain { term Order { plural: Orders } }
`;

const file = (files: Map<string, string>, re: RegExp): string => {
  const hit = [...files.entries()].find(([p]) => re.test(p));
  expect(hit, `no file matching ${re}`).toBeDefined();
  return hit![1];
};

describe("node hand-written handler wrapper", () => {
  it("the one catcher of a record is dispatched through the wrapper", async () => {
    const files = await generateSystemFiles(SRC);
    const dispatch = file(files, /\/c\/dispatch\.ts$/);
    // Both extern catchers of a record get their `dispatch<Record>` entry.
    expect(dispatch).toMatch(/^export async function dispatchPlace\(/m);
    expect(dispatch).toMatch(/^export async function dispatchQuote\(/m);
    expect(dispatch).toContain('import { placeOrderImpl } from "./place-order-handler-impl";');
    // The call is `(request, ctx)`: the record local, then the context object
    // whose repositories sit on the transaction handle and its deferred dispatcher.
    expect(dispatch).toContain("await placeOrderImpl(cmd, ctx)");
    const work = (over: string, member: string): RegExp =>
      new RegExp(
        `const (\\w+) = ambientWork\\(${over}\\);\\n[^\\n]*\\n${member} *repositories: \\{ orders: new OrderRepository\\(\\1\\)`,
      );
    expect(dispatch).toMatch(work("tx, deferredEvents", " *work(?:: \\1)?,\\n"));
    // The query holds no transaction: its repositories sit on the request handle, and it
    // is handed no `work`.
    expect(dispatch).toMatch(work("db, events", ""));
    const routes = file(files, /\/api\/routes\.ts$/);
    expect(routes).toContain("await dispatchPlace(db, events, cmd");
    // The route imports the dispatch, not the impl of a dispatched handler.
    expect(routes).not.toContain("import { placeOrderImpl }");
    expect(routes).toContain('import { bumpImpl } from "../c/bump-handler-impl";');
  });

  it("orders the steps: unit of work, call, commit, events", async () => {
    const files = await generateSystemFiles(SRC);
    const dispatch = file(files, /\/c\/dispatch\.ts$/);
    const at = (needle: string): number => {
      const i = dispatch.indexOf(needle);
      expect(i, `missing ${needle}`).toBeGreaterThan(-1);
      return i;
    };
    const place = dispatch.slice(
      at("export async function dispatchPlace("),
      at("export type Quote"),
    );
    const order = [
      "deferredDispatcher(events)",
      "db.transaction(async (tx) =>",
      "await placeOrderImpl(cmd, ctx)",
      "await deferredEvents.flush();",
      "await events.dispatch(ev)",
    ].map((n) => {
      const i = place.indexOf(n);
      expect(i, `missing ${n}`).toBeGreaterThan(-1);
      return i;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // A log event and a span, named by the hatch's owner key, around the call.
    expect(place).toContain('event: "extern_handler_invoked", handler: "C.PlaceOrder"');
    expect(place).toContain('tracer.startSpan("C.PlaceOrder")');
  });

  it("a handler declaring plain parameters receives them as one object keyed by name", async () => {
    const files = await generateSystemFiles(SRC);
    expect(file(files, /\/api\/routes\.ts$/)).toContain("await bumpImpl(request, ctx)");
    const contract = file(files, /\/c\/bump-handler-contract\.ts$/);
    expect(contract).toContain("export interface BumpCtx");
    expect(contract).toContain("export type BumpRequest = { n: number; note: string };");
  });

  it("only a result that must be there is checked for being there", async () => {
    // The wording reaches the log alone, and an optional result's missing check
    // shows nowhere: the refusal itself is booted by `hatch-result-values`.
    const files = await generateSystemFiles(
      SRC.replace("GetQuote(q: Quote): string", "GetQuote(q: Quote): string?"),
    );
    const dispatch = file(files, /\/c\/dispatch\.ts$/);
    const at = dispatch.indexOf("export async function dispatchQuote(");
    const [place, quote] = [dispatch.slice(0, at), dispatch.slice(at)];
    expect(place).toContain(
      'if (result == null) throw new ExternHandlerError("PlaceOrder", "C", "it returned nothing where `Order id` is promised;',
    );
    expect(quote).not.toContain("returned nothing");
  });

  it("a query handler's ctx carries no emit", async () => {
    // Absence, which no booted tier observes: a query raises no event, so
    // neither its contract nor the object the wrapper passes has `emit`.
    const files = await generateSystemFiles(SRC);
    const contract = file(files, /\/c\/get-quote-handler-contract\.ts$/);
    expect(contract).toContain("export interface GetQuoteCtx");
    expect(contract).not.toContain("emit(");
    const dispatch = file(files, /\/c\/dispatch\.ts$/);
    const quote = dispatch.slice(dispatch.indexOf("export async function dispatchQuote("));
    expect(quote).not.toContain("emit: (event)");
    expect(dispatch).toContain("emit: (event)");
  });

  it("names the stub file once and the path it is written at", async () => {
    // Spelling with no wire effect: a name already ending in `Handler` is not
    // doubled, and the stub's message names the file it lives in.
    const files = await generateSystemFiles(
      SRC.replace("commandHandler Bump(", "commandHandler BumpHandler(").replace(
        "C.Bump",
        "C.BumpHandler",
      ),
    );
    const stub = file(files, /\/c\/bump-handler-impl\.ts$/);
    expect(stub).toContain("is not implemented — fill in c/bump-handler-impl.ts");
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
    const lines = renderHatchWrapper(gated, ctx, {
      implFn: "placeOrderImpl",
      ctxType: "PlaceOrderCtx",
      requestType: "PlaceOrderRequest",
      paramExprs: new Map([["cmd", "cmd"]]),
      usingMikro: false,
      exit: () => [],
    });
    const text = spellMarkers(lines.join("\n"));
    const gateAt = text.indexOf('throw new ForbiddenError("Forbidden: role check")');
    const callAt = text.indexOf("await placeOrderImpl(");
    expect(gateAt).toBeGreaterThan(-1);
    expect(gateAt).toBeLessThan(callAt);
    // Before the unit of work: a denied caller opens no transaction.
    expect(gateAt).toBeLessThan(text.indexOf("db.transaction("));
    // The plan's own (empty) gate list renders no gate.
    const plain = renderHatchWrapper(hatch, ctx, {
      implFn: "placeOrderImpl",
      ctxType: "PlaceOrderCtx",
      requestType: "PlaceOrderRequest",
      paramExprs: new Map([["cmd", "cmd"]]),
      usingMikro: false,
      exit: () => [],
    }).join("\n");
    expect(plain).not.toContain("ForbiddenError");
  });
});

// String tier (the compile of a scaffold-once impl file is no booted tier's
// concern): an impl file declares the payload types its request names, so it
// compiles standing alone.
describe("extern impl declares the payloads its request names", () => {
  it("declares a payload an array parameter names", async () => {
    const files = await generateSystemFiles(`
system S {
  subdomain M { context C has handlers {
    payload Row { name: string  qty: int }
    aggregate Order is optimisticallyConcurrent, has crud { code: string }
    commandHandler Import(rows: Row[]): int extern;
  } }
  api Api has routes(of: M) { route POST "/import" -> C.Import }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
}
language Domain { term Order { plural: Orders } }
`);
    const records = file(files, /\/c\/record-types\.ts$/);
    expect(records).toContain("export interface Row { name: string; qty: number }");
    const contract = file(files, /import-handler-contract\.ts$/);
    expect(contract).toContain("export type ImportRequest = { rows: Row[] };");
  });
});

// A body whose result is not in domain form is refused by the compiler, where its
// result is written: nothing encodes it twice, and nothing sends it as it is.  A
// refused program boots nowhere, so no booted tier can show it.
describe("a hand-written body that returns another form does not compile", () => {
  const RESULTS = `
system S {
  subdomain M { context C has handlers {
    aggregate Order is optimisticallyConcurrent, has crud { code: string }
    payload Slip { at: datetime }
    error Gone { why: string }
    queryHandler Either(id: Order id): Order or Gone extern;
    queryHandler Dated(id: Order id): Slip extern;
  } }
  api Api has routes(of: M) {
    httpStatus Gone -> 410
    route GET "/either/{id}" -> C.Either
    route GET "/dated/{id}" -> C.Dated
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
}
language Domain { term Order { plural: Orders } }
`;
  const EITHER = "api/c/either-handler-impl.ts";
  const DATED = "api/c/dated-handler-impl.ts";
  const ROUTES = "api/api/routes.ts";
  /** `path`'s errors with `text` in it, beside those the stubs have. */
  const refused = async (path: string, text: string, at = path): Promise<string[]> => {
    const files = await generateSystemFiles(RESULTS);
    expect(files.has(path), path).toBe(true);
    const stub = new Set(errorsIn(files, [at]));
    return errorsIn(new Map(files).set(path, text), [at]).filter((e) => !stub.has(e));
  };
  const body = (
    name: string,
    answer: string,
  ): string => `import type { ${name}Ctx, ${name}Request, ${name}Result } from "./${name.toLowerCase()}-handler-contract";
export async function ${name.toLowerCase()}Impl(request: ${name}Request, ctx: ${name}Ctx): Promise<${name}Result> {
  const order = await ctx.repositories.orders.getById(request.id);
  return ${answer};
}
`;

  it("an aggregate's fields beside the variant's `type`", async () => {
    expect(await refused(EITHER, body("Either", '{ type: "Order", value: order }'))).toEqual([]);
    const old = await refused(
      EITHER,
      body("Either", '{ type: "Order", id: order.id, code: order.code }'),
    );
    expect(old.join("\n")).toMatch(
      /'id' does not exist in type .*type: "Order"; value: ReadOnlyRow<Order/,
    );
  });

  it("a value already spelled for the wire", async () => {
    expect(await refused(DATED, body("Dated", "{ at: new Date(0) }"))).toEqual([]);
    const old = await refused(DATED, body("Dated", '{ at: "1970-01-01T00:00:00Z" }'));
    expect(old.join("\n")).toContain("TS2322 Type 'string' is not assignable to type 'Date'");
  });

  it("a body that declares its own result type, where the route takes it", async () => {
    const own = `import type { DatedCtx, DatedRequest } from "./dated-handler-contract";
export async function datedImpl(_request: DatedRequest, _ctx: DatedCtx): Promise<{ at: string }> {
  return { at: "1970-01-01T00:00:00Z" };
}
`;
    expect(await refused(DATED, own)).toEqual([]);
    const route = await refused(DATED, own, ROUTES);
    expect(route.join("\n")).toMatch(
      /TS2322 .*'\{ at: string; \}'.*'Slip'[\s\S]*await datedImpl\(/,
    );
  });
});

// The generated types of `ctx`: what a hand-written body can and cannot do with a row.
describe("a hand-written body changes a row through the gated functions alone", () => {
  const MODEL = `
system S {
  roles { agent lead }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate Order is optimisticallyConcurrent {
      code: string
      tags: string[]
      create(code: string, tags: string[]) requires currentUser.role == agent { }
      operation ship(carrier: string) requires currentUser.role == agent { code := carrier }
      destroy requires currentUser.role == lead { }
    }
    commandHandler ByHand(id: Order id) extern;
    queryHandler Look(id: Order id): string extern;
  } }
  api Api has routes(of: M) {
    route POST "/by-hand/{id}" -> C.ByHand
    route GET "/look/{id}" -> C.Look
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000, auth: required }
}
language Domain { term Order { plural: Orders } }
`;
  let files: Map<string, string>;
  beforeAll(async () => {
    files = await generateSystemFiles(MODEL);
  });
  const errorsOf = (handler: "ByHand" | "Look", lines: string): string => {
    const kebab = handler === "ByHand" ? "by-hand" : "look";
    const fn = handler === "ByHand" ? "byHand" : "look";
    const path = `api/c/${kebab}-handler-impl.ts`;
    expect(files.has(path), path).toBe(true);
    const text = `import { destroyOrder, newOrder, shipOrder } from "./order.gates";
import type { ${handler}Ctx, ${handler}Request, ${handler}Result } from "./${kebab}-handler-contract";
export async function ${fn}Impl(request: ${handler}Request, ctx: ${handler}Ctx): Promise<${handler}Result> {
  const { orders } = ctx.repositories;
  const order = await orders.getById(request.id);
  void [destroyOrder, newOrder, shipOrder];
  ${lines}
  ${handler === "Look" ? "return order.code;" : ""}
}
`;
    return errorsIn(new Map(files).set(path, text), [path]).join("\n");
  };

  it.each([
    ["ships", `await orders.save(await shipOrder(ctx.work, order, "DHL"));`],
    ["creates", `await orders.insert(await newOrder(ctx.work, { code: "a", tags: [] }));`],
    ["removes", `await orders.remove(await destroyOrder(ctx.work, order));`],
    ["reads", `const all = await orders.findManyByIds([order.id]); void all[0]?.code;`],
  ])("%s", (_what, lines) => {
    expect(errorsOf("ByHand", lines)).toBe("");
  });

  it.each([
    ["the operation on the row", `order.ship("DHL");`, "TS2339"],
    ["a field", `order.code = "x";`, "TS2540"],
    ["a list", `order.tags.push("x");`, "TS2339"],
    ["a loaded row saved", `await orders.save(order);`, "TS2345"],
    ["a loaded row inserted", `await orders.insert(order);`, "TS2345"],
    ["a loaded row removed", `await orders.remove(order);`, "TS2345"],
    ["a made-up row saved", `await orders.save({ ...order });`, "TS2345"],
    ["an act nobody awaited", `await orders.save(shipOrder(ctx.work, order, "DHL"));`, "TS2345"],
    [
      "a new row saved",
      `await orders.save(await newOrder(ctx.work, { code: "a", tags: [] }));`,
      "TS2345",
    ],
    ["a delete by id", `await orders.delete(order.id);`, "TS2339"],
    ["another caller", `await shipOrder({ caller: ctx.work.caller }, order, "DHL");`, "TS2345"],
    ["a transaction of its own", `await ctx.work.transaction(async () => {});`, "TS2339"],
  ])("refuses %s", (_what, lines, code) => {
    expect(errorsOf("ByHand", lines)).toContain(code);
  });

  it("lets a query read", () => {
    expect(errorsOf("Look", "")).toBe("");
  });

  it.each([
    ["act", `await newOrder(ctx.work, { code: "a", tags: [] });`, "'work' does not exist"],
    ["store", `await orders.save(order);`, "'save' does not exist"],
  ])("does not let a query %s", (_what, lines, error) => {
    expect(errorsOf("Look", lines)).toContain(error);
  });
});
