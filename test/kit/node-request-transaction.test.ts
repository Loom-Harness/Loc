// The node kit's request transaction (`kit/node/platform/request-transaction`):
// the wrapped handle is the open transaction only inside `run`, and events wait
// for `flush`.
import { describe, expect, it } from "vitest";
import {
  atIsolation,
  counted,
  countsFirst,
  declaredIsolation,
  declaresCount,
  type RequestTransaction,
  requestTransaction,
} from "~/platform/request-transaction";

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

/** Run `work` in a transaction whose handle is `tx`, answering what it returned. */
async function inTx<T>(
  request: RequestTransaction,
  tx: object,
  work: () => Promise<T>,
  level?: string,
): Promise<{ value: T; flush: () => Promise<void> }> {
  let value!: T;
  const { flush } = await request.run(
    (route) => route(tx),
    async () => {
      value = await work();
    },
    { level },
  );
  return { value, flush };
}

describe("the request transaction", () => {
  it("hands the wrapped handle the transaction while one runs, and only then", async () => {
    const request = requestTransaction();
    const db = request.db(new Handle("base"));
    expect(db.who()).toBe("base");
    const { value } = await inTx(request, new Handle("tx"), async () => {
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
      inTx(request, new Handle("a"), read),
      inTx(request, new Handle("b"), read),
    ]);
    expect([a.value, b.value]).toEqual(["a", "b"]);
  });

  it("holds a dispatch until flush, then sends it off the base handle", async () => {
    const request = requestTransaction();
    const seen: string[] = [];
    const db = request.db(new Handle("base"));
    const events = request.events(dispatcher(seen, db));
    const { value, flush } = await inTx(request, new Handle("tx"), async () => {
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

  it("reads the level a route declares off its registered handlers", async () => {
    const route = atIsolation("serializable");
    expect(declaredIsolation([() => undefined, route])).toBe("serializable");
    expect(declaredIsolation([() => undefined])).toBeUndefined();
    let ran = false;
    await route(undefined, async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it.each([
    "transaction",
    "transactional",
  ] as const)("refuses a nested %s at a level the outer one does not run at", async (method) => {
    const request = requestTransaction();
    const seen: unknown[][] = [];
    const open = (...args: unknown[]) => {
      seen.push(args);
      return "nested";
    };
    const db = request.db({ [method]: open });
    const call = (level?: string) =>
      (db[method] as typeof open)("body", level ? { isolationLevel: level } : undefined);
    await inTx(request, { [method]: open }, async () => {
      expect(() => call("serializable")).toThrow(/cannot open inside/);
    });
    await inTx(
      request,
      { [method]: open },
      async () => {
        expect(call("serializable")).toBe("nested");
        expect(call()).toBe("nested");
        expect(() => call("repeatable read")).toThrow(/serializable/);
      },
      "serializable",
    );
    // The level never reaches the nested call, which would drop it.
    expect(seen).toEqual([["body"], ["body"]]);
    // Outside a request transaction the option passes through.
    call("serializable");
    expect(seen[2]).toEqual(["body", { isolationLevel: "serializable" }]);
  });

  it("opens the transaction of a route that counts only once it has counted", async () => {
    const request = requestTransaction();
    const seen: string[] = [];
    const db = request.db(new Handle("base"));
    await request.run(
      async (route) => {
        seen.push("begin");
        await route(new Handle("tx"));
        seen.push("commit");
      },
      async () => {
        await Promise.resolve();
        await counted(db, async () => {
          await new Promise((done) => setTimeout(done, 1));
          seen.push(`count on ${db.who()}`);
        });
        seen.push(`write on ${db.who()}`);
        // A second count, of a nested entry, stays where it is.
        await counted(db, async () => {
          seen.push(`count on ${db.who()}`);
        });
      },
      { countsFirst: true },
    );
    expect(seen).toEqual(["count on base", "begin", "write on tx", "count on tx", "commit"]);
  });

  it.each([
    ["refused by its count", () => Promise.reject(new Error("429"))],
    ["refused before counting", undefined],
  ])("still opens a transaction for a route %s", async (_label, count) => {
    const request = requestTransaction();
    const seen: string[] = [];
    const db = request.db(new Handle("base"));
    await request.run(
      async (route) => {
        seen.push("begin");
        await route(new Handle("tx")).catch((e: Error) => seen.push(e.message));
      },
      async () => {
        if (count) await counted(db, count);
        else throw new Error("403");
      },
      { countsFirst: true },
    );
    expect(seen).toEqual(["begin", count ? "429" : "403"]);
  });

  it("fails the count of a route whose transaction cannot open", async () => {
    const request = requestTransaction();
    const db = request.db(new Handle("base"));
    let failed = "";
    await expect(
      request.run(
        () => Promise.reject(new Error("no connection")),
        async () => {
          await counted(db, () => Promise.resolve()).catch((e: Error) => {
            failed = e.message;
          });
        },
        { countsFirst: true },
      ),
    ).rejects.toThrow("no connection");
    expect(failed).toBe("no connection");
  });

  it("takes a count as it stands on a handle no request wraps", async () => {
    let ran = false;
    await counted(new Handle("base"), async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(declaresCount([() => undefined, countsFirst])).toBe(true);
    expect(declaresCount([atIsolation("serializable")])).toBe(false);
  });
});
