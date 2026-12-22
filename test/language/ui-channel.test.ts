// UI live-event handlers — parse / scope / validation.
//
//   on Fulfillment.OrderPlaced(e) { toast("Order " + e.order + " placed") }
//
// The event resolves within the named context, must be `published`, and must
// be carried by a `delivery: broadcast` channel; handler bodies admit only
// `toast` and `refetch`.

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/index.js";

/** A system with one broadcast channel; `uiMembers` splices into the ui. */
const sys = (uiMembers: string, channelKnobs = "delivery: broadcast  retention: ephemeral") => `
system Shop {
  subdomain Shipping {
    context Fulfillment has handlers {
      aggregate Order { status: string }
      published event OrderPlaced { order: Order id, at: datetime }
      published event OrderArchived { order: Order id }
      event OrderNoted { order: Order id }
      channel Lifecycle {
        carries: OrderPlaced
        ${channelKnobs}
      }
      workflow W { orderId: Order id  create(p: OrderPlaced) by p.order { } }
    }
  }
  api FulfillmentApi has routes(of: Shipping)
  ui WebApp {
    api Fulfillment: FulfillmentApi
    ${uiMembers}
    page Home { route: "/" body: Heading { "hi" } }
  }
  deployable backend { platform: node  contexts: [Fulfillment]  serves: FulfillmentApi  port: 3000 }
}
`;

describe("ui listeners — parse / scope", () => {
  const listen = (event: string) => `on Fulfillment.${event}(e) { toast("x") }`;

  it("parses an on handler with no errors", async () => {
    const { errors } = await parseString(
      sys('on Fulfillment.OrderPlaced(e) { toast("Order " + e.order + " placed") }'),
    );
    expect(errors).toEqual([]);
  });

  it("rejects an event the context does not declare", async () => {
    const { errors } = await parseString(sys(listen("Nope")));
    expect(errors.some((e) => /Nope/.test(e))).toBe(true);
  });

  it("rejects an internal event", async () => {
    const { errors } = await parseString(sys(listen("OrderNoted")));
    expect(errors.some((e) => /listens only to published events/.test(e))).toBe(true);
  });

  it("rejects an event no broadcast channel carries", async () => {
    const { errors } = await parseString(sys(listen("OrderArchived")));
    expect(errors.some((e) => /no `delivery: broadcast` channel carries/.test(e))).toBe(true);
  });

  it("rejects an event only a queue channel carries", async () => {
    const { errors } = await parseString(
      sys(listen("OrderPlaced"), "delivery: queue  retention: work"),
    );
    expect(errors.some((e) => /no `delivery: broadcast` channel carries/.test(e))).toBe(true);
  });

  it("names the replacement of the removed `channel` parameter", async () => {
    const { errors } = await parseString(sys("channel Orders: Fulfillment.Lifecycle"));
    expect(errors.some((e) => /a ui has no `channel` parameter/.test(e))).toBe(true);
  });
});

describe("ui listeners — handler body", () => {
  it("rejects a non-toast/non-refetch statement in an `on` handler body", async () => {
    const { errors } = await parseString(
      sys(`
        on Fulfillment.OrderPlaced(e) { navigate("/orders") }
      `),
    );
    // The unsupported-statement diagnostic keeps its `loom.ui-handler-statement-unknown`
    // code and now lists both supported actions.
    expect(errors.some((e) => /supports 'toast\(.*\) and 'refetch\(/.test(e))).toBe(true);
  });

  it("accepts a `refetch(<Aggregate>)` action alongside a toast", async () => {
    const { errors } = await parseString(
      sys(`
        on Fulfillment.OrderPlaced(e) { toast("shipped") refetch(Order) }
      `),
    );
    expect(errors).toEqual([]);
  });

  it("rejects a `refetch(<Unknown>)` naming no declared aggregate", async () => {
    const { errors } = await parseString(
      sys(`
        on Fulfillment.OrderPlaced(e) { refetch(Nope) }
      `),
    );
    expect(errors.some((e) => /Unknown refetch target 'Nope'/.test(e))).toBe(true);
  });

  it("rejects an argument-less `refetch()`", async () => {
    const { errors } = await parseString(
      sys(`
        on Fulfillment.OrderPlaced(e) { refetch() }
      `),
    );
    expect(errors.some((e) => /needs at least one aggregate to refetch/.test(e))).toBe(true);
  });
});
