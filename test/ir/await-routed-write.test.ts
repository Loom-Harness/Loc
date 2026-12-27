// `match await` on every write an api routes: which calls are accepted, and
// that the success arm is what the route answers (`awaitedAnswer`).  What the
// page then does runs in a browser (`test/behavioral/action-ui.ddd`).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const model = (action: string, web = "platform: web, design: shadcn", store = "") => `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      error Full { left: int }
      response Receipt { number: int }
      aggregate Order has crud {
        code: string
        operation place() { code := "x" }
        operation count(by: int): int { return by }
      }
      workflow Book {
        create(seats: int): Receipt or Full {
          if seats > 2 { fail Full { left: 2 } }
          return Receipt { number: 7 }
        }
      }
      workflow Ping { create(order: Order id) { } }
      command Add { code: string }
      commandHandler Add(cmd: Add): Order id {
        let o = Order.create(code: cmd.code)
        return o.id
      }
      command Find { code: string }
      commandHandler Find(cmd: Find): Order id? { return null }
      command Token { code: string, key: string }
      commandHandler Tokens(cmd: Token): int { return 1 }
    }
  }
  api SalesApi has routes(of: Sales) {
    route POST "/add" send Ordering.Add
    route POST "/find" send Ordering.Find
    route POST "/token" send Ordering.Token { key: header "X-Key" }
  }
  storage primarySql { type: postgres }
  resource orderingState { for: Ordering, kind: state, use: primarySql }
  ui Web {
    ${store}
    page Detail(id: Order id) {
      route: "/orders/:id"
      state { said: string = "" }
      action go() { ${action} }
      body: Stack { Button { "Go", onClick: go }, Text { said } }
    }
  }
  deployable api { platform: node, contexts: [Ordering], dataSources: [orderingState], serves: SalesApi, port: 3000 }
  deployable web { ${web}, targets: api, ui: Web { SalesApi: api }, port: 3001 }
}
language Domain { term Order { plural: Orders } term Book { plural: Books } term Ping { plural: Pings } }`;

async function findings(
  action: string,
  web?: string,
  store?: string,
): Promise<{ code: string; message: string }[]> {
  const { model: ast, errors } = await parseString(model(action, web, store));
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(ast)))
    .filter((d) => d.severity === "error" || d.code?.startsWith("loom.match"))
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

describe("the success arm is what the route answers", () => {
  it.each([
    [
      "a create answers the id",
      'match await SalesApi.createOrder(code: "a") { Order id o => { said := string(o) } }',
    ],
    [
      "a delete answers nothing",
      'match await SalesApi.destroyOrder(id: id) { Ok => { said := "x" } }',
    ],
    [
      "an operation answers its value",
      "match await SalesApi.countOrder(id: id, by: 2) { int n => { said := string(n) } }",
    ],
    [
      "a handler answers an id",
      'match await SalesApi.add(code: "a") { Order id o => { said := string(o) } }',
    ],
    [
      "a handler answers no value: `else`",
      'match await SalesApi.find(code: "a") { Order id o => { said := string(o) } else => { said := "none" } }',
    ],
    [
      "a start answers a union",
      "match await SalesApi.startBook(seats: 2) { Receipt r => { said := string(r.number) } Full f => { said := string(f.left) } }",
    ],
    [
      "a start answers nothing",
      'match await SalesApi.startPing(order: id) { Ok => { said := "x" } }',
    ],
  ])("%s", async (_name, action) => {
    expect(await findings(action)).toEqual([]);
  });

  it.each([
    [
      "the whole record of a create",
      'match await SalesApi.createOrder(code: "a") { Order o => { said := o.code } }',
      "the route answers 'Order id'",
    ],
    [
      "`Ok` on a create",
      'match await SalesApi.createOrder(code: "a") { Ok => { said := "x" } }',
      "names 'Ok', but the route answers 'Order id'",
    ],
    [
      "`Ok` on a plain value",
      'match await SalesApi.countOrder(id: id, by: 2) { Ok => { said := "x" } }',
      "the route answers 'int'",
    ],
    [
      "a type on a start that answers nothing",
      'match await SalesApi.startPing(order: id) { Order id o => { said := "x" } }',
      "returns nothing",
    ],
    [
      "a type outside a start's union",
      'match await SalesApi.startBook(seats: 2) { int n => { said := "x" } else => { said := "y" } }',
      "{Receipt | Full}",
    ],
  ])("refuses %s", async (_name, action, says) => {
    const found = await findings(action);
    expect(found.map((d) => d.code)).toEqual(["loom.match-unknown-variant"]);
    expect(found[0]!.message).toContain(says);
  });

  it("warns when an absent value has no arm and no `else`", async () => {
    const found = await findings(
      'match await SalesApi.find(code: "a") { Order id o => { said := string(o) } }',
    );
    expect(found.map((d) => d.code)).toEqual(["loom.match-non-exhaustive"]);
  });
});

describe("the call", () => {
  it.each([
    [
      "a handler's missing argument",
      'match await SalesApi.add() { Order id o => { said := "x" } }',
      "loom.api-call-argument",
      "without 'code'",
    ],
    [
      "a start's argument of another kind",
      'match await SalesApi.startBook(seats: "two") { else => { said := "x" } }',
      "loom.api-call-argument",
      "takes 'int' as 'seats'",
    ],
    [
      "a field the route reads from a header",
      'match await SalesApi.tokens(code: "a", key: "k") { int n => { said := "x" } }',
      "loom.api-call-argument",
      "reads 'key' from a header",
    ],
    [
      "a read",
      "match await SalesApi.getOrderById(id: id) { Order o => { said := o.code } }",
      "loom.async-effect-subject-unsupported",
      "sends nothing",
    ],
    [
      "a handler called as a statement",
      'SalesApi.add(code: "a")',
      "loom.api-call-unmatched",
      "outside a `match await`",
    ],
  ])("refuses %s", async (_name, action, code, says) => {
    const found = (await findings(action)).filter((d) => d.code === code);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(says);
  });

  it.each([
    "platform: web, design: mantine",
    "platform: feliz, design: light",
  ])("is refused on a frozen ui (%s)", async (web) => {
    const found = await findings(
      'match await SalesApi.add(code: "a") { Order id o => { said := "x" } }',
      web,
    );
    expect(found.map((d) => d.code)).toContain("loom.target-frozen-unsupported");
    expect(found.map((d) => d.code)).not.toContain("loom.async-effect-subject-unsupported");
  });
});

describe("in a store action", () => {
  const inStore = (action: string, web?: string) =>
    findings(
      "Cart.run(id)",
      web,
      `store Cart { state { said: string = "" } action run(id: Order id) { ${action} } }`,
    );

  it("is accepted, with the same success arm", async () => {
    expect(
      await inStore('match await SalesApi.placeOrder(id: id) { Ok => { said := "x" } }'),
    ).toEqual([]);
  });

  it.each([
    [
      "a wrong arm",
      'match await SalesApi.add(code: "a") { Ok => { said := "x" } }',
      "loom.match-unknown-variant",
    ],
    [
      "a missing argument",
      'match await SalesApi.placeOrder() { Ok => { said := "x" } }',
      "loom.api-call-argument",
    ],
    ["an unsent write", "SalesApi.placeOrder(id: id)", "loom.api-call-unmatched"],
    [
      "a read",
      'match await SalesApi.getOrderById(id: id) { Order o => { said := "x" } }',
      "loom.async-effect-subject-unsupported",
    ],
    [
      "a call that names the aggregate",
      'match await SalesApi.Order.place() { Ok => { said := "x" } }',
      "loom.ui-call-api-shaped",
    ],
  ])("refuses %s", async (_name, action, code) => {
    expect((await inStore(action)).map((d) => d.code)).toContain(code);
  });

  it.each([
    ["platform: web, design: mantine", "loom.target-frozen-unsupported"],
    ["platform: feliz, design: light", "loom.ui-body-feature-unsupported"],
  ])("is refused on a frozen ui (%s)", async (web, code) => {
    const found = await inStore(
      'match await SalesApi.placeOrder(id: id) { Ok => { said := "x" } }',
      web,
    );
    expect(found.map((d) => d.code)).toContain(code);
  });
});
