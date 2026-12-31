// Channel IR lowering + the `contracts/asyncapi.yaml` artifact (channels.md, Slice 1).

import { describe, expect, it } from "vitest";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { renderAsyncApi } from "../../src/system/asyncapi.js";
import { renderDataSourcesMd } from "../../src/system/resources.js";
import { buildLoomModel } from "../_helpers/index.js";

const SRC = `
system Acme {
  subdomain Sales {
    context Orders {
      aggregate Order is optimisticallyConcurrent { customerId: string }
      published event OrderPlaced  { order: string, at: string }
      event OrderShipped { order: string, at: string }
      channel Lifecycle {
        carries: [OrderPlaced, OrderShipped]
        delivery: broadcast
        retention: log
        key: order
      }
    }
  }
  storage eventLog { type: kafka }
  channelSource lifecycleBus { for: Lifecycle, use: eventLog }
}
`;

describe("channel lowering", () => {
  it("lowers a channel onto its context's `channels`", async () => {
    const loom = await buildLoomModel(SRC);
    const ctx = allContexts(loom).find((c) => c.name === "Orders")!;
    const ch = ctx.channels.find((c) => c.name === "Lifecycle")!;
    expect(ch.carries).toEqual(["OrderPlaced", "OrderShipped"]);
    expect(ch.delivery).toBe("broadcast");
    expect(ch.retention).toBe("log");
    expect(ch.key).toBe("order");
  });

  it("lowers channelSources onto the system", async () => {
    const loom = await buildLoomModel(SRC);
    expect(loom.systems[0].channelSources).toEqual([
      { name: "lifecycleBus", channelName: "Lifecycle", storageName: "eventLog" },
    ]);
  });

  it("defaults delivery/retention to broadcast/ephemeral when omitted", async () => {
    const loom = await buildLoomModel(`
      system S { subdomain M { context C {
        event E { order: string }
        channel Bare { carries: E  retention: ephemeral }
      }}}
    `);
    const ch = allContexts(loom)[0].channels[0];
    expect(ch.delivery).toBe("broadcast");
    expect(ch.retention).toBe("ephemeral");
    expect(ch.key).toBeUndefined();
  });

  it("emits an AsyncAPI view of the channels", async () => {
    const loom = await buildLoomModel(SRC);
    const yaml = renderAsyncApi(loom.systems[0]);
    expect(yaml).toContain("asyncapi: 3.0.0");
    expect(yaml).toContain('"Orders.Lifecycle":');
    expect(yaml).toContain("retention: log");
    expect(yaml).toContain('"OrderPlaced":');
    expect(yaml).toContain('transport: "eventLog"');
    // No deployable lists the binding, so compose starts no broker for it.
    expect(yaml).toContain('transportStatus: "declared, not provisioned"');
  });
});

// ---------------------------------------------------------------------------
// M-T4.4 slice 1 — the deployable `channels:` wiring clause + the
// system-level wiring validators.
// ---------------------------------------------------------------------------

/** Producer deployable (hosts Orders, which owns the channel) + consumer
 *  deployable (hosts Shipping, whose workflow reacts to a carried event).
 *  `producerChannels` / `consumerChannels` inject the `channels:` clause. */
function wiredSrc(producerChannels: string, consumerChannels: string): string {
  return `
    system Acme {
      subdomain Sales {
        context Orders {
          published event OrderPlaced { orderId: string }
          channel Lifecycle { carries: OrderPlaced  retention: ephemeral }
        }
        context Shipping {
          workflow Fulfil {
            orderId: string
            on(e: Orders.OrderPlaced) { let x = e.orderId }
          }
        }
      }
      storage bus { type: redis }
      channelSource lifecycleBus { for: Lifecycle, use: bus }
      deployable salesApi { platform: node contexts: [Orders] ${producerChannels} port: 3000  serves: none }
      deployable shipApi  { platform: node contexts: [Shipping] ${consumerChannels} port: 3001  serves: none }
    }
  `;
}

