// The `test e2e` client is typed from the model, as the values the backend
// SENDS (#3837): the create `{ id }` envelope, records read member by member
// as their JSON (a `money` field is a string, an id a uuid string, an enum its
// value's name), an `or`-union result tagged, each the declared result of the
// handler or the workflow start behind the operation.

import { readFileSync } from "node:fs";
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isExpression, type Model } from "../../../src/language/generated/ast.js";
import { tyKey, typingSession } from "../../../src/language/typing/index.js";
import { parseString } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

async function typeOfText(src: string, text: string): Promise<string> {
  const model = (await parseString(withPlurals(src), { validate: false })).model as Model;
  const s = typingSession([model]);
  for (const n of AstUtils.streamAst(model)) {
    if (isExpression(n) && n.$cstNode?.text === text) {
      const t = s.typeAt(n);
      return t ? (t.kind === "unknown" ? `unknown:${t.cause}` : tyKey(t)) : "(unreached)";
    }
  }
  throw new Error(`no expression \`${text}\``);
}

const sys = (body: string) => `system S {
  subdomain D {
    context Sales has handlers {
      enum Status { Open, Closed }
      valueObject Address { city: string  zip: string }
      error Unsettled { code: string }
      aggregate Customer is optimisticallyConcurrent, has crud { name: string }
      aggregate WorkOrder is optimisticallyConcurrent, has crud { ref: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        total: money
        shipTo: Address?
        placedAt: datetime
        status: Status
        customer: Customer id
        operation retitle(t: string): string { code := t  return code }
        operation settle(): int or Unsettled { return 1 }
        operation close() { status := Closed }
      }
      projection Totals { orders: int  revenue: money  from Order as o  select orders = count, revenue = sum(o.total) }
      workflow Checkout {
        order: Order id
        create(o: Order id): Order or Unsettled { order := o  return Order.get(o) }
      }
      queryHandler ByCode(code: string): Order { let o = Order.get(code)  return o }
    }
  }
  api A has routes(of: D) { route GET "/by-code/{code}" -> Sales.ByCode }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: node contexts: [Sales] dataSources: [st] serves: A port: 3000 }
  test e2e "client" against d {
${body}
  }
}`;

