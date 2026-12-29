// The node kit's database watch (`kit/node/platform/obs/database`): which
// request a lost connection answers 503, and which stays a 500.
import { EventEmitter } from "node:events";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseUnavailable, UNANSWERED_MS, watchDatabase } from "~/platform/obs/database";
import { requestIdMiddleware } from "~/platform/obs/request-id";
import { DATABASE_UNAVAILABLE } from "../../src/ir/plan/database-unavailable.js";

type Taken = (err: unknown, client: unknown) => void;

/** The two calls of a `pg` pool the app makes; `up` says whether it has a
 *  connection to give out, and `parked` holds the callers that wait for one. */
class FakePool {
  up = true;
  wait = false;
  readonly parked: (() => void)[] = [];
  release?: (err?: unknown) => void;
  options: { keepAlive?: boolean; keepAliveInitialDelayMillis?: number } = {};
  private readonly listeners: ((client: unknown) => void)[] = [];
  on(_event: "connect", listener: (client: unknown) => void) {
    this.listeners.push(listener);
  }
  connect(taken?: Taken): Promise<{ query(text: unknown): Promise<string> }> | undefined {
    const client = Object.assign(new EventEmitter(), {
      query: async () => "ok",
      release: this.release,
    });
    const failure = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    if (this.up) for (const listen of this.listeners) listen(client);
    if (!taken) return this.up ? Promise.resolve(client) : Promise.reject(failure);
    const give = () => taken(this.up ? undefined : failure, client);
    if (this.wait) this.parked.push(give);
    else give();
    return undefined;
  }
}

function app(run: (pool: FakePool, run: (text: string) => Promise<unknown>) => Promise<unknown>) {
  const pool = watchDatabase(new FakePool());
  const send = async (text: string) => (await pool.connect())?.query(text);
  const a = new Hono();
  a.use("*", requestIdMiddleware);
  a.on(["GET", "POST"], "/x", async (c) => c.text(String(await run(pool, send))));
  a.onError((err, c) => databaseUnavailable(err, c) ?? c.text(err.message, 500));
  return { pool, call: (method: string) => a.request("/x", { method }) };
}

const lost = async (pool: FakePool, send: (text: string) => Promise<unknown>) => {
  pool.up = false;
  // As drizzle does, the caller wraps the driver's error.
  return send("select 1").catch((cause) => {
    throw new Error("Failed query", { cause });
  });
};

describe("node kit: a request that gets no database connection", () => {
  it("answers 503 with Retry-After, in the plan's words", async () => {
    const res = await app(lost).call("GET");
    expect(res.status).toBe(DATABASE_UNAVAILABLE.status);
    expect(res.headers.get("retry-after")).toBe(String(DATABASE_UNAVAILABLE.retryAfterSeconds));
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const { title, detail, code } = DATABASE_UNAVAILABLE;
    expect(await res.json()).toEqual({
      type: "about:blank",
      title,
      status: 503,
      detail,
      instance: "/x",
      code,
    });
  });

  it.each([
    ["nothing", [], 503],
    [
      "reads and the claim of its request key",
      ["begin", "select 1", 'insert into "__idempotency_key" values (1)'],
      503,
    ],
    ["a write", ["insert into t values (1)"], 500],
    ["a with query, which may write", ["with x as (delete from t returning 1) select 1"], 500],
  ])("a POST that sent %s", async (_name, sent, status) => {
    const a = app(async (pool, send) => {
      for (const text of sent) await send(text);
      return lost(pool, send);
    });
    expect((await a.call("POST")).status).toBe(status);
  });

  it("a GET that wrote still answers 503: it may be sent again", async () => {
    const a = app(async (pool, send) => {
      await send("insert into log values (1)");
      return lost(pool, send);
    });
    expect((await a.call("GET")).status).toBe(503);
  });

  it("any other fault stays the caller's", async () => {
    const a = app(async () => {
      throw Object.assign(new Error("fetch failed"), { code: "ECONNREFUSED" });
    });
    expect((await a.call("GET")).status).toBe(500);
  });

  it("a write is noted on the request that waited, not on the one that gave the connection back", async () => {
    const a = app(async (pool, send) => {
      pool.wait = true;
      await new Promise<void>((done, fail) => {
        pool.connect((err, client) => {
          if (err) return fail(err);
          (client as { query(t: string): Promise<unknown> })
            .query("update t set x = 1")
            .then(() => done());
        });
      });
      pool.wait = false;
      return lost(pool, send);
    });
    const answer = a.call("POST");
    await expect.poll(() => a.pool.parked.length).toBe(1);
    // Called from here, outside the request.
    a.pool.parked[0]!();
    expect((await answer).status).toBe(500);
  });
});