async function channelCodes(src: string): Promise<string[]> {
  const loom = await buildLoomModel(src);
  return validateLoomModel(loom)
    .map((d) => d.code ?? "")
    .filter((c) => c.startsWith("loom.channel") || c.startsWith("loom.deployable-channel"));
}

describe("deployable channels: wiring (M-T4.4 slice 1)", () => {
  it("lowers the channels: clause onto DeployableIR.channelSourceNames", async () => {
    const loom = await buildLoomModel(wiredSrc("channels: [lifecycleBus]", ""));
    const dep = loom.systems[0].deployables.find((d) => d.name === "salesApi")!;
    expect(dep.channelSourceNames).toEqual(["lifecycleBus"]);
    const other = loom.systems[0].deployables.find((d) => d.name === "shipApi")!;
    expect(other.channelSourceNames).toEqual([]);
  });

  // Both derived documents describe what docker-compose.yml starts.  Nothing
  // boots them, so the text is asserted here.
  it("calls a broker provisioned once a deployable lists its binding", async () => {
    const all = "channels: [lifecycleBus]";
    const wired = (await buildLoomModel(wiredSrc(all, all))).systems[0];
    expect(renderAsyncApi(wired)).toContain(
      '      transport: "bus"\n      transportStatus: provisioned\n      wiredBy: ["salesApi", "shipApi"]',
    );
    expect(renderDataSourcesMd(wired)).toContain(
      "| bus | redis | salesApi → Orders.Lifecycle (channel); shipApi → Orders.Lifecycle (channel) |",
    );
    const unlisted = (await buildLoomModel(wiredSrc("", ""))).systems[0];
    expect(renderAsyncApi(unlisted)).toContain('transportStatus: "declared, not provisioned"');
    expect(renderDataSourcesMd(unlisted)).toContain("| bus | redis | _unused_ |");
  });

  it("gives an in-memory transport no provisioning status", async () => {
    const all = "channels: [lifecycleBus]";
    const src = wiredSrc(all, all).replace("type: redis", "type: inMemory");
    expect(renderAsyncApi((await buildLoomModel(src)).systems[0])).not.toContain("transportStatus");
  });

  it("warns loom.channelsource-unbound when no deployable wires the binding", async () => {
    expect(await channelCodes(wiredSrc("", ""))).toContain("loom.channelsource-unbound");
  });

  it("errors loom.channel-consumer-unwired when the consumer misses a broker-bound channel", async () => {
    const codes = await channelCodes(wiredSrc("channels: [lifecycleBus]", ""));
    expect(codes).toContain("loom.channel-consumer-unwired");
  });

  it("errors loom.channel-consumer-unwired for a cross-deployable consumer when the system has no channelSource", async () => {
    const noBinding = wiredSrc("", "")
      .replace("storage bus { type: redis }", "")
      .replace("channelSource lifecycleBus { for: Lifecycle, use: bus }", "");
    expect(await channelCodes(noBinding)).toContain("loom.channel-consumer-unwired");
  });

  it("is quiet without a channelSource when producer and consumer share a deployable", async () => {
    const together = `
      system Acme {
        subdomain Sales {
          context Orders {
            published event OrderPlaced { orderId: string }
            channel Lifecycle { carries: OrderPlaced  retention: ephemeral }
          }
          context Shipping {
            workflow Fulfil {
              orderId: string
              on(e: Orders.OrderPlaced) { let x = e.orderId }
            }
          }
        }
        deployable app { platform: node contexts: [Orders, Shipping] port: 3000   serves: none
}
      }
    `;
    expect(await channelCodes(together)).toEqual([]);
  });

  it("is quiet when producer and consumer both wire the binding", async () => {
    const codes = await channelCodes(
      wiredSrc("channels: [lifecycleBus]", "channels: [lifecycleBus]"),
    );
    expect(codes).toEqual([]);
  });

  it("errors loom.deployable-channel-unrelated on a deployable with no stake in the channel", async () => {
    const src = `
      system Acme {
        subdomain Sales {
          context Orders {
            published event OrderPlaced { orderId: string }
            channel Lifecycle { carries: OrderPlaced  retention: ephemeral }
          }
          context Billing {
            event InvoiceSent { invoiceId: string }
          }
        }
        storage bus { type: redis }
        channelSource lifecycleBus { for: Lifecycle, use: bus }
        deployable ordersApi  { platform: node contexts: [Orders] channels: [lifecycleBus] port: 3000   serves: none
}
        deployable billingApi { platform: node contexts: [Billing] channels: [lifecycleBus] port: 3001   serves: none
}
      }
    `;
    expect(await channelCodes(src)).toContain("loom.deployable-channel-unrelated");
  });

  it("resolves a CROSS-context event on a `create(e: X)` starter, correlation typed via the foreign event", async () => {
    // M-T4.4 slice 2: an event-triggered create is a subscription position
    // like `on(e: X)` — the event resolves system-wide (the scope widening),
    // its members type from the foreign declaration (findEventByName's
    // system-wide fallback), and the correlation validator sees the
    // model-wide event list.  This is exactly the shape the channels-e2e
    // fixture boots.
    const src = `
      system Acme {
        subdomain Sales {
          context Orders has handlers {
            aggregate Order is optimisticallyConcurrent { customerId: string }
            published event OrderPlaced { order: Order id, at: datetime }
            channel Lifecycle { carries: OrderPlaced  retention: ephemeral }
          }
          context Shipping has handlers {
            aggregate Shipment is optimisticallyConcurrent {
              orderRef: Orders.Order id
              status: string
            }
            command CreateShipment { orderRef: Orders.Order id  status: string }
            commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
              let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
              return o.id
            }

            workflow Fulfil {
              orderId: Orders.Order id
              create(p: Orders.OrderPlaced) by p.order {
                send CreateShipment { orderRef: p.order, status: "Pending" }
              }
            }
          }
        }
        storage bus { type: redis }
        channelSource lifecycleBus { for: Lifecycle, use: bus }
        deployable salesApi { platform: node contexts: [Orders] channels: [lifecycleBus] port: 3000   serves: none
}
        deployable shipApi  { platform: node contexts: [Shipping] channels: [lifecycleBus] port: 3001   serves: none
}
      }
    `;
    const loom = await buildLoomModel(src); // throws on any validation error
    const wf = allContexts(loom)
      .find((c) => c.name === "Shipping")!
      .workflows.find((w) => w.name === "Fulfil")!;
    const starter = wf.creates.find((c) => c.triggerKind === "event")!;
    expect(starter.eventRef).toBe("OrderPlaced");
    expect(starter.correlation).toBeDefined();
    expect(await channelCodes(src)).toEqual([]);
  });

  it("surfaces the wiring in the AsyncAPI artifact (wiredBy)", async () => {
    const loom = await buildLoomModel(
      wiredSrc("channels: [lifecycleBus]", "channels: [lifecycleBus]"),
    );
    const yaml = renderAsyncApi(loom.systems[0]);
    expect(yaml).toContain('wiredBy: ["salesApi", "shipApi"]');
  });
});

