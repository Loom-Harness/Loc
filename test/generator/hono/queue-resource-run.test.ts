// The generated client of a `kind: queue` resource on RabbitMQ, run against a fake
// amqplib: a broker that drops the connection must not end the process, and a call
// that resolved has stored its message.  Only a booted broker shows either otherwise.

import { EventEmitter } from "node:events";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

type Confirm = (err: unknown) => void;

function fakeAmqp() {
  const broker = {
    up: true,
    connections: [] as EventEmitter[],
    confirm: (done: Confirm): void => done(null),
  };
  const connect = async () => {
    if (!broker.up) throw new Error("ECONNREFUSED");
    const send = (...args: unknown[]) => broker.confirm(args.at(-1) as Confirm);
    const channel = Object.assign(new EventEmitter(), {
      assertQueue: async () => ({ messageCount: 0, consumerCount: 0 }),
      assertExchange: async () => ({}),
      sendToQueue: send,
      publish: send,
    });
    const conn = Object.assign(new EventEmitter(), {
      createConfirmChannel: async () => channel,
      close: async () => {},
    });
    broker.connections.push(conn);
    return conn;
  };
  return { broker, connect };
}

const SOURCE = `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { label: string }
    command Queue { label: string }
    commandHandler Queue(cmd: Queue): int { jobs.enqueue(cmd.label)  return 1 }
  } }
  api A has routes(of: D) { route POST "/queue" send C.Queue }
  storage primary { type: postgres }
  storage mq { type: rabbitmq }
  resource cState { for: C, kind: state, use: primary }
  resource jobs { for: C, kind: queue, use: mq }
  deployable d { platform: node, contexts: [C], dataSources: [cState, jobs], serves: A, port: 3000 }
}`;

async function client(connect: unknown): Promise<{ enqueue(message: unknown): Promise<void> }> {
  const files = await generateSystemFiles(SOURCE);
  const source = files.get("d/platform/resources/rabbitmq.ts")!.replace(/^import [^;]*;$/gm, "");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const upstreamCall = (_resource: string, _verb: string, run: () => unknown) => run();
  new Function("exports", "amqp", "upstreamCall", js)(exports, { connect }, upstreamCall);
  return { enqueue: exports.jobs$enqueue as (message: unknown) => Promise<void> };
}

describe("node queue resource on rabbitmq", () => {
  it("outlives a dropped connection and dials again", async () => {
    const { broker, connect } = fakeAmqp();
    const jobs = await client(connect);
    await jobs.enqueue("a");
    await jobs.enqueue("b");
    expect(broker.connections).toHaveLength(1);

    // An `error` nobody listens for is thrown.
    broker.up = false;
    broker.connections[0]!.emit("error", new Error("Unexpected close"));
    broker.connections[0]!.emit("close");
    await expect(jobs.enqueue("c")).rejects.toThrow("ECONNREFUSED");

    broker.up = true;
    await jobs.enqueue("d");
    expect(broker.connections).toHaveLength(2);
  });

  it("fails a call whose message the broker does not hold", async () => {
    const { broker, connect } = fakeAmqp();
    broker.confirm = (done) => done(new Error("channel closed"));
    await expect((await client(connect)).enqueue("a")).rejects.toThrow("channel closed");
  });
});
