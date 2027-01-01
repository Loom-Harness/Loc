// The node kit's row marks (`kit/node/platform/row`) and the wait for an act
// whose gate queries (`kit/node/platform/gate`), which D-GATED-WRITES rests on.  What must NOT compile is
// stated with `@ts-expect-error`: `npm run test:typecheck` fails when one of
// those lines starts to compile.
import { describe, expect, it } from "vitest";
import {
  asLoaded,
  assertPassed,
  belowStored,
  change,
  gatedAsync,
  instanceOf,
  loadedTenant,
  pass,
  readingAside,
  removed as removeStored,
  rowsBefore,
  saved,
  stored,
  widenedFirst,
} from "~/platform/gate";
import type { Acted, Actor, Changed, Loaded, New, ReadOnlyRow, Removed } from "~/platform/row";
import { anonymousScope, type Db, principalScope, reactionScope } from "~/platform/store";
import {
  type Delivery,
  type HandedWork,
  handOn,
  LateStoreCall,
  mayRaiseOn,
  type Work,
  withWork,
} from "~/platform/work";

class Order {
  private _code = "A";
  _version = 1;
  tags: string[] = ["x"];
  extra: string[] | null = ["x"];
  get code(): string {
    return this._code;
  }
  ship(carrier: string): void {
    this._code = carrier;
  }
  pullEvents(): string[] {
    return [];
  }
}
type Row = ReadOnlyRow<Order, "ship">;
const store = {
  save: (row: Changed<Row>) => row.code,
  insert: (row: New<Row>) => row.code,
  remove: (row: Removed<Row>) => row.code,
};
const loaded = new Order() as unknown as Loaded<Row>;
const changed = new Order() as unknown as Changed<Row>;
const fresh = new Order() as unknown as New<Row>;
const removed = new Order() as unknown as Removed<Row>;

/** A write that has succeeded. */
const done = Promise.resolve();

describe("a marked row", () => {
  it("goes to its own store method and to no other", () => {
    expect([store.save(changed), store.insert(fresh), store.remove(removed)]).toEqual([
      "A",
      "A",
      "A",
    ]);
    // @ts-expect-error nothing has changed a row that was only loaded
    store.save(loaded);
    // @ts-expect-error a new row is inserted
    store.save(fresh);
    // @ts-expect-error a removed row is not saved again
    store.save(removed);
    // @ts-expect-error a loaded row exists already
    store.insert(loaded);
    // @ts-expect-error
    store.insert(removed);
    // @ts-expect-error a loaded row has not passed its destroy gate
    store.remove(loaded);
    // @ts-expect-error
    store.remove(fresh);
  });

  it("may have a field named like a mark", () => {
    class Parcel {
      loaded = false;
      changed = 1;
      fresh = "f";
      removed: Date | null = null;
    }
    type ParcelRow = ReadOnlyRow<Parcel>;
    // A mark that were a plain field would make each of these `never`.
    const parcel = new Parcel() as Parcel & Loaded<ParcelRow>;
    const loadedField: boolean = parcel.loaded;
    const changedField: number = (parcel as unknown as Changed<ParcelRow>).changed;
    const freshField: string = (parcel as unknown as New<ParcelRow>).fresh;
    const removedField: Date | null = (parcel as unknown as Removed<ParcelRow>).removed;
    expect([loadedField, changedField, freshField, removedField]).toEqual([false, 1, "f", null]);
    // @ts-expect-error the fields do not stand in for the mark
    const unmarked: Loaded<ParcelRow> = new Parcel();
    expect(unmarked.loaded).toBe(false);
  });

  it("is not made by hand or by copying", () => {
    // @ts-expect-error a domain object carries no mark
    store.save(new Order());
    // @ts-expect-error a copy loses it
    store.save({ ...changed });
    // @ts-expect-error
    store.insert({ ...fresh });
    // @ts-expect-error
    store.remove({ ...removed });
    expect(loaded.code).toBe("A");
  });

  it("is read, and changed by nothing on it", () => {
    const changes = [
      // @ts-expect-error an operation
      () => loaded.ship("DHL"),
      // @ts-expect-error a store's hook
      () => loaded.pullEvents(),
      // @ts-expect-error a store's field
      () => loaded._version,
      // @ts-expect-error a list
      () => loaded.tags.push("y"),
      // @ts-expect-error a list that may be absent
      () => loaded.extra?.push("y"),
      // @ts-expect-error
      () => loaded.extra?.reverse(),
      // @ts-expect-error a field
      () => (loaded.tags = []),
    ];
    expect(changes).toHaveLength(7);
    expect(loaded.tags[0]).toBe("x");
  });
});

