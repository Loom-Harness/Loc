// `scaffoldHandlers` (context) + `scaffoldApi` (api) stdlib macros
// (unfoldable-api-derivation.md, A3 + A3.2).  The two are a pair:
// `scaffoldHandlers` emits a `commandHandler` / `queryHandler` per eligible
// source of every aggregate in the context (operation, create,
// get-by-id read, and destroy when the aggregate has a canonical `destroy { }`);
// `scaffoldApi` emits the `route <M> … -> Context.Handler` that binds to it.
// Both derive names / methods / paths from the SAME shared helper, so a route
// can never target a handler the other didn't emit.
//
// Two things are pinned here:
//   1. Expansion — the macros splice the expected CommandHandler / QueryHandler /
//      Route AST for each source kind.
//   2. Equivalence — the macro output lowers to the SAME IR as the hand-written
//      explicit `commandHandler`/`queryHandler` + `route` form.
//
// `destroy` is emitted only for an aggregate carrying a canonical (unnamed)
// `destroy { }` — the handler body loads by id then `<Repo>.delete(o)` (a
// first-class `repo-delete` handler statement); the last test pins that.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import {
  type Api,
  type CommandHandler,
  isApi,
  isCommandHandler,
  isQueryHandler,
  type QueryHandler,
} from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { parseString } from "../_helpers/parse.js";

// Level-0 surface: the whole application/transport layer is scaffolded — the
// context declares only the domain (aggregate + repository), the api only the
// `with scaffoldApi(of: Sales)` call.
const MACRO = `
  system Shop {
    subdomain Sales {
      context Ordering with scaffoldHandlers {
        aggregate Order {
          status: string
          operation cancel() { status := "cancelled" }
        }
        repository Orders for Order { }
      }
    }
    api SalesApi with scaffoldApi(of: Sales)
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }
`;

// The equivalent fully-explicit source the scaffold expands to.  Note the
// get-by-id queryHandler + route are now part of the scaffolded surface.
const EXPLICIT = `
  system Shop {
    subdomain Sales {
      context Ordering with scaffoldHandlers {
        aggregate Order {
          status: string
          operation cancel() { status := "cancelled" }
        }
        repository Orders for Order { }
        query GetOrderByIdQuery { id: Order id }
        command CancelOrderCommand { id: Order id }
        response OrderResponse { status: string }
        queryHandler GetOrderById(query: GetOrderByIdQuery): OrderResponse {
          let o = Orders.get(query.id)
          return o
        }
        commandHandler CancelOrder(cmd: CancelOrderCommand) {
          let o = Orders.get(cmd.id)
          o.cancel()
        }
        // Every row, paged through the list read, routed at
        // GET /orders.
        queryHandler ListOrders(): Order paged {
          let r = Orders.all()
          return r
        }
      }
    }
    api SalesApi with scaffoldApi(of: Sales) {
      route GET  "/orders/{id}"        send Ordering.GetOrderByIdQuery
      route POST "/orders/{id}/cancel" send Ordering.CancelOrderCommand
      route GET  "/orders"             -> Ordering.ListOrders
    }
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }
`;

