// The channel plan's answers for a producer and a consumer deployable that
// share one durable rabbitmq channel, plus an unbound durable channel and an
// unbound ephemeral one on the producer.

import { describe, expect, it } from "vitest";
import {
  channelPlan,
  contextHasOutbox,
  deliversLocally,
  eventRoute,
} from "../../../src/ir/plan/index.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { theSystem } from "../../_helpers/system-view.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

const SOURCE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id }
          emit OrderAudited { order: id }
          emit OrderNoted { order: id }
        }
      }
      published event OrderPlaced { order: Order id }
      event OrderAudited { order: Order id }
      event OrderNoted { order: Order id }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: queue
        retention: work
      }
      channel Audit {
        carries: OrderAudited
        delivery: queue
        retention: work
      }
      channel Notices {
        carries: OrderNoted
        delivery: broadcast
        retention: ephemeral
      }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      aggregate Shipment is optimisticallyConcurrent, has crud {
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
      response ShipmentResponse { orderRef: Orders.Order id, status: string, rowVersion: int }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: node contexts: [Orders] resources: [ordersState] channels: [lifecycleBus] port: 3000   serves: none
}
  deployable shipApi  { platform: node contexts: [Shipping] resources: [shippingState] channels: [lifecycleBus] port: 3001   serves: none
}
}
`;

async function plans() {
  const loom = await buildLoomModel(SOURCE);
  const sys = theSystem(loom);
  const contexts = sys.subdomains.flatMap((d) => d.contexts);
  const planFor = (name: string) => {
    const deployable = sys.deployables.find((d) => d.name === name);
    if (!deployable) throw new Error(`no deployable ${name}`);
    return channelPlan(
      contexts.filter((c) => deployable.contextNames.includes(c.name)),
      { deployable, sys },
    );
  };
  return { producer: planFor("salesApi"), consumer: planFor("shipApi") };
}

describe("channelPlan", () => {
  it("routes each raised event by its channel's retention and binding", async () => {
    const { producer } = await plans();
    expect(eventRoute(producer, "OrderPlaced")).toBe("broker-outbox");
    // Durable, but nobody here listens and no broker carries it: it owes no row.
    expect(eventRoute(producer, "OrderAudited")).toBe("inline-local");
    expect([...producer.outboxEvents]).toEqual(["OrderPlaced"]);
    expect(eventRoute(producer, "OrderNoted")).toBe("inline-local");
    expect([...producer.hostedDurable].sort()).toEqual(["OrderAudited", "OrderPlaced"]);
    expect([...producer.durableBrokerEvents]).toEqual(["OrderPlaced"]);
    expect(producer.hasOutbox).toBe(true);
  });

  it("a deployable with durable events and no subscriber is the producer-only shape", async () => {
    const { producer } = await plans();
    expect(producer.subscriptions).toEqual([]);
    expect(producer.producerOnly).toBe(true);
    expect(producer.consumesFromBroker).toBe(false);
    expect(producer.foreignChannels).toEqual([]);
  });

  it("a consumer of a foreign durable channel queues it in an outbox of its own", async () => {
    const { consumer } = await plans();
    expect(consumer.foreignChannels.map((c) => [c.name, c.delivery, c.retention])).toEqual([
      ["Lifecycle", "queue", "work"],
    ]);
    expect([...consumer.foreignDurable]).toEqual(["OrderPlaced"]);
    expect(consumer.hostedDurable.size).toBe(0);
    expect([...consumer.queuedFromBroker]).toEqual(["OrderPlaced"]);
    expect(consumer.outboxEvents.size).toBe(0);
    expect([consumer.hasOutbox, consumer.mapsOutbox]).toEqual([true, true]);
    expect(consumer.consumesFromBroker).toBe(true);
    expect([...consumer.brokerConsumedEvents]).toEqual(["OrderPlaced"]);
    expect([...consumer.dedupedEvents]).toEqual(["OrderPlaced"]);
    expect(consumer.subscriptions.map((s) => [s.event, s.channel, s.workflow])).toEqual([
      ["OrderPlaced", "Lifecycle", "Fulfil"],
    ]);
  });

  it("a broker-carried event leaves the in-process dispatcher", async () => {
    const { producer, consumer } = await plans();
    expect(deliversLocally(consumer, "OrderPlaced")).toBe(false);
    expect(deliversLocally(producer, "OrderAudited")).toBe(true);
  });

  it("one binding per channelSource", async () => {
    const { producer } = await plans();
    expect(producer.uniqueBindings.map((b) => b.csName)).toEqual(["lifecycleBus"]);
  });

  it("without a system nothing is wired and every route is local", async () => {
    const loom = await buildLoomModel(SOURCE);
    const all = loom.systems[0].subdomains.flatMap((d) => d.contexts);
    const plan = channelPlan(all);
    expect(plan.bindings).toEqual([]);
    expect(plan.hasOutbox).toBe(true);
    expect(eventRoute(plan, "OrderPlaced")).toBe("outbox-local");
    expect(eventRoute(plan, "OrderNoted")).toBe("inline-local");
  });

  it("a deployable that consumes nothing in-process and publishes nothing durable has no outbox", async () => {
    const loom = await buildLoomModel(SOURCE);
    const orders = loom.systems[0].subdomains[0].contexts;
    const plan = channelPlan(orders);
    expect(plan.hostedDurable.size).toBe(2);
    expect(plan.hasOutbox).toBe(false);
    expect(plan.outboxEvents.size).toBe(0);
    expect(eventRoute(plan, "OrderPlaced")).toBe("inline-local");
  });

  it("a node deployable without a listener left still runs the relay, and captures nothing", async () => {
    const source = SOURCE.replace(" channels: [lifecycleBus] port: 3000", " port: 3000");
    const sys = theSystem(await buildLoomModel(source));
    const deployable = sys.deployables.find((d) => d.name === "salesApi")!;
    const contexts = sys.subdomains.flatMap((d) => d.contexts);
    const plan = channelPlan(
      contexts.filter((c) => deployable.contextNames.includes(c.name)),
      { deployable, sys },
    );
    expect([plan.mapsOutbox, plan.hasOutbox, plan.outboxEvents.size]).toEqual([true, true, 0]);
    expect(eventRoute(plan, "OrderPlaced")).toBe("inline-local");
  });

  it("a projection fold over a broker-carried event makes the deployable a broker consumer", async () => {
    const loom = await buildLoomModel(corpusSourceFor("channels-broker-projection", "node"));
    const sys = theSystem(loom);
    const deployable = sys.deployables.find((d) => d.name === "shipApi");
    if (!deployable) throw new Error("no shipApi");
    const contexts = sys.subdomains
      .flatMap((d) => d.contexts)
      .filter((c) => deployable.contextNames.includes(c.name));
    const plan = channelPlan(contexts, { deployable, sys });
    expect(plan.subscriptions.every((s) => s.projection)).toBe(true);
    expect(plan.consumesFromBroker).toBe(true);
    expect([...plan.brokerConsumedEvents]).toEqual(["OrderPlaced"]);
  });

  describe("a listener of an event no channel carries", () => {
    const listenerSource = (platform: string) => `