describe("what an act hands back", () => {
  it("is saved, and for a new row still inserted", () => {
    const act = <T extends Loaded<Row> | New<Row> | Changed<Row>>(row: T) =>
      row as unknown as Acted<T, New<Row>, Changed<Row>>;
    expect([
      store.save(act(loaded)),
      store.save(act(act(loaded))),
      store.insert(act(fresh)),
    ]).toEqual(["A", "A", "A"]);
    // @ts-expect-error
    store.save(act(fresh));
    // @ts-expect-error
    store.insert(act(loaded));
  });
});

describe("the class behind a row", () => {
  type LoadedOrder = Loaded<Row, Order>;
  const work = {} as HandedWork<unknown>;

  it("is what a store and a gate mark as its row, and no other class", () => {
    class Parcel {
      weight = 1;
    }
    // Checked, never run: the marks are types.
    const typed = () => {
      const row: LoadedOrder = asLoaded<LoadedOrder>(work, new Order());
      // @ts-expect-error a parcel is no order
      asLoaded<LoadedOrder>(work, new Parcel());
      // @ts-expect-error
      pass<New<Row, Order>>(work, new Parcel(), "new");
      // @ts-expect-error a body does not run an operation itself
      row.ship("DHL");
      instanceOf(row).ship("DHL");
      const absent: Order | null = instanceOf(row as LoadedOrder | null);
      return absent;
    };
    expect(typed).toBeTypeOf("function");
  });
});

describe("whom a gate judges", () => {
  it("is somebody", () => {
    const judge = (actor: Actor<{ id: string }>) => actor.user.id;
    expect(judge(principalScope({ id: "ana" }, null))).toBe("ana");
    expect(judge(reactionScope({ id: "" }, null, "Paid"))).toBe("");
    // @ts-expect-error nobody is signed in
    expect(() => judge(anonymousScope())).toThrow();
  });
});

/** A `work` whose entry never ends. */
function open<Caller>(caller: Caller): Work<Caller> {
  let opened!: Work<Caller>;
  void withWork({} as Db, caller, {} as Delivery, (work) => {
    opened = work;
    return new Promise(() => {});
  });
  return opened;
}
const work = open(principalScope({ id: "ana" }, "acme"));

