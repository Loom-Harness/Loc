// The unit of work a store is opened with (`kit/node/platform/work`), against a fake
// handle that writes down what reaches the database (D-REQUEST-TX).  What must NOT compile is stated
// with `@ts-expect-error`: `npm run test:typecheck` (project `kit/node/tsconfig.json`)
// fails when one of those lines starts to compile.
import { describe, expect, it } from "vitest";
import { anonymousScope, type Db, principalScope, systemScope } from "~/platform/store";
import {
  afterwards,
  bodyOf,
  counted,
  countsBefore,
  type Delivery,
  type HandedWork,
  hasOpened,
  keep,
  kept,
  LateStoreCall,
  mayWrite,
  own,
  type Raised,
  UndoneWork,
  unboundedWork,
  type Work,
  withWork,
} from "~/platform/work";

const tick = () => new Promise((r) => setTimeout(r, 1));

type Fake = Db & { sql(text: string): Promise<void> };

/** A database that logs `begin`, `commit`, `rollback` and each statement, with the
 *  depth it ran at: 0 is outside every transaction, and the isolation level asked for. */
function fake(log: string[], name = ""): Db {
  const at = (depth: number): Fake => ({
    async sql(text: string) {
      await tick();
      log.push(`${name}${depth}:${text}`);
    },
    async transaction(
      body: (tx: Db) => Promise<unknown>,
      how?: { isolationLevel: string; accessMode?: string },
    ) {
      const asked = how ? ` ${[how.isolationLevel, how.accessMode].filter(Boolean).join(" ")}` : "";
      log.push(`${name}${depth + 1}:begin${asked}`);
      try {
        const answer = await body(at(depth + 1));
        log.push(`${name}${depth + 1}:commit`);
        return answer;
      } catch (err) {
        log.push(`${name}${depth + 1}:rollback`);
        throw err;
      }
    },
  });
  return at(0);
}

const sql = (work: Work<unknown>, text: string) => work.run((db) => (db as Fake).sql(text));
const ann = principalScope({ id: "ann" }, "acme");
const bob = principalScope({ id: "bob" }, "globex");
const event = (type: string): Raised => ({ event: { type }, origin: null });

function delivery(log: string[], over: Partial<Delivery> = {}): Delivery {
  return {
    record: async (raised) => raised,
    deliver: async ({ event: { type } }) => void log.push(`deliver ${type}`),
    failed: ({ event: { type } }, error) => {
      log.push(`failed ${type}: ${(error as Error).message}`);
    },
    unwritten: ({ why }, error) => {
      log.push(`unwritten ${why}: ${(error as Error).message}`);
    },
    ...over,
  };
}
const quiet = delivery([]);

describe("a transaction", () => {
  it("answers with the body's own error while a call is still running", async () => {
    const log: string[] = [];
    const refusal = new Error("422");
    await expect(
      withWork(fake(log), ann, quiet, (work) =>
        work.transaction((work) => Promise.all([sql(work, "slow"), Promise.reject(refusal)])),
      ),
    ).rejects.toBe(refusal);
    expect(log, "the call settled inside the transaction").toEqual([
      "1:begin",
      "1:slow",
      "1:rollback",
    ]);
  });

  it("is rolled back when a call was not awaited", async () => {
    const log: string[] = [];
    await expect(
      withWork(fake(log), ann, quiet, (work) =>
        work.transaction(async (work) => void sql(work, "forgotten")),
      ),
    ).rejects.toThrow(/not awaited/);
    expect(log).toEqual(["1:begin", "1:forgotten", "1:rollback"]);
  });

  it("lets a forgotten call of several steps finish before the rollback", async () => {
    const log: string[] = [];
    const twoSteps = (work: Work<unknown>) =>
      work.transaction(async (work) => {
        await sql(work, "a");
        await sql(work, "b");
      });
    await expect(
      withWork(fake(log), ann, quiet, (work) =>
        work.transaction(async (work) => void twoSteps(work)),
      ),
    ).rejects.toThrow(/not awaited/);
    expect(log).toEqual(["1:begin", "2:begin", "2:a", "2:b", "2:commit", "1:rollback"]);
  });

  it("refuses another isolation level inside", async () => {
    await expect(
      withWork(fake([]), ann, quiet, (work) =>
        work.transaction((work) => work.transaction(async () => {}, "serializable")),
      ),
    ).rejects.toThrow(/cannot open inside one at the default level/);
  });

  it("prefers a level only while no transaction is open", async () => {
    const log: string[] = [];
    const at = { unlessOpen: "repeatable read" };
    await withWork(fake(log), ann, quiet, async (work) => {
      await work.transaction(async () => {}, at);
      await work.transaction((work) => work.transaction(async () => {}, at));
    });
    expect(log).toEqual([
      "1:begin repeatable read",
      "1:commit",
      "1:begin",
      "2:begin",
      "2:commit",
      "1:commit",
    ]);
  });

  const inside = {
    "a transaction": <T>(work: Work<unknown>, body: (work: Work<unknown>) => Promise<T>) =>
      body(work),
    "a savepoint": <T>(work: Work<unknown>, body: (work: Work<unknown>) => Promise<T>) =>
      work.transaction(body),
  };
  for (const [where, open] of Object.entries(inside))
    it(`refuses the outer work inside ${where}`, async () => {
      const log: string[] = [];
      await withWork(fake(log), ann, quiet, (work) =>
        open(work, async (outer) => {
          await outer.transaction(async () => {
            await expect(sql(outer, "outer")).rejects.toThrow(/use the `work` it hands its body/);
            await expect(outer.transaction(async () => {})).rejects.toThrow(
              /use the `work` it hands its body/,
            );
          });
          await sql(outer, "after");
        }),
      );
      expect(log.filter((l) => l.endsWith("outer"))).toEqual([]);
      expect(log.filter((l) => l.endsWith("after"))).toHaveLength(1);
    });

  it("refuses a second one side by side on the same work", async () => {
    await expect(
      withWork(fake([]), ann, quiet, (work) =>
        work.transaction((work) =>
          Promise.all(["a", "b"].map((text) => work.transaction((work) => sql(work, text)))),
        ),
      ),
    ).rejects.toThrow(/use the `work` it hands its body/);
  });
});

