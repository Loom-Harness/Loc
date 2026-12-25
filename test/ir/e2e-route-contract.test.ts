// The e2e suite must only call routes the SAME compilation emits.
//
// A `test e2e` calls an operation of an api by name, and the operations are the
// routes the apis of the tested deployable write (`e2eOperations`,
// `src/ir/plan/e2e-calls.ts`).  A model whose aggregate declares no `create`
// routes none, so a test that creates one is refused instead of shipped as a
// POST that answers 405.
//
// NON-VACUITY is load-bearing here: a gate that refused every `create` would
// pass the negative cases below and break every shipped model.  The `crud`
// control is what separates "the route is missing" from "the operation is
// create".

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** A system whose `Order` carries whatever `orderDecl` spells, plus an e2e body.
 *  It writes two apis over the subdomain and serves the first. */
const sys = (orderDecl: string, body: string, opts: { extra?: string; repo?: string } = {}) =>
  bindUiApis(`
  system S {
    subdomain D {
      context Sales has handlers {
        aggregate ${orderDecl} {
          code: string
          qty: int
          operation bump(by: int) { qty := qty + by }
          ${opts.extra ?? ""}
        }
        ${opts.repo ?? ""}
      }
    }
    api SalesApi has routes(of: D)
    api OtherApi has routes(of: D)
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    deployable d {
      platform: node
      contexts: [Sales]
      dataSources: [st]
      port: 4000
    serves: SalesApi
    }
    test e2e "t" against d {
      ${body}
    }
  }
`);

async function codesFor(
  orderDecl: string,
  body: string,
  opts: { extra?: string; repo?: string } = {},
): Promise<string[]> {
  const { model, errors } = await parseString(withPlurals(sys(orderDecl, body, opts)));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(model))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "<uncoded>");
}

async function messagesFor(
  orderDecl: string,
  body: string,
  opts: { extra?: string; repo?: string } = {},
): Promise<string[]> {
  const { model, errors } = await parseString(withPlurals(sys(orderDecl, body, opts)));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(model))
    .filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("e2e route contract — `create`", () => {
  it("refuses `create` on an aggregate that declares none (the README defect)", async () => {
    expect(await codesFor("Order", `let o = SalesApi.createOrder(code: "c", qty: 1)`)).toContain(
      "loom.e2e-unknown-operation",
    );
  });

  it("names the call, the api and what it does answer", async () => {
    const [msg] = await messagesFor("Order", `let o = SalesApi.createOrder(code: "c", qty: 1)`);
    expect(msg).toContain("SalesApi.createOrder");
    expect(msg).toContain("'SalesApi' answers: getOrderById, bumpOrder, listOrders");
  });

  it("NON-VACUITY: the same model `has crud` produces zero diagnostics", async () => {
    expect(
      await codesFor("Order has crud", `let o = SalesApi.createOrder(code: "c", qty: 1)`),
    ).toEqual([]);
  });

  it("NON-VACUITY: an explicit canonical create also satisfies it", async () => {
    expect(
      await codesFor("Order", `let o = SalesApi.createOrder(code: "c", qty: 1)`, {
        extra: `create(code: string, qty: int) { code := code  qty := qty }`,
      }),
    ).toEqual([]);
  });
});

describe("e2e route contract — `destroy`", () => {
  it("refuses `destroy` when no canonical destroy is declared", async () => {
    expect(await codesFor("Order", `SalesApi.destroyOrder(id: "x")`)).toEqual([
      "loom.e2e-unknown-operation",
    ]);
  });

  it("NON-VACUITY: `has crud` gives it a DELETE route", async () => {
    expect(await codesFor("Order has crud", `SalesApi.destroyOrder(id: "x")`)).toEqual([]);
  });
});

describe("e2e route contract — the rest of the verb table stays reachable", () => {
  it("`getById` is always routed", async () => {
    expect(await codesFor("Order has crud", `let r = SalesApi.getOrderById(id: "x")`)).toEqual([]);
  });

  it("`all` resolves to the bare-collection list route", async () => {
    expect(
      await codesFor("Order has crud", `let xs = SalesApi.listOrders()`, {
        repo: "",
      }),
    ).toEqual([]);
  });

  it("a public operation resolves to its POST /{id}/<op> route", async () => {
    expect(
      await codesFor(
        "Order has crud",
        `SalesApi.bumpOrder(id: SalesApi.createOrder(code: "c", qty: 1), by: 1)`,
      ),
    ).toEqual([]);
  });
});