describe("the entry a row was changed in", () => {
  const later = open(principalScope({ id: "bo" }, "acme"));
  const elsewhere = /not loaded or made in this request.* load it again/;

  it("is the only one whose store takes it", async () => {
    const row = asLoaded(work, {});
    await gatedAsync(work, row, "relabelNote", async () => undefined);
    expect(() => assertPassed(later, row, "changed", "Order")).toThrow(elsewhere);
    // The same request, for another caller and as a hand-written body holds it.
    for (const same of [work.as(anonymousScope()), handOn(work)]) {
      expect(() => assertPassed(same, row, "changed", "Order")).not.toThrow();
      await saved(row, done);
    }
  });

  it("is the only one an act takes it in, changed or not", async () => {
    const run = async () => undefined;
    const row = asLoaded(work, {});
    for (const [act, taken] of [
      ["as it was loaded", row],
      ["changed", await gatedAsync(work, asLoaded(work, {}), "a", run).then(() => row)],
      ["new", pass(work, {}, "new")],
      ["never loaded", {}],
    ] as const) {
      expect(() => gatedAsync(later, taken, "relabelNote", run), act).toThrow(elsewhere);
      expect(() => pass(later, taken, "removed"), act).toThrow(elsewhere);
    }
    await gatedAsync(work, row, "relabelNote", run);
    expect(() => assertPassed(work, row, "changed", "Order")).not.toThrow();
  });

  it("is over when its `work` is", async () => {
    let kept!: Work<unknown>;
    const row = {};
    await withWork({} as Db, null, {} as Delivery, async (opened) => {
      kept = opened;
      pass(kept, row, "new");
    });
    for (const late of [
      () => pass(kept, {}, "new"),
      () => assertPassed(kept, row, "new", "Order"),
      () => mayRaiseOn(handOn(kept)),
    ])
      expect(late).toThrow(LateStoreCall);
  });

  it("is not named by a `work` made by hand", () => {
    const admin = { value: principalScope({ id: "root" }, "acme") };
    const handed = handOn(work);
    const Maker = handed.constructor as new (caller: unknown) => typeof handed;
    const forged = [
      Object.create(work, { caller: admin }),
      Object.create(handed, { caller: admin }),
      new Proxy(handed, {
        get: (on, key) => (key === "caller" ? admin.value : Reflect.get(on, key)),
      }),
      new Maker(admin.value),
    ];
    for (const one of forged) {
      const row = asLoaded(work, {});
      expect(() => pass(one, row, "new")).toThrow("made by hand");
      expect(() => gatedAsync(one, row, "relabelNote", async () => undefined)).toThrow(
        "made by hand",
      );
      expect(() => assertPassed(work, row, "new", "Order")).toThrow("as it was loaded");
    }
    // What a body holds has no method that names another caller, or reaches the store.
    for (const method of ["as", "on", "run", "transaction", "raise", "apart"])
      expect(method in handed, method).toBe(false);
  });
});

describe("a row that belongs to a tenant", () => {
  const acme = "0a0a0a0a-0000-4000-8000-000000000001";
  const globex = "0b0b0b0b-0000-4000-8000-000000000002";
  const home = open(principalScope({ id: "gil" }, acme));
  const inGlobex = home.as(principalScope({ id: "gil" }, globex));
  const system = home.as(reactionScope({ id: "" }, null, "tick"));
  const run = async () => undefined;
  const another = /belongs to another tenant/;
  const memo = (tenantId = acme) => ({ tenantId });

  it("is changed, stored and removed by a caller of that tenant only", async () => {
    const row = asLoaded(home, memo(), "tenantId");
    expect(() => gatedAsync(inGlobex, row, "stampMemo", run)).toThrow(another);
    expect(() => pass(inGlobex, row, "removed")).toThrow(another);
    await gatedAsync(home, row, "stampMemo", run);
    expect(() => assertPassed(inGlobex, row, "changed", "Memo")).toThrow(another);
    expect(() => assertPassed(home, row, "changed", "Memo")).not.toThrow();
    await saved(row, done);
    const upper = home.as(principalScope({ id: "gil" }, acme.toUpperCase()));
    expect(() => assertPassed(upper, row, "changed", "Memo")).not.toThrow();
  });

  it("read across tenants is changed in its own", async () => {
    const row = asLoaded(home, memo(globex), "tenantId");
    expect(() => gatedAsync(home, row, "stampMemo", run)).toThrow(another);
    await gatedAsync(inGlobex, row, "stampMemo", run);
    expect(() => assertPassed(inGlobex, row, "changed", "Memo")).not.toThrow();
  });

  it("is held to no tenant by a caller without one", async () => {
    const row = asLoaded(system, memo(globex), "tenantId");
    await gatedAsync(system, row, "stampMemo", run);
    expect(() => assertPassed(system, row, "changed", "Memo")).not.toThrow();
  });

  it("is stored where it was made", async () => {
    const row = pass(home, memo(""), "new", "tenantId");
    expect(() => assertPassed(inGlobex, row, "new", "Memo")).toThrow(another);
    await gatedAsync(home, row, "stampMemo", run);
    expect(() => assertPassed(home, row, "new", "Memo")).not.toThrow();
  });

  it("is changed where it was loaded, when a rule admits another tenant's rows", async () => {
    const row = asLoaded(home, memo(globex), "tenantId", true);
    await gatedAsync(home, row, "stampMemo", run);
    const kept = asLoaded(home, memo(acme), "tenantId", true);
    expect(() => gatedAsync(inGlobex, kept, "stampMemo", run)).toThrow(another);
  });

  it("is updated in the tenant it was stored in, whatever it names by now", async () => {
    const row = asLoaded(home, memo(), "tenantId");
    row.tenantId = globex;
    expect(loadedTenant(row)).toBe(acme);
    // A new one is stored in the tenant its insert gave it.
    const made = pass(home, memo(""), "new", "tenantId");
    made.tenantId = globex;
    await stored(made, done);
    made.tenantId = acme;
    expect(loadedTenant(made)).toBe(globex);
  });
});