it("a transaction on MikroORM leaves the app's own manager empty", async () => {
  // As MikroORM does: what a transaction read goes to the manager it was opened on.
  class Manager {
    readonly rows: string[] = [];
    readonly forks: { keepTransactionContext?: boolean }[];
    constructor(forks: { keepTransactionContext?: boolean }[] = []) {
      this.forks = forks;
    }
    fork(options: { keepTransactionContext?: boolean }): Manager {
      this.forks.push(options);
      return new Manager(this.forks);
    }
    async transactional<T>(body: (em: Manager) => Promise<T>): Promise<T> {
      const inner = new Manager(this.forks);
      const answer = await body(inner);
      this.rows.push(...inner.rows);
      return answer;
    }
  }
  const root = new Manager();
  const read = (work: Work<unknown>, row: string) =>
    work.run(async (db) => (db as unknown as Manager).rows.push(row));
  await withWork(root as unknown as Db, ann, quiet, (work) =>
    work.transaction(async (work) => {
      await read(work, "outer");
      await work.transaction(async (work) => read(work, "nested"));
    }),
  );
  expect(root.rows).toEqual([]);
  // A fork that forgets the open transaction would run beside it.
  expect(root.forks).toEqual([{ keepTransactionContext: true }, { keepTransactionContext: true }]);
});

describe("a store kept past its work", () => {
  it("writes for nobody", async () => {
    const log: string[] = [];
    let kept: Work<unknown> | undefined;
    await withWork(fake(log), ann, quiet, (work) =>
      work.transaction(async (work) => {
        kept = work;
      }),
    );
    // A later request that awaits the call has to answer it and roll back.
    await expect(
      withWork(fake(log), bob, quiet, (work) => work.transaction(() => sql(kept!, "acme's row"))),
    ).rejects.toBeInstanceOf(LateStoreCall);
    expect(log).toEqual(["1:begin", "1:commit", "1:begin", "1:rollback"]);
  });

  it("is refused by every call", async () => {
    const log: string[] = [];
    let kept!: Work<unknown>;
    await withWork(fake(log), ann, delivery(log), async (work) => {
      kept = work;
    });
    for (const call of [
      sql(kept, "a"),
      kept.transaction((work) => sql(work, "b")),
      kept.raise([event("Late")]),
      kept.apart(systemScope("audit"), (work) => sql(work, "c")),
    ])
      await expect(call).rejects.toBeInstanceOf(LateStoreCall);
    expect(log).toEqual([]);
  });
});

describe("raised events", () => {
  it("wait for the outermost commit, and a rolled-back savepoint's are dropped", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, delivery(log), (work) =>
      work.transaction(async (work) => {
        await work.transaction((work) => work.raise([event("kept")]));
        await expect(
          work.transaction(async (work) => {
            await work.raise([event("dropped")]);
            throw new Error("no");
          }),
        ).rejects.toThrow("no");
      }),
    );
    expect(log.slice(-2)).toEqual(["1:commit", "deliver kept"]);
    expect(log).not.toContain("deliver dropped");
  });

  it("reach the other listeners, and the caller its answer, when one listener fails", async () => {
    const log: string[] = [];
    const failing = delivery(log, {
      deliver: async ({ event: { type } }) => {
        if (type === "A") throw new Error("boom");
        log.push(`deliver ${type}`);
      },
    });
    const answer = await withWork(fake(log), ann, failing, (work) =>
      work.transaction(async (work) => {
        await work.raise([event("A"), event("B")]);
        return "stored";
      }),
    );
    expect(answer).toBe("stored");
    expect(log).toEqual(["1:begin", "1:commit", "failed A: boom", "deliver B"]);
  });
});

describe("a step for afterwards", () => {
  it("runs once the outermost transaction has committed, and its error is nobody's", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      work.transaction(async (work) => {
        await work.transaction(async (work) => {
          await sql(work, "row");
          await afterwards(work, async () => {
            log.push("forget");
            throw new Error("the cache is away");
          });
        });
        await sql(work, "more");
      }),
    );
    expect(log.slice(-3)).toEqual(["1:more", "1:commit", "forget"]);
  });

  it("runs at once outside a transaction", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, async (work) => {
      await afterwards(work, async () => void log.push("forget"));
      log.push("on");
    });
    expect(log).toEqual(["forget", "on"]);
  });
});

