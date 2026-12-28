// The generated Kafka transport, run against a fake kafkajs: a broker that is down when
// the app starts must leave neither the producer nor a consumer without a connection for
// good.  Only a broker that comes up late shows this otherwise.
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const SOURCE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud { status: string }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: log }
      workflow Note { orderId: Order id  create(p: OrderPlaced) by p.order { } }
    }
  }
  storage primary { type: postgres }
  storage bus { type: kafka }
  resource state { for: Orders, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable api { platform: node contexts: [Orders] dataSources: [state] channels: [lifecycleBus] port: 3000 serves: none }
}
`;

type Each = (at: { message: { value: Buffer; key: null } }) => Promise<void>;
type Crash = (event: { payload: { restart: boolean } }) => void;

/** One broker, up or down. */
function fakeKafka() {
  const broker = {
    up: true,
    joinMs: 0,
    sent: [] as string[],
    consumers: [] as { each: Each; crash: Crash; gone: boolean }[],
  };
  const dial = async () => {
    if (!broker.up) throw new Error("connect ECONNREFUSED");
  };
  class Kafka {
    producer = () => ({
      connect: dial,
      send: async (o: { topic: string }) => void broker.sent.push(o.topic),
      disconnect: async () => {},
    });
    admin = () => ({ connect: dial, createTopics: async () => {}, disconnect: async () => {} });
    consumer = () => {
      const own = { each: (async () => {}) as Each, crash: (() => {}) as Crash, gone: false };
      return {
        events: { CRASH: "consumer.crash" },
        on: (_event: string, fn: Crash) => {
          own.crash = fn;
        },
        connect: dial,
        subscribe: async () => {},
        run: async (o: { eachMessage: Each }) => {
          if (broker.joinMs > 0) await new Promise((r) => setTimeout(r, broker.joinMs));
          own.each = o.eachMessage;
          broker.consumers.push(own);
        },
        stop: async () => {},
        disconnect: async () => {
          own.gone = true;
        },
      };
    };
  }
  return { broker, Kafka };
}

async function transportOver(Kafka: unknown) {
  const files = await generateSystemFiles(SOURCE);
  const [, source] = [...files].find(([p]) => p.endsWith("channels.ts") && p.startsWith("api/"))!;
  const from = source.indexOf("export function createKafkaTransport");
  const to = source.indexOf("\n}\n", from) + 3;
  const code = ts.transpileModule(source.slice(from, to).replace("export ", ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const create = new Function(
    "Kafka",
    "logLevel",
    "baseLogger",
    `${code}\nreturn createKafkaTransport;`,
  )(Kafka, { NOTHING: 0 }, { info: () => {}, warn: () => {} });
  return create("kafka://broker:9092");
}

const message = { message: { value: Buffer.from("{}"), key: null } };

describe("kafka transport: a broker that is down when the app starts", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is dialled again by the next publish", async () => {
    const { broker, Kafka } = fakeKafka();
    const transport = await transportOver(Kafka);
    broker.up = false;
    await expect(transport.publish("orders", {})).rejects.toThrow("ECONNREFUSED");
    broker.up = true;
    await transport.publish("orders", {});
    expect(broker.sent).toEqual(["orders"]);
  });

  it("holds up no start, and is subscribed to once it is there", async () => {
    const { broker, Kafka } = fakeKafka();
    const transport = await transportOver(Kafka);
    const seen: unknown[] = [];
    broker.up = false;
    const subscribed = transport.subscribe("orders", "api", async (e: unknown) => {
      seen.push(e);
    });
    await vi.advanceTimersByTimeAsync(0);
    await subscribed;
    expect(broker.consumers).toHaveLength(0);
    broker.up = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(broker.consumers).toHaveLength(1);
    await broker.consumers[0]!.each(message);
    expect(seen).toEqual([{}]);
    await transport.close();
  });

  it("holds up the start while a healthy broker is slow to let it join", async () => {
    const { broker, Kafka } = fakeKafka();
    const transport = await transportOver(Kafka);
    broker.joinMs = 20_000;
    let started = false;
    void transport
      .subscribe("orders", "api", async () => {})
      .then(() => {
        started = true;
      });
    await vi.advanceTimersByTimeAsync(19_000);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started).toBe(true);
    expect(broker.consumers).toHaveLength(1);
  });

  it("starts after a minute when the broker does not answer at all", async () => {
    const { broker, Kafka } = fakeKafka();
    const transport = await transportOver(Kafka);
    broker.joinMs = 3_600_000;
    let started = false;
    void transport
      .subscribe("orders", "api", async () => {})
      .then(() => {
        started = true;
      });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toBe(true);
  });

  it("replaces a consumer that kafkajs has given up, and only that one", async () => {
    const { broker, Kafka } = fakeKafka();
    const transport = await transportOver(Kafka);
    await transport.subscribe("orders", "api", async () => {});
    broker.consumers[0]!.crash({ payload: { restart: true } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(broker.consumers).toHaveLength(1);
    broker.consumers[0]!.crash({ payload: { restart: false } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(broker.consumers).toHaveLength(2);
    expect(broker.consumers.map((c) => c.gone)).toEqual([true, false]);
  });

  it("is left alone once the app stops", async () => {
    const { broker, Kafka } = fakeKafka();
    const transport = await transportOver(Kafka);
    broker.up = false;
    const subscribed = transport.subscribe("orders", "api", async () => {});
    await vi.advanceTimersByTimeAsync(0);
    await subscribed;
    await transport.close();
    broker.up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(broker.consumers).toHaveLength(0);
  });
});