// Every way a deployable's `channels:` can disagree with what it raises and
// listens to (docs/channels.md, "Listing errors").
describe("channel listing errors", () => {
  const drift = `
system D {
  subdomain S {
    context Sales has handlers {
      aggregate Order has crud { code: string
        operation place() { emit Placed { order: id }  emit Shipped { order: id } } }
      published event Placed { order: Order id }
      published event Shipped { order: Order id }
      published event Lost { order: Order id }
      channel A { carries: [Placed]  delivery: queue  retention: work }
      channel B { carries: [Placed]  delivery: broadcast  retention: log }
      channel C { carries: [Shipped]  delivery: queue  retention: work }
      aggregate Spare has crud { x: int  operation lose(o: Order id) { emit Lost { order: o } } }
    }
    context Billing {
      workflow Invoice { o: Sales.Order id  create(e: Sales.Placed) by e.order { o := e.order }  on(x: Sales.Lost) by x.order { o := x.order } }
      workflow Bad { o: Sales.Order id  create(e: Sales.Shipped) { o := e.order } }
    }
  }
  api X has routes(of: S)
  storage pg { type: postgres }
  storage bus { type: rabbitmq }
  storage k { type: kafka }
  resource s1 { for: Sales, kind: state, use: pg }
  resource s2 { for: Billing, kind: state, use: pg }
  channelSource a { for: A, use: bus }
  channelSource b { for: B, use: k }
  channelSource c { for: C, use: bus }
  deployable sales { platform: node, contexts: [Sales], resources: [s1], serves: X, port: 4000 }
  deployable bill { platform: node, contexts: [Billing], resources: [s2], port: 4001, serves: none, channels: [a, b] }
  deployable idle { platform: node, contexts: [Billing], resources: [s2], port: 4002, serves: none, channels: [c, a] }
}
`;

  it("reports each mismatch on the deployable that has it", async () => {
    const found = validateLoomModel(await buildLoomModel(drift))
      .filter((d) => /loom\.(channel-|deployable-channel|workflow-event-create)/.test(d.code ?? ""))
      .map((d) => `${d.code} ${d.source}`)
      .sort();
    expect(found).toEqual([
      "loom.channel-consumer-unwired D/bill",
      "loom.channel-consumer-unwired D/idle",
      "loom.channel-duplicate-carrier D/bill",
      "loom.channel-producer-unlisted D/sales",
      "loom.channel-producer-unlisted D/sales",
      "loom.channel-producer-unlisted D/sales",
      "loom.deployable-channel-unrelated D/idle",
      "loom.workflow-event-create-without-by Billing/Bad",
    ]);
  });

  it("refuses a channel whose publisher and consumer meet at no one broker", async () => {
    const two = (sales: string, bill: string) =>
      drift
        .replace(
          "storage k { type: kafka }",
          "storage k { type: kafka }\n  storage bus2 { type: rabbitmq }",
        )
        .replace("channelSource b {", "channelSource a2 { for: A, use: bus2 }\n  channelSource b {")
        .replace("serves: X, port: 4000 }", `serves: X, port: 4000, channels: [${sales}, c] }`)
        .replace("channels: [a, b] }", `channels: [${bill}] }`)
        .replace("channels: [c, a] }", "channels: [c] }");
    const found = async (src: string) =>
      validateLoomModel(await buildLoomModel(src))
        .filter((d) => d.code === "loom.channel-two-brokers")
        .map((d) => d.source);
    expect(await found(two("a", "a2"))).toEqual(["Sales/A"]);
    expect(await found(two("a, a2", "a2"))).toEqual(["Sales/A"]);
    expect(await found(two("a2", "a2"))).toEqual([]);
  });

  it("lets the browser backplane sit beside the durable channel of one event", async () => {
    const backplane = drift
      .replace("delivery: broadcast  retention: log", "delivery: broadcast  retention: ephemeral")
      .replace("storage k { type: kafka }", "storage k { type: redis }");
    const codes = validateLoomModel(await buildLoomModel(backplane)).map((d) => d.code);
    expect(codes).not.toContain("loom.channel-duplicate-carrier");
  });

  it("does not exempt the backplane beside a second ephemeral channel", async () => {
    const two = drift
      .replace("delivery: queue  retention: work", "delivery: queue  retention: ephemeral")
      .replace("delivery: broadcast  retention: log", "delivery: broadcast  retention: ephemeral")
      .replace("storage k { type: kafka }", "storage k { type: redis }");
    const codes = validateLoomModel(await buildLoomModel(two)).map((d) => d.code);
    expect(codes).toContain("loom.channel-duplicate-carrier");
  });
});