describe("a listener that enters the relay's transaction", () => {
  const thrown = (log: string[], over: Partial<Delivery> = {}) =>
    delivery(log, {
      failed: (_, error) => {
        throw error;
      },
      ...over,
    });

  it("runs for its own caller, and what it raises goes out before the commit", async () => {
    const log: string[] = [];
    await withWork(fake(log), systemScope("relay"), quiet, (work) =>
      work.transaction(async (work) => {
        await work.enter(ann, thrown(log), async (work) => {
          log.push(work.caller.tenant ?? "none");
          await work.transaction(async (work) => {
            await sql(work, "effect");
            await work.raise([event("A")]);
          });
          log.push("done");
        });
        await sql(work, "mark");
      }),
    );
    expect(log).toEqual([
      "1:begin",
      "acme",
      "2:begin",
      "2:effect",
      "2:commit",
      "done",
      "deliver A",
      "1:mark",
      "1:commit",
    ]);
  });

  it("fails with a delivery that throws", async () => {
    const log: string[] = [];
    const deliver = () => Promise.reject(new Error("no"));
    await expect(
      withWork(fake(log), systemScope("relay"), quiet, (work) =>
        work.transaction((work) =>
          work.enter(ann, thrown(log, { deliver }), async (work) => work.raise([event("A")])),
        ),
      ),
    ).rejects.toThrow("no");
    expect(log).toEqual(["1:begin", "1:rollback"]);
  });

  it("raises nothing when it failed and the failure was caught", async () => {
    const log: string[] = [];
    await withWork(fake(log), systemScope("relay"), delivery(log), (work) =>
      work.transaction(async (work) => {
        const failed = work.enter(ann, thrown(log), async (work) => {
          await work.raise([event("A")]);
          throw new Error("no");
        });
        await expect(failed).rejects.toThrow("no");
      }),
    );
    expect(log).toEqual(["1:begin", "1:commit"]);
  });

  it("needs an open transaction", async () => {
    await withWork(fake([]), systemScope("relay"), quiet, async (work) => {
      await expect(work.enter(ann, quiet, async () => {})).rejects.toThrow(
        "no transaction is open",
      );
    });
  });
});

describe("a write apart", () => {
  const record = (work: Work<unknown>, text = "record") =>
    work.apart(systemScope("access record"), (apart) =>
      apart.transaction((apart) => sql(apart, text)),
    );

  it("waits for the transaction, and stays when it rolls back", async () => {
    const log: string[] = [];
    await expect(
      withWork(fake(log), ann, quiet, (work) =>
        work.transaction(async (work) => {
          await record(work);
          await sql(work, "row");
          throw new Error("no");
        }),
      ),
    ).rejects.toThrow("no");
    // One connection is enough: the second `begin` comes after the rollback.
    expect(log).toEqual(["1:begin", "1:row", "1:rollback", "1:begin", "1:record", "1:commit"]);
  });

  it("stays when only its savepoint rolls back, after the outermost commit", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      work.transaction(async (work) => {
        await expect(
          work.transaction(async (work) => {
            await record(work);
            throw new Error("no");
          }),
        ).rejects.toThrow("no");
      }),
    );
    expect(log.slice(-4)).toEqual(["1:commit", "1:begin", "1:record", "1:commit"]);
  });

  const full = () => Promise.reject(new Error("full"));

  it("is the caller's error when it fails after the commit, and the events go out", async () => {
    const log: string[] = [];
    await expect(
      withWork(fake(log), ann, delivery(log), (work) =>
        work.transaction(async (work) => {
          await work.apart(systemScope("audit"), full);
          await record(work);
          await work.raise([event("Stored")]);
        }),
      ),
    ).rejects.toThrow("full");
    expect(log).toEqual([
      "1:begin",
      "1:commit",
      "1:begin",
      "1:record",
      "1:commit",
      "deliver Stored",
    ]);
  });

  it("is reported when it fails after a rollback, whose error stays the answer", async () => {
    const log: string[] = [];
    await expect(
      withWork(fake(log), ann, delivery(log), (work) =>
        work.transaction(async (work) => {
          await work.apart(systemScope("audit"), full);
          throw new Error("422");
        }),
      ),
    ).rejects.toThrow("422");
    expect(log).toEqual(["1:begin", "1:rollback", "unwritten audit: full"]);
  });

  it("runs at once outside a transaction, and its error is the caller's", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, async (work) => {
      await record(work);
      expect(log).toEqual(["1:begin", "1:record", "1:commit"]);
      await expect(
        work.apart(systemScope("audit"), () => Promise.reject(new Error("full"))),
      ).rejects.toThrow("full");
    });
  });

  it("is refused once the work has ended, like every other call", async () => {
    const log: string[] = [];
    let kept!: Work<unknown>;
    await withWork(fake(log), ann, quiet, async (work) => {
      kept = work;
    });
    await expect(record(kept)).rejects.toThrow(/after the work it was opened for ended/);
    expect(log).toEqual([]);
  });

  it("takes a system caller only", () => {
    // @ts-expect-error a user's rows are never written past their transaction
    const refused = (work: Work<unknown>) => work.apart(ann, async () => {});
    expect(refused).toBeTypeOf("function");
  });
});