describe("e2e route contract — the api a call names", () => {
  it("refuses an api the tested deployable does not serve", async () => {
    const body = `let o = OtherApi.createOrder(code: "c", qty: 1)`;
    expect(await codesFor("Order has crud", body)).toEqual(["loom.e2e-api-unserved"]);
    const [msg] = await messagesFor("Order has crud", body);
    expect(msg).toContain("'OtherApi', which 'd' does not serve (it serves SalesApi)");
  });

  it("refuses the `api.<name>.<verb>(…)` form and names the operations instead", async () => {
    const body = `let o = api.orders.create({ code: "c", qty: 1 })`;
    expect(await codesFor("Order has crud", body)).toEqual(["loom.e2e-old-call"]);
    const [msg] = await messagesFor("Order has crud", body);
    expect(msg).toContain("api.orders.create");
    expect(msg).toContain("SalesApi.createOrder, SalesApi.bumpOrder");
  });

  it("refuses it written on `api` alone, also under a collection op's name", async () => {
    for (const call of [`api.echo({ text: "hi" })`, "api.sum({ a: 1, b: 2 })"]) {
      expect(await codesFor("Order has crud", call)).toEqual(["loom.e2e-old-call"]);
    }
  });

  it("reports a name that is no api as unresolved", async () => {
    expect(await codesFor("Order has crud", `NopeApi.createOrder(code: "c")`)).toEqual([
      "loom.e2e-unresolved-ref",
    ]);
  });
});

// ---------------------------------------------------------------------------
// The `ui` half — page objects, not routes.
// ---------------------------------------------------------------------------

/** A system with a react frontend, so `test e2e … against web` classifies as a
 *  `ui` test and its body lowers to Playwright page objects. */
const uiSys = (orderDecl: string, body: string) => `
  system U {
    subdomain D { context Sales has handlers {
      aggregate ${orderDecl} is optimisticallyConcurrent {
        code: string
        derived display: string = code
        operation bump() { }
      }
    } }
    storage pg { type: postgres }
    resource st { for: Sales, kind: state, use: pg }
    api DApi has routes(of: D)
    deployable api {
      platform: node
      contexts: [Sales]
      dataSources: [st]
      port: 4300
      serves: DApi
}
    ui W has pages(of: [DApi]), home { }
    deployable web { platform: web design: shadcn, targets: api, ui: W { DApi: api }, port: 4301 }
    test e2e "t" against web {
      ${body}
    }
  }
`;

async function uiCodesFor(orderDecl: string, body: string): Promise<string[]> {
  const { model, errors } = await parseString(withPlurals(uiSys(orderDecl, body)));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(model))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "<uncoded>");
}

describe("e2e route contract — the ui page-object vocabulary", () => {
  it("refuses `ui.<agg>.create` when the aggregate has no create surface", async () => {
    // The same `emitsRestCreate` gate drops the scaffolded `New` page, so the
    // List → New → Detail flow the renderer emits has no New page to drive.
    expect(await uiCodesFor("Order", `let o = ui.orders.create({ code: "c" })`)).toContain(
      "loom.e2e-unrouted-verb",
    );
  });

  it("NON-VACUITY: `has crud` keeps the New page and the verb", async () => {
    expect(await uiCodesFor("Order has crud", `let o = ui.orders.create({ code: "c" })`)).toEqual(
      [],
    );
  });

  it("leaves `getById` and a public operation alone", async () => {
    expect(
      await uiCodesFor(
        "Order has crud",
        `let o = ui.orders.create({ code: "c" })
      let r = ui.orders.getById(o)
      ui.orders.bump(o)`,
      ),
    ).toEqual([]);
  });

  it("refuses a list read — the harness drives no page object for one", async () => {
    const codes = await uiCodesFor("Order has crud", `let xs = ui.orders.all()`);
    expect(codes).toContain("loom.e2e-unrouted-verb");
  });

  it("refuses a call on an api: the block runs in a browser", async () => {
    expect(await uiCodesFor("Order has crud", `let o = DApi.createOrder(code: "c")`)).toEqual([
      "loom.e2e-api-unserved",
    ]);
  });

  it("refuses a one-level call, which no page object has", async () => {
    expect(await uiCodesFor("Order has crud", `ui.bump()`)).toEqual([
      "loom.e2e-unaddressable-call",
    ]);
  });
});
