// The transaction of a request (`kit/node/platform/request-transaction.ts`), in a hono
// app over a handle that writes down what reaches the database (D-REQUEST-TX).
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { oneTransaction } from "~/platform/request-transaction";
import { atIsolation, callsOutside, countsFirst } from "~/platform/route-isolation";
import { type Db, systemScope } from "~/platform/store";
import { counted, type Delivery, type Work, withWork } from "~/platform/work";

type Held = Work<unknown>;
type Fake = { sql(text: string): Promise<void> };

const quiet: Delivery = {
  record: async (raised) => raised,
  deliver: async () => {},
  failed: () => {},
  unwritten: () => {},
};
const sql = (work: Held, text: string) => work.run((db) => (db as unknown as Fake).sql(text));

/** An app with the middleware mounted; `commit` runs where the database commits. */
function app(log: string[], commit: () => void = () => {}) {
  const handle = (inside: boolean): Db =>
    ({
      sql: async (text: string) => void log.push(inside ? text : `outside: ${text}`),
      async transaction(body: (tx: Db) => Promise<unknown>, how?: { isolationLevel?: string }) {
        log.push(how?.isolationLevel ? `begin ${how.isolationLevel}` : "begin");
        try {
          const answer = await body(handle(true));
          commit();
          log.push("commit");
          return answer;
        } catch (err) {
          log.push("rollback");
          throw err;
        }
      },
    }) as unknown as Db;
  const held = new WeakMap<object, Held>();
  const hold = (c: object, work: Held) => void held.set(c, work);
  const work = (c: object) => held.get(c)!;
  const hono = new Hono();
  hono.onError((err, c) => c.text(err.message, 409));
  hono.use("*", (c, next) =>
    withWork(handle(false), systemScope("test"), quiet, (work) => {
      hold(c, work);
      return next();
    }),
  );
  hono.use("*", oneTransaction(work, hold));
  return { hono, work };
}

describe("a request", () => {
  it("that reads runs on one snapshot, and one that writes at its route's level", async () => {
    const log: string[] = [];
    const { hono, work } = app(log);
    hono.get("/rows", async (c) => {
      await sql(work(c), "rows");
      await sql(work(c), "total");
      return c.text("ok");
    });
    hono.post("/rows", async (c) => {
      await sql(work(c), "insert");
      return c.text("ok");
    });
    hono.put("/rows", atIsolation("serializable"), async (c) => {
      await sql(work(c), "update");
      return c.text("ok");
    });
    hono.get("/none", (c) => c.text("ok"));
    for (const method of ["GET", "POST", "PUT"]) await hono.request("/rows", { method });
    await hono.request("/none");
    expect(log).toEqual([
      ...["begin repeatable read", "rows", "total", "commit"],
      ...["begin", "insert", "commit"],
      ...["begin serializable", "update", "commit"],
    ]);
  });

  it("whose route fails is rolled back and answers that error", async () => {
    const log: string[] = [];
    const { hono, work } = app(log);
    hono.post("/rows", async (c) => {
      await sql(work(c), "insert");
      throw new Error("no such account");
    });
    const answer = await hono.request("/rows", { method: "POST" });
    expect([answer.status, await answer.text()]).toEqual([409, "no such account"]);
    expect(log).toEqual(["begin", "insert", "rollback"]);
  });

  it("whose route answers a 5xx is rolled back, like one that fails", async () => {
    const log: string[] = [];
    const { hono, work } = app(log);
    hono.post("/rows", async (c) => {
      await sql(work(c), "insert");
      return c.text("no redirect there", 500);
    });
    const answer = await hono.request("/rows", { method: "POST" });
    expect([answer.status, await answer.text()]).toEqual([500, "no redirect there"]);
    expect(log).toEqual(["begin", "insert", "rollback"]);
  });

  it("whose route caught a failed statement may refuse, but not say it is done", async () => {
    const log: string[] = [];
    const { hono, work } = app(log);
    const failed = () => Promise.reject(Object.assign(new Error("taken"), { code: "23505" }));
    for (const status of [200, 422] as const)
      hono.post(`/${status}`, async (c) => {
        await work(c)
          .run(failed)
          .catch(() => undefined);
        return c.text("mine", status);
      });
    const said = async (path: string) => {
      const answer = await hono.request(path, { method: "POST" });
      return [answer.status, await answer.text()];
    };
    expect(await said("/422")).toEqual([422, "mine"]);
    // 409 is what the error handler of this app answers.
    expect(await said("/200")).toEqual([409, expect.stringContaining("its error was caught")]);
    expect(log).toEqual(["begin", "rollback", "begin", "rollback"]);
  });

  it("whose commit fails does not answer what its route did", async () => {
    const { hono, work } = app([], () => {
      throw new Error("could not serialize");
    });
    hono.post("/rows", async (c) => {
      await sql(work(c), "insert");
      return c.text("stored");
    });
    const answer = await hono.request("/rows", { method: "POST" });
    expect([answer.status, await answer.text()]).toEqual([409, "could not serialize"]);
  });

  it("counts its caller ahead of the transaction", async () => {
    const log: string[] = [];
    const { hono, work } = app(log);
    hono.post("/rows", countsFirst, async (c) => {
      await counted(work(c), () => sql(work(c), "count"));
      await sql(work(c), "insert");
      return c.text("ok");
    });
    expect((await hono.request("/rows", { method: "POST" })).status).toBe(200);
    expect(log).toEqual(["outside: count", "begin", "insert", "commit"]);
  });

  it("has none on a route that calls another service: each body opens its own", async () => {
    const log: string[] = [];
    const { hono, work } = app(log);
    hono.get("/rate", callsOutside, async (c) => {
      await work(c).join((work) => sql(work, "rows"));
      log.push("the service answers");
      await sql(work(c), "total");
      return c.text("ok");
    });
    expect((await hono.request("/rate")).status).toBe(200);
    expect(log).toEqual(["begin", "rows", "commit", "the service answers", "outside: total"]);
  });
});