describe("a route that counts its caller first", () => {
  /** Run `route` with its count ahead of the request's transaction. */
  const request = (db: Db, route: (work: Work<unknown>) => Promise<void>, log: string[] = []) =>
    withWork(db, ann, delivery(log), (outer) =>
      countsBefore(outer, (route) => outer.transaction((work) => work.transaction(route)), route),
    );

  it("works in the transaction from its count on, with the `work` it was handed", async () => {
    const log: string[] = [];
    await request(
      fake(log),
      async (work) => {
        await sql(work, "gate");
        await counted(work, () => sql(work, "count"));
        await sql(work, "write");
        await work.transaction((work) => sql(work, "nested"));
        // A second count, of a nested entry, stays where it is.
        await counted(work, () => sql(work, "again"));
        await work.raise([event("Placed")]);
      },
      log,
    );
    expect(log).toEqual([
      "0:gate",
      "0:count",
      "1:begin",
      "2:begin",
      "2:write",
      "3:begin",
      "3:nested",
      "3:commit",
      "2:again",
      "2:commit",
      "1:commit",
      "deliver Placed",
    ]);
  });

  it("finds the transaction from another database too", async () => {
    const log: string[] = [];
    const dbs: Record<string, Db> = { a: fake(log, "a"), b: fake(log, "b") };
    await withWork(
      (name) => dbs[name],
      ann,
      quiet,
      (all) => {
        const outer = all.on("a");
        return countsBefore(
          outer,
          (route) => outer.transaction(route),
          async (first) => {
            const work = first.on("b");
            await sql(work, "gate");
            await counted(work, () => sql(work, "count"));
            await sql(work, "write");
            await sql(work.on("a"), "check");
          },
        );
      },
    );
    expect(log).toEqual(["b0:gate", "b0:count", "a1:begin", "b0:write", "a1:check", "a1:commit"]);
  });

  it.each([
    ["refused by its count", () => Promise.reject(new Error("429"))],
    ["refused before counting", undefined],
  ])("still opens a transaction for a route %s", async (_label, count) => {
    const log: string[] = [];
    const refused = request(fake(log), async (work) => {
      if (count) await counted(work, count);
      else throw new Error("403");
    });
    await expect(refused).rejects.toThrow(count ? "429" : "403");
    expect(log).toEqual(["1:begin", "2:begin", "2:rollback", "1:rollback"]);
  });

  it("fails the count when the transaction cannot open", async () => {
    let failed = "";
    await expect(
      withWork(fake([]), ann, quiet, (outer) =>
        countsBefore(
          outer,
          () => Promise.reject(new Error("no connection")),
          (work) =>
            counted(work, async () => {}).catch((e: Error) => {
              failed = e.message;
            }),
        ),
      ),
    ).rejects.toThrow("no connection");
    expect(failed).toBe("no connection");
  });

  it("refuses the `work` once the transaction has ended", async () => {
    let kept: Work<unknown> | undefined;
    await withWork(fake([]), ann, quiet, async (outer) => {
      await countsBefore(
        outer,
        (route) => outer.transaction(route),
        async (work) => {
          kept = work;
          await counted(work, async () => {});
        },
      );
      await expect(sql(kept!, "late")).rejects.toThrow(LateStoreCall);
      await sql(outer, "after");
    });
  });

  it("takes a count as it stands when no transaction waits for it", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) => counted(work, () => sql(work, "count")));
    expect(log).toEqual(["0:count"]);
  });
});

describe("several databases", () => {
  const two = (log: string[]) => (name: string) =>
    ["shop", "ledger"].includes(name) ? fake(log, `${name} `) : undefined;

  it("commit each by itself", async () => {
    const log: string[] = [];
    await expect(
      withWork(two(log), ann, delivery(log), (work) =>
        work.on("shop").transaction(async (work) => {
          await sql(work.on("shop"), "order");
          await work.on("ledger").transaction(async (work) => {
            await sql(work, "bill");
            await work.raise([event("Billed")]);
          });
          await work.raise([event("Ordered")]);
          throw new Error("no");
        }),
      ),
    ).rejects.toThrow("no");
    expect(log).toEqual([
      "shop 1:begin",
      "shop 1:order",
      "ledger 1:begin",
      "ledger 1:bill",
      "ledger 1:commit",
      "deliver Billed",
      "shop 1:rollback",
    ]);
  });

  it("give a hand-written body a savepoint on either, which it may catch", async () => {
    const log: string[] = [];
    const answer = await withWork(two(log), ann, delivery(log), (work) =>
      work.on("shop").transaction((work) =>
        work.on("ledger").calling(async (work) => {
          await work
            .on("shop")
            .inIdOrder([{ id: "a" }, { id: "b" }], async (work, { id }) => {
              await sql(work, id);
              if (id === "b") throw new Error("stale");
            })
            .catch(() => undefined);
          return 7;
        }),
      ),
    );
    expect(answer).toBe(7);
    expect(log).toEqual([
      "shop 1:begin",
      "ledger 1:begin",
      "shop 2:begin",
      "shop 2:a",
      "shop 2:b",
      "shop 2:rollback",
      "ledger 1:commit",
      "shop 1:commit",
    ]);
  });

  it("lead back to the transaction that is open", async () => {
    const log: string[] = [];
    await withWork(two(log), ann, delivery(log), (work) =>
      work.on("shop").transaction(async (work) => {
        await work.on("ledger").transaction(async (work) => {
          await sql(work.on("shop"), "order");
          await work.on("shop").transaction((work) => sql(work, "line"));
          await work.on("shop").raise([event("Ordered")]);
        });
      }),
    );
    expect(log).toEqual([
      "shop 1:begin",
      "ledger 1:begin",
      "shop 1:order",
      "shop 2:begin",
      "shop 2:line",
      "shop 2:commit",
      "ledger 1:commit",
      "shop 1:commit",
      "deliver Ordered",
    ]);
  });

  it("take no call from outside the open transaction, whichever they are on", async () => {
    const log: string[] = [];
    await withWork(two(log), ann, quiet, async (outer) => {
      const bills = outer.on("ledger");
      await outer.on("shop").transaction(async (work) => {
        await expect(sql(bills, "bill")).rejects.toThrow(/use the `work` it hands its body/);
        await sql(work.on("ledger"), "bill");
        const orders = work;
        await work.on("ledger").transaction(async () => {
          await expect(sql(orders, "order")).rejects.toThrow(/use the `work` it hands its body/);
        });
      });
      await sql(bills, "after");
    });
    expect(log.filter((l) => /bill|order|after/.test(l))).toEqual([
      "ledger 0:bill",
      "ledger 0:after",
    ]);
  });

  it("are not named in an app with one", async () => {
    await withWork(fake([]), ann, quiet, async (work) => {
      expect(() => work.on("sales")).toThrow("no database 'sales'");
      await work.transaction(async (work) => {
        expect(() => work.on("sales")).toThrow("no database 'sales'");
      });
    });
  });

  it("make a store say which one it is on", async () => {
    await withWork(two([]), ann, quiet, async (work) => {
      await expect(sql(work, "where?")).rejects.toThrow(/several databases/);
      expect(() => work.on("typo")).toThrow(/no database 'typo'/);
    });
  });

  it("are both waited for", async () => {
    const log: string[] = [];
    await expect(
      withWork(two(log), ann, quiet, (work) =>
        work.on("shop").transaction(async (work) => void sql(work.on("ledger"), "bill")),
      ),
    ).rejects.toThrow(/not awaited/);
    expect(log).toEqual(["shop 1:begin", "ledger 0:bill", "shop 1:rollback"]);
  });
});

