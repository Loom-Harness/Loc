// A node consumer whose own database is away: the generated redis subscriber, run
// against a fake ioredis, and the consumer loop, run over a transport of the test's.
// (The RabbitMQ and Kafka drivers: `channels-{rabbit,kafka}-transport-run.test.ts`.)
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REDIS_HELD_MESSAGES } from "../../src/generator/_channels/delivery-policy.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { databaseAway, kitDatabase } from "../_helpers/kit-database.js";

const SOURCE = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud { status: string }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
      workflow Note { orderId: Order id  create(p: OrderPlaced) by p.order { } }
    }
  }
  storage primary { type: postgres }
  storage bus { type: redis }
  resource state { for: Orders, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable api { platform: node contexts: [Orders] resources: [state] channels: [lifecycleBus] port: 3000 serves: none }
}
`;
const ADDRESS = "acme.Orders.Lifecycle";

const generated = generateSystemFiles(SOURCE);
const file = async (path: string): Promise<string> => (await generated).get(`api/${path}`)!;

/** `names` out of the generated module, run over `scope`. */
async function run(names: string[], scope: Record<string, unknown>) {
  const source = await file("host/channels.ts");
  const parsed = ts.createSourceFile("channels.ts", source, ts.ScriptTarget.ES2022, true);
  const body = parsed.statements
    .filter((s) => !ts.isImportDeclaration(s))
    .map((s) => s.getText())
    .join("\n")
    .replaceAll(/^export /gm, "");
  const code = ts.transpileModule(body, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const given = { loggedText: (await kitDatabase()).loggedText, ...scope };
  return new Function(...Object.keys(given), `${code}\nreturn { ${names.join(", ")} };`)(
    ...Object.values(given),
  );
}

describe("a consumer whose database is away", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function redis() {
    const { awaitDatabase } = await kitDatabase();
    const lost: unknown[] = [];
    let hand: (address: string, message: string) => void = () => {};
    class Redis {
      on(event: string, fn: typeof hand) {
        if (event === "message") hand = fn;
      }
      once() {}
      async subscribe() {}
      async quit() {}
    }
    const warn = (line: { error: string }) => void lost.push(line.error);
    const { createRedisTransport } = await run(["createRedisTransport"], {
      Redis,
      awaitDatabase,
      baseLogger: { info: () => {}, warn },
    });
    return {
      transport: createRedisTransport("redis://bus"),
      lost: () => lost.filter((e) => String(e).includes("discarded")).length,
      publish: (id: number) => hand(ADDRESS, JSON.stringify({ id: String(id) })),
    };
  }

  it("holds what redis hands it, and applies it once the database is back", async () => {
    const away = await databaseAway();
    const { transport, publish, lost } = await redis();
    let up = false;
    const applied: string[] = [];
    await transport.subscribe(ADDRESS, null, async (e: { id: string }) => {
      if (!up) throw away;
      applied.push(e.id);
    });
    publish(1);
    publish(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(applied).toEqual([]);
    up = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(applied).toEqual(["1", "2"]);
    expect(lost()).toBe(0);
  });

  it("holds no more of them than the policy allows, and says which are lost", async () => {
    const away = await databaseAway();
    const { transport, publish, lost } = await redis();
    await transport.subscribe(ADDRESS, null, async () => {
      throw away;
    });
    for (let i = 0; i < REDIS_HELD_MESSAGES + 7; i++) publish(i);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(lost()).toBe(7);
    await transport.close();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(lost()).toBe(REDIS_HELD_MESSAGES + 7);
  });

  it("sends the browsers one frame of an event, however often its delivery runs", async () => {
    const { startChannelConsumers } = await run(["startChannelConsumers"], {
      baseLogger: { info: () => {}, warn: () => {}, error: () => {} },
      Ids: new Proxy({}, { get: () => (id: string) => id }),
    });
    let handler: (envelope: unknown, again?: boolean) => Promise<void> = async () => {};
    const transport = {
      subscribe: async (_a: string, _g: string | null, h: typeof handler) => {
        handler = h;
        return () => {};
      },
    };
    const seen: { __streamed?: boolean }[] = [];
    await startChannelConsumers(new Map([["lifecycleBus", transport]]), {
      dispatch: async (e: { __streamed?: boolean }) => void seen.push(e),
    });
    const envelope = { id: "1", type: "Orders.OrderPlaced", data: { order: "o1" } };
    await handler(envelope, false);
    await handler(envelope, true);
    expect(seen.map((e) => e.__streamed === true)).toEqual([false, true]);
    // The tee that writes the frame reads the mark.
    expect(await file("host/realtime.ts")).toContain(
      "__streamed !== true) publishRealtime(event, origin)",
    );
  });

  it("ships the kit's wait verbatim, and only with a broker", async () => {
    const kit = readFileSync("kit/node/platform/await-database.ts", "utf8");
    // The finalizer writes the project-root import relative to the file.
    expect(await file("platform/await-database.ts")).toBe(kit.replaceAll("~/platform/", "./"));
    const alone = await generateSystemFiles(SOURCE.replace("channels: [lifecycleBus]", ""));
    expect(alone.has("api/platform/await-database.ts")).toBe(false);
  });
});
