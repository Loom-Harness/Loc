// The generated RabbitMQ transport, run against a fake amqplib: a consume
// callback runs in the async context its connection was dialled in, so a
// re-dial by a caller (the outbox relay, inside its transaction) must not
// carry that caller's context into the consumer; and a publish is done once the
// broker has confirmed it, not once it is written.  Only a booted broker shows
// either otherwise.

import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RABBIT_CONFIRM_TIMEOUT_MS } from "../../src/generator/_channels/delivery-policy.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { databaseAway, envelopeIn, kitDatabase } from "../_helpers/kit-database.js";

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
  deployable api { platform: node contexts: [Orders] resources: [state] channels: [lifecycleBus] port: 3000 serves: none }
}
`;

type Deliver = (msg: unknown) => void;
type Confirm = (err: unknown) => void;
type Sent = { messageId?: string; mandatory?: boolean };

/** One broker: it can be down, and it hands each connection's consume
 *  callbacks back to the test, run in that connection's async context. */
function fakeAmqp() {
  const broker = {
    up: true,
    dials: 0,
    drop: () => {},
    deliver: undefined as Deliver | undefined,
    /** What becomes of a published message; confirmed at once unless a test says so. */
    confirm: (done: Confirm): void => done(null),
    settled: [] as string[],
    /** Consumers attached so far. */
    attached: 0,
    /** Close the channel alone; its connection lives on. */
    closeChannel: () => {},
    /** The queues there are, and whether this service may declare one. */
    queues: new Set<string>(),
    /** Every queue a client declared, in order. */
    declared: [] as string[],
    mayDeclare: true,
    /** Messages an exchange had a queue for. */
    kept: 0,
    /** What a declare does. */
    declare: async (): Promise<unknown> => ({}),
  };
  const connect = async () => {
    broker.dials++;
    if (!broker.up) throw new Error("ECONNREFUSED");
    const socket = new AsyncResource("socket");
    let sendBack: (msg: unknown) => void = () => {};
    const channel = new Proxy(
      {
        on: (event: string, fn: (msg?: unknown) => void) => {
          if (event === "close") broker.closeChannel = fn;
          if (event === "return") sendBack = fn;
        },
        assertExchange: () => broker.declare(),
        checkQueue: async (queue: string) => {
          if (!broker.queues.has(queue)) throw Object.assign(new Error("NOT_FOUND"), { code: 404 });
        },
        assertQueue: async (queue: string) => {
          broker.declared.push(queue);
          if (!broker.mayDeclare) throw Object.assign(new Error("ACCESS_REFUSED"), { code: 403 });
          broker.queues.add(queue);
        },
        publish: (_ex: string, _key: string, _body: Buffer, options: Sent, done: Confirm) => {
          if (broker.queues.has(QUEUE)) broker.kept++;
          else if (options.mandatory) sendBack({ properties: options });
          broker.confirm(done);
        },
        ack: () => broker.settled.push("ack"),
        nack: (_msg: unknown, _all: boolean, requeue: boolean) =>
          broker.settled.push(requeue ? "back to the queue" : "dead letter"),
        consume: async (_queue: string, cb: Deliver) => {
          broker.attached++;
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
      createConfirmChannel: async () => channel,
      createChannel: async () => channel,
      close: async () => {},
    };
  };
  return { broker, connect };
}

/** The consumer's queue on the model's one channel. */
const QUEUE = "acme.Orders.Lifecycle.api";
const ADDRESS = "acme.Orders.Lifecycle";

const awaitedIn = (source: string): unknown =>
  JSON.parse(/const AWAITED_QUEUES[^=]*= (.*);/.exec(source)![1]!);

/** The generated transport over the fake broker. */
async function transportOver(connect: unknown) {
  const files = await generateSystemFiles(SOURCE);
  const [, source] = [...files].find(([p]) => p.endsWith("channels.ts") && p.startsWith("api/"))!;
  const from = source.indexOf("export function createRabbitTransport");
  const to = source.indexOf("\n}\n", from) + 3;
  const unrouted = source.indexOf("export class UnroutedEventError");
  const body =
    source.slice(unrouted, source.indexOf("\n}\n", unrouted) + 3) + source.slice(from, to);
  const code = ts.transpileModule(body.replaceAll("export ", ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const create = new Function(
    "amqp",
    "AsyncLocalStorage",
    "baseLogger",
    "CHANNEL_MAX_ATTEMPTS",
    "AWAITED_QUEUES",
    "awaitDatabase",
    "loggedText",
    "envelopeIn",
    `${code}\nreturn createRabbitTransport;`,
  )(
    { connect },
    AsyncLocalStorage,
    { info: () => {}, warn: () => {} },
    5,
    awaitedIn(source),
    (await kitDatabase()).awaitDatabase,
    (await kitDatabase()).loggedText,
    envelopeIn,
  );
  return create("amqp://broker");
}

describe("rabbitmq transport: the consumer's async context after a re-dial", () => {
  it("is the one it had at boot, whoever dialled", async () => {
    const { broker, connect } = fakeAmqp();
    const caller = new AsyncLocalStorage<string>();
    const transport = await transportOver(connect);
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

describe("rabbitmq transport: a message the broker has not confirmed", () => {
  afterEach(() => void vi.useRealTimers());
  const message = { content: Buffer.from("{}"), properties: { headers: {} } };

  it("is not published yet", async () => {
    const { broker, connect } = fakeAmqp();
    let confirm: Confirm | undefined;
    broker.confirm = (done) => {
      confirm = done;
    };
    const transport = await transportOver(connect);
    let done = false;
    const published = transport.publish("orders", {}).then(() => {
      done = true;
    });
    await expect.poll(() => confirm).toBeDefined();
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    confirm!(null);
    await published;
    expect(done).toBe(true);
  });

  it("fails the publish when the broker dies or never answers", async () => {
    const { broker, connect } = fakeAmqp();
    broker.confirm = (done) => done(new Error("channel closed"));
    const transport = await transportOver(connect);
    await expect(transport.publish("orders", {})).rejects.toThrow("channel closed");
    vi.useFakeTimers();
    broker.confirm = () => {};
    const silent = expect(transport.publish("orders", {})).rejects.toThrow("did not confirm");
    await vi.advanceTimersByTimeAsync(RABBIT_CONFIRM_TIMEOUT_MS);
    await silent;
  });

  it("leaves the original with the broker when a retry's copy is not held", async () => {
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    await transport.subscribe("orders", "api", async () => {
      throw new Error("the listener failed");
    });
    broker.deliver!(message);
    await expect.poll(() => broker.settled).toEqual(["ack"]);
    broker.settled = [];
    broker.confirm = (done) => done(new Error("channel closed"));
    broker.deliver!(message);
    await expect.poll(() => broker.settled).toEqual(["back to the queue"]);
  });
});

describe("rabbitmq transport: a consumer whose database is away", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const message = { content: Buffer.from("{}"), properties: { headers: {} } };

  it("keeps the message, however long that takes, and acknowledges it once it is applied", async () => {
    const away = await databaseAway();
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    let up = false;
    const ran: unknown[] = [];
    await transport.subscribe(ADDRESS, QUEUE, async (_e: unknown, again: boolean) => {
      ran.push(again);
      if (!up) throw away;
    });
    broker.deliver!(message);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(broker.settled).toEqual([]);
    // No copy with an attempt spent on it went to the retry route.
    expect(broker.kept).toBe(0);
    up = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(broker.settled).toEqual(["ack"]);
    expect(ran.slice(0, 2)).toEqual([false, true]);
  });

  it("still sends a message that fails for a reason of its own to the retry route", async () => {
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    await transport.subscribe(ADDRESS, QUEUE, async () => {
      throw new Error("the listener failed");
    });
    broker.deliver!(message);
    await vi.advanceTimersByTimeAsync(0);
    expect([broker.kept, broker.settled]).toEqual([1, ["ack"]]);
  });

  it("lets the message go when its channel closes: the broker hands it out again", async () => {
    const away = await databaseAway();
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    let ran = 0;
    await transport.subscribe(ADDRESS, QUEUE, async () => {
      ran++;
      throw away;
    });
    broker.deliver!(message);
    await vi.advanceTimersByTimeAsync(0);
    broker.closeChannel();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ran).toBe(1);
    expect(broker.settled).toEqual([]);
  });
});

describe("rabbitmq transport: an event whose consumer has never run", () => {
  it("is held by the consumer's queue, which the publisher declares", async () => {
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    await transport.publish(ADDRESS, {});
    expect(broker.kept).toBe(1);
  });

  it("needs no right to declare a queue that is there", async () => {
    const { broker, connect } = fakeAmqp();
    broker.mayDeclare = false;
    broker.queues.add(QUEUE);
    const transport = await transportOver(connect);
    await transport.publish(ADDRESS, {});
    expect(broker.kept).toBe(1);
  });

  it("is not published while the queue is missing and may not be declared", async () => {
    const { broker, connect } = fakeAmqp();
    broker.mayDeclare = false;
    const transport = await transportOver(connect);
    await expect(transport.publish(ADDRESS, { id: "1" })).rejects.toMatchObject({
      name: "UnroutedEventError",
      message: `no queue is bound to ${ADDRESS}`,
    });
    // Its queue is there by the next try.
    broker.queues.add(QUEUE);
    await transport.publish(ADDRESS, { id: "1" });
    expect(broker.kept).toBe(1);
  });

  it("awaits nobody on a channel that keeps nothing for a new consumer", async () => {
    const source = async (s: string) =>
      [...(await generateSystemFiles(s))].find(([p]) => /^api\/.*channels\.ts$/.test(p))![1];
    expect(awaitedIn(await source(SOURCE))).toEqual({ [ADDRESS]: [QUEUE] });
    const lossy = SOURCE.replace(
      "delivery: queue  retention: work",
      "delivery: queue  retention: ephemeral",
    );
    expect(awaitedIn(await source(lossy))).toEqual({});
  });
});

describe("rabbitmq transport: a consumer's queue", () => {
  it("is declared when the broker has none, and used as it is when it has", async () => {
    for (const there of [false, true]) {
      const { broker, connect } = fakeAmqp();
      if (there) broker.queues.add(QUEUE);
      const transport = await transportOver(connect);
      await transport.subscribe(ADDRESS, QUEUE, async () => {});
      expect(broker.attached).toBe(1);
      expect(broker.declared.includes(QUEUE)).toBe(!there);
    }
  });
});

describe("rabbitmq transport: what else can go wrong with a broker", () => {
  afterEach(() => void vi.useRealTimers());

  it("replaces a channel that closed alone, for publishing and for consuming", async () => {
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    let heard = 0;
    await transport.subscribe("orders", "api", async () => void heard++);
    expect([broker.dials, broker.attached]).toEqual([1, 1]);
    broker.closeChannel();
    await expect.poll(() => broker.attached).toBe(2);
    await transport.publish("orders", {});
    broker.deliver!({ content: Buffer.from("{}"), properties: { headers: {} } });
    await expect.poll(() => heard).toBe(1);
    expect(broker.dials).toBe(2);
  });

  it("gives a publish up when the broker hangs before it", async () => {
    vi.useFakeTimers();
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    broker.declare = () => new Promise(() => {});
    const hung = expect(transport.publish("orders", {})).rejects.toThrow("did not confirm");
    await vi.advanceTimersByTimeAsync(RABBIT_CONFIRM_TIMEOUT_MS);
    await hung;
  });

  it("starts without the broker and attaches each consumer once when it is there", async () => {
    vi.useFakeTimers();
    const { broker, connect } = fakeAmqp();
    const transport = await transportOver(connect);
    broker.up = false;
    await transport.subscribe("orders", "api", async () => {});
    await vi.advanceTimersByTimeAsync(100);
    expect(broker.attached).toBe(0);
    broker.up = true;
    // Between two dials: the next one attaches both.
    await transport.subscribe("bills", "api", async () => {});
    await vi.advanceTimersByTimeAsync(5_000);
    expect(broker.attached).toBe(2);
  });
});