describe("what a work is typed as", () => {
  type Ann = typeof ann;
  const openRows = (work: HandedWork<Ann>) => own(work).caller.tenant;

  it("opens a store for the caller it names", async () => {
    await withWork(fake([]), ann, quiet, async (work) => expect(openRows(work)).toBe("acme"));
    await withWork(fake([]), anonymousScope(), quiet, async (work) => {
      // @ts-expect-error nobody has no rows of a tenant
      const refused = () => openRows(work);
      expect(refused).toBeTypeOf("function");
    });
  });

  it("is not made by hand", () => {
    // @ts-expect-error an object with a caller is not a work
    expect(() => openRows({ caller: ann })).toThrow("made by hand");
  });

  it("opens no transaction and names no other caller in hand-written code", () => {
    const uses = (work: HandedWork<Ann>) => [
      // @ts-expect-error
      work.transaction,
      // @ts-expect-error
      work.as,
      // @ts-expect-error
      work.apart,
      // @ts-expect-error
      work.run,
    ];
    expect(uses).toBeTypeOf("function");
  });
});

describe("the work of code without an entry", () => {
  const open = (log: string[], caller: () => typeof ann = () => ann) =>
    unboundedWork(fake(log), caller, delivery(log));

  it("is on a database by name, in an app with several", async () => {
    const log: string[] = [];
    const own = (name: string) => fake(log, `${name} `);
    const connection = (name: string) => fake(log, `${name} beside `);
    const work = unboundedWork(fake(log), () => ann, quiet, { own, connection }).on("shop");
    await work.transaction(async (work) => {
      // A store of the body says its database again, and is in the transaction.
      await sql(work.on("shop"), "order");
      await sql(work.on("ledger"), "bill");
    });
    expect(log).toEqual(["shop 1:begin", "shop 1:order", "ledger beside 0:bill", "shop 1:commit"]);
    expect(() => open([]).on("shop")).toThrow("no database 'shop'");
  });

  it("runs two transactions side by side, each delivering its own events", async () => {
    const log: string[] = [];
    const work = open(log);
    await Promise.all(
      ["a", "b"].map((name) =>
        work.transaction(async (work) => {
          await sql(work, name);
          await work.raise([event(name)]);
        }),
      ),
    );
    expect(log.filter((l) => l.endsWith("commit"))).toHaveLength(2);
    for (const name of ["a", "b"])
      expect(log.indexOf(`deliver ${name}`)).toBeGreaterThan(log.indexOf(`1:${name}`));
    await sql(work, "still open");
    expect(log.at(-1)).toBe("0:still open");
  });

  it("asks for its caller at each use, once per transaction", async () => {
    let who: typeof ann = ann;
    const work = open([], () => who);
    expect(work.caller).toBe(ann);
    await work.transaction(async (inner) => {
      who = bob as typeof ann;
      expect([inner.caller, work.caller]).toEqual([ann, bob]);
    });
    await work.as("someone").transaction(async (work) => expect(work.caller).toBe("someone"));
  });

  it("keeps the rules inside its transactions", async () => {
    const work = open([]);
    let kept: Work<unknown> | undefined;
    await work.transaction(async (work) => {
      kept = work;
    });
    await expect(sql(kept!, "late")).rejects.toThrow(/after the work it was opened for ended/);
    await expect(work.transaction(async (work) => void sql(work, "forgotten"))).rejects.toThrow(
      /was not awaited/,
    );
  });

  it("writes nothing apart: it may stand on an open transaction", async () => {
    await expect(open([]).apart(systemScope("access record"), async () => {})).rejects.toThrow(
      /before the entry opens its `work`/,
    );
  });
});