describe("node kit: a database connection that is lost", () => {
  it("does not end the process when it drops between two statements of a transaction", async () => {
    const client = (await watchDatabase(new FakePool()).connect()) as unknown as EventEmitter;
    // An `error` event nobody listens for is thrown.
    expect(() =>
      client.emit("error", new Error("Connection terminated unexpectedly")),
    ).not.toThrow();
  });

  it("goes back to the pool when its holder never gives it back, and once", async () => {
    const pool = watchDatabase(new FakePool());
    type Held = EventEmitter & { release(err?: unknown): void };
    const taken = async (): Promise<[Held, unknown[]]> => {
      const back: unknown[] = [];
      pool.release = (err) => {
        // As `pg-pool` does for a second release.
        if (back.length > 0) throw new Error("already released");
        back.push(err);
      };
      return [(await pool.connect()) as unknown as Held, back];
    };
    // A transaction whose COMMIT failed on it: nobody releases it.
    const [dropped, back] = await taken();
    dropped.emit("end");
    expect(back).toEqual([true]);
    // A holder that does release it afterwards is not told off for it.
    dropped.release();
    expect(back).toEqual([true]);
    // One given back earlier, which ends while it is idle, is not its holder's any more.
    const [idle, given] = await taken();
    idle.release();
    idle.emit("end");
    expect(given).toEqual([undefined]);
    // The pool's own refusal of a second release still reaches a holder.
    expect(() => idle.release()).toThrow("already released");
  });

  it("is asked for when it is silent, so a host that vanished is noticed", () => {
    const { options } = watchDatabase(new FakePool());
    expect(options.keepAlive).toBe(true);
    expect(options.keepAliveInitialDelayMillis).toBeLessThanOrEqual(60_000);
    expect(options.keepAliveInitialDelayMillis).toBeGreaterThan(0);
  });
});

/** A server as the watch sees it: what it says of a connection's process, and
 *  whether the process number it gives a client is its own. */
class FakeServer {
  busy = true;
  pooler = false;
  asked = 0;
  ended = 0;
  /** A pool with one connection, whose statements the test answers. */
  readonly pool = Object.assign(new EventEmitter(), {
    // As `pg-pool` keeps it: a copy of the options is without it.
    options: Object.defineProperty({}, "password", { value: "secret", enumerable: false }),
    Client: clientAsking(this),
    connect: async () => undefined,
  });
  readonly client = Object.assign(new EventEmitter(), {
    processID: 41,
    query: () => new Promise(() => undefined),
    end: async () => void this.ended++,
  });
  constructor() {
    watchDatabase(this.pool);
    this.pool.emit("connect", this.client);
  }
}

function clientAsking(server: FakeServer) {
  return class extends EventEmitter {
    processID = 99;
    private readonly config: { password?: string };
    constructor(config: { password?: string }) {
      super();
      this.config = config;
    }
    async connect() {
      if (this.config.password !== "secret") throw new Error("password authentication failed");
    }
    async end() {}
    async query(_text: string, [pids]: [number[]]) {
      server.asked++;
      return { rows: [{ self: server.pooler ? 7 : 99, busy: server.busy ? pids : [] }] };
    }
  };
}

describe("node kit: a statement the server does not answer", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A statement sent, and nothing heard for four times the limit. */
  const waitFor = async (server: FakeServer) => {
    void server.client.query();
    await vi.advanceTimersByTimeAsync(4 * UNANSWERED_MS);
  };

  it("ends its connection once the server says it does not work on it", async () => {
    const server = new FakeServer();
    server.busy = false;
    await waitFor(server);
    expect(server.ended).toBe(1);
  });

  it("is left alone while the server works on it", async () => {
    const server = new FakeServer();
    await waitFor(server);
    expect(server.asked).toBeGreaterThan(0);
    expect(server.ended).toBe(0);
  });

  it("is left alone when the server has just finished and the answer is on its way", async () => {
    const server = new FakeServer();
    void server.client.query();
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS - 1);
    server.busy = false;
    // One look hears "no"; the answer arrives before the next.
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS / 2);
    expect(server.asked).toBe(1);
    expect(server.ended).toBe(0);
    server.client.emit("drain");
    await vi.advanceTimersByTimeAsync(4 * UNANSWERED_MS);
    expect(server.ended).toBe(0);
  });

  it("is left alone behind a pooler, whose process numbers are not the server's", async () => {
    const server = new FakeServer();
    server.busy = false;
    server.pooler = true;
    await waitFor(server);
    expect(server.asked).toBeGreaterThan(0);
    expect(server.ended).toBe(0);
  });

  it("ends no connection of another pool whose server gave it the same process number", async () => {
    const [gone, other] = [new FakeServer(), new FakeServer()];
    gone.busy = false;
    expect(gone.client.processID).toBe(other.client.processID);
    void other.client.query();
    await waitFor(gone);
    expect(gone.ended).toBe(1);
    expect(other.asked).toBeGreaterThan(0);
    expect(other.ended).toBe(0);
  });

  it.each([
    ["an answered statement", (s: FakeServer) => s.client.emit("drain"), "select 1"],
    ["an open cursor", () => undefined, { submit: () => undefined }],
  ])("%s is not asked about", async (_name, answer, text) => {
    const server = new FakeServer();
    server.busy = false;
    (server.client.query as (t: unknown) => unknown)(text);
    answer(server);
    await vi.advanceTimersByTimeAsync(4 * UNANSWERED_MS);
    expect(server.asked).toBe(0);
    expect(server.ended).toBe(0);
  });
});
