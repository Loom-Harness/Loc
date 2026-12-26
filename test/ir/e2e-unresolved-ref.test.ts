// A bare name in a `test e2e` body that binds to nothing.
//
// A test speaks JSON, so no domain name resolves in its body, and the renderer
// emits an unresolved name VERBATIM: right for a `let` local, an undefined
// identifier for anything else.  The one domain name with a JSON form is an
// enum's value: its name, as a string.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";

const SOURCE = (body: string): string => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum Status { Draft, Placed }
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        status: Status
      }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] port: 3000   serves: OrdersApi
}

  test e2e "t" against d {
${body}
  }
}
`;

async function codesFor(body: string): Promise<string[]> {
  const diags = validateLoomModel(await buildLoomModel(SOURCE(body)));
  return diags.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("validator — e2e unresolved ref", () => {
  it("rejects a name that is no `let`, api or enum value", async () => {
    const codes = await codesFor(`
    let o = OrdersApi.createOrder(code: "C1", status: Draft)
    OrdersApi.updateOrder(id: o.id, code: "C2", status: Plcaed)
  `);
    expect(codes).toEqual(["loom.e2e-unresolved-ref"]);
  });

  it("names the offending identifier", async () => {
    const diags = validateLoomModel(
      await buildLoomModel(SOURCE(`    OrdersApi.createOrder(code: "C1", status: Plcaed)`)),
    );
    const d = diags.find((x) => x.code === "loom.e2e-unresolved-ref");
    expect(d?.message).toContain("'Plcaed'");
  });

  it("sends and compares a bare enum value as its name", async () => {
    const src = SOURCE(`
    let o = OrdersApi.createOrder(code: "C1", status: Draft)
    expect(OrdersApi.getOrderById(id: o.id).status).toBe(Status.Draft)
    expect(OrdersApi.getOrderById(id: o.id).status).not.toBe(Placed)
  `);
    const e2e = (await generateSystemFiles(src)).get("e2e/Shop.e2e.test.ts")!;
    expect(e2e).toContain('{ code: "C1", status: "Draft" }');
    expect(e2e).toContain('.toBe("Draft")');
    expect(e2e).toContain('.not.toBe("Placed")');
  });

  it("accepts the wire string, `let` bindings and the apis", async () => {
    const codes = await codesFor(`
    let o = OrdersApi.createOrder(code: "C1", status: Draft)
    OrdersApi.updateOrder(id: o.id, code: "C2", status: Placed)
    let read = OrdersApi.getOrderById(id: o.id)
    expect(read.status).toBe(Placed)
  `);
    expect(codes).not.toContain("loom.e2e-unresolved-ref");
  });

  // The CALL twin of the same hole.  A name APPLIED to arguments lowers to a
  // `callKind: "free"` Call, never a `ref`, so the bare-name gate above did not
  // see it — and the renderer emits a call verbatim too.  `expect(number(
  // t.revenue)).toBe(40)` therefore shipped `number(...)` into the generated
  // suite: a ReferenceError at run time, from valid `.ddd`, found while writing
  // projection-aggregation's first runtime caller.
  it("rejects a call to a function that resolves to nothing", async () => {
    const codes = await codesFor(`
    let o = OrdersApi.createOrder(code: "C1", status: Draft)
    let r = OrdersApi.getOrderById(id: o.id)
    expect(number(r.code)).toBe(1)
  `);
    expect(codes).toContain("loom.e2e-unresolved-call");
  });

  it("names the offending call and points at the built-in conversions", async () => {
    const diags = validateLoomModel(
      await buildLoomModel(
        SOURCE(`
    let o = OrdersApi.createOrder(code: "C1", status: Draft)
    let r = OrdersApi.getOrderById(id: o.id)
    expect(number(r.code)).toBe(1)
  `),
      ),
    );
    const d = diags.find((x) => x.code === "loom.e2e-unresolved-call");
    expect(d?.message).toContain("'number(…)'");
    expect(d?.message).toContain("decimal(…)");
  });

  it("accepts the built-in conversions and collection ops", async () => {
    // These lower to `convert` / `method-call` nodes, not to a free call — the
    // gate must not reach them, or every money/decimal assertion breaks.
    const codes = await codesFor(`
    let o = OrdersApi.createOrder(code: "C1", status: Draft)
    let r = OrdersApi.getOrderById(id: o.id)
    let all = OrdersApi.listOrders()
    expect(string(r.code)).toBe("C1")
    expect(all.items.count()).toBe(1)
  `);
    expect(codes).not.toContain("loom.e2e-unresolved-call");
  });

  it("refuses a statement that calls a name, and names the bare `settle`", async () => {
    expect(await codesFor("nonsense()")).toContain("loom.e2e-unresolved-call");
    expect(await codesFor("settle()")).toContain("loom.e2e-unresolved-call");
    expect(await codesFor("settle")).not.toContain("loom.e2e-unresolved-call");
  });

  it("accepts an api-shaped body aimed at a UI-mounting deployable", async () => {
    // A fullstack platform carries either kind of block; the calls in the body
    // say which one this is.
    const src = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: elixir design: coreComponents contexts: [Orders] dataSources: [st] port: 4000   serves: OrdersApi
}

  test e2e "t" against d {
    let o = OrdersApi.createOrder(code: "C1")
    let read = OrdersApi.getOrderById(id: o.id)
    expect(read.code).toBe("C1")
  }
}
`;
    const codes = validateLoomModel(await buildLoomModel(src))
      .filter((d) => d.severity === "error")
      .map((d) => d.code ?? "");
    expect(codes).not.toContain("loom.e2e-unresolved-ref");
  });
});
