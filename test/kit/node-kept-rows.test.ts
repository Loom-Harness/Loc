// The rows a load keeps for the save (`kit/node/platform/kept-rows`, D-REQUEST-TX).
// What they are worth against a second writer runs on a real Postgres:
// `test/behavioral/kept-rows.mjs` and `parallel-appends.mjs`.

import { describe, expect, it } from "vitest";
import { judgedByLists } from "~/platform/gate";
import {
  asRead,
  keepLoaded,
  keepSaved,
  keptBelow,
  removeAsRead,
  sendsByLists,
  setOf,
  updateRoot,
} from "~/platform/kept-rows";
import { type Db, principalScope } from "~/platform/store";
import { type Delivery, type Work, withWork } from "~/platform/work";

const db = {
  transaction: (body: (tx: Db) => Promise<unknown>) => body(db),
} as unknown as Db;
const quiet: Delivery = {
  record: async (raised) => raised,
  deliver: async () => undefined,
  failed: () => undefined,
  unwritten: () => undefined,
};
const request = (body: (work: Work<unknown>) => Promise<void>, reads = false): Promise<void> =>
  withWork(db, principalScope({ id: "ann" }, "acme"), quiet, (work) =>
    work.request(body, { reads }),
  );

type Below = { line: object[] };
/** An order with the lines it holds. */
interface Order extends Below {
  readonly id: string;
  title?: string;
}
const order = (...line: object[]): Order => ({ id: "1", line });
const rowsBelow = ({ line }: Below): Below => ({ line });
const plainFields = ({ title }: Order): object[] => [{ title }, { total: 5 }];

/** A load of order 1, whose root has the version `xmin` and whose tables hold `line`. */
const load = (work: Work<unknown>, xmin: string, line: object[]): Order => {
  const kept = keptBelow<Below>(work, "Order", "1", xmin);
  const read = asRead<Order>(
    work,
    "Order",
    order(...(kept.rows?.line ?? line)),
    xmin,
    rowsBelow,
    plainFields,
  );
  keepLoaded(work, "Order", "1", xmin, kept, read);
  return read;
};

/** A save of `held` while the stored root has the version `xmin`, or is gone: what each of its
 *  updates asked for, and the rows it compares with. */
async function save(on: Work<unknown>, held: Order, xmin: string | undefined) {
  const asked: [string | undefined, boolean][] = [];
  // A savepoint, as around code that catches a refusal and goes on.
  return on.transaction(async (work) => {
    const below = rowsBelow(held);
    const { updated, was } = await updateRoot(
      work,
      "Order",
      held,
      below,
      plainFields(held),
      async (version, plain) => {
        asked.push([version, plain !== undefined]);
        return xmin !== undefined && (version === undefined || version === xmin) ? 1 : 0;
      },
    );
    if (updated > 0) await keepSaved(work, "Order", held, below, plainFields(held), now);
    return { asked, updated, was: was.line };
  });
}
/** What a save reads of its root where its transaction ends with it. */
const now = async (): Promise<string> => "now";
const refused = { name: "LostRow", code: "40001" };