system Acme {
  subdomain Sales {
    context Orders {
      response OrderResponse { status: string }
      response ShipmentResponse { orderRef: Order id  status: string }
      aggregate Order has crud {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id }
        }
      }
      event OrderPlaced { order: Order id }
      aggregate Shipment has crud {
        orderRef: Order id
        status: string
      }
      command CreateShipment { orderRef: Order id  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
        return o.id
      }

      workflow Fulfil {
        orderId: Order id
        create(p: OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api { platform: ${platform} contexts: [Orders] resources: [ordersState] port: 3000  serves: none }
}
`;

    async function planOn(platform: string) {
      const loom = await buildLoomModel(listenerSource(platform));
      const sys = theSystem(loom);
      const deployable = sys.deployables[0];
      const contexts = sys.subdomains.flatMap((d) => d.contexts);
      return channelPlan(contexts, { deployable, sys });
    }

    it("is delivered through the outbox on node", async () => {
      const plan = await planOn("node");
      expect(eventRoute(plan, "OrderPlaced")).toBe("outbox-local");
      expect([...plan.listenerDurable]).toEqual(["OrderPlaced"]);
      expect(plan.hasOutbox).toBe(true);
      expect(plan.receivesDurable).toBe(true);
      expect([...plan.dedupedEvents]).toEqual(["OrderPlaced"]);
    });

    it("keeps the inline at-most-once delivery on a frozen target", async () => {
      const plan = await planOn("dotnet");
      expect(eventRoute(plan, "OrderPlaced")).toBe("inline-local");
      expect(plan.listenerDurable.size).toBe(0);
      expect(plan.hasOutbox).toBe(false);
      expect(plan.dedupedEvents.size).toBe(0);
    });

    it("is a context's outbox on node only", async () => {
      const node = await buildLoomModel(listenerSource("node"));
      const frozen = await buildLoomModel(listenerSource("dotnet"));
      const ctxOf = (m: typeof node) => m.systems[0].subdomains[0].contexts[0];
      expect(contextHasOutbox(ctxOf(node), theSystem(node))).toBe(true);
      expect(contextHasOutbox(ctxOf(frozen), theSystem(frozen))).toBe(false);
    });
  });
  // Row 962 (docs/target-language.md section 5): an event carried only by
  // `retention: ephemeral` channels has at-most-once listeners, server-side
  // ones included; while any carrying channel is durable they stay durable.
  describe("a listener of an event a channel carries", () => {
    const carriedSource = (channels: string) => `
system Acme {
  subdomain Sales {
    context Orders {
      response OrderResponse { status: string }
      response ShipmentResponse { orderRef: Order id  status: string }
      aggregate Order has crud {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id }
        }
      }
      event OrderPlaced { order: Order id }
${channels}
      aggregate Shipment has crud {
        orderRef: Order id
        status: string
      }
      command CreateShipment { orderRef: Order id  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
        return o.id
      }

      workflow Fulfil {
        orderId: Order id
        create(p: OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api { platform: node contexts: [Orders] resources: [ordersState] port: 3000  serves: none }
}
`;

    async function planWith(channels: string) {
      const loom = await buildLoomModel(carriedSource(channels));
      const sys = theSystem(loom);
      const contexts = sys.subdomains.flatMap((d) => d.contexts);
      return { plan: channelPlan(contexts, { deployable: sys.deployables[0], sys }), sys };
    }

    it("is at-most-once when only ephemeral channels carry it", async () => {
      const { plan, sys } = await planWith(`
      channel Live { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
      channel Feed { carries: OrderPlaced  delivery: queue  retention: ephemeral }`);
      expect(eventRoute(plan, "OrderPlaced")).toBe("inline-local");
      expect(plan.listenerDurable.size).toBe(0);
      expect(plan.hostedDurable.size).toBe(0);
      expect(plan.hasOutbox).toBe(false);
      expect(plan.dedupedEvents.size).toBe(0);
      const ctx = sys.subdomains[0].contexts[0];
      expect(contextHasOutbox(ctx, sys)).toBe(false);
    });

    it("stays durable while a durable channel also carries it", async () => {
      for (const retention of ["work", "log"]) {
        const { plan } = await planWith(`
      channel Live { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
      channel Feed { carries: OrderPlaced  delivery: queue  retention: ${retention} }`);
        expect(eventRoute(plan, "OrderPlaced"), retention).toBe("outbox-local");
        expect([...plan.hostedDurable], retention).toEqual(["OrderPlaced"]);
        expect([...plan.dedupedEvents], retention).toEqual(["OrderPlaced"]);
      }
    });
  });
});
