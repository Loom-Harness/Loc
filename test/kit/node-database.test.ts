// The node kit's database watch (`kit/node/platform/obs/database`): which
// request a lost connection answers 503, and which stays a 500.
import { EventEmitter } from "node:events";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { databaseUnavailable, watchDatabase } from "~/platform/obs/database";
import { requestIdMiddleware } from "~/platform/obs/request-id";
import { DATABASE_UNAVAILABLE } from "../../src/ir/plan/database-unavailable.js";

type Taken = (err: unknown, client: unknown) => void;

/** The two calls of a `pg` pool the app makes; `up` says whether it has a
 *  connection to give out, and `parked` holds the callers that wait for one. */
class FakePool {
  up = true;
  wait = false;
  readonly parked: (() => void)[] = [];
  private readonly listeners: ((client: unknown) => void)[] = [];
  on(_event: "connect", listener: (client: unknown) => void) {
    this.listeners.push(listener);
  }
  connect(taken?: Taken): Promise<{ query(text: unknown): Promise<string> }> | undefined {
    const client = Object.assign(new EventEmitter(), { query: async () => "ok" });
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
});