describe("the e2e api client, typed as the wire values it receives", () => {
  it("a create answers its { id } envelope", async () => {
    const src = sys(`let c = A.createCustomer(name: "x")  let i = c.id`);
    expect(await typeOfText(src, `A.createCustomer(name: "x")`)).toBe("rec:CustomerCreated");
    expect(await typeOfText(src, "c.id")).toBe("p:string");
  });

  it("a read's fields are their JSON: money, datetime and ids are strings, an enum its own type", async () => {
    const src = sys(`let rd = A.getOrderById(id: "x")
      let a = rd.total  let b = rd.placedAt  let c = rd.customer  let d = rd.status  let e = rd.code`);
    for (const f of ["rd.total", "rd.placedAt", "rd.customer", "rd.code"])
      expect(await typeOfText(src, f), f).toBe("p:string");
    expect(await typeOfText(src, "rd.status")).toBe("enum:Status");
  });

  it("the implicit list is the paged envelope over wire rows", async () => {
    const src = sys(`let all = A.listOrders()  let n = all.total  let first = all.items`);
    expect(await typeOfText(src, "all.total")).toBe("p:int");
    expect(await typeOfText(src, "all.items")).toMatch(/^\[rec:Order/);
  });

  it("an operation's result: a value as JSON, a union tagged, none for 204", async () => {
    const src = sys(`let r = A.retitleOrder(id: "x", t: "y")
      let st = A.settleOrder(id: "x")  let v = st.value  let t = st.type  let k = st.code
      let cl = A.closeOrder(id: "x")`);
    expect(await typeOfText(src, `A.retitleOrder(id: "x", t: "y")`)).toBe("p:string");
    expect(await typeOfText(src, "st.value")).toBe("p:int");
    expect(await typeOfText(src, "st.type")).toBe("p:string");
    expect(await typeOfText(src, "st.code")).toBe("p:string");
    expect(await typeOfText(src, `A.closeOrder(id: "x")`)).toBe("never");
  });

  it("a projection read, a workflow start and a hand-written handler", async () => {
    const src = sys(`let t = A.getTotals()  let rev = t.revenue
      let run = A.startCheckout(o: "x")  let rt = run.type
      let byCode = A.byCode(code: "A")  let bc = byCode.total`);
    expect(await typeOfText(src, "t.revenue")).toBe("p:string");
    expect(await typeOfText(src, "run.type")).toBe("p:string");
    expect(await typeOfText(src, "byCode.total")).toBe("p:string");
  });
});

describe("the arguments of an e2e api call, typed as what the client sends", () => {
  it("a value object argument is its wire record, in a `let` and in a statement", async () => {
    const call = `A.createOrder(code: "A", total: "1.00", status: "Open", customer: "c", placedAt: "2026-01-01T00:00:00Z", shipTo: { city: "Oslo", zip: "0150" })`;
    for (const src of [sys(`let made = ${call}`), sys(call)]) {
      expect(await typeOfText(src, `{ city: "Oslo", zip: "0150" }`)).toBe("rec:Address");
    }
  });

  it("a bare enum value keeps its enum", async () => {
    const src = sys(`expect(A.getOrderById(id: "x").status).toBe(Open)`);
    expect(await typeOfText(src, "Open")).toBe("enum:Status");
  });

  it("a route a macro splices (an unlinked context reference) still resolves", async () => {
    // `getRoute` splices the `route … -> Shop.<Handler>` binding; a
    // macro-built reference is never linked.
    const src = readFileSync("test/fixtures/corpus/scaffold-get-find.ddd", "utf8").replace(
      "__PLATFORM__",
      platformSource("node"),
    );
    expect(await typeOfText(src, `A.getOrderByCode(code: "C2").code`)).toBe("p:string");
  });
});

describe("the e2e ui client, typed from the page objects it drives", () => {
  it("a create and a getById answer the record as its JSON", async () => {
    const src = sys(`let c = ui.customers.create({ name: "x" })  let i = c.id  let n = c.name
      let rd = ui.orders.getById(c)  let t = rd.total  let code = rd.code`);
    expect(await typeOfText(src, `ui.customers.create({ name: "x" })`)).toBe("rec:Customer");
    expect(await typeOfText(src, "c.id")).toBe("p:string");
    expect(await typeOfText(src, "c.name")).toBe("p:string");
    expect(await typeOfText(src, "rd.total")).toBe("p:string");
    expect(await typeOfText(src, "rd.code")).toBe("p:string");
  });

  it("a body is the create's / operation's / workflow form's record", async () => {
    const src = sys(`let o = ui.orders.create({ code: "A", shipTo: { city: "Oslo", zip: "0150" } })
      ui.orders.retitle(o, { t: "renamed" })
      ui.workflows.checkout({ o: "x" })`);
    expect(await typeOfText(src, `{ city: "Oslo", zip: "0150" }`)).toBe("rec:Address");
    expect(await typeOfText(src, `{ t: "renamed" }`)).toBe("rec:__Request__");
    expect(await typeOfText(src, `{ o: "x" }`)).toBe("rec:__Request__");
  });

  it("an operation and a workflow form answer nothing", async () => {
    const src = sys(`let o = ui.orders.create({ code: "A" })
      let r = ui.orders.retitle(o, { t: "y" })  let w = ui.workflows.checkout({ o: "x" })`);
    expect(await typeOfText(src, `ui.orders.retitle(o, { t: "y" })`)).toBe("never");
    expect(await typeOfText(src, `ui.workflows.checkout({ o: "x" })`)).toBe("never");
  });

  it("the api-only surface and an invented verb do not resolve", async () => {
    const src = sys(`let a = ui.totals.list()  let b = ui.checkout.run({ o: "x" })
      let c = ui.orders.nope()  let d = ui.workflows.nope({})`);
    for (const call of [
      "ui.totals.list()",
      `ui.checkout.run({ o: "x" })`,
      "ui.orders.nope()",
      "ui.workflows.nope({})",
    ])
      expect(await typeOfText(src, call), call).toBe("unknown:unresolved-member");
  });
});

describe("the rest of the e2e api client's surface", () => {
  const audited = (body: string) =>
    sys(body)
      .replace(
        "aggregate Customer is optimisticallyConcurrent, has crud {",
        "aggregate Customer is changeAudited, optimisticallyConcurrent, has crud {",
      )
      .replace(
        "aggregate Order is optimisticallyConcurrent, has crud {",
        "aggregate Order is optimisticallyConcurrent, has crud {\n        tally: int provenanced = 0",
      );

  it("a workflow run with no declared result answers nothing", async () => {
    const src = sys(`let r = A.startCheckout(o: "x")`).replace(
      "create(o: Order id): Order or Unsettled { order := o  return Order.get(o) }",
      "create(o: Order id) { order := o }",
    );
    expect(await typeOfText(src, `A.startCheckout(o: "x")`)).toBe("never");
  });

  it("history answers audit entries; a change names its field", async () => {
    const src = audited(`let h = A.getCustomerHistory(id: "x")  let a = h.first().at
      let n = h.first().changes.where(c => c.field == "name").count()`);
    expect(await typeOfText(src, `A.getCustomerHistory(id: "x")`)).toBe("[rec:AuditEntry]");
    expect(await typeOfText(src, "h.first().at")).toBe("p:string");
    expect(await typeOfText(src, `c.field == "name"`)).toBe("p:bool");
  });

  it("history a handler answers is a page of audit entries", async () => {
    const src = audited(
      `let h = A.getCustomerHistory(id: "x")  let a = h.items.first().at  let n = h.total`,
    ).replace(
      "aggregate Customer is optimisticallyConcurrent, has crud, audited {",
      "aggregate Customer is changeAudited, has crud {",
    );
    expect(await typeOfText(src, "h.items.first().at")).toBe("p:string");
    expect(await typeOfText(src, "h.total")).toBe("p:int");
  });

  it("a provenanced field reads as its carrier, its lineage as the lineage record", async () => {
    const src = audited(`let o = A.getOrderById(id: "x")  let v = o.tally.value
      let cv = o.tally.lineage.computedValue  let p = o.tally.lineage.inputs.first().path`);
    expect(await typeOfText(src, "o.tally.value")).toBe("p:int");
    expect(await typeOfText(src, "o.tally.lineage.computedValue")).toBe("p:int");
    expect(await typeOfText(src, "o.tally.lineage.inputs.first().path")).toBe("p:string");
  });

  it("a per-row projection lists its rows; a whole-table aggregation is one row", async () => {
    const src = sys(
      `let rows = A.listCodes()  let n = rows.count()  let t = A.getTotals().orders`,
    ).replace(
      "projection Totals",
      "projection Codes { code: string  from Order as o  select code = o.code }\n      projection Totals",
    );
    expect(await typeOfText(src, "A.listCodes()")).toBe("[rec:Codes]");
    expect(await typeOfText(src, "rows.count()")).toBe("p:int");
    expect(await typeOfText(src, "A.getTotals().orders")).toBe("p:int");
  });
});

describe("e2e arguments through a named create and a hand-written handler", () => {
  it("an event-sourced aggregate's named create answers its { id } envelope", async () => {
    const src = sys(`let a = A.openLedger(owner: "alice")`).replace(
      "context Sales has handlers {",
      `context Sales has handlers {
      event Opened { ledger: Ledger id  owner: string }
      aggregate Ledger persistedAs: eventLog {
        owner: string
        create open(owner: string) { emit Opened { ledger: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
     `,
    );
    expect(await typeOfText(src, `A.openLedger(owner: "alice")`)).toBe("rec:LedgerCreated");
  });

  it("a hand-written handler's arguments are its params, each as its JSON", async () => {
    const src = sys(`let s = A.reprice(at: { city: "Oslo", zip: "1" })`)
      .replace(
        "queryHandler ByCode",
        "queryHandler Reprice(at: Address): string { return at.city }\n      queryHandler ByCode",
      )
      .replace(
        `route GET "/by-code/{code}" -> Sales.ByCode`,
        `route GET "/by-code/{code}" -> Sales.ByCode  route POST "/reprice" -> Sales.Reprice`,
      );
    expect(await typeOfText(src, `{ city: "Oslo", zip: "1" }`)).toBe("rec:Address");
  });
});
