// The node kit's request transaction (`kit/node/platform/request-transaction`):
// the wrapped handle is the open transaction only inside `run`, and events wait
// for `flush`.
import { describe, expect, it } from "vitest";
import { requestTransaction } from "~/platform/request-transaction";

class Handle {
  private readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  who(): string {
    return this.name;
  }
}

function dispatcher(seen: string[], db: Handle) {
  return {
    dispatch: (event: string): Promise<void> => {
      seen.push(`${event} on ${db.who()}`);
      return Promise.resolve();
    },
    recordDurable: (): string => db.who(),
  };
}

describe("the request transaction", () => {
  it("hands the wrapped handle the transaction while one runs, and only then", async () => {
    const request = requestTransaction();
    const db = request.db(new Handle("base"));
    expect(db.who()).toBe("base");
    const { value } = await request.run(new Handle("tx"), async () => {
      await Promise.resolve();
      return db.who();
    });
    expect(value).toBe("tx");
    expect(db.who()).toBe("base");
  });

  it("keeps two concurrent requests apart", async () => {
    const request = requestTransaction();
    const db = request.db(new Handle("base"));
    const read = async () => {
      await new Promise((done) => setTimeout(done, 1));
      return db.who();
    };
    const [a, b] = await Promise.all([
      request.run(new Handle("a"), read),
      request.run(new Handle("b"), read),
    ]);
    expect([a.value, b.value]).toEqual(["a", "b"]);
  });

  it("holds a dispatch until flush, then sends it off the base handle", async () => {
    const request = requestTransaction();
    const seen: string[] = [];
    const db = request.db(new Handle("base"));
    const events = request.events(dispatcher(seen, db));
    const { value, flush } = await request.run(new Handle("tx"), async () => {
      await events.dispatch("placed");
      // The durable capture is not held: it writes inside the transaction.
      return events.recordDurable();
    });
    expect(value).toBe("tx");
    expect(seen).toEqual([]);
    await flush();
    expect(seen).toEqual(["placed on base"]);
  });

  it("dispatches at once outside a request transaction", async () => {
    const request = requestTransaction();
    const seen: string[] = [];
    await request.events(dispatcher(seen, new Handle("base"))).dispatch("placed");
    expect(seen).toEqual(["placed on base"]);
  });
});
