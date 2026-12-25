// What a `test e2e` may send to a workflow's start and read off its instances.
//
// The start is judged against the workflow's request (`workflowRequestParams`)
// and an instance read against the scaffolded instance record, the two lists
// the emitters render, so a change to either moves the gate with it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";

const sys = (body: string, opts: { workflow?: string } = {}): string => `
  system Shop {
    subdomain Sales {
      context Orders has handlers {
        aggregate Order has crud {
          code: string
          status: string
        }
        ${
          opts.workflow ??
          `
        workflow Fulfillment {
          orderId: Order id
          status: string
          attempts: int
          create(orderId: Order id) {
            status := "Pending"
            attempts := 0
          }
        }`
        }
      }
    }
    api OrdersApi has routes(of: Sales)
    storage pg { type: postgres }
    resource st { for: Orders, kind: state, use: pg }
    deployable d {
      platform: node
      contexts: [Orders]
      dataSources: [st]
      serves: OrdersApi
      port: 4000
    }
    test e2e "t" against d {
      ${body}
    }
  }

language Domain { term Order { plural: Orders } }
`;

async function diagsFor(src: string): Promise<{ codes: string[]; messages: string[] }> {
  const { model, errors } = await parseString(src);
  expect(errors).toEqual([]);
  const ds = validateLoomModel(toLoomModel(model)).filter((d) => d.severity === "error");
  return { codes: ds.map((d) => d.code ?? "<uncoded>"), messages: ds.map((d) => d.message) };
}

// ---------------------------------------------------------------------------
// The body half — `OrdersApi.start<Workflow>(…)`
// ---------------------------------------------------------------------------

describe("workflow `run` body — against the facade's declared parameters", () => {
  it("rejects a key the workflow does not declare", async () => {
    const { codes, messages } = await diagsFor(
      sys(
        `OrdersApi.startFulfillment(orderId: "11111111-1111-4111-8111-111111111111", bogus: "x")`,
      ),
    );
    expect(codes).toEqual(["loom.e2e-call-argument"]);
    expect(messages[0]).toContain("OrdersApi.startFulfillment(…)");
    expect(messages[0]).toContain("'bogus'");
    expect(messages[0]).toContain("It takes: orderId.");
  });

  it("rejects an omitted required parameter", async () => {
    const { codes, messages } = await diagsFor(sys(`OrdersApi.startFulfillment()`));
    expect(codes).toEqual(["loom.e2e-call-argument"]);
    expect(messages[0]).toContain("'orderId'");
    expect(messages[0]).toContain("422");
  });

  it("an `= default` does NOT make a parameter omittable — the default runs in the body", async () => {
    const wf = `
        workflow Fulfillment {
          orderId: Order id
          status: string
          create(orderId: Order id, tier: string = "std") {
            status := tier
          }
        }`;
    const { codes, messages } = await diagsFor(
      sys(`OrdersApi.startFulfillment(orderId: "11111111-1111-4111-8111-111111111111")`, {
        workflow: wf,
      }),
    );
    expect(codes).toEqual(["loom.e2e-call-argument"]);
    expect(messages[0]).toContain("'tier'");
  });

  it("an OPTIONAL parameter may be omitted", async () => {
    const wf = `
        workflow Fulfillment {
          orderId: Order id
          status: string
          create(orderId: Order id, note: string?) {
            status := "Pending"
          }
        }`;
    const { codes } = await diagsFor(
      sys(`OrdersApi.startFulfillment(orderId: "11111111-1111-4111-8111-111111111111")`, {
        workflow: wf,
      }),
    );
    expect(codes).toEqual([]);
  });

  it("a correct body is silent", async () => {
    const { codes } = await diagsFor(
      sys(`OrdersApi.startFulfillment(orderId: "11111111-1111-4111-8111-111111111111")`),
    );
    expect(codes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The read half — `let one = OrdersApi.get<Workflow>Instance(id: …)`
// ---------------------------------------------------------------------------

const SEED = `let ord = OrdersApi.createOrder(code: "A", status: "Placed")
      OrdersApi.startFulfillment(orderId: ord.id)`;

describe("workflow instance read — against `instanceWireShape`", () => {
  it("rejects a field the instance row does not carry", async () => {
    const { codes, messages } = await diagsFor(
      sys(`${SEED}
      let one = OrdersApi.getFulfillmentInstance(id: ord.id)
      expect(one.noSuchField).toBe("x")`),
    );
    expect(codes).toEqual(["loom.e2e-unknown-response-field"]);
    expect(messages[0]).toContain("'one.noSuchField'");
    expect(messages[0]).toContain("OrdersApi.getFulfillmentInstance");
    // The correlation token FIRST, then the state fields — the row's own order.
    expect(messages[0]).toContain("Readable: orderId, status, attempts.");
  });

  it("admits the correlation field and every state field", async () => {
    const { codes } = await diagsFor(
      sys(`${SEED}
      let one = OrdersApi.getFulfillmentInstance(id: ord.id)
      expect(one.orderId).toBe(ord.id)
      expect(one.status).toBe("Pending")
      expect(one.attempts).toBe(0)`),
    );
    expect(codes).toEqual([]);
  });

  it("reports one read once, however often the body repeats it", async () => {
    const { codes } = await diagsFor(
      sys(`${SEED}
      let one = OrdersApi.getFulfillmentInstance(id: ord.id)
      expect(one.nope).toBe("x")
      expect(one.nope).toBe("y")`),
    );
    expect(codes).toEqual(["loom.e2e-unknown-response-field"]);
  });

  it("`instances()` is NOT judged — its binding is an ARRAY, so `.length` is the point", async () => {
    // The list read answers a JSON array; a member on its binding is an array
    // member, not an instance field.  Judging it against the row shape would
    // reject the one read such a binding exists for — the same reason `all` is
    // absent from the aggregate set (its paged envelope).
    const { codes } = await diagsFor(
      sys(`${SEED}
      let running = OrdersApi.listFulfillmentInstances()
      expect(running.length).toBe(1)`),
    );
    expect(codes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The two halves must not fire on a call that has no route
// ---------------------------------------------------------------------------

describe("workflow contract checks — only on a verb that ROUTES", () => {
  it("an event-triggered `run()` is refused once, not also body-checked", async () => {
    // A call aimed at a route that does not exist has no contract to be
    // measured against, and a second complaint about an already-refused call is
    // the double-report the one-mistake-one-diagnostic rule exists to remove.
    const wf = `
        event OrderShipped { orderId: Order id, at: datetime }
        channel Lifecycle {
          carries: OrderShipped
          delivery: broadcast
          retention: ephemeral
        }
        workflow Fulfillment {
          orderId: Order id
          status: string
          create(e: OrderShipped) by e.orderId {
            status := "Shipped"
          }
        }`;
    const { codes } = await diagsFor(
      sys(`OrdersApi.startFulfillment(bogus: "x")`, { workflow: wf }),
    );
    expect(codes).toEqual(["loom.e2e-unknown-operation"]);
  });
});
