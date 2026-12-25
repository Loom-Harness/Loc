// The generated RabbitMQ transport, run against a fake amqplib: a consume
// callback runs in the async context its connection was dialled in, so a
// re-dial by a caller (the outbox relay, inside its transaction) must not
// carry that caller's context into the consumer.  Only a booted broker
// shows this otherwise.

import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const SOURCE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud { status: string }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: work }
      workflow Note { orderId: Order id  create(p: OrderPlaced) by p.order { } }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource state { for: Orders, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable api { platform: node contexts: [Orders] dataSources: [state] channels: [lifecycleBus] port: 3000 serves: none }
}
`;

type Deliver = (msg: unknown) => void;

/** One broker: it can be down, and it hands each connection's consume
 *  callbacks back to the test, run in that connection's async context. */
function fakeAmqp() {
  const broker = { up: true, dials: 0, drop: () => {}, deliver: undefined as Deliver | undefined };
  const connect = async () => {
    broker.dials++;
    if (!broker.up) throw new Error("ECONNREFUSED");
    const socket = new AsyncResource("socket");
    const channel = new Proxy(
      {
        on: () => {},
        consume: async (_queue: string, cb: Deliver) => {
          broker.deliver = (msg) => socket.runInAsyncScope(cb, undefined, msg);
          return { consumerTag: "t" };
        },
      } as Record<string, unknown>,
      { get: (t, k) => (k === "then" ? undefined : (t[k as string] ?? (async () => ({})))) },
    );
    return {
      on: (event: string, fn: () => void) => {
        if (event === "close") broker.drop = fn;
      },
      createChannel: async () => channel,
      close: async () => {},
    };
  };
  return { broker, connect };
}

describe("rabbitmq transport: the consumer's async context after a re-dial", () => {
  it("is the one it had at boot, whoever dialled", async () => {
    const files = await generateSystemFiles(SOURCE);
    const [, source] = [...files].find(([p]) => p.endsWith("channels.ts") && p.startsWith("api/"))!;
    const from = source.indexOf("export function createRabbitTransport");
    const to = source.indexOf("\n}\n", from) + 3;
    const code = ts.transpileModule(source.slice(from, to).replace("export ", ""), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const { broker, connect } = fakeAmqp();
    const create = new Function(
      "amqp",
      "AsyncLocalStorage",
      "baseLogger",
      "CHANNEL_MAX_ATTEMPTS",
      `${code}\nreturn createRabbitTransport;`,
    )({ connect }, AsyncLocalStorage, { info: () => {}, warn: () => {} }, 5);

    const caller = new AsyncLocalStorage<string>();
    const transport = create("amqp://broker");
    const seen: (string | undefined)[] = [];
    await transport.subscribe("orders", "api", async () => {
      seen.push(caller.getStore());
    });
    const envelope = { content: Buffer.from("{}"), properties: { headers: {} } };

    // The broker drops and stays down while the first re-dial fails; then a
    // publisher inside its transaction reaches it first.
    broker.up = false;
    broker.drop();
    await new Promise((r) => setTimeout(r, 50));
    broker.up = true;
    broker.deliver = undefined;
    await caller.run("transaction", () => transport.publish("orders", {}));
    await expect.poll(() => broker.deliver, { timeout: 5000 }).toBeDefined();
    broker.deliver!(envelope);
    await expect.poll(() => seen.length).toBe(1);
    expect(seen).toEqual([undefined]);
    await transport.close();
  });
});