describe("rows written in id order", () => {
  const row = (id: string) => ({ id });
  const save = async (work: Work<unknown>, { id }: { id: string }) => {
    await sql(work, id);
    await work.raise([event(`saved ${id}`)]);
  };

  it("writes them by id and raises what they raised in the order given, after the commit", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, delivery(log), (work) =>
      work.inIdOrder([row("c"), undefined, row("a"), row("b")], save),
    );
    expect(log).toEqual([
      "1:begin",
      "1:a",
      "1:b",
      "1:c",
      "1:commit",
      "deliver saved c",
      "deliver saved a",
      "deliver saved b",
    ]);
  });

  it("writes a row given twice once, with all it raised", async () => {
    const log: string[] = [];
    const twice = row("b");
    await withWork(fake(log), ann, delivery(log), (work) =>
      work.inIdOrder([twice, row("a"), twice], save),
    );
    expect(log).toEqual([
      "1:begin",
      "1:a",
      "1:b",
      "1:commit",
      "deliver saved b",
      "deliver saved a",
    ]);
  });

  it("records the durable ones in the transaction, in the order given", async () => {
    const log: string[] = [];
    const durable = delivery(log, {
      record: async (raised, db) => {
        for (const r of raised) await (db as Fake).sql(`record ${r.event.type}`);
        return [];
      },
    });
    await withWork(fake(log), ann, durable, (work) => work.inIdOrder([row("b"), row("a")], save));
    expect(log).toEqual([
      "1:begin",
      "1:a",
      "1:b",
      "1:record saved b",
      "1:record saved a",
      "1:commit",
    ]);
  });

  it("raises nothing when one of them fails", async () => {
    const log: string[] = [];
    const failing = async (work: Work<unknown>, r: { id: string }) => {
      await save(work, r);
      if (r.id === "b") throw new Error("stale");
    };
    await expect(
      withWork(fake(log), ann, delivery(log), (work) =>
        work.inIdOrder([row("b"), row("a")], failing),
      ),
    ).rejects.toThrow("stale");
    expect(log).toEqual(["1:begin", "1:a", "1:b", "1:rollback"]);
  });

  it("writes in the open transaction, which one that fails ends", async () => {
    const log: string[] = [];
    const rows = [row("b"), row("a")];
    await withWork(fake(log), ann, delivery(log), (work) =>
      work.transaction((work) => work.inIdOrder(rows, save)),
    );
    expect(log.slice(0, 4)).toEqual(["1:begin", "1:a", "1:b", "1:commit"]);

    const failing = async (): Promise<void> => {
      throw new Error("stale");
    };
    const caught = withWork(fake(log), ann, delivery(log), (work) =>
      work.transaction((work) => work.inIdOrder(rows, failing).catch(() => undefined)),
    );
    await expect(caught).rejects.toThrow("its error was caught, so it was rolled back");
    expect(log.at(-1)).toBe("1:rollback");
  });

  it("gets a savepoint in a hand-written body, which may catch what one throws", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, delivery(log), (work) =>
      work.calling((work) => work.inIdOrder([row("a")], save)),
    );
    expect(log.slice(0, 5)).toEqual(["1:begin", "2:begin", "2:a", "2:commit", "1:commit"]);
  });
});