describe("an act whose gate queries", () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));

  it("keeps its row from being saved until it settles", async () => {
    const row = asLoaded(work, {});
    const act = gatedAsync(work, row, "relabelNote", async () => 7);
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow(
      "relabelNote was not awaited before the row was saved",
    );
    expect(await act).toBe(7);
    expect(() => assertPassed(work, row, "changed", "Order")).not.toThrow();
  });

  it("hands a refusal to the caller that awaits, and crashes nobody that does not", async () => {
    const refuse = async () => {
      throw new Error("Forbidden");
    };
    await expect(gatedAsync(work, asLoaded(work, {}), "a", refuse)).rejects.toThrow("Forbidden");
    const unhandled: unknown[] = [];
    const note = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", note);
    const row = asLoaded(work, {});
    void gatedAsync(work, row, "b", refuse);
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow("b was not awaited");
    await settle();
    process.off("unhandledRejection", note);
    expect(unhandled).toEqual([]);
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow("as it was loaded");
  });

  it("holds back its own row only", async () => {
    const row = asLoaded(work, {});
    await gatedAsync(work, row, "b", async () => undefined);
    const act = gatedAsync(work, asLoaded(work, {}), "a", async () => undefined);
    expect(() => assertPassed(work, row, "changed", "Order")).not.toThrow();
    await act;
  });

  it("takes a row by what a gate made it, whatever its type says", async () => {
    const row = asLoaded(work, {});
    for (const as of ["new", "changed", "removed"] as const)
      expect(() => assertPassed(work, row, as, "Order"), as).toThrow("as it was loaded");
    pass(work, row, "new");
    await gatedAsync(work, row, "relabelNote", async () => undefined);
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow("this one is new");
    expect(() => assertPassed(work, row, "new", "Order")).not.toThrow();
    await stored(row, done);
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow("as it was loaded");
    await gatedAsync(work, row, "relabelNote", async () => undefined);
    expect(() => assertPassed(work, row, "removed", "Order")).toThrow("this one is changed");
    expect(() => assertPassed(work, row, "changed", "Order")).not.toThrow();
  });

  it("keeps a row whose gate refused, and refuses one whose operation failed partway", async () => {
    const row = asLoaded(work, { status: "open" });
    await gatedAsync(work, row, "relabelNote", async () => undefined);
    const refused = gatedAsync(work, row, "shipNote", async () => {
      throw new Error("Forbidden");
    });
    await expect(refused).rejects.toThrow("Forbidden");
    expect(() => assertPassed(work, row, "changed", "Order")).not.toThrow();
    await saved(row, done);
    const half = gatedAsync(work, row, "bumpNote", async () =>
      change(row, "bumpNote", () => {
        row.status = "bumped";
        throw new Error("Precondition failed");
      }),
    );
    await expect(half).rejects.toThrow("Precondition failed");
    expect(() => gatedAsync(work, row, "relabelNote", async () => undefined)).toThrow(
      "relabelNote: bumpNote failed partway",
    );
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow("bumpNote failed partway");
  });

  it("counts every act still running on a row", async () => {
    const row = asLoaded(work, {});
    let finish = () => {};
    const slow = gatedAsync(work, row, "slow", () => new Promise<void>((done) => (finish = done)));
    await gatedAsync(work, row, "quick", async () => undefined);
    expect(() => assertPassed(work, row, "changed", "Order")).toThrow("slow was not awaited");
    finish();
    await slow;
    expect(() => assertPassed(work, row, "changed", "Order")).not.toThrow();
  });
});

