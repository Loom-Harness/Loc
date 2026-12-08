// M-T4.4 slice 2b — Redis/Valkey broker transport on the Python (FastAPI)
// backend, mirroring the Hono pins in ../channels-transport.test.ts.
//
// A python deployable that wires a redis-bound `broadcast`/`ephemeral`
// channelSource via `channels:` gets: the generated `app/channels.py`
// transport module (CloudEvents envelope codec + redis.asyncio driver +
// publish half of the tee + consumer loop), the ChannelTeeDispatcher inside
// `make_dispatcher`, the lifespan boot wiring, and the wiring-gated `redis`
// dep.  The cross-deployable half: a consumer that does not host the
// channel's owning context still gets the foreign event dataclass, its id
// brand, and the dispatcher routing.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { pyFile } from "../../_helpers/python-layout.js";

const FIXTURE = `
system Acme {
  subdomain Sales {
    context Orders {
      aggregate Order { customerId: string }
      repository Orders for Order {}
      published event OrderPlaced { orderId: Order id }
      channel Lifecycle { carries: OrderPlaced }
      workflow placeOrder {
        orderId: Order id
        create(orderId: Order id) {
          emit OrderPlaced { orderId: orderId }
        }
      }
    }
    context Shipping {
      aggregate Shipment { orderRef: string }
      repository Shipments for Shipment {}
      workflow Fulfil {
        orderId: Orders.Order id
        create(orderId: Orders.Order id) { }
        on(e: Orders.OrderPlaced) by e.orderId {
          let s = Shipment.create(orderRef: "from-broker")
        }
      }
    }
  }
  storage primary { type: postgres }
  storage bus { type: redis }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: python contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000 }
  deployable shipApi  { platform: python contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001 }
}
`;

