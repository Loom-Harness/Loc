// Lowering + IR-validation for the explicit application/transport layers
// (unfoldable-api-derivation.md Layers 3-4):
//   - `commandHandler` / `queryHandler` lower to CommandHandlerIR /
//     QueryHandlerIR on BoundedContextIR.
//   - `route <METHOD> <PATH> -> <Ctx>.<Handler>` lowers to RouteIR on ApiIR.
//   - three layering gates: loom.query-handler-saves,
//     loom.command-handler-multi-aggregate, loom.route-handler-unresolved.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

/** A two-aggregate system.  `handlers` is spliced into context `Ordering`;
 *  `routes` into the api body.  Both aggregates carry a mutating op + a repo. */
const SYS = (handlers: string, routes: string) => `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order {
          code: string
          status: string
          level: int
          operation cancel() { status := "cancelled" }
          operation mark(n: int) { level := n }
        }
        aggregate Customer {
          status: string
          level: int
          operation deactivate() { status := "inactive" }
          operation bump(): int { level := level + 1  return level }
          create(status: string, level: int) { }
          destroy { }
        }
        ${handlers}
      }
    }
    api SalesApi has routes(of: Sales) {
      ${routes}
    }
    storage pg { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [orderingState], serves: SalesApi, port: 4000 }
  }

language Domain { term Order { plural: Orders } term Customer { plural: Customers } }
`;