describe("a find across tenants in a hand-written body", () => {
  // A connection whose `transaction` hands on another one: enough for the order of calls.
  const db = (): Db =>
    ({ transaction: (body: (tx: Db) => Promise<unknown>) => body(db()) }) as unknown as Db;
  const quiet: Delivery = {
    record: async (raised) => raised,
    deliver: async () => {},
    failed: () => {},
    unwritten: () => {},
  };
  const ann = principalScope({ id: "ann" }, "acme");
  /** A repository as generated: private state, and a store method that takes a marked row. */
  class Orders {
    readonly #work: Work<unknown>;
    constructor(work: Work<unknown>) {
      this.#work = work;
    }
    async findAnywhere(): Promise<string> {
      return `for ${(this.#work.caller as { tenant: string }).tenant}`;
    }
    async all(): Promise<string> {
      return this.findAnywhere();
    }
    async insert(): Promise<void> {
      assertPassed(this.#work, pass(this.#work, new Order(), "new"), "new", "Order");
    }
  }
  const handed = (work: Work<unknown>) => widenedFirst(work, new Orders(work), ["findAnywhere"]);
  const late = /reads every tenant's committed rows, and this transaction has already stored/;

  it("answers before the first write and refuses after it", async () => {
    await withWork(db(), ann, quiet, (work) =>
      work.transaction(async (work) => {
        const orders = handed(work);
        expect(await orders.findAnywhere()).toBe("for acme");
        await orders.insert();
        await expect(orders.findAnywhere()).rejects.toThrow(late);
        // The scoped finds go on: they answer the body's own rows on purpose.
        expect(await orders.all()).toBe("for acme");
      }),
    );
  });

  it("counts what the caller's transaction stored, and what a savepoint in it did", async () => {
    await withWork(db(), ann, quiet, (work) =>
      work.transaction(async (work) => {
        await work.transaction((inner) => new Orders(inner).insert());
        await expect(handed(work).findAnywhere()).rejects.toThrow(late);
        await work.transaction(async (inner) => {
          await expect(handed(inner).findAnywhere()).rejects.toThrow(late);
        });
      }),
    );
  });

  it("counts nothing another transaction has committed", async () => {
    await withWork(db(), ann, quiet, async (work) => {
      await work.transaction((work) => handed(work).insert());
      // Outside a transaction each write commits by itself.
      await new Orders(work).insert();
      expect(await handed(work).findAnywhere()).toBe("for acme");
      await work.transaction(async (work) => {
        expect(await handed(work).findAnywhere()).toBe("for acme");
      });
    });
  });

  it("counts nothing stored in another database", async () => {
    const connections = { one: db(), two: db() };
    await withWork(
      (name) => connections[name as "one" | "two"],
      ann,
      quiet,
      (work) =>
        work.on("one").transaction(async (one) => {
          await new Orders(one).insert();
          await one.on("two").transaction(async (two) => {
            expect(await handed(two).findAnywhere()).toBe("for acme");
            // Back in the first one, whose transaction is still open.
            await expect(handed(two.on("one")).findAnywhere()).rejects.toThrow(late);
          });
        }),
    );
  });
});

describe("a row whose save failed or was undone", () => {
  const db = {
    transaction: (body: (tx: Db) => Promise<unknown>) => body(db),
  } as unknown as Db;
  const quiet: Delivery = {
    record: async (raised) => raised,
    deliver: async () => {},
    failed: () => {},
    unwritten: () => {},
  };
  const inTransaction = (body: (work: Work<unknown>) => Promise<void>) =>
    withWork(db, principalScope({ id: "ann" }, "acme"), quiet, (work) => work.transaction(body));
  class Purse {
    readonly id = "p";
    bal = 0;
  }
  const put = (work: Work<unknown>, row: Purse, n: number): Promise<void> =>
    gatedAsync(work, row, "putPurse", async () =>
      change(row, "putPurse", () => {
        row.bal += n;
      }),
    );
  const save = async (work: Work<unknown>, row: Purse, write = async () => {}): Promise<void> => {
    if (assertPassed(work, row, "changed", "Purse")) await saved(row, write());
  };
  const failing = async (): Promise<void> => {
    throw new Error("stale");
  };
  const undone = "its write failed or was undone: load it again to change it";
  const refusal = (run: () => Promise<void>): Promise<string> =>
    (async () => run())().then(
      () => "none",
      (error: Error) => error.message,
    );
  /** What an act on `row` and a save of it end in, and what the row holds once it is loaded
   *  again, changed and saved. */
  const goingOnWith = async (work: Work<unknown>, row: Purse) => {
    const act = await refusal(() => put(work, row, 1));
    const again = await refusal(() => save(work, row));
    const loaded = asLoaded(work, new Purse());
    await put(work, loaded, 5);
    await save(work, loaded);
    return { act, save: again, bal: loaded.bal };
  };
  const spent = {
    act: expect.stringContaining(undone),
    save: expect.stringContaining(undone),
    bal: 5,
  };

  it("is spent once the savepoint around its save is rolled back", () =>
    inTransaction(async (work) => {
      const row = asLoaded(work, new Purse());
      await put(work, row, 5);
      await work
        .transaction(async (outer) => {
          // The savepoint in it succeeds, and goes with the one around it.
          await outer.transaction((inner) => save(inner, row));
          await put(outer, row, 9);
          throw new Error("the other row is stale");
        })
        .catch(() => undefined);
      expect(await goingOnWith(work, row)).toEqual(spent);
    }));

  it("is spent once the save itself fails", () =>
    inTransaction(async (work) => {
      const row = asLoaded(work, new Purse());
      await put(work, row, 5);
      await save(work, row, failing).catch(() => undefined);
      expect(await goingOnWith(work, row)).toEqual(spent);
    }));

  it("is what a load answers while it is written, and takes no act until that has ended", () =>
    inTransaction(async (work) => {
      const row = asLoaded(work, new Purse());
      await put(work, row, 5);
      await save(work, row, async () => {
        // A read that was under way finds the row as it was before.
        expect(asLoaded(work, new Purse())).toBe(row);
        expect(() => put(work, row, 1)).toThrow("still writing");
        await expect(save(work, row)).rejects.toThrow("still writing");
      });
      await put(work, row, 3);
      await save(work, row);
      expect(row.bal).toBe(8);
    }));

  /** A read that has found `row` before `end` lets it answer. */
  const slowRead = (work: Work<unknown>, row: Purse) => {
    let end = () => {};
    const until = new Promise<void>((resolve) => {
      end = resolve;
    });
    const read = work.run(async () => {
      await until;
      return asLoaded(work, row);
    });
    return { read, end };
  };

  it("does not take back what a read under way during its save had found", () =>
    inTransaction(async (work) => {
      const row = asLoaded(work, new Purse());
      await put(work, row, 5);
      const { read, end } = slowRead(work, new Purse());
      await save(work, row);
      end();
      expect(await read).toBe(row);
      expect(row.bal).toBe(5);
      // One that starts later answers what the database has now.
      const stored = Object.assign(new Purse(), { bal: 7 });
      expect(await work.run(async () => asLoaded(work, stored))).toBe(row);
      expect(row.bal).toBe(7);
    }));

  it("is refused to a read that spans a good save and a failed one", () =>
    inTransaction(async (work) => {
      const row = asLoaded(work, new Purse());
      await put(work, row, 5);
      const { read, end } = slowRead(work, new Purse());
      await save(work, row);
      await put(work, row, 1);
      await save(work, row, failing).catch(() => undefined);
      end();
      await expect(read).rejects.toThrow("from before the last save of this row is still running");
      // One that starts now answers what the good save stored.
      const stored = Object.assign(new Purse(), { bal: 5 });
      expect(await work.run(async () => asLoaded(work, stored))).toBe(stored);
    }));

  it("is spent once its removal fails", () =>
    inTransaction(async (work) => {
      const row = pass(work, asLoaded(work, new Purse()), "removed");
      assertPassed(work, row, "removed", "Purse");
      await expect(removeStored(row, failing())).rejects.toThrow("stale");
      expect(asLoaded(work, new Purse())).not.toBe(row);
    }));

  it("has to be made again when it was new", () =>
    inTransaction(async (work) => {
      const row = pass(work, new Purse(), "new");
      assertPassed(work, row, "new", "Purse");
      await expect(stored(row, failing())).rejects.toThrow("stale");
      expect(() => assertPassed(work, row, "new", "Purse")).toThrow("make a new one");
    }));

  it("goes on when its savepoint succeeds", () =>
    inTransaction(async (work) => {
      const row = asLoaded(work, new Purse());
      await put(work, row, 5);
      await work.transaction((inner) => save(inner, row));
      await put(work, row, 1);
      await save(work, row);
      expect(row.bal).toBe(6);
    }));
});

describe("a row read twice in one entry", () => {
  class Tally {
    tags = ["x"];
    at = new Date(0);
    readonly id: string;
    n: number;
    version: number;
    constructor(id: string, n = 0, version = 1) {
      this.id = id;
      this.n = n;
      this.version = version;
    }
  }
  const start = () => open(principalScope({ id: "ana" }, "acme"));
  const bump = (on: Work<unknown>, row: Tally) =>
    gatedAsync(on, row, "bumpTally", async () => change(row, "bumpTally", () => void row.n++));
  const save = async (on: Work<unknown>, row: Tally): Promise<boolean> => {
    if (!assertPassed(on, row, "changed", "Tally")) return false;
    row.version++;
    await saved(row, done);
    return true;
  };

  it("is one copy, which keeps what was changed on it", async () => {
    const on = start();
    const first = asLoaded(on, new Tally("t"));
    await bump(on, first);
    const second = asLoaded(on, new Tally("t"));
    expect(second).toBe(first);
    // For another caller of the entry as well.
    expect(asLoaded(on.as(anonymousScope()), new Tally("t"))).toBe(first);
    await bump(on, second);
    expect([first.n, await save(on, first), await save(on, second)]).toEqual([2, true, false]);
  });

  it("keeps the rows below it as they were before its first change, until it is stored", async () => {
    class Basket extends Tally {
      items: number[];
      constructor(id: string, ...items: number[]) {
        super(id);
        this.items = items;
      }
    }
    const on = start();
    const below = (row: Basket) => ({ items: row.items });
    const load = (row: Basket): Basket => asLoaded(on, row, undefined, false, below);
    const put = (row: Basket, item: number) =>
      gatedAsync(on, row, "put", async () => change(row, "put", () => void row.items.push(item)));
    const row = load(new Basket("b", 0));
    expect(rowsBefore(row)).toBeUndefined();
    await put(row, 1);
    await put(row, 2);
    // What another request stored since is not what this row was made of.
    load(new Basket("b", 0, 7));
    expect(rowsBefore(row)).toEqual({ items: [0] });
    await save(on, row);
    belowStored(row, below);
    await put(row, 3);
    expect(rowsBefore(row)).toEqual({ items: [0, 1, 2] });
    await save(on, row);
    // A load after a save puts what the database has into the same row.
    expect(load(new Basket("b", 9))).toBe(row);
    await put(row, 4);
    expect(rowsBefore(row)).toEqual({ items: [9] });
    const made = pass(on, new Basket("new"), "new");
    await put(made, 5);
    expect(rowsBefore(made)).toBeUndefined();
  });

  it("is another copy for another id, class or entry", () => {
    class Other extends Tally {}
    const on = start();
    const row = asLoaded(on, new Tally("t"));
    for (const [where, other] of [
      [on, new Tally("u")],
      [on, new Other("t")],
      [start(), new Tally("t")],
    ] as const)
      expect(asLoaded(where, other)).not.toBe(row);
  });

  it("is what the database has once the entry has stored it", async () => {
    const on = start();
    const row = asLoaded(on, new Tally("t"));
    await bump(on, row);
    await save(on, row);
    expect(asLoaded(on, new Tally("t", 7, 2))).toBe(row);
    expect([row.n, row.version]).toEqual([7, 2]);
    const made = pass(on, new Tally("new"), "new");
    await stored(made, done);
    expect(asLoaded(on, new Tally("new", 3))).toBe(made);
    expect(made.n).toBe(3);
  });

  it("is a new copy where somebody else changed it, and the first one stays as it was", () => {
    const on = start();
    const row = asLoaded(on, new Tally("t"));
    const now = asLoaded(on, new Tally("t", 5, 2));
    expect([row.n, row.version, now.n, now.version]).toEqual([0, 1, 5, 2]);
    expect(asLoaded(on, new Tally("t", 5, 2))).toBe(now);
  });

  it("is a new copy where an operation failed partway", async () => {
    const on = start();
    const row = asLoaded(on, new Tally("t"));
    const half = gatedAsync(on, row, "bumpTally", async () =>
      change(row, "bumpTally", () => {
        row.n = 9;
        throw new Error("Precondition failed");
      }),
    );
    await expect(half).rejects.toThrow("Precondition failed");
    const again = asLoaded(on, new Tally("t"));
    await bump(on, again);
    expect([again.n, await save(on, again)]).toEqual([1, true]);
  });

  it("is another copy in a handler the body sends to, and is read again as it was stored", async () => {
    await withWork(
      { transaction: async (run: (tx: object) => Promise<unknown>) => run({}) } as never,
      principalScope({ id: "ana" }, "acme"),
      {} as Delivery,
      async (on) => {
        const before = asLoaded(on, new Tally("t"));
        await on.transaction(async (inner) => {
          const row = asLoaded(inner, new Tally("t"));
          expect(row).not.toBe(before);
          await bump(inner, row);
          expect(await save(inner, row)).toBe(true);
        });
        const after = asLoaded(on, new Tally("t", 1, 2));
        expect([before.n, after.n]).toEqual([0, 1]);
      },
    );
  });

  it("is as it was after an operation that answered an error", async () => {
    const on = start();
    const row = asLoaded(on, Object.assign(new Tally("t"), { part: { w: 1 } }));
    const { part, tags } = row;
    const refused = () =>
      gatedAsync(on, row, "tryTally", async () =>
        change(
          row,
          "tryTally",
          () => {
            row.n = 9;
            row.tags.push("y");
            part.w = 2;
            Object.assign(row, { extra: 1 });
            return { type: "Bad" };
          },
          ["Bad"],
        ),
      );
    await refused();
    const was = { id: "t", n: 0, version: 1, tags: ["x"], at: new Date(0), part: { w: 1 } };
    expect({ ...row }).toEqual(was);
    expect([row.part, row.tags]).toEqual([part, tags]);
    expect(row.part).toBe(part);
    // Nothing changed it, so there is nothing to save.
    await expect(save(on, row)).rejects.toThrow("as it was loaded");
    // An earlier change stays, and is still to be saved.
    await bump(on, row);
    await refused();
    expect([row.n, asLoaded(on, row), await save(on, row)]).toEqual([1, row, true]);
  });

  it("is a copy apart for an observer", async () => {
    const on = start();
    const row = asLoaded(on, new Tally("t"));
    await bump(on, row);
    const before = asLoaded(readingAside(on), new Tally("t"));
    expect([before.n, row.n]).toEqual([0, 1]);
    expect(asLoaded(on, new Tally("t"))).toBe(row);
  });

  it("is stored for each tenant that read it, where a rule admits another tenant's rows", async () => {
    const on = start();
    const there = on.as(principalScope({ id: "ana" }, "globex"));
    const shared = () => Object.assign(new Tally("t"), { tenantId: "initech" });
    const row = asLoaded(on, shared(), "tenantId", true);
    await bump(on, row);
    expect(() => assertPassed(there, row, "changed", "Tally")).toThrow("another tenant");
    expect(asLoaded(there, shared(), "tenantId", true)).toBe(row);
    expect(() => assertPassed(there, row, "changed", "Tally")).not.toThrow();
  });
});