describe("redis broker transport — python leg (M-T4.4 slice 2b)", () => {
  it("emits the transport module on both wired deployables", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const mod = pyFile(files, `${dep}/app/channels.py`);
      expect(mod, `${dep}/app/channels.py`).toBeDefined();
      expect(mod).toContain('"channel": address,');
      expect(mod).toContain('"address": "acme.Orders.Lifecycle"');
      expect(mod).toContain('"env_var": "CHANNEL_LIFECYCLE_BUS_URL"');
      expect(mod).toContain("class RedisChannelTransport:");
      expect(mod).toContain("async def publish_event(event: DomainEvent) -> bool:");
      expect(files.get(`${dep}/pyproject.toml`)).toContain('"redis==');
    }
  });

  it("wraps make_dispatcher in the tee on both; the consumer loop only where reactors live", async () => {
    const files = await generateSystemFiles(FIXTURE);
    for (const dep of ["sales_api", "ship_api"]) {
      const dispatch = pyFile(files, `${dep}/app/dispatch.py`) ?? "";
      expect(dispatch).toContain("class ChannelTeeDispatcher:");
      expect(dispatch).toContain("return PostCommitDispatcher(ChannelTeeDispatcher(");
      const main = pyFile(files, `${dep}/app/main.py`) ?? "";
      expect(main).toContain("init_channel_transports()");
      expect(main).toContain("await close_channel_transports()");
    }
    // salesApi is a pure producer (no hosted reactor): its dispatch.py is the
    // tee over the Noop, and no consumer loop starts.  The broadcast channel
    // also makes its events UI-observable, so the realtime tee sits inside
    // the broker tee (channels.md Part I).
    const producerDispatch = pyFile(files, "sales_api/app/dispatch.py") ?? "";
    expect(producerDispatch).toContain(
      "ChannelTeeDispatcher(RealtimeDispatcher(NoopDomainEventDispatcher()))",
    );
    expect(pyFile(files, "sales_api/app/main.py")).not.toContain("start_channel_consumers");
    expect(pyFile(files, "sales_api/app/channels.py")).not.toContain("_run_channel_consumers");
    // shipApi hosts the Fulfil reactor: the consumer loop starts at boot and
    // dispatches into the same in-process dispatcher local reactors use.
    expect(pyFile(files, "ship_api/app/main.py")).toContain(
      "_channel_consumers = await start_channel_consumers()",
    );
    expect(pyFile(files, "ship_api/app/channels.py")).toContain(
      "InProcessDispatcher(session).dispatch(event)",
    );
  });

  it("finishes subscribing before the lifespan starts serving", async () => {
    // The readiness race: uvicorn starts accepting requests — and /ready
    // answers 200 — the moment the lifespan reaches `yield`.  A consumer
    // still subscribing at that point silently drops every envelope
    // published into the window, and redis pub/sub cannot replay them, so
    // no consumer-side timeout recovers the loss.  The starter must
    // therefore be awaitable and must not return until every binding is
    // subscribed.
    const files = await generateSystemFiles(FIXTURE);
    const channels = pyFile(files, "ship_api/app/channels.py") ?? "";
    const main = pyFile(files, "ship_api/app/main.py") ?? "";

    expect(channels).toContain('async def start_channel_consumers() -> "asyncio.Task[None]":');
    expect(main).toContain("await start_channel_consumers()");

    // The gate itself: the subscribe loop sets the event, and the starter
    // blocks on it before handing the task back.
    const subscribeAt = channels.indexOf("await transport.subscribe(");
    const setAt = channels.indexOf("_subscribed.set()");
    expect(subscribeAt, "the subscribe call must precede the readiness signal").toBeGreaterThan(-1);
    expect(setAt).toBeGreaterThan(subscribeAt);
    expect(channels).toContain("_subscribed.wait()");
    expect(channels).toContain("return_when=asyncio.FIRST_COMPLETED");
    // A subscribe that raises must surface at boot rather than hanging the
    // lifespan on an event nothing will ever set.
    expect(channels).toContain("task.result()");
  });

  it("keeps the redis subscriber alive across a broker restart: read inside the try, back off, resubscribe", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const channels = pyFile(files, "ship_api/app/channels.py") ?? "";
    const loop = channels.slice(channels.indexOf("    _subscribed.set()"));
    // The read is guarded: its failure is logged, backed off (capped), and the
    // pub/sub connection is rebuilt and resubscribed instead of ending the task.
    const tryAt = loop.indexOf(
      "            try:\n                message = await transport.get_message(",
    );
    expect(tryAt, "get_message must sit inside a try").toBeGreaterThan(-1);
    expect(loop).toContain("backoff = min(backoff * 2, 30.0)");
    expect(loop).toContain("await asyncio.sleep(backoff)");
    expect(loop).toContain("await transport.resubscribe()");
    expect(channels).toContain("    async def resubscribe(self) -> None:");
    expect(channels).toContain("self._addresses.extend(addresses)");
    // Cancellation is not swallowed: only `Exception` is caught.
    expect(loop).not.toContain("BaseException");
  });

  it("gives the consumer the foreign event vocabulary and reactor routing", async () => {
    const files = await generateSystemFiles(FIXTURE);
    // shipApi does NOT host Orders, yet consumes OrderPlaced via the wired
    // channel: the event dataclass + id brand + dispatch arm must all exist.
    expect(pyFile(files, "ship_api/app/domain/events.py")).toContain("class OrderPlaced:");
    expect(pyFile(files, "ship_api/app/domain/ids.py")).toContain(
      'OrderId = NewType("OrderId", str)',
    );
    expect(pyFile(files, "ship_api/app/dispatch.py")).toContain("isinstance(event, OrderPlaced)");
  });

  it("provisions the Valkey sidecar and injects the broker URL in compose", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const compose = files.get("docker-compose.yml") ?? "";
    expect(compose).toContain("image: valkey/valkey:8-alpine");
    expect(compose).toContain('CHANNEL_LIFECYCLE_BUS_URL: "redis://:dev-bus@bus:6379"');
  });

  it("keeps a channel-less python system free of transport artifacts", async () => {
    const bare = `
system Bare {
  subdomain S {
    context C {
      aggregate Item with crudish { name: string }
      repository Items for Item {}
    }
  }
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  deployable api { platform: python contexts: [C] dataSources: [cState] port: 3000 }
}
`;
    const files = await generateSystemFiles(bare);
    expect(pyFile(files, "api/app/channels.py")).toBeUndefined();
    expect(files.get("api/pyproject.toml")).not.toContain('"redis==');
    expect(pyFile(files, "api/app/main.py")).not.toContain("channel");
    expect(pyFile(files, "api/app/dispatch.py")).toBeUndefined();
  });
});