describe("a save", () => {
  it("compares with what the aggregate held when it was loaded", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a" }]);
      held.line.push({ id: "b" });
      expect(await save(work, held, "7")).toEqual({
        asked: [["7", false]],
        updated: 1,
        was: [{ id: "a" }],
      });
    }));

  it("of a part is refused once somebody else has saved the root", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a" }]);
      held.line.push({ id: "b" });
      await expect(save(work, held, "8")).rejects.toMatchObject(refused);
    }));

  it("of plain fields alone is not, and has no part to write", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a" }]);
      const asked = [
        ["7", false],
        [undefined, true],
      ];
      expect(await save(work, held, "8")).toEqual({ asked, updated: 1, was: [{ id: "a" }] });
      // What the other one did to the parts is still not known.
      held.line.push({ id: "b" });
      await expect(save(work, held, "9")).rejects.toMatchObject(refused);
    }));

  it("of plain fields alone is refused too where an act decided them by the parts", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a" }]);
      judgedByLists(held);
      await expect(save(work, held, "8")).rejects.toMatchObject(refused);
      // What an earlier act decided is stored, so the next save is not held to it.
      const again = load(work, "8", [{ id: "a" }]);
      judgedByLists(again);
      await save(work, again, "8");
      expect((await save(work, again, "9")).updated).toBe(1);
    }));

  it("is told apart from one of a row that is gone", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a" }]);
      held.line.push({ id: "b" });
      expect((await save(work, held, undefined)).updated).toBe(0);
    }));

  it("sees what a body changed in place", () =>
    request(async (work) => {
      const held = load(work, "7", [
        { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } },
      ]);
      const [line] = held.line as [{ at: Date; words: string[]; raw: { deep: { n: number }[] } }];
      line.at.setTime(6);
      line.words.push("y");
      line.raw.deep[0]!.n = 2;
      expect((await save(work, held, "7")).was).toEqual([
        { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } },
      ]);
    }));

  it("follows another save of the same copy", () =>
    request(async (work) => {
      const held = load(work, "7", []);
      held.line.push({ id: "a" });
      await save(work, held, "7");
      held.line.push({ id: "b" });
      expect(await save(work, held, "now")).toEqual({
        asked: [[undefined, false]],
        updated: 1,
        was: [{ id: "a" }],
      });
    }));

  it("follows one whose transaction ended with it, by the version that left", () =>
    withWork(db, principalScope({ id: "ann" }, "acme"), quiet, async (alone) => {
      const held = await alone.join(async (work) => load(work, "7", []));
      held.line.push({ id: "a" });
      await save(alone, held, "7");
      held.line.push({ id: "b" });
      const { asked } = await save(alone, held, "now");
      expect(asked).toEqual([["now", false]]);
      held.line.push({ id: "c" });
      await expect(save(alone, held, "theirs")).rejects.toMatchObject(refused);
    }));

  it("is refused where another copy was saved in the same transaction", () =>
    request(async (work) => {
      // Both loads read the root as this transaction wrote it, so its `xmin` is the same.
      const made = order();
      await keepSaved(work, "Order", made, rowsBelow(made), plainFields(made), now);
      const [first, second] = [load(work, "9", []), load(work, "9", [])];
      first.line.push({ id: "a" });
      await save(work, first, "9");
      second.line.push({ id: "b" });
      await expect(save(work, second, "9")).rejects.toMatchObject(refused);
    }));

  it("is not refused for one that was rolled back with its savepoint", () =>
    request(async (work) => {
      const held = load(work, "7", []);
      await work
        .transaction(async (inner) => {
          const other = load(inner, "7", []);
          other.line.push({ id: "b" });
          await save(inner, other, "7");
          throw new Error("refused");
        })
        .catch(() => undefined);
      held.line.push({ id: "a" });
      expect((await save(work, held, "7")).updated).toBe(1);
    }));

  it("needs the version its aggregate was loaded with", () =>
    request(async (work) => {
      await expect(save(work, order(), "7")).rejects.toThrow("loaded without its version");
      expect(() => asRead(work, "Order", order(), undefined, rowsBelow, plainFields)).toThrow(
        "without its xmin",
      );
    }));

  it("lists nothing at the load of a request that only reads", () =>
    request(async (work) => {
      const listed = (): object => {
        throw new Error("listed");
      };
      // The load has asked the database for the root.
      await work.run(async () => undefined);
      expect(asRead(work, "Order", order(), "7", listed, plainFields)).toEqual(order());
    }, true));
});

describe("what an UPDATE sets", () => {
  const row = { id: "1", title: "new", total: 5, updatedBy: "bob", tags: ["x"], rowVersion: 3 };
  const own = { title: "new", total: 5, updatedBy: "ann", rowVersion: 2 };
  const plain = (...changed: string[]) => ({ changed: new Set(changed), own });

  it("is the row, where nobody saved it since", () => {
    expect(setOf(row, undefined)).toBe(row);
  });
  it("is what the copy changed and what the store fills in, otherwise", () => {
    expect(setOf({ ...row, rowVersion: 2 }, plain("title"))).toEqual({
      id: "1",
      title: "new",
      updatedBy: "bob",
    });
  });
  it("is the id alone for a copy that changed nothing, beside a column every save counts", () => {
    expect(setOf(row, plain())).toEqual({ id: "1" });
    expect(setOf(row, plain(), "rowVersion")).toEqual({ id: "1", rowVersion: 3 });
  });
  it("holds the columns of each changed field", () =>
    request(async (work) => {
      const held = load(work, "7", []);
      held.title = "new";
      const changed: string[][] = [];
      const write = async (
        on: string | undefined,
        by: { changed: ReadonlySet<string> } | undefined,
      ) => {
        changed.push([...(by?.changed ?? [])]);
        return on === undefined ? 1 : 0;
      };
      await updateRoot(work, "Order", held, rowsBelow(held), plainFields(held), write);
      expect(changed).toEqual([[], ["title"]]);
    }));
});