async function codesFor(handlers: string, routes: string): Promise<string[]> {
  const { model } = await parseString(SYS(handlers, routes), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

const OK_CMD = `
  commandHandler CancelOrder(orderId: Order id) {
    let o = Order.get(orderId)
    o.cancel()
  }`;
const OK_QRY = `
  queryHandler GetOrder(orderId: Order id): Order {
    let o = Order.get(orderId)
  }`;
const OK_ROUTES = `
  route POST "/orders/{orderId}/cancellations" -> Ordering.CancelOrder
  route GET  "/orders/{orderId}"          -> Ordering.GetOrder`;

describe("explicit api handlers — lowering", () => {
  it("lowers commandHandler + queryHandler onto the BoundedContextIR", async () => {
    const { model } = await parseString(SYS(`${OK_CMD}\n${OK_QRY}`, OK_ROUTES), {
      validate: false,
    });
    const ctx = allContexts(lowerModel(model)).find((c) => c.name === "Ordering")!;
    // The api's `from Sales` desugar adds its scaffolded handlers beside the
    // authored ones; this test is about the authored ones.
    const authored = <T extends { origin?: unknown }>(hs: T[] | undefined) =>
      (hs ?? []).filter((h) => h.origin === undefined);
    expect(authored(ctx.commandHandlers).map((h) => (h as { name: string }).name)).toEqual([
      "CancelOrder",
    ]);
    expect(authored(ctx.queryHandlers).map((h) => (h as { name: string }).name)).toEqual([
      "GetOrder",
    ]);
    // commandHandler binds its param and derives its exit-save (the touched Order).
    const cmd = ctx.commandHandlers!.find((h) => h.name === "CancelOrder")!;
    expect(cmd.params.map((p) => p.name)).toEqual(["orderId"]);
    expect(cmd.returnType).toBeUndefined();
    expect(cmd.savesAtExit.map((s) => s.aggName)).toEqual(["Order"]);
    // queryHandler carries its required return type and saves nothing.
    const qry = ctx.queryHandlers!.find((h) => h.name === "GetOrder")!;
    expect(qry.returnType).toBeDefined();
    expect(qry.savesAtExit).toEqual([]);
  });

  it("lowers an extern handler bodyless: extern flag set, statements/saves empty, returnType kept", async () => {
    const cmd = `commandHandler PlaceOrder(code: string): Order id extern;`;
    const qry = `queryHandler GetQuote(orderId: Order id): string extern;`;
    const { model } = await parseString(SYS(`${cmd}\n${qry}`, ""), { validate: false });
    const ctx = allContexts(lowerModel(model)).find((c) => c.name === "Ordering")!;
    const ch = ctx.commandHandlers!.find((h) => h.name === "PlaceOrder")!;
    const qh = ctx.queryHandlers!.find((h) => h.name === "GetQuote")!;
    expect(ch.extern).toBe(true);
    expect(ch.statements).toEqual([]);
    expect(ch.savesAtExit).toEqual([]);
    expect(ch.returnValue).toBeUndefined();
    expect(ch.returnType).toBeDefined(); // `Order id` return kept as the impl contract
    expect(ch.params.map((p) => p.name)).toEqual(["code"]);
    expect(qh.extern).toBe(true);
    expect(qh.statements).toEqual([]);
    expect(qh.returnType).toBeDefined();
  });

  it("extern handlers skip the body-analysis gates (no query-saves / multi-aggregate)", async () => {
    // A bodyless extern handler has nothing to analyse — neither the query
    // read-only gate nor the single-aggregate gate may fire on it.
    const found = await codesFor(
      `
        queryHandler GetQuote(orderId: Order id): string extern;
        commandHandler PlaceOrder(code: string): Order id extern;
      `,
      "",
    );
    expect(found).not.toContain("loom.query-handler-saves");
    expect(found).not.toContain("loom.command-handler-multi-aggregate");
  });

  it("reports a loop over plain values as such, not as a second aggregate", async () => {
    const found = await codesFor(
      `commandHandler Pile(orderId: Order id, amounts: int[]) {
         let o = Order.get(orderId)
         for a in amounts { o.cancel() }
       }`,
      "",
    );
    expect(found).toContain("loom.workflow-foreach-source");
    expect(found).not.toContain("loom.command-handler-multi-aggregate");
  });

  it("a loop over no row list is that mistake, not a second aggregate", async () => {
    const found = await codesFor(
      `commandHandler Check(orderId: Order id, notes: string[]) {
         let o = Order.get(orderId)
         for n in notes { precondition n != "" }
         o.cancel()
       }`,
      "",
    );
    expect(found).toContain("loom.workflow-foreach-source");
    expect(found).not.toContain("loom.command-handler-multi-aggregate");
  });

  it("lowers a handler `return <expr>` to returnValue, not the __bad__ sentinel", async () => {
    // Regression: handler bodies lower through lowerWorkflowStatement, which has
    // no `return` arm (workflow handles never return a value) — so a `return`
    // used to fall through to the `{ kind: "expr-let", name: "__bad__" }`
    // sentinel and the return value was silently dropped.  It must now surface
    // as a resolved `returnValue` ExprIR, with no sentinel in the body.
    const cmd = `
      commandHandler CancelOrder(orderId: Order id): Order id {
        let o = Order.get(orderId)
        o.cancel()
        return o.id
      }`;
    const qry = `
      queryHandler GetStatus(orderId: Order id): string {
        let o = Order.get(orderId)
        return o.status
      }`;
    const { model } = await parseString(SYS(`${cmd}\n${qry}`, ""), { validate: false });
    const ctx = allContexts(lowerModel(model)).find((c) => c.name === "Ordering")!;
    const ch = ctx.commandHandlers![0]!;
    const qh = ctx.queryHandlers![0]!;
    // The return is NOT a body statement; the value is captured on returnValue.
    expect(ch.statements.map((s) => s.kind)).toEqual(["repo-let", "op-call"]);
    expect(ch.returnValue).toMatchObject({ kind: "member", member: "id" });
    expect(qh.statements.map((s) => s.kind)).toEqual(["repo-let"]);
    expect(qh.returnValue).toMatchObject({ kind: "member", member: "status" });
    // No __bad__ sentinel anywhere in either body.
    expect(JSON.stringify([ch, qh])).not.toContain("__bad__");
  });

  it("lowers `<Repo>.delete(o)` to a repo-delete stmt that does not re-save the removed entity", async () => {
    // A destroy commandHandler loads by id then hard-deletes.  `Orders.remove(o)`
    // must lower to a `repo-delete` WorkflowStmtIR (not an op-call on `o`, which
    // would stamp aggName:"Unknown" and re-save the just-removed row at exit).
    const cmd = `
      commandHandler DestroyOrder(orderId: Order id) {
        let o = Order.get(orderId)
        Order.remove(o)
      }`;
    const { model } = await parseString(
      SYS(cmd, `route DELETE "/orders/{id}" -> Ordering.DestroyOrder`),
      {
        validate: false,
      },
    );
    const ctx = allContexts(lowerModel(model)).find((c) => c.name === "Ordering")!;
    const ch = ctx.commandHandlers!.find((h) => h.name === "DestroyOrder")!;
    expect(ch.statements.map((s) => s.kind)).toEqual(["repo-let", "repo-delete"]);
    const del = ch.statements.find((s) => s.kind === "repo-delete")!;
    expect(del).toMatchObject({ kind: "repo-delete", repoName: "Orders", aggName: "Order" });
    // The removed entity is NOT persisted again on the way out.
    expect(ch.savesAtExit).toEqual([]);
  });

  it("lowers routes onto ApiIR.routes", async () => {
    const { model } = await parseString(SYS(`${OK_CMD}\n${OK_QRY}`, OK_ROUTES), {
      validate: false,
    });
    const api = lowerModel(model).systems[0]!.apis.find((a) => a.name === "SalesApi")!;
    // The authored routes lead; the desugar's scaffolded routes follow.
    expect(api.routes.slice(0, 2)).toEqual([
      {
        method: "POST",
        path: "/orders/{orderId}/cancellations",
        binding: { kind: "handler", context: "Ordering", handler: "CancelOrder" },
      },
      {
        method: "GET",
        path: "/orders/{orderId}",
        binding: { kind: "handler", context: "Ordering", handler: "GetOrder" },
      },
    ]);
  });
});

describe("explicit api handlers — layering gates", () => {
  it("accepts a read-only queryHandler + single-aggregate commandHandler + resolved routes", async () => {
    expect(await codesFor(`${OK_CMD}\n${OK_QRY}`, OK_ROUTES)).toEqual([]);
  });

  it("loom.query-handler-saves — a queryHandler that mutates", async () => {
    const bad = `
      queryHandler BadQuery(orderId: Order id): Order {
        let o = Order.get(orderId)
        o.cancel()
      }`;
    const codes = await codesFor(bad, `route GET "/orders/{id}" -> Ordering.BadQuery`);
    expect(codes).toContain("loom.query-handler-saves");
  });

  it("loom.query-handler-saves — a queryHandler that hard-deletes via `<Repo>.delete`", async () => {
    // A repo-delete mutates, so it is forbidden in a read-only queryHandler
    // (permitted in a commandHandler, which has no no-mutation gate).
    const bad = `
      queryHandler BadDelete(orderId: Order id): Order {
        let o = Order.get(orderId)
        Order.remove(o)
      }`;
    const codes = await codesFor(bad, `route DELETE "/orders/{id}" -> Ordering.BadDelete`);
    expect(codes).toContain("loom.query-handler-saves");
    // The same body in a commandHandler is accepted (delete is a legal command mutation).
    const ok = `
      commandHandler OkDelete(orderId: Order id) {
        let o = Order.get(orderId)
        Order.remove(o)
      }`;
    expect(await codesFor(ok, `route DELETE "/orders/{id}" -> Ordering.OkDelete`)).not.toContain(
      "loom.query-handler-saves",
    );
  });

  it("a handler parameter named `id` shadows the implicit entity id", async () => {
    // A route `{id}` binds to the handler parameter of the same name, so a body
    // `Orders.get(id)` must read that parameter, never the implicit receiver id
    // (which a handler has no receiver for).
    const handlers = `
      commandHandler CancelIt(id: Order id) {
        let o = Order.get(id)
        o.cancel()
      }
      queryHandler LookIt(id: Order id): Order {
        let o = Order.get(id)
        return o
      }`;
    const routes = `route POST "/orders/{id}/cancel" -> Ordering.CancelIt
      route GET "/orders/{id}" -> Ordering.LookIt`;
    expect(await codesFor(handlers, routes)).toEqual([]);
    const { model } = await parseString(SYS(handlers, routes), { validate: false });
    const ordering = allContexts(lowerModel(model)).find((c) => c.name === "Ordering")!;
    const authored = [...ordering.commandHandlers, ...ordering.queryHandlers].filter(
      (h) => h.origin === undefined,
    );
    expect(authored.map((h) => h.name).sort()).toEqual(["CancelIt", "LookIt"]);
    for (const h of authored) {
      const body = JSON.stringify(h.statements);
      expect(body, h.name).not.toContain('{"kind":"id"}');
      expect(body, h.name).toMatch(/"name":"id","refKind":"param"|"refKind":"param","name":"id"/);
    }
  });

  it("loom.command-handler-multi-aggregate — a commandHandler touching two aggregates", async () => {
    const bad = `
      commandHandler TransferThing(oid: Order id, cid: Customer id) {
        let o = Order.get(oid)
        let c = Customer.get(cid)
        o.cancel()
        c.deactivate()
      }`;
    const codes = await codesFor(bad, `route POST "/transfer" -> Ordering.TransferThing`);
    expect(codes).toContain("loom.command-handler-multi-aggregate");
  });

  // A handler reads any aggregate of its context and changes one: what counts is a
  // write of the second, by whatever path it is reached.
  const LOADS = "let o = Order.get(oid)  let c = Customer.get(cid)";
  const SECOND_WRITES: Record<string, string> = {
    "an operation": `${LOADS}  o.cancel()  c.deactivate()`,
    "an operation in a branch": `${LOADS}  o.cancel()  if o.code == "" { c.deactivate() }`,
    "an operation in an `if let`": `let o = Order.get(oid)  o.cancel()  if let c = Customer.find(cid) { c.deactivate() }`,
    "an operation in a loop": `let o = Order.get(oid)  o.cancel()  let cs = Customer.all(Active)  for c in cs { c.deactivate() }`,
    "a create": `let o = Order.get(oid)  o.cancel()  let c = Customer.create(status: "new", level: 0)`,
    "a delete": `${LOADS}  o.cancel()  Customer.remove(c)`,
    "an operation in an argument": `${LOADS}  o.mark(c.bump())`,
    "an operation in a condition": `${LOADS}  o.cancel()  precondition c.bump() == 1`,
    "an operation in a lambda": `${LOADS}  o.cancel()  let n = [1].map(i => c.bump())`,
    "an operation on a row with no name": `let o = Order.get(oid)  o.cancel()  let cs = Customer.all(Active)  let n = cs.first.bump()`,
    "an operation in the answer": `${LOADS}  o.cancel()  return c.bump()`,
  };
  for (const [what, body] of Object.entries(SECOND_WRITES)) {
    it(`loom.command-handler-multi-aggregate — a second aggregate changed by ${what}`, async () => {
      const ret = body.includes("return ") ? ": int" : "";
      const codes = await codesFor(
        `criterion Active of Customer = status == "active"
         commandHandler Both(oid: Order id, cid: Customer id)${ret} { ${body} }`,
        "",
      );
      expect(codes).toContain("loom.command-handler-multi-aggregate");
    });
  }

  it("a commandHandler reads other aggregates of its context, by every read form", async () => {
    const codes = await codesFor(
      `criterion Active of Customer = status == "active"
       commandHandler Copy(oid: Order id, cid: Customer id) {
         let o = Order.get(oid)
         let c = Customer.get(cid)
         let cs = Customer.all(Active)
         if let d = Customer.find(cid) { o.mark(d.level) }
         for x in cs { o.mark(x.level) }
         o.mark(c.level + cs.count)
       }`,
      "",
    );
    expect(codes).toEqual([]);
  });

  it("the read policy of a second aggregate gates the handler that reads it", async () => {
    const { model } = await parseString(
      SYS(
        `policy { read Customer requires currentUser.id == "x" }
         commandHandler Copy(oid: Order id, cid: Customer id) {
           let o = Order.get(oid)
           let c = Customer.get(cid)
           o.mark(c.level)
         }`,
        "",
      ).replace("system Shop {", "system Shop {\n    user { id: string }"),
      { validate: false },
    );
    const ctx = allContexts(enrichLoomModel(lowerModel(model))).find((c) => c.name === "Ordering")!;
    const [gate] = ctx.commandHandlers.find((h) => h.name === "Copy")!.statements;
    expect(gate).toMatchObject({ kind: "requires", source: expect.stringContaining("Customer") });
  });

  it("loom.route-handler-unresolved — a route to a non-existent handler", async () => {
    const codes = await codesFor(OK_CMD, `route GET "/nope" -> Ordering.NoSuchHandler`);
    expect(codes).toContain("loom.route-handler-unresolved");
  });

  it("loom.read-context-repo-write — a GET route bound to a mutating commandHandler", async () => {
    // A read-method route (GET/HEAD) may reach the repository's read-only face
    // only.  Binding it to a writing commandHandler is the transport twin of the
    // `reading`-tier read-only setting — a read must not save.
    const codes = await codesFor(OK_CMD, `route GET "/orders/{id}/cancel" -> Ordering.CancelOrder`);
    expect(codes).toContain("loom.read-context-repo-write");
    // The same handler reached by a WRITE method (POST) is fine — a write route
    // may reach the write face.
    expect(
      await codesFor(OK_CMD, `route POST "/orders/{id}/cancellations" -> Ordering.CancelOrder`),
    ).not.toContain("loom.read-context-repo-write");
    // A GET route to a read-only queryHandler is fine (the legal read binding).
    expect(await codesFor(OK_QRY, `route GET "/orders/{id}" -> Ordering.GetOrder`)).not.toContain(
      "loom.read-context-repo-write",
    );
  });
});

describe("handler lowering — the trailing single-row guard", () => {
  it("lowers `if let x = … { return x } else { notFound }` to a guard + returnValue", async () => {
    const guard = `
      criterion ByCode(code: string) of Order = this.code == code
      queryHandler GetOrderByCode(code: string): Order {
        if let x = Order.find(ByCode(code)) {
          return x
        } else {
          notFound
        }
      }`;
    const { model } = await parseString(
      SYS(guard, `route GET "/orders/by_code" -> Ordering.GetOrderByCode`),
      { validate: false },
    );
    const ctx = allContexts(lowerModel(model)).find((c) => c.name === "Ordering")!;
    const h = ctx.queryHandlers!.find((q) => q.name === "GetOrderByCode")!;
    // The return leaves the branch: an empty then-branch over an else that
    // answers the 404, after which the handler answers the bound row.
    expect(h.statements).toHaveLength(1);
    const st = h.statements[0]!;
    expect(st.kind).toBe("if-let");
    if (st.kind !== "if-let") return;
    expect(st.thenBody).toEqual([]);
    expect(st.elseBody?.map((s) => s.kind)).toEqual(["not-found"]);
    expect(h.returnValue).toMatchObject({ kind: "ref", name: "x" });
  });
});