describe("scaffoldHandlers + scaffoldApi — expansion (operation + get-by-id)", () => {
  it("parses + validates the level-0 scaffolded form with no errors", async () => {
    const { errors } = await parseString(MACRO);
    expect(errors).toEqual([]);
  });

  it("scaffoldHandlers splices a CancelOrder commandHandler into the context", async () => {
    const { model } = await parseString(MACRO, { validate: false });
    const cmd = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .find((c) => c.name === "CancelOrder") as CommandHandler;
    expect(cmd).toBeDefined();
    // One record param, `cmd: CancelOrderCommand`, whose `id` the route's
    // `{id}` binds.
    expect(cmd.params.map((p) => p.name)).toEqual(["cmd"]);
    // Body: `let o = Orders.get(cmd.id)` then `o.cancel()`.
    expect(cmd.body.map((s) => s.$type)).toEqual(["LetStmt", "AssignOrCallStmt"]);
    expect(cmd.returnType).toBeUndefined();
  });

  it("scaffoldHandlers splices a GetOrderById get-by-id queryHandler into the context", async () => {
    const { model } = await parseString(MACRO, { validate: false });
    const q = [...AstUtils.streamAllContents(model)]
      .filter(isQueryHandler)
      .find((h) => h.name === "GetOrderById") as QueryHandler;
    expect(q).toBeDefined();
    // One record param, `query: GetOrderByIdQuery`, carrying the `id`.
    expect(q.params.map((p) => p.name)).toEqual(["query"]);
    expect(q.body.map((s) => s.$type)).toEqual(["LetStmt", "ReturnStmt"]);
    // Return type is the `<Agg>Response` record.
    expect(q.returnType.base.$type).toBe("NamedType");
    expect((q.returnType.base as { target: { $refText: string } }).target.$refText).toBe(
      "OrderResponse",
    );
  });

  it("scaffoldApi splices the get-by-id + operation routes into the api's routes[]", async () => {
    const { model } = await parseString(MACRO, { validate: false });
    const api = [...AstUtils.streamAllContents(model)].find(isApi) as Api;
    expect(
      api.routes
        .filter((r) => r.sends)
        .map((r) => `${r.method} ${r.path} send ${r.sends?.context.$refText}.${r.sends?.record}`),
    ).toEqual([
      "GET /orders/{id} send Ordering.GetOrderByIdQuery",
      "POST /orders/{id}/cancel send Ordering.CancelOrderCommand",
    ]);
  });
});