describe("a removal", () => {
  const removal = (work: Work<unknown>, held: Order, xmin: string | undefined) =>
    removeAsRead(work, "Order", held, async () => xmin);

  it("that the parts decided is refused once somebody else has saved the root", () =>
    request(async (work) => {
      const held = load(work, "7", []);
      judgedByLists(held);
      await removal(work, held, "7");
      await removal(work, held, undefined);
      await expect(removal(work, held, "8")).rejects.toMatchObject(refused);
    }));

  it("that nothing read the parts for asks for no version", () =>
    request(async (work) => {
      const asked = async (): Promise<string> => {
        throw new Error("asked");
      };
      await expect(
        removeAsRead(work, "Order", load(work, "7", []), asked),
      ).resolves.toBeUndefined();
    }));
});

describe("what a workflow sends by the parts it read", () => {
  it("is held to the version it read them with", () =>
    request(async (work) => {
      sendsByLists(work, "Order", load(work, "7", []));
      sendsByLists(work, "Order", null);
      // Saved by somebody else after the workflow read it, before or after the handler did.
      await expect(save(work, load(work, "8", []), "8")).rejects.toMatchObject(refused);
      await expect(save(work, load(work, "7", []), "8")).rejects.toMatchObject(refused);
      await save(work, load(work, "7", []), "7");
      // The row is locked by then.
      expect((await save(work, load(work, "now", []), "now")).updated).toBe(1);
    }));
});

describe("a second load", () => {
  const lines = (...loaded: Parameters<typeof load>) => load(...loaded).line;

  it("takes the rows from memory, while the root is the one it read", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      expect(lines(work, "7", [{ id: "not read" }])).toEqual([{ id: "a" }]);
      // Somebody else has saved the root since.
      expect(lines(work, "8", [{ id: "b" }])).toEqual([{ id: "b" }]);
      expect(lines(work, "8", [{ id: "not read" }])).toEqual([{ id: "b" }]);
    }));

  it("takes those of its own aggregate and row", () =>
    request(async (work) => {
      const nothing = { entry: undefined, rows: undefined };
      const read = load(work, "7", [{ id: "a" }]);
      keepLoaded(work, "Order", "2", "7", nothing, read);
      keepLoaded(work, "Shop.Order", "1", "7", nothing, read);
      expect(lines(work, "8", [{ id: "b" }])).toEqual([{ id: "b" }]);
    }));

  it("takes them after a save that left them as they were", () =>
    request(async (work) => {
      await save(work, load(work, "7", [{ id: "a", raw: { at: "x" } }]), "7");
      expect(lines(work, "9", [{ id: "not read" }])).toEqual([{ id: "a", raw: { at: "x" } }]);
    }));

  it("reads them again after a save that changed one, and keeps what it read", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a", n: "1.50" }]);
      held.line = [{ id: "a", n: "2" }];
      await save(work, held, "7");
      expect(lines(work, "9", [{ id: "a", n: "2.00" }])).toEqual([{ id: "a", n: "2.00" }]);
      expect(lines(work, "9", [])).toEqual([{ id: "a", n: "2.00" }]);
    }));

  it("reads them again after a save that overtook another writer", () =>
    request(async (work) => {
      await save(work, load(work, "7", [{ id: "a" }]), "8");
      expect(lines(work, "9", [{ id: "theirs" }])).toEqual([{ id: "theirs" }]);
    }));

  it("gets a copy of its own", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a", raw: { n: 1 } }]);
      const [first] = lines(work, "7", []) as { raw: { n: number } }[];
      first!.raw.n = 2;
      expect(lines(work, "7", [])).toEqual([{ id: "a", raw: { n: 1 } }]);
    }));

  it("keeps nothing it read while a save went on", () =>
    request(async (work) => {
      const held = load(work, "7", [{ id: "a" }]);
      const kept = keptBelow<Below>(work, "Order", "1", "8");
      await save(work, held, "7");
      keepLoaded(
        work,
        "Order",
        "1",
        "9",
        kept,
        asRead(work, "Order", order({ id: "old" }), "9", rowsBelow, plainFields),
      );
      expect(lines(work, "9", [])).toEqual([{ id: "a" }]);
    }));
});