describe("the transaction of a request", () => {
  const reads = { reads: true };
  const writes = { reads: false };
  const request = <T>(
    log: string[],
    how: { reads: boolean; at?: string },
    body: (work: Work<unknown>) => Promise<T>,
    over?: Partial<Delivery>,
  ) => withWork(fake(log), ann, delivery(log, over), (work) => work.request(body, how));

  it("opens with the first store call, and not at all without one", async () => {
    const log: string[] = [];
    await request(log, reads, async () => void log.push("answered"));
    expect(log).toEqual(["answered"]);
    await request(log, writes, async (work) => {
      log.push("checked");
      await sql(work, "a");
      await sql(work, "b");
      log.push("answered");
    });
    expect(log.slice(1)).toEqual(["checked", "1:begin", "1:a", "1:b", "answered", "1:commit"]);
  });

  it("tells whether it may write, in a body that joined it and in a savepoint too", async () => {
    const seen = async (how: { reads: boolean }) =>
      request([], how, async (work) => [
        mayWrite(work),
        await work.join(async (work) => mayWrite(work)),
        await work.transaction(async (work) => mayWrite(work)),
      ]);
    expect(await seen(reads)).toEqual([false, false, false]);
    expect(await seen(writes)).toEqual([true, true, true]);
    await withWork(fake([]), ann, quiet, async (work) => expect(mayWrite(work)).toBe(false));
  });

  it("tells whether it is open", async () => {
    await withWork(fake([]), ann, quiet, async (work) => {
      await sql(work, "outside");
      expect(hasOpened(work)).toBe(false);
      await work.request(async (work) => {
        expect(hasOpened(work)).toBe(false);
        await sql(work, "a");
        expect(hasOpened(work)).toBe(true);
      }, reads);
    });
  });

  it("is one for two calls at once", async () => {
    const log: string[] = [];
    await request(log, writes, (work) => Promise.all([sql(work, "a"), sql(work, "b")]));
    expect(log).toEqual(["1:begin", "1:a", "1:b", "1:commit"]);
  });

  it("reads one snapshot, and runs at the level its route names", async () => {
    const log: string[] = [];
    await request(log, reads, (work) => sql(work, "a"));
    await request(log, { ...writes, at: "serializable" }, (work) => sql(work, "b"));
    expect(log).toEqual([
      "1:begin repeatable read read only",
      "1:a",
      "1:commit",
      "1:begin serializable",
      "1:b",
      "1:commit",
    ]);
  });

  it("is undone by an error, which is the answer", async () => {
    const log: string[] = [];
    const refusal = new Error("422");
    const failing = request(log, writes, async (work) => {
      await sql(work, "a");
      await work.raise([event("Placed")]);
      throw refusal;
    });
    await expect(failing).rejects.toBe(refusal);
    expect(log).toEqual(["1:begin", "1:a", "1:rollback"]);
  });

  it("answers with the error of its commit", async () => {
    const conflict = Object.assign(new Error("could not serialize"), { code: "40001" });
    const db = {
      async transaction(body: (tx: Db) => Promise<unknown>) {
        await body({ transaction: null } as unknown as Db);
        throw conflict;
      },
    } as unknown as Db;
    const log: string[] = [];
    const lost = withWork(db, ann, delivery(log), (work) =>
      work.request(async (work) => {
        await work.run(async () => {});
        await work.raise([event("Placed")]);
      }, writes),
    );
    await expect(lost).rejects.toBe(conflict);
    expect(log, "nothing goes out for work that was not stored").toEqual([]);
  });

  it("answers with the refusal of a connection", async () => {
    const away = new Error("ECONNREFUSED");
    const db = { transaction: () => Promise.reject(away) } as unknown as Db;
    const asked = withWork(db, ann, quiet, (work) =>
      work.request((work) => work.run(async () => {}), reads),
    );
    await expect(asked).rejects.toBe(away);
  });

  it("sends what every body in it raised after its commit, and runs a write apart then", async () => {
    const log: string[] = [];
    await request(log, writes, async (work) => {
      await work.join(async (work) => {
        await sql(work, "a");
        await work.raise([event("One")]);
        await afterwards(work, async () => void log.push("forget the copy"));
      });
      await work.transaction((work) => work.raise([event("Two")]));
      await work.apart(systemScope("record"), (work) => sql(work, "record"));
    });
    expect(log).toEqual([
      "1:begin",
      "1:a",
      "2:begin",
      "2:commit",
      "1:commit",
      "forget the copy",
      "0:record",
      "deliver One",
      "deliver Two",
    ]);
  });

  it("refuses the outer `work` while it runs", async () => {
    await withWork(fake([]), ann, quiet, (outer) =>
      outer.request(async () => {
        await expect(sql(outer, "a")).rejects.toThrow(/use the `work` it hands its body/);
      }, writes),
    );
  });

  it("opens after the count of a route that counts first", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      countsBefore(
        work,
        (route) => work.request(route, writes),
        async (work) => {
          await counted(work, () => sql(work, "count"));
          await sql(work, "a");
        },
      ),
    );
    expect(log).toEqual(["0:count", "1:begin", "1:a", "1:commit"]);
  });

  it("leaves each body of an app with several databases its own", async () => {
    const log: string[] = [];
    const dbs: Record<string, Db> = { one: fake(log, "one "), two: fake(log, "two ") };
    await withWork(
      (name) => dbs[name],
      ann,
      quiet,
      (work) =>
        work.request(async (work) => {
          await sql(work.on("one"), "a");
          await work.on("two").join((work) => sql(work, "b"));
        }, reads),
    );
    expect(log).toEqual(["one 0:a", "two 1:begin", "two 1:b", "two 1:commit"]);
  });

  it("stores the records of a read in transactions of their own, before the answer", async () => {
    const log: string[] = [];
    const record = (work: Work<unknown>, name: string) =>
      work.recording(async (work) => {
        await sql(work, name);
        await work.raise([event(name)]);
      });
    await request(log, reads, async (work) => {
      await sql(work, "first");
      await record(work, "one");
      // The sender of a recorded query reads on, in the same snapshot.
      await work.join(async (work) => {
        await sql(work, "second");
        await record(work, "two");
      });
      await sql(work, "third");
    });
    const stored = (name: string) => ["1:begin", `1:${name}`, "1:commit", `deliver ${name}`];
    expect(log).toEqual([
      ...["1:begin repeatable read read only", "1:first", "1:second", "1:third", "1:commit"],
      ...stored("one"),
      ...stored("two"),
    ]);
    // In a request that writes, the record commits with the rest.
    const other: string[] = [];
    await request(other, writes, (work) => work.recording((work) => sql(work, "record")));
    expect(other).toEqual(["1:begin", "1:record", "1:commit"]);
    // A record that cannot be stored is the answer, and never as the error that refused it:
    // a unique key of the record is no conflict of the caller's.
    const cause = Object.assign(new Error("taken"), { code: "23505" });
    const failing = request([], reads, (work) => work.recording(() => Promise.reject(cause)));
    await expect(failing).rejects.toSatisfy(
      (error: Error & { code?: string }) => error.code === undefined && error.cause === cause,
    );
    // A read that failed answered no rows.
    const failed: string[] = [];
    const answer = request(failed, reads, async (work) => {
      await sql(work, "read");
      await record(work, "one");
      throw new Error("no such row");
    });
    await expect(answer).rejects.toThrow("no such row");
    expect(failed).toEqual(["1:begin repeatable read read only", "1:read", "1:rollback"]);
  });

  it("does not commit after a statement failed, whoever caught its error", async () => {
    const refused = () => Promise.reject(Object.assign(new Error("not a uuid"), { code: "22P02" }));
    const caught = async (work: Work<unknown>) => {
      await sql(work, "stored");
      await work.run(refused).catch(() => undefined);
    };
    const log: string[] = [];
    await expect(request(log, writes, caught)).rejects.toBeInstanceOf(UndoneWork);
    expect(log).toEqual(["1:begin", "1:stored", "1:rollback"]);
    // The savepoint around it is what is undone, by its own refusal.
    const saved: string[] = [];
    await request(saved, writes, async (work) => {
      await sql(work, "kept");
      await work.transaction(caught).catch(() => undefined);
      await work.transaction(() => work.run(refused)).catch(() => undefined);
    });
    expect(saved).toContain("1:commit");
    // An error that is not the database's leaves the transaction as it was.
    const other: string[] = [];
    await request(other, writes, (work) =>
      work.run(() => Promise.reject(new Error("no row"))).catch(() => undefined),
    );
    expect(other).toEqual(["1:begin", "1:commit"]);
  });
});