describe("scaffoldHandlers + scaffoldApi — equivalence with explicit form", () => {
  it("lowers to the SAME command/query handlers + routes IR as the hand-written form", async () => {
    const macro = await parseString(MACRO, { validate: false });
    const explicit = await parseString(EXPLICIT, { validate: false });

    const macroCtx = allContexts(lowerModel(macro.model)).find((c) => c.name === "Ordering")!;
    const explicitCtx = allContexts(lowerModel(explicit.model)).find((c) => c.name === "Ordering")!;

    const sliceCmd = (h: NonNullable<typeof macroCtx.commandHandlers>[number]) => ({
      name: h.name,
      params: h.params.map((p) => p.name),
      statements: h.statements.map((s) => s.kind),
      saves: h.savesAtExit.map((s) => s.aggName),
      returnType: h.returnType,
    });
    const sliceQry = (h: NonNullable<typeof macroCtx.queryHandlers>[number]) => ({
      name: h.name,
      params: h.params.map((p) => p.name),
      statements: h.statements.map((s) => s.kind),
      saves: h.savesAtExit.map((s) => s.aggName),
    });
    expect(macroCtx.commandHandlers?.map(sliceCmd)).toEqual(
      explicitCtx.commandHandlers?.map(sliceCmd),
    );
    expect(macroCtx.queryHandlers?.map(sliceQry)).toEqual(explicitCtx.queryHandlers?.map(sliceQry));

    // Routes lower identically, the macro's `origin` aside.
    const unmarked = (routes: readonly { origin?: unknown }[]) =>
      routes.map(({ origin: _origin, ...route }) => route);
    const macroApi = lowerModel(macro.model).systems[0]!.apis.find((a) => a.name === "SalesApi")!;
    const explicitApi = lowerModel(explicit.model).systems[0]!.apis.find(
      (a) => a.name === "SalesApi",
    )!;
    expect(macroApi.routes.every((r) => r.origin?.kind === "macro")).toBe(true);
    expect(unmarked(macroApi.routes)).toEqual(unmarked(explicitApi.routes));
    expect(unmarked(macroApi.routes)).toEqual([
      {
        method: "GET",
        path: "/orders/{id}",
        binding: {
          kind: "send",
          context: "Ordering",
          record: "GetOrderByIdQuery",
          binds: [],
          reply: [],
        },
      },
      {
        method: "POST",
        path: "/orders/{id}/cancel",
        binding: {
          kind: "send",
          context: "Ordering",
          record: "CancelOrderCommand",
          binds: [],
          reply: [],
        },
      },
      {
        method: "GET",
        path: "/orders",
        binding: { kind: "handler", context: "Ordering", handler: "ListOrders" },
      },
    ]);
  });

  it("IR-validates the scaffolded form with no errors (generation gate)", async () => {
    const { model } = await parseString(MACRO, { validate: false });
    const { validateLoomModel } = await import("../../src/ir/validate/validate.js");
    const errors = validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code}: ${d.message}`);
    expect(errors).toEqual([]);
  });

  it("unfolds (prints) the scaffolded api head without a `from` clause", async () => {
    const { model } = await parseString(MACRO, { validate: false });
    const api = [...AstUtils.streamAllContents(model)].find(isApi) as Api;
    const printed = printStructural(api);
    expect(printed).toContain("api SalesApi");
    expect(printed).not.toContain(" from ");
    expect(printed).toContain('route POST "/orders/{id}/cancel" send Ordering.CancelOrderCommand');
  });
});

// A3.2 — the create (commandHandler → POST /coll) source kind, beside the
// get-by-id read and the destroy.
const A32 = `
  system Shop {
    subdomain Sales {
      context Ordering with scaffoldHandlers {
        aggregate Order {
          code: string
          // The default lives on the FIELD: a create-body assignment is not
          // rendered on a state-based aggregate (loom.lifecycle-body-dropped),
          // so setting it in the body would silently make status a REQUIRED
          // client field instead of defaulting it.
          status: string = "new"
          create(code: string) { code := code }
          operation cancel() { status := "cancelled" }
          destroy { }
        }
        // NON-optional, so the handler body dereferences it directly; list
        // finds are removed.
        repository Orders for Order { }
      }
    }
    api SalesApi with scaffoldApi(of: Sales)
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }
`;

describe("scaffoldHandlers + scaffoldApi — A3.2 create source kind", () => {
  it("parses + validates the create scaffolded form with no errors", async () => {
    const { errors } = await parseString(A32);
    expect(errors).toEqual([]);
  });

  it("emits a CreateOrder commandHandler over the create-input fields, returning Order id", async () => {
    const { model } = await parseString(A32, { validate: false });
    const cmd = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .find((c) => c.name === "CreateOrder") as CommandHandler;
    expect(cmd).toBeDefined();
    // A single `cmd: CreateOrderCommand` record param carrying the aggregate's
    // create-input fields; the factory-let reads them as `cmd.<field>`.
    expect(cmd.params.map((p) => p.name)).toEqual(["cmd"]);
    expect((cmd.params[0]!.type.base as { target: { $refText: string } }).target.$refText).toBe(
      "CreateOrderCommand",
    );
    // Body: `let o = Order.create(code: cmd.code, …)` then `return o.id`.
    expect(cmd.body.map((s) => s.$type)).toEqual(["LetStmt", "ReturnStmt"]);
    // Return type `Order id`.
    expect(cmd.returnType?.base.$type).toBe("IdType");
  });

  it("emits POST /orders (create) beside the get-by-id / operation / destroy routes", async () => {
    const { model } = await parseString(A32, { validate: false });
    const api = [...AstUtils.streamAllContents(model)].find(isApi) as Api;
    const routes = api.routes
      .filter((r) => r.sends)
      .map((r) => `${r.method} ${r.path} send ${r.sends?.record}`);
    expect(routes).toContain("POST /orders send CreateOrderCommand");
    // Full ordered surface: get-by-id, create, operation, destroy.
    expect(routes).toEqual([
      "GET /orders/{id} send GetOrderByIdQuery",
      "POST /orders send CreateOrderCommand",
      "POST /orders/{id}/cancel send CancelOrderCommand",
      "DELETE /orders/{id} send DestroyOrderCommand",
    ]);
  });

  it("emits a DestroyOrder commandHandler + DELETE /orders/{id} route (canonical destroy)", async () => {
    const { model } = await parseString(A32, { validate: false });
    // The aggregate carries a canonical `destroy { }`, so the destroy target is
    // emitted: a void commandHandler whose body loads by id then `Orders.remove(o)`.
    const cmd = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .find((c) => c.name === "DestroyOrder") as CommandHandler;
    expect(cmd).toBeDefined();
    expect(cmd.params.map((p) => p.name)).toEqual(["cmd"]);
    // Body: `let o = Orders.get(cmd.id)` then `Orders.remove(o)`.
    expect(cmd.body.map((s) => s.$type)).toEqual(["LetStmt", "AssignOrCallStmt"]);
    // Void — no return value after a delete.
    expect(cmd.returnType).toBeUndefined();
    const api = [...AstUtils.streamAllContents(model)].find(isApi) as Api;
    const routes = api.routes.map((r) => `${r.method} ${r.path} send ${r.sends?.record}`);
    expect(routes).toContain("DELETE /orders/{id} send DestroyOrderCommand");
  });

  it("IR-validates the create/find scaffolded form with no errors (generation gate)", async () => {
    const { model } = await parseString(A32, { validate: false });
    const { validateLoomModel } = await import("../../src/ir/validate/validate.js");
    const errors = validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code}: ${d.message}`);
    expect(errors).toEqual([]);
  });
});

