// The three operations a `test e2e` calls on a workflow: its start, and the two
// instance reads.
//
// Each is a route the api writes, so what a test may call follows from the
// workflow: an event-started one has no start to call, and one with no
// correlation field keeps no instance to read.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  generateSystemFiles,
  generateSystemFilesUnchecked,
  toLoomModel,
} from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** A command-triggered, correlation-bearing workflow (the `.run()` shape) plus
 *  an event-triggered reactor over the same event (the `.run()`-less shape). */
const sys = (body: string, opts: { workflows?: string } = {}): string => `
  system Shop {
    subdomain Sales {
      context Orders has handlers {
        aggregate Order has crud {
          code: string
          status: string
          operation ship() {
            status := "Shipped"
            emit OrderShipped { orderId: id, at: now() }
          }
        }
        event OrderShipped { orderId: Order id, at: datetime }
        channel Lifecycle {
          carries: OrderShipped
          delivery: broadcast
          retention: ephemeral
        }
        ${
          opts.workflows ??
          `
        workflow Fulfillment {
          orderId: Order id
          status: string
          create(orderId: Order id) {
            status := "Pending"
          }
          on(e: OrderShipped) by e.orderId {
            status := "Shipped"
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
`;

const e2eOf = async (src: string): Promise<string> =>
  (await generateSystemFiles(withPlurals(src))).get("e2e/Shop.e2e.test.ts")!;

async function diagsFor(src: string): Promise<{ codes: string[]; messages: string[] }> {
  const { model, errors } = await parseString(withPlurals(src));
  expect(errors).toEqual([]);
  const ds = validateLoomModel(toLoomModel(model)).filter((d) => d.severity === "error");
  return { codes: ds.map((d) => d.code ?? "<uncoded>"), messages: ds.map((d) => d.message) };
}

// ---------------------------------------------------------------------------
// The three verbs
// ---------------------------------------------------------------------------

describe("e2e workflow calls — the three operations", () => {
  it("the start POSTs the command route", async () => {
    const e2e = await e2eOf(sys(`OrdersApi.startFulfillment(orderId: "x")`));
    expect(e2e).toContain('await post(`${base}/api/workflows/fulfillment`, { orderId: "x" })');
  });

  it("the start with no argument still sends its record", async () => {
    // The model is invalid (the workflow requires `orderId`); the claim is
    // about what the renderer writes for no argument.
    const e2e = (
      await generateSystemFilesUnchecked(
        withPlurals(sys(`OrdersApi.startFulfillment()`)),
        "a start with no argument omits a required parameter",
      )
    ).get("e2e/Shop.e2e.test.ts")!;
    expect(e2e).toContain("await post(`${base}/api/workflows/fulfillment`, {})");
  });

  it("the list read GETs the instances", async () => {
    const e2e = await e2eOf(
      sys(`let xs = OrdersApi.listFulfillmentInstances()
      expect(xs.items.length).toBe(0)`),
    );
    expect(e2e).toContain("await get(`${base}/api/workflows/fulfillment/instances`)");
  });

  it("the by-id read GETs one instance by its correlation key", async () => {
    const e2e = await e2eOf(
      sys(`let one = OrdersApi.getFulfillmentInstance(id: "k")
      expect(one.status).toBe("Pending")`),
    );
    expect(e2e).toContain('await get(`${base}/api/workflows/fulfillment/instances/${"k"}`)');
  });

  it("a multi-word workflow is routed under `snake(name)`", async () => {
    const wf = `
        workflow OrderFulfillment {
          orderId: Order id
          status: string
          create(orderId: Order id) { status := "Pending" }
        }`;
    const e2e = await e2eOf(
      sys(`OrdersApi.startOrderFulfillment(orderId: "x")`, { workflows: wf }),
    );
    expect(e2e).toContain("`${base}/api/workflows/order_fulfillment`");
  });
});

// ---------------------------------------------------------------------------
// The refusals — a route the model does NOT mount
// ---------------------------------------------------------------------------

const EVENT_TRIGGERED = `
        workflow Fulfillment {
          orderId: Order id
          status: string
          create(e: OrderShipped) by e.orderId {
            status := "Shipped"
          }
        }`;

const CORRELATION_LESS = `
        workflow Fulfillment {
          create(code: string) { }
        }`;

describe("e2e workflow calls — refusals", () => {
  it("refuses the start of an EVENT-started workflow, which no route starts", async () => {
    const { codes, messages } = await diagsFor(
      sys(`OrdersApi.startFulfillment(orderId: "x")`, { workflows: EVENT_TRIGGERED }),
    );
    expect(codes).toEqual(["loom.e2e-unknown-operation"]);
    // What the workflow does answer is in the list.
    expect(messages[0]).toContain("listFulfillmentInstances");
  });

  it("…and its instance READS are still legal", async () => {
    const { codes } = await diagsFor(
      sys(
        `let xs = OrdersApi.listFulfillmentInstances()
        expect(xs.items.length).toBe(0)`,
        { workflows: EVENT_TRIGGERED },
      ),
    );
    expect(codes).toEqual([]);
  });

  it("refuses the instance read of a correlation-LESS workflow, which keeps no row", async () => {
    const { codes } = await diagsFor(
      sys(
        `let xs = OrdersApi.listFulfillmentInstances()
        expect(xs.items.length).toBe(0)`,
        { workflows: CORRELATION_LESS },
      ),
    );
    expect(codes).toEqual(["loom.e2e-unknown-operation"]);
  });

  it("…and its start is still legal", async () => {
    const { codes } = await diagsFor(
      sys(`OrdersApi.startFulfillment(code: "A")`, { workflows: CORRELATION_LESS }),
    );
    expect(codes).toEqual([]);
  });

  it("points the old spelling at the workflow's own operations", async () => {
    const { codes, messages } = await diagsFor(sys(`api.fulfillment.run({ orderId: "x" })`));
    expect(codes).toEqual(["loom.e2e-old-call"]);
    expect(messages[0]).toContain("OrdersApi.startFulfillment");
    expect(messages[0]).not.toContain("OrdersApi.createOrder,");
  });
});