describe("the rows a store keeps for its own writes", () => {
  const inTransaction = (body: (work: Work<unknown>) => Promise<void>) =>
    withWork(fake([]), ann, quiet, (work) => work.request(body, { reads: false }));
  const row = (work: Work<unknown>) => kept(work, "orders", "1");

  it("are those of the transaction, whichever body kept them", async () => {
    await inTransaction(async (work) => {
      keep(work, "orders", "1", "loaded");
      await work.join(async (inner) => {
        expect(row(inner)).toBe("loaded");
        keep(inner, "orders", "1", "written");
      });
      expect(row(work)).toBe("written");
      expect(kept(work, "lines", "1")).toBeUndefined();
      await work.transaction(async (inner) => {
        expect(row(inner)).toBe("written");
        keep(inner, "orders", "1", undefined);
        expect(row(inner)).toBeUndefined();
      });
      expect(row(work)).toBeUndefined();
    });
  });

  it("go with the savepoint that is rolled back", async () => {
    await inTransaction(async (work) => {
      keep(work, "orders", "1", "before");
      const failed = work.transaction(async (outer) => {
        await outer.transaction(async (inner) => keep(inner, "orders", "1", "half"));
        expect(row(outer)).toBe("half");
        throw new Error("no");
      });
      await expect(failed).rejects.toThrow("no");
      expect(row(work)).toBe("before");
    });
  });

  it("are none outside a transaction", async () => {
    await withWork(fake([]), ann, quiet, async (work) => {
      keep(work, "orders", "1", "loaded");
      expect(row(work)).toBeUndefined();
      await work.transaction(async (inner) => keep(inner, "orders", "1", "written"));
      expect(row(work)).toBeUndefined();
    });
  });
});

describe("a body that joins", () => {
  it("opens a transaction, and no savepoint inside one", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      work.join(async (work) => {
        await sql(work, "a");
        await work.join((work) => sql(work, "b"));
      }),
    );
    expect(log).toEqual(["1:begin", "1:a", "1:b", "1:commit"]);
  });

  it("is a body of its own, whose `work` ends with it", async () => {
    await withWork(fake([]), ann, quiet, (work) =>
      work.transaction(async (work) => {
        let kept!: Work<unknown>;
        await work.join(async (inner) => {
          expect(bodyOf(inner)).not.toBe(bodyOf(work));
          kept = inner;
          await expect(sql(work, "outer")).rejects.toThrow(/use the `work` it hands its body/);
        });
        await expect(sql(kept, "late")).rejects.toBeInstanceOf(LateStoreCall);
        await sql(work, "again");
      }),
    );
  });

  it("undoes the transaction it joined, even when its error is caught", async () => {
    const log: string[] = [];
    const caught = (work: Work<unknown>) =>
      work
        .join(async (work) => {
          await sql(work, "half");
          throw new Error("declared");
        })
        .catch(() => undefined);
    const answer = withWork(fake(log), ann, quiet, (work) =>
      work.request(caught, { reads: false }),
    );
    await expect(answer).rejects.toThrow(/failed in this transaction and its error was caught/);
    expect(log).toEqual(["1:begin", "1:half", "1:rollback"]);
  });

  it("undoes only the savepoint around it", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      work.request(
        async (work) => {
          await sql(work, "a");
          await work
            .transaction((work) =>
              work.join(async (work) => {
                await sql(work, "half");
                throw new Error("declared");
              }),
            )
            .catch(() => undefined);
          await sql(work, "b");
        },
        { reads: false },
      ),
    );
    expect(log).toEqual(["1:begin", "1:a", "2:begin", "2:half", "2:rollback", "1:b", "1:commit"]);
  });
});

describe("a body that calls hand-written code", () => {
  const half = (work: Work<unknown>) =>
    work.join(async (work) => {
      await sql(work, "half");
      throw new Error("declared");
    });

  it("gives each body on its `work` a savepoint: that code may catch what one throws", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      work.request(
        (work) =>
          work.calling(async (work) => {
            await sql(work, "a");
            await half(work).catch(() => undefined);
            await half(work.as(bob)).catch(() => undefined);
            await work.join((work) => sql(work, "b"));
          }),
        { reads: false },
      ),
    );
    const undone = ["2:begin", "2:half", "2:rollback"];
    const kept = ["2:begin", "2:b", "2:commit"];
    expect(log).toEqual(["1:begin", "1:a", ...undone, ...undone, ...kept, "1:commit"]);
  });

  it("opens a transaction, and no savepoint of its own inside one", async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, async (work) => {
      await work.calling((work) => sql(work, "a"));
      await work.transaction((work) => work.calling((work) => sql(work, "b")));
    });
    expect(log).toEqual(["1:begin", "1:a", "1:commit", "1:begin", "1:b", "1:commit"]);
  });

  it("undoes the transaction it joined with its own error", async () => {
    const answer = withWork(fake([]), ann, quiet, (work) =>
      work.request(
        (work) => work.calling(() => Promise.reject(new Error("declared"))).catch(() => undefined),
        { reads: false },
      ),
    );
    await expect(answer).rejects.toThrow(/its error was caught/);
  });
});