// A declared `create(…)`'s parameter list IS the create input
// (`declaredCreateParamNames`), so the scaffolded create command record and the
// `<Agg>.create(…)` it calls carry exactly those params — naming the
// defaulted `status` would call a factory input the declared create does not take.
describe("scaffoldHandlers — a narrowed create's params are the command record", () => {
  it("the CreateOrder handler passes only the declared params", async () => {
    const { model } = await parseString(A32, { validate: false });
    const cmd = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .find((c) => c.name === "CreateOrder") as CommandHandler;
    const printed = printStructural(cmd);
    expect(printed).toContain("Order.create(code: cmd.code)");
    expect(printed).not.toContain("cmd.status");
  });

  it("the CreateOrderCommand record lists only the declared params", async () => {
    const { model } = await parseString(A32, { validate: false });
    const record = [...AstUtils.streamAllContents(model)].find(
      (n) => (n as { name?: string }).name === "CreateOrderCommand",
    );
    expect(record, "no CreateOrderCommand record").toBeDefined();
    const fields = ((record as { fields?: { name: string }[] }).fields ?? []).map((f) => f.name);
    expect(fields).toEqual(["code"]);
  });

  it("a create listing every writable field exposes them all", async () => {
    const src = A32.replace(
      "create(code: string) { code := code }",
      "create(code: string, status: string) { code := code }",
    );
    const { model } = await parseString(src, { validate: false });
    const cmd = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .find((c) => c.name === "CreateOrder") as CommandHandler;
    expect(printStructural(cmd)).toContain("Order.create(code: cmd.code, status: cmd.status)");
  });
});

// `scaffoldHandlers` and `scaffoldApi` share one eligibility predicate
// (`servedAggregates`) and both expand after every aggregate-level `with`
// clause has spliced, so a `with crudish` aggregate is served by both or reported
// as skipped — never routed to handlers that were not emitted.
describe("scaffoldHandlers + scaffoldApi — crudish aggregates and repository-less aggregates", () => {
  const src = (opts: { repo: boolean; apiFirst?: boolean }): string => {
    const api = "api SalesApi with scaffoldApi(of: Sales)";
    return `
  system Shop {
    ${opts.apiFirst ? api : ""}
    subdomain Sales {
      context Ordering with scaffoldHandlers {
        aggregate Order {
          status: string
          operation cancel() { status := "cancelled" }
        }
        repository Orders for Order { }
        aggregate Item with crudish { name: string }
        ${opts.repo ? "repository Items for Item { }" : ""}
      }
    }
    ${opts.apiFirst ? "" : api}
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }
`;
  };

  for (const apiFirst of [false, true]) {
    it(`serves a crudish aggregate end to end (api ${apiFirst ? "before" : "after"} the subdomain)`, async () => {
      const { model, errors } = await parseString(src({ repo: true, apiFirst }));
      expect(errors).toEqual([]);
      const handlers = [...AstUtils.streamAllContents(model)]
        .filter(isCommandHandler)
        .map((h) => h.name);
      expect(handlers).toEqual(
        expect.arrayContaining(["CreateItem", "UpdateItem", "DestroyItem", "CancelOrder"]),
      );
    });
  }

  it("warns (never silently skips) a repository-less aggregate with a write surface", async () => {
    const { errors, warnings } = await parseString(src({ repo: false }));
    expect(errors).toEqual([]);
    const w = warnings.filter((m) => m.includes("skip aggregate 'Item'"));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("repository Items for Item");
  });

  it("skips a repository-less aggregate with no write surface in both macros", async () => {
    const plain = src({ repo: true })
      .replace("aggregate Item with crudish { name: string }", "aggregate Item { name: string }")
      .replace("repository Items for Item { }", "");
    const { errors, warnings } = await parseString(plain);
    expect(errors).toEqual([]);
    expect(warnings.filter((m) => m.includes("skip aggregate"))).toEqual([]);
  });
});
