// Explicit application- + transport-layer surface (unfoldable-api-derivation.md
// Layers 3-4): `commandHandler` / `queryHandler` as context members and
// `route <METHOD> <PATH> -> <Context>.<Handler>` as an api-body member.
// Grammar surface only — no backend reads these yet.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import {
  type CommandHandler,
  isApi,
  isCommandHandler,
  isQueryHandler,
  type QueryHandler,
} from "../../../src/language/generated/ast.js";
import { parseErrorsOf, parseString } from "../../_helpers/parse.js";

const SRC = `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order is optimisticallyConcurrent {
          code: string
          status: string
          operation abandon() { status := "cancelled" }
        }

        command CancelOrder { id: Order id }
        commandHandler CancelOrder(cmd: CancelOrder) {
          let o = Order.get(cmd.id)
          o.abandon()
        }
        query GetOrder { id: Order id }
        queryHandler GetOrder(q: GetOrder): Order {
          let o = Order.get(q.id)
          return o
        }
      }
    }
    api SalesApi has routes(of: Sales) {
      route POST   "/orders/{id}/cancellations" send Ordering.CancelOrder
      route GET    "/orders/{id}"               send Ordering.GetOrder
    }
    storage pg { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [orderingState], serves: SalesApi, port: 4000 }
  }
`;

describe("explicit api handlers + routes — grammar surface", () => {
  it("parses commandHandler + queryHandler + route with no errors", async () => {
    const { errors } = await parseString(SRC);
    expect(errors).toEqual([]);
  });

  it("produces CommandHandler / QueryHandler context-member AST nodes", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const nodes = [...AstUtils.streamAllContents(model)];
    expect(nodes.some(isCommandHandler)).toBe(true);
    expect(nodes.some(isQueryHandler)).toBe(true);
  });

  it("commandHandler may omit a return type; queryHandler requires one", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const nodes = [...AstUtils.streamAllContents(model)];
    const cmd = nodes.find(isCommandHandler) as CommandHandler;
    const qry = nodes.find(isQueryHandler) as QueryHandler;
    expect(cmd.returnType).toBeUndefined();
    expect(qry.returnType).toBeDefined();
  });

  it("attaches routes to the Api with the record they send", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const api = [...AstUtils.streamAllContents(model)].find(isApi)!;
    // The authored routes come first; the scaffold appends its own after them.
    expect(
      api.routes
        .slice(0, 2)
        .map((r) => `${r.method} ${r.path} send ${r.sends.context.$refText}.${r.sends.record}`),
    ).toEqual([
      "POST /orders/{id}/cancellations send Ordering.CancelOrder",
      "GET /orders/{id} send Ordering.GetOrder",
    ]);
  });
});

// An `extern` handler is BODYLESS (`;`): the signature declares the contract and
// a scaffold-once user file owns the implementation (extern-handler Phase 1).
const EXTERN_SRC = `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order is optimisticallyConcurrent { code: string }

        command PlaceOrder { code: string }
        commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern;
        query GetQuote { orderId: Order id }
        queryHandler   GetQuote(q: GetQuote): string extern;
      }
    }
    api SalesApi has routes(of: Sales) {
      route POST "/orders"                  send Ordering.PlaceOrder
      route GET  "/orders/{orderId}/quote"  send Ordering.GetQuote
    }
    storage pg { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [orderingState], serves: SalesApi, port: 4000 }
  }
`;

describe("extern commandHandler / queryHandler — bodyless grammar surface", () => {
  it("parses the bodyless `… extern;` forms with no errors", async () => {
    const { errors } = await parseString(EXTERN_SRC);
    expect(errors).toEqual([]);
  });

  it("marks both handlers extern, with an empty body and the return type kept", async () => {
    const { model } = await parseString(EXTERN_SRC, { validate: false });
    const nodes = [...AstUtils.streamAllContents(model)];
    const cmd = nodes.find(isCommandHandler) as CommandHandler;
    const qry = nodes.find(isQueryHandler) as QueryHandler;
    expect(cmd.extern).toBe(true);
    expect(cmd.body).toEqual([]);
    expect(cmd.returnType).toBeDefined();
    expect(qry.extern).toBe(true);
    expect(qry.body).toEqual([]);
    expect(qry.returnType).toBeDefined();
  });
});

// The modifier `extern` has one place at every callable: after
// the whole signature (parameters, then return type), before the gates and the
// body.  The handler prefix and the before-the-return-type spellings do not
// parse.
describe("`extern` after the whole signature is the only spelling", () => {
  // EXTERN_SRC with its two handlers replaced by the one under test, so the
  // rest of the source parses under any spelling.
  const withHandler = (decl: string) =>
    EXTERN_SRC.replace(/\n\s*queryHandler\s+GetQuote[^\n]*/, "").replace(
      /commandHandler PlaceOrder[^\n]*/,
      decl,
    );

  it("parses on a handler and an operation, with or without a return type", () => {
    const src = EXTERN_SRC.replace(
      /aggregate Order is optimisticallyConcurrent \{ code: string \}/,
      `aggregate Order is optimisticallyConcurrent {
          code: string
          operation ship() extern { precondition code != "" }
          operation quote(n: int): int extern requires true { precondition n > 0 }
        }`,
    );
    expect(src).toContain("operation quote");
    expect(parseErrorsOf(src)).toEqual([]);
  });

  it("parses the handler under test in its one spelling (the refusals below are not vacuous)", () => {
    expect(
      parseErrorsOf(
        withHandler(
          "command PlaceOrder { code: string }  commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern;",
        ),
      ),
    ).toEqual([]);
    expect(
      parseErrorsOf(
        withHandler(
          "command PlaceOrder { code: string }  commandHandler PlaceOrder(cmd: PlaceOrder): Order id;",
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "the handler prefix",
      "extern command PlaceOrder { code: string }  commandHandler PlaceOrder(cmd: PlaceOrder): Order id;",
    ],
    [
      "before a handler's return type",
      "command PlaceOrder { code: string }  commandHandler PlaceOrder(cmd: PlaceOrder) extern: Order id;",
    ],
  ])("does not parse %s", (_label, decl) => {
    const src = withHandler(decl);
    expect(src).toContain(decl);
    expect(parseErrorsOf(src).length).toBeGreaterThan(0);
  });

  it("does not parse an operation's `extern` before its return type", () => {
    const src = withHandler("").replace(
      /aggregate Order is optimisticallyConcurrent \{ code: string \}/,
      "aggregate Order is optimisticallyConcurrent {\n code: string\n operation quote(n: int) extern: int { precondition n > 0 }\n }",
    );
    expect(src).toContain("operation quote");
    expect(parseErrorsOf(src).length).toBeGreaterThan(0);
  });
});
